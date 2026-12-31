/**
 * The status card for /status on the interactive screen: labelled sections, keys on the left and values lined up on
 * the right, and a meter for each allowance window that turns from green to yellow to red as it fills.
 */
import type { Allowance } from "../account.ts";
import { pad, type Paint, truncate } from "./ansi.ts";

const WINDOWS: Record<string, string> = { day: "today", five_hour: "5-hour window", week: "this week" };

export interface StatusFacts {
  title: string;
  rows: [string, string][];
  allowance: Allowance | null;
  now: number;
}

function relative(iso: string | null, now: number): string {
  if (!iso) return "";
  const minutes = Math.round((Date.parse(iso) - now) / 60_000);
  if (Number.isNaN(minutes)) return "";
  if (minutes <= 0) return "resets now";
  if (minutes < 60) return `resets in ${minutes} min`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `resets in ${hours} h` : `resets in ${Math.round(hours / 24)} days`;
}

/** A meter `cells` wide for a share between 0 and 1. */
export function meter(p: Paint, share: number, cells: number): string {
  const used = Math.max(0, Math.min(cells, Math.round(share * cells)));
  const color = share >= 0.85 ? "red" : share >= 0.6 ? "yellow" : "green";
  return p.fg(color, "█".repeat(used)) + p.fg("track", "░".repeat(cells - used));
}

export function statusCard(p: Paint, cols: number, facts: StatusFacts): string[] {
  const key = 18;
  const room = Math.max(10, cols - key - 6);
  const section = (label: string, note: string) => `  ${p.dim(`[ ${label} ]`)}${note ? p.dim(` — ${note}`) : ""}`;
  const row = (name: string, value: string) => `  ${p.dim(pad(name, key))}${truncate(value, room)}`;
  const out = ["", section("heyrobin.status", facts.title)];
  for (const [name, value] of facts.rows) out.push(row(name, value));
  const allowance = facts.allowance;
  if (allowance) {
    out.push("", section("allowance", `${allowance.plan} plan${allowance.paidUntil ? `, paid until ${allowance.paidUntil.slice(0, 10)}` : ""}`));
    const cells = Math.max(10, Math.min(24, room - 22));
    for (const window of allowance.windows) {
      const share = Math.max(0, Math.min(1, window.used));
      const percent = `${Math.round(share * 100)}%`.padStart(4);
      out.push(row(WINDOWS[window.kind] ?? window.kind, `${meter(p, share, cells)} ${percent}  ${p.dim(relative(window.resetsAt, facts.now))}`));
    }
    if (allowance.images) out.push(row("images today", `${meter(p, allowance.images.limit ? allowance.images.used / allowance.images.limit : 1, cells)} ${allowance.images.used} of ${allowance.images.limit}`));
    const after = allowance.whenUsedUp === "credit" ? p.fg("green", "goes on with your credit") : allowance.canUseCredit ? p.fg("yellow", "stops; --pay credit uses your credit") : p.fg("yellow", "stops until it resets");
    out.push(row("when it runs out", after));
  }
  return out;
}
