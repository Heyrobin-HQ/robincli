/**
 * What runs beside the chat (FORM.md §7):
 * - The line over the box: `▸ 2 running   npm run dev, npm test`, clickable.
 * - `/jobs` (also `/bg`, `/tasks`): unified list of background commands and helpers.
 * - Output viewer: full reading-column height (same as `/diff`), follows live at end, scrolls cleanly up to 50 MB+.
 */
import type { ExtensionUIContext, KeybindingsManager } from "@earendil-works/pi-coding-agent";
import { type Component, CURSOR_MARKER, decodePrintableKey, matchesKey, renderFakeCursor, type TUI, type TuiMouseEvent, visibleWidth } from "@earendil-works/pi-tui";
import { visible } from "../../tools/claude.ts";
import { type CommandJob, formatDuration, type HelperJob, type JobItem, type JobsRegistry, LogWindow } from "../jobs.ts";
import type { Look } from "./look.ts";
import { cover } from "./picker.ts";
import { EDGES, INDENT, type KeyHint, keyLine, listEdge, listRow, sheet, sheetWidth } from "./sheet.ts";
import { ends, fit, fitEnd, oneLine, wrap } from "./text.ts";

const MOVABLE = Symbol.for("pi-background.movable");
const MOVE_KEY = Symbol.for("pi-background.moveKey");
const MOST_ROWS = 14;
const LEAST_ROWS = 3;
const STATUS_WIDTH = 7; // "running".length and "stopped".length

const exit: KeyHint = ["esc", "close"];

const statusInkOf = (item: JobItem, chosen: boolean): "bad" | "ink" | "soft" | "muted" =>
  item.status === "failed" ? "bad" : item.status === "running" ? (chosen ? "ink" : "soft") : "muted";

const detailOf = (look: Look, item: JobItem): string => {
  if (item.kind === "helper" && item.status === "running" && item.doing) return oneLine(visible(look.told(item.doing, "")));
  return formatDuration((item.ended ?? Date.now()) - item.started);
};

// ---- line over the box ----------------------------------------------------------------------------------------------

/** Widget above the composer showing running jobs and the ctrl+b background hint when available. */
export function createJobsWidget(tui: TUI, look: Look, registry: JobsRegistry, open: () => void): Component & { dispose(): void } {
  let hasBar = false;
  let timer: NodeJS.Timeout | undefined;
  const syncTimer = () => {
    if (registry.running().length > 0) {
      timer ??= setInterval(() => { if (!look.hidden) tui.requestRender(); }, 1000);
      timer.unref();
    } else if (timer) {
      clearInterval(timer);
      timer = undefined;
    }
  };
  const unsubscribe = registry.subscribe(() => {
    syncTimer();
    look.refresh();
  });
  syncTimer();

  return {
    dispose() {
      unsubscribe();
      if (timer) clearInterval(timer);
      timer = undefined;
    },
    invalidate() {},
    handleMouse(event: TuiMouseEvent) {
      if (event.type !== "click" || event.button !== "left" || !hasBar || event.y !== 0) return undefined;
      open();
      return { handled: true };
    },
    render(width: number): string[] {
      const { paint } = look;
      const live = registry.running();
      const lines: string[] = [];
      hasBar = live.length > 0;
      if (live.length > 0) {
        const lead = `${paint.fg("muted", "▸", "page")} ${paint.fg("muted", `${live.length} running`, "page")}`;
        const gap = width >= 40 ? "   " : "  ";
        const room = width - visibleWidth(lead) - gap.length;
        const names = live.map((item) => oneLine(visible(look.told(item.kind === "command" ? item.label : item.barName, "")))).join(", ");
        const tail = room > 2 ? gap + paint.fg("typed", fit(names, room), "page") : "";
        lines.push(lead + tail);
      }
      const hinted = (globalThis as Record<symbol, unknown>)[MOVABLE] as Map<string, () => void> | undefined;
      const keyFn = (globalThis as Record<symbol, unknown>)[MOVE_KEY] as (() => string | undefined) | undefined;
      const key = keyFn?.() ?? "ctrl+b";
      if (hinted && hinted.size > 0 && key) {
        lines.push(`  ${paint.fg("ink", key, "page")}${paint.fg("muted", fit(" to run in background", Math.max(0, width - 2 - key.length)), "page")}`);
      }
      return lines;
    },
  };
}

// ---- /jobs flow (list sheet <-> full-height output viewer) ----------------------------------------------------------

