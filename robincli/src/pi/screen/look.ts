/** Everything on screen that Pi doesn't keep for us: what the agent is doing, open questions, notes, the theme, the bird. */
import type { Component, Terminal, TUI } from "@earendil-works/pi-tui";
import { Light } from "../../look/light.ts";
import type { OpenChat } from "./open-chats.ts";
import type { LookSettings } from "../../look/settings.ts";
import { DEFAULT_THEME, type Ink, THEMES, type ThemeId } from "../../look/themes.ts";
import type { Mode } from "../../tools/safety.ts";
import { type Budget, LOW } from "../../words.ts";
import type { Question } from "../ask.ts";
import { formatDuration } from "../jobs.ts";
import { defaultKeybindings, type ResolvedKeybindings } from "../keybindings.ts";
import { RestoredDraft } from "../quiet.ts";
import { readCells } from "./cells.ts";
import { type Blend, type Ground, type Paint, paintFor } from "./paint.ts";
import type { ContextMeter } from "./meter.ts";
import { Perch } from "./perch.ts";
import { type DrawnQuestion, noOf } from "./question.ts";
import { INDENT } from "./sheet.ts";
import type { Step } from "./steps.ts";
import { plain } from "./text.ts";
import type { ViewState } from "./view.ts";
import type { WaitingItem } from "./waiting.ts";
import { thinWire } from "./wire.ts";

type Activity =
  | { kind: "idle" }
  /** `waitsFor`: why nothing happens for a while, such as a plan that is back in an hour. */
  | { kind: "working"; waitsFor(): string | undefined }
  | { kind: "compacting" }
  | { kind: "retry"; seconds(): number; reason: string };

/** A question on the screen. The composer draws it and answers it. */
export type OpenQuestion = Question<string> & {
  selected: number;
  /** Set once it stands whole on the finished screen. Until then no key answers it, and Enter only a moment later. */
  armedAt: number | undefined;
  /** When it was first drawn whole on screen. Free-text replies begun after this belong to this question. */
  seenAt: number | undefined;
  /** When it could be answered for the first time. What was begun before that is no answer to it. */
  metAt: number | undefined;
  /** The person tabbed here from a half-written message. */
  focused: boolean;
  /** Marked choice ids when `isMany` is true. */
  checked: Set<string>;
  /** What is asked for is shown whole. When it is longer than the window it comes in pages, and only the last one can be agreed to. */
  page: number;
  pages: number;
  /** How many rows there are, and how many of them stand on a page. */
  cut: string;
  /** Presses one of the buttons on screen, by its place. */
  choose(index: number): void;
  /** Marks or unmarks a choice when `isMany` is true. */
  toggle(index: number): void;
  /** Hands in all marked choices (or the lit one) when `isMany` is true. */
  confirm(): void;
  /** Answers a free-text question with what the person typed. */
  replyText(text: string): void;
  answer(choice: string | undefined): void;
  /** The person wrote a sentence instead. The question goes at once, and its asker hears of it when Pi has the sentence. */
  overrule(sent: Promise<unknown>): void;
};
const ARM_DELAY = 400;

/** Prose stops here, so lines stay readable in a wide window. */
const MEASURE = 100;
/** A change of theme, in milliseconds. */
const FADE = 280;
const FADE_FRAME = 35;
/** What stands unchanged for this long says how long it has been, so nobody wonders whether it hangs. */
const PATIENCE = 8000;
/** Work of ours that takes longer than this is said. */
const SOON = 300;
/** A note stays long enough to be read. */
const NOTE = { least: 2500, perLetter: 60 };

/** At most thirty frames a second for text that streams in. What a key or the pointer does, and what moves by itself, never waits for this. */
const FRAME = 33;

/** What the next frame may have changed in the chat: nothing, its newest entries, or any of them. */
export type Reach = "nothing" | "newest" | "all";

