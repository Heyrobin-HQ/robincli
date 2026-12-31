/** What the agent does, one tidy line per call, and its changes as rows of old and new code. */
import { readFileSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { generateDiffString, getLanguageFromPath, highlightCode, type ToolRenderers, type ToolRendererResolver } from "@earendil-works/pi-coding-agent";
import { type Component, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { diffWordsWithSpace } from "diff";
import type { Ink } from "../../look/themes.ts";
import { patchPaths } from "../../tools/patch.ts";
import { look as stat } from "../../tools/paths.ts";
import { visible } from "../../tools/claude.ts";
import { ENDED, plain as unstyled } from "../../tools/shell.ts";
import { SAID_INSTEAD, SAID_NO } from "../guard.ts";
import type { HelperDetails } from "../helper.ts";
import { cleanCommand, formatDuration } from "../jobs.ts";
import { jobCommands } from "../reports.ts";
import { HINT } from "../secrets.ts";
import type { Look } from "./look.ts";
import type { Layer } from "./paint.ts";
import { INDENT } from "./sheet.ts";
import { fit, fitPath, oneLine, plain } from "./text.ts";

const DIFF_ROWS = 24;
const OUTPUT_ROWS = 8;
const EXPANDED_ROWS = 400;
/** Fewer columns than this say nothing of a line of output. */
const LEAST_OUTPUT = 16;
/** A command that takes long keeps this many columns beside its output. */
const COMMAND_ROOM = 40;

type Args = Record<string, unknown>;
/** Verb while it runs, once it is done, and when it was not allowed. A change that failed was not made either. */
type Verb = readonly [doing: string, done: string, refused: string];
/** Why a call came back without a result. `calm`: nothing went wrong, the person or a rule stopped it. */
type Failure = { reason: string; calm?: true; refused?: true };

/** What a folded line says about one call. */
export type Step = {
  verb: Verb;
  subject: string;
  /** Path or command cut to one word or name, for a line that holds several. */
  short: string;
  /** What the subject is. */
  ink: Ink;
  running: boolean;
  refused: boolean;
  /** Ended from outside, by the person or a time limit. */
  stopped?: boolean;
  failed?: boolean;
  /** The line says "stopped", so the answer's own "Stopped" right below it is left out. */
  saysStopped?: boolean;
  /** Set while a call takes long. */
  long: Long;
};
/** How long a call has been running, the last line a command wrote, or a helper's live step. */
type Long = { time?: string; last?: string; doing?: string };
type FileDiff = { path: string; diff: string; mark?: string };
type State = {
  output?: string;
  diff?: string;
  /** One per file, from GPT's patch tool. */
  diffs?: FileDiff[];
  /** Computed once, before the file changes, so an approval can show it. */
  preview?: { diff: string | undefined };
  /** One muted line left in the chat after the `question` tool is answered. */
  summary?: string;
  /** When it began to run. */
  since?: number | undefined;
  /** Live steps and state of a helper call. */
  helper?: HelperDetails["helper"];
  long: Long;
};
type Context = Omit<Parameters<NonNullable<ToolRenderers["renderCall"]>>[2], "state"> & { state: State };
const isArgs = (value: unknown): value is Args => typeof value === "object" && value !== null;

const string = (value: unknown) => (typeof value === "string" ? value : "");
const pathOf = (args: Args) => string(args.path) || string(args.file_path);

export type DiffLine = {
  sign: string;
  number: string;
  code: string;
};

const MAX_WORD_DIFF = 2000;
const graphemes = new Intl.Segmenter();

/** Snaps UTF-16 ranges outward to grapheme cluster boundaries so ANSI never splits ZWJ emoji or combining marks. */
function snapRanges(text: string, ranges: readonly (readonly [number, number])[]): [number, number][] {
  if (!ranges.length) return [];
  if (/^[\x00-\x7f]*$/.test(text)) return mergeRanges(ranges);
  const bounds: [number, number][] = [];
  for (const { index, segment } of graphemes.segment(text)) bounds.push([index, index + segment.length]);
  const snapped: [number, number][] = [];
  for (const [start, end] of ranges) {
    let from = start;
    let to = end;
    for (const [a, b] of bounds) {
      if (a <= start && start < b) from = a;
      if (a < end && end <= b) {
        to = b;
        break;
      }
    }
    snapped.push([from, to]);
  }
  return mergeRanges(snapped);
}

function mergeRanges(ranges: readonly (readonly [number, number])[]): [number, number][] {
  const out: [number, number][] = [];
  for (const [start, end] of ranges) {
    if (start >= end) continue;
    const prev = out.at(-1);
    if (prev && start <= prev[1]) prev[1] = Math.max(prev[1], end);
    else out.push([start, end]);
  }
  return out;
}

/** UTF-16 ranges of the words that differ between an old and a new line. */
export function wordMarks(oldText: string, newText: string): { old: [number, number][]; new: [number, number][] } {
  if (!oldText || !newText || oldText === newText || oldText.length + newText.length > MAX_WORD_DIFF) return { old: [], new: [] };
  let indent = 0;
  while (indent < oldText.length && indent < newText.length && oldText[indent] === newText[indent] && /\s/.test(oldText[indent]!)) indent++;
  const onlySpace = oldText.trim() === newText.trim();
  const parts = diffWordsWithSpace(oldText.slice(indent), newText.slice(indent), { maxEditLength: 128 });
  if (!parts) return { old: [], new: [] };
  const oldRaw: [number, number][] = [];
  const newRaw: [number, number][] = [];
  let oldPos = indent;
  let newPos = indent;
  let sameNonWs = 0;
  for (const part of parts) {
    const len = part.value.length;
    const hasWord = /\S/.test(part.value);
    if (part.removed) {
      if (onlySpace || hasWord) oldRaw.push([oldPos, oldPos + len]);
      oldPos += len;
    } else if (part.added) {
      if (onlySpace || hasWord) newRaw.push([newPos, newPos + len]);
      newPos += len;
    } else {
      sameNonWs += part.value.replace(/\s+/g, "").length;
      oldPos += len;
      newPos += len;
    }
  }
  if (!onlySpace) {
    const shorter = Math.min(oldText.replace(/\s+/g, "").length, newText.replace(/\s+/g, "").length);
    if (shorter > 0 && sameNonWs / shorter < 0.35) return { old: [], new: [] };
  }
  return { old: snapRanges(oldText, oldRaw), new: snapRanges(newText, newRaw) };
}

/** Pairs consecutive removed and added lines to mark changed words without touching offscreen lines. */
function marksByLine(lines: readonly DiffLine[], active: ReadonlySet<DiffLine>): Map<DiffLine, [number, number][]> {
  const map = new Map<DiffLine, [number, number][]>();
  for (let at = 0; at < lines.length; ) {
    if (lines[at]!.sign !== "-") {
      at++;
      continue;
    }
    let remEnd = at;
    while (lines[remEnd]?.sign === "-") remEnd++;
    let addEnd = remEnd;
    while (lines[addEnd]?.sign === "+") addEnd++;
    const pairs = Math.min(remEnd - at, addEnd - remEnd);
    for (let i = 0; i < pairs; i++) {
      const removed = lines[at + i]!;
      const added = lines[remEnd + i]!;
      if (!active.has(removed) && !active.has(added)) continue;
      const found = wordMarks(removed.code, added.code);
      if (found.old.length) map.set(removed, found.old);
      if (found.new.length) map.set(added, found.new);
    }
    at = addEnd;
  }
  return map;
}

/** Parses Pi's diff string (`+12 code`, `-12 code`, ` 12 code`, `   ...`) into lines numbered for the current file. */
export function parseDiffLines(diff: string, clean: (text: string) => string): DiffLine[] {
  // Pi numbers unchanged lines as in the old file. Shift them, so the numbers match the file as it is now.
  let shift = 0;
  return diff.split(/\r?\n/).map((line) => {
    const [, sign = "…", digits = "", code = ""] = /^([+ -])\s*(\d+) ([^]*)$/.exec(line) ?? [];
    shift += sign === "+" ? 1 : sign === "-" ? -1 : 0;
    return { sign, number: sign === " " ? String(Number(digits) + shift) : digits, code: visible(clean(code).replaceAll("\t", "  ")) };
  });
}

export function diffCounts(look: Look, added: number, removed: number, on: Layer = "page", minus: "-" | "−" = "−"): string {
  const { paint } = look;
  return [added && paint.fg("good", `+${added}`, on), removed && paint.fg("bad", `${minus}${removed}`, on)].filter(Boolean).join(" ");
}

export function diffHeading(
  look: Look,
  verb: string,
  path: string,
  width: number,
  options: { from?: string; tail?: string; on?: Layer; indent?: string } = {},
): string {
  const { paint } = look;
  const { from, tail = "", on = "page", indent = " ".repeat(INDENT) } = options;
  const room = Math.max(8, width - visibleWidth(indent) - visibleWidth(verb) - 1 - visibleWidth(plain(tail)));
  if (from) {
    const full = `${from} to ${path}`;
    if (visibleWidth(full) <= room) {
      return `${indent}${paint.fg("muted", `${verb} `, on)}${paint.fg("path", from, on)}${paint.fg("muted", " to ", on)}${paint.fg("path", path, on)}${tail}`;
    }
    const each = Math.max(4, Math.floor((room - 4) / 2));
    return `${indent}${paint.fg("muted", `${verb} `, on)}${paint.fg("path", fitPath(from, each), on)}${paint.fg("muted", " to ", on)}${paint.fg("path", fitPath(path, Math.max(4, room - 4 - each)), on)}${tail}`;
  }
  return `${indent}${paint.fg("muted", `${verb} `, on)}${paint.fg("path", fitPath(path, room), on)}${tail}`;
}

export type RenderDiffOptions = {
  room: number;
  ground?: Layer;
  minus?: "-" | "−";
  digits?: number;
  /** The complete, unpaired edit when only a slice of it is being drawn. */
  source?: readonly DiffLine[];
};

/** Draws changed and unchanged lines in one shared style for both chat edits and /diff. */
export function renderDiffLines(
  look: Look,
  lines: readonly DiffLine[],
  path: string,
  width: number,
  { room, ground = "page", minus = "−", digits: fixedDigits, source }: RenderDiffOptions,
): { rows: string[]; hidden: number; added: number; removed: number } {
  const { paint } = look;
  const ordered = source ? lines : pairLongBlocks(lines);
  // Slice before syntax highlighting and word-diffing so a 10,000-line file renders only what can be seen.
  const limit = Number.isFinite(room) ? Math.min(ordered.length, room + 2) : ordered.length;
  const visibleSlice = ordered.slice(0, limit);
  const active = new Set(visibleSlice);
  const marks = marksByLine(source ?? lines, active);
  const language = getLanguageFromPath(path);
  const side = (drop: string) => {
    const kept = visibleSlice.filter((line) => line.sign !== drop && line.sign !== "…");
    if (!kept.length) return new Map<DiffLine, string>();
    const colored = highlightCode(kept.map((line) => line.code).join("\n"), language);
    return new Map(kept.map((line, index) => [line, colored[index] ?? line.code]));
  };
  const [now, then] = [side("-"), side("+")];
  let digits = fixedDigits ?? 2;
  if (fixedDigits === undefined) {
    for (const line of lines) if (line.number.length > digits) digits = line.number.length;
  }
  const rows: { layer: Layer; text: string }[] = [];
  const isChanged = (row: { layer: Layer } | undefined) => row !== undefined && row.layer !== ground;
  const resetBg = paint.colorless ? "" : "\x1b[49m";
  let used = 0;
  for (const line of visibleSlice) {
    if (rows.length >= room && used < ordered.length - 1) break;
    used++;
    if (line.sign === "…") {
      rows.push({ layer: ground, text: paint.fg("muted", `${" ".repeat(digits - 1)}…`, ground) });
      continue;
    }
    const layer: Layer = line.sign === "+" ? "added" : line.sign === "-" ? "removed" : ground;
    const ink = line.sign === "+" ? "good" : line.sign === "-" ? "bad" : "muted";
    const raw = (line.sign === "-" ? then : now).get(line) ?? line.code;
    const code = layer === "added" || layer === "removed" ? paint.diffCode(raw, layer, marks.get(line)) : paint.code(raw, ground);
    const glyph = line.sign === "-" ? minus : line.sign;
    const gutter = `${paint.fg(layer === ground ? "muted" : ink, line.number.padStart(digits), layer)} ${paint.fg(ink, glyph, layer)} `;
    const wrapWidth = Math.max(8, width - digits - 5);
    for (const [index, part] of wrapTextWithAnsi(code, wrapWidth).entries()) {
      rows.push({ layer, text: (index ? " ".repeat(digits + 3) : gutter) + part + (layer === ground ? "" : resetBg) });
    }
  }
  const drawn: string[] = [];
  for (let at = 0; at < rows.length; ) {
    const changed = isChanged(rows[at]);
    let end = at + 1;
    while (end < rows.length && isChanged(rows[end]) === changed) end++;
    const run = rows.slice(at, end);
    drawn.push(...(changed ? paint.band(run, width, ground) : run.map(({ text }) => ` ${text}`)));
    at = end;
  }
  let added = 0;
  let removed = 0;
  for (const line of lines) {
    if (line.sign === "+") added++;
    else if (line.sign === "-") removed++;
  }
  return { rows: drawn, hidden: lines.length - used, added, removed };
}

/** A long run of changed lines reads better as old, new, old, new than as a wall of red followed by a wall of green. */
export function pairLongBlocks(lines: readonly DiffLine[]): DiffLine[] {
  const out: DiffLine[] = [];
  for (let at = 0; at < lines.length; ) {
    const run = (sign: string, from: number) => {
      let end = from;
      while (lines[end]?.sign === sign) end++;
      return lines.slice(from, end);
    };
    const removed = run("-", at);
    const added = run("+", at + removed.length);
    if (removed.length > DIFF_ROWS / 3 && removed.length === added.length) out.push(...removed.flatMap((line, index) => [line, added[index] ?? line]));
    else out.push(...removed, ...added);
    at += removed.length + added.length;
    const next = lines[at];
    if (removed.length + added.length === 0 && next) {
      out.push(next);
      at++;
    }
  }
  return out;
}

/** The diffs in what a tool returned beside its text. */
function diffsOf(details: unknown): FileDiff[] {
  const list = isArgs(details) && Array.isArray(details.diffs) ? details.diffs : [];
  return list.filter((entry): entry is FileDiff => isArgs(entry) && typeof entry.path === "string" && typeof entry.diff === "string");
}

/** Draws once per width and theme. Pi makes a new one whenever the call changes. */
class Row implements Component {
  private lines: string[] = [];
  private width = -1;
  private paint: unknown;
  private wasWaiting = false;
  private time = "";
  private readonly look: Look;
  private readonly draw: (width: number) => string[];
  private readonly isWaiting: () => boolean;
  private readonly lasts: () => string;

  constructor(look: Look, draw: (width: number) => string[], isWaiting: () => boolean, lasts: () => string) {
    this.look = look;
    this.draw = draw;
    this.isWaiting = isWaiting;
    this.lasts = lasts;
  }

  invalidate(): void {
    this.width = -1;
  }

  render(width: number): string[] {
    const { paint } = this.look;
    const waiting = this.isWaiting();
    const time = this.lasts();
    if (width !== this.width || waiting !== this.wasWaiting || paint !== this.paint || time !== this.time) this.lines = waiting ? [] : this.draw(width);
    this.width = width;
    this.paint = paint;
    this.wasWaiting = waiting;
    this.time = time;
    return this.lines;
  }
}

/** A text of a Windows file as a diff counts its lines. */
const unix = (value: unknown): string => string(value).replaceAll("\r\n", "\n");

/** Old and new text of the file this call changes, read before it runs. `hide`: the file has the keys, and the call their marks. */
function previewDiff(tool: string, args: Args, cwd: string, hide: Look["hide"]): string | undefined {
  const path = resolve(cwd, pathOf(args));
  let before = "";
  try {
    // This is drawn before anybody has said yes, so nothing is read from another computer.
    if (stat(path)?.isFile()) before = hide(readFileSync(path, "utf8").replaceAll("\r\n", "\n"));
    else if (tool === "edit") return undefined;
  } catch {
    if (tool === "edit") return undefined;
  }
  if (tool === "write") return generateDiffString(before, hide(unix(args.content)), 3).diff;
  let after = before;
  for (const edit of Array.isArray(args.edits) ? args.edits : []) {
    const [from, to] = [unix(edit?.oldText), unix(edit?.newText)];
    if (!from || !after.includes(from)) return undefined;
    after = after.replace(from, () => to);
  }
  return after === before ? undefined : generateDiffString(before, after, 3).diff;
}

/** What GPT's patch did to a file, by the mark the tool gives it. */
const PATCHED: Record<string, string> = { A: "Created", D: "Deleted", R: "Moved", M: "Edited" };
const EDIT: Verb = ["Editing", "Edited", "Did not edit"];
const WRITE: Verb = ["Writing", "Wrote", "Did not write"];
const RUN: Verb = ["Running", "Ran", "Did not run"];
const OFFERS: Verb = ["Looking at", "Looked at", "Did not look at"];
const RESOURCE: Verb = ["Reading", "Read", "Did not read"];

/** The triangle hangs in the margin, so the words keep their column. */
function stepLine(look: Look, verb: string, subject: string, ink: Ink, opened: boolean): string {
  const { paint } = look;
  return ` ${paint.fg("muted", opened ? "▾" : "▸", "page")} ${paint.fg("muted", `${verb} `, "page")}${paint.fg(ink, subject, "page")}`;
}

/** What a line that takes long says beside its words: the time, and of the last line of output or helper step what there is room for. */
function longTail(look: Look, { time, last, doing }: Long, room: number): string {
  if (doing) {
    const timePart = time ? `  ${time}` : "";
    const free = room - timePart.length - 2;
    const shown = free >= 6 ? fit(doing, free) : "";
    const parts = [shown, time].filter(Boolean).join("  ");
    return parts ? `  ${look.paint.fg("muted", parts, "page")}` : "";
  }
  if (!time) return "";
  const free = room - time.length - 5;
  return `  ${look.paint.fg("muted", last && free >= LEAST_OUTPUT ? `${time} · ${fit(last, free)}` : time, "page")}`;
}

/** What a command wrote last. A line that rewrites itself, such as a progress bar, counts as it stands now. */
const lastLine = (output: string): string => oneLine(output.split("\n").map((line) => plain(line).split("\r").findLast((part) => part.trim()) ?? "").findLast(Boolean) ?? "");

/** Several calls as one sentence: "Read price.ts, catalog.ts and 2 more". The number stays when the names have to give way. */
export function groupLine(look: Look, callIds: readonly string[], width: number): string {
  const { paint } = look;
  const offers = new Set<string>();
  const group = callIds.flatMap((id) => look.steps.get(id) ?? []).filter((step) => {
    // Reading the resources and their templates is one look at a server.
    if (step.verb !== OFFERS) return true;
    const key = step.verb[step.running ? 0 : step.refused ? 2 : 1] + step.subject;
    if (offers.has(key)) return false;
    offers.add(key);
    return true;
  });
  // The activity belongs to one helper. Keep it beside that name while its siblings appear together in /jobs.
  const live = group.findLast((step) => step.running && step.verb[0] === "Asking" && step.long.doing);
  const steps = live ? [live] : group;
  const room = look.measure(width);
  const build = (count: number, from = 0) => {
    let verb = "";
    const parts = steps.slice(from, from + count).map((step, index) => {
      const next = step.stopped ? "Stopped" : step.verb[step.running ? 0 : step.refused ? 2 : 1];
      const words = next === verb ? "" : paint.fg("muted", `${index ? next[0]?.toLowerCase() + next.slice(1) : next} `, "page");
      verb = next;
      return words + paint.fg(step.ink, step.short, "page");
    });
    const rest = steps.length - from - count;
    return { said: parts.join(paint.fg("muted", ", ", "page")), more: rest ? ` and ${rest} more` : "" };
  };
  const wide = ({ said, more }: ReturnType<typeof build>) => visibleWidth(said) + more.length;
  const latest = steps.findLast((step) => step.running && (step.long.doing || step.long.time))?.long ?? {};
  const reserve = live ? Math.min(wide(build(1)), Math.floor(room / 2)) : 0;
  const long = latest.doing && reserve + visibleWidth(latest.doing) + (latest.time?.length ?? 0) + 4 > room
    ? { ...latest, time: "" } : latest;
  const own = room - visibleWidth(plain(longTail(look, { time: long.time, last: "", ...(long.doing ? { doing: long.doing } : {}) }, room - reserve)));
  let count = steps.length;
  while (count > 1 && wide(build(count)) > own) count--;
  const { said, more } = build(count);
  const first = steps[0];
  // If the lookup and its one read do not fit together, keep the address
  // visible. They still expand together when the person opens this group.
  if (count === 1 && first?.verb === OFFERS && steps.length === 2 && steps[1]?.verb === RESOURCE) {
    const rows = [said, build(1, 1).said].flatMap((part) => wrapTextWithAnsi(part, room));
    return ` ${paint.fg("muted", "▸", "page")} ${rows.join("\n   ")}`;
  }
  if (count === 1 && (first?.verb === OFFERS || first?.verb === RESOURCE) && visibleWidth(said) + more.length > own) {
    const words = wrapTextWithAnsi(said, room);
    if (more) words.push(paint.fg("muted", more.trim(), "page"));
    return ` ${paint.fg("muted", "▸", "page")} ${words.join("\n   ")}`;
  }
  const words = fit(said, own - more.length) + (more && paint.fg("muted", more, "page"));
  return ` ${paint.fg("muted", "▸", "page")} ${words}${longTail(look, long, room - visibleWidth(words))}`;
}

export function toolRows(look: Look): ToolRendererResolver {
  const shown = (path: string, cwd: string) => {
    const short = isAbsolute(path) ? relative(cwd, path) : path;
    return (short.startsWith("..") ? path : short).replaceAll("\\", "/") || ".";
  };
  /** What else our tools say about a change is for the model, and so stays with it. */
  const failure = (output: string, isChange = false, isFile = isChange): Failure => {
    // A command stopped with Esc says so in its last row, behind what it had printed.
    if (/(^|\n)Command aborted\s*$/.test(output)) return { reason: "stopped", calm: true };
    const line = oneLine(output.split("\n").find((text) => text.trim()) ?? "");
    if (line === SAID_NO || line === SAID_INSTEAD) return { reason: "", calm: true, refused: true };
    // The reason was written for the model. Its first sentence is worth reading for the person too.
    const why = /^Not run: (.+?)(?:, so nothing is changed.*)?(?:\. .*|\.?)$/.exec(line)?.[1];
    if (why) return { reason: why.replace("your user's", "your"), calm: true, refused: true };
    if (/^Stopped: the last \d+ calls/.test(line)) return { reason: "stopped, it went in circles", calm: true };
    if (/^(Operation|Request was) aborted/.test(line)) return { reason: "stopped", calm: true };
    // These two are written to the model, and the way out would be cut off.
    const closed = /so it stays closed unless the user names that (path|address)/.exec(line)?.[1];
    if (closed) return { reason: `${closed === "path" ? "private" : "on your own network"}, name it in the chat to open it`, calm: true, refused: true };
    if (/somebody else changed this file since/.test(line)) return { reason: "it changed since I read it" };
    // Only for tools that work on files. A server's "Project not found" is its own word.
    if (isFile && /ENOENT|^There is no such file|not found\.?$|does not exist/i.test(line) && !line.startsWith("Tool ")) return { reason: "no such file" };
    if (isFile && /^(?:(?:Error: )?EBUSY: |The file is open in another program or protected\.)/.test(line)) return { reason: "it is open in another program or protected" };
    if (/EACCES|EPERM|permission denied/i.test(line)) return { reason: "no permission" };
    if (isFile && /could not find|must be unique|occurrences/i.test(line)) return { reason: "the text to change didn't match" };
    const cause = /(The disk is full|is (?:read-only|open in|being changed)[^,]*), so no file was changed/.exec(line)?.[1];
    if (cause) return { reason: cause.replace(/^The/, "the").replace(/^is/, "it is") };
    return { reason: isChange ? "" : line };
  };
  const pad = " ".repeat(INDENT);
  /** Changed lines are solid rows from edge to edge; unchanged ones stand on the ground. A note takes a row, so it never hides a single line. */
  const diffRows = (diff: string, path: string, width: number, room: number) =>
    renderDiffLines(look, parseDiffLines(diff, look.told), path, width, { room });
  const more = (hidden: number, id?: string) => {
    const key = look.keyFor("app.tools.expand");
    return pad + look.paint.fg("muted", `${hidden} more lines`, "page") + (key && (!id || (look.view?.inLastTurn(id) ?? true)) ? look.paint.fg("muted", ", ", "page") + look.paint.fg("soft", key, "page") : "");
  };

  /** A changed file: its name, how much changed, and the rows. */
  const changed = (verb: string, path: string, diff: string, width: number, room: number, id?: string): string[] => {
    // A picture, an empty file, a new name: there are no lines to show.
    if (!diff) return [heading(verb, path, width)];
    const { rows, hidden, added, removed } = diffRows(diff, path, width, room);
    const counts = diffCounts(look, added, removed, "page", "−");
    return [heading(verb, path, width, `  ${counts}`), ...rows, ...(hidden ? [more(hidden, id)] : [])];
  };
  const heading = (verb: string, path: string, width: number, tail = "") =>
    `${pad}${look.paint.fg("muted", `${verb} `, "page")}${look.paint.fg("path", fitPath(path, look.measure(width) - 10 - visibleWidth(plain(tail))), "page")}${tail}`;

  /** GPT's patch can change several files at once. */
  const patched = (args: Args, context: Context) => (width: number): string[] => {
    const { state } = context;
    const names = patchPaths(string(args.input)).map((path) => shown(path, context.cwd)).join(", ") || "files";
    if (context.isError) return [heading(EDIT[2], names, width, outcome(failure(state.output ?? "", true), width))];
    // An empty list at the end: the patch left everything as it was.
    if (!state.diffs?.length) return [state.diffs && !context.isPartial ? `${pad}${look.paint.fg("muted", "Nothing to change in ", "page")}${look.paint.fg("path", names, "page")}` : heading(EDIT[context.isPartial ? 0 : 1], names, width)];
    const room = context.expanded ? EXPANDED_ROWS : Math.max(4, Math.floor(DIFF_ROWS / state.diffs.length));
    const told = state.diffs.filter(({ mark }) => mark !== "");
    return told.flatMap(({ path, diff, mark = "M" }, index) => [...(index ? [""] : []), ...changed(PATCHED[mark] ?? "Edited", shown(path, context.cwd), diff, width, room, context.toolCallId)]);
  };

  const change = (tool: string, args: Args, context: Context) => (width: number): string[] => {
    const { state } = context;
    const path = shown(pathOf(args), context.cwd);
    if (context.argsComplete && !state.preview && !state.diff && context.isPartial) state.preview = { diff: previewDiff(tool, args, context.cwd, look.hide) };
    const diff = context.isError ? undefined : (state.diff ?? state.preview?.diff ?? (tool === "write" && context.argsComplete ? generateDiffString("", unix(args.content)).diff : undefined));
    const verbs = tool === "write" ? WRITE : EDIT;
    const verb = verbs[context.isPartial ? 0 : 1];
    if (context.isError) return [heading(verbs[2], path, width, outcome(failure(state.output ?? "", true), width))];
    if (!diff) return [heading(verb, path, width)];
    return changed(verb, path, diff, width, context.expanded ? EXPANDED_ROWS : DIFF_ROWS, context.toolCallId);
  };
  /** How a call ended, when that is worth a word. */
  const outcome = ({ reason, calm }: Failure, width: number) => (reason ? `  ${look.paint.fg(calm ? "muted" : "bad", fit(look.told(reason), Math.max(12, Math.floor(width / 2))), "page")}` : "");

  /** One tidy line. Opening it puts what the tool said below. */
  const step = (verb: Verb, ink: "path" | "typed" | "soft", subject: string, short: string, context: Context, isFile = false) => {
    const cut = ink === "path" ? fitPath : fit;
    const isShell = verb === RUN;
    const output = () => unstyled((context.state.output ?? "").replace(/\r\n?/g, "\n").replace(/^\(no output\)$|\s*Command exited with code \d+\s*$/, "").replace(/\n\s*\n(\s*\n)+/g, "\n\n")).trimEnd();
    const seen: Step = { verb, subject, short, ink, running: context.isPartial, refused: false, failed: false, long: context.state.long };
    look.steps.set(context.toolCallId, seen);
    return (width: number): string[] => {
      const { paint } = look;
      const said = output();
      // Stopped from outside is not a failure. A command that never started says so.
      const end = isShell && context.isError ? ENDED.exec(said) : null;
      const never = isShell && context.isError && /^Operation aborted/.test(said);
      const failed: Failure | undefined = end ? { reason: end[1] ? `at its time limit of ${end[1]} s` : "", calm: true } : never ? { reason: "", calm: true, refused: true } : context.isError ? failure(said, false, isFile) : undefined;
      const printed = end ? said.slice(0, end.index).trimEnd() : said;
      seen.refused = failed?.refused === true;
      // What failed was not done. A command that failed did run.
      seen.failed = failed !== undefined && !failed.calm && !isShell;
      // After a while a command goes on by itself, and has not run yet.
      const isMoved = isShell && said.startsWith("Still running after ");
      if (isMoved) seen.verb = ["Starting", "Started", "Did not start"];
      seen.stopped = end !== null;
      seen.saysStopped = end !== null || failed?.reason === "stopped";
      // A command that went wrong opens by itself: its last lines are what matters next.
      const hasMore = isShell && failed !== undefined && !failed.calm;
      const opened = (context.expanded && !failed?.refused) || hasMore;
      const room = look.measure(width) - 14;
      const tail = failed ? outcome(hasMore ? { reason: "failed" } : failed, width) : isMoved ? outcome({ reason: "goes on in the background", calm: true }, width) : longTail(look, context.state.long, room - Math.min(COMMAND_ROOM, visibleWidth(subject)));
      const action = end ? "Stopped" : seen.verb[context.isPartial ? 0 : failed?.refused || seen.failed ? 2 : 1];
      const full = verb === RESOURCE || verb === OFFERS;
      const line = stepLine(look, action, full ? subject : cut(subject, room - visibleWidth(plain(tail))), ink, opened) + tail;
      const heading = full ? wrapTextWithAnsi(line, look.measure(width) + 3).map((part, index) => index ? pad + part : part) : [line];
      if (!opened || !printed || (failed && !hasMore && !end)) return heading;
      const all = printed.split("\n").flatMap((text) => wrapTextWithAnsi(paint.fg("muted", text.replaceAll("\t", "  "), "page"), look.measure(width)));
      while (all.length && plain(all.at(-1) ?? "") === "") all.pop();
      const over = all.length - (context.expanded ? EXPANDED_ROWS : OUTPUT_ROWS);
      const hidden = over > 1 ? over : 0;
      return [...heading, ...(hidden ? [more(hidden, context.toolCallId)] : []), ...all.slice(hidden).map((text) => pad + text)];
    };
  };

  const draw = (tool: string, args: Args, context: Context): ((width: number) => string[]) => {
    const path = shown(pathOf(args) || ".", context.cwd);
    const name = path.split("/").at(-1) ?? path;
    switch (tool) {
      case "edit":
      case "write":
        return change(tool, args, context);
      case "apply_patch":
        return patched(args, context);
      case "bash":
      case "powershell": {
        const command = oneLine(cleanCommand(string(args.command)));
        return step(RUN, "typed", command, fit(command, 32), context);
      }
      case "bg_run": {
        const command = oneLine(string(args.name) || cleanCommand(string(args.command)));
        return step(["Starting", "Started", "Did not start"], "typed", command, fit(command, 32), context);
      }
      case "bg_status":
        return step(["Looking at", "Looked at", "Did not look at"], "soft", "what runs in the background", "background", context);
      case "bg_kill": {
        const command = oneLine(jobCommands.get(string(args.id)) ?? string(args.id));
        return step(["Stopping", "Stopped", "Did not stop"], "typed", command, fit(command, 32), context);
      }
      case "read":
        return step(["Reading", "Read", "Did not read"], "path", path, name, context, true);
      case "ls":
        return step(["Listing", "Listed", "Did not list"], "path", path, name, context, true);
      case "grep":
      case "find": {
        const pattern = oneLine(string(args.pattern));
        return step(["Searching for", "Searched for", "Did not search for"], "typed", pattern, fit(pattern, 32), context, true);
      }
      case "helper": {
        const agent = oneLine(string(args.agent)) || context.state.helper?.agent || "";
        const task = oneLine(string(args.task));
        const who = agent || "a helper";
        const seen: Step = { verb: ["Asking", "Asked", "Did not ask"], subject: who, short: agent || fit(task, 32) || "a helper", ink: "soft", running: context.isPartial, refused: false, failed: false, long: context.state.long };
        look.steps.set(context.toolCallId, seen);
        return (width: number): string[] => {
          const { paint } = look;
          const info = context.state.helper;
          const stoppedByUser = info?.stoppedByUser === true;
          const said = unstyled((context.state.output ?? "").replace(/\r\n?/g, "\n")).trimEnd();
          const failed: Failure | undefined = !stoppedByUser && context.isError ? failure(said) : undefined;
          seen.running = context.isPartial;
          seen.refused = failed?.refused === true;
          seen.failed = failed !== undefined && !failed.calm;
          seen.stopped = stoppedByUser || failed?.reason === "stopped";
          seen.saysStopped = seen.stopped;
          const opened = context.expanded && !failed?.refused;
          const verb = stoppedByUser ? "Stopped" : seen.verb[context.isPartial ? 0 : failed?.refused || seen.failed ? 2 : 1];
          const room = Math.max(1, look.measure(width) - verb.length - 1);
          const labelSubject = context.isPartial || stoppedByUser || agent ? who : `${who} ${task}`.trim();
          const tail = failed ? outcome(failed, width) : stoppedByUser ? "" : longTail(look, context.state.long, room - Math.min(COMMAND_ROOM, visibleWidth(labelSubject)));
          const line = stepLine(look, verb, fit(labelSubject, room - visibleWidth(plain(tail))), "soft", opened) + tail;
          if (!opened) return [line];
          const out: string[] = [line];
          for (const entry of info?.steps ?? []) {
            const entryVerb = entry.running ? entry.verb : entry.failed ? entry.failedVerb : entry.doneVerb;
            const entrySub = entry.subject ? visible(look.told(entry.subject)) : "";
            out.push(`${pad}${paint.fg("muted", entrySub ? `${entryVerb} ` : entryVerb, "page")}${entrySub ? paint.fg(entry.ink, entrySub, "page") : ""}`);
          }
          if (stoppedByUser) {
            out.push(`${pad}${paint.fg("muted", "Stopped.", "page")}`);
          } else if (!context.isPartial && said && !failed) {
            const answerLines = said.split("\n").flatMap((text) => wrapTextWithAnsi(paint.fg("muted", text.replaceAll("\t", "  "), "page"), look.measure(width)));
            while (answerLines.length && plain(answerLines.at(-1) ?? "") === "") answerLines.pop();
            const over = answerLines.length - EXPANDED_ROWS;
            const hidden = over > 1 ? over : 0;
            if (answerLines.length) out.push(...(hidden ? [more(hidden)] : []), ...answerLines.slice(hidden).map((text) => pad + text));
          }
          return out;
        };
      }
      case "websearch": {
        const query = oneLine(string(args.query));
        return step(["Searching the web for", "Searched the web for", "Did not search the web for"], "typed", query, fit(query, 32), context);
      }
      case "webfetch": {
        const url = string(args.url).replace(/^https?:\/\//, "");
        return step(["Reading", "Read", "Did not read"], "path", url, url.split("/")[0] ?? url, context);
      }
      case "list_mcp_resources":
      case "list_mcp_resource_templates": {
        const server = oneLine(string(args.server));
        const subject = server ? `what ${server} offers` : "what these servers offer";
        return step(OFFERS, "soft", subject, subject, context);
      }
      case "read_mcp_resource": {
        const server = oneLine(string(args.server));
        const uri = oneLine(string(args.uri));
        const subject = server ? `${uri} from ${server}` : uri;
        return step(RESOURCE, "typed", subject, subject, context);
      }
      case "question":
        return (width: number): string[] => {
          if (context.isPartial) return [];
          if (context.isError) return /^Operation aborted/.test(context.state.output ?? "") ? [`${pad}${look.paint.fg("muted", "Stopped", "page")}`] : [];
          const { summary } = context.state;
          return summary ? [`${pad}${look.paint.fg("muted", fit(look.told(summary), look.measure(width)), "page")}`] : [];
        };
      default: {
        const words = tool.replace(/^mcp__/, "").replaceAll("__", " ").replaceAll("_", " ");
        const subject = oneLine(string(Object.values(args).find((value) => typeof value === "string")));
        return step([`Using ${words}`, `Used ${words}`, `Did not use ${words}`], "typed", subject, fit(subject, 24), context);
      }
    }
  };

  /** Counts while the call runs, and looks at the time and the output once a second. */
  const lasts = (kind: "shell" | "helper" | "other", { state, toolCallId, isPartial, executionStarted }: Context): string => {
    const { long } = state;
    if (!isPartial || !executionStarted || look.question?.callId === toolCallId || look.activity.kind === "idle") {
      state.since = undefined;
      long.doing = undefined;
      long.time = "";
      long.last = "";
      return "";
    }
    state.since ??= Date.now();
    if (kind === "helper") {
      const ms = Date.now() - state.since;
      const next = 1000 - (ms % 1000);
      look.wake(next);
      long.doing = state.helper?.doing;
      long.time = ms >= 1000 ? formatDuration(ms) : "";
      long.last = "";
      return `${long.doing ?? ""}|${long.time}`;
    }
    const time = look.lasting(state.since) || "";
    if (time !== long.time) long.last = time && kind === "shell" ? lastLine(state.output ?? "") : "";
    return (long.time = time);
  };

  return (tool): ToolRenderers => ({
    renderShell: "self",
    renderCall(args, _theme, context) {
      context.state.long ??= {};
      const isChange = ["edit", "write", "apply_patch"].includes(tool);
      const isAsk = tool === "question";
      const kind = tool === "bash" || tool === "powershell" ? "shell" : tool === "helper" ? "helper" : "other";
      return new Row(
        look,
        draw(tool, !isArgs(args) ? {} : isChange ? args : Object.fromEntries(Object.entries(args).map(([name, value]) => [name, typeof value === "string" ? look.told(value) : value])), context),
        () => look.question?.callId === context.toolCallId && !isChange,
        () => (isChange || isAsk ? "" : lasts(kind, context)),
      );
    },
    renderResult(result, _options, _theme, context) {
      const state: State = context.state;
      // What is said to the model alone about its marks says nothing to the person.
      state.output = look.told(result.content.map((part) => (part.type === "text" && part.text !== HINT ? part.text : "")).join("\n"));
      const details: unknown = result.details;
      if (isArgs(details) && typeof details.diff === "string") state.diff = details.diff;
      if (isArgs(details) && typeof details.summary === "string") state.summary = details.summary;
      if (isArgs(details) && isArgs(details.helper)) state.helper = details.helper as HelperDetails["helper"];
      state.diffs = diffsOf(details);
      return { render: () => [], invalidate() {} };
    },
  });
}
