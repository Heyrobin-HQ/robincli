/**
 * How far a rule that allows a command reaches. It says yes to what its words say. A search says nothing about the program
 * that one of its options starts, and no name says anything in a line that gives the name another meaning first.
 */
import { readSed, type SedInfo } from "./bash.ts";
import type { Ran, Shell } from "./commands.ts";
import { onlyLooks } from "./commands.ts";
import { namesProgram, writtenOut } from "./git.ts";
import { ENV_RUNS, onlyReads } from "./reads.ts";

export { readSed, type SedInfo };

/** These run whatever they are given, or change what other names stand for, so their own name says nothing. */
const RUNS = /^((ba|z|da|k|a|fi)?sh|cmd|powershell|pwsh|python[\d.]*|py|node|tsx|ts-node|ruby|perl|php|lua|osascript|java|npx|pnpx|bunx|uvx|corepack|sudo|doas|su|runuser|gosu|env|xargs|parallel|ssh|eval|exec|source|\.|time|g?timeout|nohup|nice|ionice|chrt|taskset|command|builtin|watch|entr|flock|setsid|stdbuf|unbuffer|script|expect|chroot|unshare|nsenter|systemd-run|caffeinate|fakeroot|xvfb-run|dbus-run-session|direnv|dotenv|cross-env|hyperfine|perf|strace|ltrace|gdb|lldb|valgrind|busybox|toybox|wsl|start|open|xdg-open|explorer|start-process|saps|invoke-\w+|iex|icm|&|%|foreach(-object)?|export|declare|typeset|alias|hash|enable|function|filter|set-alias|new-alias|sal|nal|ansible)$/;
/** The same behind a word of their own. */
const RUNS_BY = /^((docker|podman)( compose| container)? (run|exec)|kubectl (run|exec|debug)|(npm|pnpm|yarn|bun) (exec|x|dlx|create|init)|yarn node|(uv|poetry|pipenv|deno|go|mise|asdf|doppler|conda|mamba|micromamba|nix) (run|exec|x|shell|develop)|dotnet exec|just --command|ip netns|tmux (new\S*|neww|split\S*|run\S*|send\S*|respawn\S*|if\S*|pipe\S*|popup|display-popup)|bundle exec|git (bisect|submodule|filter-branch|rebase|difftool|mergetool))\b/;
/** Options that say by their name that a program or code stands behind them, whoever has them. */
const NAMES_ONE = /^--?(?!no-)([\w-]*-)?(exec\w*|\w*tool|toolexec|ok|okdir|command|cmd|pack|rsh|shell|pager|editor|program|wrapper|action|script|eval|extcmd|ext-diff|rsync-path|config-env|linker|runner|pdbcls|node-options|plugin|specs)(=|$)/;
/** Other words that do, for the programs that have them. They are held against the whole line, with a blank before each word. */
const THEIRS: Record<string, RegExp> = {
  git: / clone .*-(u|c|-config|-template)|^ ls-remote .*-u| grep .*-\w*O/,
  tar: /^ \w*I| -\w*[IF]| --(to-c|use-c|checkpoint-a|rmt|info|new-v)/,
  npm: /^ (config set|set|c set) .*(shell|node-options|editor|viewer|git|script|module)/,
  vim: / (\+|-[cSsu]|--cmd)/, awk: /system|\||getline| -[fil]|@(load|include)\b|\bprintf?\b[^;}]*>/,
  mvn: / (\S+:)*exec:(exec|java)\b| -D\S*\.(executable|mainClass)=/, "ssh-keygen": / -[DS]/,
  mapfile: / -\w*C/, readarray: / -\w*C/,
  make: / \.?SHELL\w*=/, rsync: / -\w*e/, zip: / -TT/, rustc: / linker=/, cargo: / --config/, gcc: / -(wrapper|fplugin|B)/, curl: / -(-config|\w*K)/, scp: / -(S|o)/, man: / -[PH]/, sqlite3: / ["']?\.| -cmd/, psql: /\\!| -\w*f/, pytest: / -p/, just: / -(f|-justfile)/,
};
for (const [name, others] of [["vim", "vi nvim ex view gvim"], ["awk", "gawk mawk nawk"], ["gcc", "g++ cc c++ clang clang++"], ["make", "gmake"], ["tar", "bsdtar gtar"], ["npm", "pnpm yarn bun"], ["scp", "sftp"]] as const) for (const other of others.split(" ")) THEIRS[other] = THEIRS[name]!;

