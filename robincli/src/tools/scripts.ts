/**
 * What a package manager runs by a script's name: the lines in package.json that belong to it. They are read, and nothing
 * of them is started.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { farOf } from "./paths.ts";

/** Larger than any that a person wrote. */
const LARGEST = 1024 * 1024;
/** Words with which a manager runs a script of that name, and those that stand for others. */
const BY_ITSELF: Record<string, string> = { test: "test", t: "test", tst: "test", start: "start", stop: "stop", restart: "restart" };
/** After an install without a package's name the project's own scripts run. */
const INSTALL = ["preinstall", "install", "postinstall", "prepare"];

/** The nearest package.json above, as npm looks for it. On another computer nobody looks. */
function manifest(from: string, written: ReadonlyMap<string, string>): { dir: string; scripts: Record<string, unknown> } | undefined {
  if (farOf(from) !== undefined) return undefined;
  for (let dir = from; ; dir = dirname(dir)) {
    try {
      const path = join(dir, "package.json");
      const text = written.get(path) ?? readFileSync(path, "utf8");
      const { scripts } = (text.length > LARGEST ? {} : JSON.parse(text)) as { scripts?: Record<string, unknown> };
      return { dir, scripts: scripts && typeof scripts === "object" ? scripts : {} };
    } catch {
      if (dir === dirname(dir)) return undefined;
    }
  }
}

/** The lines that run, in their order. `words`: what stands behind the manager's name, without its options. `written`: files that the same line has filled before. */
export function scriptsOf(from: string, manager: string, words: string[], written: ReadonlyMap<string, string> = new Map()): { dir: string; title: string; text: string }[] {
  const [verb = manager === "yarn" ? "install" : "", ...more] = words;
  const isRun = /^(run|run-script|rum|urn)$/.test(verb);
  const [name, ...given] = isRun ? more : [BY_ITSELF[verb] ?? verb, ...more];
  const found = name ? manifest(from, written) : undefined;
  if (!found || !name) return [];
  const isInstall = !isRun && /^(install|i|ci)$/.test(name) && !given.some((word) => !word.startsWith("-"));
  // npm knows no script by its bare name but those above. The others run any.
  if (!isRun && !isInstall && manager === "npm" && !BY_ITSELF[verb]) return [];
  return (isInstall ? INSTALL : [`pre${name}`, name, `post${name}`]).flatMap((title) => {
    const text = Object.hasOwn(found.scripts, title) ? found.scripts[title] : undefined;
    const rest = title === name && !isInstall ? given : [];
    return typeof text === "string" ? [{ dir: found.dir, title, text: [text, ...rest.map((word) => (/^[\w./:=@-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`))].join(" ") }] : [];
  });
}
