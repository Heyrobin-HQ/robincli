/**
 * `robin usage` on a terminal: four figures in cards, the spend per bucket as a column chart, and the spend by model
 * and by key as bars, all in the dusk gradient. A pipe gets the plain lines instead (commands/account.ts).
 */
import { pad, type Paint, truncate, width } from "./ansi.ts";
import { along, bar, card, columns, row } from "./charts.ts";
import { gradient } from "./glow.ts";

export type UsageTotals = { spend: string; requests: number; planRequests?: number; tokens: number };
export type UsageRow = { label: string; spend: string; requests: number; share: number };
export type UsageData = {
  range: string;
  bucket?: string;
  current: UsageTotals;
  previous: UsageTotals;
  series?: { bucket: string; spend: string; requests: number; tokens: number }[];
  breakdowns: { model: UsageRow[]; key?: UsageRow[] };
};

export interface UsageFacts {
  usage: UsageData;
  /** Credit left, micro-dollars as a string, or null when the account has none to show. */
  credit: string | null;
  money: (micro: string | number | bigint) => string;
  clean: (text: string) => string;
  /** The program that shows it. */
  name: string;
}

const compact = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e4 ? `${Math.round(n / 1e3)}k` : n.toLocaleString("en-US"));
const micro = (s: string) => {
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
};

/** "Dec 16", or "14:00" for an hourly bucket; the raw text if it is no date. */
export function bucketLabel(bucket: string, kind: string | undefined): string {
  const at = Date.parse(bucket);
  if (Number.isNaN(at)) return bucket;
  const date = new Date(at);
  if (kind === "hour") return date.toISOString().slice(11, 16);
  return `${date.toLocaleString("en-US", { month: "short", timeZone: "UTC" })} ${date.getUTCDate()}`;
}

/** How the range compares with the one before it: "▼ 12% vs before", or "new this range" with nothing before. */
export function versus(now: number, before: number, range: string): string {
  if (before <= 0) return now > 0 ? "new this range" : "nothing yet";
  const change = Math.round(((now - before) / before) * 100);
  return change === 0 ? "same as before" : `${change > 0 ? "▲" : "▼"} ${Math.abs(change)}% vs before`;
}

export function usageView(p: Paint, cols: number, facts: UsageFacts): string[] {
  const { usage, money, clean } = facts;
  const full = Math.max(40, Math.min(cols - 4, 104));
  const out: string[] = ["", `  ${gradient(p, facts.name)} ${p.dim(`· usage · last ${usage.range}`)}`, ""];
  const indent = (lines: string[]) => lines.map((line) => `  ${line}`);

  const tiles: [string, string, string][] = [
    ["SPENT", money(usage.current.spend), versus(micro(usage.current.spend), micro(usage.previous.spend), usage.range)],
    ["REQUESTS", compact(usage.current.requests), usage.current.planRequests ? `${compact(usage.current.planRequests)} on the plan` : `${compact(usage.previous.requests)} before`],
    ["TOKENS", compact(usage.current.tokens), `${compact(usage.previous.tokens)} before`],
  ];
  if (facts.credit !== null) tiles.push(["CREDIT LEFT", money(facts.credit), ""]);
  const perRow = full >= 96 ? tiles.length : 2;
  const tileWidth = Math.floor((full - 2 * (perRow - 1)) / perRow);
  for (let i = 0; i < tiles.length; i += perRow) {
    const cards = tiles.slice(i, i + perRow).map(([title, big, note]) => card(p, title, [p.bold(big), p.dim(note)], tileWidth));
    out.push(...indent(row(cards)), "");
  }

  const series = usage.series ?? [];
  if (series.length) {
    const axis = 8;
    const room = full - 4 - axis;
    const shown = series.slice(-room);
    const values = shown.map((point) => micro(point.spend));
    const barWidth = Math.max(1, Math.min(4, Math.floor((room + 1) / shown.length) - 1));
    const rows = 7;
    const chart = columns(p, values, rows, barWidth);
    const peak = Math.max(0, ...values);
    const peakAt = values.indexOf(peak);
    const labelled = chart.map((line, r) => {
      const tick = r === 0 ? money(peak) : r === rows - 1 ? money(0) : "";
      return `${p.dim(tick.padStart(axis - 2))} ${p.fg("track", "┤")}${line}`;
    });
    const span = shown.length * (barWidth + 1) - 1;
    const first = bucketLabel(shown[0]!.bucket, usage.bucket);
    const last = "now";
    const axisLine = `${" ".repeat(axis)}${first}${" ".repeat(Math.max(1, span - first.length - last.length))}${last}`;
    const title = `${(usage.bucket ?? "day") === "hour" ? "HOURLY" : "DAILY"} SPEND${peak > 0 ? ` · peak ${money(peak)} on ${bucketLabel(shown[peakAt]!.bucket, usage.bucket)}` : ""}`;
    out.push(...indent(card(p, title, [...labelled, p.dim(axisLine)], full)), "");
  }

  const breakdown = (title: string, rows: UsageRow[], colorAt: (i: number) => ReturnType<typeof along>) => {
    const top = Math.max(1, ...rows.map((r) => micro(r.spend)));
    const name = Math.min(30, Math.max(12, ...rows.map((r) => width(clean(r.label)))));
    const amount = Math.max(...rows.map((r) => money(r.spend).length));
    const cells = Math.max(6, full - 4 - name - amount - 14);
    return card(
      p,
      title,
      rows.map((r, i) => `${pad(truncate(clean(r.label), name), name)} ${bar(p, micro(r.spend) / top, cells, colorAt(i))} ${money(r.spend).padStart(amount)} ${p.dim(`${compact(r.requests).padStart(5)} req`)}`),
      full,
    );
  };
  const models = usage.breakdowns.model.slice(0, 6);
  if (models.length) out.push(...indent(breakdown("BY MODEL", models, (i) => along(models.length > 1 ? i / (models.length - 1) : 0))), "");
  const keys = (usage.breakdowns.key ?? []).slice(0, 4);
  if (keys.length) out.push(...indent(breakdown("BY KEY", keys, (i) => along(1 - i * 0.2))), "");
  if (!series.length && !models.length) out.push(`  ${p.dim("Nothing used in this range yet.")}`, "");
  return out;
}
