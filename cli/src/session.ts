/**
 * The interactive session: a scrolling transcript, not a full-screen program, so scrollback, copy and paste, SSH and
 * tmux work as they always do. Ctrl-C stops a turn; twice at an empty prompt leaves. In a trusted project folder the
 * agent works on the files, every change and command going through the approval rules (project/project.ts).
 */
import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, relative, resolve, sep } from "node:path";
import { createInterface } from "node:readline";
import { allowanceLines, type Catalog, readCatalog, spentOf } from "./account.ts";
import { appLines, connectTarget, findConnected, readApps, setAppEnabled } from "./apps.ts";
import type { AgentMessage } from "./agent-turn.ts";
import { EDIT_MODES, EFFORTS, type Args, type EditMode, type Effort } from "./args.ts";
import { updateNotice } from "./commands/setup.ts";
import type { Settings } from "./config.ts";
import { expandMentions } from "./files.ts";
import { type Ctx, HEYROBIN } from "./http.ts";
import { clean } from "./io.ts";
import { EXIT, dollars, type RunResult } from "./output.ts";
import { Checkpoints, undoChanges } from "./project/checkpoints.ts";
import { compactConversation } from "./project/compact.ts";
import { diffRows, statLabel } from "./project/diff.ts";
import { expandCommand, initPrompt, loadCommands, readRules, type PromptCommand } from "./project/instructions.ts";
import { MODE_LABEL, type Project } from "./project/project.ts";
import { commandOutput, runShell } from "./project/shell.ts";
import { terminalPrompter, type Prompter } from "./prompts.ts";
import { Renderer } from "./render.ts";
import { gradientBar } from "./tui/charts.ts";
import { chooseRoute, enabledConnectors, routeLabel, type Route } from "./route.ts";
import { openProject, runTurnOn, unsaved } from "./run.ts";
import { lastSessionIn, listSessions, newSessionId, saveSession, titleOf, type SavedSession } from "./sessions.ts";
import { type AccountFacts, Tui } from "./tui/app.ts";
import { TuiRenderer } from "./tui/renderer.ts";
import { Stage } from "./tui/stage.ts";
import { StageRenderer } from "./tui/stage-renderer.ts";
import { statusCard } from "./tui/status.ts";

const BUILTINS = ["help", "exit", "quit", "model", "effort", "edits", "web", "status", "diff", "undo", "compact", "clear", "init", "resume", "permissions", "apps"] as const;

const HELP = `Commands
  /help              this list
  /model [id]        show or change the model (auto picks per turn)
  /effort [level]    show or change effort: ${EFFORTS.join(", ")}
  /edits [mode]      ask (each edit asks), auto (edits run, commands still ask) or plan (read only)
  /web on|off        web search and page reading
  /diff              what the agent changed in this session
  /undo              take back the last turn: its file changes and its messages
  /compact           summarize the older part of the conversation
  /init [notes]      write HEYROBIN.md, the project's rules file
  /permissions       this folder's trust, edit mode and allowed commands; /permissions revoke <n>
  /status            account, plan and allowance
  /apps              your apps on HeyRobin (Robinhood, Notion, …); /apps connect|on|off <name>
  /clear             start a new conversation
  /resume            pick a saved conversation
  /exit              leave (Ctrl-C twice also leaves)
In a message
  @path              add a file from this folder; @path#L10-20 adds those lines
  !command           run a command yourself; its output goes with your next message
  a line ending in \\ continues on the next line`;

