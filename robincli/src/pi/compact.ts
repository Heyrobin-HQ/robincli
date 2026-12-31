/**
 * Shortening a long chat is Pi's work: when, what stays as it is (the newest 20,000 tokens), and the summary itself. Added
 * here are a better question to the summing model, the facts no model may reword (tools/facts.ts), and preparing the next
 * summary in the background once an active chat crosses 95% of its limit so the answer keeps moving.
 */
import { type AssistantMessage, getCurrentSystemMessage, type Model, type Usage } from "@earendil-works/pi-ai";
import { buildSessionProjection, type CompactionResult, convertToLlm, DEFAULT_COMPACTION_SETTINGS, estimateTokens, type ExtensionAPI, type ExtensionContext, getLatestCompactionEntry, type SessionBeforeCompactEvent, type SessionEntry, sessionEntryToContextMessages, shouldCompact, compact as sumUp } from "@earendil-works/pi-coding-agent";
import type { AccountLink } from "../account/link.ts";
import type { AccountState } from "../account/state.ts";
import { facts, type Message } from "../tools/facts.ts";
import { explain } from "../words.ts";
import { chatSignal } from "./ask.ts";
import { shortOfFree, withinCredit } from "./free.ts";
import { canPaySearch, reserveFor } from "./meter.ts";
import { type Models, PROVIDER } from "./models.ts";
import { uncounted } from "./renewal.ts";

/** The summary is 800 words. Asked for the model's whole output, it holds that much credit, and free credit can't. */
const LONGEST_SUMMARY = 16_000;
/** Fraction of the compaction limit at which an active run starts preparing one summary in the background. */
const PREWARM_SHARE = 0.95;
/** Persisted custom entry marking a stretch whose background summary has begun. */
const PREWARM_MARK = "robin-prewarm";