const openSheets = new WeakSet<Look>();

/** Opens /jobs (or jumps directly to `wanted` job id). Guarded so clicks never stack two sheets. */
export async function openJobs(ui: ExtensionUIContext, look: Look, registry: JobsRegistry, wanted = ""): Promise<void> {
  if (openSheets.has(look)) return;
  const trimmed = wanted.trim();
  const killMatch = /^kill\s+(\S+)$/i.exec(trimmed);
  if (killMatch) {
    const id = killMatch[1]!.toLowerCase().replace(/^(\d+)$/, "bg$1");
    const target = registry.get(id);
    if (!target) return look.hint(`There is no job ${killMatch[1]}.`);
    if (target.status !== "running") return look.hint(`${target.label} is already ${target.status}.`);
    target.stop();
    return look.hint(`Stopped ${target.label}.`);
  }
  const directId = trimmed ? trimmed.toLowerCase().replace(/^(\d+)$/, "bg$1") : "";
  let current = directId ? registry.get(directId) : undefined;
  if (directId && !current) return look.hint(`There is no job ${trimmed}.`);

  openSheets.add(look);
  const cursor: JobCursor = { query: "", first: 0 };
  try {
    for (;;) {
      if (!current) {
        const picked = await openJobsList(ui, look, registry, cursor);
        if (!picked) return;
        current = registry.get(picked);
        if (!current) return;
      }
      const action = await openJobViewer(ui, look, registry, current, !directId);
      if (action !== "back") return;
      current = undefined;
    }
  } finally {
    look.sheetFooter = undefined;
    openSheets.delete(look);
    look.refresh();
  }
}

// ---- Running list sheet ---------------------------------------------------------------------------------------------

type JobCursor = { query: string; first: number; id?: string };

function openJobsList(ui: ExtensionUIContext, look: Look, registry: JobsRegistry, cursor: JobCursor): Promise<string | undefined> {
  return cover<string | undefined>(ui, look, (tui, keys, done) => new JobsList(tui, look, keys, registry, done, cursor));
}

class JobsList implements Component {
  private query = "";
  private selectedId: string | undefined;
  private selected = 0;
  private first = 0;
  private listTop = 2;
  private visible = 1;
  private readonly tui: TUI;
  private readonly look: Look;
  private readonly keys: KeybindingsManager;
  private readonly registry: JobsRegistry;
  private readonly done: (id: string | undefined) => void;
  private readonly unsubscribe: () => void;
  private readonly timer: NodeJS.Timeout;

  constructor(tui: TUI, look: Look, keys: KeybindingsManager, registry: JobsRegistry, done: (id: string | undefined) => void, cursor: JobCursor) {
    this.tui = tui;
    this.look = look;
    this.keys = keys;
    this.registry = registry;
    this.done = (id) => {
      if (id) Object.assign(cursor, { id, query: this.query, first: this.first });
      done(id);
    };
    this.query = cursor.query;
    this.first = cursor.first;
    this.selectedId = cursor.id ?? registry.all()[0]?.id;
    look.sheetFooter = (w) => this.footer(w);
    this.unsubscribe = registry.subscribe(() => this.tui.requestRender());
    this.timer = setInterval(() => {
      if (!this.look.hidden && this.registry.running().length > 0) this.tui.requestRender();
    }, 1000);
    this.timer.unref();
  }

  dispose(): void {
    this.unsubscribe();
    clearInterval(this.timer);
  }

  invalidate(): void {}

  private items(): JobItem[] {
    const words = this.query.toLowerCase().split(/\s+/).filter(Boolean);
    const list = this.registry.all().filter((item) => {
      if (!words.length) return true;
      const label = `${item.id} ${this.look.told(item.label, "")} ${item.status}`.toLowerCase();
      return words.every((word) => label.includes(word));
    });
    if (!list.length) {
      this.selected = 0;
      this.selectedId = undefined;
      return list;
    }
    const found = this.selectedId ? list.findIndex((item) => item.id === this.selectedId) : -1;
    if (found >= 0) this.selected = found;
    else this.selected = Math.max(0, Math.min(this.selected, list.length - 1));
    this.selectedId = list[this.selected]!.id;
    return list;
  }

