/**
 * Commands that outlast their turn: pi-background 0.4.19 by Pringled (MIT, licences/pi-background.txt).
 * The build adapter supplies a log, job observer and the right shell. A command still running after two minutes goes on as a job, the agent is told
 * when a job ends, Ctrl+B moves one sooner, and closing RobinCLI ends them all. A script waits only for what the model
 * started itself, ten minutes in all: a command that merely overran ends with the answer. Here it also gets our words,
 * because its own take 1,300 tokens, more than our whole budget, and it learns that Esc means stop.
 */
import type { BashOperations, ExtensionAPI, ExtensionContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import background from "pi-background/extensions/background.ts";
import { alias, requireArgs } from "../tools/oppi.ts";
import type { Outputs } from "../tools/outputs.ts";
import type { Secrets } from "../tools/secrets.ts";
import { plain } from "../tools/shell.ts";
import type { Shells } from "../tools/shells.ts";
import { IN_ORDER } from "./files.ts";
import { drawReport, honest, jobCommands } from "./reports.ts";
import { cleanCommand, JobsRegistry, logIdentity, WakeDeduper } from "./jobs.ts";
import { leftOnEsc, powerShellOperations, type ShellTool } from "./shell.ts";
import type { Files } from "./undo.ts";

/** What the model started in the background holds a script back this long, in all. */
const WAIT_ALL = 10 * 60_000;
/** pi-background reads 0 minutes as no limit, so this is how to say that there is no wait. */
const NO_WAIT = 1e-9;
/** Its word on a command that overran, and what holds in a script instead. */
const WILL_HEAR = "You will be notified when it exits; check it with bg_status, or stop it with bg_kill if it shouldn't take this long.";
const ENDS_WITH_ANSWER = "Your final answer ends it. If you need its result, wait with sleep and look with bg_status before you answer.";

/** What a new chat put an end to. The person hears it there, because this one's screen is gone by then. */
const ended: string[] = [];

const text = (description?: string) => ({ type: "string", ...(description ? { description } : {}) });
const takes = (properties: object, required: string[] = []) => ({ type: "object", properties, required });
const WORDS: Record<string, { description: string; parameters: object }> = {
  bash: {
    description: "Run a command in a new Bash in the project folder. Returns its output and exit code. Long output is cut to its last 50 KB, and all of it is in a file.",
    parameters: takes({ command: text(), timeout: { type: "number", description: "Seconds to wait, 120 at most. After that the command goes on in the background and you are told when it ends." } }, ["command"]),
  },
  bg_run: {
    description: "Start a server or a long job in the background. You are told when it ends, so never wait or poll for it. It stops when RobinCLI closes or a new chat begins.",
    parameters: takes({ command: text(), wake_on: text("Regular expression. Also tells you about matching output, such as a server being ready") }, ["command"]),
  },
  bg_status: { description: "Show the background jobs, or the newest output of one.", parameters: takes({ id: text() }) },
  bg_kill: { description: "Stop a background job.", parameters: takes({ id: text() }, ["id"]) },
};

/** pi-background exposes each command at start and after closing its log (scripts/build.mjs). */
type BackgroundJob = {
  id: string;
  command: string;
  log: string;
  started: number;
  ended?: number;
  exitCode?: number | null;
  status: "running" | "exited" | "failed" | "killed";
  controller: AbortController;
};
type JobOptions = {
  shell?: ShellTool;
  registry?: JobsRegistry;
  openJob?: (ctx: ExtensionContext, id: string) => void;
};

/** `print`: one answer for a script. `isAsked`: it is asked for as text, with -p or through a pipe, where the model starts no jobs of its own. */
export const jobs = (print: boolean, shells: Shells, keys: Secrets, disk: Files, { openLog }: Pick<Outputs, "openLog">, isAsked = print, { shell = "bash", registry = new JobsRegistry(), openJob }: JobOptions = {}) => (pi: ExtensionAPI): void => {
  /** The person pressed Esc. A job that ends after that is noted, and starts no new work. */
  let halted = false;
  /** This chat is left. A job that ends in the same moment has nobody to tell, and Pi would end the program for the try, or for a look at its settings. */
  let isOver = false;
  const deduper = new WakeDeduper();
  // Pi makes a deep copy on every read. The widget asks several times
  // per frame, but the shell and key settings belong to the session.
  let known: { background?: object; shellCommandPrefix?: string } | undefined;
  const byModel = new Set<string>();
  pi.on("session_start", (_event, ctx) => {
    isOver = false;
    known = undefined;
    registry.clear();
    byModel.clear();
    deduper.clear();
    const names = ended.splice(0).join(", ");
    if (names && ctx.hasUI) ctx.ui.notify(`I stopped what still ran for the last chat: ${names}`, "info");
  });
  pi.on("tool_call", ({ toolName, input }) => {
    if (toolName === "bg_kill") byModel.add(String((input as { id?: unknown }).id).trim().toLowerCase().replace(/^(\d+)$/, "bg$1"));
  });
  pi.on("before_agent_start", () => {
    halted = false;
  });
  /** The jobs the model started itself that have not ended, and until when a script waits for them. */
  const startedByModel = new Set<string>();
  let waitUntil: number | undefined;
  pi.on("input", () => {
    waitUntil = undefined;
  });
  // Before background() takes its own look at the same moment.
  pi.on("agent_before_settle", () => {
    if (startedByModel.size) waitUntil ??= Date.now() + WAIT_ALL;
  });
  pi.on("agent_settled", ({ aborted }) => {
    halted = aborted;
  });
  const ours: Partial<ExtensionAPI> & Pick<Outputs, "openLog"> & {
    powerShell?: BashOperations;
    job(job: BackgroundJob): void;
    fresh(id: string, lines: string[]): string[];
  } = {
    openLog,
    ...(shell === "powershell" ? { powerShell: powerShellOperations() } : {}),
    fresh: (id, lines) => lines.length ? deduper.take(id, lines) : lines,
    job(job) {
      if (isOver) return;
      const { id, started, controller } = job;
      if (job.status === "running") {
        const command = keys.hide(plain(cleanCommand(job.command, known?.shellCommandPrefix)));
        // Reports and bg_status use the same name. The operation has its own copy of the actual input.
        job.command = command;
        jobCommands.set(id, command);
        registry.add({
          kind: "command", id, command, label: command.replace(/\s+/g, " ").trim(), started,
          status: "running", log: job.log, identity: logIdentity(job.log),
          stop() {
            if (job.status !== "running" || controller.signal.aborted) return;
            controller.abort();
            this.status = "stopped";
            this.ended = Date.now();
            registry.notify();
          },
        });
        return;
      }
      startedByModel.delete(id);
      deduper.forget(id);
      void disk.ended(id);
      registry.update(id, (item) => {
        if (item.kind !== "command") return;
        item.ended = job.ended ?? Date.now();
        item.log = job.log;
        if (job.exitCode !== undefined) item.exitCode = job.exitCode;
        item.status = controller.signal.aborted || job.status === "killed" ? "stopped" : job.status === "exited" && job.exitCode === 0 ? "done" : "failed";
      });
    },
    registerCommand: (name, options) => {
      if (name !== "bg") pi.registerCommand(name, options);
    },
    on: ((event: string, handler: (...args: unknown[]) => unknown) => {
      if (event !== "input") return (pi.on as (event: string, listener: typeof handler) => void)(event, handler);
      pi.on("input", (event, ctx) => {
        const id = /^\/(bg\d+)$/i.exec(event.text.trim())?.[1]?.toLowerCase();
        if (!id || !ctx.hasUI || !openJob || !registry.get(id)) return { action: "continue" };
        openJob(ctx, id);
        return { action: "handled" };
      });
    }) as ExtensionAPI["on"],
    registerTool: ((tool: ToolDefinition) => {
      // What a script starts as a server has to outlive it, and a job does not. A server started with & does.
      if (tool.name === "bg_run" && isAsked) return;
      const bash = tool.name === "bash" && {
        name: shell,
        ...(shell === "powershell" ? {
          label: "PowerShell",
          description: "Run PowerShell in the project folder. Returns output and exit code.",
          parameters: takes({ command: text(), timeout: { type: "number", description: "Stop after this many seconds (up to 600). Without a limit, the command continues in the background after 120 seconds." } }, ["command"]),
        } : {}),
        prepareArguments: (args: unknown) => requireArgs(shell, alias(args, { cmd: "command", script: "command" }), { command: "string", timeout: "seconds" }, ["command"]) };
      const inScript = tool.name === "bash" && {
        execute: (async (...call) => {
          const result = await disk.around(call[4], (call[1] as { command: string }).command, () => leftOnEsc(tool.execute, shells)(...call), shell);
          if (call[4].mode !== "print" && call[4].mode !== "json") return result;
          return { ...result, content: result.content.map((part) => (part.type === "text" ? { ...part, text: part.text.replace(WILL_HEAR, ENDS_WITH_ANSWER) } : part)) };
        }) as ToolDefinition["execute"],
      };
      const asked = tool.name === "bg_run" && {
        execute: (async (...call) => {
          const result = await tool.execute(...call);
          const id = (result.details as { id?: string } | undefined)?.id;
          if (id && registry.get(id)?.status === "running") startedByModel.add(id);
          return result;
        }) as ToolDefinition["execute"],
      };
      pi.registerTool({ ...tool, ...WORDS[tool.name], ...bash, ...inScript, ...asked, ...(tool.name === "bash" ? IN_ORDER : {}), promptGuidelines: [] } as ToolDefinition);
    }) as ExtensionAPI["registerTool"],
    registerMessageRenderer: ((type: string) => pi.registerMessageRenderer(type, drawReport as never)) as ExtensionAPI["registerMessageRenderer"],
    // How long it waits for jobs before it lets a script end.
    getSettings: (() => {
      if (!isOver) known ??= pi.getSettings() as { background?: object };
      const minutes = startedByModel.size && waitUntil !== undefined ? Math.max(NO_WAIT, (waitUntil - Date.now()) / 60_000) : NO_WAIT;
      return { ...known, background: { ...known?.background, jobs: "off", exitWait: minutes } };
    }) as ExtensionAPI["getSettings"],
    sendMessage: ((message, options) => {
      // This also tells that a job was stopped.
      shells.end("killed");
      if (isOver) return;
      const told = honest(message, byModel);
      return pi.sendMessage({ ...told, content: keys.hideIn(told.content), details: keys.hideIn(told.details) }, { ...options, ...(halted ? { triggerTurn: false } : {}) });
    }) as ExtensionAPI["sendMessage"],
  };
  // What a script started with & is its result, such as a server, so that stays.
  pi.on("session_shutdown", async ({ reason }) => {
    isOver = true;
    const which = print ? "running" : "all";
    const active = registry.running().filter((item) => item.kind === "command");
    if (reason !== "quit") ended.push(...active.map((item) => item.label.slice(0, 80)));
    for (const item of active) item.stop();
    startedByModel.clear();
    registry.clear();
    deduper.clear();
    // A new chat begins while this one is left, so the screen goes on meanwhile.
    await shells.end(which);
    shells.close(which, reason !== "quit");
  });
  // Ctrl+C stops a script. Pi hears only the other two signals there, and on Linux and a Mac every command is in a group
  // of its own, which Ctrl+C does not reach.
  if (print) process.once("SIGINT", () => {
    for (const item of registry.running()) item.stop();
    shells.close("running");
    process.exit(130);
  });
  background(new Proxy(pi, { get: (target, name) => Reflect.get(name in ours ? ours : target, name) }));
};
