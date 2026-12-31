/**
 * What each plan starts with, and the few facts about its lead models that no catalog knows. Where the plan pays, the
 * server's word comes before this table (startOf). Names, windows, caps and prices come from the live list (catalog.ts).
 */
import type { Account } from "../account/link.ts";

export type PlanId = "free" | "pro" | "pro_plus" | "max";
export type Level = "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

/** Helpers only read, on the light model. One may make so many `calls` and use so many `tokens`, all its requests together. */
export type Helpers = { atOnce: number; perMessage: number; calls: number; tokens: number };
export type PlanDefaults = {
  name: string;
  model: string;
  helpers: Helpers | null;
  /** Tokens in the chat at which its older part is summed up. */
  compactAt: number;
};

/** The helper's model, and what a used-up plan goes on with. */
export const LIGHT = "deepseek/deepseek-v4.1-flash-1214";
/** How hard a helper thinks: the level at which its model was measured on the public board. */
export const HELPER_EFFORT: Level = "low";

export const PLANS: Readonly<Record<PlanId, PlanDefaults>> = {
  free: { name: "Basic", model: LIGHT, helpers: null, compactAt: 170_000 },
  pro: { name: "Pro", model: "anthropic/claude-sonnet-5.6", helpers: { atOnce: 2, perMessage: 4, calls: 30, tokens: 400_000 }, compactAt: 170_000 },
  pro_plus: { name: "Pro+", model: "anthropic/claude-opus-5.6", helpers: { atOnce: 3, perMessage: 6, calls: 30, tokens: 400_000 }, compactAt: 340_000 },
  max: { name: "Max", model: "anthropic/claude-opus-5.6", helpers: { atOnce: 4, perMessage: 10, calls: 40, tokens: 600_000 }, compactAt: 340_000 },
};

export const planOf = (id: string | null | undefined): PlanDefaults => (id && Object.hasOwn(PLANS, id) ? PLANS[id as PlanId] : PLANS.free);

export type Start = PlanDefaults & { helperModel: string };
/** What this account starts with. */
export function startOf({ allowance, start }: Pick<Account, "allowance" | "start">): Start {
  if (!start) return { ...planOf(allowance?.plan), helperModel: LIGHT };
  const plan = planOf(start.plan);
  const most = plan.helpers ?? PLANS.pro.helpers!;
  const helpers = start.helpers > 0 ? { ...most, atOnce: start.helpers, perMessage: Math.max(most.perMessage, start.helpers) } : null;
  return { ...plan, model: start.model, helpers, helperModel: start.helperModel };
}

export type Lead = {
  effort: Level;
  /** Most of the model's window a chat uses: below the step where its price doubles, and 400,000 at the most. */
  context: number;
};

/** The models the picker shows first, in this order. */
export const LEADS: Readonly<Record<string, Lead>> = {
  "anthropic/claude-opus-5.6": { effort: "medium", context: 400_000 },
  "anthropic/claude-sonnet-5.6": { effort: "medium", context: 400_000 },
  "anthropic/claude-haiku-5.5": { effort: "medium", context: 400_000 },
  "openai/gpt-6.3-astra": { effort: "medium", context: 272_000 },
  "openai/gpt-6.2-sol": { effort: "medium", context: 272_000 },
  "openai/gpt-6.1-terra": { effort: "medium", context: 272_000 },
  "google/gemini-4-neon": { effort: "high", context: 400_000 },
  "x-ai/grok-4.7": { effort: "high", context: 200_000 },
  [LIGHT]: { effort: "high", context: 400_000 },
  "moonshotai/kimi-k3.1-pro": { effort: "high", context: 400_000 },
  "z-ai/glm-5.4": { effort: "high", context: 400_000 },
  "qwen/qwen4-max": { effort: "high", context: 400_000 },
  "minimax/minimax-m4": { effort: "high", context: 400_000 },
  "mistralai/mistral-5-flash": { effort: "high", context: 400_000 },
  "meta/muse-ember-1.1": { effort: "high", context: 400_000 },
};
