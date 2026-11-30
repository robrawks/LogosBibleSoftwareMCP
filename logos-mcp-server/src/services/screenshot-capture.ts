/**
 * screenshot-capture.ts
 *
 * Captures screenshots of the Logos Bible Software window.
 *
 * macOS: via the CGWindowList API and `screencapture` CLI. Uses a compiled
 * Objective-C helper to discover window IDs (the only reliable method —
 * AppleScript, Python, JXA, and Swift all failed for CEF-based windows).
 *
 * Windows: via a PowerShell helper using user32 PrintWindow with
 * PW_RENDERFULLCONTENT, which captures the window's DirectX/CEF content
 * even when it is occluded or on another monitor (no need to focus it).
 */

import { execFile } from "child_process";
import { promisify } from "util";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import { readFile, unlink } from "fs/promises";
import { join } from "path";
import { toLogosUrlRef } from "./reference-parser.js";
import { isLogosRunning, openUrl } from "./logos-app.js";
import {
  buildPassageUrl,
  buildFactbookUrl,
  buildWordStudyUrl,
  buildGuideUrl,
  buildSearchUrl,
} from "./logos-urls.js";
import { isKnowledgeId, resolveKnowledgeId, resolveGuideTarget } from "./knowledge-lookup.js";
import { withUiLock } from "../utils/ui-lock.js";
import {
  HELPER_CACHE_DIR,
  WINDOW_HELPER_BIN,
  WINDOW_HELPER_SRC,
  WINDOWS_CAPTURE_HELPER,
  SCREENSHOT_TEMP_DIR,
  DEFAULT_CAPTURE_WAIT_MS,
  MAX_CAPTURE_WAIT_MS,
} from "../config.js";
import type { LogosWindow, ScreenshotResult, CaptureToolType, GuideTarget } from "../types.js";

const execFileAsync = promisify(execFile);

// ─── Objective-C helper source ──────────────────────────────────────────────

const OBJ_C_SOURCE = `
#import <CoreGraphics/CoreGraphics.h>
#import <Foundation/Foundation.h>

int main(int argc, const char * argv[]) {
    @autoreleasepool {
        CFArrayRef windowList = CGWindowListCopyWindowInfo(
            kCGWindowListOptionAll | kCGWindowListExcludeDesktopElements,
            kCGNullWindowID
        );
        if (!windowList) {
            fprintf(stderr, "Failed to get window list (screen capture permission needed)\\n");
            return 1;
        }
        NSArray *windows = (NSArray *)windowList;
        NSMutableArray *results = [NSMutableArray array];
        for (NSDictionary *window in windows) {
            NSString *ownerName = window[@"kCGWindowOwnerName"];
            if ([ownerName containsString:@"Logos"] || [ownerName containsString:@"Verbum"]) {
                NSDictionary *bounds = window[@"kCGWindowBounds"];
                [results addObject:@{
                    @"owner": ownerName ?: @"",
                    @"windowID": window[@"kCGWindowNumber"] ?: @0,
                    @"x": bounds[@"X"] ?: @0,
                    @"y": bounds[@"Y"] ?: @0,
                    @"width": bounds[@"Width"] ?: @0,
                    @"height": bounds[@"Height"] ?: @0,
                    @"layer": window[@"kCGWindowLayer"] ?: @0,
                    @"name": window[@"kCGWindowName"] ?: @""
                }];
            }
        }
        CFRelease(windowList);
        NSData *jsonData = [NSJSONSerialization dataWithJSONObject:results options:0 error:nil];
        printf("%s\\n", [[NSString alloc] initWithData:jsonData encoding:NSUTF8StringEncoding].UTF8String);
    }
    return 0;
}
`;

// ─── Helper compilation ─────────────────────────────────────────────────────

function readFileOrNull(path: string): string | null {
  try {
    return readFileSync(path, "utf-8");
  } catch {
    return null;
  }
}

/**
 * Compile the CGWindowList helper when it is missing or was built from an
 * older source (exported so installers can pre-build it). The source is kept
 * next to the binary, so a helper cached by an earlier server version is
 * rebuilt once after an upgrade instead of being used forever.
 */
