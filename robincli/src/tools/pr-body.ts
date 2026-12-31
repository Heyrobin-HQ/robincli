/** The journal, not a filename or the age of a file, tells whether Robin made a pull request description. */
import { hash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import type { Ran, Report } from "./bash.ts";
import { bashPath, standing } from "./bashpath.ts";
import { holdsKeys } from "./claude.ts";
import { deviceOf, farOf, projectRoot, real, within } from "./paths.ts";
import { remotesOf } from "./repo.ts";
import { detectPastedSecrets } from "./secret-detect.ts";
import { hasMark } from "./secrets.ts";

type Part = { path: string; before: { sha: string } | null; after: { sha: string; size: number } | null; link?: unknown; linked?: string; from?: string };
const LIMIT = 128 * 1024;
const drafts = new WeakMap<object, Descriptions>();

export class Descriptions {
  private readonly hashes = new Map<string, string>();
  private session?: string;

  begin(session: string): void {
    this.hashes.clear();
    this.session = session;
  }

  use(rules: object): void {
    drafts.set(rules, this);
  }

  /** Called after a write has landed. A move, an uncertain edit or an intervening change breaks the chain. */
  wrote(session: string, parts: readonly Part[], unsure = false): void {
    if (session !== this.session) return;
    for (const { path, before, after, link, linked, from } of parts) {
      if (unsure || link || linked || from || !after || after.size > LIMIT || (before && this.hashes.get(path) !== before.sha)) {
        this.hashes.delete(path);
      } else if (/\.(md|txt|markdown)$/i.test(path)) this.hashes.set(path, after.sha);
    }
  }

  has(path: string): boolean {
    const sha = this.hashes.get(path);
    if (!sha) return false;
    try {
      const file = lstatSync(path);
      if (!file.isFile() || file.nlink !== 1 || file.size > LIMIT) return false;
      const bytes = readFileSync(path);
      if (hash("sha256", bytes, "hex") !== sha || bytes.includes(0)) return false;
      const text = bytes.toString("utf8");
      return !hasMark(text) && detectPastedSecrets(text).spans.length === 0;
    } catch {
      return false;
    }
  }
}

/** Only the ordinary prompt can be spared. Rules and checks for keys still see the send. */
export function ownDescription(rules: object, root: string, found: Report, ran: Ran): boolean {
  const chat = drafts.get(rules);
  if (!chat || ran.name !== "gh" || ran.args[0] !== "pr" || ran.args[1] !== "create") return false;
  if (!ran.exact || found.ran.length !== 1 || found.writes.length || found.code.length || ran.program || ran.from || ran.fed.length || ran.set.length || ran.stdin === "pipe" || ran.stdin === "file") return false;
  const at = ran.at ?? root;
  if (projectRoot(at) !== root || process.env.GH_REPO || process.env.GH_HOST) return false;
  const remotes = remotesOf(at);
  if (!remotes || remotes.size !== 1 || !remotes.has("origin")) return false;
  const urls = new Set(remotes.get("origin"));
  if (urls.size !== 1 || !/^(?:https:\/\/github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])[\w.-]+\/[\w.-]+\/?$/i.test([...urls][0]!)) return false;
  let file: string | undefined;
  for (let i = 2; i < ran.args.length; i++) {
    const arg = ran.args[i]!;
    if (/^(--draft|-d|--fill|--no-maintainer-edit)$/.test(arg)) continue;
    if (/^(--title|-t|--base|-B)$/.test(arg)) {
      if (!ran.args[++i] || ran.args[i]!.startsWith("-")) return false;
      continue;
    }
    if (file || !/^(--body-file(?:=|$)|-F)/.test(arg)) return false;
    file = arg === "--body-file" || arg === "-F" ? ran.args[++i] : arg.replace(/^(--body-file=|-F=?)/, "");
  }
  if (!file || /[$`*?[\]\0\n]|:\/\//.test(file) || farOf(file) !== undefined) return false;
  const path = bashPath(file, standing(at));
  if (!path || deviceOf(path) !== undefined || farOf(path) !== undefined || /(^|[\\/])\./.test(path) || holdsKeys(path)) return false;
  return real(path) === path && (within(root, path) || within(real(tmpdir()), path) || (process.platform !== "win32" && within("/tmp", path))) && chat.has(path);
}
