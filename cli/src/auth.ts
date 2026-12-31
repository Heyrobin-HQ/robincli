/**
 * Signing in the way HeyRobin's phone and desktop apps do (web/src/server/auth/app-handoff.ts): the CLI never sees a
 * password, a sign-in provider's token or a wallet key. It makes a PKCE verifier, its S256 challenge and a state, and
 * opens <server>/app/authorize in the browser. After the press there the browser posts the code to this program's own port
 * on 127.0.0.1. On another computer (SSH) the person says so on the page and types a short code here. This program never
 * chooses that way for them, and never asks which network anybody is on.
 */
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { hostname } from "node:os";
import { saveSession, send, sessionFromSignIn, type Ctx } from "./http.ts";
import { CliError, EXIT } from "./output.ts";
import { canAsk, type Prompter, terminalPrompter } from "./prompts.ts";

export const SIGN_IN_TIMEOUT_MS = 10 * 60_000;

const base64url = (bytes: Buffer) => bytes.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** A verifier (64 characters), its S256 challenge (43) and a state (32), as app-handoff.ts accepts them. */
export function pkce(random: (size: number) => Buffer = randomBytes): { verifier: string; challenge: string; state: string } {
  const verifier = base64url(random(48));
  const challenge = base64url(createHash("sha256").update(verifier).digest());
  return { verifier, challenge, state: base64url(random(24)) };
}

const MESSAGES: Record<string, string> = {
  expired_code: "The sign-in took too long.",
  invalid_code: "That sign-in was already used.",
  wrong_state: "That sign-in was for another attempt.",
  wrong_verifier: "That sign-in was for another attempt.",
  session_revoked: "That browser session was signed out.",
  invalid_request: "The sign-in couldn't be completed.",
  rate_limited: "Too many tries. Wait five minutes.",
  no_answer: "HeyRobin didn't answer.",
};
/** A server that restarts while the code is on its way is asked again after these. The browser's code holds for a minute. */
const PAUSES = [1_000, 2_000, 4_000, 8_000, 15_000];
/** Somebody who typed the code sits in front of it. */
const PAUSES_TYPED = PAUSES.slice(0, 3);

export const cancelled = () => new CliError("Sign-in cancelled.", EXIT.interrupted);

export interface LoginHooks {
  /** Told the address to open, before the browser is asked to open it. */
  onUrl: (url: string) => void;
  openBrowser: boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** False while something else reads the keys, such as an open chat. The browser on this computer can still bring the code. */
  canType?: boolean;
  /** Takes the typed code where the program reads the keys itself. */
  prompter?: Pick<Prompter, "question" | "close">;
  /** Says why a typed code did not work, where writing to stderr would not do. */
  wrong?: (text: string) => void;
  /** Told when no browser could be opened here. */
  noBrowser?: () => void;
  /** How the person gets back to a sign-in that failed, when it isn't the login command. */
  again?: string;
}

export const CODE_PROMPT = "If the browser shows a code, type it here: ";

const MAX_CALLBACK_BYTES = 4_096;

