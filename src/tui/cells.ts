/**
 * The full-screen stage's canvas. It is a grid of character cells, each with a letter and two colours, with two
 * finer layers that are folded into it before it is written: the sky (the backdrop's light, one colour for the top
 * half of a cell and one for the bottom) and the pixels (the robin), half a cell wide and half a cell tall. A cell
 * can only show two colours, so where pixels and sky give it more, it keeps the two that lose the least. Writing a
 * frame sends only the cells that differ from the frame before.
 */
import { charWidth, type Depth, rgbCode, type Rgb } from "./ansi.ts";

export const BOLD = 1;
export const DIM = 2;
export const ITALIC = 4;
export const UNDERLINE = 8;

/** "No colour set here": the sky shows through, or the stage's own background. */
export const CLEAR = -1;

export const rgb = (color: Rgb): number => (Math.round(color[0]) << 16) | (Math.round(color[1]) << 8) | Math.round(color[2]);

/** The sixteen quarter-block letters, by which quarters carry the foreground: 1 top left, 2 top right, 4 and 8 below. */
const QUARTERS = [" ", "▘", "▝", "▀", "▖", "▌", "▞", "▛", "▗", "▚", "▐", "▜", "▄", "▙", "▟", "█"];

function distance(a: number, b: number): number {
  const r = ((a >> 16) & 255) - ((b >> 16) & 255);
  const g = ((a >> 8) & 255) - ((b >> 8) & 255);
  const bl = (a & 255) - (b & 255);
  return r * r + g * g + bl * bl;
}

export function mixed(a: number, b: number, amount = 0.5): number {
  const part = (shift: number) => Math.round(((a >> shift) & 255) + (((b >> shift) & 255) - ((a >> shift) & 255)) * amount);
  return (part(16) << 16) | (part(8) << 8) | part(0);
}

/**
 * Four quarter colours as one cell: a quarter-block letter and the two colours it needs. With three or four
 * different colours it keeps the pair that puts every quarter nearest to its own.
 */
export function quarters(a: number, b: number, c: number, d: number): { ch: string; fg: number; bg: number } {
  if (a === b && b === c && c === d) return { ch: " ", fg: a, bg: a };
  const all = [a, b, c, d];
  const kinds = [...new Set(all)];
  let one = kinds[0]!;
  let two = kinds[1]!;
  if (kinds.length > 2) {
    let best = Number.POSITIVE_INFINITY;
    for (let i = 0; i < kinds.length; i += 1) {
      for (let j = i + 1; j < kinds.length; j += 1) {
        let cost = 0;
        for (const color of all) cost += Math.min(distance(color, kinds[i]!), distance(color, kinds[j]!));
        if (cost < best) {
          best = cost;
          one = kinds[i]!;
          two = kinds[j]!;
        }
      }
    }
  }
  let bits = 0;
  all.forEach((color, index) => {
    if (color === one || (color !== two && distance(color, one) <= distance(color, two))) bits |= 1 << index;
  });
  // The fuller colour is the background, so the letter is the smaller shape.
  if (bits === 15) return { ch: " ", fg: one, bg: one };
  if (bits === 0) return { ch: " ", fg: two, bg: two };
  const set = (bits & 1) + ((bits >> 1) & 1) + ((bits >> 2) & 1) + ((bits >> 3) & 1);
  return set > 2 ? { ch: QUARTERS[15 - bits]!, fg: two, bg: one } : { ch: QUARTERS[bits]!, fg: one, bg: two };
}

/** The sixteen colours and the 256-colour table as 0xRRGGBB, for text that was coloured by number. */
const BASIC = [0x0c0c0c, 0xc5403b, 0x3fb950, 0xd9a22e, 0x4a8fe3, 0xb46ad6, 0x3fb8c2, 0xcccccc, 0x767676, 0xf87171, 0x4ade80, 0xfacc15, 0x6cb4ff, 0xd09cf0, 0x67d7e0, 0xf2f2f2];

