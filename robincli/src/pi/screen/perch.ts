/**
 * Robin on the composer's lit line. At rest he is drawn in rows of ours; whenever he is somewhere else he is put over the
 * finished screen (layout.ts), behind its letters. Neither takes room from the chat or changes what can be marked there.
 */
import { type TuiMouseEvent, visibleWidth } from "@earendil-works/pi-tui";
import type { Cell } from "../../look/cell.ts";
import type { LookSettings } from "../../look/settings.ts";
import { begin, dress, type Event, type Frame, holds, isResting, type Life, type Room, type Scene, showing, step, type Style, type Thing, view } from "../../robin/life.ts";
import { robin, type Size, type State } from "../../robin/mascot.ts";
import { BOX, INSET } from "../../robin/poses.ts";
import { over, readCells } from "./cells.ts";
import type { Look } from "./look.ts";
import type { Paint } from "./paint.ts";
import { HUG, INDENT } from "./sheet.ts";

const COLUMNS: Record<Size, number> = { tiny: 5, perch: 9, home: 22 };
/** Rows of the bird above its legs. */
const ROWS: Record<Size, number> = { tiny: 0, perch: 3, home: 8 };
const SIZES: readonly Size[] = ["home", "perch", "tiny"];
/** In a chat his rows are the chat's. In a window smaller than this he leaves them to it, and is a head on the line. */
const SMALL = { columns: 84, rows: 28 };
/** The home bird needs this much, beside the name. */
const LARGE = 46;
/** Free columns between a sheet and the bird. */
const GAP = 3;
/** The greeting at the start: wings in the shape of the mark, then the bird. */
const HELLO = 500;
/** It is only glad about an answer the person had to wait for. */
const LONG_WAIT = 8000;

/** The mascot is drawn for a line through the middle of a row. Ours is at the lower end, so legs and a sitting body reach further down. */
const DOWN: Record<string, string> = { "┴": "┃", "┬": "█", "▀": "█", "▘": "▌", "▝": "▐" };
/** A splinter of the line, where he holds one. */
const SPLINTER = "─";
/** On the home screen he is large. What life.ts plays with the small bird, the large one shows like this. */
const LARGE_SCENES: Partial<Record<Scene, State>> = { bedtime: "low", huff: "error", thanks: "hello", welcome: "hello", return: "hello", wake: "listening", caught: "listening" };

type Picture = {
  size: Size;
  /** Where the box of `body` starts, on the composer's own columns. */
  at: number;
  /** His rows above the line and the one on it. Empty while he is not at his place. */
  body: Cell[][];
  legs: Cell[];
  /** Him and his things, while he is somewhere else. */
  away: Frame | undefined;
  /** Cells of the lit line that look different while he is busy with it, by their column in it. */
  marks: ReadonlyMap<number, Cell>;
};

export class Perch {
  private readonly look: Look;
  private readonly settings: LookSettings;
  private life: Life | undefined;
  private greets = true;
  private busySince: number | undefined;
  /** The moment of life.ts that was last brought in step with the light. */
  private inStep = 0;
  /** No larger than this for now, because something else needs the room (composer.ts sets it). */
  most: Size = "home";
  /** Everything drawn in one go gets the same picture, so body and legs never part. */
  private drawn: Picture | undefined;

  constructor(look: Look, settings: LookSettings) {
    this.look = look;
    this.settings = settings;
  }

  get size(): Size {
    return SIZES[Math.max(SIZES.indexOf(this.most), SIZES.indexOf(this.whole))]!;
  }
  /** The largest he can be without a part of him missing. */
  private get whole(): Size {
    const { look } = this;
    const { rows, columns, fullscreen } = look.window();
    if (!fullscreen) return "tiny";
    const row = look.dock().row - look.topRows;
    const isHome = look.isHome() || look.choosing;
    if (isHome && columns >= LARGE && row >= ROWS.home) return "home";
    return row >= ROWS.perch && (isHome || (columns >= SMALL.columns && rows >= SMALL.rows)) ? "perch" : "tiny";
  }
  /** The sizes in which a sheet beside him has room, the largest first. As a head on the line he takes none. */
  beside(width: number): Size[] {
    return SIZES.slice(SIZES.indexOf(this.whole)).filter((size) => width - zoneOf(size) >= HUG || size === "tiny");
  }
  /** Rows above the line that belong to him, and the columns to keep free for him at the right. Sent away he needs none. */
  get rows(): number {
    return this.isOff ? 0 : ROWS[this.size];
  }
  get zone(): number {
    return this.isOff ? 0 : zoneOf(this.size);
  }
  /** Sent away by the person. */
  get isOff(): boolean {
    return this.alive().doing.is === "gone";
  }

