/**
 * Translates Pi RPC live events and the saved branch into ACP session updates.
 * Pure data transformation: no transport, no authentication, no disk reads, and no console output.
 */
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { applyHunks, parsePatch, patchPaths } from "../tools/patch.ts";

export type AppUpdate = { sessionUpdate: string; [key: string]: unknown };
export type PriorText = (path: string) => string | null | undefined;

type ToolKind = "read" | "edit" | "search" | "execute" | "fetch" | "other";
type ToolLocation = { path: string; line?: number };
type DiffPart = { type: "diff"; path: string; oldText: string | null; newText: string };
type ContentPart = { type: "content"; content: { type: "text"; text: string } | { type: "image"; data: string; mimeType: string } };

// ACP treats each side of a diff as a complete file. A saved tool result
// contains a hunk, and the file on disk may since have changed again.
function excerpt({ path, oldText, newText }: DiffPart): ContentPart {
  const lines = [`Edit excerpt for ${path}`];
  if (oldText !== null) lines.push("Before", oldText);
  lines.push("After", newText);
  return { type: "content", content: { type: "text", text: lines.join("\n") } };
}
type PatchLine = { kind: " " | "-" | "+"; text: string; noNewline?: boolean };
type PatchHunk = { oldStart: number; oldCount: number; lines: PatchLine[] };
type EditItem = { oldText: string; newText: string; replaceAll: boolean };
type CallState = {
  id: string;
  toolName: string;
  args: Record<string, unknown> | undefined;
  priors: Map<string, string | null>;
  priorsCaptured: boolean;
};

const WINDOWS = process.platform === "win32";
const SECRET_HINT = "[{{SECRET:...}} stands for a key. Write it like that, and the key itself goes into the file or command.]";
const REPEAT_WARNING = /^The last \d+ calls repeated earlier ones and returned the same\. Try another way, or say what stands in yours\.$/;
const LOCAL_HOST = /^(?:localhost|127(?:\.\d+){3}|wsl(?:\$|\.localhost))$/i;
const EDIT_TOOLS = new Set(["edit", "write", "apply_patch"]);
const SHELL_TOOLS = new Set(["bash", "powershell"]);
const PATH_TOOLS = new Set(["edit", "write", "read", "ls", "grep", "find"]);

const VERBS: Record<string, string> = {
  bash: "Command", powershell: "Command", bg_run: "Command", bg_status: "Command", bg_kill: "Command",
  read: "Read", ls: "List", edit: "Edit", write: "Write", apply_patch: "Edit",
  grep: "Search", find: "Search", websearch: "Search the web:", webfetch: "Open", helper: "Helper:",
};
const KINDS: Record<string, ToolKind> = {
  read: "read", ls: "read", edit: "edit", write: "edit", apply_patch: "edit",
  grep: "search", find: "search", websearch: "search", webfetch: "fetch",
  bash: "execute", powershell: "execute", bg_run: "execute", bg_status: "execute", bg_kill: "execute",
};

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const asRecord = (v: unknown): Record<string, unknown> | undefined => (isRecord(v) ? v : undefined);
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const first = (...vs: unknown[]): string => vs.find((v): v is string => typeof v === "string" && v.length > 0) ?? "";
const firstDefined = (...vs: unknown[]): string | undefined => vs.find((v): v is string => typeof v === "string");
const posInt = (v: unknown): number | undefined => (typeof v === "number" && Number.isInteger(v) && v >= 1 ? v : undefined);
const firstLine = (text: string): string => (text.split(/\r?\n/, 1)[0] ?? "").slice(0, 120);
const pathOf = (args?: Record<string, unknown>): string =>
  args ? first(args.path, args.file_path, args.filePath, args.filename, args.file, args.absolute_path) : "";
const commandOf = (args?: Record<string, unknown>): string => (args ? first(args.command, args.cmd, args.script) : "");
const makeCall = (id: string, toolName: string, args: Record<string, unknown> | undefined): CallState =>
  ({ id, toolName, args, priors: new Map(), priorsCaptured: false });
const isHiddenStop = (msg: Record<string, unknown>): boolean => msg.stopReason === "error" || msg.stopReason === "aborted";
const isVisibleCustom = (msg: Record<string, unknown>): boolean =>
  msg.role === "custom" && msg.display === true && msg.customType !== "background-job";
const isInternalHint = (text: string): boolean => {
  const trimmed = text.trim();
  return trimmed === SECRET_HINT || REPEAT_WARNING.test(trimmed);
};
const normalizeToLF = (text: string): string => text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
const diffOf = (path: string, oldText: string | null, newText: string, hide: (s: string) => string): DiffPart =>
  ({ type: "diff", path, oldText: oldText === null ? null : hide(oldText), newText: hide(newText) });

function isRemoteUnc(raw: string): boolean {
  const uncPrefix = WINDOWS ? /^(?:[\\/]{2}|[\\/]\?\?[\\/])/ : /^(?:\\\\|\\\?\?\\)/;
  if (!uncPrefix.test(raw)) return false;
  const norm = raw.replaceAll("\\", "/");
  const extended = /^\/(?:\/[?.]|\?\?)\/(.*)$/i.exec(norm)?.[1];
  if (extended !== undefined) {
    const uncHost = /^unc\/([^/]+)/i.exec(extended)?.[1]?.replace(/@.*$/, "");
    return uncHost !== undefined && !LOCAL_HOST.test(uncHost);
  }
  const host = /^\/\/([^/]+)/.exec(norm)?.[1]?.replace(/@.*$/, "");
  return host !== undefined && !LOCAL_HOST.test(host);
}