function indexed(n: number): number {
  if (n < 16) return BASIC[n]!;
  if (n >= 232) {
    const level = 8 + (n - 232) * 10;
    return (level << 16) | (level << 8) | level;
  }
  const at = n - 16;
  const part = (v: number) => (v === 0 ? 0 : 55 + v * 40);
  return (part(Math.floor(at / 36)) << 16) | (part(Math.floor(at / 6) % 6) << 8) | part(at % 6);
}

interface Pen {
  fg: number;
  bg: number;
  at: number;
  inverse: boolean;
}

/** Applies one colour-and-style sequence's numbers to the pen. */
function restyle(pen: Pen, codes: number[], base: Pen): void {
  for (let i = 0; i < codes.length; i += 1) {
    const code = codes[i]!;
    if (code === 0) Object.assign(pen, base);
    else if (code === 1) pen.at |= BOLD;
    else if (code === 2) pen.at |= DIM;
    else if (code === 3) pen.at |= ITALIC;
    else if (code === 4) pen.at |= UNDERLINE;
    else if (code === 7) pen.inverse = true;
    else if (code === 22) pen.at &= ~(BOLD | DIM);
    else if (code === 23) pen.at &= ~ITALIC;
    else if (code === 24) pen.at &= ~UNDERLINE;
    else if (code === 27) pen.inverse = false;
    else if (code >= 30 && code <= 37) pen.fg = BASIC[code - 30]!;
    else if (code >= 90 && code <= 97) pen.fg = BASIC[code - 82]!;
    else if (code === 39) pen.fg = base.fg;
    else if (code >= 40 && code <= 47) pen.bg = BASIC[code - 40]!;
    else if (code >= 100 && code <= 107) pen.bg = BASIC[code - 92]!;
    else if (code === 49) pen.bg = base.bg;
    else if (code === 38 || code === 48) {
      let color = -1;
      if (codes[i + 1] === 2) {
        color = ((codes[i + 2] ?? 0) << 16) | ((codes[i + 3] ?? 0) << 8) | (codes[i + 4] ?? 0);
        i += 4;
      } else if (codes[i + 1] === 5) {
        color = indexed(codes[i + 2] ?? 0);
        i += 2;
      }
      if (color >= 0) {
        if (code === 38) pen.fg = color;
        else pen.bg = color;
      }
    }
  }
}

