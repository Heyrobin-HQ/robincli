/**
 * The one way our tools change a person's files, and what undo goes by. A tool calls `change`: it names the files, says
 * inside the lock what each shall hold, and either all of them land or none does.
 *
 * Before a file is touched, its old bytes are on the disk in an entry of their own, with digests of the old and the new
 * content and the message they belong to. The new content is written beside the file, read back, and only then takes its
 * place. An entry goes through three states, which are the end of its name, so after a crash the next window knows what
 * to do without guessing:
 *
 *   open/<chat>.<message>.<time>.<id>.<process>.staging    no file has been touched yet: forget it
 *   open/….swapping                  some files may have been swapped: put those back, then forget it
 *   open/….landed                    all are in place: only our own temporary files are left to clear
 *   <chat>/<message>.<time>.<id>     done, and undo can take it back
 *
 * What a shell command changed is there already when `record` hears of it (held.ts), so only the entry is written. Undo
 * takes it back by the same rule: a file that holds something else by now stays as it is. What undo itself changes is an
 * entry like any other, under the message "undo", so `redo` is the undo of that.
 */
import { hash, randomBytes } from "node:crypto";
import { constants, existsSync, linkSync, lstatSync, renameSync, rmSync } from "node:fs";
import { access, chmod, chown, link, mkdir, open, readdir, readFile, readlink, rename, rm, rmdir, stat, symlink, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { sideBySide } from "./gate.ts";
import { COUNT_BYTES, countLines, type LineCounts } from "./line-counts.ts";
import { memo, real, realOnes } from "./paths.ts";

const KEEP_DAYS = 14;
const KEEP_BYTES = 500 * 1024 * 1024;
/** Larger files are changed too, but no copy of them is kept. */
const LARGEST = 20 * 1024 * 1024;
/** No change takes this long, so whoever left something behind has ended, even if Windows gave its number away again. */
const DEAD_MS = 10 * 60_000;
const LOCK_WAIT_MS = 15_000;
/** By then a window that lives has written into its lock whose it is. */
const SIGN_MS = 1000;

/** The chat and the message a change is made for. */
export type Owner = { session: string; message: string };
/** What one file shall hold. */
export type Write = {
  path: string;
  /** Null takes the file away. */
  after: Buffer | null;
  /** The digest of what the tool read, or null when it saw no file. When the file holds something else by now, nothing is changed. */
  before?: string | null;
  /** The file this one is moved from. Undo puts both back or neither. */
  from?: string;
  /** The same file under a name that differs only in case. */
  name?: string;
  /** Its rights, when it is not there yet. Without them it gets the usual ones, or those of `from`. */
  mode?: number;
  /** Whose it was, when undo brings it back. Else it stays with whom it belongs to, or to whom `from` does. */
  owner?: Whose;
};
/** What a shell command did to one file. */
/** `linked`: where a link leads that the command put there. `real`: the file's own place, when a link now leads elsewhere. */
export type Kept = { path: string; before: { data: Buffer; mode: number; owner?: Whose } | { link: string; isFolder: boolean } | null; after: Mark | null; made?: string; linked?: string; real?: string };
/** What the chat remembers of a change, so undo can say so when the copies are gone. */
export type Change = { id: string; paths: string[] };
/** Why undo left a file alone. */
export type Why = "changed" | "gone" | "large" | "locked" | "full" | "link";
/** `made`: what undo itself has changed, for `redo`. */
export type Undone = { back: string[]; left: Map<string, Why>; made: Change[] };
/** The message of an entry that undo has made. */
const UNDO = "undo";

type Whose = { uid: number; gid: number };
type Mark = { sha: string; size: number; mode?: number; owner?: Whose };
/** `made` is the topmost folder that had to be made for a new file. `link`: there was a link before, and no file. */
type Op = { path: string; link?: { to: string; isFolder: boolean }; linked?: string; name?: string; from?: string; made?: string; before: Mark | null; after: Mark | null; kept: boolean };
/** `unsure`: these files only changed while a command ran, so the person says whether undo is meant for them too. */
type Entry = { id: string; ops: Op[]; unsure?: true };
type State = "staging" | "swapping" | "landed";

export const digest = (data: Buffer): string => hash("sha256", data, "hex");
/** Whether a link stands on the way to what lies in this folder. A path is kept without any, so one that is there now came later. */
function behindLink(folder: string): boolean {
  for (let dir = folder; dir !== dirname(dir); dir = dirname(dir)) {
    try {
      if (lstatSync(dir).isSymbolicLink()) return true;
    } catch {
      // Nothing there.
    }
  }
  return false;
}
/** On Windows everybody may make a junction, and only an administrator another link. */
const linkKind = (isFolder: boolean) => (!isFolder ? "file" : process.platform === "win32" ? "junction" : "dir");
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const REFUSED = new Set(["EPERM", "EACCES", "EBUSY"]);
const code = (error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code ?? "";
const absent = (error: unknown) => {
  if (code(error) === "ENOENT" || code(error) === "ENOTDIR") return undefined;
  throw error;
};
const info = (path: string) => stat(path, { bigint: true }).catch(absent);
/** The digest of a file, and "" where something else has its name by now. */
const holds = (path: string) => patient(() => readFile(path)).then(digest, (error) => (code(error) === "EISDIR" ? "" : absent(error)));
const same = async (a: string, b: string) => {
  const [one, two] = await Promise.all([info(a), info(b)]);
  return one !== undefined && two !== undefined && one.ino === two.ino && one.dev === two.dev;
};
/** Says what a refusal by the disk means. Everything that gets here has left all files as they were. */
function told(error: unknown): never {
  const { path, dest } = error as NodeJS.ErrnoException & { dest?: string };
  if (code(error) === "ENOSPC") throw new Error("The disk is full, so no file was changed.");
  if (code(error) === "ENOENT" && path && !basename(path).startsWith(".robin-")) throw moved(path);
  if (!REFUSED.has(code(error))) throw error;
  const theirs = [dest, path].find((name) => name && !basename(name).startsWith(".robin-")) ?? dirname(path ?? "");
  throw new Error(`${theirs} is open in another program or protected, so no file was changed.`);
}
const moved = (path: string) => new Error(`${path} was changed by someone else in the meantime, so no file was changed. Read it again.`);

/** Windows refuses for a moment while a virus scanner or another reader has the file open. */
async function patient<T>(run: () => Promise<T>): Promise<T> {
  for (let wait = 10; ; wait *= 2) {
    try {
      return await run();
    } catch (error) {
      if (wait > 1000 || !REFUSED.has(code(error))) throw error;
      await sleep(wait);
    }
  }
}

/** Gives a file its name, and never replaces anything. On a disk without second names there is a moment in which it could. */
function put(from: string, to: string): void {
  try {
    linkSync(from, to);
  } catch (error) {
    unlinked(from, to, error);
  }
}
function unlinked(from: string, to: string, error: unknown): void {
  if (existsSync(to)) throw moved(to);
  if (code(error) === "ENOENT") throw error;
  renameSync(from, to);
}

/** Windows' own flag for a file that nobody else has open. Elsewhere a program can go on writing into a file that was taken away. */
const ALONE = process.platform === "win32" ? 0x10000000 : 0;
/** The digest of an old file that nobody writes to any more. */
const settled = (path: string) =>
  patient(async () => {
    const file = await open(path, constants.O_RDONLY | ALONE);
    try {
      return digest(await file.readFile());
    } finally {
      await file.close();
    }
  }).catch(absent);

/** The name of our temporary file beside the file with this number. */
const beside = ({ id, ops }: Entry, i: number, kind: "new" | "old") => join(dirname(ops[i]!.path), `.robin-${id}-${i}.${kind}`);

/** Writes the new content beside each file. All of it is on the disk, and read back, before the first file is touched. */
async function stage(entry: Entry, writes: Write[]): Promise<void> {
  const news = entry.ops.flatMap(({ path, after }, i) => (writes[i]!.after && after ? [{ path, after, data: writes[i]!.after!, fresh: beside(entry, i, "new") }] : []));
  for (const folder of new Set(news.map(({ path }) => dirname(path)))) await mkdir(folder, { recursive: true }).catch((error) => Promise.reject(["EEXIST", "ENOTDIR"].includes(code(error)) ? new Error(`${folder} is not a folder, so no file was changed.`) : error));
  await sideBySide(news, ({ fresh, data }) => writeFile(fresh, data, { flag: "wx" }));
  // The disk has much of it done by now. File by file, it would have to finish each one while everything waits.
  await sideBySide(news, ({ fresh }) => patient(() => finished(fresh)));
  await sideBySide(news, async ({ path, after, fresh }) => {
    if (after.owner) await handOver(fresh, after.owner);
    if (after.mode !== undefined) await chmod(fresh, after.mode);
    if ((await holds(fresh)) !== after.sha) throw new Error(`${path} could not be written as it should be.`);
  });
}
/** Gives a new file to whom the old one belonged. Whoever may not do that can still leave it to the same group. */
async function handOver(path: string, { uid, gid }: Whose): Promise<void> {
  const now = await stat(path);
  if (now.uid !== uid || now.gid !== gid) await chown(path, uid, gid).catch(() => chown(path, -1, gid)).catch(() => undefined);
}
/** Does not come back before all that was written to a file is on the disk. */
async function finished(path: string): Promise<void> {
  const file = await open(path, "r+");
  try {
    await file.sync();
  } finally {
    await file.close();
  }
}

/**
 * Puts every new file in place, and only then takes old ones away. Nothing is ever replaced: the file is taken aside,
 * whatever it holds by then, the new one gets the free name, and a look at what was taken aside shows whether somebody
 * else had saved in the meantime.
 */
async function swap(entry: Entry): Promise<void> {
  const all = [...entry.ops.entries()];
  let done = 0;
  for (const some of [all.filter(([, op]) => op.after), all.filter(([, op]) => !op.after)]) {
    await sideBySide(some, async ([i, op]) => {
      const [fresh, old, to] = [beside(entry, i, "new"), beside(entry, i, "old"), op.name ?? op.path];
      if (!op.before) return patient(() => link(fresh, to).catch((error) => unlinked(fresh, to, error)));
      if (!op.after) return patient(async () => void (existsSync(old) || (await rename(op.path, old))));
      // The screen gets its turn too.
      if (++done % 50 === 0) await new Promise(setImmediate);
      await patient(async () => {
        // Without a pause between the two, so the file is missing for a tenth of a millisecond at most.
        if (!existsSync(old)) renameSync(op.path, old);
        put(fresh, to);
      });
    });
  }
  await sideBySide(entry.ops, async ({ path, before }, i) => {
    if (before && (await settled(beside(entry, i, "old"))) !== before.sha) throw moved(path);
  });
}

/**
 * Undoes what `swap` got done. Goes by what is on the disk, so it can run again after a crash of its own. False when
 * somebody has saved into one of the files since, which then stays as they left it.
 */
async function putBack(entry: Entry): Promise<boolean> {
  let whole = true;
  for (const [i, op] of entry.ops.entries()) {
    const [fresh, old] = [beside(entry, i, "new"), beside(entry, i, "old")];
    const ours = `${fresh}.gone`;
    const placed = op.after !== null && (!existsSync(fresh) || (await same(fresh, op.path)));
    const touched = placed || existsSync(old) || existsSync(ours);
    if (placed && (await holds(op.path)) === op.after?.sha) await patient(async () => renameSync(op.path, ours));
    const saved = existsSync(ours) && (await settled(ours)) !== op.after?.sha;
    const back = saved ? ours : old;
    await patient(async () => {
      if (existsSync(op.path) || !existsSync(back)) return;
      put(back, op.path);
      rmSync(back, { force: true });
    });
    if (touched && (await holds(op.path)) !== op.before?.sha) whole = false;
  }
  return whole;
}

/** Takes away the folders that were made for files which are gone again, as long as they are empty. */
async function tidy(ops: Op[]): Promise<void> {
  // Once for each folder, and not again for every file in it.
  const folders = new Map(ops.flatMap(({ path, made }) => (made ? [[`${made}\n${dirname(path)}`, [dirname(path), made]] as const] : [])));
  for (const [folder, made] of folders.values()) {
    for (let dir = folder; dir.length >= made.length; dir = dirname(dir)) if (!(await rmdir(dir).then(() => true, () => false))) break;
  }
}
/** The topmost folder that is missing above a path. */
export function missingFolder(path: string): string | undefined {
  let missing: string | undefined;
  for (let dir = dirname(path); !existsSync(dir) && dir !== dirname(dir); dir = dirname(dir)) missing = dir;
  return missing;
}

/** Clears our temporary files, except one that somebody saved into at the last moment and that is the only one with that. */
async function sweep(entry: Entry): Promise<void> {
  await sideBySide(entry.ops, async (op, i) => {
    const [fresh, old] = [beside(entry, i, "new"), beside(entry, i, "old")];
    for (const [path, ours] of [[old, op.before?.sha], [`${fresh}.gone`, op.after?.sha]] as const) {
      const found = await holds(path);
      if (found && (found === ours || found === (await holds(op.path)))) await patient(() => rm(path, { force: true }));
    }
    await patient(() => rm(fresh, { force: true }));
  });
}

/** Writes a new file and does not come back before it is on the disk. */
async function flushed(path: string, parts: Buffer[], mode?: number): Promise<void> {
  const file = await open(path, "wx", mode);
  try {
    for (const part of parts) await file.writeFile(part);
    await file.sync();
  } finally {
    await file.close();
  }
}

/** An entry is one line of JSON and then the kept bytes, one file after the other. Undefined when it is not whole. */
async function readEntry(path: string, id: string): Promise<{ entry: Entry; bytes: (Buffer | undefined)[] } | undefined> {
  try {
    return decodeEntry(await readFile(path), id);
  } catch {
    return undefined;
  }
}

/** Shared by Undo and /diff. Only the original bytes of a complete entry belong to this change. */
export function decodeEntry(data: Buffer, id: string): { entry: Entry; bytes: (Buffer | undefined)[] } | undefined {
  try {
    const line = data.indexOf(10);
    if (line < 0) return undefined;
    const entry = JSON.parse(data.toString("utf8", 0, line)) as Entry;
    if (!Array.isArray(entry.ops) || entry.ops.some((op) => typeof op.path !== "string" ||
      (op.before && (!Number.isSafeInteger(op.before.size) || op.before.size < 0)))) return undefined;
    let at = line + 1;
    const bytes = entry.ops.map((op) => (op.before && op.kept ? data.subarray(at, (at += op.before.size)) : undefined));
    const whole = bytes.every((part, i) => !part || digest(part) === entry.ops[i]!.before!.sha);
    return entry.id === id && at === data.length && whole ? { entry, bytes } : undefined;
  } catch {
    return undefined;
  }
}

const running = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return code(error) === "EPERM";
  }
};
/** Whether nobody works with this file of the journal any more. One of our own is left over, because all we do is done in turn. */
async function abandoned(path: string, pid: number): Promise<boolean> {
  const seen = await info(path);
  return seen !== undefined && (pid === process.pid || !running(pid) || Date.now() - Number(seen.mtimeMs) > DEAD_MS);
}
/** Whose a lock is. "" when it stayed empty, because its window ended, or the power went, before that was on the disk. */
async function signed(lock: string): Promise<string | undefined> {
  for (;;) {
    const [owner, seen] = [await readFile(lock, "utf8").catch(() => undefined), await info(lock).catch(() => undefined)];
    const wait = SIGN_MS - (Date.now() - Number(seen?.mtimeMs ?? 0));
    if (owner !== "" || wait <= 0) return owner;
    await sleep(Math.min(wait, SIGN_MS));
  }
}

