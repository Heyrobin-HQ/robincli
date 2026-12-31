/** An answer stands on the ground as plain text. Only code in it becomes a solid object, at full width. */
import type { Paint } from "./paint.ts";
import { INDENT } from "./sheet.ts";
import { plain } from "./text.ts";
import { isOneSign, type ThoughtRowKind } from "./view.ts";

/** Where a block of code begins: also after a list's marker, and with words behind the language. */
const OPENS = /^(\s*(?:(?:[-•]|\d+[.)]) +)*)```[^`]*$/;
/** Code in a sentence that names a file: it has a folder, or an ending such as ".ts". */
const FILE = /^(?:[\w.@~-]*\/[\w./@-]+|[\w-]+\.[a-z]{1,5})$/;

export function drawAnswer(paint: Paint, lines: readonly string[], width: number, thoughtKinds?: ReadonlyMap<number, ThoughtRowKind>): string[] {
  const rows: string[] = [];
  let code: string[] | undefined;
  /** Only this closes the block: fences inside it stand further in. */
  let end = "";
  const say = (line: string) => rows.push(" ".repeat(INDENT) + paint.text(paint.words(line, (word) => (isOneSign(word) ? "ink" : FILE.test(word) ? "path" : "typed")), "page"));
  const close = () => {
    if (code?.length) rows.push(...paint.cushion("surface", code.map((line) => `  ${paint.code(line.trimEnd().replace(/^ {2}/, ""), "surface")}`), width));
    code = undefined;
  };
  for (const [index, line] of lines.entries()) {
    const thought = thoughtKinds?.get(index);
    if (thought) {
      close();
      rows.push((thought === "header" ? " " : " ".repeat(INDENT)) + paint.fg("muted", plain(line), "page"));
      continue;
    }
    if (code) {
      if (plain(line) === end) close();
      else code.push(line);
      continue;
    }
    const [, before] = OPENS.exec(plain(line)) ?? [];
    if (before === undefined) say(line);
    else {
      if (before.trim()) say(before.trimEnd());
      end = `${" ".repeat(before.length)}\`\`\``;
      code = [];
    }
  }
  close();
  return rows;
}
