/**
 * When an answer does not come: says why in one sentence instead of the raw error. At the plan's limit it offers to
 * wait for the reset, or to go on with credit or the light model until then, and when the sign-in has ended, to sign in.
 */
import { isContextOverflow, isRetryableAssistantError } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { AccountLink } from "../account/link.ts";
import { LIGHT } from "../models/defaults.ts";
import { asSaid } from "../tools/invocation.ts";
import { keepsNothing, shortName } from "../models/profiles.ts";
import type { Secrets } from "../tools/secrets.ts";
import { AWAY, BUSY_AWAY, clock, explain, GAVE_UP, inScript, NEEDS, TOO_LONG, TOO_LONG_YET } from "../words.ts";
import { ask } from "./ask.ts";
import { signInInChat } from "./signin.ts";
import type { Models } from "./models.ts";

/** A five-hour window ends within this. A week does not, and nobody leaves a terminal open for it. */
const LONGEST_WAIT = 6 * 3_600_000;
/** Asking at the very second of the reset would be refused once more. */
const GRACE = 1000;

/** The request itself was refused, so the same one would be again. */
export const REFUSED = /(?<![a-z0-9])4\d\d(?![a-z0-9])|content_filter|refus/i;
const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<boolean>((resolve) => {
    if (signal?.aborted) return resolve(false);
    const stop = () => (clearTimeout(timer), resolve(false));
    const timer = setTimeout(() => (signal?.removeEventListener("abort", stop), resolve(true)), ms);
    signal?.addEventListener("abort", stop, { once: true });
  });
/** Waits for a time of day, not for a length: a timer stands still while the computer sleeps, so the clock is looked at again and again. */
async function sleepUntil(at: number, signal?: AbortSignal): Promise<boolean> {
  while (Date.now() < at) if (!(await sleep(Math.min(at - Date.now(), 30_000), signal))) return false;
  return true;
}

const saidSomething = (content: { type: string; text?: string }[]) => content.some((part) => part.type === "toolCall" || (part.type === "text" && part.text?.trim()));

type Sent = { id: string; text: string };
/** Steps have run since the person's last message, so sending it again would order them all a second time. */
function isMidTask(ctx: ExtensionContext): boolean {
  const branch = ctx.sessionManager.getBranch();
  const from = branch.findLastIndex((entry) => entry.type === "message" && entry.message.role === "user");
  return branch.slice(from + 1).some((entry) => entry.type === "message" && entry.message.role === "toolResult");
}
const goingOn = (sentence: string) => sentence.replace(/([Ss])end the message again/g, (_, first: string) => `${first === "S" ? "T" : "t"}ell me to go on`);

/** The person's messages that no answer has come to: those after the last thing the model said. */
function unanswered(ctx: ExtensionContext): Sent[] {
  const branch = ctx.sessionManager.getBranch();
  const from = branch.findLastIndex((entry) => entry.type === "message" && (entry.message.role === "toolResult" || (entry.message.role === "assistant" && entry.message.stopReason !== "error" && saidSomething(entry.message.content))));
  return branch.slice(from + 1).flatMap((entry) => {
    if (entry.type !== "message" || entry.message.role !== "user") return [];
    const { content } = entry.message;
    const parts = typeof content === "string" ? [{ type: "text" as const, text: content }] : content;
    // A picture can't be put back into the input, so such a message stays.
    return parts.every((part) => part.type === "text") ? [{ id: entry.id, text: parts.map((part) => (part.type === "text" ? part.text : "")).join("") }] : [];
  });
}

/** The line about a used-up plan that stays in the chat, and the name under which a failed answer carries it unseen. */
export const PLAN_LINE = "robin-plan-line";
export const HELD = "robinHeld";