export class Journal {
  /** A caller can remember which files a chat made, once the entry is on disk. */
  onWrite?: (session: string, ops: readonly Op[], unsure: boolean) => void;
  private readonly dir: string;
  /** Changes of this window run one after the other, in the order they were asked for. */
  private line: Promise<unknown> = Promise.resolve();
  private time = 0;
  /** Bytes kept since old entries were last cleared. Starts high, so the first change of a window clears them if nothing else did. */
  private grown = KEEP_BYTES;

  constructor(dir: string) {
    this.dir = dir;
  }

  /**
   * Changes files, all or none. `plan` runs once the files in `paths` are locked and says what to write; what it reads
   * there is safe from every other RobinCLI window. `tooLarge` is told of each file no copy can be kept of, before
   * anything is touched. Undefined when nothing had to change.
   */
  change(owner: Owner, paths: string[], plan: () => Promise<Write[]> | Write[], tooLarge: (path: string) => void = () => {}): Promise<Change | undefined> {
    return this.inTurn(async () => {
      const release = await this.lock(paths).catch(told);
      try {
        return await this.make(owner, await plan(), tooLarge).catch(told);
      } finally {
        await release();
      }
    });
  }

  /** Settles what crashed windows left in the middle of a change, and what this one could not finish. */
  recover(): Promise<void> {
    return this.inTurn(async () => {
      await sideBySide(await this.list("locks"), (name) => this.steal(join(this.dir, "locks", name)));
      for (const file of await this.list("open")) {
        const [id = "", pid = "", state = ""] = file.split(".").slice(-3);
        const path = join(this.dir, "open", file);
        if (!(await abandoned(path, Number(pid)))) continue;
        const found = await readEntry(path, id);
        if (found) {
          // Another window may be quicker. What fails here is tried again by the next undo or start.
          const release = await this.lock(found.entry.ops.map((op) => op.path));
          if (existsSync(path)) await this.settle(path, found.entry, state as State).catch(() => undefined);
          await release();
          // Cut off while it was being written, so no file was touched.
        } else if (state === "staging") await rm(path, { force: true });
      }
    });
  }

