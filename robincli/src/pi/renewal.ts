/**
 * Keeps RobinCLI's own key alive in a long chat. What the work costs is counted, so a new key is there before the old one
 * runs out. A key that is refused all the same is replaced where every request passes (AccountLink.through).
 */
import { type AssistantMessage, calculateCost, type Usage } from "@earendil-works/pi-ai";
import { estimateTokens, type ExtensionAPI, type ExtensionContext, type SessionEntry, SessionManager } from "@earendil-works/pi-coding-agent";
import type { AccountLink } from "../account/link.ts";
import { estimateTokens as readFor } from "../models/free.ts";
import { PROVIDER } from "./models.ts";

let watching = false;
/** A recovered reply can have words but no counters. Pi draws its own footer while opening a copy, before session_start. */
export function readPastUsage(): void {
  if (watching) return;
  watching = true;
  const prototype = SessionManager.prototype as unknown as {
    _loadEntries(entries: SessionEntry[], options?: unknown): void;
  };
  const load = prototype._loadEntries;
  prototype._loadEntries = function (entries, options) {
    // Keep usable branches on either side of a damaged message. Only repair parent pointers in memory.
    const lost = new Map<string, string | null>();
    entries = entries.filter((entry) => {
      if (!entry || typeof entry.type !== "string") return false;
      if (entry.type !== "message" || typeof entry.message?.role === "string") return true;
      if (typeof entry.id === "string") lost.set(entry.id, entry.parentId);
      return false;
    });
    if (lost.size) {
      for (const entry of entries) {
        if (!entry.parentId || !lost.has(entry.parentId)) continue;
        const seen = new Set<string>([entry.id]);
        while (entry.parentId && lost.has(entry.parentId) && !seen.has(entry.parentId)) {
          seen.add(entry.parentId);
          entry.parentId = lost.get(entry.parentId) ?? null;
        }
        if (entry.parentId && seen.has(entry.parentId)) entry.parentId = null;
      }
    }
    load.call(this, entries, options);
    // In memory only, after any file migration. A missing count contributes nothing to the total.
    for (const entry of entries) {
      const record = entry.type === "message" && entry.message?.role === "assistant" ? entry.message : entry.type === "usage" ? entry : undefined;
      if (!record || record.usage?.cost) continue;
      const counted = record.usage as Partial<Usage> | undefined;
      record.usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, ...counted, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
    }
  };
}

/** What this chat has cost so far, with helpers, searches and each time it was shortened. */
export function spent(ctx: ExtensionContext): number {
  return ctx.sessionManager.getEntries().reduce((sum, entry) => {
    // Earlier or interrupted replies can have text without usage. Only count a recorded amount.
    if (entry.type === "message") return entry.message.role === "assistant" ? sum + (entry.message.usage?.cost?.total ?? 0) : sum;
    return entry.type === "usage" || entry.type === "compaction" || entry.type === "branch_summary" ? sum + (entry.usage?.cost?.total ?? 0) : sum;
  }, 0);
}

/** A picture goes out as one long word. It costs about as much as a page of text, however large it is. */
const PICTURE = /[\w+/=-]{4800,}/g;

/**
 * What credit paid for a request and its answer doesn't name. Most makers send the count at the end, so it is missing where
 * an answer was stopped or broke off, and HeyRobin takes the money all the same (web/src/server/inference/gateway.ts). What
 * went out is counted as the server counts it, and of the answer what has come. `before` is the count of the answer before
 * it: that much of the chat the maker still has, if it keeps anything.
 */
export function uncounted({ payer, state }: Pick<AccountLink, "payer" | "state">, model: Parameters<typeof calculateCost>[0], sent: unknown, answer?: AssistantMessage, before?: Usage): Usage | undefined {
  const isStopped = !answer || answer.stopReason === "aborted";
  // A refused request has no word of an answer. And before anybody has answered it, one waits in the link, where stopping it costs nothing.
  const isTaken = answer?.content.some((part) => part.type !== "text" || part.text) || (isStopped && state.kind !== "offline" && state.kind !== "rateLimited");
  const isWhole = !isStopped && answer.stopReason !== "error" && answer.usage.totalTokens > 0;
  if (payer === "plan" || !sent || !isTaken || isWhole) return undefined;
  const named = answer?.usage;
  const read = named && named.totalTokens > named.output ? 0 : readFor(JSON.stringify(sent).replace(PICTURE, (word) => word.slice(0, 4800)));
  const cacheRead = before && before.cacheRead + before.cacheWrite > 0 ? Math.min(read, before.totalTokens) : 0;
  const output = answer ? Math.max(0, estimateTokens(answer) - answer.usage.output) : 0;
  const usage: Usage = { input: read - cacheRead, output, cacheRead, cacheWrite: 0, totalTokens: read + output, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
  calculateCost(model, usage);
  return usage;
}

export const renewal = (link: AccountLink) => (pi: ExtensionAPI) => {
  let counted = 0;
  let sent: unknown;
  let missing: Usage | undefined;
  pi.on("session_start", (_event, ctx) => {
    counted = spent(ctx);
  });
  pi.on("before_provider_request", ({ payload }) => {
    sent = payload;
  });
  pi.on("message_end", ({ message }, ctx) => {
    if (message.role !== "assistant") return;
    const model = ctx.modelRegistry.find(PROVIDER, message.model);
    const last = ctx.sessionManager.getBranch().findLast((entry) => entry.type === "compaction" || (entry.type === "message" && entry.message.role === "assistant" && entry.message.usage?.totalTokens > 0));
    const before = last?.type === "message" && last.message.role === "assistant" && last.message.model === message.model ? last.message.usage : undefined;
    missing = model && uncounted(link, model, sent, message, before);
    sent = undefined;
  });
  pi.on("turn_end", ({ message }, ctx) => {
    if (missing && message.role === "assistant") pi.appendUsage({ kind: "stopped", provider: PROVIDER, model: message.model, usage: missing });
    missing = undefined;
    const now = spent(ctx);
    link.spend(now - counted);
    counted = now;
  });
};
