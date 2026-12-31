/** Running one turn on the chosen route, the project it may work in, and the one-shot command built on them. */
import type { AgentMessage, TurnOutcome } from "./agent-turn.ts";
import { runApiTurn } from "./api-turn.ts";
import type { Args, Effort } from "./args.ts";
import type { Settings } from "./config.ts";
import { expandMentions } from "./files.ts";
import type { Ctx } from "./http.ts";
import { clean } from "./io.ts";
import { CliError, EXIT, exitForCode, type RunResult } from "./output.ts";
import { LocalTools } from "./mcp/local.ts";
import { ProjectApprovals } from "./project/approvals.ts";
import { Checkpoints } from "./project/checkpoints.ts";
import { initPrompt, readRules } from "./project/instructions.ts";
import { Project } from "./project/project.ts";
import { Workspace, unsafeRoot } from "./project/workspace.ts";
import { runSealedOn } from "./private/turn.ts";
import { canAsk, terminalPrompter, turnHooks, type Prompter } from "./prompts.ts";
import { Renderer } from "./render.ts";
import { chooseRoute, type Route } from "./route.ts";
import { newSessionId, saveSession, titleOf } from "./sessions.ts";

export const MAX_STDIN_BYTES = 5 * 1024 * 1024;

export interface TurnOptions {
  effort: Effort;
  web: boolean;
  payWithCredit: boolean;
  maxSteps?: number;
}

const KEY_AGENT_REFUSED = "This server doesn't run the agent on an API key yet";

/** A turn on a key that the server would not run on the agent route: plain conversation on the public API, if it can be. */
async function keyFallback(ctx: Ctx, route: Extract<Route, { kind: "agent" }>, messages: AgentMessage[], project: Project | null, onEvent: (event: Record<string, unknown> & { type: string }) => void, renderer: Renderer, signal: AbortSignal): Promise<TurnOutcome> {
  const stop = (code: string, message: string): TurnOutcome => ({ messages: null, text: "", steps: 0, usage: { input: 0, output: 0 }, model: null, sources: [], error: { code, message, status: 0 }, stopped: null });
  if (project) return stop("agent_needs_session", `${KEY_AGENT_REFUSED}, so it can't work on files. Sign in with robin login, or run with --no-project.`);
  if (route.model === "auto") return stop("model_required", `${KEY_AGENT_REFUSED}. Pick a model with -m to answer without tools (robin models).`);
  return runApiTurn({ ctx, model: route.model, messages, signal }, onEvent).then((outcome) => {
    if (!outcome.error) renderer.line(`  ${KEY_AGENT_REFUSED}; answered without tools.`, "dim");
    return outcome;
  });
}

export async function runTurnOn(ctx: Ctx, route: Route, messages: AgentMessage[], options: TurnOptions, renderer: Renderer, prompter: Prompter | null, refused: RunResult["refused"], signal: AbortSignal, project: Project | null = null): Promise<TurnOutcome> {
  const hooks = turnHooks(renderer, prompter, refused);
  let outcome: TurnOutcome;
  if (route.kind === "agent" && route.fallback) {
    outcome = await keyFallback(ctx, route, messages, project, hooks.onEvent, renderer, signal);
  } else if (route.kind === "agent") {
    const { agent } = ctx.app;
    if (!agent) throw new CliError("Only a Private conversation runs here. Start it with robin private.", EXIT.usage);
    const turn = (work: Awaited<ReturnType<Project["work"]>> | undefined) => agent(
      { ctx, auth: route.auth, model: route.model, effort: options.effort, web: options.web, connectors: route.connectors, messages, payWithCredit: options.payWithCredit, signal, ...(options.maxSteps !== undefined ? { maxSteps: options.maxSteps } : {}), ...(work ? { work } : {}) },
      { ...hooks, ...(project ? { clientTool: project.hook(renderer, prompter, refused) } : {}) },
    );
    const work = project ? await project.work() : undefined;
    outcome = await turn(work);
    // An older server takes no declared tools and refuses the request as malformed before anything runs.
    if (work?.tools?.length && project?.local && outcome.error?.status === 400 && outcome.error.code === "invalid_request" && !outcome.messages) {
      project.local.refused = true;
      renderer.line("  This server doesn't take local tools yet; working without them.", "yellow");
      outcome = await turn(await project.work());
    }
    // An older server takes no key on the agent route: it stops the request at its Origin check, before admission.
    if (route.auth === "key" && outcome.error?.status === 403 && outcome.error.code === "forbidden_origin" && !outcome.messages) {
      route.fallback = true;
      outcome = await keyFallback(ctx, route, messages, project, hooks.onEvent, renderer, signal);
    }
  } else if (route.kind === "sealed") {
    outcome = await runSealedOn(ctx, route, messages, options.payWithCredit, hooks.onEvent, signal);
  } else {
    outcome = await runApiTurn({ ctx, model: route.model, messages, signal }, hooks.onEvent);
  }
  if (outcome.error && route.kind !== "api" && outcome.error.code === "allowance_used") {
    renderer.line("  Your plan's allowance is used up. Run the same again with --pay credit to use your credit.", "yellow");
  }
  return outcome;
}

