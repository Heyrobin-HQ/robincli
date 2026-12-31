/**
 * A conversation turn on the sealed route: the transcript as plain turns, one sealed call, and the outcome the rest of
 * the CLI reads. No tools run in a sealed turn: no web search, no connectors, no project files, because each would
 * send the conversation somewhere outside the enclave.
 */
import type { AgentEvent, AgentMessage, TurnOutcome } from "../agent-turn.ts";
import type { Ctx } from "../http.ts";
import { dollars } from "../output.ts";
import type { Route } from "../route.ts";
import { runSealedTurn, type SealedPhase } from "./sealed.ts";
import { MAX_PRIVATE_TURNS, PrivateRequestError, VerificationError, type ChatTurn } from "./wire.ts";

type SealedRoute = Extract<Route, { kind: "sealed" }>;

const PHASES: Record<SealedPhase, string> = {
  attest: "checking the enclave",
  think: "sealed, waiting for the answer",
  verify: "checking the answer's evidence",
};

/** The text of the conversation, newest last, at most MAX_PRIVATE_TURNS and starting with a person's message. */
export function sealedTurns(messages: readonly AgentMessage[]): ChatTurn[] {
  const turns: ChatTurn[] = [];
  for (const message of messages) {
    if (message.role === "user") turns.push({ role: "user", content: message.content });
    else if (message.role === "assistant" && typeof message.content === "string" && message.content) turns.push({ role: "assistant", content: message.content });
  }
  let kept = turns.slice(-MAX_PRIVATE_TURNS);
  while (kept.length && kept[0]!.role !== "user") kept = kept.slice(1);
  return kept;
}

export async function runSealedOn(ctx: Ctx, route: SealedRoute, messages: AgentMessage[], payWithCredit: boolean, onEvent: (event: AgentEvent) => void, signal: AbortSignal): Promise<TurnOutcome> {
  const outcome: TurnOutcome = { messages: null, text: "", steps: 1, usage: { input: 0, output: 0 }, model: route.model, sources: [], error: null, stopped: null };
  onEvent({ type: "step_start", step: 1, at: Date.now() });
  try {
    const answer = await runSealedTurn(ctx, {
      provider: route.provider,
      model: route.upstream,
      turns: sealedTurns(messages),
      maxTokens: route.maxTokens,
      payWithCredit,
      signal,
      onPhase: (phase) => onEvent({ type: "status", text: PHASES[phase] }),
    });
    outcome.sealed = { provider: answer.provider, verified: true, checks: answer.checks };
    outcome.text = answer.content;
    outcome.messages = [...messages, { role: "assistant", content: answer.content }];
    if (answer.usage) outcome.usage = { input: answer.usage.inputTokens, output: answer.usage.outputTokens };
    onEvent({ type: "text_delta", text: answer.content });
    if (answer.usage) onEvent({ type: "usage", inputTokens: answer.usage.inputTokens, outputTokens: answer.usage.outputTokens, model: route.model });
    onEvent({ type: "private_checks", provider: answer.provider, verified: true, checks: answer.checks });
    if (answer.finishReason === "length") onEvent({ type: "notice", text: "The answer stopped at its length limit." });
    onEvent({ type: "done", steps: 1 });
  } catch (error) {
    if ((error as Error)?.name === "AbortError" && signal.aborted) throw error;
    if (error instanceof VerificationError) {
      outcome.sealed = { provider: route.provider, verified: false, checks: error.checks };
      // Said only when the server has said it.
      const money = error.charged === null ? "" : error.charged === "0" ? " You were not charged." : ` It cost ${BigInt(error.charged) < 10_000n ? "less than $0.01" : dollars(error.charged)}.`;
      outcome.error = { code: "evidence_unverified", message: `${error.message}${money}`, status: 0 };
      onEvent({ type: "private_checks", provider: route.provider, verified: false, checks: error.checks });
    } else if (error instanceof PrivateRequestError) {
      if (error.checks.length) outcome.sealed = { provider: route.provider, verified: false, checks: error.checks };
      outcome.error = { code: error.code, message: error.message, status: error.status };
    } else if (error instanceof Error && error.constructor === Error) {
      // The libraries' own refusals (an expired keyset, a malformed answer): the answer is not shown.
      outcome.error = { code: "private_failed", message: `The sealed turn failed: ${error.message}`, status: 0 };
    } else {
      throw error;
    }
  }
  return outcome;
}
