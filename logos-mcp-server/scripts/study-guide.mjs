// The Socratic Bible Study method lives in one place: the Claude Code agent
// file at .claude/agents/socratic-bible-study.md. The server serves the same
// text to other clients, so it needs a copy it can load without the file.
// These two functions turn the agent file into that copy; a test runs them
// and fails when the copy in src/prompts has fallen behind.
//
//   npm run sync-study     rewrites src/prompts/socratic-bible-study.ts

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
export const AGENT_FILE = join(root, "..", ".claude", "agents", "socratic-bible-study.md");
export const MODULE_FILE = join(root, "src", "prompts", "socratic-bible-study.ts");

/**
 * The study method as served by the server: the agent file without its
 * Claude Code front matter, and with tools named as other clients see them
 * ("get_bible_text", not "mcp__logos__get_bible_text").
 */
export function studyGuideFromAgent(markdown) {
  const text = markdown.replace(/\r\n/g, "\n");
  const body = text.startsWith("---\n") ? text.slice(text.indexOf("\n---\n", 4) + 5) : text;
  return body.replace(/mcp__logos__/g, "").trim() + "\n";
}

/** The TypeScript module that holds the method. */
export function renderModule(guide) {
  const literal = guide.replace(/\\/g, "\\\\").replace(/`/g, "\\`").replace(/\$\{/g, "\\${");
  return (
    "// Generated from .claude/agents/socratic-bible-study.md by `npm run sync-study`.\n" +
    "// Do not edit: change the agent file and run the script again.\n\n" +
    "export const SOCRATIC_BIBLE_STUDY = `" + literal + "`;\n"
  );
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  writeFileSync(MODULE_FILE, renderModule(studyGuideFromAgent(readFileSync(AGENT_FILE, "utf8"))));
  console.log(`wrote ${MODULE_FILE}`);
}
