/** The same actions as the command list, with their words and keys first. */
import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { COMMANDS, type Command, commandWords } from "./commands.ts";
import type { Look } from "./look.ts";
import { pick } from "./picker.ts";

type Choose = () => void;
type Offer = { value: Choose; label: string; hint?: string; also: string };
type Palette = {
  commands: Command[];
  known: boolean;
  run(name: Command): void;
  history: Choose;
  editor: Choose;
  change: Choose;
  tools: Choose;
  search?: Choose | undefined;
  mode: Choose;
  undo: Choose;
  rename?: Choose | undefined;
};

export async function palette(ui: ExtensionUIContext, look: Look, actions: Palette): Promise<void> {
  const choices: Offer[] = [];
  const item = (label: string, value: Choose, hint = "", names = "") => choices.push({ value, label, hint, also: [names, hint].join(" ").toLowerCase() });
  const keyOf = (action: string) => look.keyFor(action) ?? "";
  for (const name of actions.commands) {
    if (name === "exit") continue;
    if (name === "resume" && look.openChats().length > 1) item("Go to another chat", () => actions.run("resume"), "alt+1 to 9");
    const { also } = COMMANDS[name];
    const key = name === "effort" ? keyOf("robin.effort") : name === "undo" ? "esc esc" : "";
    item(commandWords(name, actions.known), name === "undo" ? actions.undo : () => actions.run(name), key, [name, ...also].join(" "));
  }
  if (actions.rename) item("Rename this chat", actions.rename, "", "rename");
  item("Past prompts", actions.history, keyOf("robin.history"));
  item("Write in your editor", actions.editor, keyOf("robin.editor"));
  const movable = (globalThis as Record<symbol, unknown>)[Symbol.for("pi-background.movable")] as Map<string, Choose> | undefined;
  const moveKey = ((globalThis as Record<symbol, unknown>)[Symbol.for("pi-background.moveKey")] as (() => string | undefined) | undefined)?.() ?? "ctrl+b";
  if (movable?.size) item("Send a command to the background", () => [...movable.values()].forEach((move) => move()), moveKey);
  if (look.queue.length) item("Change a waiting message", actions.change, keyOf("app.message.dequeue"));
  item("Switch mode", actions.mode, keyOf("robin.mode"));
  if (!look.isHome()) {
    if (actions.search) item("Find in chat", actions.search, keyOf("tui.altScreen.search"));
    if (look.steps.size) item("Show or hide details", actions.tools, keyOf("app.tools.expand"));
  }
  if (actions.commands.includes("exit")) item(COMMANDS.exit.words, () => actions.run("exit"), "", ["exit", ...COMMANDS.exit.also].join(" "));
  const search = "Search what I can do";
  const chosen = await pick(ui, look, { title: search, search, choices });
  chosen?.();
}
