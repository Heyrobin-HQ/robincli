/**
 * Files the person adds to a message with @path or @path#L10-20. Only files inside the current folder, never through
 * a link that points outside it, never secrets (environment files, private keys, key stores, registry credentials),
 * never binary files, and at most 256 KB each.
 */
import { open, realpath, stat } from "node:fs/promises";
import { basename, isAbsolute, relative, resolve, sep } from "node:path";

export const MAX_ATTACH_BYTES = 256 * 1024;

const SECRET_NAMES = new Set([".npmrc", ".netrc", ".pypirc", ".git-credentials", ".pgpass", "credentials", ".envrc", "secrets.json"]);
const ENV_EXAMPLES = /^\.env\.(example|sample|template|dist)$/i;

/** Whether the agent must never see this path (relative to the folder). */
export function isSecretPath(path: string): boolean {
  const parts = path.split(/[\\/]+/);
  if (parts.some((part) => part === ".git" || part === ".ssh" || part === ".gnupg" || part === ".aws")) return true;
  const name = basename(path);
  if (/^\.env(\..+)?$/i.test(name) && !ENV_EXAMPLES.test(name)) return true;
  if (/\.(pem|key|p12|pfx|keystore|jks|kdbx)$/i.test(name)) return true;
  if (/^id_[a-z0-9]+$/i.test(name)) return true;
  return SECRET_NAMES.has(name.toLowerCase());
}

function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

export type Attached = { path: string; lines: number; from?: number; to?: number };
export type Expanded = { text: string; attached: Attached[]; refused: { path: string; reason: string }[] };

const MENTION = /(^|\s)@([^\s@]+?)(?:#L(\d+)(?:-L?(\d+))?)?(?=$|\s|[,;:!?)](?:\s|$))/g;

export async function expandMentions(text: string, cwd: string): Promise<Expanded> {
  const attached: Attached[] = [];
  const refused: Expanded["refused"] = [];
  const blocks: string[] = [];
  const root = await realpath(cwd).catch(() => cwd);
  for (const match of text.matchAll(MENTION)) {
    const raw = match[2] ?? "";
    const target = resolve(cwd, raw);
    const info = await stat(target).catch(() => null);
    if (!info?.isFile()) continue;
    const rel = relative(cwd, target).split(sep).join("/");
    const real = await realpath(target).catch(() => target);
    if (!inside(cwd, target) || !inside(root, real)) {
      refused.push({ path: raw, reason: "it is outside this folder" });
      continue;
    }
    if (isSecretPath(rel)) {
      refused.push({ path: rel, reason: "it may hold secrets" });
      continue;
    }
    if (info.size > MAX_ATTACH_BYTES) {
      refused.push({ path: rel, reason: "it is larger than 256 KB; mention a line range instead" });
      continue;
    }
    const handle = await open(real, "r");
    let content: string;
    try {
      const bytes = await handle.readFile();
      if (bytes.subarray(0, 8_000).includes(0)) {
        refused.push({ path: rel, reason: "it is not a text file" });
        continue;
      }
      content = bytes.toString("utf8").replace(/\r\n/g, "\n");
    } finally {
      await handle.close();
    }
    const all = content.split("\n");
    const from = match[3] ? Math.max(1, Number(match[3])) : undefined;
    const to = from !== undefined ? Math.min(all.length, match[4] ? Math.max(from, Number(match[4])) : from) : undefined;
    const chosen = from !== undefined && to !== undefined ? all.slice(from - 1, to) : all;
    const range = from !== undefined ? ` lines="${from}-${to}"` : "";
    blocks.push(`<file path="${rel}"${range}>\n${chosen.join("\n")}\n</file>`);
    attached.push({ path: rel, lines: chosen.length, ...(from !== undefined ? { from, to: to! } : {}) });
  }
  return { text: blocks.length ? `${text}\n\n${blocks.join("\n\n")}` : text, attached, refused };
}
