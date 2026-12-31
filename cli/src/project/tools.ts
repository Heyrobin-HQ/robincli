/**
 * The agent's eight project tools, run on this machine against the folder (web/src/lib/work/tools.ts defines them;
 * the server offers them with `work.local`, so `run` takes a shell command). The rules are the desktop app's
 * (desktop/renderer/src/lib/agent-tools.ts): secrets, build output and tool folders are invisible; every write is
 * conditional on the file being the version just read; with `approve` (edits "ask") each write, move and delete is
 * shown first and made only on yes; without it a delete still asks through `confirm`. Commands always go through
 * `command`, which holds the approval rules. Each result is cut to the route's cap on a client result.
 */
import { diffStat } from "./diff.ts";
import { isAgentVisible, isUnder, normalizePath } from "./paths.ts";
import { sizeLabel } from "./tree.ts";
import { FsError, nestsRepeats, type FileData, type Workspace } from "./workspace.ts";

export const WORK_TOOL_NAMES = ["list_files", "read_file", "write_file", "edit_file", "move_file", "delete_file", "search_files", "run"] as const;
export type WorkToolName = (typeof WORK_TOOL_NAMES)[number];
export const isWorkTool = (name: string): name is WorkToolName => (WORK_TOOL_NAMES as readonly string[]).includes(name);

/** The route's cap on one client result (web/src/lib/client-code.ts CLIENT_CODE_OUTPUT_CHARS). */
export const RESULT_CHARS = 12_000;
export const READ_LINES = 400;
const MAX_MATCHES = 100;
/** What a delete keeps for /undo. */
const UNDO_FILES = 200;
const UNDO_BYTES = 4_000_000;

/** What plan mode refuses: everything that changes the project or runs a command. */
export const PLAN_BLOCKED: ReadonlySet<string> = new Set(["write_file", "edit_file", "move_file", "delete_file", "run"]);
export const PLAN_REFUSAL = "Plan mode is on: you may read the project, but not change files or run commands. Reply with your plan and wait for the go-ahead.";

export type ChangeOp =
  | { type: "write"; path: string; before: string | null; after: string }
  | { type: "move"; from: string; to: string }
  | { type: "delete"; path: string; files: { path: string; content: string }[]; complete: boolean };

export type EditProposal =
  | { kind: "write"; path: string; before: string | null; after: string }
  | { kind: "move"; from: string; to: string }
  | { kind: "delete"; path: string; files: number; folder: boolean };

export interface ToolContext {
  ws: Workspace;
  signal: AbortSignal;
  /** A yes/no question for the person; false when they decline or nobody can answer. */
  confirm: (question: string, signal: AbortSignal) => Promise<boolean>;
  /** Edits "ask": shows a change before it is made; true to make it. Absent: changes are made as they come. */
  approve?: (change: EditProposal, signal: AbortSignal) => Promise<boolean>;
  /** Runs a command through the approval rules; the output is what the model reads. */
  command: (command: string, signal: AbortSignal) => Promise<{ ok: boolean; output: string }>;
  onChange: (op: ChangeOp) => void;
}

/** `output` goes to the model, `summary` to the line in the terminal. */
export type ToolOutcome = { ok: boolean; output: string; summary: string };

export const cut = (text: string) => (text.length > RESULT_CHARS ? `${text.slice(0, RESULT_CHARS - 12)}\n(truncated)` : text);
const fail = (output: string, summary: string): ToolOutcome => ({ ok: false, output: cut(output), summary });
const linesOf = (text: string) => text.replace(/\n$/, "").split("\n");
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function changeLabel(verb: string, path: string, before: string | null, after: string | null): string {
  const stat = diffStat(before, after);
  const parts = [stat.added ? `+${stat.added}` : "", stat.removed ? `−${stat.removed}` : ""].filter(Boolean).join(" ");
  return `${verb} ${path}${parts ? ` ${parts}` : ""}`;
}

