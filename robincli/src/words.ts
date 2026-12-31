/**
 * What RobinCLI says about the account, limits and errors: what happened and what to do, in two sentences at the most.
 * Robin says "I" where he could not do something. Money and the account are plain facts, and HeyRobin never acts.
 */
import type { Allowance, AllowanceWindow } from "../../cli/src/account.ts";
import type { Account, AccountLink } from "./account/link.ts";
import type { Payer } from "./account/payer.ts";
import { serverError } from "./account/state.ts";
import { CALLED } from "./called.ts";
import { planOf } from "./models/defaults.ts";
import { keepsNothing, type Profile } from "./models/profiles.ts";

/**
 * Whether credit and plans can be bought. Nothing the server answers says so yet. On the day they can, this line is the
 * change: from then on people are told where to buy.
 */
const ON_SALE: boolean = false;
const NOT_ON_SALE = "credit isn't on sale yet";

/** Free credit pays for a request only up to a size. The server's own refusal would speak of buying credit. */
export const TOO_LONG_FOR_FREE = "This chat has grown too long for free credit. Start a new one with /new.";
export const PICTURE_TOO_LARGE_FOR_FREE = "A picture in this chat is too large for free credit. Start a new one with /new and send a smaller picture.";
export const TOO_LITTLE_FREE = "There isn't enough free credit left for this.";
export const DISK_FULL = "The disk is full, so I can't save this chat. Make room, then send it again.";

const FREE_NAME = "Mistral 5 Flash";
const doesntPay = (server: string, what: string, model?: string) => `Free credit doesn't pay for ${what}. Pick another one with /model${model === FREE_NAME ? "" : `, such as ${FREE_NAME}`}${ON_SALE ? `, or add credit at ${page(server, "credit")}` : ""}.`;
/** Said before a message is written for such a model. */
export const notOnFree = (server: string, { id, name }: Pick<Profile, "id" | "name">): string => doesntPay(server, keepsNothing(id) ? "models that keep nothing" : name);

const WEEKDAYS_REACH = 6 * 86_400_000;
/** A time of day, with the weekday when it is not today and the date when that weekday comes twice. */
export function clock(at: number, now = Date.now()): string {
  const today = new Date(at).toDateString() === new Date(now).toDateString();
  const day = today ? {} : at - now > WEEKDAYS_REACH ? ({ day: "numeric", month: "long" } as const) : ({ weekday: "long" } as const);
  // Some languages put a narrow space into a time, which terminals draw as wide as they like.
  return new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", ...day }).replace(/\s/g, " ");
}

const page = (server: string, path: string) => `${new URL(server).host}/${path}`;
const money = (dollars: number) => (dollars > 0 && dollars < 0.01 ? "less than $0.01" : `$${dollars.toFixed(2)}`);

/** Said of an answer whose tool calls did not come whole. In these words, because Pi asks again after one that "ended without" its end. */
export const HALF = "The answer ended without the rest of a tool call.";

/** What went wrong with a request, while it is tried again. */
export function trouble(raw: string): string {
  return raw === HALF ? "The answer was cut short." : LOST.test(raw) ? "Connection lost." : BUSY.test(raw) ? "The model is busy." : "The model isn't answering.";
}

const NEXT = "Try again, or pick another one with /model.";
const BUSY = /\b429\b|rate.?limit|too many requests/i;
const LOST = /connection|terminated|other side closed|socket|ECONN|EPIPE|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|getaddrinfo|fetch failed|network|ended (?:without|before)/i;
/** A web page where an answer should be. A server that is down (5xx) shows one too, and that is said as always. */
const PAGE = /^(?!.{0,40}\b5\d\d\b)[\s\S]*<(?:!doctype|html|head|body|\?xml)\b/i;
/** The Messages format carries no code, so the server's sentence is read too. */
const PAUSED = /allowance_unavailable|plans are paused/i;
const DOWN = /\b5\d\d\b|overloaded|unavailable|server.?error|api_error|internal.?error/i;

