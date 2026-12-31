/** What the project's own Git says about its files, and which settings name a program. */
import { lstatSync } from "node:fs";
import { bashPath, standing } from "./bashpath.ts";
import { askGit } from "./repo.ts";

/** `-f`, `-qf`, `-fq`, and no letter before it that takes the rest along: `-bf` makes a branch called f. */
export const isForced = (word: string): boolean => /^(-[^-bBcC]*f.*|--force|--discard-changes)$/.test(word);
/**
 * The files among the words behind `git checkout`: what stands behind `--`, or from the first name on that is there. Git takes
 * none that can be a file and a branch. A branch has no star in its name. `at`: the folder it runs in, where anybody can tell.
 */
export function checkedOut(words: readonly string[], at: string | undefined): string[] {
  const end = words.indexOf("--");
  if (end >= 0) return words.slice(end + 1);
  if (words.some((word) => /^(-[^-]*[bBt]|--(orphan|track|detach))/.test(word))) return [];
  const names = words.filter((word) => !word.startsWith("-"));
  const isThere = (name: string) => {
    const path = at === undefined ? undefined : bashPath(name, standing(at));
    return path === undefined ? /\.[a-z]\w{0,4}$|\/$/i.test(name) : lstatSync(path, { throwIfNoEntry: false }) !== undefined;
  };
  const first = names.findIndex((name) => name === "." || /[*?[]|^:/.test(name) || isThere(name));
  return first < 0 ? [] : names.slice(first);
}

/** The options that a question hangs on, by the word they belong to. */
const LONG: Record<string, string[]> = {
  reset: ["hard", "merge", "keep"], checkout: ["force", "pathspec-from-file"], switch: ["discard-changes", "force", "force-create"], restore: ["worktree", "staged", "source", "pathspec-from-file"], branch: ["delete", "force", "move", "copy"], clean: ["force"],
  push: ["delete", "force", "mirror", "prune", "all", "repo", "push-option", "receive-pack"], apply: ["reverse"], "read-tree": ["reset"], "checkout-index": ["force", "all"], worktree: ["force"], rm: ["force"],
};
/** Git takes a long option cut short, `git reset --har`. Here it is written out. */
export function writtenOut([verb = "", ...rest]: readonly string[]): string[] {
  const long = Object.hasOwn(LONG, verb) ? LONG[verb]! : [];
  const until = rest.includes("--") ? rest.indexOf("--") : rest.length;
  return [verb, ...rest.map((arg, i) => {
    const [, name, value = ""] = (i < until && /^--([a-z][a-z-]*)(=.*)?$/s.exec(arg)) || [];
    const full = name && !long.includes(name) ? long.find((each) => each.startsWith(name)) : undefined;
    return full ? `--${full}${value}` : arg;
  })];
}

/** Where `git push` goes, the names behind it, and every option before `--`, reading short bundles letter by letter. `args`: what stands behind `push`. */
export function pushed(args: readonly string[]): { remote: string | undefined; refs: string[]; flags: Set<string> } {
  const words: string[] = [];
  const flags = new Set<string>();
  let repo: string | undefined;
  let after = false;
  const given = writtenOut(["push", ...args]).slice(1);
  for (let i = 0; i < given.length; i++) {
    const arg = given[i]!;
    if (after) {
      words.push(arg);
      continue;
    }
    if (arg === "--") {
      after = true;
      continue;
    }
    if (arg.startsWith("--")) {
      const [, raw, value] = /^(--[\w-]+)(?:=(.*))?$/s.exec(arg) ?? [];
      const option = raw?.toLowerCase();
      if (option) flags.add(option);
      const takes = /^--(push-option|repo|receive-pack|exec)$/.test(option ?? "");
      const next = value !== undefined ? value : takes ? given[++i] : undefined;
      if (option === "--repo") repo = next;
      continue;
    }
    if (arg.startsWith("-") && arg.length > 1) {
      for (let at = 1; at < arg.length; at++) {
        const letter = arg[at]!.toLowerCase();
        if (letter === "o") {
          if (at === arg.length - 1) i++;
          break;
        }
        flags.add(`-${letter}`);
      }
      continue;
    }
    words.push(arg);
  }
  const [remote = repo, ...refs] = words;
  return { remote, refs, flags };
}

/**
 * The branch a Git command would reset or overwrite, and the commit it moves to.
 * `branch` is `"HEAD"` when the current branch moves (`git reset --keep`).
 * `movesHead` is true when `HEAD` itself moves with the command.
 */
export function overwrittenBranch(args: readonly string[]): { branch: string; target: string; movesHead: boolean } | undefined {
  const [verb = "", ...rest] = writtenOut(args);
  const until = rest.includes("--") ? rest.indexOf("--") : rest.length;
  const before = rest.slice(0, until);
  if (verb === "reset") {
    if (!before.includes("--keep")) return undefined;
    const pos = before.filter((arg) => !arg.startsWith("-"));
    return pos.length ? { branch: "HEAD", target: pos[0]!, movesHead: true } : undefined;
  }
  if (verb === "checkout" || verb === "switch") {
    const short = verb === "checkout" ? "B" : "C";
    let branch: string | undefined;
    const pos: string[] = [];
    for (let i = 0; i < before.length; i++) {
      const arg = before[i]!;
      if (arg.startsWith("--")) {
        if (verb === "switch" && /^--force-create(?:=(.*))?$/s.test(arg)) {
          const [, glued] = /^--force-create(?:=(.*))?$/s.exec(arg)!;
          branch = glued ?? before[++i];
        } else if (/^--(orphan|conflict|pathspec-from-file|unified)$/.test(arg)) i++;
        continue;
      }
      if (arg.startsWith("-") && arg.length > 1) {
        for (let at = 1; at < arg.length; at++) {
          const ch = arg[at]!;
          if (ch === short) {
            branch = arg.slice(at + 1) || before[++i];
            break;
          }
          if (ch === "b" || ch === "c" || ch === "U") {
            if (at === arg.length - 1) i++;
            break;
          }
        }
        continue;
      }
      pos.push(arg);
    }
    return branch ? { branch, target: pos[0] ?? "HEAD", movesHead: true } : undefined;
  }
  if (verb === "branch") {
    let [hasF, hasD, hasM, hasC] = [false, false, false, false];
    const pos: string[] = [];
    for (let i = 0; i < before.length; i++) {
      const arg = before[i]!;
      if (arg.startsWith("--")) {
        if (arg === "--force") hasF = true;
        else if (arg === "--delete") hasD = true;
        else if (arg === "--move") hasM = true;
        else if (arg === "--copy") hasC = true;
        else if (/^--(set-upstream-to|contains|no-contains|points-at|merged|no-merged|format|sort|column|abbrev|color)$/.test(arg)) i++;
        continue;
      }
      if (arg.startsWith("-") && arg.length > 1) {
        for (let at = 1; at < arg.length; at++) {
          const ch = arg[at]!;
          if (ch === "f") hasF = true;
          else if (ch === "d" || ch === "D") hasD = true;
          else if (ch === "M") (hasM = true), (hasF = true);
          else if (ch === "m") hasM = true;
          else if (ch === "C") (hasC = true), (hasF = true);
          else if (ch === "c") hasC = true;
          else if (ch === "u") {
            if (at === arg.length - 1) i++;
            break;
          }
        }
        continue;
      }
      pos.push(arg);
    }
    if (hasD || !hasF || !pos.length) return undefined;
    if (hasM || hasC) return { branch: pos[1] ?? pos[0]!, target: pos[1] ? pos[0]! : "HEAD", movesHead: false };
    return { branch: pos[0]!, target: pos[1] ?? "HEAD", movesHead: false };
  }
  return undefined;
}

/** Files that differ from the last commit, with Git's two letters for each: in the next commit, and on the disk. */
export async function statusOf(cwd: string, more: string[] = [], timeout?: number): Promise<{ name: string; letters: string }[] | undefined> {
  const found = await askGit(cwd, ["status", "--porcelain", "--no-renames", "--ignore-submodules=all", "-z", ...more], timeout);
  return found?.split("\0").filter(Boolean).map((line) => ({ name: line.slice(3), letters: line.slice(0, 2) }));
}
/** Files that differ from the last commit, new ones included. Undefined where Git can't be asked. Then the caller looks at the disk. */
export const changedInGit = async (cwd: string): Promise<string[] | undefined> => (await statusOf(cwd))?.map(({ name }) => name);

/**
 * Git's settings that name a program, or a file that can. The list began as the one of @simple-git/argv-parser 3.1.3
 * (licences/argv-parser.txt), without those that only change where Git connects to.
 */
const RUNS =
  /^(core\.(askpass|editor|fsmonitor|gitproxy|hookspath|pager|sshcommand)|credential(\..+)?\.helper|diff\.external|diff\..+\.(command|textconv)|(difftool|mergetool)(\..+)?\.(cmd|path)|filter\..+\.(clean|process|smudge)|gpg(\..+)?\.(program|defaultkeycommand)|gc\.recentobjectshook|include\.path|includeif\..+|init\.templatedir|interactive\.difffilter|pager\..+|merge\..+\.driver|remote\..+\.(receivepack|uploadpack)|uploadpack\.packobjectshook|sequence\.editor|(tar|trailer|browser|man)\..+\.(cmd|command|path)|sendemail\.(.+\.)?(sendmailcmd|tocmd|cccmd|headercmd|smtpserver))$/i;
/** Values that start nothing new. */
const TAME = /^(|true|false|yes|no|on|off|0|1|cat|less|more|git-lfs .*)$/i;
/** Whether this setting makes Git run what it names. */
export const namesProgram = (key: string, value: string) => (RUNS.test(key) ? !TAME.test(value) : /^(alias\..+|submodule\..+\.update)$/i.test(key) && value.startsWith("!"));
