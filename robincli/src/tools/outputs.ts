/**
 * The files that hold what commands printed, for the model to look up while RobinCLI runs: a log for each job
 * (pi-background), and the whole of an output too long to show (Pi). Keys stand in them as they were printed, so they go
 * when the program ends. A note of their names lets the next start clear up after a crash.
 */
import { appendFileSync, chmodSync, createWriteStream, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rm, rmdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";

/** Names only Pi makes. A note could be written by somebody else, and then it can't have another file removed. */
const LONG = /^pi-[a-z]+-[0-9a-f]{16}\.(log|txt)$/;
const NOTE = /^outputs-(\d+)$/;
/** A picture that was pasted into a chat. Pi writes it beside the other temporary files and never takes it away. */
const PASTED = /^pi-clipboard-[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\.\w+$/;
/** A chat that is opened again may still want its picture. It stays as long as /undo keeps its copies (journal.ts). */
const PICTURE_DAYS = 14;

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};
function namesIn(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/** On Linux and a Mac every account has the same temporary folder, so ours carries the account's number. */
const ACCOUNT = process.getuid?.();
const NAME = ACCOUNT === undefined ? "pi-bg" : `pi-bg-${ACCOUNT}`;
const SPARE = new RegExp(`^${NAME}-\\w{6}$`);
/** A job that never stops printing would fill the disk, and what the disk can't take in time stays in memory. */
const MOST = 200 * 1024 * 1024;
const ENOUGH = "\n[This log ends here, because the job has printed too much. The job goes on.]\n";
/** Stands in the place of a log's path. */
export const NOT_KEPT = "not kept, because the temporary folder can't be written to";

/** Whether a folder is there and this account's own, and no link that somebody laid. */
function isOwn(path: string): boolean {
  try {
    const seen = lstatSync(path);
    return seen.isDirectory() && (ACCOUNT === undefined || seen.uid === ACCOUNT);
  } catch {
    return false;
  }
}
/** A folder that nobody else can read. When something else has its name, it is left alone, and this run gets a fresh one. */
function ownFolder(temp: string): string {
  const path = join(temp, NAME);
  try {
    mkdirSync(path, { recursive: true, mode: 0o700 });
    if (isOwn(path)) {
      // It can be there from before, and then it keeps the rights it had.
      chmodSync(path, 0o700);
      return path;
    }
  } catch {
    // It is a file.
  }
  return mkdtempSync(`${path}-`);
}

/** As much of a stream as a job needs. */
type Out = { write(data: string | Uint8Array): unknown; end(done: () => void): unknown };

export class Outputs {
  private readonly temp = tmpdir();
  private readonly known = new Set<string>();
  private folder: string | undefined;
  private hasBegun = false;
  private readonly most: number;

  constructor(most = MOST) {
    this.most = most;
  }

  /** Before the first command. A start without one writes nothing. */
  begin(): void {
    if (!this.hasBegun) process.once("exit", () => this.clear(process.pid));
    this.hasBegun = true;
    if (this.folder && isOwn(this.folder)) return;
    // Whoever has that name now, nothing of ours goes there.
    this.folder = undefined;
    try {
      this.folder = ownFolder(this.temp);
      this.note("");
    } catch {
      // Then nothing is left to say after a crash. A command is not stopped over it.
    }
  }

  /** The file with the whole of an output, as Pi names it. Pi makes it for this account alone. */
  add(path: unknown): void {
    if (typeof path !== "string" || this.known.has(path)) return;
    const name = basename(path);
    if (!LONG.test(name) || relative(this.temp, dirname(path)) !== "") return;
    this.begin();
    this.known.add(path);
    try {
      this.note(`${name}\n`);
    } catch {
      // It is still known here.
    }
  }

  /**
   * The log of a job, for pi-background (scripts/build.mjs). When it can't be written the job goes on without, and
   * `lost` hears it when that comes later, such as on a full disk.
   */
  openLog = (name: string, lost: (said: string) => void): { log: string; out: Out } => {
    this.begin();
    try {
      const log = join(this.folder!, name);
      const file = createWriteStream(log, { fd: openSync(log, "w", 0o600) });
      file.on("error", () => {
        lost(NOT_KEPT);
        // A part would pass for the whole. What can't go now goes when the program ends.
        rm(log, { force: true }, () => undefined);
      });
      // What went wrong is told before it is closed, and only then may somebody read it.
      const closed = new Promise<void>((done) => file.once("close", done));
      let room = this.most;
      const write = (data: string | Uint8Array) => {
        if (room <= 0) return;
        file.write(data);
        if ((room -= data.length) <= 0) file.write(ENOUGH);
      };
      return { log, out: { write, end: (done) => (file.end(), void closed.then(done)) } };
    } catch {
      return { log: NOT_KEPT, out: { write: () => true, end: (done) => void setImmediate(done) } };
    }
  };

  /** What programs left that did not get to their end. */
  clearOld(): void {
    for (const name of namesIn(this.temp)) {
      if (!PASTED.test(name)) continue;
      const path = join(this.temp, name);
      try {
        const seen = lstatSync(path);
        if (seen.isFile() && (ACCOUNT === undefined || seen.uid === ACCOUNT) && Date.now() - seen.mtimeMs > PICTURE_DAYS * 86_400_000) rmSync(path);
      } catch {
        // Gone, or open somewhere. The next start tries again.
      }
    }
    for (const place of this.notes()) {
      for (const name of namesIn(place)) {
        const pid = Number(NOTE.exec(name)?.[1]);
        if (pid && !isAlive(pid)) this.clear(pid);
      }
    }
  }

  /** This account's folders for logs: the usual one, and those of runs that found its name taken. */
  private folders(): string[] {
    return [NAME, ...namesIn(this.temp).filter((name) => SPARE.test(name))].map((name) => join(this.temp, name)).filter(isOwn);
  }
  /** Where the notes lie: beside the logs, where the temporary folder is not the account's own. */
  private notes(folders = this.folders()): string[] {
    return ACCOUNT === undefined ? [join(this.temp, "robincode")] : folders;
  }
  private note(text: string): void {
    const [place] = this.notes([this.folder!]);
    mkdirSync(place!, { recursive: true, mode: 0o700 });
    appendFileSync(join(place!, `outputs-${process.pid}`), text);
  }

  /** Removes this run's temporary output files right away (e.g. when closing chat 1 while the window stays open). */
  close(): void {
    if (this.hasBegun) this.clear(process.pid);
  }

  private clear(pid: number): void {
    const folders = this.folders();
    const logs = folders.flatMap((folder) => namesIn(folder).filter((name) => new RegExp(`^${pid}-\\w+\\.log$`).test(name)).map((name) => join(folder, name)));
    const notes = this.notes(folders).map((place) => join(place, `outputs-${pid}`));
    const noted = notes.flatMap((note) => {
      try {
        return readFileSync(note, "utf8").split("\n").filter((name) => LONG.test(name)).map((name) => join(this.temp, name));
      } catch {
        // There was no room for one.
        return [];
      }
    });
    try {
      for (const path of new Set([...noted, ...(pid === process.pid ? this.known : []), ...logs, ...notes])) rmSync(path, { force: true });
    } catch {
      // Something still holds one. The note stays, and the next start tries again.
    }
    for (const folder of folders) {
      try {
        if (SPARE.test(basename(folder))) rmdirSync(folder);
      } catch {
        // Another run still has its logs there.
      }
    }
  }
}
