/** Keep only fixed event names, times and the build. Error text, arguments and paths can all contain a person's words. */
import { appendFileSync, lstatSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { writeWhole } from "./files.ts";
import { VERSION } from "./version.ts";
import { DISK_FULL } from "./words.ts";

const LIMIT = 2 * 1024 * 1024;
const events = ["start", "ready", "closed", "failed", "disk_full", "fatal_error", "terminal_lost"] as const;
type Event = typeof events[number];
export const logFile = "~/.robincode/logs/robin.log";
const crashFile = (home: string) => join(home, "agent", "crashes.json");
export const fullDisk = (error: unknown) => {
  const e = error as NodeJS.ErrnoException | undefined;
  return e?.code === "ENOSPC" || e?.code === "EDQUOT" || e?.message === DISK_FULL;
};

export function log(home: string, event: Event): void {
  if (!events.includes(event)) return;
  try {
    const dir = join(home, "logs");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (lstatSync(dir).isSymbolicLink()) return;
    const file = join(dir, "robin.log");
    const line = `${new Date().toISOString()} ${VERSION} ${event}\n`;
    const previous = lstatSync(file, { throwIfNoEntry: false });
    if (previous) {
      if (!previous.isFile() || previous.nlink !== 1) return;
      if (previous.size + Buffer.byteLength(line) > LIMIT) renameSync(file, `${file}.1`);
    }
    appendFileSync(file, line, { mode: 0o600 });
  } catch {
    // A read-only or full disk must never keep the terminal from starting or closing.
  }
}

/** Pi reads this on its next start. Its normal writer also includes the exception, stack and chat path. */
export function stopped(home: string, kind: "fatal_error" | "terminal_lost" = "fatal_error"): void {
  const event = kind === "terminal_lost" ? kind : "fatal_error";
  log(home, event);
  try {
    const when = new Date().toISOString();
    mkdirSync(join(home, "agent"), { recursive: true, mode: 0o700 });
    writeWhole(crashFile(home), JSON.stringify([{ timestamp: when, version: VERSION, kind: event, message: event }]) + "\n");
  } catch {
    // A missing note changes nothing about how we restore the terminal.
  }
}

export function lastCrash(home: string): Date | undefined {
  try {
    const file = crashFile(home);
    const meta = lstatSync(file);
    if (!meta.isFile() || meta.size > LIMIT) return;
    const records: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!Array.isArray(records)) return;
    const last = records.findLast((item) => typeof item?.timestamp === "string" && Number.isFinite(Date.parse(item.timestamp)));
    return last ? new Date(last.timestamp) : undefined;
  } catch {
    return;
  }
}
