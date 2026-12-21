/**
 * The project folder on disk, as the agent's file tools see it. Every path is relative to the root, checked by
 * normalizePath and isAgentVisible, and resolved through real paths, so a link that points outside the folder is
 * refused. A file with Windows line endings reaches the model with plain newlines and keeps its own endings when it is
 * written back. Writes are conditional on the file being the one the tool read (its mtime), so a change made meanwhile
 * is never overwritten.
 */
import { lstat, mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, parse, relative, sep } from "node:path";
import { isAgentVisible, isUnder, normalizePath } from "./paths.ts";

/** A text file larger than this is left out: it is data, and read_file would page through it badly. */
export const TEXT_BYTES = 1_000_000;
/** Entries one listing walks before it stops and says so. */
export const LIST_ENTRIES = 20_000;
const REGEX_LINE_CHARS = 2_000;

export type Entry = { path: string; kind: "file" | "dir"; size: number; mtimeMs: number };
export type FileData = { content: string; encoding: "utf8" | "binary"; size: number; mtimeMs: number; crlf: boolean };
export type SearchMatch = { path: string; line: number; text: string };

export class FsError extends Error {
  readonly code: "not_found" | "outside" | "hidden" | "is_dir" | "too_large" | "exists" | "changed" | "bad_path";
  constructor(code: FsError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

/** True when a group that repeats holds a repeat of its own, like (a+)+ (web/src/lib/work/tools.ts nestsRepeats). */
export function nestsRepeats(source: string): boolean {
  const groups: boolean[] = [];
  let repeats = false;
  let inClass = false;
  for (let at = 0; at < source.length; at += 1) {
    const char = source[at];
    if (char === "\\") {
      at += 1;
      continue;
    }
    if (inClass) {
      if (char === "]") inClass = false;
      continue;
    }
    if (char === "[") inClass = true;
    else if (char === "(") {
      groups.push(repeats);
      repeats = false;
    } else if (char === ")") {
      const inner = repeats;
      repeats = groups.pop() ?? false;
      const next = source[at + 1];
      const repeated = next === "*" || next === "+" || (next === "{" && /^\{\d*,?\d*\}/.test(source.slice(at + 1)) && !/^\{[01]\}/.test(source.slice(at + 1)));
      if (repeated && inner) return true;
      if (inner || repeated) repeats = true;
    } else if (char === "*" || char === "+" || (char === "{" && /^\{\d+,?\d*\}/.test(source.slice(at)))) repeats = true;
  }
  return false;
}

const isText = (bytes: Buffer) => !bytes.subarray(0, 8_192).includes(0);

/** Why `folder` can't be a project (a drive root or the home folder), or null when it can. */
export function unsafeRoot(folder: string): string | null {
  if (parse(folder).root === folder || dirname(folder) === folder) return "it is the root of a drive";
  if (folder === homedir()) return "it is your home folder";
  return null;
}

export class Workspace {
  readonly root: string;
  readonly name: string;
  /** The key for this folder's approvals: `local:` and its real path. */
  readonly id: string;

  private constructor(root: string) {
    this.root = root;
    this.name = basename(root) || root;
    this.id = `local:${root}`;
  }

  static async open(folder: string): Promise<Workspace> {
    return new Workspace(await realpath(folder));
  }

  private check(rel: string): string {
    const path = normalizePath(rel);
    if (path === null || path !== rel) throw new FsError("bad_path", `'${rel.slice(0, 80)}' is not a relative path in the project.`);
    if (!isAgentVisible(path)) throw new FsError("hidden", `${path} is left out of your tools (secrets, build output and tool folders are never read or changed).`);
    return join(this.root, ...path.split("/"));
  }

  private inside(real: string): boolean {
    const rel = relative(this.root, real);
    return rel === "" || (!rel.startsWith("..") && !rel.includes(`..${sep}`) && !/^[A-Za-z]:/.test(rel) && !rel.startsWith(sep));
  }

  /** The absolute path of an existing entry, refused when a link takes it outside the project. */
  private async existing(rel: string): Promise<string> {
    const full = this.check(rel);
    let real: string;
    try {
      real = await realpath(full);
    } catch {
      throw new FsError("not_found", `No file at ${rel}.`);
    }
    if (!this.inside(real)) throw new FsError("outside", `${rel} points outside the project, so it is left alone.`);
    return full;
  }

  /** The absolute path for something new: its nearest existing folder must be inside the project. */
  private async creatable(rel: string): Promise<string> {
    const full = this.check(rel);
    let parent = dirname(full);
    for (;;) {
      try {
        const real = await realpath(parent);
        if (!this.inside(real)) throw new FsError("outside", `${rel} would be outside the project.`);
        return full;
      } catch (error) {
        if (error instanceof FsError) throw error;
        const up = dirname(parent);
        if (up === parent) throw new FsError("outside", `${rel} would be outside the project.`);
        parent = up;
      }
    }
  }

  async exists(rel: string): Promise<boolean> {
    try {
      await lstat(this.check(rel));
      return true;
    } catch (error) {
      if (error instanceof FsError) throw error;
      return false;
    }
  }

  /** The visible files and empty folders under `dir`, breadth first, at most LIST_ENTRIES. */
  async list(dir = ""): Promise<{ entries: Entry[]; truncated: boolean }> {
    const start = dir ? await this.existing(dir) : this.root;
    const startStat = await stat(start);
    if (!startStat.isDirectory()) throw new FsError("not_found", `${dir} is a file, not a folder.`);
    const entries: Entry[] = [];
    const queue: string[] = [dir];
    let truncated = false;
    while (queue.length) {
      const folder = queue.shift()!;
      const full = folder ? join(this.root, ...folder.split("/")) : this.root;
      let names: import("node:fs").Dirent[];
      try {
        names = await readdir(full, { withFileTypes: true });
      } catch {
        continue;
      }
      names.sort((a, b) => a.name.localeCompare(b.name));
      let children = 0;
      for (const item of names) {
        const path = folder ? `${folder}/${item.name}` : item.name;
        if (normalizePath(path) !== path || !isAgentVisible(path)) continue;
        // Links are followed only when they stay inside; a folder link is not walked, so a loop can't form.
        let kind: "file" | "dir" | null = item.isFile() ? "file" : item.isDirectory() ? "dir" : null;
        let size = 0;
        let mtimeMs = 0;
        if (item.isSymbolicLink()) {
          try {
            const real = await realpath(join(full, item.name));
            if (!this.inside(real)) continue;
            const target = await stat(real);
            kind = target.isFile() ? "file" : null;
            size = target.size;
            mtimeMs = target.mtimeMs;
          } catch {
            continue;
          }
        }
        if (!kind) continue;
        children += 1;
        if (entries.length >= LIST_ENTRIES) {
          truncated = true;
          break;
        }
        if (kind === "file" && !item.isSymbolicLink()) {
          try {
            const info = await stat(join(full, item.name));
            size = info.size;
            mtimeMs = info.mtimeMs;
          } catch {
            continue;
          }
        }
        if (kind === "dir") queue.push(path);
        else entries.push({ path, kind, size, mtimeMs });
      }
      if (truncated) break;
      if (folder && folder !== dir && children === 0) entries.push({ path: folder, kind: "dir", size: 0, mtimeMs: 0 });
    }
    return { entries, truncated };
  }

  async read(rel: string): Promise<FileData> {
    const full = await this.existing(rel);
    const info = await stat(full);
    if (info.isDirectory()) throw new FsError("is_dir", `${rel} is a folder. Use list_files to see what is in it.`);
    if (info.size > TEXT_BYTES) return { content: "", encoding: "binary", size: info.size, mtimeMs: info.mtimeMs, crlf: false };
    const bytes = await readFile(full);
    if (!isText(bytes)) return { content: "", encoding: "binary", size: info.size, mtimeMs: info.mtimeMs, crlf: false };
    const raw = bytes.toString("utf8");
    const crlf = /\r\n/.test(raw) && (raw.match(/\r\n/g)?.length ?? 0) >= (raw.match(/(?<!\r)\n/g)?.length ?? 0);
    return { content: crlf ? raw.replace(/\r\n/g, "\n") : raw, encoding: "utf8", size: info.size, mtimeMs: info.mtimeMs, crlf };
  }

  /**
   * Writes text. `expected` is the mtime of the version the tool read (null: the file must not exist yet; undefined:
   * no check). A file that had Windows line endings keeps them.
   */
  async write(rel: string, content: string, expected?: { mtimeMs: number | null; crlf: boolean }): Promise<number> {
    const full = await this.creatable(rel);
    let current: import("node:fs").Stats | null = null;
    try {
      current = await stat(full);
    } catch {
      current = null;
    }
    if (current?.isDirectory()) throw new FsError("is_dir", `${rel} is a folder.`);
    if (current) await this.existing(rel);
    if (expected) {
      if (expected.mtimeMs === null ? current !== null : !current || current.mtimeMs !== expected.mtimeMs) throw new FsError("changed", `${rel} changed on disk meanwhile.`);
    }
    if (Buffer.byteLength(content) > TEXT_BYTES) throw new FsError("too_large", `${rel} would be larger than 1 MB.`);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, expected?.crlf ? content.replace(/\r?\n/g, "\r\n") : content, "utf8");
    return (await stat(full)).mtimeMs;
  }

  async move(from: string, to: string): Promise<void> {
    const source = await this.existing(from);
    const target = await this.creatable(to);
    if (isUnder(to, from)) throw new FsError("bad_path", `Can't move ${from} into itself.`);
    if (await this.exists(to)) throw new FsError("exists", `${to} already exists.`);
    await mkdir(dirname(target), { recursive: true });
    await rename(source, target);
  }

  async remove(rel: string): Promise<void> {
    const full = await this.existing(rel);
    await rm(full, { recursive: true, force: false });
  }

  /** Lines that hold `query` (case-insensitive) or match it as a regular expression, at most `max`. */
  async search(query: string, regex: boolean, dir: string, max: number): Promise<{ matches: SearchMatch[]; truncated: boolean }> {
    let test: (line: string) => boolean;
    if (regex) {
      const pattern = new RegExp(query, "i");
      test = (line) => line.length <= REGEX_LINE_CHARS && pattern.test(line);
    } else {
      const needle = query.toLowerCase();
      test = (line) => line.toLowerCase().includes(needle);
    }
    const { entries, truncated: listCut } = await this.list(dir);
    const matches: SearchMatch[] = [];
    for (const entry of entries) {
      if (entry.kind !== "file" || entry.size > TEXT_BYTES) continue;
      let bytes: Buffer;
      try {
        bytes = await readFile(join(this.root, ...entry.path.split("/")));
      } catch {
        continue;
      }
      if (!isText(bytes)) continue;
      const lines = bytes.toString("utf8").split(/\r?\n/);
      for (let index = 0; index < lines.length; index += 1) {
        if (test(lines[index]!)) {
          matches.push({ path: entry.path, line: index + 1, text: lines[index]!.trim().slice(0, 200) });
          if (matches.length > max) return { matches: matches.slice(0, max), truncated: true };
        }
      }
    }
    return { matches, truncated: listCut };
  }
}
