/**
 * What stands between the person and an answer. One of these holds at a time, and every request to HeyRobin sets it
 * (link.ts), so the chat, a helper and a web search never tell different stories.
 */
export type AccountState =
  | { kind: "signedIn" }
  /** The key was refused, and a new one is in its place. */
  | { kind: "renewed" }
  /** The key was refused, and only the person can sign in again. */
  | { kind: "revoked" }
  | { kind: "noCredit"; what: "credit" | "freeCredit" | "keyLimit" }
  /** `until`: when the plan's window opens again, if the server said so. `left`: something is left, but less than this request may need. */
  | { kind: "planUsed"; until?: number; left?: true }
  | { kind: "rateLimited" }
  /** `why`: what is in the way when it is not the line. */
  | { kind: "offline"; why?: string };

/** HeyRobin writes its own sentence into the error body, in one of two shapes. Some formats arrive here already unpacked. */
export function serverError(raw: string): { code: string; message: string } {
  const plain = { code: "", message: raw.includes("{") ? "" : raw.replace(/^(?:\w+ API error \(\d{3}\):\s*)?(?:\d{3}[:\s]+)?/, "").trim() };
  const from = raw.indexOf("{");
  if (from < 0) return plain;
  try {
    const body = JSON.parse(raw.slice(from)) as { error?: { code?: unknown; message?: unknown }; code?: unknown; message?: unknown };
    const error = body.error ?? body;
    return { code: typeof error.code === "string" ? error.code : "", message: typeof error.message === "string" ? error.message : "" };
  } catch {
    return plain;
  }
}

/**
 * What an answer says about the account. The Messages format carries no code, so the server's own sentence is read too.
 * A time to wait alone never means the plan: a refusal for missing credit can carry one as well.
 */
export function stateOf(status: number, body: string, headers: Headers, now = Date.now()): AccountState {
  if (status === 401) return { kind: "revoked" };
  if (status === 429) return { kind: "rateLimited" };
  if (status !== 402) return { kind: "signedIn" };
  const { code, message } = serverError(body);
  if (code === "allowance_used" || /plan's usage limit/i.test(message)) {
    const seconds = Number(headers.get("retry-after"));
    const share = headers.get("x-heyrobin-allowance");
    return { kind: "planUsed", ...(seconds > 0 ? { until: now + seconds * 1000 } : {}), ...(share !== null && Number(share) < 1 ? { left: true as const } : {}) };
  }
  if (code === "free_credit_not_eligible" || /only free credit/i.test(message)) return { kind: "noCredit", what: "freeCredit" };
  if (code === "key_limit_reached" || /credit limit|reached its \$[\d.,]+ budget/i.test(message)) return { kind: "noCredit", what: "keyLimit" };
  return { kind: "noCredit", what: "credit" };
}

/** The key itself is the trouble, so another one helps. */
export const isKeyTrouble = (state: AccountState): boolean => state.kind === "revoked" || (state.kind === "noCredit" && state.what === "keyLimit");
