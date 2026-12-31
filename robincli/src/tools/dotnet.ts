/**
 * Where a line of PowerShell goes, apart from its programs' plain words, which hosts.ts reads. .NET goes out by calls of its
 * own, and an address in brackets is put together on the spot.
 */
import { type Report, textOf } from "./bash.ts";
import { type Address, namedInCode, web } from "./hosts.ts";
import { isNew } from "./paths.ts";

/** What makes a line code: a call of .NET's, something new of it, or a program that is named by a value. */
const CODE = /::|\bNew-Object\b|\.\w+\s*\(|&\s*[({$]/i;
/** These open whatever they are given, also a computer's name alone. */
const OPENS = /New-Object\b[^;|\n]*\s-Com|GetTypeFromProgID|\bProcess\]::Start/i;
/** Calls that go to the address in their first word. */
const GOES = /(?:\.(?:Download|Upload|OpenRead|OpenWrite|Navigate|Connect|BeginConnect)\w*|\.Send(?=\s*\()|\.(?:Get|Post|Put|Patch|Delete|Send)\w*Async|::(?:GetHost|BeginGetHost|Resolve|CreateHttp)\w*|WebRequest\]::Create|(?:Tcp|Udp)Client\]::new|New-Object\s+[\w.]*(?:Tcp|Udp)Client(?:\s+-Arg\w*)?)[^\S\n]*\(?[^\S\n]*/gi;
/** These have it anywhere among their words, or start what they are given. */
const STARTS = /(?:\.(?:Open|ShellExecute\w*)|\bProcess\]::Start)\s*(?=\()/gi;
/** Programs that go to an address among their words, and for Git it is the first one. */
const WEB = /(?<![\w.$/\\-])(iwr|irm|curl|wget|invoke-webrequest|invoke-restmethod|start-bitstransfer|test-(?:net)?connection|tnc|resolve-dnsname|nslookup|ping|ssh|(?:npm|pnpm|yarn|bun|pip3?) (?:install|i|add)|npx|git (?:clone|fetch|pull|ls-remote))(?:\.exe)?(?=\s)/gi;
/** What stands behind these is no address. */
const NO_ADDRESS = /^-(headers?|body|outfile|infile|form|method|custommethod|useragent|credential|token|authentication|contenttype|timeoutsec|\w+timeoutseconds|maximum\w+|retryintervalsec|(session|statuscode|responseheaders)variable|websession|certificate|sslprotocol|transferencoding|destination|description|displayname|priority|[oOdHAbeuFXmTwc])$/i;

/** One word of a line from here on: quotes and brackets are kept whole. */
const WORD = /'(?:[^']|'')*'|"(?:`[\s\S]|[^"`])*"|[^\s;|(){}'"]+/y;
/** Where the bracket that opens here ends. */
function closed(line: string, from: number): number {
  let depth = 0;
  for (let i = from; i < line.length; i++) {
    const c = line[i]!;
    if (c === "'" || c === '"') i = Math.max(i, line.indexOf(c, i + 1));
    else if ("({".includes(c)) depth++;
    else if (")}".includes(c) && --depth === 0) return i + 1;
  }
  return line.length;
}
/** The words of a program up to the end of its command. One with a bracket in it is undefined. */
function wordsFrom(line: string, from: number): (string | undefined)[] {
  const found: (string | undefined)[] = [];
  let word: string | undefined = "";
  let isWord = false;
  const end = () => {
    if (isWord) found.push(word);
    [word, isWord] = ["", false];
  };
  for (let i = from; i < line.length; ) {
    const c = line[i]!;
    if (/[;|\n)}]/.test(c)) break;
    if (/\s/.test(c)) {
      end();
      i++;
    } else if (c === "(" || c === "{") {
      // `-Uri:(x)` is an option and its value.
      if (word && /^-\w+:$/.test(word)) {
        found.push(word.slice(0, -1));
        word = "";
      }
      [word, isWord] = [undefined, true];
      i = closed(line, i);
    } else {
      WORD.lastIndex = i;
      const part = WORD.exec(line)?.[0] ?? c;
      const inside = /^['"]/.test(part) ? part.slice(1, -1) : part;
      word = word === undefined || (part[0] !== "'" && /\$\(/.test(part)) ? undefined : word + inside;
      isWord = true;
      i += part.length;
    }
  }
  end();
  return found;
}

