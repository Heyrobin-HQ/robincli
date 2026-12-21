/**
 * HeyRobin's colour and motion on the screen. The palette is a dusk over the nest: robin's-egg blue, sky, orchid, rose,
 * and the robin's orange. It flows across the logo, sweeps through the spinner's label, and tints the running text.
 * The spinner is the robin's song: a little sound wave that keeps moving, not a rotating star. Everything here is pure:
 * given a time in milliseconds it gives the same frame, so the tests can freeze any moment.
 */
import type { Paint, Rgb } from "./ansi.ts";

export const DUSK: readonly Rgb[] = [
  [95, 211, 228], // robin's egg
  [108, 156, 255], // sky
  [176, 124, 255], // orchid
  [255, 111, 174], // rose
  [255, 139, 61], // robin
];

export const WHITE: Rgb = [255, 255, 255];
const MID: Rgb = [128, 128, 128];

export function mix(a: Rgb, b: Rgb, amount: number): Rgb {
  const t = Math.min(1, Math.max(0, amount));
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/** Half strength: toward mid gray, so it recedes on a dark terminal and a light one alike. */
export const faded = (color: Rgb, amount = 0.55): Rgb => mix(color, MID, amount);

/**
 * The palette at `u`, any number: it runs egg to robin and back again (a ping-pong), so a moving gradient never
 * jumps from the last colour to the first.
 */
export function dusk(u: number): Rgb {
  const f = u - Math.floor(u);
  const v = 1 - Math.abs(2 * f - 1);
  const at = v * (DUSK.length - 1);
  const i = Math.min(DUSK.length - 2, Math.floor(at));
  return mix(DUSK[i]!, DUSK[i + 1]!, at - i);
}

/** Text with each character a step further along the palette, starting at `from`. */
export function gradient(paint: Paint, text: string, from = 0, step = 0.035): string {
  if (paint.depth === 0) return text;
  let out = "";
  let i = 0;
  for (const ch of text) {
    out += ch === " " ? ch : paint.rgb(dusk(from + i * step), ch);
    i += 1;
  }
  return out;
}

/**
 * The spinner's label: dim, with a band of colour sweeping across it and a bright crest at the band's middle, once
 * every `period` ms.
 */
export function sweep(paint: Paint, text: string, t: number, period = 1800): string {
  const chars = [...text];
  if (paint.depth === 0) return text;
  const travel = chars.length + 10;
  const at = ((t % period) / period) * travel - 5;
  let out = "";
  chars.forEach((ch, i) => {
    const d = Math.abs(i - at);
    if (ch === " ") out += ch;
    else if (d < 1) out += paint.bold(paint.rgb(mix(dusk(0.5 + i * 0.02), WHITE, 0.55), ch));
    else if (d < 5) out += paint.rgb(dusk(i * 0.03 + t / 4000), ch);
    else out += paint.dim(ch);
  });
  return out;
}

const BARS = "▁▂▃▄▅▆▇█";
export const SONG_WIDTH = 8;

/**
 * The robin's song: eight bars rising and falling in two waves that drift past each other, coloured along the palette
 * as it flows. Frozen (`t` null) it rests as a small rising chord.
 */
export function song(paint: Paint, t: number | null): string {
  let out = "";
  for (let i = 0; i < SONG_WIDTH; i += 1) {
    const level =
      t === null
        ? [1, 3, 5, 7, 6, 4, 2, 1][i]!
        : Math.round(((Math.sin(i * 0.8 - t / 130) + Math.sin(i * 0.37 + t / 310) * 0.6) / 1.6 + 1) * 0.5 * (BARS.length - 1));
    const bar = BARS[Math.min(BARS.length - 1, Math.max(0, level))]!;
    out += paint.depth === 0 ? bar : paint.rgb(dusk(i / 14 + (t ?? 0) / 2600), bar);
  }
  return out;
}

export const TICKER_GAP = "   ◆   ";

/**
 * Running text: the items in a loop, scrolling to the left a column every `msPerColumn`, cut to `columns`. Starts with
 * item `first` at the left edge. The separators carry the palette; the words stay quiet.
 */
export function ticker(paint: Paint, items: readonly string[], columns: number, t: number, first = 0, msPerColumn = 110): string {
  if (!items.length || columns < 8) return "";
  const ordered = [...items.slice(first), ...items.slice(0, first)];
  const loop = [...ordered.map((item) => `${item}${TICKER_GAP}`).join("")];
  const shift = Math.floor(Math.max(0, t) / msPerColumn) % loop.length;
  let out = "";
  let run = "";
  const flushRun = () => {
    if (run) out += paint.dim(run);
    run = "";
  };
  for (let i = 0; i < columns; i += 1) {
    const ch = loop[(shift + i) % loop.length]!;
    if (ch === "◆") {
      flushRun();
      out += paint.depth === 0 ? ch : paint.rgb(dusk((shift + i) / 40 + t / 3000), ch);
    } else run += ch;
  }
  flushRun();
  return out;
}

/** The empty input's hint, typed out, held, and taken back, example after example. */
export function typed(examples: readonly string[], t: number): { text: string; index: number; done: boolean } {
  const TYPE = 32;
  const HOLD = 2600;
  const ERASE = 10;
  let left = Math.max(0, t);
  for (let index = 0; index < examples.length; index += 1) {
    const text = examples[index]!;
    const last = index === examples.length - 1;
    const typing = text.length * TYPE;
    if (left < typing) return { text: text.slice(0, Math.floor(left / TYPE) + 1), index, done: false };
    left -= typing;
    if (last) return { text, index, done: true };
    if (left < HOLD) return { text, index, done: false };
    left -= HOLD;
    const erasing = text.length * ERASE;
    if (left < erasing) return { text: text.slice(0, text.length - Math.floor(left / ERASE)), index, done: false };
    left -= erasing;
  }
  return { text: examples.at(-1) ?? "", index: examples.length - 1, done: true };
}
