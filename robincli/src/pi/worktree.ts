/** A second checkout belongs to Git. Keep a receipt for the ones we made, so another folder with that name stays alone. */
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import { CliError, EXIT } from "../../../cli/src/output.ts";
import { CALLED } from "../called.ts";
import { writeWhole } from "../files.ts";
import { visible } from "../tools/claude.ts";
import { projectRoot, real, within } from "../tools/paths.ts";
import { forgetFor } from "../tools/permissions.ts";
import { askGit, leadsAway, mayAsk } from "../tools/repo.ts";
import { isSame, worktreeReceiptPath, worktreeSource } from "../tools/rule-files.ts";
import { keepIn, keyOf, trusted } from "../tools/trust.ts";
import type { Door } from "./door.ts";

const INVALID = "Give the branch a name without spaces or special characters.";
export const WORKTREE_UNSAFE = "I couldn't open a second checkout safely. Check this folder and its Git settings.";
export const WORKTREE_TAKEN = "That checkout belongs to another project or branch. Give this one another name.";
export const WORKTREE_IN_USE = "Another window is opening this checkout. Try again in a moment.";
export const WORKTREE_NOT_HERE = "Start me in a Git repository with at least one commit.";
const LEAVE_LOCK_MS = 2_000;
const namePart = (part: string) => !!part && !/^\.|[. ]$|[<>:"\\|?*\u0000-\u001f]|^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part);

export function validName(name: string): boolean {
  return !/^-|\.{2}|@\{|\s|[\^~[]|\.lock(?:\/|$)|^@$/i.test(name) && name.split("/").every(namePart);
}

export function beneath(home: string, path: string): boolean {
  if (!within(home, path) || path === home) return false;
  let at = home;
  for (const part of relative(home, path).split(sep)) {
    at = join(at, part);
    const file = lstatSync(at, { throwIfNoEntry: false });
    if (file && (!file.isDirectory() || file.isSymbolicLink())) return false;
  }
  return true;
}

export type WorktreeReceipt = { checkout: string; shared: string; source?: string; head: string; ownBranch: boolean; unmerged?: true; pending?: true; windows: number[]; title?: string };
export type WorktreeGit = (where: string, ...args: string[]) => Promise<string | undefined>;
export type BranchLookup =
  | { status: "none" }
  | { status: "found"; name: string; sha: string }
  | { status: "conflict" }
  | { status: "error" };

export function isCaseInsensitiveDir(shared: string): boolean {
  const upper = lstatSync(join(shared, "HEAD"), { bigint: true, throwIfNoEntry: false });
  if (!upper) return process.platform !== "linux";
  const lower = lstatSync(join(shared, "head"), { bigint: true, throwIfNoEntry: false });
  return Boolean(lower && upper.dev === lower.dev && upper.ino === lower.ino);
}

/** Looks up `name` among local branches (loose, packed, or reftable) using the filesystem's case comparison. */
export async function findBranch(runGit: WorktreeGit, root: string, shared: string, name: string): Promise<BranchLookup> {
  const raw = await runGit(root, "for-each-ref", "--format=%(objectname)%09%(refname:short)", "refs/heads");
  if (raw === undefined) return { status: "error" };
  const ignoreCase = isCaseInsensitiveDir(shared);
  const norm = (ref: string) => (ignoreCase ? ref.toLowerCase() : ref);
  const target = norm(name);
  const matches: { name: string; sha: string }[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line) continue;
    const tab = line.indexOf("\t");
    if (tab <= 0) continue;
    const sha = line.slice(0, tab);
    const refName = line.slice(tab + 1);
    const keyed = norm(refName);
    if (keyed === target) matches.push({ name: refName, sha });
    else if (keyed.startsWith(`${target}/`) || target.startsWith(`${keyed}/`)) return { status: "conflict" };
  }
  if (matches.length > 1) return { status: "conflict" };
  return matches.length === 1 ? { status: "found", name: matches[0]!.name, sha: matches[0]!.sha } : { status: "none" };
}

const samePathCase = (value: string) => (process.platform === "linux" ? value : value.toLowerCase());
export const sameCheckout = (one: string, other: string): boolean => samePathCase(one) === samePathCase(other);

export function isCheckoutFor(checkout: string, tree: string): boolean {
  if (!/^#\d+--?\d+$/.test(basename(checkout))) return false;
  return isSame(dirname(checkout), tree);
}

/** Removes only this missing checkout's own `.git/worktrees/<id>` entry without touching other worktrees or moved copies. */
export function pruneOwnWorktreeEntry(shared: string, tree: string): boolean {
  if (existsSync(tree)) return false;
  const adminRoot = join(shared, "worktrees");
  const adminInfo = lstatSync(adminRoot, { throwIfNoEntry: false });
  if (!adminInfo || !adminInfo.isDirectory() || adminInfo.isSymbolicLink()) return false;
  const realAdmin = real(adminRoot);
  let pruned = false;
  try {
    for (const entry of readdirSync(adminRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      const entryDir = join(adminRoot, entry.name);
      const entryInfo = lstatSync(entryDir, { throwIfNoEntry: false });
      if (!entryInfo || !entryInfo.isDirectory() || entryInfo.isSymbolicLink()) continue;
      const gitdirFile = join(entryDir, "gitdir");
      const gitdirInfo = lstatSync(gitdirFile, { throwIfNoEntry: false });
      if (!gitdirInfo || !gitdirInfo.isFile() || gitdirInfo.isSymbolicLink() || gitdirInfo.size > 4096) continue;
      let raw: string;
      try {
        raw = readFileSync(gitdirFile, "utf8").trim();
      } catch {
        continue;
      }
      if (!raw) continue;
      const targetGitFile = resolve(entryDir, raw);
      if (basename(targetGitFile) !== ".git" || !isSame(dirname(targetGitFile), tree) || existsSync(targetGitFile)) continue;
      const realEntry = real(entryDir);
      if (!within(realAdmin, realEntry) || realEntry === realAdmin) continue;
      rmSync(entryDir, { recursive: true, force: true });
      pruned = true;
    }
  } catch {
    return pruned;
  }
  return pruned;
}

export async function isCleanWorktree(runGit: WorktreeGit, tree: string, expectedHead: string): Promise<boolean> {
  const currentHead = await runGit(tree, "rev-parse", "--verify", "HEAD");
  if (!currentHead || currentHead.toLowerCase() !== expectedHead.toLowerCase()) return false;
  const tracked = await runGit(tree, "ls-files", "-v", "-z");
  if (tracked === undefined || tracked.split("\0").some((line) => line && !line.startsWith("H "))) return false;
  const status = await runGit(tree, "status", "--porcelain", "-z", "--ignored", "--untracked-files=all", "--ignore-submodules=none");
  return status === "";
}
export const worktreeGit: WorktreeGit = async (where: string, ...args: string[]) => (await askGit(where, args, 30_000))?.trimEnd();
export const worktreeAlive = (pid: number) => {
  try {
    return Number.isSafeInteger(pid) && pid > 0 && process.kill(pid, 0);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
};

export type WorktreeSlot = {
  from: string;
  root: string;
  shared: string;
  tree: string;
  receipts: string;
  record: string;
  lock: string;
  hold: () => void;
  receipt: () => WorktreeReceipt | undefined;
  here: () => Promise<boolean>;
  write: (saved: WorktreeReceipt) => void;
  forget: () => void;
  makeLeave: () => () => Promise<void>;
};

export async function prepareWorktreeSlot(
  home: string,
  name: string,
  trust: boolean,
  room: () => Promise<Door | undefined>,
  options: { git?: WorktreeGit; beforeLeave?: () => Promise<boolean> } = {},
): Promise<WorktreeSlot> {
  const runGit = options.git ?? worktreeGit;
  const from = process.cwd();
  if (!validName(name)) throw new CliError(INVALID, EXIT.usage);
  if (await leadsAway(from)) throw new CliError(WORKTREE_UNSAFE);
  const root = projectRoot(from);
  keepIn(new ProjectTrustStore(join(home, "agent")));
  if (!trust && !trusted(root)) {
    const door = await room();
    if (!door) throw new CliError(`If you know who made this folder, run ${CALLED} with --trust.`, 5);
    const answer = await door.ask({ title: `Do you know who made ${visible(root)}? I need to check out its files.`, choices: [{ id: "no", label: "Don't" }, { id: "yes", label: "I know it" }] });
    if (answer !== "yes") throw new CliError("I left the folder as it was.");
  }
  const source = await mayAsk(root);
  if (source.verdict !== "yes") throw new CliError(source.verdict === "none" ? WORKTREE_NOT_HERE : WORKTREE_UNSAFE);
  const repo = basename(root);
  if (!namePart(repo) || !within(root, from) || within(root, home)) throw new CliError(WORKTREE_UNSAFE);
  const tree = join(home, "worktrees", repo, ...name.split("/"));
  const receipts = join(home, "worktrees", ".open");
  if (!beneath(home, tree) || !beneath(home, receipts)) throw new CliError(WORKTREE_TAKEN);
  const record = worktreeReceiptPath(home, tree);
  const lock = record + ".lock";
  const shared = real(source.shared);
  const tryHold = (): boolean => {
    mkdirSync(receipts, { recursive: true, mode: 0o700 });
    for (let attempt = 0; attempt < 2; attempt++) {
      // A crash during checkout or cleanup must not block the branch forever. Never break a live lock.
      const previous = lstatSync(lock, { throwIfNoEntry: false });
      if (previous) {
        if (!previous.isFile() || previous.nlink !== 1 || previous.size > 12) return false;
        let raw: string;
        try {
          raw = readFileSync(lock, "utf8");
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
          return false;
        }
        const pid = Number(raw);
        if (!Number.isSafeInteger(pid) || pid <= 0 || worktreeAlive(pid)) return false;
        try {
          unlinkSync(lock);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
          return false;
        }
      }
      try {
        writeFileSync(lock, String(process.pid), { flag: "wx", mode: 0o600 });
        return true;
      } catch {
        return false;
      }
    }
    return false;
  };
  const hold = () => {
    if (!tryHold()) throw new CliError(WORKTREE_IN_USE);
  };
  const waitHold = async (maxMs = LEAVE_LOCK_MS): Promise<boolean> => {
    const deadline = performance.now() + maxMs;
    while (!tryHold()) {
      const remaining = deadline - performance.now();
      if (remaining <= 0) return false;
      await new Promise((done) => setTimeout(done, Math.min(20, remaining)));
    }
    return true;
  };
  const receipt = (): WorktreeReceipt | undefined => {
    const info = lstatSync(record, { throwIfNoEntry: false });
    if (!info) return;
    if (!info.isFile() || info.nlink !== 1 || info.size > 16_384) throw new CliError(WORKTREE_TAKEN);
    let raw: string;
    try {
      raw = readFileSync(record, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw new CliError(WORKTREE_TAKEN);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new CliError(WORKTREE_TAKEN);
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new CliError(WORKTREE_TAKEN);
    const saved = parsed as Record<string, unknown>;
    if (
      typeof saved.checkout !== "string"
      || !Array.isArray(saved.windows)
      || !saved.windows.every((pid) => typeof pid === "number")
      || saved.shared !== shared
      || typeof saved.head !== "string"
      || !/^[a-f0-9]{40,64}$/.test(saved.head)
      || typeof saved.ownBranch !== "boolean"
      || (saved.source !== undefined && typeof saved.source !== "string")
      || (saved.title !== undefined && typeof saved.title !== "string")
    ) {
      throw new CliError(WORKTREE_TAKEN);
    }
    return saved as WorktreeReceipt;
  };
  const ignoreCase = isCaseInsensitiveDir(shared);
  const sameRef = (a: string, b: string) => (ignoreCase ? a.toLowerCase() === b.toLowerCase() : a === b);
  const here = async () => {
    const other = await mayAsk(tree);
    const sym = await runGit(tree, "symbolic-ref", "HEAD");
    return other.verdict === "yes" && real(other.shared) === shared && projectRoot(tree) === real(tree) && sym !== undefined && sameRef(sym, `refs/heads/${name}`);
  };
  const write = (saved: WorktreeReceipt) => writeWhole(record, JSON.stringify(saved));
  const finish = async () => {
    try { process.chdir(from); } catch {}
    if (!beneath(home, tree) || !beneath(home, receipts)) return;
    if (!(await waitHold())) return;
    try {
      const saved = receipt();
      if (!saved || saved.pending || !existsSync(tree) || !sameCheckout(saved.checkout, keyOf(tree))) return;
      saved.windows = saved.windows.filter((pid) => pid !== process.pid && worktreeAlive(pid));
      write(saved);
      if (saved.windows.length || !(await here())) return;
      if (options.beforeLeave && !(await options.beforeLeave())) return;
      if (!(await isCleanWorktree(runGit, tree, saved.head))) return;
      if ((await runGit(root, "worktree", "remove", "--", tree)) === undefined) return;
      try { unlinkSync(record); } catch {}
      if (saved.ownBranch) {
        const found = await findBranch(runGit, root, shared, name);
        if (found.status === "found" && found.name === name && found.sha.toLowerCase() === saved.head.toLowerCase()) {
          if (saved.unmerged) await runGit(root, "update-ref", "-d", `refs/heads/${name}`, saved.head);
          else await runGit(root, "branch", "-d", "--", name);
        }
      }
    } finally {
      try { unlinkSync(lock); } catch {}
    }
  };
  let leaving: Promise<void> | undefined;
  return {
    from,
    root,
    shared,
    tree,
    receipts,
    record,
    lock,
    hold,
    receipt,
    here,
    write,
    forget: () => { forgetFor(tree); },
    makeLeave: () => () => leaving ??= finish().catch(() => undefined),
  };
}

/** The guard for Git runs again at exit. An unanswered question about the files always leaves the checkout in place. */
export async function openWorktree(home: string, name: string, trust: boolean, room: () => Promise<Door | undefined>) {
  const slot = await prepareWorktreeSlot(home, name, trust, room);
  const { root, shared, tree, lock, hold, receipt, here, write } = slot;
  hold();
  let known = trust;
  try {
    let saved = receipt();
    if (existsSync(tree)) {
      if (saved?.pending && saved.windows.some(worktreeAlive)) throw new CliError(WORKTREE_IN_USE);
      if (!saved || saved.pending || !sameCheckout(saved.checkout, keyOf(tree)) || !(await here())) throw new CliError(WORKTREE_TAKEN);
      saved.source ??= worktreeSource(root, home) ?? root;
    } else {
      if (saved?.windows.some(worktreeAlive)) throw new CliError(WORKTREE_IN_USE);
      if (saved?.pending) throw new CliError(WORKTREE_TAKEN);
      if (saved && !isCheckoutFor(saved.checkout, tree)) throw new CliError(WORKTREE_TAKEN);
      if (!await worktreeGit(root, "check-ref-format", "--branch", name)) throw new CliError(INVALID, EXIT.usage);
      if (!await worktreeGit(root, "rev-parse", "--verify", "HEAD")) throw new CliError(WORKTREE_NOT_HERE);
      let keepHead: string | undefined;
      let keepOwnBranch: boolean | undefined;
      if (saved) {
        const pruned = pruneOwnWorktreeEntry(shared, tree);
        const existing = await findBranch(worktreeGit, root, shared, name);
        if (existing.status === "error") throw new CliError(WORKTREE_UNSAFE);
        if (existing.status === "conflict") throw new CliError(WORKTREE_TAKEN);
        if (existing.status === "found") {
          if (existing.sha.toLowerCase() !== saved.head.toLowerCase()) {
            keepHead = saved.head;
            keepOwnBranch = saved.ownBranch;
          } else if (saved.ownBranch && pruned) {
            await worktreeGit(root, "update-ref", "-d", `refs/heads/${existing.name}`, saved.head);
          }
        }
      }
      const found = await findBranch(worktreeGit, root, shared, name);
      if (found.status === "error") throw new CliError(WORKTREE_UNSAFE);
      if (found.status === "conflict") throw new CliError(WORKTREE_TAKEN);
      const ownBranch = found.status === "none";
      const branch = ownBranch ? ["--no-track", "-b", name, "--", tree, "HEAD"] : ["--", tree, found.name];
      slot.forget();
      if (await worktreeGit(root, "worktree", "add", ...branch) === undefined) throw new CliError("I couldn't check out that branch. See where it is open with git worktree list.");
      if (!beneath(home, tree) || !(await here())) throw new CliError(WORKTREE_UNSAFE);
      const head = await worktreeGit(tree, "rev-parse", "--verify", "HEAD");
      if (!head) throw new CliError(WORKTREE_UNSAFE);
      saved = {
        checkout: keyOf(tree),
        shared,
        source: worktreeSource(root, home) ?? root,
        head: keepHead ?? head,
        ownBranch: keepOwnBranch ?? ownBranch,
        windows: [],
      };
      // An existing branch may have come from somebody else. Only a fresh copy of the trusted HEAD is known.
      known ||= ownBranch;
    }
    saved.windows = [...saved.windows.filter(worktreeAlive), process.pid];
    write(saved);
    process.chdir(tree);
  } finally {
    unlinkSync(lock);
  }
  return { known, leave: slot.makeLeave() };
}
