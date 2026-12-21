/**
 * One turn on the agent route (web/src/app/api/chat/agent/route.ts), as the desktop app runs it: POST the whole
 * conversation, read NDJSON events, and when the server pauses for an answer or an approval, ask, then POST again
 * with the decision on the same turn ticket and the server's latest continuation. With a project (`work`, local)
 * the server offers the eight project tools and pauses for them (`client_tool`); they run here and go back as
 * `clientResults`, at most a number of rounds per turn set by the effort, as in the desktop app. No wallet and no
 * browser code are ever sent. On an API key (`auth: "key"`) the request carries the key and no Origin or cookie: a
 * server that does not take keys on this route refuses it at its Origin check, so it can never run as a guest.
 */
import type { Effort } from "./args.ts";
import { refusal, send, type Ctx } from "./http.ts";
import { readBody, feedNdjson, StallError } from "./stream.ts";
import { repairOrphans } from "./project/compact.ts";
import type { ClientCall, ClientResults, WorkInfo } from "./project/project.ts";
import { RESULT_CHARS } from "./project/tools.ts";

export type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };
export type AgentMessage =
  | { role: "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

export type AgentEvent = Record<string, unknown> & { type: string };
export type AskEvent = { id: string; question: string; options: string[]; allowFreeText: boolean };
export type AskAnswer = { choice?: string; text?: string; skipped?: boolean };
/** `trust: false` from the server: a call that is asked about every time (a payment, an order), never "always allowed". */
export type ApprovalCall = { id: string; name: string; arguments: string; connector: string; summary?: string; details?: { label: string; value: string }[]; note?: string; trust?: boolean };
export type Source = { n: number; url: string; title?: string };

/** Pauses in one turn, of any kind: a safety net under the server's own step limit. */
export const MAX_ROUNDS = 48;
/** Rounds of file work in one turn, by effort (desktop/renderer/src/lib/catalog.ts EFFORT_STEPS). */
export const EFFORT_ROUNDS: Record<Effort, number> = { low: 4, medium: 12, high: 16, xhigh: 18, ultra: 20 };
export const STALL_MS = 45_000;
const TICKET = /^[A-Za-z0-9._~:+/=-]{1,512}$/;

const clip = (value: unknown, max: number) => (typeof value === "string" ? value.replace(/[\p{Cc}\p{Cf}]+/gu, " ").slice(0, max) : "");

/** An approval event's calls, each with an id and a name, its words clipped; anything else is left out. */
export function readApprovalCalls(raw: unknown): ApprovalCall[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item): ApprovalCall[] => {
    const call = item as Record<string, unknown> | null;
    if (!call || typeof call.id !== "string" || !call.id || call.id.length > 200 || typeof call.name !== "string" || !call.name) return [];
    const details = Array.isArray(call.details)
      ? call.details.flatMap((row) => {
        const detail = row as { label?: unknown; value?: unknown } | null;
        return detail && typeof detail.label === "string" && typeof detail.value === "string" ? [{ label: clip(detail.label, 60), value: clip(detail.value, 600) }] : [];
      }).slice(0, 8)
      : [];
    const summary = clip(call.summary, 200);
    const note = clip(call.note, 300);
    return [{
      id: call.id,
      name: clip(call.name, 64),
      arguments: typeof call.arguments === "string" ? call.arguments.slice(0, 2_000) : "",
      connector: clip(call.connector, 80),
      ...(summary ? { summary } : {}),
      ...(details.length ? { details } : {}),
      ...(note ? { note } : {}),
      ...(typeof call.trust === "boolean" ? { trust: call.trust } : {}),
    }];
  }).slice(0, 16);
}

function readAsk(event: AgentEvent): AskEvent | null {
  if (typeof event.id !== "string" || !event.id || typeof event.question !== "string") return null;
  const options = Array.isArray(event.options) ? event.options.filter((option): option is string => typeof option === "string").map((option) => clip(option, 200)).slice(0, 8) : [];
  return { id: event.id, question: clip(event.question, 1_000), options, allowFreeText: event.allowFreeText !== false };
}

export interface TurnHooks {
  onEvent: (event: AgentEvent) => void;
  ask: (question: AskEvent) => Promise<AskAnswer>;
  approve: (calls: ApprovalCall[]) => Promise<Record<string, boolean>>;
  /** Runs the project tools the server paused for; absent, they are answered as not available. */
  clientTool?: (calls: ClientCall[], signal: AbortSignal) => Promise<ClientResults>;
}

