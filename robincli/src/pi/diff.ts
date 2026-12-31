/** Collects what changed for /diff: from the undo journal (last message, whole chat) and from Git (not committed). */
import { isUtf8 } from "node:buffer";
import { lstat, readdir } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { diffLines } from "diff";
import { visible } from "../tools/claude.ts";
import { decodeEntry, digest } from "../tools/journal.ts";
import { projectRoot, real, within } from "../tools/paths.ts";
import { askGit, mayAsk } from "../tools/repo.ts";
import { trusted } from "../tools/trust.ts";
import { type MayRead, publicFile, regularBytes } from "./attachments.ts";
import type { DiffLine } from "./screen/steps.ts";

/** Custom session entry written under an answer whose turn changed two files or more. */
export const DIFF_SUMMARY = "robin-diff-summary";
export type DiffSummary = { message: string; files: number; added: number; removed: number };

export type DiffTabId = "last" | "chat" | "git";
export type DiffFileKind = "edit" | "add" | "delete" | "rename";

export type DiffFile = {
  path: string;
  from?: string;
  kind: DiffFileKind;
  binary: boolean;
  added: number;
  removed: number;
  lines: DiffLine[];
};

export type DiffScope = {
  id: DiffTabId;
  label: string;
  empty: string;
  files: DiffFile[];
  added: number;
  removed: number;
};

export type DiffData = {
  scopes: DiffScope[];
  initial: number;
};

const CHANGE_ENTRY = "robin-change";
const CONTEXT = 3;
/** Files larger than this are treated as binary/unreadable for diffing so memory stays bounded. */
const MAX_DIFF_BYTES = 10 * 1024 * 1024;
/** Middle regions larger than this use the linear Patience-anchor diff instead of quadratic Myers. */
const MYERS_LIMIT = 2000;
const EMPTY_TREE_SHA1 = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const EMPTY_TREE_SHA256 = "6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321";

type Mark = { sha: string; size: number };
type ChangeRef = { id: string; message: string; paths: string[] };

const isBinary = (data: Buffer | null): boolean => data !== null && (data.includes(0) || !isUtf8(data));
const cleanText = (text: string): string => visible(text.replaceAll("\t", "  "));
const plain = (s: string) => s;

/** Mask a full side at once. A token can span several lines, so cleaning lines separately isn't sufficient. */
function safeSide(rows: string[], clean: (s: string) => string): string[] {
  if (clean === plain || !rows.length) return rows;
  const joined = rows.join("\n");
  const shown = clean(joined);
  if (joined === shown) return rows;
  const split = shown.split("\n");
  return split.length === rows.length ? split : rows.map(() => "…");
}

function maskPatch(lines: DiffLine[], clean: (s: string) => string): void {
  // Read each side before inserting line numbers and +/- signs.
  for (const omit of ["+", "-"]) {
    const side = lines.filter((line) => line.sign !== omit && line.sign !== "…");
    const codes = safeSide(side.map((line) => line.code), clean);
    side.forEach((line, i) => { line.code = cleanText(codes[i]!); });
  }
}

export function shownPath(path: string, cwd: string, clean: (s: string) => string): string {
  const base = real(cwd);
  const rel = isAbsolute(path) ? relative(base, real(path)) : path;
  const shown = rel.replaceAll("\\", "/") || ".";
  return visible(clean(shown));
}

function splitLines(text: string): string[] {
  if (!text) return [];
  const normalized = text.replace(/\r\n?/g, "\n");
  const trimmed = normalized.endsWith("\n") ? normalized.slice(0, -1) : normalized;
  return trimmed.split("\n");
}

type LineOp = { kind: "same"; oldAt: number; newAt: number; count: number } | { kind: "del"; oldAt: number; count: number } | { kind: "add"; newAt: number; count: number };

/** Longest increasing subsequence of matched b-indices for Patience-style anchoring. */
function lis(pairs: readonly (readonly [number, number])[]): [number, number][] {
  if (!pairs.length) return [];
  const tails: number[] = [];
  const prev = new Int32Array(pairs.length).fill(-1);
  for (let i = 0; i < pairs.length; i++) {
    const val = pairs[i]![1];
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pairs[tails[mid]!]![1] < val) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[i] = tails[lo - 1]!;
    tails[lo] = i;
  }
  const out: [number, number][] = [];
  for (let at = tails.at(-1) ?? -1; at >= 0; at = prev[at]!) out.push([pairs[at]![0], pairs[at]![1]]);
  return out.reverse();
}

