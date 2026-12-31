/**
 * Looks at every piece of an answer before Pi reads it. Hosts number their tool calls in odd ways, send a piece twice or
 * leave the end out, and Pi takes each piece at its word: two calls run into one, half a command runs, or one id stands
 * for two calls and no maker takes the chat back.
 *
 * Which piece belongs to which call is decided as in Oh My Pi (MIT, Copyright (c) 2025 Mario Zechner, 2025-2026 Can
 * Bölük, 2026 Stencil Labs, Inc.), packages/ai/src/providers/openai-completions.ts at 02ff784. Changed: a second call
 * under an id that was used before is a call of its own.
 */
import { HALF, STOPPED } from "../words.ts";
import { idKey, ownId } from "./calls.ts";
import { Repeats } from "./repeats.ts";

export type Wire = "anthropic-messages" | "openai-responses" | "openai-completions";
type Json = Record<string, any>;
/** `id` is the host's, `own` is ours: no other call of the chat has it. */
type Call = { index: number; id: string; own: string; text: string };

const idOf = (id: unknown): string => (typeof id === "string" ? id : typeof id === "number" ? `call_${id}` : "");
const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const isWhole = (text: string): boolean => {
  try {
    return isObject(JSON.parse(text));
  } catch {
    return false;
  }
};

/** For one answer. */
export class Stream {
  private readonly answer = new Repeats();
  private readonly rest = new Repeats();
  private readonly calls: Call[] = [];
  /** The call that last spoke in a place of the host's own counting. */
  private readonly places = new Map<string, Call>();
  /** Tool calls that have begun and not ended, by the host's index, with their arguments so far. */
  private readonly open = new Map<number, string>();
  private hasCall = false;
  private readonly seen = new Set<string>();
  /** Ids that came without a name, so their pieces were taken for more of the call before them. */
  private readonly adopted = new Set<string>();
  /** The host's ids in this answer, to ours. */
  private readonly ids = new Map<string, string>();
  private readonly wire: Wire;
  private readonly used: Set<string>;

  /** `earlier`: the ids of the calls in the chat so far. */
  constructor(wire: Wire, earlier: Iterable<string> = []) {
    this.wire = wire;
    this.used = new Set(Array.from(earlier, idKey));
  }

  private own(id: string): string {
    const own = this.ids.get(id) ?? ownId(id, this.used);
    this.ids.set(id, own);
    return own;
  }

  /** Puts a piece right where it stands. Throws when the answer has to end here. */
  read(piece: unknown): void {
    if (!isObject(piece)) return;
    if (this.wire === "openai-completions") this.readChat(piece);
    else if (this.wire === "anthropic-messages") this.readMessages(piece);
    else this.readResponses(piece);
  }

  private watch(answer: unknown, rest: unknown): void {
    if ((typeof answer === "string" && this.answer.push(answer, true)) || (typeof rest === "string" && this.rest.push(rest, false))) throw new Error(STOPPED.repeats);
  }

  private readChat(piece: Json): void {
    const delta = piece.choices?.[0]?.delta;
    if (!isObject(delta)) return;
    const calls: Json[] = Array.isArray(delta.tool_calls) ? delta.tool_calls.filter(isObject) : [];
    if (delta.tool_calls) delta.tool_calls = calls;
    // Gemini's sealed thoughts name the call they belong to.
    for (const thought of Array.isArray(delta.reasoning_details) ? delta.reasoning_details : []) {
      const id = idOf(thought?.id);
      if (id && this.used.has(idKey(id))) thought.id = this.own(id);
    }
    calls.forEach((call, place) => this.place(call, place));
    // The host says that there was a call, and none came.
    if (piece.choices[0].finish_reason === "tool_calls" && !this.calls.length) throw new Error(HALF);
    this.watch(delta.content, delta.reasoning ?? delta.reasoning_content);
    for (const call of calls) this.watch(undefined, call.function?.arguments);
  }

