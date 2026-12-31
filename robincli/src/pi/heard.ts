/** What has come into the chat from somebody other than the model: the person's words, a search, a page. */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Said } from "../tools/web.ts";

/** What the person typed themselves in this chat. */
export const typed: string[] = [];
export const hear = (text: string): void => void typed.push(text);
/** The addresses in a message, which stay with the chat. Its words don't go along: a key among them would be written down. */
const HOSTS = /(?<![\w.-])(?:\[[\da-f:.]+\]|localhost|(?:\d{1,3}\.){3}\d{1,3}|(?:[a-z0-9-]{1,63}\.)+[a-z]{2,12}|[a-z0-9-]{1,63}(?=:\d{2,5}\b))(?::\d{1,5})?(?![\w-]|\.\w)/gi;
const NAMED = "robin-named";
/** Goes before the part that puts a command's text in the place of its name, because that text comes from a file. */
export function listen(pi: ExtensionAPI): void {
  // A chat that is opened again still holds what was named in it.
  pi.on("session_start", (_event, ctx) => void typed.splice(0, typed.length, ...ctx.sessionManager.getBranch().flatMap((entry) => (entry.type === "custom" && entry.customType === NAMED ? [String(entry.data)] : []))));
  pi.on("input", ({ text, source }) => {
    if (source !== "extension") {
      hear(text);
      const hosts = text.match(HOSTS);
      if (hosts) pi.appendEntry(NAMED, hosts.join(" "));
    }
    return { action: "continue" };
  });
}

/** What the person, a search or a page has brought into the chat. What was read in files or printed by commands is not among it. */
export function heard(ctx: ExtensionContext): Said[] {
  /** The words the model searched for, by call. */
  const sought = new Map<string, string[]>();
  return ctx.sessionManager.getBranch().flatMap((entry): Said[] => {
    if (entry.type !== "message") return [];
    const { message } = entry;
    if (message.role === "assistant") for (const part of message.content) if (part.type === "toolCall" && part.name === "websearch") sought.set(part.id, String(part.arguments.query ?? "").split(/[\s"'`<>()]+/).filter((word) => /[./:]/.test(word)));
    // What went wrong is told in our words, and those can repeat the model's.
    if (message.role !== "user" && !(message.role === "toolResult" && !message.isError && /^web(search|fetch)$/.test(message.toolName))) return [];
    const text = typeof message.content === "string" ? message.content : message.content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
    const page = message.role === "toolResult" && message.toolName === "webfetch" ? /^https?:\/\/\S+$/m.exec(text)?.[0] : undefined;
    return [{ text: message.role === "toolResult" ? without(text, sought.get(message.toolCallId)) : text, ...(page ? { page } : {}) }];
  });
}
/** A search tells what it found, and can say again what the model looked for. An address in that is the model's own. One that stands in a line alone is the address of something it found. */
const without = (text: string, words: readonly string[] = []): string =>
  !words.length ? text : text.split("\n").map((line) => (/^https?:\/\/\S+$/.test(line) ? line : words.reduce((rest, word) => rest.replaceAll(word, " "), line))).join("\n");