/** One port of 127.0.0.1 that takes the code for `state` from the browser's form and sends the browser back to HeyRobin. */
async function listen(ctx: Ctx, state: string): Promise<{ port: number; code: Promise<string>; close: () => void }> {
  let answer: (code: string) => void = () => undefined;
  const code = new Promise<string>((resolve) => (answer = resolve));
  const server = createServer(async (request, response) => {
    let body = "";
    try {
      if (request.method !== "POST" || request.url !== "/callback") throw new Error("not the form");
      for await (const chunk of request) if ((body += chunk).length > MAX_CALLBACK_BYTES) throw new Error("too long");
    } catch {
      return void response.writeHead(404, { connection: "close" }).end();
    }
    const sent = new URLSearchParams(body);
    // Any page can post here. Only the one where the person pressed knows the state.
    if (sent.get("state") !== state || !sent.get("code")) return void response.writeHead(404, { connection: "close" }).end();
    response.writeHead(303, { location: `${ctx.server}/app/return?terminal=1`, connection: "close" }).end();
    answer(sent.get("code")!);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const close = () => {
    server.close();
    server.closeAllConnections();
  };
  return { port: (server.address() as AddressInfo).port, code, close };
}

type Proof = { code: string; state: string; verifier: string };

/** Sends the code, again after each pause while no answer comes. Undefined when none came. */
async function handIn(ctx: Ctx, proof: Proof, pauses: readonly number[], over: AbortSignal): Promise<Response | undefined> {
  for (const pause of [...pauses, undefined]) {
    const response = await send(ctx, "none", "/api/auth/app-session", { body: proof, timeoutMs: 20_000, signal: over }).catch((error: unknown) => {
      if (over.aborted) throw error;
    });
    if (response && response.status < 500) return response;
    await response?.body?.cancel().catch(() => undefined);
    if (pause !== undefined) await ctx.io.sleep(pause, over);
  }
  return undefined;
}

/** Exchanges the code and keeps the session it returns. Answers with the server's reason when it refuses. */
async function redeem(ctx: Ctx, proof: Proof, pauses: readonly number[], over: AbortSignal, again: string): Promise<string | null> {
  const response = await handIn(ctx, proof, pauses, over);
  if (!response) return "no_answer";
  if (!response.ok) {
    const failure = (await response.json().catch(() => null)) as { error?: unknown } | null;
    return typeof failure?.error === "string" ? failure.error : "invalid_request";
  }
  const { session, names } = sessionFromSignIn(response);
  await response.body?.cancel().catch(() => undefined);
  if (!session) throw new CliError(`The server signed you in but sent no session${names.length ? ` (it set ${names.join(", ")})` : ""}. ${again}`, EXIT.auth);
  ctx.session = session.value;
  ctx.sessionName = session.name;
  ctx.sessionChanged = false;
  await saveSession(ctx);
  return null;
}

/** What a person can put right by typing again. */
const TYPED_WRONG: Record<string, string> = {
  invalid_request: "That is not a whole code. It has eight letters and digits.",
  invalid_code: "That code doesn't work. Check it, or reload the page in the browser for a new one.",
  expired_code: "That code is too old. Reload the page in the browser for a new one.",
  no_answer: "HeyRobin didn't answer. Send the code again in a moment.",
};

/** Waits for the browser sign-in and keeps the session it returns. */
export async function login(ctx: Ctx, hooks: LoginHooks): Promise<void> {
  const again = hooks.again ?? `Run ${ctx.app.command} login again.`;
  const refused = (code: string) => new CliError(`${MESSAGES[code] ?? MESSAGES.invalid_request!} ${again}`, EXIT.auth);
  // A server that can't be reached is said now, not after a browser opened on nothing.
  await (await send(ctx, "none", "/health", { timeoutMs: 10_000 })).body?.cancel();
  const { verifier, challenge, state } = pkce();
  // Over SSH the browser is on another computer, where this port is somebody else's. Without one the page asks first.
  const here = ctx.io.env.SSH_CONNECTION ? null : await listen(ctx, state).catch(() => null);
  const address = `${ctx.server}/app/authorize?${new URLSearchParams({ challenge, state, via: "terminal", ...(here ? { port: String(here.port) } : {}), name: hostname() })}`;
  const prompter = hooks.prompter ?? (hooks.canType !== false && canAsk(ctx.io) ? terminalPrompter(ctx.io) : null);
  let stop: (error: CliError) => void = () => undefined;
  const stopped = new Promise<never>((_, reject) => (stop = reject));
  const timer = setTimeout(() => stop(refused("expired_code")), hooks.timeoutMs ?? SIGN_IN_TIMEOUT_MS);
  const cancel = () => stop(cancelled());
  const over = new AbortController();
  hooks.signal?.addEventListener("abort", cancel, { once: true });

  const returned = async (code: Promise<string>) => {
    const reason = await redeem(ctx, { code: await code, state, verifier }, PAUSES, over.signal, again);
    if (reason) throw refused(reason);
  };
  const typed = async (ask: Pick<Prompter, "question">) => {
    for (;;) {
      const code = await ask.question(CODE_PROMPT);
      if (code === null) {
        ctx.io.stderr.write("\n");
        throw cancelled();
      }
      const reason = code.trim() ? await redeem(ctx, { code, state, verifier }, PAUSES_TYPED, over.signal, again) : "invalid_request";
      if (!reason) return;
      if (!TYPED_WRONG[reason]) throw refused(reason);
      if (hooks.wrong) hooks.wrong(TYPED_WRONG[reason]);
      else ctx.io.stderr.write(`${TYPED_WRONG[reason]}\n`);
    }
  };

  try {
    if (hooks.signal?.aborted) throw cancelled();
    if (!prompter && !here) {
      const how = canAsk(ctx.io) ? `Signing in from here needs a code typed in. Close this first, then run ${ctx.app.command} login.` : "Signing in here needs a terminal to type a code into. Over SSH, connect with ssh -t. A script can use HEYROBIN_API_KEY.";
      throw new CliError(how, EXIT.auth);
    }
    hooks.onUrl(address);
    if (hooks.openBrowser) void ctx.io.openUrl(address).catch(() => hooks.noBrowser?.());
    await Promise.race([stopped, ...(here ? [returned(here.code)] : []), ...(prompter ? [typed(prompter)] : [])]);
  } finally {
    over.abort();
    clearTimeout(timer);
    hooks.signal?.removeEventListener("abort", cancel);
    prompter?.close();
    here?.close();
  }
}

/** Ends the session on the server (best effort) and forgets it here. */
export async function logout(ctx: Ctx): Promise<void> {
  if (ctx.session) {
    await send(ctx, "session", "/api/auth/logout", { body: {}, timeoutMs: 10_000 }).then((response) => response.body?.cancel(), () => undefined);
  }
  ctx.session = null;
  ctx.sessionChanged = true;
}
