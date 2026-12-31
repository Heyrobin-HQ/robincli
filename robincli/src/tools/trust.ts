/**
 * Whether the person knows who made the folder they work in. Until they have said so, what lies in it is only looked at:
 * nothing of it runs or counts as an instruction.
 *
 * What they said is kept in Pi's own store (ProjectTrustStore), which start.ts hands in: one file, safe for several
 * windows, with real paths. Two things are ours. A yes holds for that folder alone, where Pi's would hold for every folder
 * in it. And the number the disk gives a folder is part of what is kept, so another folder in the same place is a new one.
 * As Codex does, the folder is the one with the Git repository. As with Claude Code, the home folder is never kept.
 */
import { readdirSync, readFileSync, renameSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { projectRoot, real, within } from "./paths.ts";

export type TrustStore = {
  getEntry(path: string): { path: string; decision: boolean } | null;
  set(path: string, decision: boolean): void;
};
/** known: the person vouches for it, or it was empty. look: they said no. ask: nobody has asked yet. home: everything lies there, so nobody can vouch for it. */
export type Standing = "known" | "look" | "ask" | "home";

let store: TrustStore | undefined;
/** The one folder that --trust was said of. */
let forRun: string | undefined;
/** By the folder as it was given. What was said in another window counts from the next chat on (`forget`). */
const heard = new Map<string, Standing>();
/** Those that were empty when somebody first asked. What came into them since came in this chat. */
const empty = new Set<string>();
const hearAnew = () => {
  heard.clear();
  empty.clear();
};

/** Pi stops at a file of answers that it can't read, and a full disk or a power cut can leave one. It is put aside, and the questions come again. */
export function setAside(file: string): void {
  let text: string;
  try {
    text = readFileSync(file, "utf8").replace(/^\ufeff/, "");
  } catch {
    return;
  }
  try {
    const said: unknown = JSON.parse(text);
    if (typeof said === "object" && said !== null && !Array.isArray(said) && Object.values(said).every((value) => value === null || typeof value === "boolean")) return;
  } catch {
    // Cut off.
  }
  try {
    renameSync(file, `${file}.broken`);
  } catch {
    // Then Pi says what is wrong with it.
  }
}

/** Folders that were empty when this program came to them, and whether it had begun to work there while they were. */
const blank = new Map<string, boolean>();

export function keepIn(place: TrustStore): void {
  store = place;
  blank.clear();
  hearAnew();
}
export const forget = (): void => {
  for (const dir of heard.keys()) if (!empty.has(dir)) heard.delete(dir);
};
/** Drops cached standing only for the folder `dir` belongs to, so unrelated open folders keep theirs. */
export function rehear(dir: string): void {
  const target = folderOf(dir);
  if (forRun === target) forRun = undefined;
  blank.delete(target);
  for (const each of [...empty]) if (folderOf(each) === target) empty.delete(each);
  for (const each of [...heard.keys()]) if (folderOf(each) === target) heard.delete(each);
}
/** Somebody else's work came into it. What was empty says nothing about whose it is now. */
export function filled(dir: string): void {
  if (empty.delete(dir)) heard.delete(dir);
}
/** The person said --trust in this folder. It counts until this program ends and is not kept. */
export function vouchForRun(dir: string): void {
  forRun = folderOf(dir);
  hearAnew();
}
/** The folder currently vouched for by --trust, or undefined once revoked or never set. */
export const vouchedFolder = (): string | undefined => forRun;

/** The folder that a file in `dir` belongs to. A home folder under Git is no project: what lies in it did not all come from the same hands. */
export function folderOf(dir: string, home = homedir()): string {
  const root = projectRoot(dir);
  return within(root, real(home)) ? real(dir) : root;
}

/** What stands in the store for a folder: its path with its own number behind it. */
export function keyOf(folder: string): string {
  const { ino, birthtimeMs } = statSync(folder, { bigint: true });
  return join(folder, `#${ino}-${birthtimeMs}`);
}

/** Undefined when nobody can say. */
function isEmpty(folder: string): boolean | undefined {
  try {
    return readdirSync(folder).length === 0;
  } catch {
    return undefined;
  }
}

function find(dir: string): Standing {
  const folder = folderOf(dir);
  if (folder === forRun) return "known";
  if (within(folder, real(homedir()))) return "home";
  try {
    const key = keyOf(folder);
    const entry = store?.getEntry(key);
    // Pi's store goes on to the folders above. What was said about those says nothing here.
    if (entry && basename(entry.path) === basename(key)) return entry.decision ? "known" : "look";
    if (!isEmpty(folder)) return "ask";
    empty.add(dir);
    if (!blank.has(folder)) blank.set(folder, false);
    return "known";
  } catch {
    return "ask";
  }
}

export function standing(dir: string): Standing {
  let known = heard.get(dir);
  if (known === undefined) heard.set(dir, (known = find(dir)));
  return known;
}

/** Whether what lies here may count as an instruction and may run by itself. `project`: any path in it that is a folder. */
export const trusted = (project: string): boolean => standing(project) === "known";

/** What the person said counts at once. False when it can't be kept: the disk is full, or another program holds the file. */
export function decide(dir: string, isKnown: boolean): boolean {
  let isKept = true;
  try {
    store?.set(keyOf(folderOf(dir)), isKnown);
  } catch {
    isKept = false;
  }
  forRun = undefined;
  blank.delete(folderOf(dir));
  hearAnew();
  for (const each of [dir, folderOf(dir)]) heard.set(each, isKnown ? "known" : "look");
  return isKept;
}

/** Before a step runs. A folder that somebody else has filled meanwhile is not mine. */
export function begin(dir: string): void {
  if (!blank.size) return;
  const folder = folderOf(dir);
  if (blank.get(folder) === false) isEmpty(folder) ? blank.set(folder, true) : blank.delete(folder);
}

/** After the steps. What stands in a folder that was empty was made by me, and nobody is asked who made it on another day. */
export function keepMade(dir: string, holdsTheirs: (folder: string) => boolean): void {
  if (!blank.size) return;
  const folder = folderOf(dir);
  if (!blank.get(folder) || isEmpty(folder) !== false) return;
  blank.delete(folder);
  if (holdsTheirs(folder)) return;
  try {
    store?.set(keyOf(folder), true);
  } catch {
    // Then it is asked about on another day.
  }
}
