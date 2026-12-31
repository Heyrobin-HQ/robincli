/**
 * A person's own extensions, from ~/.robincode/agent/extensions. Pi ends the start when one of them can't be loaded or
 * takes a name that is taken. RobinCLI leaves that one out, says so in a line, and starts. In a clash of names ours stays,
 * because the questions before a dangerous step hang on its tools.
 */
import { basename, dirname } from "node:path";
import { DefaultResourceLoader, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { nearFiles } from "./typed-files.ts";

type Found = ReturnType<DefaultResourceLoader["getExtensions"]>;
const isOurs = (path: string) => path.startsWith("<");
const CLASH = /^(?:Tool|Flag) ".*" conflicts with (.*)$/s;

/** Takes what can't be used out of `found`, and gives its paths. A fault in a part of ours stays one. */
export function leaveOut(found: Pick<Found, "extensions" | "errors">): string[] {
  const out = new Set<string>();
  found.errors = found.errors.filter(({ path, error }) => {
    const other = CLASH.exec(error)?.[1];
    const theirs = [path, other].find((each) => each !== undefined && !isOurs(each));
    if (theirs) out.add(theirs);
    return theirs === undefined;
  });
  found.extensions = found.extensions.filter(({ path }) => !out.has(path));
  return [...out];
}

/** Its file, or its folder when the file is called index. */
const nameOf = (path: string) => (/^index\.\w+$/.test(basename(path)) ? basename(dirname(path)) : basename(path));

/**
 * Pi lists what it finds odd about each skill and command file: a long description, a name with a capital, the same skill
 * in two folders. It uses them all the same, and who has a hundred would read a screen full of it above their first answer.
 */
export function noRemarks(prototype: Pick<DefaultResourceLoader, "getSkills" | "getPrompts"> = DefaultResourceLoader.prototype): void {
  const { getSkills, getPrompts } = prototype;
  prototype.getSkills = function (this: DefaultResourceLoader) {
    return { ...getSkills.call(this), diagnostics: [] };
  };
  prototype.getPrompts = function (this: DefaultResourceLoader) {
    return { ...getPrompts.call(this), diagnostics: [] };
  };
}

export function ownExtensions(): (pi: ExtensionAPI) => void {
  const skipped = new Set<string>();
  let told = 0;
  noRemarks();
  nearFiles();
  const { prototype } = DefaultResourceLoader;
  const get = prototype.getExtensions;
  prototype.getExtensions = function (this: DefaultResourceLoader) {
    const found = get.call(this);
    for (const path of leaveOut(found)) skipped.add(nameOf(path));
    return found;
  };
  return (pi) => {
    pi.on("session_start", (_event, ctx) => {
      if (skipped.size === told) return;
      told = skipped.size;
      const text = `I left out your ${told === 1 ? "extension" : "extensions"} ${[...skipped].join(", ")}, because ${told === 1 ? "it" : "they"} can't be used here.`;
      if (ctx.hasUI) ctx.ui.notify(text);
      else process.stderr.write(`${text}\n`);
    });
  };
}
