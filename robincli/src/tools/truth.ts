/**
 * Tells the model what became of a call that was stopped or lost: whether it ran at all, and whether it is safe to run it
 * again. Pi says "Operation aborted" or "No result provided" for all of them, and drops an answer the person stopped.
 */
export const STOPPED = "The user stopped this while it was running. It may have run in part. Look before you run it again, and wait for what the user says next.";
/** Such as Esc at a question about it. An invitation to run it again would turn that no into its opposite. */
const NOT_BEGUN = "Not run, and nothing was changed: the user stopped before it began. Wait for what they say next, and run it only if that asks for it.";
const NOT_RUN = "Not run, and nothing was changed. Run it again if it is still needed.";
const LOST = "RobinCLI closed before the result was saved, so it is not known whether this ran. Look at what it would have changed before you run it again.";
const HALTED = "[The user stopped this answer here.]";

type Part = { type: string; text?: string; id?: string; name?: string };
export type Message = { role: string; content?: unknown; stopReason?: string; toolCallId?: string; isError?: boolean; durationMs?: number; timestamp?: number };
const READS = new Set(["read", "grep", "find", "ls", "websearch", "webfetch", "helper"]);
const text = (value: string) => [{ type: "text", text: value }];

/** The chat as the model should know it. The same chat always gives the same words, so its cache holds. */
export function truth<T extends Message>(messages: readonly T[]): T[] {
  const answered = new Set(messages.map(({ toolCallId }) => toolCallId));
  return messages.flatMap((message) => {
    const parts = Array.isArray(message.content) ? (message.content as Part[]) : [];
    if (message.role === "toolResult" && message.isError && parts[0]?.text === "Operation aborted") return [{ ...message, content: text(message.durationMs === undefined ? NOT_BEGUN : STOPPED) }];
    if (message.role !== "assistant") return [message];
    if (message.stopReason === "aborted") {
      const said = parts.map((part) => (part.type === "text" ? part.text : "")).join("").trim();
      return said ? [{ ...message, stopReason: "stop", content: text(`${said}\n\n${HALTED}`) }] : [message];
    }
    if (message.stopReason === "error") return [message];
    const lost = parts.filter((part) => part.type === "toolCall" && !answered.has(part.id));
    return [message, ...lost.map((call) => ({ role: "toolResult", toolCallId: call.id, toolName: call.name, content: text(READS.has(call.name!) ? NOT_RUN : LOST), isError: true, timestamp: message.timestamp }) as unknown as T)];
  });
}
