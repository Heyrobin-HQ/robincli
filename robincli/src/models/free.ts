/**
 * What works on free credit, which is all a new account has while nothing is on sale. HeyRobin lets it pay for open models
 * without server tools, and only while the most a request could cost stays at $0.05 (web/src/server/credit). That much is
 * held until the answer is there, counted with the dearest host of a model and not with the price in the list, and a request
 * that needs more than is left is refused (web/src/server/inference/billing-holds.ts).
 */
import type { Account } from "../account/link.ts";
import { LIGHT } from "./defaults.ts";
import { keepsNothing, type Profile } from "./profiles.ts";

/**
 * What such an account starts with. DeepSeek V4.1 Flash 1214 does not qualify: one of its hosts takes $3.65 per million
 * tokens, and $2 is the most. Of those that do, this one is new, strong and cheap (looked up on 2026-12-22).
 */
export const FREE_MODEL = "mistralai/mistral-5-flash";
/** The dearest hosts, in dollars per million tokens with HeyRobin's 5%. */
const DEAREST: Readonly<Record<string, Price>> = { [FREE_MODEL]: { input: 0.111, output: 0.316 }, [LIGHT]: { input: 0.945, output: 3.833 } };
/** Of another open model only the cheapest host is known here. A closed one costs the same everywhere. */
const GUESS = 2;

type Price = Pick<Profile["price"], "input" | "output">;
type Model = Pick<Profile, "id" | "open" | "pinned" | "price" | "output">;
type Credit = NonNullable<Account["credit"]>;

/** Dollars per million tokens of an answer. Free credit pays for no model above that. */
const DEAREST_ANSWER = 2;

/** The most free credit pays for one request: a bit under $0.05, because the count of tokens is an estimate on both sides. */
export const MOST = 0.049;
/** An answer with less room than this can't hold an edit. */
const LEAST_OUTPUT = 8_000;
/** Tokens the server adds for what a request does not show. */
const HIDDEN = 712;

function dearest({ id, open, price }: Model): Price {
  const known = DEAREST[id];
  // A host dearer than what was looked up then shows in the price of the list.
  if (known) return { input: Math.max(known.input, price.input), output: Math.max(known.output, price.output) };
  return open ? { input: price.input * GUESS, output: price.output * GUESS } : price;
}

/** Whether free credit may pay for a model, as far as the list tells. For one that keeps nothing it never does. */
export const freeCovers = ({ id, open, pinned, price }: Model): boolean => open && !pinned && !keepsNothing(id) && Math.max(DEAREST[id]?.output ?? 0, price.output) <= DEAREST_ANSWER;

/** There is free credit, and what was bought is too little for one long answer of `model`. */
export const isOnFree = (credit: Credit | null, model: Model | undefined): boolean =>
  credit !== null && credit.free > 0 && credit.own <= (model ? (model.output * dearest(model).output) / 1e6 : 0);

/** Free credit is all there is for a model, and doesn't pay for it. */
export const needsPaid = (credit: Credit | null, model: Model): boolean => isOnFree(credit, model) && !freeCovers(model);

/** The server's own estimate of a request, from its text. */
export function estimateTokens(body: string): number {
  const wide = body.length - body.replace(/[^\u0000-\u007f]/g, "").length;
  return Math.ceil((body.length - wide) / 3.5) + wide + HIDDEN;
}

/**
 * How long an answer may be so that `credit` pays for the request, or null when there is no room for one. Free credit goes
 * together with what was bought, up to its $0.05, and above that the bought credit pays alone.
 */
export function freeOutput(model: Model, body: string, wanted: number, { own, free }: Credit): number | null {
  const { input, output } = dearest(model);
  const left = Math.max(own, Math.min(MOST, own + free)) - (estimateTokens(body) * input) / 1e6;
  const room = output > 0 ? Math.floor((left / output) * 1e6) : wanted;
  return left <= 0 || room < Math.min(wanted, LEAST_OUTPUT) ? null : Math.min(wanted, room);
}
