/**
 * logos-windows.ts
 *
 * Lists the titles of the open Logos (or Verbum) windows, for get_logos_state
 * and for confirming that a link opened. Reads window titles only; it does
 * not capture, read or copy anything shown inside the windows.
 *
 * macOS: a compiled Objective-C helper calls the CGWindowList API (the only
 * reliable way to see CEF-based windows; AppleScript, Python, JXA and Swift
 * all failed).
 *
 * Windows: a PowerShell helper enumerates the top-level windows of the Logos
 * and Verbum processes.
 */

import { execFile } from "child_process";
import { promisify } from "util";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import { isLogosRunning } from "./logos-app.js";
import { HELPER_CACHE_DIR, WINDOW_HELPER_BIN, WINDOW_HELPER_SRC } from "../config.js";
import type { LogosWindow } from "../types.js";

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