  /** Notes what a shell command has changed. */
  record(owner: Owner, files: Kept[], unsure: boolean): Promise<Change | undefined> {
    return this.inTurn(async () => {
      // A link is named by itself, not by what it leads to.
      const [realOf, folderOf] = [realOnes(), memo(real)];
      const kept = [...new Map(files.map((file) => [file.real ?? (file.before && "link" in file.before ? join(folderOf(dirname(file.path)), basename(file.path)) : realOf(file.path)), file])).entries()];
      if (!kept.length) return undefined;
      const ops = kept.map(([path, { before, after, made, linked }]): Op => {
        const file = before && "data" in before ? { sha: digest(before.data), size: before.data.length, mode: before.mode, ...(before.owner ? { owner: before.owner } : {}) } : null;
        return { path, before: file, after, kept: true, ...(linked === undefined ? {} : { linked }), ...(before && "link" in before ? { link: { to: before.link, isFolder: before.isFolder } } : {}), ...(made ? { made: folderOf(made) } : {}) };
      });
      const entry: Entry = { id: randomBytes(6).toString("hex"), ops, ...(unsure ? { unsure } : {}) };
      const olds = kept.flatMap(([, { before }]) => (before && "data" in before ? [before.data] : []));
      this.time = Math.max(Date.now(), this.time + 1);
      const name = `${owner.message}.${this.time.toString(36)}.${entry.id}`;
      const fresh = join(this.dir, "open", `${owner.session}.${name}.${process.pid}.staging`);
      await Promise.all([join(this.dir, "open"), join(this.dir, owner.session)].map((dir) => mkdir(dir, { recursive: true })));
      await flushed(fresh, [Buffer.from(`${JSON.stringify(entry)}\n`), ...olds], 0o600);
      await rename(fresh, join(this.dir, owner.session, name));
      this.onWrite?.(owner.session, ops, unsure);
      await this.prune(olds.reduce((sum, old) => sum + old.length, 0)).catch(() => undefined);
      return { id: entry.id, paths: ops.map((op) => op.path) };
    });
  }

