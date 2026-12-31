/**
 * New versions for the folder install that scripts/pack-win.mjs lays out:
 *
 *   robin.exe            the starter (starter/robin.rs), and once more as robincode.exe. It stays the same from
 *                        version to version.
 *   current, previous    the version that runs, and the one to go back to
 *   next                 downloaded and checked. The starter switches to it at the next start
 *   part-*               a download that has not finished, for the next chat to go on with
 *   versions/<version>/  one whole program each, with its own Node
 *
 * A running window never changes under its person. It downloads beside itself, asks the new program to answer for
 * itself, and the next start switches, so that no start waits for any of it. Whatever goes
 * wrong on the way, the version that runs stays. An update only ever goes to a higher number.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, createReadStream, existsSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { appendFile, mkdir, open, readdir, readFile, rename, rm, stat, statfs, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { latestRelease, type Release, target } from "../../cli/src/install.ts";
import type { Io } from "../../cli/src/io.ts";
import { CliError, EXIT } from "../../cli/src/output.ts";
import { VERSION } from "./version.ts";

declare const __ROBINCODE_UPDATE_BASE__: string | null | undefined;

/** Where new versions come from, written in when the program is packed. Null until there is such a place. */
const BASE: string | null = typeof __ROBINCODE_UPDATE_BASE__ === "string" ? __ROBINCODE_UPDATE_BASE__ : null;
// .zip for Windows. The others get .tar.gz, which their own tar reads and a zip it does not.
const FILE_SHAPE = /^robincode-[a-z0-9-]{1,40}\.(zip|tar\.gz)$/;

// A download cut short: its version, the start of its checksum, and the process that writes it.
const PART = /^part-(.+)-([0-9a-f]{16})-(\d+)$/;
/** How long a new version gets to load before it counts as one that does not start. The starters give it the same. */
export const CHECK_MS = 10_000;
// One that only took too long may have been read by a virus scanner for the first time, so it is asked again, this often in
// all and this far apart. `slow` in its folder has a line for each time. The starters count the same way.
const SLOW_TRIES = 3;
const SLOW_APART_MS = 4 * 60 * 60_000;

/** `isNews`: this call is the one that found it out. */
type Result = { kind: "current" } | { kind: "ready" | "slow"; version: string } | { kind: "bad"; version: string; isNews?: boolean } | { kind: "failed"; why: string };
/** `failed`: it crashed or said something else. `slow`: no answer in CHECK_MS. */
type Answer = "passed" | "failed" | "slow";
/** How a new version answers for itself. `behind` a chat it must not keep that chat's process open. */
type Check = (folder: string, version: string, behind: boolean) => Promise<Answer>;

const NUMBERS = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.]+))?$/;
/** Whether version `a` comes after `b`. A finished version comes after its own test versions. */
export function isNewer(a: string, b: string): boolean {
  const [one, two] = [NUMBERS.exec(a), NUMBERS.exec(b)];
  if (!one || !two) return false;
  for (const at of [1, 2, 3]) if (Number(one[at]) !== Number(two[at])) return Number(one[at]) > Number(two[at]);
  if (one[4] === undefined || two[4] === undefined) return one[4] === undefined && two[4] !== undefined;
  return one[4].localeCompare(two[4], "en", { numeric: true }) > 0;
}

/** The `robin update` command. The starter says where it is installed; a checkout has no starter. */
export async function update(io: Io, base = BASE, install = io.env.ROBINCODE_INSTALL, check: Check = selfcheck): Promise<string> {
  if (!base) return `This is RobinCLI ${VERSION}. There is no newer version to get yet.`;
  // On Linux npm 12 runs no install script unless it is allowed, and without ours `robin` no longer starts.
  if (!install) return `This copy can't update itself. If npm installed it: npm install -g ${io.platform === "linux" ? "--allow-scripts=heyrobin " : ""}heyrobin@latest`;
  const result = await stage(io, base, install, check);
  // Thrown, so that `robin update` does not end as if it had worked.
  if (result.kind === "failed") throw new CliError(result.why, EXIT.failed);
  if (result.kind === "bad") throw new CliError(`RobinCLI ${result.version} did not start on this computer, so ${VERSION} stays.`, EXIT.failed);
  if (result.kind === "slow") return `RobinCLI ${result.version} took too long to start on this computer. It is tried again in a few hours.`;
  return result.kind === "current" ? `RobinCLI ${VERSION} is the newest version.` : `RobinCLI ${result.version} is here. It runs from the next start.`;
}

