#!/usr/bin/env -S node --max-semi-space-size=4
// Starts the script that scripts/build.mjs makes, with the code V8 compiled for it in an earlier chat. V8 checks by itself
// that the compiled code belongs to this script and this Node, and compiles anew when it does not.
import fs, { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { delimiter, join } from "node:path";
import { pathToFileURL } from "node:url";
import { Script } from "node:vm";

// A program without a path is not looked for in the folder one stands in (cli/src/programs.ts), from here on.
if (process.platform === "win32") process.env.NoDefaultCurrentDirectoryInExePath = "1";

// On Windows existsSync opens the file, and virus scanners and other programs get to look first. On a busy computer that
// takes up to 3 ms, where statSync takes 0.03. A start asks more than a hundred times, and every message ten times.
if (process.platform === "win32") {
  const { existsSync, statSync } = fs;
  fs.existsSync = (path) => {
    try {
      return statSync(path, { throwIfNoEntry: false }) !== undefined;
    } catch {
      return existsSync(path);
    }
  };
  syncBuiltinESMExports();
}

// Pi reads its name, its folder and its themes from here.
process.env.PI_PACKAGE_DIR = import.meta.dirname;
const tools = join(import.meta.dirname, "tools");
if (fs.existsSync(tools)) {
  const key = Object.keys(process.env).find((name) => name.toUpperCase() === "PATH") ?? "PATH";
  process.env[key] = [tools, process.env[key]].filter(Boolean).join(delimiter);
}

const file = join(import.meta.dirname, "pi/chunks/robincode.js");
const compiled = `${file}.${process.versions.v8}-${process.arch}.compiled`;
const read = (path, how) => {
  try {
    return readFileSync(path, how);
  } catch {
    return undefined;
  }
};
let cachedData = read(compiled);
// A name and no path: V8 keeps it in the compiled code, which is packed and goes to other people.
const script = new Script(read(file, "latin1"), { filename: "robincode.js", cachedData });
const isAccepted = cachedData !== undefined && !script.cachedDataRejected;
// What a --selfcheck keeps has only loaded the program, and the first chat keeps more.
const early = `${compiled}.early`;
const isKept = isAccepted && !fs.existsSync(early);
// Seven megabytes that nothing needs any more.
cachedData = undefined;

function save() {
  try {
    const fresh = `${compiled}.${process.pid}`;
    writeFileSync(fresh, script.createCachedData());
    renameSync(fresh, compiled);
    return true;
  } catch {
    // A folder that can't be written to. The next start compiles again.
    return false;
  }
}

/** Keeps the compiled code of this chat for the next ones. Called once the prompt is there, so all of a start is in it. */
function keep() {
  if (isKept) return;
  // Installed by another account, such as with sudo: compiling for a folder that can't be written to is for nothing.
  try {
    fs.accessSync(join(file, ".."), fs.constants.W_OK);
  } catch {
    return;
  }
  process.once("exit", () => {
    if (save()) rmSync(early, { force: true });
  });
}

// Right after installing and after an update, so that the first chat does not have to compile everything itself.
if (process.argv[2] === "--selfcheck" && !isAccepted)
  process.once("exit", (code) => {
    if (code !== 0) return;
    try {
      writeFileSync(early, "");
    } catch {
      return;
    }
    save();
  });

const module = { exports: {} };
const { href: url } = pathToFileURL(file);
script.runInThisContext()(createRequire(file), module, module.exports, { url, resolve: (name) => import.meta.resolve(name, url), import: (name) => import(name), keep });
