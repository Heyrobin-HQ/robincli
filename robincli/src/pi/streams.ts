/**
 * Whatever a model or its host sends: Pi gets an answer it can read (tools/stream.ts), the chat stays one that every
 * maker takes, and a model that only repeats itself or only calls tools it made up is stopped, with the reason said.
 */
import { getApiProvider, registerApiProvider } from "@earendil-works/pi-ai/compat";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { safeName } from "../tools/calls.ts";
import { toolName } from "../tools/repair.ts";
import { beforeRepeats } from "../tools/repeats.ts";
import { Stream, type Wire } from "../tools/stream.ts";
import { HALF, STOPPED } from "../words.ts";

const WIRES: Wire[] = ["anthropic-messages", "openai-responses", "openai-completions"];
/** Answers in a row that called nothing but tools that don't exist. As in Hermes Agent. */
const UNKNOWN = 8;
const AGAIN = "Your last reply was stopped because it kept repeating itself. No tool ran. Go on another way, or give your final answer.";
/** OpenAI's library, about a line of the answer that was cut in half. */
const CUT_LINE = /malformed server-sent event/i;
/** What it writes across the screen then. */
const NOISE = /^(Could not parse message into JSON|From chunk):$/;

/**
 * Pi calls onProviderStreamEvent with every parsed piece before it reads it. It means that for looking only, so the tests
 * have to show with every new Pi that a change still counts. An error thrown there ends the answer and the connection.
 */
export function lookAhead(): void {
  for (const api of WIRES) {
    const pi = getApiProvider(api);
    if (!pi) throw new Error(`Pi no longer speaks ${api}.`);
    registerApiProvider({
      ...pi,
      streamSimple(model, context, options) {
        const earlier = context.messages.flatMap((message) => (message.role === "assistant" ? message.content.flatMap((part) => (part.type === "toolCall" ? [part.id] : [])) : []));
        const stream = new Stream(api, earlier);
        // Pi's reader for Claude leaves the connection open, and the model would write on and be paid for it. It is closed
        // once the answer is made, because Pi would take it for the person's Esc before that.
        const stop = new AbortController();
        const signal = AbortSignal.any([stop.signal, ...(options?.signal ? [options.signal] : [])]);
        const onProviderStreamEvent: NonNullable<typeof options>["onProviderStreamEvent"] = async (piece, of) => {
          try {
            stream.read(piece);
          } catch (error) {
            void answer.result().finally(() => stop.abort());
            throw error;
          }
          await options?.onProviderStreamEvent?.(piece, of);
        };
        const answer = pi.streamSimple(model, context, { ...options, signal, onProviderStreamEvent });
        return answer;
      },
    });
  }
  const { error } = console;
  console.error = (...words: unknown[]) => (NOISE.test(String(words[0])) ? undefined : error(...words));
}

export function streams(pi: ExtensionAPI): void {
  let asked = false;
  let again = false;
  let unknown = 0;
  pi.on("before_agent_start", () => {
    asked = again = false;
    unknown = 0;
  });
  pi.on("message_end", ({ message }) => {
    if (message.role !== "assistant" || message.stopReason === "aborted") return undefined;
    if (message.stopReason === "error") {
      if (CUT_LINE.test(message.errorMessage ?? "")) return { message: { ...message, errorMessage: HALF } };
      if (message.errorMessage !== STOPPED.repeats) return undefined;
      // The second time that sentence is the answer.
      if (asked) return { message: { ...message, content: [] } };
      asked = again = true;
      const { errorMessage: _why, ...rest } = message;
      const content = message.content.flatMap((part) => (part.type === "text" ? [{ ...part, text: beforeRepeats(part.text) }] : []));
      return { message: { ...rest, content, stopReason: "stop" as const } };
    }
    const tools = pi.getActiveTools();
    const named = (name: string) => safeName(toolName(name, tools), tools);
    const names = message.content.flatMap((part) => (part.type === "toolCall" ? [part.name] : []));
    unknown = !names.length || names.some((name) => tools.includes(named(name))) ? 0 : unknown + 1;
    if (unknown === UNKNOWN) return { message: { ...message, content: [], stopReason: "error" as const, errorMessage: STOPPED.tools } };
    if (names.every((name) => named(name) === name)) return undefined;
    return { message: { ...message, content: message.content.map((part) => (part.type === "toolCall" ? { ...part, name: named(part.name) } : part)) } };
  });
  pi.on("agent_before_settle", (event) => {
    if (!again) return undefined;
    again = false;
    return { entries: [...event.entries, { type: "custom_message", customType: "robin-nudge", content: AGAIN, display: false }], continue: true };
  });
}