/** Where the composer stands: the free row above it where the bird has its legs, its first column and its width. Every sheet rises from here. */
type Dock = { row: number; col: number; width: number };
type Note = { text: string; ink: Ink };
/** How much of the foot there is room for: the row with a note above it, the row, or nothing. */
type Footing = "whole" | "row" | "none";
/** An open question as it is drawn now, in a sheet whose rows are finished. Signing in on the first screen has a sheet there and no buttons. */
type Asked = { drawn?: DrawnQuestion; width: number; rows: string[] };

/** Before it quits, Pi listens for 50 ms for keys that are let go. Only terminals with the Kitty keyboard protocol report those. */
function leaveAtOnce(terminal: Terminal): void {
  const { drainInput } = terminal;
  terminal.drainInput = (most, quiet) => drainInput.call(terminal, terminal.kittyProtocolActive ? most : 0, quiet);
}

export class Look {
  activity: Activity = { kind: "idle" };
  /** Messages the person sent while the agent worked. */
  queue: WaitingItem[] = [];
  get showPaletteKey(): boolean {
    return !this.settings.palette && this.isHome() && !this.sheets && !this.entering && !this.question && !this.choosing;
  }
  /** Sentences about answers that did not come, to be drawn as such. */
  readonly failures = new Set<string>();
  /** Created with the transcript. The opening picture must not have to load the coding agent. */
  declare view: ViewState;
  leaving = false;
  /** What each tool call says about itself, for lines that fold several. */
  readonly steps = new Map<string, Step>();
  /** The draft starts with "!": it goes to the shell. */
  shell = false;
  /** The view where one picks a theme is open. */
  choosing = false;
  /** The composer box is asking for a new name for the open chat (`/rename`). */
  renaming = false;
  /** Key hints or status for an open sheet, drawn in the footer while the sheet is open. */
  sheetFooter: ((width: number) => string | string[]) | undefined;
  /** Opens `/resume` when the person clicks `Last chat:` on Home (screen.ts sets it). */
  openResume: (() => void) | undefined;
  openChats: () => OpenChat[] = () => [];
  /** Rows occupied above the chat or home screen by the open-chats row and its blank line. */
  get topRows(): number {
    return !this.leaving && this.openChats().length > 1 ? 2 : 0;
  }
  changed?: () => void;
  switchedAt = 0;
  hidden = false;
  hasRunningJobs = () => false;
  /** Before the first chat: the person signs in or answers something, or the chat is on its way. */
  entering: "signing" | "asking" | "starting" | undefined;
  /** When the home screen's picture was first seen. It opens once. */
  appeared: number | undefined;
  /** Rows of the composer, from the free row above it to its lower edge. */
  composerRows = 0;
  /** Rows above that: the bird's, or a question's. */
  aboveRows = 0;
  jumpBesideBird?: () => Component | undefined;
  /** Rows of the foot, which grow when a note is long. */
  footRows = 2;
  footing: Footing = "whole";
  /** Draws the foot (footer.ts sets it). */
  foot: (width: number) => string[] = () => ["", ""];
  /** Lists and forms that lie over the screen now. */
  sheets = 0;
  /** One of them or a question stands on the composer (composer.ts sets it). */
  isCovered = false;
  /** The question on the screen, and where the first cell of its sheet is (composer.ts and home.ts set them). */
  asked: Asked | undefined;
  askedAt: { x: number; y: number } | undefined;
  /** Where the text cursor stands on the screen, and where the note about the budget starts. */
  cursor: { x: number; y: number } | undefined;
  usageAt: number | undefined;
  /** What the layout knows (layout.ts sets these). */
  dock: () => Dock = () => ({ row: 0, col: 0, width: 80 });
  window: () => { rows: number; columns: number; fullscreen: boolean } = () => ({ rows: 24, columns: 80, fullscreen: false });
  isHome: () => boolean = () => false;
  /** Whether the next Enter belongs to this question (composer.ts sets it). */
  answers: (question: OpenQuestion) => boolean = () => true;
  /** Whether Tab sends the box for afterwards right now (composer.ts sets it). */
  canFollowUp: () => boolean = () => false;
  /** A row of the screen as it was last drawn, without the bird on his ways. */
  shownRow: (y: number) => string = () => "";
  branch: () => string | null = () => null;
  /** A command or a sentence as the person reads it: with the names of their keys, not with our marks (screen.ts sets it). */
  told: (text: string, before?: string) => string = (text) => text;
  /** A line of the person's as it comes back into the box, with the keys they typed (screen.ts sets it). */
  asTyped: (text: string) => string = (text) => text;
  /** A file's text with marks for the keys in it, as the model has it (screen.ts sets it). */
  hide: (text: string) => string = (text) => text;
  /** What a command the person gave to their own shell runs now. */
  runsShell: () => boolean = () => false;
  /** Untouched text restored into the box by /undo. */
  restored = new RestoredDraft();
  /** Resolved keybindings for dispatch and on-screen hints. */
  keys: ResolvedKeybindings = defaultKeybindings();