  /**
   * Takes back the changes of one message, the last one first. `made` is what the chat remembers of them. `also` is asked
   * once, about files that changed while a command ran and may be the person's own work.
   */
  async undo(owner: Owner, made: Change[], also: (paths: string[]) => Promise<boolean> = async () => false): Promise<Undone> {
    await this.recover();
    const back = new Set<string>();
    const leftAlone = new Map<string, Why>();
    const ours: Change[] = [];
    // Every undo of a chat has the same name, and only the last one is meant.
    const files = (await this.list(owner.session)).filter((file) => file.startsWith(`${owner.message}.`) && (owner.message !== UNDO || made.some(({ id }) => file.endsWith(`.${id}`)))).sort().reverse();
    const known = new Map(files.map((file) => [file.split(".").at(-1)!, file]));
    const ids = [...known.keys(), ...made.map((change) => change.id).filter((id) => !known.has(id))];
    const entries = await Promise.all(ids.map(async (id) => ({ id, found: known.has(id) ? await readEntry(join(this.dir, owner.session, known.get(id)!), id) : undefined })));
    const open = await this.stillThere(entries.flatMap(({ found }) => found?.entry ?? []));
    const all = open.length > 0 && (await also(open));
    for (const { id, found } of entries) {
      if (!found) for (const path of made.find((change) => change.id === id)?.paths ?? []) leftAlone.set(path, "gone");
      else if (all || !found.entry.unsure) await this.eachBack(owner, found.entry, found.bytes, back, leftAlone, ours);
    }
    return { back: [...back].filter((path) => !leftAlone.has(path)), left: leftAlone, made: ours };
  }

