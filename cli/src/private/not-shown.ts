/**
 * What a Private reply that was held back or broke off still costs. The relay booked its calls when the provider's evidence
 * held there; what only this browser sees (it does not open, a part of it came open, the line was cut) is reported here, and
 * the server gives the calls back (server/private/not-shown.ts). The report names the reply and the check that failed, and says nothing of the answer.
 */
import type { HeldReply, VerificationCheck } from "./wire.ts";

/** The one reason that says nothing about a provider's proof, so the operator is not told of it (server/health/refusals.ts). */
export const UNFINISHED = "unfinished";
/** The answer stands there, and nothing Robin tried to look up for it came through (lib/agent/lookups.ts). Only a guest's message comes back for that. */
export const NOT_REACHED = "not-reached";

/**
 * All a report may say of why. `evidence`: the proof could not be fetched. `opening`: every check held and the answer did
 * not open. `unfinished`: no check failed, the reply broke off before there was an answer. The others are the checks' own
 * names (attest.ts, open-members.ts).
 */
export const FAILED_CHECKS = [
  "evidence", "opening", UNFINISHED, NOT_REACHED, "sealed", "quote", "binding", "attested", "compose", "compose-manifest", "reports", "tdx-policy", "policy-os", "policy-release", "gpu",
  "receipt", "signature", "e2ee", "upstream", "other",
] as const;
type FailedCheck = (typeof FAILED_CHECKS)[number];

/** A proof that did not come over a cut or silent line has the browser's own 504 (private-turn.ts): the line's fault, and nobody's proof. */
export function failedCheckOf({ code, checks, status }: { code: string; checks: readonly VerificationCheck[]; status?: number }): FailedCheck {
  if (code === "evidence_http" || (code === "evidence_unavailable" && status !== 504)) return "evidence";
  if (code !== "evidence_unverified") return UNFINISHED;
  const failed = checks.find((check) => check.status === "fail");
  return failed ? (FAILED_CHECKS.find((name) => name === failed.id) ?? "other") : "opening";
}

const PAUSES_MS = [0, 1_000, 2_000];
const PATIENCE_MS = 6_000;
/** How long after a reply's last call the server takes a report of it. */
export const REPORT_WITHIN_MS = 10 * 60_000;
/**
 * For a page that stays open. A browser that lost its line cannot report it at once, and the call it lost goes on at the
 * relay for up to six minutes. The last report goes out after that, and while the server still takes one.
 */
export const LATER_MS = [5_000, 15_000, 30_000, 60_000, 120_000, 180_000, 120_000] as const;

/** What the server says of a report. `prompts`: a guest's count after their message came back, as FREE_MESSAGES_HEADER says it. */
type Said = { charged: string | null; prompts?: string };

/** One report. `again`: a call of the reply is still being booked, or the server was not to be reached. */
async function report(replies: readonly string[], check: FailedCheck, send: typeof fetch, signal: AbortSignal): Promise<Said | "again"> {
  try {
    const response = await send("/api/chat/private/not-shown", {
      method: "POST", headers: { "Content-Type": "application/json" }, credentials: "same-origin", keepalive: true, body: JSON.stringify({ replies, check }), signal,
    });
    if (response.ok) {
      const { charged, prompts } = (await response.json()) as { charged?: string | null; prompts?: unknown };
      return { charged: charged ?? null, ...(typeof prompts === "string" ? { prompts } : {}) };
    }
    return response.status < 500 && response.status !== 409 ? { charged: null } : "again";
  } catch {
    return "again";
  }
}
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * In micro-dollars, once the server has said it. Null when it has not, and then nothing is said about money: with `later`
 * the report goes on by itself after these pauses, and nobody waits for it. `cameBack`: a guest's count, once their message did.
 */
export async function costOfHeld(held: HeldReply, check: FailedCheck, send: typeof fetch = fetch, later: readonly number[] = [], cameBack?: (prompts: string) => void): Promise<string | null> {
  const told = (said: Said | "again"): said is Said => {
    if (said === "again") return false;
    if (said.prompts) cameBack?.(said.prompts);
    return true;
  };
  if (held.charged === "0") return "0";
  if (!held.replies.length) return null;
  const patience = AbortSignal.timeout(PATIENCE_MS);
  for (const pause of PAUSES_MS) {
    if (pause) await wait(pause);
    const said = await report(held.replies, check, send, patience);
    if (told(said)) return said.charged;
    if (patience.aborted) break;
  }
  void (async () => {
    for (const pause of later) {
      await wait(pause);
      if (told(await report(held.replies, check, send, AbortSignal.timeout(PATIENCE_MS)))) return;
    }
  })();
  return null;
}

/** The end of an answer waits this long to hear that its message came back. */
const COUNT_PATIENCE_MS = 3_000;
/** Asks for a guest's message back where nothing Robin tried to look up came through. The new count, or null: the server knows who is a guest. */
export async function messageBackFor(replies: readonly string[], send: typeof fetch = fetch): Promise<string | null> {
  if (!replies.length) return null;
  const said = await report(replies, NOT_REACHED, send, AbortSignal.timeout(COUNT_PATIENCE_MS));
  return said === "again" ? null : said.prompts ?? null;
}
