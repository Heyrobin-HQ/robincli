/**
 * robin setup: points Claude Code or Codex at HeyRobin with a key of its own, and takes it back out.
 *
 *   robin setup                          what is set up
 *   robin setup claude-code | codex      create a scoped key and write the tool's user settings
 *   robin setup uninstall [tool]         put the settings back as they were and revoke the key
 *
 * Each setup records, owner-only in HEYROBIN_HOME/coding-tools.json, the key's id, the settings file as it was and as
 * setup wrote it. Uninstall puts the file back byte for byte when nobody touched it since, and otherwise takes out only
 * what setup added. A project's own settings are never touched: these tools read a key only from user settings.
 */
import { readFile, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Args } from "../args.ts";
import { heyrobinHome, writePrivateFile } from "../config.ts";
import type { Ctx } from "../http.ts";
import type { Io } from "../io.ts";
import { createKey, revokeKey } from "../keys.ts";
import { CliError, EXIT, dollars } from "../output.ts";
import { applyClaude, applyCodex, type CodexPrevious, restoreClaude, restoreCodex } from "../tools/coding.ts";

const TOOLS = {
  "claude-code": { name: "Claude Code", file: (io: Io) => join(io.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "settings.json") },
  codex: { name: "Codex", file: (io: Io) => join(io.env.CODEX_HOME || join(homedir(), ".codex"), "config.toml") },
} as const;
type Tool = keyof typeof TOOLS;

type Installed = {
  tool: Tool;
  server: string;
  keyId: string;
  keyMasked: string;
  path: string;
  /** The file before setup, null when there was none. */
  original: string | null;
  /** The file as setup left it: unchanged since means uninstall can put `original` back exactly. */
  written: string;
  previous: Record<string, string | null> | CodexPrevious;
  at: string;
};
type Setups = Partial<Record<Tool, Installed>>;

const MODEL = /^[A-Za-z0-9._:/\-[\]]{1,200}$/;
const CODEX_MODEL = "openai/gpt-5.3-codex";

const recordPath = (io: Io) => join(heyrobinHome(io), "coding-tools.json");

async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function readRecord(io: Io): Promise<Setups> {
  const text = await readText(recordPath(io));
  if (!text) return {};
  try {
    return JSON.parse(text) as Setups;
  } catch {
    throw new CliError(`${recordPath(io)} is not valid JSON. Fix it or delete it.`, EXIT.usage);
  }
}

const writeRecord = (io: Io, record: Setups) => writePrivateFile(recordPath(io), `${JSON.stringify(record, null, 2)}\n`);

async function writeSettings(path: string, text: string | null): Promise<void> {
  if (text === null) await rm(path, { force: true });
  else await writePrivateFile(path, text);
}

function toolOf(name: string | undefined): Tool {
  if (name === "claude-code" || name === "claude") return "claude-code";
  if (name === "codex") return "codex";
  throw new CliError("Name the tool: robin setup claude-code, or robin setup codex.", EXIT.usage);
}

