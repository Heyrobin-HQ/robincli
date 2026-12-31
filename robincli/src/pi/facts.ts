/**
 * What Pi knows about every model behind OpenRouter: its effort levels and the habits of its format. Pi's makers keep that
 * list with each release, so RobinCLI keeps none. HeyRobin's own list still says which models there are and what they cost.
 */
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { getBuiltinModels } from "@earendil-works/pi-ai/providers/all";
import { hasRoom, type Row } from "../models/catalog.ts";
import type { Level } from "../models/defaults.ts";

type Fact = ReturnType<typeof getBuiltinModels<"openrouter">>[number];
const FACTS = new Map<string, Fact>(getBuiltinModels("openrouter").map((model) => [model.id, model]));

/** Incognito and Overdrive are HeyRobin's own ways to the same model. */
export const factOf = (id: string): Fact | undefined => FACTS.get(id) ?? FACTS.get(id.replace(/:(incognito|overdrive)$/, ""));

export function levelsOf(id: string): Level[] {
  const fact = factOf(id);
  return fact?.reasoning ? getSupportedThinkingLevels(fact).map((level) => (level === "off" ? "none" : level)) : [];
}

/** OpenRouter's price with HeyRobin's 5%. */
const ours = (dollars: number) => Math.round(dollars * 1.05e6) / 1e6;

/** For the first start of all, until HeyRobin's list is there a moment later. `:batch` answers hours later, and `auto` picks its own model. */
export const firstRows = (): Row[] =>
  [...FACTS.values()].filter(({ id, contextWindow, maxTokens }) => id.includes("/") && !/:batch$|^openrouter\//.test(id) && hasRoom(contextWindow, maxTokens)).map(({ id, name, contextWindow, maxTokens, input, reasoning, cost }) => ({
    id,
    name: name.replace(/^[^:]+:\s*/, ""),
    context: contextWindow,
    output: maxTokens,
    images: input.includes("image"),
    reasoning,
    price: { input: ours(cost.input), output: ours(cost.output), cacheRead: ours(cost.cacheRead), cacheWrite: ours(cost.cacheWrite) },
  }));
