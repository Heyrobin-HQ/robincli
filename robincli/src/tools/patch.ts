/**
 * GPT's own way to edit: one patch as free text, held to OpenAI's published grammar (codex-rs apply_patch.lark). It finds
 * and changes lines as Codex does, and test/codex-patches.json holds it to Codex's own cases.
 */
import { isUtf8 } from "node:buffer";
import { lstat, readFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { real } from "./commands.ts";
import { digest, type Write } from "./journal.ts";

export const GRAMMAR = `start: begin_patch hunk+ end_patch
begin_patch: "*** Begin Patch" LF
end_patch: "*** End Patch" LF?
hunk: add_hunk | delete_hunk | update_hunk
add_hunk: "*** Add File: " filename LF add_line+
delete_hunk: "*** Delete File: " filename LF
update_hunk: "*** Update File: " filename LF change_move? change?
filename: /(.+)/
add_line: "+" /(.*)/ LF -> line
change_move: "*** Move to: " filename LF
change: (change_context | change_line)+ eof_line?
change_context: ("@@" | "@@ " /(.+)/) LF
change_line: ("+" | "-" | " ") /(.*)/ LF
eof_line: "*** End of File" LF
%import common.LF`;

/** Each line with its mark: " " stays, "-" goes, "+" comes. */
type Hunk = { context?: string; lines: { mark: string; text: string }[]; atEnd: boolean };
export type Change =
  | { op: "add"; path: string; text: string }
  | { op: "delete"; path: string }
  | { op: "update"; path: string; to?: string; hunks: Hunk[] };

/** The patch inside `<<'EOF' ... EOF`, or in a shell command that is nothing but `apply_patch <<'EOF' ... EOF`. */
export const inHeredoc = (text: string, command = ""): string | undefined => new RegExp(`^\\s*${command}\\s*<<-?\\s*(['"]?)(\\w+)\\1[ \\t]*\\r?\\n([\\s\\S]*?)\\n\\2\\s*$`).exec(text)?.[3];

export function parsePatch(input: string): Change[] {
  const lines = (inHeredoc(input) ?? input).replace(/\r\n/g, "\n").trim().split("\n");
  if (lines.shift()?.trim() !== "*** Begin Patch" || lines.pop()?.trim() !== "*** End Patch") {
    throw new Error("A patch starts with '*** Begin Patch' and ends with '*** End Patch'.");
  }
  const changes: Change[] = [];
  let hunk: Hunk | undefined;
  for (const line of lines) {
    const head = /^\*\*\* (Add File|Delete File|Update File|Move to): (.+)$/.exec(hunk ? line : line.trimStart());
    const last = changes.at(-1);
    if (head) {
      const [, kind, path] = head as unknown as [string, string, string];
      hunk = undefined;
      if (kind === "Add File") changes.push({ op: "add", path: path.trim(), text: "" });
      else if (kind === "Delete File") changes.push({ op: "delete", path: path.trim() });
      else if (kind === "Update File") changes.push({ op: "update", path: path.trim(), hunks: [] });
      else if (last?.op === "update") last.to = path.trim();
      else throw new Error("'*** Move to' only follows '*** Update File'.");
    } else if (last?.op === "add" && line.startsWith("+")) {
      last.text += `${line.slice(1)}\n`;
    } else if (last?.op === "update") {
      if (line === "*** End of File") {
        if (hunk) hunk.atEnd = true;
      } else if (line.startsWith("@@")) {
        const context = line.slice(2).trim();
        hunk = { ...(context ? { context } : {}), lines: [], atEnd: false };
        last.hunks.push(hunk);
      } else {
        if (!hunk) {
          hunk = { lines: [], atEnd: false };
          last.hunks.push(hunk);
        }
        const mark = line[0] ?? " ";
        if (!" +-".includes(mark)) throw new Error(`Line must start with ' ', '+' or '-': ${line}`);
        hunk.lines.push({ mark, text: line.slice(1) });
      }
    } else {
      throw new Error(`Unexpected line in patch: ${line}`);
    }
  }
  if (!changes.length) throw new Error("The patch changes no file.");
  return changes;
}

/** Quotes, dashes and spaces that models swap for their plain forms. */
const plain = (s: string) =>
  s.trim().replace(/[‘’‚‛]/g, "'").replace(/[“”„‟]/g, '"').replace(/[‐-―−]/g, "-").replace(/[\u00a0\u2002-\u200a\u202f\u3000]/g, " ");

/** Where `want` starts in `lines`. Exact text first, then with other spaces at its ends, then loosely. */
function find(lines: string[], want: string[], from: number, atEnd: boolean): number {
  if (!want.length) return atEnd ? lines.length : from;
  const last = lines.length - want.length;
  for (const same of [(s: string) => s, (s: string) => s.trimEnd(), (s: string) => s.trim(), plain]) {
    for (let at = atEnd ? Math.max(from, last) : from; at <= last; at++) if (want.every((w, i) => same(lines[at + i]!) === same(w))) return at;
  }
  return -1;
}

/**
 * Applies the hunks in order. Only what the patch names changes: every other line keeps its text and its own line end, a
 * new line gets the end of the one it replaces, and a file that ends without a line end still does.
 */
export function applyHunks(source: string, hunks: Hunk[], path: string): string {
  const bom = source.startsWith("\ufeff") ? "\ufeff" : "";
  const found = [...source.slice(bom.length).matchAll(/([^\r\n]*)(\r\n|\r|\n)|[^\r\n]+$/g)];
  const open = found.length > 0 && found.at(-1)![2] === undefined;
  const lines = found.map(([all, text, end]) => ({ text: text ?? all, end: end ?? found.at(-2)?.[2] ?? "\n" }));
  let at = 0;
  for (const { context, lines: named, atEnd } of hunks) {
    const texts = lines.map(({ text }) => text);
    if (context) {
      const seen = find(texts, [context], at, false);
      if (seen < 0) throw new Error(`${path}: no line matches '@@ ${context}'. Read the file and try again.`);
      at = seen + 1;
    }
    const olds = (all: Hunk["lines"]) => all.filter(({ mark }) => mark !== "+").map(({ text }) => text);
    let wanted = named;
    // A hunk that only adds lines goes after its context line, or to the end of the file.
    let start = olds(wanted).length ? find(texts, olds(wanted), at, atEnd) : context && !atEnd ? at : lines.length;
    if (start < 0 && wanted.at(-1)?.mark !== "+" && wanted.at(-1)?.text === "" && olds(wanted).length > 1) {
      // Some models show the end of the file as one more empty line.
      wanted = wanted.slice(0, -1);
      start = find(texts, olds(wanted), at, atEnd);
    }
    if (start < 0) throw new Error(`${path}: these lines are not in the file:\n${olds(named).join("\n")}\nRead the file and try again.`);
    let old = start;
    let end = lines[start - 1]?.end ?? lines[0]?.end ?? "\n";
    const gone: string[] = [];
    const after = wanted.flatMap(({ mark, text }) => {
      if (mark === "+") return [{ text, end: (end = gone.shift() ?? end) }];
      const line = lines[old++]!;
      if (mark === "-") return gone.push(line.end), [];
      gone.length = 0;
      end = line.end;
      return [line];
    });
    lines.splice(start, olds(wanted).length, ...after);
    // Lines that only went to the end say nothing about where the next hunk is.
    if (olds(wanted).length || (context && !atEnd)) at = start + after.length;
  }
  if (open && lines.length) lines.at(-1)!.end = "";
  return bom + lines.map(({ text, end }) => text + end).join("");
}

/** A file's text. Old Windows files in another encoding are refused, because every accent would be written back broken. */
export function utf8(data: Buffer, path: string): string {
  // UTF-16 of plain letters passes for UTF-8 with a zero behind every one of them.
  if (!isUtf8(data) || data.includes(0)) throw new Error(`${path} is not UTF-8, and this tool would damage its other characters. Change it with a script that keeps the encoding.`);
  return data.toString("utf8");
}

/** New text for a file in the file's own manner: with its mark at the start, and with the line ends it had. */
export function inManner(text: string, old: Buffer): string {
  const was = isUtf8(old) ? old.toString("utf8") : "";
  const mark = was.startsWith("\ufeff") && !text.startsWith("\ufeff") ? "\ufeff" : "";
  // Whoever writes a CR knows which ends he wants.
  if (!was.includes("\r\n") || text.includes("\r\n")) return mark + text;
  const lines = [...was.matchAll(/([^\n]*?)(\r?\n)/g)];
  const usual = lines.filter(([, , end]) => end === "\r\n").length * 2 >= lines.length ? "\r\n" : "\n";
  // Of a line that was there with both ends, such as "}", nobody can tell which is which.
  const ends = new Map<string, string>();
  for (const [, line, end] of lines) ends.set(line!, (ends.get(line!) ?? end) === end ? end! : usual);
  return mark + text.replace(/([^\n]*)\n/g, (_, line: string) => line + (ends.get(line) ?? usual));
}

/** One file of a patch: what the journal writes, the path as the model gave it, and the old bytes. */
export type Planned = Write & { shown: string; old: Buffer | null };

/** Works out every write before the first one, so a patch that does not fit changes nothing. */
export async function planWrites(changes: Change[], cwd: string): Promise<Planned[]> {
  // By the file's one true path, so two spellings of a name are one file where the disk says so.
  const files = new Map<string, Planned>();
  const open = async (shown: string) => {
    const path = real(resolve(cwd, shown));
    let file = files.get(path);
    if (!file) {
      const old = await readFile(path).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
        throw error.code === "EISDIR" ? new Error(`${shown} is a folder.`) : error;
      });
      files.set(path, (file = { path, shown, old, after: old, before: old && digest(old) }));
    }
    return file;
  };
  for (const change of changes) {
    const file = await open(change.path);
    if (change.op === "add") {
      if (file.after) utf8(file.after, change.path);
      file.after = Buffer.from(file.old ? inManner(change.text, file.old) : change.text);
      continue;
    }
    if (!file.after) throw new Error(`${change.path} does not exist.`);
    const to = change.op === "update" ? change.to : undefined;
    if ((change.op === "delete" || to) && (await lstat(resolve(cwd, change.path)).catch(() => undefined))?.isSymbolicLink()) throw new Error(`${change.path} is a link to another file. Move or delete links with the shell.`);
    if (change.op === "delete") {
      file.after = null;
      continue;
    }
    const after = change.hunks.length ? Buffer.from(applyHunks(utf8(file.after, change.path), change.hunks, change.path)) : file.after;
    const target = to === undefined ? file : await open(to);
    if (target === file) {
      if (to !== undefined && basename(to) !== basename(file.path)) file.name = to;
    } else {
      file.after = null;
      if (file.old) target.from = file.path;
    }
    target.after = after;
  }
  return [...files.values()].filter((file) => file.name || !(file.old && file.after ? file.old.equals(file.after) : file.old === file.after));
}

/** Paths a patch touches, for the parts that watch file changes. Empty when the patch is not readable. */
export function patchPaths(input: string): string[] {
  try {
    return parsePatch(input).flatMap((change) => (change.op === "update" && change.to ? [change.path, change.to] : [change.path]));
  } catch {
    // Not a patch, so the tool will refuse it. What it seems to name can still be shown.
  }
  return [...input.matchAll(/^\*\*\* (?:Add File|Delete File|Update File|Move to): (.+)$/gm)].map((m) => m[1]!.trim());
}

/** The files a patch takes away from where they are, by deleting or moving them. */
export function patchRemoves(input: string): string[] {
  try {
    return parsePatch(input).flatMap((change) => (change.op === "delete" || (change.op === "update" && change.to) ? [change.path] : []));
  } catch {
    // Not a patch, so the tool will refuse it and nothing is removed.
    return [];
  }
}
