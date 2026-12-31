/**
 * Whether a command line only looks, or only stays on this computer. Both are asked the same way round: a line passes when
 * every part of it is known to be harmless, and whatever isn't known counts as more. So no list of dangerous programs is
 * kept here, and a new one needs no entry.
 */
import { type Assignment, type CompoundList, parse, type ParsedScript, type PipelineNode, type AndOr, type Redirection, type TestExpression, type Word, type WordPart } from "unbash";

const words = (text: string) => new Set(text.split(/\s+/));

/** What stands in a word for a part that nobody can tell: HELD stays in the word, LOOSE can become several words or none. */
const HELD = "\0";
const LOOSE = "\x01";
/** A path on another computer. Windows goes there to look, and signs in. */
const AFAR = /^[\\/]{2}/;

/** Programs that only look, whatever words they get. */
const LOOKS = words(
  "ls dir cat head tail grep egrep fgrep pwd stat df which where type echo cut tr diff cmp comm basename dirname realpath readlink nl tac uname whoami seq sleep od hexdump printenv true false : exit cd chdir pushd popd",
);
/** What PowerShell brings itself, with the short names. */
const CMDLETS = words(
  "get-childitem gci ls dir get-content gc cat type get-item gi select-string sls select-object select measure-object measure where-object where sort-object sort group-object group format-table ft format-list fl out-string out-null test-path resolve-path split-path join-path write-output write echo get-location gl pwd set-location sl cd chdir push-location pushd pop-location popd get-command gcm get-date compare-object compare diff get-filehash get-member gm convertfrom-json",
);
/** Programs that write or start something with the wrong option, and the options that don't. */
const ONLY: Record<string, RegExp> = {
  rg: /^(\+.*|-[^-].*|--(files|type|type-not|type-list|glob|iglob|hidden|no-ignore[\w-]*|line-number|no-line-number|column|heading|no-heading|colors?|count|count-matches|context|after-context|before-context|files-with-matches|files-without-match|ignore-case|case-sensitive|smart-case|fixed-strings|word-regexp|line-regexp|regexp|file|invert-match|max-count|max-depth|max-filesize|max-columns|multiline|multiline-dotall|only-matching|pcre2|sort|sortr|stats|trim|vimgrep|json|with-filename|no-filename|follow|null|text|passthru|no-messages|no-config|quiet|replace|unrestricted|threads|version|help)(=.*)?)$/s,
  fd: /^(-[^-xXl]+|--(type|extension|hidden|no-ignore[\w-]*|unrestricted|max-depth|min-depth|exact-depth|exclude|glob|regex|fixed-strings|absolute-path|relative-path|follow|full-path|print0|size|changed-within|changed-before|color|ignore-case|case-sensitive|max-results|base-directory|search-path|version|help)(=.*)?)$/s,
  sort: /^(-[bdfghiMnRrsuVz]*([kt].*)?|--(reverse|numeric-sort|unique|human-numeric-sort|version-sort|ignore-case|stable|key|field-separator)(=.*)?)$/s,
  tree: /^(-[aCdDfFghiJlnNpqQrsStuvxX]*[LIP]?\d*|--(noreport|dirsfirst|filesfirst|gitignore|prune|du|filelimit|charset|sort|matchdirs|ignore-case|version|help)(=.*)?)$/s,
  file: /^(-[bhikLrsz0]+|--(brief|mime[\w-]*|dereference|no-dereference))$/,
  base64: /^(-[diw]\d*|--(decode|ignore-garbage|wrap)(=\d+)?)$/,
  less: /^-[NRSXFiIMmEeGnrs]+$/,
  more: /^-\d+$/,
};
ONLY.fdfind = ONLY.fd!;
/** Whether every word is an operand that can't turn into an option, or an option of those. */
const fits = (given: string[], allowed: RegExp) => given.every((word) => !word.includes(LOOSE) && word[0] !== HELD && (/^--?$|^[^-+]|^$/.test(word) || allowed.test(word)));

