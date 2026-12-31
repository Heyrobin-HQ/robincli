/**
 * Pointing Claude Code and Codex at HeyRobin, and undoing it. Pure: each takes a settings file's text (null when it
 * does not exist) and returns the new text plus what it replaced, so uninstall can put the file back exactly as it
 * was, or, when the person edited it since, take out only what setup put in.
 *
 *   Claude Code   ~/.claude/settings.json (CLAUDE_CONFIG_DIR): three variables in its "env" block.
 *   Codex         ~/.codex/config.toml (CODEX_HOME): three top-level keys and a [model_providers.heyrobin] table, each
 *                 between marker comments.
 */

export const CLAUDE_VARS = ["ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY"] as const;

type Json = Record<string, unknown>;

function parseObject(text: string | null, file: string): Json {
  if (text === null || !text.trim()) return {};
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(`${file} is not valid JSON, so it was left alone. Fix it, then run this again.`);
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${file} does not hold a JSON object, so it was left alone.`);
  return value as Json;
}

const eol = (text: string | null) => (text?.includes("\r\n") ? "\r\n" : "\n");

/** Claude Code's settings with HeyRobin's three variables set; `previous` is what each held before (null: unset). */
export function applyClaude(text: string | null, origin: string, key: string, file = "settings.json"): { text: string; previous: Record<string, string | null> } {
  const settings = parseObject(text, file);
  const env = settings.env && typeof settings.env === "object" && !Array.isArray(settings.env) ? { ...(settings.env as Json) } : {};
  const previous: Record<string, string | null> = {};
  for (const name of CLAUDE_VARS) previous[name] = typeof env[name] === "string" ? (env[name] as string) : null;
  env.ANTHROPIC_BASE_URL = origin;
  env.ANTHROPIC_AUTH_TOKEN = key;
  env.CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY = "1";
  const out = JSON.stringify({ ...settings, env }, null, 2).replace(/\n/g, eol(text));
  return { text: `${out}${eol(text)}`, previous };
}

/** The settings without setup's variables, the earlier values back. Null when nothing is left of a file setup made. */
export function restoreClaude(current: string | null, previous: Record<string, string | null>, existed: boolean, file = "settings.json"): string | null {
  if (current === null) return null;
  const settings = parseObject(current, file);
  const env = settings.env && typeof settings.env === "object" && !Array.isArray(settings.env) ? { ...(settings.env as Json) } : {};
  for (const name of CLAUDE_VARS) {
    const before = previous[name] ?? null;
    if (before === null) delete env[name];
    else env[name] = before;
  }
  const next: Json = { ...settings, env };
  if (!Object.keys(env).length) delete next.env;
  if (!existed && !Object.keys(next).length) return null;
  return `${JSON.stringify(next, null, 2).replace(/\n/g, eol(current))}${eol(current)}`;
}

const BEGIN = "# heyrobin setup: begin";
const END = "# heyrobin setup: end";
const TOP_KEYS = ["model", "model_provider", "web_search"] as const;
const isHeader = (line: string) => /^\s*\[/.test(line);
const TABLE = /^\s*\[\s*model_providers\s*\.\s*"?heyrobin"?\s*\]\s*(#.*)?$/;
const quote = (value: string) => `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

export type CodexPrevious = { top: string[]; table: string[] };

/** Codex's config with HeyRobin as the provider; `previous` holds the lines it took out (top-level keys, an old table). */
export function applyCodex(text: string | null, base: string, key: string, model: string): { text: string; previous: CodexPrevious } {
  const nl = eol(text);
  const lines = text === null || text === "" ? [] : text.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
  if (lines.includes(BEGIN)) throw new Error("config.toml already has a HeyRobin setup block. Run robin setup uninstall codex first.");
  const firstTable = lines.findIndex(isHeader);
  const topEnd = firstTable < 0 ? lines.length : firstTable;
  const previous: CodexPrevious = { top: [], table: [] };
  const kept: string[] = [];
  lines.forEach((line, i) => {
    if (i < topEnd && TOP_KEYS.some((name) => new RegExp(`^\\s*${name}\\s*=`).test(line))) previous.top.push(line);
    else kept.push(line);
  });
  // A [model_providers.heyrobin] table written by hand from the docs: taken out whole, to come back on uninstall.
  const start = kept.findIndex((line) => TABLE.test(line));
  if (start >= 0) {
    let end = start + 1;
    while (end < kept.length && !isHeader(kept[end]!)) end += 1;
    previous.table = kept.splice(start, end - start);
  }
  const top = [BEGIN, `model = ${quote(model)}`, 'model_provider = "heyrobin"', 'web_search = "disabled"', END];
  const table = [BEGIN, "[model_providers.heyrobin]", 'name = "HeyRobin"', `base_url = ${quote(base)}`, 'wire_api = "responses"', `http_headers = { Authorization = ${quote(`Bearer ${key}`)} }`, END];
  while (kept.length && kept.at(-1)!.trim() === "") kept.pop();
  const out = [...top, ...(kept.length ? ["", ...kept] : []), "", ...table];
  return { text: `${out.join(nl)}${nl}`, previous };
}

/** The config without setup's blocks, the lines it took out back in place. Null when nothing is left of a file setup made. */
export function restoreCodex(current: string | null, previous: CodexPrevious, existed: boolean): string | null {
  if (current === null) return null;
  const nl = eol(current);
  const lines = current.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
  const out: string[] = [];
  let inside = false;
  let after = false;
  for (const line of lines) {
    if (line === BEGIN) inside = true;
    else if (line === END) [inside, after] = [false, true];
    else if (!inside) {
      // The blank line that sat between a removed block and its neighbour goes with it.
      if (!(after && line.trim() === "" && out.at(-1)?.trim() === "")) out.push(line);
      after = false;
    }
  }
  while (out.length && out[0]!.trim() === "") out.shift();
  while (out.length && out.at(-1)!.trim() === "") out.pop();
  const rebuilt = [...previous.top, ...out];
  if (previous.table.length) rebuilt.push(...(rebuilt.length ? [""] : []), ...previous.table);
  if (!existed && !rebuilt.some((line) => line.trim())) return null;
  return `${rebuilt.join(nl)}${nl}`;
}
