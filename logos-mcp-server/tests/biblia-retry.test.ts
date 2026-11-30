import { describe, it, expect, vi, afterEach } from "vitest";

// Biblia answers a burst of simultaneous requests, and a wrong key, with the
// same 403. The client retries once, and stops retrying while the refusals
// persist.
describe("Biblia requests that are refused", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  const ok = () => new Response(JSON.stringify({ bibles: [{ bible: "LEB", title: "Lexham English Bible" }] }), {
    headers: { "content-type": "application/json" },
  });
  const refused = (status = 403) => new Response("<html>403 - Forbidden: Access is denied.</html>", { status });

  async function withResponses(responses: Array<() => Response>) {
    let calls = 0;
    vi.stubEnv("BIBLIA_API_KEY", "test-key");
    vi.stubEnv("LOGOS_BIBLIA_RETRY_MS", "0");
    vi.stubGlobal("fetch", async () => {
      const next = responses[Math.min(calls, responses.length - 1)];
      calls++;
      return next();
    });
    vi.resetModules();
    const api = await import("../src/services/biblia-api.js");
    return { api, calls: () => calls };
  }

  it("retries once and succeeds when the refusal was momentary", async () => {
    const { api, calls } = await withResponses([refused, ok]);
    expect(await api.getAvailableBibles()).toHaveLength(1);
    expect(calls()).toBe(2);
  });

  it("retries a 429 the same way", async () => {
    const { api, calls } = await withResponses([() => refused(429), ok]);
    expect(await api.getAvailableBibles()).toHaveLength(1);
    expect(calls()).toBe(2);
  });

  it("reports a refusal that persists, naming both likely causes", async () => {
    const { api, calls } = await withResponses([refused]);
    await expect(api.getAvailableBibles()).rejects.toThrow(/Biblia refused the request \(403\).*API key may be wrong.*too many requests/);
    expect(calls()).toBe(2);
  });

  it("stops retrying while the refusals continue, and resumes after a success", async () => {
    const { api, calls } = await withResponses([refused, refused, refused, ok, refused, ok]);
    await expect(api.getAvailableBibles()).rejects.toThrow(/refused/); // calls 1-2: retry fails
    await expect(api.getAvailableBibles()).rejects.toThrow(/refused/); // call 3: no retry
    expect(calls()).toBe(3);
    expect(await api.getAvailableBibles()).toHaveLength(1); // call 4 succeeds
    expect(await api.getAvailableBibles()).toHaveLength(1); // calls 5-6: retry is back
    expect(calls()).toBe(6);
  });

  it("does not retry other errors", async () => {
    const { api, calls } = await withResponses([() => new Response("bad passage", { status: 400 })]);
    await expect(api.getAvailableBibles()).rejects.toThrow("Biblia API error 400: bad passage");
    expect(calls()).toBe(1);
  });
});
