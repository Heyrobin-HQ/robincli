import "../../cli/src/programs.ts";
import { systemIo } from "../../cli/src/io.ts";
import { main } from "../src/main.ts";

const isBeside = process.argv[2] === "--beside" && process.connected && typeof process.send === "function";
void main(process.argv.slice(2), systemIo()).then((code) => {
  if (code !== undefined) process.exitCode = code;
  if (isBeside) process.exit(code ?? (typeof process.exitCode === "number" ? process.exitCode : 0));
});