const unseen = (whole: string): Address => ({ host: "", whole });
function goes(text: string): Address[] {
  const line = text.replace(/`\r?\n/g, " ");
  // A name that is given one plain text stands for it.
  const plain = new Map<string, string | undefined>();
  for (const [, name = "", value] of line.matchAll(/\$(\w+)\s*=\s*(?:('[^']*'|"[^"$`]*")(?=\s*(?:[;\n]|$)))?/g)) plain.set(name.toLowerCase(), plain.has(name.toLowerCase()) ? undefined : value);
  const code = CODE.test(line) ? namedInCode(line, OPENS.test(line)) : [];
  const calls = [...line.matchAll(GOES)].flatMap(({ index, 0: call }) => {
    const rest = line.slice(index + call.length);
    const box = /^([a-z][\w.-]*)\s*,/i.exec(rest)?.[1];
    if (box) return [{ host: box.toLowerCase(), whole: box }];
    // An empty bracket makes the object, and the address comes later. A path or a name of a type is no value.
    if (/^(?:[);|}\n]|$|[\w-])/.test(rest) || !/[(\s]$/.test(call)) return [];
    const name = /^\$(\w+)\s*(?=[,);\s]|$)/.exec(rest)?.[1]?.toLowerCase();
    return /^('[^']*'|"[^"$`]*")\s*(?:[,);]|$)/.test(rest) || (name !== undefined && plain.get(name) !== undefined) ? [] : [unseen(call)];
  });
  const starts = !OPENS.test(line) ? [] : [...line.matchAll(STARTS)].flatMap(({ index, 0: call }) => {
    const from = index + call.length;
    const words = line.slice(from + 1, closed(line, from) - 1).replace(/'[^']*'|"[^"$`]*"|\$(true|false|null)\b/gi, "").replace(/\$(\w+)/g, (all, name: string) => (plain.get(name.toLowerCase()) === undefined ? all : ""));
    return /[$(]/.test(words) ? [unseen(call)] : [];
  });
  // What stands in quotes starts nothing.
  const bare = line.replace(/'[^']*'|"(?:`[\s\S]|[^"`])*"/g, (text) => " ".repeat(text.length));
  const programs = [...bare.matchAll(WEB)].flatMap(({ index, 0: name }) => {
    const words = wordsFrom(line, index + name.length);
    if (!words.includes(undefined)) return [];
    const operands = words.filter((word, i) => !word?.startsWith("-") && !NO_ADDRESS.test(words[i - 1] ?? "")).slice(0, /^git/i.test(name) ? 1 : undefined);
    return [...operands.flatMap((word) => (word === undefined ? [unseen(name)] : [])), ...web(operands.filter((word) => word !== undefined)).map((host) => ({ host, whole: host }))];
  });
  return [...code, ...calls, ...starts, ...programs];
}

/** The addresses in a line of PowerShell, in one that Bash gives to it, and in a script of this chat. What one does that was there before is not the line's own. */
export function dialled(found: Report, line: string, isPowerShell: boolean): Address[] {
  const own = found.ran.filter(({ name, isTheirs, program }) => !isTheirs && (program || /^(powershell|pwsh|\.)$/.test(name)));
  const scripts = own.flatMap(({ program = "", paths }) => [program, ...paths]).filter((path) => /\.psm?1$/i.test(path) && isNew(path)).flatMap((path) => textOf(path) ?? []);
  return [...(isPowerShell ? [line] : []), ...own.flatMap(({ name, args }) => (/^p/.test(name) ? [args.join(" ")] : [])), ...scripts].flatMap(goes);
}
