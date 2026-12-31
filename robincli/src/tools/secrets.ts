/**
 * Keys stay out of what goes to a model and into the chat's file. A mark stands in place of each, and when the model
 * writes the mark into a file or a command, the key goes back in. What counts as a key is HeyRobin's own list, the same
 * for the web product: secret-detect.ts, a copy of web/src/lib/work-runtime/secret-detect.ts (scripts/shared.mjs).
 * How marks behave after a restart was learned from @vieko/pi-redact 0.3.1 (MIT). No code of it is here.
 */
import { createHmac, randomBytes } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, parse } from "node:path";
import { type Shell, shellOf } from "./commands.ts";
import { farPath } from "./hosts.ts";
import { collapseCarriageReturns } from "./oppi.ts";
import { isThere, projectRoot, within } from "./paths.ts";
import { written } from "./places.ts";
import { asInItsFile, inLine, withKeys } from "./quoted.ts";
import { detectPastedSecrets } from "./secret-detect.ts";
import { plain } from "./shell.ts";

/** Written as HeyRobin's own marks are, so its list never takes one for a key. */
const MARK = /\{\{SECRET:KEY_[0-9A-F]{10}\}\}/g;
/** The same with the words an error puts before it. */
const BEHIND = new RegExp(`(?:the key behind )?(${MARK.source})`, "g");
/** What the list calls a key when nothing beside it says more. */
const NAMELESS = /^SECRET(_\d+)?$/;
/** A shorter value is hidden where its name stands beside it. Elsewhere it may be an ordinary word. */
const ALONE = 12;
/** No key and no password is shorter. */
const SHORTEST = 4;
/** Words or a number, and nothing else. */
const WORD = /^(?:[a-z]+(?:[-_][a-z]+)*|\d+)$/i;
/** What such a word is the name of, in capitals or not. Node 22 has no `(?i:…)` for a part of a pattern. */
const NAMES_IT = "user|name|db|database|host|role|schema|project|service|app|image|title|owner|domain|prefix|network|label|dir|path|login".replace(/[a-z]/g, (letter) => `[${letter.toUpperCase()}${letter}]`);
/** Whether a password such as "shop" is an ordinary word of a text too: a part of a longer one or of a path, a name, or what a user is called. */
const isOrdinary = (text: string, word: string) =>
  new RegExp(
    [
      `(?<=[\\w/\\\\-])(?<!\\s-\\w?|\\\\[nrt]|://|\\x1b\\[[\\d;]*[mK])${word}`,
      `${word}(?=[\\w/-]|\\\\[^nrt"'])`,
      `^[ \\t]*(?:- )?["']?${word}["']?[ \\t]*:(?=\\s|$)`,
      `(?:${NAMES_IT})["']?[ \\t]{0,3}[:=][ \\t]{0,3}["']?${word}(?![\\w@-])`,
    ].join("|"),
    "m",
  ).test(text);

