/** /diff: full-column review sheet over the reading column, and the summary line under multi-file answers. */
import type { ExtensionUIContext, KeybindingsManager } from "@earendil-works/pi-coding-agent";
import { type Component, matchesKey, type TUI, type TuiMouseEvent, visibleWidth } from "@earendil-works/pi-tui";
import type { DiffData, DiffFile, DiffScope, DiffSummary } from "../diff.ts";
import type { Look } from "./look.ts";
import type { Paint } from "./paint.ts";
import { EDGES, INDENT, keyLine, listEdge, onPicture } from "./sheet.ts";
import { diffCounts, diffHeading, type DiffLine, pairLongBlocks, renderDiffLines } from "./steps.ts";
import { ends, fit, fitPath } from "./text.ts";

const WIDE_LIST_FROM = 120;
const LIST_WIDTH = 28;
const LIST_GAP = 2;
const CAP_THRESHOLD = 2000;
const CAP_SHOWN = 200;
const CHUNK_LINES = 48;
const MINUS = "−";
const paired = new WeakMap<DiffFile, DiffLine[]>();

type TabHit = { row: number; from: number; to: number; index: number };

type Chunk = {
  from: number;
  to: number;
  rows: string[] | undefined;
  height: number;
};

type FileBlock = {
  fileIndex: number;
  file: DiffFile;
  headingRow: string;
  digits: number;
  chunks: Chunk[];
  hiddenRows: number;
  moreRow: string | undefined;
  startRow: number;
  moreRowIndex: number | undefined;
  totalRows: number;
};

const padTo = (text: string, width: number): string => text + " ".repeat(Math.max(0, width - visibleWidth(text)));

function verbOf(file: DiffFile): string {
  if (file.binary && file.kind !== "rename") return "Changed";
  switch (file.kind) {
    case "add":
      return "Wrote";
    case "delete":
      return "Deleted";
    case "rename":
      return "Moved";
    case "edit":
      return "Edited";
  }
}

/** Footer line while /diff is open: full ink keys, muted words, shedding cleanly at 44 columns. */
export function diffFooter(paint: Paint, width: number): string {
  const close = ["esc", "close"] as const;
  return keyLine(paint, width, [["← →", "file"], ["tab", "compare"], close], [["tab", "compare"], close], [close]);
}

/** One muted line under an answer whose turn changed two files or more, clickable to open /diff. */
export function diffSummaryRows(look: Look, summary: DiffSummary, onOpen: () => void): Component {
  let shownWidth = 0;
  return {
    invalidate() {},
    render(width) {
      const counts = [summary.added && `+${summary.added}`, summary.removed && `${MINUS}${summary.removed}`].filter(Boolean).join(" ");
      const text = `${summary.files} files changed${counts ? `  ${counts}` : ""}   /diff`;
      const shown = fit(text, Math.max(1, width));
      shownWidth = visibleWidth(shown);
      return [look.paint.fg("muted", shown, "page")];
    },
    handleMouse(event: TuiMouseEvent) {
      if (event.type !== "click" || event.button !== "left" || (event.clickCount ?? 1) !== 1 || event.y !== 0) return undefined;
      if (event.x < 0 || event.x > shownWidth) return undefined;
      onOpen();
      return { handled: true };
    },
  };
}

export class DiffSheet implements Component {
  capturesViewportInput = true;
  private readonly look: Look;
  private readonly data: DiffData;
  private readonly keys: KeybindingsManager;
  private readonly tui: TUI;
  private readonly done: () => void;
  private tab: number;
  private scrollTop = 0;
  private atEnd = false;
  private activeFile = 0;
  private listFirst = 0;
  private readonly expanded = new Set<string>();
  /** Cached file layout for the active tab, width and theme. */
  private layout: { key: string; blocks: FileBlock[]; totalRows: number; diffWidth: number; hasList: boolean } | undefined;
  /** Click regions recorded during the most recent render. */
  private tabHits: TabHit[] = [];
  private bodyTop = 3;
  private bodyHeight = 10;
  private hasList = false;

  constructor(tui: TUI, look: Look, keys: KeybindingsManager, data: DiffData, done: () => void) {
    this.tui = tui;
    this.look = look;
    this.keys = keys;
    this.data = data;
    this.done = done;
    this.tab = Math.max(0, Math.min(data.initial, data.scopes.length - 1));
  }