const needsYes = (refused: RunResult["refused"]) => refused.some((item) => item.kind === "approval" || item.kind === "tool");

/** Whether this route's conversations stay off disk: a Private conversation is never saved. */
export const unsaved = (route: Route) => route.kind === "sealed" || (route.kind === "api" && route.private !== null);

function privateOf(outcome: TurnOutcome, route: Route): RunResult["private"] {
  if (route.kind === "api") return route.private;
  if (route.kind !== "sealed") return null;
  return { level: "sealed", verification: "checked_on_this_machine", provider: route.provider, model: route.upstream, verified: outcome.sealed?.verified === true, checks: outcome.sealed?.checks ?? [] };
}

export function resultOf(outcome: TurnOutcome, route: Route, refused: RunResult["refused"], session: string | null, project: Project | null = null): RunResult {
  return {
    v: 1,
    ok: !outcome.error && !outcome.stopped && !needsYes(refused),
    text: outcome.text,
    model: outcome.model ?? route.model,
    steps: outcome.steps,
    usage: { input_tokens: outcome.usage.input, output_tokens: outcome.usage.output },
    sources: outcome.sources,
    refused,
    private: privateOf(outcome, route),
    session,
    changes: project ? project.changes() : [],
    ...(outcome.error ? { error: { code: outcome.error.code, message: outcome.error.message } } : {}),
  };
}

export function exitOf(outcome: TurnOutcome, refused: RunResult["refused"]): number {
  if (outcome.error) return exitForCode(outcome.error.code, outcome.error.status);
  if (needsYes(refused)) return EXIT.needsApproval;
  if (outcome.stopped) return EXIT.failed;
  return EXIT.ok;
}

/**
 * The project for this folder, or null for a conversation only: project tools need the agent route, a folder that is
 * not a drive root or the home folder, and the person's trust in it. A folder is trusted once, at a terminal; a
 * one-shot that allows edits or commands with flags is trusted for that run only.
 */
export async function openProject(ctx: Ctx, args: Args, route: Route, renderer: Renderer, prompter: Prompter | null, checkpoints: Checkpoints): Promise<Project | null> {
  const flagged = args.allowEdit || args.allowRun.length > 0 || args.allowTools.length > 0;
  if (!args.project) return null;
  if (route.kind !== "agent") {
    if (flagged && route.kind === "sealed") throw new CliError("Project tools don't run in Private mode: they would send files outside the enclave.", EXIT.usage);
    if (flagged) throw new CliError("Project tools run on a signed-in session or an API key. Run robin login.", EXIT.auth);
    return null;
  }
  let ws: Workspace;
  try {
    ws = await Workspace.open(ctx.io.cwd);
  } catch {
    renderer.line("  Project tools are off: this folder can't be read.", "yellow");
    return null;
  }
  const unsafe = unsafeRoot(ws.root);
  if (unsafe) {
    if (flagged) throw new CliError(`HeyRobin won't work on ${ws.root} as a project: ${unsafe}. Run it in a project folder.`, EXIT.usage);
    renderer.line(`  Project tools are off here because ${unsafe}. Run robin in a project folder to work on files.`, "dim");
    return null;
  }
  const approvals = await ProjectApprovals.load(ctx.io);
  if (!approvals.isTrusted(ws.id) && !flagged) {
    if (!prompter) {
      renderer.line(`  ${clean(ws.root)} isn't trusted yet, so HeyRobin worked without project tools. Run robin there once and answer yes.`, "dim");
      return null;
    }
    renderer.endLine();
    const about = `HeyRobin can read the files in ${clean(ws.root)} and, with your yes, change them and run commands there.`;
    if (!prompter.rich) renderer.line(`  ${about}`, "cyan");
    const answer = await prompter.choose("Trust this folder?", [{ key: "y", label: "yes", long: "Yes, work on the files here", aliases: ["yes"] }, { key: "n", label: "conversation only", long: "No, conversation only", aliases: ["no"] }], { indent: "  ", title: "Do you trust the files in this folder?", detail: [clean(ws.root), "HeyRobin can read them and, with your yes, change them and run commands here."] });
    if (answer !== "y") {
      renderer.line("  Conversation only: no project tools in this session.", "dim");
      return null;
    }
    await approvals.trust(ws.id, ws.name);
  }
  const mode = args.edits ?? (approvals.editsAuto(ws.id) ? "auto" : "ask");
  const local = await LocalTools.load(ctx.io);
  await local?.start(ctx.io, ws.root, renderer);
  return new Project(ws, approvals, checkpoints, { mode, allowEdit: args.allowEdit, allowRun: args.allowRun, allowTools: args.allowTools, local });
}

