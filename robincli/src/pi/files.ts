/**
 * Pi's tools for files, with what 400 public runs showed to be missing: an edit is fitted to the file first, a miss shows
 * the closest lines, and nothing is written over a change the model has not seen.
 */
import { isUtf8 } from "node:buffer";
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { access, lstat, readdir, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createEditToolDefinition, createLsToolDefinition, createReadToolDefinition, createWriteToolDefinition, type ExtensionAPI, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { type Change, everywhere, fit } from "../tools/fit.ts";
import { alias, editFailure, PATH_ALIASES, requireArgs } from "../tools/oppi.ts";
import { farOf } from "../tools/paths.ts";
import { written } from "../tools/places.ts";
import type { Seen } from "../tools/seen.ts";
import { similar } from "../tools/similar.ts";
import { editor, writer } from "./edit.ts";
import { finder, grepper } from "./search.ts";
import type { ShellTool } from "./shell.ts";
import type { Files } from "./undo.ts";

/**
 * For Claude and GPT, which else write through the shell, where the person sees no diff. Measured on 23 December with the real
 * models: in the same two jobs 3 of 4 runs did so without this rule and none of 8 with it.
 */
export const IN_SIGHT = (tools: string) => `Change files with ${tools}, not with sed or a script in the shell.`;

/** An answer with one of these runs its calls in their order, so a command before an edit still sees the old file. */
export const IN_ORDER = { executionMode: "sequential" } as const;

const text = { type: "string" };
const flag = { type: "boolean" };
const number = (description: string) => ({ type: "number", description });
const pattern = { type: "string", description: "Such as *.ts or src/**/*.ts" };
const takes = (properties: object, required: string[]) => ({ type: "object", properties, required });
/**
 * Claude needs few words and has the smallest budget. Open models get Pi's own: among 9,255 public runs, calls were written
 * into the answer instead of made in 123 with oppi's shorter descriptions and in 6 with Pi's.
 */
const BRIEF: Record<string, object> = {
  read: { description: "Show a text file or an image. Up to 2,000 lines or 50 KB at once, the rest with offset and limit.", parameters: takes({ path: text, offset: number("First line, counted from 1"), limit: number("How many lines") }, ["path"]) },
  edit: {
    description: "Batch exact edits to one file. Keep oldText short and unique unless replace_all is true.",
    parameters: takes({ path: text, edits: { type: "array", items: takes({ oldText: text, newText: text, replace_all: flag }, ["oldText", "newText"]) }, replace_all: flag }, ["path", "edits"]),
  },
  write: { description: "Create a file, or replace everything in it. Use edit to change a part.", parameters: takes({ path: text, content: text }, ["path", "content"]) },
};

/** Pi's ls. It looks behind every link for whether that is a folder, but not on another computer, unless the folder itself is there. */
export function lister(cwd: string): ReturnType<typeof createLsToolDefinition> {
  const exists = async (path: string) => access(path).then(() => true, () => false);
  return {
    ...createLsToolDefinition(cwd),
    execute: (id, params, signal, update, ctx) => {
      const isHere = farOf(written(params.path ?? ".", ctx?.cwd ?? cwd)) === undefined;
      const look = (path: string) => (isHere && farOf(path) !== undefined ? lstat(path) : stat(path));
      return createLsToolDefinition(cwd, { operations: { exists, stat: look, readdir } }).execute(id, params, signal, update, ctx);
    },
  };
}

/** Nobody may be writing into a pipe, and a device has no end. Whoever reads one waits for ever. */
function notWaiting(path: string, typed: string): void {
  const found = existsSync(path) ? statSync(path) : undefined;
  if (found && !found.isFile() && !found.isDirectory()) throw new Error(`${typed} is not a file but a pipe or a device.`);
}
/** The text of a file that says in its first two bytes that it is UTF-16. `>` makes these in Windows PowerShell. */
function utf16(path: string): string | undefined {
  const first = Buffer.alloc(2);
  const file = openSync(path, "r");
  try {
    readSync(file, first);
  } finally {
    closeSync(file);
  }
  const order = first.readUInt16BE();
  if (order !== 0xfffe && order !== 0xfeff) return undefined;
  const data = readFileSync(path);
  return (order === 0xfffe ? data : data.subarray(0, data.length & ~1).swap16()).toString("utf16le").slice(1);
}
/** Stands behind the text of a file that edit and write would damage. */
const OTHER = { utf16: "[This file is UTF-16. Change it with a script that keeps its encoding.]", old: "[This file is not UTF-8, so some characters are missing here. Change it with a script that keeps its encoding.]" };
/** So large a file isn't read a second time to find out. */
const MOST = 10 * 1024 * 1024;

/** Pi's read, which also lists a folder, says that a file is empty or not UTF-8, and gives no bytes of a program. */
export function reader(cwd: string, shell?: ShellTool): ReturnType<typeof createReadToolDefinition> {
  const [read, ls] = [createReadToolDefinition(cwd), lister(cwd)];
  return {
    ...read,
    async execute(id, params, signal, update, ctx) {
      const path = written(params.path, ctx?.cwd ?? cwd);
      if (existsSync(path) && statSync(path).isDirectory()) return (await ls.execute(id, { path: params.path }, signal, update, ctx)) as never;
      notWaiting(path, params.path);
      const wide = existsSync(path) ? utf16(path) : undefined;
      const tool = wide === undefined ? read : createReadToolDefinition(cwd, { operations: { access, readFile: async () => Buffer.from(wide) } });
      const result = await tool.execute(id, params, signal, update, ctx);
      // Pi suggests a Bash pipeline even on a Windows-only machine. Helpers have no shell at all.
      if (shell !== "bash" && result.details?.truncation?.firstLineExceedsLimit) {
        const first = result.content[0];
        if (first?.type === "text") {
          const hint = shell === "powershell" ? " Use powershell to read a shorter part of this line." : "";
          first.text = first.text.replace(/ Use bash: [\s\S]*\]$/, hint + "]");
        }
      }
      const shown = result.content.map((part) => (part.type === "text" ? part.text : "")).join("");
      // An empty result reads as "(no tool output)", as if the read had failed.
      if (!shown && result.content.every((part) => part.type === "text")) result.content = [{ type: "text", text: `${params.path} is there and empty.` }];
      if (shown.includes("\0")) throw new Error(`${params.path} is not a text file (${statSync(path).size} bytes). Use a program that can read it.`);
      const note = wide !== undefined ? OTHER.utf16 : shown.includes("\ufffd") && statSync(path).size < MOST && !isUtf8(readFileSync(path)) ? OTHER.old : undefined;
      if (note) result.content.push({ type: "text", text: `\n\n${note}` });
      return result;
    },
  };
}

