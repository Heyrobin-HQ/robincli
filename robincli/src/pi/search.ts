/** Pi's grep and find without the inside of .git, which is hundreds of files that nobody looks for. Whoever names .git gets it. */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { createFindToolDefinition, createGrepToolDefinition, type FindOperations, getAgentDir } from "@earendil-works/pi-coding-agent";
import { projectRoot } from "../tools/commands.ts";

const windows = process.platform === "win32";
const namesGit = (...words: (string | undefined)[]) => words.some((word) => /(^|[\\/])\.git([\\/]|$)/.test(word ?? ""));
/** The fd that comes with us (start.ts). Older ones can't match whole paths on Windows. */
const ownFd = () => join(getAgentDir(), "bin", windows ? "fd.exe" : "fd");

/** Asks fd as Pi does (core/tools/find.js), and leaves .git out. `signal`: Pi ends its own search on Esc, and ours has to as well. */
const glob = (signal: AbortSignal | undefined): FindOperations["glob"] => async (pattern, folder, { limit }) => {
  const wanted = (windows ? pattern.replaceAll("\\", "/") : pattern).replace(/^(?:\.\/)+/, "");
  const isPath = wanted.includes("/");
  const root = (windows ? folder.replaceAll("\\", "/") : folder).replace(/\/+$/, "").replace(/[*?[\]{}]/g, "[$&]");
  const args = ["--color=never", "--hidden", "--exclude", ".git", "--glob", "--max-results", String(limit)];
  if (!existsSync(join(projectRoot(folder), ".git"))) args.push("--no-require-git");
  if (isPath) args.push("--full-path");
  if (isPath && wanted === wanted.toLowerCase()) args.push("--ignore-case");
  const { stdout } = await promisify(execFile)(ownFd(), [...args, "--", isPath && !isAbsolute(wanted) ? `${root}/${wanted}` : wanted, folder], { maxBuffer: 64 * 1024 * 1024, windowsHide: true, ...(signal ? { signal } : {}) });
  return stdout.split(/\r?\n/).filter(Boolean);
};

export function finder(cwd: string): ReturnType<typeof createFindToolDefinition> {
  const all = createFindToolDefinition(cwd);
  const own = (signal: AbortSignal | undefined) => createFindToolDefinition(cwd, { operations: { exists: async (path) => existsSync(path), glob: glob(signal) } });
  return { ...all, execute: (...call) => (namesGit(call[1].pattern, call[1].path) || !existsSync(ownFd()) ? all : own(call[2])).execute(...call) };
}

export function grepper(cwd: string): ReturnType<typeof createGrepToolDefinition> {
  const all = createGrepToolDefinition(cwd);
  return {
    ...all,
    execute: (id, params, ...rest) => {
      // One pattern for file names is all it takes. The others hardly ever fit a file of Git's.
      const isAny = !params.glob || /^[*/]*$/.test(params.glob);
      return all.execute(id, isAny && !namesGit(params.path) ? { ...params, glob: "!.git" } : params, ...rest);
    },
  };
}
