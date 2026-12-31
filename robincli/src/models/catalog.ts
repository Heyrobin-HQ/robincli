/**
 * The models HeyRobin serves, from its public list: the live one when it can be reached, else the last good copy on this
 * computer.
 */
import { readFileSync, statSync } from "node:fs";
import { writeWhole } from "../files.ts";
import type { Level } from "./defaults.ts";

export type Row = {
  id: string;
  name: string;
  context: number;
  output: number;
  images: boolean;
  reasoning: boolean;
  /** Where its maker starts it, when the list says so. */
  effort?: Level;
  /** Dollars per million tokens. */
  price: { input: number; output: number; cacheRead: number; cacheWrite: number };
};

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const count = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);
const perMillion = (v: unknown): number => Math.round((Number(v) || 0) * 1e12) / 1e6;

/** A coding session needs tools, room for a repository and room for an edit. */
export const hasRoom = (context: number, output: number) => context >= 128_000 && output >= 16_000;

/** One entry of GET /v1/models, or null for one that can't run a coding session or can't be read. */
function readRow(raw: unknown): Row | null {
  if (!isObject(raw) || typeof raw.id !== "string" || !raw.id) return null;
  const shape = isObject(raw.architecture) ? raw.architecture : {};
  const pricing = isObject(raw.pricing) ? raw.pricing : {};
  const parameters = list(raw.supported_parameters);
  const effort = isObject(raw.reasoning) ? raw.reasoning.default_effort : undefined;
  const context = count(raw.context_length);
  const output = count(raw.max_output_tokens);
  if (!parameters.includes("tools") || list(shape.output_modalities).join() !== "text" || !hasRoom(context, output)) return null;
  return {
    id: raw.id,
    // "Anthropic: Claude Opus 5.6" names the maker twice.
    name: (typeof raw.name === "string" && raw.name.replace(/^[^:]+:\s*/, "")) || raw.id,
    context,
    output,
    images: list(shape.input_modalities).includes("image"),
    reasoning: parameters.includes("reasoning"),
    ...(typeof effort === "string" ? { effort: effort as Level } : {}),
    price: { input: perMillion(pricing.prompt), output: perMillion(pricing.completion), cacheRead: perMillion(pricing.input_cache_read), cacheWrite: perMillion(pricing.input_cache_write) },
  };
}

export function readList(body: unknown): Row[] {
  return isObject(body) ? list(body.data).flatMap((raw) => readRow(raw) ?? []) : [];
}

export function savedModels(file: string): Row[] | undefined {
  try {
    const rows = JSON.parse(readFileSync(file, "utf8")) as Row[];
    if (Array.isArray(rows) && rows.length) return rows;
  } catch {
    // None yet, or a copy cut off by a crash.
  }
  return undefined;
}

/** The list is half a megabyte and changes a few times a week, so not every start asks for it. */
const KEEP_MS = 6 * 3_600_000;
const isRecent = (file: string, ms = KEEP_MS) => (statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0) > Date.now() - ms;
/** Whether a name that isn't in the copy is hardly in the live list either. */
export const isYoung = (file: string): boolean => isRecent(file, 3_600_000);

/** The live list, saved for the next start. Null when the copy is recent or nothing better can be had. */
export const refreshModels = async (server: string, file: string, get: typeof fetch = fetch): Promise<Row[] | null> => (isRecent(file) && savedModels(file) ? null : fetchModels(server, file, 10_000, get));

/** The same whatever copy there is. Null when it isn't there after `limit` milliseconds. */
export async function fetchModels(server: string, file: string, limit: number, get: typeof fetch = fetch): Promise<Row[] | null> {
  try {
    const response = await get(`${server}/v1/models`, { headers: { accept: "application/json", "user-agent": "robincode" }, signal: AbortSignal.timeout(limit) });
    if (!response.ok) return null;
    const rows = readList(await response.json());
    if (!rows.length) return null;
    writeWhole(file, JSON.stringify(rows));
    return rows;
  } catch {
    return null;
  }
}
