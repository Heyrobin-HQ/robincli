/**
 * Reads a Bash command: what it deletes, writes and sets, and whether that can be told at all. The grammar is unbash's, a
 * whole Bash parser. Here stands what the programs do with their words.
 *
 * It keeps no list of tricks. Whatever it can follow to the end is judged by where it reaches. Where it can't follow, and a
 * word stands there that deletes, moves, overwrites or changes Git's settings, it says so in `doubt`, and the person is asked.
 */
import { readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { type AndOr, type CompoundList, forEachChild, type Function as Definition, parse, type ParsedScript, type PipelineNode, type Redirection, type SyntaxNode, type TestExpression, type Word, type WordPart } from "unbash";
import { bashFolder, bashPath, isDoor, type Stand, standing } from "./bashpath.ts";
import { checkedOut, namesProgram } from "./git.ts";
import { fits } from "./globs.ts";
import { homeOf, homeWords, pathsInQuotes, SILENT } from "./homes.ts";
import { handedOn } from "./handed.ts";
import { isSaid, isText } from "./hosts.ts";
import { crossed, goesIn, linkedFiles, lying, matches, through } from "./links.ts";
import { isTooLarge } from "./loss.ts";
import { cameFrom, carry, compiled, findsFetched, goesOut, isFetched, isFile, keep, makesNet, printsNet, runsNet, startsNet } from "./net.ts";
import { ordersOf } from "./orders.ts";
import { deviceOf, farOf, isNew, isThere as isNamed, look, memo, projectRoot, real, within } from "./paths.ts";
import { aliasesOf } from "./repo.ts";
import { scriptsOf } from "./scripts.ts";

const words = (text: string) => new Set(text.split(/\s+/));
const windows = process.platform === "win32";

/**
 * One program with its words, without what only starts it, such as `sudo` or `timeout 5`. A word nobody can tell is as it was
 * typed. `paths`: its words as whole paths, `touches`: also those inside a word, `--from-file=x` or `@x`, without the keys it
 * signs in with, `many`: those of a word that stands for many files. `deep`: folders of which it gets every file. `fed`:
 * words that another command printed. `sockets`: computers that it writes to or reads from, through /dev/tcp. `program`: its own
 * file, when it was started by a path. `at`: the folder it runs in, where that is certain. `exact`: it runs once, every word
 * of it is certain, and nothing sends Git to another repository. `set`: variables that are set for it alone. `isTheirs`: it
 * stands in a script that was there before. `isInside`: it stands in a script, and not on the line. `again`: the command before it once more, with another value of the same word.
 * `isVague`: a 0 or so stands in a word for what nobody can tell. `isUnnamed`: nobody can tell which program it is. `names`: all
 * that this command is called in PowerShell and cmd, in small letters, `rm` and `remove-item` alike (commands.ts).
 */
export type Ran = { name: string; args: string[]; typed: string; paths: string[]; touches: string[]; many?: string[]; deep: string[]; fed: string[]; sockets: string[]; program?: string; at?: string; exact?: true; set: string[]; isTheirs?: true; isInside?: true; wrote: boolean; reads: string[]; stdin: "unknown" | "file" | "text" | "pipe" | "none"; from?: Ran; again?: true; isVague?: true; isUnnamed?: true; names?: string[] };
/**
 * `named`: the command names this file itself. Else it is one of many, below a folder or in what another program prints.
 * `perhaps`: it stands behind `||`, in an `if` or behind a test, and nobody can tell whether it runs. `of`: afterwards the file
 * holds what one of these files holds ("" for one that nobody knows), or what Git has of it. `once`: it is written in one go, and only once.
 * `isInside`: a script does it, and not the line.
 */
export type Written = { path: string; by: "redirect" | "program"; named: boolean; perhaps?: true; of?: readonly string[] | "git"; once?: true; isInside?: true };
/**
 * What a command deletes, as a whole path or a pattern. `deep`: with all that lies in a folder. `names`: only what is called
 * so, at any depth. `some`: a part of it, and nobody can tell which. `tracked`: only what Git knows of it. `missing`: a folder that isn't there, so the `cd` before
 * it fails. `by`: the command that does it, where that is known. `over`: it is overwritten, by this file or, with `deep`, by what this folder has under the same names. True where
 * nobody knows by what. `isInside`: a script does it, and not the line.
 */
export type Wiped = { path: string; deep: boolean; names?: string[]; some?: true; tracked?: true; missing?: string; over?: string | true; by?: Ran; isInside?: true };
/** What `find` looks for, as far as names say it. */
type Search = { names?: string[]; some: boolean };
export type Report = {
  ran: Ran[];
  /** The first thing outside the project that would go. */
  gone?: string;
  /** A name in the command that is empty, which is why it would go. */
  empty?: string;
  /** The script of the project in which it stands. */
  within?: string;
  wiped: Wiped[];
  /** What only moves elsewhere. */
  moved: Wiped[];
  writes: Written[];
  settings: { key: string; value: string }[];
  /** Files that code names which writes something, by whatever name it has for them there. */
  touched: Pick<Written, "path" | "perhaps">[];
  /** Whole paths that stand in code, whatever it does with them. */
  quoted: string[];
  /** Code in another language, as this command gives it. */
  code: string[];
  /** Computers that a whole block's output goes to, through /dev/tcp. */
  sockets: string[];
  /** Files that programs' output was put into. */
  put?: { by: Ran[]; paths: string[] }[];
  /** What it runs comes straight from the internet. */
  remote?: true;
  /** What it can't follow, as it was typed. */
  doubt?: string;
  /** A command that runs a script which isn't there, as it was typed. */
  unread?: string;
  /** The first command that opens or looks for a file of which nobody can tell which one it is, as it was typed. "" when it has no words of its own. */
  guessed?: string;
  /** Folders of which a program gets whatever lies in there, by its name and through links too, with the command as it was typed. */
  listed: { path: string; typed: string }[];
};

/** Words that delete, move or overwrite when they stand at the head of a command. */
const HARM = words("rm rmdir unlink shred srm rimraf mv cp tee dd truncate ln rsync sponge");
const HARMFUL = /(^|[\s;&|("'`])(sudo\s+)?(rm|rmdir|unlink|shred|srm|rimraf|mv|cp|tee|dd|truncate|ln|rsync|sponge)\s+\S/;
const DELETES = words("rm rmdir unlink shred srm rimraf del-cli trash trash-put");
const SHELLS = words("sh bash zsh dash ksh ash");
const RUNTIMES = words("node bun deno tsx python python2 python3 py ruby perl php lua osascript");
/** Programs that only look or print. What stands behind them is no command. */
const LOOKERS = words("echo printf cat head tail less more grep egrep fgrep zgrep rg ag ack ls ll dir tree stat file du df wc sort uniq cut tr column nl tac rev diff cmp comm md5sum sha1sum sha256sum basename dirname realpath readlink which type whereis man help info whatis apropos test [ date true false sleep seq env printenv id whoami uname hostname pwd jq yq xxd od strings awk gawk mawk nawk pytest vitest jest");
/** Git's own words. None of them can be given to something else. */
const GIT_VERBS = words("add am annotate apply archive bisect blame branch bundle cat-file check-attr check-ignore checkout checkout-index cherry cherry-pick clean clone commit commit-graph commit-tree config count-objects credential describe diff diff-files diff-index diff-tree difftool fast-export fast-import fetch filter-branch for-each-ref format-patch fsck gc grep hash-object help init interpret-trailers log ls-files ls-remote ls-tree maintenance merge merge-base merge-file merge-tree mergetool mktree mv name-rev notes pack-refs prune pull push range-diff read-tree rebase reflog remote repack replace request-pull rerere reset restore rev-list rev-parse revert rm send-email send-pack shortlog show show-ref sparse-checkout stash status submodule subtree switch symbolic-ref tag update-index update-ref var verify-commit verify-tag version whatchanged worktree write-tree");
/** What Git makes a folder with, so that a `cd` into it works. */
const MAKES_FOLDERS = /^(clone|checkout|switch|pull|merge|init|worktree|submodule|stash|reset|restore|rebase|apply|am|cherry-pick|revert)$/;
/** What is only asked whether something is so. */
const TESTS = /^(\[|test|[ef]?grep|zgrep|rg|ag|ack|diff|cmp|which|type|hash|pgrep)$/;
const GIT_TESTS = /\b(diff\b.*\s--(quiet|exit-code)|rev-parse|show-ref|check-ignore|ls-files\b.*\s--error-unmatch|merge-base\b.*\s--is-ancestor)\b/;
/** What a shell does by itself. None of it makes a folder. */
export const BUILTIN = /^(cd|chdir|pushd|popd|export|declare|local|readonly|typeset|set|shift|unset|shopt|return|exit|break|continue|wait|umask|ulimit|true|false|:|hash|let|getopts|jobs|kill|disown|bg|fg)$/;
/** What prints nothing, unless it is asked to. */
const QUIET = /^(cd|chdir|test|\[|true|false|:|exit|return|break|continue|shift|unset|wait|sleep|local|readonly|declare|typeset|export|set|shopt|read|mapfile|readarray|mkdir|rmdir|rm|mv|cp|ln|touch|chmod|chown)$/;
/** Programs that take their words as text. What they get they don't look for. */
const TEXT = /^(echo|printf|basename|dirname|seq|sleep|true|false|:|exit|return|break|continue|shift|unset|wait|uname|whoami|tr|pwd|printenv|local|readonly|declare|typeset|export|set|shopt|read|expr|let)$/;
/** With these a search goes through the links that it finds. */
const FOLLOWS: Record<string, RegExp> = { grep: /^(-[a-zA-Z]*R|--deref)/, rg: /^(-[a-zA-Z]*L|--follow)/, ag: /^(-[a-zA-Z]*f|--follow)/, fd: /^(-[a-zA-Z]*L|--follow)/, find: /^-(L|follow)$/, ls: /^(-[a-zA-Z]*L|--deref)/, du: /^(-[a-zA-Z]*L|--deref)/, tree: /^-[a-zA-Z]*l/, diff: /^(-[a-zA-Z]*r|--recursive)/ };
for (const name of ["egrep", "fgrep", "zgrep"]) FOLLOWS[name] = FOLLOWS.grep!;
/** What a test looks for on the disk. */
const FILE_TEST = /^-([a-hkprstuwxGLNOS]|nt|ot|ef)$/;
/** Programs with words of their own, such as `docker rm` and `npm install`, or that work somewhere else. */
const THEIR_OWN = words("useradd usermod adduser chsh npm pnpm yarn docker podman nerdctl kubectl helm oc aws gcloud gsutil az s3cmd rclone gh glab pip pip3 pipx cargo go rustup brew port apt apt-get dpkg dnf yum rpm apk pacman snap conda mamba micromamba gem composer mvn gradle make gmake just rake cmake ninja meson svn hg ssh sftp adb vagrant systemctl service crontab tmux screen claude codex robin ollama supabase vercel fly flyctl heroku wrangler terraform nix guix choco winget scoop redis-cli psql mysql sqlite3 mongosh dvc hdfs hadoop ip iptables nft launchctl defaults");

/** Programs that start the command behind them. `v`: letters and `V`: words that take a value, `skip`: words before the command, `text`: a letter whose value is a command line, `cd`: one that changes the folder. */
const STARTERS: Record<string, { v?: string; V?: string; skip?: number; text?: string; cd?: string }> = {
  sudo: { v: "CcDghpRrTtUu", V: "close-from chdir group host prompt chroot role command-timeout type other-user user", cd: "D chdir" },
  doas: { v: "Cu" },
  env: { v: "uCS", V: "unset chdir split-string", text: "S split-string", cd: "C chdir" },
  nohup: {}, time: { v: "fo" }, command: {}, builtin: {}, exec: { v: "a" }, setsid: {}, busybox: {}, toybox: {}, winpty: {}, unbuffer: {}, chronic: {}, caffeinate: { v: "tw" },
  timeout: { v: "ks", V: "kill-after signal", skip: 1 }, gtimeout: { v: "ks", V: "kill-after signal", skip: 1 },
  nice: { v: "n", V: "adjustment" }, ionice: { v: "cnpPu", V: "class classdata pid" }, stdbuf: { v: "ioe", V: "input output error" }, chrt: { v: "TPD", skip: 1 }, taskset: { skip: 1 },
  flock: { v: "wEc", V: "timeout wait conflict-exit-code command", skip: 1, text: "c command" }, strace: { v: "abeEIoOpPsSuUX" }, ltrace: { v: "aeFlnopsuwx" }, "xvfb-run": { v: "enpsfw" }, "dbus-run-session": {},
  npx: { v: "pc", V: "package call", text: "c call" }, pnpx: {}, bunx: { v: "p", V: "package" }, uvx: { v: "p", V: "from with python" }, dotenv: { v: "epvc" }, "cross-env": {},
};
/** The same behind a word of their own: `pnpm exec`, `uv run`. */
const RUNNERS: Record<string, RegExp> = { npm: /^(exec|x)$/, pnpm: /^(exec|dlx)$/, yarn: /^(exec|dlx)$/, bun: /^x$/, uv: /^run$/, poetry: /^run$/, pipenv: /^run$/, bundle: /^exec$/, doppler: /^run$/, mise: /^(exec|x)$/, asdf: /^exec$/, direnv: /^exec$/, rtk: /./ };

/** Options with a command line behind them that the program starts by itself: `tar --checkpoint-action=exec=X`, `ssh -o ProxyCommand=X`, `rsync -e X`. */
const STARTS_BY: Record<string, [letters: string, words: string, by: RegExp]> = {
  tar: ["fCTXbgHIKLNVF", "file directory files-from exclude exclude-from checkpoint-action to-command use-compress-program info-script new-volume-script rsh-command", /^(I|F|checkpoint-action|to-command|use-compress-program|info-script|new-volume-script|rsh-command)$/],
  ssh: ["BbcDEeFIiJLlmOoPpRSWw", "", /^o$/], scp: ["cDFiJloPSX", "", /^[oS]$/], sftp: ["BbcDFiJloPRSsX", "", /^[oS]$/],
  rsync: ["efBTM", "", /^(e|rsh)$/], mosh: ["p", "ssh predict port server", /^ssh$/], sort: ["kotST", "compress-program", /^compress-program$/], rg: ["efgmtTABCEjMd", "pre hostname-bin", /^(pre|hostname-bin)$/],
};
/** Letters and words with a value of their own, for the programs whose words are read one by one. */
const VALUED: Record<string, [letters: string, words: string]> = {
  mv: ["St", "suffix target-directory backup"], cp: ["St", "suffix target-directory backup sparse reflink preserve no-preserve context"], ln: ["St", "suffix target-directory backup"],
  install: ["gmoStT", "group mode owner suffix target-directory strip-program"], shred: ["ns", "iterations size random-source remove"], truncate: ["rs", "reference size"], tee: ["", "output-error"],
  rsync: ["efBTM", "rsh exclude include exclude-from include-from files-from filter temp-dir partial-dir backup-dir suffix log-file chmod chown max-size min-size timeout port bwlimit out-format compare-dest copy-dest link-dest rsync-path block-size password-file"],
  scp: ["cFiJloPSX", ""], sed: ["efl", "expression file line-length"], perl: ["eEIMmx", ""], ruby: ["eIrCEK", ""], awk: ["Ffvil", "field-separator file assign include load"],
  curl: ["AbcCdDeEFhHKmoPQrtTuUwxXyYz", "output data data-binary data-raw data-urlencode header user user-agent request url cookie cookie-jar form max-time connect-timeout retry write-out proxy output-dir cacert cert key referer resolve"],
  wget: ["aABDeEiIloOPQRtTUwX", "output-document output-file append-output directory-prefix header user-agent tries timeout wait input-file post-data"],
  find: ["", ""], fd: ["dEeoStxXjc", "max-depth exclude extension owner size type exec exec-batch threads color base-directory search-path changed-within changed-before max-results"],
  xargs: ["adEILnPs", "arg-file delimiter max-args max-procs max-chars replace"],
  parallel: ["aCdEIjJLnNPsS", "arg-file colsep delimiter jobs max-procs max-args max-replace-args max-lines max-chars joblog results tmpdir workdir wd sshlogin sshloginfile delay retries timeout halt memfree load env tagstring profile shellquote basefile return trc transferfile block recstart recend"], sh: ["oOc", "rcfile init-file"], gofmt: ["r", ""], prettier: ["", "config plugin parser ignore-path log-level"], eslint: ["cof", "config ext format output-file rule plugin ignore-path"],
};
const PLAIN = words("force recursive verbose dir interactive one-file-system preserve-root no-preserve-root help version backup no-clobber update suffix target-directory no-target-directory strip-trailing-slashes debug archive link symbolic-link symbolic parents preserve no-preserve reflink sparse dereference no-dereference remove-destination attributes-only copy-contents context logical physical relative directory mode owner group preserve-timestamps compare strip strip-program exchange no-copy append ignore-interrupts output-error size reference no-create io-blocks iterations random-source remove exact zero glob");

/** What in a line can change the files that a search in it finds. */
const CHANGES = /(^|[\s;&|("'`/])(rm|rmdir|unlink|shred|srm|rimraf|trash|mv|cp|tee|dd|truncate|install|rsync|sponge|tar|zip|xargs|parallel)\s|\s-(delete|exec|execdir|ok|okdir|x|X|-exec|-exec-batch)\b|\b(sed|perl|ruby)\b[^|;&\n]*\s(-[a-zA-Z]*i|--in-place)|\s(--write|--fix|-w)\b/;

/** Programs that write the files behind them when they are told to. */
/** What empties a disk or divides it anew, with the words behind it that do so. Without them it only looks. */
const ERASERS: Record<string, RegExp> = {
  mkfs: / /, mke2fs: / /, mkntfs: / /, mkswap: / /, blkdiscard: / /, pvcreate: / /, wipefs: / (-\w*[ao]|--(all|offset))/, badblocks: / -\w*[wn]/,
  sgdisk: / (-[zZodnglRt]|--(zap|clear|delete|new|mbrtogpt|load|replicate))/, sfdisk: /^(?!.* (-\w*[ldJsFVT]|--(list|dump|json|show|verify)))/, fdisk: /^(?!.* (-\w*[lsxV]|--(list|getsz)))/,
  parted: / (mklabel|mktable|mkpart|rm|resizepart) /, cryptsetup: / (luksFormat|luksErase|erase|reencrypt) /, diskutil: / (erase|partition|zero|random|secure|reformat|delete)/i,
};
const IN_PLACE: Record<string, RegExp> = { sed: /^(i|in-place)$/, perl: /^i$/, ruby: /^i$/, prettier: /^(write|w)$/, eslint: /^fix$/, gofmt: /^w$/, goimports: /^w$/, rustfmt: /./, black: /./, isort: /./, dos2unix: /./, unix2dos: /./ };
const OWN_MODE = words("rustfmt black isort dos2unix unix2dos");

/** Calls that delete or move a file, in the languages models write scripts in, with the first thing they are given. */
const DELETE_CALLS = /(?:\b(?:rmtree|rimraf|removedirs|removeSync|unlink(?:Sync)?|rmSync|rmdir(?:Sync)?|renameSync|rm_rf?|remove_dir_all|remove_file)|\bfs(?:\.promises)?\.(?:rm|unlink|rmdir|rename)|\bos\.(?:remove|unlink|rename|replace|rmdir)|\bshutil\.move|\bFile\.(?:delete|unlink|rename)|\bFileUtils\.(?:rm|rm_r|rm_f|mv))\s*\(\s*([^,)\n]*)/g;
/** `Path("x").unlink()` */
const DELETE_PATHS = /\bPath\(\s*(["'])([^"'\n]+)\1\s*\)\.(?:unlink|rmdir|rename)/g;
/** A name in code that stands for a value, and calls nothing. */
const A_NAME_IN_CODE = /(?<![\w.$"'`])(?!path\s*\.)(?!(?:os|sys|fs|pathlib|shutil|glob|const|let|var|await|new|None|null|true|false|not|if|in|of|for)\b)[A-Za-z_]\w*(?!\w|\s*\()/g;
/** Names that stand in another file. */
const FROM_A_FILE = /\b(open|require|readFile\w*|read_text|loads?|parse|input|stdin)\s*\(/;
const TEMPORARY = /tempfile|mkd?s?temp|tmpdir|TMPDIR|temporary/i;
/**
 * Code without its words in quotes and its comments. What stands in `${...}`, in Python's `f"{...}"` and in Ruby's `"#{...}"` is code.
 * Where words stood there is a `"`, and a `~` for words that begin with /tmp.
 */
const unquoted = (code: string): string =>
  code.replace(/(?:(?<!\w)([a-z]{1,2}))?(["'`])([^"'`\n]*)\2/gi, (_, sign: string | undefined, quote: string, inside: string) => {
    let bare = "";
    let from = 0;
    const words = (to?: number) => (from === (to ?? inside.length) ? "" : !bare && /^\/(var\/)?tmp(\/|$)/.test(inside) ? "~" : '"');
    for (const { 0: whole, 1: mark, 2: part, index } of inside.matchAll(/([$#]?)\{([^{}]*)\}/g)) {
      if (mark ? quote !== (mark === "$" ? "`" : '"') : !/f/i.test(sign ?? "")) continue;
      bare += `${words(index)} ${part} `;
      from = index + whole.length;
    }
    return bare + words();
  }).replace(/(#|\/\/).*$/, "");
/** Code that makes such a folder. A word in quotes or in a comment makes none. */
const makesTemporary = (code: string): boolean => TEMPORARY.test(code) && TEMPORARY.test(unquoted(code));
const namesIn = (code: string): string[] => [...unquoted(code).matchAll(A_NAME_IN_CODE)].map(([name]) => name);
/**
 * Whether code stands for a temporary folder or for something in one: `tempfile.mkdtemp()`, `join(d, "a")` where `d` holds one.
 * What a name was given counts, not what it is called. `given`: all that a name was given.
 */
function temporaries(text: string, given: (name: string) => string[]): (code: string) => boolean {
  /** The names in each line that makes one: `with TemporaryDirectory() as d`, `made.push(mkdtempSync("x"))`. */
  const lines = text.split("\n").filter(makesTemporary).map((line) => new Set(namesIn(line)));
  const known = new Map<string, boolean>();
  const holds = (name: string): boolean => {
    if (!known.has(name)) {
      known.set(name, false);
      const all = given(name).map((code) => ({ code, isMade: isTemporary(code) }));
      // `d = "notes"` is a folder like any other. `d = d + "/a"` stays where it was.
      const isOther = all.some(({ code, isMade }) => !isMade && /["'`]/.test(code) && !(name.includes(".") ? code.includes(name) : namesIn(code).includes(name)));
      known.set(name, !isOther && (all.some(({ isMade }) => isMade) || (name !== "process" && lines.some((names) => names.has(name)))));
    }
    return known.get(name)!;
  };
  const isTemporary = (code: string): boolean => {
    const bare = unquoted(code);
    // Of `(a, b)`, `c ? a : b`, `a or b` and `[a] + [b]` each one counts.
    const each = (/^\s*[[(]/.test(bare) ? bare.split(",") : [bare])
      .flatMap((part) => /[^?]\?(?![?.])(.*)/s.exec(part)?.[1]!.split(":") ?? [part])
      .flatMap((part) => part.split(/\|\||\?\?|\bor\b|\belse\b|\+\s*(?=\[)/))
      .filter((part) => /[^\s\])}:;]/.test(part))
      .map((one) => one.split(",")[0]!)
      .map((part) => ({ part, start: /^[\s[({]*((?:[\w.$]+\(\s*)*)(["'`~])?/.exec(part)! }))
      // `TMPDIR || "/tmp"`
      .filter(({ start }) => start[2] !== "~" || TEMPORARY.test(start[1]!));
    return each.length > 0 && each.every(({ part, start: [, calls, words] }) => {
      // Of a path its beginning counts: `"notes/" + f` lies in notes, wherever `f` comes from.
      if (words && !TEMPORARY.test(calls!)) return false;
      const first = [...part.matchAll(A_NAME_IN_CODE)][0];
      // `self.out` is what it was given itself, whatever else stands in `self`.
      const own = first && /^\w+(?:\.\w+)+(?!\w|\s*\()/.exec(part.slice(first.index))?.[0];
      return (first !== undefined && holds(own && given(own).length ? own : first[0])) || TEMPORARY.test(part.replace(A_NAME_IN_CODE, (name) => (given(name).length ? "" : name)));
    });
  };
  return isTemporary;
}
/** What a program is told on its line (takesWords). */
const TOLD = /\b(argv|ARGV)\b/;
/** Without a bracket: Perl's `unlink glob "x/*"` and `unlink <x/*>`, Ruby's `FileUtils.rm_rf "x"`, and PHP's `array_map("unlink", glob("x/*"))`. */
const DELETE_BARE = /(?:\bFileUtils\.(?:rm|remove)\w*\s+|\bFile\.(?:delete|unlink)\s+|\bunlink\s*\(?\s*(?:glob\s*\(?\s*)?|\barray_map\(\s*["']unlink["']\s*,\s*glob\(\s*)(["'<])([^"'<>\n]+)["'>]/g;
/** One word of a call, whole: up to the comma or the bracket that ends it. */
function argument(text: string, from: number): string {
  let depth = 0;
  let i = from;
  for (; i < Math.min(text.length, from + 2_000) && !(depth === 0 && /[,;)\n]/.test(text[i]!)); i++) {
    const c = text[i]!;
    if (/["'`]/.test(c)) while (i + 1 < text.length && text[++i] !== c) if (text[i] === "\\") i++;
    if (/[([{]/.test(c)) depth++;
    if (/[)\]}]/.test(c)) depth--;
  }
  return text.slice(from, i);
}
/**
 * The path that code puts together in its first word from here on: `"a" + "b"`, `f"a-{x}"`. A star stands for what nobody can
 * tell. Undefined where the word is a name, or a path as it is.
 */
function assembled(text: string, from: number): string | undefined {
  const parts = [""];
  let depth = 0;
  for (let i = from; i < text.length && !(depth === 0 && /[,;)\n]/.test(text[i]!)); i++) {
    const c = text[i]!;
    const start = i;
    if (/["'`]/.test(c)) while (i + 1 < text.length && text[++i] !== c) if (text[i] === "\\") i++;
    if (/[([{]/.test(c)) depth++;
    if (/[)\]}]/.test(c)) depth--;
    if (c === "+" && !depth) parts.push("");
    else parts[parts.length - 1] += text.slice(start, i + 1);
  }
  const read = parts.map((part) => {
    const [, sign = "", quote = "", inside = "", rest = ""] = /^\s*([a-z]{0,2})(["'`])((?:(?!\2)[^\\\n])*)\2\s*(.*)$/is.exec(part) ?? [];
    // `const d = "a"`, and nothing else that it is given.
    const name = /^\s*(\w+)\s*$/.exec(part)?.[1];
    const given = name ? [...text.matchAll(new RegExp(`(?:^|[^\\w.])${name}\\s*=(?!=)\\s*(?:(["'])([^"'\\\\\\n]*)\\1)?`, "g"))] : [];
    if (given.length === 1 && given[0]![1]) return given[0]![2]!;
    if (!quote || (rest && !/^(%|\.format\()/.test(rest))) return "*";
    if (rest) return inside.replace(/%[-\d.]*\w|\{[^{}]*\}/g, "*");
    return quote === "`" ? inside.replace(/\$\{[^{}]*\}/g, "*") : /f/i.test(sign) ? inside.replace(/\{[^{}]*\}/g, "*") : inside;
  });
  const path = read.join("").replace(/\*+/g, "*");
  return /^\*?$/.test(path) || (parts.length === 1 && !path.includes("*")) ? undefined : path;
}
/** Code that writes something. */
const WRITES = /writeFile|appendFile|createWriteStream|copyFile|rename(Sync)?\(|File\.write|write_text|write_bytes|shutil\.|\bopen\([^)\n]*,\s*(mode\s*=\s*)?["'][rbt]*[wax+]/;
/** A file that code in another language opens to write, by its name. */
const CODE_WRITES = [/\bopen\(\s*[rbf]*(["'])([^"'\n]+)\1\s*,\s*(?:mode\s*=\s*)?["'][rbt]*[wax+]/g, /\b(?:write|append)File(?:Sync)?\(\s*(["'`])([^"'`\n]+)\1/g, /\bPath\(\s*(["'])([^"'\n]+)\1\s*\)\.(?:write_|unlink|touch)/g, /\bcreateWriteStream\(\s*(["'`])([^"'`\n]+)\1/g];

/** What a shell sets by itself, and what `$?` and its like hold. None of it holds a slash. */
const NUMBERS = /^([?$!#0-]|RANDOM|SECONDS|LINENO|BASHPID|PPID|UID|EUID|EPOCHSECONDS|SHLVL|HOSTNAME|OSTYPE|HOSTTYPE|MACHTYPE|BASH_VERSION|COLUMNS|LINES)$/;
const MOST_VALUES = 40;
/** So often a loop is read until its variables stay as they are. */
const MOST_ROUNDS = 4;
const MAX_DEPTH = 6;
/** Another shell inside a line of PowerShell, for which `\` is no sign between folders: `pwsh -c "bash -c 'cat ~/.ss\h/a'"`. */
export const INNER = /\b(ba|z|da|k|a)?sh(\.exe)?\b[^;|&]*\s["']?-\w*c\b/i;
/** PowerShell takes its options with a slash too: `pwsh /File a.ps1`. Between folders it takes `\` on Linux and on a Mac as well. */
export const dashed = (name: string, word: string): string => (/^(powershell|pwsh)$/.test(name) ? (windows || INNER.test(word) ? word : word.replaceAll("\\", "/")).replace(/^\/{1,2}(?=(c(om\w*)?|f(ile)?|e(c|nc\w*)?|ep|ex\w*|wd|wo\w*|w(i\w*)?|no\w*|sta|mta|i(nput\w*)?|o\w*|v\w*)$)/i, "-") : word);
/** So many names of one delete are looked for on the disk. With more of them it asks. */
const MOST_GONE = 3000;
/** So often a text is gone through for what a name in it stands for. After that nobody can tell. */
const MOST_NAMES = 300;
/** So many words of what code hands on to other programs are read. */
const LONGEST_HANDED = 300;
/** Scripts of the project that are read for one command line. One that starts itself many times would never end. */
const MOST_SCRIPTS = 40;

/**
 * How far a value is only a guess. "found": what is there decides, and a sign of a pattern stands for it. "name": a number or a
 * name without a slash, for which a 0 stands. "any": it can be any text.
 */
type Guess = "found" | "name" | "any";
const GUESSES: readonly (Guess | undefined)[] = [undefined, "found", "name", "any"];
/** Of several guesses the one that says least. */
const guessed = (...all: (Guess | undefined)[]): { guess?: Guess } => {
  const guess = GUESSES[Math.max(...all.map((each) => GUESSES.indexOf(each)))];
  return guess ? { guess } : {};
};
/** A word of a command, with every value it can have, or without when nobody can tell. `loose`: it stands for many files. `open`: each value is still to be cut at its spaces. `adds`: what stood in the file stays in it, or is what gets changed. `once`: see `Written`. */
type Arg = { is: string[] | undefined; typed: string; loose?: boolean; open?: true; adds?: true; once?: true; guess?: Guess; fed?: boolean; net?: boolean; search?: Search };
/** What a command prints, as far as paths go: every line is one of these. `ways`: of an array the words, once for each way it can be. */
type Lines = { is: string[]; loose: boolean; guess?: Guess; search?: Search; ways?: Arg[][] } | undefined;
/** What prints nothing. */
const SILENCE: Lines = { is: [], loose: false };
/** What several commands print together. When one of them is anybody's guess, so is all of it. */
function together(...all: Lines[]): Lines {
  const said = all.filter((lines) => lines !== SILENCE);
  if (said.length < 2) return said.length ? said[0] : SILENCE;
  const ways = new Map(said.flatMap((lines) => lines?.ways ?? []).map((way) => [JSON.stringify(way), way]));
  const isArray = ways.size <= MOST_VALUES && said.every((lines) => lines?.ways);
  return said.every(Boolean) ? { is: [...new Set(said.flatMap((lines) => lines!.is))], loose: said.some((lines) => lines!.loose), ...guessed(...said.map((lines) => lines!.guess)), ...(isArray ? { ways: [...ways.values()] } : {}) } : undefined;
}
/** Where a shell stands, or undefined after a `cd` that nobody can follow. `isSure`: it is that folder and no other. `isNear`: whichever it is, it is one of the project's. */
type Spot = { stand: Stand | undefined; isSure: boolean; isNear: boolean };
/** `before`: where `cd -` leads. `stack`: what `pushd` keeps. */
type Place = Spot & { before: Spot; stack: readonly Spot[] };
const NOWHERE: Spot = { stand: undefined, isSure: false, isNear: false };
/** Options that say which key or sign-in a program is to use. It shows nothing of them. The short ones are that for ssh and its like alone: `gh pr comment -F` and `sort -i` take a file. */
const KEYS = /^--(identity|identity-file|kubeconfig|key|key-file|cert|cacert|cred-file|credentials-file|service-account-file|service-account-key-file|homedir|userconfig|netrc-file|config-file|sse-customer-key|profile)$/;
const isKeyOf = (name: string, option: string): boolean => KEYS.test(option) || (/^-[iF]$/.test(option) && /^(ssh|scp|sftp|ssh-copy-id|sshfs|mosh|autossh|r?age|ansible[\w-]*)$/.test(name));
/** `net`: it came from the internet (net.ts). `typed`: a here-document as it stands there, for where a variable in it is one that nobody can tell. */
type Input = { lines: Lines; kind: Ran["stdin"]; net?: boolean; typed?: string };
type Node = PipelineNode | AndOr | CompoundList;

/** The words that a value becomes. */
const cutUp = ({ open, ...arg }: Arg): Arg => (open && arg.is ? { ...arg, is: arg.is.flatMap((each) => each.split(/\s+/).filter(Boolean)) } : arg);
const known = (value: string, typed = value): Arg => ({ is: [value], typed });
const plain = (value: string): Lines => ({ is: [value], loose: false });
/** A number or a name without a slash. */
const A_NAME: Lines = { is: ["0"], loose: false, guess: "name" };
/** Where a program lies. */
const A_PROGRAM: Lines = { is: ["/usr/bin/0"], loose: false };
/** `! a`. */
const isNot = (node: Node | undefined): boolean => node?.type === "Pipeline" && node.prefixes.some(({ type }) => type === "Negation");
/** Whether what stands behind its `&&` waits for an answer, and not only for something to work. */
function isTest(node: SyntaxNode | undefined): boolean {
  switch (node?.type) {
    case "TestCommand":
    case "ArithmeticCommand":
      return true;
    case "Command": {
      const [name = "", words] = [node.name?.value, node.args.map(({ text }) => text)];
      return TESTS.test(name) || (name === "command" && /^-[vV]$/.test(words[0] ?? "")) || (name === "git" && GIT_TESTS.test(words.join(" ")));
    }
    case "Pipeline":
    case "AndOr":
      return isTest(node.commands.at(-1));
    case "Redirected":
      return isTest(node.command);
    case "Subshell":
    case "BraceGroup":
      return isTest(node.body.commands.at(-1)?.command);
    default:
      return false;
  }
}
/** The name of a folder that the shell knows. */
const nameOf = ({ stand, isSure }: Spot): Lines => stand && { is: [stand.at], loose: false, ...(isSure ? {} : { guess: "any" as const }) };
/** Of more values than these it only counts that there are many. */
const short = (value: Lines): Lines => (value && value.is.length > MOST_VALUES ? undefined : value);
/** What a word can be, as a variable holds it. */
const linesOf = (arg: Arg | undefined): Lines => arg?.is && { is: arg.is, loose: Boolean(arg.loose), ...guessed(arg.guess) };
/** What `"$*"` makes of several words. */
function spaced(args: readonly Arg[]): Lines {
  if (!args.every((arg) => arg.is) || args.reduce((count, arg) => count * arg.is!.length, 1) > MOST_VALUES) return undefined;
  return { is: product(args.map((arg) => arg.is!)).map((words) => words.join(" ")), loose: args.some((arg) => arg.loose), ...guessed(...args.map((arg) => arg.guess)) };
}
const one = (arg: Arg | undefined): string | undefined => (arg?.is?.length === 1 ? arg.is[0] : undefined);
/** Every combination of one out of each list. */
const product = <T>(all: readonly (readonly T[])[]): T[][] => all.reduce<T[][]>((found, values) => found.flatMap((each) => values.map((value) => [...each, value])), [[]]);
/** Of lists with more combinations than anybody looks at, the longest gets one value that stands for all of them. */
function fewer<T>(all: T[][], one: (at: number) => T): void {
  while (all.reduce((count, { length }) => count * length, 1) > MOST_VALUES) {
    const most = all.findIndex(({ length }) => length === Math.max(...all.map((each) => each.length)));
    all[most]!.splice(0, Infinity, one(most));
  }
}
/** A command in the index of an array: `a[$(x)]`. */
const IN_AN_INDEX = /\w\[[^\]]*(\$\(|`)/;
/** What takes the name of a variable, with an index too. */
const COUNTS = /^(declare|typeset|local|export|readonly|read|mapfile|readarray|let|unset|test|\[|printf|getopts|wait)$/;
/** The words of an operation such as `${x:-a}`. */
const wordsIn = (operation: object): Word[] => Object.values(operation).filter((each): each is Word => Boolean(each) && (each as { type?: string }).type === "Word");
const cut = (text: string) => (text.length > 120 ? `${text.slice(0, 117)}...` : text);
const NOTHING: Input = { lines: undefined, kind: "none" };

/** The words of `{a,b}` and `{1..3}`, or none when there is more in it. */
function braces(text: string): Lines {
  const inside = text.slice(1, -1);
  const [, from, to] = /^(-?\d+)\.\.(-?\d+)$/.exec(inside) ?? [];
  if (from && to) return numbers(from, to);
  return /[{}$`"'\\]/.test(inside) || !inside.includes(",") ? undefined : { is: inside.split(","), loose: false };
}
/** The numbers of `{1..3}` and `seq 1 3`. */
function numbers(from: string, to: string): Lines {
  const [first, count] = [Number(from), Number(to) - Number(from)];
  if (!(Math.abs(count) < MOST_VALUES) || /^-?0\d/.test(from + to)) return A_NAME;
  return { is: Array.from({ length: Math.abs(count) + 1 }, (_, i) => String(first + Math.sign(count) * i)), loose: false };
}
/** What `${x#a}` and `${x%a}` leave of a value, where the value is known at that end and `a` is no pattern. */
function without(value: Lines, operator: string, cut: Lines): Lines {
  const end = cut && !cut.guess && !cut.loose && cut.is.length === 1 && !/[*?[]|[@!+]\(/.test(cut.is[0]!) ? cut.is[0]! : undefined;
  if (!value || value.guess === "name" || value.guess === "any" || end === undefined) return undefined;
  const isFront = operator.startsWith("#");
  // Behind a sign of a pattern anything can stand.
  if (value.is.some((each) => /[*?]/.test(isFront ? each.slice(0, end.length) : each.slice(-end.length || each.length)))) return undefined;
  return { ...value, is: value.is.map((each) => (isFront ? (each.startsWith(end) ? each.slice(end.length) : each) : slashed(each).endsWith(end) ? each.slice(0, each.length - end.length) : each)) };
}
const slashed = (path: string): string => (windows ? path.replaceAll("\\", "/") : path);
/** What `${x%a*}` and `${x#*a}` can leave of one value, as Bash compares them. A pattern that nobody can compare here can cut at each folder and anywhere in the name at that end, and one in quotes cuts nothing. */
function cutBy(each: string, operator: string, typed: string, cut: Lines): string[] {
  // Written out it counts as it stands there: as a value, `/*` would be the files of the disk.
  const known = !/[$`"'\\~]/.test(typed) ? typed : cut && !cut.guess && cut.is.length === 1 ? cut.is[0]! : undefined;
  const pattern = known === undefined || known.includes("(") || each.length > 500 ? undefined : known.replace(/\[[^\]]+\]/g, "?");
  const isFront = operator.startsWith("#");
  const left = (i: number) => (isFront ? each.slice(i) : each.slice(0, i));
  const places = Array.from({ length: each.length + 1 }, (_, i) => i);
  if (pattern === undefined) {
    const ends = places.filter((i) => /[\\/]/.test(each[isFront ? i - 1 : i] ?? ""));
    const inName = places.filter((i) => (isFront ? i < (ends[0] ?? each.length) : i > (ends.at(-1) ?? 0)));
    return (isFront ? [...inName, ...ends] : [...ends, ...inName].reverse()).slice(0, MOST_VALUES - 4).map(left);
  }
  const found = (/^(%|##)$/.test(operator) ? places.reverse() : places).find((i) => (isFront || /^[*?]/.test(pattern) || slashed(each)[i] === pattern[0]) && fits(pattern, slashed(isFront ? each.slice(0, i) : each.slice(i)), "anything"));
  return [...(found === undefined ? [] : [left(found)]), ...(found === undefined || /["'\\]/.test(typed) ? [each] : [])];
}

/** `${x:2}` and `${x:0:-1}` of one value, where both are numbers. */
function sliced(each: string, from: string | undefined, count: string | undefined): string[] {
  if (![from, count ?? "0"].every((text) => /^\s*-?\d+\s*$/.test(text ?? ""))) return [];
  const rest = each.slice(Number(from));
  return [count === undefined ? rest : rest.slice(0, Number(count))];
}
/** `${x/a/b}` of one value, for a pattern with one star at most: with more of them the search could take seconds. */
function swapped(each: string, operator: string, pattern: string | undefined, by: string | undefined): string[] {
  if (pattern === undefined || by === undefined || /\(|\*.*\*/s.test(pattern)) return [];
  const source = pattern.replace(/\[[^\]]+\]/g, "?").replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  return [pattern ? slashed(each).replace(new RegExp(operator === "/#" ? `^${source}` : operator === "/%" ? `${source}$` : source, operator === "//" ? "gs" : "s"), () => by) : each];
}

type Options = { flags: { name: string; value?: Arg }[]; rest: Arg[]; odd: string | undefined };
/** Tells options from the rest, as getopt does. `stop`: the first other word ends them. */
function optionsOf(args: readonly Arg[], [letters, long]: readonly [string, string], stop = false): Options {
  const [flags, rest]: [Options["flags"], Arg[]] = [[], []];
  const longs = long.split(" ").filter(Boolean);
  let odd: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    const text = one(arg) ?? (arg.is ? arg.is[0]! : arg.typed.replace(/^["']/, ""));
    if (text === "--") {
      rest.push(...args.slice(i + 1));
      break;
    }
    if (!/^-./.test(text)) {
      if (stop) {
        rest.push(...args.slice(i));
        break;
      }
      rest.push(arg);
      continue;
    }
    const word = /^--([\w-]+)(?:=(.*))?$/s.exec(text);
    if (word) {
      const [, typed = "", value] = word;
      const name = longs.find((each) => each === typed) ?? (typed.length > 2 ? longs.find((each) => each.startsWith(typed)) : undefined) ?? typed;
      if (!longs.includes(name) && !PLAIN.has(name) && ![...PLAIN].some((each) => typed.length > 2 && each.startsWith(typed))) odd ??= text;
      if (value !== undefined) flags.push({ name, value: arg.is ? { is: arg.is.map((each) => each.slice(each.indexOf("=") + 1)), typed: value } : { is: undefined, typed: value } });
      else flags.push(longs.includes(name) && !/^(backup|reflink|preserve|remove|replace|output-error|context|color)$/.test(name) && args[i + 1] ? { name, value: args[++i]! } : { name });
      continue;
    }
    for (let at = 1; at < text.length; at++) {
      const name = text[at]!;
      if (!letters.includes(name)) {
        flags.push({ name });
        // What is glued to -i is the ending of a copy, or for perl the next letters.
        if (name === "i" && /^\.|~$/.test(text.slice(at + 1))) break;
        continue;
      }
      const glued = text.slice(at + 1);
      const value = glued ? { is: arg.is && arg.is.map((each) => each.slice(at + 1)), typed: glued } : args[++i];
      flags.push(value ? { name, value } : { name });
      break;
    }
  }
  return { flags, rest, odd };
}

export const nothing = (): Report => ({ ran: [], wiped: [], moved: [], writes: [], settings: [], touched: [], quoted: [], code: [], sockets: [], listed: [] });
/** Adds what another reader found. What it can't follow is the caller's to weigh. */
export function add(into: Report, { gone, empty, within, remote, guessed, doubt: _, unread, ...lists }: Report): void {
  if (unread !== undefined) into.unread ??= unread;
  if (gone !== undefined && into.gone === undefined) Object.assign(into, { gone }, empty === undefined ? {} : { empty }, within === undefined ? {} : { within });
  if (remote) into.remote = true;
  if (guessed !== undefined) into.guessed ??= guessed;
  for (const [key, all] of Object.entries(lists)) ((into as unknown as Record<string, unknown[] | undefined>)[key] ??= []).push(...all);
}

/** Says of what is found from now on that a script does it, once that is called. */
export function markInside({ ran, writes, wiped, moved }: Report): () => void {
  const lists = [ran, writes, wiped, moved].map((all: { isInside?: true }[]) => ({ all, from: all.length }));
  return () => lists.forEach(({ all, from }) => all.slice(from).forEach((each) => (each.isInside = true)));
}

export function readBash(line: string, cwd: string, root: string, isBehind = false): Report {
  const report = nothing();
  try {
    const shell = new Reader(report, root, line, { stand: standing(cwd), isSure: true, isNear: within(root, cwd), before: NOWHERE, stack: [] });
    shell.isBehind = isBehind;
    shell.text(line);
    shell.ended();
  } catch {
    // Whatever went wrong, nobody has followed this command.
    report.doubt ??= cut(line);
  }
  return report;
}

class Reader {
  private readonly report: Report;
  private readonly root: string;
  private readonly line: string;
  private place: Place;
  private get at(): string | undefined {
    return this.place.stand?.at;
  }
  private variables = new Map<string, Lines>();
  /** What a loop puts into variables that nothing has set before it. */
  private later = new Map<string, Lines>();
  /** The last word of the command before: `$_`. */
  private last: Lines = { is: ["0"], loose: false, guess: "any" };
  /** More than one body where nobody can tell which of them it has. */
  private functions = new Map<string, Definition["body"][]>();
  private given: Arg[] = [];
  /** Files that this command has written itself, with what is in them. */
  private files = new Map<string, string>();
  private depth = 0;
  /** In a branch or a loop, where a variable can also keep the value it had. */
  private maybe = 0;
  /** Behind `||`, in an `if` or behind a test, so nobody can tell whether it runs. */
  private perhaps = 0;
  /** In a script that was there before, whose lines are judged where they are plain, and not doubted. */
  private quiet = false;
  /** The same, and nothing in it was written in this chat. */
  private isTheirs = false;
  /** After `set -e` a `cd` that fails ends everything. */
  private strict = false;
  /** In a condition or before `||` and `&&`, where `set -e` ends nothing, however deep. */
  private asked = 0;
  /** In a loop, or behind `xargs`: once for each of what it gets. */
  private often = false;
  /** Where a word has several values, and this isn't the first of them. */
  private again = false;
  /** Where the shell still stands when the last `cd` can't have worked, because its folder isn't there. */
  private failed: { place: Place; missing: string | undefined } | undefined;
  private missing: string | undefined;
  private scripts = { left: MOST_SCRIPTS };
  /** Something ran before this line that can have made a folder. */
  isBehind = false;
  /** Programs that only start what was read behind them, so all they do stands in the report. */
  private starters = new Set<Ran>();
  /** What a command gets that has no input of its own: that of the pipe, the block or the function it stands in. */
  private stdin: Input = NOTHING;
  /** What stands in `>( )` of the command that is being read. It runs with what that prints. */
  private outs: { script: ParsedScript; typed: string }[] = [];
  /** The program that starts all this by itself: by an option, or by a name that Git was given for it. */
  private by: Ran | undefined;
  /** What this line lets Git call by a name of its own: `git config alias.p push`. */
  private aliases = new Map<string, Arg>();
  /** What `trap` runs when this shell ends. */
  private traps: Arg[] = [];
  /** Variables that a program gets, and with `()` behind them functions. `isAll`: after `set -a` all of them. */
  private exported = new Set<string>();
  private isAll = false;
  /** What the command prints that is being read, and what all of them have printed so far. */
  private printed: Lines;
  private said: Lines[] = [];

  constructor(report: Report, root: string, line: string, place: Place) {
    this.report = report;
    this.root = root;
    this.line = line;
    this.place = place;
  }

  private child(report = this.report): Reader {
    const child = new Reader(report, this.root, this.line, this.place);
    Object.assign(child, { variables: new Map(this.variables), bound: new Map(this.bound), later: new Map(this.later), last: this.last, nets: new Set(this.nets), stdin: this.stdin, exported: new Set(this.exported), isAll: this.isAll, functions: new Map(this.functions), given: this.given, files: this.files, depth: this.depth, maybe: this.maybe, perhaps: this.perhaps, quiet: this.quiet, isTheirs: this.isTheirs, strict: this.strict, asked: this.asked, inside: this.inside, often: this.often, again: this.again, missing: this.missing, scripts: this.scripts, starters: this.starters, moved: this.moved, linked: this.linked, isStrange: this.isStrange, by: this.by, aliases: this.aliases });
    return child;
  }

  private doubt(what: string): void {
    if (!this.quiet) this.report.doubt ??= cut(what);
  }

  /** Reads a command line in this shell. */
  text(line: string): void {
    if (this.depth > MAX_DEPTH) return this.doubt(line);
    const script = parse(line);
    this.checked(script, line);
    this.list(script.commands);
  }
  private checked(script: ParsedScript, line: string): void {
    if (script.errors?.length && (HARMFUL.test(line) || /\bgit\b.*\bconfig\b/.test(line))) this.doubt(line);
  }
  /** A program that is a shell itself. It gets what is exported, and what is set for it alone. */
  private fresh(): Reader {
    const child = this.child();
    const alone = this.end.alone ?? [];
    const isGiven = (name: string) => this.exported.has(name) || process.env[name] !== undefined;
    child.variables = new Map([...[...this.variables].filter(([name]) => isGiven(name)), ...alone]);
    child.later = new Map([...this.later].filter(([name]) => isGiven(name)));
    child.functions = new Map([...this.functions].filter(([name]) => this.exported.has(`${name}()`)));
    for (const [name] of alone) child.exported.add(name);
    child.asked = 0;
    return child;
  }
  /** Reads a command line in a shell of its own, one level down. */
  private inner(line: string, given: Arg[] = [], child = this.fresh()): Lines {
    child.depth++;
    child.given = given;
    child.text(line);
    return child.ended();
  }
  /** This shell ends, and its traps run, with what is there by then. Returns all that it has printed. */
  ended(): Lines {
    this.stay();
    const { again } = this;
    this.again = true;
    for (const arg of this.traps.splice(0)) this.line2(arg, this.given, true);
    this.again = again;
    return together(...this.said);
  }
  /** Reads what stands in `>( )` with what comes out of the command before it. */
  private pours(lines: Lines, net = false): void {
    for (const { script, typed } of this.outs.splice(0)) this.output(script, typed, { lines, kind: "pipe", net });
  }
  private say(lines: Lines): void {
    this.printed = lines;
    this.said.push(lines);
  }

  private list(commands: CompoundList["commands"]): void {
    for (const [i, { command, background }] of commands.entries()) {
      if (i) this.stay();
      // With a `&` behind it, it runs in a shell of its own.
      const part = background ? this.child() : this;
      part.walk(command);
      if (background) this.say(part.ended());
    }
  }
  /** The `cd` before didn't work, and the shell goes on where it was. */
  private stay(): void {
    if (this.failed) ({ place: this.place, missing: this.missing } = this.failed);
    this.failed = undefined;
  }
  /** From here on nobody can tell for certain which folder it is. `others`: where it can stand as well. */
  private strays(...others: Place[]): void {
    const isNear = others.every((place) => place.isNear);
    const strayed = (place: Place): Place => ({ ...place, isSure: false, isNear: isNear && place.isNear });
    this.place = strayed(this.place);
    if (this.failed) this.failed = { ...this.failed, place: strayed(this.failed.place) };
  }
  private isElsewhere(than: Place): boolean {
    return this.at !== than.stand?.at || (than.isSure && !this.place.isSure);
  }
  /** Reads what only runs where the `cd` before did work. */
  private after(read: () => void): void {
    const { failed } = this;
    this.failed = undefined;
    read();
    this.failed = failed ?? this.failed;
  }
  /** Reads what is only asked whether it works. */
  private asks(read: () => void): void {
    this.asked++;
    read();
    this.asked--;
  }
  /** `isAsked`: the condition of an `elif` or a `while`. */
  private branch(list: CompoundList | undefined, isAsked = false): void {
    this.maybe++;
    if (isAsked) this.asked++;
    if (list) this.list(list.commands);
    if (isAsked) this.asked--;
    this.maybe--;
  }
  /** Reads ways of which only one is taken. When they don't end in the same folder, nobody can tell afterwards which one it is. */
  private either(ways: (CompoundList | undefined)[][]): void {
    const start = this.place;
    const ends: Place[] = [];
    this.perhaps++;
    for (const way of ways) {
      this.place = start;
      for (const each of way) this.branch(each, each !== way.at(-1)), this.stay();
      if (!way.some((each) => each && this.ends(each))) ends.push(this.place);
    }
    this.perhaps--;
    this.place = ends.findLast((place) => place.stand?.at !== start.stand?.at) ?? start;
    if (ends.some((place) => this.isElsewhere(place) || !place.isSure)) this.strays(...ends);
  }
  private loop(...lists: CompoundList[]): void {
    const { often, place, perhaps } = this;
    this.rounds(lists);
    this.often = true;
    for (const list of lists) this.branch(list, list !== lists.at(-1));
    // What ends a round ends no more than that.
    Object.assign(this, { often, perhaps });
    if (this.isElsewhere(place)) this.strays(place);
  }
  private isTrial = false;
  /** A loop finds the folder and the variables as the round before has left them. So it is read for these alone, until nothing new comes. */
  private rounds(lists: CompoundList[]): void {
    for (let round = 0, isNew = !this.isTrial; isNew && round < MOST_ROUNDS; round++) {
      const trial = this.child({ ...nothing(), ran: [...this.report.ran] });
      Object.assign(trial, { isTrial: true, often: true, scripts: { ...this.scripts }, files: new Map(this.files), starters: new Set(this.starters), moved: [...this.moved], linked: [...this.linked] });
      for (const list of lists) trial.branch(list, list !== lists.at(-1)), trial.stay();
      isNew = trial.isElsewhere(this.place);
      if (isNew) this.strays(trial.place);
      for (const [name, value] of trial.variables) {
        const old = this.variables.has(name) ? this.variables.get(name) : this.later.get(name);
        if (value === old || (value && old && value.is.every((each) => old.is.includes(each)))) continue;
        isNew = true;
        if (this.variables.has(name)) this.variables.set(name, short(together(old, value)));
        else this.later.set(name, value);
      }
    }
  }
  /** Whether this ends the shell or the loop it stands in, whatever happens. */
  private ends(node: SyntaxNode, isCall = false): boolean {
    switch (node.type) {
      case "Command": {
        const name = node.name?.value ?? "";
        const bodies = this.functions.get(name);
        return (isCall ? /^(exit|exec)$/ : /^(exit|return|break|continue|exec)$/).test(name) || (bodies !== undefined && !isCall && bodies.every((body) => this.ends(body, true)));
      }
      case "CompoundList":
        return node.commands.some(({ command }) => this.ends(command, isCall));
      case "BraceGroup":
        return this.ends(node.body, isCall);
      case "Redirected":
        return this.ends(node.command, isCall);
      case "AndOr":
        return this.ends(node.commands[0]!, isCall);
      case "Pipeline":
        return node.commands.length === 1 && this.ends(node.commands[0]!, isCall);
      default:
        return false;
    }
  }
  /** Whether a command has worked for certain, or can't have. Undefined where nobody can tell. */
  private worked(node: Node): boolean | undefined {
    const name = node.type === "Command" ? node.name?.value : undefined;
    if (/^(cd|chdir|pushd)$/.test(name ?? "")) return this.failed ? false : this.place.isSure && look(this.at!)?.isDirectory() ? true : undefined;
    return /^(echo|printf|pwd|true|:|export)$/.test(name ?? "") ? true : name === "false" ? false : undefined;
  }

  private walk(node: Node, input = this.stdin): void {
    const { stdin } = this;
    this.stdin = input;
    this.step(node, input);
    this.stdin = stdin;
  }
  private step(node: Node, input: Input): void {
    switch (node.type) {
      case "CompoundList":
        return this.list(node.commands);
      case "AndOr":
        return this.chain(node);
      case "Pipeline": {
        // `! cd x` stands in this shell too.
        if (node.commands.length === 1) return isNot(node) ? this.asks(() => this.walk(node.commands[0]!, input)) : this.walk(node.commands[0]!, input);
        let from = input;
        for (const each of node.commands) {
          const [part, before] = [this.child(), this.report.ran.length];
          part.walk(each, from);
          from = { lines: part.ended(), kind: "pipe", net: from.net === true || printsNet(this.report.ran.slice(before)) };
        }
        return this.say(from.lines);
      }
      case "Command":
        return this.simple(node.name, node.args, node.prefix, node.redirects, input);
      case "Redirected": {
        const { input: from, intos, reads, sockets } = this.redirects(node.redirects, input);
        for (const into of intos) this.write(into, "redirect");
        if (reads.length || sockets.length) this.opened(reads, sockets);
        this.report.sockets.push(...socketsIn(intos));
        const [before, ran] = [this.said.length, this.report.ran.length];
        const outs = this.outs.splice(0);
        this.walk(node.command, from);
        this.outs = outs;
        this.pours(together(...this.said.slice(before)), from.net === true || printsNet(this.report.ran.slice(ran)));
        if (isAway(node.redirects)) this.said.length = before;
        return;
      }
      case "If": {
        this.asks(() => this.list(node.clause.commands));
        const [then, elses] = [[[node.then]], [...node.elif.map(({ clause, then }) => [clause, then]), [node.else]]];
        // `if [ -f x ]; then exit; fi`: whether anything follows is the question here too.
        if (isTest(node.clause.commands.at(-1)?.command) && [...then, ...elses].some((way) => way.some((each) => each && this.ends(each)))) this.perhaps++;
        if (!this.failed) return this.either([...then, ...elses]);
        const { place } = this;
        const [works, fails] = isNot(node.clause.commands.at(-1)?.command) ? [elses, then] : [then, elses];
        this.after(() => this.either(works));
        this.stay();
        this.either(fails);
        // `if ! cd x; then exit; fi`: what follows only runs where the `cd` did work.
        if (fails.every((way) => way.some((each) => each && this.ends(each)))) Object.assign(this, { place, missing: undefined });
        return;
      }
      case "For":
      case "Select": {
        const all = node.wordlist ? node.wordlist.flatMap((word) => this.args(word)).map(cutUp) : this.given;
        if (all.some((arg) => isOpened(arg) && !this.isTold(arg))) this.report.guessed ??= "";
        if (all.some((arg) => arg.net)) this.nets.add(node.name.value);
        this.set(node.name.value, all.every((arg) => arg.is) ? { is: all.flatMap((arg) => arg.is!), loose: all.some((arg) => arg.loose), ...guessed(...all.map((arg) => arg.guess)) } : undefined);
        return this.loop(node.body);
      }
      case "ArithmeticFor":
        for (const each of [node.initialize, node.test, node.update]) if (each) this.visit(each);
        return this.loop(node.body);
      case "While":
        // `read` takes it line by line. What another program gets of it is not said to be sent on.
        this.stdin = { ...input, kind: "none" };
        this.perhaps++;
        this.loop(node.clause, node.body);
        this.perhaps--;
        return;
      case "Case":
        for (const word of [node.word, ...node.items.flatMap(({ pattern }) => pattern)]) this.values(word);
        return this.either([...node.items.map(({ body }) => [body]), []]);
      case "Subshell": {
        const part = this.child();
        part.list(node.body.commands);
        return this.say(part.ended());
      }
      case "BraceGroup":
        return this.list(node.body.commands);
      case "Function":
        // One that is defined in a branch can also be the one before.
        this.functions.set(node.name.value, [...((this.maybe && this.functions.get(node.name.value)) || []).filter((body) => body !== node.body), node.body]);
        return;
      case "Coproc":
        return this.child().walk(node.body, NOTHING);
      case "TestCommand":
        return this.tests(node.expression);
      default:
        // (( ... )) does nothing by itself, but a command can stand in it.
        this.visit(node);
    }
  }
  /** `a && b || c`. */
  private chain(node: AndOr): void {
    const start = this.place;
    let works: boolean | undefined = true;
    let isOpen = false;
    /** Whether a test stands before it in the same row of `&&`, and whether what follows the line waits for one too. */
    let [isAsked, isLast] = [false, false];
    for (const [i, each] of node.commands.entries()) {
      // Behind `! cd x` it is the other way round.
      const isOr = i > 0 && (node.operators[i - 1] === "||") !== isNot(node.commands[i - 1]);
      const { place } = this;
      if (this.failed && isOr) {
        this.stay();
        this.walk(each);
        works = this.worked(each);
        // `cd x || exit`: what follows only runs where the `cd` did work.
        if (this.ends(each)) Object.assign(this, { place, missing: undefined });
        continue;
      }
      // Whether the `cd` before it has run is the question here.
      if (isOr && works === undefined && this.isElsewhere(start)) this.strays(start);
      const isMaybe = i > 0 && works === undefined;
      if (isMaybe) this.maybe++;
      const isTested = i > 0 && isTest(node.commands[i - 1]);
      isAsked = isTested || (isAsked && !isOr);
      const isPerhaps = isAsked || (isOr && works !== false);
      if (isPerhaps) this.perhaps++;
      const { failed } = this;
      this.failed = undefined;
      i < node.commands.length - 1 ? this.asks(() => this.walk(each)) : this.walk(each);
      const worked = this.worked(each);
      this.failed = failed ?? this.failed;
      if (isMaybe) this.maybe--;
      if (isPerhaps) this.perhaps--;
      isLast ||= isAsked && this.ends(each);
      if (isOr) isAsked = false;
      if (isOr && works) this.place = place;
      else if (isMaybe && this.isElsewhere(place)) isOpen = true;
      if (i === 0 || (!isMaybe && works !== isOr)) works = worked;
    }
    // `test -d x && cd x || exit`: it goes on only where all of it did work.
    if (isOpen && !(node.operators.at(-1) === "||" && this.ends(node.commands.at(-1)!))) this.strays(start);
    if (isLast) this.perhaps++;
  }

  /** What stands in `[[ ... ]]`. `-f x` looks for a file, and a command can stand in each word. */
  private tests(node: TestExpression): void {
    if (node.type === "TestLogical") return node.operands.forEach((each) => this.tests(each));
    if (node.type === "TestNot") return this.tests(node.operand);
    if (node.type === "TestGroup") return this.tests(node.expression);
    for (const word of node.type === "TestUnary" ? [node.operand] : [node.left, node.right]) {
      const value = this.values(word);
      if (/^-([vR]|eq|ne|l[te]|g[te])$/.test(node.operator) && value?.is.some((each) => IN_AN_INDEX.test(each))) this.doubt(word.text);
      if (FILE_TEST.test(node.operator) && !this.isTold({ is: value?.is, typed: word.text, ...(value?.loose ? { loose: true } : {}), ...guessed(value?.guess) })) this.report.guessed ??= "";
    }
  }
  /** Where Bash counts it also works out what a variable holds, and runs what stands in an index there. */
  private counts({ value, parts }: { value: string; parts?: readonly WordPart[] | undefined }): void {
    if (parts) this.joined(parts);
    for (const name of value.match(/[A-Za-z_]\w*/g) ?? []) if (this.variable(name)?.is.some((each) => IN_AN_INDEX.test(each))) this.doubt(value);
  }
  private visit(node: SyntaxNode): void {
    if (node.type === "Word") return void this.values(node);
    if (node.type === "ArithmeticWord") return this.counts(node);
    if (node.type === "ArithmeticCommandExpansion") return node.script && void this.output(node.script, node.text);
    forEachChild(node, (child) => this.visit(child));
    // `((i = 1))`, `((i++))`
    const to = node.type === "ArithmeticBinary" && /^([-+*/%&|^]|<<|>>)?=$/.test(node.operator) ? node.left : node.type === "ArithmeticUnary" && /^(\+\+|--)$/.test(node.operator) ? node.operand : undefined;
    if (to?.type === "ArithmeticWord" && /^\w+$/.test(to.value)) this.set(to.value, A_NAME);
  }

  // --- words ----------------------------------------------------------------------------------------------------------
  private set(name: string, value: Lines): void {
    this.arms(name, value);
    this.bound.delete(name);
    if (this.isAll) this.exported.add(name);
    this.variables.set(name, short(this.maybe && this.variables.has(name) ? together(this.variables.get(name), value) : value));
  }

  /** What Bash runs by itself out of a variable: before each line, for each line that it shows, or as soon as another one starts. */
  private arms(name: string, value: Lines): void {
    if (!/^(PS4|PROMPT_COMMAND|BASH_ENV|ENV)$/.test(name)) return;
    const isRun = (each: string): boolean => {
      if (name === "PS4") return /\$\(|`|@|\[(?!\d+\]|@\])/.test(each);
      // `ENV=production` is what half the world calls its server. It is a file for a shell only where there is one by that name.
      if (name === "ENV" && /^[\w.-]*$/.test(each)) return each !== "" && (this.files.has(this.path(each) ?? "") || look(this.path(each) ?? "")?.isFile() === true);
      return each !== "";
    };
    if (!value || value.is.some(isRun)) this.doubt(`${name}=${value?.is[0] ?? "..."}`);
  }

  /** The one value that a variable has while the words of a command are read, out of several. */
  private bound = new Map<string, Lines>();
  /**
   * The words of a command, once for each value of a variable in them that has several: in all of them it is the same one.
   * Past MOST_VALUES the variable with the most is one that nobody can tell.
   */
  private readings(words: readonly SyntaxNode[], read: () => Arg[]): Arg[][] {
    const all = [...new Set(words.flatMap(variablesIn))].flatMap((name) => {
      const value = this.variable(name.replace("[@]", ""));
      if (name.endsWith("[@]")) return value?.ways && value.ways.length > 1 ? [{ name: name.slice(0, -3), values: value.ways.map((way): Lines => ({ ...value, is: way.flatMap((arg) => arg.is ?? []), ways: [way] })) }] : [];
      return value && value.is.length > 1 ? [{ name, values: [...new Set(value.is)].map((each): Lines => ({ ...value, is: [each] })) }] : [];
    });
    if (!all.length) return [read()];
    fewer(all.map(({ values }) => values), () => undefined);
    const { bound, often, again } = this;
    this.often = true;
    const found = product(all.map(({ name, values }) => values.map((value) => [name, value] as const))).map((each, i) => {
      this.bound = new Map([...bound, ...each]);
      this.again = again || i > 0;
      return read();
    });
    Object.assign(this, { bound, often, again });
    return found;
  }
  private variable(name: string): Lines {
    if (this.bound.has(name)) return this.bound.get(name);
    if (this.variables.has(name)) return this.variables.get(name);
    if (this.later.has(name)) return together(plain(process.env[name] ?? ""), this.later.get(name));
    if (/^[@*]$/.test(name)) return spaced(this.given);
    if (/^[1-9]\d*$/.test(name)) {
      const arg = this.given[Number(name) - 1];
      return arg ? linesOf(arg) : this.depth ? undefined : plain("");
    }
    if (name === "_") return this.last;
    if (NUMBERS.test(name)) return A_NAME;
    if (name === "PWD") return nameOf(this.place);
    // Before the first `cd` it is the one from which RobinCLI was started.
    if (name === "OLDPWD") return this.place.before === NOWHERE && process.env.OLDPWD ? plain(slashed(process.env.OLDPWD)) : nameOf(this.place.before);
    if (/^(HOME|USERPROFILE)$/.test(name)) return plain(homedir());
    if (/^(TMPDIR|TEMP|TMP)$/.test(name)) return plain(tmpdir());
    if (name === "IFS") return plain(" \t\n");
    if (this.isStrange) return undefined;
    // The shell gets our own variables. One that nobody has set is empty.
    // Windows takes `path` for `PATH`, and Bash doesn't.
    return plain((windows && /[a-z]/.test(name) && !Object.keys(process.env).includes(name) ? undefined : process.env[name]) ?? "");
  }

  /** Every value of a part of a word, or undefined. */
  private part(part: WordPart): Lines {
    const is = (...values: string[]) => ({ is: values, loose: false });
    switch (part.type) {
      case "Literal":
      case "SingleQuoted":
      case "AnsiCQuoted":
        return is(part.value);
      case "Glob":
        // `http://[::1]/`: a file by such a name can't be.
        if (/^\[[\da-f]*:[\da-f]*:[\da-f:]*\]$/i.test(part.text)) return is(part.text);
        // A class with one literal has a known value. Losing the dot would exclude hidden files from the count.
        if (/^\[[\w.-]\]$/.test(part.text)) return is(part.text[1]!);
        this.joined(part.parts ?? []);
        return { is: [part.kind === "star" ? "*" : "?"], loose: false, guess: "found" };
      case "ExtendedGlob":
        this.joined(part.parts ?? []);
        return { is: ["*"], loose: false, guess: "found" };
      case "BraceExpansion":
        this.joined(part.parts ?? []);
        return braces(part.text);
      case "DoubleQuoted":
      case "LocaleString":
        return this.joined(part.parts);
      case "SimpleExpansion":
        return this.variable(part.text.slice(1));
      case "ParameterExpansion": {
        const { parameter, operation, prefix, index } = part;
        // It runs what the value says, as a prompt does.
        if (operation?.type === "Transform" && operation.operand.value === "P") this.doubt(part.text);
        if (index) this.counts(index);
        if (operation && (prefix || index || /^(CaseModification|Transform)$/.test(operation.type) || (operation.type === "Default" && /\?/.test(operation.operator)))) for (const word of wordsIn(operation)) this.values(word);
        if (operation?.type === "Slice") for (const word of wordsIn(operation)) this.counts(word);
        if (prefix === "#") return A_NAME;
        if (prefix || (index && !/^[@*\d]$/.test(index.value))) return undefined;
        const [words, ...others] = (index && this.variable(parameter)?.ways) ?? [];
        const value = !words || others.length ? this.variable(parameter) : /\d/.test(index!.value) ? linesOf(words[Number(index!.value)] ?? known("")) : spaced(words);
        if (!operation) return value;
        const empty = !value || value.is.every((each) => !each);
        if (operation.type === "Default") {
          if (/\?/.test(operation.operator)) return value;
          const other = this.values(operation.operand);
          if (/\+/.test(operation.operator)) return other;
          const found = empty ? (value ? other : undefined) : value;
          // `${x:=a}` sets it as well.
          if (/=/.test(operation.operator)) this.set(parameter, found);
          return found;
        }
        if (operation.type === "CaseModification") return value && { ...value, guess: "any" };
        const left = operation.type === "Remove" ? without(value, operation.operator, this.values(operation.operand)) : undefined;
        if (left) return left;
        if (operation.type === "Slice" || operation.type === "Remove" || operation.type === "Replace") {
          // What is left of a path stays below its folder, and a name without a slash stays one.
          const cut = operation.type === "Remove" ? operation : undefined;
          const typed = cut?.operand?.text ?? "";
          const by = cut && this.values(cut.operand);
          const told = (word: Word | undefined) => (word && !/[$`"'\\~]/.test(word.text) ? word.text : word ? one({ ...(this.values(word) ?? { is: undefined }), typed: "" }) : undefined);
          const swap = operation.type === "Replace" ? ([operation.operator, told(operation.pattern), operation.replacement ? told(operation.replacement) : ""] as const) : undefined;
          const slice = operation.type === "Slice" ? ([told(operation.offset), operation.length && (told(operation.length) ?? "?")] as const) : undefined;
          const exact = (each: string) => (cut ? cutBy(each, cut.operator, typed, by) : swap ? swapped(each, ...swap) : slice ? sliced(each, ...slice) : []);
          if (swap?.[2]?.includes("/")) return value && value.is.flatMap(exact).length ? { is: value.is.flatMap(exact), loose: true, guess: "any" } : undefined;
          // `${x%/*}` is the folder above, and that is certain.
          if (cut?.operator === "%" && typed === "/*" && value && !value.loose && !value.guess) return { ...value, is: value.is.flatMap(exact) };
          return value && { is: value.is.flatMap((each) => [cut?.operator.startsWith("#") ? basename(each) || "*" : /[\\/]/.test(each) ? `${dirname(each)}/*` : each ? "*" : "", ...exact(each)]), loose: true, guess: "any" };
        }
        return undefined;
      }
      case "CommandExpansion":
        return part.script ? this.output(part.script, part.text) : undefined;
      case "ArithmeticExpansion":
        if (part.expression) this.visit(part.expression);
        return A_NAME;
      case "ProcessSubstitution": {
        const path = `/dev/fd/${63 - (this.doors++ % 60)}`;
        if (part.script && part.operator === ">") this.outs.push({ script: part.script, typed: part.text });
        const lines = part.script && part.operator === "<" ? this.output(part.script, part.text) : undefined;
        if (lines && !lines.loose && lines.guess !== "any") this.files.set(this.path(path) ?? path, lines.is.join("\n"));
        else this.files.delete(this.path(path) ?? path);
        return is(path);
      }
      default:
        return undefined;
    }
  }
  /** How many `<( )` were read here. Each is a file with a number of its own. */
  private doors = 0;
  private joined(parts: readonly WordPart[]): Lines {
    let all: Lines = plain("");
    // Every part is read, because a command can stand in it.
    for (const part of parts) {
      const next = this.part(part);
      // `/tmp/a_$n.txt` is some file in /tmp, whatever n is.
      if (!next && all?.is.every((each) => /[^\\/][\\/]/.test(each) && !/\w:\/\//.test(each))) all = { is: all.is.map((each) => `${each}*`), loose: true, guess: "any" };
      else all = all && next && all.is.length * next.is.length <= MOST_VALUES ? { is: all.is.flatMap((a) => next.is.map((b) => a + b)), loose: all.loose || next.loose, ...guessed(all.guess, next.guess) } : undefined;
    }
    return all;
  }
  /** What `$(...)` prints. */
  private output(script: ParsedScript, typed: string, input = this.stdin): Lines {
    this.checked(script, typed);
    const child = this.child();
    child.stdin = input;
    // Bash takes `set -e` back in there.
    child.strict = false;
    child.depth++;
    if (child.depth > MAX_DEPTH) return void this.doubt(typed);
    child.given = this.given;
    child.list(script.commands);
    const all = child.ended();
    return all === SILENCE ? plain("") : all;
  }

  private values(word: Word): Lines {
    const all = word.parts ? this.joined(word.parts) : plain(word.value);
    const [, sign] = /^~([+-]?)(?=[\\/]|$)/.exec(word.text) ?? [];
    if (!all || sign === undefined) return all;
    // `~+` is where the shell stands, and `~-` where it stood before.
    const from = sign ? nameOf(sign === "+" ? this.place : this.place.before) : this.variable("HOME");
    return from && { ...all, is: from.is.flatMap((folder) => all.is.map((each) => each.replace(/^~[+-]?/, () => folder))), ...guessed(all.guess, from.guess) };
  }
  /** A word as the arguments it becomes. What a variable holds is split where it isn't quoted. */
  private args(word: Word): Arg[] {
    const [[isFed, isHeld], before] = [this.sources(word.parts ?? []), this.report.ran.length];
    const all = this.plainArgs(word);
    const isNet = isHeld || printsNet(this.report.ran.slice(before));
    return all.map((arg) => ({ ...arg, ...(isFed || !arg.is ? { fed: true } : {}), ...(isNet ? { net: true } : {}) }));
  }
  /** Whether a part of a word is what another command printed, and whether a variable in it holds something from the internet. */
  private sources(parts: readonly WordPart[]): [boolean, boolean] {
    let [isFed, isNet] = [false, false];
    for (const part of parts) {
      if (part.type === "DoubleQuoted" || part.type === "LocaleString") {
        const [fed, net] = this.sources(part.parts);
        [isFed, isNet] = [isFed || fed, isNet || net];
      } else if ((part.type === "CommandExpansion" || part.type === "ProcessSubstitution") && part.script) {
        const names = part.script.commands.flatMap(({ command }) => heads(command));
        // What only names a path or a number is no content.
        isFed ||= !names.every((name) => /^(pwd|date|mktemp|dirname|basename|realpath|git|id|whoami|hostname|uname|nproc|seq|which|command|echo|printf|wc)$/.test(name));
      } else if (part.type === "SimpleExpansion" || part.type === "ParameterExpansion") {
        const name = part.type === "SimpleExpansion" ? part.text.slice(1) : part.parameter;
        isNet ||= this.nets.has(name) || (/^([1-9]|[@*])$/.test(name) && this.given.some((arg) => arg.net));
      }
    }
    return [isFed, isNet];
  }
  private nets = new Set<string>();
  private path_: string | undefined;
  /** The words that `"$@"` and `"${a[@]}"` stand for, each by itself. Undefined for any other word, and where nobody can tell them. */
  private several(word: Word): Arg[] | undefined {
    const [part, ...others] = word.parts?.length === 1 && word.parts[0]!.type === "DoubleQuoted" ? word.parts[0]!.parts : (word.parts ?? []);
    const isQuoted = part !== word.parts?.[0];
    if (!part || others.length || (part.type !== "SimpleExpansion" && part.type !== "ParameterExpansion")) return undefined;
    const { parameter, index, prefix, operation } = part.type === "SimpleExpansion" ? { parameter: part.text.slice(1), index: undefined, prefix: undefined, operation: undefined } : part;
    const sign = index ? index.value : parameter;
    if (prefix || !(sign === "@" || (sign === "*" && !isQuoted))) return undefined;
    const ways = index ? this.variable(parameter)?.ways : [this.given];
    let all = ways?.length === 1 ? ways[0]! : undefined;
    // `${a[@]%x}` cuts each of them by itself.
    if (all && part.type === "ParameterExpansion" && operation && /^(Remove|Replace|CaseModification)$/.test(operation.type)) {
      const { bound } = this;
      all = all.map((arg) => {
        this.bound = new Map([...bound, ["", linesOf(arg)]]);
        return { ...arg, is: undefined, ...this.part({ ...part, parameter: "", index: undefined }) };
      });
      this.bound = bound;
    } else if (operation) {
      const [from, count] = operation.type === "Slice" ? [operation.offset.value, operation.length?.value] : [];
      if (!all || !/^\d+$/.test(from ?? "") || !/^\d*$/.test(count ?? "")) return undefined;
      const start = Math.max(Number(from) - (index ? 0 : 1), 0);
      all = all.slice(start, count ? start + Number(count) : undefined);
    }
    return isQuoted ? all : all?.flatMap((arg): Arg[] => (one(arg) === undefined ? [{ ...arg, open: true }] : this.cuts(one(arg)!).map((each) => ({ ...arg, is: [each] }))));
  }
  /** Where Bash cuts a value: at each space, and at what this line has put into IFS. */
  private cuts(value: string): string[] {
    const own = this.variables.has("IFS") ? (this.variables.get("IFS")?.is.join("").replace(/\s/g, "") ?? "") : "";
    return (own ? [...value].map((sign) => (own.includes(sign) ? " " : sign)).join("") : value).split(/\s+/).filter(Boolean);
  }
  private plainArgs(word: Word): Arg[] {
    const all = this.several(word);
    if (all) return all;
    const found = this.values(word);
    const isOpen = word.parts?.some((part) => part.type === "SimpleExpansion" || part.type === "ParameterExpansion" || part.type === "CommandExpansion");
    if (!found) return [{ is: undefined, typed: word.text }];
    const arg = (is: string[]): Arg => ({ is, typed: word.text, ...(found.loose ? { loose: true } : {}), ...guessed(found.guess) });
    // `{a,b}` is a word for each.
    if (word.parts?.some((part) => part.type === "BraceExpansion")) return found.is.map((each) => arg([each]));
    if (!isOpen) return [arg(found.is)];
    if (found.is.length === 1) return this.cuts(found.is[0]!).map((each) => arg([each]));
    return found.is.some((each) => /\S/.test(each)) ? [{ ...arg(found.is), open: true }] : [];
  }

  // --- a command -------------------------------------------------------------------------------------------------------
  private redirects(all: readonly Redirection[], input: Input): { input: Input; intos: Arg[]; reads: string[]; sockets: string[]; text: string | undefined } {
    const found = { input, intos: [] as Arg[], reads: [] as string[], sockets: [] as string[], text: undefined as string | undefined };
    for (const each of all) {
      const before = this.report.ran.length;
      const isNet = (word: { parts?: readonly WordPart[] | undefined } | undefined) => (this.sources(word?.parts ?? [])[1] || printsNet(this.report.ran.slice(before)) ? { net: true } : {});
      if (each.type === "HereDoc") {
        const lines = each.body.parts ? this.joined(each.body.parts) : plain(each.body.text);
        // What stands in it is known even where a variable in it is not.
        found.text = lines?.is[0] ?? each.body.text;
        found.input = { lines, kind: "text", typed: each.body.text, ...isNet(each.body) };
        continue;
      }
      const target = each.target && this.values(each.target);
      const arg: Arg = { is: target?.is, typed: each.target?.text ?? "", ...(target?.loose ? { loose: true } : {}), ...guessed(target?.guess) };
      if (each.type === "HereString") {
        found.text = target?.is[0];
        found.input = { lines: target, kind: "text", ...isNet(each.target) };
      } else if (each.operator === "<") {
        found.input = { lines: undefined, kind: "file", net: target?.is.some((word) => isFetched(this.path(word))) === true };
        if (target) found.reads.push(...target.is);
        // To read from there it has to go there.
        found.sockets.push(...socketsIn([arg]));
        if (!this.isTold(arg)) this.report.guessed ??= "";
        // `done < <(find ...)`
        const from = each.target?.parts?.[0];
        if (from?.type === "ProcessSubstitution" && from.script) found.input = { lines: this.output(from.script, from.text), kind: "pipe", ...isNet(undefined) };
      } else if (each.operator !== "<&" && !(each.operator === ">&" && /^(\d+|-)$/.test(each.target?.value ?? ""))) found.intos.push(each.operator.endsWith(">>") ? { ...arg, adds: true } : arg);
    }
    return found;
  }

  private simple(name: Word | undefined, given: readonly (Word | { type: "Assignment"; name: string; value: unknown; text: string })[], prefix: readonly { type: string }[], redirects: readonly Redirection[], from: Input): void {
    this.printed = undefined;
    const { input, intos, reads, sockets, text } = this.redirects(redirects, from);
    const wrote = this.report.writes.length;
    const set = (prefix as readonly { type: string; name: string; text: string }[]).flatMap((each) => (each.type === "Assignment" ? [`${each.name}=${this.assign(each as never, !name)?.is.join(" ") ?? each.text}`] : []));
    const alone = prefix.flatMap((each): [string, Lines][] => (each.type === "Assignment" ? [[(each as { name?: string }).name!, this.assign(each as never, false)]] : []));
    if (name) for (const [key, value] of alone) this.arms(key, value);
    const read = (): Arg[] => [
      ...(name ? this.args(name) : []),
      ...given.flatMap((each) => {
        if (each.type === "Word") return this.args(each as Word);
        const value = this.assign(each as never, true)?.is;
        return [{ is: value?.map((one) => `${each.name}=${one}`), typed: each.text }];
      }),
    ];
    const ways = this.isOwn(name?.value) ? [read()] : this.readings([...(name ? [name] : []), ...given] as SyntaxNode[], read);
    const isOnce = /^(echo|printf)$/.test(name?.value ?? "") || (name?.value === "cat" && input.kind === "text");
    for (const into of intos) this.write(isOnce ? { ...into, once: true } : into, "redirect");
    if (!name) return reads.length || sockets.length ? this.opened(reads, sockets) : void (this.last = plain(""));
    this.end = { wrote: intos.length > 0, reads, sockets: [...sockets, ...socketsIn(intos)], set, alone };
    const before = this.report.ran.length;
    this.each(ways, (way) => this.run(way, input, text));
    const args = ways.flatMap((way) => way.slice(1));
    const last = together(...ways.map((way) => way.at(-1)).map((arg) => arg?.is && { is: arg.is, loose: Boolean(arg.loose), ...guessed(arg.guess) }));
    this.last = last;
    this.pours(this.printed, input.net === true || printsNet(this.report.ran.slice(before)));
    if (isAway(redirects) || (QUIET.test(name.value) && !args.some((arg) => /^-(\w*[vp]\w*|-verbose|-print)?$/.test(one(arg) ?? "")))) this.printed = SILENCE;
    this.said.push(this.printed);
    if (set.some((each) => each.startsWith("GIT_"))) for (const ran of this.report.ran.slice(before)) delete ran.exact;
    // What was put into a file here can be run from there.
    const isEscaped = name.value === "printf" || (name.value === "echo" && args.some((arg) => /^-n?e/.test(one(arg) ?? "")));
    const typed = /^(cat|echo|printf|tee)$/.test(name.value) ? (text ?? (name.value === "cat" || name.value === "tee" ? undefined : ways.map((way) => way.slice(1).map((arg) => arg.is?.[0] ?? arg.typed).filter((arg) => !/^-[neE]+$/.test(arg)).join(" ")).join("\n"))) : undefined;
    const put = isEscaped ? typed?.replaceAll("\\n", "\n").replaceAll("\\t", "\t") : typed;
    const targets = (name.value === "tee" ? [...intos, ...args] : intos).filter((arg) => !/^\/dev\/(?!shm\/)/.test(one(arg) ?? ""));
    for (const into of targets) for (const path of into.is ?? []) if (put !== undefined) this.files.set(this.path(path) ?? path, put);
    const filled = targets.flatMap((into) => into.is?.map((word) => this.path(word) ?? word) ?? []);
    if (filled.length) (this.report.put ??= []).push({ by: this.report.ran.slice(before), paths: filled });
    // `curl x > a.sh`, `curl x | tee a.sh`, `cp a.sh b.sh`
    if (input.net || args.some((arg) => arg.net) || makesNet(this.report.ran.slice(before))) for (const path of [...filled, ...this.report.writes.slice(wrote).map((each) => each.path)]) keep(path, cameFrom(this.report.ran));
  }
  /** Whether nobody can tell the name of the command that is noted next. */
  private isUnnamed = false;
  /** `alone`: the variables that are set for this command and no other. */
  private end: { wrote: boolean; reads: string[]; sockets: string[]; set: string[]; alone?: [string, Lines][] } = { wrote: false, reads: [], sockets: [], set: [] };
  /** `$(<file)` and `done < file` read a file without a program. */
  private opened(reads: string[], sockets: string[]): void {
    this.end = { wrote: false, reads, sockets, set: [] };
    this.note("cat", [], { lines: undefined, kind: "file" });
    this.end = { wrote: false, reads: [], sockets: [], set: [] };
    this.say(undefined);
  }

  private assign(each: { name: string; value: Word | { type: "ArrayValue"; elements: readonly Word[] }; append?: boolean; index?: Word }, stays: boolean): Lines {
    const before = this.report.ran.length;
    if (each.index) this.counts(each.index);
    const words = each.value.type === "ArrayValue" ? each.value.elements.flatMap((word) => this.args(word)) : undefined;
    const found: Lines[] = words ? words.map(linesOf) : [this.values(each.value as Word)];
    const is = found.every(Boolean) ? found.flatMap((lines) => lines!.is) : undefined;
    const unsure = guessed(...found.map((lines) => lines?.guess));
    if ((each.value.type === "Word" && this.sources(each.value.parts ?? [])[1]) || words?.some((word) => word.net) || printsNet(this.report.ran.slice(before))) this.nets.add(each.name);
    const old: Lines = (each.append || each.index) && (this.variables.has(each.name) || !words) ? this.variables.get(each.name) : { is: [], loose: false, ways: [[]] };
    const loose = found.some((lines) => lines?.loose);
    const ways = words && !each.index ? old?.ways?.map((way) => [...way, ...words]) : undefined;
    if (stays) this.set(each.name, is && old && { is: each.append && each.value.type === "Word" ? old.is.flatMap((a) => is.map((b) => a + b)) : [...old.is, ...is], loose, ...guessed(old.guess, unsure.guess), ...(ways ? { ways } : {}) });
    return is && { is, loose, ...unsure };
  }

  /** The ways a command can be read when a word of it has several values, out of a list or of what another one prints. */
  private ways(argv: Arg[]): Arg[][] {
    const all = argv.map((arg) => (arg.is && arg.is.length > 1 ? [...new Set(arg.is)].map((value) => cutUp({ ...arg, is: [value] })).map((each) => each.is!.map((word): Arg => ({ ...each, is: [word] }))) : [[arg]]));
    fewer(all, (at) => [{ ...argv[at]!, is: undefined }]);
    return product(all).map((way) => way.flat());
  }
  /** Whether a command changes this shell itself. A function too gets its words with every value. */
  private isOwn(name: string | undefined): boolean {
    return name !== undefined && (BUILTIN.test(name) || /^(read|mapfile|readarray|alias|trap)$/.test(name) || this.functions.has(name));
  }
  /** Runs a command once for each way its words can be read. */
  private run(argv: Arg[], input: Input, text?: string, from?: Ran): void {
    const [head, ...args] = argv;
    if (!head) return;
    if (this.isOwn(one(argv.find((arg) => !/^(command|builtin)$/.test(one(arg) ?? ""))))) return this.start(argv.map(cutUp), input, text, from);
    const isHead = (head.is?.length ?? 0) > 1;
    // The words of an array that nobody can tell one by one.
    if (isHead && head.is!.some((each) => HARM.has(each))) this.doubt(argv.map((arg) => arg.typed).join(" "));
    const ways = this.ways(isHead ? [head] : argv).map((way) => (isHead ? [...way, ...args] : way));
    if (ways.length === 1 && ways[0]!.every((arg, i) => arg === argv[i])) this.start(argv, input, text, from);
    else this.each(ways, (way) => this.run(way, input, text, from));
  }
  /** One of these runs, or one after the other, and what they print is taken together. */
  private each(ways: Arg[][], run: (way: Arg[]) => void): void {
    if (ways.length === 1) return run(ways[0]!);
    const { often, again, place } = this;
    this.often = true;
    this.maybe++;
    const said = ways.map((way, i) => {
      this.again = again || i > 0;
      run(way);
      return this.printed;
    });
    this.maybe--;
    Object.assign(this, { often, again });
    if (this.isElsewhere(place)) this.strays(place);
    this.printed = together(...said);
  }
  /** Goes through what only starts another command until the program itself is there. */
  private start(argv: Arg[], input: Input, text?: string, from?: Ran): void {
    let [head, ...args] = argv;
    if (!head) return;
    // Started by its path: a file that came from the internet a moment ago is a script from there.
    const own = head.is?.length === 1 && /[\\/]/.test(head.is[0]!) ? this.path(head.is[0]!) : undefined;
    this.path_ = own;
    if (head.net || isFetched(own)) this.report.remote = true;
    if (!head.is) {
      // `$TOOL file` is anybody's guess. It matters when something here can delete.
      const self = this.note(head.typed, args, input, from);
      self.isUnnamed = true;
      // `$(git --exec-path)/git-push`: the folder can be any, and the name stands there.
      const [, name] = /[\\/]([\w.-]+)["']?$/.exec(head.typed) ?? [];
      if (name) this.isAlso(self, /^git-[a-z]/.test(name) ? ["git", name.slice(4), ...self.args] : [name, ...self.args]);
      if (HARMFUL.test(this.line) || args.some((arg) => arg.is?.some((each) => HARM.has(each)))) this.doubt([head, ...args].map((arg) => arg.typed).join(" "));
      return;
    }
    const name = basename(head.is[0]!.replaceAll("\\", "/")).toLowerCase().replace(/\.(exe|cmd|bat|com)$/, "");
    // `/bin/r?` runs what lies there. `$(which rm)` and `x-$(date)` are told by nobody, but only a rule asks about that.
    const isFound = head.guess === "found" && /[*?]/.test(name);
    if (isFound) this.doubt(argv.map((arg) => arg.typed).join(" "));
    if (isFound || isBlank(head) || head.is[0] === A_PROGRAM!.is[0]) this.isUnnamed = true;
    args = args.map((arg) => (arg.is?.length === 1 && dashed(name, arg.is[0]!) !== arg.is[0] ? known(dashed(name, arg.is[0]!)) : arg));
    const bodies = this.functions.get(head.is[0]!);
    if (bodies && this.depth < MAX_DEPTH) {
      this.starters.add(this.note(name, args, input, from));
      const { given: old, place, end } = this;
      const before = (end.alone ?? []).map(([key]) => [key, this.variables.has(key), this.variables.get(key)] as const);
      this.given = args;
      this.depth++;
      for (const body of bodies) {
        this.place = place;
        for (const [key, value] of end.alone ?? []) this.variables.set(key, value);
        this.walk(body as Node, input);
      }
      if (bodies.length > 1 && this.isElsewhere(place)) this.strays(place);
      for (const [key, isThere, value] of before) isThere ? this.variables.set(key, value) : this.variables.delete(key);
      this.depth--;
      this.given = old;
      // It has said all of it already.
      this.printed = SILENCE;
      return;
    }
    const starter = STARTERS[name];
    const isRunner = RUNNERS[name] && RUNNERS[name].test(one(args[0]) ?? "");
    if (starter || isRunner) {
      const self = this.note(name, args, input, from);
      this.starters.add(self);
      // `command -v node` only looks.
      if (name === "command" && /^-[vV]/.test(one(args[0]) ?? "")) return void (this.printed = A_PROGRAM);
      const read = (all: readonly Arg[]) => optionsOf(all, [starter?.v ?? "", starter?.V ?? ""], true);
      const { flags, rest: words } = read(isRunner ? args.slice(1) : args);
      // `flock FILE -c TEXT`: options can stand behind the first word too.
      const later = read(words.slice(starter?.skip ?? 0));
      if (starter?.skip) flags.push(...later.flags);
      const rest = starter?.skip ? later.rest : words;
      const [texts, folders] = [starter?.text?.split(" ") ?? [], starter?.cd?.split(" ") ?? []];
      // `command cd x` moves this shell.
      const part = /^(command|builtin)$/.test(name) ? this : this.child();
      for (const { name: flag, value } of flags) {
        if (value && texts.includes(flag)) return part.line2(value, rest);
        if (value && folders.includes(flag)) part.go(value);
      }
      const alone = [...(this.end.alone ?? [])];
      for (let key; (key = /^(\w+)=/.exec(rest[0]?.is?.[0] ?? "")?.[1]) !== undefined; ) {
        const arg = rest.shift()!;
        if (key.startsWith("GIT_")) part.often = true;
        alone.push([key, linesOf({ ...arg, is: arg.is!.map((each) => each.slice(key!.length + 1)) })]);
        this.arms(key, alone.at(-1)![1]);
      }
      part.end = { ...this.end, alone };
      // What it starts is a program and no function of this shell.
      const { functions } = part;
      part.functions = new Map();
      part.run(rest, input, text, self);
      part.functions = functions;
      this.printed = part.printed;
      return;
    }
    if (name === "xargs" || name === "parallel") return this.xargs(name, args, input, from);
    const self = this.note(name, args, input, from);
    const { wiped } = this.report;
    const before = wiped.length;
    this.program(name, args, input, text, self, head.is[0]!);
    for (const each of wiped.slice(before)) each.by ??= self;
  }

  private note(name: string, args: readonly Arg[], input: Input, from?: Ran): Ran {
    const words = args.map((arg) => arg.is?.[0] ?? arg.typed);
    const isKey = args.map((_, i) => isKeyOf(name, one(args[i - 1]) ?? ""));
    const ran: Ran = {
      name,
      args: words,
      typed: [name, ...words].join(" "),
      paths: args.flatMap((arg) => (arg.is ?? []).filter((word) => !word.startsWith("-") && word.length < 500).flatMap((word) => this.path(word) ?? [])),
      touches: args.flatMap((arg, i) => (isKey[i] ? [] : (arg.is ?? []).filter((word) => word.length < 500).flatMap((word) => pathsIn(word).flatMap((part) => this.path(part) ?? [])))),
      many: args.flatMap((arg) => (arg.loose ? (arg.is ?? []).filter((word) => word.length < 500).flatMap((word) => pathsIn(word).flatMap((part) => this.path(part) ?? [])) : [])),
      deep: args.flatMap((arg) => (arg.loose ? (arg.is ?? []).filter((word) => /[\\/]\*$|^\*$/.test(word)).flatMap((word) => this.path(word.replace(/\*$/, "") || ".") ?? []) : [])),
      // What came from the internet tells nobody there anything new.
      fed: args.flatMap((arg) => (arg.fed && !arg.net ? [arg.typed] : [])),
      sockets: this.end.sockets,
      wrote: this.end.wrote,
      reads: this.end.reads.flatMap((word) => this.path(word) ?? []),
      set: this.end.set,
      stdin: input.kind,
      ...((from ?? this.by) ? { from: (from ?? this.by)! } : {}),
      ...(this.isUnnamed ? { isUnnamed: true as const } : {}),
      ...(this.again ? { again: true as const } : {}),
      ...(args.some(isBlank) ? { isVague: true as const } : {}),
      ...(this.path_ ? { program: this.path_ } : {}),
      ...(this.at !== undefined && this.place.isSure ? { at: this.at } : {}),
      ...(!this.often && args.every(isCertain) && ![...this.variables.keys()].some((key) => key.startsWith("GIT_")) ? { exact: true as const } : {}),
      ...(this.isTheirs ? { isTheirs: true as const } : {}),
      ...(this.inside === undefined ? {} : { isInside: true as const }),
    };
    // Of a word that nobody can tell to its beginning, the end can still name something.
    if (!/^(echo|printf)$/.test(name)) for (const arg of args) if (!arg.is) this.report.quoted.push(...homeWords(arg.typed));
    // awk and a database open files too, by a name in the middle of a word.
    if (!isText(name)) for (const [i, word] of words.entries()) if (/["'`]/.test(word) && !isSaid(words[i - 1])) this.report.quoted.push(...homeWords(word), ...pathsInQuotes(word));
    if (!SILENT.test(name)) this.report.quoted.push(...[...words, ...this.end.reads].flatMap(homeOf));
    // sed reads the file behind an `r`/`R` in its script.
    if (name === "sed") for (const file of readSed(words).reads) if (file) ran.reads.push(...[this.path(file)].flatMap((path) => path ?? []));
    this.path_ = undefined;
    this.isUnnamed = false;
    this.report.ran.push(ran);
    this.looksFor(ran, args);
    return ran;
  }
  /** Which files a program opens: whether anybody can tell, and where it gets all of a folder. */
  private looksFor(ran: Ran, args: readonly Arg[]): void {
    let top = ran;
    while (top.from) top = top.from;
    const { typed } = top;
    const isText = TEXT.test(ran.name);
    const isTest = /^(test|\[)$/.test(ran.name) && !ran.args.some((word) => FILE_TEST.test(word));
    if (args.some((arg) => (isText || isTest ? isOpened(arg) : true) && !this.isTold(arg))) this.report.guessed ??= typed;
    if (isText) return;
    const listed = args.flatMap((arg) => (arg.loose ? (arg.is ?? []).flatMap((word) => this.path(word.replace(/[^\\/]*[*?].*$/s, "") || ".") ?? []) : []));
    const isFollowing = ran.args.some((word) => FOLLOWS[ran.name]?.test(word));
    const all = isFollowing ? (ran.paths.length ? ran.paths : this.at === undefined ? [] : [this.at]) : [];
    for (const path of new Set([...listed, ...all])) this.report.listed.push({ path, typed });
  }
  /** Whether anybody can tell which file a word names, or at least that it is one in the project. */
  private isTold(arg: Arg): boolean {
    if (!arg.is || arg.guess === "any") return false;
    const { stand, isSure, isNear } = this.place;
    if (!isSure && arg.is.some((word) => !word.startsWith("-") && bashPath(word, undefined) === undefined && (!isNear || !stand || /(^|[\\/])\.\.([\\/]|$)/.test(word)))) return false;
    return (!arg.loose && arg.guess !== "name") || arg.is.every((word) => word.startsWith("-") || [this.path(word)].some((path) => path !== undefined && (within(this.root, path) || within(tmpdir(), path))));
  }

  /** A value that is a command line itself. `isHere`: it knows all that this shell knows. */
  private line2(value: Arg, given: Arg[] = [], isHere = false): void {
    if (value.net) this.report.remote = true;
    if (!value.is) return this.doubt(value.typed);
    const before = this.losses();
    for (const line of value.is) this.printed = this.inner(line, given, isHere ? this.child() : this.fresh());
    if (isBlank(value) && this.losses() > before) this.doubt(value.typed);
  }
  /** How much of what was read so far goes, or is written. */
  private readonly losses = (): number => this.report.wiped.length + this.report.moved.length + this.report.writes.length;

  private xargs(name: string, args: Arg[], input: Input, from?: Ran): void {
    const self = this.note(name, args, input, from);
    if (name === "parallel") return this.parallel(args, input, self);
    const { flags, rest } = optionsOf(args, VALUED.xargs!, true);
    const sign = one(flags.find((flag) => /^(I|replace)$/.test(flag.name))?.value) ?? (flags.some((flag) => /^(i|replace)$/.test(flag.name)) ? "{}" : undefined);
    const isFed = input.kind === "pipe" && !input.net ? { fed: true } : {};
    const has = (pattern: RegExp) => flags.some((flag) => pattern.test(flag.name));
    // Without more it cuts its lines at every space, and takes quotes and backslashes out of them.
    const is = sign || has(/^(0|null|d|delimiter)$/) ? input.lines?.is : input.lines?.is.flatMap((line) => line.split(/\s+/).filter(Boolean));
    const isOther = has(/^(d|delimiter)$/) || (!has(/^(0|null)$/) && is?.some((line) => /['"\\]/.test([homedir(), tmpdir(), this.root].reduce((left, folder) => left.replace(folder, ""), line))));
    const lines: Arg = input.lines && is && !has(/^(a|arg-file)$/) ? { is, typed: "what it gets", loose: input.lines.loose || is.length > 1, ...guessed(input.lines.guess, isOther ? "any" : undefined), ...(input.lines.search ? { search: input.lines.search } : {}) } : { is: undefined, typed: "what it gets", ...isFed };
    const file = one(flags.find((flag) => /^(a|arg-file)$/.test(flag.name))?.value);
    if (input.net || (file !== undefined && isFetched(this.path(file)))) lines.net = true;
    const { search: _, ...inside } = lines;
    const words = sign ? rest.map((arg) => (one(arg) === sign ? { ...lines, typed: arg.typed } : arg.is?.some((each) => each.includes(sign)) ? { ...inside, typed: arg.typed, is: lines.is?.flatMap((line) => arg.is!.map((each) => each.replaceAll(sign, line))) } : arg)) : [...rest, ...(lines.is?.length ? lines.is.map((line) => ({ ...lines, is: [line] })) : [lines])];
    const { often, functions } = this;
    Object.assign(this, { often: true, functions: new Map() });
    this.run(rest.length ? words : [known("echo")], NOTHING, undefined, self);
    Object.assign(this, { often, functions });
  }

  /** `parallel rm ::: a b`, `cat list | parallel rm`, and without a command of its own each line that it gets is one. */
  private parallel(args: Arg[], input: Input, self: Ran): void {
    const { rest } = optionsOf(args, VALUED.parallel!, true);
    const at = rest.findIndex((arg) => /^(:::.*|--)$/.test(one(arg) ?? ""));
    const [words, given] = at < 0 ? [rest, []] : [rest.slice(0, at), one(rest[at]) === "::::" ? [] : rest.slice(at + 1)];
    const part = this.child();
    Object.assign(part, { by: self, often: true, stdin: NOTHING });
    if (!words.length) {
      if (input.net) this.report.remote = true;
      const lines = given.length ? given : input.lines && !input.lines.loose ? input.lines.is.map((line) => known(line)) : [];
      for (const line of lines) part.line2(line);
      if (!lines.length && !input.net) this.doubt(self.typed);
      return;
    }
    const line = words.map((arg) => arg.is?.[0] ?? arg.typed).join(" ");
    if (HARMFUL.test(`${line} x`)) this.doubt(line);
    // A shell reads the words once more.
    if (words.some((arg) => /[\s;|&<>()$`]/.test(one(arg) ?? ""))) return part.line2({ is: [line], typed: line });
    part.run([...words, ...(words.some((arg) => /\{.*\}/.test(one(arg) ?? "")) ? [] : [{ is: undefined, typed: "what it gets" }])], NOTHING, undefined, self);
  }

  // --- paths ------------------------------------------------------------------------------------------------------------
  /** The whole path of a word, or undefined where nobody can tell. */
  private path(word: string): string | undefined {
    return !word || /^\w{2,}:\/\//.test(word) ? undefined : bashPath(word, this.place.stand);
  }
  /** The paths a word can mean, with patterns looked up on the disk. `sure`: all of them are known. */
  private paths(arg: Arg): { paths: string[]; sure: boolean } {
    if (!arg.is) return { paths: [], sure: false };
    const all = arg.is.map((word) => this.path(word));
    let sure = all.every((path, i) => path !== undefined || !arg.is![i]);
    /** Where nobody has followed a pattern to its end, it can mean more than these. */
    const seen = (pattern: string) => {
      const { paths, isAll } = matches(pattern, this.root);
      sure &&= isAll;
      return paths;
    };
    const paths = all.flatMap((path, i) => {
      if (path === undefined) return [];
      if (!/[*?]/.test(arg.is![i]!)) return [path];
      const ground = resolve(path.replace(/[^\\/]*[*?].*$/, ""));
      // Thousands of files can lie in the temporary folder, and all of them are free.
      if (within(real(tmpdir()), real(ground)) && !within(real(tmpdir()), this.root)) return [ground];
      // What isn't there yet can still have a folder that is.
      const all = seen(path);
      const found = all.length || !/[*?]/.test(dirname(path)) ? all : seen(dirname(path)).map((folder) => join(folder, basename(path).replace(/[*?]/g, "0")));
      return found.length ? found : [ground];
    });
    return { paths, sure };
  }

  /** A word with a name in it that nobody can tell, such as today's date, means everything there that fits. */
  private fits(arg: Arg): Arg {
    if (arg.guess !== "name" || !arg.is) return arg;
    const all = (path: string) => path.replaceAll("0", "*");
    const is = arg.is.map((word) => {
      const path = bashPath(word, undefined);
      if (path === undefined) return all(word);
      return within(this.root, path) && path !== this.root ? `${this.root}/${all(relative(this.root, path))}${/[\\/]$/.test(word) ? "/" : ""}` : word;
    });
    return { ...arg, is, guess: "found" };
  }
  /** What is there already under a name that nobody can tell, or in a folder of such a name, or undefined when it is more than anybody looks at. */
  private alike(arg: Arg): string[] | undefined {
    const paths = (this.fits(arg).is ?? []).flatMap((word, i) => (/[*?]/.test(arg.is![i]!) ? [] : (this.path(word) ?? [])));
    const finds = paths.filter((path) => /[*?]/.test(path)).map((path) => matches(path, this.root));
    return finds.every(({ isAll }) => isAll) ? finds.flatMap(({ paths }) => paths) : undefined;
  }

  /** The project and the temporary folders. On a Mac /tmp is a link, so what it leads to is one of them too. */
  private get grounds(): string[] {
    return [this.root, real(tmpdir()), resolve("/tmp"), real(resolve("/tmp"))];
  }
  /** Whether a real path is the agent's own ground. */
  private readonly isFree = (path: string): boolean => deviceOf(path) === "stream" || this.grounds.some((dir) => within(dir, path));
  /** Something goes. `isByName`: of a link the link itself, and not what it leads to (links.ts). */
  private leaves(given: Arg, whole?: string, isByName = false): void {
    const arg = this.fits(given);
    const each = (arg.is ?? []).map((word) => ({ word, ...this.paths(known(word)) }));
    if (whole !== undefined && (!arg.is || isAnyText(arg) || each.some(({ word, sure }) => !sure || this.isLinked(word)))) this.doubt(whole);
    const { isFree } = this;
    // Of a pattern the folder is named, and not whatever lies in it first.
    const grounds = (arg.is ?? []).flatMap((word) => (/[*?]/.test(word) ? (this.path(word)?.replace(/[^\\/]*[*?].*$/, "") ?? []) : []));
    const all = each.flatMap(({ word, paths }) => paths.map(isByName && !goesIn(word) ? lying : real));
    const gone = grounds.map(real).find((path) => !isFree(path)) ?? all.find((path) => !isFree(path));
    if (gone === undefined || this.report.gone !== undefined) return;
    this.report.gone = gone;
    const empty = [...arg.typed.matchAll(/\$\{?(\w+)/g)].map(([, name]) => name!).find((name) => this.variable(name)?.is.every((each) => !each));
    if (empty) this.report.empty = `$${empty}`;
    if (this.inside !== undefined) this.report.within = this.inside;
  }
  /** The script of the project that is being read. */
  private inside: string | undefined;
  /** Links that this line makes. What lies behind one can't be seen yet. */
  private linked: string[] = [];
  private isLink(word: string): boolean {
    const path = this.path(word);
    return path !== undefined && lying(path) !== real(path);
  }
  private isLinked(word: string): boolean {
    const path = this.linked.length ? this.path(word) : undefined;
    return path !== undefined && this.linked.some((link) => within(link, lying(path)) && (goesIn(word) || lying(path) !== link));
  }
  /**
   * The folders below these words that a search gets to only through links, or undefined when nobody can tell. It looks for
   * them where the line can change what the search finds. `isSure`: the names say all about what it takes.
   */
  private behind(all: Arg[], isSure: boolean, names?: string[], without?: string[]): string[] | undefined {
    if (this.inside === undefined && !CHANGES.test(this.line)) return [];
    const found = new Set<string>();
    for (const arg of all) {
      const { paths, sure } = this.paths(arg);
      if (!sure) return undefined;
      for (const path of paths) {
        const folders = through(path, names, without);
        if (!folders || (!isSure && !folders.every(this.isFree))) return undefined;
        for (const folder of folders) found.add(`${folder.replaceAll("\\", "/").replace(/\/$/, "")}/*`);
      }
    }
    return [...found];
  }
  /** A file that nobody could read has set variables here. */
  private isStrange = false;
  /** What `mv` took somewhere else before, and where to. */
  private moved: { from: string; to: string; some?: true }[] = [];
  /** Something is deleted. Inside the project it is counted (loss.ts), and /undo keeps what it can of it (held.ts). */
  private wipes(given: Arg, isDeep: boolean, isTracked = false): void {
    const arg = this.fits(given);
    // One of several values, a name that nobody can tell, or a list that another program printed.
    const isPart = arg.search ? arg.search.some : arg.loose || given.guess === "name" || (arg.is?.length ?? 0) > 1;
    const there = (word: string): string[] => {
      const path = this.path(word);
      if (path === undefined) return [];
      if (!/[*?]/.test(word)) return [goesIn(word) ? real(path) : lying(path)];
      const ground = path.replace(/[^\\/]*[*?].*$/, "");
      // `*/` goes on behind each link that it finds.
      return [join(real(ground), path.slice(ground.length)), ...(goesIn(word) ? matches(path, this.root).paths.filter((each) => this.isLink(each)).map((each) => join(real(each), "*")) : [])];
    };
    for (const path of (arg.is ?? []).flatMap(there)) {
      // What is printed can lie at any depth.
      const isBelow = arg.loose && basename(path) === "*";
      const at = isBelow ? dirname(path) : path;
      this.report.wiped.push({ path: at, deep: isDeep || Boolean(isBelow), ...(arg.search?.names ? { names: arg.search.names } : {}), ...(isPart ? { some: true as const } : {}), ...(isTracked ? { tracked: true as const } : {}), ...(this.missing === undefined ? {} : { missing: this.missing }) });
      for (const { from, to, some } of this.moved) if (within(to, at) || within(at, to)) this.report.wiped.push({ path: from, deep: true, ...(some ? { some } : {}) });
    }
  }
  /** `of`: the files that are put there, or "git" for what Git has. `isNamed`: only where one of the same name is. */
  private write(arg: Arg, by: Written["by"] = "program", whole = arg.typed, of?: string[] | "git", isNamed = arg.loose === true): void {
    const { paths, sure } = this.paths(arg);
    if ((!sure && !(arg.is ?? [""]).every((word) => /^\w{2,}:\/\//.test(word))) || isAnyText(arg) || arg.is?.some((word) => this.isLinked(word))) this.doubt(whole);
    // `> lib/$x`, where x can also be a path into a folder of it.
    if (arg.guess === "any" && arg.loose && arg.is!.some((word) => /[\\/]\*$/.test(word)) && folderly(paths)) this.doubt(whole);
    const there = this.alike(arg);
    if (!there) this.doubt(whole);
    const isOnce = !this.often && (arg.once || of !== undefined || (whole !== arg.typed && /^(sed|perl)\b/.test(whole)));
    const how = { ...(this.perhaps ? { perhaps: true as const } : {}), ...(of ? { of: of.length ? of : [""] } : {}), ...(isOnce ? { once: true as const } : {}) };
    for (const path of there ?? []) if (look(path)?.isFile()) this.report.writes.push({ path, by: "program", named: true, ...how });
    // Of what a search finds elsewhere the folder is named.
    const elsewhere = arg.search ? (arg.is ?? []).filter((word) => /[\\/]\*$/.test(word)).flatMap((word) => this.path(word.slice(0, -1)) ?? []).filter((path) => !this.isFree(real(path))) : [];
    for (const path of [...elsewhere, ...paths.filter((path) => !elsewhere.includes(dirname(path)))]) this.report.writes.push({ path, by, named: !arg.loose, ...how });
    if (!arg.adds) for (const path of new Set([...(there ?? []), ...paths])) {
      const files = Array.isArray(of) ? of : [];
      const source = files.find((each) => basename(each) === basename(path)) ?? (isNamed ? undefined : (files[0] ?? true));
      if (source !== undefined && isTooLarge(path) && !this.moved.some(({ from }) => within(from, path))) this.covers(path, false, source);
    }
    // `find x -name '*.log' -exec truncate -s 0 {} +`
    if (!arg.adds && arg.search) for (const word of arg.is ?? []) if (/[\\/]\*$/.test(word)) for (const path of this.paths(known(word.slice(0, -2) || "/")).paths) this.report.wiped.push({ path: real(path), deep: true, over: true, ...(arg.search.names ? { names: arg.search.names } : {}), ...(arg.search.some ? { some: true as const } : {}) });
    // At any depth such a file can be a link. sed and perl put a new file in its place, and these write through it.
    if (arg.loose && /^(tee|truncate|sponge|dd|cp)\b/.test(whole)) for (const word of arg.is?.filter((each) => /[\\/]\*$/.test(each)) ?? []) {
      const files = linkedFiles(this.path(word.slice(0, -1)) ?? this.root, arg.search?.names);
      const outside = files?.filter((path) => !this.isFree(path));
      if (!outside || (outside.length && (!arg.search || arg.search.some))) this.doubt(whole);
      else for (const path of outside) this.report.writes.push({ path, by, named: false });
    }
  }
  /** Something is overwritten that /undo may have no copy of. */
  private covers(path: string, deep: boolean, over: string | true): void {
    this.report.wiped.push({ path: real(path), deep, over, ...(this.missing === undefined ? {} : { missing: this.missing }) });
  }
  /** `cd`, and what takes a folder to work in, as `-C` does. `isReal`: a link counts before `..` does. */
  private go(arg: Arg | undefined, isShell = false, isReal = !isShell): void {
    const was = this.place;
    const home = this.variable("HOME");
    const wanted: Arg = arg ?? { is: home?.is, typed: "~", ...guessed(home?.guess) };
    const to = this.fits(wanted);
    const isBack = isShell && one(to) === "-";
    const typed = isBack ? [was.before.stand] : (to.is ?? [""]).map((word) => (!word || /^\w{2,}:\/\//.test(word) ? undefined : bashFolder(word, was.stand, isReal)));
    const isFolder = (path: string) => farOf(path) === undefined && look(path)?.isDirectory() === true;
    const isPattern = !isBack && typed.some((stand) => /[*?]/.test(stand?.at ?? ""));
    const found = isPattern ? typed.flatMap((stand) => (stand ? matches(stand.at, this.root) : [])) : [];
    const [fitting, isAll] = [found.flatMap(({ paths }) => paths).filter(isFolder), found.every((each) => each.isAll)];
    // Of a pattern in the word itself Bash takes the one folder that fits, and with more than one it stays where it is. A variable holds one after the other.
    const isOne = isPattern && isAll && fitting.length === 1 && wanted.guess !== "name" && /[*?[(]/.test(bare(to.typed));
    const all = isOne ? [standing(real(fitting[0]!))] : typed;
    const isOwn = (path: string) => this.grounds.some((dir) => within(dir, path));
    // One of several is as good as the other while all of them are the agent's own ground.
    const stand = all.length === 1 || all.every((each) => each !== undefined && isOwn(each.at)) ? all[0] : undefined;
    // With CDPATH a bare name can be a folder elsewhere.
    const isBare = isShell && Boolean(process.env.CDPATH) && !/^([\\/~]|\.\.?(\/|$))/.test(to.typed);
    const isWhole = bashPath(one(to) ?? "", undefined) !== undefined;
    const isSure = stand !== undefined && (isBack ? was.before.isSure : isCertain(to) && !isDoor(stand.way) && !isBare && (was.isSure || isWhole));
    const isNear = isSure ? isOwn(stand!.at) : to.guess !== "any" && !isBare && (was.isNear || isWhole) && isAll && all.every((each) => each !== undefined && (isPattern && !isOne ? fitting.map(real) : [each.at]).every(isOwn));
    this.place = { stand, isSure, isNear: isBack ? was.before.isNear : isNear, before: isShell ? was : was.before, stack: was.stack };
    const isThere = isPattern ? isOne || (fitting.length > 0 && (wanted.guess === "name" || !/[*?[(]/.test(bare(to.typed)))) : stand === undefined || farOf(stand.at) !== undefined || isFolder(stand.at);
    const isStrict = this.strict && !this.asked;
    if (stand && !isStrict && !isThere && !this.canBeNew()) this.failed = { place: { ...was, isSure: was.isSure && isSure, isNear: was.isNear && isNear }, missing: arg?.typed.replace(/^["']|["']$/g, "") ?? "~" };
    // One of these folders may be the one or not, and then nobody can tell where the next command stands.
    else if (wanted.guess === "name" && isPattern && fitting.length && !isStrict) this.failed = { place: { ...was, stand: undefined, isSure: false }, missing: undefined };
    else this.missing = undefined;
  }
  /** Whether something ran that can have made a folder. */
  private canBeNew(): boolean {
    const canMake = ({ name, args }: Ran) => (name === "git" ? args.some((word) => MAKES_FOLDERS.test(word)) : !LOOKERS.has(name) && !DELETES.has(name) && !BUILTIN.test(name));
    return this.isBehind || this.report.ran.some((ran) => !this.starters.has(ran) && canMake(ran));
  }
  /** `cd`, `pushd` and `popd`. */
  private moves(name: string, args: Arg[]): void {
    const { flags, rest } = optionsOf(args, ["", ""]);
    const { place: was } = this;
    const [top, ...others] = was.stack;
    const to = rest[0];
    // `pushd` alone changes the place with the one before.
    if (name === "popd" || (name === "pushd" && !to)) this.place = top ? { ...top, before: was, stack: name === "popd" ? others : [was, ...others] } : was;
    else this.go(to, true, flags.some((flag) => flag.name === "P"));
    if (name === "pushd" && to) this.place = { ...this.place, stack: [was, ...was.stack] };
    // Two folders, `pushd +2`, or what nobody knows here.
    if (rest.length > (name === "popd" ? 0 : 1) || /^\+\d/.test(one(to) ?? "") || flags.some((flag) => !/^[PLe@]$/.test(flag.name))) this.strays();
  }

  /** Where `cp a b c dir/` puts each of them. `to.adds`: it leaves what is there, or keeps a copy of it. */
  private copies(from: Arg[], to: Arg, whole: string): void {
    const sources = from.map((each) => (each.is ?? []).flatMap((word) => this.paths(known(word)).paths));
    const folders = to.is?.filter((word) => {
      const path = this.path(word);
      return path !== undefined && (/[\\/]$/.test(word) || look(path)?.isDirectory());
    });
    // Under a name that nobody can tell there can be a folder, and then it goes in there.
    const inside = to.guess === "name" ? (this.alike(to) ?? []).filter((path) => folderly([path])) : [];
    const { guess: _, ...named } = to;
    if (inside.length) this.copies(from, { ...named, is: inside, loose: true }, whole);
    if (!to.is || folders!.length !== to.is.length) return this.write(to, "program", whole, sources.flat());
    for (const [i, each] of from.entries()) {
      for (const word of each.is ?? []) for (const path of this.paths(known(word)).paths) if (look(path)?.isDirectory()) {
        if (!/^(cp|rsync)\b/.test(whole)) break;
        // `cp -r a/. b` and `rsync a/ b` put what is in the folder there, and not the folder.
        const isContent = /[\\/]\.$/.test(word) || (/[\\/]$/.test(word) && /^rsync\b/.test(whole));
        for (const folder of folders!.flatMap((each) => this.path(each) ?? [])) {
          const into = isContent ? folder : join(folder, basename(path));
          const there = crossed(path, into);
          if (!there) this.doubt(whole);
          if (there?.isOver && !to.adds) this.covers(into, true, path);
          for (const link of there?.links ?? []) this.report.writes.push({ path: link, by: "program", named: false });
        }
      }
      const names = each.is?.map((word) => basename(word.replaceAll("\\", "/").replace(/^[^/:]{2,}:/, ""))) ?? ["0"];
      this.write({ is: to.is.flatMap((folder) => names.map((name) => `${folder.replace(/[\\/]+$/, "")}/${name || "0"}`)), typed: to.typed, ...(to.adds ? { adds: true } : {}), ...(each.loose || !each.is ? { loose: true } : {}) }, "program", whole, sources[i], each.loose === true || names.some((name) => /[*?]/.test(name)));
    }
  }

  // --- programs ----------------------------------------------------------------------------------------------------------
  private program(name: string, args: Arg[], input: Input, text: string | undefined, self: Ran, typed: string): void {
    const whole = self.typed;
    const read = (key = name) => optionsOf(args, VALUED[key] ?? ["", ""]);
    const value = (options: Options, pattern: RegExp) => options.flags.findLast((flag) => pattern.test(flag.name))?.value;
    const has = (options: Options, pattern: RegExp) => options.flags.some((flag) => pattern.test(flag.name));
    if (input.net || args.some((arg) => arg.net)) carry(self);
    const isTheirs = (word: string) => {
      const sought = args.find((arg) => arg.is?.[0] === word)?.search;
      if (sought) return (sought.names ?? ["*"]).some((each) => findsFetched(this.path(word.replace(/\*$/, `**/${each}`)) ?? ""));
      return /^\S*[*?]\S*$/.test(word) ? findsFetched(this.path(word) ?? "") : isFetched(this.path(word));
    };
    if (runsNet(name, args.map((arg) => ({ word: arg.is?.[0] ?? arg.typed, net: arg.net === true })), input.net === true, isTheirs)) this.report.remote = true;
    // `BASH_ENV=x.sh bash -c 'echo a'` runs x.sh first.
    if (this.end.alone?.some(([key, lines]) => /^(BASH_ENV|ENV|PYTHONSTARTUP|LD_PRELOAD)$/.test(key) && lines?.is.some(isTheirs))) this.report.remote = true;
    compiled(self);

    this.orders(name, args, self);
    this.begins(name, args, self);
    if (COUNTS.test(name) && args.some((arg) => arg.is?.some((each) => IN_AN_INDEX.test(each)))) this.doubt(whole);
    if (/^(cd|chdir|pushd|popd)$/.test(name)) return this.moves(name, args);
    if (BUILTIN.test(name)) {
      if (name === "set") return this.sets(args);
      const has = (letter: string) => args.some((arg) => new RegExp(`^-\\w*${letter}`).test(one(arg) ?? ""));
      // `export "A=b"`: in quotes it is no assignment for the grammar.
      if (/^(export|declare|typeset|local|readonly)$/.test(name)) for (const arg of args) {
        const [, key, text] = /^(\w+)=(.*)$/s.exec(/^\w+(\[.*\])?\+?=/s.test(arg.typed) ? "" : (one(arg) ?? "")) ?? [];
        if (key) this.set(key, plain(text!));
      }
      if (name === "unset") for (const arg of args) if (one(arg)) has("f") ? this.functions.delete(one(arg)!) : this.set(one(arg)!, plain(""));
      if (name === "export" || (/^(declare|typeset|local)$/.test(name) && has("x"))) for (const arg of args) this.exported.add(`${(arg.is?.[0] ?? arg.typed).split("=")[0]!}${has("f") ? "()" : ""}`);
      // `getopts "o:" key` sets the key to a letter, and OPTARG to what stands behind it.
      if (name === "getopts") this.set(one(args[1]) ?? "", A_NAME), this.set("OPTARG", undefined);
      if (name === "let") for (const arg of args) this.set(/\w+/.exec(arg.is?.[0] ?? arg.typed)?.[0] ?? "", A_NAME);
      if (name === "shift") this.given = this.given.slice(Number(one(args[0]) ?? 1));
      return;
    }
    const into = name === "printf" ? /^-v(.*)$/s.exec(one(args[0]) ?? "")?.[1] : undefined;
    if (into !== undefined) {
      const [to = "", index] = (into || one(args[1]) || "").split("[");
      const said = this.prints(name, args.slice(into ? 1 : 2), input);
      return to ? this.set(to, index && this.variables.has(to) ? together(this.variables.get(to), said) : said) : undefined;
    }
    if (name === "read" || name === "mapfile" || name === "readarray") {
      const { lines, net } = input;
      const isRead = name === "read";
      const { flags, rest } = optionsOf(args, [isRead ? "adinNptu" : "dnOsuCc", ""]);
      const list = flags.find((flag) => flag.name === "a")?.value;
      const names = rest.length || list ? rest : [known(isRead ? "REPLY" : "MAPFILE")];
      if (net) for (const arg of [...args, ...names]) if (one(arg)) this.nets.add(one(arg)!);
      const got: Lines = lines && { ...lines, loose: true, ...(names.length > 1 ? { guess: "any" as const } : {}) };
      for (const arg of names) if (one(arg)) this.set(one(arg)!, got);
      // `read -a` cuts its line into words.
      const cut = isRead && lines?.is.length === 1 && !lines.guess && !this.end.set.some((each) => each.startsWith("IFS=")) ? lines.is[0]!.split(/\s+/).filter(Boolean) : undefined;
      if (one(list)) this.set(one(list)!, got && cut ? { ...got, is: cut, ways: [cut.map((each) => known(each))] } : got);
      // `mapfile -C` calls it with a number and the line.
      for (const { name: flag, value } of flags) if (flag === "C" && value) this.eval([value, known("0"), { typed: "", ...got, is: got?.is }], whole);
      return;
    }
    if (name === "alias") return args.some((arg) => HARMFUL.test(`${arg.is?.[0] ?? arg.typed} x`.replace(/^[\w-]+=/, " "))) ? this.doubt(whole) : undefined;
    if (name === "eval") return this.eval(args, whole);
    if (name === "trap") {
      const arg = args[one(args[0]) === "--" ? 1 : 0];
      if (!arg || one(arg) === "-") return;
      this.traps.push(arg);
      return this.line2(arg, this.given, true);
    }
    if (name === "source" || name === ".") {
      if (/^\/dev\/(stdin|fd\/0)$/.test(one(args[0]) ?? "")) return this.fromInput(input, text, whole, args.slice(1));
      return void (this.script(args[0], args.slice(1), whole, false) || (this.isStrange = true));
    }
    if (SHELLS.has(name)) {
      const part = this.fresh();
      part.stdin = input;
      part.shell(args, input, text, whole, self);
      this.printed = part.printed;
      return;
    }
    if (/^(powershell|pwsh|cmd)$/.test(name)) return this.other(name, args, whole);
    // It starts what stands in a word of it, for each file that it finds.
    if (name === "forfiles" && args.some((arg) => /\b(del|erase|rd|rmdir|move|copy)\b/i.test(arg.is?.[0] ?? arg.typed))) return this.doubt(whole);
    if (name === "su" || name === "runuser" || name === "script" || name === "watch") {
      const options = optionsOf(args, [name === "watch" ? "nq" : "cgGsuw", "command interval"], name === "watch");
      const line = name === "watch" ? { is: [options.rest.map((arg) => arg.is?.[0] ?? arg.typed).join(" ")], typed: whole } : value(options, /^(c|command)$/);
      return line && this.line2(line);
    }

    if (DELETES.has(name)) {
      const options = read(name === "shred" ? name : "rm");
      if (options.odd) this.doubt(whole);
      const isDeep = has(options, /^(r|R|recursive)$/) || /^(rimraf|del-cli|trash|trash-put)$/.test(name);
      for (const arg of options.rest.slice(0, MOST_GONE)) this.leaves(arg, whole, true), this.wipes(arg, isDeep);
      if (options.rest.length > MOST_GONE) this.doubt(whole);
      return;
    }
    // What is packed goes away afterwards.
    if ((name === "tar" && args.some((arg) => one(arg) === "--remove-files")) || (name === "zip" && args.some((arg) => /^(-[a-zA-Z]*m[a-zA-Z]*|--move)$/.test(one(arg) ?? "")))) {
      const { flags, rest } = optionsOf(args, name === "tar" ? ["fCTXbgHIKLNV", "file directory files-from exclude exclude-from"] : ["btxiPnO", ""]);
      const part = this.child();
      for (const { name: flag, value } of flags) if (/^(C|directory)$/.test(flag)) part.go(value);
      // `tar czf x.tgz FILES`, `zip -m x.zip FILES`: the archive itself stays.
      const isBundled = name === "tar" && /^[a-zA-Z]+$/.test(one(args[0]) ?? "");
      const packed = rest.slice(name === "zip" ? 1 : isBundled ? 1 + Number(one(args[0])!.includes("f")) : 0);
      const isFollowing = name === "zip" ? !flags.some((flag) => /^(y|symlinks)$/.test(flag.name)) : /h/.test(isBundled ? one(args[0])! : "") || flags.some((flag) => /^(h|dereference)$/.test(flag.name));
      const behind = isFollowing ? part.behind(packed, true) : [];
      if (!behind) this.doubt(whole);
      // Where it goes to no file, nothing is left of it.
      const into = name === "zip" ? rest.slice(0, 1) : isBundled ? rest.slice(1, 2) : flags.flatMap((flag) => (/^(f|file)$/.test(flag.name) ? (flag.value ?? []) : []));
      const isKept = into.some((arg) => arg.is?.every(isFile) && !arg.is.some((word) => word === "/dev/null"));
      for (const arg of [...packed, ...(behind ?? []).map((path) => known(path))]) part.leaves(arg, whole, !isFollowing), isKept || part.wipes(arg, true);
      return;
    }
    if (/^(mv|cp|ln|install|rsync|scp)$/.test(name)) {
      const options = read();
      if (options.odd && !/^(rsync|scp)$/.test(name)) this.doubt(whole);
      if (name === "install" && has(options, /^(d|directory)$/)) return;
      // It only says what it would do.
      if (name === "rsync" && has(options, /^(n|dry-run)$/)) return;
      const into = value(options, /^(t|target-directory)$/);
      const [from, last] = into && name !== "rsync" ? [options.rest, into] : [options.rest.slice(0, -1), options.rest.at(-1)];
      const isKept = has(options, /^(b|backup|S|suffix|no-clobber|ignore-existing|n)$/) || (name === "ln" && !has(options, /^(f|force)$/));
      const to = last && (isKept ? { ...last, adds: true as const } : last);
      // Another computer's.
      if (/^(rsync|scp)$/.test(name) && to?.is?.every((word) => /^[^\\/:]{2,}:/.test(word))) return;
      if (name === "mv") for (const arg of from) this.leaves(arg, whole, true), this.report.moved.push(...(this.fits(arg).is ?? []).flatMap((word) => this.path(word) ?? []).map((path) => ({ path: lying(path), deep: true })));
      // It goes through links with -L, and through those that are there already with -K.
      const synced = (all: Arg[], isFollowing: boolean): void => {
        const behind = isFollowing ? this.behind(all, true) : [];
        if (!behind) this.doubt(whole);
        for (const arg of [...all, { is: behind ?? [], typed: whole }]) this.leaves(arg, whole), this.wipes({ ...arg, is: arg.is?.map((word) => (/\*$/.test(word) ? word : `${word}/`)), loose: true }, true);
      };
      if (name === "rsync" && has(options, /^remove-source-files$/)) synced(from, has(options, /^(L|copy-links|copy-unsafe-links|k|copy-dirlinks)$/));
      // A link that comes from here, by its own name or in a folder.
      const named = from.length || !to ? from : [to];
      const links = named.flatMap((arg) => arg.is ?? []).filter((word) => name === "ln" || (/^(mv|cp)$/.test(name) && this.isLink(word)));
      for (const path of links.length ? ((from.length && to ? to.is : ["."]) ?? []).flatMap((word) => this.path(word) ?? []) : []) this.linked.push(lying(path), ...links.map((word) => join(real(path), basename(word))));
      if (!to || !from.length) return;
      if (name === "rsync" && has(options, /^(delete|del$)/)) synced([to], has(options, /^(K|keep-dirlinks)$/));
      if (name === "mv") for (const each of to.is?.flatMap((word) => this.path(word) ?? []) ?? []) {
        for (const arg of from) for (const path of (this.fits(arg).is ?? []).flatMap((word) => this.path(word) ?? []).map(lying)) this.moved.push({ from: path, ...(isBlank(arg) ? { some: true as const } : {}), to: into || look(each)?.isDirectory() ? join(real(each), basename(path)) : lying(each) });
      }
      if (into && name !== "rsync") return this.copies(from, { ...to, is: to.is?.map((word) => `${word}/`) }, whole);
      return has(options, /^(T|no-target-directory)$/) ? this.write(to, "program", whole, from.flatMap((arg) => this.paths(arg).paths)) : this.copies(from, to, whole);
    }
    if (name === "robocopy" && windows) {
      const line = [name, ...args.map((arg) => (arg.is?.[0] ?? arg.typed).replace(/^\/\/(?=\w)/, "/")).map((word) => (/\s/.test(word) ? `"${word}"` : word))].join(" ");
      const found = args.every((arg) => arg.is) ? readOther?.(line, "cmd", this.at ?? this.root, this.root, this.canBeNew()) : undefined;
      return found ? this.found({ ...found, ran: [] }) : this.doubt(whole);
    }
    if (/^(tee|truncate|sponge)$/.test(name)) {
      const options = read();
      if (options.odd) this.doubt(whole);
      // `sponge` and `truncate -s +1M` begin with what is in the file.
      const adds = name === "tee" ? has(options, /^(a|append)$/) : name === "sponge" || /^[+<]/.test(one(value(options, /^(s|size)$/)) ?? "");
      for (const arg of options.rest) this.write(adds ? { ...arg, adds } : arg, "program", whole);
      this.printed = input.lines;
      return;
    }
    const erases = ERASERS[name.replace(/^mkfs\..+/, "mkfs")];
    if (erases?.test(` ${args.map((arg) => arg.is?.[0] ?? arg.typed).join(" ")} `)) {
      // A Mac calls them `disk2` too.
      for (const arg of args) for (const path of arg.is?.map((word) => word.replace(/^disk\d/, "/dev/$&")) ?? []) if (deviceOf(this.path(path) ?? "") === "disk") this.write(known(path), "program", whole);
      return;
    }
    if (name === "dd") {
      const adds = args.some((arg) => /^(conv=.*\bnotrunc|oflag=.*\bappend)\b/.test(one(arg) ?? ""));
      for (const arg of args) if (/^of=/.test(arg.is?.[0] ?? arg.typed)) this.write({ ...arg, is: arg.is?.map((word) => word.slice(3)), ...(adds ? { adds } : {}) }, "program", whole);
      return;
    }
    const mode = IN_PLACE[name];
    if (mode) {
      const options = read();
      if (OWN_MODE.has(name) ? !has(options, /^(check|diff)$/) : has(options, mode)) {
        const isScript = /^(sed|perl|ruby)$/.test(name);
        const hasScript = name === "sed" ? has(options, /^(e|f|expression|file)$/) : has(options, /^(e|E|f|expression|file)$/);
        // The sed of a Mac takes the word behind a bare -i as the end of a copy's name: sed -i '' /x/d a.txt.
        const bare = process.platform === "darwin" && name === "sed" ? self.args.findIndex((word) => /^-[a-zA-Z]*i$/.test(word)) : -1;
        const ending = bare < 0 ? undefined : self.args[bare + 1];
        const isEnding = ending !== undefined && /^(\.\w*)?$/.test(ending) && one(options.rest[0]) === ending;
        const files = options.rest.slice((isEnding ? 1 : 0) + (isScript && !hasScript ? 1 : 0));
        for (const arg of files) this.write({ ...arg, adds: true, ...(folderly(this.paths(arg).paths) ? { loose: true } : {}) }, "program", whole);
      }
      if (name === "sed") {
        const sed = readSed(self.args);
        for (const file of sed.writes) if (file) this.write(known(file), "program", whole);
        for (const cmd of sed.runs) this.line2(known(cmd));
        this.printed = options.rest.length > 1 ? undefined : options.rest.length && /^[\d,$!]*[pdq]$/.test(one(options.rest[0]) ?? "") ? input.lines : changed(input.lines);
        return;
      }
      if (!RUNTIMES.has(name)) return;
    }
    if (/^(g|m|n)?awk$/.test(name)) {
      const options = read("awk");
      const [program, ...files] = options.rest;
      if (one(program)) this.hands("awk", one(program)!);
      if (options.flags.some((flag) => /^(i|include)$/.test(flag.name) && one(flag.value) === "inplace")) for (const arg of files) this.write({ ...arg, adds: true }, "program", whole);
      for (const [, path] of (program?.is?.[0] ?? "").matchAll(/>\s*"([^"\n]+)"/g)) this.write(known(path!));
      if (!files.length) this.printed = changed(input.lines);
      return;
    }
    if (name === "curl" || name === "wget") {
      const options = read();
      const into = value(options, name === "curl" ? /^(o|output)$/ : /^(O|output-document)$/);
      if (into && one(into) !== "-") this.write(into, "program", whole);
      const urls = options.rest.flatMap((arg) => arg.is ?? []).filter((word) => /\//.test(word));
      const folder = one(value(options, name === "curl" ? /^output-dir$/ : /^(P|directory-prefix)$/)) ?? ".";
      const saved = [...options.flags.flatMap(({ name: flag, value: to }) => (to && (name === "curl" ? /^(o|output)$/ : /^(O|output-document)$/).test(flag) ? (to.is ?? []) : [])), ...(name === "wget" || has(options, /^(O|remote-name(-all)?)$/) ? urls.map((url) => basename(url.split(/[?#]/)[0]!)) : [])];
      if (goesOut(self)) for (const word of saved.filter(isFile)) for (const path of [this.path(word), this.path(`${folder}/${word}`)]) if (path !== undefined) keep(path, urls.find((url) => basename(url.split(/[?#]/)[0]!) === word) ?? urls[0]);
      for (const { name: flag, value: log } of options.flags) if (log && (name === "wget" ? /^(o|a|output-file|append-output)$/ : /^(c|D|cookie-jar)$/).test(flag)) this.write(/^a/.test(flag) ? { ...log, adds: true } : log, "program", whole);
      return;
    }
    if (name === "find") return this.find(args, whole, self);
    if (name === "fd" || name === "fdfind") {
      const at = args.findIndex((arg) => /^(-[^-]*[xX]|--exec(-batch)?)$/.test(one(arg) ?? ""));
      const { flags, rest } = optionsOf(at < 0 ? args : args.slice(0, at), ["dEeoStjc", VALUED.fd![1]]);
      // Where it stands first, and the folders it looks in there.
      const base = flags.find((flag) => flag.name === "base-directory")?.value;
      if (base && one(base) === undefined) this.doubt(whole);
      const given = [...rest.slice(1), ...flags.flatMap((flag) => (flag.name === "search-path" && flag.value ? [flag.value] : []))];
      const folders = base ? (given.length ? given : [known(".")]).map((arg) => ({ ...arg, is: arg.is?.map((word) => `${one(base) ?? "."}/${word}`) })) : given;
      const behind = flags.some((flag) => /^(L|follow)$/.test(flag.name)) ? this.behind(folders.length ? folders : [known(".")], false, undefined, valuesOf(flags, /^(E|exclude)$/)) : [];
      this.printed = behind && { is: [...(folders.length ? folders.flatMap((arg) => arg.is?.map((word) => `${word}/*`) ?? []) : ["*"]), ...behind], loose: true };
      if (at < 0) return;
      const found = this.printed;
      this.placed(args.slice(at + 1), found, self);
      this.printed = changed(found);
      return;
    }
    if (name === "git") return this.git(args, whole, self);
    // `git-push` in Git's own folder is `git push`.
    if (/^git-[a-z]/.test(name)) return this.git([known(name.slice(4)), ...args], whole, this.isAlso(self, ["git", name.slice(4), ...self.args]));
    if (/^(npm|pnpm|yarn|bun)$/.test(name) && this.package(name, args, self)) return;
    if (RUNTIMES.has(name)) {
      return this.code(name, args, text ?? input.typed ?? (input.lines?.loose ? undefined : input.lines?.is.join("\n")));
    }
    this.printed = this.prints(name, args, input);
    if (LOOKERS.has(name) || THEIR_OWN.has(name)) return;

    // A script of the project, by its path.
    if (/[\\/]|\.(sh|bash)$/.test(typed) && this.script(known(typed), args, whole, true)) return;
    // Something we don't know, with a word behind it that deletes or overwrites. It may start that.
    const at = args.findIndex((arg) => arg.is?.some((word) => /^[\w-]+$|^(\/usr)?(\/local)?\/s?bin\/[\w-]+$/.test(word) && (HARM.has(basename(word)) || SHELLS.has(basename(word)))));
    if (at >= 0 && at + 1 < args.length) this.doubt(whole);
    else if (args.some((arg) => arg.is?.some((word) => /\s/.test(word) && /^\s*(sudo\s+)?\S+\s/.test(word) && HARMFUL.test(` ${word}`) && startsHarm(word)))) this.doubt(whole);
  }

  /** `set -e`, `set -o pipefail`, `set a b`. */
  private sets(args: Arg[]): void {
    for (let i = 0; i < args.length; i++) {
      const word = one(args[i]) ?? "";
      if (!/^[-+]./.test(word) || word === "--") return void (this.given = args.slice(/^--?$/.test(word) ? i + 1 : i));
      const long = word.endsWith("o") ? one(args[++i]) : undefined;
      if (word.includes("e") || long === "errexit") this.strict = word.startsWith("-");
      if (word.includes("a") || long === "allexport") this.isAll = word.startsWith("-");
    }
  }
  private eval(args: Arg[], whole: string): void {
    if (args.some((arg) => arg.net)) this.report.remote = true;
    if (!args.every((arg) => arg.is)) return HARMFUL.test(this.line) ? this.doubt(whole) : undefined;
    const before = this.losses();
    this.text(args.map((arg) => arg.is![0]).join(" "));
    if (args.some(isBlank) && this.losses() > before) this.doubt(whole);
  }

  /** `sh -c TEXT`, `sh FILE`, or whatever comes in. */
  private shell(args: Arg[], input: Input, text: string | undefined, whole: string, self: Ran): void {
    const { flags, rest } = optionsOf(args, VALUED.sh!, true);
    const isIn = flags.some((flag) => flag.name === "s") || /^(-|\/dev\/(stdin|fd\/0)|\/proc\/self\/fd\/0)$/.test(one(rest[0]) ?? "");
    if (input.net && (!rest.length || isIn) && !flags.some((flag) => flag.name === "c")) this.report.remote = true;
    const command = flags.find((flag) => flag.name === "c");
    this.strict = flags.some(({ name, value }) => name === "e" || one(value) === "errexit");
    if (command?.value) {
      this.starters.add(self);
      return this.line2(command.value, rest.slice(1));
    }
    if (command) return;
    // `bash -lc TEXT`: the letters are read one by one, and c takes the next word.
    if (rest[0] && !isIn) return void (this.script(rest[0], rest.slice(1), whole, true) && this.starters.add(self));
    const given = flags.some((flag) => flag.name === "s") ? rest : rest.slice(1);
    this.fromInput(input, text, whole, given);
  }
  private fromInput(input: Input, text: string | undefined, whole: string, given: Arg[]): void {
    // Of a here-document each way it can be is a script. What comes through a pipe is one, with all its lines.
    const scripts = input.kind === "text" ? (input.lines?.is ?? [text ?? input.typed ?? ""]) : input.lines && !input.lines.loose ? [input.lines.is.join("\n")] : undefined;
    if (scripts) this.line2({ is: scripts, typed: whole, ...guessed(input.lines?.guess) }, given);
    // Text from the internet has a question of its own (commands.ts).
    else if (input.kind === "pipe" && !this.report.ran.some((ran) => /^(curl|wget)$/.test(ran.name))) this.doubt(whole);
  }

  /** A script file is judged by what it holds. True when it could be read. */
  private script(file: Arg | undefined, given: Arg[], whole: string, alone: boolean): boolean {
    if (file?.net) this.report.remote = true;
    const path = file && one(file) !== undefined ? this.path(one(file)!) : undefined;
    if (isFetched(path)) this.report.remote = true;
    const own = path === undefined ? undefined : this.files.get(path);
    // `source <(...)`, of which nobody can tell what it prints.
    if (path === undefined || (own === undefined && /^\/dev\/fd\/\d+$/.test(one(file) ?? ""))) {
      if (file && (!file.is || path !== undefined) && HARMFUL.test(this.line)) this.doubt(whole);
      return false;
    }
    const body = own ?? textOf(path);
    // A command before it in the same answer may still write it. A name with a slash and no such ending is a program's.
    if (body === undefined && !this.quiet && (!alone || /\.(sh|bash)$/.test(path)) && farOf(path) === undefined && !isNamed(path)) this.report.unread ??= cut(whole);
    if (body === undefined || body.includes("\0") || this.scripts.left-- <= 0) return false;
    const shebang = /^#!.*?(\w+)\s*(?:-.*)?$/m.exec(body.split("\n", 1)[0]!)?.[1] ?? "sh";
    const part = alone ? this.fresh() : this;
    const { quiet, strict, inside, isTheirs } = part;
    part.quiet ||= own === undefined;
    part.isTheirs ||= own === undefined && !isNew(path);
    if (own === undefined) part.inside = one(file)!;
    const mark = markInside(this.report);
    if (alone) part.strict = /^#!.*\s-\w*e/.test(body);
    if (part.depth++ <= MAX_DEPTH) {
      if (/^(ba|z|da|k)?sh$/.test(shebang)) {
        part.given = given;
        part.text(body);
        if (alone) part.ended();
      } else part.source(body);
    }
    part.depth--;
    if (part.inside !== undefined) mark();
    Object.assign(part, { quiet, inside, isTheirs, ...(alone ? { strict } : {}) });
    return true;
  }

  /** The scripts that a package manager runs from package.json, those before and after it too. True when there are some. */
  private package(name: string, args: Arg[], self: Ran): boolean {
    // What stands behind `--` is for the script.
    const end = args.findIndex((arg) => one(arg) === "--");
    const { flags, rest } = optionsOf(end < 0 ? args : args.slice(0, end), ["Cw", "prefix dir cwd workspace filter"]);
    if (end >= 0) rest.push(...args.slice(end + 1));
    const part = this.fresh();
    for (const { name: flag, value } of flags) if (/^(C|prefix|dir|cwd)$/.test(flag)) part.go(value);
    const found = part.at === undefined || part.depth++ > MAX_DEPTH ? [] : scriptsOf(part.at, name, rest.map((arg) => arg.is?.[0] ?? arg.typed), this.files);
    if (found.length && !/\b(install|i|ci)\b/.test(self.typed)) this.starters.add(self);
    const mark = markInside(this.report);
    for (const { dir, title, text } of found) {
      if (this.scripts.left-- <= 0) break;
      Object.assign(part, { place: { ...part.place, stand: standing(dir) }, quiet: true, inside: title });
      if (!this.cmds(text, dir, title)) part.inner(text);
    }
    mark();
    return found.length > 0;
  }
  /** What another reader found in a script of the project. */
  private found(other: Report, inside?: string): void {
    const mark = markInside(this.report);
    add(this.report, { ...other, ...(other.gone !== undefined && inside !== undefined ? { within: inside } : {}) });
    if (inside !== undefined) mark();
    if (other.doubt !== undefined && inside === undefined) this.doubt(other.doubt);
  }

  /** PowerShell and cmd have a grammar of their own, and commands.ts reads them. */
  private other(name: string, args: Arg[], whole: string): void {
    const at = args.findIndex((arg) => (name === "cmd" ? /^\/{1,2}[ck]$/i : /^-(c|command)$/i).test(one(arg) ?? ""));
    if (args.some((arg) => /^-e(nc|ncodedcommand)?$/i.test(one(arg) ?? ""))) return this.doubt(whole);
    const folder = name === "cmd" ? undefined : args[args.findIndex((arg) => /^-(wd|wo\w*)$/i.test(one(arg) ?? "")) + 1 || args.length];
    const stand = (folder && (one(folder) === undefined ? undefined : this.path(one(folder)!))) ?? this.at ?? this.root;
    const file = name === "cmd" || at >= 0 ? undefined : (args[args.findIndex((arg) => /^-f(ile)?$/i.test(one(arg) ?? "")) + 1 || args.length] ?? args.find((arg) => /\.ps1$/i.test(one(arg) ?? "")));
    if (file && this.scripts.left-- > 0) {
      const path = one(file) === undefined ? undefined : this.path(one(file)!);
      const text = path && textOf(path);
      if (text) this.found(readOther?.(text, "powershell", stand, this.root, this.canBeNew()) ?? nothing(), one(file)!);
      return;
    }
    if (at < 0 && name === "cmd") return;
    // Git Bash makes one slash of `//s`, and puts quotes round a word with a space.
    const words = args.slice(at + 1).filter((arg) => at >= 0 || !/^-no/i.test(one(arg) ?? "")).map((arg) => arg.is?.[0] ?? arg.typed);
    const line = (name === "cmd" && words.length > 1 ? words.map((word) => (/\s/.test(word) && !word.includes('"') ? `"${word}"` : word.replace(/^\/\/(?=[a-z]\b)/i, "/"))) : words).join(" ");
    const found = readOther?.(line, name === "cmd" ? "cmd" : "powershell", stand, this.root, this.canBeNew());
    if (!found) return;
    this.found(found);
    if (args.some(isBlank) && found.wiped.length + found.moved.length + found.writes.length) this.doubt(whole);
  }

  private find(args: Arg[], whole: string, self: Ran): void {
    // `find -L a -name x`: how it treats links stands before the folders.
    let start = 0;
    while (/^-([HLPD]|O\d*)$/.test(one(args[start]) ?? "")) start += one(args[start]) === "-D" ? 2 : 1;
    const isFollowing = one(args.slice(0, start).findLast((arg) => /^-[HLP]$/.test(one(arg)!))) === "-L" || args.some((arg) => one(arg) === "-follow");
    const at = args.slice(start).findIndex((arg) => /^([-(!]|\\\()/.test(one(arg) ?? "x"));
    const first = at < 0 ? at : at + start;
    const roots = args.slice(start, first < 0 ? args.length : first);
    const all = roots.length ? roots.map((root) => this.fits(root)) : [known(".")];
    const search = searched(first < 0 ? [] : args.slice(first).map((arg) => (arg.guess === "any" ? undefined : one(this.fits(arg)))));
    if (args.some((arg) => arg.guess === "name")) search.some = true;
    // With `-type l` it finds the links that lead nowhere.
    const behind = isFollowing && !args.some((arg, i) => one(arg) === "-type" && one(args[i + 1]) === "l") ? this.behind(all, !search.some && search.names?.length !== 0, search.names) : [];
    const below: Lines = behind && all.every((arg) => arg.is) ? { is: [...all.flatMap((arg) => arg.is!.map((word) => `${word.replace(/[\\/]+$/, "") || "/"}/*`)), ...behind], loose: true, search } : undefined;
    // With these it prints what the other program does, or where links lead.
    this.printed = args.some((arg, i) => /^-(exec|execdir|ok|okdir|ls|fprint\w*|fls)$/.test(one(arg) ?? "") || (one(arg) === "-printf" && !/^%[pPfhH](\\n|\\0)$/.test(one(args[i + 1]) ?? ""))) ? changed(below) : below;
    for (let i = Math.max(first, 0); i < args.length; i++) {
      const word = one(args[i]) ?? "";
      if (word === "-delete") {
        for (const root of all) this.leaves(root, whole);
        if (below) this.leaves({ ...below, typed: whole }, whole, true), this.wipes({ ...below, typed: whole }, false);
        else this.doubt(whole);
      } else if (/^-(fprint0?|fprintf|fls)$/.test(word) && args[i + 1]) this.write(args[i + 1]!, "program", whole);
      else if (/^-(exec|execdir|ok|okdir)$/.test(word)) {
        const end = args.findIndex((arg, at) => at > i && /^(;|\+)$/.test(one(arg) ?? ""));
        this.placed(args.slice(i + 1, end < 0 ? undefined : end), below, self, word.endsWith("dir"));
        if (end > 0) i = end;
      }
    }
  }
  /** A command with `{}` in it, or with the files behind it. */
  private placed(words: Arg[], lines: Lines, from: Ran, isBeside = false): void {
    const files: Arg = { is: lines?.is, typed: "{}", loose: true, ...(lines?.search ? { search: lines.search } : {}) };
    const isPlaced = words.some((arg) => arg.is?.some((word) => word.includes("{}")));
    const filled = words.map((arg) => (one(arg) === "{}" ? files : arg.is?.some((word) => word.includes("{}")) ? { typed: "{}", loose: true, is: files.is?.flatMap((line) => arg.is!.map((word) => word.replaceAll("{}", line))) } : arg));
    // `sh -c '... "$1"' _ {}` works on the files too, and what it does with {} inside the text is read with them in place.
    const part = this.child();
    Object.assign(part, { often: true, functions: new Map() });
    // Every file's own folder.
    if (isBeside) part.strays();
    part.run(isPlaced ? filled : [...filled, files], NOTHING, undefined, from);
  }

  /** What Git was told to do by this name: before the verb, earlier in this line, or in its settings. */
  private alias(word: string, own: { name: string; value: Arg }[], self: Ran, at: string | undefined): Arg | undefined {
    for (const { name: flag, value } of own) {
      const [, key, text] = /^alias\.([^=]+)=(.*)$/is.exec(value.is?.[0] ?? value.typed.replace(/^["']|["']$/g, "")) ?? [];
      // One can stand for another one.
      if (key) this.aliases = new Map(this.aliases).set(key.toLowerCase(), flag === "c" && one(value) !== undefined ? known(text!) : { is: undefined, typed: value.typed });
    }
    if (this.end.set.some((each) => /^GIT_CONFIG_(PARAMETERS|KEY_\d+)=.*alias\./is.test(each))) return { is: undefined, typed: word };
    const here = this.aliases.get(word.toLowerCase());
    if (here || !word) return here;
    const kept = at === undefined ? undefined : aliasesOf(at);
    const text = kept?.names.get(word.toLowerCase());
    if (!text && !kept?.isWhole) self.isUnnamed = true;
    return text ? known(text) : undefined;
  }
  private git(args: Arg[], whole: string, self: Ran): void {
    const part = this.child();
    const { flags, rest } = optionsOf(args, ["Cc", "git-dir work-tree namespace exec-path super-prefix config-env"], true);
    for (const { name, value } of flags) if (name === "C") part.go(value);
    const [verb, ...more] = rest;
    const word = one(verb) ?? "";
    // Without the options before it, so that a rule about `git push` holds for `git -C x push`.
    const { at: _, exact, ...same } = self;
    const isSame = exact && flags.every(({ name }) => /^(C|P|no-pager|no-optional-locks)$/.test(name));
    if (flags.length) this.report.ran.push({ ...same, ...(part.at !== undefined && part.place.isSure ? { at: part.at } : {}), ...(isSame ? { exact } : {}), args: rest.map((arg) => arg.is?.[0] ?? arg.typed), typed: ["git", ...rest.map((arg) => arg.is?.[0] ?? arg.typed)].join(" "), from: self });
    if (!verb) return;
    const own = flags.flatMap(({ name, value }) => (name === "c" || name === "config-env" ? [{ name, value: value! }] : []));
    const alias = GIT_VERBS.has(word) ? undefined : this.alias(word, own, self, part.at);
    if (alias) {
      const line = !alias.is ? undefined : `${alias.is[0]!.trim().replace(/^!|^(?=[^!])/, (sign) => (sign ? "" : "git "))} ${more.map((arg) => (one(arg) === undefined ? arg.typed : `'${one(arg)!.replaceAll("'", `'\\''`)}'`)).join(" ")}`;
      if (line === undefined || part.depth++ > MAX_DEPTH) return this.doubt(whole);
      Object.assign(part, { by: self, aliases: this.aliases });
      this.printed = part.inner(line);
      return;
    }
    // All three put commits or files on the other side, as `git push` does.
    if (word === "send-pack") this.isAlso(self, ["git", "push", ...more.map((arg) => arg.is?.[0] ?? arg.typed)]);
    if (word === "lfs" && one(more[0]) === "push") this.isAlso(self, ["git", "push", ...more.slice(1).map((arg) => arg.is?.[0] ?? arg.typed)]);
    if (word === "subtree" && more.some((arg) => one(arg) === "push")) {
      const { rest } = optionsOf(more, ["Pmb", "prefix message branch onto"]);
      this.isAlso(self, ["git", "push", ...rest.slice(1).map((arg) => arg.is?.[0] ?? arg.typed)]);
    }
    if (!word) return HARMFUL.test(this.line) || /config/.test(this.line) ? this.doubt(whole) : undefined;
    const options = optionsOf(more, ["cCbofFmtuxOsS", "template config file output exec type value comment default blob origin branch upload-pack reference depth"]);
    const value = (pattern: RegExp) => options.flags.filter((flag) => pattern.test(flag.name)).flatMap((flag) => flag.value ?? []);
    const setting = (key: Arg | undefined, text: Arg | undefined) => {
      const name = one(key);
      if (name === undefined) return key && text ? this.doubt(whole) : undefined;
      const called = /^alias\.(.+)$/is.exec(name)?.[1];
      if (called && text) this.aliases.set(called.toLowerCase(), text);
      if (text && (text.is ? text.is.some((each) => namesProgram(name, each)) : namesProgram(name, "?"))) this.report.settings.push({ key: name, value: text.is?.[0] ?? text.typed });
    };
    if (word === "config") {
      if (options.flags.some((flag) => /^(l|e|get.*|list|unset.*|edit|remove.*|rename.*|h|help)$/.test(flag.name)) || /^(get|list|unset|edit|remove-section|rename-section)$/.test(one(options.rest[0]) ?? "")) return;
      const [key, text] = one(options.rest[0]) === "set" ? options.rest.slice(1) : options.rest;
      if (text) for (const file of value(/^(f|file)$/)) part.write(file, "program", whole);
      return setting(key, text);
    }
    if (word === "checkout" || (word === "restore" && !options.flags.some((flag) => /^(staged|S)$/.test(flag.name)))) {
      const files = word === "checkout" ? checkedOut(more.map((arg) => arg.is?.[0] ?? arg.typed), part.at).length : options.rest.length;
      for (const arg of files ? more.slice(-files) : []) part.write(folderly(part.paths(arg).paths) ? { ...arg, loose: true } : arg, "program", arg.typed, "git");
      return;
    }
    // Without -f Git only takes what it has a copy of.
    if (word === "rm") {
      const { flags, rest } = optionsOf(more, ["", "pathspec-from-file"]);
      const has = (pattern: RegExp) => flags.some(({ name }) => pattern.test(name));
      if (has(/^(f|force)$/) && !has(/^(cached|n|dry-run)$/)) for (const arg of rest) part.leaves(arg, whole, true), part.wipes(arg, has(/^r$/), true);
      return;
    }
    if (word === "clean") return part.leaves(options.rest[0] ?? known("."), whole);
    if (word === "init" || word === "clone") {
      // Its hooks come along and run later.
      for (const template of value(/^template$/)) this.report.settings.push({ key: "init.templateDir", value: template.is?.[0] ?? template.typed });
      if (word === "clone") for (const each of value(/^(c|config)$/)) setting({ is: each.is?.map((text) => text.split("=")[0]!), typed: each.typed }, { is: each.is?.map((text) => text.slice(text.indexOf("=") + 1)), typed: each.typed });
      return;
    }
    if (word === "submodule" && one(options.rest[0]) === "foreach") return part.line2({ is: more.slice(1).filter((arg) => !/^(foreach|--recursive|--quiet)$/.test(one(arg) ?? "")).every((arg) => arg.is) ? [more.filter((arg) => !/^(foreach|--recursive|--quiet)$/.test(one(arg) ?? "")).map((arg) => arg.is![0]).join(" ")] : undefined, typed: whole });
    if (word === "rebase") for (const each of value(/^(x|exec)$/)) part.line2(each);
    if (word === "bisect" && one(options.rest[0]) === "run") return part.run(more.slice(1), NOTHING, undefined, self);
    if (word === "filter-branch") for (const { name, value: line } of optionsOf(more, ["df", "tree-filter index-filter msg-filter env-filter commit-filter setup"]).flags) if (/filter|setup/.test(name) && line) part.line2(line);
    if (/^(archive|format-patch|diff|log|show)$/.test(word)) for (const file of value(word === "archive" || word === "format-patch" ? /^(o|output|output-directory)$/ : /^output$/)) part.write(file, "program", whole);
    if (word === "bundle" && one(options.rest[0]) === "create" && options.rest[1]) return part.write(options.rest[1], "program", whole);
    if (word === "rev-parse") {
      const flag = options.flags[0]?.name ?? "";
      const { at } = part;
      const root = at === undefined || farOf(at) !== undefined ? undefined : projectRoot(at);
      const inRoot = (path: string): Lines => ({ ...plain(path)!, ...(part.place.isSure ? {} : { guess: "any" as const }) });
      if (root === undefined && /^(show-toplevel|git-dir|git-common-dir|absolute-git-dir|git-path|show-cdup)$/.test(flag)) this.printed = undefined;
      else if (flag === "show-toplevel") this.printed = inRoot(root!);
      else if (/^(git-dir|git-common-dir|absolute-git-dir)$/.test(flag)) this.printed = inRoot(`${root}/.git`);
      else if (flag === "git-path") this.printed = inRoot(`${root}/.git/${one(options.rest[0]) ?? "0"}`);
      else if (flag === "show-cdup") this.printed = inRoot("./");
      // A branch can have a slash in its name.
      else this.printed = /^(abbrev-ref|symbolic.*)$/.test(flag) ? changed(A_NAME) : A_NAME;
    } else if (/^(ls-files|ls-tree|diff|grep|status|show|log|check-ignore)$/.test(word)) {
      // The others print what stands in the files, and what somebody has written about them.
      const isNames = /^(ls-files|ls-tree|status)$/.test(word) ? !more.some((arg) => /^--format/.test(one(arg) ?? "")) : word === "diff" ? more.some((arg) => /^--name-only$/.test(one(arg) ?? "")) : word === "grep" && more.some((arg) => /^(-[a-zA-Z]*[lL]|--name-only|--files-with(out)?-matche?s?)$/.test(one(arg) ?? ""));
      const files: Lines = { is: ["*"], loose: true };
      this.printed = isNames ? files : changed(files);
    } else if (/^(branch|tag|remote|describe|hash-object|merge-base|symbolic-ref|stash)$/.test(word)) this.printed = /^(hash-object|merge-base)$/.test(word) ? A_NAME : changed(A_NAME);
  }

  /** Code in another language is read for the files it names, no further. */
  private code(name: string, args: Arg[], text: string | undefined): void {
    const { flags, rest } = optionsOf(args, [name === "node" || name === "bun" || name === "tsx" ? "epr" : name.startsWith("py") ? "cmWX" : "eErIM", "eval print require import"], true);
    const code = flags.filter((flag) => (name === "php" ? /^r$/ : /^(e|E|c|p|eval|print)$/).test(flag.name)).flatMap((flag) => flag.value?.is ?? flag.value?.typed ?? []);
    for (const each of code) this.source(each), this.hands(name, each), this.takesWords(each, rest);
    // `python -m kit.a`
    const module = one(flags.find((flag) => flag.name === "m")?.value)?.replaceAll(".", "/");
    for (const file of module === undefined ? [] : [`${module}.py`, `${module}/__main__.py`]) this.source(this.written(file) ?? "", false, true);
    if (code.length) return;
    if (!rest.length || one(rest[0]) === "-") return text === undefined ? undefined : (this.source(text), this.hands(name, text), this.takesWords(text, rest.slice(1)));
    const path = one(rest[0]) === undefined ? undefined : this.path(one(rest[0])!);
    const own = path === undefined ? undefined : this.files.get(path);
    if (rest[0]?.net || isFetched(path)) this.report.remote = true;
    try {
      const isOwn = own !== undefined || (path !== undefined && isNew(path));
      const text = own ?? (path && look(path)?.isFile() ? readFileSync(path, "utf8").slice(0, 100_000) : undefined);
      if (text === undefined) return;
      this.source(text, isOwn);
      if (isOwn) this.hands(name, text), this.takesWords(text, rest.slice(1));
    } catch {
      // Then it can't run either.
    }
  }
  /** `python -c "import shutil, sys; shutil.rmtree(sys.argv[1])" uploads` deletes what it is given. */
  private takesWords(code: string, words: Arg[]): void {
    if (/\b(sys\.argv|process\.argv|ARGV)\b|\$argv\b/.test(code) && (code.search(DELETE_CALLS) >= 0 || /\b(FileUtils\.(rm|remove)\w*|File\.(delete|unlink)|unlink)\s/.test(code))) for (const word of words) this.leaves(word, code.trim(), true), this.wipes({ ...word, loose: true }, true);
  }
  /** What a program takes from files that were written in this chat counts as if it stood on the line (orders.ts). */
  private orders(name: string, args: Arg[], self: Ran): void {
    const said = args.map((arg) => arg.is?.[0] ?? arg.typed);
    // `make -C lib`, `npm --prefix lib install`
    const folder = args.find((_, i) => /^(-C|--(prefix|dir|cwd|directory))$/.test(said[i - 1] ?? ""));
    const part = folder ? this.child() : this;
    if (folder) part.go(folder);
    const { words, code } = ordersOf(name, said, (file) => part.written(file));
    for (const text of code) this.source(text, false, true);
    const { isTheirs: _, program: __, ...same } = self;
    if (words.length) this.report.ran.push({ ...same, args: words, typed: [name, ...words].join(" "), paths: [], touches: [], from: self });
  }
  /** What an option makes a program start, read like any other line. */
  private begins(name: string, args: Arg[], self: Ran): void {
    const [letters, words, by] = Object.hasOwn(STARTS_BY, name) ? STARTS_BY[name]! : [];
    if (letters === undefined) return;
    const { flags, rest } = optionsOf(args, [letters, name === "rsync" ? VALUED.rsync![1] : words!]);
    for (const { name: flag, value } of flags) {
      if (!by!.test(flag) || !value) continue;
      // Of `-o ProxyCommand=X` and `--checkpoint-action=exec=X` the end is one, and all else that stands there starts nothing.
      const form = flag === "o" ? /^\s*(?:proxy|local|knownhosts)command[\s=]+(?!none\s*$)(.+)$/is : flag === "checkpoint-action" ? /^exec=(.+)$/s : /^(.+)$/s;
      const lines = (value.is ?? [value.typed.replace(/^["']|["']$/g, "")]).flatMap((each) => form.exec(each)?.[1] ?? []);
      // `-e ssh` is what rsync does by itself. It puts the computer behind it, and without one it starts nothing.
      const there = name === "rsync" ? rest.flatMap((arg) => /^((?:[\w.-]+@)?[\w.-]{2,}):/.exec(arg.is?.[0] ?? "")?.[1] ?? [])[0] : undefined;
      const part = this.fresh();
      Object.assign(part, { by: self, stdin: NOTHING });
      for (const line of lines) if (line.trim() !== "ssh") part.inner(there ? `${line} ${there}` : line, [], part);
    }
    this.printed = undefined;
  }
  /** The same command by the name that a rule knows it by. */
  private isAlso(self: Ran, [name = "", ...args]: string[]): Ran {
    const { program: _, ...same } = self;
    const ran = { ...same, name, args, typed: [name, ...args].join(" "), from: self };
    this.report.ran.push(ran);
    return ran;
  }
  /** The text of a file that this line or this chat has written. */
  private written(file: string): string | undefined {
    const path = this.path(file);
    return path === undefined ? undefined : (this.files.get(path) ?? (isNew(path) ? textOf(path) : undefined));
  }
  /** What code of this command starts is read like a line that was typed. */
  private hands(name: string, code: string): void {
    // Every word can be a file that is looked for on the disk. Of a very long list nobody sees what it does, so it asks.
    let left = LONGEST_HANDED;
    for (const each of handedOn(name, code)) {
      left -= "args" in each ? each.args.length : ("line" in each ? each.line : each.untold).split(/\s+/, left + 1).length;
      if (left < 0) return this.doubt(code.trim());
      const part = this.fresh();
      if (each.isElsewhere) part.strays();
      if ("untold" in each) HARMFUL.test(each.untold) && this.doubt(each.untold);
      else if ("line" in each) this.cmds(each.line, this.at) || this.inner(each.line, [], part);
      else part.run(each.args.map((word) => (word === undefined ? { is: undefined, typed: "?" } : known(word))), NOTHING, undefined);
    }
  }
  /** Windows hands such a line to cmd, where a folder is deleted with other words. True when it is one of those. */
  private cmds(text: string, dir: string | undefined, title?: string): boolean {
    const isOther = windows && /(^|[&|(\s])(rd|rmdir|del|erase|move|robocopy)\s/i.test(text) && /\\|\s\/[a-z]\b/i.test(text);
    const other = isOther ? readOther?.(text, "cmd", dir ?? this.root, this.root, this.canBeNew()) : undefined;
    if (other) this.found(other, title);
    return other !== undefined;
  }
  /** `isOwn`: this command gives it. `isNew`: it was written in this chat. */
  private source(text: string, isOwn = true, isNew = isOwn): void {
    if (isNew) this.report.code.push(text);
    if (isNew && startsNet(text, (word) => isFetched(this.path(word)))) this.report.remote = true;
    if (isNew) this.report.quoted.push(...homeWords(text));
    const quotes = (part: string) => [...part.matchAll(/(["'`])([^"'`\n]+)\1/g)].map(([, , path]) => path!);
    const gone = [...[...text.matchAll(DELETE_PATHS)].map(([, , path]) => path!), ...[...text.matchAll(DELETE_BARE)].map(([, , path]) => path!)];
    let asked = 0;
    /** What a name stands for in `for p in Path("x").glob("*.log")`, also with `d = Path("x")` before it. */
    const found = (name: string, names?: string[], hops = 2): { path: string; names?: string[] }[] =>
      hops && ++asked <= MOST_NAMES ? [...text.matchAll(new RegExp(`(?:^|[^\\w.])${name}\\s*(?:=(?!=)|in\\b)\\s*(?:\\w+\\()?(?:(?:pathlib\\.)?Path\\(\\s*(["'])([^"'\\n]+)\\1\\s*\\)|(\\w+)(?=\\.(?:r?glob|iterdir)\\())(?:\\.(?:r?glob|iterdir)\\(\\s*(?:(["'])([^"'\\n]+)\\4)?)?`, "g"))].flatMap(([, , path, other, , form]) => {
        const meant = form ? [basename(form)] : names;
        return path === undefined ? found(other!, meant, hops - 1) : [{ path, ...(meant && !/^\*+$/.test(meant[0]!) ? { names: meant } : {}) }];
      }) : [];
    const takes = (name: string): boolean => {
      const all = found(name);
      for (const { path, names } of all) {
        if (/^\.\.?$|[\\/]/.test(path)) this.leaves(known(path));
        const at = isOwn ? this.path(path) : undefined;
        if (at && look(at)) this.report.wiped.push({ path: lying(at), deep: true, some: true, ...(names ? { names } : {}) });
      }
      return all.length > 0;
    };
    for (const [, name] of text.matchAll(/(?<![\w.])(\w+)\.(?:unlink|rmdir)\(/g)) if (!/^(os|fs|File|shutil)$/.test(name!)) takes(name!);
    const joined: string[] = [];
    /** `os.path.join(d, f)` with `d = "x"` above it. */
    const filled = (word: string) => word.replace(A_NAME_IN_CODE, (name) => textBy(name));
    const textBy = memo((name) => {
      const all = [...text.matchAll(new RegExp(`(?:^|[^\\w.])${name}\\s*=(?!=)\\s*(?:(["'])([^"'\\\\\\n]*)\\1)?`, "g"))];
      return all.length === 1 && all[0]![2] ? `"${all[0]![2]}"` : name;
    });
    // A name stands for what it was given, `p = "x"` or `for p in ["x"]`, or for what another one was that it comes from.
    const meantBy = (name: string, hops = 2): string[] =>
      ++asked > MOST_NAMES ? [] : [...text.matchAll(new RegExp(`(?:^|[^\\w.])${name}(?:\\s*,\\s*\\w+)*\\s*(?:=|in\\b|of\\b)(?!=)([^\\n;]*)`, "g"))].flatMap(({ 0: all, 1: rest = "", index }) => {
        if (isTemporary(rest) || FROM_A_FILE.test(rest)) return [];
        const path = assembled(text, index + all.length - rest.length);
        if (path?.includes("*")) return joined.push(path), [path];
        const said = path === undefined ? quotes(filled(rest)) : [path];
        return said.length || !hops ? said : [...rest.matchAll(A_NAME_IN_CODE)].slice(0, 1).flatMap(([other]) => (other === name ? [] : meantBy(other, hops - 1)));
      });
    const isTemporary = temporaries(text, memo((name) => {
      if (++asked > MOST_NAMES) return [];
      // `o.out = "x"` and `{ out: "x" }`, or `for (const d of dirs)` and `dirs.forEach((d) => ...)`
      const [last, isPart] = [name.split(".").at(-1)!, name.includes(".")];
      const passed = isPart ? `(?<=[{,]\\s*)${last}\\s*:([^\\n;,}]*)` : `([\\w.]{1,80}|\\[[^\\]\\n]{0,200}\\])\\.(?:forEach|map|each)\\W+(?:async\\W+)?${name}\\b`;
      return [...text.matchAll(new RegExp(`(?:^|[^\\w.])${name.replaceAll(".", "\\.")}(?:\\s*,\\s*\\w+)*\\s*(?:=|in\\b|of\\b)(?![=>])([^\\n;]*)|${passed}`, "g"))].map(([, one, other]) => one ?? other!);
    }));
    const seen = new Set<string>();
    let count = 0;
    for (const { 0: call, 1: first = "", index } of text.matchAll(DELETE_CALLS)) {
      if (++count > MOST_GONE) {
        if (isOwn) this.doubt(call);
        break;
      }
      let from = index + call.length - first.length;
      // By its name: `(ignore_errors=True, path="x")`.
      const byName = /^\s*\w+\s*=(?!=)/.test(first) ? /^[^)\n]*?\bpath\s*=(?!=)\s*/.exec(text.slice(from)) : null;
      if (byName) from += byName[0].length;
      const given = byName ? /^[^,)\n]*/.exec(text.slice(from))![0] : first;
      // `p.unlink()`, `p.unlink(missing_ok=True)`. What a name alone stands for is looked up, whatever it is called.
      if (/^\s*(\w+\s*=(?!=).*)?$/.test(given) || (!/^\s*[\w$]+\s*$/.test(given) && isTemporary(argument(text, from)))) continue;
      const path = assembled(text, from);
      if (path !== undefined) {
        (path.includes("*") ? joined : gone).push(path);
        continue;
      }
      // The same name a second time stands for the same.
      if (seen.has(given)) continue;
      seen.add(given);
      const names = [...given.matchAll(A_NAME_IN_CODE)].map(([name]) => name);
      if (names.length === 1 && takes(names[0]!)) continue;
      const line = text.slice(text.lastIndexOf("\n", index) + 1).split("\n", 1)[0]!;
      const direct = quotes(filled(given));
      const meant = direct.length ? direct : names.flatMap((name) => meantBy(name));
      // A slash alone is what stands between two names.
      const all = meant.length || !names.length ? meant : quotes(line).filter((each) => !/^[\\/]+$/.test(each) && look(this.path(each.replace(/[\\/]*[*?].*$/, "") || ".") ?? "") !== undefined);
      gone.push(...all.filter((each) => !joined.includes(each)));
      // In a text of three quotes stands what is written into a file, if nothing here runs a text.
      const isShown = (text.slice(0, index).match(/'''|"""/g)?.length ?? 0) % 2 === 1 && !/\b(exec|eval|run\w*|call|Popen|system|check_\w+)\(/.test(text);
      if (isOwn && !all.length && !isTemporary(argument(text, from)) && !isShown && !TOLD.test(given + line)) this.doubt(call);
    }
    if (isOwn && asked > MOST_NAMES) this.doubt(text.trim());
    for (const path of [...gone, ...joined]) if (/^\.\.?$|[\\/]/.test(path)) this.leaves(known(path.replace(/^~(?=[\\/])/, homedir()).replace(/[\\/]*[*?$].*$/, "") || "."));
    // In a script that was there before nobody knows whether that part of it runs.
    if (isOwn) for (const path of gone.map((each) => this.path(each.replace(/[\\/]*[*?$].*$/, "") || "."))) if (path && look(path)) this.report.wiped.push({ path: lying(path), deep: true, some: true });
    // Where the beginning is what nobody can tell, it can be anywhere.
    if (isOwn && joined.some((path) => path.startsWith("*"))) this.doubt(text);
    if (isOwn) for (const path of joined) this.wipes({ is: [path], typed: path, guess: "name" }, true);
    this.report.quoted.push(...pathsInQuotes(text));
    if (WRITES.test(text)) for (const [, quoted = ""] of text.matchAll(/["'`]([^"'`\n]{1,260})["'`]/g)) if (/^(?![\\/]{2}|\\\w)[^<>|{}]*[\w)]$/.test(quoted)) this.report.touched.push(...[this.path(quoted)].flatMap((path) => (path && look(path)?.isFile() ? [{ path, ...(this.perhaps ? { perhaps: true as const } : {}) }] : [])));
    if (isOwn) for (const pattern of CODE_WRITES) for (const [, , path] of text.matchAll(pattern)) if (!/[$*?{]/.test(path!)) this.write(known(path!));
  }

  /** `printf '%s/%s' a b` puts several words into one, and so does `printf %s a b`. Undefined where each word stays on its own. */
  private woven(form: string, words: Arg[]): Lines {
    const parts = form.split(/%[-+ #0-9.]*[a-zA-Z]/);
    const size = parts.length - 1;
    if (!size || words.length < 2 || (size === 1 && /(\\n|\\0| )$/.test(form))) return undefined;
    let is = [""];
    for (let i = 0; i < words.length || i % size; i++) {
      const next = i < words.length ? words[i]!.is : [""];
      if (!next || is.length * next.length > MOST_VALUES) return undefined;
      is = is.flatMap((before) => next.map((word) => before + parts[i % size]! + word + (i % size === size - 1 ? parts[size]! : "")));
    }
    return { is: is.flatMap((line) => line.split(/\\n|\\0/)).filter(Boolean), loose: words.some((word) => word.loose), ...guessed(...words.map((word) => word.guess), /^([^%\\]|%s|\\n|\\0)*$/.test(form) ? undefined : "any") };
  }

  /** What a program prints, where that is files or a plain word. */
  private prints(name: string, args: Arg[], input: Input): Lines {
    const { flags, rest } = optionsOf(args, [name === "grep" || name === "rg" ? "efmABCtTg" : name === "head" || name === "tail" ? "nc" : name === "sort" ? "kto" : "", ""]);
    const of = (all: Arg[], change: (word: string) => string): Lines => (all.every((arg) => arg.is) ? { is: all.flatMap((arg) => arg.is!.map(change)), loose: all.some((arg) => arg.loose), ...guessed(...all.map((arg) => arg.guess)) } : undefined);
    const has = (pattern: RegExp) => flags.some((flag) => pattern.test(flag.name));
    switch (name) {
      case "pwd":
        return nameOf(this.place);
      case "mktemp":
        return { is: [join(tmpdir(), "0")], loose: false };
      case "echo":
      case "printf": {
        const all = args.filter((arg) => !/^-[neE]+$/.test(one(arg) ?? ""));
        // `printf '%s\n' a b` prints a and b.
        if (name === "printf") {
          if (one(all[0]) === "--") all.shift();
          const form = one(all[0]) ?? "%";
          const many = this.woven(form, all.slice(1));
          if (many) return many;
          const [isForm, front = "", end = ""] = /^([^%\\]*)%s([^%\\]*?)(\\n|\\0| )?$/.exec(form) ?? [];
          const lines = all.length > 1 ? of(all.slice(1), (word) => front + word + end) : all.length ? { is: form.split("\\n").filter(Boolean), loose: Boolean(all[0]!.loose), ...guessed(all[0]!.guess) } : undefined;
          return (all.length > 1 ? isForm : /^([^%\\]|\\n)*$/.test(form)) ? lines : changed(lines);
        }
        const lines = of(all, (word) => word);
        const said: Lines = lines && { ...lines, is: lines.is.length === all.length ? [lines.is.join(" ")] : lines.is };
        return args.some((arg) => /^-\w*e/.test(one(arg) ?? "")) && said?.is.some((line) => line.includes("\\")) ? changed(said) : said;
      }
      case "dirname":
        return of(rest, (word) => dirname(word));
      case "basename": {
        const end = one(rest[1]);
        const lines = of(rest.slice(0, 1), (word) => (end && basename(word) !== end && word.endsWith(end) ? basename(word).slice(0, -end.length) : basename(word)));
        return flags.length || (rest[1] && end === undefined) ? changed(lines) : lines;
      }
      case "realpath":
      case "readlink":
      case "cygpath": {
        // Without more, readlink prints what stands in the link.
        const lines = of(rest, (word) => word);
        return name === "realpath" ? lines : name === "readlink" && has(/^([fem]|canonicalize\w*)$/) ? lines : changed(lines);
      }
      case "ls": {
        // Of a folder it prints the names in there, without the folder before them.
        const lines: Lines = rest.length ? of(rest, (word) => word) && { is: [...new Set(rest.flatMap((arg) => [...arg.is!, ...(has(/^(d|directory)$/) ? [] : ["*"])]))], loose: true } : { is: ["*"], loose: true };
        return has(/^([lgnosiZ]|full-time)$/) ? changed(lines) : lines;
      }
      case "grep":
      case "egrep":
      case "rg":
      case "ag": {
        const isList = has(/^(l|L|files-with-matches|files|files-without-match)$/);
        const files = flags.some((flag) => /^(e|files)$/.test(flag.name)) ? rest : rest.slice(1);
        if (!files.length && input.kind === "pipe") return has(/^(o|only-matching|r|replace|json|vimgrep)$/) ? changed(input.lines) : input.lines;
        if (!isList) return undefined;
        const isFollowing = flags.some((flag) => (name === "rg" ? /^(L|follow)$/ : name === "ag" ? /^(f|follow)$/ : /^(R|dereference-recursive)$/).test(flag.name));
        const behind = isFollowing ? this.behind(files.length ? files : [known(".")], false, valuesOf(flags, /^include$/), valuesOf(flags, /^exclude-dir$/)) : [];
        return behind && { is: [...(files.length ? files.flatMap((arg) => arg.is?.flatMap((word) => [word, `${word}/*`]) ?? []) : ["*"]), ...behind], loose: true };
      }
      case "sort":
      case "uniq":
      case "head":
      case "tail":
      case "tac":
      case "cat":
        return rest.length ? undefined : (name === "tac" ? flags.length : /^(head|tail|uniq)$/.test(name) && has(/^(c|bytes|count)$/)) ? piece(input.lines) : input.lines;
      case "tr":
      case "cut": {
        // `tr -d '\r'` and `tr '\n' ' '` leave the names as they are.
        const isSame = name === "tr" && rest.every((arg) => /^(\\[nr0t]|\\000|\s)+$/.test(one(arg) ?? "x"));
        return isSame ? input.lines : name === "tr" && !rest.every((arg) => arg.is?.every((word) => !/[\\/]/.test(word))) ? changed(input.lines) : piece(input.lines);
      }
      case "date": {
        const form = one(rest.find((arg) => /^\+/.test(one(arg) ?? "")));
        if (!form) return rest.every((arg) => arg.is) ? A_NAME : changed(A_NAME);
        return { is: [form.slice(1).replace(/%[-_0^#]*[Dx]/g, "0/0/0").replace(/%[-_0^#]*\w/g, "0")], loose: false, guess: "name" };
      }
      case "seq": {
        const [first, last] = rest.length === 1 ? ["1", one(rest[0])] : [one(rest[0]), one(rest[1])];
        return flags.length ? changed(A_NAME) : rest.length < 3 && [first, last].every((each) => /^\d+$/.test(each ?? "")) ? numbers(first!, last!) : A_NAME;
      }
      case "wc":
        return rest.length ? changed(A_NAME) : A_NAME;
      case "whoami":
      case "uname":
      case "hostname":
      case "nproc":
      case "id":
      case "arch":
      case "uuidgen":
        return A_NAME;
      case "which":
        return A_PROGRAM;
      default:
        return undefined;
    }
  }
}

/** Reads the words of `find` for the names it wants. More files than it finds may be meant, and never fewer. */
function searched(words: readonly (string | undefined)[]): Search {
  let some = false;
  type Way = { names: string[]; isAny: boolean; isLeftOut: boolean };
  const ways: Way[] = [{ names: [], isAny: true, isLeftOut: false }];
  for (let i = 0; i < words.length; i++) {
    const [word, way] = [words[i], ways.at(-1)!];
    if (word === "-o" || word === "-or" || word === ",") ways.push({ names: [], isAny: true, isLeftOut: false });
    else if (word === "-name" || word === "-iname") {
      const name = words[++i];
      if (name === undefined) some = true;
      else way.names.push(name), (way.isAny = false);
    } else if (word === "-empty") way.isAny = false;
    // A link holds nothing itself, but nobody keeps where it led.
    else if (word === "-type" && words[i + 1] === "l") some = true;
    else if (word === "-prune") way.isLeftOut = true;
    else if (word === "-type" || word === "-mindepth") i++;
    else if (/^-(delete|exec|execdir|ok|okdir)$/.test(word ?? "")) {
      way.isLeftOut = false;
      if (word !== "-delete") while (i < words.length && !/^(;|\+)$/.test(words[i] ?? "")) i++;
    } else if (!/^(\\?[()]|-a|-and|-print0?|-depth|-d|-follow)$/.test(word ?? "")) {
      // What it leaves out by this nobody counts.
      some = true;
      if (word === "!" || word === "-not") i++;
      while (i + 1 < words.length && words[i + 1] !== undefined && !/^([-!,]|\\?[()])/.test(words[i + 1]!)) i++;
    }
  }
  const all = ways.filter(({ isLeftOut }) => !isLeftOut);
  return { some, ...(all.some(({ isAny }) => isAny) ? {} : { names: all.flatMap(({ names }) => names) }) };
}

/** A script as text, or undefined when there is none. */
export function textOf(path: string): string | undefined {
  try {
    return look(path)?.isFile() ? readFileSync(path, "utf8").slice(0, 100_000) : undefined;
  } catch {
    // Then it can't run either.
    return undefined;
  }
}
/** The variables that a word is made of, without those of a command in it. Behind one that stands for a whole array is `[@]`. */
function variablesIn(node: SyntaxNode | WordPart): string[] {
  if (node.type === "SimpleExpansion") return [node.text.slice(1)].filter((name) => !/^[@*]$/.test(name));
  if (node.type === "ParameterExpansion") return node.prefix || /^[@*]$/.test(node.parameter) ? [] : !node.index ? [node.parameter] : /^[@*]$/.test(node.index.value) ? [`${node.parameter}[@]`] : [];
  return "parts" in node && node.parts ? (node.parts as readonly WordPart[]).flatMap(variablesIn) : [];
}
/** One word and no other: nobody has to guess it, and the shell doesn't put the names of files in its place. */
const isCertain = ({ is, loose, guess, typed }: Arg) => is?.length === 1 && !loose && !guess && !(/[*?[]/.test(is[0]!) && /[*?[$`(]/.test(bare(typed)));
/** A word without what stands in quotes. */
const bare = (typed: string) => typed.replace(/'[^']*'|"[^"]*"/g, "");
/** Whether the shell looks for files by what is put in for a word: it stands without quotes around it. */
const isOpened = ({ typed }: Arg) => /[$`]/.test(bare(typed));
/** What is left when a program has worked on lines: nobody can tell any more. */
const changed = (lines: Lines): Lines => lines && { ...lines, guess: "any" };
/** A part of each line. A name stays one. */
const piece = (lines: Lines): Lines => (lines?.guess === "name" && lines.is.every((each) => !/[\\/]/.test(each)) ? A_NAME : changed(lines));
/** Something stands in it for what nobody can tell. */
const isBlank = ({ guess }: Arg) => guess === "name" || guess === "any";
/** It can be any text, and not only another file where these are. */
const isAnyText = ({ guess, loose }: Arg) => guess === "any" && !loose;
/** Whether what a command prints goes into a file, or where errors go. */
const isAway = (all: readonly Redirection[]) =>
  all.some((each) => each.type === "Redirect" && (!each.descriptor || (each.descriptor.type === "FileDescriptor" && each.descriptor.value === 1)) && (each.operator === ">&" ? each.target?.value === "2" : /^(&?>>?|>\|)$/.test(each.operator) && !/^\/dev\/(stdout|tty|fd)/.test(each.target?.value ?? "")));

/** Computers that Bash itself opens a way to. What nobody can see of the name is left out, and of `$(x).a.com` the end stays. */
const socketsIn = (intos: Arg[]) => intos.flatMap((arg) => /^\/dev\/(?:tcp|udp)\/([^/]*)/.exec(arg.is?.[0] ?? arg.typed)?.slice(1) ?? []).map((host) => (/[*$`]/.test(host) ? (/\*\.((?:[\w-]+\.)+[a-z][\w-]+)$/i.exec(host)?.[1] ?? "") : host));

/** The paths that can stand in one word: `--from-file=a`, `x=@a`, `-T/a`, `src:/there`, `fileb://a`. */
export function pathsIn(word: string): string[] {
  const option = /^(--?[\w-]+)=/.exec(word);
  if (option && KEYS.test(option[1]!)) return [];
  const glued = /^-[a-zA-Z]+(@?(?:[~\\/]|\.{1,2}[\\/]|[a-zA-Z]:[\\/]).*)$/.exec(word)?.[1];
  const parts = (glued ?? (word.startsWith("-") ? (option ? word.slice(option[0].length) : "") : word)).split(/[=,]/);
  const plain = parts.map((part) => part.replace(/^[@<]+/, "").replace(/^fileb?:\/\//, "").replace(/^~(?=[\\/:]|$)/, homedir()));
  return [...new Set([...(word.startsWith("-") ? [] : [word]), ...plain, ...plain.map((part) => /^((?:[a-zA-Z]:)?[^:]*):/.exec(part)?.[1] ?? "")])].filter(Boolean);
}

/** Whether a word in text is there as the head of a command: `rm -rf x`, `cd a && rm b`. */
const startsHarm = (text: string) => parse(text).commands.some(({ command }) => heads(command).some((name) => HARM.has(name)));
function heads(node: Node | SyntaxNode): string[] {
  if (node.type === "Command") return node.name ? [basename(node.name.value)] : [];
  const found: string[] = [];
  forEachChild(node as SyntaxNode, (child) => void found.push(...heads(child)));
  return found;
}
/** What was given behind these options. */
const valuesOf = (flags: Options["flags"], pattern: RegExp): string[] => flags.flatMap(({ name, value }) => (pattern.test(name) ? (value?.is ?? []) : []));
const folderly = (paths: string[]) => paths.some((path) => look(path)?.isDirectory());

/** Set by commands.ts, which knows the other shells. */
export type OtherReader = (line: string, shell: "powershell" | "cmd", cwd: string, root: string, isBehind?: boolean) => Report;
let readOther: OtherReader | undefined;
export const withOther = (reader: OtherReader): void => void (readOther = reader);

export type SedInfo = { runs: string[]; writes: string[]; reads: string[]; fromFile: boolean; bareExec: boolean };

/** Scans past a delimited regex or replacement in sed (`/` or any `delim`), handling `\` escapes and `[...]` classes. */
function skipDelim(s: string, from: number, delim: string, hasClass: boolean): number {
  let i = from;
  while (i < s.length) {
    const c = s[i]!;
    if (c === "\\" && i + 1 < s.length) {
      i += 2;
      continue;
    }
    if (hasClass && c === "[") {
      i++;
      if (s[i] === "^") i++;
      if (s[i] === "]") i++;
      while (i < s.length && s[i] !== "]") {
        if (s[i] === "[" && /[:.=]/.test(s[i + 1] ?? "")) {
          const end = s.indexOf(`${s[i + 1]}]`, i + 2);
          i = end < 0 ? s.length : end + 2;
        } else i++;
      }
      if (i < s.length) i++;
      continue;
    }
    if (c === delim) return i + 1;
    i++;
  }
  return s.length;
}

function scanSed(s: string, info: SedInfo): void {
  const skipAddr = (from: number): number => {
    let i = from;
    while (i < s.length && (s[i] === " " || s[i] === "\t")) i++;
    if (i >= s.length) return i;
    if (s[i] === "$") return i + 1;
    if (s[i] === "+" || s[i] === "~") {
      i++;
      while (i < s.length && /\d/.test(s[i]!)) i++;
      return i;
    }
    if (/\d/.test(s[i]!)) {
      while (i < s.length && /\d/.test(s[i]!)) i++;
      if (s[i] === "~") {
        i++;
        while (i < s.length && /\d/.test(s[i]!)) i++;
      }
      return i;
    }
    if (s[i] === "/" || (s[i] === "\\" && i + 1 < s.length && s[i + 1] !== "\n")) {
      const delim = s[i] === "\\" ? s[++i]! : "/";
      i = skipDelim(s, i + 1, delim, true);
      while (i < s.length && /[IMim]/.test(s[i]!)) i++;
      return i;
    }
    return from;
  };
  let i = 0;
  while (i < s.length) {
    while (i < s.length && /[ \t\r\n;{}]/.test(s[i]!)) i++;
    if (i >= s.length) break;
    if (s[i] === "#") {
      const end = s.indexOf("\n", i);
      i = end < 0 ? s.length : end + 1;
      continue;
    }
    const a1 = skipAddr(i);
    if (a1 > i) {
      i = a1;
      while (i < s.length && (s[i] === " " || s[i] === "\t")) i++;
      if (s[i] === ",") i = skipAddr(i + 1);
    }
    while (i < s.length && /[ \t!]/.test(s[i]!)) i++;
    if (i >= s.length) break;
    if (s[i] === "{" || s[i] === "}" || s[i] === ";" || s[i] === "\n") {
      i++;
      continue;
    }
    const cmd = s[i++]!;
    if (cmd === "e") {
      const end = s.indexOf("\n", i);
      const body = (end < 0 ? s.slice(i) : s.slice(i, end)).trim();
      if (body) info.runs.push(body);
      else info.bareExec = true;
      i = end < 0 ? s.length : end + 1;
    } else if (cmd === "w" || cmd === "W" || cmd === "r" || cmd === "R") {
      const end = s.indexOf("\n", i);
      const file = (end < 0 ? s.slice(i) : s.slice(i, end)).trim();
      if (cmd === "w" || cmd === "W") info.writes.push(file);
      else if (file) info.reads.push(file);
      else info.reads.push("");
      i = end < 0 ? s.length : end + 1;
    } else if (cmd === "s") {
      if (i >= s.length || s[i] === "\n" || s[i] === "\\") continue;
      const delim = s[i++]!;
      const patEnd = skipDelim(s, i, delim, true);
      if (patEnd > s.length || s[patEnd - 1] !== delim) {
        i = patEnd;
        continue;
      }
      const repEnd = skipDelim(s, patEnd, delim, false);
      const rep = repEnd > patEnd && s[repEnd - 1] === delim ? s.slice(patEnd, repEnd - 1) : "";
      i = repEnd;
      while (i < s.length && s[i] !== "\n" && s[i] !== ";" && s[i] !== "}") {
        const flag = s[i++]!;
        if (flag === "#") {
          const end = s.indexOf("\n", i);
          i = end < 0 ? s.length : end + 1;
          break;
        }
        if (flag === "e") {
          if (rep.trim()) info.runs.push(rep.trim());
          else info.bareExec = true;
        } else if (flag === "w" || flag === "W") {
          const end = s.indexOf("\n", i);
          const file = (end < 0 ? s.slice(i) : s.slice(i, end)).trim();
          info.writes.push(file);
          i = end < 0 ? s.length : end + 1;
          break;
        }
      }
    } else if (cmd === "y") {
      if (i >= s.length || s[i] === "\n" || s[i] === "\\") continue;
      const delim = s[i++]!;
      i = skipDelim(s, skipDelim(s, i, delim, false), delim, false);
    } else if (cmd === "a" || cmd === "i" || cmd === "c") {
      while (i < s.length) {
        const end = s.indexOf("\n", i);
        if (end < 0) {
          i = s.length;
          break;
        }
        i = end + 1;
        if (s[end - 1] !== "\\") break;
      }
    } else if (cmd === ":" || cmd === "b" || cmd === "t" || cmd === "T") {
      while (i < s.length && !/[\n;}]/.test(s[i]!)) i++;
    } else if (cmd === "q" || cmd === "Q" || cmd === "l" || cmd === "v") {
      while (i < s.length && /[ \t\d.]/.test(s[i]!)) i++;
    }
  }
}

/** Parses sed expressions for commands that execute shell code (`e`) or read/write files (`w`, `W`, `r`, `R`, `-f`). */
export function readSed(args: readonly string[]): SedInfo {
  const info: SedInfo = { runs: [], writes: [], reads: [], fromFile: false, bareExec: false };
  const scripts: string[] = [];
  const rest: string[] = [];
  let [after, bareI] = [false, false];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (after) {
      rest.push(arg);
      continue;
    }
    if (arg === "--") {
      after = true;
      continue;
    }
    if (arg.startsWith("--")) {
      if (arg === "--file" || arg.startsWith("--file=")) {
        info.fromFile = true;
        if (arg === "--file") i++;
      } else if (arg === "--expression") scripts.push(args[++i] ?? "");
      else if (arg.startsWith("--expression=")) scripts.push(arg.slice(13));
      else if (arg === "--line-length") i++;
      continue;
    }
    if (arg.startsWith("-") && arg.length > 1) {
      for (let at = 1; at < arg.length; at++) {
        const ch = arg[at]!;
        if (ch === "f") {
          info.fromFile = true;
          if (at === arg.length - 1) i++;
          break;
        }
        if (ch === "e") {
          scripts.push(arg.slice(at + 1) || (args[++i] ?? ""));
          break;
        }
        if (ch === "i") {
          if (at === arg.length - 1) bareI = true;
          break;
        }
        if (ch === "l") {
          if (at === arg.length - 1) i++;
          break;
        }
      }
      continue;
    }
    rest.push(arg);
  }
  if (!scripts.length && !info.fromFile && rest.length) {
    scripts.push(rest[0]!);
    if (bareI && rest.length >= 2 && (rest[0] === "" || /^\.\w*$/.test(rest[0]!))) scripts.push(rest[1]!);
  }
  for (const script of scripts) scanSed(script, info);
  return info;
}
