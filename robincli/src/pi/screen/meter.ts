/**
 * Where I am: effort behind the model, context fullness in the footer and /usage, and /model lit-row details with the
 * three last used models on top.
 */
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import type { ContextUsage, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Payer } from "../../account/payer.ts";
import { asListed, type Profile } from "../../models/profiles.ts";
import { reserveFor } from "../meter.ts";
import { WARN_FULL_AT, wholePercent } from "./footer.ts";
import type { Paint } from "./paint.ts";
import { ends } from "./text.ts";

/** Known context fullness of the open chat. Undefined right after compaction until the next answer. */
export type ContextMeter = { tokens: number; contextWindow: number; percent: number };
type Level = ReturnType<ExtensionAPI["getThinkingLevel"]>;

export const RECENT_MODELS = 3;

function chatWindow(context: number, compactAt?: number): number {
  return compactAt ? context - reserveFor(context, compactAt) : context;
}

export function contextOf(usage: ContextUsage | undefined, compactAt?: number): ContextMeter | undefined {
  if (!usage || usage.tokens === null || usage.percent === null) return undefined;
  if (!Number.isFinite(usage.tokens) || !Number.isFinite(usage.percent) || !Number.isFinite(usage.contextWindow) || usage.contextWindow <= 0 || usage.tokens < 0 || usage.percent < 0) return undefined;
  // A plan may shorten a chat well before the model reaches its advertised window.
  const contextWindow = chatWindow(usage.contextWindow, compactAt);
  if (contextWindow <= 0) return undefined;
  const percent = compactAt ? (100 * usage.tokens) / contextWindow : usage.percent;
  return { tokens: usage.tokens, contextWindow, percent };
}

/** Short token count as shown in /usage and /model ("28k", "400k", "1M"). */
export function shortTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "0";
  if (tokens < 1_000) return String(Math.round(tokens));
  if (tokens >= 1_000_000) return `${Math.round(tokens / 100_000) / 10}M`;
  return `${Math.round(tokens / 1_000)}k`;
}

/** Dollars per million tokens from catalog.ts, omitting ".00" on whole dollars. */
export function rate(dollars: number): string {
  if (!Number.isFinite(dollars) || dollars <= 0) return "$0";
  if (dollars < 0.01) return `$${dollars.toFixed(3)}`;
  const cents = Math.round(dollars * 100);
  return cents % 100 === 0 ? `$${cents / 100}` : `$${(cents / 100).toFixed(2)}`;
}

/** Forms for the end of the lit row in /model, shortest first. On a plan only the window is shown. */
export function modelDetail(profile: Pick<Profile, "price" | "context">, payer: Payer, compactAt: number): readonly string[] {
  const window = shortTokens(chatWindow(profile.context, compactAt));
  if (payer === "plan") return [window];
  const price = `${rate(profile.price.input)} / ${rate(profile.price.output)}`;
  return [window, price, `${price}   ${window}`];
}

/** The three models used last on top, then the usual list without duplicates. */
export function listedModels(all: readonly Profile[], recent: readonly string[]): Profile[] {
  const top = [...new Set(recent)].map((id) => all.find((profile) => profile.id === id)).filter((profile): profile is Profile => profile !== undefined).slice(0, RECENT_MODELS);
  if (!top.length) return asListed(all);
  const seen = new Set(top.map(({ id }) => id));
  return [...top, ...asListed(all).filter(({ id }) => !seen.has(id))];
}

/** Effort word shown muted behind the model in the footer, or empty when the model has no choice of effort. */
export function effortText(model: ExtensionContext["model"], level: string): string {
  if (!model) return "";
  return getSupportedThinkingLevels(model).length >= 2 ? level : "";
}

/** The next effort level on ctrl+t, or undefined when the model has fewer than two levels. */
export function nextEffort(model: ExtensionContext["model"], current: Level): Level | undefined {
  if (!model) return undefined;
  const levels = getSupportedThinkingLevels(model);
  if (levels.length < 2) return undefined;
  const index = levels.indexOf(current);
  return levels[(index + 1) % levels.length]!;
}

/** Extra rows at the end of /usage showing how full this chat is. Empty when unknown or before the first message. */
export function usageContextRows(paint: Paint, context: ContextMeter | undefined, width: number): string[] {
  if (!context || context.tokens <= 0) return [];
  const used = Math.min(1, Math.max(0, context.percent / 100));
  const pct = wholePercent(context);
  const ink = used >= 1 ? "bad" : context.percent >= WARN_FULL_AT ? "careful" : "ink";
  const counts = `${shortTokens(context.tokens)} of ${shortTokens(context.contextWindow)}`;
  const share = paint.fg("ink", `${pct}%`, "sheet");
  const together = "This chat".length + 4 + counts.length + `${pct}%`.length <= width;
  const detail = together ? paint.fg("muted", counts, "sheet") + "  " + share : share;
  return [
    ends(paint.fg("ink", "This chat", "sheet"), detail, width),
    paint.meter(ink, used, width),
    ...(together ? [] : [paint.fg("muted", counts, "sheet")]),
  ];
}

/** Plain text line for non-TUI /usage. */
export function usageContextLine(context: ContextMeter | undefined): string | undefined {
  if (!context || context.tokens <= 0) return undefined;
  const pct = wholePercent(context);
  return `This chat: ${pct}% (${shortTokens(context.tokens)} of ${shortTokens(context.contextWindow)})`;
}
