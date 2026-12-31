/**
 * One answer on the public API with an API key (POST /v1/chat/completions, streamed): plain conversation, no tools.
 * This is also the Private route: the model id with `:incognito` runs only on the enclave providers, with zero
 * retention and no fallback (web/src/server/inference/incognito.ts). HeyRobin's gateway reads the request on this route
 * and there is no receipt per answer, so the CLI labels it provider-reported.
 */
import type { AgentEvent, AgentMessage, TurnOutcome } from "./agent-turn.ts";
import { refusal, send, type Ctx } from "./http.ts";
import { feedSse, readBody, StallError } from "./stream.ts";

export const INCOGNITO = ":incognito";

export interface ApiTurnInput {
  ctx: Ctx;
  model: string;
  messages: AgentMessage[];
  signal: AbortSignal;
}

/** The conversation as the API takes it: user and assistant text only. */
export function apiMessages(messages: AgentMessage[]): { role: "user" | "assistant"; content: string }[] {
  return messages.flatMap((message): { role: "user" | "assistant"; content: string }[] => {
    if (message.role === "user") return [{ role: "user" as const, content: message.content }];
    if (message.role === "assistant" && typeof message.content === "string" && message.content) return [{ role: "assistant" as const, content: message.content }];
    return [];
  });
}

export async function runApiTurn(input: ApiTurnInput, onEvent: (event: AgentEvent) => void): Promise<TurnOutcome> {
  const outcome: TurnOutcome = { messages: null, text: "", steps: 1, usage: { input: 0, output: 0 }, model: null, sources: [], error: null, stopped: null };
  const response = await send(input.ctx, "key", "/v1/chat/completions", {
    body: { model: input.model, messages: apiMessages(input.messages), stream: true, stream_options: { include_usage: true } },
    headers: { accept: "text/event-stream" },
    signal: input.signal,
  });
  if (!response.ok) {
    const error = await refusal(response);
    outcome.error = { code: error.code, message: error.message, status: error.status };
    return outcome;
  }
  onEvent({ type: "step_start", step: 1, at: Date.now() });
  let buffer = "";
  let finished = false;
  const onData = (data: string) => {
    if (data === "[DONE]") {
      finished = true;
      return;
    }
    let chunk: Record<string, unknown>;
    try {
      chunk = JSON.parse(data) as Record<string, unknown>;
    } catch {
      return;
    }
    if (chunk.error && typeof chunk.error === "object") {
      const error = chunk.error as Record<string, unknown>;
      outcome.error = { code: typeof error.code === "string" ? error.code : "upstream_error", message: typeof error.message === "string" ? error.message : "The answer failed.", status: 0 };
      onEvent({ type: "error", code: outcome.error.code, message: outcome.error.message });
      return;
    }
    if (typeof chunk.model === "string") outcome.model = chunk.model;
    const choice = Array.isArray(chunk.choices) ? (chunk.choices[0] as Record<string, unknown> | undefined) : undefined;
    const delta = choice?.delta as Record<string, unknown> | undefined;
    const reasoning = typeof delta?.reasoning === "string" ? delta.reasoning : typeof delta?.reasoning_content === "string" ? delta.reasoning_content : "";
    if (reasoning) onEvent({ type: "reasoning_delta", text: reasoning });
    if (typeof delta?.content === "string" && delta.content) {
      outcome.text += delta.content;
      onEvent({ type: "text_delta", text: delta.content });
    }
    const usage = chunk.usage as Record<string, unknown> | undefined;
    if (usage) {
      outcome.usage = { input: Number(usage.prompt_tokens) || 0, output: Number(usage.completion_tokens) || 0 };
      onEvent({ type: "usage", inputTokens: outcome.usage.input, outputTokens: outcome.usage.output, ...(outcome.model ? { model: outcome.model } : {}) });
    }
  };
  try {
    await readBody(response, (text) => {
      buffer = feedSse(buffer, text, onData);
      return finished;
    }, { stallMs: 120_000, signal: input.signal });
    if (!finished && buffer) feedSse(buffer, "\n\n", onData);
  } catch (error) {
    if (error instanceof StallError) {
      outcome.error = { code: "stalled", message: error.message, status: 0 };
      return outcome;
    }
    throw error;
  }
  if (!outcome.error) outcome.messages = [...input.messages, { role: "assistant", content: outcome.text }];
  onEvent({ type: "done", steps: 1 });
  return outcome;
}