  /** Only count a continuous chain of our changes. Don't attribute somebody else's edits to the chat. */
  async counts(owner: Owner, paths: readonly string[]): Promise<Map<string, LineCounts>> {
    const out = new Map<string, LineCounts>();
    if (!paths.length) return out;
    const wanted = new Map(paths.map((path) => [real(path), path]));
    const files = (await this.list(owner.session)).filter((file) => file.startsWith(`${owner.message}.`)).sort();
    const earliest = new Map<string, Buffer | null | undefined>();
    const last = new Map<string, { before: string | null; after: string | null }>();
    let remaining = 12 * 1024 * 1024;
    for (const file of files) {
      const saved = join(this.dir, owner.session, file);
      const size = await stat(saved).then((file) => file.size, () => Infinity);
      if (size > remaining) return out;
      remaining -= size;
      const found = await readEntry(saved, file.split(".").at(-1)!);
      if (!found) return out;
      for (const [i, op] of found.entry.ops.entries()) {
        if (!wanted.has(op.path)) continue;
        const previous = last.get(op.path);
        const before = op.before?.sha ?? null;
        const after = op.after?.sha ?? null;
        // Two overlapping watches can see the very same write. Only an identical pair of ends is a repeat.
        if (op.link || op.linked) earliest.set(op.path, undefined);
        else if (previous && previous.before === before && previous.after === after) continue;
        else if (previous && previous.after !== before) earliest.set(op.path, undefined);
        if (!earliest.has(op.path)) earliest.set(op.path, op.before === null ? null : found.bytes[i]);
        last.set(op.path, { before, after });
      }
    }
    await sideBySide([...earliest.entries()], async ([path, before]) => {
      if (before === undefined || (before && before.length > COUNT_BYTES) || real(path) !== path) return;
      const seen = await stat(path).catch((error) => code(error) === "ENOENT" ? null : undefined);
      if (seen === undefined || (seen && (!seen.isFile() || seen.size > COUNT_BYTES))) return;
      const after = seen ? await readFile(path).catch(() => undefined) : null;
      if (after === undefined || (after ? digest(after) : null) !== last.get(path)?.after) return;
      const counts = countLines(before, after);
      if (!counts) return;
      out.set(path, counts);
      const original = wanted.get(path);
      if (original && original !== path) out.set(original, counts);
    });
    return out;
  }