  /** The agent has not said or done anything yet. */
  get isThinking(): boolean {
    return this.alive().app === "thinking";
  }

  // ---- what happens to him

  tell(event: Event): void {
    const before = this.alive();
    this.life = step(before, event, Date.now());
    this.drawn = undefined;
    this.remember(before);
    this.look.refresh();
  }

  /** The agent has begun to work, before its first word. */
  begins(): void {
    this.busySince ??= Date.now();
    this.tell({ type: "sent" });
  }

  /** The agent has stopped. He is glad when it took long or was hard, and otherwise just looks up. */
  ends(how: "answered" | "stopped" | "failed"): void {
    const waited = Date.now() - (this.busySince ?? Date.now());
    this.busySince = undefined;
    const { budget } = this.look;
    if (how === "failed") this.tell({ type: budget && budget.used >= 1 ? "used" : "error" });
    else if (how === "answered" && (waited > LONG_WAIT || this.alive().trouble.count > 1)) this.tell({ type: "answered" });
    else this.tell({ type: "ready" });
    if (how !== "failed") this.watchBudget();
  }

  /** What pays runs low, is gone, or is back. */
  watchBudget(): void {
    const { budget, isLow } = this.look;
    const { app } = this.alive();
    const wanted = !isLow ? undefined : budget!.used >= 1 ? "used" : "low";
    if (wanted && app !== wanted && this.look.activity.kind === "idle") this.tell({ type: wanted });
    if (!wanted && (app === "low" || app === "used")) this.tell({ type: "ready" });
  }

  /** The system wants less motion, or no longer does. */
  setStill(still: boolean): void {
    this.life = { ...this.alive(), still };
  }

  /** Sends him away, or calls him back. */
  toggle(): void {
    this.tell({ type: this.isOff ? "call" : "dismiss" });
  }

  /** A press, drag or release somewhere on the screen. Undefined when it is not meant for him; then the terminal marks text as always. */
  pointer({ type, button, screenX: x, screenY: y }: TuiMouseEvent): { handled: true; capture?: true } | undefined {
    if (this.alive().doing.is === "held") {
      // The wheel goes on to the chat. A mouse that moves or presses without holding him lost its release on the way.
      if (type === "wheel") return undefined;
      if (type === "drag") this.tell({ type: "move", x, y });
      if (type === "release" || type === "move" || type === "press") this.tell({ type: "up", x, y });
      return { handled: true };
    }
    if (type === "press" && button === "left") {
      const sure = this.isOnLarge(x, y);
      if (!sure && !holds(this.alive(), x, y, Date.now())) return undefined;
      this.tell({ type: "down", x, y, sure });
      return { handled: true, capture: true };
    }
    if (type === "move") this.passes(x, y);
    return undefined;
  }

  /** A pointer that only goes by. It draws nothing unless he takes notice. */
  private passes(x: number, y: number): void {
    const before = this.alive();
    this.life = step(before, { type: "move", x, y }, Date.now());
    if (this.life.doing === before.doing) return;
    this.drawn = undefined;
    this.remember(before);
    this.look.refresh();
  }

  private isOnLarge(x: number, y: number): boolean {
    const { size, at, body } = this.picture();
    const { row, col } = this.look.dock();
    return size === "home" && (body[y - row + ROWS.home]?.[x - col - at]?.ch ?? " ") !== " ";
  }

  /** Whoever sends him away keeps him away, also in the next chat. His rows are free at once, or his again. */
  private remember(before: Life): void {
    const gone = this.alive().doing.is === "gone";
    if (gone === (before.doing.is === "gone")) return;
    this.settings.save({ robin: gone ? "off" : "on" });
    this.look.refresh();
  }

  // ---- what he looks like

  private alive(): Life {
    return (this.life ??= begin({ room: this.room(), seed: Date.now(), still: this.look.light.still, zone: new Date().getTimezoneOffset(), away: this.settings.robin === "off" }, Date.now()));
  }

  /** First column of the bird in a composer of this width. Its beak points at the text. */
  private column(width: number, size = this.size): number {
    return width - INDENT - COLUMNS[size];
  }

