/**
 * Personal keybindings (`~/.robincode/keybindings.json`) merged with RobinCLI's defaults into one resolved mapping
 * for dispatch, on-screen hints, Pi's `agent/keybindings.json`, and `robin doctor`.
 */
import { lstatSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { Key, type KeyId, matchesKey, TUI_KEYBINDINGS } from "@earendil-works/pi-tui";
import { lineOf, twiceIn } from "../tools/jsonc.ts";

export const KEYBINDINGS_FILE = "~/.robincode/keybindings.json";
export const BAD_KEYBINDINGS = "I can't read your keybindings.json, so the usual keys hold.";
const MAX_BYTES = 256 * 1024;

export type KeyValue = KeyId | readonly KeyId[];
type Entry = readonly [id: string, label: string, keys?: KeyValue, kind?: "fixed" | "write"];

/** Pi actions disabled because RobinCLI's own screen handles them (or omits them). */
export const DISABLED_PI_ACTIONS: readonly string[] = [
  "app.thinking.cycle", "app.thinking.toggle", "app.model.select",
  "app.model.cycleForward", "app.model.cycleBackward", "app.message.copy", "app.editor.external",
];

/** Every action on the main screen, in dispatch order: id, doctor/palette label, override keys (else TUI_KEYBINDINGS), kind. */
function mainEntries(platform: NodeJS.Platform): readonly Entry[] {
  const undo: KeyValue = platform === "win32" ? "ctrl+z" : ["ctrl+-", "alt+z"];
  return [
    ["robin.commands", "commands", "ctrl+p"],
    ["robin.mode", "switch mode", "shift+tab"],
    ["robin.effort", "thinking effort", "ctrl+t"],
    ["robin.history", "past prompts", "ctrl+r"],
    ["robin.editor", "write in your editor", "ctrl+g"],
    ["app.interrupt", "stop", "escape", "fixed"],
    ["app.clear", "clear", "ctrl+c", "fixed"],
    ["app.exit", "quit", "ctrl+d"],
    ["app.suspend", "suspend", platform === "win32" ? [] : "ctrl+z", "write"],
    ["app.message.followUp", "send later", "tab", "write"],
    ["app.message.dequeue", "change a waiting message", ["alt+q", "alt+up"], "write"],
    ["app.tools.expand", "show or hide details", "ctrl+o"],
    ["app.clipboard.pasteImage", "paste", ["ctrl+v", "alt+v"], "write"],
    ["tui.altScreen.search", "find in chat", "ctrl+shift+f", "write"],
    ["tui.altScreen.pageUp", "scroll up"],
    ["tui.altScreen.pageDown", "scroll down"],
    ["tui.altScreen.halfPageUp", "scroll up half a page"],
    ["tui.altScreen.halfPageDown", "scroll down half a page"],
    ["tui.altScreen.lineUp", "scroll up one line"],
    ["tui.altScreen.lineDown", "scroll down one line"],
    ["tui.altScreen.previousPrompt", "previous message", ["ctrl+up", "ctrl+shift+up"], "write"],
    ["tui.altScreen.nextPrompt", "next message", ["ctrl+down", "ctrl+shift+down"], "write"],
    ["tui.altScreen.top", "jump to top"],
    ["tui.altScreen.bottom", "jump to newest"],
    ["tui.input.submit", "send", undefined, "fixed"],
    ["tui.input.newLine", "new line", ["shift+enter", "alt+enter", "ctrl+j", "ctrl+enter"], "write"],
    ["tui.input.tab", "complete"],
    ["tui.input.copy", "copy"],
    ["tui.editor.cursorUp", "move cursor up"],
    ["tui.editor.cursorDown", "move cursor down"],
    ["tui.editor.cursorLeft", "move cursor left"],
    ["tui.editor.cursorRight", "move cursor right"],
    ["tui.editor.cursorWordLeft", "move word left"],
    ["tui.editor.cursorWordRight", "move word right"],
    ["tui.editor.cursorLineStart", "line start"],
    ["tui.editor.cursorLineEnd", "line end"],
    ["tui.editor.jumpForward", "jump forward"],
    ["tui.editor.jumpBackward", "jump backward"],
    ["tui.editor.pageUp", "page up"],
    ["tui.editor.pageDown", "page down"],
    ["tui.editor.historyPrevious", "previous prompt"],
    ["tui.editor.historyNext", "next prompt"],
    ["tui.editor.deleteCharBackward", "delete backward"],
    ["tui.editor.deleteCharForward", "delete forward"],
    ["tui.editor.deleteWordBackward", "delete word backward", ["ctrl+w", "alt+backspace", "ctrl+backspace"], "write"],
    ["tui.editor.deleteWordForward", "delete word forward", ["alt+d", "alt+delete", "ctrl+delete"], "write"],
    ["tui.editor.deleteToLineStart", "delete to line start"],
    ["tui.editor.deleteToLineEnd", "delete to line end"],
    ["tui.editor.yank", "yank"],
    ["tui.editor.yankPop", "yank pop"],
    ["tui.editor.undo", "undo", undo, "write"],
    // Direct main-screen handlers (alt+1 to alt+9 come here with chats beside each other).
    ["background.move", "send a command to the background", "ctrl+b", "fixed"],
  ];
}

const pairKey = (a: string, b: string) => (a < b ? `${a}\0${b}` : `${b}\0${a}`);
/** Pairs that listen in disjoint states and may share a key without clashing. */
const COMPATIBLE_PAIRS = new Set([
  pairKey("app.clear", "tui.input.copy"),
  pairKey("app.exit", "tui.editor.deleteCharForward"),
  pairKey("tui.input.tab", "app.message.followUp"),
  pairKey("tui.altScreen.pageUp", "tui.editor.pageUp"),
  pairKey("tui.altScreen.pageDown", "tui.editor.pageDown"),
  pairKey("background.move", "tui.editor.cursorLeft"),
]);

const MODIFIERS = ["ctrl", "shift", "alt", "super"] as const;
type Modifier = (typeof MODIFIERS)[number];
const BASE_KEY = `(?:[a-z0-9]|${Object.values(Key).flatMap((v) => (typeof v === "string" ? [v.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")] : [])).join("|")})`;
const DUP_MOD = MODIFIERS.map((m) => `${m}\\+.*${m}\\+`).join("|");
const KEY_ID_REGEX = new RegExp(`^(?!.*(?:${DUP_MOD}))(?:(?:${MODIFIERS.join("|")})\\+){0,4}${BASE_KEY}$`);
const BARE_KEYS = new Set([
  "pageUp", "pageDown", "home", "end", "insert", "delete",
  "f1", "f2", "f3", "f4", "f5", "f6", "f7", "f8", "f9", "f10", "f11", "f12",
]);
const NON_PRINTABLE = new Set([
  ...BARE_KEYS, "up", "down", "left", "right", "backspace", "clear", "enter", "escape", "tab",
]);
const FORBIDDEN_KEYS = new Set(["escape", "enter", "tab", "ctrl+[", "ctrl+m", "ctrl+i"]);

export const isValidKeyId = (value: unknown): value is KeyId => typeof value === "string" && KEY_ID_REGEX.test(value);
const isValidKeyValue = (value: unknown): value is KeyValue =>
  isValidKeyId(value) || (Array.isArray(value) && value.every(isValidKeyId));

function parseKey(key: string): { mods: Modifier[]; base: string } {
  const mods: Modifier[] = [];
  let rest = key;
  for (let match: RegExpExecArray | null; (match = /^(ctrl|shift|alt|super)\+(.+)$/.exec(rest)); ) {
    mods.push(match[1] as Modifier);
    rest = match[2]!;
  }
  const base = rest === "esc" || rest === "escape" ? "escape" : rest === "return" ? "enter" : rest;
  return { mods: MODIFIERS.filter((m) => mods.includes(m)), base };
}

function formatKey(key: string, esc: "escape" | "esc"): string {
  const { mods, base } = parseKey(key);
  return [...mods, base === "escape" ? esc : base].join("+");
}

function mayBind(key: KeyId, action: string, fixedKeys: ReadonlySet<string>): boolean {
  const { mods, base } = parseKey(key);
  const canon = [...mods, base].join("+");
  if (fixedKeys.has(canon) || FORBIDDEN_KEYS.has(canon) || base === "escape") return false;
  if (canon === "ctrl+j") return action === "tui.input.newLine";
  if (mods.length === 0) return BARE_KEYS.has(base);
  if (mods.length === 1 && mods[0] === "shift") return NON_PRINTABLE.has(base);
  return true;
}

export const canonicalKey = (key: string): string => formatKey(key, "escape");
export const displayKey = (key: string): string => formatKey(key, "esc");

function toKeyList(value: KeyValue | undefined): KeyId[] {
  if (value === undefined) return [];
  const seen = new Set<string>();
  const out: KeyId[] = [];
  for (const key of Array.isArray(value) ? value : [value]) {
    const canon = canonicalKey(key);
    if (!seen.has(canon)) { seen.add(canon); out.push(key); }
  }
  return out;
}

const sameKeyList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((key, i) => canonicalKey(key) === canonicalKey(b[i]!));

const matchesBound = (data: string, key: KeyId): boolean =>
  (canonicalKey(key) === "enter" ? data !== "\n" : true) && matchesKey(data, key);

const defaultOf = (id: string, keys?: KeyValue): KeyValue =>
  keys !== undefined ? keys : ((TUI_KEYBINDINGS as Record<string, { defaultKeys: KeyValue }>)[id]?.defaultKeys ?? []);

export type KeybindingConflict = { readonly key: string; readonly actions: readonly string[]; readonly labels: readonly string[] };
export type ResolvedKeybindings = {
  readonly unreadable: boolean;
  readonly hasCustom: boolean;
  readonly piConfig: Record<string, KeyValue>;
  readonly conflicts: readonly KeybindingConflict[];
  readonly issues: readonly (number | undefined)[];
  getKeys(action: string): readonly KeyId[];
  keyFor(action: string): string | undefined;
  matches(data: string, action: string): boolean;
  has(action: string, key: string): boolean;
  doctor(): { value: string; failed: boolean };
};

function detectConflicts(entries: readonly Entry[], byAction: ReadonlyMap<string, readonly KeyId[]>): KeybindingConflict[] {
  const labels = new Map(entries.map(([id, label]) => [id, label]));
  const claims = new Map<string, string[]>();
  for (const [id] of entries) {
    for (const key of byAction.get(id) ?? []) {
      const canon = canonicalKey(key);
      const list = claims.get(canon) ?? [];
      if (!list.includes(id)) list.push(id);
      claims.set(canon, list);
    }
  }
  const conflicts: KeybindingConflict[] = [];
  for (const [canon, actions] of claims) {
    const clashing = actions.length < 2 ? [] : actions.filter((a) => actions.some((b) => b !== a && !COMPATIBLE_PAIRS.has(pairKey(a, b))));
    if (clashing.length >= 2) conflicts.push({ key: displayKey(canon), actions: clashing, labels: clashing.map((id) => labels.get(id) ?? id) });
  }
  return conflicts;
}

const formatList = (items: readonly string[]) =>
  items.length <= 2 ? items.join(" and ") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

function resolveKeybindings(object: Record<string, unknown>, raw: string | undefined, unreadable: boolean, platform: NodeJS.Platform): ResolvedKeybindings {
  const entries = mainEntries(platform);
  const byId = new Map(entries.map((entry) => [entry[0], entry]));
  const defaults = new Map<string, readonly KeyId[]>();
  const byAction = new Map<string, readonly KeyId[]>();
  const fixedKeys = new Set<string>();
  for (const [id, , keys, kind] of entries) {
    const list = toKeyList(defaultOf(id, keys));
    defaults.set(id, list);
    byAction.set(id, list);
    if (kind === "fixed") for (const key of list) fixedKeys.add(canonicalKey(key));
  }
  const issues: (number | undefined)[] = raw ? [...twiceIn(raw)] : [];
  const note = (id: string) => {
    if (!issues.length) issues.push(raw ? lineOf(raw, [id]) : undefined);
  };
  for (const [id, value] of Object.entries(object)) {
    if (id === "$schema") continue;
    const entry = byId.get(id);
    if (!entry || !isValidKeyValue(value)) {
      note(id);
      continue;
    }
    const normalized = toKeyList(value);
    const usual = defaults.get(id)!;
    // The keys an action already has may stand in the file as well.
    if (sameKeyList(normalized, usual)) continue;
    const isUsual = (key: KeyId) => usual.some((each) => canonicalKey(each) === canonicalKey(key));
    if (entry[3] === "fixed" || !normalized.every((key) => isUsual(key) || mayBind(key, id, fixedKeys))) {
      note(id);
      continue;
    }
    byAction.set(id, normalized);
  }
  const conflicts = detectConflicts(entries, byAction);
  for (let active = conflicts; active.length; active = detectConflicts(entries, byAction)) {
    let reverted = false;
    for (const { actions } of active) {
      for (const id of actions) {
        const def = defaults.get(id)!;
        if (!sameKeyList(byAction.get(id)!, def)) {
          byAction.set(id, def);
          reverted = true;
        }
      }
    }
    if (!reverted) break;
  }
  const piConfig: Record<string, KeyValue> = Object.fromEntries(DISABLED_PI_ACTIONS.map((id) => [id, [] as KeyId[]]));
  let hasCustom = false;
  for (const [id, , keys, kind] of entries) {
    const def = defaultOf(id, keys);
    const final = byAction.get(id)!;
    const same = sameKeyList(final, defaults.get(id)!);
    if (!same) hasCustom = true;
    if (same) {
      if (kind === "write") piConfig[id] = def;
    } else if (id.startsWith("app.") || id.startsWith("tui.")) {
      piConfig[id] = final.length === 1 ? final[0]! : [...final];
    }
  }
  return {
    unreadable,
    hasCustom,
    piConfig,
    conflicts,
    issues,
    getKeys: (action) => byAction.get(action) ?? [],
    keyFor: (action) => { const first = byAction.get(action)?.[0]; return first === undefined ? undefined : displayKey(first); },
    matches: (data, action) => (byAction.get(action) ?? []).some((key) => matchesBound(data, key)),
    has: (action, key) => { const wanted = canonicalKey(key); return (byAction.get(action) ?? []).some((bound) => canonicalKey(bound) === wanted); },
    doctor() {
      if (unreadable) return { value: `Check ${KEYBINDINGS_FILE}.`, failed: true };
      if (conflicts.length) {
        const summary = conflicts.map(({ key, labels }) => `${key} does ${labels.length === 2 ? "two" : labels.length} things: ${formatList(labels)}`).join("; ");
        return { value: `${summary}. Change one in ${KEYBINDINGS_FILE}.`, failed: true };
      }
      if (issues.length) return { value: `Check ${KEYBINDINGS_FILE}${issues[0] ? ` on line ${issues[0]}` : ""}.`, failed: true };
      return { value: hasCustom ? "yours" : "usual", failed: false };
    },
  };
}

export const defaultKeybindings = (platform: NodeJS.Platform = process.platform): ResolvedKeybindings =>
  resolveKeybindings({}, undefined, false, platform);

export function loadKeybindings(home: string, platform: NodeJS.Platform = process.platform): ResolvedKeybindings {
  const file = join(home, "keybindings.json");
  try {
    lstatSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return resolveKeybindings({}, undefined, false, platform);
    return resolveKeybindings({}, undefined, true, platform);
  }
  try {
    const stat = statSync(file);
    if (!stat.isFile() || stat.size > MAX_BYTES) return resolveKeybindings({}, undefined, true, platform);
    const raw = readFileSync(file, "utf8").replace(/^\uFEFF/, "");
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return resolveKeybindings({}, undefined, true, platform);
    return resolveKeybindings(parsed as Record<string, unknown>, raw, false, platform);
  } catch {
    return resolveKeybindings({}, undefined, true, platform);
  }
}
