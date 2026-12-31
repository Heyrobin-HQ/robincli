/**
 * Whether a line carries something that can't be seen or isn't an ordinary project file. A `send` or `connect` allow answers
 * only where everything going out stands as words in the line or as files named letter for letter in the project that hold no
 * keys. Keys that a program takes for itself, as `git push` does, don't stand in the line and don't count.
 */
import { type Dirent, readdirSync, readFileSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { forEachChild, parse, type SyntaxNode, type Word, type WordPart } from "unbash";
import { holdsKeys } from "./claude.ts";
import type { Ran, Report, Shell } from "./commands.ts";
import { hostOf } from "./hosts.ts";
import { called, found as matching } from "./links.ts";
import { deviceOf, farOf, look, real, within } from "./paths.ts";
import { onlyReads } from "./reads.ts";
import { detectPastedSecrets } from "./secret-detect.ts";

/** Files that hold keys, sign-ins, or local secrets, by their names. */
const KEYS = /^(\.dev\.vars|\.(npmrc|netrc|pypirc|pgpass|htpasswd|git-credentials)|_netrc|id_(rsa|dsa|ecdsa|ed25519)|.+\.(pem|key|p12|pfx|jks|keystore|kdbx|ppk|tfstate|tfvars)|credentials(\.\w+)?|secrets?\.\w+|service-account.*\.json|environ)$/i;
const SECRET_FILE = /(^|[/._-])(secret|secrets|credential|credentials|token|tokens|password|passwords|passwd|passphrase|auth|apikey|api[_-]?key|private[_-]?key|keystore|wallet|vault|netrc|pgpass|htpasswd|kubeconfig|npmrc|pypirc)([._-]|$)|(^|\/)(local\.settings\.json|appsettings\.[^/]*\.json|database\.ya?ml|application-[^/]*\.(ya?ml|properties)|settings\.local\.json|config\.local\.[^/]+)$/i;

/** Plain text and picture files that may go out under a `send` allow once their names and contents look clean. */
const PICTURE = /\.(png|jpe?g|gif|webp|avif|bmp|ico|svg)$/i;
const PLAIN_TEXT = /\.(txt|md|mdx|rst|adoc|html?|css|scss|sass|less|js|mjs|cjs|jsx|ts|mts|cts|tsx|json|jsonc|jsonl|ya?ml|toml|xml|csv|tsv|py|rb|go|rs|java|kt|scala|c|h|cc|cpp|hpp|cs|swift|php|sh|bash|zsh|ps1|sql|graphql|gql|proto|vue|svelte|astro|diff|patch|lock)$/i;
const KNOWN_TEXT = /^(README|LICENSE|CHANGELOG|AUTHORS|NOTICE|Makefile|Dockerfile)$/i;
const MAX_TEXT = 2 * 1024 * 1024;
const MAX_PICTURE = 20 * 1024 * 1024;
/** More than these in a folder nobody looks through, and then it counts as unseen. */
const MOST = 20_000;

const slash = (path: string) => path.replaceAll("\\", "/");
const stripTrail = (path: string) => path.replace(/\p{Cf}/gu, "").replace(/(?<=[^\\/. ])[. ]+(?=[\\/]|$)/g, "");
const isSecretName = (path: string, root: string): boolean => {
  const clean = stripTrail(path);
  const paths = [clean, real(clean)];
  return paths.some((each) => holdsKeys(each) || KEYS.test(basename(each)) || SECRET_FILE.test(slash(relative(root, each))));
};

/** Whether a single path is an ordinary plain text or picture file inside the project, with no hidden segments or keys. */
function isOrdinaryFile(path: string, root: string): boolean {
  if (farOf(path) !== undefined || /[*?[]/.test(path)) return false;
  const clean = stripTrail(path);
  const resolved = real(clean);
  if (!within(root, clean) || !within(root, resolved) || resolved === root) return false;
  const hasDot = (each: string) => slash(relative(root, each)).split("/").some((part) => part.startsWith("."));
  if (hasDot(clean) || hasDot(resolved) || isSecretName(clean, root)) return false;
  const info = look(resolved);
  if (!info?.isFile()) return false;
  const name = basename(resolved);
  if (PICTURE.test(name)) {
    if (info.size > MAX_PICTURE) return false;
    if (/\.svg$/i.test(name)) {
      try {
        return !detectPastedSecrets(readFileSync(resolved, "utf8")).hasSecrets;
      } catch {
        return false;
      }
    }
    return true;
  }
  if (!PLAIN_TEXT.test(name) && !KNOWN_TEXT.test(name)) return false;
  if (info.size > MAX_TEXT) return false;
  try {
    const bytes = readFileSync(resolved);
    if (bytes.includes(0)) return false;
    return !detectPastedSecrets(bytes.toString("utf8")).hasSecrets;
  } catch {
    return false;
  }
}

/** Whether a path is an ordinary file, or (when `allowDir`) a subfolder inside the project whose files are all ordinary. */
function isOrdinaryPath(path: string, root: string, allowDir: boolean): boolean {
  if (deviceOf(path) === "stream") return true;
  if (farOf(path) !== undefined || /[*?[]/.test(path)) return false;
  const clean = stripTrail(path);
  const resolved = real(clean);
  if (!within(root, clean) || !within(root, resolved) || resolved === root) return false;
  const hasDot = (each: string) => slash(relative(root, each)).split("/").some((part) => part.startsWith("."));
  if (hasDot(clean) || hasDot(resolved)) return false;
  const info = look(resolved);
  if (!info) return false;
  if (info.isFile()) return isOrdinaryFile(clean, root);
  if (!allowDir || !info.isDirectory()) return false;
  const open = [resolved];
  for (let count = 0, at = open.pop(); at !== undefined; at = open.pop()) {
    let entries: Dirent[] = [];
    try {
      entries = readdirSync(at, { withFileTypes: true });
    } catch {
      return false;
    }
    if ((count += entries.length) > MOST) return false;
    for (const entry of entries) {
      if (entry.name.startsWith(".")) return false;
      const next = join(at, entry.name);
      if (entry.isSymbolicLink()) {
        if (!isOrdinaryPath(next, root, true)) return false;
      } else if (entry.isDirectory()) open.push(next);
      else if (!isOrdinaryFile(next, root)) return false;
    }
  }
  return true;
}

/** Programs whose output can't be seen statically: environment dumpers, inline runtimes, shells, and archivers. */
const DUMPS_ENV = /^(env|printenv|export|declare|typeset|set|compgen|shopt|get-variable|gv|get-childitem|gci|get-item|gi|source|\.)$/i;
const RUNTIMES = /^(python|python2|python3|py|node|bun|deno|tsx|ts-node|ruby|perl|php|lua|awk|gawk|mawk|nawk|pwsh|powershell|sh|bash|zsh|dash|ksh|cmd|wscript|cscript|osascript|iex|invoke-expression|invoke-command|icm|foreach-object|for-each|%|xargs)$/i;
const ARCHIVERS = /^(tar|gtar|bsdtar|gnutar|zip|unzip|gzip|gunzip|bzip2|bunzip2|xz|unxz|zstd|unzstd|7z|7za|7zz|7zr|rar|cpio|pax|ar|jar|shar|compress-archive|makecab|cabarc)$/i;
/** Commands whose stdout in a pipe can be traced directly to words or literal files. */
const PIPE_PRODUCERS = /^(echo|printf|cat|head|tail|grep|egrep|fgrep|rg|sed|cut|tr|sort|uniq|wc|jq|base64|cd|chdir|pushd|popd|true|false|get-content|gc|type|write-output|write)$/i;
const SENDERS = /^(curl|wget|http|https|xh|nc|ncat|netcat|socat|telnet|ssh|sftp|ftp|lftp|tftp|mail|mutt|sendmail|msmtp|rclone|gh|irm|iwr|invoke-restmethod|invoke-webrequest)$/i;
const FILE_READERS = /^(cat|head|tail|base64|xxd|od|strings|nl|tac|rev|fold|paste|cp|mv|ln|install|get-content|gc|type|copy-item|move-item)$/i;
const PATTERN_READERS = /^(grep|egrep|fgrep|rg|sed|cut|sort|uniq|wc|diff|cmp|comm|select-string|sls|jq|tee)$/i;
const URL_START = /^(https?|s3|gs):\/\//i;

const UNSEEN_PART = new Set(["SimpleExpansion", "ParameterExpansion", "CommandExpansion", "ProcessSubstitution", "ArithmeticExpansion", "ExtendedGlob", "BraceExpansion"]);
const UNSEEN_NODE = new Set(["For", "While", "Until", "Select", "Function", "Case", "Coproc", "ArithmeticCommand"]);

/** Whether Bash syntax contains any variable, command substitution, glob, or control flow whose output can't be seen. */
function hasUnseenBash(text: string): boolean {
  let script;
  try {
    script = parse(text);
  } catch {
    return true;
  }
  if (!script || script.errors?.length) return true;
  let bad = false;
  const checkPart = (part: WordPart, isUrl: boolean, isQuoted: boolean): void => {
    if (bad) return;
    if (UNSEEN_PART.has(part.type)) {
      bad = true;
      return;
    }
    if (part.type === "Glob") {
      if (!(isUrl && part.value === "?")) bad = true;
      return;
    }
    if (part.type === "Literal" && !isQuoted) {
      if (isUrl ? /[*[]/.test(part.value) : /[*?[]/.test(part.value)) bad = true;
      return;
    }
    if (part.type === "DoubleQuoted") {
      for (const inner of part.parts) checkPart(inner, isUrl, true);
    }
  };
  const visit = (node: SyntaxNode): void => {
    if (bad) return;
    if (UNSEEN_NODE.has(node.type)) {
      bad = true;
      return;
    }
    if (node.type === "Word") {
      const word = node as Word;
      const isUrl = URL_START.test(word.text);
      for (const part of word.parts ?? []) checkPart(part, isUrl, false);
      return;
    }
    if (node.type === "HereDoc") {
      for (const part of node.body.parts ?? []) checkPart(part, false, true);
      return;
    }
    forEachChild(node, visit);
  };
  visit(script as unknown as SyntaxNode);
  return bad;
}

/** Whether PowerShell syntax contains any variable, scriptblock, subexpression, .NET call, env drive, or glob. */
function hasUnseenPowerShell(text: string): boolean {
  let quote: "'" | '"' | undefined;
  let token = "";
  const checkToken = () => {
    if (!token) return false;
    const isUrl = URL_START.test(token);
    if (/(^|[=/\\])(env|variable):/i.test(token)) return true;
    return isUrl ? /[*[]/.test(token) : /[*?[]/.test(token);
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quote === "'") {
      if (ch === "'" && text[i + 1] === "'") i++;
      else if (ch === "'") quote = undefined;
      continue;
    }
    if (quote === '"') {
      if (ch === "`") {
        i++;
        continue;
      }
      if (ch === "$") return true;
      if (ch === "%" && /^%[A-Za-z_]\w*%/.test(text.slice(i))) return true;
      if (ch === '"') quote = undefined;
      continue;
    }
    if (ch === "'" || ch === '"') {
      if (checkToken()) return true;
      token = "";
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (checkToken()) return true;
      token = "";
      continue;
    }
    if (ch === "$" || ch === "{" || ch === "(") return true;
    if (ch === ":" && text[i + 1] === ":") return true;
    if (ch === "%" && /^%[A-Za-z_]\w*%/.test(text.slice(i))) return true;
    token += ch;
  }
  return quote !== undefined || checkToken();
}

const hasUnseenSyntax = (text: string, shell: Shell): boolean => (shell === "powershell" ? hasUnseenPowerShell(text) : hasUnseenBash(text));

/** Whether an operand names a remote host rather than a local file. */
const isRemoteOperand = (arg: string) => URL_START.test(arg) || (!/^[a-z]:[\\/]/i.test(arg) && (hostOf(arg) !== undefined || /^[^\\/\s]+:/.test(arg)));

type FileRef = { path: string; allowDir: boolean };
/** Files a single command explicitly reads or sends, or "unseen" when an option hides what goes out. */
function commandFiles(ran: Ran, root: string): FileRef[] | "unseen" {
  const { name, args } = ran;
  const base = ran.at ?? root;
  const at = (raw: string, allowDir = false): FileRef[] => (!raw || raw === "-" ? [] : [{ path: resolve(base, raw), allowDir }]);
  const files: FileRef[] = [];
  const take = (raw: string | undefined, allowDir = false) => {
    if (raw !== undefined) files.push(...at(raw, allowDir));
  };
  const own = name.toLowerCase();
  if (own === "curl") {
    for (let i = 0; i < args.length; i++) {
      const arg = args[i]!;
      if (/^-(K|--config(=|$))/.test(arg)) return "unseen";
      if (/^(-[a-zA-Z]*T|--upload-file|-E|--cert|--key|--cacert|--netrc-file)$/.test(arg)) {
        take(args[++i]);
        continue;
      }
      const glued = /^(?:--upload-file=|--cert=|--key=|--cacert=|--netrc-file=|-[a-zA-Z]*T)(.+)$/.exec(arg)?.[1];
      if (glued) {
        take(glued);
        continue;
      }
      if (/^(-b|--cookie)$/.test(arg)) {
        const val = args[++i];
        if (val && !val.includes("=")) take(val);
        continue;
      }
      if (/^(--data-urlencode|--url-query)$/.test(arg)) {
        const val = args[++i] ?? "";
        const idx = val.indexOf("@");
        if (idx >= 0) take(val.slice(idx + 1));
        continue;
      }
      const form = /(?:^|[=;])@([^;]+)|^-[a-zA-Z]*[dFHT]@([^;]+)|=<([^;]+)/.exec(arg);
      if (form) take(form[1] ?? form[2] ?? form[3]);
    }
    return files;
  }
  if (own === "wget") {
    for (let i = 0; i < args.length; i++) {
      const arg = args[i]!;
      if (/^(--(post|body|input)-file|-i)$/.test(arg)) take(args[++i]);
      else if (/^--(post|body|input)-file=(.+)$/.test(arg)) take(arg.slice(arg.indexOf("=") + 1));
    }
    return files;
  }
  if (/^(http|https|xh)$/.test(own)) {
    for (const arg of args) {
      const m = /^(?:@|[^=\s]+[:=]?@)(.+)$/.exec(arg);
      if (m && !hostOf(arg)) take(m[1]);
    }
    return files;
  }
  if (/^(irm|iwr|invoke-restmethod|invoke-webrequest)$/.test(own)) {
    for (let i = 0; i < args.length; i++) {
      const arg = args[i]!;
      if (/^-(infile|form|certificate)$/i.test(arg)) take(args[++i]);
    }
    return files;
  }
  if (/^(scp|rsync)$/.test(own)) {
    const allowDir = args.some((arg) => /^-[a-zA-Z]*[ra]|^--(recursive|archive)$/.test(arg));
    const skipVal = own === "scp" ? /^-[PplcBJ]$/ : /^-(T|e)$|^--(port|bwlimit|timeout)$/;
    for (let i = 0; i < args.length; i++) {
      const arg = args[i]!;
      if (/^-[SFoie]$|^--(rsh|files-from|exclude-from|include-from)(=|$)/.test(arg)) return "unseen";
      if (skipVal.test(arg)) {
        i++;
        continue;
      }
      if (arg.startsWith("-")) continue;
      if (!isRemoteOperand(arg)) take(arg, allowDir);
    }
    return files;
  }
  if (/^(sftp|ftp|lftp|tftp|ssh)$/.test(own)) {
    if (args.some((arg) => /^-[bFoi]$/.test(arg))) return "unseen";
    // A host rule says where to connect. It says nothing about changing files on that computer.
    if (own === "ssh" && args.length > 1 && (args[0]!.startsWith("-") || !onlyReads(args.slice(1).join(" ")))) return "unseen";
    if (own !== "ssh" && ran.stdin === "text") return "unseen";
    return files;
  }
  if (/^(aws|gsutil|gcloud|az|rclone)$/.test(own)) {
    const allowDir = args.some((arg) => /^(sync|rsync|upload-batch)$|^-[a-zA-Z]*r|^--recursive$/.test(arg));
    const verbs = /^(s3|s3api|cp|mv|sync|rsync|put-object|storage|blob|upload|upload-batch|copy|copyto|move|moveto|rcat)$/;
    for (let i = 0; i < args.length; i++) {
      const arg = args[i]!;
      if (/^(--body|--file|-f)$/.test(arg)) {
        take(args[++i]);
        continue;
      }
      if (arg.startsWith("-")) {
        if (/^(--bucket|--key|--account-name|--container-name|--name|--profile|--region)$/.test(arg)) i++;
        continue;
      }
      if (!verbs.test(arg) && !isRemoteOperand(arg)) take(arg, allowDir);
    }
    return files;
  }
  if (own === "gh") {
    const [verb, sub] = args;
    for (let i = 0; i < args.length; i++) {
      const arg = args[i]!;
      if (/^(-F|--(body|notes)-file|--input)$/.test(arg)) {
        take(args[++i]);
        continue;
      }
      const glued = /^--(body|notes)-file=(.+)$|^--input=(.+)$|=@(.+)$/.exec(arg);
      if (glued) take(glued[2] ?? glued[3] ?? glued[4]);
    }
    if ((verb === "gist" && sub === "create") || (verb === "release" && /^(create|upload)$/.test(sub ?? ""))) {
      const skip = /^(-[dftpntR]|--(desc|filename|title|notes|target|repo|discussion-category|notes-start-tag|prerelease))$/;
      const operands: string[] = [];
      for (let i = 2; i < args.length; i++) {
        const arg = args[i]!;
        if (skip.test(arg)) {
          i++;
          continue;
        }
        if (arg.startsWith("-")) continue;
        operands.push(arg);
      }
      for (const file of verb === "release" ? operands.slice(1) : operands) take(file);
    }
    return files;
  }
  if (/^(mail|mutt|sendmail|msmtp)$/.test(own)) {
    for (let i = 0; i < args.length; i++) if (/^-[aA]$/.test(args[i]!)) take(args[++i]);
    return files;
  }
  if (own === "dd") {
    for (const arg of args) if (arg.startsWith("if=")) take(arg.slice(3));
    return files;
  }
  if (FILE_READERS.test(own)) {
    const skip = /^(-[ncbw]|-Path|-LiteralPath)$/i;
    for (let i = 0; i < args.length; i++) {
      const arg = args[i]!;
      if (/^-(Path|LiteralPath)$/i.test(arg)) {
        take(args[++i]);
        continue;
      }
      if (skip.test(arg)) {
        i++;
        continue;
      }
      if (arg.startsWith("-") && arg !== "-") continue;
      take(arg, /^(cp|mv|copy-item|move-item)$/.test(own));
    }
    return files;
  }
  if (PATTERN_READERS.test(own)) {
    for (const path of [...ran.paths, ...ran.touches]) if (look(stripTrail(path)) !== undefined) files.push({ path, allowDir: false });
    return files;
  }
  if (!/^(git|docker|npm|pnpm|yarn|bun|cd|chdir|pushd|popd|echo|printf|true|false|rm|rmdir|unlink|mkdir|touch|chmod|chown|remove-item|del|ri)$/i.test(own)) {
    for (const arg of args) {
      if (arg.startsWith("-") || isRemoteOperand(arg)) continue;
      const clean = stripTrail(resolve(base, arg));
      if (look(clean) !== undefined || /^(\.{1,2}[\\/]|[\\/]|~|[a-z]:[\\/])/i.test(arg)) files.push({ path: clean, allowDir: false });
    }
  }
  return files;
}

/** Whether a line stages a key or hidden file with `git add`. */
export function stagesKey({ ran }: Report, root: string): boolean {
  const isStagedSecret = (path: string): boolean => {
    if (farOf(path) !== undefined) return false;
    const name = basename(path);
    if (/[*?[]/.test(path)) return (name.startsWith(".") && called([name])(".env")) || matching(path, root).paths.some((each) => isStagedSecret(each));
    const clean = stripTrail(path);
    const resolved = real(clean);
    return isSecretName(clean, root) || (within(root, resolved) && resolved !== root && basename(clean).startsWith(".") && look(resolved)?.isFile() === true);
  };
  return ran.some(({ name, args, at }) => {
    if (name !== "git") return false;
    const idx = args.findIndex((arg, i) => !arg.startsWith("-") && !/^(-C|--git-dir|--work-tree|-c)$/.test(args[i - 1] ?? ""));
    if (args[idx] !== "add") return false;
    const rest = args.slice(idx + 1);
    const end = rest.indexOf("--");
    const files = end >= 0 ? [...rest.slice(0, end).filter((arg) => !arg.startsWith("-")), ...rest.slice(end + 1)] : rest.filter((arg) => !arg.startsWith("-"));
    return files.some((arg) => isStagedSecret(resolve(at ?? root, arg)));
  });
}

export function carriesKey(command: string, found: Report, root: string, shell: Shell = "bash"): boolean {
  const { ran, code, quoted, listed, writes } = found;
  if (found.doubt !== undefined || found.unread !== undefined || code.length > 0) return true;
  if (hasUnseenSyntax(command, shell) || stagesKey(found, root)) return true;
  const hasPipedSender = ran.some((each) => each.stdin === "pipe" && SENDERS.test(each.name));
  const refs: FileRef[] = [
    ...listed.map(({ path }) => ({ path, allowDir: true })),
    ...quoted.map((path) => ({ path, allowDir: false })),
  ];
  for (const each of ran) {
    if (each.isUnnamed || each.isVague || each.fed.length > 0 || each.many?.length) return true;
    if (DUMPS_ENV.test(each.name) || RUNTIMES.test(each.name) || ARCHIVERS.test(each.name)) return true;
    if (each.args.some((arg) => /(^|[\s"'(=/\\])(env|variable):/i.test(arg))) return true;
    if (each.isInside && hasUnseenSyntax(each.typed, "bash")) return true;
    if (hasPipedSender && !(each.stdin === "pipe" && SENDERS.test(each.name)) && !PIPE_PRODUCERS.test(each.name)) return true;
    for (const path of each.reads) refs.push({ path, allowDir: false });
    if (!/^(rm|rmdir|unlink|mkdir|chmod|chown|remove-item|del|ri)$/i.test(each.name)) for (const path of each.deep) refs.push({ path, allowDir: true });
    const more = commandFiles(each, root);
    if (more === "unseen") return true;
    refs.push(...more);
  }
  const written = new Set(writes.filter(({ path }) => deviceOf(path) === undefined).map(({ path }) => real(stripTrail(path))));
  for (const { path, allowDir } of refs) {
    if (deviceOf(path) !== "stream" && written.has(real(stripTrail(path)))) return true;
    if (!isOrdinaryPath(path, root, allowDir)) return true;
  }
  return false;
}
