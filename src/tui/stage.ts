/**
 * The full-screen stage: RobinCLI as a place rather than a prompt. It takes the whole window. The input is a panel
 * near the bottom with a line of light along its top, the robin (bird.ts) lives on that line, the conversation runs
 * down from the top, and before the first message curtains of light hang behind it all (backdrop.ts). A message
 * that is sent flies up from the panel to its place, and the robin goes to sit on it rather than stand in front of
 * it. While a turn works the robin acts out what it is doing and the footer says it. The mouse works: the robin
 * watches the pointer and can be picked up and dropped, a click on a ▸ line opens it, and the wheel scrolls. Leaving
 * puts the conversation into the terminal's own history.
 *
 * It is the classic screen (app.ts) underneath: the same keys, menus, approvals, queue and prompts. Only where things
 * are drawn changes, onto a canvas of cells (cells.ts) that is written to the terminal as the cells that differ.
 * The classic screen stays for HEYROBIN_NO_MOTION, CI, HEYROBIN_CLASSIC, terminals without true colour and small
 * windows.
 */
import { emitKeypressEvents } from "node:readline";
import { PassThrough } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import type { Io } from "../io.ts";
import { clean } from "../io.ts";
import { colorDepth, pad, stripAnsi, truncate, width, wrap } from "./ansi.ts";
import { type AccountFacts, elapsed, type Key, Tui, type TuiOptions } from "./app.ts";
import { glow, GROUND, paintSky } from "./backdrop.ts";
import { type Activity, Bird, type Perch } from "./bird.ts";
import { BOLD, Canvas } from "./cells.ts";
import { wantsMotion } from "./hero.ts";
import type { BannerInfo } from "./logo.ts";

/** The stage's colours, as the design draws them. */
export const INK = 0xe3dfdc;
export const GRAY = 0x918d89;
export const PANEL = 0x1a1a1a;
const SOFT = 0xc3bebb;
const BRAND = 0xf3a172;
const GREEN = 0x94c79e;
const RED = 0xfd9b98;
const TRACK = 0x3a3836;
const FAINT = 0x5c5956;

/** What the footer says a turn is doing when nothing more exact was said. */
const DOING: Record<Activity, string> = { think: "Thinking", search: "Searching the web", fetch: "Reading a page", read: "Reading", write: "Editing", run: "Running a command", tool: "Using a tool", answer: "Writing" };

/** An allowance window by its name on the home screen and in the footer. */
const WINDOWS: Record<string, [string, string]> = { day: ["today", "today"], five_hour: ["5-hour", "5h"], week: ["week", "week"] };

function resets(iso: string | null, now: number): string {
  const minutes = iso ? Math.round((Date.parse(iso) - now) / 60_000) : Number.NaN;
  if (Number.isNaN(minutes)) return "";
  if (minutes <= 0) return "resets now";
  if (minutes < 60) return `resets in ${minutes}m`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `resets in ${hours}h` : `resets in ${Math.round(hours / 24)}d`;
}

/** The colour for how much of an allowance is left: plenty, getting low, nearly gone. */
const levelColor = (left: number): number => (left >= 0.4 ? GREEN : left >= 0.15 ? BRAND : RED);

/** One thing printed: its lines, and for a ▸ line what it opens into. */
interface Block {
  lines: string[];
  detail: string[] | null;
  open: boolean;
  /** The person's message: which of its lines is the top of the box, and the columns the box takes. */
  bubble?: { id: number; top: number; left: number; width: number };
}

interface Out {
  write(chunk: string): unknown;
  columns?: number;
  rows?: number;
  on?(event: string, listener: () => void): unknown;
  off?(event: string, listener: () => void): unknown;
}

const MOUSE_ON = "\u001b[?1000h\u001b[?1002h\u001b[?1003h\u001b[?1006h";
const MOUSE_OFF = "\u001b[?1006l\u001b[?1003l\u001b[?1002l\u001b[?1000l";

