/** Where a path really is, and what is inside what. */
import { lstatSync, readdirSync, readlinkSync, realpathSync, type Stats, statSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { fits } from "./globs.ts";

const windows = process.platform === "win32";
/** The computer that a path names by its words: `\\there\share`, `\\?\UNC\there\share`. "" when it can't be told which. */
function named(path: string): string | undefined {
  const plain = path.replaceAll("/", "\\");
  const device = /^(?:[a-z]:)?\\(?:\\[?.]|\?\?)\\(.*)$/is.exec(plain)?.[1];
  if (device === undefined) return /^\\\\([^\\]+)/.exec(plain)?.[1]?.replace(/@.*$/, "").toLowerCase();
  if (/^([a-z]:|(pipe|volume\{[^}]*\}|physicaldrive\d+)(\\|$)|(nul|con|conin\$|conout\$)$)/i.test(device)) return undefined;
  return /^unc\\([^\\]+)/i.exec(device)?.[1]?.replace(/@.*$/, "").toLowerCase() ?? "";
}
const SELF = new RegExp(`^(localhost|127\\.[\\d.]+|wsl\\$|wsl\\.localhost|${hostname().replace(/\W/g, "\\$&")})$`, "i");
/** The computers that the person's home and the folder we were started in lie on, also where a drive's letter stands for one. */
const OWN = new Set(
  !windows
    ? []
    : [process.cwd(), homedir()].flatMap((path) => {
        try {
          return [named(path), named(realpathSync.native(path))];
        } catch {
          return [named(path)];
        }
      }),
);
/** The other computer that a path names, or undefined. Windows goes there for no more than a look, and signs in with the person's name. */
export function computerOf(path: string): string | undefined {
  const name = windows ? named(path) : undefined;
  return name === undefined || SELF.test(name) || OWN.has(name) ? undefined : name;
}
/** A drive of this computer by the name it has in the network, or as a Linux on it sees it: `\\localhost\c$\a` is `c:\a`, and so are `\\?\c:\a`, `\??\c:\a` and the `/c:/a` of `file:///c:/a`. */
export function plainly(given: string): string {
  const path = windows ? given.replace(/^(?:[a-z]:)?(?:[\\/]{2}[?.]|[\\/]\?\?)?[\\/](?=[a-z]:)/i, "") : given;
  const name = windows ? named(path) : undefined;
  if (!name || !SELF.test(name)) return path;
  const inside = path.replace(/^[\\/]{2}([?.][\\/]unc[\\/])?[^\\/]+/i, "");
  const [, drive, rest] = (name.startsWith("wsl") ? /^[\\/][^\\/]+[\\/]mnt[\\/]([a-z])(?=[\\/]|$)(.*)$/is : /^[\\/]([a-z])\$(?=[\\/]|$)(.*)$/is).exec(inside) ?? [];
  return drive ? `${drive}:${rest || "\\"}` : path;
}

/** What the disk has said since a line is looked at, by what was asked. A line can name one folder a thousand times. */
let said: Map<string, { is: unknown } | { failed: unknown }> | undefined;
/** Looks at one line. Nothing is waited for in between, so the disk is asked once for each path. */
export function inOneGo<T>(work: () => T): T {
  if (said) return work();
  said = new Map();
  try {
    return work();
  } finally {
    said = undefined;
  }
}
function once<T>(what: string, path: string, ask: (path: string) => T): T {
  const key = `${what} ${path}`;
  let known = said?.get(key);
  if (!known) {
    try {
      known = { is: ask(path) };
    } catch (failed) {
      known = { failed };
    }
    said?.set(key, known);
  }
  if ("failed" in known) throw known.failed;
  return known.is as T;
}

