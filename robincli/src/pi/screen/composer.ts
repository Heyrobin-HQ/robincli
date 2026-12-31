/** The composer. Editing, history, paste and completion stay Pi's; how it looks, and what Enter and Esc mean, is ours. */
import { chmodSync, lstatSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { CustomEditor, type KeybindingsManager } from "@earendil-works/pi-coding-agent";
import { type AutocompleteItem, CURSOR_MARKER, decodePrintableKey, matchesKey, type OverlayHandle, renderFakeCursor, type SelectItem, type TUI, type TuiMouseEvent, visibleWidth } from "@earendil-works/pi-tui";
import { isBareName, nameIn } from "./commands.ts";
import { typedAtStartup } from "../escape.ts";
import { ENDS_IN_RANGE, type MayRead, NO_PICTURE, Pictures } from "../attachments.ts";
import { hasCommandHead, isEnterKey, isQuitWord, MIN_KEPT_CLEAR, normalizeEditingKey, pastedLines, PasteGuard } from "./keys.ts";
import type { Look, OpenQuestion } from "./look.ts";
import type { Paint } from "./paint.ts";
import type { Size } from "../../robin/mascot.ts";
import { clickQuestion, drawQuestion, saidButton, turnQuestion } from "./question.ts";
import { type Air, box as boxed, EDGES, emptyField, INDENT, listRow, onPicture, sheet, sheetRoom, sheetWidth } from "./sheet.ts";
import { asSaid, fit, oneLine, plain } from "./text.ts";
import { newestWaiting, type WaitingMode } from "./waiting.ts";

const DOUBLE_PRESS = 500;
const QUIT_PRESS = 2000;
/** Enter this soon after a typed key belongs to the sentence, not to a question. */
const TYPING_PAUSE = 250;
/** The light never gets shorter than this while something is left of the plan. */
const LEAST_LIGHT = 12;

/** Columns of the names in the popup, and the fewest that still say something about one. */
const NAMES = { least: 12, most: 32 };
const LEAST_WORDS = 12;
const [CURSOR_OPEN = "", CURSOR_CLOSE = ""] = renderFakeCursor("\0").split("\0");
/** Marks the row under the text, to tell text rows from completion rows. */
const BELOW = "\x1b[24m";
const isShell = (text: string): boolean => text.trimStart().startsWith("!");
/** What goes to the shell or to a command of ours is no answer to a question. */
const isCommand = (text: string): boolean => isShell(text) || nameIn(text) !== undefined || isQuitWord(text);
/** A picture from the clipboard, which Pi puts into a file. */
const PICTURE = /[\\/]pi-clipboard-[\w-]+\.\w+$/;
/** On Linux and a Mac every account can look into the temporary folder, and Pi leaves the picture open to all of them. */
function closePicture(path: string): void {
  // The path of any other file can be pasted too, and that one is not ours to change.
  if (path !== join(tmpdir(), basename(path))) return;
  try {
    const file = lstatSync(path);
    if (file.isFile() && file.nlink === 1) chmodSync(path, 0o600);
  } catch {
    // It is gone, or the disk knows no rights. The message is not lost over it.
  }
}
/** How a paste begins, as the terminal sends it. */
const PASTE = "\x1b[200~";
/** What Pi says while it works, unless a part of ours gave a reason to wait. */
const PIS_WORD = /^\S*\s*Working\b/;

type Indicator = Parameters<CustomEditor["setWorkingStatusIndicator"]>[0];

/** What stands around an open question. `text`: rows of the draft. Without a box the question is alone on the screen. */
type Seat = { bird: Size; footing: Look["footing"]; air: Air; text: number; hasBox: boolean };

type ComposerActions = {
  /** The person sent `text`. Returns what Pi should get, a sender for literal text, or undefined when handled here. */
  submit(text: string, pasted?: boolean, mode?: WaitingMode): string | (() => unknown) | undefined;
  /** Replaces any keys in typed text with their marks before handing it to a tool. */
  hideTyped(text: string): string;
  mayRead: MayRead;
  changed(): void;
  remember(text: string): void;
  cycleMode(): void;
  cycleEffort(): void;
  searchHistory(): void;
  openEditor(): void;
  palette(): void;
  changeWaiting(index: number): void;
  quit(): void;
  /** Esc or Ctrl+C is about to stop what runs. */
  stopping(): void;
  /** Status left compacting back to idle (lets Screen restore held lines if compaction failed). */
  compacted?(): void;
  /** Esc twice on an empty box. */
  takeBack(): void;
  retryReason(): string;
};

export class Composer extends CustomEditor {
  readonly pictures = new Pictures();
  private completedFile = false;
  private readonly look: Look;
  private readonly actions: ComposerActions;
  private readonly popup: OverlayHandle;
  /** Rows of the list of commands or files. */
  private popupRows = 0;
  private send: ((text: string) => void) | undefined;
  private followUp: (() => unknown) | undefined;
  private followUpText: string | undefined;
  private nextMode: WaitingMode = "steer";
  private lastEscape = 0;
  private lastQuit = 0;
  private lastTyped = 0;
  private readonly paste = new PasteGuard();
  /** What stood in the box when a key was pressed. A long paste is only its mark there. */
  private shown: string | undefined;
  /** When the message in the box was begun. */
  private begunAt: number | undefined;
  /** An Esc came while an answer waited to be tried again. */
  private isLeavingRetry = false;
  private drawn: { key: string | undefined; paint: Paint | undefined; line: string } = { key: undefined, paint: undefined, line: "" };
  /** Rows of the draft that Pi keeps out of sight, above and below what it drew. */
  private hidden = { above: 0, below: 0 };
  /** Row of the composer's upper edge in what `render` returned, the rows of text with both edges, and how many of Pi's rows are left out above them. */
  private textTop = 0;
  private textRows = 0;
  private textFrom = 0;
  /** Where Pi's list begins in what Pi drew. */
  private listTop = 0;
  private waitingAt: { row: number; left: number; right: number; index: number }[] = [];

  constructor(tui: TUI, keys: KeybindingsManager, look: Look, actions: ComposerActions) {
    const list = {
      selectedPrefix: (text: string) => text,
      selectedText: (text: string) => text,
      description: (text: string) => text,
      scrollInfo: (text: string) => text,
      noMatch: (text: string) => text,
    };
    super(tui, { borderColor: (text) => text, selectList: list }, keys, { embedWorkingStatus: true });
    this.look = look;
    this.actions = actions;
    look.answers = (question) => this.isAnswering(question);
    look.canFollowUp = () => this.canFollowUp();
    // Intercept Pi's app.message.followUp handler so Tab stays ours for lists, questions and idle completion.
    const registered = this["actionHandlers"] as Map<string, () => void>;
    const setAction = registered.set.bind(registered);
    registered.set = (name, handler) => {
      if (name === "app.message.followUp") {
        this.followUp = handler;
        return registered;
      }
      return setAction(name, handler);
    };
    // Keep Pi's handling of bracketed text, undo, wrapping, word movement and its own paste markers.
    const paste = this["handlePaste"].bind(this);
    this["handlePaste"] = (raw: string) => {
      const text = pastedLines(raw);
      if (!this.drop(text)) paste(text);
    };
    const segment = this["segment"].bind(this);
    this["segment"] = (text: string, mode: "word" | "grapheme") => this.pictures.segment(text, segment(text, mode));
    const complete = this["insertCompletion"].bind(this);
    this["insertCompletion"] = (item: AutocompleteItem, prefix: string) => {
      if (prefix.startsWith("@") && item.description && !item.label.endsWith("/") && this.acceptsFiles()) {
        let mark: string | undefined;
        try {
          mark = this.pictures.pick(item.description, this.getText(), process.cwd(), this.actions.mayRead);
        } catch {
          return this.look.hint(NO_PICTURE, 4500);
        }
        if (mark) {
          complete({ ...item, value: mark }, prefix);
          // Leave the cursor next to the marker, as after a drop. Pi adds a word separator after files.
          if (this.beforeCursor().endsWith(" ")) this["handleBackspace"]();
          if (prefix.startsWith('@"') && this.getText()[this.beforeCursor().length] === '"') this["handleForwardDelete"]();
          return;
        }
      }
      complete(item, prefix);
      if (!prefix.startsWith("@")) return;
      // Pi closes the current list on completion. Open the selected directory one turn later.
      if (item.label.endsWith("/")) queueMicrotask(() => this["tryTriggerAutocomplete"]());
      else this.completedFile = true;
    };
    let changed: ((text: string) => void) | undefined;
    Object.defineProperty(this, "onChange", {
      set: (fn: ((text: string) => void) | undefined) => { changed = fn; },
      get: () => (text: string) => {
        changed?.(text);
        if (!look.renaming) this.actions.changed?.();
        // Pi empties the box before onSubmit. Let that handler take its pictures first.
        if (this.pictures.any) queueMicrotask(() => {
          if (!look.renaming) this.pictures.keep(this.draft);
        });
      },
    });
    // Pi assigns onSubmit after construction. Ours runs first and decides what Pi gets to see.
    Object.defineProperty(this, "onSubmit", {
      get: () => this.send && ((text: string) => (this.followUpText !== undefined ? this.send!(text) : this.submit(text))),
      set: (send: ((text: string) => void) | undefined) => (this.send = send),
    });
    // Pi reads these options on every frame, so getters keep the sheet on top of the composer.
    const composer = this;
    this.popup = tui.showOverlay(
      { render: (width) => this.renderPopup(width), invalidate() {}, handleMouse: (event) => this.popupMouse(event) },
      {
        nonCapturing: true,
        visible: () => this.popupRows > 0,
        get row() {
          return Math.max(look.topRows, look.dock().row - composer.popupRows - EDGES - 1);
        },
        get col() {
          return look.dock().col;
        },
        get width() {
          return sheetRoom(look);
        },
      },
    );
  }

  dispose(): void {
    this.popup.hide();
  }

  get literal(): boolean {
    return this.paste.isPasted || !!this.look.renaming;
  }

  private beforeRename: string | undefined;
  private beforeAction: string | undefined;

  get draft(): string {
    return this.beforeRename ?? (this.getExpandedText() || this.beforeAction || "");
  }

  startRename(): void {
    if (this.look.renaming) return;
    this.beforeRename = this.getExpandedText();
    this.look.renaming = true;
    this.setText("");
    this.look.refresh();
  }

  private endRename(): void {
    this.look.renaming = false;
    this.setText(this.beforeRename ?? "");
    this.beforeRename = undefined;
    this.look.refresh();
  }

  /** Runs a command of ours through Pi, without it showing in the box or in history. */
  pass(command: string): void {
    this.send?.(command);
  }

  /** A menu action must leave everything already in the box alone. */
  fromPalette(command: string): void {
    const before = this.getExpandedText();
    // During an answer Pi clears its editor before awaiting a command. Keep the draft for autosave while
    // the question has focus. A chat switch can dispose this editor before the command returns.
    const keep = before && !(command === "/redo" && this.look.restored?.isUntouched(before));
    if (keep) this.beforeAction = before;
    const sent: unknown = this.send?.(command);
    if (keep) void Promise.resolve(sent).finally(() => {
      this.beforeAction = undefined;
      if (!this.getText()) this.setText(before);
    });
  }

  override getExpandedText(): string {
    return this.followUpText ?? super.getExpandedText();
  }

  /** Sends a held line without disturbing whatever draft is in the box now. */
  resend(text: string, pasted = false, mode: WaitingMode = "steer"): boolean {
    const passed = this.actions.submit(text, pasted, mode);
    if (passed === undefined) return false;
    if (typeof passed === "function") return passed() !== false;
    if (mode === "followUp" && this.look.activity.kind !== "idle" && (pasted || !isShell(passed))) void this.sendFollowUp(passed);
    else this.send?.(passed);
    return true;
  }

  /** Pasted text never runs a command. Keys that only came at once may have been typed, and then a command's name alone is the command. */
  private isPasted(text: string): boolean {
    return this.paste.isPasted && !(this.paste.isGuess && isBareName(text));
  }

  private canFollowUp(): boolean {
    if (!this.look.keyFor("app.message.followUp")) return false;
    if (this.look.choosing || this.look.renaming || this.look.question || this.isShowingAutocomplete() || this.look.activity.kind === "idle") return false;
    const text = this.getExpandedText();
    if (!text.trim()) return false;
    const pasted = this.isPasted(text) || (hasCommandHead(text) && !hasCommandHead(this.getText()));
    return pasted || (!hasCommandHead(text) && !isQuitWord(text));
  }

  private sendFollowUp(text: string): unknown {
    if (!this.followUp) return this.send?.(text);
    const previous = this.followUpText;
    this.followUpText = text;
    try {
      return this.followUp();
    } finally {
      this.followUpText = previous;
    }
  }

  private submitFollowUp(): void {
    this.shown = this.getText();
    this.nextMode = "followUp";
    try {
      this["submitValue"]();
    } finally {
      this.nextMode = "steer";
      this.shown = undefined;
    }
  }

  private submit(text: string, forcedPasted = false, forcedMode?: WaitingMode): void {
    const mode = forcedMode ?? this.nextMode;
    this.look.heard();
    const pasted = forcedPasted || this.isPasted(this.shown ?? text) || (hasCommandHead(text) && this.shown !== undefined && !hasCommandHead(this.shown));
    this.paste.reset();
    this.look.restored?.clear();
    if (this.look.renaming) {
      this.actions.submit(text, pasted);
      return this.endRename();
    }
    const button = this.saidButton(text);
    // Nobody answers what they can't see, so the word waits in the box until they can.
    if (button) return button.isLive ? button.press() : this.setText(text);
    const choice = this.look.question;
    if (choice?.freeText && (pasted || !isCommand(text)) && this.isTypedFor(choice)) {
      if (choice.armedAt === undefined) return this.setText(text);
      const reply = this.actions.hideTyped(text).trim();
      if (reply) return choice.replyText(reply);
      return;
    }
    const passed = this.actions.submit(text, pasted, mode);
    if (passed === undefined) return;
    const isInstead = choice?.instead && this.isBegunFor(choice);
    // Pi takes a message in its own time, which its type does not say.
    const sent: unknown =
      typeof passed === "function"
        ? passed()
        : mode === "followUp" && this.look.activity.kind !== "idle" && (pasted || !isShell(passed))
          ? this.sendFollowUp(passed)
          : this.send?.(passed);
    if (sent === false) return this.setText(text);
    if (isInstead && (pasted || !isCommand(text))) choice.overrule(Promise.resolve(sent));
  }

  /** Whether the message in the box was begun with this question in sight. */
  private isBegunFor({ metAt }: OpenQuestion): boolean {
    return metAt !== undefined && this.begunAt !== undefined && this.begunAt >= metAt;
  }

  /** Whether a free-text reply was begun after the question was drawn on screen. */
  private isTypedFor({ seenAt, metAt }: OpenQuestion): boolean {
    const since = seenAt ?? metAt;
    return since !== undefined && this.begunAt !== undefined && this.begunAt >= since;
  }

  /** The button that a yes or a no presses when it is all there is in the message. */
  private saidButton(text: string): { isLive: boolean; press(): void } | undefined {
    const { question } = this.look;
    const index = question && this.isBegunFor(question) ? saidButton(question, text) : undefined;
    return index === undefined ? undefined : { isLive: question!.armedAt !== undefined && Date.now() >= question!.armedAt, press: () => question!.choose(index) };
  }

  /** Pi hands every status here: working, trying again, shortening. We draw them ourselves. */
  override setWorkingStatusIndicator(indicator: Indicator): void {
    if (!indicator) {
      const was = this.look.activity.kind;
      this.look.setActivity({ kind: "idle" });
      if (was === "compacting") this.actions.compacted?.();
      // While an answer waits to be tried again, Pi's own Esc only ends the waiting, and a message in line would go out.
      // Its usual one, back in place now, stops the run and puts that message into the box.
      if (this.isLeavingRetry) this.onEscape?.();
      this.isLeavingRetry = false;
      return;
    }
    const words = () => plain(indicator.renderInBorder(200)).trim();
    if (indicator.kind === "retry") return this.look.setActivity({ kind: "retry", seconds: () => Number(/in (\d+)s/.exec(words())?.[1] ?? 0), reason: this.actions.retryReason() });
    if (indicator.kind !== "working") return this.look.setActivity({ kind: "compacting" });
    const reason = () => (PIS_WORD.test(words()) ? undefined : words().replace(/^[^\p{L}]+/u, ""));
    this.look.setActivity({ kind: "working", waitsFor: reason });
  }

  override setPaddingX(): void {
    super.setPaddingX(0);
  }

  protected override renderTopBorder(_width: number, hidden: number): string {
    this.hidden.above = hidden;
    return "";
  }

  protected override renderBottomBorder(_width: number, hidden: number): string {
    this.hidden.below = hidden;
    return BELOW;
  }

  override render(width: number): string[] {
    const { look } = this;
    if (look.leaving) return [];
    const { paint, bird } = look;
    const lines = super.render(Math.max(8, width - INDENT * 2));
    const below = lines.findIndex((line) => line.startsWith(BELOW));
    let text = lines.slice(1, below).map((line) => paint.text(line));
    this.listTop = below + 1;
    this.popupRows = this.isShowingAutocomplete() ? this.offered().length : 0;
    if (!this.focused) for (const [index, line] of text.entries()) text[index] = line.replace(CURSOR_OPEN, "").replace(CURSOR_CLOSE, "");
    const empty = look.renaming ? fit("A name for this chat", width - INDENT * 2) : look.isHome() || look.choosing ? "Ask anything" : look.question?.placeholder ? fit(look.question.placeholder, width - INDENT * 2) : look.question?.instead ? fit("Or tell me what to do instead", width - INDENT * 2) : "";
    if (empty && this.getText() === "" && this.focused) text[0] = emptyField(paint, empty, "surface");
    look.shell = !look.renaming && isShell(this.getText()) && !this.paste.isPasted;

    const cursor = Math.max(0, text.findIndex((line) => line.includes(CURSOR_MARKER)));
    const seat = this.share(width, text.length);
    // Of a draft that has to give way, the row with the cursor stays.
    const from = seat.text < text.length ? Math.max(0, cursor - seat.text + 1) : 0;
    const more = [this.hidden.above + from, this.hidden.below + text.length - from - seat.text].map((count, index) => (count ? `${"↑↓"[index]} ${count} more` : "")).filter(Boolean).join("  ");
    text = text.slice(from, from + seat.text);
    const box = !seat.hasBox ? [] : paint.colorless ? paint.cushion("surface", text.map((line) => `  ${line}`), width) : boxed(paint, this.line(width), text, width);
    // Where a long draft goes on, said in the lower edge.
    if (more && box.length) box.splice(-1, 1, paint.colorless ? `╰ ${more} ${"─".repeat(Math.max(0, width - more.length - 4))}╯` : paint.solid("surface", ["", `  ${paint.fg("muted", more)}`], width).at(-1)!);
    const above = this.above(width);
    this.textTop = above.length + 1;
    this.textRows = box.length;
    this.textFrom = from;
    look.aboveRows = above.length;
    const { row, col } = look.dock();
    const at = text.findIndex((line) => line.includes(CURSOR_MARKER));
    look.cursor = at < 0 ? undefined : { x: col + INDENT + visibleWidth(text[at]!.slice(0, text[at]!.indexOf(CURSOR_MARKER))), y: row + 2 + at };
    const jump = look.jumpBesideBird?.()?.render(width - bird.zone)[0];
    return box.length ? [...above, bird.line(paint, width, jump), ...box] : above;
  }

  /** Whether the home screen draws the question itself, on its picture. */
  private get isOnPicture(): boolean {
    return this.look.isHome() && this.look.window().fullscreen;
  }

  /**
   * Shares out the window. An open question stands in it whole, and everything else gives way to it, one after the other:
   * the bird, a word in passing, the air in the sheet, the draft, the composer and the foot. Only when it is still too
   * long then, it comes in pages.
   */
  private share(width: number, text: number): Seat {
    const { look } = this;
    const { bird } = look;
    const sit = (seat: Seat): Seat => {
      bird.most = seat.bird;
      look.footing = seat.footing;
      look.footRows = look.foot(width).length;
      look.composerRows = seat.hasBox ? seat.text + EDGES + 1 : 0;
      return seat;
    };
    const usual: Seat = { bird: "home", footing: "whole", air: "around", text, hasBox: true };
    let seat = sit(usual);
    const question = look.choosing ? undefined : look.question;
    const [first = "tiny", ...smaller] = bird.beside(width);
    look.isCovered = Boolean(question || this.popupRows || look.sheets);
    if (look.isCovered) sit((seat = { ...seat, bird: first }));
    look.asked = undefined;
    if (!question) {
      // A long draft in a low window gives way as well, or the row with the cursor would be out of sight.
      const most = Math.max(1, look.window().rows - look.topRows - look.footRows - EDGES - 3);
      return text > most ? sit({ ...seat, text: most }) : seat;
    }
    const answers = this.isAnswering(question);
    const draw = (isCut = false) => {
      // One row of the chat stays, and one is free between it and the sheet.
      const kept = this.isOnPicture ? 0 : seat.air === "none" ? 1 : 2;
      return drawQuestion(look, question, { columns: width - bird.zone, rows: look.dock().row - look.topRows - kept - EDGES, air: seat.air, answers, isCut });
    };
    const givesWay: Partial<Seat>[] = [...smaller.map((size) => ({ bird: size })), { footing: "row" }, { air: "between" }, { air: "none" }, { text: 1 }, ...(this.getText() ? [] : [{ hasBox: false }]), { footing: "none" }];
    let drawn = draw();
    while (!drawn && givesWay.length) {
      sit((seat = { ...seat, ...givesWay.shift() }));
      drawn = draw();
      if (!drawn && question.layout === "list" && seat.air === "none" && seat.text === 1) drawn = draw(true);
    }
    drawn ??= draw(true);
    // Not one row of it fits. It waits for a larger window, and the composer stands as ever.
    if (!drawn) return sit({ ...usual, bird: first });
    const { paint } = look;
    look.asked = { drawn, width: drawn.width, rows: this.isOnPicture && !paint.colorless ? onPicture(paint, drawn.rows, drawn.width) : paint.cushion("sheet", drawn.rows, drawn.width) };
    return seat;
  }

  /** The rows above the composer in a chat: messages that wait and the question, with the bird beside them. */
  private above(width: number): string[] {
    const { look } = this;
    this.waitingAt = [];
    const { bird, asked } = look;
    if (this.isOnPicture || look.choosing) return [];
    const question = asked?.rows ?? [];
    const free = look.dock().row - look.topRows - 2 - (question.length ? question.length + 1 : 0);
    const notes = free > 0 ? this.waiting(width).slice(-free) : [];
    const waiting = notes.length && question.length ? [...notes, "", ...question] : [...notes, ...question];
    const held = bird.stand(waiting, width);
    const isApart = waiting.length > 0 && waiting.length >= bird.rows && look.dock().row - look.topRows > held.length + 1;
    this.waitingAt = notes.map((line, i) => ({
      row: Number(isApart) + held.length - waiting.length + i,
      left: line.search(/\S/), right: width - bird.zone, index: look.queue.length - notes.length + i,
    }));
    const { row, col } = look.dock();
    if (asked) look.askedAt = { x: col, y: row - question.length };
    // Without the full window there is no finished screen to look at.
    if (!look.window().fullscreen) look.arm(asked?.drawn);
    return isApart ? ["", ...held] : held;
  }

  /** The light on the upper edge. As long as what is left of what pays, once that runs low, and always up to the bird. */
  private line(width: number): string {
    const { paint, light, budget, isLow, blend, bird } = this.look;
    const cells = width - 2;
    const lit = !isLow || !budget ? cells : budget.used >= 1 ? 0 : Math.max(LEAST_LIGHT, Math.round(cells * (1 - budget.used)));
    this.look.shine();
    const next = light.next();
    if (next !== undefined) this.look.wake(next);
    const { marks } = bird;
    const key = blend || marks.size ? undefined : `${width}/${lit}/${this.focused}/${light.moment()}`;
    if (key === undefined || key !== this.drawn.key || paint !== this.drawn.paint) this.drawn = { key, paint, line: paint.light(width, lit, light.along(Math.max(1, lit), this.focused), blend, marks) };
    return this.drawn.line;
  }

  /** Messages that wait for the agent, on the side where they will land. */
  private waiting(width: number): string[] {
    const { look } = this;
    const { paint, queue, bird } = look;
    const edge = width - bird.zone;
    return queue.map(({ text, mode }) => {
      const later = mode === "followUp" ? "later" : "";
      const suffix = later ? 2 + later.length : 0;
      const words = fit(oneLine(look.told(text, "")), Math.max(1, Math.floor(edge * 0.75) - 4 - suffix));
      const body = later ? `${paint.fg("soft", words)}  ${paint.fg("muted", later)}` : paint.fg("soft", words);
      return " ".repeat(Math.max(0, edge - visibleWidth(words) - suffix - 4)) + paint.pill("surface", ` ${body} `, "page");
    });
  }

  private isAnswering(question: OpenQuestion): boolean {
    return question.focused || this.getText() === "" || (this.look.restored?.isUntouched(this.getText()) ?? false);
  }

  /** What Pi's list shows now of the commands or files that fit. */
  private offered(): { name: string; words: string; isChosen: boolean }[] {
    const list = this["autocompleteList"];
    if (!list) return [];
    const { startIndex, endIndex } = list["getVisibleRange"]() as { startIndex: number; endIndex: number };
    return (list["filteredItems"] as SelectItem[]).slice(startIndex, endIndex).map(({ label, value, description }, index) => {
      const name = label || value;
      const path = oneLine(description ?? "");
      // A file's full path is kept for opening it. Only its parent belongs beside its name.
      const words = !value.startsWith("@") ? path : path.replaceAll("\\", "/").split("/").slice(0, -1).join("/");
      return { name, words, isChosen: startIndex + index === list["selectedIndex"] };
    });
  }

  private renderPopup(room: number): string[] {
    const { look } = this;
    const { paint } = look;
    const width = Math.min(room, sheetWidth(look));
    const inner = width - INDENT * 2;
    const longest = Math.max(...((this["autocompleteList"]?.["filteredItems"] ?? []) as SelectItem[]).map(({ label, value }) => visibleWidth(label || value)));
    const names = Math.min(NAMES.most, Math.max(NAMES.least - (inner < 40 ? 2 : 0), longest + 2));
    const hasWords = inner - names >= LEAST_WORDS;
    const rows = this.offered().map(({ name, words, isChosen }) => {
      const on = isChosen ? "button" : "sheet";
      const shown = fit(name, hasWords && words ? names - 2 : inner);
      const beside = hasWords && words ? " ".repeat(names - visibleWidth(shown)) + fit(words, inner - names) : "";
      return listRow(paint, paint.fg(name.startsWith("/") ? "typed" : "path", shown, on) + paint.fg(isChosen ? "ink" : "muted", beside, on), isChosen, width);
    });
    return sheet(look, ["", ...rows], width, room);
  }

  private popupMouse(event: TuiMouseEvent) {
    if (event.x >= sheetWidth(this.look)) return undefined;
    if (event.y < 2 && event.type !== "wheel") return undefined;
    const result = super.handleMouse({ ...event, y: event.y - 2 + this.listTop, height: event.height - 1 + this.listTop });
    // The list is a part of the composer. If it took the focus, the next key would be lost.
    return result && { ...result, focus: false };
  }

  override handleMouse(event: TuiMouseEvent) {
    const { asked, aboveRows, bird } = this.look;
    const taken = bird.pointer(event) ?? (asked?.drawn && !this.isOnPicture ? clickQuestion(asked.drawn, event, event.x, event.y - aboveRows + asked.rows.length) : undefined);
    if (taken) return taken;
    if (event.y === aboveRows && event.x < this.look.dock().width - bird.zone) {
      const jump = this.look.jumpBesideBird?.()?.handleMouse?.({ ...event, y: 0 });
      if (jump) return jump;
    }
    if (event.type === "click" && event.button === "left") {
      const hit = this.waitingAt.find(({ row, left, right }) => event.y === row && event.x >= left && event.x < right);
      if (hit) {
        this.actions.changeWaiting(hit.index);
        return { handled: true as const, focus: true, render: true };
      }
    }
    const y = event.y - this.textTop;
    if (y < 0 || y >= this.textRows) return event.type === "click" ? { handled: true as const, focus: true } : undefined;
    return super.handleMouse({ ...event, x: Math.max(0, event.x - INDENT), y: y ? y + this.textFrom : 0, width: Math.max(1, event.width - INDENT * 2) });
  }

  override addToHistory(text: string): void {
    if (!this.look.renaming && !text.startsWith("/robin-")) super.addToHistory(this.look.asTyped(asSaid(text)));
  }

  /** Every way back into the box: a message that waited, one that was taken back, a past prompt. */
  override setText(text: string): void {
    text = asSaid(text);
    this.paste.reset();
    if (typedAtStartup(text)) this.paste.noteInput(text, true);
    else this.paste.noteInsert(text, true);
    super.setText(this.look.asTyped(text));
  }

  /** Up and the past prompts bring the draft back. */
  keepDraft(): void {
    const draft = this.getExpandedText();
    if (!draft.trim()) return;
    this.addToHistory(draft);
    this.actions.remember(draft);
  }

  private clearDraft(): void {
    if ([...this.getExpandedText().trim()].length >= MIN_KEPT_CLEAR) this.keepDraft();
    this.look.restored?.clear();
    this.setText("");
  }

  /** Text before the cursor across all lines, used to tell whether a paste lands at the head. */
  private beforeCursor(): string {
    const { line, col } = this.getCursor();
    const lines = this.getLines();
    return [...lines.slice(0, line), (lines[line] ?? "").slice(0, col)].join("\n");
  }

  private acceptsFiles(): boolean {
    return !this.look.renaming && !this.look.question?.freeText && !isCommand(this.getText());
  }

  /** A pasted path names an attachment. An ordinary sentence containing a path stays a sentence. */
  private drop(text: string): boolean {
    if (!this.acceptsFiles()) return false;
    try {
      const insert = this.pictures.drop(text, this.getText(), process.cwd(), this.actions.mayRead);
      if (!insert) return false;
      const before = this.beforeCursor();
      const after = this.getText().slice(before.length);
      super.insertTextAtCursor(`${/\S$/.test(before) ? " " : ""}${insert}${/^\S/.test(after) ? " " : ""}`);
      this["cancelAutocomplete"]();
      return true;
    } catch {
      this.look.hint(NO_PICTURE, 4500);
      return true;
    }
  }

  override insertTextAtCursor(text: string): void {
    this.paste.noteInsert(text, this.beforeCursor().trim() === "");
    if (PICTURE.test(text)) closePicture(text);
    if (this.drop(text)) return;
    if (PICTURE.test(text)) return this.look.hint(NO_PICTURE, 4500);
    super.insertTextAtCursor(text);
  }

  override handleInput(data: string): void {
    if (this.completedFile) {
      this.completedFile = false;
      // Completion adds a space for the next word. A line range belongs to the path itself.
      if ((decodePrintableKey(data) ?? data) === "#" && this.beforeCursor().endsWith(" ")) this["handleBackspace"]();
    }
    // Two quick Esc over SSH or in tmux arrive as one key, which nothing knows. Where something runs or is open, the
    // first of them has done all there is to do.
    if (data === "\x1b\x1b") {
      const isOnce = this.isShowingAutocomplete() || this.look.choosing || this.look.question !== undefined || this.look.activity.kind !== "idle" || this.look.runsShell();
      this.handleInput("\x1b");
      return isOnce ? undefined : this.handleInput("\x1b");
    }
    if (this.themeKey(data)) return;
    if (this.look.renaming) {
      if (this.look.keys.matches(data, "app.interrupt") || (this.look.keys.matches(data, "tui.input.submit") && !this.getText().trim())) {
        return this.endRename();
      }
      if (this.look.keys.matches(data, "tui.input.submit") && this.isShowingAutocomplete()) this["cancelAutocomplete"]();
    }
    const now = Date.now();
    // An open list takes Tab first, an open question second, and only then does it send for afterwards.
    if (!(this.isShowingAutocomplete() && (this.look.keys.matches(data, "tui.input.tab") || this.look.keys.matches(data, "app.message.followUp")))) {
      if (this.answerKey(data, now)) return;
      if (this.canFollowUp() && this.look.keys.matches(data, "app.message.followUp")) return this.submitFollowUp();
    }
    const printable = decodePrintableKey(data) ?? (data.charCodeAt(0) >= 32 ? data : undefined);
    if (printable !== undefined) this.lastTyped = now;
    // Keys other than letters can open, close or scroll things in the chat.
    else this.look.touch("all");

    if (this.look.keys.matches(data, "app.interrupt") && !this.isShowingAutocomplete()) return this.escape(data, now);
    if (this.look.keys.matches(data, "app.clear")) return this.interrupt(now);
    if (this.look.keys.matches(data, "app.exit") && this.getText() === "") return this.askToQuit(now, this.look.keyFor("app.exit") ?? "ctrl+d");
    if (this.look.keys.matches(data, "robin.mode")) return this.actions.cycleMode();
    // Reading the details helps to answer. Nothing else opens over a question.
    if (this.look.keys.matches(data, "app.tools.expand")) return this.look.view?.toggleLastTurn?.();
    if (this.look.question && this.isOverlayShortcut(data)) return;
    if (this.look.keys.matches(data, "robin.effort")) return this.actions.cycleEffort();
    if (this.look.keys.matches(data, "robin.history")) return this.actions.searchHistory();
    if (this.look.keys.matches(data, "robin.editor")) return this.actions.openEditor();
    if (this.look.keys.matches(data, "robin.commands")) {
      this["cancelAutocomplete"]();
      return this.actions.palette();
    }
    if (this.look.keys.matches(data, "app.message.dequeue") || (data === "\x1bq" && this.look.keys.has("app.message.dequeue", "alt+q"))) return this.actions.changeWaiting(newestWaiting(this.look.queue));
    if (this.look.keys.matches(data, "tui.input.submit") && this.isWrittenInFull()) this["cancelAutocomplete"]();
    const input = normalizeEditingKey(data);
    this.shown = this.getText();
    if (this.shown === "") this.begunAt = now;
    const burst = this.paste.noteInput(input, this.beforeCursor().trim() === "");
    super.handleInput(input);
    this.paste.sync(this.getText(), this.shown, input);
    this.shown = undefined;
    // Ctrl+U and Ctrl+K can clear the last word without a backspace. A visible list would still take Enter.
    if (!this.getText() || burst || this.paste.isPasted) this["cancelAutocomplete"]();
    this.look.restored?.touch(this.getText());
  }

  /** Enter must not replace a finished line range with the path it was typed on, or complete a command twice. */
  private isWrittenInFull(): boolean {
    const text = this.getText();
    if (!this.isShowingAutocomplete()) return false;
    if (ENDS_IN_RANGE.test(this.beforeCursor())) return true;
    if (!text.startsWith("/")) return false;
    const value = (this["autocompleteList"]?.getSelectedItem() as SelectItem | null | undefined)?.value;
    return Boolean(value) && (text.endsWith(` ${value}`) || text === `/${value}`);
  }

  /** While a theme is picked: left and right turn it, Enter or the first letter keeps it. Returns true when the key is used up. */
  private themeKey(data: string): boolean {
    const { look } = this;
    if (!look.choosing) return false;
    if (matchesKey(data, "left") || matchesKey(data, "right") || matchesKey(data, "tab")) look.turnTheme();
    else if (this.look.keys.matches(data, "tui.input.submit")) look.keepTheme(true);
    else if (this.look.keys.matches(data, "app.interrupt")) look.keepTheme(false);
    else {
      if ((decodePrintableKey(data) ?? data).charCodeAt(0) >= 32 || data.startsWith(PASTE)) look.keepTheme(true);
      return false;
    }
    return true;
  }

  private isOverlayShortcut(data: string): boolean {
    const { keys } = this.look;
    return (
      keys.matches(data, "robin.effort") ||
      keys.matches(data, "robin.history") ||
      keys.matches(data, "robin.editor") ||
      keys.matches(data, "robin.commands") ||
      keys.matches(data, "app.message.dequeue") ||
      (data === "\x1bq" && keys.has("app.message.dequeue", "alt+q")) ||
      keys.matches(data, "app.tools.expand")
    );
  }

  /** Keys an open question may take. A sentence being typed always comes first. */
  private answerKey(data: string, now: number): boolean {
    const { question } = this.look;
    if (!question) return false;
    // A new line begins no sentence. ConPTY sends Ctrl+J as LF or, when it is busy, as Ctrl+Enter.
    if (data === "\n" || (!this.getText().trim() && this.look.keys.matches(data, "tui.input.newLine"))) return true;
    const isTab = matchesKey(data, "tab");
    // Nobody answers what they can't see.
    const isSeen = question.armedAt !== undefined;
    if (!this.isAnswering(question)) {
      // What is typed stays where it is until the question is answered.
      if (question.holds && isEnterKey(data) && !isCommand(this.getText()) && !this.saidButton(this.getText())) return true;
      if (!isTab || !isSeen || this.isShowingAutocomplete()) return false;
      question.focused = true;
      this.look.refresh();
      return true;
    }
    if (isEnterKey(data)) {
      if (isSeen && now >= question.armedAt! && now >= this.look.switchedAt && now - this.lastTyped > TYPING_PAUSE) {
        if (question.isMany) question.confirm();
        else question.choose(question.selected);
      }
      return true;
    }
    const key = decodePrintableKey(data) ?? data;
    const isSpace = Boolean(question.isMany && this.getText() === "" && (key === " " || matchesKey(data, "space")));
    const isDigit = Boolean(question.digits && this.getText() === "" && /^[1-4]$/.test(key) && Number(key) - 1 < question.choices.length);
    const isTurn = ["tab", "left", "right", "up", "down"].some((each) => matchesKey(data, each as "tab"));
    // Right after switching chats, hold back keys that turn or answer a waiting question.
    if (this.look.hidden || now < this.look.switchedAt) return isSpace || isDigit || isTurn;
    // Until it is drawn, only the keys that would turn it are held back. Letters and digits begin a sentence.
    if (!isSeen) return isTurn;
    if (isSpace) {
      question.toggle(question.selected);
      return true;
    }
    if (isDigit) {
      const index = Number(key) - 1;
      if (now >= question.armedAt! && now - this.lastTyped > TYPING_PAUSE) {
        if (question.isMany && question.choices[index]?.id !== "decide") {
          question.selected = index;
          question.toggle(index);
        } else question.choose(index);
      }
      return true;
    }
    if (!turnQuestion(question, data)) {
      if (!this.look.keys.matches(data, "robin.mode") && !this.isOverlayShortcut(data)) question.focused = false;
      return false;
    }
    this.look.refresh();
    return true;
  }

  private escape(data: string, now: number): void {
    const { question, activity } = this.look;
    if (this.look.hidden || ((question || activity.kind !== "idle" || this.look.runsShell()) && now < this.look.switchedAt)) return;
    // A question that does not block a running tool (such as stopping before a switch) closes without stopping the work.
    if (question && (activity.kind === "idle" || !question.blocks)) return question.armedAt === undefined ? undefined : question.answer(undefined);
    const wasIdle = activity.kind === "idle" && !question && !this.look.runsShell();
    const hadText = this.getText() !== "";
    const isRestored = this.look.restored?.isUntouched(this.getText()) ?? false;
    if (activity.kind !== "idle" || question) this.actions.stopping();
    this.isLeavingRetry = activity.kind === "retry";
    // Pi would empty a box that begins with "!" at the first press.
    if (!wasIdle || !hadText) super.handleInput(data);
    if (!wasIdle) return void (this.lastEscape = 0);
    if (now - this.lastEscape > DOUBLE_PRESS) return void (this.lastEscape = now);
    this.lastEscape = 0;
    if (hadText && !isRestored) this.clearDraft();
    else this.actions.takeBack();
  }

  /** Opens the list of commands, as typing "/" does. */
  offerCommands(): void {
    this.setText("");
    super.handleInput("/");
  }

  private interrupt(now: number): void {
    const { question, activity } = this.look;
    if (this.look.hidden || ((question || activity.kind !== "idle" || this.look.runsShell()) && now < this.look.switchedAt)) return;
    if (activity.kind !== "idle" || this.look.runsShell()) {
      if (activity.kind !== "idle") this.actions.stopping();
      this.isLeavingRetry = activity.kind === "retry";
      return void this.onEscape?.();
    }
    if (this.getText() !== "") return this.clearDraft();
    this.askToQuit(now, this.look.keyFor("app.clear") ?? "ctrl+c");
  }

  private askToQuit(now: number, key: string): void {
    if (now - this.lastQuit < QUIT_PRESS) return this.actions.quit();
    this.lastQuit = now;
    this.look.hint(`Press ${key} again to quit`, QUIT_PRESS);
  }
}