/** What the screen can do about a failure, and words for it. */
export type Told = {
  /** The model's name. */
  model?: string;
  /** A box asks to sign in, so no command is named. */
  asks?: boolean;
  /** How many messages go back into the input. */
  comesBack?: number;
};
/** HeyRobin's refusal of a model the plan doesn't run (web/src/server/inference/errors.ts planModel). */
export const NEEDS = /This model needs (Pro\+?|Max)\./;
export const needs = (model: string, plan = "Pro"): string => `${model} needs ${plan}. Choose another with /model.`;
/** Said while a request waits for the server. */
export const AWAY = "The connection is gone, so I'm trying again. Esc to stop.";
export const BUSY_AWAY = "The model isn't answering, so I'm trying again. Esc to stop.";

/**
 * Why an answer did not come. The account's state says it when the account is the reason, else the raw error does. Never
 * the HTTP library's words, an address or JSON.
 */
export function explain({ state, server, onOwnKey, known }: Pick<AccountLink, "state" | "server" | "onOwnKey"> & Partial<Pick<AccountLink, "known">>, raw: string, { model, asks, comesBack }: Told = {}): string {
  const plan = NEEDS.exec(raw)?.[1];
  if (plan && model) return needs(model, plan);
  const credit = page(server, "credit");
  if (raw === TOO_LONG_FOR_FREE || raw === PICTURE_TOO_LARGE_FOR_FREE || raw === DISK_FULL) return raw;
  if (raw === TOO_LITTLE_FREE) return `${raw}${ON_SALE ? ` Add credit at ${credit}.` : ""}`;
  if (raw === HALF) return `The model's answers kept coming in broken. ${NEXT}`;
  // The server says it with the same number as a busy model, and another model would not help here.
  if (/as soon as your other requests are done/i.test(raw)) return "Your other requests hold the rest of your plan. Send the message again when they are done.";
  switch (state.kind) {
    case "revoked":
      return onOwnKey ? `The key in HEYROBIN_API_KEY no longer works. Set another one, or remove it and run ${CALLED} login.` : `You're signed out, so I can't go on.${asks ? "" : ` Run ${CALLED} login.`}`;
    case "planUsed":
    {
      const until = state.until ? ` until ${clock(state.until)}` : " for now";
      return state.left ? `This needs more than your plan has left${until}. A lighter model may still work, so pick one with /model.` : `Your plan is used up, so I can't go on${until}.`;
    }
    case "noCredit":
      // A few cents of bought credit, and the server speaks of those. What there is to go on with is free credit all the same.
      if (state.what === "freeCredit" || (state.what === "credit" && model && known?.credit?.free)) return doesntPay(server, "this model", model);
      // Nobody can buy any yet, but the page gives a new account some.
      if (state.what === "credit" && !ON_SALE && known?.credit && known.credit.own + known.credit.free <= 0) return `This needs credit. New accounts can get free credit at ${credit}.`;
      if (state.what === "credit") return ON_SALE ? `There isn't enough HeyRobin credit for this. Add credit at ${credit}, then send the message again.` : `This needs HeyRobin credit, and ${NOT_ON_SALE}.`;
    {
      // The server knows whose limit it is and how large, and names the place to raise it.
      const theirs = serverError(raw).message.replace(/ \(HTTP \d{3}\)/, "");
      if (theirs.includes("Settings, Developers")) return theirs;
      const where = `in Settings, Developers, on ${new URL(server).host}`;
      return onOwnKey ? `The key in HEYROBIN_API_KEY has reached its credit limit. Raise it ${where}.` : `RobinCLI's key has reached its limit. Run ${CALLED} login to get a new one, or raise it ${where}.`;
    }
    case "rateLimited":
      return "The model is busy. Send the message again in a moment.";
    case "offline":
      if (state.why) return state.why;
      if (comesBack) return `I lost the connection to HeyRobin. Your ${comesBack > 1 ? "messages are" : "message is"} back below. Press enter to send ${comesBack > 1 ? "them" : "it"} again.`;
      return "I lost the connection to HeyRobin. Check your network, then send the message again.";
    case "signedIn":
    case "renewed":
  }
  if (PAGE.test(raw)) return "A web page came back instead of an answer, probably from a proxy, a firewall or this network's sign-in. Get past it, then send the message again.";
  if (LOST.test(raw)) return "I lost the connection to HeyRobin. Check your network, then send the message again.";
  if (PAUSED.test(raw)) return "Plans are paused. Send the message again in a few minutes.";
  if (DOWN.test(raw)) return "The model isn't answering. Pick another one with /model, or send the message again later.";
  // The server names a status in some of its sentences, which tells a person nothing.
  return serverError(raw).message.replace(/ \(HTTP \d{3}\)/, "") || "I couldn't finish this, and there is no word on why. Send the message again.";
}

