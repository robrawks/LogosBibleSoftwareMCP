import { SOCRATIC_BIBLE_STUDY } from "./socratic-bible-study.js";

// The Socratic Bible Study began as a Claude Code agent, which only Claude
// Code run inside this repository can load. Serving its method from the
// server brings the same study to every client that has the tools: as a tool
// result when the user asks to be led through a passage, and as a prompt in
// clients that list prompts.

/** Name of the tool and of the prompt that hand out the method. */
export const SOCRATIC_TOOL_NAME = "start_socratic_bible_study";
export const SOCRATIC_PROMPT_NAME = "socratic_bible_study";

/**
 * The instructions for leading a Socratic study, opened with what to study.
 *
 * @param passage - Passage or topic the user named, if any.
 * @returns The opening line followed by the full method.
 */
export function socraticStudyText(passage?: string): string {
  const subject = passage?.trim();
  const opening = subject
    ? `Lead a Socratic Bible study on: ${subject}.`
    : "Lead a Socratic Bible study. Start by asking what the student would like to study.";
  return (
    `${opening} Take the role described below and keep to its method for the rest of the conversation: ` +
    "guide with questions, one or two at a time, and use the Logos tools when they serve the dialogue.\n\n" +
    SOCRATIC_BIBLE_STUDY
  );
}