function resolvePath(cwd: string, raw: string): string | undefined {
  if (/^[a-z][a-z0-9+.-]+:\/\//i.test(raw)) {
    if (!/^file:\/\//i.test(raw)) return undefined;
    try {
      const url = new URL(raw);
      if (url.hostname && !LOCAL_HOST.test(url.hostname)) return undefined;
      const local = resolve(fileURLToPath(url));
      return isRemoteUnc(local) ? undefined : local;
    } catch {
      return undefined;
    }
  }
  if (isRemoteUnc(raw)) return undefined;
  const drive = WINDOWS && !raw.includes("\\") ? /^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/(.*))?$/i.exec(raw) : null;
  if (drive) return resolve(`${drive[1]!.toUpperCase()}:/${drive[2] ?? ""}`);
  if (raw === "~" || raw.startsWith("~/") || (WINDOWS && raw.startsWith("~\\"))) return resolve(join(homedir(), raw.slice(1)));
  return resolve(cwd, raw);
}

function hideValue(value: unknown, hide: (s: string) => string, seen = new WeakSet<object>()): unknown {
  if (typeof value === "string") return hide(value);
  if (Array.isArray(value)) {
    if (seen.has(value)) return [];
    seen.add(value);
    return value.map((item) => hideValue(item, hide, seen));
  }
  if (!isRecord(value) || seen.has(value)) return isRecord(value) ? {} : value;
  seen.add(value);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) if (v !== undefined) out[k] = hideValue(v, hide, seen);
  return out;
}

function titleOf(toolName: string, args: Record<string, unknown> | undefined, hide: (s: string) => string): string {
  const verb = VERBS[toolName];
  const base = verb ? verb.replace(/:$/, "") : toolName;
  if (!args) return base;
  if (toolName === "question") {
    const question = Array.isArray(args.questions) ? asRecord(args.questions[0])?.question : undefined;
    return args.about === "plan" ? "Plan" : firstLine(hide(first(question, args.question, "Question")));
  }
  if (toolName === "apply_patch") {
    const paths = patchPaths(str(args.input));
    return paths.length ? `Edit ${firstLine(hide(paths.join(", ")))}` : "Edit";
  }
  if (toolName === "bash" || toolName === "powershell" || toolName === "bg_run") {
    const cmd = commandOf(args);
    return cmd ? `Command ${firstLine(hide(cmd))}` : "Command";
  }
  if (!verb) return toolName;
  const about = first(pathOf(args), args.pattern, args.query, args.url, args.task, args.id);
  return about ? `${verb} ${firstLine(hide(about))}` : base;
}

function patchHeaderPath(details: unknown): string {
  if (!isRecord(details) || typeof details.patch !== "string") return "";
  let oldHeader = "";
  for (const line of details.patch.replace(/\r\n/g, "\n").split("\n")) {
    const minus = /^--- (.+?)(?:\t.*)?$/.exec(line);
    if (minus?.[1]) { oldHeader = minus[1]; continue; }
    const plus = /^\+\+\+ (.+?)(?:\t.*)?$/.exec(line);
    if (plus?.[1] && plus[1] !== "/dev/null") {
      const raw = plus[1];
      return raw.startsWith("b/") && (oldHeader === `a/${raw.slice(2)}` || oldHeader === "/dev/null") ? raw.slice(2) : raw;
    }
  }
  return "";
}

function locationsOf(cwd: string, toolName: string, args: Record<string, unknown> | undefined, details?: unknown): ToolLocation[] {
  if (toolName === "apply_patch") {
    const fromDetails = isRecord(details) && Array.isArray(details.diffs)
      ? details.diffs.map((e) => (isRecord(e) && typeof e.path === "string" ? e.path : "")).filter(Boolean)
      : [];
    const seen = new Set<string>();
    const out: ToolLocation[] = [];
    for (const raw of fromDetails.length ? fromDetails : patchPaths(str(args?.input))) {
      const abs = resolvePath(cwd, raw);
      if (abs && !seen.has(abs)) { seen.add(abs); out.push({ path: abs }); }
    }
    return out;
  }
  if (!PATH_TOOLS.has(toolName)) return [];
  const raw = pathOf(args) || (toolName === "edit" ? patchHeaderPath(details) : "");
  if (!raw) return [];
  const abs = resolvePath(cwd, raw);
  if (!abs) return [];
  const line = toolName === "edit" ? posInt(asRecord(details)?.firstChangedLine) : toolName === "read" ? posInt(args?.offset) : undefined;
  return [{ path: abs, ...(line !== undefined ? { line } : {}) }];
}

