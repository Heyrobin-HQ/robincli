/**
 * Talking to the HeyRobin server. Three ways in: public routes, routes that take the signed-in session (sent as the
 * session cookie, with the server's own origin as `Origin`, as the native apps do), and the API on a key. A session
 * the server renews is picked up from Set-Cookie and saved when the command ends.
 */
import type { runAgentTurn } from "./agent-turn.ts";
import { keyAccount, sessionAccount, type SecretStore } from "./credentials.ts";
import type { Io } from "./io.ts";
import { CliError, EXIT } from "./output.ts";
import { VERSION } from "./version.ts";

export const SESSION_COOKIE = "__Host-df_session";
const SESSION_VALUE = /^[A-Za-z0-9!#$%&'()*+\-./:<=>?@[\]^_`{|}~]{1,4096}$/;
/** A cookie name a server may give its session (its SESSION_COOKIE_NAME setting can rename it). */
const COOKIE_NAME = /^[A-Za-z0-9_.-]{1,64}$/;

/** A stored session: the bare value under the usual cookie name, or `name=value` when the server names it otherwise. */
function storedSession(stored: string | null): { name: string; value: string } | null {
  if (!stored) return null;
  const eq = stored.indexOf("=");
  const named = eq > 0 && COOKIE_NAME.test(stored.slice(0, eq));
  const name = named ? stored.slice(0, eq) : SESSION_COOKIE;
  const value = named ? stored.slice(eq + 1) : stored;
  return SESSION_VALUE.test(value) ? { name, value } : null;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: Record<string, unknown>;
  constructor(status: number, code: string, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/** The program the account code runs in: what a person types and sees, and what the server's logs call it. */
export interface App {
  command: string;
  userAgent: string;
  name: string;
  version: string;
  /** A turn of the agent on HeyRobin's server. It sends the person's yes there, so RobinCode, which never does, has none. */
  agent?: typeof runAgentTurn;
}
export const HEYROBIN: App = { command: "robin", userAgent: "heyrobin-cli", name: "RobinCLI", version: VERSION };

export interface Ctx {
  app: App;
  io: Io;
  server: string;
  store: SecretStore;
  session: string | null;
  /** The cookie the session travels in: SESSION_COOKIE unless the server signed in under another name. */
  sessionName: string;
  key: string | null;
  keySource: "env" | "saved" | null;
  /** Set when the server renewed or ended the session during this command. */
  sessionChanged: boolean;
  /** The session the server renewed or ended, as the store still holds it. */
  renewedFrom?: string;
}

/** A context with the key from the environment, if there is one, and nothing read from the store yet. */
export function newCtx(io: Io, server: string, store: SecretStore, app: App = HEYROBIN): Ctx {
  const key = io.env.HEYROBIN_API_KEY?.trim() || null;
  return { app, io, server, store, session: null, sessionName: SESSION_COOKIE, key, keySource: key ? "env" : null, sessionChanged: false };
}

/** Reads the saved session, which every HeyRobin program on this computer shares. */
export async function loadSession(ctx: Ctx): Promise<void> {
  const stored = storedSession(await ctx.store.get(sessionAccount(ctx.server)));
  ctx.session = stored?.value ?? null;
  ctx.sessionName = stored?.name ?? SESSION_COOKIE;
}

export async function loadCtx(io: Io, server: string, store: SecretStore, app: App = HEYROBIN): Promise<Ctx> {
  const ctx = newCtx(io, server, store, app);
  const [, savedKey] = await Promise.all([loadSession(ctx), ctx.key ? null : store.get(keyAccount(server))]);
  return savedKey ? { ...ctx, key: savedKey, keySource: "saved" } : ctx;
}

/** Saves a session the server renewed, or forgets one it ended. */
export async function flushCtx(ctx: Ctx): Promise<void> {
  if (!ctx.sessionChanged) return;
  // Every HeyRobin program here shares the store. One that signed in since this one started keeps what it saved.
  if (!ctx.renewedFrom || storedSession(await ctx.store.get(sessionAccount(ctx.server)))?.value === ctx.renewedFrom) {
    await (ctx.session ? saveSession(ctx) : ctx.store.remove(sessionAccount(ctx.server)));
  }
  ctx.sessionChanged = false;
  delete ctx.renewedFrom;
}

export async function saveSession(ctx: Ctx): Promise<void> {
  if (!ctx.session) return;
  await ctx.store.set(sessionAccount(ctx.server), ctx.sessionName === SESSION_COOKIE ? ctx.session : `${ctx.sessionName}=${ctx.session}`);
}

type SetCookie = { name: string; value: string; expired: boolean; httpOnly: boolean };

function setCookies(response: Response): SetCookie[] {
  const cookies = typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
  return cookies.flatMap((cookie) => {
    const [pair = "", ...attributes] = cookie.split(";");
    const eq = pair.indexOf("=");
    if (eq < 0) return [];
    const expired = attributes.some((attribute) => /^\s*max-age\s*=\s*0\s*$/i.test(attribute)) || attributes.some((attribute) => {
      const match = /^\s*expires\s*=\s*(.+)$/i.exec(attribute);
      return match?.[1] ? Date.parse(match[1]) <= Date.now() : false;
    });
    return [{ name: pair.slice(0, eq).trim(), value: pair.slice(eq + 1).trim(), expired, httpOnly: attributes.some((attribute) => /^\s*httponly\s*$/i.test(attribute)) }];
  });
}

/**
 * The session a sign-in answer sets: the usual cookie, or else the one HttpOnly cookie named like a session (a server
 * can rename it). `names` lists every cookie name it set, for the error when there is none (names only, never values).
 */
export function sessionFromSignIn(response: Response): { session: { name: string; value: string } | null; names: string[] } {
  const cookies = setCookies(response);
  const live = cookies.filter((cookie) => !cookie.expired && cookie.value && SESSION_VALUE.test(cookie.value) && COOKIE_NAME.test(cookie.name));
  const usual = live.find((cookie) => cookie.name === SESSION_COOKIE);
  const named = live.filter((cookie) => cookie.httpOnly && /session/i.test(cookie.name));
  const found = usual ?? (named.length === 1 ? named[0] : undefined);
  return { session: found ? { name: found.name, value: found.value } : null, names: cookies.map((cookie) => cookie.name) };
}

/** The session cookie `name` a response sets: its value, null when it ends the session, undefined when it sets none. */
export function sessionFromResponse(response: Response, name = SESSION_COOKIE): string | null | undefined {
  const cookie = setCookies(response).find((item) => item.name === name);
  if (!cookie) return undefined;
  if (!cookie.value || cookie.expired) return null;
  return SESSION_VALUE.test(cookie.value) ? cookie.value : undefined;
}

export function noteSession(ctx: Ctx, response: Response): void {
  const next = sessionFromResponse(response, ctx.sessionName);
  if (next !== undefined) changeSession(ctx, next);
}

/** The server renewed the session, or ended it (null). */
export function changeSession(ctx: Ctx, next: string | null): void {
  if (next === ctx.session) return;
  if (ctx.session && !ctx.sessionChanged) ctx.renewedFrom = ctx.session;
  ctx.session = next;
  ctx.sessionChanged = true;
}

/** The server's refusal, read from either error shape it uses. */
export async function refusal(response: Response): Promise<ApiError> {
  const body = (await response.json().catch(() => null)) as { error?: unknown; message?: unknown } | null;
  const error = body?.error;
  if (error && typeof error === "object") {
    const record = error as Record<string, unknown>;
    const code = typeof record.code === "string" && record.code ? record.code : typeof record.type === "string" ? record.type : "request_failed";
    const message = typeof record.message === "string" && record.message ? record.message : `The HeyRobin server answered ${response.status}.`;
    return new ApiError(response.status, code, message, record);
  }
  if (typeof error === "string") {
    return new ApiError(response.status, error, typeof body?.message === "string" ? body.message : `The HeyRobin server answered ${response.status} (${error}).`);
  }
  return new ApiError(response.status, "request_failed", `The HeyRobin server answered ${response.status}.`);
}

/** Why a line that stands is not trusted. Undefined when there was no line. */
export function distrusted(error: unknown): string | undefined {
  const code = String(((error as Error)?.cause as { code?: unknown } | undefined)?.code);
  if (/^CERT_(?:NOT_YET_VALID|HAS_EXPIRED)$/.test(code)) return "This computer's clock may be wrong, so I can't tell whether this is HeyRobin. Check the time, then try again.";
  if (/SELF_SIGNED|^UNABLE_TO_/.test(code)) return "This network puts a certificate of its own in front of HeyRobin, and this computer doesn't know it. Set NODE_EXTRA_CA_CERTS to its file, then try again.";
  return undefined;
}

function unreachable(ctx: Ctx, error: unknown): CliError {
  return new CliError(distrusted(error) ?? `The HeyRobin server at ${ctx.server} can't be reached. Check your connection.`, EXIT.failed);
}

export type Auth = "none" | "session" | "key";

export interface RequestOptions {
  method?: string;
  body?: unknown;
  /** Exact JSON text to send as it is (a sealed request, whose bytes are signed over); instead of body. */
  rawBody?: string;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export async function send(ctx: Ctx, auth: Auth, path: string, options: RequestOptions = {}): Promise<Response> {
  const headers: Record<string, string> = { accept: "application/json", "user-agent": ctx.app.userAgent, ...options.headers };
  const hasBody = options.body !== undefined || options.rawBody !== undefined;
  if (hasBody) headers["content-type"] = "application/json";
  if (auth === "session") {
    if (!ctx.session) throw new CliError(`You are not signed in. Run ${ctx.app.command} login.`, EXIT.auth);
    headers.origin = ctx.server;
    headers.cookie = `${ctx.sessionName}=${ctx.session}`;
  } else if (auth === "key") {
    if (!ctx.key) throw new CliError(`No API key. Set HEYROBIN_API_KEY, or run ${ctx.app.command} keys create --save.`, EXIT.auth);
    headers.authorization = `Bearer ${ctx.key}`;
  } else if (hasBody) {
    headers.origin = ctx.server;
  }
  const signals = [options.signal, options.timeoutMs ? AbortSignal.timeout(options.timeoutMs) : undefined].filter((signal): signal is AbortSignal => Boolean(signal));
  let response: Response;
  try {
    response = await ctx.io.fetch(`${ctx.server}${path}`, {
      method: options.method ?? (hasBody ? "POST" : "GET"),
      headers,
      ...(options.rawBody !== undefined ? { body: options.rawBody } : options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
      ...(signals.length ? { signal: signals.length === 1 ? signals[0] : AbortSignal.any(signals) } : {}),
      redirect: "error",
    });
  } catch (error) {
    if ((error as Error)?.name === "AbortError" && options.signal?.aborted) throw error;
    throw unreachable(ctx, error);
  }
  if (auth === "session") noteSession(ctx, response);
  return response;
}

export async function getJson<T>(ctx: Ctx, auth: Auth, path: string, options: RequestOptions = {}): Promise<T> {
  const response = await send(ctx, auth, path, { timeoutMs: 30_000, ...options });
  if (!response.ok) throw await refusal(response);
  try {
    return (await response.json()) as T;
  } catch {
    throw new CliError("The HeyRobin server's answer couldn't be read.", EXIT.failed);
  }
}
