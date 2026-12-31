/**
 * Turns the theme's tokens into colours and shapes for this terminal's background: text that is readable on every layer,
 * solid objects with soft corners, the lit line and pictures.
 */
import { type Color, colorToHex, colorToOklch, colorToRgb, getTerminalColorMode, indexedColor, oklchColor, parseColor, rgbColor, styleText, type TerminalColors, type TextStyle, visibleWidth } from "@earendil-works/pi-tui";
import type { Cell } from "../../look/cell.ts";
import { type CodeInks, quietCode } from "../../look/code.ts";
import { type Accent, type Ink, type Mode, SHARED, type SyntaxToken, type ThemeId, TOKENS, type Tone } from "../../look/themes.ts";

/** What a text stands on. `page` is the terminal's own background; the next three rise from it in small steps. */
export type Layer = "page" | "surface" | "sheet" | "button" | "primary" | "added" | "removed" | "addedMark" | "removedMark";

/** What the colours start from: the terminal's own ones. In a chat this is Pi's theme, and before Pi is there `groundOf` says the same. */
export type Ground = {
  readonly appearance: Mode;
  readonly colors: { readonly userMessageBg: Color; readonly text: Color };
  getColorMode(): ReturnType<typeof getTerminalColorMode>;
  style(text: string, style: TextStyle): string;
};

/** Two themes on their way from one to the other: 0 is the first, 1 the second. */
export type Blend = {
  from: ThemeId;
  to: ThemeId;
  share: number;
};

/** NO_COLOR: https://no-color.org. Shapes that only exist as colour turn into lines. */
const COLORLESS = Boolean(process.env.NO_COLOR);