  /** Brings back what `undo` took away from a message, by the same rule. `made` is what it said that it changed. */
  async redo(owner: Owner, made: Change[]): Promise<Undone> {
    const files = (await this.list(owner.session)).filter((file) => file.startsWith(`${owner.message}.`)).sort();
    const ops = (await sideBySide(files, (file) => readEntry(join(this.dir, owner.session, file), file.split(".").at(-1)!))).flatMap((found) => found?.entry.ops ?? []);
    const leadsTo = async (path: string) => readlink(path).then((to) => resolve(dirname(path), to), () => undefined);
    // Undo put links back without an entry, and what came in their place is written where they stand.
    for (const { path, link } of ops) if (link && (await leadsTo(path)) === resolve(dirname(path), link.to)) await rm(path);
    const done = await this.undo({ ...owner, message: UNDO }, made);
    const back = new Set(done.back);
    for (const { path, linked, before, after } of ops) {
      if (linked !== undefined && !lstatSync(path, { throwIfNoEntry: false })) {
        const isFolder = await stat(resolve(dirname(path), linked)).then((seen) => seen.isDirectory(), () => false);
        await mkdir(dirname(path), { recursive: true });
        const failed = await symlink(linked, path, linkKind(isFolder)).catch((error: unknown) => error);
        failed ? (back.delete(path), done.left.set(path, "link")) : back.add(path);
        // The right to run it, for one.
      } else if (after?.mode !== undefined && before?.mode !== undefined && before.mode !== after.mode && (await holds(path)) === after.sha && ((await stat(path)).mode & 0o777) !== after.mode) {
        await chmod(path, after.mode).then(() => back.add(path), () => undefined);
      }
    }
    return { ...done, back: [...back] };
  }

  /** The files of unsure entries that undo would reach, when it takes back one entry after the other. */
  private async stillThere(entries: Entry[]): Promise<string[]> {
    const paths = new Set<string>();
    if (!entries.some(({ unsure }) => unsure)) return [];
    // A link that the command put there is taken away, whatever lies behind it.
    const all = new Set(entries.flatMap(({ ops }) => ops.filter(({ linked }) => linked === undefined).map(({ path }) => path)));
    // Commands of one answer begin together, and the slower one sees what the other changed. That is no doubt about it.
    const change = ({ path, before, after }: Op) => `${path}\n${before?.sha}\n${after?.sha}`;
    const sure = new Set(entries.filter(({ unsure }) => !unsure).flatMap(({ ops }) => ops.map(change)));
    // What can't be read is no reason to ask, and `eachBack` says why it stays.
    const now = new Map<string, string | null>(await sideBySide([...all], async (path) => [path, (await holds(path).catch(() => "")) ?? null] as const));
    for (const { ops, unsure } of entries) {
      for (const op of ops) {
        if (op.linked !== undefined) continue;
        if (now.get(op.path) !== (op.after?.sha ?? null)) continue;
        now.set(op.path, op.before?.sha ?? null);
        if (unsure && !sure.has(change(op))) paths.add(op.path);
      }
    }
    return [...paths];
  }

  /** One file that can't be changed right now doesn't keep the others from coming back. */
  private async eachBack(owner: Owner, entry: Entry, bytes: (Buffer | undefined)[], back: Set<string>, leftAlone: Map<string, Why>, ours: Change[]): Promise<void> {
    try {
      await this.takeBack(owner, entry, bytes, back, leftAlone, ours);
    } catch (error) {
      const { ops } = entry;
      if (ops.length > 1 && !ops.some((op) => op.from)) {
        // By halves, so that one file among a thousand costs a few more turns and not a thousand.
        const half = Math.ceil(ops.length / 2);
        for (const [from, to] of [[0, half], [half, ops.length]] as const) await this.eachBack(owner, { ...entry, ops: ops.slice(from, to) }, bytes.slice(from, to), back, leftAlone, ours);
        return;
      }
      const { message } = error as Error;
      const why: Why = /changed by someone else|is not a (file|folder)/.test(message) ? "changed" : /disk is full|ENOSPC/.test(message) ? "full" : "locked";
      for (const { path } of ops) back.delete(path), leftAlone.set(path, why);
    }
  }