export interface AgentTurnInput {
  ctx: Ctx;
  /** The signed-in session (the default), or the API key alone. */
  auth?: "session" | "key";
  model: string;
  effort: Effort;
  web: boolean;
  connectors: string[];
  messages: AgentMessage[];
  payWithCredit: boolean;
  maxSteps?: number;
  /** The project folder, for a Work turn on this machine. */
  work?: WorkInfo;
  signal: AbortSignal;
}

export interface TurnOutcome {
  messages: AgentMessage[] | null;
  text: string;
  steps: number;
  usage: { input: number; output: number };
  model: string | null;
  sources: Source[];
  error: { code: string; message: string; status: number } | null;
  stopped: string | null;
  /** A sealed Private turn: what was checked on this machine. */
  sealed?: { provider: string; verified: boolean; checks: { id: string; label: string; status: "pass" | "fail" | "skip"; detail?: string }[] };
}

type Resume = {
  answers: Record<string, AskAnswer>;
  approvals: Record<string, boolean>;
  clientResults: ClientResults;
  continuation?: string;
};

export function turnBody(input: AgentTurnInput, messages: AgentMessage[], resume: Resume, timeZone: string): Record<string, unknown> {
  return {
    model: input.model,
    messages,
    zeroRetention: false,
    tools: { webSearch: input.web, fetchUrl: input.web, images: false, audio: false, video: false, code: false, connectors: [...input.connectors] },
    approvals: resume.approvals,
    clientCode: false,
    clientResults: resume.clientResults,
    ...(resume.continuation ? { continuation: resume.continuation } : {}),
    ...(Object.keys(resume.answers).length ? { answers: resume.answers } : {}),
    timeZone: timeZone.slice(0, 64),
    effort: input.effort,
    ...(input.work ? { work: input.work } : {}),
  };
}

export function lastAssistantText(messages: AgentMessage[] | null): string | null {
  if (!messages) return null;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message?.role === "user") return null;
    if (message?.role === "assistant" && typeof message.content === "string" && message.content.trim()) return message.content;
  }
  return null;
}

