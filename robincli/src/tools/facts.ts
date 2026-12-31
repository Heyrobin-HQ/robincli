/**
 * What must outlive every shortening of a chat, taken from the chat itself and not from a model's summary: what the person
 * said, which files were changed, and which checks still fail. It is worked out anew from the whole chat each time, so
 * nothing wears off however often a chat is shortened. Codex and Kimi Code keep the person's words the same way.
 */
import { asSaid } from "./invocation.ts";
import { patchPaths } from "./patch.ts";

type Part = { type: string; text?: string; id?: string; name?: string; arguments?: Record<string, unknown> };
export type Message = { role: string; content?: unknown; toolCallId?: string; isError?: boolean };

/** About 20,000 tokens, as in Codex. */
const MOST_SAID = 80_000;
const LONG = 8_000;
const textOf = (content: unknown) => (typeof content === "string" ? content : Array.isArray(content) ? (content as Part[]).map((part) => part.text ?? "").join("") : "").trim();
/** A pasted log is worth its two ends. */
const short = (text: string) => (text.length > LONG ? `${text.slice(0, LONG / 2)}\n[... ${text.length - LONG} characters left out ...]\n${text.slice(-LONG / 2)}` : text);

/** `before` is what will be summed up, `all` the whole chat, because a check may have passed since. */
export function facts(before: readonly Message[], all: readonly Message[]): string {
  const said = before.filter(({ role }) => role === "user").map(({ content }) => short(asSaid(textOf(content)))).filter(Boolean);
  // The first message is the task and the last ones are how it stands. What does not fit goes from between them.
  let size = said.join("").length;
  while (size > MOST_SAID && said.length > 2) size -= said.splice(1, 1)[0]!.length;

  const calls = new Map(all.flatMap(({ role, content }) => (role === "assistant" && Array.isArray(content) ? (content as Part[]) : []).filter((part) => part.type === "toolCall").map((part) => [part.id, part])));
  const changed = new Set<string>();
  const failing = new Map<string, string>();
  for (const { role, toolCallId, isError, content } of all) {
    const call = role === "toolResult" ? calls.get(toolCallId) : undefined;
    const { path, command, input } = (call?.arguments ?? {}) as Record<string, string | undefined>;
    if (!isError && path && /^(edit|write)$/.test(call!.name!)) changed.add(path);
    if (!isError && input && call!.name === "apply_patch") for (const file of patchPaths(input)) changed.add(file);
    if (!command) continue;
    // A run that was refused or ran out of time says nothing about the check, so what failed stays failed.
    const failed = isError && /exited with code/.test(textOf(content));
    if (!isError || failed) failing.delete(command);
    if (failed) failing.set(command, textOf(content).split("\n").filter((line) => line.trim()).slice(-6).join("\n"));
  }
  return [
    said.length && `What the user said, word for word, oldest first:\n${said.map((text) => `- ${text}`).join("\n")}`,
    changed.size && `Files changed so far: ${[...changed].slice(-50).join(", ")}`,
    failing.size && `Failed last time and not passed since:\n${[...failing].slice(-3).map(([command, end]) => `- ${command.slice(0, 300)}\n${end.slice(-800)}`).join("\n")}`,
  ].filter(Boolean).join("\n\n");
}
