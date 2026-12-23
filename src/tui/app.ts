/**
 * The interactive screen: everything finished scrolls up as ordinary terminal output, and the bottom is a live area
 * with the spinner, the input box between two rules, a status line, and the menus (slash commands, @files, and the
 * approval dialogs). Keys come raw from the terminal; Esc or Ctrl-C stops a running turn, Ctrl-C twice leaves.
 * Messages typed while a turn runs wait in a queue and go when it ends. `?` on an empty line shows the shortcuts, and
 * Ctrl-O opens the whole transcript, every step spelled out, on a screen of its own. It moves (glow.ts, hero.ts): the
 * opening banner stays live and flowing until the first message, the spinner is the robin's song with running tips
 * under it, and the empty input types its examples out. HEYROBIN_NO_MOTION=1 (or CI) keeps it all still.
 */
import { emitKeypressEvents } from "node:readline";
import { clean, type Io } from "../io.ts";
import type { Choice, ChooseOptions, Prompter } from "../prompts.ts";
import { colorDepth, pad, painter, type Paint, truncate, width, wrap } from "./ansi.ts";
import { Editor } from "./editor.ts";
import { dusk, faded, SONG_WIDTH, song, sweep, ticker, typed } from "./glow.ts";
import { Hero, wantsMotion } from "./hero.ts";
import type { BannerInfo } from "./logo.ts";
import { Screen } from "./screen.ts";

export interface Command {
  name: string;
  hint: string;
}

export interface Key {
  name?: string;
  sequence?: string;
  ctrl?: boolean;
  meta?: boolean;
  shift?: boolean;
}

export type Mode =
  | { kind: "input" }
  | { kind: "choose"; title: string; detail: string[]; facts: string[]; warning: string; choices: Choice[]; index: number; resolve: (key: string | null) => void }
  | { kind: "question"; label: string; editor: Editor; resolve: (text: string | null) => void };

/** What the spinner says while a turn runs, and what the line after the answer says once it is done: a robin at work. */
const VERBS: readonly (readonly [string, string])[] = [
  ["Scouting", "Scouted"],
  ["Taking flight", "Took flight"],
  ["Circling", "Circled"],
  ["Gliding", "Glided"],
  ["Foraging", "Foraged"],
  ["Building the nest", "Built the nest"],
  ["Preening", "Preened"],
  ["Soaring", "Soared"],
  ["Swooping in", "Swooped in"],
  ["Tuning the song", "Tuned the song"],
  ["Thinking", "Thought"],
  ["Piecing it together", "Pieced it together"],
  ["Working it out", "Worked it out"],
  ["Weighing it up", "Weighed it up"],
];
/** How often the screen redraws while something moves, and while only the clock does. */
const MOTION_MS = 50;
const STILL_MS = 120;
/** One under the spinner each turn: things the CLI does that are easy to miss. */
export const TIPS: readonly string[] = [
  "Shift-Tab switches edits between ask, auto and plan",
  "@path adds a file to your message; @path#L10-20 adds just those lines",
  "!command runs it yourself, and its output goes with your next message",
  "Type while HeyRobin works: your message waits and goes when this turn ends",
  "/undo takes back the last turn, its file changes included",
  "/diff shows everything HeyRobin changed in this session",
  "/compact summarizes the older turns when a conversation runs long",
  "Ctrl-O opens the whole transcript, every step spelled out",
  "/resume picks up a saved conversation where it stopped",
  "/model switches models; auto picks one for each turn",
  'heyrobin -p "…" answers once, for scripts and pipes',
  "heyrobin verify checks the Private enclaves on this machine",
];
/** The empty input's hint, a different one at each prompt. */
const EXAMPLES: readonly string[] = [
  "explain how this project fits together",
  "find the bug behind the failing test",
  "add a --version flag",
  "review what changed today",
  "write tests for the last change",
  "summarize a page: paste its link",
];

/** Seconds as "12s", or "1m 05s" from a minute on. */
export function elapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
}

/** The account as the full-screen stage shows it: the plan, who it is, the credit as money, and how much of each allowance window is used (0 to 1). */
export interface AccountFacts {
  plan: string;
  who: string;
  credit: string;
  windows: { kind: string; used: number; resetsAt: string | null }[];
  /** Why the account can take no more just now: the plan's allowance is used up, or its credit is. */
  spent?: "limit" | "credit" | null;
}