function parseUnifiedPatch(patch: string): PatchHunk[] {
  const hunks: PatchHunk[] = [];
  let cur: PatchHunk | undefined;
  let oldSeen = 0;
  let newSeen = 0;
  let newCount = 0;
  for (const line of patch.replace(/\r\n/g, "\n").split("\n")) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (header) {
      cur = { oldStart: Number(header[1]), oldCount: header[2] === undefined ? 1 : Number(header[2]), lines: [] };
      newCount = header[4] === undefined ? 1 : Number(header[4]);
      hunks.push(cur);
      oldSeen = newSeen = 0;
      continue;
    }
    if (!cur) continue;
    if (line.startsWith("\\")) { const last = cur.lines.at(-1); if (last) last.noNewline = true; continue; }
    if (oldSeen >= cur.oldCount && newSeen >= newCount) continue;
    const mark = line[0];
    if (mark === " " || line === "") { oldSeen++; newSeen++; cur.lines.push({ kind: " ", text: line.slice(1) }); }
    else if (mark === "-") { oldSeen++; cur.lines.push({ kind: "-", text: line.slice(1) }); }
    else if (mark === "+") { newSeen++; cur.lines.push({ kind: "+", text: line.slice(1) }); }
  }
  return hunks;
}

function hunkSides(hunk: PatchHunk, emptyOld: "" | null = null): { oldText: string | null; newText: string } {
  const side = (skip: "-" | "+"): string | null => {
    const kept = hunk.lines.filter((l) => l.kind !== skip);
    return kept.length ? kept.map((l) => (l.noNewline ? l.text : `${l.text}\n`)).join("") : null;
  };
  return { oldText: side("+") ?? emptyOld, newText: side("-") ?? "" };
}

function applyUnifiedPatch(before: string, hunks: PatchHunk[], uniformRunEol = false): string | undefined {
  if (!hunks.length) return undefined;
  const bom = before.startsWith("\ufeff") ? "\ufeff" : "";
  const lines = [...before.slice(bom.length).matchAll(/([^\r\n]*)(\r\n|\r|\n)|([^\r\n]+)$/g)].map((m) =>
    m[2] !== undefined ? { text: m[1]!, eol: m[2] } : { text: m[3]!, eol: "" },
  );
  const defaultEol = lines.find((l) => l.eol)?.eol ?? "\n";
  let delta = 0;
  for (const hunk of hunks) {
    const start = (hunk.oldCount === 0 ? hunk.oldStart : hunk.oldStart - 1) + delta;
    const expected = hunk.lines.filter((l) => l.kind !== "+");
    if (start < 0 || start + hunk.oldCount > lines.length || expected.length !== hunk.oldCount) return undefined;
    if (expected.some((l, i) => lines[start + i]?.text !== l.text)) return undefined;
    let oldIdx = start;
    let fallbackEol = lines[start - 1]?.eol || defaultEol;
    let runEol: string | undefined;
    const gone: string[] = [];
    const next: { text: string; eol: string }[] = [];
    for (const line of hunk.lines) {
      if (line.kind === "+") {
        const eol = line.noNewline ? "" : uniformRunEol ? (runEol || fallbackEol) : (gone.shift() || fallbackEol);
        if (eol) fallbackEol = eol;
        next.push({ text: line.text, eol });
      } else {
        const orig = lines[oldIdx++]!;
        if (line.kind === "-") {
          if (uniformRunEol) { if (orig.eol && !runEol) runEol = orig.eol; }
          else gone.push(orig.eol);
        } else {
          gone.length = 0;
          runEol = undefined;
          if (orig.eol) fallbackEol = orig.eol;
          next.push(orig);
        }
      }
    }
    lines.splice(start, hunk.oldCount, ...next);
    delta += next.length - hunk.oldCount;
  }
  return bom + lines.map((l) => l.text + l.eol).join("");
}

function extractEdits(args: Record<string, unknown> | undefined): EditItem[] {
  if (!args) return [];
  const topAll = Boolean(args.replace_all || args.replaceAll);
  const parse = (item: unknown): EditItem | undefined => {
    if (!isRecord(item)) return undefined;
    const oldText = firstDefined(item.oldText, item.old_string, item.oldString, item.old_str, item.old);
    const newText = firstDefined(item.newText, item.new_string, item.newString, item.new_str, item.new);
    return oldText !== undefined && newText !== undefined
      ? { oldText, newText, replaceAll: topAll || Boolean(item.replace_all || item.replaceAll) }
      : undefined;
  };
  let list = args.edits;
  if (typeof list === "string") { try { list = JSON.parse(list); } catch { list = undefined; } }
  const items = Array.isArray(list) ? list : isRecord(list) ? [list] : [];
  return [...items, args].map(parse).filter((e): e is EditItem => e !== undefined);
}

function lineEndingAt(content: string, offset: number): string {
  let lf = content.indexOf("\n", offset);
  if (lf === -1) lf = content.lastIndexOf("\n", offset);
  if (lf === -1) return content.includes("\r") ? "\r" : "\n";
  return content[lf - 1] === "\r" ? "\r\n" : "\n";
}

