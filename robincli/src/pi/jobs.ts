/** Commands and helpers share a chat's running list. Each output view reads a small window of its log. */
import { closeSync, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { isAbsolute, relative } from "node:path";
import { plain } from "../tools/shell.ts";

export type JobStatus = "running" | "done" | "failed" | "stopped";

export type HelperStep = {
  verb: string;
  doneVerb: string;
  failedVerb: string;
  subject: string;
  ink: "path" | "typed" | "soft";
  /** Lowercase present-tense words shown while running, e.g. "reading app.js". */
  doing: string;
  running: boolean;
  failed?: boolean;
};

export type CommandJob = {
  readonly kind: "command";
  readonly id: string;
  /** Label shown in the running bar and /jobs: the command on one line. */
  label: string;
  /** Clean command as written by the model or person (never internal prefixes). */
  command: string;
  readonly started: number;
  ended?: number;
  status: JobStatus;
  exitCode?: number | null;
  log: string;
  identity?: string | null;
  stop(): void;
};

export type HelperJob = {
  readonly kind: "helper";
  readonly id: string;
  readonly agent?: string;
  readonly task: string;
  /** Shown in /jobs: "scout: where prices are rounded" or the task when unnamed. */
  readonly label: string;
  /** Short name shown in the bar above the box: agent name if set, else "helper". */
  readonly barName: string;
  readonly started: number;
  ended?: number;
  status: JobStatus;
  /** Current live step in lowercase words, e.g. "reading app.js". */
  doing?: string;
  readonly steps: HelperStep[];
  answer?: string;
  stoppedByUser?: boolean;
  stop(): void;
};

export type JobItem = CommandJob | HelperJob;

export class JobsRegistry {
  private readonly items = new Map<string, JobItem>();
  private readonly listeners = new Set<() => void>();

  add(item: JobItem): void {
    this.items.set(item.id, item);
    this.notify();
  }

  get(id: string): JobItem | undefined {
    return this.items.get(id);
  }

  update(id: string, change: (item: JobItem) => void): void {
    const item = this.items.get(id);
    if (!item) return;
    change(item);
    this.notify();
  }

  /** Running items first (oldest started first, so rows don't jump), then ended items (newest ended first). */
  all(): JobItem[] {
    const running: JobItem[] = [];
    const ended: JobItem[] = [];
    for (const item of this.items.values()) (item.status === "running" ? running : ended).push(item);
    running.sort((a, b) => a.started - b.started);
    ended.sort((a, b) => (b.ended ?? b.started) - (a.ended ?? a.started));
    return [...running, ...ended];
  }

  running(): JobItem[] {
    return this.all().filter((item) => item.status === "running");
  }

  hasAny(): boolean {
    return this.items.size > 0;
  }

  clear(): void {
    if (!this.items.size) return;
    this.items.clear();
    this.notify();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  notify(): void {
    for (const listener of [...this.listeners]) listener();
  }
}

// ---- clean command names --------------------------------------------------------------------------------------------

/** Ctrl+B receives the exact prefix Pi added. Never guess which lines are the person's. */
export function cleanCommand(raw: string, shellPrefix?: string): string {
  return (shellPrefix && raw.startsWith(`${shellPrefix}\n`) ? raw.slice(shellPrefix.length + 1) : raw).trim();
}

// ---- durations and helper step phrasing -----------------------------------------------------------------------------

/** Elapsed time in the chat, a thought, a helper step or the list of jobs. */
export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const shortPath = (raw: string, cwd: string): string => {
  const short = isAbsolute(raw) ? relative(cwd, raw) : raw;
  return (short.startsWith("..") ? raw : short).replaceAll("\\", "/") || ".";
};
const clip = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`);

/** Turns a helper's internal tool call into plain English words for the chat line and /jobs. */
export function describeHelperStep(toolName: string, args: Record<string, unknown>, cwd: string, told: (text: string) => string = (text) => text): Omit<HelperStep, "running" | "failed"> {
  const str = (value: unknown) => (typeof value === "string" ? told(value) : "");
  const path = shortPath(str(args.path) || str(args.file_path) || ".", cwd);
  switch (toolName) {
    case "read":
      return { verb: "Reading", doneVerb: "Read", failedVerb: "Did not read", subject: path, ink: "path", doing: `reading ${path}` };
    case "ls":
      return { verb: "Listing", doneVerb: "Listed", failedVerb: "Did not list", subject: path, ink: "path", doing: `listing ${path}` };
    case "grep":
    case "find": {
      const pattern = clip(oneLine(str(args.pattern)), 32);
      return { verb: "Searching for", doneVerb: "Searched for", failedVerb: "Did not search for", subject: pattern, ink: "typed", doing: `searching for ${pattern}` };
    }
    default: {
      const words = toolName.replace(/^mcp__/, "").replaceAll("__", " ").replaceAll("_", " ");
      return { verb: `Using ${words}`, doneVerb: `Used ${words}`, failedVerb: `Did not use ${words}`, subject: "", ink: "soft", doing: `using ${words}` };
    }
  }
}

// ---- wake_on deduplication ------------------------------------------------------------------------------------------

const TIMESTAMP = /^(?:\[(?:\d{4}-\d\d-\d\d[T ])?\d{1,2}:\d\d(?::\d\d)?(?:\.\d+)?Z?\]|\d{1,2}:\d\d:\d\d(?:\.\d+)?)\s+/;

/** A heartbeat can change the clock or the counter. A different port, path or error code is new information. */
export function normalizeWakeLine(line: string): string {
  return plain(line).trim().replace(TIMESTAMP, "").replace(/\s+#\d+$/, "").replace(/\s+/g, " ").slice(0, 512);
}

/** Keeps repeated matching lines from waking the model more than once per job. */
export class WakeDeduper {
  private readonly seen = new Map<string, Set<string>>();

  /** Returns only lines whose normalized form has not yet woken the model for `jobId`. */
  take(jobId: string, lines: readonly string[]): string[] {
    let known = this.seen.get(jobId);
    if (!known) this.seen.set(jobId, (known = new Set()));
    const fresh: string[] = [];
    for (const line of lines) {
      const key = normalizeWakeLine(line);
      if (!key || known.has(key)) continue;
      if (known.size >= 512) known.delete(known.values().next().value!);
      known.add(key);
      fresh.push(line.slice(0, 4000));
      if (fresh.length >= 100) break;
    }
    return fresh;
  }

  forget(jobId: string): void {
    this.seen.delete(jobId);
  }

  clear(): void {
    this.seen.clear();
  }
}

// Keep two neighbouring pages, bounded by bytes and lines. No amount of scrollback changes the memory ceiling.
const CHUNK_BYTES = 64 * 1024;
const PAGE_LINES = 512;
const MAX_LINE_CHARS = 4_000;

/** Resolve progress redraws and strip terminal controls before the text reaches the sheet. */
export function cleanLogLine(raw: string): string {
  const parts = plain(raw).split("\r");
  const shown = parts.findLast((part) => part.trim()) ?? "";
  const tidy = shown.replaceAll("\t", "  ").trimEnd();
  if (tidy.length <= MAX_LINE_CHARS) return tidy;
  const side = MAX_LINE_CHARS / 2 - 1;
  return `${tidy.slice(0, side).replace(/[\ud800-\udbff]$/, "")}…${tidy.slice(-side).replace(/^[\udc00-\udfff]/, "")}`;
}

type LogPage = { start: number; end: number; lines: string[] };

/** The original log may disappear when a write fails. Never follow a new file through its old name. */
export function logIdentity(path: string): string | null {
  if (!isAbsolute(path)) return null;
  try {
    const file = lstatSync(path, { bigint: true });
    return file.isFile() && file.nlink === 1n ? `${file.dev}:${file.ino}` : null;
  } catch {
    return null;
  }
}

export class LogWindow {
  private readonly path: string;
  private readonly identity: string | null;
  private pages: LogPage[] = [];
  private fileSize = 0;

  constructor(path: string, identity = logIdentity(path)) {
    this.path = path;
    this.identity = identity;
  }

  get atStart(): boolean {
    return !this.pages[0]?.start;
  }

  get atEnd(): boolean {
    return (this.pages.at(-1)?.end ?? 0) >= this.fileSize;
  }

  lines(): string[] {
    return this.pages.flatMap((page) => page.lines);
  }

  openTail(): boolean {
    return this.withFile((fd, size) => {
      this.pages = [readPage(fd, size, size, true)];
      return true;
    });
  }

  openHead(): boolean {
    return this.withFile((fd, size) => {
      this.pages = [readPage(fd, size, 0, false)];
      return true;
    });
  }

  /** Rereading the last page also handles a line or a UTF-8 character split over two writes. */
  refreshTail(): boolean {
    return this.withFile((fd, size) => {
      if (size === this.pages.at(-1)?.end) return false;
      this.pages = [readPage(fd, size, size, true)];
      return true;
    });
  }

  refreshSize(): void {
    this.withFile(() => false);
  }

  /** Return the number of logical lines prepended, before wrapping for this terminal. */
  loadEarlier(): number {
    const first = this.pages[0];
    if (!first?.start) return 0;
    let added = 0;
    this.withFile((fd, size) => {
      const earlier = readPage(fd, size, Math.min(size, first.start), true);
      this.pages = [earlier, first];
      added = earlier.lines.length;
      return true;
    });
    return added;
  }

  /** Return the number removed from the top. The current page stays in view while the next arrives. */
  loadLater(): number {
    const last = this.pages.at(-1);
    if (!last) return 0;
    let removed = 0;
    this.withFile((fd, size) => {
      if (last.end >= size) return false;
      if (this.pages.length > 1) removed = this.pages[0]!.lines.length;
      this.pages = [last, readPage(fd, size, last.end, false)];
      return true;
    });
    return removed;
  }

  private withFile(read: (fd: number, size: number) => boolean): boolean {
    if (!this.identity || logIdentity(this.path) !== this.identity) return false;
    let fd: number | undefined;
    try {
      fd = openSync(this.path, "r");
      const file = fstatSync(fd, { bigint: true });
      if (!file.isFile() || file.nlink !== 1n || `${file.dev}:${file.ino}` !== this.identity) return false;
      this.fileSize = Number(file.size);
      return read(fd, this.fileSize);
    } catch {
      return false;
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  }
}

/** Scan newlines as bytes first. A page of empty lines costs the same as an ordinary page. */
function readPage(fd: number, size: number, edge: number, backward: boolean): LogPage {
  const offset = backward ? Math.max(0, edge - CHUNK_BYTES) : edge;
  const length = backward ? edge - offset : Math.min(CHUNK_BYTES, size - offset);
  const data = Buffer.allocUnsafe(length);
  const got = readSync(fd, data, 0, length, offset);
  const bytes = data.subarray(0, got);
  let start = 0;
  let end = got;
  if (backward) {
    let at = end - (bytes[end - 1] === 10 ? 2 : 1);
    for (let i = 0; i < PAGE_LINES && at >= 0; i++) {
      const nl = bytes.lastIndexOf(10, at);
      if (nl < 0) break;
      if (i === PAGE_LINES - 1 || offset > 0) start = nl + 1;
      at = nl - 1;
    }
    while (start < end && (bytes[start]! & 0xc0) === 0x80) start++;
  } else {
    let at = 0;
    for (let i = 0; i < PAGE_LINES && at < got; i++) {
      const nl = bytes.indexOf(10, at);
      if (nl < 0) break;
      at = nl + 1;
      if (i === PAGE_LINES - 1 || offset + got < size) end = at;
    }
    // A single very long line can fill a page without a newline.
    if (end === got && offset + end < size && bytes[end - 1] !== 10) {
      end--;
      while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end--;
    }
  }
  const text = bytes.toString("utf8", start, end);
  const lines = text ? text.replace(/\n$/, "").split("\n").map(cleanLogLine) : [];
  return { start: offset + start, end: offset + end, lines };
}
