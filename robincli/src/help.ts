/** Each page fits beside the command that opened it. No sign-in or settings lookup is needed. */
import { CALLED } from "./called.ts";

const pages: Record<string, string[]> = {
  acp: [
    "Use RobinCLI in an ACP editor.",
    "acp       start the agent",
    "login     sign in from here",
    "status    check the account",
  ],
  login: [
    "Sign in to HeyRobin in your browser.",
    "login              open the sign-in page",
    "status             check which account is in use",
    "logout             sign out on this computer",
  ],
  logout: [
    "Sign out of HeyRobin on this computer.",
    "logout             end the saved sign-in",
    "status             check your account",
    "login              sign in again",
  ],
  status: [
    "Check your account and credit.",
    "status             check the current account",
    "status --json      read the account from a script",
    "usage              see what you spent",
  ],
  usage: [
    "See your plan, credit and spending.",
    "usage              show the past seven days",
    "usage --range 30d  show the past thirty days",
    "usage --json       read usage from a script",
  ],
  keys: [
    "Manage your HeyRobin API keys.",
    "keys list                 see names and ids",
    "keys create --name <name>  make a key",
    "keys create --save        keep the new key on this computer",
    "keys revoke <id>          stop a key from working",
  ],
  models: [
    "Find a model by name and price.",
    "models             list models",
    "models --private   list Private models",
    "-m <name>          start a chat with this model",
  ],
  apps: [
    "Manage the apps connected to HeyRobin.",
    "apps                  list apps",
    "apps connect <name>   connect an app",
    "apps on <name>        turn an app on",
    "apps off <name>       turn an app off",
  ],
  setup: [
    "Use HeyRobin from another coding tool.",
    "setup status              see which tools use HeyRobin",
    "setup claude-code         set up Claude Code",
    "setup codex               set up Codex",
    "setup uninstall <tool>    restore its settings and revoke its key",
  ],
  config: [
    "Choose the server or the Private model.",
    "config list                     see current settings",
    "config path                     find the settings file",
    "config get <name>               read server or privateModel",
    "config set <name> <value>       save a value",
    "config unset <name>             use the default again",
  ],
  doctor: [
    "Check your account, tools and rules.",
    "doctor             see what needs attention",
    "doctor --json      read the checks from a script",
    "status             check the account alone",
  ],
  verify: [
    "Check the proof behind Private.",
    "verify             check the providers",
    "verify near        check NEAR",
    "verify phala       check Phala",
  ],
  private: [
    "Private chats stay out of history.",
    "private                     open a chat",
    "private -m <name>           choose a Private model",
    "private -p \"question\"       answer once and exit",
    "models --private            find a model",
    "verify                      check the proof for Private",
  ],
  pr: [
    "Open a pull request in its own checkout.",
    "pr <number>         check out the pull request",
    "pr <number> --plan  open it in Plan mode",
    "-w <name>           work in a second checkout",
  ],
  resume: [
    "Continue a saved chat.",
    "resume             pick a chat",
    "-r                 open the same list",
    "-c                 continue the last chat here",
    "-s <id>            open a chat by the first letters of its id",
  ],
  update: [
    "Get the newest version of RobinCLI.",
    "update             check for a new version and install it",
    "--version          check which version is running",
    "doctor             check your setup",
  ],
  uninstall: [
    "Remove RobinCLI. Keep ~/.robincode.",
    "uninstall          see what stays and choose whether to go on",
    "uninstall --force  remove without a question",
    "logout             sign out first if you want to",
  ],
  version: [
    "Check your version of RobinCLI.",
    "--version          print the version",
    "-v                 print the same number",
    "update             get the newest version",
  ],
  help: [
    "Find a command or see how to use it.",
    "--help             list commands and options",
    "<command> --help   see one command",
    "keys --help        see how to manage API keys",
  ],
};

const small = `RobinCLI
  ${CALLED} [question]   start here
  -c continue   -r chats   -s <id> open
  -w <name>          second checkout
  pr <number>        pull request
  --trust            trust once
  --plan | --auto    plan or act
  -m, --model <name> choose a model
  --effort <level>   thinking effort

  -p "question"      answer once
  -f <path>          file or picture
  --json             one event per line
  --no-session       skip history
  Exit 0 ok 1 fail 2 use 4 sign in/pay 5 ask

  ${CALLED} private | models | keys
  ${CALLED} login | logout | status | usage
  ${CALLED} apps | mcp | acp
  ${CALLED} setup | config | doctor | verify
  ${CALLED} update | uninstall | --version
  ${CALLED} <command> --help`;

export function about(topic?: string, columns = Infinity): string {
  if (!topic) return small;
  const [title, ...lines] = pages[topic] ?? pages.help!;
  const rows = lines.map((line) => `  ${CALLED} ${line}`);
  const narrow = rows.some((line) => line.length > columns);
  return [title, ...rows.map((line) => narrow ? line.trimStart().split(/  +/)[0] : line)].join("\n");
}