  private get scope(): DiffScope {
    return this.data.scopes[this.tab]!;
  }

  private fileKey(fileIndex: number): string {
    const file = this.scope.files[fileIndex];
    return `${this.scope.id}:${fileIndex}:${file?.path ?? ""}`;
  }

  invalidate(): void {
    this.layout = undefined;
  }

  private switchTab(index: number): void {
    const next = (index + this.data.scopes.length) % this.data.scopes.length;
    if (next === this.tab) return;
    this.tab = next;
    this.atEnd = false;
    this.scrollTop = 0;
    this.activeFile = 0;
    this.listFirst = 0;
    this.layout = undefined;
    this.tui.requestRender();
  }

  private jumpFile(index: number): void {
    this.atEnd = false;
    const { files } = this.scope;
    if (!files.length) return;
    const target = Math.max(0, Math.min(index, files.length - 1));
    this.activeFile = target;
    const block = this.layout?.blocks[target];
    if (block) {
      const maxScroll = Math.max(0, (this.layout?.totalRows ?? 0) - this.bodyHeight);
      this.scrollTop = Math.min(maxScroll, block.startRow);
    }
    this.keepListInView();
    this.tui.requestRender();
  }

  private scrollBy(delta: number): void {
    const total = this.layout?.totalRows ?? 0;
    const maxScroll = Math.max(0, total - this.bodyHeight);
    const next = Math.max(0, Math.min(maxScroll, this.scrollTop + delta));
    if (next === this.scrollTop) return;
    this.atEnd = next > 0 && next + this.bodyHeight >= total;
    this.scrollTop = next;
    this.syncActiveFromScroll();
    this.tui.requestRender();
  }

  private syncActiveFromScroll(): void {
    const blocks = this.layout?.blocks;
    if (!blocks?.length) {
      this.activeFile = 0;
      return;
    }
    let found = 0;
    for (let i = 0; i < blocks.length; i++) {
      if (blocks[i]!.startRow <= this.scrollTop) found = i;
      else break;
    }
    this.activeFile = found;
    this.keepListInView();
  }

  private keepListInView(): void {
    const count = this.scope.files.length;
    if (this.activeFile < this.listFirst) this.listFirst = this.activeFile;
    if (this.activeFile >= this.listFirst + this.bodyHeight) this.listFirst = this.activeFile - this.bodyHeight + 1;
    this.listFirst = Math.max(0, Math.min(this.listFirst, Math.max(0, count - this.bodyHeight)));
  }

  private expandFile(fileIndex: number): boolean {
    const block = this.layout?.blocks[fileIndex];
    if (!block || block.hiddenRows <= 0) return false;
    this.expanded.add(this.fileKey(fileIndex));
    this.atEnd = false;
    this.layout = undefined;
    this.tui.requestRender();
    return true;
  }

  /** Expands a capped file when `enter` is pressed on its `N more rows` row or while viewing it. */
  private expandVisible(): void {
    const blocks = this.layout?.blocks;
    if (!blocks?.length) return;
    const from = this.scrollTop;
    const to = this.scrollTop + this.bodyHeight;
    const visibleMore = blocks.find((block) => block.moreRowIndex !== undefined && block.moreRowIndex >= from && block.moreRowIndex < to);
    if (visibleMore) {
      this.expandFile(visibleMore.fileIndex);
      return;
    }
    this.expandFile(this.activeFile);
  }