  private footer(width: number): string {
    const selected = this.items()[this.selected];
    const stop = this.query ? "ctrl+x" : "x";
    if (!selected) return keyLine(this.look.paint, width, [exit]);
    const read: KeyHint = ["enter", "read"];
    const cancel: KeyHint = [stop, "stop"];
    return selected.status === "running" ? keyLine(this.look.paint, width, [read, cancel, exit], [cancel, exit], [exit])
      : keyLine(this.look.paint, width, [read, exit], [exit]);
  }

  render(room: number): string[] {
    const { paint } = this.look;
    const width = Math.min(room, sheetWidth(this.look));
    const inner = Math.max(1, width - INDENT * 2);
    const items = this.items();

    const top = [""];
    const most = Math.max(LEAST_ROWS, this.look.dock().row - this.look.topRows - 5 - top.length);
    this.visible = Math.max(1, Math.min(Math.max(items.length, 1), MOST_ROWS, most));
    this.first = Math.max(0, Math.min(this.first, items.length - this.visible));
    if (this.selected < this.first) this.first = this.selected;
    if (this.selected >= this.first + this.visible) this.first = this.selected - this.visible + 1;

    const below = items.length - this.first - this.visible;
    const more = below > 0 ? `↓ ${below} more` : this.first > 0 ? `↑ ${this.first} more` : "";
    const title = this.query
      ? paint.fg("ink", fitEnd(this.query, Math.max(1, inner - visibleWidth(more) - 3)), "sheet") + CURSOR_MARKER + renderFakeCursor(" ")
      : `\x1b[1m${paint.fg("ink", "Running", "sheet")}\x1b[22m`;
    const head = `  ${ends(title, paint.fg("muted", more, "sheet"), inner)}`;
    this.listTop = 2 + top.length + listEdge(this.look);

    const gap = inner >= 48 ? "   " : "  ";
    const list = items.slice(this.first, this.first + this.visible).map((item, offset) => {
      const chosen = this.first + offset === this.selected;
      const on = chosen ? "button" : "sheet";
      const words = chosen ? "ink" : "soft";
      const status = item.status.padStart(STATUS_WIDTH);
      const statusText = paint.fg(statusInkOf(item, chosen), status, on);
      const rawDetail = detailOf(this.look, item);
      const full = oneLine(visible(this.look.told(item.label, "")));
      const agent = item.kind === "helper" && item.agent && item.status === "running" ? oneLine(visible(this.look.told(item.agent, ""))) : undefined;
      const room = inner - STATUS_WIDTH - gap.length - 2;
      const short = agent && visibleWidth(full) + visibleWidth(rawDetail) > room ? agent : full;
      const detailRoom = inner >= 24 ? Math.max(6, Math.floor(inner * 0.36), room - visibleWidth(short)) : 0;
      const detail = detailRoom > 0 && rawDetail ? paint.fg("muted", fit(rawDetail, detailRoom), on) : "";
      const tail = detail ? `${detail}${gap}${statusText}` : statusText;
      const labelRoom = Math.max(4, inner - visibleWidth(tail) - 2);
      const label = fit(short, labelRoom);
      return listRow(paint, ends(paint.fg(words, label, on), tail, inner), chosen, width);
    });
    if (!items.length) list.push(`  ${paint.fg("muted", this.query ? "No matches." : "Nothing running in this chat.", "sheet")}`);
    return sheet(this.look, [...top, head, "", ...list], width, room);
  }

  private move(delta: number): void {
    const items = this.items();
    if (!items.length) return;
    this.selected = (this.selected + delta + items.length) % items.length;
    this.selectedId = items[this.selected]!.id;
  }

