/**
 * Our own opening words in place of Pi's, which name Pi and list the paths of its manuals on this computer. The rules
 * Pi writes for each tool stay. test/budget.test.ts holds all of it to a limit.
 *
 * Two ideas wait for a paired test, because nothing shows yet that they help here. A rule to print no more than needed
 * would be one more line in RULES. A line about the work so far (steps, tokens, minutes) after each step's last tool
 * result would be a "context" handler in this file: it changes the request only, not the chat on screen.
 */
import { readFileSync } from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { skillList } from "../tools/skills.ts";

/** In a chat. The rule about what is unclear is decided and stands here only. Nothing changes this text while a chat goes on. */
const OPENING =
  "You're RobinCLI, a terminal coding agent. Finish the task and summarize changes plainly. " +
  "Resolve minor ambiguities and mention assumptions. Ask only when files leave a consequential choice open.";
/** With -p. From oppi (Apache-2.0, huggingface/oppi at 69332e8, extension/oppi.ts), the harness that leads the public board. */
const ALONE = "You are RobinCLI, an autonomous coding agent working in a terminal. No one will answer questions: work until the task is fully done, verify the result, then reply with a short summary.";
/** For a paired run with and without the rule about calls in one step: ROBIN_TOGETHER=off leaves it out. */
const together = process.env.ROBIN_TOGETHER !== "off";
const RULES = [
  "Read before editing. Match existing style. Make only necessary changes.",
  "Run project checks after changes and report failures.",
  // A replay of ten steps needed five. Whether models obey is what the paired run is for.
  ...(together ? ["Make independent calls in the same step."] : []),
  "Check paths before recursive deletion. Never delete or move outside the project.",
  "Commit or push only when asked.",
  // Models write for Linux: `sed -i s/a/b/ a.txt` fails on a Mac.
  ...(process.platform === "darwin" ? ["On macOS sed and date are BSD's, and timeout is missing."] : []),
];
/** Somebody who asked for a page wants to see it. In a folder that nobody has vouched for the command is a question first. */
const SHOW = "After making a new HTML page, open it for the user.";

/**
 * The day, by this computer's clock and time zone. It stands with the project's own part, after the instructions, which all
 * chats share. When it changes, Pi adds the new one at the end of the chat (steady.ts), and what was sent stays as it was.
 */
export const today = (now = new Date()): string => `Today is ${now.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}.`;

/** ROBINCODE_CLOCK names a file with the time to take for now, so a test can move to another day. */
const now = (): Date => (process.env.ROBINCODE_CLOCK ? new Date(readFileSync(process.env.ROBINCODE_CLOCK, "utf8").trim()) : new Date());

export function prompt(pi: ExtensionAPI): void {
  pi.on("before_agent_start", (event, ctx) => {
    const options = event.systemPromptOptions;
    // Pi's shell rule about its own variables and edit's repeated oldText text would only take up room.
    const forTools = options.selectedTools.flatMap((tool) => options.toolGuidelines[tool] ?? []).filter((rule) => !rule.includes("PI_*") && !rule.includes("edits[].oldText"));
    options.customPrompt = ctx.hasUI ? OPENING : ALONE;
    options.sections.rules = [...new Set([...RULES, ...(ctx.mode === "tui" ? [SHOW] : []), ...forTools])].map((rule) => `- ${rule}`).join("\n");
    const skills = options.skills.filter((skill) => !skill.disableModelInvocation);
    options.skills = [];
    if (skills.length) options.sections.skills = skillList(skills);
    options.sections.date = today(now());
  });
}
