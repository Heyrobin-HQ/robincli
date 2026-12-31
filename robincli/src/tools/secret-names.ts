/**
 * What programs get of the person's environment. In a folder nobody has vouched for, no program gets their keys, and none is
 * looked for in that folder. Where the person knows who made it all of it stays, because gh, aws and the like need the keys.
 */
import { delimiter, isAbsolute } from "node:path";
import { real, within } from "./paths.ts";
import { detectPastedSecrets } from "./secret-detect.ts";

/** By the end of the name, as the list of keys has it. */
const NAMES = /(?:TOKEN|KEY|SECRET|PASSWORD|PASSWD|PASSPHRASE|CREDENTIALS?)(?:_?\d+)?$/i;
const taken = new Map<string, string>();

/** Whether a variable is called like a key. */
export const isKeyName = (name: string): boolean => NAMES.test(name);
/** A name that says so, or a value that is known for a key wherever it stands. */
const isSecret = (name: string, value: string): boolean => isKeyName(name) || detectPastedSecrets(`${name.toUpperCase()}=${value}`).values.length > 0;

/** What is started from now on finds the person's keys in `env`, or doesn't. */
export function lendKeys(isKnown: boolean, env: NodeJS.ProcessEnv = process.env): void {
  if (isKnown) {
    for (const [name, value] of taken) env[name] ??= value;
    taken.clear();
    return;
  }
  for (const [name, value] of Object.entries(env)) {
    if (!value || !isSecret(name, value)) continue;
    taken.set(name, value);
    delete env[name];
  }
}

/** The PATH as it was, and as it is while nobody has vouched. */
let path: { whole: string; kept: string } | undefined;
/**
 * npm puts the folder's own `node_modules/.bin` in front of everything, and an `rg` in there would be the folder's. So while
 * nobody has vouched for `folder`, names are looked for everywhere but in it, and never in "where we are just now".
 */
export function lendPath(isKnown: boolean, folder: string | undefined, env: NodeJS.ProcessEnv = process.env): void {
  const name = Object.keys(env).find((key) => key.toUpperCase() === "PATH");
  if (!name) return;
  if (path && env[name] === path.kept) env[name] = path.whole;
  path = undefined;
  if (isKnown) return;
  const whole = env[name]!;
  const kept = whole.split(delimiter).filter((entry) => {
    const at = entry.replace(/^"(.*)"$/, "$1");
    return isAbsolute(at) && !(folder && (within(folder, at) || within(folder, real(at))));
  }).join(delimiter);
  if (kept === whole) return;
  path = { whole, kept };
  env[name] = kept;
}

/** For what the person set up themselves and that names a key, such as a server in their own settings. */
export const personalValue = (name: string, env: NodeJS.ProcessEnv = process.env): string | undefined => env[name] ?? taken.get(name);

/** Environment a subprocess in `folder` gets, without mutating this process's own environment. */
export function envFor(isKnown: boolean, folder: string | undefined, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base };
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === "PATH");
  const wholePath = pathKey && path && env[pathKey] === path.kept ? path.whole : (pathKey ? env[pathKey] : undefined);
  if (isKnown) {
    for (const [name, value] of taken) env[name] ??= value;
    if (pathKey && wholePath !== undefined) env[pathKey] = wholePath;
    return env;
  }
  for (const [name, value] of Object.entries(env)) {
    if (value && isSecret(name, value)) delete env[name];
  }
  if (pathKey && wholePath !== undefined) {
    env[pathKey] = wholePath.split(delimiter).filter((entry) => {
      const at = entry.replace(/^"(.*)"$/, "$1");
      return isAbsolute(at) && !(folder && (within(folder, at) || within(folder, real(at))));
    }).join(delimiter);
  }
  return env;
}
