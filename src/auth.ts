/**
 * Signing in the way HeyRobin's phone and desktop apps do (web/src/server/auth/app-handoff.ts): the CLI never sees a
 * password, a sign-in provider's token or a wallet key. It makes a PKCE verifier, its S256 challenge and a state, opens
 * <server>/app/authorize in the system browser, and polls /api/auth/app-session/poll until the reader presses
 * Continue. The server honours the poll only from the network that pressed Continue, so this works on the machine
 * the browser runs on; a remote machine uses an API key instead.
 */
import { createHash, randomBytes } from "node:crypto";
import { saveSession, send, sessionFromSignIn, type Ctx } from "./http.ts";
import { CliError, EXIT } from "./output.ts";

export const POLL_MS = 2_000;
export const SIGN_IN_TIMEOUT_MS = 10 * 60_000;

const base64url = (bytes: Buffer) => bytes.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** A verifier (64 characters), its S256 challenge (43) and a state (32), as app-handoff.ts accepts them. */
export function pkce(random: (size: number) => Buffer = randomBytes): { verifier: string; challenge: string; state: string } {
  const verifier = base64url(random(48));
  const challenge = base64url(createHash("sha256").update(verifier).digest());
  return { verifier, challenge, state: base64url(random(24)) };
}

const MESSAGES: Record<string, string> = {
  expired_code: "The sign-in took too long. Run heyrobin login again.",
  invalid_code: "That sign-in was already used. Run heyrobin login again.",
  wrong_state: "That sign-in was for another attempt. Run heyrobin login again.",
  wrong_verifier: "That sign-in was for another attempt. Run heyrobin login again.",
  session_revoked: "That browser session was signed out. Run heyrobin login again.",
  invalid_request: "The sign-in couldn't be completed. Run heyrobin login again.",
};

export interface LoginHooks {
  /** Told the address to open, before the browser is asked to open it. */
  onUrl: (url: string) => void;
  openBrowser: boolean;
  signal?: AbortSignal;
  pollMs?: number;
  timeoutMs?: number;
}

/** Waits for the browser sign-in and keeps the session it returns. */
export async function login(ctx: Ctx, hooks: LoginHooks): Promise<void> {
  const { verifier, challenge, state } = pkce();
  const url = `${ctx.server}/app/authorize?${new URLSearchParams({ challenge, state, via: "wallet" })}`;
  hooks.onUrl(url);
  if (hooks.openBrowser) await ctx.io.openUrl(url).catch(() => undefined);
  const started = ctx.io.now();
  let wait = hooks.pollMs ?? POLL_MS;
  for (;;) {
    await ctx.io.sleep(wait);
    if (hooks.signal?.aborted) throw new CliError("Sign-in cancelled.", EXIT.interrupted);
    if (ctx.io.now() - started > (hooks.timeoutMs ?? SIGN_IN_TIMEOUT_MS)) throw new CliError(MESSAGES.expired_code!, EXIT.auth);
    wait = hooks.pollMs ?? POLL_MS;
    let response: Response;
    try {
      response = await send(ctx, "none", "/api/auth/app-session/poll", { body: { state, verifier }, timeoutMs: 20_000 });
    } catch (error) {
      if (error instanceof CliError) {
        wait = Math.max(wait, 5_000);
        continue;
      }
      throw error;
    }
    if (response.status === 200) {
      const { session, names } = sessionFromSignIn(response);
      await response.body?.cancel().catch(() => undefined);
      if (!session) throw new CliError(`The server signed you in but sent no session${names.length ? ` (it set ${names.join(", ")})` : ""}. Run heyrobin login again.`, EXIT.auth);
      ctx.session = session.value;
      ctx.sessionName = session.name;
      ctx.sessionChanged = false;
      await saveSession(ctx);
      return;
    }
    if (response.status === 429) {
      wait = Math.max(wait, Number(response.headers.get("retry-after") ?? 0) * 1000 || 10_000);
    } else if (response.status === 400 || response.status === 401 || response.status === 410) {
      const failure = (await response.json().catch(() => null)) as { error?: unknown } | null;
      const code = typeof failure?.error === "string" ? failure.error : response.status === 410 ? "expired_code" : "invalid_request";
      throw new CliError(MESSAGES[code] ?? MESSAGES.invalid_request!, EXIT.auth);
    }
    await response.body?.cancel().catch(() => undefined);
    // 202: not pressed yet. 403: pressed from another network; keep waiting for this one.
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
