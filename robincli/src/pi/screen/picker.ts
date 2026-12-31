/** Lists to choose from, and read-only sheets. */
import type { ExtensionUIContext, KeybindingsManager } from "@earendil-works/pi-coding-agent";
import { type Component, CURSOR_MARKER, decodePrintableKey, type Focusable, fuzzyFilter, matchesKey, renderFakeCursor, type TUI, type TuiMouseEvent, visibleWidth } from "@earendil-works/pi-tui";
import type { Look } from "./look.ts";
import type { Paint } from "./paint.ts";
import { EDGES, INDENT, listEdge, listRow, sheet, sheetRoom, sheetWidth } from "./sheet.ts";
import { ends, fit, fitEnd, oneLine, plain, wrapEven } from "./text.ts";

type Choice<T> = {
  value: T;
  label: string;
  /** Stands behind the label, quieter, and stays when that has to be cut. */
  end?: string;
  /** Stands at the end of the row, as plain to read as the label. */
  says?: string;
  /** Behind that, quieter. In a narrow window it leaves its room to the label when there is a `says`. */
  hint?: string;
  /** Shown at the end of the row only while it is lit, muted. Of several, the last one that leaves room for the label. */
  lit?: string | readonly string[];
  current?: boolean;
  /** Searched as well, but not shown. In small letters. */
  also?: string;
};

type PickOptions<T> = {
  title: string;
  /** A word at the other end of its row, where there is room for it, until a search is begun. Of several the last one that has room. */
  beside?: string | readonly string[];
  /** Stands in the search field of a long list, instead of the title. Of several the last one that has room. */
  search?: string | readonly string[];
  /** What is typed is not only searched but can become something: these choices stand below what it finds. The title keeps its row then, and the field has its own. */
  typed?: (query: string) => Choice<T>[];
  choices: Choice<T>[];
  /** Which of them is lit first, when it is not the current one. */
  selected?: number | undefined;
  /** Stands in the search field from the start. */
  query?: string;
  /** Shown when there is nothing to choose from. */
  empty?: string;
};

/** What fits a search, in the order Pi's own list of chats has: the words in the label, the words in the rest, then letters scattered over a label. */
export function matching<T>(choices: Choice<T>[], query: string): Choice<T>[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return choices;
  const has = (text = "") => words.every((word) => text.includes(word));
  const loose = fuzzyFilter(choices, query, (choice) => choice.label);
  return [...new Set([...loose.filter(({ label }) => has(label.toLowerCase())), ...choices.filter(({ also }) => has(also)), ...loose])];
}

/** Only what has every word. Letters scattered over a label would stand between a person and what they typed. */
const holding = <T>(choices: Choice<T>[], query: string): Choice<T>[] => {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return choices.filter(({ label, also = "" }) => words.every((word) => label.toLowerCase().includes(word) || also.includes(word)));
};

const MOST_ROWS = 14;
const LEAST_ROWS = 3;
/** Long lists show the search field right away; short ones keep their title until you type. */
const SEARCH_FROM = 9;
/** Columns of a row from which on a third part has room beside the label. */
const THREE_PARTS = 40;

class Picker<T> implements Component, Focusable {
  focused = false;
  private query: string;
  private matches: Choice<T>[];
  private selected: number;
  private first = 0;
  private listTop = 0;
  private visible = 1;
  private readonly look: Look;
  private readonly options: PickOptions<T>;
  private readonly keys: KeybindingsManager;
  private readonly tui: TUI;
  private readonly done: (value: T | undefined) => void;

  constructor(tui: TUI, look: Look, keys: KeybindingsManager, options: PickOptions<T>, done: (value: T | undefined) => void) {
    this.tui = tui;
    this.look = look;
    this.keys = keys;
    this.options = options;
    this.done = done;
    this.query = options.query ?? "";
    this.matches = this.found();
    this.selected = Math.max(0, options.selected ?? this.matches.findIndex((choice) => choice.current));
  }

  private found(): Choice<T>[] {
    const { choices, typed } = this.options;
    if (!typed) return matching(choices, this.query);
    return this.query.trim() ? [...holding(choices, this.query), ...typed(this.query)] : choices;
  }

