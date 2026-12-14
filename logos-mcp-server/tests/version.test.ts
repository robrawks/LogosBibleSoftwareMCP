import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { SERVER_VERSION } from "../src/config.js";

describe("SERVER_VERSION", () => {
  it("matches package.json, which names the extension file and the release", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    expect(SERVER_VERSION).toBe(pkg.version);
  });
});