const listed = (names: string[]) => names.join(", ").replace(/, ([^,]*)$/, " and $1");

/** Pi's note that MCP servers need the person, one `name: state` in each line, as what to do about each. */
export function serversNeed(lines: string[]): string {
  const signIn: string[] = [];
  const failed: { name: string; why: string }[] = [];
  const said: string[] = [];
  for (const line of lines) {
    const [, name = "", state = ""] = /^([^:]+): (.*)$/.exec(line.trim()) ?? [];
    if (state === "needs sign-in") signIn.push(name);
    else if (name === "config") said.push(`I couldn't read an MCP server's entry. ${state}`);
    else if (state.startsWith("failed")) {
      const raw = state.replace(/^failed(?::\s*)?/, "").trim();
      const why = raw.length > 80 ? `${raw.slice(0, 79).trimEnd()}…` : raw;
      failed.push({ name, why });
    } else if (name) said.push(`Some tools of ${name} can't be used with this model.`);
  }
  const typed = (command: string, names: string[]) => names.map((name) => `/mcp ${command} ${name}`).join(", then ");
  if (failed.length) {
    const named = failed.map(({ name, why }) => (why ? `${name} (${why})` : name));
    said.unshift(`I couldn't start ${listed(named)}. Type ${typed("reconnect", failed.map(({ name }) => name))} to try again.`);
  }
  if (signIn.length) said.unshift(`${listed(signIn)} ${signIn.length > 1 ? "want" : "wants"} you to sign in. Type ${typed("login", signIn)}.`);
  return said.join(" ");
}

/** A script has no /model. There the model is named when it starts. */
export const inScript = (text: string): string => text.replace(/with \/model(?! in a chat)/g, "with --model").replace("/model has others.", "Run robin models to choose another.");

export const TOO_LONG = "That is too long for this model to read at once. Send less, or pick another one with /model.";
/** The same where Pi shortens the chat next. It knows such a refusal by "prompt is too long". */
export const TOO_LONG_YET = "The prompt is too long for this model. Send less, or pick another one with /model.";
export const ONLY_WROTE = "The model wrote its next step down instead of doing it, so nothing ran. Try again, or pick another one with /model.";
export const NO_ANSWER = "The model gave no answer, also when it was asked again. Try again, or pick another one with /model.";
export const CUT = "The answer is longer than one reply can be, so its end is missing. Ask for the rest.";
export const LOOPED = "The model repeated the same step without getting further, so I stopped it. Tell me how to go on.";

/** What the chat ends with when Robin gave up. It is an answer to Pi, and no success. */
export const GAVE_UP: ReadonlySet<string> = new Set([ONLY_WROTE, NO_ANSWER, LOOPED]);

/** Why an answer was ended before the model was done. */
export const STOPPED = {
  repeats: `The model kept repeating itself and was stopped. ${NEXT}`,
  tools: `The model kept calling tools that don't exist and was stopped. ${NEXT}`,
};

const WINDOWS: Record<AllowanceWindow["kind"], string> = { day: "Today", five_hour: "5 hours", week: "Week", month: "Month" };

