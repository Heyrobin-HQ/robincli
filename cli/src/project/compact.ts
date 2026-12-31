/**
 * /compact, as the desktop app does it (desktop/renderer/src/lib/compaction.ts): POST /api/chat/compact summarizes
 * the older part of the conversation in one model call and answers { summary }; the summary takes the place of that
 * part and the last two exchanges stay whole. Both sides split the conversation the same way.
 */
import type { AgentMessage } from "../agent-turn.ts";
import { refusal, send, type Ctx } from "../http.ts";

export const KEEP_EXCHANGES = 2;
export const SUMMARY_PREFIX = "[Summary of the earlier conversation]";
export const NO_RESULT = "No result: the turn stopped before this ran.";
const SUMMARY_CHARS = 50_000;

const isNote = (message: AgentMessage) => message.role === "user" && message.content.startsWith(SUMMARY_PREFIX);

/** A tool call with no result gets NO_RESULT; a result with no call is dropped. */
export function repairOrphans(messages: readonly AgentMessage[]): AgentMessage[] {
  const out: AgentMessage[] = [];
  let open: { id: string }[] = [];
  let answered = new Set<string>();
  const close = () => {
    for (const call of open) if (!answered.has(call.id)) out.push({ role: "tool", tool_call_id: call.id, content: NO_RESULT });
    open = [];
    answered = new Set();
  };
  for (const message of messages) {
    if (message.role === "tool") {
      if (open.some((call) => call.id === message.tool_call_id) && !answered.has(message.tool_call_id)) {
        answered.add(message.tool_call_id);
        out.push(message);
      }
      continue;
    }
    close();
    out.push(message);
    if (message.role === "assistant" && message.tool_calls?.length) open = message.tool_calls;
  }
  close();
  return out;
}

export function compactionSplit(messages: readonly AgentMessage[], keep = KEEP_EXCHANGES): { older: AgentMessage[]; kept: AgentMessage[] } | null {
  const repaired = repairOrphans(messages);
  let start = 0;
  while (start < repaired.length && isNote(repaired[start]!)) start += 1;
  const exchanges: AgentMessage[][] = [];
  for (const message of repaired.slice(start)) {
    if (message.role === "user" || exchanges.length === 0) exchanges.push([message]);
    else exchanges[exchanges.length - 1]!.push(message);
  }
  if (exchanges.length <= keep) return null;
  return { older: [...repaired.slice(0, start), ...exchanges.slice(0, -keep).flat()], kept: exchanges.slice(-keep).flat() };
}

export function applyCompaction(messages: readonly AgentMessage[], summary: string, keep = KEEP_EXCHANGES): AgentMessage[] {
  const split = compactionSplit(messages, keep);
  if (!split) return [...messages];
  return [{ role: "user", content: `${SUMMARY_PREFIX}\n${summary.trim()}` }, ...split.kept];
}

/** Compacts on the server; the compacted conversation, or null when it is too short. */
export async function compactConversation(ctx: Ctx, model: string, messages: AgentMessage[], signal?: AbortSignal): Promise<AgentMessage[] | null> {
  if (!compactionSplit(messages)) return null;
  const response = await send(ctx, "session", "/api/chat/compact", {
    body: { model, messages: repairOrphans(messages), zeroRetention: false, keepLastExchanges: KEEP_EXCHANGES },
    timeoutMs: 120_000,
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) throw await refusal(response);
  const data = (await response.json()) as { summary?: unknown };
  const summary = typeof data.summary === "string" ? data.summary.trim().slice(0, SUMMARY_CHARS) : "";
  if (!summary) throw new Error("The server returned no summary.");
  return applyCompaction(messages, summary);
}