/** O(N log N) anchor diff so a 10,000-changed-row file completes in a few milliseconds. */
function fastOps(oldLines: readonly string[], newLines: readonly string[], oldStart: number, oldEnd: number, newStart: number, newEnd: number, out: LineOp[], depth = 0): void {
  let a0 = oldStart;
  let b0 = newStart;
  let a1 = oldEnd;
  let b1 = newEnd;
  while (a0 < a1 && b0 < b1 && oldLines[a0] === newLines[b0]) {
    a0++;
    b0++;
  }
  if (a0 > oldStart) out.push({ kind: "same", oldAt: oldStart, newAt: newStart, count: a0 - oldStart });
  let suffix = 0;
  while (a1 > a0 && b1 > b0 && oldLines[a1 - 1] === newLines[b1 - 1]) {
    a1--;
    b1--;
    suffix++;
  }
  const aLen = a1 - a0;
  const bLen = b1 - b0;
  if (aLen === 0 || bLen === 0) {
    if (aLen > 0) out.push({ kind: "del", oldAt: a0, count: aLen });
    if (bLen > 0) out.push({ kind: "add", newAt: b0, count: bLen });
  } else if (depth < 48) {
    const uniqueA = new Map<string, number>();
    for (let i = a0; i < a1; i++) {
      const line = oldLines[i]!;
      uniqueA.set(line, uniqueA.has(line) ? -1 : i);
    }
    const uniqueB = new Map<string, number>();
    for (let i = b0; i < b1; i++) {
      const line = newLines[i]!;
      uniqueB.set(line, uniqueB.has(line) ? -1 : i);
    }
    const shared: [number, number][] = [];
    for (const [line, ai] of uniqueA) {
      if (ai < 0) continue;
      const bi = uniqueB.get(line);
      if (bi !== undefined && bi >= 0) shared.push([ai, bi]);
    }
    const anchors = lis(shared);
    if (!anchors.length) {
      out.push({ kind: "del", oldAt: a0, count: aLen });
      out.push({ kind: "add", newAt: b0, count: bLen });
    } else {
      let curA = a0;
      let curB = b0;
      for (const [ai, bi] of anchors) {
        if (ai > curA || bi > curB) fastOps(oldLines, newLines, curA, ai, curB, bi, out, depth + 1);
        out.push({ kind: "same", oldAt: ai, newAt: bi, count: 1 });
        curA = ai + 1;
        curB = bi + 1;
      }
      if (curA < a1 || curB < b1) fastOps(oldLines, newLines, curA, a1, curB, b1, out, depth + 1);
    }
  } else {
    out.push({ kind: "del", oldAt: a0, count: aLen });
    out.push({ kind: "add", newAt: b0, count: bLen });
  }
  if (suffix > 0) out.push({ kind: "same", oldAt: a1, newAt: b1, count: suffix });
}

function coalesceOps(ops: readonly LineOp[]): LineOp[] {
  const merged: LineOp[] = [];
  for (const op of ops) {
    const prev = merged.at(-1);
    if (prev && prev.kind === op.kind) prev.count += op.count;
    else merged.push({ ...op });
  }
  return merged;
}

/** Computes diff lines between two UTF-8 strings, fast even for 10,000+ changed rows. */
export function diffText(before: string | null, after: string | null, clean: (s: string) => string = plain): { lines: DiffLine[]; added: number; removed: number } {
  if (before === null && after === null) return { lines: [], added: 0, removed: 0 };
  if (before === null) {
    const news = safeSide(splitLines(after!), clean);
    return {
      lines: news.map((code, i) => ({ sign: "+", number: String(i + 1), code: cleanText(code) })),
      added: news.length,
      removed: 0,
    };
  }
  if (after === null) {
    const olds = safeSide(splitLines(before), clean);
    return {
      lines: olds.map((code, i) => ({ sign: "-", number: String(i + 1), code: cleanText(code) })),
      added: 0,
      removed: olds.length,
    };
  }
  const oldLines = splitLines(before);
  const newLines = splitLines(after);
  let prefix = 0;
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) prefix++;
  let suffix = 0;
  while (suffix < oldLines.length - prefix && suffix < newLines.length - prefix && oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]) suffix++;
  if (prefix + suffix === oldLines.length && oldLines.length === newLines.length) return { lines: [], added: 0, removed: 0 };

  const rawOps: LineOp[] = [];
  if (prefix > 0) rawOps.push({ kind: "same", oldAt: 0, newAt: 0, count: prefix });
  const oldEnd = oldLines.length - suffix;
  const newEnd = newLines.length - suffix;
  const midCount = oldEnd - prefix + (newEnd - prefix);
  let usedMyers = false;
  if (midCount <= MYERS_LIMIT) {
    const oldMid = oldLines.slice(prefix, oldEnd);
    const newMid = newLines.slice(prefix, newEnd);
    const changes = diffLines(oldMid.length ? `${oldMid.join("\n")}\n` : "", newMid.length ? `${newMid.join("\n")}\n` : "", { timeout: 60 });
    if (changes) {
      usedMyers = true;
      let o = prefix;
      let n = prefix;
      for (const change of changes) {
        const count = change.count ?? splitLines(change.value).length;
        if (change.removed) {
          rawOps.push({ kind: "del", oldAt: o, count });
          o += count;
        } else if (change.added) {
          rawOps.push({ kind: "add", newAt: n, count });
          n += count;
        } else {
          rawOps.push({ kind: "same", oldAt: o, newAt: n, count });
          o += count;
          n += count;
        }
      }
    }
  }
  if (!usedMyers) fastOps(oldLines, newLines, prefix, oldEnd, prefix, newEnd, rawOps);
  if (suffix > 0) rawOps.push({ kind: "same", oldAt: oldEnd, newAt: newEnd, count: suffix });

  const shownOld = safeSide(oldLines, clean);
  const shownNew = safeSide(newLines, clean);
  const ops = coalesceOps(rawOps);
  const lines: DiffLine[] = [];
  let added = 0;
  let removed = 0;
  let seenChange = false;
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i]!;
    if (op.kind === "del") {
      seenChange = true;
      removed += op.count;
      for (let k = 0; k < op.count; k++) lines.push({ sign: "-", number: String(op.oldAt + k + 1), code: cleanText(shownOld[op.oldAt + k]!) });
      continue;
    }
    if (op.kind === "add") {
      seenChange = true;
      added += op.count;
      for (let k = 0; k < op.count; k++) lines.push({ sign: "+", number: String(op.newAt + k + 1), code: cleanText(shownNew[op.newAt + k]!) });
      continue;
    }
    const hasNextChange = i < ops.length - 1;
    if (!seenChange && !hasNextChange) continue;
    if (!seenChange) {
      const start = Math.max(0, op.count - CONTEXT);
      for (let k = start; k < op.count; k++) lines.push({ sign: " ", number: String(op.newAt + k + 1), code: cleanText(shownNew[op.newAt + k]!) });
    } else if (!hasNextChange) {
      const end = Math.min(op.count, CONTEXT);
      for (let k = 0; k < end; k++) lines.push({ sign: " ", number: String(op.newAt + k + 1), code: cleanText(shownNew[op.newAt + k]!) });
    } else if (op.count <= CONTEXT * 2 + 1) {
      for (let k = 0; k < op.count; k++) lines.push({ sign: " ", number: String(op.newAt + k + 1), code: cleanText(shownNew[op.newAt + k]!) });
    } else {
      for (let k = 0; k < CONTEXT; k++) lines.push({ sign: " ", number: String(op.newAt + k + 1), code: cleanText(shownNew[op.newAt + k]!) });
      lines.push({ sign: "…", number: "", code: "" });
      for (let k = op.count - CONTEXT; k < op.count; k++) lines.push({ sign: " ", number: String(op.newAt + k + 1), code: cleanText(shownNew[op.newAt + k]!) });
    }
  }
  return { lines, added, removed };
}

