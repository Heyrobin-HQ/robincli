/**
 * Colour, width and wrapping for the interactive screen. Colour follows what the terminal says it can show
 * (24-bit, 256 or 16 colours) and is off with NO_COLOR or TERM=dumb. Widths count East Asian wide characters and
 * emoji as two columns and escape sequences as none.
 */

export const ESC = "\u001b[";
export const RESET = `${ESC}0m`;
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;

export type Depth = 0 | 4 | 8 | 24;

export function colorDepth(stream: { isTTY?: boolean; getColorDepth?: () => number }, env: Record<string, string | undefined>): Depth {
  if (!stream.isTTY || env.NO_COLOR !== undefined || env.TERM === "dumb") return 0;
  const depth = stream.getColorDepth?.() ?? 4;
  return depth >= 24 ? 24 : depth >= 8 ? 8 : 4;
}

/**
 * The few colours the screen uses: hex, 256-colour index and 16-colour code. "brand" is the robin's orange, the warm
 * end of the logo's dusk gradient (glow.ts): the prompt, the answer's dot, what is selected. "code" sets inline code and
 * links apart from the prose, a mid blue that reads on light and dark terminals.
 */
const COLORS = {
  brand: ["#ff8b3d", 209, 33],
  code: ["#5fafd7", 74, 36],
  green: ["#4ade80", 78, 32],
  red: ["#f87171", 203, 31],
  yellow: ["#facc15", 220, 33],
  gray: ["#8a8a8a", 245, 90],
  text: ["#e6e6e6", 254, 97],
  barBg: ["#303030", 236, 100],
  track: ["#4a4a4a", 239, 90],
  addBg: ["#14361f", 22, 42],
  delBg: ["#3f1717", 52, 41],
} as const satisfies Record<string, readonly [string, number, number]>;

type Hue = keyof typeof COLORS;
export type ColorName = Hue;
export type Rgb = readonly [number, number, number];

/** The nearest of the 256-colour cube's 216 colours, or its gray ramp when the colour has next to no hue. */
function index256([r, g, b]: Rgb): number {
  const spread = Math.max(r, g, b) - Math.min(r, g, b);
  if (spread < 12) {
    const level = Math.round(((r + g + b) / 3 - 8) / 10);
    if (level < 0) return 16;
    if (level > 23) return 231;
    return 232 + level;
  }
  const six = (v: number) => Math.round((v / 255) * 5);
  return 16 + 36 * six(r) + 6 * six(g) + six(b);
}

/** The closest of the 16 colours by hue: enough for a gradient to still read as one. */
function basic16([r, g, b]: Rgb): number {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max - min < 40) return max > 170 ? 97 : max > 90 ? 37 : 90;
  const d = max - min;
  let hue = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  hue = (hue * 60 + 360) % 360;
  if (hue < 20 || hue >= 335) return 91;
  if (hue < 48) return 33;
  if (hue < 70) return 93;
  if (hue < 165) return 92;
  if (hue < 200) return 96;
  if (hue < 255) return 94;
  return 95;
}

export function rgbCode(depth: Depth, color: Rgb): string {
  if (depth === 24) return `38;2;${Math.round(color[0])};${Math.round(color[1])};${Math.round(color[2])}`;
  return depth === 8 ? `38;5;${index256(color)}` : String(basic16(color));
}

function fgCode(depth: Depth, name: Hue): string {
  const [hex, index, basic] = COLORS[name];
  if (depth === 24) {
    const n = Number.parseInt(hex.slice(1), 16);
    return `38;2;${(n >> 16) & 255};${(n >> 8) & 255};${n & 255}`;
  }
  return depth === 8 ? `38;5;${index}` : String(basic);
}

function bgCode(depth: Depth, name: Hue): string {
  const [hex, index, basic] = COLORS[name];
  if (depth === 24) {
    const n = Number.parseInt(hex.slice(1), 16);
    return `48;2;${(n >> 16) & 255};${(n >> 8) & 255};${n & 255}`;
  }
  return depth === 8 ? `48;5;${index}` : String(basic + 10);
}

export interface Paint {
  depth: Depth;
  fg(name: ColorName, text: string): string;
  bg(name: ColorName, text: string): string;
  bold(text: string): string;
  dim(text: string): string;
  italic(text: string): string;
  underline(text: string): string;
  inverse(text: string): string;
  /** Any colour, as near as the terminal can show it. */
  rgb(color: Rgb, text: string): string;
}