function applyEditsToText(before: string, edits: EditItem[]): string | undefined {
  if (!edits.length) return undefined;
  const bom = before.startsWith("\ufeff") ? "\ufeff" : "";
  const body = before.slice(bom.length);
  let norm = "";
  const map: number[] = [];
  for (let i = 0; i < body.length; i++) {
    map.push(i);
    if (body[i] === "\r" && body[i + 1] === "\n") { norm += "\n"; i++; }
    else if (body[i] === "\r") norm += "\n";
    else norm += body[i];
  }
  map.push(body.length);

  const spans: { start: number; end: number; newText: string }[] = [];
  for (const edit of edits) {
    const oldNorm = normalizeToLF(edit.oldText);
    if (!oldNorm) return undefined;
    const newNorm = normalizeToLF(edit.newText);
    let from = 0;
    let found = false;
    for (let at = norm.indexOf(oldNorm, from); at >= 0; at = norm.indexOf(oldNorm, from)) {
      found = true;
      const start = map[at]!;
      const end = map[at + oldNorm.length]!;
      const ending = lineEndingAt(body, start);
      const newText = ending === "\n" ? newNorm : newNorm.replaceAll("\n", ending);
      spans.push({ start, end, newText });
      if (!edit.replaceAll) {
        if (norm.indexOf(oldNorm, at + 1) >= 0) return undefined;
        break;
      }
      from = at + oldNorm.length;
    }
    if (!found) return undefined;
  }
  spans.sort((a, b) => a.start - b.start);
  if (spans.some((s, i) => i > 0 && spans[i - 1]!.end > s.start)) return undefined;
  let out = bom;
  let endsWithCr = false;
  const push = (part: string) => {
    if (!part) return;
    if (endsWithCr && part[0] === "\n") out += "\n";
    out += part;
    endsWithCr = part.endsWith("\r");
  };
  let cursor = 0;
  for (const s of spans) { push(body.slice(cursor, s.start)); push(s.newText); cursor = s.end; }
  push(body.slice(cursor));
  return out;
}

function parseDisplayDiff(path: string, display: string, hide: (s: string) => string, emptyOld: "" | null = null): DiffPart[] {
  const out: DiffPart[] = [];
  let oldLines: string[] = [];
  let newLines: string[] = [];
  const flush = () => {
    if (!oldLines.length && !newLines.length) return;
    out.push(diffOf(path, oldLines.length ? oldLines.join("") : emptyOld, newLines.join(""), hide));
    oldLines = [];
    newLines = [];
  };
  for (const line of display.replace(/\r\n/g, "\n").split("\n")) {
    if (/^\s*\.\.\.\s*$/.test(line)) { flush(); continue; }
    const match = /^([+ -])\s*\d+ (.*)$/.exec(line);
    if (!match) continue;
    const [, sign, text = ""] = match;
    if (sign !== "+") oldLines.push(`${text}\n`);
    if (sign !== "-") newLines.push(`${text}\n`);
  }
  flush();
  return out;
}

