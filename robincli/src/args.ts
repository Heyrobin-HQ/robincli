/** Reads the command line, and turns what starts a chat into arguments for Pi. */
import { parseArgs } from "node:util";
import { CliError, EXIT } from "../../cli/src/output.ts";
import { CALLED } from "./called.ts";
import type { Level } from "./models/defaults.ts";
import { editDistance } from "./tools/similar.ts";
import type { Mode } from "./tools/safety.ts";

export const HELP = `RobinCLI, a coding agent in your terminal.
  ${CALLED} [question]         start in this folder
  ${CALLED} -c | -r | -s <id>  continue here, pick a chat or open one by id
  ${CALLED} -w <name> | pr <n> work in a second checkout or on a pull request
  ${CALLED} --trust            trust this folder for this run
  ${CALLED} --plan | --auto    plan a change or let me make it
  ${CALLED} -m, --model <name> choose a model
  ${CALLED} --effort <level>   set how much I think

  ${CALLED} -p "question"      answer once and exit, reading any pipe first
  ${CALLED} -f <path>          attach a file or picture, repeat for more
  ${CALLED} --json             write one JSON event per line
  ${CALLED} --no-session       leave this chat out of history
  Exit 0 done, 1 failed, 2 wrong use, 4 sign in or pay, 5 needs your yes

  ${CALLED} private            start a Private chat
  ${CALLED} login | logout     sign in or out
  ${CALLED} status | usage     see your account and spending
  ${CALLED} models | keys      see prices or manage API keys
  ${CALLED} apps | mcp | acp   manage apps and servers or connect an editor
  ${CALLED} setup | config     set up other tools or change settings
  ${CALLED} doctor | verify    check this setup or the proof for Private
  ${CALLED} update | uninstall   ${CALLED} --version   ${CALLED} <command> --help`;

export type Parsed =
  | { command: "acp" }
  | { command: "login" }
  | { command: "logout" }
  | { command: "update" }
  | { command: "uninstall"; force: boolean }
  | { command: "version" }
  | { command: "help"; topic?: string }
  /** What the starter asks a downloaded version before it trusts it: does the whole program load? */
  | { command: "selfcheck" }
  /** What the account can do besides, and the Private chat. `argv` is for the program that has always done these (cli/src/main.ts). */
  | { command: "account"; argv: string[] }
  /** Managing MCP servers in ~/.robincode/agent/mcp.json and .robincode/mcp.json. */
  | { command: "mcp"; argv: string[] }
  /** `print`: one answer for a script, with nobody there to sign in or to say yes. */
  | {
      command: "chat";
      print: boolean;
      json?: true;
      explicitMode?: true;
      model?: string;
      effort?: Level;
      mode?: Mode;
      files?: string[];
      noSession?: true;
      worktree?: string;
      /** Pull request number to open in its own checkout (`robin pr 123`). */
      pr?: string;
      /** Begin with the list of past chats. */
      resume?: true;
      /** The person knows this folder, for this run. */
      trust?: true;
      args: string[];
    };

/** The commands of a chat that the command line has no own use for. One such word alone is not sent to a model. */
export const IN_A_CHAT = new Set("undo redo diff review jobs bg tasks btw mcps model effort thinking new clear sessions continue fork rename compact summarize copy cost permissions rules allowed-tools theme themes look robin bird trust close exit quit".split(" "));
const COMMANDS = new Set(["login", "logout", "update", "acp"] as const);
type Command = typeof COMMANDS extends Set<infer Name> ? Name : never;
const isCommand = (word: string | undefined): word is Command => COMMANDS.has(word as Command);

