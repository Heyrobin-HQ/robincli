/**
 * What a trusted project adds to a conversation: its rules file (the first of HEYROBIN.md, AGENTS.md, CLAUDE.md and
 * .cursorrules at the root, as desktop/renderer/src/lib/context.ts reads them), and its own slash commands, Markdown
 * prompt files in .heyrobin/commands, beside the person's own in ~/.heyrobin/commands
 * (desktop/renderer/src/lib/project-commands.ts). A command's file is a prompt; it can't grant anything.
 */
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { heyrobinHome } from "../config.ts";
import type { Io } from "../io.ts";
import { FsError, type Workspace } from "./workspace.ts";

export const RULE_FILES = ["HEYROBIN.md", "AGENTS.md", "CLAUDE.md", ".cursorrules"] as const;
export const RULES_CHARS = 8_000;
export const RULES_TAG = "<project-instructions>";

export async function readRules(ws: Workspace): Promise<{ file: string; content: string } | null> {
  for (const file of RULE_FILES) {
    try {
      const data = await ws.read(file);
      if (data.encoding === "utf8" && data.content.trim()) return { file, content: data.content };
    } catch (error) {
      if (!(error instanceof FsError)) throw error;
    }
  }
  return null;
}

export function rulesBlock(rules: { file: string; content: string }): string {
  const content = rules.content.length > RULES_CHARS ? `${rules.content.slice(0, RULES_CHARS)}\n(cut: the file is longer)` : rules.content;
  return `The project's instructions, from ${rules.file} (follow them unless I say otherwise):\n${RULES_TAG}\n${content.trim()}\n</project-instructions>`;
}

export const PLAN_PREFIX = "Plan mode: do not change any files and do not run commands in this turn. Read what you need with the read-only tools, then reply with a short numbered plan (which files change and how), the risks, and any question you need answered. Wait for my go-ahead before you implement it.";

/** The message /init and heyrobin init send (desktop/renderer/src/lib/slash.ts initPrompt). */
export function initPrompt(existing: string | null, notes = ""): string {
  const start = existing === "HEYROBIN.md"
    ? "The project already has HEYROBIN.md: read it first and improve it, keeping what is still true."
    : existing ? `The project already has ${existing}: read it first and carry over what still applies.` : "";
  return [
    "Write a rules file for this project: HEYROBIN.md at the project's root, which HeyRobin reads at the start of every chat.",
    start,
    "First look around with the read-only tools: the README, the package or build manifests (package.json, pyproject.toml, Cargo.toml, go.mod and the like), the scripts that build, test, lint and run it, the folder layout, and a few representative source files.",
    "Then write HEYROBIN.md with write_file, in short Markdown sections: what the project is, in two or three sentences; how to install, build, test and run it, with the exact commands; the layout (the main folders and what lives in them); the conventions the code follows (versions, style, naming, error handling, tests); and what to be careful with. Write only what you saw in the project: no guessed commands and no generic advice. Keep it under about 120 lines, and say in one line what you wrote.",
    notes.trim() ? `Also: ${notes.trim().slice(0, 1_000)}` : "",
  ].filter(Boolean).join("\n\n");
}

export const COMMAND_LIMITS = { bytes: 32_768, count: 100 } as const;
const COMMAND_FILE = /^([a-z0-9-]{1,40})\.md$/;
export const ARGUMENTS = "$ARGUMENTS";

export type PromptCommand = { name: string; hint: string; body: string; from: "project" | "yours" };

/** The front matter's description (or the first line) as the hint; the rest is the prompt. */
export function parseCommand(text: string): { hint: string; body: string } {
  const normalized = text.replace(/\r\n/g, "\n");
  const front = /^---\n([\s\S]*?)\n---\n?/.exec(normalized);
  const body = (front ? normalized.slice(front[0].length) : normalized).trim();
  const described = front ? /^description:\s*(.+)$/m.exec(front[1]!)?.[1]?.trim().replace(/^["']|["']$/g, "") : undefined;
  const hint = (described || body.split("\n")[0] || "").slice(0, 120);
  return { hint, body };
}

export function expandCommand(command: PromptCommand, words: string): string {
  return command.body.includes(ARGUMENTS) ? command.body.split(ARGUMENTS).join(words) : words ? `${command.body}\n\n${words}` : command.body;
}

async function readFolder(dir: string, from: PromptCommand["from"], taken: Set<string>): Promise<PromptCommand[]> {
  const names = await readdir(dir).catch(() => [] as string[]);
  const found: PromptCommand[] = [];
  for (const file of names.sort()) {
    const match = COMMAND_FILE.exec(file);
    if (!match || taken.has(match[1]!) || found.length >= COMMAND_LIMITS.count) continue;
    try {
      const info = await stat(join(dir, file));
      if (!info.isFile() || info.size > COMMAND_LIMITS.bytes) continue;
      const text = await readFile(join(dir, file), "utf8");
      const { hint, body } = parseCommand(text);
      if (!body) continue;
      found.push({ name: match[1]!, hint, body, from });
      taken.add(match[1]!);
    } catch {
      continue;
    }
  }
  return found;
}

/** The project's commands (a trusted folder only), then the person's own; a built-in name wins, then the project's. */
export async function loadCommands(io: Pick<Io, "env">, ws: Workspace | null, builtins: ReadonlySet<string>): Promise<PromptCommand[]> {
  const taken = new Set(builtins);
  const project = ws ? await readFolder(join(ws.root, ".heyrobin", "commands"), "project", taken) : [];
  const yours = await readFolder(join(heyrobinHome(io), "commands"), "yours", taken);
  return [...project, ...yours];
}