function buildEditDiffs(
  cwd: string,
  toolName: string,
  args: Record<string, unknown> | undefined,
  details: unknown,
  priors: ReadonlyMap<string, string | null>,
  hide: (s: string) => string,
): DiffPart[] {
  const hunksToDiffs = (path: string, hunks: PatchHunk[], emptyOld: "" | null = null) =>
    hunks.map((h) => { const { oldText, newText } = hunkSides(h, emptyOld); return diffOf(path, oldText, newText, hide); });

  if (toolName === "write") {
    const raw = pathOf(args);
    const content = firstDefined(args?.content, args?.contents, args?.text, args?.file_text);
    if (!raw || content === undefined) return [];
    const abs = resolvePath(cwd, raw);
    if (!abs) return [];
    const prior = priors.get(abs);
    return [diffOf(abs, typeof prior === "string" ? prior : null, content, hide)];
  }

  if (toolName === "edit") {
    const raw = pathOf(args) || patchHeaderPath(details);
    if (!raw) return [];
    const abs = resolvePath(cwd, raw);
    if (!abs) return [];
    const d = asRecord(details);
    const hunks = typeof d?.patch === "string" ? parseUnifiedPatch(d.patch) : [];
    const edits = extractEdits(args);
    const prior = priors.get(abs);
    if (typeof prior === "string") {
      const fromPatch = hunks.length ? applyUnifiedPatch(prior, hunks, true) : undefined;
      const fromEdits = applyEditsToText(prior, edits);
      const after = fromEdits !== undefined && (fromPatch === undefined || normalizeToLF(fromEdits) === normalizeToLF(fromPatch))
        ? fromEdits
        : fromPatch;
      if (after !== undefined) return [diffOf(abs, prior, after, hide)];
    }
    if (hunks.length) return hunksToDiffs(abs, hunks);
    if (edits.length) return edits.map((e) => diffOf(abs, e.oldText, e.newText, hide));
    return typeof d?.diff === "string" && d.diff ? parseDisplayDiff(abs, d.diff, hide) : [];
  }

  if (toolName !== "apply_patch") return [];

  if (isRecord(details) && Array.isArray(details.diffs)) {
    const detailDiffs = details.diffs;
    const hasMoveSource = detailDiffs.some((d) => isRecord(d) && d.mark === "");
    const out: DiffPart[] = [];
    for (const entry of detailDiffs) {
      if (!isRecord(entry) || typeof entry.path !== "string" || !entry.path) continue;
      const abs = resolvePath(cwd, entry.path);
      if (!abs) continue;
      const hunks = typeof entry.patch === "string" && entry.patch ? parseUnifiedPatch(entry.patch) : [];
      const prior = priors.get(abs);
      if (entry.mark === "A") {
        out.push(...(hunks.length ? hunks.map((h) => diffOf(abs, null, hunkSides(h).newText, hide)) : [diffOf(abs, null, "", hide)]));
      } else if (entry.mark === "D" || entry.mark === "") {
        if (typeof prior === "string") out.push(diffOf(abs, prior, "", hide));
        else if (hunks.length) out.push(...hunks.map((h) => diffOf(abs, hunkSides(h).oldText ?? "", "", hide)));
        else out.push(diffOf(abs, "", "", hide));
      } else {
        const emptyOld = entry.mark === "M" ? "" : null;
        const after = typeof prior === "string" && hunks.length ? applyUnifiedPatch(prior, hunks) : undefined;
        if (after !== undefined && typeof prior === "string") out.push(diffOf(abs, prior, after, hide));
        else if (hunks.length) out.push(...hunksToDiffs(abs, hunks, emptyOld));
        else if (typeof entry.diff === "string" && entry.diff) out.push(...parseDisplayDiff(abs, entry.diff, hide, emptyOld));
        else if (entry.mark === "R" && hasMoveSource && (!patchHeaderPath(entry) || patchHeaderPath(entry) === entry.path)) {
          out.push(diffOf(abs, typeof prior === "string" ? prior : null, "", hide));
        }
      }
    }
    return out;
  }

  const input = str(args?.input);
  if (!input) return [];
  try {
    const out: DiffPart[] = [];
    for (const change of parsePatch(input)) {
      const abs = resolvePath(cwd, change.path);
      if (!abs) continue;
      const prior = priors.get(abs);
      if (change.op === "add") {
        out.push(diffOf(abs, typeof prior === "string" ? prior : null, change.text, hide));
      } else if (change.op === "delete") {
        out.push(diffOf(abs, typeof prior === "string" ? prior : "", "", hide));
      } else {
        const target = change.to ? resolvePath(cwd, change.to) : abs;
        if (!target) continue;
        const moved = Boolean(change.to && target !== abs);
        if (typeof prior === "string") {
          try {
            const after = change.hunks.length ? applyHunks(prior, change.hunks, change.path) : prior;
            if (moved) {
              const targetPrior = priors.get(target);
              out.push(diffOf(abs, prior, "", hide), diffOf(target, typeof targetPrior === "string" ? targetPrior : null, after, hide));
            } else {
              out.push(diffOf(target, prior, after, hide));
            }
            continue;
          } catch { /* fall back to hunk text */ }
        }
        if (moved) {
          out.push(diffOf(abs, "", "", hide));
          if (!change.hunks.length) { out.push(diffOf(target, null, "", hide)); continue; }
        }
        for (const h of change.hunks) {
          const oldLines = h.lines.filter((l) => l.mark !== "+").map((l) => `${l.text}\n`).join("");
          const newLines = h.lines.filter((l) => l.mark !== "-").map((l) => `${l.text}\n`).join("");
          out.push(diffOf(target, oldLines || null, newLines, hide));
        }
      }
    }
    return out;
  } catch {
    return [];
  }
}

function isIncompleteShellChunk(text: string): boolean {
  if (!text.endsWith("\n")) return true;
  const begin = text.lastIndexOf("-----BEGIN");
  return begin >= 0 && !/-----END[^\r\n]*-----/.test(text.slice(begin));
}

function hasIncompleteShellText(value: unknown): boolean {
  if (typeof value === "string") return value.length > 0 && isIncompleteShellChunk(value);
  if (!Array.isArray(value)) return false;
  return value.some((part) => isRecord(part) && part.type === "text" && typeof part.text === "string" && part.text.length > 0 && isIncompleteShellChunk(part.text));
}

function contentBlocksOf(value: unknown, hide: (s: string) => string): ContentPart[] {
  if (typeof value === "string") return value && !isInternalHint(value) ? [{ type: "content", content: { type: "text", text: hide(value) } }] : [];
  if (!Array.isArray(value)) return [];
  const out: ContentPart[] = [];
  for (const part of value) {
    if (!isRecord(part)) continue;
    if (part.type === "text" && typeof part.text === "string" && part.text && !isInternalHint(part.text)) {
      out.push({ type: "content", content: { type: "text", text: hide(part.text) } });
    } else if (part.type === "image" && typeof part.data === "string" && typeof part.mimeType === "string") {
      out.push({ type: "content", content: { type: "image", data: part.data, mimeType: part.mimeType } });
    }
  }
  return out;
}

