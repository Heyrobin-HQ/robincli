/**
 * Command lines that code in another language hands on: `os.system("rm -rf x")`, `spawnSync("rm", ["-rf", "x"])`. bash.ts
 * reads each of them like one that was typed.
 */

/** `line`: a text for the shell. `args`: a program and its words, undefined where nobody can tell one. `untold`: a text with something in it that nobody can tell. `isElsewhere`: it is given a folder of its own. */
export type Handed = ({ line: string } | { args: (string | undefined)[] } | { untold: string }) & { isElsewhere: boolean };

const CALLS = /\b(?:os\.(?:system|popen)|subprocess\.(?:run|call|check_call|check_output|Popen|getoutput|getstatusoutput)|execSync|spawnSync|execFileSync|shell_exec|passthru|proc_open|(?:os|io)\.(?:execute|popen))\s*\(\s*|(?<![.\w])(?:system|popen)\s*\(?\s*(?=["'])/g;
/** Names that are something else where the code doesn't start programs at all. */
const NODE_CALLS = /\b(?:exec|spawn|execFile|execa|execaCommand)\s*\(\s*/g;
/** A text in quotes, with what Python puts before it. */
const TEXT = /([a-zA-Z]{0,2})("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)/y;

/** The text that stands here, and where it ends. `isTold`: no value of the code is put into it. */
function textAt(code: string, from: number, name: string): { text: string; end: number; isTold: boolean } | undefined {
  TEXT.lastIndex = from;
  const [whole, prefix = "", quoted = ""] = TEXT.exec(code) ?? [];
  if (whole === undefined) return undefined;
  const text = quoted.slice(1, -1);
  const isFilled = quoted[0] === "`" ? /[$#]\{/.test(text) : /f/i.test(prefix) ? /\{/.test(text) : quoted[0] === '"' && (name === "ruby" ? /#\{/.test(text) : /^(perl|php)$/.test(name) && /[$@]\w/.test(text));
  return { text: /r/i.test(prefix) ? text : text.replace(/\\(["'`\\])/g, "$1"), end: from + whole.length, isTold: !isFilled };
}
/** The words from here to the end of the list, or of what the call is given. */
function wordsAt(code: string, from: number, name: string): (string | undefined)[] | undefined {
  const found: (string | undefined)[] = [];
  for (let at = from; at < code.length; ) {
    at += /^[\s,]*/.exec(code.slice(at))![0].length;
    if (/[\])]/.test(code[at] ?? "")) return found;
    const one = textAt(code, at, name);
    const end = one && /^\s*[,\])]/.test(code.slice(one.end)) ? one.end : at + Math.max(/^[^,\])]*/.exec(code.slice(at))![0].length, 1);
    found.push(one?.isTold && end === one.end ? one.text : undefined);
    at = end;
  }
  return undefined;
}
const listAt = (code: string, from: number, name: string) => (code[from] === "[" ? wordsAt(code, from + 1, name) : undefined);

export function handedOn(name: string, code: string): Handed[] {
  const calls = [...code.matchAll(CALLS), ...(/child_process|\bexeca\b/.test(code) ? code.matchAll(NODE_CALLS) : [])];
  const found = calls.flatMap(({ 0: call, index }): Handed[] => {
    const from = index + call.length;
    const isElsewhere = /^[^\n]{0,300}\bcwd\b/.test(code.slice(from));
    const args = listAt(code, from, name);
    if (args) return [{ args, isElsewhere }];
    const first = textAt(code, from, name);
    if (!first) return [];
    const rest = code.slice(first.end);
    // `spawnSync("rm", ["-rf", "x"])`, and `system("rm", "-rf", "x")` in Perl and Ruby.
    const more = /^\s*,\s*/.exec(rest);
    const list = more ? (/^system/.test(call) ? wordsAt : listAt)(code, first.end + more[0].length, name) : undefined;
    if (list) return [{ args: [first.isTold ? first.text : undefined, ...list], isElsewhere }];
    // `"rm -rf " + path`, `"rm -rf %s" % path`, `"rm -rf {}".format(path)`
    // awk puts texts together with nothing in between.
    return [first.isTold && !(name === "awk" ? /^\s*[^)\s]/ : /^\s*[+%.]/).test(rest) ? { line: first.text, isElsewhere } : { untold: first.text, isElsewhere }];
  });
  // `...` starts a program in these, and in Bun behind a dollar.
  const ticks = /^(ruby|perl|php)$/.test(name) ? /()`((?:\\.|[^`\\])*)`/g : /^(node|bun|deno|tsx)$/.test(name) ? /(?<![\w)\]])(\$)`((?:\\.|[^`\\])*)`/g : undefined;
  for (const [, , text = ""] of ticks ? code.matchAll(ticks) : []) found.push({ ...(/[$#]\{|^[^$]*\$\w/.test(text) && !/^(node|bun|deno|tsx)$/.test(name) ? { untold: text } : /\$\{/.test(text) ? { untold: text } : { line: text }), isElsewhere: false });
  return found;
}