/** Once the prompt is there: tells the starter that this version works, then looks for a newer one in the background. */
export function keepUpToDate(io: Io, base = BASE, install = io.env.ROBINCODE_INSTALL, check: Check = selfcheck): void {
  if (!install) return;
  void (async () => {
    await writeFile(join(install, "versions", VERSION, "ok"), "");
    // Before the download: a window that closes during it has cleared up all the same.
    await prune(install);
    if (!base) return;
    const result = await stage(io, base, install, check, true);
    // One line, once, when the chat is over.
    const sayAtTheEnd = (line: string) => process.once("exit", () => void io.stderr.write(`${line}\n`));
    if (result.kind === "bad" && result.isNews) sayAtTheEnd(`RobinCLI ${result.version} did not start on this computer, so ${VERSION} stays.`);
    if (result.kind !== "ready") return;
    // The first window to get here says it.
    const isFirst = await writeFile(join(install, "versions", result.version, "told"), "", { flag: "wx" }).then(() => true, () => false);
    if (isFirst) sayAtTheEnd(`RobinCLI ${result.version} is ready. It starts next time.`);
  })().catch(() => undefined);
}

/**
 * Says that this version has started here, so the starter does not take it for broken. Not only the prompt counts:
 * whoever leaves at the sign-in, gets a sentence of ours, or pipes something in has a program that works.
 */
export function started(install = process.env.ROBINCODE_INSTALL): void {
  if (!install) return;
  try {
    writeFileSync(join(install, "versions", VERSION, "ok"), "");
  } catch {
    // A folder that can't be written to: no version is ever switched there either.
  }
}

/**
 * Says for as long as this process lives that it needs its version's folder, so that no other window clears it away.
 * From the start and not from the prompt: a window can stand at its first question for days.
 */
export function holdOwnVersion(install = process.env.ROBINCODE_INSTALL): void {
  if (!install) return;
  const mark = join(install, "versions", VERSION, `run.${process.pid}`);
  try {
    writeFileSync(mark, "");
  } catch {
    return; // A folder that can't be written to is not cleared away either.
  }
  process.once("exit", () => rmSync(mark, { force: true }));
}
holdOwnVersion();

/** Downloads a newer version next to this one and leaves its name for the starter. Nothing changes unless it is whole and loads. */
export async function stage(io: Io, base: string, install: string, check: Check = selfcheck, behind = false): Promise<Result> {
  try {
    const name = target(io.platform, process.arch);
    // Everything comes from that address itself: a redirect, to another host or anywhere, is not followed.
    const own: Io = { ...io, fetch: (url, init) => io.fetch(url, { ...init, redirect: "error" }) };
    const release = name && (await latestRelease(own, base, name, FILE_SHAPE));
    if (!release) return { kind: "failed", why: "The newest version could not be looked up. Try again later." };
    const { version } = release;
    const folder = join(install, "versions", version);
    // The starter tried it and it did not start here.
    if (existsSync(join(folder, "bad"))) return { kind: "bad", version };
    /** What makes this download needless: a version as new that runs, or one as new that waits. */
    const settled = async (): Promise<Result | null> => {
      const current = await read(join(install, "current"));
      if (!isNewer(version, VERSION) || (current !== "" && !isNewer(version, current))) return { kind: "current" };
      const waiting = await read(join(install, "next"));
      if (waiting === version) return { kind: "ready", version };
      return isNewer(waiting, version) ? { kind: "ready", version: waiting } : null;
    };
    const done = await settled();
    if (done) return done;
    const slow = join(folder, "slow");
    const askedAt = (await stat(slow).catch(() => null))?.mtimeMs;
    if (askedAt !== undefined && Date.now() - askedAt < SLOW_APART_MS) return { kind: "slow", version };
    if (!existsSync(folder)) {
      // The archive and, beside it, the program out of it, which is under three times as big. Without that room every
      // chat would fetch it all again and throw it away.
      const disk = await statfs(install);
      if (disk.bavail * disk.bsize < release.size * 4) return { kind: "failed", why: FULL };
      // `robin update` would stand silent for minutes. Behind a chat nothing is said here.
      if (!behind) io.stderr.write(`Downloading RobinCLI ${version} (${Math.round(release.size / 1e6)} MB)...\n`);
      const work = join(install, `.download-${process.pid}`);
      try {
        const whole = await download(own, base, release, install);
        if (!whole) return { kind: "failed", why: NOT_WHOLE };
        await mkdir(work, { recursive: true });
        await rename(whole, join(work, release.file));
        await mkdir(join(work, "unpacked"));
        await unpack(work, release.file, "unpacked");
        await mkdir(join(install, "versions"), { recursive: true });
        await moveIn(join(work, "unpacked/robincode"), folder);
      } finally {
        await rm(work, { recursive: true, force: true }).catch(() => undefined);
      }
    }
    if (!existsSync(join(folder, "checked"))) {
      const answer = await check(folder, version, behind);
      if (answer === "slow") {
        await appendFile(slow, "slow\n");
        if ((await read(slow)).split("\n").length < SLOW_TRIES) return { kind: "slow", version };
      }
      if (answer !== "passed") {
        await writeFile(join(folder, "bad"), "did not start here");
        return { kind: "bad", version, isNews: true };
      }
      await writeFile(join(folder, "checked"), "");
    }
    // Again: the download took minutes, and another window may be further by now.
    const overtaken = await settled();
    if (overtaken) return overtaken;
    const fresh = join(install, `next.${process.pid}`);
    await writeFile(fresh, version);
    await rename(fresh, join(install, "next")).catch(async (error: unknown) => {
      await rm(fresh, { force: true });
      if ((await read(join(install, "next"))) !== version) throw error;
    });
    return { kind: "ready", version };
  } catch (error) {
    return { kind: "failed", why: whyNot(error, install) };
  }
}

