#!/bin/sh
# The starter on macOS and Linux: what a person's `robin` points at. It picks a version folder and runs the program in
# it. The same as starter/robin.rs, which is for Windows, and test/run/starter.test.ts holds both to the same:
#   1. A downloaded version is used only after it has answered for itself (--selfcheck loads the whole program), within
#      ten seconds. src/updater.ts asks that behind a chat and leaves `checked`; without it the starter asks here.
#   2. A version that was started twice without reaching its prompt is rolled back. While one of its windows is still
#      open, a start is not counted and nothing is rolled back.
#   3. One that dies within seconds of its first start is replaced by the old one in the same start.
# And where the version's Node is gone or blocked, the one before runs, with a sentence each time.

self=$0
while [ -h "$self" ]; do
  to=$(readlink "$self")
  case $to in
    /*) self=$to ;;
    *) self=$(dirname "$self")/$to ;;
  esac
done
here=$(CDPATH= cd -- "$(dirname -- "$self")" && pwd -P) || exit 1
versions=$here/versions

# A version name from a file, if it can't point anywhere outside the versions folder.
named() {
  [ -f "$1" ] || return 1
  name=$(cat "$1")
  case $name in '' | .* | *[!A-Za-z0-9.-]*) return 1 ;; esac
  [ "${#name}" -lt 60 ] || return 1
  printf '%s' "$name"
}
# Written in one step, so a crash never leaves half a name.
put() {
  { printf '%s' "$2" >"$1.tmp$$" && mv -f "$1.tmp$$" "$1"; } 2>/dev/null || rm -f "${1:?}.tmp$$"
}
# The switch gives new objects room without letting Node keep a quarter of a chat's memory for them.
program() {
  folder=$versions/$1
  shift
  "$folder/node" --max-semi-space-size=4 "$folder/cli.js" "$@"
}

# Ten seconds, then the check and all it started are ended. Not every system here has `timeout`, so a Node keeps the
# time: the one of the version that runs, which is known to work.
limit='const [folder, version] = process.argv.slice(1);
const child = require("child_process").spawn(folder + "/node", ["--max-semi-space-size=4", folder + "/cli.js", "--selfcheck"], { detached: true, stdio: ["ignore", "pipe", "ignore"] });
let said = "";
child.stdout.on("data", (data) => (said += data));
const end = (code) => { try { process.kill(-child.pid, "SIGKILL"); } catch {} process.exit(code); };
process.on("SIGINT", () => end(130));
process.on("SIGTERM", () => end(130));
setTimeout(() => end(124), 10000);
child.on("error", () => end(1));
child.on("exit", (code) => setTimeout(() => end(code === 0 && said.trim() === version ? 0 : 1), 50));'
answers() {
  keeper=$(named "$here/current") && [ -x "$versions/$keeper/node" ] || keeper=$1
  "$versions/$keeper/node" -e "$limit" "$versions/$1" "$1" </dev/null 2>/dev/null
}

if next=$(named "$here/next"); then
  status=0
  [ -e "$versions/$next/checked" ] || answers "$next" || status=$?
  # Ctrl+C is not an answer.
  [ "$status" -ne 130 ] || exit 130
  if [ "$status" -eq 0 ]; then
    old=$(named "$here/current") && [ "$old" != "$next" ] && put "$here/previous" "$old"
    put "$here/current" "$next"
  else
    # One that was only too slow is asked again by a later update, three times in all (src/updater.ts).
    if [ "$status" -eq 124 ]; then { echo slow >>"$versions/$next/slow"; } 2>/dev/null; fi
    if [ "$status" -ne 124 ] || [ "$(wc -l <"$versions/$next/slow" 2>/dev/null || echo 0)" -ge 3 ]; then
      { echo "did not start here" >"$versions/$next/bad"; } 2>/dev/null
    fi
    old=$(named "$here/current") && echo "RobinCLI $next did not start, so $old is running." >&2
  fi
  rm -f "${here:?}/next"
fi

# Whether a window of this version is still open: the program leaves `run.<pid>` in its folder from its first moment.
is_open() {
  for mark in "$versions/$1"/run.*; do
    case ${mark##*.} in '' | *[!0-9]*) continue ;; esac
    kill -0 "${mark##*.}" 2>/dev/null && return 0
  done
  return 1
}

if ! version=$(named "$here/current"); then
  echo "RobinCLI is not installed correctly. Install it again." >&2
  exit 1
fi
tries=$(cat "$versions/$version/tries" 2>/dev/null)
case $tries in '' | *[!0-9]*) tries=0 ;; esac
if [ ! -e "$versions/$version/ok" ] && [ "$tries" -ge 2 ] && ! is_open "$version" && old=$(named "$here/previous"); then
  { echo "never reached the prompt" >"$versions/$version/bad"; } 2>/dev/null
  echo "RobinCLI $version did not start, so $old is back." >&2
  put "$here/current" "$old"
  version=$old
fi

# `current` stays: a virus scanner may give the file back.
if [ ! -x "$versions/$version/node" ]; then
  if ! old=$(named "$here/previous") || [ "$old" = "$version" ] || [ ! -x "$versions/$old/node" ]; then
    echo "RobinCLI $version can't be opened. Install it again." >&2
    exit 1
  fi
  echo "RobinCLI $version can't be opened, so $old is running." >&2
  version=$old
fi

ROBINCODE_INSTALL=$here
export ROBINCODE_INSTALL
# The name this was opened by, the link's and not the file's: where `robin` is another program, ours is `robincode`
# (src/called.ts). Set every time, so that nothing from outside decides it.
case ${0##*/} in robincode*) ROBINCODE_NAME=robincode ;; *) ROBINCODE_NAME=robin ;; esac
export ROBINCODE_NAME
# Only a start without arguments has to reach the prompt. `robin login` never does.
if [ $# -ne 0 ] || [ -e "$versions/$version/ok" ]; then
  exec "$versions/$version/node" --max-semi-space-size=4 "$versions/$version/cli.js" "$@"
fi
is_open "$version" || put "$versions/$version/tries" $((tries + 1))
# Ctrl+C belongs to the program: the starter waits for it.
trap : INT QUIT
started=$(date +%s)
program "$version"
code=$?
if [ "$code" -ne 0 ] && [ ! -e "$versions/$version/ok" ] && [ $(($(date +%s) - started)) -lt 15 ] && old=$(named "$here/previous") && [ "$old" != "$version" ]; then
  echo "RobinCLI $version did not start, so $old is running." >&2
  program "$old"
  code=$?
  if [ "$code" -eq 0 ]; then
    { echo "never reached the prompt" >"$versions/$version/bad"; } 2>/dev/null
    put "$here/current" "$old"
  fi
fi
exit "$code"