/** Collects journal change references from the active session branch. */
export function journalChanges(branch: readonly SessionEntry[], scope: "last" | "chat", sessionId?: string): ChangeRef[] {
  const all: ChangeRef[] = [];
  let currentMessage = "start";
  let lastUserMessage: string | undefined;
  for (const entry of branch) {
    if (entry.type === "message" && entry.message.role === "user") {
      currentMessage = entry.id;
      lastUserMessage = entry.id;
      continue;
    }
    if (entry.type !== "custom" || entry.customType !== CHANGE_ENTRY) continue;
    const data = entry.data as { id?: unknown; paths?: unknown; message?: unknown; session?: unknown } | undefined;
    if (!data || typeof data.id !== "string" || !Array.isArray(data.paths)) continue;
    if (sessionId && data.session !== undefined && sessionId !== data.session) continue;
    const paths = data.paths.filter((p): p is string => typeof p === "string");
    const message = typeof data.message === "string" ? data.message : currentMessage;
    all.push({ id: data.id, message, paths });
  }
  if (scope === "chat") return all;
  if (!lastUserMessage) return [];
  return all.filter((item) => item.message === lastUserMessage);
}

/** Resolve only local, unlinked files in the project. A deleted file may be missing. */
function canCompare(cwd: string, mayRead: MayRead) {
  const top = projectRoot(cwd);
  const known = new Map<string, boolean>();
  return (path: string): boolean => {
    if (typeof path !== "string" || !isAbsolute(path) || /[\p{Cc}]/u.test(path)) return false;
    const seen = known.get(path);
    if (seen !== undefined) return seen;
    try {
      const allowed = within(top, path) && publicFile(path) && !relative(path, real(path)) && mayRead(path, cwd);
      known.set(path, allowed);
      return allowed;
    } catch {
      return false;
    }
  };
}

/** One comparison must not read an entire checkout into memory. The remaining paths still have a row. */
const MAX_SCOPE_BYTES = 16 * 1024 * 1024;
const MAX_ROWS = 80_000;
type Budget = { left: number; rows: number };
const budget = (): Budget => ({ left: MAX_SCOPE_BYTES, rows: MAX_ROWS });

async function readDisk(path: string, room: Budget, limit = MAX_DIFF_BYTES): Promise<Buffer | null | "large" | undefined> {
  try {
    const file = await lstat(path);
    if (!file.isFile() || file.nlink !== 1 || relative(path, real(path))) return;
    if (file.size > limit || file.size > room.left) return "large";
    room.left -= file.size;
    return regularBytes({ path, file }, limit);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : undefined;
  }
}

/** Stop a file consisting of millions of empty lines or a single generated line from filling the terminal's heap. */
function hasRoom(data: Buffer | null, room: Budget): boolean {
  if (!data) return true;
  let previous = 0;
  for (let at = data.indexOf(10); at >= 0; at = data.indexOf(10, previous)) {
    if (--room.rows < 0 || at - previous > 32_768) return false;
    previous = at + 1;
  }
  return data.length - previous <= 32_768;
}

type Tracked = {
  order: number;
  currentPath: string;
  fromPath?: string;
  before: Buffer | null | "unkept";
  beforeSha: string | null;
  afterMark: Mark | null;
};

