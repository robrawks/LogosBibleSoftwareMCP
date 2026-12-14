/**
 * panel-text-windows.ts
 *
 * Reads the text of Logos/Verbum book panels on Windows through UI
 * Automation, the interface screen readers use. Unlike the macOS reader it
 * needs no mouse, keyboard or clipboard to read: each book panel is an Edit
 * element of class "Document" whose value is the text on screen (plus a little
 * beyond it), and its nearest TabItem ancestor names the book. Verified on
 * Verbum 55 (Windows 11, 2026-12-09) with Bibles and commentaries, including
 * Greek, with the window behind others and while minimized.
 *
 * Reading further than one screen does take the keyboard briefly: Page Down
 * only scrolls while Logos is the foreground window, so the helper focuses
 * the panel through UI Automation (which brings Logos forward), posts Page
 * Down to that window, and afterwards hands focus back to the window that had
 * it, as the link dispatcher does. Setting the scroll bar's value, or posting
 * a mouse wheel, does not move the view.
 *
 * Guides (Passage Guide, Bible Word Study, ...) are embedded web pages and
 * expose no text this way.
 */

import { execFile } from "child_process";
import { promisify } from "util";
import { decodeHelperLines, encodePowerShellCommand } from "./screenshot-capture.js";
import type { PanelSelector } from "./panel-text.js";
import { RESTORE_FOCUS } from "../config.js";

const execFileAsync = promisify(execFile);

/** One book panel as UI Automation reports it. */
export interface WindowsPane {
  /** Handle of the top-level window that holds the panel. */
  hwnd: string;
  /** Title of that window. */
  window: string;
  /** Whether that window is the process's main window. */
  isMain: boolean;
  /** The window's place in front-to-back order among Logos windows (0 = frontmost). */
  z?: number;
  /** Position of the panel's Document among the window's Documents. */
  index: number;
  /** Name of the tab the panel belongs to: the book's title, or for a parallel tab "Title | Abbr, Abbr". */
  tab: string;
  /** Panel position and size in screen pixels; null when the window is minimized. */
  rect: { x: number; y: number; w: number; h: number } | null;
  /** The text the panel exposes: what is on screen, and a little beyond. */
  text: string;
  /** The reference at the top of the panel, from its tab's navigation box ("Revelation 12:13"), when Logos exposes it. */
  location?: string | null;
  /** Where the panel is in the book's outline, from its locator bar ("G › Galatia › I. Galatia Proper"), when shown. */
  section?: string | null;
}

/** Wait after each Page Down before reading the panel again. */
export const PAGE_WAIT_MS = (() => {
  const n = Number(process.env.LOGOS_PAGE_WAIT_MS);
  return Number.isFinite(n) && n >= 200 && n <= 10000 ? n : 900;
})();

