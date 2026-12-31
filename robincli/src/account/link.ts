/**
 * The HeyRobin account behind RobinCLI. It signs in the way the heyrobin command does and shares its session. Where the
 * plan pays for RobinCLI, the model calls carry a pass made from that session (pass.ts). Everywhere else it
 * makes a key of its own for them and keeps it in the system's key store. The session lasts while it is used,
 * for 90 days at most, and the key outlives a week without it. The key has a limit and an end, and while there is a
 * session it is replaced long before either. account.json holds what the last start knew, without any secret, so the screen opens before
 * the key store has answered.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { type Allowance, type Catalog, readKey, signedInAccount } from "../../../cli/src/account.ts";
import { cancelled, login, type LoginHooks, logout } from "../../../cli/src/auth.ts";
import { readConfig, resolveServer, writePrivateFile } from "../../../cli/src/config.ts";
import { openStore } from "../../../cli/src/credentials.ts";
import { ApiError, type App, type Ctx, distrusted, flushCtx, loadSession, newCtx } from "../../../cli/src/http.ts";
import type { Io } from "../../../cli/src/io.ts";
import { createKey, KEY_SHAPE, revokeKey } from "../../../cli/src/keys.ts";
import { CliError, EXIT } from "../../../cli/src/output.ts";
import { CALLED } from "../called.ts";
import { VERSION } from "../version.ts";
import { askForPass, type PlanStart } from "./pass.ts";
import type { Payer } from "./payer.ts";
import { type AccountState, isKeyTrouble, stateOf } from "./state.ts";

/** What RobinCLI's own key may spend, and for how many days. A key that leaks can't do more than that. */
const KEY_DOLLARS = 20;
const KEY_DAYS = 30;
/** With less than this share of the money or this many days left, it is time for a new one. One long request can hold a few dollars. */
const WORN = { share: 0.25, days: 5 };
/** The next pass is fetched after this share of the last one, while the last one still pays. */
const RENEW_AT = 0.75;
/** A pass is not used in its last minute, so none runs out on its way. */
const LAST_MINUTE = 60_000;
/** How long a start waits to hear who pays, and only when it has never heard before. */
const FIRST_WORD = 3_000;
/** A server that is away while somebody signs in is asked again after these. */
const PAUSES = [1_000, 2_000, 4_000];
const UNSAID = "The server is busy, so I can't tell yet what pays for your chats. Nothing was spent. Try again in a minute.";

/** What the heyrobin command's own code calls the program it runs in. */
export const APP: App = { command: CALLED, userAgent: "robincode", name: "RobinCLI", version: VERSION };

export type Account = {
  server: string;
  /** Who is signed in; null when RobinCLI runs on a key from the environment. */
  label: string | null;
  /** The plan and what is left of it, as shares and reset times. Null when only a key is known. */
  allowance: Allowance | null;
  /** Dollars of service credit the account can spend, free credit apart. */
  credit: { own: number; free: number } | null;
  /** The plan pays, and starts with this. Null when it doesn't, and missing before the server was ever asked. */
  start?: PlanStart | null;
};
/** What account.json holds: the account, and which of its keys is RobinCLI's, if it needed one. */
type Saved = Account & { keyId: string | null };
type StoredKey = { id: string; key: string };
type RequestState = {
  now: AccountState;
  away: ((isAway: boolean, isModel?: boolean) => void) | undefined;
  waiting: number;
  gaveUp: boolean;
};
/** How long a request is tried again while the server is away. A release restarts it, which takes up to a minute. */
const awayMs = () => Number(process.env.ROBINCODE_AWAY_MS ?? 120_000);
const LONGEST_PAUSE = 15_000;
/** A try and its pause count for this much of the waiting at most. What took longer was a computer asleep, not a server away. */
const MOST_COUNTED = 2 * LONGEST_PAUSE;
/** A gateway that stands in for a server that is restarting answers with a page. HeyRobin's own refusals are JSON. */
const isAway = (answer: Response) => (answer.status === 502 || answer.status === 503) && !answer.headers.get("content-type")?.includes("json");
/**
 * The server's words for what passes by itself (web/src/server/inference/errors.ts). What needs the person, what takes "a
 * few minutes" and what would be refused again is said at once.
 */