async function readStdin(ctx: Ctx): Promise<string | null> {
  const stdin = ctx.io.stdin;
  if (stdin.isTTY) return null;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stdin) {
    const buffer = typeof chunk === "string" ? Buffer.from(chunk) : (chunk as Buffer);
    size += buffer.length;
    if (size > MAX_STDIN_BYTES) throw new CliError("The input on stdin is larger than 5 MB.", EXIT.usage);
    chunks.push(buffer);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  return text.trim() ? text : null;
}

/** The message a one-shot sends: the prompt, then what came on stdin, then any @files. */
export async function oneShotMessage(ctx: Ctx, prompt: string, renderer: Renderer, withStdin = true): Promise<string> {
  const piped = withStdin ? await readStdin(ctx) : null;
  if (!prompt.trim() && !piped) throw new CliError("Nothing to send. Give a prompt, or pipe text in: robin -p \"summarise this\" < notes.txt", EXIT.usage);
  const expanded = await expandMentions(prompt, ctx.io.cwd);
  for (const file of expanded.attached) renderer.line(`  attached ${file.path} (${file.lines} lines)`, "dim");
  for (const item of expanded.refused) renderer.line(`  not attached: ${item.path}, because ${item.reason}`, "yellow");
  if (!piped) return expanded.text;
  const input = `<stdin>\n${piped.replace(/\r\n/g, "\n").trimEnd()}\n</stdin>`;
  return expanded.text.trim() ? `${expanded.text}\n\n${input}` : input;
}

export async function oneShot(ctx: Ctx, settings: Settings, args: Args, init = false): Promise<number> {
  const renderer = new Renderer(ctx.io, args.output);
  const route = await chooseRoute(ctx, settings, { wantPrivate: args.private, onNote: (text) => renderer.line(`  ${text}`, "dim"), ...(args.model ? { explicitModel: args.model } : {}) });
  const prompter = canAsk(ctx.io) ? terminalPrompter(ctx.io) : null;
  const checkpoints = new Checkpoints();
  const refused: RunResult["refused"] = [];
  const controller = new AbortController();
  const onSigint = () => controller.abort();
  process.once("SIGINT", onSigint);
  let outcome: TurnOutcome;
  let project: Project | null = null;
  try {
    project = await openProject(ctx, args, route, renderer, prompter, checkpoints);
    if (init && !project) throw new CliError("robin init writes HEYROBIN.md with the project tools: run it in a trusted project folder while signed in or on an API key.", EXIT.usage);
    let content: string;
    if (init && project) {
      const rules = await readRules(project.ws).catch(() => null);
      content = initPrompt(rules?.file ?? null, args.rest.join(" "));
    } else {
      content = await oneShotMessage(ctx, args.rest.join(" "), renderer);
    }
    if (project) content = await project.compose(content, []);
    const messages: AgentMessage[] = [{ role: "user", content }];
    checkpoints.start(content, []);
    outcome = await runTurnOn(ctx, route, messages, { effort: settings.effort, web: settings.web, payWithCredit: args.payWithCredit, ...(args.maxSteps !== undefined ? { maxSteps: args.maxSteps } : {}) }, renderer, prompter, refused, controller.signal, project);
    checkpoints.end();
  } finally {
    process.off("SIGINT", onSigint);
    prompter?.close();
    await project?.close();
  }
  renderer.finish(outcome);

  let sessionId: string | null = null;
  if (args.history && route.kind !== "sealed" && !unsaved(route) && outcome.messages) {
    sessionId = newSessionId(ctx.io.now());
    const at = new Date(ctx.io.now()).toISOString();
    await saveSession(ctx.io, ctx.store, { v: 1, id: sessionId, createdAt: at, updatedAt: at, cwd: ctx.io.cwd, server: ctx.server, route: route.kind, model: route.model, title: titleOf(outcome.messages), messages: outcome.messages });
  }
  const result = resultOf(outcome, route, refused, sessionId, project);
  if (args.output === "json") ctx.io.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (args.output === "stream-json") ctx.io.stdout.write(`${JSON.stringify({ ...result, type: "result" })}\n`);
  if (outcome.error && args.output === "text") renderer.line(`HeyRobin: ${clean(outcome.error.message)}`, "red");
  return exitOf(outcome, refused);
}
