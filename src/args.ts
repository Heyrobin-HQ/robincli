/** The command line: one table of options for every command, checked before anything runs. */
import { parseArgs } from "node:util";
import { CliError, EXIT, type OutputMode } from "./output.ts";

export const EFFORTS = ["low", "medium", "high", "xhigh", "ultra"] as const;
export type Effort = (typeof EFFORTS)[number];

export const COMMANDS = ["login", "logout", "status", "models", "usage", "keys", "verify", "init", "config", "doctor", "update", "resume", "mcp", "apps", "help", "version"] as const;

export const EDIT_MODES = ["ask", "auto", "plan"] as const;
export type EditMode = (typeof EDIT_MODES)[number];
export type Command = (typeof COMMANDS)[number];

const OPTIONS = {
  help: { type: "boolean", short: "h" },
  version: { type: "boolean" },
  print: { type: "boolean", short: "p" },
  continue: { type: "boolean", short: "c" },
  model: { type: "string", short: "m" },
  effort: { type: "string" },
  private: { type: "boolean" },
  "no-web": { type: "boolean" },
  "max-steps": { type: "string" },
  output: { type: "string" },
  json: { type: "boolean" },
  "no-history": { type: "boolean" },
  pay: { type: "string" },
  server: { type: "string" },
  "no-browser": { type: "boolean" },
  "with-key": { type: "boolean" },
  yes: { type: "boolean", short: "y" },
  name: { type: "string" },
  limit: { type: "string" },
  days: { type: "string" },
  save: { type: "boolean" },
  range: { type: "string" },
  out: { type: "string" },
  edits: { type: "string" },
  "no-project": { type: "boolean" },
  "allow-edit": { type: "boolean" },
  "allow-run": { type: "string", multiple: true },
  "allow-tool": { type: "string", multiple: true },
  env: { type: "string", multiple: true },
} as const;

export interface Args {
  command: Command | null;
  /** What follows the command, or the prompt when there is no command. */
  rest: string[];
  help: boolean;
  version: boolean;
  print: boolean;
  continue: boolean;
  model?: string;
  effort?: Effort;
  private: boolean;
  web: boolean;
  maxSteps?: number;
  output: OutputMode;
  history: boolean;
  payWithCredit: boolean;
  server?: string;
  browser: boolean;
  withKey: boolean;
  yes: boolean;
  name?: string;
  limit?: string;
  days?: 7 | 30 | 90;
  save: boolean;
  range?: string;
  out?: string;
  edits?: EditMode;
  project: boolean;
  /** One-shot only: edits inside the project without asking. */
  allowEdit: boolean;
  /** One-shot only: these exact command lines run without asking. */
  allowRun: string[];
  /** One-shot only: these local MCP tools (`server/tool`) run without asking. */
  allowTools: string[];
  /** heyrobin mcp add: the server's environment, NAME=value each. */
  env: string[];
}

