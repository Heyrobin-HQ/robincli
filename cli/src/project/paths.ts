/**
 * Paths the agent names, and what it may see. A path is relative, POSIX, with no parent or current segments and no
 * drive (desktop/renderer/src/lib/paths.ts). What it may see follows the desktop app's filter
 * (desktop/renderer/src/lib/agent-filter.ts): no build output, no secrets, and none of the tool folders the app hides.
 */
import { isSecretPath } from "../files.ts";

export function normalizePath(input: unknown): string | null {
  if (typeof input !== "string") return null;
  let path = input.trim().replace(/\\/g, "/");
  while (path.startsWith("./")) path = path.slice(2);
  path = path.replace(/\/{2,}/g, "/").replace(/\/$/, "");
  if (!path || path.startsWith("/") || /^[A-Za-z]:/.test(path)) return null;
  if (path.split("/").some((segment) => segment === ".." || segment === ".")) return null;
  if (/[\p{Cc}]/u.test(path)) return null;
  return path.length <= 1024 ? path : null;
}

/** Whether `path` is `dir` or inside it; "" is the project. */
export const isUnder = (path: string, dir: string) => !dir || path === dir || path.startsWith(`${dir}/`);
export const baseOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
export const dirOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

/** Build output: it comes from the source, so the agent works on the source. */
export const OUTPUT_DIRS: ReadonlySet<string> = new Set(["dist", "build", "out", "coverage", "target"]);
/** Tool and dependency folders: never listed, read or written. */
export const HIDDEN_DIRS: ReadonlySet<string> = new Set([
  ".git", ".hg", ".svn", "node_modules", ".pnpm-store", ".yarn", "bower_components", "__pycache__", ".venv", "venv",
  ".tox", ".mypy_cache", ".pytest_cache", ".ruff_cache", ".next", ".nuxt", ".svelte-kit", ".turbo", ".cache",
  ".parcel-cache", ".gradle", ".idea", ".vscode", ".ssh", ".gnupg", ".aws",
]);

/** Whether the agent may touch `path` (a file or a folder). */
export function isAgentVisible(path: string): boolean {
  const segments = path.split("/");
  if (segments.some((segment) => OUTPUT_DIRS.has(segment) || HIDDEN_DIRS.has(segment))) return false;
  return !isSecretPath(path);
}
