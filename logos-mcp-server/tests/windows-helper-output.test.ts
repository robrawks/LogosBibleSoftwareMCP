import { describe, it, expect } from "vitest";
import { decodeHelperLines } from "../src/services/screenshot-capture.js";

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");

describe("decodeHelperLines", () => {
  it("keeps Greek and Hebrew in a window title", () => {
    expect(decodeHelperLines(`${b64("Bible Word Study | ἀρνίον")}\r\n`)).toEqual(["Bible Word Study | ἀρνίον"]);
    expect(decodeHelperLines(b64("Bible Word Study | חֶסֶד"))).toEqual(["Bible Word Study | חֶסֶד"]);
  });

  it("returns one title per line, for either line ending", () => {
    const out = `${b64("Verbum Max - Rev 14")}\r\n${b64("Passage Guide | 1 Samuel 3:1")}\n`;
    expect(decodeHelperLines(out)).toEqual(["Verbum Max - Rev 14", "Passage Guide | 1 Samuel 3:1"]);
  });

  it("drops empty lines and empty titles", () => {
    expect(decodeHelperLines("")).toEqual([]);
    expect(decodeHelperLines(`\r\n${b64("")}\r\n${b64("   ")}\r\n${b64("ESV")}\r\n`)).toEqual(["ESV"]);
  });

  it("carries the capture helper's JSON, accents included", () => {
    const meta = { title: "Sabiduría 7:1 | λόγος", x: 10, y: 20, width: 1453, height: 865 };
    expect(JSON.parse(decodeHelperLines(b64(JSON.stringify(meta)))[0])).toEqual(meta);
  });
});