  /** The terminal as he knows it. */
  private room(): Room {
    const { look, size } = this;
    const { rows, columns } = look.window();
    const { row, col, width } = look.dock();
    // Large or small, he keeps his middle.
    const x = col + this.column(width) + (size === "home" ? (COLUMNS.home - COLUMNS.perch) >> 1 : 0);
    const isHis = (at: number, y: number) => y <= row && y >= row - BOX.rows + 1 && at >= x - INSET && at < x - INSET + BOX.cols;
    const read = new Map<number, Cell[]>();
    const cells = (y: number) => {
      let line = read.get(y);
      if (!line) read.set(y, (line = readCells(look.shownRow(y), 0, columns)));
      return line;
    };
    return {
      cols: columns,
      rows,
      size,
      line: { y: row, from: col + 1, to: col + width - 2 },
      home: { x, facing: "left" },
      ...(look.cursor ? { cursor: look.cursor } : {}),
      ...(look.usageAt === undefined ? {} : { usage: { x: look.usageAt, y: rows - 2 } }),
      solid: (at, y) => !isHis(at, y) && (cells(y)[at]?.ch ?? " ") !== " ",
    };
  }

  private picture(): Picture {
    const { size, look } = this;
    if (this.drawn?.size === size) return this.drawn;
    const now = Date.now();
    const before = this.alive();
    let life = step(before, { type: "room", room: this.room() }, now);
    if (this.greets && now - life.began >= HELLO) {
      this.greets = false;
      if (life.app === "hello") life = step(life, { type: "ready" }, now);
    }
    life = this.keepStep(this.keepGround(life, now));
    this.life = life;
    this.remember(before);
    const { paint } = look;
    const style: Required<Style> = { mode: paint.mode, depth: paint.colorless ? "none" : paint.coarse ? "256" : "true", line: { ch: SPLINTER, ...(paint.colorless ? {} : { fg: paint.spark }) } };
    // Waiting for a plan or a connection, he does not act as if he were at work.
    const shown = look.waitsFor ? { ...life, still: true } : life;
    const frame = view(shown, now, style);
    if (frame.next !== null) look.wake(frame.next);
    if (this.greets) look.wake(HELLO - (now - life.began));
    this.drawn = this.compose(shown, frame, now, style);
    queueMicrotask(() => (this.drawn = undefined));
    return this.drawn;
  }

  private compose(life: Life, frame: Frame, now: number, { mode, depth }: Required<Style>): Picture {
    const { size } = this;
    const { doing } = life;
    const at = this.column(this.look.dock().width);
    const empty = { size, at, body: [], legs: [], away: undefined, marks: new Map<number, Cell>() };
    if (size === "perch") {
      const rows = frame.y + BOX.rows - 1 === life.room.line.y ? [...frame.rows.slice(0, -1), frame.rows.at(-1)!.map(lower)] : frame.rows;
      if (isResting(life)) return { ...empty, at: at - INSET, body: rows.slice(-1 - ROWS.perch, -1), legs: rows.at(-1)! };
      const { marks, things } = this.onLine(frame, life);
      return { ...empty, away: { ...frame, rows, things }, marks };
    }
    if (doing.is === "gone") return { ...empty, away: size === "home" ? { ...frame, things: this.onLine(frame, life).things } : undefined };
    if (size === "home" && (doing.is === "held" || doing.is === "flight" || (doing.is === "scene" && doing.name === "leave"))) return { ...empty, away: frame };
    const scene = doing.is === "scene" ? LARGE_SCENES[doing.name] : undefined;
    const shown = scene ? { state: scene, t: now - life.began, still: life.still } : showing(life, now);
    const bird = robin({ size, ...shown, facing: "left", mode, depth });
    if (bird.next !== null) this.look.wake(bird.next);
    return size === "tiny" ? { ...empty, legs: bird.rows[0]! } : { ...empty, body: bird.rows, legs: bird.feet.map(lower) };
  }

  /** What he does with the line itself: a splinter is missing, a shine runs along it, his legs hang over it. */
  private onLine(frame: Frame, { room }: Life): { marks: Map<number, Cell>; things: Thing[] } {
    const { line } = room;
    const marks = new Map<number, Cell>();
    const things: Thing[] = [];
    for (const thing of frame.things) {
      const { x, y, cell } = thing;
      if (y !== line.y || (cell.ch !== " " && cell.ch !== SPLINTER)) things.push({ ...thing, cell: y === line.y ? lower(cell) : cell });
      else marks.set(x - line.from, cell.ch === " " ? cell : { ...cell, ch: "▔" });
    }
    for (const [i, { ch, fg }] of frame.rows.at(-1)!.entries()) if (ch === "┬") marks.set(frame.x + i - line.from, { ch: "┃", ...(fg === undefined ? {} : { fg }) });
    return { marks, things };
  }