/** Git's words without the options before the command. Undefined when one of those starts a program. */
function gitWords(args: string[]): string[] | undefined {
  let at = 0;
  for (; args[at]?.startsWith("-"); at++) {
    if (args[at] === "-c") {
      const [key = "", value = ""] = (args[++at] ?? "").split(/=(.*)/s);
      if (namesProgram(key, value)) return undefined;
    } else if (/^--(config-env|exec-path=)/.test(args[at]!)) return undefined;
    else if (/^(-C|--git-dir|--work-tree|--namespace)$/.test(args[at]!)) at++;
  }
  return writtenOut(args.slice(at));
}

/** Whether these words start what else stands in them. */
export function starts(name: string, args: string[]): boolean {
  const own = name.toLowerCase();
  const words = own === "git" ? gitWords(args) : args;
  if (!words || RUNS.test(own) || RUNS_BY.test([own, ...words].join(" "))) return true;
  const isTextFlag = (word: string | undefined) => word !== undefined && (/^(--(message|title|body)|-m)$/.test(word) || (own === "git" && /^-[a-zA-Z]*m$/.test(word)));
  if (words.some((word, i) => !isTextFlag(words[i - 1]) && NAMES_ONE.test(word))) return true;
  if (own === "sed") {
    const { runs, writes, reads, fromFile, bareExec } = readSed(words);
    return fromFile || bareExec || runs.length > 0 || writes.length > 0 || reads.length > 0;
  }
  const line = words.map((word) => ` ${word}`).join("");
  return THEIRS[own]?.test(line) === true;
}

/** Stands for a star when a pattern is read as a command. No file and no program is called so. */
const ANYTHING = "qzx0";
export const asCommand = (pattern: string, star = ANYTHING) => pattern.replace(/\*+/g, star).replace(/\?/g, "q");
/** Whether a pattern names what the command runs, so that a yes to it is one to that as well. */
export function namesWhatRuns(pattern: string): boolean {
  if (!/[*?]/.test(pattern)) return true;
  const [name = "", ...args] = asCommand(pattern).split(" ").filter((word, i, all) => !all.slice(0, i + 1).every((each) => /^\w+=/.test(each)));
  return starts(name.replace(/^.*[\\/]|\.(exe|cmd|bat)$/gi, ""), args);
}
/** Whether a pattern that fits a command says all that it does: one that only looks answers for looking, and one that names no program for none. */
export function covers(pattern: string, ran: Ran, shell: Shell): boolean {
  if (!/[*?]/.test(pattern) || onlyLooks(ran, shell)) return true;
  // Choosing a different tool on the command line starts a program the rule didn't name.
  if (ran.name === "git" && ran.args.includes("difftool") && ran.args.some((arg) => /^(-[a-zA-Z]*x|--extcmd(?:=|$))/.test(arg))) {
    if (!/(?:^|\s)(?:-[a-zA-Z]*x|--extcmd)[=\s]?[^\s*?]+(?:\s|$)/.test(pattern)) return false;
  }
  // For sed the star is a script, and `p` is one that only prints.
  return ![ANYTHING, "p"].some((star) => onlyReads(asCommand(pattern, star), shell)) && (!starts(ran.name, ran.args) || namesWhatRuns(pattern));
}

/** Whether export, declare or typeset sets a name that changes what other commands mean, or defines a function or reference. */
const setsOwn = (args: string[]) =>
  args.some((arg) => {
    if (arg === "-p") return false;
    if (arg.startsWith("-")) return !/^-[xrilu]+$/.test(arg);
    const [, name] = /^([A-Za-z_]\w*)(?:\+?=|$)/.exec(arg) ?? [];
    return name === undefined || ENV_RUNS.test(name);
  });
/** Whether a command gives names another meaning for what comes after it. */
export const changesNames = ({ name, args, isInside }: Ran): boolean =>
  !isInside && (/^(source|\.)$/.test(name) || (/^(export|declare|typeset)$/i.test(name) && setsOwn(args)) || (/^(alias|hash|enable|function|filter|set-alias|new-alias|sal|nal)$/i.test(name) && args.some((arg) => !/^-[pfFrl]$/.test(arg))) || (name === "set" && args.some((arg) => /^-\w*[ak]|^(allexport|keyword)$/.test(arg))) || /^\$\{?env:/i.test(name) || (/^(set|new)-(item|content|variable)$|^(si|ni|sc|sv)$/i.test(name) && args.some((arg) => /^["']?(env|alias|function):/i.test(arg))));