/** One part of a sed script that prints, deletes or replaces. The others can write a file and run a command. */
const SED_PART = (() => {
  const inside = (end: string) => `(?:\\\\.|\\[\\^?\\]?[^\\]${end}\\n]*\\]|[^\\[\\\\${end}\\n])*`;
  const at = `(?:\\d+(?:~\\d+)?|\\$|\\/${inside("\\/")}\\/I?)`;
  const replace = ["\\/", "|", "#", ",", "@"].map((mark) => `s\\${mark.at(-1)}${inside(mark)}\\${mark.at(-1)}(?:\\\\[^\\n]|[^\\\\${mark}\\n])*\\${mark.at(-1)}[gpiI\\d]*`).join("|");
  return new RegExp(`^\\s*(?:${at}(?:\\s*,\\s*[+~]?${at})?)?\\s*!?\\s*(?:[pdq=]|${replace})?\\s*$`);
})();
function sed(given: string[]): boolean {
  const scripts: string[] = [];
  const rest: string[] = [];
  for (let i = 0; i < given.length; i++) {
    const word = given[i]!;
    if (/^(-[nErsuz]*e|--expression)$/.test(word)) scripts.push(given[++i] ?? HELD);
    else if (/^--expression=/.test(word)) scripts.push(word.slice(13));
    else if (word.startsWith("-") && word !== "-") {
      if (!/^(-[nErsuz]+|--(quiet|silent|regexp-extended|posix|separate|unbuffered|null-data))$/.test(word)) return false;
    } else rest.push(word);
  }
  if (!scripts.length) scripts.push(rest.shift() ?? HELD);
  // A file's name that nobody knows could be an option too.
  if (rest.some((word) => word[0] === HELD || word.includes(LOOSE))) return false;
  return scripts.every((script) => !/[\0\x01]/.test(script) && split(script).every((part) => SED_PART.test(part)));
}
/** A sed script at its `;` and line ends. One inside `s/;/x/` cuts a part in two that fit nowhere, unless they are put together again. */
function split(script: string): string[] {
  const parts: string[] = [];
  let open = "";
  for (const piece of script.split(/([;\n])/)) {
    if (!open && /^[;\n]$/.test(piece)) continue;
    open += piece;
    if (!SED_PART.test(open)) continue;
    parts.push(open);
    open = "";
  }
  return open ? [...parts, open] : parts;
}