export async function ensureHelper(): Promise<void> {
  const haveBinary = existsSync(WINDOW_HELPER_BIN);
  if (haveBinary && readFileOrNull(WINDOW_HELPER_SRC) === OBJ_C_SOURCE) return;
  mkdirSync(HELPER_CACHE_DIR, { recursive: true, mode: 0o700 });
  try {
    writeFileSync(WINDOW_HELPER_SRC, OBJ_C_SOURCE);
    await execFileAsync("clang", [
      "-framework", "CoreGraphics",
      "-framework", "Foundation",
      "-o", WINDOW_HELPER_BIN,
      WINDOW_HELPER_SRC,
    ]);
  } catch (e) {
    // Forget the source so the next call tries again; meanwhile an older
    // helper that still works beats none.
    rmSync(WINDOW_HELPER_SRC, { force: true });
    if (!haveBinary) throw e;
  }
}

// ─── Window discovery ───────────────────────────────────────────────────────

export async function getLogosWindows(): Promise<LogosWindow[]> {
  await ensureHelper();
  const { stdout } = await execFileAsync(WINDOW_HELPER_BIN);
  return JSON.parse(stdout.trim()) as LogosWindow[];
}

/** Whether a window title is that of the Logos (or Verbum) main window. */
export function isMainWindowName(name: string | undefined): boolean {
  return Boolean(name) && /Logos|Verbum/.test(name as string);
}

async function getMainWindow(): Promise<LogosWindow | null> {
  const windows = await getLogosWindows();
  if (windows.length === 0) return null;

  // Prefer the app's main window, which carries the app name in its title
  const named = windows.find((w) => isMainWindowName(w.name));
  if (named) return named;

  // Fall back to largest by area
  return windows.reduce((best, w) =>
    w.width * w.height > best.width * best.height ? w : best
  );
}

// ─── Windows capture helper (PowerShell) ────────────────────────────────────

// Finds the Logos/Verbum main window, renders it into a bitmap with
// PrintWindow(PW_RENDERFULLCONTENT) — works while occluded or unfocused,
// though not while minimized — optionally downscales to -MaxWidth, saves a
// PNG to -OutPath, and prints window metadata as one line on stdout: JSON,
// Base64-encoded (see decodeHelperLines).
const PS_CAPTURE_SOURCE = `
param(
  [Parameter(Mandatory=$true)][string]$OutPath,
  [int]$MaxWidth = 0
)
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class LogosMcpWin32 {
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
}
"@
# On a scaled display (125%, 200%...) Windows reports window sizes to a
# program that has not declared itself DPI-aware in scaled-down units, while
# PrintWindow draws real pixels: at 200% the bitmap was a quarter of the
# window and held only its top-left corner. Per-monitor awareness (-4) first,
# for setups whose monitors differ; the older system-wide call otherwise.
$dpiAware = $false
try { $dpiAware = [LogosMcpWin32]::SetProcessDpiAwarenessContext([IntPtr](-4)) } catch { }
if (-not $dpiAware) { try { [void][LogosMcpWin32]::SetProcessDPIAware() } catch { } }
$proc = Get-Process -Name Logos, Verbum -ErrorAction SilentlyContinue |
  Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero } |
  Select-Object -First 1
if (-not $proc) { Write-Error "No Logos or Verbum window found"; exit 1 }
$hwnd = $proc.MainWindowHandle
if ([LogosMcpWin32]::IsIconic($hwnd)) { Write-Error "The Logos window is minimized - restore it first"; exit 1 }
$rect = New-Object LogosMcpWin32+RECT
[void][LogosMcpWin32]::GetWindowRect($hwnd, [ref]$rect)
$w = $rect.Right - $rect.Left
$h = $rect.Bottom - $rect.Top
if ($w -le 0 -or $h -le 0) { Write-Error "The Logos window has zero size"; exit 1 }
$bmp = New-Object System.Drawing.Bitmap($w, $h)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$hdc = $g.GetHdc()
$ok = [LogosMcpWin32]::PrintWindow($hwnd, $hdc, 2)  # 2 = PW_RENDERFULLCONTENT
$g.ReleaseHdc($hdc)
$g.Dispose()
if (-not $ok) { $bmp.Dispose(); Write-Error "PrintWindow failed"; exit 1 }
if ($MaxWidth -gt 0 -and $bmp.Width -gt $MaxWidth) {
  $newH = [int][math]::Round($bmp.Height * ($MaxWidth / $bmp.Width))
  # Bicubic resampling keeps small text readable when a high-resolution
  # capture is reduced.
  $scaled = New-Object System.Drawing.Bitmap($MaxWidth, $newH)
  $sg = [System.Drawing.Graphics]::FromImage($scaled)
  $sg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $sg.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $sg.DrawImage($bmp, 0, 0, $MaxWidth, $newH)
  $sg.Dispose()
  $bmp.Dispose()
  $bmp = $scaled
}
$bmp.Save($OutPath, [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
$meta = @{ title = $proc.MainWindowTitle; x = $rect.Left; y = $rect.Top; width = $w; height = $h }
$json = ConvertTo-Json $meta -Compress
[Console]::Out.WriteLine([Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($json)))
`;

