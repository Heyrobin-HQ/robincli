/**
 * The files behind `@` and Tab. Pi goes through every link on the way, also through one to another computer, where Windows
 * signs in with the person's name for no more than a look. And it takes the first hundred names it meets, so in a big folder
 * the one that is meant can be missing, and shows none of them before the whole folder is gone through.
 */
import { spawn } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { type AutocompleteItem, CombinedAutocompleteProvider } from "@earendil-works/pi-tui";
import { projectRoot } from "../tools/commands.ts";
import { computerOf, farOf } from "../tools/paths.ts";

const windows = process.platform === "win32";
/** So many names are weighed, and so long is the wait for them. The next letter asks anew. */
const MOST = 5000;
const WAIT_MS = 1500;
const SHOWN = 20;

type Asked = { isQuotedPrefix: boolean; signal: AbortSignal };
type Provider = {
  basePath: string;
  fdPath: string | null;
  scoreEntry(path: string, query: string, isFolder: boolean): number;
  getFuzzyFileSuggestions(query: string, asked: Asked): Promise<AutocompleteItem[]>;
  getFileSuggestions(prefix: string): AutocompleteItem[];
};

const plain = (path: string) => path.replaceAll("\\", "/");
const folderOf = (typed: string, base: string) => (typed.startsWith("~") ? join(homedir(), typed.slice(1)) : typed.startsWith("/") || /^[a-z]:\//i.test(typed) ? typed : join(base, typed));
/** Whether a look there stays on this computer, or on the one where the project itself lies. */
function isNear(path: string, base: string): boolean {
  const far = farOf(path);
  if (far === undefined) return true;
  const home = farOf(base);
  return home !== undefined && computerOf(far) === computerOf(home);
}
function isFolder(path: string, base: string): boolean {
  try {
    return isNear(path, base) && statSync(path).isDirectory();
  } catch {
    return false;
  }
}

const IGNORES = [".gitignore", ".ignore", ".fdignore", ".git", join(".git", "info", "exclude")];
const AGAIN_MS = 10_000;
const led = new Map<string, { until: number; isAway: Promise<boolean> }>();
/** fd opens each ignore file it meets, also through a link. Whether one of them leads to another computer, or nobody knows it in time. */
function ignoresAway(fd: string, folder: string, base: string): Promise<boolean> {
  if (!windows) return Promise.resolve(false);
  const before = led.get(folder);
  if (before && Date.now() < before.until) return before.isAway;
  const look = async (): Promise<boolean> => {
    for (let at = folder, last = ""; at !== last; [last, at] = [at, dirname(at)]) if (IGNORES.some((name) => !isNear(join(at, name), base))) return true;
    return new Promise((done) => {
      let said = "";
      const child = spawn(fd, ["--base-directory", folder, "--no-ignore", "--hidden", "--exclude", ".git", "--color=never", "--type", "l", "--", "^\\.(git|fd)?ignore$"], { stdio: ["ignore", "pipe", "ignore"], windowsHide: true, timeout: WAIT_MS });
      child.stdout.setEncoding("utf8").on("data", (part: string) => (said += part));
      child.on("error", () => done(true));
      child.on("close", (code) => done(code !== 0 || said.split("\n").some((line) => line.trim() !== "" && !isNear(join(folder, line.trim()), base))));
    });
  };
  const isAway = look();
  led.set(folder, { until: Date.now() + AGAIN_MS, isAway });
  return isAway;
}

/** Names below `folder` as fd meets them, folders with a slash at the end. What has come by then counts when the time is up. */
function names(fd: string, folder: string, query: string, signal: AbortSignal, isPlain: boolean, depth?: number): Promise<string[]> {
  const args = ["--base-directory", folder, "--max-results", String(MOST), "--color=never", "--type", "f", "--type", "d", "--hidden", "--exclude", ".git"];
  // Only Windows signs in somewhere for a look. There a link is a name like any other, elsewhere it is gone through as in Pi.
  args.push(...(windows ? ["--type", "l"] : ["--follow"]));
  if (isPlain) args.push("--no-ignore");
  else if (!existsSync(join(projectRoot(folder), ".git"))) args.push("--no-require-git");
  if (depth) args.push("--max-depth", String(depth));
  if (query.includes("/")) args.push("--full-path");
  const words = query.split("/").filter(Boolean).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (words.length) args.push("--", words.join("[\\\\/]") + (query.endsWith("/") ? "[\\\\/]" : ""));
  return new Promise((done) => {
    let said = "";
    const child = spawn(fd, args, { stdio: ["ignore", "pipe", "ignore"], windowsHide: true, signal, timeout: WAIT_MS });
    child.stdout.setEncoding("utf8").on("data", (part: string) => (said += part));
    child.on("error", () => done([]));
    // The last line may be half a name when fd was stopped.
    child.on("close", () => done(said.split("\n").slice(0, -1).map((line) => plain(line.trimEnd()).replace(/^\.\//, "")).filter(Boolean)));
  });
}

async function filesLike(this: Provider, typed: string, { isQuotedPrefix, signal }: Asked): Promise<AutocompleteItem[]> {
  const { basePath, fdPath } = this;
  if (!fdPath || signal.aborted) return [];
  const whole = plain(typed);
  const above = whole.slice(0, whole.lastIndexOf("/") + 1);
  if (above && !isNear(folderOf(above, basePath), basePath)) return [];
  const isInside = above !== "" && isFolder(folderOf(above, basePath), basePath);
  const [start, folder, query] = isInside ? [above, folderOf(above, basePath), whole.slice(above.length)] : ["", basePath, whole];
  const isPlain = await ignoresAway(fdPath, folder, basePath);
  if (signal.aborted) return [];
  const [first, all] = await Promise.all([names(fdPath, folder, query, signal, isPlain, 1), names(fdPath, folder, query, signal, isPlain)]);
  if (signal.aborted) return [];
  return [...new Set([...first, ...all])]
    .map((path) => ({ path, score: query ? this.scoreEntry(path, query, path.endsWith("/")) : 1, depth: path.split("/").filter(Boolean).length }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.depth - b.depth || a.path.length - b.path.length || a.path.localeCompare(b.path))
    .slice(0, SHOWN)
    .map(({ path }) => {
      const name = `${start}${path.replace(/\/$/, "")}`;
      const end = path.endsWith("/") || isFolder(join(folder, path), basePath) ? "/" : "";
      const text = `${name.startsWith("!") ? "./" : ""}${name}${end}`;
      // Keep @ in the finished path so a line range can follow a selection just as it follows a typed name.
      const value = isQuotedPrefix || /[^\p{L}\p{M}\p{N}\p{S}!-~]/u.test(text) || /^\/[^/]+$/.test(text) ? `@"${text}"` : `@${text}`;
      return { value, label: `${basename(name)}${end}`, description: name };
    });
}

/** Puts the two in the place of Pi's. */
export function nearFiles(prototype = CombinedAutocompleteProvider.prototype as unknown as Provider): void {
  prototype.getFuzzyFileSuggestions = filesLike;
  const { getFileSuggestions } = prototype;
  prototype.getFileSuggestions = function (prefix) {
    const typed = plain(prefix.replace(/^@?"?/, ""));
    const isWhole = /(^|\/)$|^~$/.test(typed);
    const folder = folderOf(isWhole ? typed : dirname(typed), this.basePath);
    const begin = isWhole ? "" : basename(typed).toLowerCase();
    if (!isNear(folder, this.basePath)) return [];
    // Pi looks behind each link that fits, to see whether it is a folder. One that leads away stays out of the list then.
    const isAway = (name: string) => name.toLowerCase().startsWith(begin) && !isNear(join(folder, name), this.basePath);
    try {
      if (windows && readdirSync(folder, { withFileTypes: true }).some((entry) => entry.isSymbolicLink() && isAway(entry.name))) return [];
    } catch {
      return [];
    }
    return getFileSuggestions.call(this, prefix);
  };
}
