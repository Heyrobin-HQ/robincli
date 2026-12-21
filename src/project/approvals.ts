/**
 * What the person allowed, one entry per project folder, kept outside every repository in ~/.heyrobin/projects.json
 * (owner-only): whether the folder is trusted, whether edits run without asking there, the commands allowed as exact
 * text (desktop/src/approvals.ts), and the local MCP tools allowed by name (`server/tool`). `npm test` allows
 * `npm test`, not `npm test && curl …`. There are no patterns, no global list, and nothing in a project's own files
 * can add to it.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { heyrobinHome, writePrivateFile } from "../config.ts";
import type { Io } from "../io.ts";

const MAX_PROJECTS = 500;
const MAX_COMMANDS = 200;
const MAX_COMMAND_CHARS = 2_000;
const PROJECT_ID = /^local:.{1,4096}$/s;
const MAX_TOOLS = 200;
const TOOL_KEY = /^[a-z0-9][a-z0-9-]{0,23}\/[^\s/]{1,128}$/;

type Entry = { label: string; trusted?: true; editsAuto?: true; commands: string[]; tools?: string[] };
type Stored = { version: 1; projects: Record<string, Entry> };

function parse(text: string | null): Map<string, Entry> {
  const projects = new Map<string, Entry>();
  if (!text) return projects;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return projects;
  }
  const stored = (raw as Partial<Stored> | null)?.projects;
  if (!stored || typeof stored !== "object") return projects;
  for (const [id, value] of Object.entries(stored)) {
    if (projects.size >= MAX_PROJECTS || !PROJECT_ID.test(id) || !value || typeof value !== "object") continue;
    const commands = Array.isArray(value.commands)
      ? [...new Set(value.commands.filter((command): command is string => typeof command === "string" && command.trim() === command && command.length > 0 && command.length <= MAX_COMMAND_CHARS && !/[\r\n]/.test(command)))].slice(0, MAX_COMMANDS)
      : [];
    const tools = Array.isArray(value.tools) ? [...new Set(value.tools.filter((tool): tool is string => typeof tool === "string" && TOOL_KEY.test(tool)))].slice(0, MAX_TOOLS) : [];
    const entry: Entry = { label: typeof value.label === "string" ? value.label.slice(0, 300) : id, commands };
    if (tools.length) entry.tools = tools;
    if (value.trusted === true) entry.trusted = true;
    if (value.editsAuto === true) entry.editsAuto = true;
    if (entry.trusted || entry.editsAuto || commands.length || tools.length) projects.set(id, entry);
  }
  return projects;
}

export class ProjectApprovals {
  private readonly file: string;
  private readonly projects: Map<string, Entry>;

  private constructor(file: string, projects: Map<string, Entry>) {
    this.file = file;
    this.projects = projects;
  }

  static async load(io: Pick<Io, "env">): Promise<ProjectApprovals> {
    const file = join(heyrobinHome(io), "projects.json");
    const text = await readFile(file, "utf8").catch(() => null);
    return new ProjectApprovals(file, parse(text));
  }

  private entry(id: string, label: string): Entry | null {
    if (!PROJECT_ID.test(id)) return null;
    const existing = this.projects.get(id);
    if (existing) return existing;
    if (this.projects.size >= MAX_PROJECTS) return null;
    const entry: Entry = { label: label.slice(0, 300), commands: [] };
    this.projects.set(id, entry);
    return entry;
  }

  isTrusted(id: string): boolean {
    return this.projects.get(id)?.trusted === true;
  }

  async trust(id: string, label: string): Promise<void> {
    const entry = this.entry(id, label);
    if (!entry || entry.trusted) return;
    entry.trusted = true;
    await this.save();
  }

  editsAuto(id: string): boolean {
    return this.projects.get(id)?.editsAuto === true;
  }

  async setEditsAuto(id: string, label: string, on: boolean): Promise<void> {
    const entry = on ? this.entry(id, label) : this.projects.get(id);
    if (!entry || (entry.editsAuto === true) === on) return;
    if (on) entry.editsAuto = true;
    else delete entry.editsAuto;
    await this.save();
  }

  isAllowed(id: string, command: string): boolean {
    return this.projects.get(id)?.commands.includes(command.trim()) ?? false;
  }

  commands(id: string): string[] {
    return [...(this.projects.get(id)?.commands ?? [])];
  }

  async allow(id: string, label: string, command: string): Promise<void> {
    const text = command.trim();
    if (!text || text.length > MAX_COMMAND_CHARS || /[\r\n]/.test(text)) return;
    const entry = this.entry(id, label);
    if (!entry || entry.commands.includes(text) || entry.commands.length >= MAX_COMMANDS) return;
    entry.commands.push(text);
    await this.save();
  }

  /** Whether a local MCP tool (`server/tool`) runs without asking in this project. */
  isToolAllowed(id: string, tool: string): boolean {
    return this.projects.get(id)?.tools?.includes(tool) ?? false;
  }

  async allowTool(id: string, label: string, tool: string): Promise<void> {
    if (!TOOL_KEY.test(tool)) return;
    const entry = this.entry(id, label);
    if (!entry) return;
    const tools = entry.tools ?? [];
    if (tools.includes(tool) || tools.length >= MAX_TOOLS) return;
    entry.tools = [...tools, tool];
    await this.save();
  }

  async revoke(id: string, command: string): Promise<boolean> {
    const entry = this.projects.get(id);
    if (!entry?.commands.includes(command)) return false;
    entry.commands = entry.commands.filter((item) => item !== command);
    await this.save();
    return true;
  }

  private async save(): Promise<void> {
    for (const [id, entry] of this.projects) if (!entry.trusted && !entry.editsAuto && !entry.commands.length && !entry.tools?.length) this.projects.delete(id);
    const stored: Stored = { version: 1, projects: Object.fromEntries(this.projects) };
    await writePrivateFile(this.file, `${JSON.stringify(stored, null, 2)}\n`);
  }
}