export function painter(depth: Depth): Paint {
  const wrap = (code: string, text: string) => (depth === 0 || !text ? text : `${ESC}${code}m${text}${RESET}`);
  return {
    depth,
    fg: (name, text) => wrap(fgCode(depth, name), text),
    bg: (name, text) => wrap(bgCode(depth, name), text),
    bold: (text) => wrap("1", text),
    dim: (text) => wrap(depth === 24 || depth === 8 ? fgCode(depth, "gray") : "2", text),
    italic: (text) => wrap("3", text),
    underline: (text) => wrap("4", text),
    inverse: (text) => wrap("7", text),
    rgb: (color, text) => wrap(rgbCode(depth, color), text),
  };
}

export function stripAnsi(text: string): string {
  return text.replace(ANSI, "");
}

export function charWidth(code: number): number {
  if (code < 32 || (code >= 0x7f && code < 0xa0)) return 0;
  if ((code >= 0x300 && code <= 0x36f) || (code >= 0x200b && code <= 0x200f) || code === 0xfe0f || (code >= 0xfe00 && code <= 0xfe0e)) return 0;
  if (
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0xa4cf && code !== 0x303f) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe4f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    (code >= 0x1f300 && code <= 0x1f64f) ||
    (code >= 0x1f680 && code <= 0x1f6ff) ||
    (code >= 0x1f900 && code <= 0x1f9ff) ||
    (code >= 0x20000 && code <= 0x3fffd)
  ) return 2;
  return 1;
}

/** Columns the text takes on screen. */
export function width(text: string): number {
  let total = 0;
  for (const char of stripAnsi(text)) total += charWidth(char.codePointAt(0)!);
  return total;
}

/** Splits text into escape sequences and single characters, keeping their order. */
function tokens(text: string): { ansi: boolean; text: string }[] {
  const out: { ansi: boolean; text: string }[] = [];
  let last = 0;
  for (const match of text.matchAll(ANSI)) {
    for (const char of text.slice(last, match.index)) out.push({ ansi: false, text: char });
    out.push({ ansi: true, text: match[0] });
    last = match.index + match[0].length;
  }
  for (const char of text.slice(last)) out.push({ ansi: false, text: char });
  return out;
}

/** Cuts styled text to at most `max` columns, with an ellipsis when something was cut. */
export function truncate(text: string, max: number): string {
  if (width(text) <= max) return text;
  let used = 0;
  let out = "";
  for (const token of tokens(text)) {
    if (token.ansi) {
      out += token.text;
      continue;
    }
    const w = charWidth(token.text.codePointAt(0)!);
    if (used + w > max - 1) break;
    out += token.text;
    used += w;
  }
  return `${out}…${text.includes("\u001b[") ? RESET : ""}`;
}

/**
 * Word-wraps styled text to `max` columns. A style that is open at a break is closed at the line's end and opened
 * again on the next line, so each line stands alone. A word longer than a line is broken where it has to be.
 */
export function wrap(text: string, max: number): string[] {
  const limit = Math.max(8, max);
  const out: string[] = [];
  for (const paragraph of text.split("\n")) {
    const lead = /^ */.exec(paragraph.replace(/\u001b\[[0-9;]*m/g, ""))![0];
    const indent = lead.length > 0 && lead.length <= limit / 2 ? lead : "";
    let line = "";
    let lineWidth = 0;
    let active = "";
    let fresh = false;
    let word: { ansi: boolean; text: string }[] = [];
    let wordWidth = 0;
    const newLine = () => {
      line = line.replace(/ +((?:\u001b\[[0-9;]*m)*)$/, "$1");
      out.push(active ? `${line}${RESET}` : line);
      line = indent + active;
      lineWidth = indent.length;
      fresh = true;
    };
    const place = (token: { ansi: boolean; text: string }) => {
      if (token.ansi) {
        line += token.text;
        active = token.text === RESET ? "" : active + token.text;
        return;
      }
      const w = charWidth(token.text.codePointAt(0)!);
      if (lineWidth + w > limit) newLine();
      if (fresh && token.text === " ") return;
      fresh = false;
      line += token.text;
      lineWidth += w;
    };
    const flush = () => {
      const trailing = word.length && !word[word.length - 1]!.ansi && word[word.length - 1]!.text === " " ? 1 : 0;
      if (lineWidth > (fresh ? indent.length : 0) && lineWidth + wordWidth - trailing > limit) newLine();
      for (const token of word) place(token);
      word = [];
      wordWidth = 0;
    };
    for (const token of tokens(paragraph)) {
      word.push(token);
      if (token.ansi) continue;
      wordWidth += charWidth(token.text.codePointAt(0)!);
      if (token.text === " ") flush();
    }
    flush();
    if (fresh && lineWidth === indent.length) continue;
    out.push(lineWidth === 0 ? "" : active ? `${line}${RESET}` : line);
  }
  return out;
}

/** Pads styled text with spaces to `cols` columns. */
export function pad(text: string, cols: number): string {
  return text + " ".repeat(Math.max(0, cols - width(text)));
}