function shellOutput(result: Record<string, unknown> | undefined, isError: boolean): Record<string, unknown> | undefined {
  const detailsCode = asRecord(result?.details)?.exitCode;
  if (typeof detailsCode === "number" && Number.isInteger(detailsCode)) return { exitCode: detailsCode };
  const structuredCode = asRecord(result?.structuredContent)?.exit_code;
  if (typeof structuredCode === "number" && Number.isInteger(structuredCode)) return { exitCode: structuredCode };
  const raw = result?.content;
  const text = typeof raw === "string"
    ? (isInternalHint(raw) ? "" : raw)
    : Array.isArray(raw)
      ? raw.map((p) => (isRecord(p) && p.type === "text" && typeof p.text === "string" && !isInternalHint(p.text) ? p.text : "")).join("")
      : "";
  const match = /Command exited with code (\d+)\s*$/.exec(text);
  if (match?.[1] !== undefined) return { exitCode: Number(match[1]) };
  return isError ? undefined : { exitCode: 0 };
}

function messageTextChunks(
  sessionUpdate: "user_message_chunk" | "agent_message_chunk",
  content: unknown,
  hide: (s: string) => string,
  includeImages: boolean,
): AppUpdate[] {
  if (typeof content === "string") return content ? [{ sessionUpdate, content: { type: "text", text: hide(content) } }] : [];
  if (!Array.isArray(content)) return [];
  const out: AppUpdate[] = [];
  for (const part of content) {
    if (!isRecord(part)) continue;
    if (part.type === "text" && typeof part.text === "string" && part.text) {
      out.push({ sessionUpdate, content: { type: "text", text: hide(part.text) } });
    } else if (includeImages && part.type === "image" && typeof part.data === "string" && typeof part.mimeType === "string") {
      out.push({ sessionUpdate, content: { type: "image", data: part.data, mimeType: part.mimeType } });
    }
  }
  return out;
}

export class AppEvents {
  private readonly cwd: string;
  private readonly hide: (s: string) => string;
  private readonly prior: PriorText | undefined;
  private readonly calls = new Map<string, CallState>();
  private readonly closed = new Set<string>();
  private readonly changes = new Map<string, DiffPart[]>();
  private readonly text = new Map<number, { pending: string; shown: string }>();

  constructor(cwd: string, hide: (s: string) => string = (s) => s, prior?: PriorText) {
    this.cwd = cwd;
    this.hide = hide;
    this.prior = prior;
  }

  live(event: unknown): AppUpdate[] {
    if (!isRecord(event) || typeof event.type !== "string") return [];
    switch (event.type) {
      case "robin_change": {
        const id = str(event.toolCallId);
        const path = resolvePath(this.cwd, str(event.path));
        if (path && this.calls.has(id) && (event.oldText === null || typeof event.oldText === "string") && typeof event.newText === "string") {
          const changes = this.changes.get(id) ?? [];
          changes.push(diffOf(path, event.oldText, event.newText, this.hide));
          this.changes.set(id, changes);
        }
        return [];
      }
      case "agent_start":
      case "turn_start":
      case "agent_settled": {
        const out = this.failAllOpen();
        this.closed.clear();
        return out;
      }
      case "agent_end":
        return this.failAllOpen();
      case "message_start":
        this.text.clear();
        if (asRecord(event.message)?.role === "assistant" && this.calls.size === 0) this.closed.clear();
        return [];
      case "message_update":
        return this.delta(asRecord(event.assistantMessageEvent));
      case "message_end":
        return this.onMessageEnd(event);
      case "tool_execution_start":
        return this.onToolExecutionStart(event);
      case "tool_execution_update":
        return this.onToolExecutionUpdate(event);
      case "tool_execution_end":
        return this.onToolExecutionEnd(event);
      case "turn_end":
        return this.onTurnEnd(event);
      case "session_info_changed":
        return typeof event.name === "string" && event.name
          ? [{ sessionUpdate: "session_info_update", title: this.hide(event.name) }]
          : [];
      default:
        return [];
    }
  }

  replay(messages: readonly unknown[]): AppUpdate[] {
    if (!Array.isArray(messages)) return [];
    const out: AppUpdate[] = [];
    const open = new Map<string, CallState>();
    const closed = new Set<string>();
    const failOpen = () => {
      for (const call of open.values()) out.push(this.toolUpdate("tool_call_update", call, "failed"));
      open.clear();
      closed.clear();
    };

    for (let i = 0; i < messages.length; i++) {
      const msg = asRecord(messages[i]);
      if (!msg || typeof msg.role !== "string") continue;

      if (msg.role === "user") {
        failOpen();
        out.push(...messageTextChunks("user_message_chunk", msg.content, this.hide, true));
      } else if (msg.role === "assistant") {
        failOpen();
        out.push(...this.assistantUpdates(msg, open, closed));
      } else if (msg.role === "toolResult") {
        const id = str(msg.toolCallId);
        if (!id || closed.has(id)) continue;
        const toolName = str(msg.toolName);
        let call = open.get(id);
        if (!call) {
          call = makeCall(id, toolName || "tool", undefined);
          out.push(this.toolUpdate("tool_call", call, "pending", { includeInput: true }));
        } else {
          if (toolName) call.toolName = toolName;
          open.delete(id);
        }
        closed.add(id);
        out.push(this.resultUpdate(call, msg, Boolean(msg.isError)));
      } else if (msg.role === "bashExecution" && typeof msg.command === "string") {
        failOpen();
        const call = makeCall(`bash_${i}`, "bash", { command: msg.command });
        const exitCode = typeof msg.exitCode === "number" && Number.isInteger(msg.exitCode) ? msg.exitCode : undefined;
        const failed = Boolean(msg.cancelled) || (exitCode !== undefined && exitCode !== 0);
        const content = contentBlocksOf(typeof msg.output === "string" ? msg.output : "", this.hide);
        out.push(this.toolUpdate("tool_call", call, "in_progress", { includeInput: true }));
        out.push(this.toolUpdate("tool_call_update", call, failed ? "failed" : "completed", {
          content,
          rawOutput: exitCode !== undefined ? { exitCode } : undefined,
        }));
      } else if (isVisibleCustom(msg)) {
        out.push(...messageTextChunks("agent_message_chunk", msg.content, this.hide, false));
      }
    }

    failOpen();
    return out;
  }