// Shared by both scripts: top-level windows of the Logos/Verbum process, and
// the Documents inside a window with the tab each belongs to. Each result is
// printed as one Base64 line of UTF-8 JSON (see decodeHelperLines).
const PS_COMMON = `
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class LogosMcpPanels {
  private delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] private static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  public static List<IntPtr> TopWindows(int pid) {
    var o = new List<IntPtr>();
    EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p); if (p == (uint)pid && IsWindowVisible(h)) o.Add(h); return true; }, IntPtr.Zero);
    return o;
  }
  public static uint ProcessOf(IntPtr h) { uint p; GetWindowThreadProcessId(h, out p); return p; }
}
"@
[void][LogosMcpPanels]::SetProcessDPIAware()
$AE = [System.Windows.Automation.AutomationElement]
$walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
$docCondition = New-Object System.Windows.Automation.AndCondition(
  (New-Object System.Windows.Automation.PropertyCondition($AE::ClassNameProperty, "Document")),
  (New-Object System.Windows.Automation.PropertyCondition($AE::ControlTypeProperty, [System.Windows.Automation.ControlType]::Edit)))
function Write-Result($value) {
  $json = ConvertTo-Json $value -Depth 5 -Compress
  [Console]::Out.WriteLine([Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($json)))
}
function Get-LogosProcess {
  @(Get-Process -Name Logos, Verbum -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero })[0]
}
function Get-Documents($hwnd) {
  $AE::FromHandle($hwnd).FindAll([System.Windows.Automation.TreeScope]::Descendants, $docCondition)
}
function Get-PaneText($doc) {
  $doc.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value
}
function Get-TabName($doc) {
  $node = $walker.GetParent($doc)
  for ($i = 0; $i -lt 40 -and $node -ne $null; $i++) {
    if ($node.Current.ClassName -eq "TabItem") { return $node.Current.Name }
    $node = $walker.GetParent($node)
  }
  ""
}
# Each book tab's toolbar has a "Navigation Box" showing the reference at the
# top of the panel ("Revelation 12:13"), live as the panel scrolls; its text
# is a static-text node inside the box. Returns tab name -> reference.
$navCondition = New-Object System.Windows.Automation.PropertyCondition($AE::NameProperty, "Navigation Box")
$staticCondition = New-Object System.Windows.Automation.PropertyCondition($AE::ClassNameProperty, "CefAccessibilityNode:staticText")
function Get-TabLocations($hwnd) {
  $locations = @{}
  foreach ($box in $AE::FromHandle($hwnd).FindAll([System.Windows.Automation.TreeScope]::Descendants, $navCondition)) {
    $label = $box.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $staticCondition)
    if ($label -and $label.Current.Name) { $locations[(Get-TabName $box)] = $label.Current.Name.Trim() }
  }
  $locations
}
# The locator bar above a book shows where the panel is in the book's outline,
# e.g. "G", "Galatia", "I. Galatia Proper" in a dictionary: list items next to
# its "Close Locator Pane" button. Returns tab name -> "G › Galatia › …".
$locatorCondition = New-Object System.Windows.Automation.PropertyCondition($AE::NameProperty, "Close Locator Pane")
$itemCondition = New-Object System.Windows.Automation.PropertyCondition($AE::ClassNameProperty, "ListBoxItem")
function Get-TabSections($hwnd) {
  $sections = @{}
  foreach ($button in $AE::FromHandle($hwnd).FindAll([System.Windows.Automation.TreeScope]::Descendants, $locatorCondition)) {
    $bar = $walker.GetParent($button)
    if ($bar -eq $null) { continue }
    $names = @($bar.FindAll([System.Windows.Automation.TreeScope]::Descendants, $itemCondition) | ForEach-Object { $_.Current.Name.Trim() } | Where-Object { $_ })
    if ($names.Count -gt 0) { $sections[(Get-TabName $button)] = ($names -join " › ") }
  }
  $sections
}
`;

const PS_LIST = `${PS_COMMON}
$proc = Get-LogosProcess
$panes = @()
$tabs = @()
$tabCondition = New-Object System.Windows.Automation.PropertyCondition($AE::ClassNameProperty, "TabItem")
if ($proc) {
  $windows = [LogosMcpPanels]::TopWindows($proc.Id)
  # The main window's title is the product name and layout ("Verbum Max - ...");
  # a floating window is titled after its tab. Process.MainWindowHandle can
  # name a floating window, so it is only the fallback.
  $mainHwnd = $proc.MainWindowHandle
  foreach ($h in $windows) { if ($AE::FromHandle($h).Current.Name -match "^(Logos|Verbum)\\b") { $mainHwnd = $h; break } }
  $z = 0
  foreach ($h in $windows) {
    $title = $AE::FromHandle($h).Current.Name
    foreach ($t in $AE::FromHandle($h).FindAll([System.Windows.Automation.TreeScope]::Descendants, $tabCondition)) { $tabs += $t.Current.Name }
    $locations = Get-TabLocations $h
    $sections = Get-TabSections $h
    $i = 0
    foreach ($doc in (Get-Documents $h)) {
      $r = $doc.Current.BoundingRectangle
      $rect = $null
      if (-not [double]::IsInfinity($r.Width) -and $r.Width -gt 0 -and $r.X -gt -30000) { $rect = @{ x = [int]$r.X; y = [int]$r.Y; w = [int]$r.Width; h = [int]$r.Height } }
      $panes += @{ hwnd = [string][int64]$h; window = $title; isMain = ($h -eq $mainHwnd); z = $z; index = $i; tab = ($tabName = Get-TabName $doc); location = $locations[$tabName]; section = $sections[$tabName]; rect = $rect; text = (Get-PaneText $doc) }
      $i++
    }
    $z++
  }
}
Write-Result @{ panes = $panes; tabs = $tabs }
exit 0
`;