export class Stage extends Tui {
  private readonly out: Out;
  private readonly mouse: boolean;
  private readonly bird: Bird;
  private readonly born: number;
  private blocks: Block[] = [];
  /** Every row of the conversation as it stands, with the block each belongs to. */
  private flat: { text: string; block: number }[] | null = null;
  /** The person's latest message, the row of `flat` its box starts on, and how many messages there have been. */
  private lastBubble: Block | null = null;
  private bubbleRow = -1;
  private bubbles = 0;
  /** That message on its way up from the panel: when it left, and how long the flight is (set once its length is known). */
  private thrown: { block: Block; from: number; ms: number } | null = null;
  /** Rows scrolled back from the end. */
  private scroll = 0;
  /** The first row in view, on its way to where it should be: the view glides instead of jumping. */
  private shown = 0;
  private gliding = false;
  /** What the turn is doing; `until` keeps something that is over in an instant on show long enough to be seen, and `next` waits for that. */
  private doing: { kind: Activity; said: string; until: number } | null = null;
  private next: { kind: Activity; said: string } | null = null;
  /** Before the first message: the backdrop, the name, and no conversation. */
  private home = true;
  private sky = 1;
  /** The sky's own clock, and how fast it runs: the light plays when the home screen appears, then settles and holds still. */
  private skyClock = 0;
  private shimmer = 1;
  private homeSince: number;
  /** Mending: one row after another is written whole again, so a screen that lost something gets it back. */
  private mendRow = 0;
  private mendAt = 0;
  private wrote = 0;
  /** /clear: the conversation slides off the top, then the blocks it had are dropped. */
  private leaving: { count: number; from: number } | null = null;
  private name = "RobinCLI";
  private before: Canvas | null = null;
  private cursor = "";
  /** The block under each screen row, for clicks. */
  private hit: number[] = [];
  private birdShown = false;
  private keys: PassThrough | null = null;
  private readonly decoder = new StringDecoder("utf8");
  private carry = "";
  private ticker: ReturnType<typeof setInterval> | null = null;
  private beats = 0;
  private queued = false;
  private lastFrame = 0;
  private lastText = "";

  /**
   * Whether this terminal can show the stage: true colour (in 256 colours the light comes out in bands and the robin
   * in the wrong colours, so those terminals keep the classic screen), room enough, and nobody asked for the still
   * screen.
   */
  static fits(io: Io): boolean {
    const out = io.stderr as Out & { isTTY?: boolean; getColorDepth?: () => number };
    if (!wantsMotion(io.env) || io.env.HEYROBIN_CLASSIC) return false;
    return colorDepth(out, io.env) === 24 && (out.columns ?? 80) >= 60 && (out.rows ?? 24) >= 20;
  }

  constructor(io: Io, options: TuiOptions) {
    super(io, options);
    this.out = io.stderr as unknown as Out;
    this.mouse = !io.env.HEYROBIN_NO_MOUSE;
    this.born = io.now();
    this.homeSince = this.born;
    this.bird = new Bird(this.born);
    this.ctrlO = "open every step, or close them";
  }

  private size(): { cols: number; rows: number } {
    return { cols: Math.max(40, this.out.columns ?? 80), rows: Math.max(12, this.out.rows ?? 24) };
  }

  /**
   * The width the conversation's text has. In a wide window it stops short of where the robin stands, so the robin
   * never covers what is being read; in a narrow one the text keeps the width and passes behind it.
   */
  override columns(): number {
    const { cols } = this.size();
    return cols >= 101 ? cols - 29 : cols - 8;
  }

  /** The width of a row that runs from one edge of the input to the other: a change's rows, the person's message. */
  bleed(): number {
    return this.size().cols - 4;
  }

  override opening(info: BannerInfo): void {
    this.name = info.title;
  }