export interface TuiOptions {
  commands: () => Command[];
  /** The right side of the status line: model, effort, mode, plan. */
  status: () => string;
  /** Names under a folder of the project for @ completion, folders ending in a slash. */
  files?: (partial: string) => Promise<string[]>;
  /** Shift-Tab: the next edit mode (ask, auto, plan), with a short note of what it does; null when there is no project. */
  cycleMode?: () => Promise<string | null>;
  /** What the terminal's window title names after "HeyRobin": the conversation, or the folder. */
  title?: () => string;
  /** The folder the session works in, short, for the full-screen stage's footer. */
  where?: () => string;
  /** The account, for the full-screen stage's home screen and footer; null when nothing is known of it. */
  account?: () => AccountFacts | null;
}

export class Tui {
  readonly paint: Paint;
  readonly screen: Screen;
  readonly prompter: Prompter;
  protected readonly io: Io;
  protected readonly options: TuiOptions;
  protected readonly editor = new Editor();
  protected mode: Mode = { kind: "input" };
  private waiting: ((text: string | null) => void) | null = null;
  protected readonly queue: string[] = [];
  protected running: { started: number; verb: string; past: string; tip: number; label: string | null; interrupt: () => void; tokens: number } | null = null;
  /** Whether the screen moves (HEYROBIN_NO_MOTION and CI keep it still). */
  private readonly motion: boolean;
  /** The opening banner while it is live at the top, with what was printed under it meanwhile. */
  private hero: { view: Hero; opened: number; held: string[] } | null = null;
  /** When the empty input began waiting, for its typed-out hint. */
  private idleSince = 0;
  /** Every line printed, with the steps the screen folds spelled out, for the Ctrl-O transcript. */
  private readonly log: string[] = [];
  /** The transcript screen while it is open: the first row shown (Infinity: the end), and lines printed meanwhile. */
  private pager: { top: number; held: string[]; dirty: boolean } | null = null;
  protected shortcuts = false;
  /** What Ctrl-O does, for the shortcuts panel. */
  protected ctrlO = "the whole transcript";
  private example = 0;
  protected title = "";
  protected partial: string[] = [];
  protected pendingTool: string | null = null;
  protected notice: { text: string; until: number } | null = null;
  private lastCtrlC = 0;
  protected menuIndex = 0;
  private menuClosedFor: string | null = null;
  private fileItems: { query: string; items: string[] } = { query: "", items: [] };
  private timer: ReturnType<typeof setInterval> | null = null;
  private timerEvery = 0;
  private pasting = false;
  protected started = false;
  protected readonly onKey = (str: string | undefined, key: Key | undefined) => this.key(str, key ?? {});
  private readonly onResize = () => {
    if (this.pager) this.pager.dirty = true;
    this.draw();
  };
  /** Puts the terminal back if the process ends while the screen is up. */
  private readonly onExit = () => {
    (this.io.stdin as NodeJS.ReadStream).setRawMode?.(false);
    this.io.stderr.write("\u001b[?2004l\u001b[?25h\u001b[0m");
  };

  constructor(io: Io, options: TuiOptions) {
    this.io = io;
    this.options = options;
    this.paint = painter(colorDepth(io.stderr as { isTTY?: boolean; getColorDepth?: () => number }, io.env));
    this.screen = new Screen(io.stderr as unknown as { write(chunk: string): unknown; columns?: number; rows?: number });
    this.motion = wantsMotion(io.env);
    this.prompter = {
      question: (text) => this.question(text),
      choose: (question, choices, chooseOptions) => this.choose(question, choices, chooseOptions),
      close: () => undefined,
      rich: true,
    };
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    const stdin = this.io.stdin as NodeJS.ReadStream;
    emitKeypressEvents(stdin);
    stdin.setRawMode?.(true);
    stdin.on("keypress", this.onKey);
    stdin.resume();
    (this.io.stderr as unknown as NodeJS.WriteStream).on?.("resize", this.onResize);
    // Bracketed paste on, and the window's own title kept aside to put back when the screen stops.
    this.io.stderr.write("\u001b[?2004h\u001b[22;0t");
    process.once("exit", this.onExit);
    this.draw();
  }

  stop(): void {
    if (!this.started) return;
    this.freezeHero();
    this.started = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    const stdin = this.io.stdin as NodeJS.ReadStream;
    stdin.off("keypress", this.onKey);
    stdin.setRawMode?.(false);
    stdin.pause();
    (this.io.stderr as unknown as NodeJS.WriteStream).off?.("resize", this.onResize);
    if (this.pager) this.closePager();
    this.screen.close();
    this.io.stderr.write(`\u001b[?2004l${this.title ? "\u001b[23;0t" : ""}`);
    this.title = "";
    process.off("exit", this.onExit);
  }

