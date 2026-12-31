/**
 * Where a command gets through links. A name can stand for a place elsewhere: below a link, behind the link itself when a
 * slash follows it, and behind every link below a folder for a program that follows them, such as `find -L`, `grep -R` or
 * `Get-ChildItem -Recurse -Include`. A junction of Windows is a link like any other.
 *
 * Whoever deletes or moves a link by its name leaves alone what it leads to. That was tried with rm, mv, Remove-Item, rd and
 * move. rm and rd go into it when a slash follows, and del always does.
 *
 * A link can lead to another computer. Nobody goes there to look, so what such a link reaches is named and not read.
 */
import { type Dirent, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, parse, sep } from "node:path";
import { fits } from "./globs.ts";
import { bounded, farOf, isLink as isLinkHere, isThere, look, memo, real, within } from "./paths.ts";

/** To follow a link takes as long as this many names. */
const LINK = 10;
/** So many files of a pattern are judged one by one. */
const MOST_FOUND = 200;

const isFar = (path: string): boolean => farOf(path) !== undefined;
const isLink = (path: string): boolean => !isFar(dirname(path)) && isLinkHere(path);
/** Where this name itself lies: the links before it are followed, and it isn't. */
export const lying = (path: string): string => (isLink(path) ? join(real(dirname(path)), basename(path)) : real(path));
/** Whether a word goes on behind the link that it names: `rm -rf link/`. */
export const goesIn = (word: string): boolean => /[\\/]\.?$/.test(word);

/** A disk, the home folder, or a folder with the project somewhere in it. Nobody looks through all of that. */
export const isWide = (folder: string, root: string): boolean => parse(folder).root === folder || within(folder, homedir()) || (within(folder, root) && !within(root, folder));

/** `isAll`: false where a pattern was not followed to its end. Then what it finds can be told by nobody, and not only by these. */
export type Found = { paths: string[]; isAll: boolean };
/**
 * What a pattern finds, name by name as a shell does it: a star finds no name that begins with a dot. `**` is a star like any
 * other or goes through all folders below, as the shell is set, and only the first of these goes behind a link. What is on
 * another computer is only named. `isLeftOut`: names that nobody asks for.
 */
export function found(pattern: string, root: string, isLeftOut: (name: string) => boolean = () => false): Found {
  const { root: disk } = parse(pattern);
  const parts = pattern.slice(disk.length).split(/[\\/]/).filter(Boolean);
  const first = parts.findIndex((part) => /[*?]/.test(part));
  const ground = join(disk, ...parts.slice(0, first < 0 ? parts.length : first));
  if (parts.includes("**") && isWide(ground, root)) return { paths: [], isAll: false };
  const paths = new Set<string>();
  const isAll = bounded((mayGoOn) => {
    const isFolderFar = memo(isFar);
    const fits = memo((part) => called([part.replace(/[@+*?!]\([^()]*\)/g, "*")], process.platform === "linux" ? "" : "i"));
    const entriesOf = memo((folder): Dirent[] => {
      try {
        const entries = readdirSync(folder, { withFileTypes: true });
        // What is read already is looked at. Only the next folder can be one too many.
        mayGoOn(entries.length);
        return entries;
      } catch {
        return [];
      }
    });
    // `isHere`: a real folder of this disk, so that nobody has to look where it is. `isBelow`: `**` has led there.
    type Step = { at: string; i: number; isHere?: true; isBelow?: true };
    const open: Step[] = [{ at: ground, i: first < 0 ? parts.length : first }];
    const go = ({ at, i, isHere, isBelow }: Step): void => {
      const part = parts[i];
      if (!isHere && (isFolderFar(dirname(at)) || (part !== undefined && /[*?]/.test(part) && isFolderFar(at)))) return void paths.add(join(at, ...parts.slice(i)));
      if (part === undefined) return void (isThere(at) && paths.add(at));
      if (!/[*?]/.test(part)) return void (isLeftOut(part) || open.push({ at: join(at, part), i: i + 1 }));
      const isDeep = part === "**";
      const isLast = i === parts.length - 1;
      // `**` can also be no folder at all.
      if (isDeep) go({ at, i: i + 1, isHere: true });
      for (const entry of entriesOf(at)) {
        const { name } = entry;
        if ((name.startsWith(".") && !part.startsWith(".")) || isLeftOut(name) || !(isDeep || fits(part)(name))) continue;
        const next = { at: join(at, name), i: i + 1 };
        if (isLast) paths.add(next.at);
        if (entry.isDirectory() && isDeep) open.push({ at: next.at, i, isHere: true, isBelow: true });
        else if (entry.isDirectory() && !isLast) open.push({ ...next, isHere: true });
        else if (entry.isSymbolicLink() && !isLast && !isBelow) open.push(next);
      }
    };
    for (const step of open) {
      if (!mayGoOn(1)) return false;
      go(step);
    }
    return true;
  });
  return { paths: [...paths], isAll };
}
/** The same, and of more than 200 the rest is left out, except what a link takes elsewhere. */
export function matches(pattern: string, root: string): Found {
  // A straight folder is on this computer, so what lies in it can be asked for.
  const isStraight = memo((folder) => real(folder) === folder && !isFar(folder));
  const { paths, isAll } = found(pattern, root);
  return { paths: paths.filter((path, i) => i < MOST_FOUND || !isStraight(dirname(path)) || isLinkHere(path)), isAll };
}

