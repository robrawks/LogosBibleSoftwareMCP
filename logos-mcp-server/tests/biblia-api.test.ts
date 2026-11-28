import { describe, it, expect, vi, afterEach } from "vitest";
import { normalizeResultCount } from "../src/services/biblia-api.js";

describe("normalizeResultCount", () => {
  it("uses the reported count when it is a non-negative number", () => {
    expect(normalizeResultCount(42, 5)).toBe(42);
    expect(normalizeResultCount(0, 5)).toBe(0);
  });

  it("falls back to the result length when Biblia reports -1 (unknown total)", () => {
    expect(normalizeResultCount(-1, 5)).toBe(5);
  });

  it("falls back to the result length for null/undefined", () => {
    expect(normalizeResultCount(null, 3)).toBe(3);
    expect(normalizeResultCount(undefined, 3)).toBe(3);
  });
});

describe("normalizeForBiblia", () => {
  it("translates Spanish references to English for the API", async () => {
    const { normalizeForBiblia } = await import("../src/services/biblia-api.js");
    expect(normalizeForBiblia("Romanos 8:28")).toBe("Romans 8:28");
    expect(normalizeForBiblia("1 Co 1:4-9")).toBe("1 Corinthians 1:4-9");
  });
  it("passes through what the parser cannot handle", async () => {
    const { normalizeForBiblia } = await import("../src/services/biblia-api.js");
    expect(normalizeForBiblia("Gen 1:1; Exod 2:1")).toBe("Gen 1:1; Exod 2:1");
  });
});

describe("resolveChapterEnd", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  // Stands in for Biblia's /parse: a verse past the end of the chapter comes
  // back with an empty passage.
  async function withChapterLength(lastVerse: number) {
    vi.stubEnv("BIBLIA_API_KEY", "test-key");
    vi.stubGlobal("fetch", async (input: string | URL) => {
      const passage = new URL(String(input)).searchParams.get("passage") ?? "";
      const verse = Number(passage.split(":")[1]);
      const body = JSON.stringify({ passage: verse <= lastVerse ? passage : "" });
      return new Response(body, { headers: { "content-type": "application/json" } });
    });
    vi.resetModules();
    return import("../src/services/biblia-api.js");
  }

  it("walks down to the chapter's last verse and remembers it", async () => {
    const { resolveChapterEnd } = await withChapterLength(16);
    expect(await resolveChapterEnd("1 Timothy", 3, 20, 15)).toBe(16);
    expect(await resolveChapterEnd("1 Timothy", 3, 30, 14)).toBe(16);
  });

  it("does not take a verse for the chapter's end when the next one was never checked", async () => {
    const { resolveChapterEnd } = await withChapterLength(36);
    // The request failed for another reason (say, an unknown Bible): verse 21
    // exists, but nothing shows the chapter stops there.
    expect(await resolveChapterEnd("John", 3, 21, 16)).toBe(21);
    // A later, genuine overshoot must still find the real end.
    expect(await resolveChapterEnd("John", 3, 39, 34)).toBe(36);
  });
});
