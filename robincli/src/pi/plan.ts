/**
 * Keeps a chat in step with the account: who pays, and what the server lets the plan start with. The screen opens on what
 * the last start knew, and the server's word is there before the first request.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { AccountLink } from "../account/link.ts";
import type { Choices } from "../models/choice.ts";
import { keepsNothing } from "../models/profiles.ts";
import { needs } from "../words.ts";
import type { Models } from "./models.ts";

/**
 * `isAsked`: the person named a model for this chat when they started it. `opened`: the first screen stands, and until
 * then nothing goes over the network unless a message is waiting to go out.
 */
export const plan = (link: AccountLink, models: Models, choices: Choices, isAsked: boolean, opened: Promise<void>) => (pi: ExtensionAPI) => {
  let isNew = false;
  let last: Promise<void> = Promise.resolve();
  /** One after the other: a first message sent at once would else go out before the model and its effort are in place. */
  const follow = (ctx: ExtensionContext) => (last = last.catch(() => undefined).then(() => inStep(ctx)));
  const inStep = async (ctx: ExtensionContext) => {
    await link.settle();
    await models.follow(ctx, { isNew, model: isNew && !isAsked && !choices.hasModel ? link.known.start?.model : undefined });
    await keepWithin(ctx);
  };
  /** A model the list says the plan doesn't have is left before a message is refused for it. For one that keeps nothing the person is asked (route.ts). */
  async function keepWithin(ctx: ExtensionContext): Promise<void> {
    const { start } = link.known;
    const id = ctx.model?.id;
    // A script has been told and has ended by now (start.ts).
    if (!ctx.hasUI || link.payer !== "plan" || !start?.models || !id || start.models.includes(id) || (keepsNothing(id) && !keepsNothing(start.model))) return;
    const name = models.find(id)?.name ?? id;
    if (await models.switchTo(ctx, start.model)) ctx.ui.notify(needs(name), "warning");
  }
  pi.on("session_start", (_event, ctx) => {
    isNew = !ctx.sessionManager.getEntries().some((entry) => entry.type === "message");
    // A chat that is left before the answer comes needs none.
    opened.then(() => follow(ctx)).catch(() => undefined);
  });
  pi.on("before_agent_start", async (_event, ctx) => {
    await follow(ctx);
    isNew = false;
  });
};