/** A text colour as Pi writes it, in true colour or as one of 256. */
const CODE = /\x1b\[38;(2|5);(\d+)(?:;(\d+);(\d+))?m/;
const CODES = new RegExp(CODE.source, "g");

const luminance = (color: Color) => {
  const { r, g, b } = colorToRgb(color);
  const [x, y, z] = [r, g, b].map((channel) => channel / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as Rgb;
  return 0.2126 * x + 0.7152 * y + 0.0722 * z;
};
const contrast = (a: Color, b: Color) => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);
type Rgb = [number, number, number];

const [white, black] = [rgbColor(255, 255, 255), rgbColor(0, 0, 0)];
/** Whether dark text belongs on it: the terminal's own text says so where that can be read, else what stands out more. */
function isLightBehind(ground: Color, text: Color | undefined): boolean {
  const [onWhite, onBlack] = [contrast(white, ground), contrast(black, ground)];
  const lighter = text ? colorToOklch(text).l - colorToOklch(ground).l : 0;
  if (Math.abs(lighter) > 0.05 && (lighter > 0 ? onWhite : onBlack) >= 4.5) return lighter < 0;
  return onBlack > onWhite;
}

/** The same as Pi makes of the terminal's answer, its guesses for a terminal that gives none too. */
export function groundOf({ foreground, background }: TerminalColors, env: NodeJS.ProcessEnv): Ground {
  const own = background && rgbColor(background.r, background.g, background.b);
  const text = foreground && rgbColor(foreground.r, foreground.g, foreground.b);
  const isLight = own ? isLightBehind(own, text) : /;(7|9|1[0-5])$/.test(env.COLORFGBG ?? "");
  const mode = getTerminalColorMode();
  return {
    appearance: isLight ? "light" : "dark",
    colors: { userMessageBg: own ?? (isLight ? white : black), text: text ?? (isLight ? black : parseColor("#e5e5e7")) },
    getColorMode: () => mode,
    style: (text, style) => styleText(text, style, mode),
  };
}

const mix = (from: Color, to: Color, share: number): Color => {
  const [a, b] = [colorToRgb(from), colorToRgb(to)];
  return rgbColor(Math.round(a.r + (b.r - a.r) * share), Math.round(a.g + (b.g - a.g) * share), Math.round(a.b + (b.b - a.b) * share));
};
/** An OKLCH colour as RGB. Where the screen can't show that much chroma it gets less, so the hue never slips. */
const solid = (l: number, c: number, h: number): Color => {
  for (let chroma = c; ; chroma -= 0.005) {
    const { r, g, b } = colorToRgb(oklchColor(Math.min(1, Math.max(0, l)), Math.max(0, chroma), h));
    const color = rgbColor(Math.round(r), Math.round(g), Math.round(b));
    if (chroma <= 0.01 || Math.abs(colorToOklch(color).c - chroma) < 0.006) return color;
  }
};
const tone = ([l, c, h]: Tone) => solid(l, c, h);

/** The accents of a theme, all of one strength. */
function accents(id: ThemeId, mode: Mode): Record<Ink, Color> {
  const { neutrals, strength } = SHARED[mode];
  const { hues, lead } = TOKENS[id];
  const of = (accent: Accent) => solid(strength.lightness, accent === lead ? strength.lead : strength.chroma, hues[accent]);
  return { ink: tone(neutrals.ink), soft: tone(neutrals.soft), muted: tone(neutrals.muted), path: of("path"), typed: of("typed"), good: of("good"), bad: of("bad"), careful: of("careful"), plan: of("plan") };
}

/** Colours of the parts Pi draws itself, by its own token names. Its output goes through `Paint.code`, which knows them by these values. */
function piColors(id: ThemeId, mode: Mode): Record<string, Color> {
  const inks = accents(id, mode);
  const { strength } = SHARED[mode];
  const syntax = Object.fromEntries((Object.entries(TOKENS[id].syntax) as [SyntaxToken, number][]).map(([token, hue]) => [`syntax${token}`, solid(strength.lightness, strength.chroma, hue)]));
  return { ...syntax, syntaxComment: inks.muted, syntaxVariable: inks.ink, syntaxOperator: inks.soft, syntaxPunctuation: inks.soft, mdCode: inks.typed, mdLink: inks.typed, mdHeading: inks.ink, mdQuote: inks.soft, mdCodeBlock: inks.soft, mdListBullet: inks.muted, muted: inks.muted, warning: inks.careful, error: inks.bad, success: inks.good };
}

/** Colours and shapes for one terminal background. */
export type Paint = {
  /** Colour text. `on` names what is behind it, so contrast stays at 4.5:1 there. */
  fg(ink: Ink, text: string, on?: Layer): string;
  /** Text without a colour of its own gets our ink instead of the terminal's default. */
  text(line: string, on?: Layer): string;
  /** Fill a whole row, also behind text that resets its own colours. */
  row(layer: Layer, text: string, width: number): string;
  /** Rows as one solid object with soft corners. The first and last cell of every row belong to the edge. */
  solid(layer: Layer, rows: readonly string[], width: number): string[];
  /** The same with half a row of padding above and below. */
  cushion(layer: Layer, rows: readonly string[], width: number, on?: Layer): string[];
  /** Rows of different colours that touch, as one solid object. */
  band(rows: readonly { layer: Layer; text: string }[], width: number, on?: Layer): string[];
  /** One word or row in a small solid shape. Its first and last cell belong to the edge. */
  pill(layer: Layer, text: string, on: Layer): string;
  /** Markdown that Pi already coloured. `kind` says what a word written as code is. */
  words(text: string, kind: (code: string) => Ink): string;
  /** A line of code that Pi already coloured: only names keep a colour, and all of it is lifted to 4.5:1 on the layer behind it. */
  code(line: string, on: Layer): string;
  /** A changed line of code with optional UTF-16 ranges of changed words on a stronger ground. */
  diffCode(line: string, on: "added" | "removed", marks?: readonly (readonly [number, number])[]): string;
  /**
   * The first row of the composer: soft corners and the one light, a thin line along the upper edge. `strength` goes from 0
   * to 1 at each place from 0 to 1 of the last `lit` cells. `marks` replace cells of the line, by their column in it.
   */
  light(width: number, lit: number, strength: (place: number) => number, blend: Blend | undefined, marks: ReadonlyMap<number, Cell>): string;
  /** The colour of the line where the bird stands. */
  readonly spark: string;
  /** A thin bar in a sheet: `share` of it filled. */
  meter(ink: Ink, share: number, width: number): string;
  /** A row of a picture. With `soft`, neighbours whose colours nobody can tell apart share one, which cuts what is sent by up to a half. */
  cells(row: readonly Cell[], soft?: boolean): string;
  /** The colour of a layer or an ink as "#rrggbb", for text inside a picture. */
  hex(name: Ink | Layer): string;
  readonly mode: Mode;
  readonly coarse: boolean;
  readonly colorless: boolean;
  /** The terminal has not said what its background is. A picture that melts into a guess would show as patches. */
  readonly isGuess: boolean;
};

const paints = new WeakMap<object, Map<ThemeId, Paint>>();

/** `written` is the theme Pi's own colours were written for at the start; `id` the one on screen now. */
export function paintFor(theme: Ground, id: ThemeId, written: ThemeId): Paint {
  let known = paints.get(theme.colors);
  if (!known) paints.set(theme.colors, (known = new Map()));
  let paint = known.get(id);
  if (!paint) known.set(id, (paint = createPaint(theme, id, written)));
  return paint;
}

function createPaint(theme: Ground, id: ThemeId, written: ThemeId): Paint {
  const mode: Mode = theme.appearance === "light" ? "light" : "dark";
  const set = SHARED[mode];
  const inks = accents(id, mode);
  const isGuess = mode === "dark" && colorToHex(theme.colors.userMessageBg) === "#000000" && colorToHex(theme.colors.text) === "#e5e5e7";
  const coarse = theme.getColorMode() === "256color";
  // userMessageBg is left empty in our theme files, so Pi resolves it to the background the terminal reported.
  const page = theme.colors.userMessageBg;
  // Lighter or darker, but always the terminal's own hue: mixing in another one turns to mud.
  const own = colorToOklch(page);
  const ground = own.c < 0.004 ? { l: own.l, c: set.trace, h: 75 } : own;
  const raise = (step: keyof typeof set.rise, c = ground.c, h = ground.h) => solid(Math.max(set.floor[step], ground.l + set.rise[step]), c, h);
  /** Green or red as light on the terminal's own colour. The stronger that colour, the stronger the light has to be. */
  const tint = (hue: number, strong = false) => {
    // The darkest green and red of 256 colours are loud. There the rows are grey, and sign and number carry the colour.
    if (coarse) return raise(strong ? "button" : "surface", 0);
    const [own, light] = [ground.c * 0.5, set.diffChroma * (strong ? 2.2 : 1) + ground.c * 0.4];
    const [a, b] = (["cos", "sin"] as const).map((axis) => own * Math[axis]((ground.h * Math.PI) / 180) + light * Math[axis]((hue * Math.PI) / 180)) as [number, number];
    const lift = strong ? (mode === "light" ? -0.065 : 0.065) : 0;
    return solid(Math.max(set.floor.diff + (mode === "light" ? 0 : lift), ground.l + set.rise.diff + lift), Math.hypot(a, b), ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360);
  };
  // With 256 colours a tinted box would turn into the nearest of a few loud ones. Without its hue it lands on a grey.
  const box = (step: "surface" | "sheet" | "button") => (coarse ? raise(step, 0) : raise(step));
  const layers: Record<Layer, Color> = {
    page,
    surface: box("surface"),
    sheet: box("sheet"),
    button: box("button"),
    primary: inks.ink,
    added: tint(150),
    removed: tint(18),
    addedMark: tint(150, true),
    removedMark: tint(18, true),
  };
  const opening = (style: { fg?: Color; bg?: Color }) => (COLORLESS ? "" : (theme.style("\0", style).split("\0")[0] ?? ""));
  const memo = <T>(make: (key: string) => T) => {
    const made = new Map<string, T>();
    return (key: string) => {
      let value = made.get(key);
      if (value === undefined) made.set(key, (value = make(key)));
      return value;
    };
  };
  /** A colour as the terminal gets it: with 256 colours that is another one, and the contrast has to hold for that. */
  const sent = (color: Color): Color => {
    const index = coarse ? /8;5;(\d+)/.exec(opening({ fg: color }))?.[1] : undefined;
    return index === undefined ? color : indexedColor(Number(index));
  };
  const readable = (start: Color, layer: Layer): Color => {
    if (layer === "primary") return tone(set.onPrimary);
    const goal = mode === "light" ? rgbColor(0, 0, 0) : rgbColor(255, 255, 255);
    let color = start;
    for (let step = 0; step < 20 && contrast(sent(color), layer === "page" ? page : sent(layers[layer])) < 4.5; step++) color = mix(color, goal, 0.1);
    return color;
  };
  const inkOn = memo((key) => {
    const [ink, layer] = key.split("/") as [Ink, Layer];
    // A terminal that names no background may well be light. Its own text colour can be read on it either way.
    if (isGuess && layer === "page" && (ink === "ink" || ink === "soft")) return RESET_FG;
    return opening({ fg: readable(inks[ink], layer) });
  });
  const behind = memo((layer) => opening({ bg: layers[layer as Layer] }));
  const cell = memo((key) => {
    const [layer, on, share] = key.split("/") as [Layer, Layer, string];
    const color = mix(layers[on], layers[layer], Number(share));
    return { fg: opening({ fg: color }), bg: opening({ bg: color }) };
  });
  // Pi colours code and Markdown with what its theme file said at the start. A theme chosen since then is put on here.
  const now = piColors(id, mode);
  const meant = new Map(Object.entries(piColors(written, mode)).map(([token, color]) => [opening({ fg: color }), now[token] ?? color]));
  const codeOn = memo((key) => {
    const cut = key.lastIndexOf("/");
    const [sequence, on] = [key.slice(0, cut), key.slice(cut + 1) as Layer];
    const [, kind, a = "", b, c] = CODE.exec(sequence) ?? [];
    const color = kind === "5" ? indexedColor(Number(a)) : rgbColor(Number(a), Number(b), Number(c));
    return opening({ fg: readable(meant.get(sequence) ?? color, on) });
  });
  const plainInk = opening({ fg: inks.ink });
  const [RESET_FG, RESET_BG] = COLORLESS ? ["", ""] : ["\x1b[39m", "\x1b[49m"];
  const pad = (text: string, width: number) => text + " ".repeat(Math.max(0, width - visibleWidth(text)));

  const row = (layer: Layer, text: string, width: number) => {
    const start = behind(layer);
    const filled = text.replace(/\x1b\[(?:0|49)?m/g, (reset) => (reset === "\x1b[49m" ? start : reset + start));
    return `${start}${pad(filled, width)}${RESET_BG}`;
  };
  const middle = (layer: Layer, text: string, width: number, on: Layer) => row(layer, text, width).replace(/\x1b\[49m$/, on === "page" ? RESET_BG : behind(on));

  const band: Paint["band"] = (rows, width, on = "page") =>
    rows.map(({ layer, text }, index) => {
      if (COLORLESS) return pad(` ${text}`, width);
      const [first, last] = [index === 0, index === rows.length - 1];
      if (!first && !last) return middle(layer, ` ${text}`, width, on);
      const [left, right] = first && last ? ["▐", "▌"] : first ? ["▟", "▙"] : ["▜", "▛"];
      const side = (glyph: string) => `${cell(`${layer}/${on}/1`).fg}${cell(`${layer}/${on}/0.45`).bg}${glyph}${RESET_FG}${on === "page" ? RESET_BG : behind(on)}`;
      return side(left) + middle(layer, text, width - 2, on) + side(right);
    });

  /** Colours along the light, by width and by where a change of theme stands. */
  const spectrum = memo((key) => {
    const [width, from, to, share] = key.split("/") as [string, ThemeId, ThemeId, string];
    const lab = ([l, c, h]: Tone): Rgb => [l, c * Math.cos((h * Math.PI) / 180), c * Math.sin((h * Math.PI) / 180)];
    const between = (a: Rgb, b: Rgb, k: number): Rgb => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
    const stops = TOKENS[from].line[mode].map((stop, index) => between(lab(stop), lab(TOKENS[to].line[mode][index] ?? stop), Number(share)));
    return Array.from({ length: Number(width) }, (_, index): Color => {
      const at = (index / Math.max(1, Number(width) - 1)) * (stops.length - 1);
      const low = Math.min(stops.length - 2, Math.floor(at));
      const [a, b] = [stops[low], stops[low + 1]];
      if (!a || !b) return layers.surface;
      const [l, x, y] = between(a, b, at - low);
      return solid(l, Math.hypot(x, y), ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360);
    });
  });
  const STEPS = 40;
  /** Two colours of so thin a line look the same up to this far apart, of 255. */
  const SEEN = 9;
  const glow = memo((key) => {
    const cut = key.lastIndexOf("/", key.lastIndexOf("/") - 1);
    const [index, step] = key.slice(cut + 1).split("/").map(Number) as [number, number];
    const color = mix(layers.surface, spectrum(key.slice(0, cut))[index] ?? layers.surface, step / STEPS);
    const { r, g, b } = colorToRgb(color);
    return { open: opening({ fg: color }), rgb: [r, g, b] };
  });
  const picture = memo((key) => opening(key.startsWith("b") ? { bg: parsePicture(key.slice(1)) } : { fg: parsePicture(key.slice(1)) }));

  const told = piColors(written, mode);
  const codeInks = Object.fromEntries(Object.entries({ name: told.syntaxFunction, type: told.syntaxType, variable: told.syntaxVariable, punctuation: told.syntaxPunctuation }).map(([part, fg]) => [part, opening({ fg })])) as CodeInks;
  const recolor = (text: string, on: Layer) => (COLORLESS ? text : text.replaceAll(CODES, (sequence) => codeOn(`${sequence}/${on}`)));
  const codeStart = opening({ fg: told.mdCode });
  const codeMark = codeStart ? new RegExp(`${codeStart.replaceAll("[", "\\[")}([^\x1b]*)\\x1b\\[39m`, "g") : undefined;

  const paint: Paint = {
    mode,
    coarse,
    colorless: COLORLESS,
    spark: colorToHex(tone(TOKENS[id].line[mode].at(-1)!)),
    isGuess,
    fg: (ink, text, on = "surface") => `${inkOn(`${ink}/${on}`)}${text}${RESET_FG}`,
    text(line, on = "surface") {
      if (COLORLESS) return line;
      const own = isGuess && on === "page" ? RESET_FG : plainInk;
      return own + line.replace(/\x1b\[(?:0|39)?m/g, (reset) => reset + own) + RESET_FG;
    },
    row,
    solid: (layer, rows, width) => band(rows.map((text) => ({ layer, text })), width),
    band,
    cushion(layer, rows, width, on = "page") {
      if (COLORLESS) return [`╭${"─".repeat(width - 2)}╮`, ...rows.map((text) => `│${pad(text, width - 2)}│`), `╰${"─".repeat(width - 2)}╯`];
      // Two cells of falling strength make a rounder corner than one.
      const [outer, inner, full] = [0.5, 0.88, 1].map((share) => cell(`${layer}/${on}/${share}`).fg);
      const edge = (left: string, line: string, right: string) => `${outer}${left}${inner}${line}${full}${line.repeat(Math.max(0, width - 4))}${inner}${line}${outer}${right}${RESET_FG}`;
      return [edge("▗", "▄", "▖"), ...rows.map((text) => middle(layer, ` ${text}`, width, on)), edge("▝", "▀", "▘")];
    },
    pill(layer, text, on) {
      if (COLORLESS) return layer === "primary" ? `\x1b[7m ${text} \x1b[27m` : ` ${text} `;
      const side = (glyph: string) => `${cell(`${layer}/${on}/0.5`).fg}${behind(layer)}${glyph}${RESET_FG}`;
      return side("▏") + middle(layer, text, 0, on) + side("▕") + (on === "page" ? RESET_BG : behind(on));
    },
    words: (text, kind) => recolor(codeMark ? text.replaceAll(codeMark, (_mark, word: string) => paint.fg(kind(word), word, "page")) : text, "page"),
    code: (line, on) => recolor(COLORLESS ? line : quietCode(line, codeInks), on),
    diffCode(line, on, marks) {
      const quiet = COLORLESS ? line : quietCode(line, codeInks);
      if (!marks?.length) return recolor(quiet, on);
      const strong: Layer = on === "added" ? "addedMark" : "removedMark";
      const [openMark, closeMark] = COLORLESS ? ["\x1b[4m", "\x1b[24m"] : [behind(strong), RESET_BG];
      let out = "";
      let pos = 0;
      let atMark = 0;
      let inMark = false;
      let rawFg = "";
      const fgFor = (layer: Layer) => (COLORLESS ? "" : rawFg ? codeOn(`${rawFg}/${layer}`) : layer === strong ? inkOn(`ink/${strong}`) : RESET_FG);
      for (const [, seq, chunk] of quiet.matchAll(/(\x1b\[[\d;]*m)|([^\x1b]+)/g)) {
        if (seq !== undefined) {
          if (CODE.test(seq)) {
            rawFg = seq;
            if (!COLORLESS) out += codeOn(`${seq}/${inMark ? strong : on}`);
          } else if (/^\x1b\[(?:0|39)m$/.test(seq)) {
            rawFg = "";
            if (!COLORLESS) out += inMark ? inkOn(`ink/${strong}`) : seq;
          } else if (!COLORLESS) {
            out += seq;
          }
          continue;
        }
        if (!chunk) continue;
        let offset = 0;
        while (offset < chunk.length) {
          while (atMark < marks.length && marks[atMark]![1] <= pos) atMark++;
          const current = marks[atMark];
          if (current && pos >= current[0] && pos < current[1]) {
            if (!inMark) {
              inMark = true;
              out += openMark + fgFor(strong);
            }
            const take = Math.min(chunk.length - offset, current[1] - pos);
            out += chunk.slice(offset, offset + take);
            offset += take;
            pos += take;
            if (pos === current[1]) {
              inMark = false;
              out += closeMark + fgFor(on);
            }
          } else {
            if (inMark) {
              inMark = false;
              out += closeMark + fgFor(on);
            }
            const stop = current ? Math.min(chunk.length - offset, current[0] - pos) : chunk.length - offset;
            out += chunk.slice(offset, offset + stop);
            offset += stop;
            pos += stop;
          }
        }
      }
      if (inMark) out += closeMark + fgFor(on);
      return out;
    },
    light(width, lit, strength, blend, marks) {
      const cells = width - 2;
      const key = `${lit}/${blend?.from ?? id}/${blend?.to ?? id}/${blend ? Math.round(blend.share * 8) / 8 : 1}`;
      const side = (glyph: string) => `${cell("surface/page/1").fg}${cell("surface/page/0.45").bg}${glyph}`;
      let line = "";
      let last: ReturnType<typeof glow> | undefined;
      for (let index = 0; index < cells; index++) {
        const mark = marks.get(index);
        if (mark) {
          line += (mark.fg === undefined ? "" : picture(`f${mark.fg}`)) + mark.ch;
          last = undefined;
          continue;
        }
        const at = index - (cells - lit);
        const wanted = at < 0 ? 0 : Math.min(1, Math.max(0, strength(lit > 1 ? at / (lit - 1) : 0)));
        const next = glow(`${key}/${Math.max(0, at)}/${coarse && wanted < 0.4 ? 0 : Math.round(wanted * STEPS)}`);
        // A difference nobody can see is not sent, so a frame stays short.
        if (!last || next.rgb.some((channel, part) => Math.abs(channel - (last?.rgb[part] ?? 0)) > SEEN)) line += (last = next).open;
        line += "▔";
      }
      return `${side("▟")}${behind("surface")}${line}${side("▙")}${RESET_FG}${RESET_BG}`;
    },
    meter(ink, share, width) {
      const full = Math.round(Math.min(1, share) * width);
      return `${inkOn(`${ink}/sheet`)}${"━".repeat(full)}${cell("button/sheet/1").fg}${(COLORLESS ? "─" : "━").repeat(width - full)}${RESET_FG}`;
    },
    cells(row, soft = false) {
      let line = "";
      let [fg, bg, bold]: [Cell["fg"], Cell["bg"], Cell["bold"]] = [undefined, undefined, undefined];
      for (const next of row) {
        if (next.fg !== fg && next.ch !== " " && !(soft && isNear(next.fg, fg))) line += (fg = next.fg) === undefined ? RESET_FG : picture(`f${fg}`);
        if (next.bg !== bg && !(soft && isNear(next.bg, bg))) line += (bg = next.bg) === undefined ? RESET_BG : picture(`b${bg}`);
        if (next.bold !== bold) line += (bold = next.bold) ? "\x1b[1m" : "\x1b[22m";
        line += next.ch;
      }
      return line + (fg === undefined ? "" : RESET_FG) + (bg === undefined ? "" : RESET_BG) + (bold ? "\x1b[22m" : "");
    },
    hex: (name) => colorToHex(name in layers ? layers[name as Layer] : inks[name as Ink]),
  };
  return paint;
}

/** Two colours at most 4 of 255 apart in each channel. */
function isNear(a: Cell["fg"], b: Cell["fg"]): boolean {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const [x, y] = [Number.parseInt(a.slice(1), 16), Number.parseInt(b.slice(1), 16)];
  return Math.abs((x >> 16) - (y >> 16)) <= 4 && Math.abs(((x >> 8) & 255) - ((y >> 8) & 255)) <= 4 && Math.abs((x & 255) - (y & 255)) <= 4;
}

const parsePicture = (value: string): Color => (value.startsWith("#") ? parseColor(value) : indexedColor(Number(value)));

/** Theme file for the parts Pi draws itself. Empty means the terminal's own colour. */
export function piTheme(name: string, mode: Mode, id: ThemeId) {
  const inks = accents(id, mode);
  const of = (color: Color | undefined, ...tokens: string[]) => Object.fromEntries(tokens.map((token) => [token, color && !COLORLESS ? colorToHex(color) : ""]));
  return {
    name,
    appearance: mode,
    colors: {
      ...of(undefined, "text", "userMessageBg", "customMessageBg", "toolPendingBg", "toolSuccessBg", "toolErrorBg"),
      ...of(inks.ink, "bashMode", "userMessageText", "toolTitle", "scrollbarThumb", "searchMatchText"),
      ...of(inks.soft, "customMessageText"),
      ...of(inks.muted, "dim", "thinkingText", "toolOutput", "mdLinkUrl", "mdQuoteBorder", "mdCodeBlockBorder", "mdHr", "toolDiffContext", "borderMuted", "border", "customMessageLabel"),
      ...of(inks.path, "accent", "borderAccent", "thinkingOff", "thinkingMinimal", "thinkingLow", "thinkingMedium", "thinkingHigh", "thinkingXhigh", "thinkingMax"),
      ...of(inks.bad, "toolDiffRemoved"),
      ...of(inks.good, "toolDiffAdded"),
      ...of(solid(mode === "light" ? 0.89 : 0.4, 0.008, 75), "scrollbarTrack", "selectedBg", "searchMatchBg"),
      ...Object.fromEntries(Object.entries(piColors(id, mode)).flatMap(([token, color]) => Object.entries(of(color, token)))),
    },
  };
}