/** Windows follows as many links in one path. */
const MOST_LINKS = 63;
/** A folder as the person calls it: from their home on where it lies in there. */
export function fromHome(path: string): string {
  const [there, home] = [path, process.env.USERPROFILE ?? process.env.HOME ?? "\0"].map((each) => each.replaceAll("\\", "/")) as [string, string];
  return there === home || there.startsWith(`${home}/`) ? `~${there.slice(home.length)}` : there;
}
/** Where a path leaves this computer, by its words or by a link on the way, or undefined. Nobody goes there to find out. */
export const farOf = (path: string): string | undefined => (windows ? once("far", path, farAway) : undefined);
function farAway(path: string): string | undefined {
  if (computerOf(path) !== undefined) return path;
  let at = resolve(path);
  for (let links = 0; links <= MOST_LINKS && computerOf(at) === undefined; links++) {
    const next = throughLink(at);
    if (next === undefined) return undefined;
    at = next;
  }
  return at;
}
/** Where a link leads, "" for what is none, or undefined when nothing is there. */
function linkAt(at: string): string | undefined {
  const found = lstatSync(at, { throwIfNoEntry: false });
  return found && (found.isSymbolicLink() ? readlinkSync(at) : "");
}
/** The path behind the first link on the way, or undefined when there is none. */
function throughLink(path: string): string | undefined {
  const { root } = parse(path);
  const names = path.slice(root.length).split(sep).filter(Boolean);
  for (let i = 1, at = root; i <= names.length; i++) {
    at = join(at, names[i - 1]!);
    try {
      const to = once("link", at, linkAt);
      if (to === undefined) return undefined;
      if (to) return resolve(dirname(at), to, ...names.slice(i));
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** What the system's own links lead to, which each program has for itself. */
const OWN_STREAM = /^\/dev\/(std(in|out|err)|fd(\/\d+)?)$/;
/** Behind these something else begins, and `..` goes on from there. */
export const DOOR = windows ? /^\/(proc\/([^/]+\/(task\/[^/]+\/)?(cwd|root|exe|fd|map_files)|cygdrive|sys|registry\w*)|dev\/fd\/.)/i : /^\/(proc\/[^/]+\/(task\/[^/]+\/)?(cwd|root|exe|fd|map_files)|dev\/fd\/.)/;
/**
 * Where a path first leads below /proc, or undefined. Behind it `self` is whoever asks, so what we find there is not what a
 * command finds. It goes name by name as the system does: a link is gone through before `..` leads back, so the text of one,
 * `/dev/fd/../cwd/a`, can't be made shorter first. From /proc no `..` leads out again.
 */
function procOf(path: string): string | undefined {
  if (process.platform !== "linux") return undefined;
  const left = path.split("/").reverse();
  for (let at = "/", links = 0; left.length; ) {
    const name = left.pop()!;
    if (!name || name === ".") continue;
    if (name === "..") {
      at = dirname(at);
      continue;
    }
    at = join(at, name);
    if (at.startsWith("/proc/")) return left.reverse().reduce((way, next) => (next !== ".." ? join(way, next) : DOOR.test(way) || way === "/proc" ? way : dirname(way)), at);
    if (OWN_STREAM.test([at, ...[...left].reverse()].join("/"))) return undefined;
    let to;
    try {
      to = once("link", at, linkAt);
    } catch {
      return undefined;
    }
    if (to === undefined) return undefined;
    if (!to) continue;
    if (++links > MOST_LINKS) return undefined;
    at = to.startsWith("/") ? "/" : dirname(at);
    left.push(...to.split("/").reverse());
  }
  return undefined;
}
/** Where the text of a link leads from the folder it lies in. Windows takes `..` out of it first, any other system goes through a link before. */
export const ledBy = (folder: string, to: string): string => (windows ? resolve(folder, to) : to.split("/").reduce((at, name) => (name === ".." ? dirname(real(at)) : join(at, name)), to.startsWith("/") ? "/" : folder));

/** The real path of what is there, which throws when nothing is. Below /proc it stays as it is. Where `farOf` finds something, nobody may ask for it. */
export const whole = (path: string): string => once("whole", path, (at) => procOf(at) ?? plainly(realpathSync.native(plainly(at))));

/** The real path, also for something that does not exist yet. One on another computer stays as it is. */
export const real = (path: string): string => once("real", path, realOf);
function realOf(path: string): string {
  const far = farOf(path);
  if (far !== undefined) return far;
  for (let at = path, rest = ""; ; ) {
    try {
      return join(whole(at), rest);
    } catch {
      const up = dirname(at);
      if (up === at) return path;
      rest = join(basename(at), rest);
      at = up;
    }
  }
}

/** Asks once for each path, so nothing may change in between. */
export function memo<T>(ask: (path: string) => T): (path: string) => T {
  const known = new Map<string, T>();
  return (path) => {
    if (!known.has(path)) known.set(path, ask(path));
    return known.get(path)!;
  };
}
/** `real` for many files. Of a thousand in one folder that is gone, the folder is looked for once. */
export function realOnes(): (path: string) => string {
  const folderOf = memo(real);
  return (path) => {
    try {
      return realpathSync.native(path);
    } catch {
      return join(folderOf(dirname(path)), basename(path));
    }
  };
}

export function within(root: string, path: string): boolean {
  const from = relative(root, path);
  return from === "" || (!/^\.\.([\\/]|$)/.test(from) && !isAbsolute(from));
}

/** In /dev: nothing, noise, the screen, what a command reads and prints itself, another computer, and a folder in memory. */
const STREAM = /^(null|zero|full|u?random|std(in|out|err)|tty|console|ptmx|(fd|pts|shm|mqueue|tcp|udp)\/.*)$/;
const DISK = /^(r?disk\d|[hsv]d[a-z]|xvd[a-z]|nvme\d|mmcblk\d|(mapper|disk|md|zvol|block)\/|dm-\d|md\d|nbd\d|loop\d|a?da\d|mtd|ubi)/;
/** What a path is that names no file. Windows has its disks as `\\.\PhysicalDrive1`, and Git Bash there as `/dev/sda`. */
export function deviceOf(path: string): "stream" | "disk" | undefined {
  if (/^\\\\[.?]\\(physicaldrive\d|harddisk|volume|[a-z]:\\?$)/i.test(path)) return "disk";
  const dev = resolve("/dev");
  const name = path.startsWith(dev + sep) ? path.slice(dev.length + 1).replaceAll("\\", "/") : "";
  return STREAM.test(name) ? "stream" : DISK.test(name) ? "disk" : undefined;
}

/** The nearest folder above with a `.git`, else the folder itself. */
export function projectRoot(cwd: string): string {
  for (let dir = real(cwd); ; dir = dirname(dir)) {
    if (computerOf(dir) !== undefined) return dir;
    if (isThere(join(dir, ".git"))) return dir;
    if (dir === dirname(dir)) return real(cwd);
  }
}

/** Whether a path is a link itself. The folder it lies in has to be here. */
export const isLink = (path: string): boolean => {
  try {
    return lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;
  } catch {
    return false;
  }
};
/**
 * One search looks at so many names, and all searches for one command together take so long: the program stands still
 * meanwhile. Where there is more, nobody can tell in time where a search gets. A few names are looked at in any case, so
 * that a busy computer changes no answer about a small folder.
 */
const MOST_NAMES = 20_000;
const LONGEST_MS = (Number(process.env.ROBINCODE_COUNT_MS) || 1000) / 10;
const FEW_NAMES = 1000;
let left: { ms: number; few: number } | undefined;
/** Another command is looked at. */
export const startOver = (): void => void (left = undefined);
/** Runs a search, which asks with each name whether it may go on. */
export function bounded<T>(search: (mayGoOn: (names: number) => boolean) => T): T {
  // What is looked for in one go belongs to one command.
  if (left === undefined) setImmediate(startOver);
  const all = (left ??= { ms: LONGEST_MS, few: FEW_NAMES });
  const began = performance.now();
  let names = MOST_NAMES;
  try {
    return search((more) => (names -= more) >= 0 && ((all.few -= more) >= 0 || performance.now() - began < all.ms));
  } finally {
    all.ms -= performance.now() - began;
  }
}
/** So many folders one pattern is followed through. */
const MOST_FOLDERS = 200;
/** Whether a name can fit a part of a pattern, in whatever shell. What stands in brackets is taken for any sign. */
const suits = (name: string, part: string): boolean => {
  const same = (text: string) => (windows ? text.toLowerCase() : text);
  return fits(same(part.replace(/\[[^\]]*\]/g, "?")), same(name), "anything");
};
/**
 * Where a pattern leads through the links that it finds, with what is left of it behind them: `*` finds a link like any other
 * name. Only so far as there is time. In a folder nobody vouched for, a search that was cut short asks (private.ts, `hides`).
 */
export function linksIn(pattern: string): string[] {
  if (!/[*?[]/.test(pattern)) return [];
  const { root } = parse(pattern);
  const parts = pattern.slice(root.length).split(/[\\/]/).filter(Boolean);
  const led: string[] = [];
  let folders = [root];
  bounded((mayGoOn) => parts.forEach((part, i) => {
    const rest = parts.slice(i + 1);
    const follow = (link: string) => void led.push(join(real(link), ...rest));
    if (!/[*?[]/.test(part)) {
      const next = folders.map((folder) => join(folder, part));
      // Before the first sign of a pattern the path is one like any other.
      folders = next[0] === undefined || !/[*?[]/.test(parts.slice(0, i).join("")) ? next : next.filter((path) => !isLink(path) || follow(path));
      return;
    }
    folders = folders.slice(0, MOST_FOLDERS).flatMap((folder) => {
      try {
        if (!mayGoOn(1) || farOf(folder) !== undefined) return [];
        const all = readdirSync(folder, { withFileTypes: true });
        // What is read already is looked at. Only the next folder can be one too many.
        mayGoOn(all.length);
        // Where `[slug]` finds nothing, a shell takes it for the name `[slug]`. bash.ts writes it as `?`.
        const found = all.filter(({ name }) => suits(name, part) || name === part || name.replace(/\[[^\]]*\]/g, "?") === part);
        for (const each of found) if (each.isSymbolicLink()) follow(join(folder, each.name));
        return rest.length ? found.filter((each) => each.isDirectory()).map(({ name }) => join(folder, name)) : [];
      } catch {
        return [];
      }
    });
  }));
  return led;
}

/** Whether something has this name, also a link that leads nowhere or far away. */
export function isThere(path: string): boolean {
  try {
    return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
  } catch {
    return false;
  }
}

/** What stands at a path, or undefined, also when that is on another computer. Not every text is a name that the system can look up. */
export function look(path: string): Stats | undefined {
  try {
    return farOf(path) === undefined ? statSync(path, { throwIfNoEntry: false }) : undefined;
  } catch {
    return undefined;
  }
}
/** When this program started. */
const STARTED = Date.now() - performance.now();
/** A file that is younger than this program was written in this chat, by the agent or with it. */
export const isNew = (path: string): boolean => (look(path)?.mtimeMs ?? 0) > STARTED;