/**
 * Text lines from a Windows PowerShell helper that prints each line as the
 * Base64 of its UTF-8 bytes. PowerShell writes redirected output in the
 * console's legacy code page, which turns every character outside it into
 * "?": a window titled "Bible Word Study | ἀρνίον" arrived as "Bible Word
 * Study | ??????". Base64 is plain ASCII, so it survives any code page.
 *
 * @param stdout - The helper's standard output.
 * @returns The decoded lines, trimmed, without empty ones.
 */
export function decodeHelperLines(stdout: string): string[] {
  return stdout
    .split(/\r?\n/)
    .map((line) => Buffer.from(line.trim(), "base64").toString("utf8").trim())
    .filter(Boolean);
}

interface WindowsCaptureMeta {
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

// Rewritten on every capture (tiny file) so a stale cached copy can never
// outlive a server upgrade.
function ensureWindowsHelper(): void {
  mkdirSync(HELPER_CACHE_DIR, { recursive: true, mode: 0o700 });
  writeFileSync(WINDOWS_CAPTURE_HELPER, PS_CAPTURE_SOURCE);
}

async function captureWindowWindows(
  tempPath: string,
  maxWidth: number
): Promise<WindowsCaptureMeta> {
  ensureWindowsHelper();
  const { stdout } = await execFileAsync("powershell.exe", [
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy", "Bypass",
    "-File", WINDOWS_CAPTURE_HELPER,
    "-OutPath", tempPath,
    "-MaxWidth", String(maxWidth),
  ]);
  return JSON.parse(decodeHelperLines(stdout)[0] ?? "") as WindowsCaptureMeta;
}

// Prints the title of every visible top-level window that belongs to Logos or
// Verbum, front to back, one Base64 line each (see decodeHelperLines).
// Get-Process alone gives one "main" window per process, so with a floating
// window open only one of the two titles was reported, and which one changed
// with whichever was used last. If the window enumeration cannot be compiled
// (a locked-down PowerShell), that single title is the fallback. The trailing
// `exit 0` matters: when only one of the two process names exists,
// Get-Process records a (suppressed) error and powershell.exe would otherwise
// exit 1, making execFile throw despite valid output.
const PS_WINDOW_TITLES_SOURCE = `
$procs = @(Get-Process -Name Logos, Verbum -ErrorAction SilentlyContinue)
$titles = @()
try {
  Add-Type -ErrorAction Stop @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class LogosMcpWindowList {
  private delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] private static extern bool EnumWindows(EnumProc callback, IntPtr lParam);
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
  [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowTextLengthW(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowTextW(IntPtr hWnd, StringBuilder text, int maxCount);
  public static string[] Titles(int[] processIds) {
    var wanted = new HashSet<uint>();
    foreach (int id in processIds) wanted.Add((uint)id);
    var titles = new List<string>();
    EnumWindows(delegate(IntPtr hWnd, IntPtr lParam) {
      uint processId;
      GetWindowThreadProcessId(hWnd, out processId);
      if (!wanted.Contains(processId) || !IsWindowVisible(hWnd)) return true;
      int length = GetWindowTextLengthW(hWnd);
      if (length <= 0) return true;
      var text = new StringBuilder(length + 1);
      GetWindowTextW(hWnd, text, text.Capacity);
      string title = text.ToString().Trim();
      if (title.Length > 0 && !titles.Contains(title)) titles.Add(title);
      return true;
    }, IntPtr.Zero);
    return titles.ToArray();
  }
}
"@
  $titles = [LogosMcpWindowList]::Titles([int[]]@($procs | ForEach-Object { $_.Id }))
} catch {
  $titles = @($procs | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero } | ForEach-Object { $_.MainWindowTitle })
}
foreach ($t in $titles) { [Console]::Out.WriteLine([Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($t))) }
exit 0
`;

/**
 * A PowerShell script as the value for `-EncodedCommand` (Base64 of its
 * UTF-16LE text), which carries quotes and line breaks through the command
 * line untouched.
 *
 * @param script - The script source.
 * @returns The encoded command.
 */
export function encodePowerShellCommand(script: string): string {
  return Buffer.from(script, "utf16le").toString("base64");
}

async function getLogosWindowTitlesWindows(): Promise<string[]> {
  const { stdout } = await execFileAsync("powershell.exe", [
    "-NoProfile",
    "-NonInteractive",
    "-EncodedCommand", encodePowerShellCommand(PS_WINDOW_TITLES_SOURCE),
  ]);
  return decodeHelperLines(stdout);
}

/**
 * Titles of all currently open Logos windows, for use by a `get_logos_state`
 * tool. Never throws — returns an empty array if Logos isn't running or the
 * window helper fails.
 */
export async function getLogosWindowTitles(): Promise<string[]> {
  try {
    const running = await isLogosRunning();
    if (!running) return [];
    if (process.platform === "win32") {
      return await getLogosWindowTitlesWindows();
    }
    const windows = await getLogosWindows();
    return windows.map((w) => w.name).filter((name): name is string => Boolean(name));
  } catch {
    return [];
  }
}

// ─── URL building ───────────────────────────────────────────────────────────

export interface NavigationUrl {
  url: string;
  description: string;
}

export function buildNavigationUrl(
  panelType: CaptureToolType,
  options: {
    reference?: string;
    guideType?: string;
    resourceId?: string;
  }
): NavigationUrl {
  switch (panelType) {
    case "bible": {
      if (!options.reference) {
        throw new Error("Bible panel requires a reference (e.g., 'Romans 12:1')");
      }
      return {
        url: buildPassageUrl(options.reference),
        description: `Bible: ${options.reference}`,
      };
    }

    case "factbook": {
      if (!options.reference) {
        throw new Error("Factbook panel requires a reference/topic (e.g., 'Moses')");
      }
      // Factbook opens by knowledge-base ID; captureLogosPanel resolves a
      // plain name to one before calling this.
      if (!isKnowledgeId(options.reference)) {
        throw new Error("Factbook panel requires a knowledge-base ID such as 'bk.#Moses'");
      }
      return {
        url: buildFactbookUrl(options.reference),
        description: `Factbook: ${options.reference}`,
      };
    }

    case "wordstudy": {
      if (!options.reference) {
        throw new Error("Word Study panel requires a word (e.g., 'agape')");
      }
      return {
        url: buildWordStudyUrl(options.reference),
        description: `Word Study: ${options.reference}`,
      };
    }

    case "guide": {
      if (!options.reference) {
        throw new Error("Guide panel requires a Bible reference (or a topic for Topic Guide)");
      }
      if (!options.guideType) {
        throw new Error("Guide panel requires a guide_type (e.g., 'Exegetical Guide')");
      }
      // A guide opens on a Bible reference or, for topic-style guides, on a
      // knowledge-base ID; captureLogosPanel resolves a topic name to one
      // before calling this.
      const target: GuideTarget = isKnowledgeId(options.reference)
        ? { kind: "kb", id: options.reference.trim() }
        : { kind: "bible", reference: options.reference };
      return {
        url: buildGuideUrl(options.guideType, target),
        description: `${options.guideType}: ${options.reference}`,
      };
    }

    case "search": {
      if (!options.reference) {
        throw new Error("Search panel requires a query");
      }
      return {
        url: buildSearchUrl(options.reference, "bible"),
        description: `Search: ${options.reference}`,
      };
    }

    case "searchall": {
      if (!options.reference) {
        throw new Error("Search All panel requires a query");
      }
      return {
        url: buildSearchUrl(options.reference, "all"),
        description: `Search All: ${options.reference}`,
      };
    }

    case "resource": {
      if (!options.resourceId) {
        throw new Error("Resource panel requires a resource_id");
      }
      const encodedId = encodeURIComponent(options.resourceId);
      let url = `logosres:${encodedId}`;
      let desc = `Resource: ${options.resourceId}`;
      if (options.reference) {
        const logosRef = toLogosUrlRef(options.reference);
        url += `;ref=bible.${logosRef}`;
        desc += ` at ${options.reference}`;
      }
      return { url, description: desc };
    }

    default:
      throw new Error(`Unknown panel type: ${panelType}`);
  }
}

// ─── Downscaling ─────────────────────────────────────────────────────────────

const DEFAULT_MAX_WIDTH = 1400;

/** Parses the width in pixels from `sips -g pixelWidth <path>` stdout. */
export function parseSipsPixelWidth(output: string): number | null {
  const match = output.match(/pixelWidth:\s*(\d+)/);
  return match ? parseInt(match[1], 10) : null;
}

/** Whether an image of `currentWidth` needs resampling down to `maxWidth`. */
export function shouldResample(currentWidth: number, maxWidth: number): boolean {
  return currentWidth > maxWidth;
}

/** Builds the `sips` argv that resamples the image at `tempPath` to `maxWidth`. */
export function buildSipsResampleArgs(tempPath: string, maxWidth: number): string[] {
  return ["--resampleWidth", String(maxWidth), tempPath];
}

/**
 * Downscales the PNG at `tempPath` in place when it's wider than `maxWidth`.
 * Retina full-window captures are huge base64 blobs for an LLM; this bounds
 * them. If `sips` fails for any reason, the capture proceeds un-scaled.
 */
async function maybeDownscale(tempPath: string, maxWidth: number): Promise<void> {
  try {
    const { stdout } = await execFileAsync("sips", ["-g", "pixelWidth", tempPath]);
    const currentWidth = parseSipsPixelWidth(stdout);
    if (currentWidth === null || !shouldResample(currentWidth, maxWidth)) {
      return;
    }
    await execFileAsync("sips", buildSipsResampleArgs(tempPath, maxWidth));
  } catch {
    // sips unavailable or failed — proceed with the un-scaled image.
  }
}

// ─── Main capture function ──────────────────────────────────────────────────

/**
 * Captures the ENTIRE Logos window, not just the active panel. `panelType`
 * only controls which panel Logos navigates to before the screenshot is
 * taken — it does not crop the resulting image.
 */
export function captureLogosPanel(
  panelType: CaptureToolType,
  options: {
    reference?: string;
    guideType?: string;
    resourceId?: string;
    waitMs?: number;
    maxWidth?: number;
  } = {}
): Promise<ScreenshotResult> {
  return withUiLock(() => captureLogosPanelUnlocked(panelType, options));
}

async function captureLogosPanelUnlocked(
  panelType: CaptureToolType,
  options: {
    reference?: string;
    guideType?: string;
    resourceId?: string;
    waitMs?: number;
    maxWidth?: number;
  } = {}
): Promise<ScreenshotResult> {
  // macOS captures via screencapture; Windows via a PowerShell PrintWindow
  // helper. No other platforms are supported.
  if (process.platform !== "darwin" && process.platform !== "win32") {
    return {
      success: false,
      error: "capture_panel_screenshot supports macOS and Windows only.",
    };
  }

  // 1. Check Logos is running
  const running = await isLogosRunning();
  if (!running) {
    return {
      success: false,
      error: "Logos is not running. Please start Logos Bible Software first.",
    };
  }

  // 2. Build navigation URL. A Factbook name is first resolved to its
  // knowledge-base ID through Logos's own index.
  let navOptions = options;
  if (panelType === "factbook" && options.reference && !isKnowledgeId(options.reference)) {
    const resolution = resolveKnowledgeId(options.reference);
    if (resolution.status === "resolved") {
      navOptions = { ...options, reference: resolution.entry.id };
    } else if (resolution.status === "ambiguous") {
      const ids = resolution.matches.map((m) => m.id).join(", ");
      return { success: false, error: `"${options.reference}" matches several Factbook entries (${ids}); pass one of these IDs as the reference.` };
    } else if (resolution.status === "not_found") {
      return { success: false, error: `No Factbook entry named "${options.reference}".` };
    } else {
      return { success: false, error: resolution.message };
    }
  }
  // Likewise a topic name for a topic-style guide ("Topic Guide" on
  // "Sabbath"); Bible references pass through untouched.
  if (panelType === "guide" && options.reference && options.guideType && !isKnowledgeId(options.reference)) {
    const resolution = resolveGuideTarget(options.guideType, options.reference);
    if (resolution.status === "resolved") {
      navOptions = { ...options, reference: resolution.entry.id };
    } else if (resolution.status === "ambiguous") {
      const ids = resolution.matches.map((m) => m.id).join(", ");
      return { success: false, error: `"${options.reference}" matches several entries (${ids}); pass one of these IDs as the reference.` };
    } else if (resolution.status === "not_found") {
      return { success: false, error: `No ${options.guideType} subject named "${options.reference}".` };
    } else if (resolution.status !== "bible") {
      return { success: false, error: resolution.message };
    }
  }
  let nav: NavigationUrl;
  try {
    nav = buildNavigationUrl(panelType, navOptions);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { success: false, error: msg };
  }

  // 3. Open the URL to navigate Logos
  const navResult = await openUrl(nav.url);
  if (!navResult.success) {
    return { success: false, error: `Failed to open URL: ${navResult.error}` };
  }

  // 4. Wait for content to render
  const waitMs = Math.min(options.waitMs ?? DEFAULT_CAPTURE_WAIT_MS, MAX_CAPTURE_WAIT_MS);
  await new Promise((resolve) => setTimeout(resolve, waitMs));

  const maxWidth = options.maxWidth ?? DEFAULT_MAX_WIDTH;

  // 5. (Windows) Capture, read, and clean up via the PowerShell helper —
  // downscaling happens inside the helper.
  if (process.platform === "win32") {
    const tempPath = join(SCREENSHOT_TEMP_DIR, `logos-mcp-capture-${Date.now()}.png`);
    try {
      const meta = await captureWindowWindows(tempPath, maxWidth);
      const imageBuffer = await readFile(tempPath);
      return {
        success: true,
        imageBase64: imageBuffer.toString("base64"),
        description: nav.description,
        bounds: { x: meta.x, y: meta.y, width: meta.width, height: meta.height },
      };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return { success: false, error: `Screenshot capture failed: ${msg}` };
    } finally {
      await unlink(tempPath).catch(() => {});
    }
  }

  // 5. (macOS) Find the Logos window
  let mainWindow: LogosWindow | null;
  try {
    mainWindow = await getMainWindow();
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return {
      success: false,
      error: `Failed to find Logos window: ${msg}. Ensure Screen Recording permission is granted.`,
    };
  }

  if (!mainWindow) {
    return {
      success: false,
      error: "No Logos window found on screen. Is Logos visible?",
    };
  }

  // 6. Capture the window
  const timestamp = Date.now();
  const tempPath = join(SCREENSHOT_TEMP_DIR, `logos-mcp-capture-${timestamp}.png`);

  try {
    await execFileAsync("screencapture", [
      "-x",
      "-l", String(mainWindow.windowID),
      tempPath,
    ]);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { success: false, error: `Screenshot capture failed: ${msg}` };
  }

  if (!existsSync(tempPath)) {
    return { success: false, error: "Screenshot file was not created" };
  }

  // 7. Downscale if oversized, read to base64, and clean up
  await maybeDownscale(tempPath, maxWidth);

  try {
    const imageBuffer = await readFile(tempPath);
    const imageBase64 = imageBuffer.toString("base64");

    return {
      success: true,
      imageBase64,
      description: nav.description,
      bounds: {
        x: mainWindow.x,
        y: mainWindow.y,
        width: mainWindow.width,
        height: mainWindow.height,
      },
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { success: false, error: `Failed to read screenshot: ${msg}` };
  } finally {
    await unlink(tempPath).catch(() => {});
  }
}