  private get showsField() {
    return Boolean(this.options.typed || this.options.choices.length >= SEARCH_FROM || this.query);
  }

  invalidate(): void {}

  render(room: number): string[] {
    const { paint } = this.look;
    const width = Math.min(room, sheetWidth(this.look));
    const inner = width - INDENT * 2;
    const rows = this.matches;
    // Full height from the start, so the sheet doesn't jump while you type.
    const { typed } = this.options;
    // At home the empty row over the title already supplies the top edge.
    const available = this.look.dock().row - this.look.topRows - (this.look.isHome() ? 5 : 6);
    const name = this.showsField && !typed ? [] : titleRows(this.options.title, inner, available - Math.min(this.options.choices.length, MOST_ROWS));
    const least = typed ? Math.min(this.options.choices.length, 1) + LEAST_ROWS : 1;
    this.visible = Math.max(1, Math.min(Math.max(this.options.choices.length, least), MOST_ROWS, Math.max(LEAST_ROWS, available - Math.max(1, name.length + (typed ? 2 : 0)))));
    this.selected = Math.max(0, Math.min(this.selected, rows.length - 1));
    this.first = Math.max(0, Math.min(this.first, rows.length - this.visible));
    if (this.selected < this.first) this.first = this.selected;
    if (this.selected >= this.first + this.visible) this.first = this.selected - this.visible + 1;

    const cursor = (letter: string) => (this.focused ? CURSOR_MARKER : "") + renderFakeCursor(letter);
    const besides = [this.options.beside ?? ""].flat();
    const beside = besides.findLast((words) => words.length + visibleWidth(name[0] ?? "") + 2 <= inner) ?? besides[0]!;
    const texts = [this.options.search ?? this.options.title].flat();
    // Beside the longest count, so it stays the same while the list moves.
    const { length } = this.options.choices;
    const count = length > this.visible ? `  ↓ ${length} more`.length : 0;
    const search = texts.findLast((words) => words.length + count <= inner) ?? texts[0]!;
    const field = this.query ? paint.fg("ink", fitEnd(this.query, inner - 1), "sheet") + cursor(" ") : cursor(paint.fg("muted", search.slice(0, 1), "sheet")) + paint.fg("muted", search.slice(1), "sheet");
    // A list that goes on looks like one that ends there, so it says where the rest is.
    const below = rows.length - this.first - this.visible;
    const more = below > 0 ? `↓ ${below} more` : this.first ? `↑ ${this.first} more` : "";
    const both = [beside, more].filter(Boolean).join("  ");
    const right = this.query || search.length + both.length + 2 > inner ? more : both;
    const searched = `  ${ends(field, paint.fg("muted", typed ? more : right, "sheet"), inner)}`;
    const head = typed ? [...title(paint, name, beside, inner), "", searched, ""] : [...(this.showsField ? [searched] : title(paint, name, right, inner)), ""];
    head.unshift("");
    this.listTop = head.length + listEdge(this.look);
    // The mark of the current one has a column of its own, so what stands at the end of the rows stays in line.
    const isMarked = this.options.choices.some(({ current }) => current);
    const list = rows.slice(this.first, this.first + this.visible).map((choice, index) => {
      const chosen = this.first + index === this.selected;
      const on = chosen ? "button" : "sheet";
      const words = chosen ? "ink" : "soft";
      const hint = choice.says && inner < THREE_PARTS ? "" : choice.hint;
      const end = choice.end ? ` ${choice.end}` : "";
      const lits = chosen && choice.lit !== undefined ? [choice.lit].flat().filter(Boolean) : [];
      const labelText = oneLine(choice.label);
      const endWidth = visibleWidth(end);
      const lit = lits.findLast((extra) => {
        const quiet = [hint, extra].filter(Boolean).join("  ");
        const tailWidth = visibleWidth([choice.says, quiet, choice.current ? "✓" : quiet && isMarked ? " " : ""].filter(Boolean).join("  "));
        // A price is useful only when you can still tell which version it buys.
        return visibleWidth(labelText) + endWidth + tailWidth + 2 <= inner;
      });
      const quiet = [hint, lit].filter(Boolean).join("  ");
      const tail = [
        choice.says && paint.fg(words, choice.says, on),
        quiet && paint.fg("muted", quiet, on),
        choice.current ? paint.fg("good", "✓", on) : quiet && isMarked ? paint.fg("muted", " ", on) : "",
      ].filter(Boolean).join("  ");
      const label = fit(labelText, inner - (tail ? visibleWidth(tail) + 2 : 0) - endWidth);
      return listRow(paint, ends(paint.fg(words, label, on) + (end && paint.fg("muted", end, on)), tail, inner), chosen, width);
    });
    if (rows.length === 0) list.push(`  ${paint.fg("muted", this.query ? "No match" : (this.options.empty ?? "Nothing here yet"), "sheet")}`);
    while (list.length < this.visible) list.push("");
    return sheet(this.look, [...head, ...list], width, room);
  }