const FULL = "The disk is full, so nothing was changed.";
/** A virus scanner may hold what was just unpacked for some seconds, so it is asked again for about ten. */
async function moveIn(from: string, to: string): Promise<void> {
  for (let tries = 0; ; tries++) {
    try {
      return await rename(from, to);
    } catch (error) {
      // Another window was quicker.
      if (existsSync(to)) return;
      if (tries >= 40 || !["EPERM", "EACCES", "EBUSY"].includes((error as NodeJS.ErrnoException).code!)) throw error;
      await wait(250);
    }
  }
}

const NOT_WHOLE = "The download was not complete, so nothing was changed. Try again.";
function whyNot(error: unknown, install: string): string {
  const { code, message } = error as NodeJS.ErrnoException;
  if (code === "ENOSPC") return FULL;
  if (code === "EACCES" || code === "EPERM" || code === "EROFS") return `RobinCLI can't write to ${install}, so nothing was changed.`;
  if (message?.startsWith("tar ended")) return "The update could not be unpacked, so nothing was changed. Is the disk full?";
  return NOT_WHOLE;
}

/**
 * The archive, whole and checked, or null. What arrived of one cut short stays, and the next try asks the server for the
 * rest. A server that does not know how to send a rest sends everything, and that is taken from the beginning.
 */
async function download(io: Io, base: string, { version, file, sha256, size }: Release, install: string): Promise<string | null> {
  const mine = join(install, `part-${version}-${sha256.slice(0, 16)}-${process.pid}`);
  for (const name of await readdir(install)) {
    const [, , start, pid] = PART.exec(name) ?? [];
    // Another window is writing that one.
    if (!pid || (Number(pid) !== process.pid && isAlive(Number(pid)))) continue;
    const old = join(install, name);
    // A piece of this very file is taken over, by one window only. Any other is of no use any more.
    if (start === sha256.slice(0, 16)) await rename(old, mine).catch(() => undefined);
    else await rm(old, { force: true });
  }
  let have = (await stat(mine).catch(() => null))?.size ?? 0;
  if (have < size) {
    const headers = { "user-agent": "robincode", ...(have ? { range: `bytes=${have}-` } : {}) };
    const response = await io.fetch(`${base}/${version}/${file}`, { headers, signal: AbortSignal.timeout(15 * 60_000) });
    const isRest = response.status === 206 && response.headers.get("content-range")?.startsWith(`bytes ${have}-`) === true;
    if (!response.ok || (response.status === 206 && !isRest)) {
      // The server has something else than the piece was part of.
      if (response.status === 206 || response.status === 416) await rm(mine, { force: true });
      return null;
    }
    if (!isRest) have = 0;
    const out = await open(mine, isRest ? "a" : "w");
    try {
      for await (const chunk of response.body!) {
        await out.writeFile(chunk);
        if ((have += chunk.length) > size) break;
      }
    } catch (error) {
      // The disk's fault and not the network's: the piece would only fill it.
      if ((error as NodeJS.ErrnoException).code === "ENOSPC") await rm(mine, { force: true });
      throw error;
    } finally {
      await out.close();
    }
  }
  if (have < size) return null;
  const sum = createHash("sha256");
  for await (const chunk of createReadStream(mine)) sum.update(chunk as Buffer);
  if (have === size && sum.digest("hex") === sha256) return mine;
  await rm(mine, { force: true });
  return null;
}

/**
 * Whether the program in `folder` loads and says it is `version`, and does so within CHECK_MS. On the way it leaves its compiled code
 * beside itself (scripts/cli.js), so the first chat in it does not have to. Its whole process tree is ended if it takes
 * longer, or if this process ends first; nothing is decided then.
 */
