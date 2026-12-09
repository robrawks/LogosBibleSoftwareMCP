import { describe, it, expect } from "vitest";
import {
  orderPanes,
  chooseWindowsPane,
  paneOfTab,
  tabShowsResource,
  joinScreens,
  markPartialStart,
  locationLine,
  sectionLine,
  replacedNote,
  windowsReadHeader,
  readCautions,
  openedPanes,
  frontmostPanes,
  type WindowsPane,
  type WindowsReadResult,
} from "../src/services/panel-text-windows.js";

// Shapes as UI Automation reported them on Verbum 55 (Windows 11, 2026-12-09).
const PARALLEL = "English Standard Version | NA28, LHB, Logos LXX (Rahlfs)";
function pane(over: Partial<WindowsPane>): WindowsPane {
  return {
    hwnd: "100",
    window: "Verbum Max - Rev 14 Predominant Opinion",
    isMain: true,
    index: 0,
    tab: PARALLEL,
    rect: { x: 92, y: 273, w: 1350, h: 1427 },
    text: "",
    ...over,
  };
}
const esv = pane({ index: 0, text: "12 And a great sign appeared in heaven" });
const na28 = pane({ index: 1, rect: { x: 1487, y: 273, w: 1348, h: 1427 }, text: "12 Καὶ σημεῖον μέγα ὤφθη" });
const floating = pane({ hwnd: "200", window: "Bible Word Study", isMain: false, index: 0, tab: "The Book of Revelation", rect: { x: 3000, y: 100, w: 900, h: 2000 } });
const minimized = pane({ hwnd: "100", index: 2, tab: "Revelation", rect: null });

describe("orderPanes", () => {
  it("puts the main window first, then panes left to right", () => {
    expect(orderPanes([floating, na28, esv]).map((p) => p.index + p.hwnd)).toEqual(["0100", "1100", "0200"]);
  });

  it("keeps panes of a minimized window, ordered by their position in the tree", () => {
    expect(orderPanes([minimized, esv]).map((p) => p.index)).toEqual([0, 2]);
  });
});

describe("chooseWindowsPane", () => {
  const all = [floating, na28, esv];

  it("defaults to the first pane in reading order", () => {
    expect(chooseWindowsPane(all)).toBe(esv);
  });

  it("finds left and right among the main window's panes", () => {
    expect(chooseWindowsPane(all, "left")).toBe(esv);
    expect(chooseWindowsPane(all, "right")).toBe(na28);
  });

  it("finds the largest pane anywhere", () => {
    expect(chooseWindowsPane(all, "largest")).toBe(esv);
    expect(chooseWindowsPane([esv, pane({ hwnd: "200", isMain: false, rect: { x: 0, y: 0, w: 2000, h: 2000 } })], "largest")?.hwnd).toBe("200");
  });

  it("counts from 1 in reading order and clamps", () => {
    expect(chooseWindowsPane(all, 2)).toBe(na28);
    expect(chooseWindowsPane(all, 3)).toBe(floating);
    expect(chooseWindowsPane(all, 9)).toBe(floating);
    expect(chooseWindowsPane(all, 0)).toBe(esv);
  });

  it("returns null when nothing is open", () => {
    expect(chooseWindowsPane([])).toBeNull();
  });
});

describe("paneOfTab", () => {
  it("numbers the panes of a parallel tab", () => {
    expect(paneOfTab([na28, esv, floating], esv)).toBe("pane 1 of 2");
    expect(paneOfTab([na28, esv, floating], na28)).toBe("pane 2 of 2");
  });

  it("is empty for a tab with one pane", () => {
    expect(paneOfTab([na28, esv, floating], floating)).toBe("");
  });
});