/** Builds changed files for `Last message` or `This chat` from the undo journal, with no Git required. */
export async function readJournalScope(
  journalDir: string,
  sessionId: string,
  branch: readonly SessionEntry[],
  cwd: string,
  scope: "last" | "chat",
  clean: (s: string) => string = plain,
  mayRead: MayRead = () => true,
  message?: string,
): Promise<DiffFile[]> {
  const changes = journalChanges(branch, message ? "chat" : scope, sessionId);
  const refs = message ? changes.filter((item) => item.message === message) : changes;
  if (!refs.length || !/^[\w-]{1,128}$/.test(sessionId)) return [];
  const dir = join(real(journalDir), sessionId);
  if (relative(dir, real(dir))) return [];
  const allowed = canCompare(cwd, mayRead);
  const room = budget();
  const names = await readdir(dir).catch(() => [] as string[]);
  const byId = new Map<string, string>();
  for (const name of names) {
    const id = name.split(".").at(-1);
    if (id) byId.set(id, name);
  }
  const saved = async (ref: ChangeRef) => {
    const file = byId.get(ref.id);
    if (!file?.startsWith(`${ref.message}.`) || !ref.paths.some(allowed)) return;
    const data = await readDisk(join(dir, file), room, MAX_SCOPE_BYTES);
    return Buffer.isBuffer(data) ? decodeEntry(data, ref.id) : undefined;
  };
  const tracked = new Map<string, Tracked>();
  let order = 0;
  for (const ref of refs) {
    const loaded = await saved(ref);
    if (!loaded || loaded.entry.unsure) continue;
    const paths = new Set(ref.paths);
    for (let i = 0; i < loaded.entry.ops.length; i++) {
      const op = loaded.entry.ops[i]!;
      if (!paths.has(op.path) || op.link || op.linked !== undefined || !allowed(op.path) ||
        (op.from !== undefined && !allowed(op.from)) || (op.name !== undefined && !allowed(op.name))) continue;
      const beforeBytes = loaded.bytes[i];
      const key = real(op.path);
      if (op.from) {
        const fromKey = real(op.from);
        const prior = tracked.get(fromKey);
        const initialBefore = prior ? prior.before : op.before ? (beforeBytes ?? "unkept") : null;
        const initialSha = prior ? prior.beforeSha : (op.before?.sha ?? null);
        const origin = prior?.before === null ? undefined : prior?.fromPath ?? op.from;
        tracked.delete(fromKey);
        tracked.set(key, { order: prior?.order ?? order++, currentPath: op.name ?? op.path, ...(origin ? { fromPath: origin } : {}), before: initialBefore, beforeSha: initialSha, afterMark: op.after });
        continue;
      }
      // If a person edited the file between two turns, start again at the last change we can account for.
      const prior = tracked.get(key);
      const existing = prior && (prior.afterMark?.sha ?? null) === (op.before?.sha ?? null) ? prior : undefined;
      if (op.name) {
        const nextKey = real(op.name);
        const fromPath = existing?.fromPath ?? op.path;
        const before = existing ? existing.before : op.before ? (beforeBytes ?? "unkept") : null;
        const beforeSha = existing ? existing.beforeSha : (op.before?.sha ?? null);
        tracked.delete(key);
        tracked.set(nextKey, { order: existing?.order ?? order++, currentPath: op.name, fromPath, before, beforeSha, afterMark: op.after });
        continue;
      }
      if (!existing) {
        tracked.set(key, {
          order: order++,
          currentPath: op.path,
          before: op.before ? (beforeBytes ?? "unkept") : null,
          beforeSha: op.before?.sha ?? null,
          afterMark: op.after,
        });
      } else {
        existing.afterMark = op.after;
      }
    }
  }

  // The next edit's saved "before" is the clicked turn's "after", but only when its digest still matches.
  const snapshots = new Map<string, Buffer | null>();
  if (message) {
    const later = changes.slice(changes.lastIndexOf(refs.at(-1)!) + 1);
    for (const ref of later) {
      if (!ref.paths.some((path) => tracked.has(path) && !snapshots.has(path))) continue;
      const loaded = await saved(ref);
      loaded?.entry.ops.forEach((op, i) => {
        const at = tracked.get(op.path);
        if (!at || snapshots.has(op.path) || op.link || op.linked !== undefined) return;
        if ((op.before?.sha ?? null) !== (at.afterMark?.sha ?? null)) return;
        if (!op.before || loaded.bytes[i]) snapshots.set(op.path, loaded.bytes[i] ?? null);
      });
    }
  }
  const ordered = [...tracked.values()].sort((a, b) => a.order - b.order);
  const resolved: (Tracked & { after: Buffer | null | "large"; afterSha: string | null })[] = [];
  for (const item of ordered) {
    const after = snapshots.has(item.currentPath) ? snapshots.get(item.currentPath) : await readDisk(item.currentPath, room);
    if (after === undefined) continue;
    const afterSha = Buffer.isBuffer(after) ? digest(after) : null;
    if (after !== "large" && (item.afterMark?.sha ?? null) !== afterSha) continue;
    resolved.push({ ...item, after, afterSha });
  }

  // Pair a shell-deleted file and newly created file with identical bytes into a single move.
  const deletedBySha = new Map<string, number>();
  for (let i = 0; i < resolved.length; i++) {
    const item = resolved[i]!;
    if (!item.fromPath && item.after === null && item.beforeSha && !deletedBySha.has(item.beforeSha)) deletedBySha.set(item.beforeSha, i);
  }
  const dropped = new Set<number>();
  for (let i = 0; i < resolved.length; i++) {
    const item = resolved[i]!;
    if (item.fromPath || item.before !== null || !item.afterSha) continue;
    const match = deletedBySha.get(item.afterSha);
    if (match === undefined || dropped.has(match)) continue;
    const old = resolved[match]!;
    item.fromPath = old.currentPath;
    item.before = old.before;
    item.beforeSha = old.beforeSha;
    dropped.add(match);
    deletedBySha.delete(item.afterSha);
  }

  const files: DiffFile[] = [];
  for (let i = 0; i < resolved.length; i++) {
    if (dropped.has(i)) continue;
    const item = resolved[i]!;
    if (item.before === null && item.after === null) continue;
    if (!item.fromPath && Buffer.isBuffer(item.before) && Buffer.isBuffer(item.after) && item.before.equals(item.after)) continue;
    const path = shownPath(item.currentPath, cwd, clean);
    const from = item.fromPath ? shownPath(item.fromPath, cwd, clean) : undefined;
    const kind: DiffFileKind = from ? "rename" : item.before === null ? "add" : item.after === null ? "delete" : "edit";
    const binary = item.before === "unkept" || item.after === "large" || isBinary(item.before) || isBinary(item.after) || !hasRoom(item.before, room) || !hasRoom(item.after, room);
    if (binary) {
      files.push({ path, ...(from ? { from } : {}), kind, binary: true, added: 0, removed: 0, lines: [] });
      continue;
    }
    const beforeText = Buffer.isBuffer(item.before) ? item.before.toString("utf8") : null;
    const afterText = Buffer.isBuffer(item.after) ? item.after.toString("utf8") : null;
    const { lines, added, removed } = diffText(beforeText, afterText, clean);
    if (!lines.length && kind !== "rename" && kind !== "add" && kind !== "delete") continue;
    files.push({ path, ...(from ? { from } : {}), kind, binary: false, added, removed, lines });
  }
  return files;
}