export const files = (seen: Seen, isOpen: (modelId: string | undefined) => boolean, disk: Files, shell?: ShellTool) => (pi: ExtensionAPI) => {
  const cwd = process.cwd();
  pi.on("tool_result", ({ toolName, isError, content }) => {
    if (!isError || !["read", "edit", "write", "apply_patch"].includes(toolName)) return undefined;
    if (content.some((part) => part.type === "text" && /^(?:Error: )?(?:EBUSY|EPERM|EACCES): /.test(part.text))) {
      return { content: [{ type: "text", text: "The file is open in another program or protected." }] };
    }
    return undefined;
  });
  const [read, plain, edit, write] = [createReadToolDefinition(cwd), reader(cwd, shell), createEditToolDefinition(cwd), createWriteToolDefinition(cwd)];
  const { properties } = edit.parameters;
  const { edits } = properties;
  const items = { ...edits.items, properties: { ...edits.items.properties, replace_all: flag } };
  const editParameters = {
    ...edit.parameters,
    properties: { ...properties, edits: { ...edits, items }, replace_all: flag },
  };
  const refuse = (path: string, rewrite: boolean) => {
    const reason = seen.refuses(path, rewrite);
    if (reason) throw new Error(reason);
  };

  const tools = {
    read: {
      ...read,
      prepareArguments: (args: unknown) => requireArgs("read", alias(args, PATH_ALIASES), { path: "string", offset: "first line, 1-based", limit: "number of lines" }, ["path"]),
      async execute(...[id, params, signal, update, ctx]: Parameters<typeof read.execute>) {
        const path = written(params.path, ctx.cwd);
        const known = existsSync(path);
        const result = await plain.execute(id, params, signal, update, ctx).catch((error: Error) => {
          if (known || !/ENOENT/.test(error.message)) throw error;
          const folder = dirname(path);
          const near = existsSync(folder) ? similar(readdirSync(folder), path.split(/[\\/]/).at(-1)!) : [];
          throw new Error(`There is no such file: ${params.path}.${near.length ? ` Near it: ${near.map((name) => join(dirname(params.path), name).replaceAll("\\", "/")).join(", ")}` : ""}`);
        });
        if (known && statSync(path).isDirectory()) return result;
        // The first part is the text, and Pi says at its end where to go on. A line that is too long it only names.
        const [shown] = result.content;
        const from = Math.max(1, params.offset ?? 1);
        const next = shown?.type === "text" ? /\n\n\[(?:Showing lines |\d+ more lines in file)[^\n]*\bUse offset=(\d+) to continue\.\]$/.exec(shown.text)?.[1] : undefined;
        seen.read(path, from, next ? Number(next) : result.details?.truncation?.firstLineExceedsLimit ? from : Infinity);
        return result;
      },
    },
    edit: {
      ...edit,
      parameters: editParameters,
      ...IN_ORDER,
      prepareArguments: (args: unknown) => {
        const names = { ...PATH_ALIASES, old_string: "oldText", new_string: "newText", old_str: "oldText", new_str: "newText", old: "oldText", new: "newText" };
        const given = alias(args, names) as { edits?: unknown };
        if (Array.isArray(given?.edits)) given.edits = given.edits.map((each) => alias(each, names));
        return requireArgs("edit", edit.prepareArguments!(given), { path: "string", edits: "list of {oldText, newText}" }, ["path", "edits"]);
      },
      async execute(...[id, params, signal, update, ctx]: Parameters<typeof edit.execute>) {
        let path = written(params.path, ctx.cwd);
        notWaiting(path, params.path);
        const source = existsSync(path) ? readFileSync(path, "utf8").replace(/^\ufeff/, "").replace(/\r\n?/g, "\n") : "";
        // Some models ask for every place beside the path and some in the edit itself.
        const isAll = (asked: object) => ["replace_all", "replaceAll"].some((name) => Boolean((asked as Record<string, unknown>)[name]));
        const all = params.edits.map((each: Change) => isAll(params) || isAll(each));
        const fitted = params.edits.map((each: Change, i: number) => (all[i] ? each : fit(source, each)));
        const edits = all.includes(true) ? everywhere(source, fitted.map((each: Change, i: number) => ({ ...each, isAll: all[i]! }))) : fitted;
        const result = await editor(disk, ctx, (used) => refuse((path = used), false), id).execute(id, { ...params, edits }, signal, update, ctx).catch((error: Error) => {
          throw new Error(/occurrences/.test(error.message) ? `${error.message} To change them all, send the edit again with replace_all: true.` : editFailure(error, { ...params, path, edits }, ctx.cwd));
        });
        seen.wrote(path, false);
        return result;
      },
    },
    write: {
      ...write,
      ...IN_ORDER,
      prepareArguments: (args: unknown) => requireArgs("write", alias(args, { ...PATH_ALIASES, contents: "content", text: "content" }), { path: "string", content: "string" }, ["path", "content"]),
      async execute(...[id, params, signal, update, ctx]: Parameters<typeof write.execute>) {
        let path = written(params.path, ctx.cwd);
        notWaiting(path, params.path);
        const result = await writer(disk, ctx, (used) => refuse((path = used), true), id).execute(id, params, signal, update, ctx);
        seen.wrote(path, true);
        return result;
      },
    },
    grep: {
      ...grepper(cwd),
      description: "Search in files with a regular expression. Leaves out what .gitignore names. Shows up to 100 matches with path and line.",
      parameters: takes({ pattern: text, path: text, glob: pattern, ignoreCase: flag, literal: flag, context: number("Lines around each match"), limit: number("Most matches") }, ["pattern"]),
    },
    find: { ...finder(cwd), description: "Find files by name. Leaves out what .gitignore names.", parameters: takes({ pattern, path: text, limit: number("Most results, 1000 if left out") }, ["pattern"]) },
  };

  /** The same tools in the words that suit a model. A change of model starts a new cache anyway. */
  const offer = (open: boolean) => {
    for (const [name, tool] of Object.entries(tools)) pi.registerTool({ ...tool, ...(open || !BRIEF[name] ? {} : { ...BRIEF[name], promptGuidelines: name === "edit" ? [IN_SIGHT("edit or write")] : [] }) } as unknown as ToolDefinition);
  };
  offer(true);
  pi.on("session_start", (_event, ctx) => {
    seen.forget();
    offer(isOpen(ctx.model?.id));
  });
  pi.on("session_compact", () => seen.shortened());
  pi.on("model_select", ({ model }) => offer(isOpen(model.id)));
};