  /** What he stood on has scrolled away under him. */
  private keepGround(life: Life, now: number): Life {
    if (life.doing.is !== "job" || life.floor === life.room.line.y) return life;
    const stands = [3, 5].some((foot) => life.room.solid(life.spot.x + foot, life.floor + 1));
    return stands ? life : { ...life, visit: now };
  }

  /** He hops when the light passes under him. */
  private keepStep(life: Life): Life {
    if (life.shown !== "working" || life.shownAt === this.inStep) return life;
    const { width } = this.look.dock();
    const place = (this.column(width) + COLUMNS[this.size] / 2) / Math.max(1, width);
    this.inStep = life.shownAt - this.look.light.hopping(place, life.shownAt);
    return { ...life, shownAt: this.inStep };
  }

  // ---- where he is drawn

  /** Where his body rests on the screen, and that body. Empty while he is away. */
  resting(): { row: number; col: number; body: Cell[][] } {
    const { at, body } = this.picture();
    const { row, col } = this.look.dock();
    return { row: row - body.length, col: col + at, body };
  }

  /** Puts his body into the last of `rows`, at its place in a composer of this width. While he is away his rows stay free. */
  stand(rows: readonly string[], width: number): string[] {
    const { at, body } = this.picture();
    const all = [...Array<string>(Math.max(0, this.rows - rows.length)).fill(""), ...rows];
    return all.map((line, index) => {
      const cells = body[index - (all.length - body.length)];
      return cells && width >= at + cells.length ? line + " ".repeat(Math.max(0, at - visibleWidth(line))) + this.look.paint.cells(cells) : line;
    });
  }

  /** The row on the composer: his legs, or all of him in a small window. */
  line(paint: Paint, width: number, beside = ""): string {
    if (width < COLUMNS[this.size] + INDENT * 2) return beside;
    const { at, legs } = this.picture();
    return legs.length ? beside + " ".repeat(Math.max(0, at - visibleWidth(beside))) + paint.cells(legs) : beside;
  }

  get marks(): ReadonlyMap<number, Cell> {
    return this.picture().marks;
  }

  /** The finished screen with him in it, while he is not at his place. */
  over(screen: string[]): string[] {
    const { away } = this.picture();
    if (!away) return screen;
    const { paint } = this.look;
    const { columns } = this.look.window();
    const { y: line } = this.alive().room.line;
    const style: Style = { mode: paint.mode, depth: paint.colorless ? "none" : paint.coarse ? "256" : "true" };
    return screen.map((text, y) => {
      const his = (away.rows[y - away.y] ?? []).flatMap((cell, i) => (cell.ch === " " ? [] : [away.x + i]));
      const covered = [...his, ...away.things.filter((thing) => thing.y === y).map((thing) => thing.x)].filter((x) => x >= 0 && x < columns);
      if (!covered.length) return text;
      const from = Math.min(...covered);
      const to = Math.max(...covered) + 1;
      const under = readCells(text, from, to);
      const ground = under.map(asGround);
      const frame = { ...away, x: away.x - from, things: away.things.map((thing) => ({ ...thing, x: thing.x - from })) };
      const cells = dress(ground, y, frame, line, style).map((cell, i) => (cell === ground[i] ? under[i]! : cell));
      return over(text, paint.cells(cells), from, to - from, columns);
    });
  }
}

const zoneOf = (size: Size): number => (ROWS[size] ? COLUMNS[size] + INDENT + GAP : 0);
const lower = (cell: Cell): Cell => (cell.ch === "┬" ? { ch: "█", ...(cell.bg === undefined ? {} : { fg: cell.bg }) } : { ...cell, ch: DOWN[cell.ch] ?? cell.ch });
/** Shapes, such as the picture and the edges of a sheet, are ground to him. Only letters are solid. */
const asGround = (cell: Cell): Cell => (/[\u2580-\u259f]/.test(cell.ch) ? { ch: " ", ...(cell.bg === undefined ? {} : { bg: cell.bg }) } : cell);