  keyFor(action: string): string | undefined {
    return this.keys.keyFor(action);
  }

  modelName = "";
  effort = "";
  context: ContextMeter | undefined;
  cwd = "";
  /** What the last chat in this folder began with, for the first screen (screen.ts sets it). */
  last = "";
  budget: Budget | undefined;
  mode: Mode = "code";
  themeId: ThemeId;
  readonly light = new Light();
  readonly bird: Perch;
  private readonly settings: LookSettings;
  /** The theme Pi's own colours were written for at the start. */
  private readonly written: ThemeId;
  /** The terminal's own colours. */
  ground: Ground;
  private questions: OpenQuestion[] = [];
  /** What stands beside the folder's name while nobody has said who made it: whole, and as short as it gets. */
  onlyLooks: () => readonly string[] = () => [];
  /** Opens the file of this name when it is one for a browser or a viewer, and says whether it is (screen.ts sets it). */
  opens: (name: string) => boolean = () => false;
  /** What to do in a folder that is no place for a chat (screen.ts sets it). */
  advice = "";
  /** `pressed`: about a key the person just pressed. */
  private notes: (Note & { ms: number; since?: number; pressed?: boolean })[] = [];
  private alarm: { timer: NodeJS.Timeout; at: number } | undefined;
  private fade: { from: ThemeId; since: number } | undefined;
  private tui: TUI | undefined;
  /** When something last changed on the screen while the agent works, and the tool calls that run now. */
  private moved = 0;
  private readonly running = new Set<string>();
  /** Asks Pi for a frame, without saying that the chat changed. */
  private draw: (() => void) | undefined;
  private stopAttach: (() => void) | undefined;
  private clearPending: (() => void) | undefined;
  private reach: Reach = "all";
  private work: { words: string; since: number } | undefined;
  /** When a time that is written in the chat goes on. */
  private due = Infinity;

  constructor(ground: Ground, settings: LookSettings) {
    this.ground = ground;
    this.settings = settings;
    this.themeId = this.written = settings.theme ?? DEFAULT_THEME;
    this.light.still = settings.still;
    this.bird = new Perch(this, settings);
  }

  attach(tui: TUI): void {
    if (this.tui === tui) return;
    this.stopAttach?.();
    this.tui = tui;
    thinWire(tui.terminal);
    leaveAtOnce(tui.terminal);
    const ask = tui.requestRender;
    let waiting: NodeJS.Timeout | undefined;
    let last = 0;
    let isTouched = false;
    const onData = () => (isTouched = true);
    process.stdin.prependListener("data", onData);
    this.clearPending = () => {
      clearTimeout(waiting);
      waiting = undefined;
    };
    this.stopAttach = () => {
      process.stdin.off("data", onData);
      this.clearPending?.();
    };
    const now = () => {
      clearTimeout(waiting);
      waiting = undefined;
      isTouched = false;
      if (this.hidden) return;
      last = Date.now();
      ask.call(tui);
    };
    // Text that waits comes along.
    this.draw = now;
    // Pi says nowhere what a frame is for. Every one that was not asked for by our own moving parts can have new text.
    tui.requestRender = (force) => {
      this.touch(force ? "all" : "newest");
      if (this.hidden) return;
      if (force) return ask.call(tui, true);
      const left = last + FRAME - Date.now();
      if (isTouched || left <= 0) now();
      else waiting ??= setTimeout(now, left);
    };
  }

