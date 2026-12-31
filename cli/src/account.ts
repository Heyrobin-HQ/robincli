/**
 * The signed-in account as the chat catalog describes it (web/src/app/api/chat/catalog/route.ts), and the API key's
 * status (GET /v1/key). Read-only; neither calls a model.
 */
import { changeSession, getJson, type Ctx } from "./http.ts";

export type AllowanceWindow = { kind: "day" | "five_hour" | "week" | "month"; used: number; resetsAt: string | null };
export type Allowance = {
  plan: string;
  windows: AllowanceWindow[];
  images?: { used: number; limit: number; resetsAt: string } | null;
  video: boolean;
  maxEffort: string;
  paidUntil: string | null;
  whenUsedUp: "credit" | "blocked";
  overflow?: string;
  canUseCredit?: boolean;
};
export type OpenModel = { id: string; name: string; lab?: string; input: number; output: number; context: number | null; vision: boolean; tools: boolean; reasoning: boolean };
export type SealedModel = { id: string; upstreamId: string; provider: string; name: string; input: number; output: number; context: number | null; maxOutput?: number | null };
export type Catalog = {
  signedIn: boolean;
  account: { label: string; address: string; available: string; free?: string } | null;
  allowance: Allowance | null;
  agent?: { codeAvailable: boolean; maxSteps: number; stepCap: number };
  /** The most output tokens the Private relay accepts for this reader. */
  maxOutputTokens?: number;
  open: OpenModel[];
  private: SealedModel[];
};

/**
 * Why the next message would be refused, if it would. "limit": a window of the plan's allowance is used up and the
 * plan stops there. "credit": the account is on its credit, because the plan goes on with it or there is no plan
 * allowance at all, and has none. Null while it can go on. An account with no credit and allowance to spare is fine.
 */
export function spentOf(catalog: Catalog): "limit" | "credit" | null {
  if (!catalog.account) return null;
  let broke = false;
  try {
    broke = BigInt(catalog.account.available) <= 0n;
  } catch {
    // A balance that cannot be read is not called empty.
  }
  const windows = catalog.allowance?.windows ?? [];
  if (windows.some((window) => window.used >= 1)) return catalog.allowance?.whenUsedUp === "credit" ? (broke ? "credit" : null) : "limit";
  return !windows.length && broke ? "credit" : null;
}

export async function readCatalog(ctx: Ctx, withSession: boolean, signal?: AbortSignal): Promise<Catalog> {
  const raw = await getJson<Partial<Catalog>>(ctx, withSession && ctx.session ? "session" : "none", "/api/chat/catalog", signal ? { signal } : {});
  return {
    signedIn: raw.signedIn === true,
    account: raw.account ?? null,
    allowance: raw.allowance ?? null,
    ...(raw.agent ? { agent: raw.agent } : {}),
    ...(typeof raw.maxOutputTokens === "number" && raw.maxOutputTokens > 0 ? { maxOutputTokens: raw.maxOutputTokens } : {}),
    open: Array.isArray(raw.open) ? raw.open : [],
    private: Array.isArray(raw.private) ? raw.private : [],
  };
}

/** The account behind the saved session, or null when there is none or the server ended it (it is then forgotten). */
export async function signedInAccount(ctx: Ctx, signal?: AbortSignal): Promise<Catalog | null> {
  if (!ctx.session || signal?.aborted) return null;
  const catalog = await readCatalog(ctx, true, signal);
  if (catalog.signedIn) return catalog;
  changeSession(ctx, null);
  return null;
}

export type KeyStatus = {
  name: string;
  label: string;
  limit: number | null;
  usage: number;
  limit_remaining: number | null;
  credit_available: number;
  free_credit_available: number;
  expires_at: string | null;
};

export async function readKey(ctx: Ctx, signal?: AbortSignal): Promise<KeyStatus> {
  const raw = await getJson<{ data: KeyStatus }>(ctx, "key", "/v1/key", signal ? { signal } : {});
  return raw.data;
}

const WINDOW_NAMES: Record<AllowanceWindow["kind"], string> = { day: "Today", five_hour: "5-hour window", week: "This week", month: "This month" };

/** `payOption`: the program that prints this has `--pay`. */
export function allowanceLines(allowance: Allowance, now = Date.now(), payOption = true): string[] {
  const lines = [`Plan: ${allowance.plan}${allowance.paidUntil ? `, paid until ${allowance.paidUntil.slice(0, 10)}` : ""}`];
  for (const window of allowance.windows) {
    const reset = window.resetsAt ? `, resets ${relative(window.resetsAt, now)}` : "";
    lines.push(`  ${WINDOW_NAMES[window.kind] ?? window.kind}: ${Math.round(window.used * 100)}% used${reset}`);
  }
  if (allowance.images) lines.push(`  Images today: ${allowance.images.used} of ${allowance.images.limit}`);
  lines.push(`  When it runs out: ${allowance.whenUsedUp === "credit" ? "goes on with your credit" : allowance.canUseCredit ? (payOption ? "stops; --pay credit uses your credit" : "I ask before I use your credit") : "stops until it resets"}`);
  return lines;
}

function relative(iso: string, now: number): string {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return iso;
  const minutes = Math.round((at - now) / 60_000);
  if (minutes <= 0) return "now";
  if (minutes < 60) return `in ${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `in ${hours} h`;
  return `in ${Math.round(hours / 24)} days`;
}