  columns(): number {
    return this.screen.columns();
  }

  /**
   * The opening banner. With motion, and room for it above the input, it stays live at the top of the screen and keeps
   * moving until the first message; otherwise it is printed at rest. Either way the transcript keeps it at rest.
   */
  opening(info: BannerInfo): void {
    const view = new Hero(this.paint, info, TIPS, Math.floor(Math.random() * TIPS.length));
    const still = view.still(this.columns());
    if (!this.motion || this.paint.depth === 0 || view.frame(0, this.columns()).length + 8 > this.screen.rows()) {
      this.print(still);
      return;
    }
    this.log.push(...still);
    this.endsBlank = false;
    this.hero = { view, opened: this.io.now(), held: [] };
  }

  /** The live banner goes into the scrollback at rest, with anything printed under it meanwhile. */
  private freezeHero(): void {
    const hero = this.hero;
    if (!hero) return;
    this.hero = null;
    const lines = [...hero.view.still(this.columns()), ...hero.held];
    this.endsBlank = !lines[lines.length - 1]!.replace(/\u001b\[[0-9;]*m/g, "").trim();
    this.screen.print(lines, true);
  }

  /** Whether the last line printed was blank. */
  endsBlank = true;

  /**
   * Prints finished lines above the live area. `detail`, when given, stands for them in the Ctrl-O transcript: the
   * steps a folded line stands for, or the time a message was sent.
   */
  print(lines: string[], detail?: string[]): void {
    if (!lines.length) return;
    this.log.push(...(detail ?? lines));
    if (this.log.length > 20_000) this.log.splice(0, this.log.length - 20_000);
    this.endsBlank = !lines[lines.length - 1]!.replace(/\u001b\[[0-9;]*m/g, "").trim();
    if (this.hero && !this.pager) {
      this.hero.held.push(...lines);
      this.draw();
      return;
    }
    if (this.pager) {
      this.pager.held.push(...lines);
      this.pager.dirty = true;
      this.draw();
      return;
    }
    this.screen.print(lines);
  }

  /** How the turn that is ending went, for the line under its answer: "Honed for 1m 05s". Null when none runs. */
  doneLine(): string | null {
    return this.running ? `${this.running.past} for ${elapsed(this.io.now() - this.running.started)}` : null;
  }

  /** The next message to send: one queued while a turn ran, or the next one typed. Null when the person leaves. */
  read(): Promise<string | null> {
    const queued = this.queue.shift();
    if (queued !== undefined) {
      this.draw();
      return Promise.resolve(queued);
    }
    return new Promise((resolve) => {
      this.idleSince = this.io.now();
      this.waiting = (text) => {
        this.freezeHero();
        resolve(text);
      };
      this.draw();
    });
  }

  /** A turn starts (with what stops it) or ends. */
  busy(interrupt: (() => void) | null): void {
    if (interrupt) {
      this.freezeHero();
      const [verb, past] = VERBS[Math.floor(Math.random() * VERBS.length)]!;
      const tip = Math.floor(Math.random() * TIPS.length);
      this.running = { started: this.io.now(), verb, past, tip, label: null, interrupt, tokens: 0 };
      this.example += 1;
    } else {
      this.running = null;
      this.partial = [];
      this.pendingTool = null;
      this.idleSince = this.io.now();
    }
    this.draw();
  }

  /** What the spinner says, such as "searching the web"; null goes back to the turn's verb. */
  status(label: string | null): void {
    if (this.running) this.running.label = label;
    this.draw();
  }

  /** About how many tokens the answer has streamed so far, for the spinner. */
  addTokens(count: number): void {
    if (this.running) this.running.tokens += count;
  }

  /** The answer's unfinished last line, shown live until it is complete. */
  setPartial(lines: string[]): void {
    this.partial = lines;
    this.draw();
  }

  /** A tool line while the tool runs; it is printed for good when the result comes. */
  setPendingTool(line: string | null): void {
    this.pendingTool = line;
    this.draw();
  }

  private question(text: string): Promise<string | null> {
    return new Promise((resolve) => {
      const label = text.replace(/\s*>\s*$/, "").trim();
      this.mode = { kind: "question", label, editor: new Editor(), resolve };
      this.draw();
    });
  }

  private choose(question: string, choices: Choice[], options: ChooseOptions = {}): Promise<string | null> {
    return new Promise((resolve) => {
      const title = (options.title ?? question).trim() || "Allow this?";
      this.mode = { kind: "choose", title, detail: options.detail ?? [], facts: options.facts ?? [], warning: options.warning ?? "", choices, index: 0, resolve };
      this.draw();
    });
  }

  private finish(mode: Mode, value: string | null): void {
    this.mode = { kind: "input" };
    if (mode.kind === "choose") mode.resolve(value);
    if (mode.kind === "question") mode.resolve(value);
    this.draw();
  }

  protected key(str: string | undefined, key: Key): void {
    if (this.pager) return this.pagerKey(str, key);
    if (key.name === "paste-start") {
      this.pasting = true;
      return;
    }
    if (key.name === "paste-end") {
      this.pasting = false;
      this.draw();
      return;
    }
    const mode = this.mode;
    if (mode.kind === "choose") return this.chooseKey(mode, str, key);
    const editor = mode.kind === "question" ? mode.editor : this.editor;
    if (this.pasting) {
      editor.insert(key.name === "return" || key.name === "enter" ? "\n" : str ?? "");
      return;
    }
    if (mode.kind === "question") {
      if (key.name === "return") return this.finish(mode, mode.editor.text);
      if (key.name === "escape") return this.finish(mode, "");
      if (key.ctrl && key.name === "c") return this.finish(mode, null);
      this.edit(editor, str, key);
      this.draw();
      return;
    }
    this.inputKey(str, key);
    this.draw();
  }

  private chooseKey(mode: Extract<Mode, { kind: "choose" }>, str: string | undefined, key: Key): void {
    const count = mode.choices.length;
    if (key.name === "up" || key.name === "k" || (key.shift && key.name === "tab")) mode.index = (mode.index + count - 1) % count;
    else if (key.name === "down" || key.name === "j" || key.name === "tab") mode.index = (mode.index + 1) % count;
    else if (key.name === "return" || key.name === "enter") return this.finish(mode, mode.choices[mode.index]!.key);
    else if (key.name === "escape" || (key.ctrl && key.name === "c")) return this.finish(mode, null);
    else if (str && /^[1-9]$/.test(str) && Number(str) <= count) return this.finish(mode, mode.choices[Number(str) - 1]!.key);
    else if (str) {
      const picked = mode.choices.find((choice) => choice.key === str.toLowerCase());
      if (picked) return this.finish(mode, picked.key);
    }
    this.draw();
  }

  private edit(editor: Editor, str: string | undefined, key: Key): void {
    const name = key.name;
    if (key.ctrl) {
      if (name === "a") editor.home();
      else if (name === "e") editor.end();
      else if (name === "b") editor.left();
      else if (name === "f") editor.right();
      else if (name === "u") editor.killLeft();
      else if (name === "k") editor.killRight();
      else if (name === "w" || name === "backspace") editor.killWord();
      else if (name === "left") editor.wordLeft();
      else if (name === "right") editor.wordRight();
      else if (name === "j") editor.insert("\n");
      return;
    }
    if (key.meta) {
      if (name === "b" || name === "left") editor.wordLeft();
      else if (name === "f" || name === "right") editor.wordRight();
      else if (name === "return") editor.insert("\n");
      else if (name === "backspace") editor.killWord();
      return;
    }
    if (name === "backspace") editor.backspace();
    else if (name === "delete") editor.del();
    else if (name === "left") editor.left();
    else if (name === "right") editor.right();
    else if (name === "home") editor.home();
    else if (name === "end") editor.end();
    else if (name === "enter") editor.insert("\n");
    else if (str && !/^[\u0000-\u001f\u007f]$/.test(str) && !(key.sequence ?? "").startsWith("\u001b")) editor.insert(str);
  }

  protected menu(): { kind: "slash" | "file"; items: { label: string; hint: string; value: string }[] } | null {
    if (this.mode.kind !== "input") return null;
    const text = this.editor.text;
    if (this.menuClosedFor === text) return null;
    if (/^\/[^\s]*$/.test(text)) {
      const typed = text.slice(1).toLowerCase();
      const items = this.options.commands().filter((command) => command.name.toLowerCase().startsWith(typed)).map((command) => ({ label: `/${command.name}`, hint: command.hint, value: `/${command.name}` }));
      return items.length ? { kind: "slash", items } : null;
    }
    const at = /(?:^|\s)@([^\s]*)$/.exec(text.slice(0, this.editor.cursor));
    if (at && this.options.files) {
      const query = at[1]!;
      if (this.fileItems.query !== query) {
        this.fileItems = { query, items: [] };
        void this.options.files(query).then((items) => {
          if (this.fileItems.query === query) {
            this.fileItems = { query, items };
            this.draw();
          }
        });
      }
      const items = this.fileItems.items.map((item) => ({ label: `@${item}`, hint: "", value: item }));
      return items.length ? { kind: "file", items } : null;
    }
    return null;
  }

  private complete(menu: NonNullable<ReturnType<Tui["menu"]>>, index: number): void {
    const item = menu.items[Math.min(index, menu.items.length - 1)]!;
    if (menu.kind === "slash") {
      this.editor.set(`${item.value} `);
      return;
    }
    const before = this.editor.text.slice(0, this.editor.cursor);
    const after = this.editor.text.slice(this.editor.cursor);
    const start = before.lastIndexOf("@") + 1;
    const next = before.slice(0, start) + item.value + (item.value.endsWith("/") ? "" : " ");
    this.editor.text = next + after;
    this.editor.cursor = next.length;
  }

  private inputKey(str: string | undefined, key: Key): void {
    const name = key.name;
    if (this.shortcuts) {
      this.shortcuts = false;
      if (name === "escape" || str === "?") return;
    } else if (str === "?" && !this.editor.text && !key.ctrl && !key.meta) {
      this.shortcuts = true;
      return;
    }
    if (key.ctrl && name === "o") return this.openPager();
    const menu = this.menu();
    const before = this.editor.text;
    if (key.ctrl && name === "c") {
      if (this.running) {
        this.running.interrupt();
        return;
      }
      if (this.editor.text) {
        this.editor.set("");
        return;
      }
      if (this.io.now() - this.lastCtrlC < 2_000) return this.leave();
      this.lastCtrlC = this.io.now();
      this.notice = { text: "Press Ctrl-C again to leave", until: this.io.now() + 2_000 };
      setTimeout(() => this.draw(), 2_100);
      return;
    }
    if (key.ctrl && name === "d") {
      if (!this.editor.text && !this.running) this.leave();
      else this.editor.del();
      return;
    }
    if (key.ctrl && name === "l") return this.wipe();
    if (name === "escape") {
      if (menu) this.menuClosedFor = this.editor.text;
      else if (this.running) this.running.interrupt();
      else if (this.editor.text) this.editor.set("");
      return;
    }
    if (menu && (name === "up" || name === "down")) {
      this.menuIndex = (this.menuIndex + (name === "up" ? menu.items.length - 1 : 1)) % menu.items.length;
      return;
    }
    if (key.shift && name === "tab" && !menu) {
      if (this.options.cycleMode && !this.running) {
        void this.options.cycleMode().then((note) => {
          if (note) this.notice = { text: note, until: this.io.now() + 3_000 };
          setTimeout(() => this.draw(), 3_100);
          this.draw();
        });
      }
      return;
    }
    if (menu && name === "tab") {
      this.complete(menu, this.menuIndex);
      this.menuIndex = 0;
      return;
    }
    if (name === "return" && !key.meta) {
      if (menu?.kind === "slash" && !menu.items.some((item) => item.value === this.editor.text.trim())) this.complete(menu, this.menuIndex);
      else if (menu?.kind === "file") {
        this.complete(menu, this.menuIndex);
        this.menuIndex = 0;
        return;
      }
      if (this.editor.text.endsWith("\\")) {
        this.editor.backspace();
        this.editor.insert("\n");
        return;
      }
      const text = this.editor.take();
      this.menuIndex = 0;
      if (!text.trim()) return;
      if (this.waiting && !this.running) {
        const resolve = this.waiting;
        this.waiting = null;
        resolve(text);
      } else {
        this.queue.push(text);
      }
      return;
    }
    if (name === "up") {
      if (!this.editor.up()) this.editor.older();
      return;
    }
    if (name === "down") {
      if (!this.editor.down()) this.editor.newer();
      return;
    }
    this.edit(this.editor, str, key);
    if (this.editor.text !== before) {
      this.menuIndex = 0;
      if (this.menuClosedFor !== null && this.menuClosedFor !== this.editor.text) this.menuClosedFor = null;
    }
  }

  /** Ctrl-L: the terminal's screen and history go, and the live area is drawn again. */
  protected wipe(): void {
    this.io.stderr.write("\u001b[2J\u001b[3J\u001b[H");
  }

  /** A new conversation began (/clear): the full-screen stage empties itself; here the history stays as it is. */
  clear(): void {}

  private leave(): void {
    const resolve = this.waiting;
    this.waiting = null;
    resolve?.(null);
  }

  /** The window's title: HeyRobin, what the session is about, and a note while a turn runs. Written only on change. */
  protected setTitle(): void {
    const about = clean(this.options.title?.() ?? "").replace(/\s+/g, " ").slice(0, 60);
    const title = `${this.running ? "♪ " : ""}HeyRobin${about ? ` · ${about}` : ""}`;
    if (title === this.title) return;
    this.title = title;
    this.io.stderr.write(`\u001b]0;${title}\u0007`);
  }

  /** Whether anything on screen moves right now: the live banner, the input's hint being typed, a turn. */
  private moving(): boolean {
    if (!this.motion) return false;
    if (this.hero || this.running) return true;
    return this.mode.kind === "input" && !this.editor.text && this.waiting !== null && !typed(this.examples(), this.io.now() - this.idleSince).done;
  }

  /** Keeps the redraw clock running while something moves or a turn's time counts, and stops it otherwise. */
  private clock(): void {
    const every = this.moving() ? MOTION_MS : this.running ? STILL_MS : 0;
    if (this.timer && this.timerEvery === every) return;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.timerEvery = every;
    if (every) this.timer = setInterval(() => this.draw(), every);
  }

  /** The examples the empty input offers, starting from a different one at each prompt. */
  private examples(): string[] {
    const from = this.example % EXAMPLES.length;
    return [...EXAMPLES.slice(from), ...EXAMPLES.slice(0, from)];
  }

  /** The rule over the input: the dusk gradient at half strength, or a plain dim rule without colour. */
  private topRule(cols: number): string {
    const p = this.paint;
    if (p.depth === 0) return p.dim("─".repeat(cols - 1));
    let out = "";
    const step = 8;
    for (let x = 0; x < cols - 1; x += step) out += p.rgb(faded(dusk(x / (cols * 1.6)), 0.45), "─".repeat(Math.min(step, cols - 1 - x)));
    return out;
  }

  /** The turn's two lines: the robin's song, the verb with colour sweeping through it, the time; tips running under. */
  private spinner(live: string[], cols: number): void {
    const p = this.paint;
    const running = this.running!;
    const t = this.io.now() - running.started;
    const label = `${running.label ? `${running.label[0]!.toUpperCase()}${running.label.slice(1)}` : running.verb}…`;
    const tokens = running.tokens >= 1000 ? `${(running.tokens / 1000).toFixed(1)}k` : String(Math.round(running.tokens));
    const rate = running.tokens && t > 1000 ? ` · ${Math.round(running.tokens / (t / 1000))} tok/s` : "";
    const stats = `${elapsed(t)}${running.tokens ? ` · ↓ ${tokens} tokens${rate}` : ""}`;
    live.push(`${song(p, this.motion ? t : null)}  ${this.motion ? sweep(p, label, t) : p.bold(label)} ${p.dim(`· ${stats}`)}`);
    const indent = " ".repeat(SONG_WIDTH + 2);
    const room = cols - indent.length - 2;
    live.push(`${indent}${this.motion ? ticker(p, TIPS, room, t, running.tip) : p.dim(truncate(`◆ ${TIPS[running.tip]!}`, room))}`);
  }

  /** Redraws the live area. */
  draw(): void {
    if (!this.started) return;
    if (this.pager) return this.drawPager();
    this.setTitle();
    const p = this.paint;
    const cols = this.columns();
    const hero = this.hero;
    const live: string[] = hero ? [...hero.view.frame(this.io.now() - hero.opened, cols), ...hero.held] : [];
    live.push(...this.partial);
    if (this.pendingTool) live.push(this.pendingTool);
    for (const queued of this.queue) live.push(p.dim(`  ⎿ queued: ${truncate(queued.replace(/\s+/g, " "), cols - 14)}`));
    const mode = this.mode;
    if (this.running && mode.kind === "input") {
      if (live.length ? live.at(-1) !== "" : !this.endsBlank) live.push("");
      this.spinner(live, cols);
    }
    if (live.length || !this.endsBlank) live.push("");
    if (mode.kind === "choose") {
      this.dialog(live, mode, cols);
      if (this.fitsWithHero(live)) this.screen.render(live, null);
      this.clock();
      return;
    }
    live.push(this.topRule(cols));
    const editor = mode.kind === "question" ? mode.editor : this.editor;
    if (mode.kind === "question") live.splice(live.length - 1, 0, ...wrap(p.bold(mode.label), cols - 2).map((line) => ` ${line}`));
    const bash = mode.kind === "input" && editor.text.startsWith("!");
    const prompt = bash ? p.fg("yellow", "! ") : p.fg("brand", "› ");
    const layout = editor.layout(cols - 3);
    const top = live.length;
    if (!editor.text && mode.kind === "input") live.push(`${prompt}${p.dim(this.running ? "Type to queue a message for after this turn" : truncate(`Ask HeyRobin: "${this.hint()}"`, cols - 4))}`);
    else layout.rows.forEach((row, index) => live.push(`${index === 0 ? prompt : "  "}${bash && index === 0 ? row.slice(1) : row}`));
    const cursor = { row: top + layout.row, col: 2 + layout.col - (bash && layout.row === 0 ? 1 : 0) };
    live.push(p.dim("─".repeat(cols - 1)));
    if (mode.kind === "question") live.push(p.dim("  enter to send · esc to skip"));
    else live.push(this.footer(cols));
    if (this.shortcuts && mode.kind === "input") live.push(...this.shortcutRows(cols));
    const menu = this.menu();
    if (menu) {
      const shown = 8;
      const index = Math.min(this.menuIndex, menu.items.length - 1);
      const start = Math.max(0, Math.min(index - shown + 1, menu.items.length - shown));
      const labelWidth = Math.min(24, Math.max(...menu.items.map((item) => width(item.label))) + 2);
      menu.items.slice(start, start + shown).forEach((item, offset) => {
        const selected = start + offset === index;
        const text = `${pad(item.label, labelWidth)}${item.hint}`;
        live.push(selected ? `  ${p.fg("brand", `❯ ${text}`)}` : `    ${p.dim(text)}`);
      });
    }
    if (this.fitsWithHero(live)) this.screen.render(live, cursor);
    this.clock();
  }

  /** The empty input's hint: typed out while the screen moves, else a whole example. */
  private hint(): string {
    if (!this.motion || this.waiting === null) return EXAMPLES[this.example % EXAMPLES.length]!;
    return typed(this.examples(), this.io.now() - this.idleSince).text;
  }

  /**
   * Whether the live area fits on the screen. When the live banner is what makes it too tall, the banner goes into the
   * scrollback and the screen is drawn again without it.
   */
  private fitsWithHero(live: string[]): boolean {
    if (!this.hero || live.length <= this.screen.rows() - 1) return true;
    this.freezeHero();
    this.draw();
    return false;
  }

  private footer(cols: number): string {
    const p = this.paint;
    const notice = this.notice && this.notice.until > this.io.now() ? this.notice.text : null;
    const left = notice ?? (this.running ? "esc to interrupt" : this.editor.text.startsWith("!") ? "! runs the command here" : this.shortcuts ? "esc to close" : "? for shortcuts");
    const right = this.options.status();
    const space = cols - 1 - width(left) - width(right) - 4;
    return space > 0 ? `  ${p.dim(left)}${" ".repeat(space)}${p.dim(right)}` : `  ${p.dim(truncate(left, cols - 4))}`;
  }

  /** The `?` panel: what each key does, in two columns where there is room. */
  protected shortcutRows(cols: number): string[] {
    const p = this.paint;
    const keys: [string, string][] = [
      ["/", "commands"],
      ["@", "add a file"],
      ["!", "run a command yourself"],
      ["↑ ↓", "history"],
      ["tab", "complete a command or a file"],
      ["ctrl-j", "new line (or alt-enter, or \\ then enter)"],
      ...(this.options.cycleMode ? [["shift-tab", "edits: ask, auto or plan"] as [string, string]] : []),
      ["ctrl-o", this.ctrlO],
      ["esc", "stop a turn"],
      ["ctrl-l", "clear the screen"],
      ["ctrl-c twice", "leave"],
    ];
    const cell = (item: [string, string]) => `${p.bold(item[0].padEnd(12))} ${p.dim(item[1])}`;
    const half = 54;
    if (cols < half * 2 + 4) return ["", ...keys.map((item) => `  ${truncate(cell(item), cols - 3)}`)];
    const rows = Math.ceil(keys.length / 2);
    return ["", ...Array.from({ length: rows }, (_, i) => `  ${pad(cell(keys[i]!), half)}${keys[i + rows] ? cell(keys[i + rows]!) : ""}`)];
  }

  /** An approval or a pick: a rule, the question, what it is about, then numbered answers. */
  protected dialog(live: string[], mode: Extract<Mode, { kind: "choose" }>, cols: number): void {
    const p = this.paint;
    const inner = Math.max(20, cols - 4);
    live.push(p.fg("brand", "─".repeat(cols - 1)));
    for (const line of wrap(p.bold(mode.title), inner)) live.push(` ${line}`);
    for (const fact of mode.facts) for (const line of wrap(fact, inner - 2)) live.push(`   ${line}`);
    for (const detail of mode.detail) for (const line of wrap(/^\$ /.test(detail) ? detail : p.dim(detail), inner - 2)) live.push(`   ${line}`);
    if (mode.warning) for (const line of wrap(p.fg("yellow", mode.warning), inner - 2)) live.push(`   ${line}`);
    live.push("");
    const room = Math.max(3, Math.min(10, this.screen.rows() - live.length - 4));
    const start = Math.max(0, Math.min(mode.index - Math.floor(room / 2), mode.choices.length - room));
    if (start > 0) live.push(p.dim(`     ↑ ${start} more`));
    mode.choices.slice(start, start + room).forEach((choice, offset) => {
      const index = start + offset;
      const label = truncate(`${index < 9 ? `${index + 1}. ` : "   "}${choice.long ?? choice.label}`, inner - 2);
      live.push(index === mode.index ? ` ${p.fg("brand", `❯ ${label}`)}` : `   ${label}`);
    });
    const after = mode.choices.length - start - room;
    if (after > 0) live.push(p.dim(`     ↓ ${after} more`));
    live.push("", p.dim("  esc to cancel · ↑↓ to move · enter or a number to pick"));
  }

  protected openPager(): void {
    if (!this.started || this.mode.kind === "choose") return;
    this.freezeHero();
    this.shortcuts = false;
    this.pager = { top: Number.POSITIVE_INFINITY, held: [], dirty: true };
    this.io.stderr.write("\u001b[?1049h\u001b[?25l");
    this.drawPager();
  }

  private closePager(): void {
    const pager = this.pager;
    if (!pager) return;
    this.pager = null;
    this.io.stderr.write("\u001b[?1049l");
    if (pager.held.length) this.screen.print(pager.held);
    this.draw();
  }

  private pagerKey(str: string | undefined, key: Key): void {
    const pager = this.pager!;
    const page = Math.max(1, this.screen.rows() - 3);
    const max = Math.max(0, this.log.length - page);
    const top = Math.min(pager.top, max);
    const name = key.name;
    if (name === "escape" || name === "q" || (key.ctrl && (name === "o" || name === "c"))) return this.closePager();
    if (name === "up" || name === "k") pager.top = Math.max(0, top - 1);
    else if (name === "down" || name === "j" || name === "return") pager.top = top + 1 >= max ? Number.POSITIVE_INFINITY : top + 1;
    else if (name === "pageup" || name === "b") pager.top = Math.max(0, top - page);
    else if (name === "pagedown" || name === "space" || str === " ") pager.top = top + page >= max ? Number.POSITIVE_INFINITY : top + page;
    else if (name === "home" || str === "g") pager.top = 0;
    else if (name === "end" || str === "G") pager.top = Number.POSITIVE_INFINITY;
    else return;
    pager.dirty = true;
    this.drawPager();
  }

  /** The transcript screen: as many lines as fit, from `top`, and a footer with where it is and the keys. */
  private drawPager(): void {
    const pager = this.pager!;
    if (!pager.dirty) return;
    pager.dirty = false;
    const p = this.paint;
    const cols = this.columns();
    const page = Math.max(1, this.screen.rows() - 3);
    const top = Math.min(pager.top, Math.max(0, this.log.length - page));
    const shown = this.log.slice(top, top + page);
    const rows = [...shown.map((line) => truncate(line, cols - 1)), ...Array.from({ length: page - shown.length }, () => "")];
    const where = this.log.length ? `${top + 1}–${top + shown.length} of ${this.log.length}` : "nothing yet";
    const footer = `  ${p.bold("Transcript")} ${p.dim(`· ${where} · ↑↓ scroll · space page · g/G top or end · esc or ctrl-o to close`)}`;
    this.io.stderr.write(`\u001b[?2026h\u001b[H${[...rows, p.dim("─".repeat(cols - 1)), truncate(footer, cols - 1)].map((line) => `${line}\u001b[0m\u001b[K`).join("\r\n")}\u001b[J\u001b[?2026l`);
  }
}
