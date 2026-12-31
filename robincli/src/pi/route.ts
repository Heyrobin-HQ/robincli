/**
 * A chat on a model that keeps nothing (models/profiles.ts) stays with such models. It goes to another one only when the
 * person says so. They are asked where they pick that model, or where their next message would go to it, as after a start
 * with --model or when theirs is gone. Without that yes no request passes, whoever makes it: the chat, a helper, a summary.
 * A new chat belongs to the model the person picked, on whichever one the program opened it.
 * A search leaves the route too, with its words alone, so the first one of each chat is asked for as well.
 */
import type { ExtensionAPI, ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import type { AccountLink } from "../account/link.ts";
import type { Choices } from "../models/choice.ts";
import { keepsNothing, shortName } from "../models/profiles.ts";
import { visible } from "../tools/claude.ts";
import type { Secrets } from "../tools/secrets.ts";
import { needs } from "../words.ts";
import { ask, chatSignal } from "./ask.ts";
import { isUnpaid, tellUnpaid } from "./free.ts";
import { SAID_INSTEAD, SAID_NO } from "./guard.ts";
import type { Models } from "./models.ts";

/** Written into the chat with each yes. What is said to a model that keeps nothing after that is held again. */
const LEFT = "robin-left-route";
/** Written into a new chat whose first message must not go where the program opened it, with nobody there to ask. */
const BELONGS = "robin-belongs-to";
const STAYS = "This chat stays with models that keep nothing, and this model is not one of them.";
/** Asked on the very first start as well, and no other message goes out while it waits. */
const ASKED = { choices: [{ id: "no", label: "Stay" }, { id: "yes", label: "Send it all" }], soon: true, holds: true } as const;

const isLeft = (entry: SessionEntry): boolean => entry.type === "custom" && entry.customType === LEFT;

/** The model that keeps nothing to which this chat was said last, or undefined when there was none since the person let it go. */
export function heldTo(branch: readonly SessionEntry[]): string | undefined {
  let model: string | undefined;
  let held: string | undefined;
  for (const entry of branch) {
    if (entry.type === "model_change") model = entry.modelId;
    // An answer that is still coming when the person says yes holds nothing.
    else if (isLeft(entry)) model = held = undefined;
    else if (entry.type === "custom" && entry.customType === BELONGS) held = (entry.data as { model: string }).model;
    else if (entry.type === "message" && keepsNothing(model)) held = model;
  }
  return held;
}

type Asked = { model?: string; tools?: { type?: string }[] };

/** What a request to HeyRobin asks for, or undefined when it carries nothing of a chat. */
function askedOf(server: string, input: Parameters<typeof fetch>[0], init: RequestInit | undefined): Asked | undefined {
  const url = input instanceof Request ? input.url : String(input);
  if (!url.startsWith(`${server}/v1/`) || (init?.body ?? (input instanceof Request ? input.body : null)) == null) return undefined;
  try {
    return JSON.parse(String(init?.body)) as Asked;
  } catch {
    return {};
  }
}

export class Route {
  onUnasked?: (id?: string) => void;
  private readonly link: AccountLink;
  private readonly models: Models;
  private readonly keys: Pick<Secrets, "asTyped">;
  private readonly choices: Choices;
  private readonly isNamed: boolean;
  private readonly opened: Promise<void>;
  private isHeld = (): boolean => false;
  private leave = (): void => undefined;
  private canSearch = false;
  private asking: Promise<"no" | "yes" | "instead" | undefined> | undefined;

  /** `isNamed`: the person named a model for this chat when they started it. `opened`: the first screen stands. */
  constructor(link: AccountLink, models: Models, keys: Pick<Secrets, "asTyped">, choices: Choices, isNamed: boolean, opened: Promise<void>) {
    this.link = link;
    this.models = models;
    this.keys = keys;
    this.choices = choices;
    this.isNamed = isNamed;
    this.opened = opened;
  }

  /** The model the person picked last, while nothing was said in this chat yet and the program opened it on another one. */
  private wishOf({ model, sessionManager }: ExtensionContext): string | undefined {
    const wish = this.choices.wish(this.isNamed);
    const isBegun = sessionManager.getBranch().some(isLeft) || sessionManager.getEntries().some((entry) => entry.type === "message");
    return isBegun || wish === model?.id ? undefined : wish;
  }

  /** Opens a new chat on that model. One that this account can't use now is passed over, as at a start. */
  private async openOnPick(ctx: ExtensionContext): Promise<void> {
    const wish = this.models.find(this.wishOf(ctx));
    if (wish && this.isOffered(wish.id) && (keepsNothing(wish.id) || !isUnpaid(this.link, wish))) await this.models.switchTo(ctx, wish.id);
  }

  /**
   * The model that keeps nothing to which a chat belongs. `isWish`: nothing was said yet, and the program opened the chat
   * on another one than the person picked.
   */
  private ownOf(ctx: ExtensionContext): { own?: string; isWish?: boolean } {
    if (ctx.model && keepsNothing(ctx.model.id)) return { own: ctx.model.id };
    const held = heldTo(ctx.sessionManager.getBranch());
    if (held !== undefined) return { own: held };
    const wish = this.wishOf(ctx);
    return wish !== undefined && keepsNothing(wish) ? { own: wish, isWish: true } : {};
  }

  private isOffered(model: string): boolean {
    return this.link.payer !== "plan" || (this.link.known.start?.models?.includes(model) ?? true);
  }

  /** Whether HeyRobin has a model, and this account may use it. A list that is still on its way can bring it. */
  private async standing(model: string): Promise<{ isServed: boolean; isOffered: boolean }> {
    await this.link.settle();
    if (!this.models.find(model)) await this.models.came;
    return { isServed: this.models.find(model) !== undefined, isOffered: this.isOffered(model) };
  }

  /** Brings a new chat to the person's model, or says at once why it can't be on the one it belongs to. */
  private async begin(ctx: ExtensionContext): Promise<void> {
    const chat = chatSignal(ctx);
    const { own } = this.ownOf(ctx);
    if (!ctx.hasUI || own === undefined) return;
    const { isServed, isOffered } = await this.standing(own);
    if (chat?.aborted) return;
    const now = this.ownOf(ctx);
    // The person picked another one in the meantime.
    if (now.own !== own) return;
    if (!isServed) ctx.ui.notify(`${this.gone(now.isWish)} Choose another with /model.`, "warning");
    else if (!isOffered) ctx.ui.notify(needs(this.name(own)), "warning");
    else if (now.isWish && (await this.models.switchTo(ctx, own))) await tellUnpaid(this.link, this.models, ctx);
  }
  private gone(isWish = false): string {
    return isWish ? "I can't find the model you picked." : "The model of this chat is gone.";
  }

  through(get: typeof fetch): typeof fetch {
    return async (input, init) => {
      const asked = this.isHeld() ? askedOf(this.link.server, input, init) : undefined;
      const isSearch = asked?.tools?.[0]?.type === "openrouter:web_search";
      if (!asked || keepsNothing(asked.model) || (isSearch && this.canSearch)) return get(input, init);
      this.onUnasked?.();
      return Response.json({ error: { code: "other_route", message: STAYS } }, { status: 403 });
    };
  }

  /** The person picks `model` for this chat. They are asked once per chat whether it may have all of it. */
  async mayGo(ctx: ExtensionContext, model: string): Promise<boolean> {
    const chat = chatSignal(ctx);
    const branch = ctx.sessionManager.getBranch();
    if (keepsNothing(model) || heldTo(branch) === undefined) return true;
    if (!branch.some(isLeft) && (await ask(ctx, { ...ASKED, title: this.question(model) })) !== "yes") return false;
    if (chat?.aborted) return false;
    this.leave();
    return true;
  }

  /** Throws what the model reads when it may not search. Searches that come together wait for the same answer. */
  async maySearch(ctx: ExtensionContext, query: string, callId: string): Promise<void> {
    if (!this.isHeld() || this.canSearch) return;
    if (!ctx.hasUI) {
      this.onUnasked?.(callId);
      throw new Error("Not run: the words would go to a search service, which may keep them, and nobody is here to allow it. Answer without a search, and say so.");
    }
    this.asking ??= ask(ctx, { title: "Shall I search the web? These words go to a search service, which may keep them.", detail: { text: visible(query), shell: false }, callId, choices: [{ id: "no", label: "Don't search" }, { id: "yes", label: "Search" }], blocks: true, instead: "instead" });
    const answer = await this.asking.finally(() => (this.asking = undefined));
    if (answer !== "yes") throw new Error(answer === "instead" ? SAID_INSTEAD : SAID_NO);
    this.canSearch = true;
  }

  private name(model: string): string {
    return shortName(this.models.find(model)?.name ?? model);
  }

  private question(model: string, isBegun = true): string {
    return `Shall I send ${isBegun ? "this whole chat" : "this"} to ${this.name(model)}? The company running it may keep it.`;
  }

  readonly extension = (pi: ExtensionAPI): void => {
    pi.on("session_start", async (_event, ctx) => {
      this.canSearch = false;
      this.leave = () => pi.appendEntry(LEFT, {});
      this.isHeld = () => this.ownOf(ctx).own !== undefined;
      const chat = chatSignal(ctx);
      await this.openOnPick(ctx);
      void this.opened.then(() => chat?.aborted ? undefined : this.begin(ctx)).catch(() => undefined);
    });
    // What is still on its way when the chat closes belongs to it.
    pi.on("session_shutdown", () => {
      const was = this.isHeld();
      this.isHeld = () => was;
    });
    pi.on("input", async ({ text }, ctx) => {
      if (!ctx.isIdle()) return undefined;
      const chat = chatSignal(ctx);
      const { link, models } = this;
      const current = ctx.model?.id;
      const held = heldTo(ctx.sessionManager.getBranch());
      const { own, isWish } = this.ownOf(ctx);
      if (own === undefined) return undefined;
      const { isServed, isOffered } = await this.standing(own);
      if (chat?.aborted) return { action: "handled" as const };
      const other = own === current ? link.known.start?.model : current;
      if (!other || (own === current && isServed && isOffered) || keepsNothing(other)) return undefined;
      const canStay = isServed && isOffered;
      if (isWish && canStay && (await models.switchTo(ctx, own))) return undefined;
      // Nobody can be asked. The chat goes on where it was, and when it can't, or another model was named, the request is refused.
      if (!ctx.hasUI) {
        if (isWish) pi.appendEntry(BELONGS, { model: own });
        else if (canStay && !this.isNamed) await models.switchTo(ctx, own);
        return undefined;
      }
      const why = !isServed ? `${this.gone(isWish)} ` : isOffered ? "" : `${this.name(own)} is not in your plan now. `;
      const answer = await ask(ctx, { ...ASKED, title: `${why}${this.question(other, held !== undefined)}` });
      if (chat?.aborted) return { action: "handled" as const };
      if (answer === "yes") {
        this.leave();
        if (current !== other) await models.switchTo(ctx, other);
        return undefined;
      }
      if (canStay && (await models.switchTo(ctx, own)) && answer === "no") return undefined;
      ctx.ui.setEditorText([this.keys.asTyped(text), ctx.ui.getEditorText()].filter(Boolean).join("\n\n"));
      if (!canStay) ctx.ui.notify("Choose another model with /model.");
      return { action: "handled" as const };
    });
  };
}
