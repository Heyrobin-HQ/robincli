/**
 * The project's file tree as a Work turn sends it (`work.tree`): paths and sizes, never contents, under 6,000
 * characters, deep folders collapsed to counts. The same summary as web/src/lib/work/prompt.ts treeSummary.
 */
import type { Entry } from "./workspace.ts";
import { dirOf } from "./paths.ts";

export const WORK_TREE_CHARS = 6_000;
export const WORK_NAME_CHARS = 80;

export function sizeLabel(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  const [value, unit] = bytes < 1_000_000 ? [bytes / 1000, "KB"] : [bytes / 1_000_000, "MB"];
  return `${value.toLocaleString("en-US", { maximumFractionDigits: 1 })} ${unit}`;
}

const plural = (count: number) => `${count} file${count === 1 ? "" : "s"}`;
const depthOf = (folder: string) => (folder ? folder.split("/").length : 0);

function listing(files: readonly Entry[], folders: readonly string[], depth: number): string[] {
  const lines: [string, string][] = [];
  const collapsed = new Map<string, { count: number; bytes: number }>();
  for (const file of files) {
    const dir = dirOf(file.path);
    if (depthOf(dir) < depth) {
      lines.push([file.path, `${file.path} (${sizeLabel(file.size)})`]);
      continue;
    }
    const top = dir.split("/").slice(0, depth).join("/");
    const entry = collapsed.get(top) ?? { count: 0, bytes: 0 };
    entry.count += 1;
    entry.bytes += file.size;
    collapsed.set(top, entry);
  }
  for (const [folder, entry] of collapsed) lines.push([`${folder}/`, `${folder}/ (${plural(entry.count)}, ${sizeLabel(entry.bytes)})`]);
  for (const folder of folders) if (depthOf(folder) <= depth) lines.push([`${folder}/`, `${folder}/ (empty)`]);
  return lines.sort((a, b) => a[0].localeCompare(b[0])).map(([, line]) => line);
}

export function treeSummary(entries: readonly Entry[], truncated = false, maxChars = WORK_TREE_CHARS): string {
  const files = entries.filter((entry) => entry.kind === "file");
  const folders = entries.filter((entry) => entry.kind === "dir").map((entry) => entry.path);
  if (!files.length && !folders.length) return "(no files yet)";
  const note = truncated ? "\n(the project has more files than were listed; list_files shows a folder)" : "";
  const full = listing(files, folders, Infinity).join("\n") + note;
  if (full.length <= maxChars) return full;
  const total = files.reduce((sum, file) => sum + file.size, 0);
  const head = `${plural(files.length)}${truncated ? "+" : ""}, ${sizeLabel(total)}; deeper folders are shown as counts (list_files shows them).`;
  const deepest = Math.max(1, ...files.map((file) => depthOf(dirOf(file.path))));
  for (let depth = deepest; depth >= 1; depth -= 1) {
    const text = `${head}\n${listing(files, folders, depth).join("\n")}`;
    if (text.length <= maxChars) return text;
  }
  const lines = listing(files, folders, 1);
  const kept: string[] = [head];
  let used = head.length;
  for (const line of lines) {
    if (used + line.length + 1 > maxChars - 40) break;
    kept.push(line);
    used += line.length + 1;
  }
  return `${kept.join("\n")}\n… and ${lines.length - (kept.length - 1)} more files and folders`;
}
