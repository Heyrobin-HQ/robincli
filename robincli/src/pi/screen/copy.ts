import type { ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { asSaid } from "../../tools/invocation.ts";
import { copy } from "../clipboard.ts";
import type { Look } from "./look.ts";

type Part = { type: string; text?: string; name?: string; arguments?: unknown };
const words = (content: string | readonly Part[]) =>
  typeof content === "string" ? content : (content ?? []).flatMap((part) => part?.type === "text" && typeof part.text === "string" ? [part.text] : []).join("\n");

/** A fence closes only with the same character and at least as many of them. */
export function lastBlock(text: string): string | undefined {
  let found: string | undefined;
  let open: { mark: string; quote: string; indent: number; lines: string[] } | undefined;
  for (const line of text.split(/\r?\n/)) {
    if (!open) {
      const match = /^((?:[ \t]*> ?)*)([ \t]*)(`{3,}|~{3,})(.*)$/.exec(line);
      if (match && !(match[3]![0] === "`" && match[4]!.includes("`"))) open = { mark: match[3]!, quote: match[1]!, indent: match[2]!.length, lines: [] };
      continue;
    }
    const inner = line.startsWith(open.quote) ? line.slice(open.quote.length) : line;
    if (/^[ \t]*(?:`+|~+)[\t ]*$/.test(inner) && inner.trim().startsWith(open.mark)) {
      const content = open.lines.join("\n");
      if (content.trim()) found = content;
      open = undefined;
    } else {
      open.lines.push(inner.slice(Math.min(open.indent, inner.length - inner.trimStart().length)));
    }
  }
  const partial = open?.lines.join("\n");
  return partial?.trim() ? partial : found;
}

function code(text: string): string {
  const fence = "~".repeat(1 + (text.match(/~+/g) ?? []).reduce((size, run) => Math.max(size, run.length), 2));
  return `${fence}\n${text}\n${fence}`;
}

/** Only a person's visible conversation, never the prompt, hidden instructions, picture bytes or internal identifiers. */
export function copied(entries: readonly SessionEntry[], which: "" | "code" | "chat"): string | undefined {
  const removed = new Set(entries.flatMap((entry) => entry.type === "context_edit" && entry.replacement === null ? [entry.targetId] : []));
  const shown = entries.filter((entry) => !removed.has(entry.id) && !(entry.type === "message" && entry.message.role === "assistant" && ["error", "aborted"].includes(entry.message.stopReason)));
  if (which !== "chat") {
    const parts: string[] = [];
    for (let i = shown.length - 1; i >= 0; i--) {
      const entry = shown[i]!;
      if (entry.type !== "message" || entry.message.role !== "assistant") {
        if (parts.length && entry.type === "message") break;
        continue;
      }
      const text = words(entry.message.content);
      if (!text.trim()) continue;
      parts.unshift(text);
      const before = shown[i - 1];
      if (before?.type !== "custom_message" || before.customType !== "robin-nudge") break;
    }
    const text = parts.join("\n\n");
    return which === "code" ? lastBlock(text) : text || undefined;
  }
  const blocks: string[] = [];
  const say = (who: string, text: string) => {
    if (text.trim()) blocks.push(`## ${who}\n\n${text.trim()}`);
  };
  for (const entry of shown) {
    if (entry.type !== "message") continue;
    const message = entry.message;
    if (message.role === "user") say("You", asSaid(words(message.content)));
    else if (message.role === "assistant") {
      for (const part of message.content ?? []) {
        if (part?.type === "text" && typeof part.text === "string") say("Robin", part.text);
        else if (part?.type === "toolCall" && part.name) say(part.name, code(JSON.stringify(part.arguments ?? {}, null, 2)));
      }
    } else if (message.role === "toolResult") {
      const text = words(message.content);
      if (text) say(message.toolName, code(text));
    } else if (message.role === "bashExecution" && message.command) say("Shell", code([`$ ${message.command}`, message.output].filter(Boolean).join("\n")));
  }
  return blocks.join("\n\n") || undefined;
}

export function copyAnswer(ctx: ExtensionContext, look: Look, which: string): void {
  if (which !== "" && which !== "code" && which !== "chat") return look.hint("Use /copy, /copy code or /copy chat.");
  const text = copied(ctx.sessionManager.getBranch(), which);
  if (!text) return look.hint(which === "code" ? "There's no code in the last answer." : "There's nothing to copy yet.");
  void copy(look.told(look.hide(stripTerminalSequences(text)), "")).then(() => look.hint("Copied."), () => look.hint("I couldn't copy that."));
}
