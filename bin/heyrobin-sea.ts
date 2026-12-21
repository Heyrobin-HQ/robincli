// The entry of the single-file heyrobin (scripts/release.mjs): the same program as bin/heyrobin.ts, without the top-level
// await a CommonJS bundle can't have. An update on Windows leaves the replaced file beside the new one; it goes here.
import { rm } from "node:fs/promises";
import { systemIo } from "../src/io.ts";
import { main } from "../src/main.ts";

if (process.platform === "win32") void rm(`${process.execPath}.old`, { force: true }).catch(() => undefined);
void main(process.argv.slice(2), systemIo()).then((code) => {
  process.exitCode = code;
});