const SEQUENCE = /\u001b\[([0-9;]*)m|\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;

export interface Sprite {
  w: number;
  h: number;
  px: Int32Array;
}

export class Canvas {
  readonly cols: number;
  readonly rows: number;
  readonly ch: string[];
  readonly fg: Int32Array;
  readonly bg: Int32Array;
  readonly at: Uint8Array;
  /** The pixels: two to a cell each way, CLEAR where there is none. */
  readonly px: Int32Array;
  /** The sky: two colours to a cell, top half then bottom half, CLEAR where there is none. */
  readonly sky: Int32Array;
  private readonly ink: number;
  private readonly ground: number;

  /** `ink` is the text colour and `ground` the background wherever nothing else says. */
  constructor(cols: number, rows: number, ink: number, ground: number) {
    this.cols = cols;
    this.rows = rows;
    this.ink = ink;
    this.ground = ground;
    const cells = cols * rows;
    this.ch = new Array<string>(cells).fill(" ");
    this.fg = new Int32Array(cells).fill(ink);
    this.bg = new Int32Array(cells).fill(CLEAR);
    this.at = new Uint8Array(cells);
    this.px = new Int32Array(cells * 4).fill(CLEAR);
    this.sky = new Int32Array(cells * 2).fill(CLEAR);
  }

  private set(row: number, col: number, ch: string, fg: number, bg: number, at: number): void {
    if (row < 0 || row >= this.rows || col < 0 || col >= this.cols) return;
    const i = row * this.cols + col;
    // Half of a wide letter cannot stay on its own.
    if (this.ch[i] === "" && col > 0) this.ch[i - 1] = " ";
    if (col + 1 < this.cols && this.ch[i + 1] === "") this.ch[i + 1] = " ";
    this.ch[i] = ch;
    this.fg[i] = fg;
    if (bg !== CLEAR) this.bg[i] = bg;
    this.at[i] = at;
  }

  /** A run of one background colour. */
  fill(row: number, col: number, width: number, bg: number): void {
    for (let x = Math.max(0, col); x < Math.min(this.cols, col + width); x += 1) this.set(row, x, " ", this.ink, bg, 0);
  }

  /** A background under what a run of cells already says. */
  tint(row: number, col: number, width: number, bg: number): void {
    if (row < 0 || row >= this.rows) return;
    for (let x = Math.max(0, col); x < Math.min(this.cols, col + width); x += 1) this.bg[row * this.cols + x] = bg;
  }

  /** One letter, with its colours. */
  put(row: number, col: number, ch: string, fg: number, bg = CLEAR, at = 0): void {
    this.set(row, col, ch, fg, bg, at);
  }

  /**
   * Styled text from `col`, cut at `end` (a column, not included). Colours the text does not set come from `fg` and
   * from whatever background is already there. Returns the column after the last letter.
   */
  text(row: number, col: number, line: string, options: { fg?: number; bg?: number; at?: number; end?: number } = {}): number {
    const end = Math.min(this.cols, options.end ?? this.cols);
    const base: Pen = { fg: options.fg ?? this.ink, bg: options.bg ?? CLEAR, at: options.at ?? 0, inverse: false };
    const pen: Pen = { ...base };
    let x = col;
    let last = 0;
    const write = (plain: string) => {
      for (const char of plain) {
        const w = charWidth(char.codePointAt(0)!);
        if (w === 0) continue;
        if (x + w > end) {
          x = end;
          return;
        }
        if (x >= 0) {
          const under = this.bg[row * this.cols + x] ?? CLEAR;
          const back = pen.bg !== CLEAR ? pen.bg : under;
          if (pen.inverse) this.set(row, x, char, back === CLEAR ? this.ground : back, pen.fg, pen.at);
          else this.set(row, x, char, pen.fg, pen.bg, pen.at);
          if (w === 2 && x + 1 < this.cols) {
            const i = row * this.cols + x + 1;
            this.ch[i] = "";
            this.fg[i] = pen.fg;
            if (pen.bg !== CLEAR) this.bg[i] = pen.bg;
            this.at[i] = pen.at;
          }
        }
        x += w;
      }
    };
    if (row < 0 || row >= this.rows) return x;
    for (const match of line.matchAll(SEQUENCE)) {
      write(line.slice(last, match.index));
      last = match.index + match[0].length;
      if (match[1] !== undefined) restyle(pen, match[1] === "" ? [0] : match[1].split(";").map(Number), base);
    }
    write(line.slice(last));
    return x;
  }

  /** A sprite onto the pixels, its top left at pixel (x, y); what falls off the canvas is cut. */
  stamp(sprite: Sprite, x: number, y: number): void {
    const width = this.cols * 2;
    const height = this.rows * 2;
    for (let sy = 0; sy < sprite.h; sy += 1) {
      const py = y + sy;
      if (py < 0 || py >= height) continue;
      for (let sx = 0; sx < sprite.w; sx += 1) {
        const px = x + sx;
        if (px < 0 || px >= width) continue;
        const color = sprite.px[sy * sprite.w + sx]!;
        if (color !== CLEAR) this.px[py * width + px] = color;
      }
    }
  }

  /** Folds the sky and the pixels into the cells and gives every cell its final colours. */
  compose(): void {
    const { cols, rows, ground } = this;
    const wide = cols * 2;
    for (let row = 0; row < rows; row += 1) {
      for (let col = 0; col < cols; col += 1) {
        const i = row * cols + col;
        const top = this.sky[row * 2 * cols + col]!;
        const bottom = this.sky[(row * 2 + 1) * cols + col]!;
        const at = row * 2 * wide + col * 2;
        const p0 = this.px[at]!;
        const p1 = this.px[at + 1]!;
        const p2 = this.px[at + wide]!;
        const p3 = this.px[at + wide + 1]!;
        const own = this.bg[i]!;
        const underTop = own !== CLEAR ? own : top !== CLEAR ? top : ground;
        const underBottom = own !== CLEAR ? own : bottom !== CLEAR ? bottom : ground;
        if (p0 === CLEAR && p1 === CLEAR && p2 === CLEAR && p3 === CLEAR) {
          if (own !== CLEAR) continue;
          if (this.ch[i] === " " && underTop !== underBottom) {
            this.ch[i] = "▀";
            this.fg[i] = underTop;
            this.bg[i] = underBottom;
            this.at[i] = 0;
          } else this.bg[i] = underTop === underBottom ? underTop : mixed(underTop, underBottom);
          continue;
        }
        const cell = quarters(p0 === CLEAR ? underTop : p0, p1 === CLEAR ? underTop : p1, p2 === CLEAR ? underBottom : p2, p3 === CLEAR ? underBottom : p3);
        if (this.ch[i] === "" && col > 0) this.ch[i - 1] = " ";
        if (col + 1 < cols && this.ch[i + 1] === "") this.ch[i + 1] = " ";
        this.ch[i] = cell.ch;
        this.fg[i] = cell.fg;
        this.bg[i] = cell.bg;
        this.at[i] = 0;
      }
    }
  }

  /**
   * What to write to turn the screen from `before` (null: unknown, write it all) into this frame. The row `again`
   * is written whole even where nothing changed: see the stage's mending.
   */
  diff(before: Canvas | null, depth: Depth, again = -1): string {
    const { cols, rows } = this;
    const same = before && before.cols === cols && before.rows === rows ? before : null;
    let out = "";
    let fg = -2;
    let bg = -2;
    let at = -1;
    let cursorRow = -1;
    let cursorCol = -1;
    const fgCode = (color: number) => rgbCode(depth, [(color >> 16) & 255, (color >> 8) & 255, color & 255]);
    for (let row = 0; row < rows; row += 1) {
      for (let col = 0; col < cols; col += 1) {
        const i = row * cols + col;
        const ch = this.ch[i]!;
        if (ch === "") continue;
        // A blank shows only its background: what colour its ink would be is neither compared nor written.
        const blank = ch === " " && !(this.at[i]! & UNDERLINE);
        if (row !== again && same && same.ch[i] === ch && same.bg[i] === this.bg[i] && (blank ? !(same.at[i]! & UNDERLINE) : same.fg[i] === this.fg[i] && same.at[i] === this.at[i])) continue;
        if (cursorRow !== row || cursorCol !== col) out += `\u001b[${row + 1};${col + 1}H`;
        const codes: string[] = [];
        if (blank ? at > 0 && (at & UNDERLINE) !== 0 : this.at[i] !== at) {
          at = blank ? 0 : this.at[i]!;
          codes.push("0");
          if (at & BOLD) codes.push("1");
          if (at & DIM) codes.push("2");
          if (at & ITALIC) codes.push("3");
          if (at & UNDERLINE) codes.push("4");
          fg = -2;
          bg = -2;
        }
        if (!blank && this.fg[i] !== fg) {
          fg = this.fg[i]!;
          codes.push(fgCode(fg));
        }
        if (this.bg[i] !== bg) {
          bg = this.bg[i]!;
          codes.push(fgCode(bg).replace(/^38/, "48"));
        }
        if (codes.length) out += `\u001b[${codes.join(";")}m`;
        out += ch;
        cursorRow = row;
        cursorCol = col + (col + 1 < cols && this.ch[i + 1] === "" ? 2 : 1);
      }
    }
    return out ? `${out}\u001b[0m` : "";
  }
}