  private readonly onData = (chunk: Buffer | string): void => {
    let text = this.carry + (typeof chunk === "string" ? chunk : this.decoder.write(chunk));
    this.carry = "";
    // A mouse report cut in two by the read waits for its other half.
    const cut = /\u001b\[<[\d;]*$/.exec(text);
    if (cut) {
      this.carry = cut[0];
      text = text.slice(0, cut.index);
    }
    const rest = text.replace(/\u001b\[<(\d+);(\d+);(\d+)([Mm])/g, (_all, button: string, x: string, y: string, kind: string) => {
      this.pointer(Number(button), Number(x) - 1, Number(y) - 1, kind === "M");
      return "";
    });
    if (rest) this.keys?.write(rest);
  };

  private readonly onSize = (): void => {
    this.before = null;
    this.render();
  };

  /** Puts the terminal back if the process ends while the stage is up. */
  private readonly onLeave = (): void => {
    (this.io.stdin as NodeJS.ReadStream).setRawMode?.(false);
    this.out.write(`${this.mouse ? MOUSE_OFF : ""}\u001b[0 q\u001b[?2004l\u001b[?1049l\u001b[?25h\u001b[0m`);
  };

  override start(): void {
    if (this.started) return;
    this.started = true;
    const stdin = this.io.stdin as NodeJS.ReadStream;
    // Mouse reports are taken out of what the terminal sends before the rest is read as keys.
    const keys = new PassThrough();
    this.keys = keys;
    emitKeypressEvents(keys);
    keys.on("keypress", this.onKey);
    stdin.setRawMode?.(true);
    stdin.on("data", this.onData);
    stdin.resume();
    this.out.on?.("resize", this.onSize);
    // Its own screen, bracketed paste, the window's title kept aside, the mouse, and a bar for a cursor.
    this.out.write(`\u001b[?1049h\u001b[?2004h\u001b[22;0t${this.mouse ? MOUSE_ON : ""}\u001b[6 q`);
    process.once("exit", this.onLeave);
    this.ticker = setInterval(() => this.beat(), 16);
    this.render();
  }

  override stop(): void {
    if (!this.started) return;
    this.started = false;
    if (this.ticker) clearInterval(this.ticker);
    this.ticker = null;
    const stdin = this.io.stdin as NodeJS.ReadStream;
    stdin.off("data", this.onData);
    stdin.setRawMode?.(false);
    stdin.pause();
    this.keys?.off("keypress", this.onKey);
    this.keys?.destroy();
    this.keys = null;
    this.out.off?.("resize", this.onSize);
    this.out.write(`${this.mouse ? MOUSE_OFF : ""}\u001b[0 q\u001b[?2004l\u001b[?1049l${this.title ? "\u001b[23;0t" : ""}\u001b[?25h\u001b[0m`);
    this.title = "";
    this.before = null;
    // What was said stays in the terminal's own history, every folded step spelled out.
    const said = this.home ? [] : this.blocks.flatMap((block) => block.detail ?? block.lines);
    if (said.length) this.out.write(`${said.map((line) => `${line.startsWith("\t") ? `  ${line.slice(1)}` : `   ${line}`}\u001b[0m`).join("\n")}\n\n`);
    process.off("exit", this.onLeave);
  }

  /** Prints finished lines into the conversation. With `detail` the lines are a ▸ line that opens into it. */
  override print(lines: string[], detail?: string[], open = false): void {
    if (!lines.length) return;
    this.endsBlank = !stripAnsi(lines[lines.length - 1]!).trim();
    this.blocks.push({ lines, detail: detail ?? null, open });
    if (this.blocks.length > 6000) {
      this.blocks.splice(0, 1000);
      if (this.leaving) this.leaving.count = Math.max(0, this.leaving.count - 1000);
    }
    // Scrolled back, the view holds where it is while more arrives below.
    if (this.scroll) this.scroll += (open && detail ? detail : lines).length;
    this.flat = null;
    this.draw();
  }

  override clear(): void {
    if (this.home || !this.blocks.length) return;
    this.leaving = { count: this.blocks.length, from: this.io.now() };
    this.lastBubble = null;
    this.thrown = null;
    this.flat = null;
    this.endsBlank = true;
    this.draw();
  }

  /** The first message ends the home screen; what was noted on it gives way to the conversation. */
  private leaveHome(): void {
    this.scroll = 0;
    if (!this.home) return;
    this.home = false;
    this.blocks = [];
    this.flat = null;
    this.lastBubble = null;
    this.thrown = null;
    this.shown = 0;
    this.endsBlank = true;
  }

  /**
   * The block just printed is the person's message, its box starting at column `left` and `width` columns wide. It
   * flies up to its place, and the robin can sit on it.
   */
  bubble(left: number, width: number): void {
    const block = this.blocks[this.blocks.length - 1];
    const top = block ? block.lines.findIndex((line) => line.includes("▗")) : -1;
    if (!block || top < 0) return;
    this.bubbles += 1;
    block.bubble = { id: this.bubbles, top, left, width };
    this.lastBubble = block;
    this.thrown = { block, from: this.io.now(), ms: 0 };
    this.flat = null;
    this.draw();
  }

  /**
   * What the turn is doing now, for the robin to act out and the footer to say (`said`, or the usual words for
   * it). `hold` keeps something that was over in an instant, a file read, on show for that many milliseconds;
   * what comes meanwhile without a hold of its own waits for it.
   */
  act(kind: Activity, said = "", hold = 0): void {
    if (!this.running) return;
    const now = this.io.now();
    const words = truncate(clean(said).replace(/\s+/g, " "), 44);
    if (this.doing && now < this.doing.until && hold === 0) {
      this.next = { kind, said: words };
      return;
    }
    this.doing = { kind, said: words, until: now + hold };
    this.next = null;
    this.draw();
  }

  override read(): Promise<string | null> {
    return super.read().then((text) => {
      if (text !== null) this.leaveHome();
      return text;
    });
  }

  override busy(interrupt: (() => void) | null): void {
    if (interrupt) this.leaveHome();
    this.doing = interrupt ? { kind: "think", said: "", until: 0 } : null;
    this.next = null;
    super.busy(interrupt);
  }

  /** A turn ended: the robin celebrates, or sulks. */
  cheer(ok: boolean): void {
    this.bird.finish(ok, this.io.now(), 0);
  }

  /** A step of a turn ended: a small nod from the robin, or a frown. */
  nod(ok: boolean): void {
    this.bird.react(ok, this.io.now());
  }

  protected override key(str: string | undefined, key: Key): void {
    if (key.name === "pageup" || key.name === "pagedown") {
      const page = Math.max(1, this.size().rows - 10);
      this.scroll = Math.max(0, this.scroll + (key.name === "pageup" ? page : -page));
      this.draw();
      return;
    }
    super.key(str, key);
  }

  /** Ctrl-O: every ▸ line opens, or they all close again. */
  protected override openPager(): void {
    const folds = this.blocks.filter((block) => block.detail);
    const open = folds.some((block) => !block.open);
    for (const block of folds) block.open = open;
    this.flat = null;
    this.draw();
  }

  /** Ctrl-L: the whole screen is written again. */
  protected override wipe(): void {
    this.before = null;
    this.draw();
  }

  /** A mouse report: the button bits, the cell, and whether it is a press or a move (not a release). */
  private pointer(button: number, col: number, row: number, down: boolean): void {
    const now = this.io.now();
    const x = col * 2 + 1;
    const y = row * 2 + 1;
    if (button & 64) {
      this.scroll = Math.max(0, this.scroll + (button & 1 ? -3 : 3));
    } else if (button & 32) {
      this.bird.point(x, y, now);
    } else if (!down) {
      this.bird.release(now);
    } else if ((button & 3) === 0) {
      if (this.birdShown && this.bird.press(x, y, now)) return this.draw();
      const block = this.blocks[this.hit[row] ?? -1];
      if (block?.detail) {
        block.open = !block.open;
        this.flat = null;
      }
    }
    this.draw();
  }

  /** Asks for a frame; any number of asks before it is drawn make one. */
  override draw(): void {
    if (!this.started || this.queued) return;
    this.queued = true;
    setImmediate(() => this.render());
  }

  /**
   * The clock, sixty beats a second. Every beat is drawn while something travels (the robin in the air, a message
   * flying up, the view gliding); every other beat while something only changes; and now and then while the robin
   * just breathes.
   */
  private beat(): void {
    this.beats += 1;
    const now = this.io.now();
    const fast = this.bird.flying() || this.gliding || this.thrown !== null || this.leaving !== null;
    const quick = fast || this.bird.lively(now) || this.running !== null || (this.sky > 0 && this.sky < 1);
    const every = fast ? 1 : quick ? 2 : this.home && this.shimmer > 0 ? 4 : this.bird.asleep(now) ? 24 : 8;
    if (this.beats % every === 0) this.render();
  }

  private rowsOf(): { text: string; block: number }[] {
    if (this.flat) return this.flat;
    const flat: { text: string; block: number }[] = [];
    this.bubbleRow = -1;
    this.blocks.forEach((block, index) => {
      if (block === this.lastBubble && block.bubble) this.bubbleRow = flat.length + block.bubble.top;
      for (const text of block.open && block.detail ? block.detail : block.lines) flat.push({ text, block: index });
    });
    this.flat = flat;
    return flat;
  }

  /** What stands in the input panel, top to bottom, and where the caret is in it. */
  private panelRows(inner: number): { rows: string[]; caret: { row: number; col: number } | null; indent: number } {
    const p = this.paint;
    const mode = this.mode;
    if (mode.kind === "choose") {
      const live: string[] = [];
      this.dialog(live, mode, inner + 4);
      return { rows: live.slice(1), caret: null, indent: 4 };
    }
    const rows: string[] = [];
    if (mode.kind === "question") rows.push(...wrap(p.bold(mode.label), inner));
    else {
      const menu = this.menu();
      if (menu) {
        const shown = 8;
        const index = Math.min(this.menuIndex, menu.items.length - 1);
        const start = Math.max(0, Math.min(index - shown + 1, menu.items.length - shown));
        const labelWidth = Math.min(24, Math.max(...menu.items.map((item) => width(item.label))) + 2);
        menu.items.slice(start, start + shown).forEach((item, offset) => {
          const text = truncate(`${pad(item.label, labelWidth)}${item.hint}`, inner - 2);
          rows.push(start + offset === index ? p.rgb([243, 161, 114], `❯ ${text}`) : p.dim(`  ${text}`));
        });
        rows.push("");
      } else if (this.shortcuts) {
        rows.push(...this.shortcutRows(inner + 3).slice(1).map((line) => line.slice(2)), p.dim("click ▸ to open a step · wheel or page up/down scrolls · shift-drag selects text · the robin can be picked up"), "");
      }
    }
    const editor = mode.kind === "question" ? mode.editor : this.editor;
    const layout = editor.layout(inner - 1);
    const top = rows.length;
    if (!editor.text) rows.push(mode.kind === "input" && !this.running ? p.dim("Ask anything") : "");
    else rows.push(...layout.rows);
    return { rows, caret: { row: top + layout.row, col: layout.col }, indent: 5 };
  }

  /** The account under the name on the home screen: the plan and who, then a meter for each allowance window. */
  private accountRows(account: AccountFacts, now: number, room: number, grown: number): string[] {
    const p = this.paint;
    const ink = (color: number, text: string) => p.rgb([(color >> 16) & 255, (color >> 8) & 255, color & 255], text);
    const dot = ink(FAINT, " · ");
    const first = [ink(SOFT, clean(account.plan)), account.who ? ink(GRAY, clean(account.who)) : "", account.credit ? `${ink(GRAY, "credit ")}${ink(SOFT, clean(account.credit))}` : ""].filter(Boolean).join(dot);
    const rows = [truncate(first, room)];
    const names = account.windows.map((window) => WINDOWS[window.kind]?.[0] ?? window.kind);
    const whens = account.windows.map((window) => resets(window.resetsAt, now));
    const name = Math.max(0, ...names.map((text) => width(text)));
    const when = Math.max(0, ...whens.map((text) => width(text)));
    // One meter width for every row: what the rows have to spare, giving up the reset times before it gets too short to read.
    const spare = room - name - 2 - 2 - 9;
    const timed = when > 0 && spare - 3 - when >= 8;
    const cells = Math.max(6, Math.min(16, timed ? spare - 3 - when : spare));
    account.windows.forEach((window, index) => {
      const left = Math.max(0, Math.min(1, 1 - window.used));
      const full = Math.round(left * grown * cells);
      const meter = `${ink(levelColor(left), "━".repeat(full))}${ink(TRACK, "━".repeat(cells - full))}`;
      const tail = `${String(Math.round(left * 100)).padStart(3)}% left`;
      rows.push(truncate(`${ink(GRAY, pad(names[index]!, name))}  ${meter}  ${ink(left < 0.15 ? RED : SOFT, tail)}${timed && whens[index] ? `${dot}${ink(GRAY, whens[index]!)}` : ""}`, room));
    });
    return rows;
  }

  /**
   * The right of the footer at rest: the plan, how much of the tightest allowance is left, the credit, the folder.
   * What does not fit is left out, the folder's neighbours first: the allowance goes last.
   */
  private footerRight(account: AccountFacts | null, where: string, room: number): { text: string; fg: number }[] {
    const parts: { text: string; fg: number; keep: number }[] = [];
    if (account) {
      if (account.plan) parts.push({ text: clean(account.plan).replace(/ plan$/, ""), fg: SOFT, keep: 3 });
      const tight = [...account.windows].sort((a, b) => b.used - a.used)[0];
      if (tight) {
        const left = Math.max(0, Math.min(1, 1 - tight.used));
        parts.push({ text: `${WINDOWS[tight.kind]?.[1] ?? tight.kind} ${Math.round(left * 100)}% left`, fg: left >= 0.4 ? GRAY : levelColor(left), keep: 4 });
      }
      if (account.credit) parts.push({ text: clean(account.credit), fg: GRAY, keep: 1 });
    }
    if (where) parts.push({ text: where, fg: GRAY, keep: 2 });
    const wide = () => parts.reduce((sum, part) => sum + width(part.text), 0) + Math.max(0, parts.length - 1) * 3;
    while (parts.length > 1 && wide() > room) parts.splice(parts.indexOf(parts.reduce((least, part) => (part.keep < least.keep ? part : least))), 1);
    if (parts.length === 1 && wide() > room) parts[0]!.text = truncate(parts[0]!.text, Math.max(0, room));
    return parts;
  }

  /** Draws a frame and writes what changed. */
  private render(): void {
    this.queued = false;
    if (!this.started) return;
    const now = this.io.now();
    const passed = Math.min(250, Math.max(0, now - this.lastFrame));
    this.lastFrame = now;
    this.setTitle();
    const p = this.paint;
    const { cols, rows } = this.size();
    const canvas = new Canvas(cols, rows, INK, GROUND);
    const mode = this.mode;
    const working = this.running !== null;
    const account = this.options.account?.() ?? null;

    // The panel: as tall as what is in it, growing upward from its place above the footer.
    const inner = cols - 10;
    const inPanel = this.panelRows(inner);
    const room = Math.max(1, rows - 8);
    const drop = Math.max(0, inPanel.rows.length - room);
    const content = inPanel.rows.slice(drop);
    const caret = inPanel.caret && inPanel.caret.row >= drop ? { row: inPanel.caret.row - drop, col: inPanel.caret.col } : null;
    const panelTop = rows - 5 - content.length;
    const panelEnd = panelTop + content.length + 1;
    /** Where the robin's resting pose starts when it stands on the panel, and the line it stands on there. */
    const homeX = (cols - 5) * 2 - 38;
    const ground = panelTop * 2;

    // The backdrop, on the home screen and fading as it is left.
    const leaving = this.leaving;
    const wantSky = this.home && !leaving ? 1 : 0;
    if (wantSky > this.sky) this.sky = Math.min(1, this.sky + passed / 500);
    else if (wantSky < this.sky) this.sky = Math.max(0, this.sky - passed / 260);
    // The light plays for a few seconds, slows, and holds still; once still it is painted exactly, one last time.
    const age = now - this.homeSince;
    const lively = age < 4000 ? 1 : Math.exp(-(age - 4000) / 1000);
    const settled = this.shimmer > 0 && lively < 0.04;
    this.shimmer = lively < 0.04 ? 0 : lively;
    this.skyClock += (passed / 1000) * this.shimmer;
    const held = this.before && this.before.cols === cols && this.before.rows === rows && this.shimmer > 0 && this.sky === 1 && !settled ? this.before.sky : null;
    paintSky(canvas, Math.floor(this.skyClock * 15) / 15, this.sky, panelTop, held);

    // The conversation, from the top; once it is taller than the room it has, its end stays in view.
    const flat = this.rowsOf();
    const extras: string[] = [...this.partial];
    if (this.pendingTool) {
      const last = extras.length ? extras[extras.length - 1]! : flat.length ? flat[flat.length - 1]!.text : "";
      if (stripAnsi(last).trim()) extras.push("");
      extras.push(this.pendingTool);
    }
    for (const queued of this.queue) extras.push(p.dim(`  ⎿ queued: ${truncate(clean(queued).replace(/\s+/g, " "), this.columns() - 16)}`));
    this.hit = [];
    const put = (row: number, text: string) => {
      if (row < 0) return;
      if (text.startsWith("\t")) canvas.text(row, 2, text.slice(1), { end: cols - 2 });
      else canvas.text(row, 3, text, { end: cols - 2 });
    };
    // On the home screen the name stands over the account's rows, all of it just above the panel.
    const facts = (this.home || this.sky > 0.5) && account && mode.kind !== "choose" ? this.accountRows(account, now, Math.max(20, cols - 31), 1 - (1 - Math.min(1, age / 700)) ** 3).slice(0, Math.max(0, panelTop - 4)) : [];
    const nameRow = panelTop - 2 - facts.length;
    /** The robin's place: the panel, unless the latest message has room on top of it. */
    let perch: Perch = { id: 0, x: homeX, y: ground, left: 0, right: cols * 2 };
    this.bird.avoid = null;
    if (this.home && !leaving) {
      // Notes from before the first message sit above the name, out of the light.
      const notes = flat.map((row) => row.text).filter((text) => stripAnsi(text).trim());
      const most = Math.max(0, Math.min(6, nameRow - 7));
      const shown = notes.slice(Math.max(0, notes.length - most));
      shown.forEach((text, index) => put(nameRow - 1 - shown.length + index, text));
      this.scroll = 0;
      this.shown = 0;
      this.gliding = false;
      this.thrown = null;
    } else {
      const region = Math.max(1, panelTop - 1);
      const all = flat.length + extras.length;
      const most = Math.max(0, all - region);
      this.scroll = Math.min(this.scroll, most);
      // The view glides to where it belongs; from too far off, or on a screen being drawn afresh, it is simply there.
      const target = most - this.scroll;
      if (!this.before || Math.abs(target - this.shown) > region * 2) this.shown = target;
      // A step is never longer than two frames' worth, so the first one after a rest is a step and not the whole way.
      else this.shown += (target - this.shown) * (1 - Math.exp(-Math.min(passed, 34) / 55));
      if (Math.abs(target - this.shown) < 0.5) this.shown = target;
      const first = Math.round(this.shown);
      this.gliding = first !== target;
      let lift = 0;
      if (leaving) {
        const t = Math.min(1, (now - leaving.from) / 420);
        lift = Math.round(t * t * (region + 1));
        if (t >= 1) {
          this.blocks.splice(0, leaving.count);
          this.flat = null;
          this.leaving = null;
          this.home = true;
          this.homeSince = now;
          this.scroll = 0;
        }
      }
      // A message just sent flies up from the panel: it and what follows it start that far down, and close in.
      const bubble = this.lastBubble?.bubble;
      const height = this.lastBubble && bubble ? this.lastBubble.lines.length - bubble.top : 0;
      let fly = 0;
      let flyFrom = Number.POSITIVE_INFINITY;
      const thrown = this.thrown;
      if (thrown && bubble && this.bubbleRow >= 0) {
        const far = Math.max(0, region - (this.bubbleRow - target));
        if (!thrown.ms) thrown.ms = 150 + far * 9;
        const t = (now - thrown.from) / thrown.ms;
        if (t >= 1) this.thrown = null;
        else {
          fly = Math.round((1 - t) ** 3 * far);
          flyFrom = this.bubbleRow - bubble.top;
        }
      } else this.thrown = null;
      let below = 0;
      for (let index = first; index < all; index += 1) {
        const r = index - first + (index >= flyFrom ? fly : 0) - lift;
        if (r >= region) break;
        below = r;
        if (r < 0) continue;
        const row = index < flat.length ? flat[index]! : { text: extras[index - flat.length]!, block: -1 };
        put(r, row.text);
        this.hit[r] = row.block;
      }
      if (working) this.bird.look(below * 2 > this.bird.eyeLine(), now);
      // The robin sits on the message when the whole box is in view with room over it for a robin.
      if (bubble && this.bubbleRow >= 0 && !leaving) {
        const rest = this.bubbleRow - target;
        const from = bubble.left * 2;
        const to = (bubble.left + bubble.width) * 2;
        // The top of the box is what it sits on: the box may run on behind the panel, as long as two rows of it show.
        const drawn = this.bubbleRow - first + (this.bubbleRow >= flyFrom ? fly : 0);
        if (drawn + height > 0 && drawn < region) this.bird.avoid = { left: from, top: drawn * 2, right: to, bottom: (drawn + height) * 2 };
        if (rest >= 10 && rest + Math.min(height, 2) <= region) {
          // Both feet on the box, as near to where it stands on the panel as that allows, and all of it in the window.
          const x = Math.min(cols * 2 - 38, Math.max(from - 10, Math.min(to - 21, homeX)));
          perch = { id: bubble.id, x, y: Math.min(ground - 5, drawn * 2 + 1), left: from - 6, right: to + 6 };
        } else if (rest < region && rest + height > panelTop - 11 && to > homeX - 2 && from - 38 >= 6) {
          // No room on top of it, and the robin's place on the panel is in front of it: it stands clear, to the left.
          perch = { id: -bubble.id, x: from - 38, y: ground, left: 0, right: cols * 2 };
        }
      }
    }

    // The name, on the home screen, and the account under it.
    if (this.sky > 0.5 && mode.kind !== "choose" && nameRow >= 1) {
      canvas.text(nameRow, 5, this.name, { at: BOLD });
      facts.forEach((text, index) => canvas.text(nameRow + 1 + index, 5, text, { end: cols - 26 }));
    }

    // The panel, its corners cut by a pixel, the line of light along its top.
    for (let row = panelTop; row <= panelEnd; row += 1) canvas.fill(row, 2, cols - 4, PANEL);
    canvas.put(panelTop, 2, "▘", GROUND, PANEL);
    canvas.put(panelTop, cols - 3, "▝", GROUND, PANEL);
    canvas.put(panelEnd, 2, "▖", GROUND, PANEL);
    canvas.put(panelEnd, cols - 3, "▗", GROUND, PANEL);
    // The spot on the line moves ten times a second: smooth enough for a soft light, and a third of the writing.
    const turn = this.running ? Math.floor((now - this.running.started) / 100) / 10 : -1;
    for (let col = 3; col < cols - 3; col += 1) canvas.put(panelTop, col, "▔", glow(col - 3, cols - 6, turn), PANEL);
    content.forEach((text, index) => canvas.text(panelTop + 1 + index, inPanel.indent, text, { end: cols - 5 }));

    // What the turn is doing: something held on show gives way, once its time is up, to what came after it.
    if (!working) this.doing = null;
    else if (this.doing && this.next && now >= this.doing.until) {
      this.doing = { ...this.next, until: now };
      this.next = null;
    }
    const doing = this.doing;

    // The footer: what it is set to on the left, or what the turn is doing; the account and the folder, or how to
    // stop, on the right.
    const footer = rows - 2;
    const running = this.running;
    const notice = this.notice && this.notice.until > now ? this.notice.text : null;
    const left = notice ?? (mode.kind === "question" ? "enter to send · esc to skip" : mode.kind !== "input" || running ? "" : this.editor.text.startsWith("!") ? "! runs the command here" : this.shortcuts ? "esc to close" : clean(this.options.status()));
    const right = running ? [{ text: "esc to stop", fg: SOFT }] : this.scroll ? [{ text: `↓ ${this.scroll} more`, fg: BRAND }] : this.footerRight(account, clean(this.options.where?.() ?? ""), cols - 10 - width(left) - 3);
    const rightAt = cols - 5 - (right.reduce((sum, part) => sum + width(part.text), 0) + Math.max(0, right.length - 1) * 3);
    if (running && mode.kind === "input" && !notice) {
      const said = running.label ? `${running.label[0]!.toUpperCase()}${running.label.slice(1)}` : doing ? doing.said || DOING[doing.kind] : running.verb;
      const tokens = running.tokens >= 1000 ? `${(running.tokens / 1000).toFixed(1)}k` : String(Math.round(running.tokens));
      const after = canvas.text(footer, 5, `${said}…`, { end: rightAt - 2 });
      canvas.text(footer, after + 2, `${elapsed(now - running.started)}${running.tokens ? ` · ↓ ${tokens} tokens` : ""}`, { fg: GRAY, end: rightAt - 2 });
    } else if (left) canvas.text(footer, 5, left, { ...(mode.kind === "question" && !notice ? { fg: GRAY } : {}), end: rightAt - 2 });
    if (rightAt > 5) {
      let at = rightAt;
      right.forEach((part, index) => {
        if (index) at = canvas.text(footer, at, " · ", { fg: FAINT });
        at = canvas.text(footer, at, part.text, { fg: part.fg });
      });
    }

    // The robin, on its perch, with whatever it has about it.
    const text = (mode.kind === "question" ? mode.editor : this.editor).text;
    if (text !== this.lastText) {
      this.lastText = text;
      if (text) this.bird.typed(now);
    }
    this.birdShown = panelTop >= 11 && cols >= 56;
    this.bird.place(this.birdShown ? perch : { id: 0, x: homeX, y: ground, left: 0, right: cols * 2 }, ground);
    this.bird.setMood(mode.kind === "choose" ? "asking" : working ? "working" : text ? "typing" : "idle", now);
    if (doing) this.bird.setActivity(doing.kind, now);
    this.bird.tick(now);
    if (this.birdShown) {
      for (const extra of this.bird.extras(now)) canvas.stamp(extra.sprite, extra.x, extra.y);
      const view = this.bird.view();
      canvas.stamp(view.sprite, view.x, view.y);
    }

    canvas.compose();
    // Mending: a terminal, or something between it and us, can lose what was written once and never again (a
    // redraw of its own, another program's output, a host that keeps only the latest stretch of what it was
    // sent). So one row at a time is written whole: a row every half second at rest, and sooner while a lot is
    // being written, so that the whole screen has gone out again within any hundred kilobytes or so.
    let again = -1;
    if (this.before && (this.wrote >= 3000 || now - this.mendAt >= (this.bird.asleep(now) ? 2000 : 500))) {
      again = this.mendRow % rows;
      this.mendRow = again + 1;
      this.mendAt = now;
      this.wrote = 0;
    }
    const body = canvas.diff(this.before, p.depth, again);
    this.wrote += body.length;
    this.before = canvas;
    const cursor = caret ? `\u001b[${panelTop + 2 + caret.row};${inPanel.indent + 1 + caret.col}H\u001b[?25h` : "\u001b[?25l";
    if (!body && cursor === this.cursor) return;
    this.cursor = cursor;
    this.out.write(`\u001b[?2026h\u001b[?25l${body}${cursor}\u001b[?2026l`);
  }
}