const GIT_ESCAPES: Record<string, number> = {
  "\\": 0x5c,
  '"': 0x22,
  a: 0x07,
  b: 0x08,
  t: 0x09,
  n: 0x0a,
  v: 0x0b,
  f: 0x0c,
  r: 0x0d,
};

/** Decodes a path as Git writes it: plain text or C-quoted with octal UTF-8 bytes and escapes. */
export function unquoteGitPath(raw: string): string | undefined {
  if (!raw) return undefined;
  if (!raw.startsWith('"')) return raw.includes('"') || raw.includes("\0") ? undefined : raw;
  if (raw.length < 2 || !raw.endsWith('"')) return undefined;
  const bytes: number[] = [];
  for (let i = 1; i < raw.length - 1; ) {
    const ch = raw[i]!;
    if (ch === '"') return undefined;
    if (ch === "\\") {
      const next = raw[i + 1];
      if (next === undefined || i + 1 >= raw.length - 1) return undefined;
      if (next in GIT_ESCAPES) {
        bytes.push(GIT_ESCAPES[next]!);
        i += 2;
        continue;
      }
      if (i + 3 < raw.length - 1 && /^[0-7]{3}$/.test(raw.slice(i + 1, i + 4))) {
        const value = Number.parseInt(raw.slice(i + 1, i + 4), 8);
        if (value > 0xff) return undefined;
        bytes.push(value);
        i += 4;
        continue;
      }
      return undefined;
    }
    const code = raw.codePointAt(i)!;
    const width = code > 0xffff ? 2 : 1;
    for (const byte of Buffer.from(raw.slice(i, i + width), "utf8")) bytes.push(byte);
    i += width;
  }
  const buf = Buffer.from(bytes);
  if (!buf.length || buf.includes(0) || !isUtf8(buf)) return undefined;
  return buf.toString("utf8");
}

function readQuotedEnd(text: string, start: number): number {
  if (text[start] !== '"') return -1;
  for (let i = start + 1; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === "\\") {
      i++;
      if (i >= text.length) return -1;
    } else if (ch === '"') {
      return i;
    }
  }
  return -1;
}

const stripGitPrefix = (path: string | undefined, prefix: "a/" | "b/"): string | undefined =>
  path && path.startsWith(prefix) && path.length > prefix.length ? path.slice(prefix.length) : undefined;

function parseDiffGitHeader(header: string): { oldPath?: string; newPath?: string; bad?: true } {
  const rest = header.slice("diff --git ".length);
  if (!rest) return { bad: true };
  if (rest.startsWith('"')) {
    const end = readQuotedEnd(rest, 0);
    if (end < 0 || rest[end + 1] !== " ") return { bad: true };
    const oldPath = stripGitPrefix(unquoteGitPath(rest.slice(0, end + 1)), "a/");
    const newPath = stripGitPrefix(unquoteGitPath(rest.slice(end + 2)), "b/");
    return oldPath && newPath ? { oldPath, newPath } : { bad: true };
  }
  const quote = rest.indexOf('"');
  if (quote >= 0) {
    if (quote < 3 || rest[quote - 1] !== " ") return { bad: true };
    const oldPath = stripGitPrefix(unquoteGitPath(rest.slice(0, quote - 1)), "a/");
    const newPath = stripGitPrefix(unquoteGitPath(rest.slice(quote)), "b/");
    return oldPath && newPath ? { oldPath, newPath } : { bad: true };
  }
  if (!rest.startsWith("a/")) return { bad: true };
  // Same-path headers (`a/<name> b/<name>`) split cleanly in the middle even if `<name>` contains ` b/`.
  if ((rest.length - 5) % 2 === 0) {
    const len = (rest.length - 5) / 2;
    if (len > 0 && rest.slice(2 + len, 5 + len) === " b/") {
      const candidate = rest.slice(2, 2 + len);
      if (rest.slice(5 + len) === candidate) {
        const clean = unquoteGitPath(candidate);
        return clean ? { oldPath: clean, newPath: clean } : { bad: true };
      }
    }
  }
  const splits: number[] = [];
  for (let at = rest.indexOf(" b/", 3); at >= 0; at = rest.indexOf(" b/", at + 1)) splits.push(at);
  if (splits.length === 1) {
    const idx = splits[0]!;
    const oldPath = unquoteGitPath(rest.slice(2, idx));
    const newPath = unquoteGitPath(rest.slice(idx + 3));
    return oldPath && newPath ? { oldPath, newPath } : { bad: true };
  }
  return splits.length > 1 ? {} : { bad: true };
}

