import { copyFileSync, linkSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** Writes a file in one step, so another window or a crash never sees half of it. A link stays one, and the file it leads to is written. */
export function writeWhole(name: string, text: string): void {
  const path = realOf(name);
  mkdirSync(dirname(path), { recursive: true });
  const fresh = `${path}.${process.pid}.tmp`;
  writeFileSync(fresh, text);
  for (let wait = 5; ; wait *= 2) {
    try {
      return renameSync(fresh, path);
    } catch (error) {
      // Windows refuses while another window reads the file or puts its own in place, which takes a moment.
      const { code } = error as NodeJS.ErrnoException;
      if (wait < 700 && (code === "EPERM" || code === "EACCES" || code === "EBUSY")) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait);
      else {
        rmSync(fresh, { force: true });
        throw error;
      }
    }
  }
}

/** Where a file really is. Some people keep their settings in one folder and link to them. */
function realOf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** The same for a file that is made anew on every start but rarely changes. Reading it is much faster than writing it. */
export function writeChanged(path: string, text: string): void {
  try {
    if (readFileSync(path, "utf8") === text) return;
  } catch {
    // Not there yet.
  }
  writeWhole(path, text);
}

/** Puts a program in a second place, as another name for the same file where the disk allows it. */
export function shareFile(from: string, to: string): void {
  const own = statSync(from, { throwIfNoEntry: false });
  if (!own) return;
  const there = statSync(to, { throwIfNoEntry: false });
  if (there?.size === own.size && Math.abs(there.mtimeMs - own.mtimeMs) < 1000) return;
  mkdirSync(dirname(to), { recursive: true });
  const fresh = `${to}.${process.pid}.tmp`;
  try {
    linkSync(from, fresh);
  } catch {
    copyFileSync(from, fresh);
    utimesSync(fresh, own.atime, own.mtime);
  }
  try {
    renameSync(fresh, to);
  } catch {
    // Another window is running the old one, which does the same work.
    rmSync(fresh, { force: true });
  }
}