/** The server's refusal as it came: a status, or JSON. Pi would put it on the screen like that. */
const REFUSAL = /\b[45]\d\d\b|\{"/;

const FOCUS = `The user's own messages, the changed files and the checks that still fail are kept word for word beside your summary, so leave them out. Of a message of theirs over 8,000 characters only both ends are kept, so write down every requirement from its middle. Write down what only this conversation shows: every decision with its reason and what was ruled out, what was tried and why it failed, exact commands that work, values and signatures that were looked up, and the next step. Carry over every decision of an earlier summary unless it was taken back. At most 800 words.`;
const KEPT = /^<kept>[\s\S]*?\n<\/kept>\n*/;
/** Pi's lists of files. The one of files that were only read is long and says little. */
const LISTS = /\n*<(read|modified)-files>[\s\S]*?<\/\1-files>/g;

type CompactionPreparation = SessionBeforeCompactEvent["preparation"];
type SummaryOutcome =
  | { readonly kind: "ok"; readonly made: CompactionResult }
  | { readonly kind: "refused"; readonly refused: string; readonly lastSent: unknown }
  | { readonly kind: "failed" };

type InFlight = {
  readonly sessionId: string | undefined;
  readonly model: Model<any>;
  sent: unknown;
  state: AccountState;
  recorded: boolean;
};

type BackgroundJob = {
  readonly sessionId: string;
  readonly baseCompactionId: string | undefined;
  readonly snapshotLeafId: string;
  readonly firstKeptEntryId: string;
  readonly summarizedIds: ReadonlySet<string>;
  readonly previousSummary: string | undefined;
  readonly model: Model<any>;
  readonly controller: AbortController;
  outcome?: SummaryOutcome;
  discarded: boolean;
  promise: Promise<SummaryOutcome>;
};

const hasUsage = (usage: Usage | undefined): usage is Usage => Boolean(usage && (usage.totalTokens > 0 || usage.cost.total > 0));
const stripUsage = ({ usage: _usage, ...rest }: CompactionResult): CompactionResult => rest;
const withKept = (branch: readonly SessionEntry[], firstKeptEntryId: string, summary: string) =>
  `<kept>\n${keptFacts(branch, firstKeptEntryId)}\n</kept>\n\n${summary.replace(LISTS, "")}`;

/** A message that was taken back into the input is not something the person said: it may be sent again in other words. */
const messages = (entries: readonly SessionEntry[]) => {
  const gone = new Set(entries.flatMap((entry) => (entry.type === "context_edit" && entry.replacement === null ? [entry.targetId] : [])));
  return entries.flatMap((entry) => (entry.type === "message" && !gone.has(entry.id) ? [entry.message as Message] : []));
};

/** Recomputes verbatim `<kept>` facts from the live branch up to `firstKeptEntryId`. */
function keptFacts(branchEntries: readonly SessionEntry[], firstKeptEntryId: string): string {
  const first = branchEntries.findIndex((entry) => entry.id === firstKeptEntryId);
  // An entry that takes a message back comes after it, maybe after the part that is summed up.
  const before = new Set(branchEntries.slice(0, first < 0 ? 0 : first).map((entry) => entry.id));
  return facts(
    messages(branchEntries.filter((entry) => before.has(entry.id) || entry.type === "context_edit")),
    messages(branchEntries),
  );
}

/** Trims any trailing assistant message whose tool calls do not yet have all their tool results persisted. */
function closedBranch(entries: readonly SessionEntry[]): readonly SessionEntry[] {
  let end = entries.length;
  while (end > 0) {
    let lastAssistant = -1;
    const edited = new Map<string, boolean>();
    for (let i = end - 1; i >= 0; i--) {
      const entry = entries[i]!;
      if (entry.type === "context_edit" && !edited.has(entry.targetId)) edited.set(entry.targetId, entry.replacement === null);
      else if (entry.type === "message" && entry.message.role === "assistant" && !edited.get(entry.id)) { lastAssistant = i; break; }
    }
    if (lastAssistant < 0) break;
    const assistant = entries[lastAssistant]!;
    if (assistant.type !== "message" || assistant.message.role !== "assistant") break;
    const content = Array.isArray(assistant.message.content) ? assistant.message.content : [];
    const callIds = content.flatMap((part) => (part?.type === "toolCall" ? [part.id] : []));
    if (callIds.length === 0 || assistant.message.stopReason === "error" || assistant.message.stopReason === "aborted") break;
    const results = new Set<string>();
    for (let i = lastAssistant + 1; i < end; i++) {
      const entry = entries[i]!;
      if (entry.type === "message" && entry.message.role === "toolResult") results.add(entry.message.toolCallId);
    }
    if (callIds.every((id) => results.has(id))) break;
    end = lastAssistant;
  }
  return end === entries.length ? entries : entries.slice(0, end);
}

const CUT_ROLES = new Set(["user", "assistant", "bashExecution", "custom", "branchSummary", "compactionSummary"]);
const TURN_ROLES = new Set(["user", "bashExecution", "custom", "branchSummary", "compactionSummary"]);

/** Builds a compaction preparation over a closed prefix of `branchEntries`, matching Pi's cut-point rules. */
function planBackground(branchEntries: readonly SessionEntry[], settings: CompactionPreparation["settings"], tokensBefore: number) {
  const closed = closedBranch(branchEntries);
  if (closed.length === 0 || closed.at(-1)!.type === "compaction") return undefined;
  const projected = buildSessionProjection(closed as SessionEntry[]).entries;
  const prevCompactionIndex = projected.findIndex((entry) => entry.sourceEntry.type === "compaction" && entry.messages.length > 0);
  const prevEntry = prevCompactionIndex >= 0 ? projected[prevCompactionIndex]!.sourceEntry : undefined;
  const previousSummary = prevEntry?.type === "compaction" ? prevEntry.summary : undefined;
  const boundaryStart = prevCompactionIndex >= 0 ? prevCompactionIndex + 1 : 0;
  const boundaryEnd = projected.length;

  const cutPoints: number[] = [];
  for (let i = boundaryStart; i < boundaryEnd; i++) {
    const entry = projected[i]!;
    if (entry.sourceEntry.type !== "compaction" && entry.messages.some((message) => CUT_ROLES.has(message.role))) cutPoints.push(i);
  }
  if (cutPoints.length === 0) return undefined;

  let accumulated = 0;
  let exceeded = false;
  let cutIndex = cutPoints[0]!;
  for (let i = boundaryEnd - 1; i >= boundaryStart; i--) {
    const messageTokens = projected[i]!.messages.reduce((sum, message) => sum + estimateTokens(message), 0);
    if (messageTokens === 0) continue;
    accumulated += messageTokens;
    if (accumulated >= settings.keepRecentTokens) {
      exceeded = true;
      cutIndex = cutPoints.find((candidate) => candidate >= i) ?? cutPoints.at(-1)!;
      break;
    }
  }

  const suffix = projected.slice(cutIndex + 1, boundaryEnd);
  const isVisible = (entry: (typeof projected)[number]) => entry.sourceEntry.type !== "context_edit" && sessionEntryToContextMessages(entry.sourceEntry).length > 0;
  const isOmitted = (entry: (typeof projected)[number]) => isVisible(entry) && entry.messages.length === 0;
  const omittedIds = new Set(suffix.filter(isOmitted).map((entry) => entry.sourceEntry.id));
  const hasReplacement = suffix.some((e) => e.sourceEntry.type === "context_edit" && e.sourceEntry.replacement !== null && !omittedIds.has(e.sourceEntry.targetId));
  if (
    exceeded &&
    !hasReplacement &&
    suffix.some((e) => e.sourceEntry.type === "message" && e.sourceEntry.message.role === "assistant" && isOmitted(e)) &&
    suffix.every((e) => e.sourceEntry.type !== "compaction" && (!isVisible(e) || isOmitted(e)))
  ) cutIndex++;

  while (cutIndex > boundaryStart && projected[cutIndex - 1]!.sourceEntry.type !== "compaction" && projected[cutIndex - 1]!.messages.length === 0) cutIndex--;

  const isTurnStart = (entry: (typeof projected)[number]) => entry.sourceEntry.type !== "compaction" && entry.messages.some((message) => TURN_ROLES.has(message.role));
  const startsTurn = isTurnStart(projected[cutIndex]!);
  let turnStartIndex = -1;
  if (!startsTurn) {
    for (let i = cutIndex; i >= boundaryStart; i--) if (isTurnStart(projected[i]!)) { turnStartIndex = i; break; }
  }
  const isSplitTurn = !startsTurn && turnStartIndex !== -1;
  const firstKeptEntryId = projected[cutIndex]?.sourceEntry?.id;
  if (!firstKeptEntryId) return undefined;
  const historyEnd = isSplitTurn ? turnStartIndex : cutIndex;
  const toMessages = (entry: (typeof projected)[number]) => entry.sourceEntry.type === "compaction" ? [] : entry.messages.filter((m) => m.role !== "system");
  const messagesToSummarize = projected.slice(boundaryStart, historyEnd).flatMap(toMessages);
  const turnPrefixMessages = isSplitTurn ? projected.slice(turnStartIndex, cutIndex).flatMap(toMessages) : [];
  if (messagesToSummarize.length === 0 && turnPrefixMessages.length === 0) return undefined;

  const firstRawIndex = closed.findIndex((entry) => entry.id === firstKeptEntryId);
  if (firstRawIndex < 0) return undefined;
  const strippedPrevious = previousSummary ? previousSummary.replace(KEPT, "") : undefined;
  return {
    preparation: {
      firstKeptEntryId, messagesToSummarize, turnPrefixMessages, isSplitTurn, tokensBefore,
      ...(strippedPrevious ? { previousSummary: strippedPrevious } : {}),
      fileOps: { read: new Set<string>(), written: new Set<string>(), edited: new Set<string>() },
      settings,
    } satisfies CompactionPreparation,
    snapshotLeafId: closed.at(-1)!.id,
    baseCompactionId: getLatestCompactionEntry(closed as SessionEntry[])?.id,
    summarizedIds: new Set(closed.slice(0, firstRawIndex).map((entry) => entry.id)),
    previousSummary: strippedPrevious,
  };
}

/** Estimates the projected context size that would remain after committing `summary` from `firstKeptEntryId`. */
function estimateTokensAfter(branchEntries: readonly SessionEntry[], firstKeptEntryId: string, summary: string): number {
  const first = branchEntries.findIndex((entry) => entry.id === firstKeptEntryId);
  if (first < 0) return Number.POSITIVE_INFINITY;
  const projection = buildSessionProjection(branchEntries as SessionEntry[]);
  const keptIds = new Set(branchEntries.slice(first).map((entry) => entry.id));
  const currentSystem = getCurrentSystemMessage(projection.messages);
  const summaryMessage = convertToLlm([{ role: "compactionSummary", summary, tokensBefore: 0, timestamp: 0 }])[0]!;
  let tokens = (currentSystem ? estimateTokens(currentSystem) : 0) + estimateTokens(summaryMessage);
  for (const entry of projection.entries) {
    if (entry.sourceEntry.type === "compaction" || !keptIds.has(entry.sourceEntry.id)) continue;
    for (const message of entry.messages) {
      if (message.role !== "system") tokens += estimateTokens(message);
    }
  }
  return tokens;
}

/** Resolves with `work`'s value or returns `{ kind: "failed" }` immediately if `signal` aborts first. */
function awaitWithSignal(work: Promise<SummaryOutcome>, signal: AbortSignal): Promise<SummaryOutcome> {
  if (signal.aborted) return Promise.resolve({ kind: "failed" });
  return new Promise<SummaryOutcome>((resolve) => {
    const onAbort = () => resolve({ kind: "failed" });
    signal.addEventListener("abort", onAbort, { once: true });
    void work.then((value) => {
      signal.removeEventListener("abort", onAbort);
      resolve(value);
    });
  });
}

function matchesContext(job: BackgroundJob, event: SessionBeforeCompactEvent, ctx: ExtensionContext): boolean {
  if (job.discarded) return false;
  if (event.reason === "overflow" || event.customInstructions?.trim()) return false;
  if (!ctx.model) return false;
  if (ctx.sessionManager.getSessionId() !== job.sessionId) return false;
  if (ctx.model.id !== job.model.id || ctx.model.provider !== job.model.provider) return false;
  const { branchEntries, preparation } = event;
  const firstIndex = branchEntries.findIndex((entry) => entry.id === job.firstKeptEntryId);
  const leafIndex = branchEntries.findIndex((entry) => entry.id === job.snapshotLeafId);
  if (firstIndex < 0 || leafIndex < 0 || firstIndex > leafIndex) return false;
  if (getLatestCompactionEntry(branchEntries)?.id !== job.baseCompactionId) return false;
  const strippedPrevious = preparation.previousSummary ? preparation.previousSummary.replace(KEPT, "") : undefined;
  if (strippedPrevious !== job.previousSummary) return false;
  for (let i = leafIndex + 1; i < branchEntries.length; i++) {
    const entry = branchEntries[i]!;
    if (entry.type === "context_edit" && job.summarizedIds.has(entry.targetId)) return false;
  }
  return true;
}

export const compact = (link: AccountLink, models: Models, compactAt?: () => number, isTemporaryModel?: (modelId: string) => boolean) => (pi: ExtensionAPI): void => {
  let currentJob: BackgroundJob | undefined;
  let currentSessionId: string | undefined;
  let isShutDown = false;
  /** Blocks further automatic compaction attempts for the current user message after one fails. */
  let autoBlocked = false;
  let awaitingUser = false;
  const resetAuto = (): void => { autoBlocked = false; awaitingUser = false; };
  /** Stretches (`sessionId:baseCompactionId`) that already started one background summary. */
  const attempted = new Set<string>();
  /** Active summary calls that have not yet recorded their usage. */
  const inFlight = new Set<InFlight>();

  const recordCall = (call: InFlight, kind: "compaction" | "stopped", response?: AssistantMessage, aborted = false): void => {
    if (call.recorded) return;
    call.recorded = true;
    inFlight.delete(call);
    if (isShutDown || (currentSessionId !== undefined && call.sessionId !== undefined && call.sessionId !== currentSessionId)) return;
    const usage = hasUsage(response?.usage)
      ? response.usage
      : call.sent !== undefined
        ? uncounted({ payer: link.payer, state: call.state }, call.model, call.sent, aborted && response ? { ...response, stopReason: "aborted" } : response)
        : undefined;
    if (!usage) return;
    try { pi.appendUsage({ kind, provider: call.model.provider, model: call.model.id, usage }); } catch {}
  };

  const discardJob = (job: BackgroundJob): void => {
    if (currentJob === job) currentJob = undefined;
    job.discarded = true;
    if (job.outcome === undefined) job.controller.abort();
  };

  const flushAll = (): void => {
    if (currentJob) discardJob(currentJob);
    for (const call of [...inFlight]) recordCall(call, "stopped", undefined, true);
  };

  const runSummary = async (
    preparation: CompactionPreparation,
    model: Model<any>,
    modelRegistry: ExtensionContext["modelRegistry"],
    customInstructions: string | undefined,
    signal: AbortSignal,
    sessionId: string | undefined,
    retry = true,
  ): Promise<SummaryOutcome> => {
    let refused: string | undefined;
    let lastSent: unknown;
    const made = await sumUp(
      { ...preparation, ...(preparation.previousSummary ? { previousSummary: preparation.previousSummary.replace(KEPT, "") } : {}) },
      model, undefined, undefined, [FOCUS, customInstructions].filter(Boolean).join("\n"), signal, pi.getThinkingLevel(),
      (used, context, options) => {
        const attempt = async (): Promise<AssistantMessage> => {
          const call: InFlight = { sessionId, model: used, sent: undefined, state: link.state, recorded: false };
          inFlight.add(call);
          let release: (() => void) | undefined;
          let ended = false;
          const finish = () => {
            ended = true;
            release?.();
            release = undefined;
          };
          // No event of Pi's shows this request, so it is kept within what credit pays for here.
          const onPayload = async (payload: unknown) => {
            if (signal.aborted) return undefined;
            release?.();
            release = undefined;
            const adjusted = await withinCredit(link, models, payload, signal, (done) => {
              if (ended || signal.aborted) done();
              else release = done;
            });
            if (signal.aborted) return adjusted;
            call.sent = adjusted ?? payload;
            call.state = link.state;
            lastSent = call.sent;
            return adjusted;
          };
          try {
            const stream = await modelRegistry.streamSimple(used, context as never, { ...options, maxTokens: Math.min(used.maxTokens, LONGEST_SUMMARY), onPayload } as never);
            const response: AssistantMessage = await stream.result();
            call.state = link.state;
            const aborted = response.stopReason === "aborted" || signal.aborted;
            const hasTool = response.content.some((part) => part.type === "toolCall");
            const text = response.content.filter((part) => part.type === "text").map((part) => part.text).join("");
            const empty = !aborted && response.stopReason === "stop" && !hasTool && !text.replace(LISTS, "").trim();
            const whole = !aborted && response.stopReason === "stop" && !hasTool && !empty;
            recordCall(call, whole ? "compaction" : "stopped", response, aborted);
            if (aborted) throw new Error("Aborted");
            if (empty) throw new Error("Empty summary");
            return response;
          } catch (error) {
            if (!call.recorded) {
              call.state = link.state;
              if (signal.aborted) recordCall(call, "stopped", undefined, true);
              else { call.recorded = true; inFlight.delete(call); }
            }
            throw error;
          } finally {
            finish();
          }
        };
        const done = attempt().catch((error: unknown) =>
          retry && !signal.aborted && error instanceof Error && error.message === "Empty summary" ? attempt() : Promise.reject(error),
        );
        return { result: () => done } as never;
      },
      undefined,
      (retry ? { maxRetries: 3, baseDelayMs: 2000, enabled: true } : undefined) as never,
    ).catch((error: unknown) => {
      const said = error instanceof Error ? error.message : String(error);
      if (REFUSAL.test(said)) refused = said.replace(/^[^:{]*failed: /, "");
      return undefined;
    });
    if (!signal.aborted && made && made.summary.replace(LISTS, "").trim()) return { kind: "ok", made };
    if (signal.aborted) return { kind: "failed" };
    return refused !== undefined ? { kind: "refused", refused, lastSent } : { kind: "failed" };
  };

  const maybePrewarm = (ctx: ExtensionContext): void => {
    if (isShutDown || currentJob || autoBlocked || ctx.mode !== "tui" || !ctx.model || ctx.signal?.aborted) return;
    if (isTemporaryModel?.(ctx.model.id) || !canPaySearch(link, models.find(ctx.model.id))) return;
    const window = ctx.model.contextWindow;
    const compactionSettings = pi.getSettings().compaction;
    if (!Number.isFinite(window) || window <= 0 || compactionSettings?.enabled === false) return;
    const override = compactionSettings?.modelOverrides?.[`${ctx.model.provider}/${ctx.model.id}`];
    const reserve = compactAt && ctx.model.provider === PROVIDER
      ? reserveFor(window, compactAt())
      : (override?.reserveTokens ?? compactionSettings?.reserveTokens ?? DEFAULT_COMPACTION_SETTINGS.reserveTokens);
    const keepRecentTokens = override?.keepRecentTokens ?? compactionSettings?.keepRecentTokens ?? DEFAULT_COMPACTION_SETTINGS.keepRecentTokens;
    const limit = window - reserve;
    const usage = ctx.getContextUsage();
    if (limit <= 0 || !usage || usage.tokens === null || usage.tokens < limit * PREWARM_SHARE) return;

    const sessionId = ctx.sessionManager.getSessionId();
    currentSessionId = sessionId;
    const branchEntries = ctx.sessionManager.getBranch();
    const baseCompactionId = getLatestCompactionEntry(branchEntries)?.id;
    const stretchKey = `${sessionId}:${baseCompactionId ?? ""}`;
    const baseId = baseCompactionId ?? null;
    if (attempted.has(stretchKey) || ctx.sessionManager.getEntries().some((entry) => entry.type === "custom" && entry.customType === PREWARM_MARK && entry.data === baseId)) return;

    const plan = planBackground(branchEntries, { enabled: true, reserveTokens: reserve, keepRecentTokens }, usage.tokens);
    const closing = chatSignal(ctx);
    if (!plan || closing?.aborted) return;
    attempted.add(stretchKey);
    try { pi.appendEntry(PREWARM_MARK, baseId); } catch {}
    const controller = new AbortController();
    const onClosing = () => controller.abort();
    closing?.addEventListener("abort", onClosing, { once: true });
    const { model, modelRegistry } = ctx;
    const job: BackgroundJob = {
      sessionId, baseCompactionId: plan.baseCompactionId, snapshotLeafId: plan.snapshotLeafId,
      firstKeptEntryId: plan.preparation.firstKeptEntryId, summarizedIds: plan.summarizedIds,
      previousSummary: plan.previousSummary, model, controller, discarded: false, promise: Promise.resolve({ kind: "failed" }),
    };
    currentJob = job;
    job.promise = link
      .aside(() => runSummary(plan.preparation, model, modelRegistry, undefined, controller.signal, sessionId, false))
      .finally(() => closing?.removeEventListener("abort", onClosing))
      .then((outcome) => {
        job.outcome = outcome;
        if ((job.discarded || outcome.kind !== "ok") && currentJob === job) currentJob = undefined;
        return outcome;
      });
  };

  pi.on("session_start", (_event, ctx) => {
    isShutDown = false;
    resetAuto();
    const nextSessionId = ctx.sessionManager.getSessionId();
    if (currentJob && currentJob.sessionId !== nextSessionId) discardJob(currentJob);
    currentSessionId = nextSessionId;
  });
  pi.on("input", (event) => {
    if (!event.streamingBehavior) { autoBlocked = false; awaitingUser = true; }
  });
  pi.on("message_start", ({ message }, ctx) => {
    if (message.role === "user") {
      if (awaitingUser) awaitingUser = false;
      else autoBlocked = false;
    } else if (message.role === "assistant" && message.stopReason !== "error" && message.stopReason !== "aborted") {
      maybePrewarm(ctx);
    }
  });
  pi.on("model_select", ({ model }) => {
    if (currentJob && (model.id !== currentJob.model.id || model.provider !== currentJob.model.provider)) discardJob(currentJob);
  });
  // Esc stops whatever still runs. A summary that is done is paid for, and still fits: the chat only grew since.
  pi.on("agent_settled", ({ aborted }) => {
    awaitingUser = false;
    if (aborted && currentJob?.outcome === undefined && currentJob) discardJob(currentJob);
  });
  pi.on("session_compact", resetAuto);
  pi.on("session_before_switch", flushAll);
  pi.on("session_before_fork", flushAll);
  pi.on("session_before_tree", flushAll);
  pi.on("session_tree", () => { flushAll(); resetAuto(); });
  pi.on("session_shutdown", () => { flushAll(); isShutDown = true; });

  pi.on("session_before_compact", async (event, ctx) => {
    const { preparation, branchEntries, customInstructions, signal } = event;
    if (!ctx.model) return undefined;
    if (event.reason !== "manual" && autoBlocked) return { cancel: true };

    if (currentJob) {
      const job = currentJob;
      if (!matchesContext(job, event, ctx)) {
        discardJob(job);
      } else {
        const abortJob = () => job.controller.abort();
        signal.addEventListener("abort", abortJob, { once: true });
        const outcome = await (job.outcome ? Promise.resolve(job.outcome) : awaitWithSignal(job.promise, signal)).finally(() => signal.removeEventListener("abort", abortJob));
        if (signal.aborted) { discardJob(job); return { cancel: true }; }
        if (outcome.kind === "ok" && matchesContext(job, event, ctx)) {
          const summary = withKept(branchEntries, job.firstKeptEntryId, outcome.made.summary);
          const tokensAfter = estimateTokensAfter(branchEntries, job.firstKeptEntryId, summary);
          if (!shouldCompact(tokensAfter, ctx.model.contextWindow, preparation.settings) && tokensAfter < ctx.model.contextWindow) {
            if (currentJob === job) currentJob = undefined;
            return { compaction: { ...stripUsage(outcome.made), firstKeptEntryId: job.firstKeptEntryId, tokensBefore: preparation.tokensBefore, summary } };
          }
        }
        discardJob(job);
      }
    }

    const sessionId = ctx.sessionManager.getSessionId();
    currentSessionId = sessionId;
    const outcome = await runSummary(preparation, ctx.model, ctx.modelRegistry, customInstructions, signal, sessionId);
    if (outcome.kind === "ok") {
      return { compaction: { ...stripUsage(outcome.made), summary: withKept(branchEntries, preparation.firstKeptEntryId, outcome.made.summary) } };
    }
    if (!signal.aborted) {
      if (event.reason !== "manual") autoBlocked = true;
      const detail = outcome.kind === "refused" ? explain(link, (await shortOfFree(link, models, outcome.lastSent)) ?? outcome.refused) : "/compact tries again.";
      ctx.ui.notify(`I couldn't shorten this chat. ${detail}`, "warning");
    }
    return { cancel: true };
  });
};