describe("tabShowsResource", () => {
  const koester = { title: "Revelation: A New Translation with Introduction and Commentary", abbreviatedTitle: "AYB 38A" };

  it("matches a single-book tab by its catalog title", () => {
    expect(tabShowsResource("Revelation: A New Translation with Introduction and Commentary", koester)).toBe(true);
    expect(tabShowsResource("revelation:  a new translation with introduction and commentary ", koester)).toBe(true);
    expect(tabShowsResource("The Book of Revelation", koester)).toBe(false);
  });

  it("does not match a title that only starts the same way", () => {
    expect(tabShowsResource("Revelation", koester)).toBe(false);
    expect(tabShowsResource("Revelation", { title: "Revelation: A New Translation with Introduction and Commentary" })).toBe(false);
  });

  it("matches the main book of a parallel tab by title, and the others by abbreviation", () => {
    expect(tabShowsResource(PARALLEL, { title: "English Standard Version", abbreviatedTitle: "ESV" })).toBe(true);
    expect(tabShowsResource(PARALLEL, { title: "Nestle-Aland Greek New Testament, 28th Edition", abbreviatedTitle: "NA28" })).toBe(true);
    expect(tabShowsResource(PARALLEL, { title: "The Lexham English Bible", abbreviatedTitle: "LEB" })).toBe(false);
  });

  it("treats typographic and straight apostrophes alike", () => {
    expect(tabShowsResource("Priesthood and Temple in John's Apocalypse", { title: "Priesthood and Temple in John’s Apocalypse" })).toBe(true);
  });
});

describe("joinScreens", () => {
  const first = "12:1. And a great sign appeared in heaven. A sign is communication in symbolic form, using images to represent larger realities.";
  const second = "using images to represent larger realities. Here, the woman symbolizes the people of God and the dragon signifies Satan.";

  it("drops what the next screen repeats", () => {
    expect(joinScreens([first, second])).toEqual({
      text: "12:1. And a great sign appeared in heaven. A sign is communication in symbolic form, using images to represent larger realities. Here, the woman symbolizes the people of God and the dragon signifies Satan.",
      gaps: [],
    });
  });

  it("keeps screens that do not overlap, reports them, and skips empty ones", () => {
    expect(joinScreens(["First screen of text.", "", "Second screen of text."])).toEqual({
      text: "First screen of text.\n\nSecond screen of text.",
      gaps: [3],
    });
  });
});

describe("joinScreens at awkward cuts", () => {
  it("adds no line break where the next screen continues mid-sentence", () => {
    const a = "the visions of the Seer are the waters out of which the great historical movements of the age emerge";
    const b = "waters out of which the great historical movements of the age emerge, and the Beast is one of them.";
    expect(joinScreens([a, b]).text).toBe(
      "the visions of the Seer are the waters out of which the great historical movements of the age emerge, and the Beast is one of them."
    );
  });

  it("keeps a word whole when the cut falls inside it", () => {
    const a = "Whatever its origin, the Beast is in all probability t";
    const b = "Beast is in all probability the Empire, viewed as the persecuting power of the age.";
    expect(joinScreens([a, b], 20).text).toBe("Whatever its origin, the Beast is in all probability the Empire, viewed as the persecuting power of the age.");
  });

  it("keeps the line breaks the panel itself has after the overlap", () => {
    const a = "12 And a great sign appeared in heaven: a woman clothed with the sun.\n13 And the dragon";
    const b = "a woman clothed with the sun.\n13 And the dragon stood before the woman.\n14 But the woman was given wings.";
    expect(joinScreens([a, b]).text).toBe(
      "12 And a great sign appeared in heaven: a woman clothed with the sun.\n13 And the dragon stood before the woman.\n14 But the woman was given wings."
    );
  });
});

describe("joinScreens at a heading", () => {
  it("keeps the break before a heading that starts right after the overlap", () => {
    const a = "17 Then the dragon became furious with the woman and went off to make war on the rest of her offspring.";
    const b = "went off to make war on the rest of her offspring.\n\nThe First Beast\n13 And I saw a beast rising out of the sea.";
    expect(joinScreens([a, b]).text).toBe(
      "17 Then the dragon became furious with the woman and went off to make war on the rest of her offspring.\n\nThe First Beast\n13 And I saw a beast rising out of the sea."
    );
  });

  it("keeps a heading that falls inside the overlap", () => {
    const a = "on the rest of her offspring.\nThe First Beast\n13 And I saw a beast";
    const b = "of her offspring.\nThe First Beast\n13 And I saw a beast rising out of the sea, with ten horns.";
    expect(joinScreens([a, b], 20).text).toBe("on the rest of her offspring.\nThe First Beast\n13 And I saw a beast rising out of the sea, with ten horns.");
  });
});

