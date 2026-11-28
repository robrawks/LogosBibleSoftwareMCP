import { execFile } from "child_process";
import { promisify } from "util";
import { mkdirSync, writeFileSync } from "fs";
import { HELPER_CACHE_DIR, DISPATCH_HELPER, RESTORE_FOCUS } from "../config.js";
import type { LogosCommandResult } from "../types.js";

const execFileAsync = promisify(execFile);

// Launching and "is Logos running" checks only; links are built in
// logos-urls.ts.

// On Windows, Logos/Verbum brings itself to the foreground whenever its URL
// protocol is invoked, yanking focus from whatever the user is doing. This
// helper dispatches the URL, waits for that self-activation to settle, and
// then hands focus back to the window that had it. Trade-off: the app still
// flashes briefly, and keystrokes typed in that sub-second window could land
// in Logos.
const PS_DISPATCH_SOURCE = `
param([Parameter(Mandatory=$true)][string]$Url)
$ErrorActionPreference = "Stop"
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class LogosMcpFocus {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
}
"@
$before = [LogosMcpFocus]::GetForegroundWindow()
$beforePid = 0
[void][LogosMcpFocus]::GetWindowThreadProcessId($before, [ref]$beforePid)
$beforeName = ""
try { $beforeName = (Get-Process -Id $beforePid -ErrorAction Stop).ProcessName } catch {}
Start-Process $Url
# When the user was already in Logos/Verbum (or nothing had focus), leave
# focus alone.
if ($before -ne [IntPtr]::Zero -and $beforeName -notmatch "^(Logos|Verbum)$") {
  Start-Sleep -Milliseconds 700  # restoring before self-activation settles gets overridden
  for ($i = 0; $i -lt 5; $i++) {
    if ([LogosMcpFocus]::GetForegroundWindow() -ne $before) {
      # An Alt-key tap lifts the SetForegroundWindow restriction that
      # normally stops background processes from re-assigning focus.
      [LogosMcpFocus]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
      [void][LogosMcpFocus]::SetForegroundWindow($before)
      [LogosMcpFocus]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
    }
    Start-Sleep -Milliseconds 200
    if ([LogosMcpFocus]::GetForegroundWindow() -eq $before) { break }
  }
}
exit 0
`;

export async function openUrl(url: string): Promise<LogosCommandResult> {
  try {
    if (process.platform === "win32") {
      let dispatched = false;
      if (RESTORE_FOCUS) {
        try {
          // Rewritten on every dispatch (tiny file) so a stale cached copy
          // can never outlive a server upgrade.
          mkdirSync(HELPER_CACHE_DIR, { recursive: true, mode: 0o700 });
          writeFileSync(DISPATCH_HELPER, PS_DISPATCH_SOURCE);
          await execFileAsync("powershell.exe", [
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy", "Bypass",
            "-File", DISPATCH_HELPER,
            "-Url", url,
          ]);
          dispatched = true;
        } catch {
          // PowerShell unavailable or helper failed — fall through and
          // dispatch without focus restore.
        }
      }
      if (!dispatched) {
        // rundll32 takes the URL as one argument, avoiding cmd.exe mangling
        // the `&` in query strings that `start` would require escaping for.
        await execFileAsync("rundll32", ["url.dll,FileProtocolHandler", url]);
      }
    } else {
      await execFileAsync("open", [url]);
    }
    return { success: true, command: url };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { success: false, command: url, error: msg };
  }
}

// Build a link and hand it to the OS. A builder error (e.g. an unparseable
// reference) comes back as a failed result, the same as a launch failure.
export async function launchLogosUrl(build: () => string): Promise<LogosCommandResult> {
  let url: string;
  try {
    url = build();
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { success: false, command: "", error: msg };
  }
  return openUrl(url);
}

export async function isLogosRunning(): Promise<boolean> {
  try {
    if (process.platform === "win32") {
      // Verbum is Logos's Catholic edition — same data layout and URL
      // schemes, but the process is Verbum.exe.
      for (const image of ["Logos.exe", "Verbum.exe"]) {
        const { stdout } = await execFileAsync("tasklist", [
          "/FI",
          `IMAGENAME eq ${image}`,
          "/NH",
        ]);
        if (stdout.toLowerCase().includes(image.toLowerCase())) {
          return true;
        }
      }
      return false;
    }
    const { stdout } = await execFileAsync("osascript", [
      "-e",
      'tell application "System Events" to (name of processes) contains "Logos" or (name of processes) contains "Verbum"',
    ]);
    return stdout.trim() === "true";
  } catch {
    return false;
  }
}