export function unreadablePatchNote(count: number): string | undefined {
  if (count <= 0) return undefined;
  return count === 1
    ? "1 file was left out because its name in the patch could not be read."
    : `${count} files were left out because their names in the patch could not be read.`;
}

/** Parses `git diff --no-ext-diff --no-color --src-prefix=a/ --dst-prefix=b/ -M` output, tracking skipped unreadable paths. */
export function parseGitPatch(
  raw: string,
  top: string,
  cwd: string,
  clean: (s: string) => string = plain,
  mayRead?: MayRead,
): { files: DiffFile[]; unreadable: number } {
  if (!raw.trim()) return { files: [], unreadable: 0 };
  const allowed = mayRead && canCompare(cwd, mayRead);
  const files: DiffFile[] = [];
  let unreadable = 0;
  const rawLines = raw.split("\n");
  let i = 0;
  const trimCr = (line: string) => (line.endsWith("\r") ? line.slice(0, -1) : line);
  const rel = (repoPath: string) => shownPath(resolve(top, repoPath), cwd, clean);
  const isUnsafe = (name: string) => /^(?:[\\/]|[A-Za-z]:)|(?:^|[\\/])\.\.(?:[\\/]|$)/.test(name);

  while (i < rawLines.length) {
    const header = trimCr(rawLines[i]!);
    if (!header.startsWith("diff --git ")) {
      i++;
      continue;
    }
    const parsedHeader = parseDiffGitHeader(header);
    let oldPath = parsedHeader.oldPath;
    let newPath = parsedHeader.newPath;
    let badName = Boolean(parsedHeader.bad);
    let oldIsNull = false;
    let newIsNull = false;
    let kind: DiffFileKind = "edit";
    let binary = false;
    let renameFrom: string | undefined;
    let renameTo: string | undefined;
    const lines: DiffLine[] = [];
    let added = 0;
    let removed = 0;
    let hunks = 0;
    i++;

    while (i < rawLines.length) {
      const line = trimCr(rawLines[i]!);
      if (line.startsWith("diff --git ")) break;
      if (line.startsWith("new file mode ")) kind = "add";
      else if (line.startsWith("deleted file mode ")) kind = "delete";
      else if (line.startsWith("rename from ")) {
        const decoded = unquoteGitPath(line.slice("rename from ".length));
        if (!decoded) badName = true;
        else renameFrom = decoded;
      } else if (line.startsWith("rename to ")) {
        const decoded = unquoteGitPath(line.slice("rename to ".length));
        if (!decoded) badName = true;
        else renameTo = decoded;
      } else if (line.startsWith("Binary files ") || line === "GIT binary patch") binary = true;
      else if (line.startsWith("--- ")) {
        const rawPath = line.slice("--- ".length).replace(/\t$/, "");
        if (rawPath === "/dev/null") oldIsNull = true;
        else {
          const decoded = stripGitPrefix(unquoteGitPath(rawPath), "a/");
          if (!decoded) badName = true;
          else oldPath = decoded;
        }
      } else if (line.startsWith("+++ ")) {
        const rawPath = line.slice("+++ ".length).replace(/\t$/, "");
        if (rawPath === "/dev/null") newIsNull = true;
        else {
          const decoded = stripGitPrefix(unquoteGitPath(rawPath), "b/");
          if (!decoded) badName = true;
          else newPath = decoded;
        }
      } else if (line.startsWith("@@ ")) {
        const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
        if (match) {
          if (hunks > 0) lines.push({ sign: "…", number: "", code: "" });
          hunks++;
          let oldLine = Number(match[1]);
          let newLine = Number(match[2]);
          i++;
          while (i < rawLines.length) {
            const body = trimCr(rawLines[i]!);
            if (body.startsWith("diff --git ") || body.startsWith("@@ ")) break;
            if (body.startsWith("\\")) {
              i++;
              continue;
            }
            const sign = body[0];
            const content = body.slice(1);
            if (sign === "+") {
              lines.push({ sign: "+", number: String(newLine++), code: content });
              added++;
            } else if (sign === "-") {
              lines.push({ sign: "-", number: String(oldLine++), code: content });
              removed++;
            } else if (sign === " ") {
              lines.push({ sign: " ", number: String(newLine++), code: content });
              oldLine++;
            } else {
              break;
            }
            i++;
          }
          continue;
        }
      }
      i++;
    }

    if ((renameFrom !== undefined) !== (renameTo !== undefined)) badName = true;
    if (renameFrom !== undefined && renameTo !== undefined) {
      kind = "rename";
      oldPath = renameFrom;
      newPath = renameTo;
    }
    if (oldIsNull && newPath) oldPath = newPath;
    if (newIsNull && oldPath) newPath = oldPath;
    if (badName || !oldPath || !newPath || isUnsafe(oldPath) || isUnsafe(newPath)) {
      unreadable++;
      continue;
    }
    const target = kind === "delete" ? oldPath : newPath;
    if (allowed && [oldPath, newPath].some((name) => !allowed(resolve(top, name)))) continue;
    if (!binary) maskPatch(lines, clean);
    files.push({
      path: rel(target),
      ...(kind === "rename" ? { from: rel(oldPath) } : {}),
      kind,
      binary,
      added: binary ? 0 : added,
      removed: binary ? 0 : removed,
      lines: binary ? [] : lines,
    });
  }
  return { files, unreadable };
}