const PASSES = /HeyRobin is busy|Inference is (?:paused|temporarily unavailable\. Try again shortly)|internal error occurred|model provider (?:returned an error|did not answer in time|is rate limited)|could not be refreshed recently|overloaded|service temporarily unavailable/i;
/** Events that only say that an answer has begun. */
const OPENING = new Set(["message_start", "ping", "response.created", "response.in_progress"]);
type Event = { type?: string; message?: unknown; error?: { message?: unknown }; response?: { error?: { message?: unknown } }; choices?: { delta?: object; finish_reason?: string | null }[] };
/** The first event of a stream that says more than that it has begun, once it has come whole. */
function firstEvent(stream: string): Event | undefined {
  for (const block of stream.split(/\r?\n\r?\n/).slice(0, -1)) {
    const data = block.split(/\r?\n/).flatMap((line) => (line.startsWith("data:") ? [line.slice(5).trim()] : [])).join("\n");
    if (!data) continue;
    let event: Event;
    try {
      event = JSON.parse(data) as Event;
    } catch {
      return {};
    }
    const isEmpty = event.choices?.every(({ delta, finish_reason }) => !finish_reason && Object.entries(delta ?? {}).every(([key, value]) => key === "role" || !value));
    if (!OPENING.has(event.type ?? "") && !(isEmpty && !event.error)) return event;
  }
  return undefined;
}
/** A stream can be a refusal in a 200: its first event is an error. `passes` when the same request may well work shortly. */
async function opened(answer: Response): Promise<{ answer: Response; passes: boolean }> {
  if (!answer.ok || !answer.body || !answer.headers.get("content-type")?.includes("event-stream")) return { answer, passes: false };
  const reader = answer.body.getReader();
  const read: Uint8Array[] = [];
  const text = new TextDecoder();
  let seen = "";
  let event: Event | undefined;
  try {
    while (!event) {
      const { done, value } = await reader.read();
      if (done) break;
      read.push(value);
      event = firstEvent((seen += text.decode(value, { stream: true })));
    }
  } catch {
    // The reader of the rest meets the same error.
  }
  const error = event?.error ?? event?.response?.error ?? (event?.type === "error" ? event : undefined);
  const body = new ReadableStream<Uint8Array>({
    start: (controller) => read.forEach((part) => controller.enqueue(part)),
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) controller.close();
      else controller.enqueue(value);
    },
    cancel: (reason) => reader.cancel(reason),
  });
  return { answer: new Response(body, answer), passes: typeof error?.message === "string" && PASSES.test(error.message) };
}
/** A redirect is refused on purpose (through), and the same request would meet it again, or a line that is not trusted. */
const isUnreached = (error: unknown) => (error instanceof CliError ? /can't be reached/.test(error.message) : !/redirect/.test(String((error as Error).cause)) && !distrusted(error));
/** Rejects when the person stops the turn. */
const pause = (ms: number, signal: AbortSignal | null | undefined) =>
  new Promise<void>((resolve, reject) => {
    const stop = () => (clearTimeout(timer), reject(signal!.reason));
    const timer = setTimeout(() => (signal?.removeEventListener("abort", stop), resolve()), ms);
    signal?.addEventListener("abort", stop, { once: true });
    if (signal?.aborted) stop();
  });
const dollars = (micro: string | undefined) => (Number(micro) || 0) / 1e6;

function readStoredKey(text: string | null): StoredKey | null {
  if (!text) return null;
  try {
    const raw = JSON.parse(text) as Partial<StoredKey>;
    return typeof raw.id === "string" && typeof raw.key === "string" && KEY_SHAPE.test(raw.key) ? { id: raw.id, key: raw.key } : null;
  } catch {
    return null;
  }
}

export class AccountLink {
  /**
   * Marks the program's own requests, for `through`. It is made anew in every process and never leaves it, so nobody else
   * can write it: not a model that names an address, and not a project that brings a server along.
   */
  readonly stamp = `robincode-${randomBytes(16).toString("hex")}`;
  private readonly ctx: Ctx;
  private readonly file: string;
  private readonly say: (text: string) => void;
  private account: Account;
  private keyId: string | null = null;
  private pendingKey: Promise<string> | undefined;
  private pendingSession: Promise<void> | undefined;
  /** A key made in place of a refused one, until the server has accepted it once. */
  private unproven: string | undefined;
  /** Newly rotated keys or passes whose first retry is still on its way. */
  private readonly trying = new Map<string, number>();
  private readonly main: RequestState = { now: { kind: "signedIn" }, away: undefined, waiting: 0, gaveUp: false };
  private readonly side = new AsyncLocalStorage<RequestState>();
  private pendingCheck: Promise<boolean> | undefined;
  #pass: { token: string; renewAt: number; endsAt: number } | undefined;
  private pendingPass: Promise<string | Response> | undefined;
  /** This server has said that plans don't pay here. The next start asks again. */
  private noPass = false;
  /** Until when the person has said yes to credit. */
  private creditUntil = 0;
  /** Dollars the key may still spend, as far as is known. */
  private left = Number.POSITIVE_INFINITY;
  /** Dollars completed requests have set aside in total. */
  private reserved = 0;
  /** Value of `reserved` when the latest completed credit refresh began, or -1 before the first refresh. */
  private refreshedAt = -1;
  /** Money set aside for requests that are still on their way. */
  private readonly holds = new Set<{ most: number }>();

  /** Dollars the requests since the last word on the credit can have cost at the most. How old a saved word is, nobody knows. */
  private get since(): number {
    if (this.refreshedAt < 0) return Number.POSITIVE_INFINITY;
    let onWay = 0;
    for (const { most } of this.holds) onWay += most;
    return this.reserved - this.refreshedAt + onWay;
  }

  private constructor(ctx: Ctx, file: string, say: (text: string) => void) {
    this.ctx = ctx;
    this.file = file;
    this.say = say;
    this.account = { server: ctx.server, label: null, allowance: null, credit: null };
    if (this.onOwnKey) return;
    try {
      const { keyId, ...account } = JSON.parse(readFileSync(file, "utf8")) as Saved;
      if (account.server !== ctx.server || !(keyId || account.start)) return;
      this.account = account;
      this.keyId = keyId;
    } catch {
      // Not signed in here yet.
    }
  }

  static async open(io: Io, dir: string, say: (text: string) => void): Promise<AccountLink> {
    const server = resolveServer(io, await readConfig(io));
    return new AccountLink(newCtx(io, server, openStore(io, say), APP), join(dir, "account.json"), say);
  }

  get server(): string {
    return this.ctx.server;
  }
  /** Runs on HEYROBIN_API_KEY, which is used as it is and never written anywhere. */
  get onOwnKey(): boolean {
    return this.ctx.keySource === "env";
  }
  /** True when a chat can open right away. */
  get ready(): boolean {
    return this.onOwnKey || this.isSignedIn;
  }
  private get isSignedIn(): boolean {
    return this.keyId !== null || Boolean(this.account.start);
  }
  get known(): Account {
    return this.account;
  }
  /** What signs this account in. None of it is ever a model's business. */
  get secrets(): string[] {
    return [this.ctx.key, this.ctx.session, this.#pass?.token].filter((value): value is string => Boolean(value));
  }
  private current(): RequestState {
    return this.side.getStore() ?? this.main;
  }
  /** What the last request to HeyRobin's API has shown. */
  get state(): AccountState {
    return this.current().now;
  }
  /** Told while requests wait, for a server that is away or a model that is, and again when none does. */
  get away(): ((isAway: boolean, isModel?: boolean) => void) | undefined {
    return this.current().away;
  }
  set away(value: ((isAway: boolean, isModel?: boolean) => void) | undefined) {
    this.current().away = value;
  }
  /** A request has waited in vain. Until the next message, what else waits to be sent is tried once, not as long again. */
  get gaveUp(): boolean {
    return this.current().gaveUp;
  }
  set gaveUp(value: boolean) {
    this.current().gaveUp = value;
  }
  /** Who pays for the next request. */
  get payer(): Payer {
    return this.account.start && this.ctx.io.now() >= this.creditUntil ? "plan" : "credit";
  }
  /** The plan is what pays, and there is credit the person could go on with. */
  get canUseCredit(): boolean {
    return this.payer === "plan" && this.account.allowance?.canUseCredit === true;
  }
  /** The person said yes to credit where the plan has no room. That holds until the window opens again. */
  useCredit(until: number): void {
    this.creditUntil = until;
  }
  /** Runs requests on the side with their own short-lived state: one try, no waiting message, and no effect on the main chat. */
  aside<T>(run: () => T): T {
    return this.side.run({ now: { kind: "signedIn" }, away: undefined, waiting: 0, gaveUp: true }, run);
  }

  /**
   * Every request goes through here. The program's own to HeyRobin's API, such as the chat, a helper, a summary or a web
   * search, bear its stamp and get the pass or the key that holds now. When that one is refused, a new one takes its place
   * once and the request goes out again. What the server answers is the account's state. Whatever else is asked for goes out
   * as it came, HeyRobin's own addresses too, because a model or a project may have chosen it.
   */
  through(get: typeof fetch): typeof fetch {
    return async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      const given = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      const isOurs = given.get("x-api-key") === this.stamp || given.get("authorization") === `Bearer ${this.stamp}`;
      if (!isOurs || !url.startsWith(`${this.server}/v1/`)) return get(input, init);
      const send = (key: string) => {
        const headers = new Headers(given);
        headers.set("authorization", `Bearer ${key}`);
        if (headers.has("x-api-key")) headers.set("x-api-key", key);
        if (key === this.#pass?.token && this.payer === "credit") headers.set("x-heyrobin-pay-with", "credit");
        // The API sends nobody elsewhere, and a key in x-api-key would go along.
        return get(input, { ...init, headers, redirect: "error" });
      };
      const read = async (answer: Response) => stateOf(answer.status, answer.status === 402 ? await answer.clone().text() : "", answer.headers);
      const orSignedOut = (error: unknown) => {
        if (error instanceof CliError && error.exit === EXIT.auth) return null;
        throw error;
      };
      const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
      const attempt = async () => {
        const req = this.current();
        const key = await this.bearer().catch(orSignedOut);
        // Pi puts a Response of its own in place of Node's, so the class of this one says nothing.
        if (key !== null && typeof key !== "string") {
          req.now = await read(key);
          return key.clone();
        }
        let used: string | null = key;
        let response = key ? await send(key) : Response.json({ error: { code: "invalid_api_key", message: "Signed out." } }, { status: 401 });
        let state = await read(response);
        if (key && isKeyTrouble(state)) {
          const after = await this.bearerAfter(key).catch(orSignedOut);
          const next = after?.next ?? null;
          used = typeof next === "string" ? next : null;
          if (next) {
            if (typeof next === "string" && after!.fresh) {
              this.trying.set(next, (this.trying.get(next) ?? 0) + 1);
              try {
                response = await send(next);
                state = await read(response);
                if (isKeyTrouble(state)) this.unproven = next;
              } catch (error) {
                if (!signal?.aborted) this.unproven = next;
                throw error;
              } finally {
                const left = (this.trying.get(next) ?? 1) - 1;
                if (left <= 0) this.trying.delete(next);
                else this.trying.set(next, left);
              }
            } else {
              response = typeof next === "string" ? await send(next) : next.clone();
              state = await read(response);
            }
          }
        }
        if (used === this.unproven && !isKeyTrouble(state)) this.unproven = undefined;
        req.now = state.kind === "signedIn" && used !== key ? { kind: "renewed" } : state;
        return response;
      };
      return this.patiently(attempt, signal);
    };
  }

  /** Tries `attempt` again with growing pauses while the server or the model is away. A request is answered once at most. */
  private async patiently(attempt: () => Promise<Response>, signal: AbortSignal | null | undefined): Promise<Response> {
    const req = this.current();
    let spent = 0;
    let waits = false;
    try {
      for (let next = 1000; ; next = Math.min(next * 2, LONGEST_PAUSE)) {
        const began = Date.now();
        const counted = () => Math.min(Date.now() - began, MOST_COUNTED);
        let busy: Response | undefined;
        // Should the person stop while this try is under way, it may have been taken up. In the pause below nobody has it.
        req.now = { kind: "signedIn" };
        try {
          const { answer, passes } = await opened(await attempt());
          if (!passes && !isAway(answer)) return answer;
          if (passes) busy = answer;
        } catch (error) {
          if (signal?.aborted) throw error;
          if (!isUnreached(error)) {
            const why = error instanceof CliError ? error.message : distrusted(error);
            req.now = { kind: "offline", ...(why ? { why } : {}) };
            throw error;
          }
        }
        const left = (req.gaveUp ? 0 : awayMs()) - spent - counted();
        if (left <= 0) {
          if (!busy) break;
          // The model's trouble and not the connection's, so the refusal itself is the answer.
          req.gaveUp = true;
          return busy;
        }
        void busy?.body?.cancel().catch(() => undefined);
        if (!waits && ((waits = true), ++req.waiting === 1)) req.away?.(true, busy !== undefined);
        req.now = { kind: busy ? "rateLimited" : "offline" };
        await pause(Math.min(next, left), signal);
        spent += counted();
      }
      req.now = { kind: "offline" };
      req.gaveUp = true;
      // The header keeps Pi from trying for as long once more, several times over.
      return Response.json({ error: { code: "offline", message: "HeyRobin can't be reached." } }, { status: 503, headers: { "x-should-retry": "false" } });
    } finally {
      if (waits && --req.waiting === 0) req.away?.(false);
    }
  }

  /** What the next request carries. A pass that is getting old is replaced meanwhile, and nobody waits for that. */
  private async bearer(): Promise<string | Response> {
    if (this.onOwnKey || this.noPass) return this.token();
    const now = this.ctx.io.now();
    if (this.#pass && now < this.#pass.endsAt) {
      if (now >= this.#pass.renewAt) this.nextPass().catch(() => undefined);
      return this.#pass.token;
    }
    if (this.account.start !== null) return this.nextPass();
    // Plans didn't pay here the last time. Whether they do now is found out on the side.
    this.nextPass().catch(() => undefined);
    return this.token();
  }

  private isUnproven(token: string): boolean {
    return token === this.unproven || this.trying.has(token);
  }

  /** The way on after `refused`, or null when only the person can help. */
  private async bearerAfter(refused: string): Promise<{ next: string | Response; fresh: boolean } | null> {
    if (refused !== this.#pass?.token && !this.account.start) return this.keyAfter(refused);
    // A server that refuses the new pass as well is not asked for a third.
    if (this.isUnproven(refused)) return null;
    // Another request may have replaced it already.
    const was = this.#pass?.token;
    if (refused === was) this.#pass = undefined;
    const next = await this.bearer();
    return { next, fresh: typeof next === "string" && next !== was };
  }

  /** Fetches a pass, once however many requests wait for it. Gives the key where plans don't pay. */
  private nextPass(): Promise<string | Response> {
    return (this.pendingPass ??= this.fetchPass().finally(() => (this.pendingPass = undefined)));
  }

  private async fetchPass(session?: string): Promise<string | Response> {
    await this.session();
    const { ctx } = this;
    if (!ctx.session) {
      if (this.account.start) throw new CliError(`You are signed out. Run ${CALLED} login.`, EXIT.auth);
      await this.learn(null);
      return this.token();
    }
    const used = ctx.session;
    const answer = await askForPass(ctx).catch((error: unknown) => {
      if (this.account.start !== null) throw error;
      return null;
    });
    await flushCtx(ctx);
    switch (answer?.kind) {
      case "pass": {
        const now = ctx.io.now();
        this.#pass = { token: answer.token, renewAt: now + answer.lasts * RENEW_AT, endsAt: now + answer.lasts - LAST_MINUTE };
        await this.learn(answer.start);
        return answer.token;
      }
      case "none":
        this.noPass = true;
        this.#pass = undefined;
        await this.learn(null);
        return this.token();
      case "signedOut":
        // Somebody may have signed in again since this chat was opened.
        this.pendingSession = undefined;
        await this.session();
        if (ctx.session && ctx.session !== used && !session) return this.fetchPass(used);
        this.#pass = undefined;
        if (this.account.start) throw new CliError(`You are signed out. Run ${CALLED} login.`, EXIT.auth);
        // The plan never paid here, and the key outlives the session.
        this.noPass = true;
        return this.token();
      default:
        // Never credit instead, when it is the plan that pays or nobody has said yet what does.
        return this.account.start !== null && answer ? answer.answer : this.token();
    }
  }

  /** Keeps what the server said about the plan, for the next start as well. */
  private async learn(start: PlanStart | null): Promise<void> {
    if (JSON.stringify(start) === JSON.stringify(this.account.start)) return;
    this.account = { ...this.account, start };
    if (this.isSignedIn) await this.write(this.keyId);
  }

  /** Waits until it is known who pays, as far as anything has to be asked for that. */
  async settle(): Promise<void> {
    if (!this.onOwnKey && this.account.start !== null) await this.bearer().catch(() => undefined);
  }
  /** The same for a start that has nothing to go by: the first of all, and every one on a key from the environment. It opens without an answer in the end. */
  async firstWord(): Promise<void> {
    if (this.account.start === undefined) await Promise.race([this.onOwnKey ? this.refresh() : this.settle(), new Promise((resolve) => setTimeout(resolve, FIRST_WORD).unref())]);
  }

  /** The key for the model calls. Reading the system's key store takes a moment, so it is asked once. */
  token(): Promise<string> {
    if (this.onOwnKey) return Promise.resolve(this.ctx.key!);
    this.pendingKey ??= this.findKey().catch((error: unknown) => {
      this.pendingKey = undefined;
      throw error;
    });
    return this.pendingKey;
  }

  /** Signs in: with the session this computer already has, else through the browser. Leaving it works at every moment. */
  async signIn(hooks: LoginHooks, savedOnly = false): Promise<Account> {
    const { signal } = hooks;
    const { promise: left, reject } = Promise.withResolvers<never>();
    const leave = () => reject(cancelled());
    if (signal?.aborted) leave();
    signal?.addEventListener("abort", leave, { once: true });
    try {
      return await Promise.race([left, this.takeIn(hooks, savedOnly)]);
    } finally {
      signal?.removeEventListener("abort", leave);
    }
  }

  private async takeIn(hooks: LoginHooks, savedOnly: boolean): Promise<Account> {
    const at = this.reserved;
    let catalog = await this.whoIsIn();
    if (!catalog) {
      if (savedOnly) throw new CliError(`You are signed out. Run ${CALLED} login.`, EXIT.auth);
      await login(this.ctx, hooks);
      catalog = await signedInAccount(this.ctx);
      if (!catalog) throw new CliError(`The sign-in did not take. ${hooks.again ?? `Run ${CALLED} login again.`}`, EXIT.auth);
    }
    this.#pass = undefined;
    this.unproven = undefined;
    this.trying.clear();
    this.noPass = false;
    this.creditUntil = 0;
    await this.hearWhoPays(hooks.signal);
    if (!this.account.start) this.ctx.key = await this.token();
    await this.keepCatalog(catalog, at);
    if (!this.account.start && !(await this.keyLasts())) await this.replaceKey();
    this.current().now = { kind: "signedIn" };
    return this.account;
  }

  /** A sign-in ends with the server's word on what pays. Without it a guess could spend the person's credit. */
  private async hearWhoPays(signal?: AbortSignal): Promise<void> {
    for (const pause of [...PAUSES, undefined]) {
      await this.nextPass().catch((error: unknown) => {
        if (error instanceof CliError) throw error;
      });
      if (this.account.start !== undefined) return;
      if (pause === undefined) throw new CliError(UNSAID);
      if (pause === PAUSES[0]) this.say("The server is busy. I'm asking again.");
      await this.ctx.io.sleep(pause, signal);
    }
  }

  /** What the account says now. Answers with what was known when the server can't be asked. */
  async refresh(signal?: AbortSignal): Promise<Account> {
    if (signal?.aborted) return this.account;
    const at = this.reserved;
    try {
      if (this.onOwnKey || this.account.start === null) this.ctx.key = await this.token();
      if (signal?.aborted) return this.account;
      const catalog = this.onOwnKey ? null : await this.whoIsIn(signal);
      if (signal?.aborted) return this.account;
      if (catalog) await this.keepCatalog(catalog, at);
      else if (!this.account.start) {
        // Without a session the plan can't be read. The key still tells what credit it can spend.
        const key = await readKey(this.ctx, signal);
        if (!signal?.aborted) await this.keep({ credit: { own: key.credit_available, free: key.free_credit_available } }, at);
      }
    } catch {
      // Offline, or the key was refused. The next request deals with both, and a chat says so when it matters.
    }
    return this.account;
  }

  /** What credit there is, asked anew before a request of up to `most` dollars could need more than that. */
  async creditFor(most: number, signal?: AbortSignal, track?: (done: () => void) => void): Promise<Account["credit"]> {
    const { credit } = this.account;
    if (!credit || credit.own + credit.free - this.since < most) await this.refresh(signal);
    if (!signal?.aborted) {
      if (track) {
        const hold = { most };
        this.holds.add(hold);
        track(() => {
          if (this.holds.delete(hold)) this.reserved += most;
        });
      } else {
        this.reserved += most;
      }
    }
    return this.account.credit;
  }

  /** The key to go on with after `refused`, or null when only the person can help. */
  private async keyAfter(refused: string): Promise<{ next: string; fresh: boolean } | null> {
    // Another request may have replaced it already. A server that refuses the new key as well is not asked for a third.
    const fresh = !this.onOwnKey && (await this.token()) === refused && !this.isUnproven(refused) && (await this.checkKey());
    const now = await this.token();
    return now === refused ? null : { next: now, fresh };
  }

  /** Counts what the work has cost, and gets a new key in time. */
  spend(dollars: number): void {
    this.left -= dollars;
    if (this.left < KEY_DOLLARS * WORN.share) void this.checkKey();
  }

  /** Replaces a key that was revoked or is about to run out, while the session lasts. True when there is a new one. */
  checkKey(): Promise<boolean> {
    if (this.onOwnKey || this.account.start) return Promise.resolve(false);
    this.pendingCheck ??= this.renewKey()
      .catch(() => false)
      .finally(() => (this.pendingCheck = undefined));
    return this.pendingCheck;
  }

  /** Revokes RobinCLI's key, ends the session and forgets both. `revoked` is false when the key still works. */
  async signOut(): Promise<{ was: boolean; revoked: boolean }> {
    await this.session();
    const stored = readStoredKey(await this.ctx.store.get(this.keyAccount));
    const id = stored?.id ?? this.keyId;
    const was = Boolean(id || this.ctx.session || this.account.start);
    const revoked = !id || (this.ctx.session !== null && (await revokeKey(this.ctx, id).catch(() => false)));
    await logout(this.ctx);
    await this.ctx.store.remove(this.keyAccount);
    await rm(this.file, { force: true });
    await flushCtx(this.ctx);
    this.keyId = null;
    this.pendingKey = undefined;
    this.#pass = undefined;
    return { was, revoked };
  }

  private get keyAccount(): string {
    return `robincode ${this.server}`;
  }

  /** The saved session. A window that has none left looks again, because another one may have signed in since. */
  private async session(): Promise<void> {
    await this.pendingSession;
    if (this.pendingSession && !this.ctx.session) {
      await flushCtx(this.ctx);
      this.pendingSession = undefined;
    }
    await (this.pendingSession ??= loadSession(this.ctx));
  }

  /** The account behind the saved session, also where this window still held one that has ended. */
  private async whoIsIn(signal?: AbortSignal): Promise<Catalog | null> {
    await this.session();
    if (signal?.aborted) return null;
    const catalog = await signedInAccount(this.ctx, signal);
    if (catalog || signal?.aborted) return catalog;
    await this.session();
    if (signal?.aborted) return null;
    return signedInAccount(this.ctx, signal);
  }

  private async findKey(): Promise<string> {
    const stored = readStoredKey(await this.ctx.store.get(this.keyAccount));
    if (stored) {
      if (!this.keyId) await this.write(stored.id);
      return stored.key;
    }
    await this.session();
    if (!this.ctx.session) throw new CliError(`You are signed out. Run ${CALLED} login.`, EXIT.auth);
    return this.makeKey();
  }

  private async makeKey(): Promise<string> {
    // A key spends credit, so there is none before the server has said that the plan doesn't pay.
    if (this.account.start === undefined) throw new CliError(UNSAID);
    const day = new Date(this.ctx.io.now()).toISOString().slice(0, 10);
    const { key, row } = await createKey(this.ctx, `RobinCLI ${day}`, String(KEY_DOLLARS), KEY_DAYS);
    try {
      await this.ctx.store.set(this.keyAccount, JSON.stringify({ id: row.id, key } satisfies StoredKey));
      await this.write(row.id);
    } catch (error) {
      await revokeKey(this.ctx, row.id).catch(() => false);
      throw error;
    }
    this.left = KEY_DOLLARS;
    return key;
  }

  private async renewKey(): Promise<boolean> {
    const old = await this.token();
    // Another window may have done it already.
    const stored = readStoredKey(await this.ctx.store.get(this.keyAccount));
    if (stored && stored.key !== old) {
      await this.write(stored.id);
      this.pendingKey = Promise.resolve(stored.key);
    }
    this.ctx.key = await this.token();
    if (await this.keyLasts()) return this.ctx.key !== old;
    // What is saved counts, not what this window still remembers: another one may have signed out, or in as somebody else.
    await flushCtx(this.ctx);
    this.pendingSession = undefined;
    if (!(await this.whoIsIn())) return false;
    await this.replaceKey();
    return true;
  }

  private async replaceKey(): Promise<void> {
    const old = this.keyId;
    const key = await this.makeKey();
    this.ctx.key = key;
    this.pendingKey = Promise.resolve(key);
    // Requests that are on their way were let in already.
    if (old) await revokeKey(this.ctx, old).catch(() => false);
  }

  /** The key works, and will for a while. */
  private async keyLasts(): Promise<boolean> {
    try {
      const { limit, limit_remaining: left, expires_at: end } = await readKey(this.ctx);
      this.left = left ?? 0;
      return limit !== null && left !== null && left >= limit * WORN.share && end !== null && Date.parse(end) - this.ctx.io.now() > WORN.days * 86_400_000;
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return false;
      throw error;
    }
  }

  private async keepCatalog(catalog: Catalog, at = this.reserved): Promise<void> {
    const label = catalog.account?.label ?? null;
    // Somebody else signed in on this computer: the old key would go on spending the first person's credit.
    if (this.keyId && this.account.label && label !== this.account.label) await this.replaceKey();
    await this.keep({ label, allowance: catalog.allowance, credit: { own: dollars(catalog.account?.available), free: dollars(catalog.account?.free) } }, at);
  }

  private async keep(news: Partial<Account>, at = this.reserved): Promise<void> {
    this.account = { ...this.account, ...news };
    if (news.credit) this.refreshedAt = Math.max(this.refreshedAt, at);
    if (this.isSignedIn) await this.write(this.keyId);
    await flushCtx(this.ctx);
  }

  private async write(keyId: string | null): Promise<void> {
    this.keyId = keyId;
    await writePrivateFile(this.file, `${JSON.stringify({ ...this.account, keyId } satisfies Saved, null, 2)}\n`);
  }
}
