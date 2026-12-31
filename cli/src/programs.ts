/**
 * Where programs are looked for on Windows. A name without a path is looked for in the current folder first there, and
 * that folder may be a stranger's: its git.exe would run as soon as anybody asks for Git. Every entry of a program imports
 * this file before all others.
 */
import { statSync } from "node:fs";
import { isAbsolute, join } from "node:path";

const windows = process.platform === "win32";
/** Node, cmd.exe and whatever they start leave the current folder out while this is set. `where` and the library Pi starts servers with don't. */
if (windows) process.env.NoDefaultCurrentDirectoryInExePath = "1";

/** A program of Windows' own, by its whole path. */
export const ofWindows = (name: string, env: NodeJS.ProcessEnv = process.env): string => join(env.SystemRoot ?? "C:\\Windows", "System32", name);
export const powershellOf = (env?: NodeJS.ProcessEnv): string => ofWindows("WindowsPowerShell\\v1.0\\powershell.exe", env);

const isFile = (path: string): boolean => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

/** The whole path of a program on the PATH. A folder there that isn't named from the root counts as little as the current one. */
export function onPath(name: string, env: NodeJS.ProcessEnv = process.env, isWindows = windows): string | undefined {
  const value = (key: string) => env[Object.keys(env).find((each) => each.toUpperCase() === key) ?? key] ?? "";
  const ends = isWindows ? (value("PATHEXT") || ".COM;.EXE;.BAT;.CMD").split(";") : [""];
  const names = isWindows && ends.some((end) => end && name.toLowerCase().endsWith(end.toLowerCase())) ? [name] : ends.map((end) => name + end.toLowerCase());
  const folders = value("PATH").split(isWindows ? ";" : ":").map((folder) => folder.replace(/^"(.*)"$/, "$1")).filter((folder) => isAbsolute(folder));
  return folders.flatMap((folder) => names.map((each) => join(folder, each))).find(isFile);
}