const PRIMARIES = /^(-(name|iname|path|ipath|wholename|regex|iregex|regextype|type|xtype|size|empty|maxdepth|mindepth|depth|mtime|mmin|atime|amin|ctime|cmin|newer\w*|perm|user|group|not|o|or|a|and|prune|print0?|printf|ls|quit|true|false|readable|writable|executable|follow|mount|xdev|daystart|links|inum|samefile|lname|ilname|[HLP])|[()!])$/;
function find(given: string[], runs: Runs): boolean {
  for (let i = 0; i < given.length; i++) {
    const word = given[i]!;
    if (word.includes(LOOSE) || word[0] === HELD) return false;
    if (/^-(exec|execdir)$/.test(word)) {
      const end = given.findIndex((each, at) => at > i && /^[;+]$/.test(each));
      const [name = "", ...rest] = given.slice(i + 1, end < 0 ? undefined : end);
      // What it finds begins with the folder it was given, so it can be no option.
      if (end < 0 || !runs(name, rest.map((each) => each.replaceAll("{}", `./${HELD}`)))) return false;
      i = end;
    } else if (/^[-(!]/.test(word) && !PRIMARIES.test(word) && !/^-\d/.test(word)) return false;
  }
  return true;
}

/** `-v` and `-R` look into a variable's index, and that can hold a command. */
function test(given: string[]): boolean {
  const isKnown = (word: string | undefined) => /^(-[a-zA-Z]{1,2}|[!=]?=|!|[<>])$/.test(word ?? "");
  return given.every((word, i) => !word.includes(LOOSE) && !/^-[vR]$/.test(word) && (word[0] !== HELD || isKnown(given[i - 1]) || isKnown(given[i + 1])));
}

/** What Git shows, with the forms of a command that only list. */
const GIT = words("status log diff show blame grep ls-files ls-tree rev-parse rev-list describe shortlog cat-file merge-base show-ref for-each-ref name-rev");
const GIT_LISTS: Record<string, RegExp> = {
  branch: /^(-[arv]+|--(list|all|remotes|show-current|verbose|merged|no-merged|sort=.*|format=.*))$/,
  tag: /^(-l|--list|-n\d*|--sort=.*)$/,
  remote: /^-v$/,
  stash: /^list$/,
  worktree: /^list$/,
};
/** Git takes the beginning of a long option for the whole. These begin nothing else than `--output`, `--open-files-in-pager` and `--ext-diff`. */
const GIT_NOT = /^--(o(?!(neline|thers|urs|r|nly-matching|bjects|mit-empty)(=|$))|ex(?!(clude|it-code|tended-regexp)))/;
function git(given: string[]): boolean {
  const at = given.findIndex((word, i) => !word.startsWith("-") && given[i - 1] !== "-C");
  const [verb = "", ...rest] = at < 0 ? [] : given.slice(at);
  if (at < 0) return given.length === 1 && given[0] === "--version";
  if (!given.slice(0, at).every((word) => /^(-C|-P|--no-pager|--no-optional-locks|[^-].*)$/s.test(word)) || given.some((word) => word.includes(LOOSE) || word[0] === HELD)) return false;
  if (verb === "config") return /^(--(get|get-all|get-regexp|list)|-l)$/.test(rest[0] ?? "") || (rest.length === 1 && /^\w/.test(rest[0]!));
  // A name behind `git branch` makes one.
  const lists = GIT_LISTS[verb];
  if (lists) return (rest.length > 0 || !/^(stash|worktree)$/.test(verb)) && rest.every((word) => lists.test(word));
  return GIT.has(verb) && !rest.some((word) => GIT_NOT.test(word) || (verb === "grep" && /^-[^-]*O/.test(word)));
}

/** Programs that only look, unless a file tells them where. What stands in it is somebody else's word. */
const BY_FILE: Record<string, RegExp> = { findstr: /^\/+[fg]:/i, wc: /^--f/, du: /^(--f|-\w*X|--exclude-f)/, md5sum: /^(-\w*c|--c)/, strings: /^@/, jq: /^-(\w*[fL]|-from-file|-library-path)|\b(import|include)\b/ };
for (const name of ["sha1sum", "sha256sum"]) BY_FILE[name] = BY_FILE.md5sum!;
/** Programs whose words are read one by one. */
const OWN: Record<string, (given: string[], runs: Runs) => boolean> = {
  sed,
  find,
  git,
  test,
  "[": test,
  uniq: (given) => given.filter((word) => !/^[-+]/.test(word)).length < 2 && !given.some((word) => /[\0\x01]/.test(word)),
  date: (given) => given.every((word, i) => /^(\+.*|-u|-R|-d|-r|-I\w*|--(utc|date=.*|reference=.*|iso-8601(=\w+)?|rfc-3339=\w+))$/s.test(word) || /^-[dr]$/.test(given[i - 1] ?? "")),
  // `-v` puts what it prints into a variable, and that can be PATH.
  printf: (given) => /^[^-\0\x01]/.test(given[0] ?? "-"),
  // With words it starts what they name.
  env: (given) => !given.length,
  command: (given) => /^-[vV]$/.test(given[0] ?? ""),
  xargs: (given, runs) => {
    const at = given.findIndex((word, i) => !/^(-[0rt]+|-[nLP]\d*|-I.*|-d.*|--null|--no-run-if-empty)$/.test(word) && !/^-[nLPId]$/.test(given[i - 1] ?? ""));
    return at < 0 || runs(given[at]!, [...given.slice(at + 1), LOOSE]);
  },
};
for (const [name, isTold] of Object.entries(BY_FILE)) OWN[name] = (given) => !given.some((word) => isTold.test(word));
for (const name of ["node", "python", "python3"]) OWN[name] = (given) => given.length === 1 && /^(--version|-v|-V)$/.test(given[0]!) && !(name !== "node" && given[0] === "-v");

/** What one program does with its words. */
type Runs = (name: string, given: string[]) => boolean;
export const looks: Runs = (name, given) => LOOKS.has(name) || (Object.hasOwn(ONLY, name) ? fits(given, ONLY[name]!) : Object.hasOwn(OWN, name) && OWN[name]!(given, looks));
const looksInPowerShell: Runs = (name, given) => CMDLETS.has(name.toLowerCase()) || (/^(git|rg|fd|node|python|jq|tree|findstr|where\.exe)$/.test(name) && (name === "where.exe" || looks(name, given)));

// --- the grammar ------------------------------------------------------------------------------------------------------------
/** `isGiven`: what stands in the line is another's to judge, and only what gives a name another meaning is looked for. */
type Rules = { runs: Runs; writes: boolean; isGiven?: true };
type Node = PipelineNode | AndOr | CompoundList;
/** What is more than allowed, as it was typed. Undefined when nothing is. */
type More = string | undefined;

/** Variables that change which program runs, what code it loads, or where it goes. */
export const ENV_RUNS = /^(PATH|PATHEXT|IFS|ENV|HOME|USERPROFILE|PS4|CDPATH|FPATH|ZDOTDIR|GLOB\w*|BASH\w*|SHELL\w*|LD_\w*|DYLD_\w*|NODE_(OPTIONS|PATH|EXTRA_CA_CERTS)|NPM_CONFIG_\w+|GIT_\w+|PYTHON\w*|PERL\w*|RUBY\w*|GEM_\w*|JAVA_\w*|_JAVA_OPTIONS|CLASSPATH|GO(FLAGS|ENV|PATH|ROOT)|CARGO_\w+|RUST\w*|C(C|XX|FLAGS|PPFLAGS)|LDFLAGS|MAKE(FLAGS|FILES)?|EDITOR|VISUAL|PAGER|MANPAGER|BROWSER|SSH_\w+|(HTTP|HTTPS|ALL|NO)_PROXY|CURL_\w+|SSL\w*|XDG_\w+|CLAUDE_\w+|OPENCODE_\w+|ROBINCODE_\w+)$/i;
/** A name for a variable that no program ever hears of. Bash has none of its own in small letters. */
const isOwnName = (name: string) => /^[a-z][a-z0-9_]*$/.test(name) && !Object.keys(process.env).includes(name);

function first<T>(all: readonly T[], one: (each: T) => More): More {
  for (const each of all) {
    const more = one(each);
    if (more !== undefined) return more;
  }
  return undefined;
}

/** A word as text, with a mark for what can't be told. */
function textOf(parts: readonly WordPart[], isQuoted = false): string {
  return parts
    .map((part, i) => {
      if (part.type === "Literal" || part.type === "SingleQuoted" || part.type === "AnsiCQuoted") return part.value;
      if (part.type === "DoubleQuoted") return textOf(part.parts, true);
      // At its beginning a pattern can become a file that is called like an option.
      if (part.type === "Glob") return i ? part.value : HELD;
      return isQuoted || part.type === "ProcessSubstitution" ? HELD : LOOSE;
    })
    .join("");
}
const spelled = (word: Word) => (word.parts ? textOf(word.parts) : word.value);

class Walk {
  private readonly rules: Rules;
  constructor(rules: Rules) {
    this.rules = rules;
  }

  private isFree(name: string): boolean {
    return this.rules.isGiven ? process.env[name] === undefined && !ENV_RUNS.test(name) : isOwnName(name);
  }
  /** What a variable is set to. */
  private value({ value, index }: Assignment): More {
    if (!value || index) return "";
    return value.type === "Word" ? this.word(value) : first(value.elements, this.word);
  }

  script(script: ParsedScript | undefined): More {
    return !script || script.errors?.length ? "" : first(script.commands, ({ command }) => this.node(command));
  }
  private readonly node = (node: Node): More => {
    switch (node.type) {
      case "CompoundList":
        return first(node.commands, ({ command }) => this.node(command));
      case "AndOr":
      case "Pipeline":
        return first(node.commands as readonly Node[], this.node);
      case "If":
        return first([node.clause, node.then, ...node.elif.flatMap(({ clause, then }) => [clause, then]), ...(node.else ? [node.else] : [])], this.node);
      case "For":
        return this.isFree(node.name.value) ? (first(node.wordlist ?? [], this.word) ?? this.node(node.body)) : "";
      case "While":
        return first([node.clause, node.body], this.node);
      case "Subshell":
      case "BraceGroup":
        return this.node(node.body);
      case "Case":
        return this.word(node.word) ?? first(node.items, ({ pattern, body }) => first(pattern, this.word) ?? this.node(body));
      case "Redirected":
        return first(node.redirects, this.redirect) ?? this.node(node.command);
      case "TestCommand":
        return this.test(node.expression);
      case "Command": {
        const typed = [node.name, ...node.args].map((word) => word?.text ?? "").join(" ");
        const inside = first(node.redirects, this.redirect) ?? first(node.args, (arg) => (arg.type === "Word" ? this.word(arg) : this.rules.isGiven ? this.value(arg) : ""));
        const set = node.prefix.filter((each): each is Assignment => each.type === "Assignment");
        if (this.rules.isGiven) return inside ?? first(set, (each) => (node.name || this.isFree(each.name) ? this.value(each) : each.text)) ?? (node.name && !this.rules.runs(spelled(node.name), node.args.map((arg) => (arg.type === "Word" ? spelled(arg) : ""))) ? typed : undefined);
        // With a program behind it, a variable is for that program, and which ones it listens to nobody knows.
        if (node.prefix.some((each) => each.type === "Assignment") && node.name) return typed;
        if (!node.name) return inside ?? first(node.prefix, (each) => (each.type !== "Assignment" ? undefined : each.value.type === "Word" && !each.index && isOwnName(each.name) ? this.word(each.value) : each.text));
        const name = spelled(node.name);
        const isFine = this.rules.runs(name, node.args.map((arg) => (arg.type === "Word" ? spelled(arg) : LOOSE)));
        return isFine ? inside : typed;
      }
      default:
        // A function can take the name of a program, and arithmetic runs what stands in an index.
        return "";
    }
  };
  private test(node: TestExpression): More {
    switch (node.type) {
      case "TestUnary":
        return /^-[vR]$/.test(node.operator) ? "" : this.word(node.operand);
      case "TestBinary":
        return /^-(eq|ne|lt|le|gt|ge)$/.test(node.operator) ? "" : first([node.left, node.right], this.word);
      case "TestLogical":
        return first(node.operands, (each) => this.test(each));
      case "TestNot":
        return this.test(node.operand);
      default:
        return this.test(node.expression);
    }
  }
  private readonly redirect = (each: Redirection): More => {
    if (each.descriptor?.type === "FileDescriptorVariable") return "";
    if (each.type === "HereDoc") return first(each.body.parts ?? [], this.part);
    if (!each.target) return "";
    const to = spelled(each.target);
    const inside = this.word(each.target);
    if (inside !== undefined || each.type === "HereString" || this.rules.isGiven) return inside;
    if (/^[<>]&$/.test(each.operator)) return /^(\d+-?|-)$/.test(to) ? undefined : "";
    // In /dev there are computers too, and a path with two slashes is on another one.
    if (/[\0\x01]/.test(to) || AFAR.test(to) || (/^\/dev\//.test(to) && !/^\/dev\/(null|stdin|stdout|stderr|fd\/\d+)$/.test(to))) return each.target.text;
    return each.operator === "<" || this.rules.writes || /^\/dev\/(null|stdout|stderr)$/i.test(to) || (process.platform === "win32" && /^nul$/i.test(to)) ? undefined : each.target.text;
  };
  private readonly word = (word: Word): More => first(word.parts ?? [], this.part);
  private readonly part = (part: WordPart): More => {
    switch (part.type) {
      case "Literal":
      case "SingleQuoted":
      case "AnsiCQuoted":
      case "Glob":
      case "SimpleExpansion":
        return undefined;
      case "DoubleQuoted":
        return first(part.parts, this.part);
      case "ExtendedGlob":
      case "BraceExpansion":
        return first(part.parts ?? [], this.part);
      case "CommandExpansion":
        return this.script(part.script);
      case "ProcessSubstitution":
        return part.operator === "<" ? this.script(part.script) : "";
      case "ArithmeticExpansion":
        return /^\$\(\([\d\s+*/%()<>=-]*\)\)$/.test(part.text) ? undefined : "";
      case "ParameterExpansion": {
        const { operation, index } = part;
        if (part.prefix === "!" || (index && !/^([@*]|\d+)$/.test(index.text))) return "";
        if (!operation) return undefined;
        if (operation.type === "Default") return /=/.test(operation.operator) ? "" : this.word(operation.operand);
        if (operation.type === "Remove") return this.word(operation.operand);
        if (operation.type === "Replace") return first([operation.pattern, operation.replacement], this.word);
        if (operation.type === "Slice") return [operation.offset, operation.length].every((each) => !each || /^\s*-?\d+$/.test(each.text)) ? undefined : "";
        return operation.type === "CaseModification" ? undefined : "";
      }
      default:
        return "";
    }
  };
}

/**
 * A line of PowerShell in its simplest form, as the words of each command, or undefined. There a quote ends at another
 * place than in Bash, and what stands in brackets or braces can call anything.
 */
function plainWords(line: string, writes: boolean): string[][] | undefined {
  if (line.includes("--%")) return undefined;
  const PIECES = /([ \t]+)|(\|\|?|&&|;|\r?\n)|(?:[\d*]?>{1,2}[ \t]*(?:\$null|&1)(?![\w\\/.:]))|([\p{L}\p{N}_.\\/:*?~+=,%^!\[\]-]+)|'((?:[^'‘’‚‛]|'')*)'|"((?:[^"“”„`$]|\$(?:env:)?\w+(?![\w:(\[]))*)"|\$(?:env:)?(\w+)|(>{1,2})[ \t]*/uy;
  const all: string[][] = [[]];
  let isOpen = false;
  for (let at = 0; at < line.length; at = PIECES.lastIndex) {
    PIECES.lastIndex = at;
    const [found, space, end, bare, single, double, variable, into] = PIECES.exec(line) ?? [];
    if (!found || (into && !writes)) return undefined;
    const words = all.at(-1)!;
    const value = bare ?? single?.replaceAll("''", "'") ?? double?.replace(/\$(?:env:)?\w+/g, HELD) ?? (variable && HELD);
    if (end !== undefined) all.push([]);
    else if (into) words.push(">", "");
    else if (value !== undefined && isOpen) words.push(words.pop()! + value);
    else if (value !== undefined) words.push(value);
    isOpen = (value !== undefined || into !== undefined) && space === undefined;
  }
  return all.filter((words) => words.length);
}