/** The setting that quoted.ts puts before a line for Git's Bash, wherever a program prints it. It holds how keys begin. */
const KEPT_WORDS = /(MSYS2_ARG_CONV_EXCL[\\"']*[ \t:=]{1,40}[\\"']*)(.{4,}?)(?=["'](?:[,}\]\s]|$)|$)/gm;
const withoutQuotes = (text: string) => text.replace(/[\\"']/g, "");

/** Why a key with signs that a shell reads doesn't go into every command. */
const ODD: Record<Shell, string> = {
  bash: "Not run: this key has signs that would be run or changed there. Set it for the command, as in NAME='{{SECRET:...}}' command, and let that read the name, or let it read the key from its own file.",
  powershell: "Not run: this key has signs that would be run or changed there. Set it first, as in $env:NAME = '{{SECRET:...}}', and let the program read the name, or let it read the key from its own file.",
};

const escaped = (text: string) => text.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
const SIGNS: Record<string, string> = { a: "\x07", b: "\b", e: "\x1b", E: "\x1b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v", "\\": "\\" };
/** What `echo` makes of signs behind a backslash: that of a plain sh (Debian), and Bash's with -e, which the one of a Mac's sh is too. */
const ECHOS = [/\\(?:0(?<octal>[0-7]{0,3})|(?<sign>[abfnrtv\\])|c[^]*)/g, /\\(?:0(?<octal>[0-7]{0,3})|(?<sign>[abeEfnrtv\\])|c[^]*|x(?<byte>[\da-fA-F]{1,2})|u(?<letter>[\da-fA-F]{1,4}))/g];
/** A key with backslashes as they print it, and what an output still has of that once it is cleaned. */
function echoed(key: string): string[] {
  const said = ECHOS.map((signs) =>
    key.replace(signs, (...found) => {
      const { octal, sign, byte, letter } = found.at(-1) as Record<string, string | undefined>;
      const code = octal === undefined ? Number.parseInt(byte ?? letter ?? "", 16) : Number.parseInt(octal || "0", 8);
      return sign ? SIGNS[sign]! : Number.isNaN(code) ? "" : String.fromCharCode(code);
    }),
  );
  return [...new Set(said)].filter((each) => each !== key).flatMap((each) => [each, plain(collapseCarriageReturns(each))]);
}
/** A key as programs write it: in an address, in JSON, as Base64 and through echo. */
function rewritten(key: string): string[] {
  const strict = [...Buffer.from(key)].map((byte) => (/[\w.~-]/.test(String.fromCharCode(byte)) ? String.fromCharCode(byte) : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`)).join("");
  const addresses = [strict, strict.replace(/%2[1789A]/g, decodeURIComponent), String(new URLSearchParams([["", key]])).slice(1)];
  return [...addresses, ...addresses.map((each) => each.replace(/%../g, (byte) => byte.toLowerCase())), JSON.stringify(key).slice(1, -1), Buffer.from(key).toString("base64").replace(/=+$/, ""), ...echoed(key)];
}

const random = () => randomBytes(16).toString("hex");

/** A random number, kept, so that a key has the same mark after a restart and the chat's beginning stays as it was. */
export function saltIn(file: string): string {
  try {
    writeFileSync(file, random(), { flag: "wx", mode: 0o600 });
  } catch {
    // It is there already.
  }
  try {
    const kept = readFileSync(file, "utf8");
    if (kept) return kept;
    // Left empty by a crash or a full disk. It would give every start another number.
    const made = random();
    writeFileSync(`${file}.${process.pid}`, made, { mode: 0o600 });
    renameSync(`${file}.${process.pid}`, file);
    return made;
  } catch {
    return random();
  }
}

/** What names a file in a call. */
const namesFile = (name: string, value: unknown): string => (typeof value !== "string" ? "" : /^(?:path|cwd)$/.test(name) ? value : name === "input" ? (value.match(/^\*\*\* .*$/gm) ?? []).join("\n") : "");
/** Whether a key is the path of something outside the project. The guard has judged its mark, which leads nowhere. */
function leadsAway(key: string): boolean {
  const path = written(key, process.cwd());
  const folder = dirname(path);
  return farPath(path).length > 0 || (!within(projectRoot(process.cwd()), path) && (isThere(path) || (folder !== parse(path).root && isThere(folder))));
}

export class Secrets {
  /** By their marks, and in memory only. A list of keys on the disk would be the next thing to lose. */
  private readonly keys = new Map<string, string>();
  /** The same by their first letters, the longest first, so that a text is walked through once however many they are. */
  private readonly starts = new Map<string, { key: string; mark: string }[]>();
  private readonly firsts = new Set<number>();
  /** What each is called, by their marks: as it is in the person's own file, or else after who gave it out. */
  private readonly names = new Map<string, string>();
  /** Those whose name was read beside them. No other name takes its place. */
  private readonly named = new Set<string>();
  /** Those the person typed or pasted. */
  private readonly pasted = new Set<string>();
  /** Keys that went into a file or a command. Its output may show even a short one anywhere. */
  private readonly given = new Set<string>();
  private readonly salt: string;
  /** What signs the person's own account in, as it is now. It is hidden whether or not it looks like a key. */
  private readonly own: () => string[];

  constructor(salt = random(), own: () => string[] = () => []) {
    this.salt = salt;
    this.own = own;
  }

  private markOf(value: string): string {
    return `{{SECRET:KEY_${createHmac("sha256", this.salt).update(value).digest("hex").slice(0, 10).toUpperCase()}}}`;
  }

  /** Keeps a key in mind, and what gives it away as well: other ways to write it, and each long line of a private one. */
  private know(key: string): string {
    const mark = this.markOf(key);
    if (this.keys.has(mark)) return mark;
    const lines = key.startsWith("-----BEGIN") ? key.split(/(?:\\[nr]|\s)+/).filter((line) => /^[\w+/=]{40,}$/.test(line)) : [];
    for (const each of new Set([key, ...lines, ...(hasMark(key) ? [] : rewritten(key))])) {
      const its = this.markOf(each);
      if (this.keys.has(its)) continue;
      this.keys.set(its, each);
      const start = each.slice(0, each.length < ALONE ? SHORTEST : ALONE);
      this.firsts.add(each.charCodeAt(0));
      this.starts.set(start, [...(this.starts.get(start) ?? []), { key: each, mark: its }].sort((a, b) => b.key.length - a.key.length));
    }
    return mark;
  }

  /** The longest key that begins at this letter, of those that count here. */
  private at(text: string, index: number, counts: (key: string) => boolean): { key: string; mark: string } | undefined {
    if (!this.firsts.has(text.charCodeAt(index))) return undefined;
    const find = (length: number) => this.starts.get(text.slice(index, index + length))?.find(({ key }) => text.startsWith(key, index) && counts(key));
    return find(ALONE) ?? find(SHORTEST);
  }

  hide(text: string): string {
    const { spans, secrets } = detectPastedSecrets(text);
    /** The marks of what stands beside its name, or says itself what it is, by how it stands in this text. */
    const here = new Map(spans.map(({ start, value }) => [value, this.know(value.startsWith("-----BEGIN") ? asInItsFile(text, start, value) : value)]));
    for (const value of this.own()) this.know(value);
    for (const { name, value, source } of secrets) {
      const mark = here.get(value) ?? this.markOf(value);
      const isNamed = source === "env_assignment";
      if (NAMELESS.test(name) || this.named.has(mark) || (this.names.has(mark) && !isNamed)) continue;
      this.names.set(mark, name);
      if (isNamed) this.named.add(mark);
    }
    if (!this.keys.size) return text;
    // In its own place a password is one. Elsewhere an ordinary word stays one, or "workshop" would lose its end.
    const elsewhere = [...spans, { start: text.length }].map(({ start }, i) => text.slice(spans[i - 1]?.end ?? 0, start)).join("\0");
    const words = new Set([...here.keys(), ...this.given].filter((key) => key.length < ALONE && WORD.test(key) && elsewhere.includes(key) && isOrdinary(elsewhere, key)));
    const counts = (key: string) => !words.has(key) && (key.length >= ALONE || here.has(key) || this.given.has(key));
    // The list's own masked text drops the quotes round a value, and an edit has to find them again.
    const own = new Map(spans.map(({ start, value }) => [start, { key: value, mark: here.get(value)! }]));
    let out = "";
    let done = 0;
    for (let index = 0; index < text.length; ) {
      const [placed, known] = [own.get(index), this.at(text, index, counts)];
      const found = placed && known ? (known.key.length > placed.key.length ? known : placed) : (placed ?? known);
      if (!found) {
        index += 1;
        continue;
      }
      out += text.slice(done, index) + found.mark;
      done = index += found.key.length;
    }
    return this.hideKeptWords(done ? out + text.slice(done) : text);
  }
  private hideKeptWords(text: string): string {
    const starts = [...this.given].map((key) => ({ key, start: withoutQuotes(key.slice(0, 4)) })).filter(({ start }) => start);
    return text.replace(KEPT_WORDS, (all, before: string, words: string) => {
      const found = starts.find(({ start }) => withoutQuotes(words).startsWith(start));
      return found ? before + this.markOf(found.key) : all;
    });
  }

  /** The same for what the person wrote. */
  hideTyped(text: string): string {
    const hidden = this.hide(text);
    for (const [mark] of hidden.matchAll(MARK)) this.pasted.add(mark);
    return hidden;
  }

  /** The same, all the way down. */
  hideIn<T>(value: T): T {
    if (typeof value === "string") return this.hide(value) as T;
    if (Array.isArray(value)) return value.map((each) => this.hideIn(each)) as T;
    if (!value || Object.getPrototypeOf(value) !== Object.prototype) return value;
    return Object.fromEntries(Object.entries(value).map(([name, each]) => [name, this.hideIn(each)])) as T;
  }

  /** What a key is called in front of the person. `before` stands before a name. */
  private called(mark: string, before: string): string {
    const nameOf = (each: string) => (this.pasted.has(each) && !this.named.has(each) ? "the key you pasted" : this.names.get(each));
    const name = nameOf(mark);
    if (!name) return "your key";
    // Two keys may have one name, such as the one for trying things out and the real one.
    const isTwin = [...this.pasted, ...this.names.keys()].some((each) => each !== mark && nameOf(each) === name);
    const end = isTwin ? /^.{12,}(\w{4})$/.exec(this.keys.get(mark) ?? "")?.[1] : undefined;
    const whole = name.includes(" ") ? name : before + name;
    return !end ? whole : before === "your " || name.includes(" ") ? `${whole} that ends in ${end}` : `${whole}…${end}`;
  }

  /** The keys behind the marks in a text, for a sentence. */
  namesIn(text: string): string[] {
    return [...new Set([...text.matchAll(MARK)].map(([mark]) => this.called(mark, "your ")))];
  }

  /** A text as the person reads it, without a mark. Only for drawing: what is run, kept and sent has the marks. */
  told(text: string, before = "$"): string {
    return text.replace(BEHIND, (_, mark: string) => this.called(mark, before));
  }

  /**
   * A line of the person's as it comes back into their box: with the key they typed in it, else with its name. A line for
   * their own shell keeps the mark of a key that is gone, because it is only that which keeps it from being run without.
   */
  asTyped(text: string): string {
    return text.replace(MARK, (mark, index: number) => {
      if (this.keys.has(mark)) return inLine(text, index, this.keyOf(mark, false));
      return text.trimStart().startsWith("!") ? mark : this.called(mark, "");
    });
  }

  /** Puts the keys back. Throws for a mark whose key is gone, so that no mark ever lands in a file as if it were one. */
  show<T>(value: T, isPatch = false): T {
    if (Array.isArray(value)) return value.map((each) => this.show(each)) as T;
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([name, each]) => [name, this.show(each)])) as T;
    if (typeof value !== "string") return value;
    return value.replace(MARK, (mark, index: number) => inLine(value, index, this.keyOf(mark), isPatch)) as T;
  }
  /** The same for a call, each part of it as that tool reads it. */
  showFor(tool: string, input: Record<string, unknown>): Record<string, unknown> {
    const shell = shellOf(tool);
    return Object.fromEntries(Object.entries(input).map(([name, value]) => {
      if (typeof value !== "string" || !hasMark(value)) return [name, this.show(value)];
      this.checkPaths(namesFile(name, value));
      if (shell && name === "command") return [name, this.showIn(value, shell)];
      // Here a key is something to look for, letter for letter, and its signs are no pattern.
      const isPattern = name === "wake_on" || (tool === "grep" && name === "pattern" && !input.literal);
      return [name, isPattern ? value.replace(MARK, (mark) => escaped(this.keyOf(mark))) : this.show(value, tool === "apply_patch")];
    }));
  }
  private keyOf(mark: string, isGiven = true): string {
    const key = this.keys.get(mark);
    if (key === undefined) throw new Error(`Not run: the key behind ${mark} is no longer known, because the chat was closed since and keys are not saved. Read the file or run the command it came from again, or ask the user for it.`);
    if (isGiven) for (const each of [key, ...echoed(key)]) this.given.add(each);
    // A key found in a text that already had marks in it holds them too.
    return key.replace(MARK, (inside) => this.keyOf(inside, isGiven));
  }
  private checkPaths(text: string): void {
    for (const [mark] of text.matchAll(MARK)) if (leadsAway(this.keyOf(mark, false))) throw new Error(`Not run: what ${mark} stands for is a path on this computer. Ask the user which file is meant, and write its path out.`);
  }

  /** In a command the shell gets each key as it is, and none of its signs count. */
  private showIn(command: string, shell: Shell): string {
    this.checkPaths(command);
    const line = withKeys(command, shell, MARK, (mark) => this.keyOf(mark, false));
    if (line === undefined) throw new Error(ODD[shell]);
    for (const [mark] of command.matchAll(MARK)) this.keyOf(mark);
    return line;
  }
}

export const hasMark = (text: string) => text.search(MARK) >= 0;