export type UsageRow = { label: string; used: number; resetsAt: number | undefined };

/** The plan's windows as shares and reset times. Never an amount. */
export function usageRows(allowance: Allowance | null): UsageRow[] {
  return (allowance?.windows ?? []).map(({ kind, used, resetsAt }) => ({ label: WINDOWS[kind] ?? kind, used, resetsAt: resetsAt ? Date.parse(resetsAt) : undefined }));
}

/** `spent` is what this chat has cost in dollars, and is only named while credit pays. */
export function creditLines({ credit }: Account, by: Payer, spent: number): string[] {
  if (by !== "credit") return [];
  const names = credit && [...(credit.own > 0 || credit.free <= 0 ? [`Credit left: ${money(credit.own)}`] : []), ...(credit.free > 0 ? [`Free credit left: ${money(credit.free)}`] : [])];
  const left = names ? [names.join(", and ").replace(", and Free", ", and free")] : [];
  // The server doesn't say what an answer cost, so it is counted here at the prices in the list.
  return [`This chat used ${spent < 0.01 ? "" : "about "}${money(spent)} of your HeyRobin credit.`, ...left];
}

/** Where the plan never pays for RobinCLI it says what the plan is for. */
export const planLine = ({ allowance, start }: Account): string => `${planOf(allowance?.plan).name}${start ? "" : ", used in HeyRobin's apps"}`;

/** What /usage says where there is no screen of ours. */
export function usageLines(account: Account, by: Payer, spent: number, now = Date.now()): string[] {
  const lines = creditLines(account, by, spent);
  if (account.allowance) {
    lines.push(planLine(account));
    for (const row of usageRows(account.allowance)) lines.push(`  ${row.label}: ${Math.round(row.used * 100)}% used${row.resetsAt ? `, resets ${clock(row.resetsAt, now)}` : ""}`);
  }
  return lines;
}

/** What is left of what pays: for the note at the foot, and for the light, which gets shorter with it. */
export type Budget = {
  /** 0 to 1. From LOW on it counts as running out, at 1 it is gone. */
  used: number;
  words: string;
  /** For a narrow window. */
  short: string;
  /** When it is back, or where to get more. */
  then?: string;
};
export const LOW = 0.8;
export const OPENCODE_NOTE = "OpenCode's plugins and formatters don't run here.";
/** Credit has no end to measure from. This many dollars count as plenty, so the light starts to shrink at two. */
const PLENTY = 10;
/** All the free credit a new account can earn. */
const FREE_PLENTY = 1.5;

export function budgetOf(account: Account, by: Payer, now = Date.now()): Budget | undefined {
  const { server, allowance, credit } = account;
  if (by === "credit") {
    if (!credit) return undefined;
    // Free credit pays for less, so the two are never one sum. The larger one is named, and /usage has both.
    const isFree = credit.free > credit.own;
    const left = isFree ? credit.free : credit.own;
    const used = Math.min(1, Math.max(0, 1 - left / (isFree ? FREE_PLENTY : PLENTY)));
    const short = left > 0 ? money(left) : "No credit";
    const then = ON_SALE ? `add ${left > 0 ? "more" : "some"} at ${page(server, "credit")}` : left > 0 ? undefined : NOT_ON_SALE;
    return { used, words: left > 0 ? `${short} ${isFree ? "free " : ""}credit left` : "No credit left", short, ...(used >= LOW && then ? { then } : {}) };
  }
  const fullest = usageRows(allowance).sort((a, b) => b.used - a.used)[0];
  if (!fullest) return undefined;
  const { used, resetsAt } = fullest;
  // The server rounds to whole shares, and only a plan that is used up is at 1.
  const short = `${Math.round(used * 100)}%`;
  return { used, words: used >= 1 ? "Plan used up" : `${short} of plan used`, short, ...(resetsAt && used >= LOW ? { then: `resets ${clock(resetsAt, now)}` } : {}) };
}