  private ensureLayout(diffWidth: number, hasList: boolean): NonNullable<DiffSheet["layout"]> {
    const { paint } = this.look;
    const expandedKey = [...this.expanded].sort().join("|");
    const key = `${this.tab}/${diffWidth}/${hasList}/${paint.mode}/${paint.coarse}/${paint.colorless}/${this.look.themeId}/${expandedKey}`;
    if (this.layout?.key === key) return this.layout;

    const blocks: FileBlock[] = [];
    let cursor = 0;
    const headingIndent = hasList ? " " : "  ";
    const moreIndent = hasList ? " " : "  ";
    for (let i = 0; i < this.scope.files.length; i++) {
      if (i > 0) cursor++;
      const file = this.scope.files[i]!;
      const startRow = cursor;
      const counts = file.binary ? "" : diffCounts(this.look, file.added, file.removed, "sheet", MINUS);
      const headingRow = diffHeading(this.look, verbOf(file), file.path, diffWidth, {
        ...(file.from ? { from: file.from } : {}),
        ...(counts ? { tail: `  ${counts}` } : {}),
        on: "sheet",
        indent: headingIndent,
      });
      cursor++;

      const changedCount = file.added + file.removed;
      const isCapped = !file.binary && changedCount > CAP_THRESHOLD && !this.expanded.has(this.fileKey(i));
      const shownCount = isCapped ? Math.min(CAP_SHOWN, file.lines.length) : file.lines.length;
      const hiddenRows = isCapped ? Math.max(0, file.lines.length - shownCount) : 0;

      let digits = 2;
      if (!file.binary) {
        for (const line of file.lines) if (line.number.length > digits) digits = line.number.length;
      }

      const chunks: Chunk[] = [];
      if (!file.binary && shownCount > 0) {
        for (let from = 0; from < shownCount; from += CHUNK_LINES) {
          const to = Math.min(shownCount, from + CHUNK_LINES);
          chunks.push({ from, to, rows: undefined, height: to - from });
        }
        // Lay out the first viewport eagerly. Further files are highlighted only when reached.
        if (cursor < this.bodyHeight && shownCount <= CHUNK_LINES * 2) {
          for (const chunk of chunks) this.renderChunk(file, chunk, diffWidth, digits, !hasList);
        }
      }
      for (const chunk of chunks) cursor += chunk.height;

      let moreRow: string | undefined;
      let moreRowIndex: number | undefined;
      if (hiddenRows > 0) {
        moreRowIndex = cursor;
        moreRow = `${moreIndent}${paint.fg("muted", `${hiddenRows.toLocaleString("en-US")} more rows`, "sheet")}`;
        cursor++;
      }
      blocks.push({ fileIndex: i, file, headingRow, digits, chunks, hiddenRows, moreRow, startRow, moreRowIndex, totalRows: cursor - startRow });
    }
    this.layout = { key, blocks, totalRows: cursor, diffWidth, hasList };
    return this.layout;
  }

  private renderChunk(file: DiffFile, chunk: Chunk, diffWidth: number, digits: number, inset: boolean): void {
    let ordered = file.removed && file.added ? paired.get(file) : file.lines;
    if (!ordered) paired.set(file, (ordered = pairLongBlocks(file.lines)));
    const slice = ordered.slice(chunk.from, chunk.to);
    const bandWidth = Math.max(16, diffWidth - (inset ? 1 : 0));
    const { rows } = renderDiffLines(this.look, slice, file.path, bandWidth, {
      room: Infinity,
      ground: "sheet",
      minus: MINUS,
      digits,
      source: file.lines,
    });
    chunk.rows = inset ? rows.map((row) => ` ${row}`) : rows;
    chunk.height = chunk.rows.length;
  }

  private recomputeOffsets(layout: NonNullable<DiffSheet["layout"]>): void {
    let cursor = 0;
    for (let i = 0; i < layout.blocks.length; i++) {
      if (i > 0) cursor++;
      const block = layout.blocks[i]!;
      block.startRow = cursor;
      cursor++;
      for (const chunk of block.chunks) cursor += chunk.height;
      if (block.moreRow !== undefined) {
        block.moreRowIndex = cursor;
        cursor++;
      }
      block.totalRows = cursor - block.startRow;
    }
    layout.totalRows = cursor;
  }

  /** End must land at the bottom even when one source line wraps over several terminal rows. */
  private endOf(layout: NonNullable<DiffSheet["layout"]>): number {
    let missing = this.bodyHeight;
    for (let i = layout.blocks.length - 1; missing > 0 && i >= 0; i--) {
      const block = layout.blocks[i]!;
      if (block.moreRow !== undefined) missing--;
      for (let j = block.chunks.length - 1; missing > 0 && j >= 0; j--) {
        const chunk = block.chunks[j]!;
        if (!chunk.rows) this.renderChunk(block.file, chunk, layout.diffWidth, block.digits, !layout.hasList);
        missing -= chunk.height;
      }
      missing -= 2; // Heading and the space before it.
    }
    this.recomputeOffsets(layout);
    return Math.max(0, layout.totalRows - this.bodyHeight);
  }

