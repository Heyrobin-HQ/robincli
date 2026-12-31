/**
 * RobinCLI's charts and cards, in the dusk gradient (glow.ts): a sparkline, a column chart, a filled bar and a card
 * with a rounded frame and a title in its top edge. All pure: given the numbers and a width they give the same lines,
 * and with no colour (a pipe, NO_COLOR) the same shapes in bare characters.
 */
import { pad, type Paint, type Rgb, truncate, width } from "./ansi.ts";
import { dusk } from "./glow.ts";

const EIGHTHS = " ▁▂▃▄▅▆▇█";

/** The gradient egg → robin at `u` from 0 to 1 (dusk runs there and back, so half of it is one way). */
export const along = (u: number): Rgb => dusk(Math.min(1, Math.max(0, u)) * 0.5);

/** One row of bars, an eighth of a cell at a time, each a step along the gradient. */
export function spark(p: Paint, values: readonly number[]): string {
  const top = Math.max(0, ...values);
  return values
    .map((value, i) => {
      const level = top > 0 ? Math.max(value > 0 ? 1 : 0, Math.round((value / top) * 8)) : 0;
      const ch = level ? EIGHTHS[level]! : "▁";
      return level ? p.rgb(along(values.length > 1 ? i / (values.length - 1) : 0), ch) : p.fg("track", ch);
    })
    .join("");
}

/**
 * A column chart `rows` tall: each value a column `barWidth` cells wide with a gap after it, filled by eighths from
 * the bottom, coloured along the gradient left to right. Returns the rows top first.
 */
export function columns(p: Paint, values: readonly number[], rows: number, barWidth = 1): string[] {
  const top = Math.max(0, ...values);
  const heights = values.map((value) => (top > 0 ? (value / top) * rows * 8 : 0));
  const out: string[] = [];
  for (let r = rows - 1; r >= 0; r -= 1) {
    let line = "";
    heights.forEach((eighths, i) => {
      const fill = Math.max(0, Math.min(8, Math.round(eighths - r * 8)));
      const ch = fill > 0 ? EIGHTHS[fill]! : r === 0 && values[i]! > 0 ? "▁" : " ";
      const cell = ch.repeat(barWidth);
      line += ch === " " ? cell : p.rgb(along(values.length > 1 ? i / (values.length - 1) : 0), cell);
      line += " ";
    });
    out.push(line.replace(/ $/, ""));
  }
  return out;
}

/** A bar `cells` wide filled to `share` (0 to 1) in one colour, on the track. */
export function bar(p: Paint, share: number, cells: number, color: Rgb): string {
  const filled = Math.max(0, Math.min(cells, Math.round(Math.max(0, Math.min(1, share)) * cells)));
  return p.rgb(color, "█".repeat(filled)) + p.fg("track", "░".repeat(cells - filled));
}

/** A bar filled along the gradient, so a fuller bar reaches further toward the robin's orange. */
export function gradientBar(p: Paint, share: number, cells: number): string {
  const filled = Math.max(0, Math.min(cells, Math.round(Math.max(0, Math.min(1, share)) * cells)));
  let out = "";
  for (let i = 0; i < filled; i += 1) out += p.rgb(along(cells > 1 ? i / (cells - 1) : 0), "█");
  return out + p.fg("track", "░".repeat(cells - filled));
}

/** A card `cardWidth` columns wide: a rounded frame, its title in the top edge (dim unless already painted), the lines inside cut to fit. */
export function card(p: Paint, title: string, lines: readonly string[], cardWidth: number): string[] {
  const inner = Math.max(4, cardWidth - 4);
  const label = title ? ` ${truncate(title, inner - 2)} ` : "";
  const top = p.fg("track", "╭─") + (label.includes("\u001b") ? label : p.dim(label)) + p.fg("track", `${"─".repeat(Math.max(0, cardWidth - 3 - width(label)))}╮`);
  const body = lines.map((line) => `${p.fg("track", "│")} ${pad(truncate(line, inner), inner)} ${p.fg("track", "│")}`);
  return [top, ...body, p.fg("track", `╰${"─".repeat(Math.max(0, cardWidth - 2))}╯`)];
}

/** Cards side by side with `gap` columns between, each padded to the tallest. */
export function row(cards: readonly string[][], gap = 2): string[] {
  const height = Math.max(0, ...cards.map((c) => c.length));
  const widths = cards.map((c) => Math.max(0, ...c.map(width)));
  const out: string[] = [];
  for (let y = 0; y < height; y += 1) out.push(cards.map((c, i) => pad(c[y] ?? "", widths[i]!)).join(" ".repeat(gap)).trimEnd());
  return out;
}