function beyond(line: string, shell: "bash" | "powershell", rules: Rules): More {
  if (shell === "bash") {
    try {
      return new Walk(rules).script(parse(line));
    } catch {
      return "";
    }
  }
  const all = plainWords(line, rules.writes);
  if (!all) return "";
  return first(all, ([name = "", ...given]) => {
    const at = given.indexOf(">");
    const into = given[at + 1] ?? "";
    if (at >= 0 && (!into || AFAR.test(into) || /[\0:]/.test(into.replace(/^[a-z]:/i, "")))) return "";
    return rules.runs(name, at < 0 ? given : given.slice(0, at)) ? undefined : [name, ...given].join(" ");
  });
}

/** Whether these words leave the names alone that programs are found and led by. */
const leavesNames = (name: string, given: string[]) =>
  /^(read|mapfile|readarray|getopts|unset)$/.test(name) ? given.every((word) => !ENV_RUNS.test(word) && process.env[word] === undefined) : name === "printf" ? !given[0]?.startsWith("-v") : name === "let" ? false : !/^(test|\[)$/.test(name) || !given.some((word) => /^-[vR]$/.test(word));
/** Whether every name in a line means what it says: no variable is set that programs go by, and no command stands where none is looked for. */
export function meansWhatItSays(line: string, shell: "bash" | "powershell"): boolean {
  if (shell === "powershell") return plainWords(line, true) !== undefined && !/\$\{?env:\w+\}?\s*[-+.*/]?=|::/i.test(line);
  return beyond(line, shell, { runs: leavesNames, writes: true, isGiven: true }) === undefined;
}

/** What in a line does more than look, as it was typed, "" when it can't be named, and undefined when nothing does. */
export const moreThanLooks = (line: string, shell: "bash" | "powershell"): More => beyond(line, shell, { runs: shell === "bash" ? looks : looksInPowerShell, writes: false });
/** Whether a command line changes nothing. What isn't known for sure counts as a change. */
export const onlyReads = (line: string, shell: "bash" | "powershell" = "bash"): boolean => moreThanLooks(line, shell) === undefined;

/** Programs that do nothing but change files, in small letters. */
const CHANGE = words("touch mkdir md rmdir chmod chown chgrp truncate ln mklink install unar cabextract dpkg-source new-item ni rename-item ren rni clear-content clc expand-archive compress-archive set-itemproperty sp");
/** Those that do it with one of these words, or unless one of them stands there. */
const CHANGE_WITH: Record<string, RegExp> = { sort: /^(-\w*o|--o)/, dd: /^of=/, attrib: /^[+-]/, tar: /^(-?[a-zA-Z]*x[a-zA-Z]*|--extract|--get)$/, "7z": /^[xeaud]$/, git: /^(apply|am|mv|rm|restore|clean)$/ };
const CHANGE_UNLESS: Record<string, RegExp> = { patch: /^(--dry-run|--check|-C)$/, unzip: /^-[a-zA-Z]*[lptvZ]/, git: /^(-n|--dry-run|--check|--stat|--numstat|--summary|--cached)$/, tar: /^(-?\w*x\w*O\w*|-O|--to-stdout)$/ };
for (const name of words("gzip gunzip bzip2 bunzip2 xz unxz zstd unzstd")) CHANGE_UNLESS[name] = /^(-[a-zA-Z]*[clt]\w*|--(stdout|to-stdout|list|test))$/;
/** Whether a program is there to change files and does nothing else with these words. `names`: all that it is called. */
export function onlyChanges({ name, args, names = [] }: { name: string; args: string[]; names?: string[] }): boolean {
  const own = [name.toLowerCase().replace(/^(bsd|g)tar$/, "tar").replace(/^7z[az]$/, "7z"), ...names].find((each) => CHANGE.has(each) || Object.hasOwn(CHANGE_WITH, each) || Object.hasOwn(CHANGE_UNLESS, each));
  if (own === undefined || args.some((arg) => /^--(help|version)$/.test(arg))) return false;
  if (own === "git" && args[0] === "reset") return args.includes("--hard");
  // The first word says what Git, tar and 7z do. A file can be called `rm` or `x`.
  const asked = /^(git|tar|7z)$/.test(own) ? args.filter((arg, i) => i === 0 || (own === "tar" && arg.startsWith("-"))) : args;
  return (CHANGE_WITH[own] === undefined || asked.some((arg) => CHANGE_WITH[own]!.test(arg))) && !args.some((arg) => CHANGE_UNLESS[own]?.test(arg));
}

/** Programs that hand what they get to nobody else. A key may stand in a line of these alone. */
const STAY = words("echo printf cat test [ grep head tail wc sort uniq cut tr sed true false :");
const STAY_IN_POWERSHELL = words("write-output write echo get-content gc cat select-string sls test-path set-content sc add-content ac out-file");
/** A word that is known, and no path on another computer. */
const isHere = (word: string) => !AFAR.test(word) && !/^\0|\x01|::/.test(word);
/** Whether all that a line gets stays on this computer: every program in it is one of a few, and the rest is written to a file. */
export const staysHere = (line: string, shell: "bash" | "powershell"): boolean =>
  beyond(line, shell, { writes: true, runs: (name, given) => given.every(isHere) && (shell === "bash" ? STAY.has(name) && looks(name, name === "sed" ? given.filter((word) => !/^-i(\.\w+)?$/.test(word)) : given) : STAY_IN_POWERSHELL.has(name.toLowerCase())) }) === undefined;
