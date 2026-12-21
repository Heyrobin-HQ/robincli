/**
 * Markdown for the interactive screen, a line at a time as the answer streams: headings, lists, quotes, code blocks,
 * tables drawn with box characters, and inline bold, italic, code and links. A table is held until its last row so
 * its columns line up; one too wide for the screen wraps its text inside the cells, and one that cannot fit even so
 * shows each row as "column: value" lines. Everything else comes out as soon as its line is complete, except a line
 * with a "|" in it, held one line to see whether a table without outer pipes starts there.
 */
import { pad, type Paint, width, wrap } from "./ansi.ts";

const FENCE = /^(\s*)(`{3,}|~{3,})\s*([\w+#.-]*)/;
const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
/** The narrowest a column is squeezed to before the table is shown row by row instead. */
const MIN_COLUMN = 10;

/** The widest line of a cell that may hold line breaks. */
const cellWidth = (text: string) => Math.max(0, ...text.split("\n").map(width));

export class Markdown {
  private readonly paint: Paint;
  private readonly cols: () => number;
  private code: { fence: string; lang: string } | null = null;
  private table: string[] = [];
  /** A line with a "|" that may be the head of a table without outer pipes, until the next line says. */
  private held: string | null = null;
  private blank = false;

  constructor(paint: Paint, cols: () => number) {
    this.paint = paint;
    this.cols = cols;
  }

  /** Renders one complete line; a table row is held until the table ends. */
  push(raw: string): string[] {
    const line = raw.replace(/\t/g, "  ");
    const out: string[] = [];
    if (this.held !== null) {
      const held = this.held;
      this.held = null;
      if (TABLE_RULE.test(line) && line.includes("|")) {
        this.table.push(held, line);
        return out;
      }
      out.push(...this.render(held, false));
    }
    return [...out, ...this.render(line)];
  }

  private render(line: string, hold = true): string[] {
    const out: string[] = [];
    if (line.trim()) this.blank = false;
    if (this.code) {
      if (line.trim().startsWith(this.code.fence)) {
        this.code = null;
        return out;
      }
      for (const part of wrap(line, this.cols() - 2)) out.push(`${this.paint.dim("│")} ${this.paint.fg("text", part)}`);
      return out;
    }
    const row = TABLE_ROW.test(line) || (this.table.length > 0 && line.trim() !== "" && /(?<!\\)\|/.test(line));
    if (this.table.length && !row) out.push(...this.endTable());
    if (row) {
      this.table.push(line);
      return out;
    }
    if (hold && /(?<!\\)\|/.test(line.replace(/`[^`]*`/g, "")) && !FENCE.test(line)) {
      this.held = line;
      return out;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      this.code = { fence: fence[2]!.slice(0, 3), lang: fence[3] ?? "" };
      out.push(this.paint.dim(`│ ${this.code.lang || "code"}`));
      return out;
    }
    if (!line.trim()) {
      if (!this.blank) out.push("");
      this.blank = true;
      return out;
    }
    this.blank = false;
    out.push(...this.block(line));
    return out;
  }

  /** What is still held when the answer ends: an open table, a held line, or nothing. */
  flush(): string[] {
    const held = this.held;
    this.held = null;
    const out = held === null ? [] : this.render(held, false);
    this.code = null;
    this.blank = false;
    return this.table.length ? [...out, ...this.endTable()] : out;
  }

  private block(line: string): string[] {
    const max = this.cols();
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      const text = this.inline(heading[2]!.replace(/\s+#+\s*$/, ""));
      return wrap(heading[1]!.length <= 2 ? this.paint.bold(this.paint.fg("brand", text)) : this.paint.bold(text), max);
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) return [this.paint.dim("─".repeat(Math.min(max, 60)))];
    const quote = /^\s*>\s?(.*)$/.exec(line);
    if (quote) return wrap(this.paint.italic(this.inline(quote[1]!)), max - 2).map((part) => `${this.paint.dim("▎")} ${part}`);
    const item = /^(\s*)([-*+]|\d{1,3}[.)])\s+(\[[ xX]\]\s+)?(.*)$/.exec(line);
    if (item) {
      const depth = Math.min(6, Math.floor(item[1]!.length / 2));
      const task = item[3] ? (/\[[xX]\]/.test(item[3]) ? this.paint.fg("green", "☑ ") : "☐ ") : "";
      const marker = /\d/.test(item[2]!) ? `${item[2]!.replace(")", ".")} ` : `${this.paint.fg("brand", "•")} `;
      const lead = "  ".repeat(depth);
      const hang = lead + " ".repeat(width(marker));
      return wrap(task + this.inline(item[4]!), max - width(hang)).map((part, index) => `${index === 0 ? lead + marker : hang}${part}`);
    }
    const indent = /^\s*/.exec(line)![0];
    return wrap(this.inline(line.trimStart()), max - indent.length).map((part) => indent + part);
  }

  /** Bold, italic, strike, inline code and links; code spans are left as they are inside. */
  inline(text: string): string {
    const p = this.paint;
    return text
      .split(/(`[^`]+`)/)
      .map((part, index) => {
        if (index % 2 === 1) return p.fg("code", part.slice(1, -1));
        return part
          .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_all, label: string, url: string) => `${p.fg("code", p.underline(label))} ${p.dim(`(${url})`)}`)
          .replace(/(^|\s)(https?:\/\/[^\s)<>"']+[^\s)<>"'.,;:!?])/g, (_all, before: string, url: string) => `${before}${p.fg("code", url)}`)
          .replace(/\*\*\*(?=\S)(.+?)(?<=\S)\*\*\*/g, (_all, inner: string) => p.bold(p.italic(inner)))
          .replace(/\*\*(?=\S)(.+?)(?<=\S)\*\*/g, (_all, inner: string) => p.bold(inner))
          .replace(/__(?=\S)(.+?)(?<=\S)__/g, (_all, inner: string) => p.bold(inner))
          .replace(/(^|[^*\w])\*(?=[^\s*])(.+?)(?<=[^\s*])\*(?![*\w])/g, (_all, before: string, inner: string) => `${before}${p.italic(inner)}`)
          .replace(/(^|[^_\w])_(?=[^\s_])(.+?)(?<=[^\s_])_(?![_\w])/g, (_all, before: string, inner: string) => `${before}${p.italic(inner)}`)
          .replace(/~~(?=\S)(.+?)(?<=\S)~~/g, (_all, inner: string) => p.dim(inner));
      })
      .join("");
  }

  /**
   * The held table, drawn with box characters. Too wide for the screen, its widest columns are narrowed and their text
   * wraps inside the cells, with a rule between rows; if it cannot fit even so, each row is shown as its own block.
   */
  private endTable(): string[] {
    const rows = this.table;
    this.table = [];
    const p = this.paint;
    const split = (row: string) => row.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "").split(/(?<!\\)\|/);
    const cells = (row: string) => split(row).map((cell) => this.inline(cell.trim().replace(/\\\|/g, "|").replace(/<br\s*\/?>/gi, "\n")));
    const ruleAt = rows.findIndex((row) => TABLE_RULE.test(row));
    const body = rows.filter((row) => !TABLE_RULE.test(row)).map(cells);
    if (!body.length) return [];
    const hasHeader = ruleAt === 1;
    if (hasHeader) body[0] = body[0]!.map((cell) => p.bold(cell));
    const aligns = ruleAt >= 0 ? split(rows[ruleAt]!).map((cell) => (/^\s*:-+:\s*$/.test(cell) ? "center" : /^\s*-+:\s*$/.test(cell) ? "right" : "left")) : [];
    const place = (text: string, w: number, i: number) => {
      const room = Math.max(0, w - width(text));
      if (aligns[i] === "right") return " ".repeat(room) + text;
      if (aligns[i] === "center") return " ".repeat(Math.floor(room / 2)) + text + " ".repeat(Math.ceil(room / 2));
      return pad(text, w);
    };
    const columns = Math.max(...body.map((row) => row.length));
    const natural = Array.from({ length: columns }, (_, i) => Math.max(1, ...body.map((row) => cellWidth(row[i] ?? ""))));
    const room = this.cols() - 1 - columns * 3;
    const widths = this.fit(natural, room);
    if (!widths) return this.stacked(body, hasHeader);
    const wrapped = widths.some((w, i) => w < natural[i]!);
    const lines = (text: string, w: number) => (text === "" ? [""] : text.split("\n").flatMap((part) => (cellWidth(part) <= w ? [part] : wrap(part, w))));
    const rule = (left: string, mid: string, right: string) => p.dim(left + widths.map((w) => "─".repeat(w + 2)).join(mid) + right);
    const out = [rule("┌", "┬", "┐")];
    body.forEach((row, index) => {
      const parts = widths.map((w, i) => lines(row[i] ?? "", w));
      const height = Math.max(...parts.map((part) => part.length));
      for (let line = 0; line < height; line += 1) {
        out.push(p.dim("│") + widths.map((w, i) => ` ${place(parts[i]![line] ?? "", w, i)} `).join(p.dim("│")) + p.dim("│"));
      }
      if (index < body.length - 1 && ((hasHeader && index === 0) || wrapped)) out.push(rule("├", "┼", "┤"));
    });
    out.push(rule("└", "┴", "┘"));
    return out;
  }

  /**
   * Column widths that fit in `room`: columns narrower than an even share keep their width, the rest share what is
   * left. Null when even the narrowest useful widths do not fit.
   */
  private fit(natural: number[], room: number): number[] | null {
    const total = natural.reduce((sum, w) => sum + w, 0);
    if (total <= room) return natural;
    const floor = natural.map((w) => Math.min(w, MIN_COLUMN));
    if (floor.reduce((sum, w) => sum + w, 0) > room) return null;
    const widths = [...natural];
    let open = natural.map((_, i) => i);
    let left = room;
    for (;;) {
      const share = Math.floor(left / open.length);
      const small = open.filter((i) => natural[i]! <= share);
      if (!small.length) break;
      for (const i of small) left -= natural[i]!;
      open = open.filter((i) => natural[i]! > share);
      if (!open.length) return widths;
    }
    const share = Math.floor(left / open.length);
    let extra = left - share * open.length;
    for (const i of open) {
      widths[i] = Math.max(floor[i]!, share + (extra > 0 ? 1 : 0));
      extra -= 1;
    }
    return widths;
  }

  /** A table too wide for any squeezing: each row as "column: value" lines, rows apart by a rule. */
  private stacked(body: string[][], hasHeader: boolean): string[] {
    const p = this.paint;
    const max = this.cols();
    const names = hasHeader ? body[0]! : [];
    const out: string[] = [];
    (hasHeader ? body.slice(1) : body).forEach((row, index) => {
      if (index > 0) out.push(p.dim("─".repeat(Math.min(max, 40))));
      row.forEach((cell, i) => {
        const name = names[i] ? `${names[i]}: ` : "";
        const parts = wrap(`${name}${cell.replace(/\n/g, " ")}`, max - 2);
        out.push(...parts.map((part, line) => (line === 0 ? part : `  ${part}`)));
      });
    });
    return out;
  }
}
