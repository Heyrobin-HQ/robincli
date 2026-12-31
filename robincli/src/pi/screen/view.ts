/**
 * Reading an answer: boxless tables, collapsible thinking with seconds, scoped ctrl+o for the last turn,
 * the jump row between chat and composer, one-sign inline code, bare error details on click, and Pi's crash note.
 */
import { AssistantMessageComponent, InteractiveMode, SkillInvocationMessageComponent, ToolExecutionComponent, UserMessageComponent } from "@earendil-works/pi-coding-agent";
import { type Component, Container, Markdown, type MarkdownTheme, MouseRegion, type ScrollView, type TuiMouseEvent, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { serverError } from "../../account/state.ts";
import { CALLED } from "../../called.ts";
import { visible } from "../../tools/claude.ts";
import { formatDuration } from "../jobs.ts";
import type { Look } from "./look.ts";
import { INDENT } from "./sheet.ts";
import { fit, oneLine, plain } from "./text.ts";

/** Session entry carrying measured thinking durations so reopened chats keep their seconds. */
export const THOUGHT_ENTRY = "robin-thought";
/** Two spaces between table columns, with no vertical borders. */
const COL_GAP = 2;
const MAX_WORD = 30;
/** Cap for streaming column width when a table has few columns, so a 2-column table doesn't span 100 cols while streaming. */
const STREAM_COL = 22;

const GRAPHEME = new Intl.Segmenter();
/** Pi's next-start warning after an unexpected stop or lost terminal. */
const CRASH_NOTE = /^(?:Warning: )?\S+ (?:crashed on |exited on .+ because its terminal went away )/;

export type ThoughtRowKind = "header" | "body";
export type ThoughtRecord = { at: number; lengths: number[]; runs: number[] };

type TableCell = { text: string; tokens?: unknown[] };
export type TableToken = {
  type: "table";
  raw?: string;
  header: TableCell[];
  rows: TableCell[][];
  align?: ("left" | "center" | "right" | null)[];
};

type StyleContext = { applyText: (text: string) => string; stylePrefix: string };

/** Inline code of a single grapheme (such as `-`) keeps the surrounding text's colour. */
export function isOneSign(text: string): boolean {
  let count = 0;
  for (const _ of GRAPHEME.segment(text)) if (++count > 1) return false;
  return true;
}

/** Pi's crash warning turned into our own words, or undefined for any other line. */
export function crashNotice(said: string): string | undefined {
  return CRASH_NOTE.test(said) ? `I stopped unexpectedly last time. ${CALLED} doctor says more.` : undefined;
}

/** Formats milliseconds as whole seconds ("1s", "12s", "1m 5s"). */
export function formatSeconds(ms: number): string {
  return formatDuration(Math.max(1, Math.round(ms / 1000)) * 1000);
}

/** Longest word width in a rendered cell, capped so one long token doesn't starve neighbouring columns. */
function longestWordWidth(text: string, cap: number): number {
  let longest = 0;
  for (const word of text.split(/\s+/)) if (word) longest = Math.max(longest, visibleWidth(word));
  return Math.min(longest, cap);
}

/** Minimum width a column needs so no wide grapheme (CJK or emoji) is forced into a 1-cell column. */
function minGraphemeWidth(text: string): number {
  const clean = plain(text);
  for (const { segment } of GRAPHEME.segment(clean)) if (visibleWidth(segment) > 1) return 2;
  return 1;
}

/** Wraps a cell's rendered text to `maxWidth`, closing inline styles before each break and restoring `stylePrefix`. */
function wrapCell(text: string, maxWidth: number, stylePrefix = ""): string[] {
  const lines = wrapTextWithAnsi(text, Math.max(1, maxWidth));
  return lines.map((line, index) => `${line}${index < lines.length - 1 ? "\x1b[22;23;24;25;27;28;29;39m" : ""}${stylePrefix}`);
}

/** Pads a single cell line to `width` according to column alignment, trimming over-wide clusters as a safety net. */
function alignCell(text: string, width: number, align: "left" | "center" | "right" | null | undefined, isLast: boolean): string {
  const shown = visibleWidth(text) > width ? truncateToWidth(text, width, "") : text;
  const pad = Math.max(0, width - visibleWidth(shown));
  if (align === "right") return " ".repeat(pad) + shown;
  if (align === "center") {
    const left = Math.floor(pad / 2);
    return " ".repeat(left) + shown + (isLast ? "" : " ".repeat(pad - left));
  }
  return isLast ? shown : shown + " ".repeat(pad);
}

/** Distributes `extra` columns across `widths` in proportion to `weights`, capping each column at `caps[i]` when set. */
function shareRoom(widths: number[], extra: number, weights: readonly number[], caps?: readonly number[]): void {
  let remaining = extra;
  const total = weights.reduce((sum, weight) => sum + Math.max(0, weight), 0);
  if (total > 0 && remaining > 0) {
    for (let i = 0; i < widths.length; i++) {
      const share = Math.floor((Math.max(0, weights[i]!) / total) * extra);
      const room = caps ? Math.max(0, caps[i]! - widths[i]!) : share;
      const add = Math.min(share, room, remaining);
      widths[i]! += add;
      remaining -= add;
    }
  }
  while (remaining > 0) {
    let grew = false;
    for (let i = 0; i < widths.length && remaining > 0; i++) {
      if (caps && widths[i]! >= caps[i]!) continue;
      widths[i]!++;
      remaining--;
      grew = true;
    }
    if (!grew) break;
  }
}

/** Stable streaming column widths derived from headers and available width alone so rows never jump sideways. */
function streamingWidths(headerTexts: readonly string[], availableForCells: number): number[] {
  const numCols = headerTexts.length;
  const bases = headerTexts.map((text) => minGraphemeWidth(text));
  const baseSum = bases.reduce((sum, w) => sum + w, 0);
  const floors = baseSum <= availableForCells ? bases : new Array<number>(numCols).fill(1);
  const headerWidths = headerTexts.map((text, i) => Math.max(floors[i]!, visibleWidth(text)));
  const headerSum = headerWidths.reduce((sum, w) => sum + w, 0);
  const target = Math.min(availableForCells, Math.max(headerSum, numCols * STREAM_COL));
  if (headerSum >= target) {
    const widths = [...floors];
    shareRoom(widths, Math.max(0, target - widths.reduce((a, b) => a + b, 0)), headerWidths.map((w, i) => w - floors[i]!), headerWidths);
    return widths;
  }
  const widths = [...headerWidths];
  shareRoom(widths, target - headerSum, new Array<number>(numCols).fill(1));
  return widths;
}

/** Final tight column widths fitting all cells within `availableForCells`, keeping wide graphemes intact whenever room allows. */
function settledWidths(headerTexts: readonly string[], bodyTexts: readonly (readonly string[])[], availableForCells: number): number[] {
  const numCols = headerTexts.length;
  const natural = headerTexts.map((text) => visibleWidth(text));
  const minChars = headerTexts.map((text) => minGraphemeWidth(text));
  const minWords = headerTexts.map((text, i) => Math.max(minChars[i]!, longestWordWidth(text, MAX_WORD)));
  for (const row of bodyTexts) {
    for (let i = 0; i < numCols; i++) {
      const cell = row[i] ?? "";
      natural[i] = Math.max(natural[i]!, visibleWidth(cell));
      minChars[i] = Math.max(minChars[i]!, minGraphemeWidth(cell));
      minWords[i] = Math.max(minWords[i]!, longestWordWidth(cell, MAX_WORD));
    }
  }
  const naturalTotal = natural.reduce((a, b) => a + b, 0);
  if (naturalTotal <= availableForCells) return natural.map((w, i) => Math.max(w, minChars[i]!));

  const charFloor = minChars.reduce((a, b) => a + b, 0) <= availableForCells ? minChars : new Array<number>(numCols).fill(1);
  let mins = minWords.map((w, i) => Math.max(w, charFloor[i]!));
  let minTotal = mins.reduce((a, b) => a + b, 0);
  if (minTotal > availableForCells) {
    mins = [...charFloor];
    const floorSum = mins.reduce((a, b) => a + b, 0);
    shareRoom(mins, Math.max(0, availableForCells - floorSum), minWords.map((w, i) => Math.max(0, w - charFloor[i]!)));
    minTotal = mins.reduce((a, b) => a + b, 0);
  }
  const widths = [...mins];
  shareRoom(widths, Math.max(0, availableForCells - minTotal), natural.map((w, i) => Math.max(0, w - mins[i]!)), natural);
  return widths;
}

export type TableRenderOptions = {
  renderInline: (tokens: unknown[], styleContext?: StyleContext) => string;
  bold: (text: string) => string;
  rule: (text: string) => string;
  nextTokenType?: string;
  styleContext?: StyleContext;
  streaming?: boolean;
};

/**
 * Renders a GFM table without a box: bold full-ink head, one muted `─` line under it, columns two spaces apart,
 * and rows without separator lines. Wraps cells cleanly when too wide, and locks column widths while streaming.
 */
export function renderBoxlessTable(token: TableToken, availableWidth: number, options: TableRenderOptions): string[] {
  const numCols = token.header.length;
  if (numCols === 0) return [];
  const gapOverhead = COL_GAP * (numCols - 1);
  const availableForCells = availableWidth - gapOverhead;
  if (availableForCells < numCols) {
    const fallback = token.raw ? wrapTextWithAnsi(token.raw, availableWidth) : [];
    if (options.nextTokenType && options.nextTokenType !== "space") fallback.push("");
    return fallback;
  }

  const headerTexts = token.header.map((cell) => options.renderInline(cell.tokens ?? [], options.styleContext));
  const rawRows = options.streaming && token.rows.length > 0 && token.rows.at(-1)!.every((cell) => !cell.text.trim()) ? token.rows.slice(0, -1) : token.rows;
  const bodyTexts = rawRows.map((row) => Array.from({ length: numCols }, (_, i) => options.renderInline(row[i]?.tokens ?? [], options.styleContext)));

  const columnWidths = options.streaming ? streamingWidths(headerTexts, availableForCells) : settledWidths(headerTexts, bodyTexts, availableForCells);
  const tableWidth = Math.min(availableWidth, columnWidths.reduce((a, b) => a + b, 0) + gapOverhead);
  const gap = " ".repeat(COL_GAP);
  const alignOf = (col: number) => token.align?.[col];
  const lines: string[] = [];

  const headerWrapped = headerTexts.map((text, i) => wrapCell(text, columnWidths[i]!, options.styleContext?.stylePrefix));
  const headerLines = Math.max(1, ...headerWrapped.map((c) => c.length));
  for (let row = 0; row < headerLines; row++) {
    const parts = headerWrapped.map((cellLines, col) => {
      const aligned = alignCell(cellLines[row] ?? "", columnWidths[col]!, alignOf(col), col === numCols - 1);
      return options.bold(aligned);
    });
    lines.push(parts.join(gap));
  }

  lines.push(options.rule("─".repeat(Math.max(1, tableWidth))));

  for (const rowTexts of bodyTexts) {
    const wrapped = rowTexts.map((text, i) => wrapCell(text, columnWidths[i]!, options.styleContext?.stylePrefix));
    const lineCount = Math.max(1, ...wrapped.map((c) => c.length));
    for (let row = 0; row < lineCount; row++) {
      const parts = wrapped.map((cellLines, col) => alignCell(cellLines[row] ?? "", columnWidths[col]!, alignOf(col), col === numCols - 1));
      lines.push(parts.join(gap));
    }
  }

  if (options.nextTokenType && options.nextTokenType !== "space") lines.push("");
  return lines;
}

/** Extracts bare HTTP status and concise message from a provider or network error, redacted and one line. */
export function bareError(raw: string, status?: number, redact: (text: string) => string = (t) => t): string {
  const safe = redact(raw).trim();
  const code = status !== undefined && status >= 400 ? status : Number(/(?:^|\bHTTP\s+|\()([45]\d\d)(?:\b|\))/i.exec(safe)?.[1] ?? 0) || undefined;
  let detail = "";
  if (/<(?:!doctype|html|head|body)\b/i.test(safe)) {
    const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(safe)?.[1];
    detail = oneLine(visible(title ?? safe.replace(/<[^>]+>/g, " "))).slice(0, 160);
  } else {
    const parsed = serverError(safe.replace(/^The stream was interrupted:\s*/i, ""));
    detail = oneLine(visible(redact(parsed.message || parsed.code))).slice(0, 200);
  }
  if (code) {
    const withoutCode = detail.replace(new RegExp(`^(?:HTTP\\s+)?${code}\\s*[:\\-–—]?\\s*`, "i"), "").trim();
    return withoutCode ? `${code} ${withoutCode}` : String(code);
  }
  return detail;
}

/** One-row jump control standing between the chat and the composer when scrolled above the bottom. */
export function jumpRow(look: Look, scroll: ScrollView): Component {
  return {
    invalidate() {},
    render(width) {
      const { paint } = look;
      const key = look.keyFor("tui.altScreen.bottom");
      const line = `${" ".repeat(INDENT)}${paint.fg("ink", "↓", "page")}${paint.fg("muted", " newest", "page")}${key ? `${paint.fg("muted", "   ", "page")}${paint.fg("ink", key, "page")}` : ""}`;
      return [visibleWidth(line) <= width ? line : fit(line, width)];
    },
    handleMouse(event: TuiMouseEvent) {
      if (event.button !== "left") return undefined;
      if (event.type === "press") return { handled: true };
      if (event.type === "click") {
        scroll.scrollToEnd();
        return { handled: true, render: true };
      }
      return undefined;
    },
  };
}

/** Tracks thinking durations live during streaming and restores them from session entries on reopen. */
export class Thoughts {
  private readonly live = new WeakMap<object, Map<number, { start: number; end?: number }>>();
  private readonly finalized = new WeakMap<object, number[]>();
  private readonly saved = new Map<string, number[]>();
  private current: Map<number, { start: number; end?: number }> | undefined;
  private tick: NodeJS.Timeout | undefined;
  private onTick: (() => void) | undefined;

  attach(onTick: () => void): void {
    this.onTick = onTick;
  }

  /** Resets live timing when a new assistant message begins. */
  startMessage(message: object): void {
    this.stopTick();
    this.current = new Map();
    this.live.set(message, this.current);
  }

  /** Records thinking start, delta, or end from Pi's streaming assistantMessageEvent. */
  update(message: object, event: { type: string; contentIndex?: number }, now = Date.now()): void {
    const index = event.contentIndex;
    if (index === undefined) return;
    let map = this.live.get(message) ?? this.current;
    if (!map) {
      map = new Map();
      this.current = map;
    }
    this.live.set(message, map);
    if (event.type === "thinking_start" || event.type === "thinking_delta") {
      if (!map.has(index)) map.set(index, { start: now });
      this.scheduleTick();
    } else if (event.type === "thinking_end") {
      const entry = map.get(index);
      if (entry && entry.end === undefined) entry.end = now;
      if (![...map.values()].some((item) => item.end === undefined)) this.stopTick();
    }
  }

  /** Finalizes durations for `message` and returns a record to persist when thinking was measured. */
  finish(message: { timestamp?: number; content?: readonly { type: string; thinking?: string }[] }, now = Date.now()): ThoughtRecord | undefined {
    this.stopTick();
    const map = this.live.get(message) ?? this.current;
    this.current = undefined;
    if (!map || !message.content?.length) return undefined;
    const runs = thinkingRuns(message.content);
    if (!runs.length) return undefined;
    const durations: number[] = [];
    const lengths: number[] = [];
    for (const run of runs) {
      let total = 0;
      let hasTiming = false;
      for (const idx of run.indices) {
        const entry = map.get(idx);
        if (!entry) continue;
        entry.end ??= now;
        total += Math.max(0, entry.end - entry.start);
        hasTiming = true;
      }
      if (!hasTiming) return undefined;
      durations.push(total);
      lengths.push(run.text.length);
    }
    this.finalized.set(message, durations);
    const at = message.timestamp ?? now;
    this.saved.set(thoughtKey(at, lengths), durations);
    return { at, lengths, runs: durations };
  }

  /** Restores saved thinking durations from a chat branch when opened again. */
  load(branch: readonly { type: string; customType?: string; data?: unknown }[]): void {
    this.stopTick();
    this.current = undefined;
    this.saved.clear();
    for (const entry of branch) {
      if (entry.type !== "custom" || entry.customType !== THOUGHT_ENTRY || !entry.data || typeof entry.data !== "object") continue;
      const { at, lengths, runs } = entry.data as Partial<ThoughtRecord>;
      if (typeof at === "number" && Array.isArray(lengths) && Array.isArray(runs)) this.saved.set(thoughtKey(at, lengths), runs);
    }
  }

  /** Returns the formatted duration (e.g. "3s") for a thinking run, or undefined when unknown. */
  labelFor(message: { timestamp?: number; content?: readonly { type: string; thinking?: string }[] }, runIndex: number, indices: readonly number[], lengths: readonly number[], now = Date.now()): string | undefined {
    const done = this.finalized.get(message)?.[runIndex];
    if (done !== undefined) return formatSeconds(done);
    const liveMap = this.live.get(message);
    if (liveMap) {
      let total = 0;
      let found = false;
      let isOpen = false;
      for (const idx of indices) {
        const entry = liveMap.get(idx);
        if (!entry) continue;
        found = true;
        if (entry.end === undefined) isOpen = true;
        total += Math.max(0, (entry.end ?? now) - entry.start);
      }
      if (found) return isOpen && total < 1000 ? undefined : formatSeconds(total);
    }
    if (message.timestamp !== undefined) {
      const restored = this.saved.get(thoughtKey(message.timestamp, lengths))?.[runIndex];
      if (restored !== undefined) return formatSeconds(restored);
    }
    return undefined;
  }

  dispose(): void {
    this.stopTick();
  }

  private scheduleTick(): void {
    if (this.tick || !this.onTick) return;
    this.tick = setInterval(() => this.onTick?.(), 1000);
    this.tick.unref();
  }

  private stopTick(): void {
    if (!this.tick) return;
    clearInterval(this.tick);
    this.tick = undefined;
  }
}

const thoughtKey = (at: number, lengths: readonly number[]): string => `${at}:${lengths.join(",")}`;

/** Groups consecutive non-empty thinking blocks exactly as Pi's AssistantMessageComponent does. */
export function thinkingRuns(content: readonly { type: string; thinking?: string }[]): { indices: number[]; text: string }[] {
  const runs: { indices: number[]; text: string }[] = [];
  for (let i = 0; i < content.length; i++) {
    if (content[i]?.type !== "thinking") continue;
    const indices: number[] = [];
    const blocks: string[] = [];
    for (; i < content.length && content[i]?.type === "thinking"; i++) {
      const text = content[i]?.thinking?.trim() ?? "";
      if (text) {
        indices.push(i);
        blocks.push(text);
      }
    }
    i--;
    if (blocks.length) runs.push({ indices, text: blocks.join("\n\n") });
  }
  return runs;
}

/** The detail belongs to the message that failed, even when the next failure has the same wording. */
export class ViewState {
  readonly thoughts = new Thoughts();
  private readonly errors = new WeakMap<object, { sentence: string; detail: string }>();
  // Pi copies a message on its way from an extension to the terminal.
  private readonly errorsByTime = new Map<number, { sentence: string; detail: string }>();
  /** Set by Transcript so steps.ts only advertises ctrl+o on the last turn. */
  inLastTurn: (callId: string) => boolean = () => true;
  /** Set by Transcript so Composer's ctrl+o toggles the last turn alone. */
  toggleLastTurn: (() => void) | undefined;

  rememberError(message: object, humanSentence: string, detail: string): void {
    if (!detail || detail === humanSentence) return;
    const error = { sentence: humanSentence, detail };
    this.errors.set(message, error);
    if ("timestamp" in message && typeof message.timestamp === "number") this.errorsByTime.set(message.timestamp, error);
  }

  errorDetail(message: object | undefined, humanSentence: string): string | undefined {
    if (!message) return;
    const error = this.errors.get(message) ?? ("timestamp" in message && typeof message.timestamp === "number" ? this.errorsByTime.get(message.timestamp) : undefined);
    return error?.sentence === humanSentence ? error.detail : undefined;
  }
}

/** Index in `children` of the last user message, or -1 if none. Scans backwards so a 4,000-message chat stays O(1). */
export function lastTurnFrom(children: readonly Component[]): number {
  for (let i = children.length - 1; i >= 0; i--) {
    const child = children[i];
    if (child instanceof UserMessageComponent || child instanceof SkillInvocationMessageComponent) return i;
  }
  return -1;
}

/** Sets every thinking run on an AssistantMessageComponent open (`expanded = true`) or closed (`expanded = false`). */
function setAssistantThoughts(component: AssistantMessageComponent, expanded: boolean): boolean {
  const message = (component as unknown as { lastMessage?: { content?: { type: string; thinking?: string }[] } }).lastMessage;
  const runs = message?.content ? thinkingRuns(message.content) : [];
  if (!runs.length) return false;
  const overrides = (component as unknown as { thinkingVisibilityOverrides: Map<number, boolean> }).thinkingVisibilityOverrides;
  for (let i = 0; i < runs.length; i++) overrides.set(i, !expanded);
  (component as unknown as { updateContent(msg: unknown): void }).updateContent(message);
  return true;
}

/** Whether any non-empty thinking run on an AssistantMessageComponent is currently open. */
function thoughtExpansionState(component: AssistantMessageComponent): { count: number; open: number } {
  const host = component as unknown as {
    lastMessage?: { content?: { type: string; thinking?: string }[] };
    hideThinkingBlock: boolean;
    thinkingVisibilityOverrides: Map<number, boolean>;
  };
  const runs = host.lastMessage?.content ? thinkingRuns(host.lastMessage.content) : [];
  let open = 0;
  for (let i = 0; i < runs.length; i++) {
    const hidden = host.thinkingVisibilityOverrides.get(i) ?? host.hideThinkingBlock;
    if (!hidden) open++;
  }
  return { count: runs.length, open };
}

/** Toggles all tools and thinking blocks in the last turn alone. Returns whether anything changed. */
export function toggleLastTurn(chat: Container, hidden: { has(child: Component): boolean }): { changed: boolean; from: number } {
  const from = lastTurnFrom(chat.children);
  if (from < 0) return { changed: false, from };
  const slice = chat.children.slice(from + 1).filter((child) => !hidden.has(child));
  const tools = slice.filter((child): child is ToolExecutionComponent => child instanceof ToolExecutionComponent);
  const assistants = slice.filter((child): child is AssistantMessageComponent => child instanceof AssistantMessageComponent);
  let total = tools.length;
  let open = tools.filter((tool) => Boolean((tool as unknown as { expanded?: boolean }).expanded)).length;
  for (const assistant of assistants) {
    const state = thoughtExpansionState(assistant);
    total += state.count;
    open += state.open;
  }
  if (total === 0) return { changed: false, from };
  const expand = open < total;
  for (const tool of tools) tool.setExpanded(expand);
  for (const assistant of assistants) setAssistantThoughts(assistant, expand);
  return { changed: true, from };
}

// ---- Pi hooks (installed once at start, or explicitly in unit tests)

const streams = new WeakSet<object>();
const streamingTables = new WeakSet<object>();
let activeThoughts: Thoughts = new Thoughts();
let onThoughtToggle: (() => void) | undefined;
const thoughtRegions = new WeakSet<Component>();
const thoughtRowKinds = new WeakMap<readonly string[], ReadonlyMap<number, ThoughtRowKind>>();

export function setActiveView(thoughts: Thoughts, onToggle?: () => void): void {
  activeThoughts = thoughts;
  onThoughtToggle = onToggle;
}

/** Pi reuses each Markdown object across chunks. Once the answer is complete, let its tables settle. */
export function noteMarkdownStream(markdown: Markdown, streaming: boolean): void {
  if (streaming) streams.add(markdown);
  else if (streams.delete(markdown) && streamingTables.delete(markdown)) markdown.invalidate();
}

/** Row kinds ("header" | "body") recorded for a rendered AssistantMessageComponent output array, shifted by `trim`. */
export function thoughtKindsOf(source: readonly string[] | undefined, trim: number): ReadonlyMap<number, ThoughtRowKind> | undefined {
  const raw = source && thoughtRowKinds.get(source);
  if (!raw || raw.size === 0) return undefined;
  const shifted = new Map<number, ThoughtRowKind>();
  for (const [row, kind] of raw) if (row >= trim) shifted.set(row - trim, kind);
  return shifted.size ? shifted : undefined;
}

const mutedThemes = new WeakSet<MarkdownTheme>();

/** Muted theme for opened thinking Markdown so formatting renders cleanly without accent colours or code cushions. */
function thinkingMarkdownTheme(base: MarkdownTheme): MarkdownTheme {
  if (mutedThemes.has(base)) return base;
  const plainText = (text: string) => text;
  const theme: MarkdownTheme = {
    ...base,
    heading: plainText,
    link: plainText,
    linkUrl: () => "",
    code: plainText,
    codeBlock: plainText,
    codeBlockBorder: () => "",
    quote: plainText,
    quoteBorder: plainText,
    hr: plainText,
    listBullet: (text) => text.replace(/^- /, "• "),
    bold: plainText,
    italic: plainText,
    strikethrough: plainText,
    underline: plainText,
    highlightCode: undefined,
  };
  mutedThemes.add(theme);
  return theme;
}

let watched = false;

/** Hooks Pi's Markdown table renderer, list bullet/1-char code theme, and AssistantMessageComponent thinking blocks. */
export function watchView(): void {
  if (watched) return;
  watched = true;

  // 1. Boxless GFM tables fed by Pi's own marked tokens, with streaming stability.
  const mdProto = Markdown.prototype as unknown as {
    renderTable(token: TableToken, width: number, nextTokenType?: string, styleContext?: StyleContext): string[];
    renderInlineTokens(tokens: unknown[], styleContext?: StyleContext): string;
    theme: MarkdownTheme;
  };
  mdProto.renderTable = function (token: TableToken, width: number, nextTokenType?: string, styleContext?: StyleContext) {
    // A blank line after the table can arrive before the next word. All columns stay put until the answer ends.
    const streaming = streams.has(this);
    if (streaming) streamingTables.add(this);
    return renderBoxlessTable(token, width, {
      renderInline: (tokens, ctx) => this.renderInlineTokens(tokens, ctx),
      bold: (text) => this.theme.bold(text),
      rule: (text) => this.theme.hr(text),
      ...(nextTokenType !== undefined ? { nextTokenType } : {}),
      ...(styleContext !== undefined ? { styleContext } : {}),
      streaming,
    });
  };

  // 2. Unordered bullets become "• " at the source (never corrupting "-" in table col 0), and 1-sign inline code stays plain.
  const modeProto = InteractiveMode.prototype as unknown as { getMarkdownThemeWithSettings(): MarkdownTheme };
  const origTheme = modeProto.getMarkdownThemeWithSettings;
  modeProto.getMarkdownThemeWithSettings = function () {
    const base = origTheme.call(this);
    return {
      ...base,
      listBullet: (text: string) => base.listBullet(text.replace(/^- /, "• ")),
      code: (text: string) => (isOneSign(text) ? text : base.code(text)),
    };
  };

  // 3. Collapsible `▸ Thought` with seconds, muted text and `▾` when opened, and row-kind tracking for Transcript/answer.ts.
  type AssistantHost = {
    contentContainer: Container;
    hideThinkingBlock: boolean;
    markdownTheme: MarkdownTheme;
    hiddenThinkingLabel: string;
    outputPad: number;
    markdownTransformers: unknown[];
    lastMessage?: {
      timestamp?: number;
      stopReason?: string;
      errorMessage?: string;
      content: { type: string; text?: string; thinking?: string }[];
    };
    hasToolCalls: boolean;
    isStreaming: boolean;
    messageId?: string;
    timestamp?: number;
    thinkingVisibilityOverrides: Map<number, boolean>;
    markdownSlots: { kind: string; markdown: Markdown }[];
    zoneLines?: { source: string[]; lines: string[] };
    render(width: number): readonly string[];
    updateContent(message: AssistantHost["lastMessage"], isStreaming?: boolean): void;
  };

  const assistantProto = AssistantMessageComponent.prototype as unknown as AssistantHost;
  const origUpdate = assistantProto.updateContent;
  const origAssistantRender = assistantProto.render;

  assistantProto.updateContent = function (this: AssistantHost, message, isStreaming = this.isStreaming) {
    const runs = message ? thinkingRuns(message.content) : [];
    const prevLabel = this.hiddenThinkingLabel;
    if (runs.length) this.hiddenThinkingLabel ||= "▸ Thought";
    try {
      origUpdate.call(this, message, isStreaming);
    } finally {
      this.hiddenThinkingLabel = prevLabel;
    }
    for (const slot of this.markdownSlots) noteMarkdownStream(slot.markdown, isStreaming);
    if (!message || !runs.length) return;

    const lengths = runs.map((run) => run.text.length);
    let runIndex = 0;
    const { children } = this.contentContainer;
    for (let i = 0; i < children.length && runIndex < runs.length; i++) {
      const child = children[i];
      if (!(child instanceof MouseRegion)) continue;
      const run = runs[runIndex]!;
      const index = runIndex++;
      const hidden = this.thinkingVisibilityOverrides.get(index) ?? this.hideThinkingBlock;
      let cachedLabel = "";
      let cachedRow: string[] = [];
      const header: Component = {
        invalidate() {
          cachedLabel = "";
        },
        render: () => {
          const secs = activeThoughts.labelFor(message, index, run.indices, lengths);
          const next = `${hidden ? "▸" : "▾"} Thought${secs ? `  ${secs}` : ""}`;
          if (next !== cachedLabel) {
            cachedLabel = next;
            cachedRow = [next];
          }
          return cachedRow;
        },
      };
      let body: Component;
      if (hidden) {
        body = header;
      } else {
        const container = new Container();
        container.addChild(header);
        // Reuse Pi's existing Markdown slot inside the region if present, restyled with the muted thinking theme.
        const inner = (child as unknown as { child?: Component }).child;
        const markdown = inner instanceof Markdown ? inner : new Markdown(run.text, this.outputPad, 0, thinkingMarkdownTheme(this.markdownTheme));
        const host = markdown as unknown as { theme: MarkdownTheme; defaultTextStyle: undefined };
        if (!mutedThemes.has(host.theme) || host.defaultTextStyle !== undefined) {
          host.theme = thinkingMarkdownTheme(this.markdownTheme);
          host.defaultTextStyle = undefined;
          markdown.invalidate();
        }
        container.addChild(markdown);
        body = container;
      }
      const region = new MouseRegion(body, (event) => {
        if (event.type !== "click" || event.button !== "left" || (event.clickCount ?? 1) !== 1) return undefined;
        this.thinkingVisibilityOverrides.set(index, !hidden);
        if (this.lastMessage) this.updateContent(this.lastMessage);
        onThoughtToggle?.();
        return { handled: true, render: true };
      });
      thoughtRegions.add(region);
      children[i] = region;
    }
  };

  assistantProto.render = function (this: AssistantHost, width: number) {
    const lines = origAssistantRender.call(this, width);
    if (!lines.length || thoughtRowKinds.has(lines) || !this.contentContainer?.children.some((child) => thoughtRegions.has(child))) {
      return lines;
    }
    const kinds = new Map<number, ThoughtRowKind>();
    let row = 0;
    for (const child of this.contentContainer.children) {
      const height = child.render(width).length;
      if (thoughtRegions.has(child) && height > 0) {
        kinds.set(row, "header");
        for (let r = row + 1; r < row + height; r++) kinds.set(r, "body");
      }
      row += height;
    }
    thoughtRowKinds.set(lines, kinds);
    return lines;
  };
}