  handleInput(data: string): void {
    const is = (id: Parameters<KeybindingsManager["matches"]>[1]) => this.keys.matches(data, id);
    if (is("tui.select.cancel") || data === "\x1b\x1b" || matchesKey(data, "ctrl+c")) return this.done(undefined);
    const items = this.items();
    const current = items[this.selected];
    if (is("tui.select.confirm")) return current ? this.done(current.id) : undefined;
    if (((!this.query && (data === "x" || data === "X")) || matchesKey(data, "ctrl+x")) && current?.status === "running") {
      current.stop();
      this.tui.requestRender();
      return;
    }
    if (is("tui.select.up")) this.move(-1);
    else if (is("tui.select.down")) this.move(1);
    else if (is("tui.select.pageUp") && items.length) {
      this.selected = Math.max(0, this.selected - this.visible);
      this.selectedId = items[this.selected]!.id;
    } else if (is("tui.select.pageDown") && items.length) {
      this.selected = Math.min(items.length - 1, this.selected + this.visible);
      this.selectedId = items[this.selected]!.id;
    } else if (matchesKey(data, "home") || matchesKey(data, "ctrl+home")) {
      if (items.length) {
        this.selected = 0;
        this.selectedId = items[0]!.id;
      }
    } else if (matchesKey(data, "end") || matchesKey(data, "ctrl+end")) {
      if (items.length) {
        this.selected = items.length - 1;
        this.selectedId = items[this.selected]!.id;
      }
    } else {
      const pasted = /^\x1b\[200~([\s\S]*)\x1b\[201~$/.exec(data)?.[1];
      const typed = pasted ?? decodePrintableKey(data) ?? (data.charCodeAt(0) >= 32 && data !== "\x7f" ? data : undefined);
      if (is("tui.editor.deleteCharBackward")) this.query = Array.from(new Intl.Segmenter().segment(this.query), (part) => part.segment).slice(0, -1).join("");
      else if (is("tui.editor.deleteToLineStart")) this.query = "";
      else if (matchesKey(data, "ctrl+w")) this.query = this.query.trimEnd().replace(/\S+$/, "");
      else if (typed) this.query = (this.query + visible(typed.replace(/\s+/g, " "))).slice(0, 512);
      else return;
      this.selectedId = undefined;
      this.selected = this.first = 0;
    }
    this.tui.requestRender();
  }

  handleMouse(event: TuiMouseEvent) {
    const items = this.items();
    if (event.type === "wheel" && event.wheelDelta && items.length) {
      this.selected = Math.max(0, Math.min(items.length - 1, this.selected + Math.sign(event.wheelDelta)));
      this.selectedId = items[this.selected]!.id;
      return { handled: true, render: true };
    }
    const index = this.first + event.y - this.listTop;
    if (event.type !== "click" || event.button !== "left" || event.y < this.listTop || event.x >= sheetWidth(this.look) || !items[index]) return undefined;
    this.done(items[index]!.id);
    return { handled: true };
  }
}

// ---- Full-height output viewer sheet (same height as /diff) ---------------------------------------------------------

function openJobViewer(ui: ExtensionUIContext, look: Look, registry: JobsRegistry, item: JobItem, canBack: boolean): Promise<"back" | "close"> {
  look.sheets++;
  return ui
    .custom<"back" | "close">((tui, _theme, keys, done) => new JobViewer(tui, look, keys, registry, item, canBack, done), {
      overlay: true,
      overlayOptions: {
        anchor: "bottom-left",
        get width() {
          return look.dock().width;
        },
        get margin() {
          const { fullscreen } = look.window();
          return { bottom: (fullscreen ? 1 : 0) + look.footRows, left: look.dock().col };
        },
      },
    })
    .finally(() => {
      look.sheets--;
      look.refresh();
    });
}

class JobViewer implements Component {
  private readonly tui: TUI;
  private readonly look: Look;
  private readonly keys: KeybindingsManager;
  private readonly item: JobItem;
  private readonly canBack: boolean;
  private readonly done: (action: "back" | "close") => void;
  private readonly unsubscribe: () => void;
  private readonly logWindow: LogWindow | undefined;
  private timer: NodeJS.Timeout | undefined;
  private following = true;
  private scrollTop = 0;
  /** First visible row of each source line after wrapping, plus an end sentinel. */
  private starts: number[] = [];
  private bodyHeight = 10;
  private revision = 0;
  private cache: { rev: number; width: number; paint: unknown; rows: string[] } = { rev: -1, width: -1, paint: undefined, rows: [] };

  constructor(tui: TUI, look: Look, keys: KeybindingsManager, registry: JobsRegistry, item: JobItem, canBack: boolean, done: (action: "back" | "close") => void) {
    this.tui = tui;
    this.look = look;
    this.keys = keys;
    this.item = item;
    look.sheetFooter = (w) => this.footer(w);
    this.canBack = canBack;
    this.done = done;
    if (item.kind === "command") {
      this.logWindow = new LogWindow(item.log, item.identity);
      this.logWindow.openTail();
    }
    this.unsubscribe = registry.subscribe(() => {
      this.onUpdate();
      this.tui.requestRender();
    });
    this.syncTimer();
  }

  private syncTimer(): void {
    if (this.item.status === "running") {
      this.timer ??= setInterval(() => {
        if (this.look.hidden) return;
        this.onUpdate();
        this.tui.requestRender();
      }, 250);
      this.timer.unref();
    } else if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  private onUpdate(): void {
    this.syncTimer();
    if (this.item.kind === "helper") {
      this.revision++;
      return;
    }
    if (!this.logWindow) return;
    if (this.following) {
      if (this.logWindow.refreshTail()) this.revision++;
    } else {
      this.logWindow.refreshSize();
    }
  }

  dispose(): void {
    this.unsubscribe();
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  invalidate(): void {
    this.cache.rev = -1;
  }

  private footer(w: number): string {
    const { look, item, following, canBack } = this;
    const isRunning = item.status === "running";
    const move: KeyHint = following ? ["↑ ↓", "scroll"] : ["end", "follow"];
    const stop: KeyHint[] = isRunning ? [["x", "stop"]] : [];
    const back: KeyHint[] = canBack ? [["←", "list"]] : [];
    return keyLine(look.paint, w, [move, ...stop, ...back, exit], [...stop, ...back, exit], [...stop, exit], [exit]);
  }

  private wrappedRows(inner: number): string[] {
    if (this.cache.rev === this.revision && this.cache.width === inner && this.cache.paint === this.look.paint) return this.cache.rows;
    const anchor = !this.following && this.cache.width !== inner ? this.starts.findLastIndex((row) => row <= this.scrollTop) : -1;
    this.starts = [];
    const rows = this.item.kind === "command" ? this.commandRows(this.item, inner) : this.helperRows(this.item, inner);
    if (anchor >= 0) this.scrollTop = this.starts[anchor] ?? this.scrollTop;
    this.starts.push(rows.length);
    this.cache = { rev: this.revision, width: inner, paint: this.look.paint, rows };
    return rows;
  }

  private commandRows(item: CommandJob, inner: number): string[] {
    const { paint } = this.look;
    if (!/[\\/]/.test(item.log)) {
      return wrap(paint.fg("muted", `Output is ${item.log}.`, "sheet"), inner);
    }
    const raw = this.logWindow?.lines() ?? [];
    if (!raw.length) return [paint.fg("muted", item.status === "running" ? "No output yet." : "No output.", "sheet")];
    const out: string[] = [];
    for (const line of raw) {
      this.starts.push(out.length);
      const safe = visible(this.look.told(this.look.hide(line), ""));
      if (!safe) {
        out.push("");
        continue;
      }
      for (const part of wrap(paint.fg("soft", safe, "sheet"), inner)) out.push(part);
    }
    return out;
  }

  private helperRows(item: HelperJob, inner: number): string[] {
    const { paint } = this.look;
    const out: string[] = [];
    for (const step of item.steps) {
      this.starts.push(out.length);
      const verb = step.running ? step.verb : step.failed ? step.failedVerb : step.doneVerb;
      const subject = step.subject ? visible(this.look.told(step.subject, "")) : "";
      const text = `${paint.fg("muted", "▸ ", "sheet")}${paint.fg("muted", subject ? `${verb} ` : verb, "sheet")}${subject ? paint.fg(step.ink, subject, "sheet") : ""}`;
      for (const part of wrap(text, inner)) out.push(part);
    }
    if (!item.steps.length && item.status === "running") out.push(paint.fg("muted", "Working", "sheet"));
    if (item.status === "stopped") {
      if (out.length) out.push("");
      out.push(paint.fg("muted", "Stopped.", "sheet"));
    } else if (item.answer) {
      if (out.length) out.push("");
      const ink = item.status === "failed" ? "bad" : "ink";
      for (const paragraph of this.look.told(item.answer, "").split(/\r?\n/).map(visible)) {
        this.starts.push(out.length);
        if (!paragraph.trim()) {
          out.push("");
          continue;
        }
        for (const part of wrap(paint.fg(ink, paragraph, "sheet"), inner)) out.push(part);
      }
    }
    return out;
  }

  private scrollBy(delta: number, inner: number): void {
    let rows = this.wrappedRows(inner);
    let maxTop = Math.max(0, rows.length - this.bodyHeight);
    if (this.following) this.scrollTop = maxTop;
    let next = this.scrollTop + delta;

    // Page backward through huge files when approaching the top of the current window.
    if (delta < 0 && next < this.bodyHeight && this.logWindow && !this.logWindow.atStart) {
      const added = this.logWindow.loadEarlier();
      if (added > 0) {
        this.revision++;
        rows = this.wrappedRows(inner);
        next += this.starts[added] ?? 0;
        maxTop = Math.max(0, rows.length - this.bodyHeight);
      }
    }
    // Page forward through huge files when approaching the bottom of the current window.
    if (delta > 0 && next > maxTop - this.bodyHeight && this.logWindow && !this.logWindow.atEnd) {
      const trimmed = this.logWindow.loadLater();
      const removed = this.starts[trimmed] ?? 0;
      this.revision++;
      rows = this.wrappedRows(inner);
      if (trimmed > 0) next = Math.max(0, next - removed);
      maxTop = Math.max(0, rows.length - this.bodyHeight);
    }

    this.scrollTop = Math.max(0, Math.min(maxTop, next));
    if (delta < 0) this.following = false;
    else if (this.scrollTop >= maxTop && (!this.logWindow || this.logWindow.atEnd)) this.following = true;
  }

  render(room: number): string[] {
    const { look, item } = this;
    const { paint } = look;
    const width = Math.min(room, look.dock().width);
    const inner = Math.max(1, width - INDENT * 2);

    const { rows: winRows, fullscreen } = look.window();
    const totalHeight = Math.max(6, winRows - look.topRows - (fullscreen ? 1 : 0) - look.footRows);
    const contentRows = Math.max(3, totalHeight - EDGES);
    this.bodyHeight = Math.max(1, contentRows - 3);

    const status = item.status;
    const elapsed = formatDuration((item.ended ?? Date.now()) - item.started);
    const right = `${paint.fg("muted", elapsed, "sheet")}   ${paint.fg(statusInkOf(item, false), status, "sheet")}`;
    const label = fit(oneLine(visible(look.told(item.label, ""))), Math.max(4, inner - visibleWidth(right) - 2));
    const head = `  ${ends(`\x1b[1m${paint.fg("ink", label, "sheet")}\x1b[22m`, right, inner)}`;

    const all = this.wrappedRows(inner);
    const maxTop = Math.max(0, all.length - this.bodyHeight);
    if (this.following) this.scrollTop = maxTop;
    else this.scrollTop = Math.max(0, Math.min(this.scrollTop, maxTop));

    const slice = all.slice(this.scrollTop, this.scrollTop + this.bodyHeight).map((line) => `  ${line}`);
    while (slice.length < this.bodyHeight) slice.push("");
    return paint.cushion("sheet", ["", head, "", ...slice], width);
  }

  handleInput(data: string): void {
    const is = (id: Parameters<KeybindingsManager["matches"]>[1]) => this.keys.matches(data, id);
    const inner = Math.max(1, this.look.dock().width - INDENT * 2);
    if (is("tui.select.cancel") || data === "\x1b\x1b" || matchesKey(data, "ctrl+c")) return this.done("close");
    if ((matchesKey(data, "left") || matchesKey(data, "backspace")) && this.canBack) return this.done("back");
    if ((data === "x" || data === "X") && this.item.status === "running") {
      this.item.stop();
      this.onUpdate();
      this.tui.requestRender();
      return;
    }
    const page = Math.max(1, this.bodyHeight - 1);
    if (is("tui.select.up")) this.scrollBy(-1, inner);
    else if (is("tui.select.down")) this.scrollBy(1, inner);
    else if (is("tui.select.pageUp")) this.scrollBy(-page, inner);
    else if (is("tui.select.pageDown")) this.scrollBy(page, inner);
    else if (matchesKey(data, "home") || matchesKey(data, "ctrl+home")) {
      this.following = false;
      if (this.logWindow && !this.logWindow.atStart) {
        this.logWindow.openHead();
        this.revision++;
      }
      this.scrollTop = 0;
    } else if (matchesKey(data, "end") || matchesKey(data, "ctrl+end")) {
      this.following = true;
      if (this.logWindow && !this.logWindow.atEnd) {
        this.logWindow.openTail();
        this.revision++;
      }
      const rows = this.wrappedRows(inner);
      this.scrollTop = Math.max(0, rows.length - this.bodyHeight);
    } else {
      return;
    }
    this.tui.requestRender();
  }

  handleMouse(event: TuiMouseEvent) {
    if (event.type !== "wheel" || !event.wheelDelta) return undefined;
    const inner = Math.max(1, this.look.dock().width - INDENT * 2);
    this.scrollBy(Math.sign(event.wheelDelta) * 3, inner);
    return { handled: true, render: true };
  }
}