  setHidden(hidden: boolean): void {
    this.hidden = hidden;
    if (!hidden) return;
    this.clearPending?.();
    clearTimeout(this.alarm?.timer);
    this.alarm = undefined;
  }

  dispose(): void {
    this.stopAttach?.();
    this.stopAttach = undefined;
    this.clearPending = undefined;
    clearTimeout(this.alarm?.timer);
    this.alarm = undefined;
    this.tui = undefined;
    this.draw = undefined;
    this.changed = undefined;
    this.openChats = () => [];
  }

  /** The next frame may show other text in the chat. */
  touch(reach: Exclude<Reach, "nothing">): void {
    if (this.reach !== "all") this.reach = reach;
  }

  /** What may have changed in the chat since the last frame. Asking starts the next one. */
  takeReach(): Reach {
    if (Date.now() >= this.due) {
      this.due = Infinity;
      this.touch("newest");
    }
    const { reach } = this;
    this.reach = "nothing";
    return reach;
  }

  refresh(): void {
    this.changed?.();
    if (!this.hidden) this.tui?.requestRender();
  }

  /** Draws again in `ms`. Whatever moves asks for its own next frame while it is drawn, so nothing runs when nothing moves. */
  wake(ms: number): void {
    if (this.hidden) return;
    const at = Date.now() + ms;
    if (this.alarm && this.alarm.at <= at) return;
    clearTimeout(this.alarm?.timer);
    const timer = setTimeout(() => {
      this.alarm = undefined;
      this.draw?.();
    }, ms);
    timer.unref();
    this.alarm = { timer, at };
  }

  /** Columns for words that start at the text edge. */
  measure(width: number): number {
    return Math.max(1, Math.min(MEASURE, width - INDENT * 2));
  }

  // ---- the theme

  get paint(): Paint {
    return paintFor(this.ground, this.themeId, this.written);
  }

  /** Goes to the next theme with a short cross-fade. */
  turnTheme(): void {
    const from = this.themeId;
    this.themeId = THEMES[(THEMES.findIndex(({ id }) => id === from) + 1) % THEMES.length]?.id ?? from;
    if (!this.light.still) this.fade = { from, since: Date.now() };
    this.refresh();
  }

  setTheme(id: ThemeId): void {
    if (id !== this.themeId) this.turnTheme();
  }

  /** Closes the view where one picks a theme. The first time there is nothing to go back to: whatever is on screen is kept. */
  keepTheme(keep: boolean): void {
    this.choosing = false;
    if (keep || !this.settings.theme) this.settings.save({ theme: this.themeId });
    else this.setTheme(this.settings.theme);
    this.changed?.();
    this.refresh();
  }

  /** Where the change of theme stands, while it lasts. */
  get blend(): Blend | undefined {
    if (!this.fade) return undefined;
    const share = (Date.now() - this.fade.since) / FADE;
    if (share >= 1) return void (this.fade = undefined);
    this.wake(FADE_FRAME);
    return { from: this.fade.from, to: this.themeId, share: 1 - (1 - share) ** 3 };
  }

  // ---- what the agent is doing

  setActivity(activity: Activity): void {
    const was = this.activity.kind;
    this.activity = activity;
    if (activity.kind !== was) this.moves();
    if (activity.kind === "idle") this.running.clear();
    if (was === "idle" && activity.kind !== "idle") this.bird.begins();
    if (activity.kind === "retry") this.bird.tell({ type: "error" });
    this.shine();
    this.refresh();
  }

  /** Something new is on the screen. */
  moves(): void {
    this.moved = Date.now();
  }

  /** A tool call begins or ends. Its own line says how long it takes. */
  runs(callId: string, isRunning: boolean): void {
    if (isRunning) this.running.add(callId);
    else this.running.delete(callId);
    this.moves();
  }

  /** How long the person has been waiting for the model without a new word, once that is long. At rest nobody waits, and no frame is asked for. */
  get silence(): string | undefined {
    return this.activity.kind === "idle" || this.question || this.running.size ? undefined : this.lasting(this.moved);
  }