  /** Gives a piece of a call an index that is that call's alone. */
  private place(piece: Json, place: number): void {
    const said: Json = piece.function ?? piece.custom ?? {};
    // Some hosts send the arguments as they are and not as text.
    if (said.arguments && typeof said.arguments !== "string") said.arguments = JSON.stringify(said.arguments);
    const text: string = said.arguments ?? "";
    const id = idOf(piece.id);
    const key = typeof piece.index === "number" ? `${piece.index}` : `without ${place}`;
    const here = this.places.get(key);
    const same = id ? this.calls.find((call) => call.id === id) : undefined;
    let call: Call | undefined;
    if (here && (!id || !here.id || here.id === id)) call = here;
    else if (same && (here || !said.name)) call = same;
    // A new id for every piece of one call. Only its first piece has the name.
    else if (here && !said.name) {
      call = here;
      this.adopted.add(id);
    }
    // With neither an index nor an id, a name and other arguments after whole ones begin the next call.
    if (here && call === here && typeof piece.index !== "number" && !id && !here.id && said.name && text && text !== here.text && isWhole(here.text)) call = undefined;
    if (!call) {
      // The words of this call came before its name and went to another one.
      if (this.adopted.has(id)) throw new Error(HALF);
      call = { index: this.calls.length, id, own: id && !same ? this.own(id) : ownId(id, this.used), text: "" };
      this.calls.push(call);
    }
    this.places.set(key, call);
    call.id ||= id;
    piece.id = call.own;
    call.text += text;
    piece.index = call.index;
  }

  private readMessages(piece: Json): void {
    const { type, index, delta } = piece;
    if (type === "content_block_start") {
      const { type: kind, id } = piece.content_block ?? {};
      if (this.isTwice(`${index} ${kind} ${id}`)) return void (piece.type = "ping");
      this.checkOpen();
      if (kind !== "tool_use") return;
      this.open.set(index, "");
      this.hasCall = true;
      piece.content_block.id = ownId(idOf(id), this.used);
    } else if (type === "content_block_delta" && isObject(delta)) {
      const text = this.open.get(index);
      // Pi leaves out what comes before a call has begun or after its end.
      if (delta.partial_json && text === undefined) throw new Error(HALF);
      if (text !== undefined) this.open.set(index, text + (delta.partial_json ?? ""));
      this.watch(delta.text, delta.partial_json ?? delta.thinking);
    } else if (type === "content_block_stop") this.open.delete(index);
    else if (type === "message_delta" && delta?.stop_reason && delta.stop_reason !== "max_tokens") {
      this.checkOpen();
      if (delta.stop_reason === "tool_use" && !this.hasCall) throw new Error(HALF);
    }
  }

  /** A call whose end never came. Pi would run it with what it had until then. */
  private checkOpen(): void {
    if ([...this.open.values()].some((text) => !isWhole(text))) throw new Error(HALF);
  }

  private readResponses(piece: Json): void {
    const { type, output_index: index, item } = piece;
    if (type === "response.output_item.added" || type === "response.output_item.done") {
      const id = item?.id ?? item?.call_id;
      // Pi would make a second call of it.
      if (id && this.isTwice(`${type} ${index} ${id}`)) return void (piece.type = "response.in_progress");
      if (!/^(function|custom_tool)_call$/.test(item?.type ?? "")) return;
      item.call_id = this.own(`${item.call_id ?? ""}|${id ?? index}`).split("|")[0];
      if (type === "response.output_item.added") this.open.set(index, "");
      else this.open.delete(index);
    } else if (type === "response.completed" && this.open.size) throw new Error(HALF);
    else if (typeof piece.delta === "string") this.watch(type === "response.output_text.delta" ? piece.delta : undefined, type === "response.output_text.delta" ? undefined : piece.delta);
  }

  private isTwice(what: string): boolean {
    if (this.seen.has(what)) return true;
    this.seen.add(what);
    return false;
  }
}
