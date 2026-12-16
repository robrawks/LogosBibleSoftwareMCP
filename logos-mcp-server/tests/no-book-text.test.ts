import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { join } from "path";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { makeFixtureDirs, createDb, cleanupFixtureDirs, type FixtureDirs } from "./helpers/fixtures.js";
import { startServer, callTool } from "./helpers/server.js";

// 1.4.0: no tool returns the text of a licensed book or a picture of Logos.
const CLIPPINGS = `
  CREATE TABLE ClippingsDocuments (RowId INTEGER PRIMARY KEY, Title TEXT, IsDeleted INTEGER);
  CREATE TABLE Clippings (RowId INTEGER PRIMARY KEY, DocumentRowId INTEGER, ResourceId TEXT, CreatedDate TEXT,
                          Title BLOB, Content BLOB, Notes BLOB, Tags TEXT);
  INSERT INTO ClippingsDocuments (RowId, Title, IsDeleted) VALUES (1, 'Romans study', 0);
  INSERT INTO Clippings (RowId, DocumentRowId, ResourceId, CreatedDate, Title, Content, Notes, Tags) VALUES
    (1, 1, 'LLS:NIVAC66RO', '2026-12-01T10:00:00Z',
     CAST('<Paragraph><Run Text="Paul and the law"/></Paragraph>' AS BLOB),
     CAST('<Paragraph><Run Text="PUBLISHER EXCERPT TEXT"/></Paragraph>' AS BLOB),
     CAST('<Paragraph><Run Text="Compare Galatians 3"/></Paragraph>' AS BLOB),
     'law');
`;

describe("no book text or screenshots", () => {
  let dirs: FixtureDirs;
  let client: Client;

  beforeAll(async () => {
    dirs = makeFixtureDirs();
    createDb(join(dirs.dataDir, "Documents", "Clippings", "Clippings.db"), CLIPPINGS);
    client = await startServer(dirs);
  }, 30_000);
  afterAll(async () => {
    await client.close();
    cleanupFixtureDirs(dirs);
  });

  it("registers no tool that reads book panels or captures the window", async () => {
    const names = (await client.listTools()).tools.map((t) => t.name);
    for (const removed of ["read_panel_text", "read_resource_at", "capture_panel_screenshot"]) {
      expect(names).not.toContain(removed);
    }
  });

  it("lists clippings without the clipped excerpt", async () => {
    const { text } = await callTool(client, "get_clippings");
    expect(text).toContain("Paul and the law");
    expect(text).toContain("Compare Galatians 3");
    expect(text).not.toContain("PUBLISHER EXCERPT TEXT");
  });

  it("returns no excerpt field in JSON", async () => {
    const { text } = await callTool(client, "get_clippings", { format: "json" });
    const [clipping] = JSON.parse(text);
    expect(clipping).toMatchObject({ resourceId: "LLS:NIVAC66RO", title: "Paul and the law", notes: "Compare Galatians 3", tags: "law" });
    expect(clipping).not.toHaveProperty("content");
    expect(text).not.toContain("PUBLISHER EXCERPT TEXT");
  });
});