export const limits = (link: AccountLink, models: Models, keys?: Pick<Secrets, "asTyped">, inEditor = false) => (pi: ExtensionAPI) => {
  /** The model had begun to answer. Before that the request itself is tried again (start.ts), so once more would only keep the person waiting. */
  let begun = false;
  let failed = false;
  let goOn = false;
  let tries = 0;
  /** This chat was too long, and Pi is shortening it. */
  let shortening = false;
  /** The messages that go back into the input when this run ends without an answer to them. */
  let unsent: Sent[] = [];
  /** The person said "Not now" to what is being sent. */
  let declined = false;
  /** The sentence about the plan that is not on the screen, while a question says it. */
  let held: string | undefined;
  /** Asked to sign in since it last worked. Once is enough; after that the sentence alone says it. */
  let askedToSignIn = false;
  /** The model to go back to once the plan is there again. */
  let usual: { id: string; at: number } | undefined;

  pi.on("before_agent_start", async (_event, ctx) => {
    // Esc during a wait skips agent_before_settle, so nothing may be left over from the last run.
    failed = goOn = shortening = false;
    held = undefined;
    tries = 0;
    unsent = [];
    declined = link.gaveUp = false;
    link.away = ctx.hasUI ? (isAway, isModel) => ctx.ui.setWorkingMessage(isAway ? (isModel ? BUSY_AWAY : AWAY) : undefined) : undefined;
    if (!usual || Date.now() < usual.at) return;
    const { id } = usual;
    usual = undefined;
    // Not when the person picked another model in the meantime.
    if (ctx.model?.id === LIGHT && (await models.switchTo(ctx, id))) ctx.ui.notify(`Your plan is back, and so is ${models.find(id)?.name ?? id}.`);
  });
  pi.on("before_provider_headers", () => {
    begun = false;
  });
  pi.on("after_provider_response", ({ status }) => {
    begun = status < 300;
  });
  // Pi drops the refused answer before it shortens. When that fails, a script would end without a word, as if it had worked.
  pi.on("session_compact_failed", ({ reason }, ctx) => {
    if (reason !== "overflow" || (ctx.mode !== "print" && ctx.mode !== "json")) return;
    process.stderr.write(`${TOO_LONG}\n`);
    process.once("exit", () => (process.exitCode = 1));
  });
  pi.on("message_end", ({ message }, ctx) => {
    if (message.role !== "assistant") return undefined;
    if (message.stopReason !== "error") {
      tries = 0;
      // Whatever waited has been answered along with this.
      failed = askedToSignIn = shortening = false;
      unsent = [];
      return undefined;
    }
    const raw = message.errorMessage ?? "";
    // What repair.ts says when it gives up is said already.
    if (GAVE_UP.has(raw)) return undefined;
    const tooLong = isContextOverflow(message, ctx.model?.contextWindow ?? 0);
    // A chat that has grown too long is shortened by Pi, and then the message goes out again. Without an answer so far
    // there is nothing to shorten, and Pi would end without a word.
    // Once: what is still too long after that is said as it is.
    if (tooLong && !shortening && ctx.sessionManager.getBranch().some((entry) => entry.type === "message" && entry.message.role === "assistant" && entry.message.stopReason !== "error")) {
      shortening = true;
      return { message: { ...message, errorMessage: TOO_LONG_YET } };
    }
    if (!tooLong && begun && tries < (pi.getSettings().retry?.maxRetries ?? 0)) {
      // Pi knows a lost answer by its words. One that had begun is worth another try whatever they are, so they are put in Pi's.
      const broken = { ...message, errorMessage: `The stream was interrupted: ${raw}` };
      const known = isRetryableAssistantError(message);
      const lost = !REFUSED.test(raw) && message.content.some((part) => part.type !== "text" || part.text.trim()) && isRetryableAssistantError(broken);
      if (known || lost) {
        tries++;
        return known ? undefined : { message: broken };
      }
    }
    tries = 0;
    failed = true;
    const onScreen = ctx.mode === "tui";
    const asks = onScreen && link.state.kind === "revoked" && !link.onOwnKey;
    const model = shortName(models.find(ctx.model?.id)?.name ?? ctx.model?.name ?? "");
    // What the person can do at once with the message: send it again, after signing in or with another model.
    const waits = onScreen && !saidSomething(message.content) && (asks || link.state.kind === "offline" || NEEDS.test(raw)) ? unanswered(ctx) : [];
    unsent.push(...waits.filter(({ id }) => !unsent.some((one) => one.id === id)));
    const why = tooLong ? TOO_LONG : explain(link, raw, { asks, comesBack: waits.length ? unsent.length : 0, ...(model ? { model } : {}) });
    const text = !tooLong && isMidTask(ctx) ? goingOn(why) : why;
    if (inEditor) ctx.ui.setStatus("robin_failure", link.state.kind);
    // Pi asks again where an error names a number such as 500, and a budget can be one. Nobody else ended this answer.
    if (ctx.mode !== "tui") return { message: { ...message, errorMessage: ctx.mode === "rpc" ? text : inScript(text), ...(link.state.kind === "noCredit" && /(?<!\w)(?:429|5\d\d)(?!\w)/.test(text) ? { stopReason: "aborted" as const } : {}) } };
    // On screen Pi puts "use /bug to send a report to the developers" under every error, and those are Pi's developers.
    const { errorMessage: _raw, ...rest } = message;
    const said = message.content.filter((part) => part.type === "text" && part.text.trim());
    // The question about a used-up plan says it itself. The line is for when that ends without going on.
    if (!tooLong && link.state.kind === "planUsed" && link.state.until) {
      held = text;
      return { message: { ...rest, stopReason: "stop" as const, content: said, [HELD]: text } };
    }
    return { message: { ...rest, stopReason: "stop" as const, content: [...said, { type: "text" as const, text }] } };
  });
  /** Before whatever has been typed since, so nothing is lost. */
  function giveBack(ctx: ExtensionContext, sent: string[]): void {
    ctx.ui.setEditorText([...sent.map((text) => asSaid(keys?.asTyped(text) ?? text)), ctx.ui.getEditorText()].filter(Boolean).join("\n\n"));
  }
  // The questions and the wait sit in turn_end because the run is still open there, so Esc ends them.
  pi.on("turn_end", async (_event, ctx) => {
    if (!failed || !ctx.hasUI) return;
    const { state } = link;
    // On screen the box is the one way back, so it comes every time. An app is asked once.
    if (!inEditor && state.kind === "revoked" && !link.onOwnKey && !(ctx.mode === "tui" ? declined : askedToSignIn)) {
      goOn = await signInAgain(ctx);
      declined = !goOn;
    }
    if (state.kind === "planUsed" && state.until) await atTheLimit(ctx, state.until, state.left === true);
    if (held && !goOn) pi.appendEntry(PLAN_LINE, { text: held });
    held = undefined;
  });
  async function signInAgain(ctx: ExtensionContext): Promise<boolean> {
    askedToSignIn = true;
    const answer = await ask(ctx, { title: "Your sign-in has ended.", choices: [{ id: "no", label: "Not now" }, { id: "yes", label: "Sign in and go on" }], blocks: true, holds: true });
    if (answer !== "yes") return false;
    // The chat reads the keys, so on screen the code is typed into the part's own field. An app only shows the address.
    const sheet = ctx.mode === "tui" ? signInInChat(ctx.ui, process.env) : undefined;
    const stops = [ctx.signal, sheet?.stop].filter((signal) => signal !== undefined);
    try {
      await link.signIn({
        openBrowser: true,
        canType: false,
        again: "Send the message again.",
        onUrl: (url) => ctx.ui.notify(`Connect this computer in the browser window that opens now. If none opens, go to ${url}`),
        ...sheet,
        ...(stops.length ? { signal: AbortSignal.any(stops) } : {}),
      });
      return true;
    } catch (error) {
      if (!ctx.signal?.aborted && !sheet?.stop.aborted) ctx.ui.notify(error instanceof Error ? error.message : String(error), "warning");
      return false;
    } finally {
      sheet?.close();
    }
  }
  /** `left`: the plan has room, but not for this request, so a lighter model could still run. A window that is used up is so for all. */
  async function atTheLimit(ctx: ExtensionContext, at: number, left: boolean): Promise<void> {
    await link.refresh();
    const wait = at - Date.now() + GRACE;
    // It keeps what it is sent, so it is no way on for a chat on a model that doesn't.
    const light = (left || link.payer === "credit") && ctx.model?.id !== LIGHT && !keepsNothing(ctx.model?.id) ? models.find(LIGHT) : undefined;
    // The first one is what a hasty Enter picks, and that must not spend anything.
    const choices = [
      ...(wait <= LONGEST_WAIT ? [{ id: "wait", label: "Wait until then" } as const] : []),
      ...(light ? [{ id: "light", label: `Go on with ${light.name}` } as const] : []),
      { id: "no", label: "Stop here" } as const,
      ...(link.canUseCredit ? [{ id: "yes", label: "Go on with credit" } as const] : []),
    ];
    if (choices.length === 1) return;
    const title = link.canUseCredit ? `Shall I go on with your credit until ${clock(at)}?` : left ? `This is more than your plan has left until ${clock(at)}.` : `Your plan is used up until ${clock(at)}.`;
    const answer = await ask(ctx, { title, choices, blocks: true });
    if (answer === "yes") {
      link.useCredit(at);
      await models.follow(ctx);
      goOn = true;
    } else if (answer === "light") {
      const from = ctx.model?.id;
      goOn = await models.switchTo(ctx, LIGHT);
      if (goOn && from) usual = { id: from, at };
    } else if (answer === "wait") {
      ctx.ui.setWorkingMessage(`Going on at ${clock(at)}. Esc to stop.`);
      // The answer may come hours after the question, so the time is what holds and not how long it was away then.
      goOn = await sleepUntil(at + GRACE, ctx.signal);
      ctx.ui.setWorkingMessage();
    }
  }
  // The model never sees the sentence about the failure, and after a wait or a step down it is asked again.
  pi.on("agent_before_settle", (event, ctx) => {
    if (!failed) return undefined;
    const again = goOn;
    failed = goOn = false;
    const waited = unsent;
    unsent = [];
    // Pi sets the exit code for text only.
    if (!again && ctx.mode === "json") process.exitCode = 1;
    // Left as it is, a script ends with this error and its exit code. Pi keeps failed answers from the model by itself.
    if (!again && ctx.mode !== "tui") return undefined;
    const branch = ctx.sessionManager.getBranch();
    const last = branch.findLast((entry) => entry.type === "message" && entry.message.role === "assistant");
    if (!last) return undefined;
    // Every failed answer to the waiting messages goes. The messages themselves go only where they are given back.
    const first = branch.findIndex((entry) => entry.id === waited[0]?.id);
    const failures = first < 0 ? [] : branch.slice(first).filter((entry) => entry.type === "message" && entry.message.role === "assistant");
    if (!again && waited.length) giveBack(ctx, waited.map(({ text }) => text));
    const gone = new Set([last, ...failures].map((entry) => entry.id).concat(again ? [] : waited.map(({ id }) => id)));
    return { entries: [...event.entries, ...[...gone].map((targetId) => ({ type: "context_edit" as const, targetId, replacement: null }))], continue: again };
  });
};
