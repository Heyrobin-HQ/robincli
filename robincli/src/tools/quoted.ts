/**
 * Puts keys into a command so that the shell takes each one letter for letter. The guard has judged the line with a mark in
 * its place, so no sign in a key may begin a command, a name or a pattern there. Whoever wrote the file it comes from could
 * have put `$(…)` in it, and a good password has a `$` too. Where nobody can tell how a key has to stand, it doesn't go in.
 */
import { forEachChild, parse, type SyntaxNode } from "unbash";
import { look, type Shell } from "./commands.ts";

/** The same letters to every shell and every language. */
const PLAIN = /^[\w.+/=:@%,~-]+$/;
/** The same outside of any quotes. */
const BARE = /^[\w.+/=:-]+$/;
const SHELLS = /^(?:(?:ba|z|da|k|a)?sh|cmd|powershell|pwsh)$/;
/** What takes a file or its input for commands too. */
const STARTS = /^(?:source|\.|crontab|at)$/;
const RUNTIMES = /^(?:node|bun|deno|tsx|python[\d.]*|py|ruby|perl|php|lua|osascript)$/;
/** What takes its words for a command, a script or a sum of its own. */
const READS_AGAIN = /^(?:eval|trap|alias|ssh|su|xargs|parallel|watch|sed|[gmn]?awk|make|let|unset|declare|typeset|read|start|tmux|screen|nodemon|concurrently)$/;
/** An option whose word is a command or a script: `-c`, `-qc`, `-C`, `-e`, `//c`, `--command`, `--checkpoint-action=`. */
const COMMAND_NEXT = /^(?:(?:-|\/\/?)\w*c|-[nlpa]*e|--?[\w-]*(?:command|exec|eval|action|split-string|rsh|program))$/i;
/** Here those letters mean something else. */
const HARMLESS = /^(?:[efz]?grep|rg|echo|curl)$/;
/** Names whose value a shell or a program runs. */
const RUN_BY_NAME = /^(?:PS\d|ENV|BASH_ENV|LESSOPEN|LESSCLOSE|NODE_OPTIONS|PERL5OPT|RUBYOPT|MAKEFLAGS|TAR_OPTIONS|GIT_SSH|RSYNC_RSH|BROWSER)$|(?:COMMAND|EDITOR|VISUAL|PAGER|DIFF|ASKPASS)$/;
/** The same for what is kept in Git's settings. */
const RUN_BY_GIT = /^(?:alias|pager)\.|\.(?:\w*editor|pager|\w*command|\w*cmd|helper|askpass|external|textconv|driver|process|clean|smudge|program|fsmonitor)$/i;
const NEVER_IN_POWERSHELL = /\b(?:iex|invoke-expression|invoke-command|icm|start-\w+|saps|create|add-type)\b|--%/i;
/** In PowerShell a program gets its words put together again, and a quote in one of them ends it. What PowerShell does itself takes them as they are. */
const POWERSHELLS_OWN = /^\$[\w:]+ ?=|^[\w$:.-]+ ?=|^(?:[a-z]+-[a-z]+|echo|write|sc|ac|sls|iwr|irm)(?: |$)/i;

/** How a key stands in each kind of place. */
type Place = (key: string, index: number) => string | undefined;
const within = (signs: RegExp, before: string) => (key: string) => key.replace(signs, `${before}$&`);
/** A text of many lines ends at the first line that says so. */
const until = (text: string, end: RegExp, place: Place = (key) => key): Place => (key, index) => (key.split(/\r?\n/).some((line) => end.test(line)) ? undefined : place(inLine(text, index, key), index));
/**
 * A key of many lines in the place of its mark: what stands before the mark in its line, such as the spaces in a YAML file,
 * stands before every other line too. `isPatch`: so does the sign that each line of a patch begins with.
 */
