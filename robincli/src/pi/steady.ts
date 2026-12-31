/**
 * Keeps the start of every request as it was sent before, because model makers only reuse a request up to its first
 * change. Pi notes later changes of the prompt and the tools in the chat, but for most models it writes them into the
 * opening words. Here they stay where they happened, as a message, so a server that connects late, a changed CLAUDE.md
 * or a model that comes back costs a few words and not the whole chat.
 */
import { getCurrentTools, renderSystemMessageUpdate, type Tool } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** Tools that come and go with the model, in the order they are always sent. The rest follow by name. */
const ORDER = ["read", "bash", "powershell", "apply_patch", "edit", "write", "grep", "find", "websearch", "webfetch", "helper", "question"];
const place = ({ name }: Tool) => (ORDER.indexOf(name) + 1 || ORDER.length + 1);
const inOrder = (tools: Tool[]) => tools.sort((a, b) => place(a) - place(b) || (a.name < b.name ? -1 : 1));

/**
 * Pi says this of a server until it has connected. A call to it and a look at its tools wait for it anyway, so the words
 * are left out, and with them the news that they are gone. 20 tokens less for each server, and 90 later in the chat.
 */
const CONNECTING = / \(connecting: its tools are not listed yet; a call to one by name waits for it\)/g;
type Sections = Record<string, string | null>;
const settled = (sections: Sections = {}) => Object.entries(sections).map(([name, text]) => [name, text && text.replace(CONNECTING, "")] as const);

type Block = { type: string; text?: string; cache_control?: object };
type Said = { role: string; content: string | Block[] | null };
const mark = ({ content }: Said) => (Array.isArray(content) ? content.at(-1)?.cache_control : undefined);

export function steady(pi: ExtensionAPI): void {
  /** For each model, the last message of its last request in this chat. */
  const ends = new Map<string, number>();
  pi.on("session_start", () => ends.clear());

  pi.on("context_with_system", ({ messages }) => {
    const [head, ...rest] = messages;
    if (head?.role !== "system") return undefined;
    const toolsAdded = inOrder(getCurrentTools(messages));
    const sections = Object.fromEntries(settled(head.sections));
    /** What each part of the prompt said last. */
    const said: Sections = { ...sections };
    const told = rest.flatMap((message) => {
      if (message.role !== "system") return [message];
      const changed = Object.fromEntries(settled(message.sections).filter(([name, text]) => said[name] !== text));
      Object.assign(said, changed);
      const news = renderSystemMessageUpdate({ ...message, sections: changed });
      // The tag tells the model that these are not the person's words. OpenCode says it the same way.
      return news ? [{ role: "user" as const, content: `<system-update>\n${news}\n</system-update>`, timestamp: message.timestamp }] : [];
    });
    return { messages: [{ ...head, sections, ...(toolsAdded.length ? { toolsAdded } : {}) }, ...told] };
  });

  pi.on("before_provider_request", ({ payload }, ctx) => {
    const request = payload as { model: string; messages?: Said[]; session_id?: string };
    // Claude's format has no cache key, and this is what keeps such a chat on one of the hosts that serve it.
    if (ctx.model?.api === "anthropic-messages") request.session_id = ctx.sessionManager.getSessionId();
    // Claude and Qwen look for a kept request only 20 blocks back from a mark. After a turn with many files, or many
    // steps of another model, the last one is further away than that, so its end is marked too.
    const said = request.messages ?? [];
    const end = said.findLastIndex(mark);
    if (end < 0) return request;
    const before = said[ends.get(request.model) ?? end];
    ends.set(request.model, end);
    if (before && !mark(before) && /user|tool/.test(before.role) && before.content?.length) {
      if (typeof before.content === "string") before.content = [{ type: "text", text: before.content }];
      before.content.at(-1)!.cache_control = mark(said[end]!)!;
    }
    return request;
  });
}