export function parse(argv: string[]): Args {
  let parsed: ReturnType<typeof parseArgs<{ args: string[]; options: typeof OPTIONS; allowPositionals: true; strict: true }>>;
  try {
    parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
  } catch (error) {
    throw new CliError(`${error instanceof Error ? error.message : String(error)}\nRun heyrobin --help for the options.`, EXIT.usage);
  }
  const { values, positionals } = parsed;
  // A command counts only as the first word typed, so `heyrobin -- status` sends "status" as a prompt.
  const first = argv[0];
  const command = first !== undefined && (COMMANDS as readonly string[]).includes(first) && positionals[0] === first ? (first as Command) : null;
  const rest = command ? positionals.slice(1) : positionals;

  const output = values.json ? "json" : (values.output ?? "text");
  if (output !== "text" && output !== "json" && output !== "stream-json") throw new CliError("--output takes text, json or stream-json.", EXIT.usage);
  if (values.effort !== undefined && !(EFFORTS as readonly string[]).includes(values.effort)) throw new CliError(`--effort takes ${EFFORTS.join(", ")}.`, EXIT.usage);
  if (values.pay !== undefined && values.pay !== "credit") throw new CliError("--pay takes credit.", EXIT.usage);
  let maxSteps: number | undefined;
  if (values["max-steps"] !== undefined) {
    maxSteps = Number(values["max-steps"]);
    if (!Number.isInteger(maxSteps) || maxSteps < 1 || maxSteps > 100) throw new CliError("--max-steps takes a whole number from 1 to 100.", EXIT.usage);
  }
  let days: 7 | 30 | 90 | undefined;
  if (values.days !== undefined) {
    const n = Number(values.days);
    if (n !== 7 && n !== 30 && n !== 90) throw new CliError("--days takes 7, 30 or 90.", EXIT.usage);
    days = n;
  }
  if (values.limit !== undefined && !/^\d{1,4}(\.\d{1,2})?$/.test(values.limit)) throw new CliError("--limit takes dollars, such as 5 or 2.50.", EXIT.usage);
  if (values.model !== undefined && !/^[A-Za-z0-9._:/@+-]{1,160}$/.test(values.model)) throw new CliError("That is not a model id. Run heyrobin models to see them.", EXIT.usage);
  if (values.edits !== undefined && !(EDIT_MODES as readonly string[]).includes(values.edits)) throw new CliError(`--edits takes ${EDIT_MODES.join(", ")}.`, EXIT.usage);
  const allowRun = (values["allow-run"] ?? []).map((command) => command.trim());
  if (allowRun.some((command) => !command || command.length > 2_000 || /[\r\n]/.test(command))) throw new CliError("--allow-run takes one command line, exactly as it will run.", EXIT.usage);
  const allowTools = (values["allow-tool"] ?? []).map((tool) => tool.trim());
  if (allowTools.some((tool) => !/^[a-z0-9][a-z0-9-]{0,23}\/[^\s/]{1,128}$/.test(tool))) throw new CliError("--allow-tool takes server/tool, as heyrobin mcp check lists them.", EXIT.usage);
  const allowing = values["allow-edit"] || allowRun.length > 0 || allowTools.length > 0;
  if (allowing && !values.print && command !== "init") throw new CliError("--allow-edit, --allow-run and --allow-tool are for one-shot runs (-p). In a session, HeyRobin asks.", EXIT.usage);
  if (allowing && values["no-project"]) throw new CliError("--no-project turns off the project tools that --allow-edit, --allow-run and --allow-tool allow.", EXIT.usage);
  if (values.env?.length && command !== "mcp") throw new CliError("--env is for heyrobin mcp add.", EXIT.usage);

  return {
    command,
    rest,
    help: values.help ?? false,
    version: values.version ?? false,
    print: values.print ?? false,
    continue: values.continue ?? false,
    ...(values.model !== undefined ? { model: values.model } : {}),
    ...(values.effort !== undefined ? { effort: values.effort as Effort } : {}),
    private: values.private ?? false,
    web: !(values["no-web"] ?? false),
    ...(maxSteps !== undefined ? { maxSteps } : {}),
    output,
    history: !(values["no-history"] ?? false),
    payWithCredit: values.pay === "credit",
    ...(values.server !== undefined ? { server: values.server } : {}),
    browser: !(values["no-browser"] ?? false),
    withKey: values["with-key"] ?? false,
    yes: values.yes ?? false,
    ...(values.name !== undefined ? { name: values.name } : {}),
    ...(values.limit !== undefined ? { limit: values.limit } : {}),
    ...(days !== undefined ? { days } : {}),
    save: values.save ?? false,
    ...(values.range !== undefined ? { range: values.range } : {}),
    ...(values.out !== undefined ? { out: values.out } : {}),
    ...(values.edits !== undefined ? { edits: values.edits as EditMode } : {}),
    project: !(values["no-project"] ?? false),
    allowEdit: values["allow-edit"] ?? false,
    allowRun: [...new Set(allowRun)],
    allowTools: [...new Set(allowTools)],
    env: values.env ?? [],
  };
}