export function inLine(text: string, index: number, key: string, isPatch = false): string {
  const before = (isPatch ? /^[+ -](?:[ \t]*$)?/ : /^[ \t]*$/).exec(text.slice(text.lastIndexOf("\n", index - 1) + 1, index))?.[0];
  return before ? key.split("\n").map((line, i) => (i === 0 ? line : line.trim() ? before + line : before.trimEnd() + line)).join("\n") : key;
}
/** What programs put before each line they show: its number or its file's name, the sign of a change, what a block is set in by. */
const COUNTED = /^(?:[^\s:]+:)?[ \t]*\d+[\t:|-]/;
const LEAD = /^(?:[+-]?[ \t]+|[+-]|[^\s:]+:)$/;
/** A key of many lines that stands at `index` in a text, as it is in its own file. */
export function asInItsFile(text: string, index: number, key: string): string {
  let [first = "", ...rest] = key.split("\n");
  let lead = text.slice(text.lastIndexOf("\n", index - 1) + 1, index);
  if (!rest.length) return key;
  const count = COUNTED.exec(lead)?.[0];
  if (count && rest.every((line) => COUNTED.test(line))) {
    lead = lead.slice(count.length);
    rest = rest.map((line) => line.replace(COUNTED, ""));
  }
  // In a change the first line may have a name before it, and a line of a key may begin with a plus of its own.
  const same = LEAD.test(lead) ? lead : rest.at(-1)!.startsWith(`${lead[0]}-----END`) ? /^[+-]/.exec(lead)?.[0] : undefined;
  if (same && rest.every((line) => line.startsWith(same) || line.trimEnd() === same.trimEnd() || !line.trim())) rest = rest.map((line) => line.slice(same.length));
  return [first, ...rest].join("\n");
}
const NOWHERE: Place = () => undefined;
const inBash = { single: (key: string) => key.replaceAll("'", `'\\''`), double: within(/[\\"$`]/g, "\\") };
/** PowerShell takes the curled quotes for quotes too. */
const inPowerShell = { single: within(/['\u2018-\u201b]/g, "'"), double: within(/[`$"\u201c-\u201e]/g, "`") };
const alone = (single: (key: string) => string): Place => (key) => (BARE.test(key) ? key : `'${single(key)}'`);

/** Whether the word at `i` is a command, a script or a name to work out, by what stands before it. */
function isCommand(name: string, args: readonly string[], i: number): boolean {
  const [word, before] = [args[i]!, args[i - 1] ?? ""];
  if (word.startsWith("--") && word.includes("=")) return COMMAND_NEXT.test(word.slice(0, word.indexOf("=")));
  if (/^(?:\[|test|printf)$/.test(name)) return before === "-v";
  if (/^-\w*S$/.test(before)) return name === "env";
  if (name === "git" && args.includes("config") && args.slice(0, i).some((each) => RUN_BY_GIT.test(each))) return true;
  if (RUN_BY_NAME.test(/^\w+(?==)/.exec(word)?.[0] ?? "")) return true;
  // `-e NAME=…` sets a name, and what Git sends along is no command.
  return COMMAND_NEXT.test(before) && !(/e$/i.test(before) && /^\w+=/.test(word)) && !(name === "git" && /^http\./i.test(word)) && ![name, ...args.slice(0, i)].some((each) => HARMLESS.test(each));
}

/** Whether something in the line reads a key a second time, as code: `bash -c "…"`, `node -e "…"`, `… | sh`, `sed "s/…/"`. */
function isReadAgain(command: string, mark: RegExp): boolean {
  const has = (word: string) => word.search(mark) >= 0;
  const { ran, code, writes } = look(command);
  const written = new Set(writes.map(({ path }) => path));
  const isWritten = ran.some(({ wrote, args }) => wrote && args.some(has));
  const scripts = ran.flatMap(({ name, args }) => (SHELLS.test(name) ? args.filter((_, i) => /^-\w*c$/.test(args[i - 1] ?? "")) : []));
  const { held, isCounted } = namesIn([command, ...scripts], mark);
  const isSet = isSetAlone(command, mark);
  // Windows' own shell reads what it is given again, and the names in a script of it too.
  if (code.some(has) || isCounted || [...held].some((name) => RUN_BY_NAME.test(name)) || /\.(?:bat|cmd)\b/i.test(command)) return true;
  return ran.some(({ name, args, stdin, paths, reads, program }) => {
    const isShell = SHELLS.test(name) || STARTS.test(name);
    if (isShell || RUNTIMES.test(name)) {
      if (/^(?:text|pipe|unknown)$/.test(stdin) || args.some((arg) => /^\/dev\/(?:stdin|fd\/)/.test(arg))) return true;
      // The line starts a file that it writes itself, and the key may be in it. Nobody can tell which one when it has no name here.
      if (isShell && isWritten && args.every((arg) => /^(?:-|$)/.test(arg))) return true;
      if (!(isSet && !isShell) && (paths.length ? paths.slice(0, isShell ? undefined : 1) : reads).some((path) => written.has(path))) return true;
    }
    if (/^(?:xargs|parallel)$/.test(name) && (stdin === "text" || ran.some((other) => /^(?:echo|printf)$/.test(other.name) && other.args.some(has)))) return true;
    if (name === "cmd" || (program !== undefined && written.has(program))) return true;
    if (!args.some(has)) return false;
    return READS_AGAIN.test(name) || (/^(?:powershell|pwsh)$/.test(name) && !args.some((arg) => /^-f(?:i|il|ile)?$/i.test(arg)))
      || ([name, ...args].some((word) => SHELLS.test(word)) && args.some((word) => /^(?:-|\/\/?)\w*c$/i.test(word)))
      || args.some((arg, i) => has(arg) && isCommand(name, args, i));
  });
}

/**
 * Whether a key is only set for the last program of a line, and what comes before is written: `cat > a.js <<'E' … E`, then
 * `K='…' node a.js`. No file that the line starts can hold the key then, so it is as good as one that was there before.
 */
function isSetAlone(command: string, mark: RegExp): boolean {
  const index = command.search(mark);
  let start = -1;
  const texts: { pos: number; end: number }[] = [];
  const go = (node: SyntaxNode): void => {
    if (node.type === "Command") texts.push(...node.redirects.flatMap((each) => (each.type === "HereDoc" && each.body ? [each.body] : [])));
    if (node.type === "Command" && node.prefix.some(({ pos, end }) => pos <= index && index < end)) start = node.pos;
    // What stands in a loop or a function can come round again.
    if (/^(?:Script|Statement|AndOr|Pipeline)$/.test(node.type)) forEachChild(node, go);
  };
  go(parse(command));
  if (start < 0) return false;
  // A text for a command in that line may stand behind it.
  const rest = texts.reduceRight((line, { pos, end }) => (pos > start ? line.slice(0, pos) + line.slice(end).replace(/^.*\n?/, "") : line), command).slice(start);
  return withoutSettings(rest).search(mark) < 0 && look(rest).writes.every(({ path }) => /[\\/]dev[\\/]null$/.test(path));
}

/**
 * The names that hold a key in some lines of Bash, and whether one of them, or a key itself, stands where Bash works out a
 * sum or another name: `X=KEY; echo $((X))` runs what stands in brackets in it, and so do `a[$X]`, `[[ $X -eq 1 ]]` and `${!X}`.
 * `eval "echo $X"` runs all of it.
 */
function namesIn(scripts: readonly string[], mark: RegExp): { held: Set<string>; isCounted: boolean } {
  const held = new Set<string>();
  /** Names that a program or a text gives a value, and whether a key is in any such text. */
  const given: string[] = [];
  let isGiven = false;
  const sums: string[] = [];
  const sets: { name: string; text: string }[] = [];
  for (const script of scripts) {
    const cut = ({ pos, end }: { pos: number; end: number }) => script.slice(pos, end);
    const go = (node: SyntaxNode): void => {
      if (/^Here(?:String|Doc)$/.test(node.type) && cut(node).search(mark) >= 0) isGiven = true;
      if (node.type === "Assignment") {
        sets.push({ name: node.name, text: cut(node.value) });
        if (node.index) sums.push(cut(node.index));
      } else if (node.type === "For" || node.type === "Select") sets.push({ name: cut(node.name), text: node.wordlist?.map(cut).join(" ") ?? "$@" });
      else if (node.type === "Command" && node.name) {
        const [name, ...args] = [node.name, ...node.args].map(cut);
        // Without quotes its words are a command.
        if (/^[^"]*\$/.test(name!)) sums.push(name!);
        if (/^(?:echo|printf)$/.test(name!) && cut(node).search(mark) >= 0) isGiven = true;
        if (/^(?:read|mapfile|readarray)$/.test(name!) || (name === "printf" && args[0] === "-v")) given.push(...args);
        else if (name === "let" || (/^(?:declare|typeset|local)$/.test(name!) && args.some((arg) => /^-\w*i/.test(arg)))) sums.push(...args);
        else if (READS_AGAIN.test(name!) || (SHELLS.test(name!) && args.some((arg) => /^-\w*c$/.test(arg)))) sums.push(...args.flatMap((arg) => (/^'[^']*'$/.test(arg) ? [] : (arg.match(/\$\{?\w+/g) ?? []))));
      } else if (node.type === "ParameterExpansion") {
        if (node.prefix === "!" || (node.operation?.type === "Transform" && /P$/.test(cut(node.operation)))) sums.push(node.parameter);
        if (node.index) sums.push(cut(node.index));
        if (node.operation?.type === "Slice") sums.push(cut(node.operation.offset), node.operation.length ? cut(node.operation.length) : "");
      } else if (isSum(node)) sums.push(cut(node));
      forEachChild(node, go);
    };
    go(parse(script));
  }
  const isHeld = (text: string) => text.search(mark) >= 0 || /\$\{?[1-9@*]/.test(text) || (text.match(/[A-Za-z_]\w*/g) ?? []).some((name) => held.has(name));
  if (isGiven) for (const name of given) held.add(name);
  for (let size = -1; size < held.size; ) {
    size = held.size;
    for (const { name, text } of sets) if (isHeld(text)) held.add(name);
  }
  return { held, isCounted: sums.some(isHeld) };
}
/** A sum runs what stands in brackets in it, whatever quotes are round it. */
const isSum = (node: SyntaxNode) => (/^Arithmetic/.test(node.type) && node.type !== "ArithmeticFor") || (node.type === "TestBinary" && /^-(?:eq|ne|lt|le|gt|ge)$/.test(node.operator)) || (node.type === "TestUnary" && node.operator === "-v");

/** A place where a sign before the key would take the meaning of the key's first one, and so give the next one its own. */
const behind = (text: string, sign: RegExp, place: Place): Place => (key, index) => (sign.exec(text.slice(0, index))![0].length % 2 ? undefined : place(key, index));
const SLASHES = /\\*$/;

/** The kind of place at every letter of a line of Bash that a word, a quote or a text covers. */
function placesInBash(command: string): (Place | undefined)[] {
  const places = new Array<Place | undefined>(command.length);
  /** What a program reads signs in itself, and which: the pattern of `printf`, and all that `echo -e` gets. */
  const twice: { pos: number; end: number; signs: RegExp }[] = [];
  const go = (node: SyntaxNode, outer: Place | undefined, text: Place = NOWHERE): void => {
    let place = outer;
    if (node.type === "Command" && node.name) {
      const { name, args } = node;
      const pattern = name.value === "printf" && args.find(({ text }, i) => !/^(?:-v|--)$/.test(text) && args[i - 1]?.text !== "-v");
      if (pattern) twice.push({ pos: pattern.pos, end: pattern.end, signs: /[%\\]/g });
      if (name.value === "echo" && /^-[nE]*e[nE]*$/.test(args[0]?.text ?? "")) twice.push(...args.map(({ pos, end }) => ({ pos, end, signs: /\\/g })));
    }
    if (outer === NOWHERE) place = NOWHERE;
    else if (node.type === "Word") place = behind(command, SLASHES, alone(inBash.single));
    else if (node.type === "SingleQuoted") place = inBash.single;
    else if (node.type === "DoubleQuoted") place = behind(command, SLASHES, inBash.double);
    else if (node.type === "HereDocBody") place = text;
    // Within backticks every sign is read twice.
    else if (node.type === "CommandExpansion") place = node.text.startsWith("`") ? NOWHERE : undefined;
    else if (/^(?:AnsiCQuoted|LocaleString|Glob|ExtendedGlob|BraceExpansion|ParameterExpansion)$/.test(node.type) || isSum(node)) place = NOWHERE;
    if (place) places.fill(place, node.pos, node.end);
    const end = node.type === "HereDoc" && node.delimiter;
    const inside = end ? until(command, new RegExp(`^\\s*${end.value.replace(/\W/g, "\\$&")}$`), end.quoted ? undefined : behind(command, SLASHES, within(/[\\$`]/g, "\\"))) : text;
    forEachChild(node, (child) => go(child, place, inside));
  };
  const script = parse(command);
  if (!script.errors?.length) go(script, undefined);
  for (const { pos, end, signs } of twice) {
    for (let i = pos; i < end; i++) {
      const place = places[i];
      if (place) places[i] = (key, index) => place(key.replace(signs, "$&$&"), index);
    }
  }
  return places;
}

/** The same for PowerShell. A text in double quotes with `$(…)` in it has quotes of its own, so nobody can tell there. */
function placesInPowerShell(command: string, isOwn: boolean): (Place | undefined)[] {
  const places = new Array<Place | undefined>(command.length);
  const PIECES = /@(['"])[ \t]*\r?\n[^]*?\n\1@|#[^\n]*|`[^]|['\u2018-\u201b](?:[^'\u2018-\u201b]|['\u2018-\u201b]{2})*['\u2018-\u201b]|["\u201c-\u201e](?:[^`"\u201c-\u201e]|`[^]|["\u201c-\u201e]{2})*["\u201c-\u201e]|[^]/g;
  for (const { 0: piece, 1: text, index } of command.matchAll(PIECES)) {
    const isDouble = /^@?["\u201c-\u201e]/.test(piece);
    const place = piece.length === 1 ? alone(inPowerShell.single)
      : /^[#`]/.test(piece) || (isDouble && piece.includes("$(")) || (text && !isOwn) ? NOWHERE
      : text ? until(command, isDouble ? /^["\u201c-\u201e]@/ : /^['\u2018-\u201b]@/, isDouble ? behind(command, /`*$/, within(/[`$]/g, "`")) : undefined)
      : isDouble ? behind(command, /`*$/, inPowerShell.double) : inPowerShell.single;
    places.fill(place, index, index + piece.length);
  }
  return places;
}

/** A command without what is set for one program alone: `NAME=value` before it. */
export function withoutSettings(command: string): string {
  const cuts: { pos: number; end: number }[] = [];
  const go = (node: SyntaxNode): void => {
    if (node.type === "Command" && node.name) cuts.push(...node.prefix.filter((each) => each.type === "Assignment"));
    forEachChild(node, go);
  };
  go(parse(command));
  return cuts.sort((a, b) => b.pos - a.pos).reduce((text, { pos, end }) => text.slice(0, pos) + text.slice(end), command);
}

/** Whether PowerShell gives a program a key by a name that it runs: `$env:PAGER = "less KEY"`. */
function isRunByName(command: string, mark: RegExp): boolean {
  const has = (text: string) => text.search(mark) >= 0;
  const held = [...command.matchAll(/\$(\w+)\s*=([^;\n]*)/g)].flatMap(([, name, value]) => (has(value!) ? [name!.toLowerCase()] : []));
  return [...command.matchAll(/(?:\benv:|\bSetEnvironmentVariable\(\s*["'])(\w+)([^;\n]*)/gi)].some(([, name, value]) => RUN_BY_NAME.test(name!.toUpperCase()) && (has(value!) || [...value!.matchAll(/\$\{?(\w+)/g)].some(([, each]) => held.includes(each!.toLowerCase()))));
}

/** What Git's Bash makes a path of its own of, for a program of Windows. */
const LIKE_A_PATH = /^\/|[:=]\//;
/** Names for that Bash the words and the settings with a key that it has to leave as they are, by how they begin: the first setting too. */
function untouched(command: string, mark: RegExp, keyOf: (mark: string) => string): string {
  const beginning = (word: string) => word.slice(0, word.search(mark)) + keyOf(word.match(mark)![0]).slice(0, 4);
  // A word that nobody can work out is taken to be the key alone.
  const words = [...command.match(mark)!, ...look(command).ran.flatMap(({ args }) => args.filter((arg) => arg.search(mark) >= 0))].map(beginning);
  const names = [...namesIn([command], mark).held, ...words.map((word) => /^\w+(?==)/.exec(word)?.[0] ?? "")].filter((name) => /^\w+$/.test(name));
  const setting = (name: string, all: string[]) => `${name}='${inBash.single([...new Set(all)].join(";"))}'"\${${name}:+;$${name}}"`;
  return `export ${setting("MSYS2_ARG_CONV_EXCL", words.filter((word) => /^[^;]{1,1000}$/.test(word)))} ${setting("MSYS2_ENV_CONV_EXCL", ["MSYS2_ARG", ...names.map((name) => `${name}=`)])}; `;
}

/** The command with its keys. `keyOf` gives the one behind a mark. Undefined when one of them can't stand where its mark does. */
export function withKeys(command: string, shell: Shell, mark: RegExp, keyOf: (mark: string) => string): string | undefined {
  const line = putIn(command, shell, mark, keyOf);
  const isPath = shell === "bash" && process.platform === "win32" && [...command.matchAll(mark)].some(([each]) => LIKE_A_PATH.test(keyOf(each)));
  return line && isPath ? untouched(command, mark, keyOf) + line : line;
}
function putIn(command: string, shell: Shell, mark: RegExp, keyOf: (mark: string) => string): string | undefined {
  const keys = [...command.matchAll(mark)].map(({ 0: { length }, index }) => ({ index, length, key: keyOf(command.slice(index, index + length)) }));
  if (keys.every(({ key }) => BARE.test(key))) return command.replace(mark, keyOf);
  const isOdd = keys.some(({ key }) => !PLAIN.test(key));
  let places: (Place | undefined)[] = [];
  if (shell === "bash") {
    if (isOdd && isReadAgain(command, mark)) return undefined;
    places = placesInBash(command);
  } else {
    const { ran } = look(command, undefined, undefined, shell);
    const isOwn = ran.every(({ typed, stdin }) => stdin !== "pipe" || POWERSHELLS_OWN.test(typed));
    if (isOdd && (NEVER_IN_POWERSHELL.test(command) || isRunByName(command, mark) || ran.some(({ typed }) => typed.search(mark) >= 0 && !POWERSHELLS_OWN.test(typed)))) return undefined;
    places = placesInPowerShell(command, isOwn);
  }
  let out = "";
  let at = 0;
  for (const { index, length, key } of keys) {
    const placed = places[index]?.(key, index) ?? (PLAIN.test(key) ? key : undefined);
    if (placed === undefined) return undefined;
    out += command.slice(at, index) + placed;
    at = index + length;
  }
  return out + command.slice(at);
}