/** The heyrobin command's own commands, and the words that follow them. */
const ACCOUNT: Record<string, string[]> = {
  status: [],
  usage: [],
  models: [],
  doctor: [],
  verify: ["phala", "near"],
  keys: ["list", "create", "revoke"],
  apps: ["list", "connect", "on", "off"],
  config: ["get", "set", "unset", "list", "path"],
  setup: ["claude-code", "claude", "codex", "uninstall", "remove", "status"],
  private: [],
};
/** What it had for its own agent. Here the agent is another one, and has no need of it. */
const GONE: Record<string, { words: string[]; why: string }> = {
  init: { words: [], why: "RobinCLI reads AGENTS.md and CLAUDE.md. If this folder has none, ask for one in a chat." },
};
const MCP_WORDS = ["list", "add", "remove", "login", "logout", "help"];

/** What one gets with a command that is a single word, for whoever has typed nearly that. */
const GIVES: Record<string, string> = {
  login: "login signs you in",
  logout: "logout signs you out",
  update: "update gets the newest version",
  uninstall: "uninstall removes the installed program",
  private: "private opens a Private chat",
  resume: "resume shows your past chats",
  status: "status says who is signed in",
  usage: "usage shows what you spent",
  keys: "keys shows your API keys",
  models: "models shows every model and its price",
  apps: "apps shows your connected apps",
  mcp: "mcp manages your MCP servers",
  setup: "setup brings HeyRobin to Claude Code and Codex",
  verify: "verify shows the proof behind Private",
  doctor: "doctor checks your setup",
  help: "--help shows what there is",
  version: "--version says which one you have",
};

/** Whether `rest` can belong to a command. People also write a message without quotes: "status of the build?" is one. */
const belongs = (rest: string[], words: string[], most = 1) => rest.length <= most || words.includes(rest[0]!) || rest.some((word) => word.startsWith("-"));

const EFFORTS: Readonly<Record<string, Level>> = {
  off: "none",
  none: "none",
  minimal: "minimal",
  low: "low",
  medium: "medium",
  high: "high",
  xhigh: "xhigh",
  max: "max",
};

/** Most are known from other agents, so they work here too. Help leaves them out: nobody needs them to start. */
const OPTIONS = {
  version: { type: "boolean", short: "v" },
  help: { type: "boolean", short: "h" },
  print: { type: "boolean", short: "p" },
  resume: { type: "boolean", short: "r" },
  continue: { type: "boolean", short: "c" },
  trust: { type: "boolean" },
  worktree: { type: "string", short: "w" },
  model: { type: "string", short: "m" },
  effort: { type: "string" },
  file: { type: "string", short: "f", multiple: true },
  plan: { type: "boolean" },
  auto: { type: "boolean" },
  json: { type: "boolean" },
  "no-session": { type: "boolean" },
  // Pi names this one when a chat ends, to open it again.
  session: { type: "string", short: "s" },
  mode: { type: "string" },
} as const;

function read(argv: string[]) {
  // A list or front matter begins with a dash and is a question all the same: no option has a space before its value.
  const texts: string[] = [];
  const masked = argv.map((word) => (/^-[^=]*\s/.test(word) ? `\0${texts.push(word) - 1}` : word));
  try {
    const { values, positionals } = parseArgs({ args: masked, options: OPTIONS, allowPositionals: true });
    const original = (word: string) => word.startsWith("\0") ? texts[Number(word.slice(1))]! : word;
    // A filename or a session path may start with the very same dash and space.
    if (values.file) values.file = values.file.map(original);
    for (const name of ["session", "worktree", "model", "effort", "mode"] as const) {
      const value = values[name];
      if (value !== undefined) values[name] = original(value);
    }
    return { values, positionals: positionals.map(original) };
  } catch (error) {
    const { code, message } = error as NodeJS.ErrnoException;
    const names = message.match(/--?[\w-]+/g) ?? [];
    const word = names.find((name) => argv.includes(name)) ?? names[0] ?? "This option";
    const why = code === "ERR_PARSE_ARGS_UNKNOWN_OPTION" ? `There is no ${word}. ${CALLED} --help shows what there is.` : `${word} ${message.includes("not take") ? "takes no" : "needs a"} value.`;
    throw new CliError(why, EXIT.usage);
  }
}