async function install(ctx: Ctx, tool: Tool, args: Args): Promise<number> {
  const io = ctx.io;
  if (!ctx.session) throw new CliError(`Setting up a tool creates a key, which needs a signed-in session. Run ${ctx.app.command} login.`, EXIT.auth);
  const record = await readRecord(io);
  if (record[tool]) throw new CliError(`${TOOLS[tool].name} is already set up (key ${record[tool]!.keyMasked}). To redo it: robin setup uninstall ${tool}`, EXIT.usage);
  const model = args.model && args.model !== "auto" ? args.model : CODEX_MODEL;
  if (tool === "codex" && !MODEL.test(model)) throw new CliError("That model id has characters a model id doesn't.", EXIT.usage);
  const path = TOOLS[tool].file(io);
  const original = await readText(path);
  const origin = new URL(ctx.server).origin;
  // Check the file can be changed before a key exists, so a bad file leaves no stray key behind.
  const probe = "sk-robin-probeprobeprobeprobeprobe";
  try {
    if (tool === "claude-code") applyClaude(original, origin, probe, path);
    else applyCodex(original, `${origin}/v1`, probe, model);
  } catch (error) {
    throw new CliError(error instanceof Error ? error.message : String(error), EXIT.usage);
  }
  const date = new Date(io.now()).toISOString().slice(0, 10);
  const { key, row } = await createKey(ctx, `${TOOLS[tool].name} · robin setup ${date}`, args.limit ?? "10", args.days ?? null);
  const applied = tool === "claude-code" ? applyClaude(original, origin, key, path) : applyCodex(original, `${origin}/v1`, key, model);
  try {
    await writeSettings(path, applied.text);
    await writeRecord(io, { ...record, [tool]: { tool, server: ctx.server, keyId: row.id, keyMasked: row.masked, path, original, written: applied.text, previous: applied.previous, at: new Date(io.now()).toISOString() } });
  } catch (error) {
    await writeSettings(path, original).catch(() => undefined);
    await revokeKey(ctx, row.id).catch(() => false);
    throw error;
  }
  const out = (text: string) => io.stdout.write(`${text}\n`);
  out(`${TOOLS[tool].name} now runs on HeyRobin with its own key ${row.masked} (limit ${row.creditLimit === null ? "none" : dollars(row.creditLimit)}${args.days ? `, expires in ${args.days} days` : ""}).`);
  out(`  Wrote ${path}${original === null ? " (new file)" : "; what it held before is kept for uninstall"}.`);
  if (tool === "claude-code") out("  Start claude. If you were signed in to an Anthropic account there, run /logout once so it uses this key.");
  else out(`  Start codex (model ${model}; change it with codex -m <id>).`);
  out(`  Undo it: robin setup uninstall ${tool}`);
  return EXIT.ok;
}

async function uninstall(ctx: Ctx, which: string | undefined): Promise<number> {
  const io = ctx.io;
  const record = await readRecord(io);
  const tools = which ? [toolOf(which)] : (Object.keys(record) as Tool[]);
  if (!tools.length || tools.every((tool) => !record[tool])) {
    io.stdout.write(which ? `${TOOLS[toolOf(which)].name} was not set up by HeyRobin.\n` : "Nothing was set up by HeyRobin.\n");
    return EXIT.ok;
  }
  let failed = false;
  for (const tool of tools) {
    const entry = record[tool];
    if (!entry) continue;
    const current = await readText(entry.path);
    let next: string | null;
    if (current === entry.written) next = entry.original;
    else if (tool === "claude-code") next = restoreClaude(current, entry.previous as Record<string, string | null>, entry.original !== null, entry.path);
    else next = restoreCodex(current, entry.previous as CodexPrevious, entry.original !== null);
    await writeSettings(entry.path, next);
    delete record[tool];
    await writeRecord(io, record);
    const revoked = ctx.session ? await revokeKey(ctx, entry.keyId).catch(() => false) : false;
    io.stdout.write(`${TOOLS[tool].name}: ${current === entry.written ? "settings put back as they were" : "setup's lines taken out, your later changes kept"} (${entry.path}).\n`);
    if (revoked) io.stdout.write(`  Revoked key ${entry.keyMasked}.\n`);
    else {
      failed = true;
      io.stdout.write(`  Could not revoke key ${entry.keyMasked} (${ctx.session ? "the server refused" : "not signed in"}). Revoke it with robin keys revoke ${entry.keyId}, or on the Developers page.\n`);
    }
  }
  return failed ? EXIT.failed : EXIT.ok;
}

export async function setupToolsCommand(ctx: Ctx, args: Args): Promise<number> {
  const [action, tool] = args.rest;
  if (action === "uninstall" || action === "remove") return uninstall(ctx, tool);
  if (action && action !== "status") return install(ctx, toolOf(action), args);
  const record = await readRecord(ctx.io);
  for (const name of Object.keys(TOOLS) as Tool[]) {
    const entry = record[name];
    ctx.io.stdout.write(entry ? `${TOOLS[name].name}: set up ${entry.at.slice(0, 10)} with key ${entry.keyMasked} (${entry.path})\n` : `${TOOLS[name].name}: not set up. robin setup ${name}\n`);
  }
  return EXIT.ok;
}