  /** Pi marks private thought and repairs embedded tool calls only at message_end.
   * Plain words can go out earlier. Keep an unfinished word, a possible assignment,
   * or the start of a key together, even when a provider splits it between chunks. */
  private delta(event?: Record<string, unknown>): AppUpdate[] {
    // Don't stream words ahead of a preceding thought that may still be redacted.
    if (event?.type !== "text_delta" || event.contentIndex !== 0 || typeof event.delta !== "string") return [];
    const block = this.text.get(event.contentIndex) ?? { pending: "", shown: "" };
    this.text.set(event.contentIndex, block);
    if (block.pending.length >= 8192) return [];
    block.pending += event.delta;
    if (block.pending.length < 24 || block.pending.length > 8192) return [];
    const boundary = block.pending.search(/[<{\u0060:=]|--+BEGIN|\b(?:password|secret|token|authorization)\b/i);
    const safe = boundary < 0 ? block.pending : block.pending.slice(0, boundary);
    const next = safe.replace(/\S+$/u, "");
    if (!next || this.hide(next) !== next) return [];
    block.pending = block.pending.slice(next.length);
    block.shown += next;
    return [{ sessionUpdate: "agent_message_chunk", content: { type: "text", text: next } }];
  }

  private assistantUpdates(msg: Record<string, unknown>, open: Map<string, CallState>, closed: ReadonlySet<string>, live = false): AppUpdate[] {
    if (isHiddenStop(msg)) return [];
    const out: AppUpdate[] = [];
    if (typeof msg.content === "string") {
      if (msg.content) out.push({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: this.hide(msg.content) } });
      return out;
    }
    if (!Array.isArray(msg.content)) return out;
    for (const [index, rawBlock] of msg.content.entries()) {
      const block = asRecord(rawBlock);
      if (!block || typeof block.type !== "string") continue;
      if (block.type === "thinking") {
        if (block.redacted !== true && typeof block.thinking === "string" && block.thinking) {
          out.push({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: this.hide(block.thinking) } });
        }
      } else if (block.type === "text") {
        const sent = live ? this.text.get(index)?.shown : undefined;
        const all = this.hide(str(block.text));
        const text = sent && all.startsWith(sent) ? all.slice(sent.length) : all;
        if (text) out.push({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
      } else if (block.type === "toolCall") {
        const id = str(block.id);
        const toolName = str(block.name);
        if (!id || !toolName || open.has(id) || closed.has(id)) continue;
        const call = makeCall(id, toolName, asRecord(block.arguments));
        open.set(id, call);
        out.push(this.toolUpdate("tool_call", call, "pending", { includeInput: true }));
      }
    }
    return out;
  }

  private onMessageEnd(event: Record<string, unknown>): AppUpdate[] {
    const msg = asRecord(event.message);
    if (!msg || typeof msg.role !== "string") return [];

    if (msg.role === "assistant") {
      const out = this.assistantUpdates(msg, this.calls, this.closed, true);
      this.text.clear();
      return out;
    }

    if (msg.role === "toolResult") {
      const id = str(msg.toolCallId);
      return !id || this.closed.has(id) ? [] : this.finishToolCall(id, str(msg.toolName), msg, Boolean(msg.isError));
    }

    return isVisibleCustom(msg) ? messageTextChunks("agent_message_chunk", msg.content, this.hide, false) : [];
  }

  private onToolExecutionStart(event: Record<string, unknown>): AppUpdate[] {
    if (str(event.parentToolCallId)) return [];
    const id = str(event.toolCallId);
    const toolName = str(event.toolName);
    if (!id || !toolName || this.closed.has(id)) return [];
    const args = asRecord(event.args);
    const existing = this.calls.get(id);
    if (!existing) {
      const call = makeCall(id, toolName, args);
      this.capturePriors(call);
      this.calls.set(id, call);
      return [this.toolUpdate("tool_call", call, "in_progress", { includeInput: true })];
    }
    existing.toolName = toolName;
    if (args !== undefined) existing.args = args;
    this.capturePriors(existing);
    return [this.toolUpdate("tool_call_update", existing, "in_progress", { includeInput: true })];
  }

  private onToolExecutionUpdate(event: Record<string, unknown>): AppUpdate[] {
    if (str(event.parentToolCallId)) return [];
    const id = str(event.toolCallId);
    if (!id || this.closed.has(id)) return [];
    const out: AppUpdate[] = [];
    let call = this.calls.get(id);
    if (!call) {
      call = makeCall(id, str(event.toolName) || "tool", asRecord(event.args));
      this.calls.set(id, call);
      out.push(this.toolUpdate("tool_call", call, "in_progress", { includeInput: true }));
    }
    const rawContent = asRecord(event.partialResult)?.content;
    if (SHELL_TOOLS.has(call.toolName) && hasIncompleteShellText(rawContent)) return out;
    const content = contentBlocksOf(rawContent, this.hide);
    if (content.length) out.push({ sessionUpdate: "tool_call_update", toolCallId: id, status: "in_progress", content });
    return out;
  }

  private onToolExecutionEnd(event: Record<string, unknown>): AppUpdate[] {
    if (str(event.parentToolCallId)) return [];
    const id = str(event.toolCallId);
    if (!id || this.closed.has(id)) return [];
    const result = asRecord(event.result);
    return this.finishToolCall(id, str(event.toolName), result, Boolean(event.isError || result?.isError));
  }

  private onTurnEnd(event: Record<string, unknown>): AppUpdate[] {
    const out: AppUpdate[] = [];
    if (Array.isArray(event.toolResults)) {
      for (const item of event.toolResults) {
        const result = asRecord(item);
        const id = str(result?.toolCallId);
        if (!id || this.closed.has(id)) continue;
        out.push(...this.finishToolCall(id, str(result?.toolName), result, Boolean(result?.isError)));
      }
    }
    return [...out, ...this.failAllOpen()];
  }

  private failAllOpen(): AppUpdate[] {
    const out: AppUpdate[] = [];
    for (const call of this.calls.values()) {
      this.closed.add(call.id);
      out.push(this.toolUpdate("tool_call_update", call, "failed"));
    }
    this.calls.clear();
    this.changes.clear();
    this.text.clear();
    return out;
  }

  private finishToolCall(id: string, toolName: string, result: Record<string, unknown> | undefined, isError: boolean): AppUpdate[] {
    const out: AppUpdate[] = [];
    let call = this.calls.get(id);
    if (!call) {
      call = makeCall(id, toolName || "tool", undefined);
      out.push(this.toolUpdate("tool_call", call, "in_progress", { includeInput: true }));
    } else {
      if (toolName) call.toolName = toolName;
      this.calls.delete(id);
    }
    this.closed.add(id);
    out.push(this.resultUpdate(call, result, isError, this.changes.get(id)));
    this.changes.delete(id);
    return out;
  }

  private capturePriors(call: CallState): void {
    if (!this.prior || call.priorsCaptured || !EDIT_TOOLS.has(call.toolName)) return;
    call.priorsCaptured = true;
    const rawTargets = call.toolName === "apply_patch"
      ? patchPaths(str(call.args?.input))
      : pathOf(call.args) ? [pathOf(call.args)] : [];
    for (const raw of rawTargets) {
      const abs = resolvePath(this.cwd, raw);
      if (!abs || call.priors.has(abs)) continue;
      try {
        const value = this.prior(abs);
        if (value !== undefined) call.priors.set(abs, value);
      } catch { /* fall back to patch or args */ }
    }
  }

  private toolUpdate(
    sessionUpdate: "tool_call" | "tool_call_update",
    call: CallState,
    status: "pending" | "in_progress" | "completed" | "failed",
    extra?: { includeInput?: boolean; details?: unknown; content?: (DiffPart | ContentPart)[]; rawOutput?: Record<string, unknown> },
  ): AppUpdate {
    const locations = locationsOf(this.cwd, call.toolName, call.args, extra?.details);
    const rawInput = extra?.includeInput && call.args ? (hideValue(call.args, this.hide) as Record<string, unknown>) : undefined;
    return {
      sessionUpdate,
      toolCallId: call.id,
      title: titleOf(call.toolName, call.args, this.hide),
      kind: KINDS[call.toolName] ?? "other",
      status,
      ...(locations.length ? { locations } : {}),
      ...(rawInput !== undefined ? { rawInput } : {}),
      ...(extra?.content?.length ? { content: extra.content } : {}),
      ...(extra?.rawOutput !== undefined ? { rawOutput: extra.rawOutput } : {}),
    };
  }

  private resultUpdate(call: CallState, result: Record<string, unknown> | undefined, isError: boolean, written?: DiffPart[]): AppUpdate {
    const details = result?.details;
    const diffs = !isError && EDIT_TOOLS.has(call.toolName)
      ? written ?? buildEditDiffs(this.cwd, call.toolName, call.args, details, call.priors, this.hide)
      : [];
    const question = call.toolName === "question" && !isError ? asRecord(details) : undefined;
    const content = question ? [{ type: "text", text: str(question.summary) }] : result?.content;
    return this.toolUpdate("tool_call_update", call, isError ? "failed" : "completed", {
      details,
      content: diffs.length ? diffs.map((part) => {
        if (written) return part;
        const before = call.priors.get(part.path);
        return before !== undefined && (before === null ? null : this.hide(before)) === part.oldText ? part : excerpt(part);
      }) : contentBlocksOf(content, this.hide),
      rawOutput: SHELL_TOOLS.has(call.toolName) ? shellOutput(result, isError) : undefined,
    });
  }
}