// Reads one pane screen by screen. Inputs come through the environment:
// LOGOS_MCP_HWND, LOGOS_MCP_INDEX, LOGOS_MCP_PAGES, LOGOS_MCP_WAIT_MS,
// LOGOS_MCP_RESTORE ("1" to hand focus back afterwards).
const PS_PAGE = `${PS_COMMON}
$hwnd = [IntPtr][int64]$env:LOGOS_MCP_HWND
$index = [int]$env:LOGOS_MCP_INDEX
$pages = [int]$env:LOGOS_MCP_PAGES
$wait = [int]$env:LOGOS_MCP_WAIT_MS
$proc = Get-LogosProcess
$before = [LogosMcpPanels]::GetForegroundWindow()
$beforeIsLogos = $proc -and ([LogosMcpPanels]::ProcessOf($before) -eq [uint32]$proc.Id)
$texts = @()
$stoppedAtEnd = $false
$error1 = ""
try {
  $docs = Get-Documents $hwnd
  if ($index -ge $docs.Count) { throw "The panel is no longer open." }
  $texts += (Get-PaneText $docs[$index])
  for ($p = 1; $p -lt $pages; $p++) {
    $docs = Get-Documents $hwnd
    if ($index -ge $docs.Count) { break }
    $doc = $docs[$index]
    $doc.SetFocus()
    Start-Sleep -Milliseconds 150
    [void][LogosMcpPanels]::PostMessage($hwnd, 0x100, [IntPtr]0x22, [IntPtr]0x01510001)
    Start-Sleep -Milliseconds 40
    [void][LogosMcpPanels]::PostMessage($hwnd, 0x101, [IntPtr]0x22, [IntPtr]([int64]0xC1510001 - 0x100000000))
    Start-Sleep -Milliseconds $wait
    $text = Get-PaneText ((Get-Documents $hwnd)[$index])
    if ($text -eq $texts[$texts.Count - 1]) {
      # Unchanged: either the end of the article or a slow repaint. Look once more.
      Start-Sleep -Milliseconds $wait
      $text = Get-PaneText ((Get-Documents $hwnd)[$index])
      if ($text -eq $texts[$texts.Count - 1]) { $stoppedAtEnd = $true; break }
    }
    $texts += $text
  }
} catch {
  $error1 = $_.Exception.Message
} finally {
  if ($pages -gt 1 -and $env:LOGOS_MCP_RESTORE -eq "1" -and $before -ne [IntPtr]::Zero -and -not $beforeIsLogos) {
    for ($i = 0; $i -lt 5; $i++) {
      if ([LogosMcpPanels]::GetForegroundWindow() -eq $before) { break }
      # An Alt tap lifts the restriction on a background process giving focus away.
      [LogosMcpPanels]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
      [void][LogosMcpPanels]::SetForegroundWindow($before)
      [LogosMcpPanels]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
      Start-Sleep -Milliseconds 200
    }
  }
}
$endLocation = $null
$endSection = $null
try { $endLocation = (Get-TabLocations $hwnd)[$env:LOGOS_MCP_TAB] } catch { }
try { $endSection = (Get-TabSections $hwnd)[$env:LOGOS_MCP_TAB] } catch { }
Write-Result @{ texts = $texts; stoppedAtEnd = $stoppedAtEnd; error = $error1; endLocation = $endLocation; endSection = $endSection }
exit 0
`;