  /** Only lay out the visible chunks and a small margin. Keep the viewport anchored when rows above it wrap. */
  private sliceDiff(layout: NonNullable<DiffSheet["layout"]>, from: number, count: number): string[] {
    let grew = false;
    let shiftAbove = 0;
    const margin = 8;
    for (const block of layout.blocks) {
      let row = block.startRow + 1;
      for (const chunk of block.chunks) {
        const end = row + chunk.height;
        if (chunk.rows === undefined && end >= from - margin && row < from + count + margin) {
          const prev = chunk.height;
          this.renderChunk(block.file, chunk, layout.diffWidth, block.digits, !layout.hasList);
          if (chunk.height !== prev) {
            grew = true;
            if (end <= from) shiftAbove += chunk.height - prev;
          }
        }
        row = end;
      }
    }
    if (grew) {
      this.recomputeOffsets(layout);
      if (shiftAbove !== 0 || this.atEnd) {
        from = this.atEnd ? Math.max(0, layout.totalRows - count) : Math.max(0, from + shiftAbove);
        this.scrollTop = from;
      }
    }

    const out: string[] = [];
    const targetEnd = from + count;
    for (let i = 0; i < layout.blocks.length && out.length < count; i++) {
      const block = layout.blocks[i]!;
      const blockEnd = block.startRow + block.totalRows;
      if (i > 0) {
        const sepRow = block.startRow - 1;
        if (sepRow >= from && sepRow < targetEnd) out.push("");
      }
      if (blockEnd <= from) continue;
      if (block.startRow >= targetEnd) break;
      if (block.startRow >= from && block.startRow < targetEnd) out.push(block.headingRow);
      let row = block.startRow + 1;
      for (const chunk of block.chunks) {
        const end = row + chunk.height;
        if (end > from && row < targetEnd) {
          if (chunk.rows === undefined) this.renderChunk(block.file, chunk, layout.diffWidth, block.digits, !layout.hasList);
          const startIdx = Math.max(0, from - row);
          const stopIdx = Math.min(chunk.rows!.length, targetEnd - row);
          for (let k = startIdx; k < stopIdx; k++) out.push(chunk.rows![k]!);
        }
        row = end;
      }
      if (block.moreRow !== undefined && block.moreRowIndex !== undefined && block.moreRowIndex >= from && block.moreRowIndex < targetEnd) {
        out.push(block.moreRow);
      }
    }
    return out;
  }

  private renderHeader(inner: number): string[] {
    const { paint } = this.look;
    const { scopes } = this.data;
    const { scope } = this;
    const drawnTabs = scopes.map((item, index) => {
      const chosen = index === this.tab;
      const styled = chosen
        ? paint.pill("primary", paint.fg("ink", `\x1b[1m${item.label}\x1b[22m`, "primary"), "sheet")
        : paint.fg("muted", ` ${item.label} `, "sheet");
      return { index, styled, width: visibleWidth(item.label) + 2 };
    });
    const fileWord = `${scope.files.length} ${scope.files.length === 1 ? "file" : "files"}`;
    const counts = diffCounts(this.look, scope.added, scope.removed, "sheet", MINUS);
    const summary = scope.files.length ? (counts ? `${paint.fg("muted", fileWord, "sheet")}  ${counts}` : paint.fg("muted", fileWord, "sheet")) : "";
    const summaryWidth = visibleWidth(summary);

    const hits: TabHit[] = [];
    const first = 1 + listEdge(this.look);
    const lines: string[] = [];
    const allTabsWidth = drawnTabs.reduce((sum, tab, idx) => sum + tab.width + (idx ? 1 : 0), 0);
    if (allTabsWidth + (summary ? 2 + summaryWidth : 0) <= inner) {
      let x = INDENT - 1;
      for (const tab of drawnTabs) {
        hits.push({ row: first, from: x, to: x + tab.width, index: tab.index });
        x += tab.width + 1;
      }
      const tabsStr = drawnTabs.map((tab) => tab.styled).join(" ");
      lines.push(` ${summary ? ends(tabsStr, summary, inner + 1) : tabsStr}`);
      this.tabHits = hits;
      return lines;
    }

    // Wrap tabs across rows in narrow windows (e.g. 44 columns) so every tab stays readable and clickable.
    let rowIdx = 0;
    let rowText = "";
    let rowWidth = 0;
    for (const tab of drawnTabs) {
      const gap = rowWidth > 0 ? 1 : 0;
      if (rowWidth > 0 && rowWidth + gap + tab.width > inner) {
        lines.push(` ${rowText}`);
        rowIdx++;
        rowText = "";
        rowWidth = 0;
      }
      const startX = INDENT - 1 + rowWidth + (rowWidth > 0 ? 1 : 0);
      hits.push({ row: first + rowIdx, from: startX, to: startX + tab.width, index: tab.index });
      rowText += (rowWidth > 0 ? " " : "") + tab.styled;
      rowWidth += (rowWidth > 0 ? 1 : 0) + tab.width;
    }
    if (rowText) {
      if (summary && rowWidth + 2 + summaryWidth <= inner) {
        lines.push(` ${ends(rowText, summary, inner + 1)}`);
      } else {
        lines.push(` ${rowText}`);
        if (summary) lines.push(`  ${fit(summary, inner)}`);
      }
    }
    this.tabHits = hits;
    return lines;
  }

