import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { join } from "path";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { makeFixtureDirs, createDb, useFixtureDirs, cleanupFixtureDirs, type FixtureDirs } from "./helpers/fixtures.js";
import { CATALOG_SCHEMA } from "./helpers/schemas.js";
import { startServer, callTool } from "./helpers/server.js";

type Catalog = typeof import("../src/services/catalog-reader.js");

// Availability values as found on Verbum 55: 2 licensed, 3 offered for
// purchase, 0 for entries such as personal books, which do open.
const RECORDS = `
  INSERT INTO Records (ResourceId, Type, Title, Availability) VALUES
    ('LLS:29.71.15', 'text.monograph.commentary.bible', 'The Apocalypse of St. John', 2),
    ('LLS:CATHCOMM62MK', 'text.monograph.commentary.bible', 'The Gospel of Mark', 3),
    ('PBB:6f72a13aa97549e9826c4e19a67f703c', 'text.monograph', 'Dead Sea Scrolls Internet Links Index', 0);`;

function catalogFixture(): FixtureDirs {
  const dirs = makeFixtureDirs();
  createDb(join(dirs.catalogDir, "LibraryCatalog", "catalog.db"), `${CATALOG_SCHEMA}${RECORDS}`);
  return dirs;
}

describe("resourceIdProblem", () => {
  let dirs: FixtureDirs;
  let catalog: Catalog;

  beforeAll(async () => {
    dirs = catalogFixture();
    useFixtureDirs(dirs);
    catalog = await import("../src/services/catalog-reader.js");
  });
  afterAll(() => cleanupFixtureDirs(dirs));

  it("accepts a licensed resource and a personal book", () => {
    expect(catalog.resourceIdProblem("LLS:29.71.15")).toBeNull();
    expect(catalog.resourceIdProblem(" LLS:29.71.15 ")).toBeNull();
    expect(catalog.resourceIdProblem("PBB:6f72a13aa97549e9826c4e19a67f703c")).toBeNull();
  });

  it("refuses an ID that is not in the catalog", () => {
    expect(catalog.resourceIdProblem("LLS:SWETEREV")).toBe(
      "`LLS:SWETEREV` is not in your Logos library catalog, so nothing was opened. Find resource IDs with get_library_catalog."
    );
  });

  it("refuses a resource that is only offered for purchase", () => {
    expect(catalog.resourceIdProblem("LLS:CATHCOMM62MK")).toBe(
      '"The Gospel of Mark" (`LLS:CATHCOMM62MK`) is in the catalog but not licensed, so Logos would only show "this book isn\'t available". Nothing was opened.'
    );
  });
});

// The check runs before anything is sent to Logos, so it answers even when
// Logos is not running (as in these tests).
describe("tools that open a resource refuse an unknown ID", () => {
  let dirs: FixtureDirs;
  let client: Client;

  beforeAll(async () => {
    dirs = catalogFixture();
    client = await startServer(dirs);
  }, 30_000);
  afterAll(async () => {
    await client.close();
    cleanupFixtureDirs(dirs);
  });

  it.each([
    ["open_resource", { resource_id: "LLS:SWETEREV", reference: "Revelation 13:1" }],
    ["navigate_passage", { reference: "Revelation 13:1", bible_resource_id: "LLS:SWETEREV" }],
    ["capture_panel_screenshot", { panel_type: "resource", resource_id: "LLS:SWETEREV", reference: "Revelation 13:1" }],
    ["read_resource_at", { resource_id: "LLS:SWETEREV", reference: "Revelation 13:1" }],
  ])("%s", async (tool, args) => {
    const result = await callTool(client, tool, args);
    expect(result.isError).toBe(true);
    expect(result.text).toContain("`LLS:SWETEREV` is not in your Logos library catalog, so nothing was opened.");
  });
  // A licensed ID is not tried here: past the check the tools send a real
  // link, which would open it in a Logos running on the test machine.
});