  private async takeBack(owner: Owner, { ops }: Entry, bytes: (Buffer | undefined)[], back: Set<string>, leftAlone: Map<string, Why>, ours: Change[]): Promise<void> {
    // A link which the command put there goes first, as long as it still leads where it did.
    for (const { path, linked } of ops) if (linked !== undefined && (await readlink(path).catch(() => undefined)) === linked) await rm(path);
    const mine = await this.change({ ...owner, message: UNDO }, ops.map((op) => op.path), async () => {
      // A folder, where somebody's other link stands now, holds nothing to compare.
      const now = await sideBySide(ops, (op) => (op.linked === undefined ? holds(op.path) : holds(op.path).catch(() => "")));
      const olds = await Promise.all(
        ops.map((op, i) => {
          if (!op.before || bytes[i]) return bytes[i];
          // Too large to keep, but a move leaves the same bytes in the new place.
          const at = ops.findIndex((other, j) => other.after?.sha === op.before!.sha && now[j] === op.before!.sha);
          return at < 0 ? undefined : readFile(ops[at]!.path);
        }),
      );
      const isBehind = memo(behindLink);
      const why = ops.map((op, i): Why | "same" | undefined => (isBehind(dirname(op.path)) ? "changed" : now[i] === op.after?.sha ? (op.before && !olds[i] ? "large" : undefined) : now[i] === op.before?.sha ? "same" : "changed"));
      const [places, goals] = [new Map(ops.map(({ path }, i) => [path, i])), new Map(ops.flatMap(({ from }, i) => (from ? [[from, i] as const] : [])))];
      const partner = (op: Op) => (op.from ? places.get(op.from) : goals.get(op.path)) ?? -1;
      return ops.flatMap((op, i): Write[] => {
        const reason = why[i] ?? why[partner(op)];
        if (reason && reason !== "same") leftAlone.set(op.path, reason);
        // A later entry was only passed over because this one is back already.
        else if (why[i] === "same" && leftAlone.get(op.path) === "changed") leftAlone.delete(op.path);
        if (why[i] || (reason && reason !== "same")) return [];
        back.add(op.path);
        return [{ path: op.path, after: olds[i] ?? null, before: op.after?.sha ?? null, ...(op.before?.mode === undefined ? {} : { mode: op.before.mode }), ...(op.before?.owner ? { owner: op.before.owner } : {}), ...(op.name ? { name: op.path } : {}) }];
      });
    });
    if (mine) ours.push(mine);
    // The rights too, such as the one to run it.
    for (const { path, before, after } of ops) if (back.has(path) && before?.mode !== undefined && after?.mode !== undefined && before.mode !== after.mode) await chmod(path, before.mode).catch(() => undefined);
    for (const { path, link } of ops) {
      if (!link || !back.has(path)) continue;
      const failed = await symlink(link.to, path, linkKind(link.isFolder)).catch((error: unknown) => error);
      if (failed) back.delete(path), leftAlone.set(path, code(failed) === "EEXIST" ? "changed" : "link");
    }
    await tidy(ops);
  }

  private async make(owner: Owner, writes: Write[], tooLarge: (path: string) => void): Promise<Change | undefined> {
    const entry: Entry = { id: randomBytes(6).toString("hex"), ops: [] };
    const olds: Buffer[] = [];
    const wanted: Write[] = [];
    const realOf = realOnes();
    const missingOf = memo((folder: string) => missingFolder(join(folder, "x")));
    // Side by side, because with a virus scanner each look is a wait. Of a file that nobody keeps only the digest stays in memory.
    const looks = await sideBySide(writes, async (write) => {
      const path = realOf(write.path);
      const seen = await stat(path).catch(absent);
      if (seen && !seen.isFile()) throw new Error(`${path} is not a file.`);
      // Undo takes back what is still as the message left it, and that may be a file it made read-only.
      if (seen) await access(path, constants.W_OK).catch(() => (owner.message === UNDO ? chmod(path, seen.mode | 0o200) : Promise.reject(new Error(`${path} is read-only, so no file was changed.`))));
      const old = seen && (await readFile(path));
      const like = seen ?? (write.from ? await stat(real(write.from)).catch(absent) : undefined);
      const before = old ? { sha: digest(old), size: old.length, mode: seen.mode & 0o777, owner: { uid: seen.uid, gid: seen.gid } } : null;
      return { write, path, before, like, copy: old && old.length <= LARGEST ? old : undefined };
    });
    for (const { write, path, before, like, copy } of looks) {
      const mode = like ? like.mode & 0o777 : write.mode;
      const whose = write.owner ?? (like && { uid: like.uid, gid: like.gid });
      const after = write.after ? { sha: digest(write.after), size: write.after.length, ...(mode === undefined ? {} : { mode }), ...(whose ? { owner: whose } : {}) } : null;
      if (write.before !== undefined && write.before !== (before?.sha ?? null)) throw moved(path);
      if (before?.sha === after?.sha && !write.name) continue;
      const kept = !before || copy !== undefined;
      const made = before ? undefined : missingOf(dirname(path));
      if (copy) olds.push(copy);
      wanted.push(write);
      entry.ops.push({ path, before, after, kept, ...(write.from ? { from: real(write.from) } : {}), ...(write.name ? { name: join(dirname(path), basename(write.name)) } : {}), ...(made ? { made } : {}) });
    }
    if (!entry.ops.length) return undefined;
    for (const op of entry.ops) if (!op.kept && !entry.ops.some((other) => other.after?.sha === op.before?.sha)) tooLarge(op.path);

    this.time = Math.max(Date.now(), this.time + 1);
    const at = (state: State) => join(this.dir, "open", `${owner.session}.${owner.message}.${this.time.toString(36)}.${entry.id}.${process.pid}.${state}`);
    let state: State = "staging";
    const go = async (next: State) => {
      await rename(at(state), at(next));
      state = next;
    };
    await mkdir(join(this.dir, "open"), { recursive: true });
    try {
      await flushed(at(state), [Buffer.from(`${JSON.stringify(entry)}\n`), ...olds], 0o600);
      await stage(entry, wanted);
      await go("swapping");
      await swap(entry);
      await go("landed");
    } catch (error) {
      await this.settle(at(state), entry, state).catch((second: Error) => {
        throw new Error(`${(error as Error).message} The files could not be put back yet either: ${second.message} The next start tries again.`);
      });
      throw error;
    }
    // Everything is in place. What can't be cleared right now is cleared by the next undo or start.
    await this.settle(at(state), entry, state).catch(() => undefined);
    this.onWrite?.(owner.session, entry.ops, owner.message === UNDO);
    await this.prune(olds.reduce((sum, old) => sum + old.length, 0)).catch(() => undefined);
    return { id: entry.id, paths: entry.ops.map((op) => op.path) };
  }