  private renderFileListRow(file: DiffFile, active: boolean): string {
    const { paint } = this.look;
    const on = active && !paint.colorless ? "button" : "sheet";
    const inner = LIST_WIDTH - 4;
    const countsRaw = file.binary ? "" : [file.added && `+${file.added}`, file.removed && `${MINUS}${file.removed}`].filter(Boolean).join(" ");
    const counts = countsRaw ? paint.fg("muted", countsRaw, on) : "";
    const nameRoom = Math.max(4, inner - (countsRaw ? visibleWidth(countsRaw) + 1 : 0));
    const name = paint.fg(active ? "ink" : "soft", fitPath(file.path, nameRoom), on);
    const content = padTo(counts ? ends(name, counts, inner) : name, inner);
    return active ? paint.pill(paint.colorless ? "primary" : "button", ` ${content} `, "sheet") : `  ${content}  `;
  }

  render(room: number): string[] {
    const { look } = this;
    const { paint } = look;
    const { rows: winRows, columns: winCols, fullscreen } = look.window();
    const width = Math.max(20, Math.min(room, look.dock().width));
    const inner = Math.max(10, width - INDENT * 2);
    const sheetRows = Math.max(6, winRows - look.topRows - (fullscreen ? 3 : 2));
    const header = this.renderHeader(inner);
    this.bodyTop = listEdge(look) + 1 + header.length + 1;
    this.bodyHeight = Math.max(1, sheetRows - EDGES - header.length - 2);

    const { scope } = this;
    const bodyRows: string[] = [];
    if (!scope.files.length) {
      this.hasList = false;
      this.layout = undefined;
      bodyRows.push(`  ${paint.fg("muted", fit(scope.empty, inner), "sheet")}`);
    } else {
      const hasList = winCols >= WIDE_LIST_FROM && width >= LIST_WIDTH + LIST_GAP + 30;
      this.hasList = hasList;
      const diffWidth = hasList ? Math.max(20, width - 2 - 1 - LIST_WIDTH - LIST_GAP - 1) : Math.max(16, width - 3);
      const layout = this.ensureLayout(diffWidth, hasList);
      if (this.atEnd) {
        this.scrollTop = this.endOf(layout);
        this.syncActiveFromScroll();
      }
      const maxScroll = Math.max(0, layout.totalRows - this.bodyHeight);
      if (this.scrollTop > maxScroll) this.scrollTop = maxScroll;
      this.activeFile = Math.max(0, Math.min(this.activeFile, scope.files.length - 1));
      this.keepListInView();

      const visibleDiff = this.sliceDiff(layout, this.scrollTop, this.bodyHeight);
      if (hasList) {
        const blankLeft = " ".repeat(LIST_WIDTH);
        const gap = " ".repeat(LIST_GAP);
        for (let row = 0; row < this.bodyHeight; row++) {
          const listIdx = this.listFirst + row;
          const file = scope.files[listIdx];
          const left = file ? this.renderFileListRow(file, listIdx === this.activeFile) : blankLeft;
          const right = visibleDiff[row] ?? "";
          bodyRows.push(`${left} ${gap}${right}`);
        }
      } else {
        for (let row = 0; row < this.bodyHeight; row++) bodyRows.push(visibleDiff[row] ?? "");
      }
    }

    while (bodyRows.length < this.bodyHeight) bodyRows.push("");
    const all = ["", ...header, "", ...bodyRows.slice(0, this.bodyHeight)];
    return look.isHome() && !paint.colorless ? onPicture(paint, all, width) : paint.cushion("sheet", all, width);
  }