describe("markPartialStart", () => {
  it("marks text that starts with a lower-case letter", () => {
    expect(markPartialStart("doms of the Diadochi")).toBe("…doms of the Diadochi");
    expect(markPartialStart("ἐκ φυλῆς Ἀσὴρ")).toBe("…ἐκ φυλῆς Ἀσὴρ");
  });

  it("leaves headings, verse numbers and capitals alone", () => {
    expect(markPartialStart("The Woman and the Dragon")).toBe("The Woman and the Dragon");
    expect(markPartialStart("12:1. And a great sign")).toBe("12:1. And a great sign");
    expect(markPartialStart("Ἐν ἀρχῇ")).toBe("Ἐν ἀρχῇ");
  });
});

describe("windowsReadHeader", () => {
  const base: WindowsReadResult = {
    text: "",
    pane: esv,
    position: "pane 1 of 2",
    pages: 3,
    requestedPages: 3,
    reachedEnd: false,
    note: "",
    others: [na28],
  };

  it("names the panel, its window and the other panels", () => {
    expect(windowsReadHeader(base, "Read")).toBe(
      `Read — 3 screen(s)\nPanel: "${PARALLEL}", pane 1 of 2 in Logos window "Verbum Max - Rev 14 Predominant Opinion"\nOther panels showing: "${PARALLEL}" (pane 2 of 2)\n\n`
    );
  });

  it("says when the article ended before the requested screens", () => {
    expect(windowsReadHeader({ ...base, pages: 2, requestedPages: 5, reachedEnd: true, others: [] }, "Read")).toContain(
      "2 screen(s) (requested 5; the panel stopped scrolling, so this is the end of the article)"
    );
  });

  it("passes on why paging stopped", () => {
    const header = windowsReadHeader({ ...base, pages: 1, requestedPages: 2, note: "Only the first screen could be read: Logos is minimized, and paging needs its window restored.", others: [] }, "Read");
    expect(header).toContain("1 screen(s) (requested 2)\nOnly the first screen could be read");
  });
});

describe("readCautions", () => {
  const beale = { title: "The Book of Revelation", abbreviatedTitle: "NIGTC Re" };
  const tabs = ["The Book of Revelation", "Revelation: A New Translation with Introduction and Commentary", "The Book of Revelation"];

  it("is quiet when the open was confirmed and the title is unique", () => {
    expect(readCautions("confirmed", ["The Book of Revelation", "Revelation"], beale)).toEqual([]);
    expect(readCautions("already_open", ["The Book of Revelation"], beale)).toEqual([]);
  });

  it("warns when Logos did not confirm the open", () => {
    expect(readCautions("unconfirmed", ["The Book of Revelation"], beale)[0]).toMatch(/did not confirm opening the resource at this place/);
    expect(readCautions("unavailable", [], beale)).toHaveLength(1);
  });

  it("warns when several open tabs carry the title", () => {
    expect(readCautions("confirmed", tabs, beale)).toEqual([
      'Caution: 2 open tabs are titled like "The Book of Revelation" (the book may be open twice, or another book may share the title), so this panel may not be the requested one.',
    ]);
  });
});

describe('openedPanes', () => {
  const mainEsv = pane({ hwnd: '100', index: 0, text: 'The Woman and the Dragon 12 And a great sign' });
  const floatEsv = pane({ hwnd: '200', isMain: false, index: 0, text: 'The Lamb and the 144,000 14 Then I looked' });

  it('picks the pane the link opened in another window, not the one left at the old place', () => {
    expect(openedPanes([mainEsv], [mainEsv, floatEsv])).toEqual([floatEsv]);
  });

  it('picks a pane whose text the link changed', () => {
    const moved = { ...mainEsv, text: 'The Lamb and the 144,000' };
    expect(openedPanes([mainEsv, floatEsv], [moved, floatEsv])).toEqual([moved]);
  });

  it('is empty when the link changed nothing', () => {
    expect(openedPanes([mainEsv, floatEsv], [mainEsv, floatEsv])).toEqual([]);
  });
});