/** Which names a search takes, as `find -name` and `-Include` say them. Without any it takes all. */
export function called(names: readonly string[] | undefined, flags = "i"): (name: string) => boolean {
  const same = (text: string) => (flags.includes("i") ? text.toLowerCase() : text);
  const all = names?.map((name): { test: (text: string) => boolean } => {
    // With many stars a regular expression can take minutes over one name.
    if (/(\*.*){3}/s.test(name)) return { test: (text) => fits(same(name.replace(/\[[^\]]*\]/g, "?")), same(text), "anything") };
    try {
      return new RegExp(`^${name.replace(/[.+^${}()|\\]/g, "\\$&").replaceAll("[!", "[^").replaceAll("*", ".*").replaceAll("?", ".")}$`, `${flags}s`);
    } catch {
      // `[z-a]` can mean anything.
      return /^/;
    }
  });
  return (name) => !all?.length || all.some((each) => each.test(name));
}

/** Reads a folder and those in it, name by name, until there are too many or one is far away. `open`: what is still to be read. */
function goThrough<Folder extends { at: string }>(open: Folder[], each: (entry: Dirent, folder: Folder) => void): boolean {
  if (open.some(({ at }) => isFar(at))) return false;
  return bounded((mayGoOn) => {
    for (let folder = open.pop(); folder; folder = open.pop()) {
      let entries;
      try {
        entries = readdirSync(folder.at, { withFileTypes: true });
      } catch {
        // Then the search can't look into it either.
        continue;
      }
      for (const entry of entries) {
        if (!mayGoOn(entry.isSymbolicLink() ? LINK : 1)) return false;
        each(entry, folder);
      }
    }
    return true;
  });
}

/**
 * The folders that a search below this one gets to only through links, where they really are, and of them those with a name
 * that it takes. `without`: folders it leaves out. Undefined when there are too many names to look at.
 */
export function through(folder: string, names?: readonly string[], without: readonly string[] = []): string[] | undefined {
  const isMeant = called(names);
  const isLeftOut = without.length ? called(without) : () => false;
  const start = real(folder);
  const [reached, seen] = [new Set<string>(), new Set([start])];
  const open: { at: string; behind?: string }[] = [{ at: start }];
  const isKnown = goThrough(open, (entry, { at, behind }) => {
    if (behind !== undefined && isMeant(entry.name)) reached.add(behind);
    if (isLeftOut(entry.name) || !(entry.isDirectory() || entry.isSymbolicLink())) return;
    const next = entry.isDirectory() ? join(at, entry.name) : real(join(at, entry.name));
    if (entry.isSymbolicLink() && isFar(next)) return void reached.add(next);
    if (seen.has(next) || (entry.isSymbolicLink() && !look(next)?.isDirectory())) return;
    seen.add(next);
    open.push(entry.isDirectory() ? { at: next, ...(behind === undefined ? {} : { behind }) } : { at: next, behind: next });
  });
  // What lies below the folder is found there too.
  return isKnown ? [...reached].filter((path) => !path.startsWith(start + sep)) : undefined;
}

/** The files that links below a folder lead to, for a program that writes through them. Undefined as above. */
export function linkedFiles(folder: string, names?: readonly string[]): string[] | undefined {
  const isMeant = called(names);
  const files = new Set<string>();
  const open = [{ at: real(folder) }];
  const isKnown = goThrough(open, (entry, { at }) => {
    const path = join(at, entry.name);
    if (entry.isDirectory()) open.push({ at: path });
    else if (entry.isSymbolicLink() && isMeant(entry.name) && (isFar(path) || look(path)?.isFile())) files.add(real(path));
  });
  return isKnown ? [...files] : undefined;
}

/**
 * Where the links below a folder lead out of it. Undefined as above, and also where a folder's name ends with a space: a shell
 * cuts `a /b` in two, and then `/b` is a path of its own.
 */
export function waysOut(folder: string): string[] | undefined {
  const start = real(folder);
  const ways = new Set<string>();
  const open = [{ at: start }];
  let isCut = false;
  const isKnown = goThrough(open, (entry, { at }) => {
    const path = join(at, entry.name);
    if (entry.isDirectory()) open.push({ at: path }), (isCut ||= /\s$/.test(entry.name));
    else if (entry.isSymbolicLink() && !within(start, real(path))) ways.add(real(path));
  });
  return isKnown && !isCut ? [...ways] : undefined;
}

/**
 * What a copy of a folder meets in another one, because a name there is the same: the links that it writes through, and
 * whether a file is there already. Undefined as above.
 */
export function crossed(from: string, to: string): { links: string[]; isOver: boolean } | undefined {
  const links: string[] = [];
  let isOver = false;
  // Nobody sees the names that come from another computer, so each link counts that is there.
  const isSeen = !isFar(from);
  const open = look(to)?.isDirectory() ? [{ at: isSeen ? from : to, to }] : [];
  const isKnown = goThrough(open, ({ name }, folder) => {
    const there = join(folder.to, name);
    if (isLinkHere(there)) links.push(there);
    else if (look(there)?.isDirectory()) open.push({ at: isSeen ? join(folder.at, name) : there, to: there });
    else isOver ||= look(there) !== undefined;
  });
  return isKnown ? { links, isOver } : undefined;
}