  /** "12s" or "2m 5s", once `since` is long enough ago. Asks for the frame in which that changes, one per second at most. */
  lasting(since: number): string | undefined {
    const ms = Date.now() - since;
    const next = ms < PATIENCE ? PATIENCE - ms : 1000 - (ms % 1000);
    this.due = Math.min(this.due, Date.now() + next);
    this.wake(next);
    if (ms < PATIENCE) return undefined;
    return formatDuration(ms);
  }

  get waitsFor(): string | undefined {
    return this.activity.kind === "working" ? this.activity.waitsFor() : undefined;
  }

  /** The light travels only while the agent works by itself. A question, a wait or a lost connection leaves it at rest. */
  shine(): void {
    this.light.set((this.activity.kind === "working" || this.activity.kind === "compacting") && !this.question && !this.waitsFor);
  }

  /** Work of ours that the person waits for. It is said once it takes longer than a moment. */
  during(words: string, done: Promise<unknown>): void {
    const work = { words, since: Date.now() };
    this.work = work;
    const end = () => {
      if (this.work === work) this.work = undefined;
      this.refresh();
    };
    done.then(end, end);
  }

  get takes(): string | undefined {
    if (!this.work || this.question) return undefined;
    const { words, since } = this.work;
    const left = since + SOON - Date.now();
    if (left > 0) return void this.wake(left);
    const time = this.lasting(since);
    return time ? `${words}, ${time}` : words;
  }

  get isLow(): boolean {
    return (this.budget?.used ?? 0) >= LOW;
  }

  setBudget(budget: Budget | undefined): void {
    this.budget = budget;
    this.bird.watchBudget();
    this.refresh();
  }

  // ---- questions

  /** A choice to stop or switch stays on top. Otherwise permissions take precedence over model questions. */
  get question(): OpenQuestion | undefined {
    return this.questions.find((question) => question.holds) ?? this.questions.find((question) => question.blocks && question.kind !== "question") ?? this.questions.find((question) => question.blocks) ?? this.questions[0];
  }

  /** The composer stays when a chat closes. None of its questions do. */
  dismissQuestions(): void {
    for (const open of this.questions) open.answer(undefined);
  }

  /** Shows a question above the composer and waits. Resolves undefined when the person stops the turn. */
  ask(question: Question<string>, signal?: AbortSignal): Promise<string | undefined> {
    return new Promise((resolve) => {
      if (signal?.aborted) return resolve(undefined);
      const close = (): boolean => {
        if (!this.questions.includes(open)) return false;
        this.questions = this.questions.filter((other) => other !== open);
        signal?.removeEventListener("abort", stop);
        // The time the person took to answer is not time our work took.
        if (this.work) this.work.since = Date.now();
        this.follow();
        return true;
      };
      const answer = (choice: string | undefined) => {
        if (close()) resolve(choice);
      };
      const overrule = (sent: Promise<unknown>) => {
        const tell = () => resolve(question.instead);
        if (close()) sent.then(tell, tell);
      };
      const stop = () => answer(undefined);
      const choose = (index: number) => {
        if (open.page >= open.pages - 1) {
          const id = question.choices[index]?.id;
          if (id !== undefined) question.onReply?.({ kind: "pick", ids: [id] });
          return answer(id);
        }
        if (index === 0) return answer(question.choices[noOf(question.choices)]?.id);
        open.page++;
        open.armedAt = undefined;
        if (open.page === open.pages - 1) open.selected = noOf(question.choices);
        this.refresh();
      };
      const toggle = (index: number) => {
        if (!question.isMany) return;
        const choice = open.choices[index];
        if (!choice || choice.id === "decide") return;
        if (open.checked.has(choice.id)) open.checked.delete(choice.id);
        else open.checked.add(choice.id);
        this.refresh();
      };
      const confirm = () => {
        if (!question.isMany) return choose(open.selected);
        const current = open.choices[open.selected]?.id;
        if (current === "decide") {
          question.onReply?.({ kind: "pick", ids: ["decide"] });
          return answer("decide");
        }
        const ids = open.checked.size ? open.choices.map((choice) => choice.id).filter((id) => open.checked.has(id)) : current !== undefined ? [current] : [];
        if (!ids.length) return;
        question.onReply?.({ kind: "pick", ids });
        return answer(ids[0]);
      };
      const replyText = (text: string) => {
        if (!close()) return;
        question.onReply?.({ kind: "text", text });
        resolve("__text__");
      };
      const { title, detail } = question;
      const choices = question.choices.map((choice) => ({
        ...choice,
        label: this.told(choice.label),
        ...(choice.detail !== undefined ? { detail: this.told(choice.detail) } : {}),
      }));
      const open: OpenQuestion = {
        ...question,
        title: this.told(title),
        choices,
        ...(detail ? { detail: { ...detail, text: this.told(detail.text) } } : {}),
        selected: 0,
        armedAt: undefined,
        seenAt: undefined,
        metAt: undefined,
        focused: false,
        checked: new Set(),
        page: 0,
        pages: 1,
        cut: "",
        choose,
        toggle,
        confirm,
        replyText,
        answer,
        overrule,
      };
      signal?.addEventListener("abort", stop, { once: true });
      this.questions.push(open);
      this.follow();
    });
  }

