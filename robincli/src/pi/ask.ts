/**
 * Questions to the person, one place for all of them. A question that pops up while someone types would take their keys,
 * and the Enter that ends their sentence would answer it, so it waits for a pause first.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const PAUSE_MS = 1000;
let lastKey = 0;

// Pi's turn signal is absent while idle. A trust question or a command
// can still be waiting then, including during the pause after a key.
const closing = new WeakMap<ExtensionContext["sessionManager"], AbortSignal>();
export const chatSignal = (ctx: ExtensionContext): AbortSignal | undefined => closing.get(ctx.sessionManager);

export function watchKeys(pi: ExtensionAPI): void {
  const chat = new AbortController();
  pi.on("session_shutdown", () => chat.abort());
  pi.on("session_start", (_event, ctx) => {
    closing.set(ctx.sessionManager, chat.signal);
    if (ctx.mode !== "tui") return;
    ctx.ui.onTerminalInput(() => {
      lastKey = Date.now();
      return undefined;
    });
  });
}

export type ChoiceReply = { kind: "pick"; ids: string[] } | { kind: "text"; text: string };

export type Question<Id extends string> = {
  title: string;
  /** Short muted note at the right of the first line, such as "1 of 3". */
  badge?: string;
  /** What the question is about: a command for the shell, or a file. */
  detail?: { text: string; shell: boolean };
  /** The tool call that waits for the answer. */
  callId?: string;
  /** In the order they show. The first one is what a hasty Enter picks, so it is the harmless one, or it holds for this once. */
  choices: readonly { id: Id; label: string; detail?: string }[];
  /** The agent stands still until this is answered. */
  blocks?: boolean;
  /** What the terminal reports as blocked. Defaults to permission when `blocks` is set. */
  kind?: "permission" | "question";
  /** Vertical rows with aligned labels and muted details instead of horizontal pills. */
  layout?: "list";
  /** Multiple choices may be marked with Space before Enter hands them in. */
  isMany?: boolean;
  /** Digits 1 to 4 pick or mark a row at once when the box is empty. */
  digits?: boolean;
  /** What is typed in the box answers this question directly instead of sending a separate chat message. */
  freeText?: boolean;
  /** Empty-box placeholder while this question is open. */
  placeholder?: string;
  /** Nothing typed is sent while it waits, and the foot shows its keys. */
  holds?: boolean;
  /** Not left for the next start on the very first one, but asked after the theme. */
  soon?: boolean;
  /** What it counts as when the person writes a sentence instead of choosing. The sentence goes to the model as always. */
  instead?: Id;
  /** Asked when another question stood before this one, whose answer may hold for this one too. */
  given?: () => Promise<Id | undefined>;
  /** External cancellation for idle prompts such as the Plan handoff. */
  signal?: AbortSignal;
  /** Receives the full choice set or typed reply for multi-select and free-text questions. */
  onReply?: (reply: ChoiceReply) => void;
};

/** Our own screen. In every other mode Pi asks. */
type Asker = (question: Question<string>, signal?: AbortSignal) => Promise<string | undefined>;
let onScreen: Asker | undefined;
let inEditor: ((ctx: ExtensionContext, question: Question<string>, signal?: AbortSignal) => Promise<string | undefined>) | undefined;
export function askInEditor(asker: NonNullable<typeof inEditor>): void {
  inEditor = asker;
}
export function askOnScreen(asker: Asker): void {
  onScreen = asker;
}

/** Work of ours that the person waits for. Our own screen says so when it takes longer than a moment. */
let atWork: ((words: string, work: Promise<unknown>) => void) | undefined;
export function sayDuring(say: (words: string, work: Promise<unknown>) => void): void {
  atWork = say;
}
export function during<T>(words: string, run: () => Promise<T>): Promise<T> {
  const work = run();
  atWork?.(words, work);
  return work;
}

/** A question as the person reads it: with the names of their keys, not with our marks (secrets.ts sets it). */
let told: (text: string) => string = (text) => text;
export function nameKeys(by: (text: string) => string): void {
  told = by;
}

/** Ends with the last question that can still be answered by the one before it. */
let last: Promise<unknown> | undefined;

/** The chosen id, or undefined when the person pressed Esc or stopped the turn. */
export async function ask<Id extends string>(ctx: ExtensionContext, question: Question<Id>): Promise<Id | undefined> {
  const chat = chatSignal(ctx);
  if (chat?.aborted) return undefined;
  if (chat) {
    const stop = question.signal ?? (question.blocks ? ctx.signal : undefined);
    question = { ...question, signal: stop ? AbortSignal.any([chat, stop]) : chat };
  }
  if (!question.given) return askNow(ctx, question);
  const before = last;
  const mine = (async () => {
    await before?.catch(() => undefined);
    if (question.signal?.aborted) return undefined;
    const given = before && !ctx.signal?.aborted && await question.given!();
    if (question.signal?.aborted) return undefined;
    return given || askNow(ctx, question);
  })();
  last = mine;
  try {
    return await mine;
  } finally {
    if (last === mine) last = undefined;
  }
}
/** Asks a question that can return multiple choices or free-form typed text. */
export async function askChoice(ctx: ExtensionContext, question: Omit<Question<string>, "onReply">): Promise<ChoiceReply | undefined> {
  let reply: ChoiceReply | undefined;
  const chosen = await ask(ctx, { ...question, onReply: (value) => void (reply = value) });
  if (reply) return reply;
  return chosen === undefined ? undefined : { kind: "pick", ids: [chosen] };
}

async function askNow<Id extends string>(ctx: ExtensionContext, question: Question<Id>): Promise<Id | undefined> {
  const { title, detail, choices, blocks, kind } = question;
  const signal = question.signal ?? (blocks ? ctx.signal : undefined);
  while (Date.now() - lastKey < PAUSE_MS && !signal?.aborted) await new Promise((resolve) => setTimeout(resolve, 100));
  if (signal?.aborted) return undefined;
  if (onScreen && ctx.mode === "tui") return (await onScreen(question, signal)) as Id | undefined;
  if (inEditor && ctx.mode === "rpc") return (await inEditor(ctx, question, signal)) as Id | undefined;
  const answer = await ctx.ui.select(told(detail ? `${title}\n${detail.text}` : title), choices.map((choice) => choice.label), { ...(signal ? { signal } : {}), blockedKind: kind ?? (blocks ? "permission" : "question") });
  const matched = choices.find((choice) => choice.label === answer);
  if (matched) {
    question.onReply?.({ kind: "pick", ids: [matched.id] });
    return matched.id;
  }
  if (answer !== undefined && question.freeText) {
    question.onReply?.({ kind: "text", text: answer });
    return "__text__" as Id;
  }
  return undefined;
}