  /** Brings an entry to its end, from any state, after a success as after a failure or a crash. */
  private async settle(path: string, entry: Entry, state: State): Promise<void> {
    // An old version that could not go back, because somebody has saved there since, stays in the journal.
    const keep = state === "landed" || (state === "swapping" && !(await putBack(entry)));
    await sweep(entry);
    if (!keep) {
      await tidy(entry.ops);
      return rm(path, { force: true });
    }
    const [session, message, time] = basename(path).split(".");
    await mkdir(join(this.dir, session!), { recursive: true });
    await rename(path, join(this.dir, session!, `${message}.${time}.${entry.id}`));
  }

  /** Takes the lock of each file once, whatever names it was given, in one order for every window. */
  private async lock(paths: string[]): Promise<() => Promise<void>> {
    const dir = join(this.dir, "locks");
    const mine = `${process.pid} ${randomBytes(6).toString("hex")}`;
    const held: string[] = [];
    const release = async () => void (await sideBySide(held.splice(0), (lock) => patient(() => rm(lock, { force: true })).catch(() => undefined)));
    await mkdir(dir, { recursive: true });
    const realOf = realOnes();
    const wanted = new Map(paths.map((path) => [digest(Buffer.from(realOf(path).toLowerCase())).slice(0, 32), path]));
    // Nearly always all of them are free. Where one isn't, they are taken in order, so that no two windows wait for each other.
    try {
      await sideBySide([...wanted.keys()], async (name) => {
        await writeFile(join(dir, name), mine, { flag: "wx" });
        held.push(join(dir, name));
      });
      return release;
    } catch {
      await release();
    }
    try {
      for (const [name, path] of [...wanted].sort(([a], [b]) => (a < b ? -1 : 1))) {
        const lock = join(dir, name);
        for (const end = Date.now() + LOCK_WAIT_MS; ; await sleep(15)) {
          try {
            await writeFile(lock, mine, { flag: "wx" });
            break;
          } catch (error) {
            // A name that is just being deleted answers EPERM on Windows.
            if (code(error) !== "EEXIST" && !REFUSED.has(code(error))) throw error;
          }
          if (Date.now() > end) throw new Error(`${path} is being changed by another RobinCLI window, so no file was changed. Try again.`);
          await this.steal(lock);
        }
        held.push(lock);
      }
    } catch (error) {
      await release();
      throw error;
    }
    return release;
  }

  /** Removes the lock of a window that has ended. If somebody else was quicker and holds it by now, they keep it. */
  private async steal(lock: string): Promise<void> {
    const owner = await signed(lock);
    if (owner === undefined || (owner && !(await abandoned(lock, Number.parseInt(owner))))) return;
    const taken = `${lock}.${randomBytes(4).toString("hex")}`;
    try {
      await rename(lock, taken);
      if ((await readFile(taken, "utf8")) !== owner) await link(taken, lock);
    } catch {
      // Gone already.
    }
    await rm(taken, { force: true });
  }

  /** Clears old entries at a start. A window that has changed something has done that. */
  clearOld(): Promise<void> {
    return this.inTurn(() => this.prune(0));
  }

  /** Clears old entries, and the oldest ones when all together take too much room. */
  private async prune(added: number): Promise<void> {
    this.grown += added;
    if (this.grown < KEEP_BYTES / 10) return;
    this.grown = 0;
    const files: { path: string; size: number; time: number }[] = [];
    for (const folder of await this.list(".")) {
      if (folder === "open" || folder === "locks") continue;
      for (const name of await this.list(folder)) {
        const path = join(this.dir, folder, name);
        const seen = await stat(path).catch(absent);
        if (seen) files.push({ path, size: seen.size, time: seen.mtimeMs });
      }
    }
    let total = 0;
    for (const file of files.sort((a, b) => b.time - a.time)) {
      total += file.size;
      if (total <= KEEP_BYTES && Date.now() - file.time < KEEP_DAYS * 86_400_000) continue;
      await rm(file.path, { force: true });
      // Only goes when it was the last one.
      await rmdir(dirname(file.path)).catch(() => undefined);
    }
  }

  private async list(folder: string): Promise<string[]> {
    return (await readdir(join(this.dir, folder)).catch(absent)) ?? [];
  }

  private inTurn<T>(run: () => Promise<T>): Promise<T> {
    const next = this.line.then(run, run);
    this.line = next.catch(() => undefined);
    return next;
  }
}