  private follow(): void {
    if (this.question) this.bird.tell({ type: "asking" });
    else this.bird.tell({ type: this.activity.kind === "idle" ? "ready" : "working" });
    this.moves();
    this.shine();
    this.refresh();
  }

  /** A frame is finished. The question that stands in it whole can be answered from now on, and no other one can. */
  finished(screen: readonly string[]): void {
    const { asked, askedAt: at } = this;
    const isWhole = asked && at && at.y >= 0 && asked.rows.every((row, i) => {
      const cells = readCells(screen[at.y + i] ?? "", at.x, at.x + asked.width);
      return cells.map(({ ch }) => ch).join("").trimEnd() === plain(row);
    });
    this.arm(isWhole ? asked.drawn : undefined);
  }

  /** The person can see this question now, and none of the others. */
  arm(drawn: DrawnQuestion | undefined): void {
    const seen = drawn?.question;
    for (const question of this.questions) if (question !== seen) question.armedAt = undefined;
    if (!drawn || !seen || !this.questions.includes(seen)) return;
    // Pi draws the composer in other widths as well, to measure it. What counts is the page that stands here.
    const { page, pages, cut } = drawn;
    if (cut !== seen.cut && (pages > 1 || seen.pages > 1)) {
      // In a window of another size the pages begin at other rows. So that none is left out, they start over.
      Object.assign(seen, { page: 0, pages, cut, selected: 0, armedAt: undefined });
      if (page > 0) return this.refresh();
    }
    Object.assign(seen, { page, pages, cut });
    if (seen.armedAt !== undefined) return;
    const now = Date.now();
    seen.seenAt ??= now;
    seen.armedAt = now + ARM_DELAY;
    seen.metAt ??= seen.armedAt;
    setTimeout(() => this.refresh(), ARM_DELAY + 20).unref();
  }

  // ---- notes

  /** Says something in passing, at the foot of the screen. It goes away by itself, and several wait for each other. */
  say(text: string, ink: Ink = "ink"): void {
    this.notes.push({ text, ink, ms: Math.max(NOTE.least, text.length * NOTE.perLetter) });
    this.refresh();
  }

  /** A word about the key just pressed. It takes the place of everything else. */
  hint(text: string, ms: number = NOTE.least): void {
    this.notes = [{ text, ink: "ink", ms, pressed: true }];
    this.refresh();
  }

  /** The person sends something, so what they have been told is read. */
  heard(): void {
    this.notes = this.notes.filter(({ since }) => since === undefined);
  }

  /** While the person picks a theme, only what they did themselves is answered. */
  get note(): Note | undefined {
    if (this.choosing && !this.notes[0]?.pressed) return undefined;
    const now = Date.now();
    for (let first = this.notes[0]; first; first = this.notes[0]) {
      first.since ??= now;
      const left = first.since + first.ms - now;
      if (left > 0) {
        this.wake(left);
        return first;
      }
      this.notes.shift();
    }
    return undefined;
  }
}