/** The built-in commands as the interactive screen's / menu lists them. */
const MENU: { name: string; hint: string }[] = [
  { name: "help", hint: "commands and keys" },
  { name: "model", hint: "show or change the model" },
  { name: "effort", hint: `how hard HeyRobin thinks: ${EFFORTS.join(", ")}` },
  { name: "edits", hint: "ask, auto or plan" },
  { name: "web", hint: "web search and page reading on or off" },
  { name: "diff", hint: "what the agent changed in this session" },
  { name: "undo", hint: "take back the last turn" },
  { name: "compact", hint: "summarize the older part of the conversation" },
  { name: "init", hint: "write HEYROBIN.md, the project's rules" },
  { name: "permissions", hint: "this folder's trust and allowed commands" },
  { name: "status", hint: "account, plan and allowance" },
  { name: "apps", hint: "your apps on HeyRobin: connect, on or off" },
  { name: "clear", hint: "start a new conversation" },
  { name: "resume", hint: "pick a saved conversation" },
  { name: "exit", hint: "leave" },
];

/** The interactive screen needs a terminal on both ends that can send keys one by one; HEYROBIN_PLAIN=1 asks for the plain prompt instead. */
export function canDraw(io: Ctx["io"]): boolean {
  const raw = typeof (io.stdin as { setRawMode?: unknown }).setRawMode === "function";
  return Boolean(io.stdin.isTTY && io.stderr.isTTY) && raw && io.env.TERM !== "dumb" && !io.env.HEYROBIN_PLAIN;
}

/** Names under `partial`'s folder in the project, for @ completion: folders end in a slash, dot files are left out. */
async function mentionNames(root: string, partial: string): Promise<string[]> {
  const slash = Math.max(partial.lastIndexOf("/"), partial.lastIndexOf("\\"));
  const folder = slash >= 0 ? partial.slice(0, slash + 1) : "";
  const prefix = (slash >= 0 ? partial.slice(slash + 1) : partial).toLowerCase();
  const dir = resolve(root, folder || ".");
  if (dir !== root && !dir.startsWith(root + sep)) return [];
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries
      .filter((entry) => !entry.name.startsWith(".") && entry.name !== "node_modules" && entry.name.toLowerCase().startsWith(prefix))
      .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
      .slice(0, 40)
      .map((entry) => `${folder.replace(/\\/g, "/")}${entry.name}${entry.isDirectory() ? "/" : ""}`);
  } catch {
    return [];
  }
}

/** The folder with the home folder written as ~. */
function shortPath(path: string): string {
  const home = homedir();
  const rel = relative(home, path);
  return rel && !rel.startsWith("..") && !rel.includes(":") ? join("~", rel) : path;
}

/** What a `!command` printed, kept for the next message, at most this much. */
const BANG_CHARS = 12_000;

export interface SessionStart {
  firstPrompt: string;
  resume: SavedSession | null;
  continueLast: boolean;
}