export function selfcheck(folder: string, version: string, behind = false, ms = CHECK_MS): Promise<Answer> {
  const windows = process.platform === "win32";
  // To a file: a process the program left behind could hold a pipe open for ever.
  const answer = join(folder, `answer.${process.pid}`);
  const to = openSync(answer, "w");
  // It is not a window, so it leaves no mark of one.
  const { ROBINCODE_INSTALL: _, ...env } = process.env;
  const child = spawn(join(folder, windows ? "node.exe" : "node"), ["--max-semi-space-size=4", join(folder, "cli.js"), "--selfcheck"], { env, stdio: ["ignore", to, "ignore"], detached: !windows, windowsHide: true });
  closeSync(to);
  /** `then`: called when all of it is gone, and the screen goes on meanwhile. Without it, as this process ends, it waits. */
  const end = (then?: () => void) => {
    if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return void then?.();
    if (windows) {
      const taskkill = join(process.env.SystemRoot ?? "C:/Windows", "System32/taskkill.exe");
      const all = ["/T", "/F", "/PID", String(child.pid)];
      if (!then) return void spawnSync(taskkill, all, { stdio: "ignore", windowsHide: true });
      return void spawn(taskkill, all, { stdio: "ignore", windowsHide: true }).once("error", then).once("close", then);
    }
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      // Already gone.
    }
    then?.();
  };
  const onExit = () => end();
  process.once("exit", onExit);
  return new Promise((resolve) => {
    const done = (passed: boolean, isSlow = false) => {
      clearTimeout(timer);
      process.removeListener("exit", onExit);
      let said = "";
      try {
        said = readFileSync(answer, "utf8").trim();
        rmSync(answer, { force: true });
      } catch {
        // No answer is a wrong answer.
      }
      resolve(isSlow ? "slow" : passed && said === version ? "passed" : "failed");
    };
    let isLate = false;
    const timer = setTimeout(() => ((isLate = true), end(() => done(false, true))), ms);
    child.once("error", () => done(false));
    // One that is ended for being late is slow, not broken.
    child.once("exit", (code) => isLate || done(code === 0));
    if (behind) {
      child.unref();
      timer.unref();
    }
  });
}

/** Windows' own tar reads zip files, but fails on a folder with letters outside its code page. So it gets short names. */
function unpack(cwd: string, archive: string, into: string): Promise<void> {
  const tar = process.platform === "win32" ? join(process.env.SystemRoot ?? "C:/Windows", "System32/tar.exe") : "tar";
  return new Promise((resolve, reject) => {
    const child = spawn(tar, ["-xf", archive, "-C", into], { cwd, stdio: "ignore", windowsHide: true });
    child.once("error", reject);
    child.once("close", (code) => (code === 0 ? resolve() : reject(new Error(`tar ended with ${code}`))));
  });
}

const read = async (path: string) => (await readFile(path, "utf8").catch(() => "")).trim();

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Clears away what nothing needs: versions older than the one that runs next, except the one to go back to and any that a
 * window still runs, and what a download left that never finished. Of a version that failed, only its name stays, so
 * it isn't downloaded again. A newer one that nothing points at yet is another window's download, and stays.
 */
export async function prune(install: string): Promise<void> {
  for (const name of await readdir(install).catch(() => [])) {
    const pid = /^(?:\.download-|next\.|(?:current|previous)\.tmp)(\d+)$/.exec(name)?.[1];
    if (pid && !isAlive(Number(pid))) await rm(join(install, name), { recursive: true, force: true }).catch(() => undefined);
  }
  const versions = join(install, "versions");
  const current = (await read(join(install, "current"))) || VERSION;
  // A piece of a download stays for the next chat, unless that version is no longer ahead.
  for (const name of await readdir(install).catch(() => [])) {
    const [, version, , pid] = PART.exec(name) ?? [];
    if (version && !isNewer(version, current) && !isAlive(Number(pid))) await rm(join(install, name), { force: true }).catch(() => undefined);
  }
  const kept = new Set([VERSION, current, ...(await Promise.all(["previous", "next"].map((name) => read(join(install, name)))))]);
  for (const name of await readdir(versions).catch(() => [])) {
    const folder = join(versions, name);
    const files = await readdir(folder).catch((): string[] => []);
    const marks = files.filter((file) => file.startsWith("run."));
    const closed = marks.filter((file) => !isAlive(Number(file.slice("run.".length))));
    await Promise.all(closed.map((file) => rm(join(folder, file), { force: true }).catch(() => undefined)));
    if (closed.length < marks.length) continue;
    if (files.includes("bad")) {
      if (name !== current) await Promise.all(files.filter((file) => file !== "bad" && !file.startsWith("run.")).map((file) => rm(join(folder, file), { recursive: true, force: true }).catch(() => undefined)));
    } else if (!kept.has(name) && !isNewer(name, current)) {
      // Renamed first: a removal that stops half way then leaves no half version under a version's name.
      const gone = name.includes(".gone") ? folder : `${folder}.gone`;
      await rename(folder, gone).then(() => rm(gone, { recursive: true, force: true })).catch(() => undefined);
    }
  }
}
