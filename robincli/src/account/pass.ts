/**
 * The pass that lets RobinCLI spend the account's plan (web/src/server/robincode). The server makes it from the session
 * and it holds for an hour. It lives in this process only: every window has its own, and nothing writes it down.
 */
import { type Ctx, send } from "../../../cli/src/http.ts";
import type { Level } from "../models/defaults.ts";

/** What the server lets this plan start with. A better model for everybody is a change there, not a new version here. */
export type PlanStart = {
  plan: string;
  model: string;
  effort: Level;
  /** How many helpers may work at once, and what they run on. */
  helpers: number;
  helperModel: string;
  /** The models the plan gets through a coding session on. Null means all of them. */
  models: string[] | null;
};

export type PassAnswer =
  | { kind: "pass"; token: string; lasts: number; start: PlanStart }
  /** Plans don't pay for RobinCLI there, or the server is older than that. */
  | { kind: "none" }
  | { kind: "signedOut" }
  /** The server is in trouble and says so itself. */
  | { kind: "later"; answer: Response };

const HOUR = 3_600_000;
const text = (value: unknown): string | undefined => (typeof value === "string" && value ? value : undefined);

function readPass(raw: unknown, date: string | null): PassAnswer {
  const { token, expiresAt, plan, start, models } = (raw ?? {}) as Record<string, unknown>;
  const { model, effort, helpers, helperModel } = (start ?? {}) as Record<string, unknown>;
  if (!text(token) || !text(plan) || !text(model) || !text(effort) || !text(helperModel)) return { kind: "none" };
  // Measured on the server's own clock, because this computer's may be wrong.
  const lasts = Date.parse(String(expiresAt)) - Date.parse(String(date));
  return {
    kind: "pass",
    token: token as string,
    lasts: lasts > 0 && lasts < HOUR ? lasts : HOUR,
    start: {
      plan: plan as string,
      model: model as string,
      effort: effort as Level,
      helpers: Number.isInteger(helpers) ? Math.min(8, Math.max(0, helpers as number)) : 0,
      helperModel: helperModel as string,
      models: Array.isArray(models) ? models.filter((id) => typeof id === "string") : null,
    },
  };
}

/** Asks for a pass with the session. Throws when the server can't be reached. */
export async function askForPass(ctx: Ctx): Promise<PassAnswer> {
  const answer = await send(ctx, "session", "/api/app/robincode", { body: {}, timeoutMs: 10_000 });
  if (answer.ok) return readPass(await answer.json().catch(() => null), answer.headers.get("date"));
  if (answer.status === 401) return { kind: "signedOut" };
  return answer.status === 429 || answer.status >= 500 ? { kind: "later", answer } : { kind: "none" };
}