  handleInput(data: string): void {
    const is = (id: Parameters<KeybindingsManager["matches"]>[1]) => this.keys.matches(data, id);
    if (is("tui.select.cancel") || data === "\x1b\x1b" || matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) return this.done();
    if (matchesKey(data, "shift+tab")) return this.switchTab(this.tab - 1);
    if (matchesKey(data, "tab")) return this.switchTab(this.tab + 1);
    if (matchesKey(data, "left")) return this.jumpFile(this.activeFile - 1);
    if (matchesKey(data, "right")) return this.jumpFile(this.activeFile + 1);
    if (matchesKey(data, "up") || is("tui.select.up")) return this.scrollBy(-1);
    if (matchesKey(data, "down") || is("tui.select.down")) return this.scrollBy(1);
    if (matchesKey(data, "pageUp") || is("tui.select.pageUp")) return this.scrollBy(-Math.max(1, this.bodyHeight - 2));
    if (matchesKey(data, "pageDown") || is("tui.select.pageDown")) return this.scrollBy(Math.max(1, this.bodyHeight - 2));
    if (matchesKey(data, "home") || matchesKey(data, "ctrl+home")) {
      this.atEnd = false;
      this.scrollTop = 0;
      this.activeFile = 0;
      this.keepListInView();
      this.tui.requestRender();
      return;
    }
    if (matchesKey(data, "end") || matchesKey(data, "ctrl+end")) {
      this.atEnd = true;
      this.tui.requestRender();
      return;
    }
    if (matchesKey(data, "enter") || is("tui.select.confirm")) this.expandVisible();
  }

  handleMouse(event: TuiMouseEvent) {
    if (event.type === "wheel" && event.wheelDelta) {
      this.scrollBy(Math.sign(event.wheelDelta) * 3);
      return { handled: true, render: true };
    }
    if (event.type === "press" && event.button === "left") return { handled: true, render: false };
    if (event.type !== "click" || event.button !== "left") return undefined;
    const hitTab = this.tabHits.find((hit) => hit.row === event.y && event.x >= hit.from && event.x < hit.to);
    if (hitTab) {
      this.switchTab(hitTab.index);
      return { handled: true, render: true };
    }
    if (event.y >= this.bodyTop && event.y < this.bodyTop + this.bodyHeight) {
      const localY = event.y - this.bodyTop;
      if (this.hasList && event.x >= 1 && event.x < 1 + LIST_WIDTH) {
        const index = this.listFirst + localY;
        if (index >= 0 && index < this.scope.files.length) {
          this.jumpFile(index);
          return { handled: true, render: true };
        }
      }
      const docRow = this.scrollTop + localY;
      const hitMore = this.layout?.blocks.find((block) => block.moreRowIndex === docRow);
      if (hitMore) {
        this.expandFile(hitMore.fileIndex);
        return { handled: true, render: true };
      }
    }
    return { handled: true, render: false };
  }
}

/** Opens the /diff review sheet over the whole reading column, from row 0 down to the footer. */
export async function openDiff(ui: ExtensionUIContext, look: Look, data: DiffData): Promise<void> {
  const prevFoot = look.sheetFooter;
  look.sheets++;
  look.sheetFooter = (width) => diffFooter(look.paint, width);
  look.refresh();
  try {
    await ui.custom<void>(
      (tui, _theme, keys, done) => new DiffSheet(tui, look, keys, data, done),
      {
        overlay: true,
        overlayOptions: {
          anchor: "top-left",
          row: 0,
          get col() {
            return look.dock().col;
          },
          get width() {
            return look.dock().width;
          },
        },
      },
    );
  } finally {
    look.sheetFooter = prevFoot;
    look.sheets--;
    look.refresh();
  }
}