export function parse(argv: string[]): Parsed {
  const [first] = argv;
  if (argv.length === 1 && isCommand(first)) return { command: first };
  if (first === "--selfcheck") return { command: "selfcheck" };
  const rest = argv.slice(1);
  if (first === "mcp" && belongs(rest, MCP_WORDS)) return { command: "mcp", argv: rest };
  if (first && (rest.includes("--help") || rest.includes("-h")) && !rest.includes("--") &&
      (isCommand(first) || Object.hasOwn(ACCOUNT, first) || ["pr", "resume", "version", "help", "uninstall"].includes(first))) return { command: "help", topic: first };
  let pr: string | undefined;
  let chatArgv = argv;
  if (first === "pr") {
    if (/^-\d/.test(rest[0] ?? "")) throw new CliError(`Use ${CALLED} pr <number>.`, EXIT.usage);
    chatArgv = rest;
  } else if (first !== undefined && !rest.includes("--help") && !rest.includes("-h")) {
    if (first === "uninstall" && belongs(rest, [], 0)) {
      if (rest.length && (rest.length !== 1 || rest[0] !== "--force")) throw new CliError(`Use ${CALLED} uninstall or ${CALLED} uninstall --force.`, EXIT.usage);
      return { command: "uninstall", force: rest.length === 1 };
    }
    const words = Object.hasOwn(ACCOUNT, first) ? ACCOUNT[first] : undefined;
    if (words && belongs(rest, words)) return { command: "account", argv: first === "private" ? ["--private", ...rest] : argv };
    const gone = Object.hasOwn(GONE, first) ? GONE[first] : undefined;
    if (gone && belongs(rest, gone.words, 0)) throw new CliError(gone.why, EXIT.usage);
    if (first === "resume" && !rest.length) return parse(["--resume"]);
    if (!rest.length && (first === "help" || first === "version")) return { command: first };
    if (!rest.length && IN_A_CHAT.has(first)) throw new CliError(`/${first} works inside a chat. ${CALLED} starts one.`, EXIT.usage);
    const meant = rest.length ? undefined : Object.keys(GIVES).find((name) => editDistance(first, name) === 1);
    if (meant) throw new CliError(`There is no ${first}. ${CALLED} ${GIVES[meant]}.`, EXIT.usage);
  }
  const { values, positionals: rawPositionals } = read(chatArgv);
  if (values.version) return { command: "version" };
  if (values.help) return { command: "help", ...(first === "pr" ? { topic: "pr" } : {}) };
  let positionals = rawPositionals;
  if (first === "pr") {
    const [rawPr, ...afterPr] = rawPositionals;
    if (!rawPr || !/^[1-9]\d{0,9}$/.test(rawPr)) throw new CliError(`Use ${CALLED} pr <number>.`, EXIT.usage);
    pr = rawPr;
    positionals = afterPr;
  }
  const { print = false, resume, trust, model, effort, file, plan, auto, json, "no-session": noSession, session, mode, worktree } = values;
  if (pr && worktree !== undefined) throw new CliError("Choose one of pr or -w.", EXIT.usage);
  if (pr && (resume || values.continue || session !== undefined)) throw new CliError("Open a pull request without -c, -r or -s.", EXIT.usage);
  if (worktree !== undefined && !worktree.trim()) throw new CliError("Give the branch a name.", EXIT.usage);
  if (model !== undefined && !model.trim()) throw new CliError("--model needs a value.", EXIT.usage);
  if (plan && auto) throw new CliError("Choose one of --plan or --auto.", EXIT.usage);
  if (mode !== undefined && mode !== "text" && mode !== "json" && mode !== "rpc") {
    throw new CliError(`Invalid mode "${mode}". Choose text, json or rpc.`, EXIT.usage);
  }
  if (json && mode !== undefined && mode !== "json") throw new CliError("Choose one of --json or --mode.", EXIT.usage);
  let parsedEffort: Level | undefined;
  if (effort !== undefined) {
    const key = effort.trim().toLowerCase();
    if (!Object.hasOwn(EFFORTS, key)) throw new CliError("Choose an effort: off, minimal, low, medium, high, xhigh or max.", EXIT.usage);
    parsedEffort = EFFORTS[key];
  }
  const files = file?.length ? file : undefined;
  if (files?.some((item) => !item.trim())) throw new CliError("-f needs a file path.", EXIT.usage);
  if (mode === "rpc" && (files || print || resume)) throw new CliError("Use -f, -p or -r outside RPC mode.", EXIT.usage);
  const isJson = Boolean(json || mode === "json");
  const isPrint = Boolean(print || isJson || mode === "text" || files);
  // Here --resume opens a list to pick from, so the id after it would be taken for the question.
  if (print && resume) throw new CliError("Use --continue or --session <id> with -p.", EXIT.usage);
  if (isJson && resume) throw new CliError("Use --continue or --session <id> with --json.", EXIT.usage);
  if (isPrint && resume) throw new CliError("Use --continue or --session <id> in a script.", EXIT.usage);
  if (session !== undefined && !session.trim()) throw new CliError("Give the first letters of a chat id.", EXIT.usage);
  if ([resume, values.continue, session].filter(Boolean).length > 1) throw new CliError("Choose one of -c, -r or -s.", EXIT.usage);
  if (noSession && (resume || values.continue || session)) throw new CliError("Choose --no-session alone, without -c, -r or -s.", EXIT.usage);
  const passMode = mode && mode !== "json" ? ["--mode", mode] : [];
  const flags = [
    ...(isPrint ? ["--print"] : []),
    ...(values.continue ? ["--continue"] : []),
    ...(session ? ["--session", session] : []),
    ...(noSession ? ["--no-session"] : []),
    ...passMode,
  ];
  // Behind "--" a message is never taken for one of Pi's own commands, such as install. Words without quotes are one message.
  // Pi takes a word that begins with @ for a file to put in, even there, and so the whole sentence for its name. In a chat
  // it is only words, and the model reads what it needs. In a script, leading / is literal too. The space keeps it words.
  const message = positionals.join(" ");
  const said = message.startsWith("@") || (isPrint && message.startsWith("/")) ? ` ${message}` : message;
  const chatMode: Mode | undefined = plan ? "plan" : auto ? "auto" : undefined;
  return {
    command: "chat",
    // The older explicit event mode waits for jobs the model starts. Only
    // a one-answer request (-p or --json) removes that tool.
    print: isPrint && (mode !== "json" || Boolean(print || json)),
    ...(isJson ? { json: true as const } : {}),
    ...(mode !== undefined ? { explicitMode: true as const } : {}),
    ...(model ? { model } : {}),
    ...(parsedEffort ? { effort: parsedEffort } : {}),
    ...(chatMode ? { mode: chatMode } : {}),
    ...(files ? { files } : {}),
    ...(noSession ? { noSession: true as const } : {}),
    ...(worktree ? { worktree } : {}),
    ...(pr ? { pr } : {}),
    ...(resume ? { resume } : {}),
    ...(trust ? { trust } : {}),
    args: positionals.length ? [...flags, "--", said] : flags,
  };
}

const NON_SCRIPT_COMMANDS = new Set([
  "mcp", "acp", "uninstall", "login", "logout", "update", "help", "version", "resume", "--selfcheck",
  "status", "usage", "models", "doctor", "verify", "keys", "apps", "config", "setup", "private",
]);

/** Fast pre-parse check so pre-start errors in `--json` script runs also emit a clean NDJSON error event. */
export function wantsJsonScript(argv: readonly string[]): boolean {
  const first = argv[0];
  if (first && NON_SCRIPT_COMMANDS.has(first)) return false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--") break;
    if (arg === "--help" || arg === "-h" || arg === "--version" || arg === "-v") return false;
    if (arg === "--json") return true;
    if (arg === "--mode" && argv[i + 1] === "json") return true;
    if (arg === "--mode=json") return true;
  }
  return false;
}