async function runScript(script: string, env: Record<string, string> = {}): Promise<unknown> {
  const { stdout } = await execFileAsync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encodePowerShellCommand(script)],
    { env: { ...process.env, ...env }, maxBuffer: 32 * 1024 * 1024, timeout: 120_000 }
  );
  const line = decodeHelperLines(stdout)[0];
  if (!line) throw new Error("The Windows panel reader returned nothing.");
  return JSON.parse(line);
}

/** Every book panel in every Logos/Verbum window, in UI Automation order. */
export async function listWindowsPanes(): Promise<WindowsPane[]> {
  return (await listWindowsPanels()).panes;
}

/** The book panels, and the names of every open tab (selected or not) in every window. */
export async function listWindowsPanels(): Promise<{ panes: WindowsPane[]; tabs: string[] }> {
  const result = (await runScript(PS_LIST)) as { panes?: WindowsPane[] | WindowsPane; tabs?: string[] | string };
  const list = <T>(v: T[] | T | undefined): T[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
  return { panes: list(result.panes), tabs: list(result.tabs) };
}

/**
 * Cautions for a read_resource_at result: when Logos did not confirm the
 * open (the panel may still show another place), and, unless the link visibly
 * moved the panel read, when more than one open tab carries the book's title
 * (it may be open twice, or another book may share the title).
 *
 * @param status - The open confirmation's status.
 * @param tabs - Names of all open tabs.
 * @param resource - The requested book's titles.
 * @param linkMovedPanel - Whether the panel read is one the link opened or moved.
 * @returns Caution lines; empty when there is nothing to warn about.
 */
export function readCautions(
  status: string,
  tabs: string[],
  resource: { title: string; abbreviatedTitle?: string | null },
  linkMovedPanel = false
): string[] {
  const cautions: string[] = [];
  // A panel the link visibly opened or moved is better evidence than the
  // history row, which Logos sometimes writes late or not at all.
  if (!linkMovedPanel && !["confirmed", "already_open", "seen_before"].includes(status)) {
    cautions.push("Caution: Logos did not confirm opening the resource at this place, so the panel may still show another place in it.");
  }
  const sameTitle = tabs.filter((t) => tabShowsResource(t, resource)).length;
  if (sameTitle > 1 && !linkMovedPanel) {
    cautions.push(`Caution: ${sameTitle} open tabs are titled like "${resource.title}" (the book may be open twice, or another book may share the title), so this panel may not be the requested one.`);
  }
  return cautions;
}

// ─── Pure helpers (unit-tested) ─────────────────────────────────────────────

/** Panes in reading order: the main window first, then left to right. */
export function orderPanes(panes: WindowsPane[]): WindowsPane[] {
  return [...panes].sort((a, b) => {
    if (a.isMain !== b.isMain) return a.isMain ? -1 : 1;
    if (a.hwnd !== b.hwnd) return a.hwnd < b.hwnd ? -1 : 1;
    // A minimized window reports no positions; its panes keep tree order.
    if (!a.rect || !b.rect) return a.index - b.index;
    return a.rect.x !== b.rect.x ? a.rect.x - b.rect.x : a.rect.y - b.rect.y;
  });
}

/**
 * The pane a selector names. With no selector, the first pane in reading
 * order. "left"/"right" look at the main window's panes; "largest" at all;
 * a number counts panes in reading order from 1 (clamped, as on macOS).
 *
 * @returns The pane, or null when there are none.
 */
export function chooseWindowsPane(panes: WindowsPane[], selector?: PanelSelector): WindowsPane | null {
  const ordered = orderPanes(panes);
  if (ordered.length === 0) return null;
  if (selector === undefined) return ordered[0];
  if (typeof selector === "number") return ordered[Math.min(Math.max(Math.trunc(selector), 1), ordered.length) - 1];
  const main = ordered.filter((p) => p.isMain);
  const pool = main.length > 0 ? main : ordered;
  if (selector === "left") return pool[0];
  if (selector === "right") return pool[pool.length - 1];
  const area = (p: WindowsPane) => (p.rect ? p.rect.w * p.rect.h : 0);
  return ordered.reduce((best, p) => (area(p) > area(best) ? p : best));
}

/**
 * The line saying where the panel is, from its navigation box: the reference
 * at the top of the panel, and after paging the one at the top of the last
 * screen read.
 *
 * @returns The line, or "" when Logos exposed no location.
 */
export function locationLine(start: string | null | undefined, end: string | null | undefined): string {
  if (!start) return "";
  return end && end !== start ? `Location: ${start} to ${end} (top of the first and last screens)` : `Location: ${start}`;
}

/**
 * The line naming the part of the book the panel shows, from its locator bar
 * (the article and its sections in a dictionary, the chapter in a commentary).
 *
 * @returns The line, or "" when the locator bar is hidden.
 */
export function sectionLine(start: string | null | undefined, end: string | null | undefined): string {
  if (!start) return "";
  return end && end !== start ? `Section: ${start} to ${end}` : `Section: ${start}`;
}

/**
 * The note for a book that Logos opened in a panel already showing another
 * book: the earlier book is no longer on screen.
 *
 * @param before - All panes just before the link was sent.
 * @param pane - The pane read.
 * @returns The note, or "" when the panel showed no other book.
 */
export function replacedNote(before: WindowsPane[], pane: WindowsPane): string {
  const was = before.find((b) => b.hwnd === pane.hwnd && b.index === pane.index);
  return was && was.tab !== pane.tab ? `Logos opened it in the panel that showed "${was.tab}", which it replaced.` : "";
}

/**
 * The line saying where a panel's book was last opened, from Logos's history.
 *
 * @param visit - The latest history visit for the book, if any.
 * @returns The line, or null when there is no usable location.
 */
export function lastOpenedLine(visit: { subtitle: string | null; reference?: string | null } | null): string | null {
  const place = visit?.subtitle || visit?.reference;
  return place ? `Last opened at: ${place} (from Logos's history; the panel may have scrolled since)` : null;
}

/** "pane 2 of 3" when the pane's tab shows several books side by side, else "". */
export function paneOfTab(panes: WindowsPane[], pane: WindowsPane): string {
  const same = orderPanes(panes).filter((p) => p.hwnd === pane.hwnd && p.tab === pane.tab);
  if (same.length < 2) return "";
  const at = same.findIndex((p) => p.index === pane.index) + 1;
  return `pane ${at} of ${same.length}`;
}

function norm(s: string): string {
  return s.normalize("NFKC").toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim();
}

/**
 * Whether a tab shows a resource. A single-book tab is named with the book's
 * catalog title; a parallel tab is "Title | Abbr, Abbr" (the main book's
 * title, then the other books' abbreviated titles).
 */
export function tabShowsResource(tab: string, resource: { title: string; abbreviatedTitle?: string | null }): boolean {
  const [main, rest] = tab.split(" | ");
  const title = norm(resource.title);
  if (title && norm(main) === title) return true;
  if (rest === undefined) return false;
  const others = rest.split(", ").map(norm);
  const abbr = resource.abbreviatedTitle ? norm(resource.abbreviatedTitle) : "";
  return others.includes(title) || (abbr !== "" && others.includes(abbr));
}

/**
 * Of the panes showing a book after a link was sent, those the link changed:
 * panes that were not there before, or whose text is different. Logos may
 * open a book in another window or tab group that also holds it, leaving the
 * one that was showing it untouched, so a title match alone can pick a pane
 * still at the old place.
 *
 * @param before - All panes just before the link was sent.
 * @param showing - Panes showing the book now.
 * @returns The panes the link opened or moved; empty when none changed.
 */
export function openedPanes(before: WindowsPane[], showing: WindowsPane[]): WindowsPane[] {
  return showing.filter((p) => {
    const was = before.find((b) => b.hwnd === p.hwnd && b.index === p.index && b.tab === p.tab);
    return !was || was.text !== p.text;
  });
}

/**
 * Of several panes showing a book that a link left unchanged (it was already
 * at that place), those in the Logos window nearest the front: Logos brings
 * the window it navigates forward, so that one most likely holds the place.
 */
export function frontmostPanes(panes: WindowsPane[]): WindowsPane[] {
  const front = Math.min(...panes.map((p) => p.z ?? Number.MAX_SAFE_INTEGER));
  return panes.filter((p) => (p.z ?? Number.MAX_SAFE_INTEGER) === front);
}

/**
 * Joins screens read one after another, dropping what each repeats of the one
 * before. A screen's text runs a little past the bottom of the panel, so the
 * next screen starts inside it; the remainder is appended exactly as the
 * panel gives it, with no separator, since the cut can fall mid-sentence or
 * even mid-word. Screens that share no text are joined with a blank line and
 * reported, because text between them may be missing.
 *
 * @param texts - The screens in order.
 * @param minOverlap - Shortest overlap accepted, in characters.
 * @returns The joined text, and the 1-based numbers of screens that did not
 *   overlap the one before.
 */
export function joinScreens(texts: string[], minOverlap = 40): { text: string; gaps: number[] } {
  const norm = (t: string) => t.replace(/\s+/g, " ").trim();
  let acc = "";
  const gaps: number[] = [];
  texts.forEach((raw, n) => {
    const next = raw.trim();
    if (!next) return;
    if (!acc) {
      acc = next;
      return;
    }
    const a = norm(acc);
    const b = norm(next);
    for (let len = Math.min(a.length, b.length); len >= minOverlap; len--) {
      if (a.endsWith(b.slice(0, len))) {
        // Map the overlap's end onto \`next\` by counting non-space characters.
        let nonSpace = b.slice(0, len).replace(/ /g, "").length;
        let i = 0;
        while (i < next.length && nonSpace > 0) {
          if (!/\s/.test(next[i])) nonSpace--;
          i++;
        }
        acc = acc.trimEnd() + next.slice(i).trimEnd();
        return;
      }
    }
    gaps.push(n + 1);
    acc = `${acc}\n\n${next}`;
  });
  return { text: acc, gaps };
}

/**
 * Marks text that starts inside a sentence or word. The panel's text begins
 * at its top visible line, which can hold the second half of a word broken
 * across lines ("doms" of "king-doms"); a leading ellipsis shows that
 * something comes before, rather than guessing at the cut.
 */
export function markPartialStart(text: string): string {
  return /^\p{Ll}/u.test(text) ? `…${text}` : text;
}

// ─── Reading ────────────────────────────────────────────────────────────────

export interface WindowsReadResult {
  text: string;
  pane: WindowsPane;
  /** e.g. "pane 2 of 2", or "" */
  position: string;
  pages: number;
  requestedPages: number;
  /** True when a Page Down changed nothing: the end of the article. */
  reachedEnd: boolean;
  /** Why fewer screens than requested were read, when it was not the end of the article. */
  note: string;
  /** The reference at the top of the panel before reading, when Logos exposes it. */
  startLocation: string | null;
  /** The same after paging; null when no paging was done or it is not exposed. */
  endLocation: string | null;
  /** Where the panel is in the book's outline before reading, from its locator bar, when shown. */
  startSection: string | null;
  /** The same after paging. */
  endSection: string | null;
  /** The other panes showing, for the reply. */
  others: WindowsPane[];
}

/**
 * Reads a pane: the screen as it is, and with `pages` > 1 that many screens,
 * paging with Page Down. Paging brings Logos forward for a moment; focus is
 * handed back afterwards unless LOGOS_RESTORE_FOCUS is off.
 */
export async function readWindowsPane(panes: WindowsPane[], pane: WindowsPane, pages: number): Promise<WindowsReadResult> {
  let texts = [pane.text];
  let reachedEnd = false;
  let note = "";
  let endLocation: string | null = null;
  let endSection: string | null = null;
  if (pages > 1) {
    const result = (await runScript(PS_PAGE, {
      LOGOS_MCP_HWND: pane.hwnd,
      LOGOS_MCP_INDEX: String(pane.index),
      LOGOS_MCP_PAGES: String(pages),
      LOGOS_MCP_WAIT_MS: String(PAGE_WAIT_MS),
      LOGOS_MCP_RESTORE: RESTORE_FOCUS ? "1" : "0",
      LOGOS_MCP_TAB: pane.tab,
    })) as { texts?: string[] | string; stoppedAtEnd?: boolean; error?: string; endLocation?: string | null; endSection?: string | null };
    endLocation = result.endLocation ?? null;
    endSection = result.endSection ?? null;
    texts = result.texts === undefined ? [] : Array.isArray(result.texts) ? result.texts : [result.texts];
    reachedEnd = result.stoppedAtEnd === true;
    if (result.error) {
      if (texts.length === 0) throw new Error(`Reading the panel failed: ${result.error}`);
      // Paging needs the panel focused, which a minimized window refuses.
      note = /not valid due to the current state/i.test(result.error)
        ? "Only the first screen could be read: Logos is minimized, and paging needs its window restored."
        : `Paging stopped early: ${result.error}`;
    }
  }
  const others = orderPanes(panes).filter((p) => !(p.hwnd === pane.hwnd && p.index === pane.index));
  const joined = joinScreens(texts);
  if (joined.gaps.length > 0) {
    const which = joined.gaps.map((g) => `${g - 1} and ${g}`).join(", ");
    note = [note, `Screens ${which} did not overlap, so some text between them may be missing.`].filter(Boolean).join(" ");
  }
  return {
    text: markPartialStart(joined.text),
    pane,
    position: paneOfTab(panes, pane),
    pages: texts.length,
    requestedPages: pages,
    reachedEnd,
    note,
    startLocation: pane.location ?? null,
    endLocation,
    startSection: pane.section ?? null,
    endSection,
    others,
  };
}

/** Header lines for a Windows read: what was read, from where, and what else is open. */
export function windowsReadHeader(result: WindowsReadResult, lead: string, extra: string[] = []): string {
  const where = result.position ? `, ${result.position}` : "";
  const short =
    result.pages < result.requestedPages
      ? result.reachedEnd
        ? ` (requested ${result.requestedPages}; the panel stopped scrolling, so this is the end of the article)`
        : ` (requested ${result.requestedPages})`
      : "";
  const note = result.note ? `\n${result.note}` : "";
  const others = result.others.length
    ? `\nOther panels showing: ${result.others.map((p) => `"${p.tab}"${paneOfTabSuffix(result, p)}`).join("; ")}`
    : "";
  const lines = [locationLine(result.startLocation, result.endLocation), sectionLine(result.startSection, result.endSection), ...extra].filter(Boolean);
  const more = lines.length ? `\n${lines.join("\n")}` : "";
  return `${lead} — ${result.pages} screen(s)${short}${note}\nPanel: "${result.pane.tab}"${where} in Logos window "${result.pane.window}"${more}${others}\n\n`;
}

function paneOfTabSuffix(result: WindowsReadResult, pane: WindowsPane): string {
  const all = [result.pane, ...result.others];
  const position = paneOfTab(all, pane);
  const where = pane.window !== result.pane.window ? ` in "${pane.window}"` : "";
  return `${position ? ` (${position})` : ""}${where}`;
}
