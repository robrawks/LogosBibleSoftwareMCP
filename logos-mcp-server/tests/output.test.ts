import { describe, it, expect } from "vitest";
import { resolveLimit, sanitizeLimit, toJsonText, MAX_JSON_LIMIT } from "../src/utils/output.js";

describe("resolveLimit", () => {
  it("uses the tool default when no limit is given", () => {
    expect(resolveLimit(undefined, 20, undefined)).toBe(20);
    expect(resolveLimit(undefined, 20, "text")).toBe(20);
    expect(resolveLimit(undefined, 20, "json")).toBe(20);
  });

  it("leaves text-mode limits uncapped, as before", () => {
    expect(resolveLimit(5000, 20, "text")).toBe(5000);
  });

  it("caps JSON-mode limits at 1,000", () => {
    expect(MAX_JSON_LIMIT).toBe(1000);
    expect(resolveLimit(5000, 20, "json")).toBe(1000);
    expect(resolveLimit(999, 20, "json")).toBe(999);
  });
});

describe("toJsonText", () => {
  it("pretty-prints with two-space indentation", () => {
    expect(toJsonText({ a: [1] })).toBe('{\n  "a": [\n    1\n  ]\n}');
  });

  it("keeps nulls", () => {
    expect(toJsonText({ title: null })).toBe('{\n  "title": null\n}');
  });
});

describe("sanitizeLimit", () => {
  it("uses the default when no usable number is given", () => {
    expect(sanitizeLimit(undefined, 20)).toBe(20);
    expect(sanitizeLimit(Number.NaN, 20)).toBe(20);
    expect(sanitizeLimit(Number.POSITIVE_INFINITY, 20)).toBe(20);
  });

  it("rounds a fractional limit down, since SQLite rejects one", () => {
    expect(sanitizeLimit(2.9, 20)).toBe(2);
    expect(resolveLimit(2.9, 20, "text")).toBe(2);
  });

  it("uses the default for zero or a negative limit, which some callers send to mean 'no limit'", () => {
    // Not one row: a single result would look like the only one there is.
    expect(sanitizeLimit(0, 20)).toBe(20);
    expect(sanitizeLimit(-1, 20)).toBe(20);
    expect(sanitizeLimit(0.4, 20)).toBe(20);
    expect(resolveLimit(-5, 20, "json")).toBe(20);
    expect(resolveLimit(0, 20, "text")).toBe(20);
  });
});
