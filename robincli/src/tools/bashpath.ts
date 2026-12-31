/**
 * What a path means to Bash. That isn't always what it means to Node: a program goes through a link before `..` leads back,
 * and Git Bash on Windows has folders of its own, such as `/c`, `/tmp` and `/proc`.
 *
 * Below /proc, Linux and Git Bash show every file of the computer a second time, behind `self/cwd`, `self/root` and
 * `cygdrive`. Where such a path ends nobody can tell from here, so it stays as it was written, and private.ts keeps it closed.
 */
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DOOR, farOf, isLink, real } from "./paths.ts";

const windows = process.platform === "win32";
/** A path of Windows as Git Bash writes it: `C:\a` is `/c/a`. */
const slashed = (path: string) => (windows ? path.replaceAll("\\", "/").replace(/^([a-z]):/i, (_, drive: string) => `/${drive.toLowerCase()}`) : path);
/** What another program than Bash would look for elsewhere: another computer, `C:a`, and `\a`. */
const isForeign = (path: string) => windows && /^(\\|\/\/|[a-z]:(?![\\/]))/i.test(path);
/** A folder that lies on a drive. The others are Git Bash's own. */
const ON_DRIVE = /^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/(.*))?$/i;

/** The way to a word from a folder, as Bash writes both. `isByName`: `..` goes back along the names, as `cd` does it. */
function wayTo(word: string, from: string, isByName: boolean): string {
  let way = "";
  const typed = slashed(word);
  for (const name of (typed.startsWith("/") ? typed : `${from}/${typed}`).split("/")) {
    if (!name || name === ".") continue;
    if (name !== "..") way += `/${name}`;
    else if (way === "/dev/fd") way = "/proc/self";
    else if (!DOOR.test(way)) {
      // A link can lead to such a door too.
      const there = isByName ? way : behind(way);
      way = DOOR.test(there) ? there : there.replace(/\/[^/]*$/, "");
    }
  }
  return way || "/";
}
/** Where a link leads, and of anything else the way itself. Nobody goes to another computer to find out. */
function behind(way: string): string {
  const path = onDisk(way);
  return farOf(dirname(path)) === undefined && isLink(path) ? slashed(real(path)) : way;
}
/** The same as a path of this computer. */
function onDisk(way: string): string {
  if (/^\/(proc(\/|$)|[^/]*[*?][^/]*\/)/i.test(way)) return way;
  if (/^\/dev\/fd\/[^/]+\/./.test(way)) return way.replace("/dev/fd", "/proc/self/fd");
  const [, drive, rest = ""] = (windows && ON_DRIVE.exec(way)) || [];
  if (drive) return resolve(`${drive.toUpperCase()}:/${rest}`);
  return windows && /^\/tmp(\/|$)/.test(way) ? join(tmpdir(), way.slice(4)) : resolve(way || "/");
}

/** A folder as Bash knows it. `at`: where it really is. `way`: the names that `cd` went, which it goes back along. */
export type Stand = { at: string; way: string };
export const standing = (at: string): Stand => ({ at, way: slashed(at) });
/** Where a word leads, for a program in that folder. Undefined where nobody can tell. */
export function bashPath(word: string, from: Stand | undefined): string | undefined {
  if ((isForeign(word) || isForeign(from?.at ?? "")) && !/^(\/[^/]|[a-z]:[\\/])/i.test(word)) return from ? resolve(from.at, word) : /^[\\/]/.test(word) ? resolve(word) : undefined;
  if (!from) return slashed(word).startsWith("/") ? onDisk(wayTo(word, "", false)) : undefined;
  return onDisk(wayTo(word, isBashs(from.way) ? from.way : slashed(from.at), false));
}
/** Whether a folder is one of Git Bash's own, which lies elsewhere on the disk than it says. */
export const isBashs = (way: string): boolean => (windows ? !ON_DRIVE.test(way) && !/^\/(tmp(\/|$)|\/)/.test(way) : /^\/proc(\/|$)/.test(way));
/** Whether something else than it says can lie there. */
export const isDoor = (way: string): boolean => /^\/(proc|dev)(\/|$)/i.test(way);
/** Where `cd` leads. `isReal`: with -P, and for `-C`, a link counts before `..` does. */
export function bashFolder(word: string, from: Stand | undefined, isReal: boolean): Stand | undefined {
  const at = isReal || !from || isForeign(word) || isForeign(from.at) ? bashPath(word, from) : onDisk(wayTo(word, from.way, true));
  if (at === undefined) return undefined;
  const way = isReal || !from ? slashed(at) : wayTo(word, from.way, true);
  return { at: /^\/proc(\/|$)/i.test(at) ? at : real(at), way: isForeign(at) ? at : way };
}
