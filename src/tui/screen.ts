/**
 * The bottom of the terminal as a live area that is redrawn in place (spinner, input box, menus, status line), with
 * everything finished printed above it into the normal scrollback. Lines in the live area are cut to the screen's
 * width so the cursor arithmetic holds; printed lines wrap as the terminal wraps them.
 */
import { truncate, width } from "./ansi.ts";

export interface Writer {
  write(chunk: string): unknown;
  columns?: number;
  rows?: number;
}

const SYNC_ON = "\u001b[?2026h";
const SYNC_OFF = "\u001b[?2026l";

export class Screen {
  private readonly out: Writer;
  private live: string[] = [];
  private cursor: { row: number; col: number } | null = null;
  /** The cursor's row, counted from the first line of the live area. */
  private row = 0;
  /** How wide each drawn line above the cursor was, and the screen's width then, to erase right after a resize. */
  private drawn: number[] = [];
  private drawnCols = 0;

  constructor(out: Writer) {
    this.out = out;
  }

  columns(): number {
    return Math.max(20, this.out.columns ?? 80);
  }

  rows(): number {
    return Math.max(10, this.out.rows ?? 24);
  }

  /** Prints finished lines above the live area; `clear` leaves the live area empty until the next render. */
  print(lines: string[], clear = false): void {
    let frame = SYNC_ON + this.erase();
    for (const line of lines) frame += `${line}\u001b[0m\r\n`;
    if (clear) this.live = [];
    frame += this.draw() + SYNC_OFF;
    this.out.write(frame);
  }

  /** Replaces the live area; `cursor` is where the text cursor shows, or null to hide it. */
  render(live: string[], cursor: { row: number; col: number } | null): void {
    const max = Math.max(1, this.rows() - 1);
    this.live = live.length > max ? live.slice(live.length - max) : live;
    this.cursor = cursor && live.length > max ? { row: cursor.row - (live.length - max), col: cursor.col } : cursor;
    this.out.write(SYNC_ON + this.erase() + this.draw() + SYNC_OFF);
  }

  /** Clears the live area for good, leaving the cursor at the start of a fresh line. */
  close(): void {
    this.live = [];
    this.out.write(`${this.erase()}\u001b[?25h`);
  }

  private erase(): string {
    const cols = this.columns();
    let rows = this.row;
    if (this.drawnCols && cols < this.drawnCols) rows = this.drawn.reduce((sum, w) => sum + Math.max(1, Math.ceil(w / cols)), 0);
    const up = rows > 0 ? `\u001b[${rows}A` : "";
    this.row = 0;
    this.drawn = [];
    return `${up}\r\u001b[J`;
  }

  private draw(): string {
    if (!this.live.length) return "";
    const max = this.columns() - 1;
    const lines = this.live.map((line) => truncate(line, max));
    let frame = lines.map((line) => `${line}\u001b[0m`).join("\r\n");
    const bottom = this.live.length - 1;
    const target = this.cursor ? Math.min(bottom, Math.max(0, this.cursor.row)) : bottom;
    this.drawn = lines.slice(0, target).map((line) => width(line));
    this.drawnCols = this.columns();
    if (!this.cursor) {
      this.row = bottom;
      return `\u001b[?25l${frame}`;
    }
    if (bottom > target) frame += `\u001b[${bottom - target}A`;
    frame += `\r${this.cursor.col > 0 ? `\u001b[${Math.min(this.cursor.col, max)}C` : ""}\u001b[?25h`;
    this.row = target;
    return frame;
  }
}