  private move(step: number): void {
    const count = this.matches.length;
    if (count) this.selected = (this.selected + step + count) % count;
  }

  handleInput(data: string): void {
    const is = (id: Parameters<KeybindingsManager["matches"]>[1]) => this.keys.matches(data, id);
    if (is("tui.select.cancel") || data === "\x1b\x1b") return this.done(undefined);
    if (is("tui.select.confirm")) return this.done(this.matches[this.selected]?.value);
    if (is("tui.select.up")) this.move(-1);
    else if (is("tui.select.down")) this.move(1);
    else if (is("tui.select.pageUp")) this.selected = Math.max(0, this.selected - this.visible);
    else if (is("tui.select.pageDown")) this.selected += this.visible;
    else {
      const pasted = /^\x1b\[200~([\s\S]*)\x1b\[201~$/.exec(data)?.[1];
      const typed = (pasted === undefined ? undefined : oneLine(pasted)) ?? decodePrintableKey(data) ?? (data.charCodeAt(0) >= 32 && !data.startsWith("\x7f") ? data : undefined);
      if (matchesKey(data, "backspace") || matchesKey(data, "shift+backspace")) this.query = [...this.query].slice(0, -1).join("");
      else if (matchesKey(data, "ctrl+u")) this.query = "";
      else if (matchesKey(data, "ctrl+w") || matchesKey(data, "alt+backspace")) this.query = this.query.trimEnd().replace(/\S+$/, "");
      else if (typed) this.query += typed;
      else return;
      this.matches = this.found();
      this.selected = this.first = 0;
    }
    this.tui.requestRender();
  }

  handleMouse(event: TuiMouseEvent) {
    if (event.type === "wheel" && event.wheelDelta) {
      this.selected = Math.max(0, Math.min(this.matches.length - 1, this.selected + Math.sign(event.wheelDelta)));
      return { handled: true, render: true };
    }
    const index = this.first + event.y - this.listTop;
    if (event.type !== "click" || event.button !== "left" || event.y < this.listTop || event.x >= sheetWidth(this.look) || !this.matches[index]) return undefined;
    this.done(this.matches[index]?.value);
    return { handled: true };
  }
}

/** What a sheet is about, whole. Only where the window has no room for it, its end is cut. */
function titleRows(words: string, width: number, room: number): string[] {
  const rows = wrapEven(words, width);
  const most = Math.max(1, room);
  return rows.length > most ? [...rows.slice(0, most - 1), fit(rows.slice(most - 1).join(" "), width)] : rows;
}

const title = (paint: Paint, rows: readonly string[], beside: string, width: number) => rows.map((words, index) => `  ${ends(`\x1b[1m${paint.fg("ink", words, "sheet")}\x1b[22m`, index ? "" : paint.fg("muted", beside, "sheet"), width)}`);

/** Opens a sheet on top of the composer, where every sheet opens. */
export async function cover<T>(ui: ExtensionUIContext, look: Look, make: Make<T>): Promise<T> {
  /** A sheet that has no room above the composer lies over it as well. */
  let isAlone = false;
  let bottom = 0;
  look.sheets++;
  try {
    return await ui.custom<T>(
      (tui, _theme, keys, done) => {
        const part = make(tui, keys, done);
        const { render } = part;
        part.render = (width) => {
          const rows = render.call(part, width);
          const { row } = look.dock();
          const { rows: high } = look.window();
          // Its width was asked for before its rows, so a change of the two takes one more frame.
          const was = isAlone;
          const top = look.topRows;
          isAlone = rows.length > row - top;
          // It covers the composer then, and the foot only if it must, because the way to stop stands there.
          const foot = high - row - look.composerRows;
          bottom = rows.length <= high - top - foot ? foot : 0;
          if (isAlone !== was) look.wake(1);
          if (!isAlone) return rows;
          // Nothing of what it covers looks out beside or below it.
          const covered = high - row - bottom;
          return [...rows, ...Array<string>(Math.max(0, covered - rows.length)).fill("")].map((line) => line + " ".repeat(Math.max(0, width - visibleWidth(line))));
        };
        return part;
      },
      // Read on every frame, so the sheet follows a resize.
      {
        overlay: true,
        overlayOptions: {
          anchor: "bottom-left",
          get width() {
            return isAlone ? look.dock().width : sheetRoom(look);
          },
          get margin() {
            return { bottom: isAlone ? bottom : look.window().rows - look.dock().row, left: look.dock().col };
          },
        },
      },
    );
  } finally {
    look.sheets--;
    look.refresh();
  }
}

/** What makes a sheet, once there is a place for it. */
type Make<T> = (tui: TUI, keys: KeybindingsManager, done: (value: T) => void) => Component;
export type Open = <T>(make: Make<T>) => Promise<T>;

/** Sheets that follow each other in one place. The last one stays until the next one is there, so the screen never shows through between them. */
export function inTurn(ui: ExtensionUIContext, look: Look, run: (open: Open) => Promise<void>): Promise<void> {
  return cover<void>(ui, look, (tui, keys, done) => {
    let part: (Component & Partial<Focusable>) | undefined;
    const host: Component & Focusable = {
      focused: false,
      invalidate() {},
      render(width) {
        if (part) part.focused = host.focused;
        return part?.render(width) ?? [];
      },
      handleInput: (data) => part?.handleInput?.(data),
      handleMouse: (event) => part?.handleMouse?.(event),
    };
    const open: Open = (make) =>
      new Promise((resolve) => {
        part = make(tui, keys, resolve);
        tui.requestRender();
      });
    void run(open).finally(done);
    return host;
  });
}

export const list = <T>(look: Look, options: PickOptions<T>): Make<T | undefined> => (tui, keys, done) => new Picker(tui, look, keys, options, done);

/** A list to choose from. Resolves undefined on Esc. */
export const pick = <T>(ui: ExtensionUIContext, look: Look, options: PickOptions<T>): Promise<T | undefined> => cover(ui, look, list(look, options));

export const words = (look: Look, name: string, beside: string, rows: (width: number) => string[]): Make<void> => (_tui, _keys, done) => ({
  invalidate() {},
  render(room) {
    const width = Math.min(room, sheetWidth(look));
    const inner = width - INDENT * 2;
    const lines = rows(inner).flatMap((line) => wrapEven(line, inner));
    const available = look.dock().row - look.topRows - EDGES;
    const head = ["", ...title(look.paint, titleRows(name, inner, available - 2 - lines.length), beside, inner)];
    // Give all the bars the same spacing, even when only one more row is needed.
    const body = head.length + 1 + lines.length <= available ? lines : lines.filter((line) => plain(line).trim());
    if (head.length + body.length < available) head.push("");
    return sheet(look, [...head, ...body.map((line) => `  ${line}`)], width, room);
  },
  handleInput: () => done(),
});

/** Read-only rows in the same sheet, with a word beside the title. Any key closes it. */
export const show = (ui: ExtensionUIContext, look: Look, name: string, beside: string, rows: (width: number) => string[]): Promise<void> => cover(ui, look, words(look, name, beside, rows));