/** Parses `git diff --no-ext-diff --no-color --src-prefix=a/ --dst-prefix=b/ -M` output into DiffFile entries. */
export function parseGitDiff(raw: string, top: string, cwd: string, clean: (s: string) => string = plain, mayRead?: MayRead): DiffFile[] {
  return parseGitPatch(raw, top, cwd, clean, mayRead).files;
}

/** A branch compares this work since it split off. A commit compares that one change with its first parent. */
async function revisions(top: string, target: string, empty: string): Promise<string[]> {
  if (!/^[\p{L}\p{N}_][\p{L}\p{N}_./-]*$/u.test(target) || target.includes("..") || target.length > 512) {
    throw new Error("Use /review, /review main, /review 3f9a1c or /review #12.");
  }
  const sha = async (ref: string) => {
    const id = (await askGit(top, ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`]))?.trim();
    return id && /^(?:[\da-f]{40}|[\da-f]{64})$/.test(id) ? id : undefined;
  };
  const branch = await sha(`refs/heads/${target}`) ?? (target.includes("/") ? await sha(`refs/remotes/${target}`) : undefined);
  if (branch) {
    const base = (await askGit(top, ["merge-base", branch, "HEAD"]))?.trim();
    if (base && /^[\da-f]{40,64}$/.test(base)) return [base, "HEAD"];
    throw new Error("I couldn't find where the branches split.");
  }
  const commit = /^([\da-f]{4,64}|HEAD)$/i.test(target) ? await sha(target) : undefined;
  if (!commit) throw new Error("I couldn't find that branch or commit.");
  const parents = (await askGit(top, ["rev-list", "--parents", "-n1", commit]))?.trim().split(" ");
  if (parents?.[0] !== commit) throw new Error("I couldn't read that commit.");
  return [parents[1] ?? empty, commit];
}

/** Reads Git changes in a trusted folder only. With no target, include uncommitted and untracked files. */
export async function readGitScope(cwd: string, clean: (s: string) => string = plain, mayRead: MayRead = () => true, target = ""): Promise<DiffFile[] | undefined> {
  if (!trusted(cwd)) return undefined;
  const repo = await mayAsk(cwd);
  if (repo.verdict !== "yes") return undefined;
  // repo.ts already verified rev-parse --show-toplevel matches projectRoot(cwd).
  const top = projectRoot(cwd);
  // Ask for names before asking for contents. This keeps private and denied paths out of the patch entirely.
  const isSha256 = repo.settings.some(({ key, value }) => key === "extensions.objectformat" && value === "sha256");
  const empty = isSha256 ? EMPTY_TREE_SHA256 : EMPTY_TREE_SHA1;
  const range = target ? await revisions(top, target, empty) : undefined;
  const state = await askGit(top, range
    ? ["diff", "--name-only", "-z", "--no-renames", "--no-ext-diff", "--no-textconv", "--ignore-submodules=all", ...range, "--"]
    : ["status", "--porcelain=v2", "-z", "--branch", "--no-ahead-behind", "--no-renames", "--untracked-files=all", "--ignore-submodules=all"], 10_000);
  if (state === undefined) return;
  const unborn = state.startsWith("# branch.oid (initial)\0");
  const diffFlags = ["--literal-pathspecs", "diff", ...(range ?? [unborn ? empty : "HEAD"]), "--no-ext-diff", "--no-textconv", "--no-color", "--src-prefix=a/", "--dst-prefix=b/", "-M", "-U3", "--"];
  const allowed = canCompare(cwd, mayRead);
  const room = budget();
  const untracked: string[] = [];
  const paths: string[] = [];
  const files: DiffFile[] = [];
  let size = 0;
  // Windows limits the full command line. Each chunk asks only for literal names we may read.
  const compare = async () => {
    if (!paths.length) return;
    const raw = await askGit(top, [...diffFlags, ...paths], 15_000);
    if (raw === undefined) throw new Error("I couldn't read the changes in Git.");
    if (raw.length > room.left || !hasRoom(Buffer.from(raw), room)) {
      for (const name of paths) files.push({ path: shownPath(join(top, name), cwd, clean), kind: "edit", binary: true, added: 0, removed: 0, lines: [] });
    } else {
      room.left -= raw.length;
      files.push(...parseGitDiff(raw, top, cwd, clean));
    }
    paths.length = size = 0;
  };
  for (const record of state.split("\0")) {
    // Rename detection is off in status so both names pass through the same read checks.
    const name = range ? record : record.startsWith("? ") ? record.slice(2) : /^1 (?:\S+ ){7}(.+)$/.exec(record)?.[1];
    if (!name) continue;
    const full = resolve(top, name);
    if (!allowed(full)) continue;
    if (!range && record.startsWith("? ")) {
      untracked.push(full);
      continue;
    }
    const seen = await lstat(full).catch((error) => (error.code === "ENOENT" ? null : undefined));
    if (seen === undefined || (seen && (!seen.isFile() || seen.nlink !== 1))) continue;
    if (size + name.length > 16_000) await compare();
    size += name.length + 3;
    paths.push(name);
  }
  await compare();
  for (const full of untracked) {
    const display = shownPath(full, cwd, clean);
    const buf = await readDisk(full, room);
    if (!buf) continue;
    if (buf === "large" || isBinary(buf) || !hasRoom(buf, room)) {
      files.push({ path: display, kind: "add", binary: true, added: 0, removed: 0, lines: [] });
      continue;
    }
    const { lines, added, removed } = diffText(null, buf.toString("utf8"), clean);
    files.push({ path: display, kind: "add", binary: false, added, removed, lines });
  }
  // Pair an unstaged deletion and an untracked file with identical text into a single move.
  const bodyOf = (file: DiffFile) => file.lines.map((line) => line.code).join("\n");
  const deletedByText = new Map<string, number>();
  for (let i = 0; i < files.length; i++) {
    const file = files[i]!;
    if (file.kind === "delete" && !file.binary && file.lines.length > 0) {
      const body = bodyOf(file);
      if (!deletedByText.has(body)) deletedByText.set(body, i);
    }
  }
  const dropped = new Set<number>();
  for (let i = 0; i < files.length; i++) {
    const file = files[i]!;
    if (file.kind !== "add" || file.binary || !file.lines.length) continue;
    const match = deletedByText.get(bodyOf(file));
    if (match === undefined || dropped.has(match)) continue;
    const old = files[match]!;
    files[i] = { path: file.path, from: old.path, kind: "rename", binary: false, added: 0, removed: 0, lines: [] };
    dropped.add(match);
    deletedByText.delete(bodyOf(file));
  }
  return dropped.size ? files.filter((_, i) => !dropped.has(i)) : files;
}

function totals(files: readonly DiffFile[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const file of files) {
    added += file.added;
    removed += file.removed;
  }
  return { added, removed };
}

export async function loadDiff(options: {
  journalDir: string;
  sessionId: string;
  branch: readonly SessionEntry[];
  cwd: string;
  clean?: (s: string) => string;
  wanted?: string;
  mayRead?: MayRead;
  message?: string;
}): Promise<DiffData> {
  const clean = options.clean ?? plain;
  const branch = options.branch;
  const last = branch.findLast((entry) => entry.type === "message" && entry.message.role === "user");
  const older = options.message !== undefined && options.message !== last?.id;
  const single = journalChanges(branch, "chat", options.sessionId).every((entry) => entry.message === (options.message ?? last?.id));
  const latest = readJournalScope(options.journalDir, options.sessionId, branch, options.cwd, "last", clean, options.mayRead, options.message);
  const [lastFiles, chatFiles, gitFiles] = await Promise.all([
    latest,
    single ? latest : readJournalScope(options.journalDir, options.sessionId, branch, options.cwd, "chat", clean, options.mayRead),
    readGitScope(options.cwd, clean, options.mayRead),
  ]);
  const scopes: DiffScope[] = [
    { id: "last", label: older ? "This message" : "Last message", empty: options.message ? "I couldn't read those changes." : "Nothing changed in this message.", files: lastFiles, ...totals(lastFiles) },
    { id: "chat", label: "This chat", empty: "Nothing changed in this chat.", files: chatFiles, ...totals(chatFiles) },
    ...(gitFiles !== undefined ? [{ id: "git" as const, label: "Not committed", empty: "Nothing to commit.", files: gitFiles, ...totals(gitFiles) }] : []),
  ];
  const word = (options.wanted ?? "").trim().toLowerCase();
  const explicit = word
    ? scopes.findIndex((scope) => scope.id === word || (word === "uncommitted" && scope.id === "git") || scope.label.toLowerCase().startsWith(word))
    : -1;
  const firstWithChanges = scopes.findIndex((scope) => scope.files.length > 0);
  const initial = explicit >= 0 ? explicit : firstWithChanges >= 0 ? firstWithChanges : 1;
  return { scopes, initial };
}

/** Summary line data under an answer when the latest turn changed two files or more. */
export async function turnSummary(
  journalDir: string,
  sessionId: string,
  branch: readonly SessionEntry[],
  cwd: string,
  clean: (s: string) => string = plain,
  mayRead: MayRead = () => true,
): Promise<DiffSummary | undefined> {
  const lastUser = branch.findLast((entry) => entry.type === "message" && entry.message.role === "user");
  if (!lastUser) return undefined;
  const already = branch.some((entry) => entry.type === "custom" && entry.customType === DIFF_SUMMARY && (entry.data as Partial<DiffSummary> | undefined)?.message === lastUser.id);
  if (already) return undefined;
  if (new Set(journalChanges(branch, "last", sessionId).flatMap(({ paths }) => paths)).size < 2) return;
  const files = await readJournalScope(journalDir, sessionId, branch, cwd, "last", clean, mayRead);
  if (files.length < 2) return undefined;
  const { added, removed } = totals(files);
  return { message: lastUser.id, files: files.length, added, removed };
}
