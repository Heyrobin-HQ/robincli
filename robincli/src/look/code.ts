/**
 * Pi colours a whole signature like the function's name: the brackets, the colon and the type behind it. Here only names
 * keep a colour, a type gets the colour of types, and everything between them is quiet.
 */

/** How the terminal is told each colour. */
export type CodeInks = Record<"name" | "type" | "variable" | "punctuation", string>;

const PIECE = /(\x1b\[38;[\d;]+m)([^\x1b]+)/g;
const WORDS = /[\p{L}\p{N}_$!]+|[^\p{L}\p{N}_$!]+/gu;
/** What stands right before a type: the end of the parameters, an arrow or a colon. */
const BEFORE_TYPE = /(\)|->|:)\s*$/;

export function quietCode(line: string, inks: CodeInks): string {
  let before = "";
  return line.replace(PIECE, (piece: string, ink: string, text: string, at: number) => {
    const start = before;
    before += text;
    if (ink !== inks.name && ink !== inks.type && ink !== inks.variable) return piece;
    return text.replace(WORDS, (part: string, from: number) => {
      if (/^\s/.test(part) && !part.trim()) return part;
      if (!/^[\p{L}\p{N}_$!]/u.test(part)) return inks.punctuation + part;
      if (ink !== inks.name) return ink + part;
      const isCalled = /^(?:\x1b\[[\d;]*m)*\s*\(/.test(line.slice(at + ink.length + from + part.length));
      return (BEFORE_TYPE.test(start + text.slice(0, from)) && !isCalled ? inks.type : inks.name) + part;
    });
  });
}