export async function runAgentTurn(input: AgentTurnInput, hooks: TurnHooks): Promise<TurnOutcome> {
  const outcome: TurnOutcome = { messages: null, text: "", steps: 0, usage: { input: 0, output: 0 }, model: null, sources: [], error: null, stopped: null };
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  let messages = input.messages;
  let resume: Resume = { answers: {}, approvals: {}, clientResults: {} };
  let ticket: string | null = null;
  let deltas = "";
  let toolRounds = 0;

  for (let round = 0; ; round += 1) {
    if (input.signal.aborted) throw new DOMException("The turn was stopped.", "AbortError");
    const asked: AskEvent[] = [];
    const awaiting: ApprovalCall[] = [];
    const clientCalls: ClientCall[] = [];
    let transcript: AgentMessage[] | null = null;
    let continuation: string | undefined;
    let over = false;
    const controller = new AbortController();
    const stop = () => controller.abort();
    input.signal.addEventListener("abort", stop, { once: true });

    const headers: Record<string, string> = { accept: "application/x-ndjson" };
    if (ticket) headers["x-heyrobin-agent-turn"] = ticket;
    if (input.payWithCredit) headers["x-heyrobin-pay-with"] = "credit";
    try {
      const response = await send(input.ctx, input.auth ?? "session", "/api/chat/agent", { body: turnBody(input, messages, resume, timeZone), headers, signal: controller.signal });
      const nextTicket = response.headers.get("x-heyrobin-agent-turn");
      if (nextTicket && TICKET.test(nextTicket)) ticket = nextTicket;
      if (!response.ok) {
        const error = await refusal(response);
        outcome.error = { code: error.code, message: error.message, status: error.status };
        return outcome;
      }
      let buffer = "";
      const handle = (event: AgentEvent) => {
        if (over) return;
        switch (event.type) {
          case "done": {
            over = true;
            transcript = Array.isArray(event.messages) ? (event.messages as AgentMessage[]) : null;
            // A continuation belongs only to the next request. Keep it out of renderers and history.
            const { continuation: next, ...visible } = event;
            if (typeof next === "string") continuation = next;
            hooks.onEvent(visible);
            return;
          }
          case "step_start":
            outcome.steps += 1;
            if (input.maxSteps !== undefined && outcome.steps > input.maxSteps) {
              outcome.stopped = `Stopped after ${input.maxSteps} steps (--max-steps).`;
              outcome.steps = input.maxSteps;
              over = true;
              controller.abort();
              return;
            }
            break;
          case "text_delta":
            if (typeof event.text === "string") deltas += event.text;
            break;
          case "usage":
            outcome.usage.input += Number(event.inputTokens) || 0;
            outcome.usage.output += Number(event.outputTokens) || 0;
            if (typeof event.model === "string") outcome.model = event.model;
            break;
          case "model_auto":
            if (typeof event.model === "string") outcome.model = event.model;
            break;
          case "model_switch":
            if (typeof event.to === "string") outcome.model = event.to;
            break;
          case "sources":
            if (Array.isArray(event.items)) {
              for (const item of event.items as Record<string, unknown>[]) {
                if (typeof item?.url === "string" && !outcome.sources.some((source) => source.url === item.url)) {
                  outcome.sources.push({ n: Number(item.n) || outcome.sources.length + 1, url: item.url, ...(typeof item.title === "string" ? { title: clip(item.title, 200) } : {}) });
                }
              }
            }
            break;
          case "ask_user": {
            const ask = readAsk(event);
            if (ask && !asked.some((item) => item.id === ask.id)) asked.push(ask);
            break;
          }
          case "approval":
            for (const call of readApprovalCalls(event.calls)) if (!awaiting.some((item) => item.id === call.id)) awaiting.push(call);
            break;
          case "client_tool":
            if (Array.isArray(event.calls)) {
              for (const call of (event.calls as Record<string, unknown>[]).slice(0, 8)) {
                if (typeof call?.id === "string" && call.id && call.id.length <= 200 && typeof call.name === "string") {
                  clientCalls.push({ id: call.id, name: call.name.slice(0, 64), arguments: typeof call.arguments === "string" ? call.arguments : "{}" });
                }
              }
            }
            break;
          case "error":
            over = true;
            outcome.error = { code: typeof event.code === "string" ? event.code : "agent_failed", message: typeof event.message === "string" ? event.message : "The agent couldn't answer.", status: 0 };
            break;
        }
        hooks.onEvent(event);
      };
      try {
        await readBody(response, (text) => {
          buffer = feedNdjson(buffer, text, handle);
          return over;
        }, { stallMs: STALL_MS, signal: controller.signal });
      } catch (error) {
        if (!(outcome.stopped && (error as Error)?.name === "AbortError")) throw error;
      }
      if (!over) feedNdjson(buffer, "\n", handle);
    } catch (error) {
      if (input.signal.aborted) throw new DOMException("The turn was stopped.", "AbortError");
      if (error instanceof StallError) {
        outcome.error = { code: "stalled", message: error.message, status: 0 };
        return outcome;
      }
      throw error;
    } finally {
      input.signal.removeEventListener("abort", stop);
    }

    if (transcript) outcome.messages = transcript;
    outcome.text = lastAssistantText(outcome.messages) ?? deltas;
    if (outcome.stopped || outcome.error) return outcome;
    if (!transcript) {
      outcome.error = { code: "incomplete_stream", message: "The reply ended early. Check completed actions before trying again.", status: 0 };
      return outcome;
    }
    if (!asked.length && !awaiting.length && !clientCalls.length) return outcome;
    if (round + 1 >= MAX_ROUNDS) {
      outcome.stopped = `Stopped after ${MAX_ROUNDS} pauses in one turn.`;
      return outcome;
    }

    resume = { answers: {}, approvals: {}, clientResults: {}, continuation };
    // The server pauses for one kind at a time: tools on this machine, then questions, then approvals.
    if (clientCalls.length) {
      if (input.work && hooks.clientTool) {
        toolRounds += 1;
        const limit = EFFORT_ROUNDS[input.effort];
        if (toolRounds > limit) {
          outcome.stopped = `Stopped after ${limit} rounds of file work in one turn. Say "continue" to go on.`;
          outcome.messages = repairOrphans(transcript);
          return outcome;
        }
        const results = await hooks.clientTool(clientCalls, input.signal);
        if (input.signal.aborted) throw new DOMException("The turn was stopped.", "AbortError");
        for (const call of clientCalls) {
          const result = results[call.id];
          resume.clientResults[call.id] = result ? { ok: result.ok, output: result.output.slice(0, RESULT_CHARS) } : { ok: false, output: "No result: it did not run." };
        }
      } else {
        for (const call of clientCalls) resume.clientResults[call.id] = { ok: false, output: `${call.name} is not available here.` };
      }
    } else if (asked.length) {
      for (const ask of asked) resume.answers[ask.id] = await hooks.ask(ask);
    } else {
      const decided = await hooks.approve(awaiting);
      resume.approvals = Object.fromEntries(awaiting.map((call) => [call.id, decided[call.id] === true]));
    }
    messages = transcript;
    deltas = "";
  }
}
