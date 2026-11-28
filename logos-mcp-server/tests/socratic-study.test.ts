import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "fs";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { makeFixtureDirs, cleanupFixtureDirs, type FixtureDirs } from "./helpers/fixtures.js";
import { startServer, callTool } from "./helpers/server.js";
import { SOCRATIC_BIBLE_STUDY } from "../src/prompts/socratic-bible-study.js";
import { socraticStudyText, SOCRATIC_PROMPT_NAME, SOCRATIC_TOOL_NAME } from "../src/prompts/socratic.js";
// @ts-expect-error plain JavaScript build script, no type declarations
import { AGENT_FILE, MODULE_FILE, studyGuideFromAgent, renderModule } from "../scripts/study-guide.mjs";

const normalize = (s: string) => s.replace(/\r\n/g, "\n");

describe("the server's copy of the Socratic study method", () => {
  it("matches the agent file (run `npm run sync-study` after editing the agent)", () => {
    const expected = renderModule(studyGuideFromAgent(readFileSync(AGENT_FILE, "utf8")));
    expect(normalize(readFileSync(MODULE_FILE, "utf8"))).toBe(expected);
  });

  it("drops the Claude Code front matter and tool-name prefix", () => {
    const guide = studyGuideFromAgent(
      "---\r\nname: x\r\nmodel: opus\r\n---\r\n\r\n# Title\r\n\r\nUse `mcp__logos__get_bible_text` and `mcp__logos__open_guide`.\r\n"
    );
    expect(guide).toBe("# Title\n\nUse `get_bible_text` and `open_guide`.\n");
  });

  it("keeps backticks, backslashes and ${} intact through the generated module", () => {
    const tricky = "A `code` span, a \\ backslash and a ${placeholder}.\n";
    const source = renderModule(tricky);
    const literal = source.slice(source.indexOf("`", source.indexOf("export const")));
    // eslint-disable-next-line no-new-func
    expect(new Function(`return ${literal.trim().replace(/;$/, "")}`)()).toBe(tricky);
  });

  it("holds the whole method", () => {
    expect(SOCRATIC_BIBLE_STUDY).toContain("# Socratic Bible Study Partner");
    expect(SOCRATIC_BIBLE_STUDY).toContain("## Methodology: Four Questioning Layers");
    expect(SOCRATIC_BIBLE_STUDY).toContain("## Guardrails");
    expect(SOCRATIC_BIBLE_STUDY).toContain("`get_bible_text`");
    expect(SOCRATIC_BIBLE_STUDY).not.toContain("mcp__logos__");
    expect(SOCRATIC_BIBLE_STUDY).not.toMatch(/^---/);
  });
});

describe("socraticStudyText", () => {
  it("opens with the passage the user named", () => {
    const text = socraticStudyText("  Psalm 23 ");
    expect(text.startsWith("Lead a Socratic Bible study on: Psalm 23.")).toBe(true);
    expect(text).toContain(SOCRATIC_BIBLE_STUDY);
  });

  it("asks what to study when none was named", () => {
    for (const passage of [undefined, "", "   "]) {
      expect(socraticStudyText(passage).startsWith("Lead a Socratic Bible study. Start by asking what the student would like to study.")).toBe(true);
    }
  });
});

describe("the study over MCP", () => {
  let dirs: FixtureDirs;
  let client: Client;

  beforeAll(async () => {
    dirs = makeFixtureDirs();
    client = await startServer(dirs);
  }, 30_000);
  afterAll(async () => {
    await client.close();
    cleanupFixtureDirs(dirs);
  });

  it("offers a tool whose description says when to call it", async () => {
    const { tools } = await client.listTools();
    const tool = tools.find((t) => t.name === SOCRATIC_TOOL_NAME);
    expect(tool?.description).toMatch(/Call this first when the user asks to be led or guided through a passage/);
    expect(Object.keys(tool?.inputSchema.properties ?? {})).toEqual(["passage"]);
    expect(tool?.inputSchema.required ?? []).toEqual([]);
  });

  it("returns the method from the tool, needing neither Logos nor a Biblia key", async () => {
    const result = await callTool(client, SOCRATIC_TOOL_NAME, { passage: "Romans 8:28-30" });
    expect(result.isError).toBe(false);
    expect(result.text.startsWith("Lead a Socratic Bible study on: Romans 8:28-30.")).toBe(true);
    expect(result.text).toContain("### 1. Observation");
    const bare = await callTool(client, SOCRATIC_TOOL_NAME);
    expect(bare.text).toContain("Start by asking what the student would like to study.");
  });

  it("offers the same method as a prompt", async () => {
    const { prompts } = await client.listPrompts();
    expect(prompts.map((p) => p.name)).toEqual([SOCRATIC_PROMPT_NAME]);
    expect(prompts[0].arguments ?? []).toEqual([]);
    // Works whether or not the client sends an (empty) arguments object.
    for (const request of [{ name: SOCRATIC_PROMPT_NAME }, { name: SOCRATIC_PROMPT_NAME, arguments: {} }]) {
      const prompt = await client.getPrompt(request);
      expect(prompt.messages).toHaveLength(1);
      expect(prompt.messages[0].role).toBe("user");
      expect(prompt.messages[0].content).toEqual({ type: "text", text: socraticStudyText() });
    }
  });
});
