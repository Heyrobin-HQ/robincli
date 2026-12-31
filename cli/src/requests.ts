/**
 * The program may end at any moment, also on Windows. Node reads answers with a small WebAssembly program, and right after
 * the first answer V8 compiles that a second time in the background. A process.exit() in that moment stops with "Assertion
 * failed: !(handle->flags & UV_HANDLE_CLOSING), file src\win\async.c" on the person's screen. Measured on 23 December with
 * Node 24.6: up to 14 quits of 20 within 200 ms of the first answer, and none of 240 with the second compile switched off.
 * V8 settles that for each module when it first compiles it, so after the first answer everything is as it was. Pi brings a
 * fetch of its own with a program of its own, so each fetch has its first answer.
 */
import { setFlagsFromString } from "node:v8";

/** The fetches that wait for their first answer. The second compile is off as long as there is one. */
const waiting = new Set<typeof fetch>();

function compileTwice(isOn: boolean): void {
  for (const name of ["wasm-tier-up", "wasm-dynamic-tiering"]) setFlagsFromString(`--${isOn ? "" : "no-"}${name}`);
}

/** The same fetch. The program can end right after its first answer. */
export function quittable(get: typeof fetch): typeof fetch {
  let isSettled = process.platform !== "win32";
  return (input, init) => {
    if (isSettled) return get(input, init);
    if (!waiting.size) {
      compileTwice(false);
      // The code that V8 keeps for the next start (robincli/scripts/cli.js) only fits a program with the same switches.
      process.prependOnceListener("exit", () => compileTwice(true));
    }
    waiting.add(get);
    const asked = get(input, init);
    // Without an answer nothing is compiled yet, so the next request does the same.
    asked.then(() => {
      isSettled = true;
      if (waiting.delete(get) && !waiting.size) compileTwice(true);
    }, () => undefined);
    return asked;
  };
}