describe('frontmostPanes', () => {
  it('keeps the panes of the Logos window nearest the front', () => {
    const back = pane({ hwnd: '100', z: 1 });
    const front = pane({ hwnd: '200', isMain: false, z: 0 });
    const front2 = pane({ hwnd: '200', isMain: false, index: 1, z: 0 });
    expect(frontmostPanes([back, front, front2])).toEqual([front, front2]);
  });

  it('keeps everything when no order is known', () => {
    expect(frontmostPanes([esv, na28])).toEqual([esv, na28]);
  });
});

describe('windowsReadHeader across windows', () => {
  it('names the window of another panel when it differs from the one read', () => {
    const header = windowsReadHeader(
      { text: '', pane: esv, position: '', pages: 1, requestedPages: 1, reachedEnd: false, note: '', others: [floating] },
      'Read'
    );
    expect(header).toContain('Other panels showing: "The Book of Revelation" in "Bible Word Study"');
  });
});

describe("readCautions when the link moved the panel read", () => {
  it("drops the shared-title caution, since the link showed which panel holds the book", () => {
    expect(readCautions("confirmed", ["The Book of Revelation", "The Book of Revelation"], { title: "The Book of Revelation" }, true)).toEqual([]);
  });
});

describe("locationLine", () => {
  it("gives the reference at the top of the panel", () => {
    expect(locationLine("Revelation 12:13", null)).toBe("Location: Revelation 12:13");
    expect(locationLine("Revelation 13:1", "Revelation 13:1")).toBe("Location: Revelation 13:1");
  });

  it("gives the range when paging moved the panel", () => {
    expect(locationLine("Revelation 12:13", "Revelation 13:3")).toBe(
      "Location: Revelation 12:13 to Revelation 13:3 (top of the first and last screens)"
    );
  });

  it("is empty when Logos exposed no location", () => {
    expect(locationLine(null, "Revelation 13:3")).toBe("");
    expect(locationLine(undefined, undefined)).toBe("");
  });
});

describe("sectionLine", () => {
  it("names the part of the book from the locator bar", () => {
    expect(sectionLine("G › Galatia › I. Galatia Proper", null)).toBe("Section: G › Galatia › I. Galatia Proper");
    expect(sectionLine("ΑΠΟΚΑΛΥΨΙΣ ΙΩΑΝΝΟΥ › Chapter 13", "ΑΠΟΚΑΛΥΨΙΣ ΙΩΑΝΝΟΥ › Chapter 13")).toBe("Section: ΑΠΟΚΑΛΥΨΙΣ ΙΩΑΝΝΟΥ › Chapter 13");
  });

  it("gives both ends when paging crossed into another part", () => {
    expect(sectionLine("G › Galatia › I. Galatia Proper", "G › Galatia › II. The Province")).toBe(
      "Section: G › Galatia › I. Galatia Proper to G › Galatia › II. The Province"
    );
  });

  it("is empty when the locator bar is hidden", () => {
    expect(sectionLine(null, null)).toBe("");
  });
});

describe("replacedNote", () => {
  const swete = pane({ hwnd: "100", index: 0, tab: "The Apocalypse of St. John" });
  const koester = pane({ hwnd: "100", index: 0, tab: "Revelation: A New Translation with Introduction and Commentary" });

  it("says which book the new one replaced in the same panel", () => {
    expect(replacedNote([swete], koester)).toBe('Logos opened it in the panel that showed "The Apocalypse of St. John", which it replaced.');
  });

  it("is empty when the panel showed the same book, or is new", () => {
    expect(replacedNote([koester], koester)).toBe("");
    expect(replacedNote([], koester)).toBe("");
  });
});

describe("readCautions when the link visibly opened the book", () => {
  it("drops the unconfirmed caution too, since the panel change shows the open worked", () => {
    expect(readCautions("unconfirmed", ["The Anchor Yale Bible Dictionary"], { title: "The Anchor Yale Bible Dictionary" }, true)).toEqual([]);
  });
});