export async function interactive(ctx: Ctx, settings: Settings, args: Args, start: SessionStart): Promise<number> {
  const io = ctx.io;
  let ready = false;
  let effort: Effort = settings.effort;
  let web = settings.web;
  let model = args.model ?? "auto";
  let project: Project | null = null;
  let commands: PromptCommand[] = [];
  /** What the window title names: the folder, then the conversation once it has one. */
  let about = () => basename(io.cwd) || io.cwd;
  const ui = canDraw(io)
    ? new (Stage.fits(io) ? Stage : Tui)(io, {
        commands: () => [...MENU, ...commands.map((command) => ({ name: command.name, hint: clean(command.hint) }))],
        status: () => (ready ? statusLine() : ""),
        files: (partial) => mentionNames(project?.ws.root ?? io.cwd, partial),
        cycleMode: async () => {
          if (!project) return null;
          const next = EDIT_MODES[(EDIT_MODES.indexOf(project.mode) + 1) % EDIT_MODES.length]!;
          await project.setMode(next);
          return next === "auto" ? "edits auto: changes are made and kept for /undo" : next === "plan" ? "plan mode: HeyRobin reads and proposes, changes nothing" : "edits ask first";
        },
        title: () => about(),
        where: () => shortPath(io.cwd),
        account: () => (ready ? accountFacts() : null),
      })
    : null;
  const renderer = ui instanceof Stage ? new StageRenderer(io, ui) : ui ? new TuiRenderer(io, ui) : new Renderer(io, "text");
  let route: Route = await chooseRoute(ctx, settings, { wantPrivate: args.private, onNote: (text) => renderer.line(`  ${text}`, "dim"), ...(args.model ? { explicitModel: args.model } : {}) });
  model = route.model;
  let lastModel: string | null = null;
  const keep = args.history && !unsaved(route);

  /** The account as last read, for the stage's home screen and footer; read again after each turn, which is when it changes. */
  let account: Catalog | null = "catalog" in route ? (route.catalog ?? null) : null;
  const accountFacts = (): AccountFacts => {
    const plan = account?.allowance?.plan;
    return {
      plan: plan ? `${plan[0]!.toUpperCase()}${plan.slice(1)} plan` : route.kind === "agent" && route.auth === "session" ? "Signed in" : routeLabel(route),
      who: account?.account ? clean(account.account.label) : "",
      credit: account?.account ? dollars(account.account.available) : "",
      windows: (account?.allowance?.windows ?? []).map((window) => ({ kind: window.kind, used: window.used, resetsAt: window.resetsAt })),
      spent: account ? spentOf(account) : null,
    };
  };
  const refreshAccount = async () => {
    if (!(ui instanceof Stage) || !account || !ctx.session) return;
    try {
      account = await readCatalog(ctx, true);
      ui.draw();
    } catch {
      // The footer keeps what it last knew.
    }
  };

  const statusLine = () => {
    const work = project ? MODE_LABEL[project.mode] : route.kind === "agent" ? "conversation only" : routeLabel(route);
    return `${model} · ${effort} · ${work}`;
  };
  ready = true;

  const rl = ui ? null : createInterface({ input: io.stdin, output: io.stderr as NodeJS.WritableStream, terminal: Boolean(io.stdin.isTTY && io.stderr.isTTY), historySize: 200 });
  const prompter: Prompter = ui ? ui.prompter : terminalPrompter(io, rl!);
  const checkpoints = new Checkpoints();
  if (ui) {
    const plan = route.kind === "agent" ? route.catalog?.allowance?.plan : null;
    const who = route.kind === "agent" ? `${plan ? `${plan[0]!.toUpperCase()}${plan.slice(1)} plan` : "Signed in"}${route.catalog?.account ? ` · ${clean(route.catalog.account.label)}` : ""}` : routeLabel(route);
    const catalog = "catalog" in route ? (route.catalog ?? null) : null;
    const window = catalog?.allowance?.windows[0];
    const WINDOW_SAID: Record<string, string> = { day: "today", five_hour: "5 h", week: "week" };
    const meters = [
      catalog?.account ? `${ui.paint.dim("credit")} ${ui.paint.bold(dollars(catalog.account.available))}` : "",
      window ? `${ui.paint.dim(WINDOW_SAID[window.kind] ?? window.kind)} ${gradientBar(ui.paint, window.used, 12)} ${ui.paint.dim(`${Math.round(window.used * 100)}%`)}` : "",
    ].filter(Boolean);
    const opening = {
      title: ctx.app.name,
      version: ctx.app.version,
      columns: ui.columns(),
      lines: [who, ...(meters.length ? [meters.join(ui.paint.dim("  ·  "))] : []), ui.paint.dim(`${model} · effort ${effort} · ${routeLabel(route)}`), ui.paint.dim(`${shortPath(io.cwd)} · ${new URL(ctx.server).host}`)],
    };
    ui.opening(opening);
    ui.start();
  }
  try {
    project = await openProject(ctx, args, route, renderer, prompter, checkpoints);
  } catch (error) {
    rl?.close();
    ui?.stop();
    throw error;
  }
  commands = await loadCommands(io, project?.ws ?? null, new Set(BUILTINS));

  let saved: SavedSession | null = start.resume ?? (start.continueLast ? await lastSessionIn(io, ctx.store, io.cwd, ctx.server) : null);
  if (saved && saved.route !== route.kind) {
    renderer.line(`  That conversation ran ${saved.route === "agent" ? "signed in" : "on an API key"}; starting a new one instead.`, "yellow");
    saved = null;
  }
  let messages: AgentMessage[] = saved ? [...saved.messages] : [];
  about = () => (messages.length ? titleOf(messages) : basename(io.cwd) || io.cwd);
  let sessionId = saved?.id ?? newSessionId(io.now());
  let createdAt = saved?.createdAt ?? new Date(io.now()).toISOString();
  if (saved && route.kind === "agent") model = args.model ?? saved.model;
  let pending: string[] = [];

  const header = () => {
    const plan = route.kind === "agent" ? route.catalog?.allowance?.plan : null;
    const work = project ? MODE_LABEL[project.mode] : route.kind === "agent" ? "conversation only" : null;
    return `${ctx.app.name} · ${basename(io.cwd) || io.cwd} · ${model} · effort ${effort}${work ? ` · ${work}` : ""} · ${routeLabel(route)}${plan ? ` · ${plan} plan` : ""}`;
  };
  if (!ui) renderer.line(header(), "cyan");
  if (saved) renderer.line(`  Continuing "${clean(saved.title)}" (${saved.messages.filter((m) => m.role === "user").length} messages)`, "dim");
  if (!keep) renderer.line("  This conversation is not saved.", "dim");
  if (commands.length) renderer.line(`  Your commands: ${commands.map((command) => `/${command.name}`).join(" ")}`, "dim");
  if (!ui) renderer.line("  /help for commands, Ctrl-C twice to leave", "dim");
  // RobinCode looks for its own new versions.
  if (ctx.app.name === HEYROBIN.name) void updateNotice(io, settings).then((notice) => notice && renderer.line(`  ${notice}`, "yellow"));

  let running: AbortController | null = null;
  let lastSigint = 0;
  let appsWaiting = false;
  rl?.on("SIGINT", () => {
    if (running) {
      running.abort();
      return;
    }
    if (io.now() - lastSigint < 2_000) {
      rl?.close();
      return;
    }
    lastSigint = io.now();
    renderer.line("  (Ctrl-C again to leave)", "dim");
    rl?.write("", { ctrl: true, name: "u" });
  });

  const save = async () => {
    if (!keep || !messages.length || route.kind === "sealed") return;
    await saveSession(io, ctx.store, { v: 1, id: sessionId, createdAt, updatedAt: new Date(io.now()).toISOString(), cwd: io.cwd, server: ctx.server, route: route.kind, model, title: titleOf(messages), messages });
  };

  const send = async (text: string) => {
    const expanded = await expandMentions(text, io.cwd);
    for (const file of expanded.attached) renderer.line(`  attached ${file.path} (${file.lines} lines)`, "dim");
    for (const item of expanded.refused) renderer.line(`  not attached: ${item.path}, because ${item.reason}`, "yellow");
    let content = [expanded.text, ...pending].join("\n\n");
    pending = [];
    if (project) content = await project.compose(content, messages);
    const before = messages;
    const turnMessages: AgentMessage[] = [...messages, { role: "user", content }];
    const refused: RunResult["refused"] = [];
    // An app is being connected in the browser: look again until it shows up, so the next turns can use it.
    if (appsWaiting && route.kind === "agent" && route.auth === "session") {
      const connectors = await enabledConnectors(ctx);
      if (connectors.join() !== route.connectors.join()) appsWaiting = false;
      route = { ...route, connectors };
    }
    running = new AbortController();
    const stop = running;
    ui?.busy(() => stop.abort());
    checkpoints.start(text, before);
    try {
      const currentRoute: Route = route.kind === "agent" ? { ...route, model } : route;
      const outcome = await runTurnOn(ctx, currentRoute, turnMessages, { effort, web, payWithCredit: args.payWithCredit, ...(args.maxSteps !== undefined ? { maxSteps: args.maxSteps } : {}) }, renderer, prompter, refused, running.signal, project);
      // The server refused the agent on this key: the rest of the conversation goes on the public API.
      if (currentRoute.kind === "agent" && currentRoute.fallback && route.kind === "agent") route = { ...route, fallback: true };
      renderer.finish(outcome);
      if (outcome.model) lastModel = outcome.model;
      if (outcome.error) renderer.line(`HeyRobin: ${clean(outcome.error.message)}`, "red");
      if (outcome.messages) {
        messages = outcome.messages;
        await save();
      }
    } catch (error) {
      renderer.endLine();
      if ((error as Error)?.name === "AbortError") renderer.line(`  Stopped.${checkpoints.changed.length ? " Changes made so far stay; /undo takes them back." : ""}`, "yellow");
      else throw error;
    } finally {
      checkpoints.end();
      running = null;
      ui?.busy(null);
      void refreshAccount();
    }
  };

  const bang = async (command: string) => {
    if (!command) return;
    const cwd = project?.ws.root ?? io.cwd;
    renderer.line(`  $ ${clean(command)}`, "cyan");
    running = new AbortController();
    const stop = running;
    ui?.busy(() => stop.abort());
    try {
      const result = await runShell(command, cwd, running.signal, (text) => renderer.commandOutput(text));
      renderer.commandOutput(null);
      renderer.line(`    exit ${result.exitCode ?? result.signal ?? "?"} · ${(result.ms / 1000).toFixed(1)}s · goes with your next message`, "dim");
      const output = commandOutput(command, result);
      pending.push(`<command-output>\nI ran this myself:\n${output.length > BANG_CHARS ? `(earlier output cut)\n${output.slice(-BANG_CHARS)}` : output}\n</command-output>`);
    } finally {
      running = null;
      ui?.busy(null);
    }
  };

  const showDiff = () => {
    const ops = checkpoints.changed;
    if (!ops.length) {
      renderer.line("  No changes in this session.", "dim");
      return;
    }
    const files = new Map<string, { before: string | null; after: string }>();
    for (const op of ops) {
      if (op.type === "write") {
        const seen = files.get(op.path);
        files.set(op.path, { before: seen ? seen.before : op.before, after: op.after });
      } else if (op.type === "move") renderer.line(`  moved  ${clean(op.from)} → ${clean(op.to)}`, "cyan");
      else renderer.line(`  deleted  ${clean(op.path)}`, "cyan");
    }
    for (const [path, change] of files) {
      const stat = statLabel(change.before, change.after);
      renderer.line(`  ${change.before === null ? "created" : "edited"}  ${clean(path)}${stat ? `  ${stat}` : ""}`, "cyan");
      const { rows, cut } = diffRows(change.before, change.after, 3, 400);
      for (const row of rows) {
        const line = clean(row.text).replace(/\t/g, "  ");
        if (row.kind === "add") renderer.line(`    + ${line}`, "green");
        else if (row.kind === "del") renderer.line(`    - ${line}`, "red");
        else if (row.kind === "gap") renderer.line("    …", "dim");
        else renderer.line(`      ${line}`, "dim");
      }
      if (cut) renderer.line(`    (${cut} more lines)`, "dim");
    }
  };

  const slash = async (line: string): Promise<boolean> => {
    const [command = "", ...rest] = line.trim().split(/\s+/);
    const value = rest.join(" ");
    switch (command) {
      case "/help":
        if (ui) {
          const p = ui.paint;
          ui.print(["", `  ${p.dim("[ commands ]")}`, ...MENU.map((item) => `  ${p.fg("brand", `/${item.name}`.padEnd(15))}${item.hint}`), ...commands.map((item) => `  ${p.fg("brand", `/${item.name}`.padEnd(15))}${clean(item.hint)} ${p.dim(item.from === "project" ? "(this project)" : "(yours)")}`), "", `  ${p.dim("[ in a message ]")}`, `  ${p.fg("brand", "@path".padEnd(15))}add a file from this folder; @path#L10-20 adds those lines`, `  ${p.fg("brand", "!command".padEnd(15))}run a command yourself; its output goes with your next message`, "", `  ${p.dim("[ keys ]")}`, `  ${"enter".padEnd(15)}send          ${p.dim("ctrl-j or alt-enter: new line")}`, `  ${"esc".padEnd(15)}stop a turn   ${p.dim("ctrl-c twice: leave")}`, `  ${"↑ ↓".padEnd(15)}history       ${p.dim("tab: complete a command or a file")}`, `  ${"ctrl-o".padEnd(15)}transcript    ${p.dim("? on an empty line: the shortcuts")}`]);
          return true;
        }
        renderer.line(HELP);
        for (const item of commands) renderer.line(`  /${item.name.padEnd(17)} ${clean(item.hint)} (${item.from === "project" ? "this project" : "yours"})`);
        return true;
      case "/exit":
      case "/quit":
        return false;
      case "/model":
        if (!value && ui && route.kind === "agent" && route.catalog?.open.length) {
          const options = [{ key: "auto", label: "auto", long: "auto · HeyRobin picks a model each turn" }, ...route.catalog.open.map((item) => ({ key: item.id, label: item.id, long: `${clean(item.name)} ${ui.paint.dim(`· ${item.id}`)}` }))];
          const picked = await prompter.choose("Model", options, { title: "Pick a model", detail: [`Now: ${model}`] });
          if (picked) model = picked;
          renderer.line(`  model: ${model}`);
        } else if (!value) renderer.line(`  model: ${model}`);
        else if (unsaved(route)) renderer.line("  The Private model is set when the session starts (-m).", "yellow");
        else if (!/^[A-Za-z0-9._:/@+-]{1,160}$/.test(value)) renderer.line("  That is not a model id. Run robin models to see them.", "yellow");
        else {
          model = value;
          if (route.kind === "api") route = { ...route, model: value };
          renderer.line(`  model: ${model}`);
        }
        return true;
      case "/effort":
        if (!value) renderer.line(`  effort: ${effort}`);
        else if (!(EFFORTS as readonly string[]).includes(value)) renderer.line(`  effort takes ${EFFORTS.join(", ")}`, "yellow");
        else {
          effort = value as Effort;
          renderer.line(`  effort: ${effort}`);
        }
        return true;
      case "/edits":
        if (!project) renderer.line("  No project tools in this session (conversation only).", "yellow");
        else if (!value) renderer.line(`  ${MODE_LABEL[project.mode]}. /edits ask, /edits auto or /edits plan.`);
        else if (!(EDIT_MODES as readonly string[]).includes(value)) renderer.line(`  /edits takes ${EDIT_MODES.join(", ")}`, "yellow");
        else {
          await project.setMode(value as EditMode);
          renderer.line(`  ${MODE_LABEL[project.mode]}${project.mode === "auto" ? ": edits run and are kept for /undo; commands and deletes still ask" : project.mode === "plan" ? ": the agent reads and proposes, and changes nothing" : ""}.`);
        }
        return true;
      case "/web":
        if (value === "on" || value === "off") web = value === "on";
        renderer.line(`  web search and page reading: ${web ? "on" : "off"}${route.kind === "api" ? " (not available on an API key)" : route.kind === "sealed" ? " (never in a sealed turn)" : ""}`);
        return true;
      case "/status": {
        if (ui) {
          const catalog = route.kind === "api" ? null : await readCatalog(ctx, true);
          if (catalog && account) account = catalog;
          const rows: [string, string][] = [];
          if (catalog?.account) rows.push(["account", clean(catalog.account.label)], ["credit", `${dollars(catalog.account.available)} available${catalog.account.free && catalog.account.free !== "0" ? ` · ${dollars(catalog.account.free)} free` : ""}`]);
          if (!catalog?.signedIn || route.kind !== "agent" || route.auth === "key") rows.push(["access", routeLabel(route)]);
          rows.push(["server", new URL(ctx.server).host], ["folder", `${shortPath(io.cwd)}${project ? ` · ${MODE_LABEL[project.mode]}` : ""}`], ["model", `${model} · effort ${effort} · web ${web ? "on" : "off"}`]);
          ui.print(statusCard(ui.paint, ui.columns(), { title: catalog?.signedIn ? "signed in" : routeLabel(route), rows, allowance: catalog?.allowance ?? null, now: io.now() }));
          return true;
        }
        renderer.line(`  ${header()}`);
        if (route.kind === "api") return true;
        const catalog = await readCatalog(ctx, true);
        if (catalog.account) renderer.line(`  Signed in as ${clean(catalog.account.label)}`);
        if (catalog.allowance) for (const text of allowanceLines(catalog.allowance, io.now())) renderer.line(`  ${text}`);
        return true;
      }
      case "/apps": {
        if (route.kind !== "agent" || route.auth !== "session") {
          renderer.line("  Apps work in a signed-in conversation: robin login, then start one again.", "yellow");
          return true;
        }
        const [action = "list", ...words] = rest;
        const name = words.join(" ");
        try {
          const apps = await readApps(ctx);
          if (action === "connect") {
            const target = name ? connectTarget(ctx.server, apps, name) : { refused: "Name the app: /apps connect <name>." };
            if ("refused" in target) {
              renderer.line(`  ${clean(target.refused)}`, "yellow");
              return true;
            }
            appsWaiting = true;
            renderer.line(`  Opening the browser to connect ${clean(target.label)}. Finish there; your next message can use it.`);
            renderer.line(`  ${target.url}`, "dim");
            await io.openUrl(target.url).catch(() => renderer.line("  The browser didn't open: open the link above yourself.", "yellow"));
            return true;
          }
          if (action === "on" || action === "off") {
            const app = name ? findConnected(apps, name) : undefined;
            if (!app) {
              renderer.line(`  ${name ? `No connected app is called ${clean(name)}.` : `Name the app: /apps ${action} <name>.`}`, "yellow");
              return true;
            }
            await setAppEnabled(ctx, app, action === "on");
            renderer.line(`  ${clean(app.label)} is ${action}.`);
          } else {
            for (const item of appLines(apps, new URL(ctx.server).host)) renderer.line(`  ${item.text}`, item.style);
          }
          // What the next turn may use: the switches as they are now.
          route = { ...route, connectors: await enabledConnectors(ctx) };
        } catch (error) {
          renderer.line(`  Apps couldn't be read: ${clean((error as Error).message)}`, "red");
        }
        return true;
      }
      case "/diff":
        showDiff();
        return true;
      case "/undo": {
        const last = checkpoints.pop();
        if (!last) {
          renderer.line("  Nothing to undo in this session.", "dim");
          return true;
        }
        if (project && last.ops.length) {
          const { restored, kept } = await undoChanges(project.ws, last.ops);
          for (const item of restored) renderer.line(`  restored ${clean(item)}`, "green");
          for (const item of kept) renderer.line(`  left as it is: ${clean(item)}`, "yellow");
        }
        messages = last.messagesBefore;
        await save();
        renderer.line(`  Back to before "${clean(last.prompt.slice(0, 60))}".`, "dim");
        return true;
      }
      case "/compact": {
        if (route.kind !== "agent") {
          renderer.line("  /compact works on a signed-in session.", "yellow");
          return true;
        }
        const using = model !== "auto" ? model : lastModel ?? route.catalog?.open[0]?.id;
        if (!using) {
          renderer.line("  No model to write the summary.", "yellow");
          return true;
        }
        renderer.line("  Summarizing the earlier turns…", "dim");
        running = new AbortController();
        try {
          const compacted = await compactConversation(ctx, using, messages, running.signal);
          if (!compacted) renderer.line("  This conversation is too short to compact: there is nothing before its last two exchanges.", "dim");
          else {
            messages = compacted;
            checkpoints.clear();
            await save();
            renderer.line("  Compacted: HeyRobin now reads a summary of the earlier turns; the latest stay whole. /undo starts again from here.", "dim");
          }
        } catch (error) {
          renderer.line(`  Couldn't compact: ${clean(error instanceof Error ? error.message : String(error))}`, "red");
        } finally {
          running = null;
        }
        return true;
      }
      case "/init": {
        if (!project) {
          renderer.line("  /init needs project tools: run robin in a trusted project folder while signed in.", "yellow");
          return true;
        }
        const rules = await readRules(project.ws).catch(() => null);
        await send(initPrompt(rules?.file ?? null, value));
        return true;
      }
      case "/permissions": {
        if (!project) {
          renderer.line("  No project tools in this session.", "dim");
          return true;
        }
        const allowed = project.approvals.commands(project.ws.id);
        if (rest[0] === "revoke") {
          const pick = allowed[Number(rest[1]) - 1];
          if (pick && (await project.approvals.revoke(project.ws.id, pick))) renderer.line(`  Revoked: ${clean(pick)}`);
          else renderer.line("  /permissions revoke takes a number from the list.", "yellow");
          return true;
        }
        renderer.line(`  ${clean(project.ws.root)}: trusted · ${MODE_LABEL[project.mode]}`);
        if (!allowed.length) renderer.line("  No commands allowed always; each command asks.", "dim");
        allowed.forEach((item, index) => renderer.line(`  ${index + 1}. ${clean(item)}`));
        renderer.line("  Kept in ~/.heyrobin/projects.json, outside the project.", "dim");
        return true;
      }
      case "/clear":
        messages = [];
        checkpoints.clear();
        sessionId = newSessionId(io.now());
        createdAt = new Date(io.now()).toISOString();
        ui?.clear();
        renderer.line("  New conversation.", "dim");
        return true;
      case "/resume": {
        const sessions = (await listSessions(io, ctx.store)).filter((session) => session.route === route.kind && session.server === ctx.server).slice(0, 15);
        if (!sessions.length) {
          renderer.line("  No saved conversations.", "dim");
          return true;
        }
        let pick: number;
        if (ui) {
          const picked = await prompter.choose("Resume", sessions.map((session, index) => ({ key: String(index + 1), label: clean(session.title), long: `${clean(session.title)} ${ui.paint.dim(`· ${session.updatedAt.slice(0, 16).replace("T", " ")} · ${basename(session.cwd)}`)}` })), { title: "Pick a conversation to continue" });
          pick = Number(picked);
        } else {
          sessions.forEach((session, index) => renderer.line(`  ${index + 1}. ${clean(session.title)} · ${session.updatedAt.slice(0, 16).replace("T", " ")} · ${basename(session.cwd)}`));
          pick = Number(((await prompter.question("  number > ")) ?? "").trim());
        }
        const chosen = Number.isInteger(pick) ? sessions[pick - 1] : undefined;
        if (chosen) {
          messages = [...chosen.messages];
          checkpoints.clear();
          sessionId = chosen.id;
          createdAt = chosen.createdAt;
          renderer.line(`  Continuing "${clean(chosen.title)}"`, "dim");
        }
        return true;
      }
      default: {
        const own = commands.find((item) => `/${item.name}` === command);
        if (own) await send(expandCommand(own, value));
        else renderer.line(`  Unknown command ${command}. /help lists them.`, "yellow");
        return true;
      }
    }
  };

  try {
    if (start.firstPrompt.trim()) await send(start.firstPrompt);
    for (;;) {
      let line = ui ? await ui.read() : await prompter.question("> ");
      if (line === null) break;
      while (!ui && line.endsWith("\\")) {
        const more = await prompter.question("… ");
        if (more === null) break;
        line = `${line.slice(0, -1)}\n${more}`;
      }
      const trimmed = line.trim();
      if (!trimmed) continue;
      renderer.userMessage(line);
      if (trimmed.startsWith("/")) {
        if (!(await slash(line))) break;
        continue;
      }
      if (trimmed.startsWith("!")) {
        await bang(trimmed.slice(1).trim());
        continue;
      }
      await send(line);
    }
  } finally {
    rl?.close();
    ui?.stop();
    await project?.close();
  }
  return EXIT.ok;
}
