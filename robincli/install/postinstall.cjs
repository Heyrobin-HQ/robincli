// Runs after npm has installed RobinCLI. On Windows there is nothing to do: bin/robin.exe and bin/heyrobin.exe are the
// starter. Elsewhere each is replaced by a few lines that start the program of this computer's package by its full path.
"use strict";
const { chmodSync, unlinkSync, writeFileSync } = require("node:fs");
const { dirname, join } = require("node:path");

if (process.platform !== "win32") {
  const quoted = (text) => `'${text.replaceAll("'", `'\\''`)}'`;
  let lines;
  try {
    const program = join(dirname(require.resolve(`heyrobin-${process.platform}-${process.arch}/package.json`)), "program");
    lines = `exec ${quoted(join(program, "node"))} --max-semi-space-size=4 ${quoted(join(program, "cli.js"))} "$@"`;
  } catch {
    lines = `echo "RobinCLI has no program for this computer, or a part of it is missing. Install it again: npm install -g --allow-scripts=heyrobin heyrobin" >&2\nexit 1`;
  }
  // npm links robin, heyrobin and heyrobincli to these two. The script sees by which name it was opened (src/called.ts).
  const name = "case ${0##*/} in heyrobin*) ROBINCODE_NAME=heyrobin ;; *) ROBINCODE_NAME=robin ;; esac\nexport ROBINCODE_NAME";
  for (const file of ["robin.exe", "heyrobin.exe"]) {
    const path = join(__dirname, "bin", file);
    unlinkSync(path);
    writeFileSync(path, `#!/bin/sh\n${name}\n${lines}\n`);
    chmodSync(path, 0o755);
  }
  const starter = join(__dirname, "bin", "robin.exe");
  // Loads the program once, which keeps its compiled code, so the first chat is not the slow one. A failure changes nothing.
  require("node:child_process").spawnSync(starter, ["--selfcheck"], { stdio: "ignore", timeout: 10_000, killSignal: "SIGKILL" });
}