const HIDDEN = (path: string) => `${path} is left out of your tools (secrets, build output and tool folders are never read or changed). Work on the source files instead.`;
const skipped = (what: string, summary: string): ToolOutcome => ({
  ok: true,
  output: `The user skipped this change: ${what} was not made. Do not try it again unless they ask; continue without it, or ask them what they want instead.`,
  summary,
});

function parseArgs(raw: string | Record<string, unknown>): Record<string, unknown> {
  if (typeof raw !== "string") return raw;
  try {
    const value = JSON.parse(raw || "{}") as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

async function readText(ws: Workspace, path: string): Promise<FileData | null> {
  try {
    return await ws.read(path);
  } catch (error) {
    if (error instanceof FsError && error.code === "not_found") return null;
    throw error;
  }
}

async function writeChecked(context: ToolContext, path: string, next: string, verb?: string): Promise<ToolOutcome> {
  let existing: FileData | null;
  try {
    existing = await readText(context.ws, path);
  } catch (error) {
    return fail(`${path}: ${errorText(error)}`, `Couldn't write ${path}.`);
  }
  if (existing && existing.encoding !== "utf8") return fail(`${path} is a binary or very large file; it can't be written as text.`, `Couldn't write ${path}.`);
  const before = existing?.content ?? null;
  if (before === next) return { ok: true, output: `${path} already has this content; nothing changed.`, summary: `No change to ${path}` };
  if (context.approve && !(await context.approve({ kind: "write", path, before, after: next }, context.signal))) {
    return before === null ? skipped(`creating ${path}`, `Skipped creating ${path}`) : skipped(`the edit to ${path}`, `Skipped editing ${path}`);
  }
  try {
    await context.ws.write(path, next, { mtimeMs: existing?.mtimeMs ?? null, crlf: existing?.crlf ?? false });
  } catch (error) {
    if (error instanceof FsError && error.code === "changed") return fail(`${path} changed on disk while you were writing it, so nothing was written. Read it again and redo the change.`, `Couldn't write ${path}: it changed`);
    return fail(`${path}: ${errorText(error)}`, `Couldn't write ${path}.`);
  }
  context.onChange({ type: "write", path, before, after: next });
  return { ok: true, output: `${before === null ? "Created" : "Updated"} ${path} (${plural(linesOf(next).length, "line")}).`, summary: changeLabel(verb ?? (before === null ? "Created" : "Edited"), path, before, next) };
}

export async function runTool(name: WorkToolName, raw: string | Record<string, unknown>, context: ToolContext): Promise<ToolOutcome> {
  const args = parseArgs(raw);
  const pathArg = (key: string) => normalizePath(args[key]);

  if (name === "list_files") {
    const dir = args.path === undefined || args.path === "" ? "" : pathArg("path");
    if (dir === null) return fail(`'${String(args.path).slice(0, 80)}' is not a relative path in the project.`, "Couldn't list the files.");
    if (dir && !isAgentVisible(dir)) return fail(HIDDEN(dir), "Couldn't list the files.");
    let listing: Awaited<ReturnType<Workspace["list"]>>;
    try {
      listing = await context.ws.list(dir);
    } catch (error) {
      return fail(errorText(error), "Couldn't list the files.");
    }
    const files = listing.entries.filter((entry) => entry.kind === "file");
    const empty = listing.entries.filter((entry) => entry.kind === "dir");
    if (!files.length && !empty.length) return { ok: true, output: dir ? `No files under ${dir}.` : "The project has no files yet.", summary: "No files" };
    const lines = [...files.map((file) => `${file.path} (${sizeLabel(file.size)})`), ...empty.map((folder) => `${folder.path}/ (empty)`)];
    const more = listing.truncated ? "\n(the listing was cut: list a folder to see more)" : "";
    return { ok: true, output: cut(lines.join("\n") + more), summary: `Listed ${plural(files.length, "file")}${dir ? ` in ${dir}` : ""}` };
  }

  if (name === "read_file") {
    const path = pathArg("path");
    if (!path) return fail("read_file needs a relative 'path'.", "Couldn't read the file.");
    if (!isAgentVisible(path)) return fail(HIDDEN(path), `Couldn't read ${path}.`);
    let file: FileData | null;
    try {
      file = await readText(context.ws, path);
    } catch (error) {
      return fail(`${path}: ${errorText(error)}`, `Couldn't read ${path}.`);
    }
    if (!file) return fail(`No file at ${path}. Use list_files to see the project.`, `Couldn't read ${path}: not found.`);
    if (file.encoding !== "utf8") return { ok: true, output: `${path} is a binary or very large file (${sizeLabel(file.size)}); it can't be read as text.`, summary: `${path} is binary` };
    const lines = linesOf(file.content);
    const start = Math.max(1, Number.isInteger(args.start_line) ? (args.start_line as number) : 1);
    const end = Math.min(lines.length, Number.isInteger(args.end_line) ? (args.end_line as number) : start + READ_LINES - 1);
    if (start > lines.length) return { ok: true, output: `${path} has ${plural(lines.length, "line")}.`, summary: `Read ${path}` };
    const room = RESULT_CHARS - 200;
    const body: string[] = [];
    let used = 0;
    let last = start - 1;
    for (let at = start; at <= end; at += 1) {
      const line = `${at}\t${lines[at - 1]}`;
      if (used + line.length + 1 > room && body.length) break;
      body.push(line.length > room ? line.slice(0, room) : line);
      used += line.length + 1;
      last = at;
    }
    const more = last < end ? `\n(cut at line ${last}; read on with start_line ${last + 1})` : last < lines.length ? `\n(${lines.length - last} more lines; read on with start_line ${last + 1})` : "";
    return { ok: true, output: `${path}, lines ${start}-${last} of ${lines.length}:\n${body.join("\n")}${more}`, summary: `Read ${path} (${plural(last - start + 1, "line")})` };
  }

  if (name === "write_file") {
    const path = pathArg("path");
    if (!path) return fail("write_file needs a relative 'path'.", "Couldn't write the file: the path isn't allowed.");
    if (!isAgentVisible(path)) return fail(HIDDEN(path), `Couldn't write ${path}.`);
    if (typeof args.content !== "string") return fail("write_file needs 'content'.", `Couldn't write ${path}.`);
    return writeChecked(context, path, args.content);
  }

  if (name === "edit_file") {
    const path = pathArg("path");
    if (!path) return fail("edit_file needs a relative 'path'.", "Couldn't edit the file: the path isn't allowed.");
    if (!isAgentVisible(path)) return fail(HIDDEN(path), `Couldn't edit ${path}.`);
    const oldText = typeof args.old_string === "string" ? args.old_string.replace(/\r\n/g, "\n") : "";
    const newText = typeof args.new_string === "string" ? args.new_string.replace(/\r\n/g, "\n") : null;
    if (!oldText || newText === null) return fail("edit_file needs a non-empty 'old_string' and a 'new_string'. To replace a whole file, use write_file.", `Couldn't edit ${path}.`);
    if (oldText === newText) return fail("old_string and new_string are the same; nothing to change.", `Couldn't edit ${path}.`);
    let file: FileData | null;
    try {
      file = await readText(context.ws, path);
    } catch (error) {
      return fail(`${path}: ${errorText(error)}`, `Couldn't edit ${path}.`);
    }
    if (!file) return fail(`No file at ${path}. Use write_file to create it.`, `Couldn't edit ${path}: not found.`);
    if (file.encoding !== "utf8") return fail(`${path} is a binary or very large file; it can't be edited as text.`, `Couldn't edit ${path}.`);
    const count = file.content.split(oldText).length - 1;
    if (count === 0) return fail(`old_string was not found in ${path}. Read the file and copy the exact text, whitespace included, without line numbers.`, `Couldn't edit ${path}: text not found.`);
    if (count > 1 && args.replace_all !== true) return fail(`old_string appears ${count} times in ${path}. Include more of the surrounding text so it matches once, or set replace_all.`, `Couldn't edit ${path}: text not unique.`);
    // Spliced by hand: String.replace would read "$&" and "$1" in the new text as patterns.
    const at = file.content.indexOf(oldText);
    const next = args.replace_all === true ? file.content.split(oldText).join(newText) : file.content.slice(0, at) + newText + file.content.slice(at + oldText.length);
    if (context.approve && !(await context.approve({ kind: "write", path, before: file.content, after: next }, context.signal))) return skipped(`the edit to ${path}`, `Skipped editing ${path}`);
    try {
      await context.ws.write(path, next, { mtimeMs: file.mtimeMs, crlf: file.crlf });
    } catch (error) {
      if (error instanceof FsError && error.code === "changed") return fail(`${path} changed on disk while you were editing it, so nothing was written. Read it again and redo the edit.`, `Couldn't edit ${path}: it changed`);
      return fail(`${path}: ${errorText(error)}`, `Couldn't edit ${path}.`);
    }
    context.onChange({ type: "write", path, before: file.content, after: next });
    return { ok: true, output: `Updated ${path} (${plural(linesOf(next).length, "line")}).`, summary: changeLabel("Edited", path, file.content, next) };
  }

  if (name === "move_file") {
    const from = pathArg("from");
    const to = pathArg("to");
    if (!from || !to) return fail("move_file needs relative 'from' and 'to' paths.", "Couldn't move: the path isn't allowed.");
    if (!isAgentVisible(from) || !isAgentVisible(to)) return fail(HIDDEN(!isAgentVisible(from) ? from : to), `Couldn't move ${from}.`);
    if (isUnder(to, from)) return fail(`Can't move ${from} into itself.`, `Couldn't move ${from}.`);
    if (context.approve && !(await context.approve({ kind: "move", from, to }, context.signal))) return skipped(`moving ${from} to ${to}`, `Skipped moving ${from} → ${to}`);
    try {
      await context.ws.move(from, to);
    } catch (error) {
      return fail(`Couldn't move ${from} to ${to}: ${errorText(error)}`, `Couldn't move ${from}.`);
    }
    context.onChange({ type: "move", from, to });
    return { ok: true, output: `Moved ${from} to ${to}.`, summary: `Moved ${from} → ${to}` };
  }

  if (name === "delete_file") {
    const path = pathArg("path");
    if (!path) return fail("delete_file needs a relative 'path'.", "Couldn't delete: the path isn't allowed.");
    if (!isAgentVisible(path)) return fail(HIDDEN(path), `Couldn't delete ${path}.`);
    let files: string[];
    let folder = false;
    try {
      const single = await readText(context.ws, path).catch((error: unknown) => {
        if (error instanceof FsError && error.code === "is_dir") return null;
        throw error;
      });
      if (single) files = [path];
      else {
        if (!(await context.ws.exists(path))) throw new FsError("not_found", `No file at ${path}.`);
        const listing = await context.ws.list(path);
        folder = true;
        files = listing.entries.filter((entry) => entry.kind === "file").map((entry) => entry.path);
        if (listing.truncated) throw new FsError("too_large", `${path} holds too many files to delete with a tool.`);
      }
    } catch (error) {
      return fail(`Nothing deleted at ${path}: ${errorText(error)}`, `Couldn't delete ${path}.`);
    }
    // A folder that holds hidden files (secrets, tool folders) is the person's to delete, not the agent's.
    if (folder && (await hasHidden(context.ws, path))) return fail(`${path} holds files left out of your tools (secrets, build output or tool folders), so you can't delete it. Ask the user.`, `Couldn't delete ${path}.`);
    const question = folder ? `Delete ${path} and the ${plural(files.length, "file")} in it? It is removed from disk.` : `Delete ${path}? It is removed from disk.`;
    const agreed = context.approve ? await context.approve({ kind: "delete", path, files: files.length, folder }, context.signal) : await context.confirm(question, context.signal);
    if (!agreed) return { ok: true, output: `The user declined deleting ${path}. Do not delete it; continue without it.`, summary: `Kept ${path}: not approved` };
    const kept: { path: string; content: string }[] = [];
    let bytes = 0;
    let complete = files.length <= UNDO_FILES;
    for (const file of files.slice(0, UNDO_FILES)) {
      const data = await readText(context.ws, file).catch(() => null);
      if (!data || data.encoding !== "utf8" || bytes + data.content.length > UNDO_BYTES) {
        complete = false;
        continue;
      }
      bytes += data.content.length;
      kept.push({ path: file, content: data.content });
    }
    try {
      await context.ws.remove(path);
    } catch (error) {
      return fail(`Couldn't delete ${path}: ${errorText(error)}`, `Couldn't delete ${path}.`);
    }
    context.onChange({ type: "delete", path, files: kept, complete });
    return { ok: true, output: `Deleted ${path}.`, summary: `Deleted ${path}` };
  }

  if (name === "search_files") {
    const query = typeof args.query === "string" ? args.query : "";
    if (!query) return fail("search_files needs a 'query'.", "Couldn't search: no query.");
    const dir = args.path ? pathArg("path") : "";
    if (dir === null) return fail("The path isn't a relative path in the project.", "Couldn't search: the path isn't allowed.");
    if (dir && !isAgentVisible(dir)) return fail(HIDDEN(dir), "Couldn't search.");
    if (args.regex === true) {
      try {
        new RegExp(query, "i");
      } catch (error) {
        return fail(`Not a valid regular expression: ${errorText(error)}`, "Couldn't search: bad pattern.");
      }
      if (nestsRepeats(query)) return fail("The pattern repeats a group that holds a repeat, like (a+)+, which can hang the search. Write it without the nested repeat.", "Couldn't search: unsafe pattern.");
    }
    let result: Awaited<ReturnType<Workspace["search"]>>;
    try {
      result = await context.ws.search(query, args.regex === true, dir, MAX_MATCHES);
    } catch (error) {
      return fail(errorText(error), "Couldn't search.");
    }
    if (!result.matches.length) return { ok: true, output: `No matches for ${JSON.stringify(query)}.`, summary: `search "${query.slice(0, 60)}": no matches` };
    const more = result.truncated ? `\n(more than ${result.matches.length} matches; narrow the search)` : "";
    return { ok: true, output: cut(result.matches.map((match) => `${match.path}:${match.line}: ${match.text}`).join("\n") + more), summary: `search "${query.slice(0, 60)}": ${plural(result.matches.length, "match")}${more ? "+" : ""}` };
  }

  // run
  const command = typeof args.command === "string" ? args.command.trim() : "";
  if (!command) return fail("run needs a non-empty 'command': one shell line, run in the project folder.", "Couldn't run: no command.");
  if (/[\r\n]/.test(command)) return fail("run takes one line. Run each command on its own.", "Couldn't run: more than one line.");
  const result = await context.command(command, context.signal);
  const lines = result.output.split("\n").map((text) => text.trim()).filter(Boolean);
  const last = (lines.at(-1) ?? "").slice(0, 120);
  return { ok: result.ok, output: cut(result.output || "(no output)"), summary: `Ran ${command.slice(0, 80)}${last ? `: ${last}` : ""}` };
}

/** Whether the folder holds anything the agent can't see (a secret, a tool folder, build output). */
async function hasHidden(ws: Workspace, dir: string): Promise<boolean> {
  const { readdir } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const queue = [dir];
  let seen = 0;
  while (queue.length && seen < 20_000) {
    const folder = queue.shift()!;
    let names: import("node:fs").Dirent[];
    try {
      names = await readdir(join(ws.root, ...folder.split("/")), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const item of names) {
      seen += 1;
      const path = `${folder}/${item.name}`;
      if (normalizePath(path) !== path || !isAgentVisible(path)) return true;
      if (item.isDirectory()) queue.push(path);
    }
  }
  return false;
}
