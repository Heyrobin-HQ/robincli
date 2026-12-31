/**
 * Keeps a request to a model that free credit pays for within what is left of it. This is asked for each request, because
 * bought credit can run out in the middle of a chat. For a model it doesn't pay for the person is told when the chat opens.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { AccountLink } from "../account/link.ts";
import { freeCovers, freeOutput, MOST, needsPaid } from "../models/free.ts";
import type { Profile } from "../models/profiles.ts";
import { notOnFree, PICTURE_TOO_LARGE_FOR_FREE, TOO_LITTLE_FREE, TOO_LONG_FOR_FREE } from "../words.ts";
import type { Models } from "./models.ts";

/** What each format calls the limit of an answer. */
const LIMITS = ["max_tokens", "max_completion_tokens", "max_output_tokens"] as const;
type Credit = Parameters<typeof freeOutput>[3];

/** Whether HeyRobin would refuse this model, because free credit is all this account has for it. */
export const isUnpaid = (link: Pick<AccountLink, "payer" | "known">, model: Profile): boolean => link.payer === "credit" && needsPaid(link.known.credit, model);

/** Says that the chat's model isn't paid for, before a message is written for it. */
export async function tellUnpaid(link: AccountLink, models: Models, ctx: ExtensionContext): Promise<void> {
  const refused = () => {
    const model = models.find(ctx.model?.id);
    return model && isUnpaid(link, model) ? model : undefined;
  };
  if (!ctx.hasUI || !refused()) return;
  // Some may have been bought since the last start.
  await link.refresh();
  const model = refused();
  if (model) ctx.ui.notify(notOnFree(link.server, model), "warning");
}

/** A picture or a file as it goes out, inside the request. The server counts its letters like any other. */
const PICTURES = /[A-Za-z0-9+/]{20000,}={0,2}/g;

/** A request for a model that free credit pays for. Of the others the server says so itself. */
function covered(link: AccountLink, models: Models, payload: unknown) {
  const body = payload as Record<string, unknown> | undefined;
  const limit = LIMITS.find((name) => typeof body?.[name] === "number");
  const profile = models.find(String(body?.model));
  if (link.payer === "plan" || !limit || !profile || !freeCovers(profile)) return undefined;
  const text = JSON.stringify(body);
  const room = (credit: Credit, sent = text) => freeOutput(profile, sent, body![limit] as number, credit);
  return { room, text, cut: (output: number) => ({ ...body, [limit]: output }) };
}

/** The request with an answer no longer than credit pays for, or nothing when it goes out as it is. */
export async function withinCredit(link: AccountLink, models: Models, payload: unknown, signal?: AbortSignal, track?: (done: () => void) => void): Promise<object | undefined> {
  const request = covered(link, models, payload);
  const credit = request && (await link.creditFor(MOST, signal, track));
  const output = credit && request.room(credit);
  return output ? request!.cut(output) : undefined;
}

/** Why a request was refused, where free credit is the reason. The server's own words speak of buying credit. */
export async function shortOfFree(link: AccountLink, models: Models, payload: unknown): Promise<string | undefined> {
  const { state, known } = link;
  if (state.kind !== "noCredit" || state.what === "keyLimit") return undefined;
  const request = covered(link, models, payload);
  if (!request) return undefined;
  const plenty = { own: 0, free: Number.POSITIVE_INFINITY };
  if (request.room(plenty) === null) return request.room(plenty, request.text.replace(PICTURES, "")) === null ? TOO_LONG_FOR_FREE : PICTURE_TOO_LARGE_FOR_FREE;
  // Another window may have spent it in the meantime.
  const { credit } = await link.refresh();
  const isShort = state.what === "credit" || (credit !== null && request.room(credit) === null);
  return isShort && (known.credit?.free || credit?.free) ? TOO_LITTLE_FREE : undefined;
}

/** `opened`: the first screen stands, and until then nothing goes over the network. */
export const free = (link: AccountLink, models: Models, opened: Promise<void>) => (pi: ExtensionAPI) => {
  pi.on("session_start", (_event, ctx) => void opened.then(() => tellUnpaid(link, models, ctx)).catch(() => undefined));
  let sent: unknown;
  let release: (() => void) | undefined;
  let stop: AbortController | undefined;
  const finish = () => {
    stop?.abort();
    release?.();
    stop = release = undefined;
  };
  pi.on("before_provider_request", ({ payload }) => {
    finish();
    sent = payload;
    const current = (stop = new AbortController());
    return withinCredit(link, models, payload, current.signal, (done) => {
      if (current.signal.aborted) done();
      else release = done;
    });
  });
  pi.on("message_end", async ({ message }) => {
    if (message.role !== "assistant") return undefined;
    finish();
    if (message.stopReason !== "error") return undefined;
    const why = await shortOfFree(link, models, sent);
    return why ? { message: { ...message, errorMessage: why } } : undefined;
  });
  pi.on("agent_settled", finish);
  pi.on("session_shutdown", finish);
};
