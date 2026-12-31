/** Starts Pi unchanged, with RobinCLI's settings, parts and screen. This folder is the only one that knows Pi. */
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { type ExtensionAPI, InteractiveMode, main, ProjectTrustStore, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { format } from "node:util";
import { CliError, EXIT } from "../../../cli/src/output.ts";
import { quittable } from "../../../cli/src/requests.ts";
import type { AccountLink } from "../account/link.ts";
import { shareFile, writeChanged } from "../files.ts";
import { LookSettings } from "../look/settings.ts";
import { GIVE_TITLE_BACK, KEEP_TITLE, showsState } from "../look/signals.ts";
import { DEFAULT_THEME } from "../look/themes.ts";
import { atStart } from "../models/asked.ts";
import { fetchModels, isYoung, refreshModels, type Row, savedModels } from "../models/catalog.ts";
import { Choices } from "../models/choice.ts";
import { type Level, startOf } from "../models/defaults.ts";
import { FREE_MODEL, freeCovers, isOnFree } from "../models/free.ts";
import { keepsNothing, type Profile, profiles, shortName, startingWith } from "../models/profiles.ts";
import type { AgentFile } from "../tools/claude.ts";
import { onlyReads } from "../tools/commands.ts";
import { KEEPERS, keepEnds } from "../tools/ends.ts";
import { BASH_FIRST } from "../tools/quiet.ts";
import { Outputs } from "../tools/outputs.ts";
import { PersonalRules } from "../tools/rules.ts";
import { judge, type Mode, PLAN } from "../tools/safety.ts";
import { saltIn, Secrets } from "../tools/secrets.ts";
import { Seen } from "../tools/seen.ts";
import { NOTE_SHELL, Shells } from "../tools/shells.ts";
import { leadsAway } from "../tools/repo.ts";
import { real } from "../tools/paths.ts";
import { keepIn, setAside, trusted, vouchForRun } from "../tools/trust.ts";
import { inScript, needs, notOnFree } from "../words.ts";
import { started } from "../updater.ts";
import { watchKeys } from "./ask.ts";
import { jobs } from "./background.ts";
import { watchBranch } from "./branch.ts";
import { cacheLog } from "./cachelog.ts";
import { claude } from "./claude.ts";
import { compact } from "./compact.ts";
import { keepEscapes } from "./escape.ts";
import { firstRows, levelsOf } from "./facts.ts";
import { files } from "./files.ts";
import { Folder } from "./folder.ts";
import { free, isUnpaid } from "./free.ts";
import { guard } from "./guard.ts";
import { helper } from "./helper.ts";
import { JobsRegistry } from "./jobs.ts";
import { loadKeybindings, type ResolvedKeybindings } from "./keybindings.ts";
import { limits } from "./limits.ts";
import { canPaySearch, followLimit, meter, reserveFor } from "./meter.ts";
import { createRobinMcp } from "./mcp.ts";
import { Models, PROVIDER, toPiLevel } from "./models.ts";
import { ownExtensions } from "./own.ts";
import { patch } from "./patch.ts";
import { plan as followPlan } from "./plan.ts";
import { buildPullRequestContext, type OpenedPullRequest, prOpeningLine, pullRequestContext } from "./pr.ts";
import { prompt } from "./prompt.ts";
import { questionTool } from "./question.ts";
import { readPastUsage, renewal } from "./renewal.ts";
import { repair } from "./repair.ts";
import { Route } from "./route.ts";
import { Screen } from "./screen.ts";
import { CommandScope } from "./command-scope.ts";
import { watchWaiting } from "./screen/waiting.ts";
import type { Door } from "./door.ts";
import { closeCurtain } from "./screen/curtain.ts";
import { watchLinks } from "./screen/open.ts";
import { piTheme } from "./screen/paint.ts";
import { watchView } from "./screen/view.ts";
import { secrets } from "./secrets.ts";
import { directBash, findShell, shell, shellTool } from "./shell.ts";
import { steady } from "./steady.ts";
import { CANT_SEE } from "./attachments.ts";
import { asScript } from "./script.ts";
import { SCRIPT_EXIT, ScriptController } from "./script-engine.ts";
import { loadScriptFiles } from "./script-files.ts";
import { lookAhead, streams } from "./streams.ts";
import { Files } from "./undo.ts";
import { RestoredDraft } from "./quiet.ts";
import { listen } from "./heard.ts";
import { web } from "./web.ts";
import { claim, goingOn, ownFolder, storedChat } from "./chats.ts";
import type { BesideDesk, WireOpenRequest } from "./beside-protocol.ts";
import type { BesideChild } from "./beside-shim.ts";
import type { FirstHost } from "./beside-window.ts";
import { ourCrashWords, PACKED } from "./screen/around.ts";

/** Milliseconds a start waits for HeyRobin's list, when it can't go on without. */
const FIRST_LIST = 5_000;
/** Milliseconds after which the first screen has been drawn. */
const AFTER_SCREEN = 100;

const AWAY = "Opening this folder would connect you to another computer. If you know who made the folder, start me with --trust.";

export type StartOptions = {
  /** RobinCLI's own folder in the person's home. */
  home: string;
  link: AccountLink;
  /** For this chat only, as the person typed it. */
  model?: string;
  /** Initial effort level for this run (--effort). */
  effort?: Level;
  /** Initial mode for this run (--plan or --auto). */
  mode?: Mode;
  /** Attached file paths for script runs (-f / --file). */
  files?: string[];
  filesFrom?: string;
  /** One answer for a script. */
  print: boolean;
  /** Emit structured NDJSON events on stdout (--json or --mode json). */
  json?: boolean;
  /** Whether `--mode` was explicitly passed on the command line. */
  explicitMode?: boolean;
  /** Begin with the list of past chats. */
  resume: boolean;
  /** The person knows this folder, for this run (--trust). */
  trust: boolean;
  leave?: () => Promise<void>;
  /** Pull request opened in its own checkout (`robin pr <number>`). */
  pr?: OpenedPullRequest;
  /** Arguments in Pi's own form (args.ts makes them). */
  args: string[];
  /** The first screen, when the person signed in on it. The chat goes on there. */
  door?: Door;
  /** Initial environment before start() strips process-scoped secrets. */
  startEnv?: NodeJS.ProcessEnv;
  /** Started with --no-session. */
  noSession?: boolean;
  /** Pipe shim when running as a further chat process (--beside). */
  beside?: BesideChild;
  /** Called once the prompt is on screen. */
  onReady: () => void;
};

export async function start({ home, link, model, effort, mode, files: scriptFiles, filesFrom, print: withP, json = false, explicitMode = false, resume, trust, args, door, startEnv, noSession = false, beside, onReady, leave, pr }: StartOptions): Promise<number | undefined> {
  ownFolder(home);
  // As Pi decides it: without -p too, a run that has no terminal to read or to draw on is a script.
  const isRpc = args[args.indexOf("--mode") + 1] === "rpc" && args.includes("--mode");
  const editor = isRpc && process.connected && process.env.ROBINCODE_EDITOR;
  delete process.env.ROBINCODE_EDITOR;
  const print = withP || json || (!isRpc && (args.includes("--mode") || !process.stdin.isTTY || !process.stdout.isTTY));
  const dir = join(home, "agent");
  setAside(join(dir, "trust.json"));
  keepIn(new ProjectTrustStore(dir));
  if (trust) vouchForRun(process.cwd());
  if (!trusted(process.cwd()) && (await leadsAway(process.cwd()))) throw new CliError(AWAY);
  let forkText: string | undefined;
  if (beside?.resume) {
    if (!storedChat(home, beside.resume.file)) throw new CliError("", EXIT.failed);
    if (beside.resume.inCopy) {
      const target = SessionManager.forkFrom(beside.resume.file, process.cwd()).getSessionFile();
      if (!target) throw new CliError("", EXIT.failed);
      claim(target);
      args = ["--session", target];
    } else args = goingOn(beside.resume.file);
  } else if (beside?.fork) {
    if (!storedChat(home, beside.fork.file)) throw new CliError("", EXIT.failed);
    const src = SessionManager.open(beside.fork.file, undefined, process.cwd());
    const entry = src.getEntry(beside.fork.entryId);
    if (entry?.type !== "message" || entry.message.role !== "user") throw new CliError("", EXIT.failed);
    const { content } = entry.message;
    forkText = typeof content === "string" ? content : content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
    if (entry.parentId) {
      const branched = src.createBranchedSession(entry.parentId);
      if (!branched) throw new CliError("", EXIT.failed);
      claim(branched);
      args = ["--session", branched];
    } else args = [];
  }
  const list = join(home, "models.json");
  // Only a person at our own screen picks for next time. A script and an app on the other end pick for this chat.
  const onScreen = !print && Boolean(process.stdout.isTTY) && !args.includes("--mode");
  const canAsk = onScreen || editor === "form";
  const choices = new Choices(join(home, "choices.json"), onScreen);
  // Nobody can be asked in a script, so a picked model that keeps nothing has to be there like one that was named. A chat that
  // goes on has its own (route.ts).
  const isBegun = args.slice(0, args.includes("--") ? args.indexOf("--") : undefined).some((arg) => arg === "--session" || arg === "--fork");
  const pick = print && !isBegun ? choices.wish(model !== undefined) : undefined;
  const isPicked = pick !== undefined && keepsNothing(pick);
  const lists = {
    saved: savedModels(list),
    isYoung: isYoung(list),
    inside: firstRows,
    read: (rows: Row[]) => startingWith(profiles(rows, levelsOf), link.known.start),
    load: () => fetchModels(link.server, list, FIRST_LIST),
  };
  const { known, model: found } = await atStart(isPicked ? pick : model, lists, isPicked);
  const asked = isPicked ? undefined : found;
  // A script sends nothing for a model that the plan doesn't have or free credit doesn't pay for. The server's word on that is asked for first.
  if (print && found) {
    const isMissing = () => link.payer === "plan" && link.known.start?.models?.includes(found.id) === false;
    if (isMissing()) await link.settle();
    if (isMissing()) throw new CliError(inScript(needs(shortName(found.name))), SCRIPT_EXIT.auth);
    if (isUnpaid(link, found)) await link.refresh();
    if (isUnpaid(link, found)) throw new CliError(inScript(notOnFree(link.server, found)), SCRIPT_EXIT.auth);
  }
  const usual = startOf(link.known);
  const allowed = link.known.start?.models;
  const look = door?.settings ?? new LookSettings(join(home, "look.json"));
  // A pick from a time with more credit or a larger plan would be refused now. It is kept for when that is back.
  const wished = choices.model(known, usual.model, ({ id }) => allowed?.includes(id) ?? true);
  /** Free credit pays for open models only, and neither for searches nor for helpers. */
  const isFree = link.payer === "credit" && isOnFree(link.known.credit, asked ?? known.find(({ id }) => id === wished));
  const plan = isFree ? { ...usual, helpers: null } : usual;
  const first = isFree ? choices.model(known, FREE_MODEL, freeCovers) : wished;
  writeSettings(dir, known, choices, first, plan.compactAt, Boolean(editor || beside));
  const keybindings = loadKeybindings(home);
  if (!editor && !beside) writeLook(dir, look, keybindings);
  if (!beside) lendSearchTools(dir);
  prepareEnvironment();
  lookAhead();

  const inShell = shellTool();
  // Nothing goes over the network before the first screen stands. Without a screen it starts with the chat.
  const { promise: opened, resolve: goOnline } = Promise.withResolvers<void>();
  const models = new Models({
    server: link.server,
    stamp: link.stamp,
    payer: () => link.payer,
    start: () => link.known.start,
    profiles: known,
    fresh: opened.then(() => refreshModels(link.server, list)).then((rows) => rows && profiles(rows, levelsOf)),
    choices,
    shell: inShell,
    extra: (profile) => [...(canPaySearch(link, profile) ? ["websearch"] : []), "webfetch", ...(plan.helpers ? ["helper"] : []), ...(canAsk ? ["question"] : [])],
  });
  const keys = new Secrets(saltIn(join(home, "marks")), () => link.secrets);
  const route = new Route(link, models, keys, choices, asked !== undefined, opened);
  const outputs = new Outputs();
  void opened.then(() => outputs.clearOld());
  const folder = new Folder(pr ? { dir: real(process.cwd()), label: `pull request ${pr.number}` } : undefined);
  /** What the person said yes to for as long as this chat lasts: places outside the project or in .git, addresses, files of a folder I only look at. */
  const granted = new Set<string>();
  const quiet = join(home, "quiet");
  const mcp = createRobinMcp({ quiet, hide: (text) => keys.told(keys.hide(text), "") });
  const registry = new JobsRegistry();
  const restored = new RestoredDraft();
  const seen = new Seen();
  const disk = new Files(join(home, "undo"), (paths) => seen.forget(paths), granted, restored, inShell);
  const rules = new PersonalRules();
  rules.resourceServers = mcp.resourceServers;
  const scope = new CommandScope();
  const mayRead = (path: string, cwd: string) => !judge(rules, "read", { path }, cwd, "code", granted);
  const prClean = (text: string) => keys.told(keys.hide(text), "");
  const prOpening = pr ? prOpeningLine(pr.number, prClean(pr.title), pr.reopened) : undefined;
  const prContext = pr
    ? buildPullRequestContext(pr, process.cwd(), prClean, (path, cwd) => {
        if (!mayRead(path, cwd)) return false;
        const rel = relative(real(cwd), real(path));
        if (!rel || rel.startsWith("..") || isAbsolute(rel)) return false;
        return mayRead(resolve(pr.sourceRoot, rel), pr.sourceRoot);
      })
    : undefined;
  const app = editor ? await import("./app-worker.ts") : undefined;
  app?.connectEditor(disk, keys, (path) => mayRead(path, process.cwd()));
  const editorSession = await app?.editorSession(keys, rules, granted, trusted(process.cwd()) ? undefined : quiet);
  const compactAt = () => startOf(link.known).compactAt;
  const shells = new Shells(findShell, print ? "running" : "all");
  let host: FirstHost | undefined;
  let windowDesk: BesideDesk | undefined;
  const openBeside = onScreen ? async (request: WireOpenRequest): Promise<boolean> => {
    if (beside) return beside.open(request);
    if (!windowDesk) {
      if (!host) return false;
      const { BesideWindow } = await import("./beside-window.ts");
      windowDesk = new BesideWindow(screen.firstHandle(host, {
        home,
        startEnv: startEnv ?? { ...process.env },
        noSession,
        ...(leave ? { leave } : {}),
      }));
      screen.attachDesk(windowDesk, host);
    }
    return windowDesk.open(request);
  } : undefined;
  const screen = new Screen({
    link, models, route, compactAt, settings: look, keybindings,
    ...(mode ? { mode } : {}), ...(door ? { begun: door } : {}), ...(prOpening ? { prOpening } : {}),
    home, resume, keys, folder, granted, mcp, jobs: registry, restored, mayRead, rules,
    undoCounts: (ctx, message, paths) => disk.counts(ctx, message, paths),
    ...(beside ? { beside } : {}), ...(openBeside ? { openBeside } : {}), ...(forkText !== undefined ? { forkText } : {}),
    hostOf: () => host,
    cleanup: () => { for (const job of registry.running()) job.stop(); shells.close("all"); outputs.close(); },
    onReady,
  });
  folder.onTrust = (cwd) => screen.broadcastTrust(cwd);
  const attachments = scriptFiles?.length ? (() => {
    // -f names files in the caller's folder. With --trust -w, apply that folder's
    // own rules for this synchronous read, then return trust to the checkout.
    const caller = filesFrom ?? process.cwd();
    const switchBack = trust && caller !== process.cwd();
    if (switchBack) vouchForRun(caller);
    try {
      return loadScriptFiles(scriptFiles, caller, rules, granted, (text) => keys.hide(text));
    } finally {
      if (switchBack) vouchForRun(process.cwd());
    }
  })() : undefined;
  if (attachments?.images.length && asked && !asked.images) {
    throw new CliError(inScript(CANT_SEE), EXIT.usage);
  }
  const realStdout = process.stdout.write.bind(process.stdout);
  const script = print && !isRpc
    ? new ScriptController({
        json,
        emitStdout: (chunk) => void realStdout(chunk),
        mode: screen.mode,
        ...(effort ? { effort } : {}),
        ...(attachments ? { attachments } : {}),
        keys,
        link,
      })
    : undefined;
  // A script would end before the answer is there. The next chat asks.
  if (script) {
    route.onUnasked = script.unasked;
    disk.onUnasked = script.unasked;
  }
  if (!print) void opened.then(() => link.checkKey()).then(() => screen.refresh());

  disk.descriptions.use(rules);
  const agents: AgentFile[] = [];
  void opened.then(() => disk.clearOld());
  disk.mayWrite = (path, cwd) => rules.mayWrite(path, cwd);
  disk.refuses = (command, shell) => (screen.mode() === "plan" && !onlyReads(command, shell) ? `Not run: ${PLAN}` : undefined);
  const open = (id: string | undefined) => models.find(id)?.wire === "chat";
  let temporaryModel: string | undefined;
  let joined = false;
  // The order counts. What a host mixed up is put right, an answer that broke off is seen, and what is left is explained.
  // A mended call is judged, and only then does the shell add its limit. Keys go back in after that, and the screen comes
  // last and shows what came out.
  const parts = {
    // Pi has put its own fetch in place by now and leaves a later one alone. A new chat runs this again.
    account: () => {
      if (!joined) globalThis.fetch = route.through(link.through(quittable(globalThis.fetch)));
      joined = true;
    },
    folder: folder.extension,
    // Before the parts that take a message for sent, because this one can hold it back.
    route: route.extension,
    listen,
    own: ownExtensions(),
    keys: watchKeys,
    streams,
    watch: screen.watch,
    commandScope: scope.watch,
    renewal: renewal(link),
    prompt,
    models: models.extension,
    plan: followPlan(link, models, choices, asked !== undefined, opened),
    ...(script ? { scriptPre: script.beforeLimits } : {}),
    files: files(seen, open, disk, inShell),
    patch: patch(seen, disk),
    // Claude and GPT don't write their calls into an answer, and with them the markup is what somebody asked about.
    repair: repair(open, keys),
    guard: guard(rules, screen.mode, granted, folder, disk.isOwn, inShell, keys, script?.unasked),
    undo: disk.extension,
    shell: shell(seen, shells, disk),
    jobs: jobs(print, shells, keys, disk, outputs, withP || (print && !explicitMode && !args.includes("--mode")), { shell: inShell, registry, openJob: screen.openJobs }),
    compact: compact(link, models, compactAt, (id) => temporaryModel === id),
    ...(plan.helpers ? { helper: helper({ limits: plan.helpers, model: plan.helperModel, link, agents: () => agents, rules, keys, models, jobs: registry }) } : {}),
    free: free(link, models, opened),
    limits: limits(link, models, keys, Boolean(editor)),
    mcp: mcp.extension,
    ...(editorSession ? { editorSession } : {}),
    claude: claude({ file: join(home, "claude.json"), rules, agents, folder, quiet, keys, models, link, forMessage: scope.forMessage, onServerLabel: mcp.registerLabel, onTemporaryModel: (id) => { temporaryModel = id; } }),
    ...(prContext ? { prContext: pullRequestContext(prContext) } : {}),
    ...(script ? { scriptIn: script.attachInput } : {}),
    web: web(link, plan.helperModel, granted, route, rules, script?.unasked),
    ...(canAsk ? { question: questionTool({ mode: screen.mode, onPlan: screen.planReady }) } : {}),
    secrets: secrets(keys, outputs, inShell, script?.unasked),
    screen: screen.extension,
    ...(script ? { scriptPost: script.afterLimits } : {}),
    meter,
    steady,
    agentInstructions: scope.apply,
    network: (pi: ExtensionAPI) => {
      if (leave) pi.on("session_shutdown", async (event) => {
        if (event.reason === "quit" && !screen.keepingWorktree) await leave();
      });
      pi.on("session_start", (_event, ctx) => void setTimeout(goOnline, ctx.mode === "tui" ? AFTER_SCREEN : 0));
      // Without a screen there is no prompt to reach (`git diff | robin`), so a session is the start.
      pi.on("session_start", (_event, ctx) => void (ctx.mode === "tui" || started()));
    },
    // Last, so it sees each request as it goes out.
    cacheLog,
  };
  if (onScreen) {
    const { run } = InteractiveMode.prototype;
    InteractiveMode.prototype.run = function () {
      InteractiveMode.prototype.run = run;
      host = this as unknown as FirstHost;
      return run.call(this);
    };
    if (!beside) {
      process.stdout.write(KEEP_TITLE);
      process.once("exit", () => { try { process.stdout.write(GIVE_TITLE_BACK); } catch { /* Gone. */ } });
    }
    ourCrashWords(InteractiveMode.prototype, home);
    closeCurtain(door);
    keepEscapes();
    watchBranch();
    watchWaiting();
    watchLinks();
    watchView();
  }
  const given = print && !isRpc ? await asScript(args, { hasAttachments: Boolean(attachments && (attachments.text || attachments.images.length > 0)) }) : args;
  const piArgs = [
    ...(asked ? ["--model", `${PROVIDER}/${asked.id}`] : []),
    ...(effort ? ["--thinking", toPiLevel(effort)] : []),
    ...given,
  ];
  readPastUsage();
  const restoreLimit = followLimit(models, compactAt);
  const previousError = console.error;
  if (script) console.error = (...values: unknown[]) => {
    const line = keys.hide(inScript(format(...values)));
    script.notice(line);
    previousError(line);
  };
  const previousStdout = json ? process.stdout.write : undefined;
  if (json) {
    process.stdout.write = ((_chunk: unknown, encodingOrCb?: unknown, cb?: unknown) => {
      const done = typeof encodingOrCb === "function" ? encodingOrCb : typeof cb === "function" ? cb : undefined;
      if (done) (done as () => void)();
      return true;
    }) as typeof process.stdout.write;
  }
  try {
    await main(piArgs, { extensionFactories: Object.entries(parts).map(([name, factory]) => ({ name: `robin-${name}`, hidden: true, factory })) });
  } finally {
    if (script) console.error = previousError;
    if (previousStdout) process.stdout.write = previousStdout;
    restoreLimit();
  }
  if (!script) return undefined;
  const exitCode = script.finalize(typeof process.exitCode === "number" ? process.exitCode : undefined);
  process.exitCode = exitCode;
  return exitCode;
}

/** Pi's settings file. What Pi keeps there for itself stays; what RobinCLI decides is written anew on every start. */
function writeSettings(dir: string, known: Profile[], choices: Choices, model: string, compactAt: number, inEditor: boolean): void {
  const each = <T>(value: (profile: Profile) => T) => Object.fromEntries(known.map((profile) => [`${PROVIDER}/${profile.id}`, value(profile)]));
  const file = join(dir, "settings.json");
  const saved = readSettings(file);
  const bash = directBash();
  const settings = {
    ...saved,
    defaultProvider: PROVIDER,
    defaultModel: model,
    modelThinkingLevels: each((profile) => toPiLevel(choices.effort(profile))),
    compaction: { enabled: true, modelOverrides: each((profile) => ({ reserveTokens: reserveFor(profile.context, compactAt) })) },
    // `provider` is for a request that got no answer: a busy model is asked again when the server says, and a dead
    // connection is given up after a quarter of a minute. The rest is for an answer that broke off (limits.ts).
    retry: { enabled: true, maxRetries: 3, provider: { maxRetries: 5, maxRetryDelayMs: 60_000 } },
    extensions: ["-builtin:llama.cpp", "-builtin:mcp"],
    // A key of another provider in the environment must not add its models.
    enabledModels: [`${PROVIDER}/**`],
    quietStartup: true,
    // Pi and pi-background both start what stands here. Without one of our own, Pi finds Git's Bash itself.
    shellPath: bash.shellPath,
    // Pi puts it before a line of the person's with ! as well, and PowerShell can't read it.
    shellCommandPrefix: shellTool() === "bash" ? [bash.first, BASH_FIRST, NOTE_SHELL, writeKeepers(dir)].filter(Boolean).join("; ") : undefined,
    collapseChangelog: true,
    enableAnalytics: false,
    // What our screen draws itself is off in Pi. "regular" keeps the terminal's own scrollback instead of the full window.
    theme: "robin-light/robin-dark",
    tuiMode: saved.tuiMode === "regular" ? "regular" : "fullscreen",
    fullscreenExitOutput: "transcript",
    hideThinkingBlock: true,
    outputPad: 0,
    autocompleteMaxVisible: 15,
    doubleEscapeAction: "none",
    warnings: { anthropicExtraUsage: false },
    // A moving mark in the tab and the taskbar while the agent works.
    terminal: { ...(saved.terminal as object | undefined), showTerminalProgress: true },
  };
  if (inEditor) {
    // Each editor chat has its own worker. Pi's own changes to settings belong to that worker alone.
    SettingsManager.create = (_cwd, _dir, options) => SettingsManager.inMemory(settings as Parameters<typeof SettingsManager.inMemory>[0], options);
  } else writeChanged(file, JSON.stringify(settings, null, 2));
}

/** Puts sed and awk that keep Windows' line ends into a folder of ours, and gives what makes a command use them. */
function writeKeepers(dir: string): string | undefined {
  if (process.platform !== "win32") return undefined;
  for (const [name, text] of Object.entries(KEEPERS)) writeChanged(join(dir, "keep", name), text);
  return keepEnds(join(dir, "keep"));
}

/** The colours for the parts Pi draws itself, and the keys of Pi that our screen has no use for. */
function writeLook(dir: string, look: LookSettings, keybindings: ResolvedKeybindings): void {
  const theme = look.theme ?? DEFAULT_THEME;
  const files = {
    "themes/robin-dark.json": piTheme("robin-dark", "dark", theme),
    "themes/robin-light.json": piTheme("robin-light", "light", theme),
    "keybindings.json": keybindings.piConfig,
  };
  for (const [name, value] of Object.entries(files)) writeChanged(join(dir, name), JSON.stringify(value, null, 2));
}

/**
 * Pi takes fd and rg from its own folder when they are there. Else it runs each of them once to see whether the system has
 * it, before the first key and before every search.
 */
function lendSearchTools(dir: string): void {
  if (!PACKED) return;
  for (const name of ["fd", "rg"].map((tool) => (process.platform === "win32" ? `${tool}.exe` : tool))) {
    try {
      shareFile(join(PACKED, "tools", name), join(dir, "bin", name));
    } catch {
      // Then Pi finds them on the path, as it did before.
    }
  }
}

function readSettings(file: string): Record<string, unknown> {
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  } catch {
    // Cut off by a crash. Nothing in it is worth stopping for.
    return {};
  }
}

function prepareEnvironment(): void {
  // The account has read it by now. What starts from here on gets this environment, and the key is nobody else's business:
  // not a command's, not an MCP server's, and not a header's that a project's settings would fill in.
  delete process.env.HEYROBIN_API_KEY;
  // Pi would be told the same in every command: a person's own `pi` would take itself for RobinCLI. Without it Pi
  // finds this folder by the package.json above its own.
  delete process.env.PI_PACKAGE_DIR;
  // The terminal's own cursor, in the shape and rhythm the person picked for it.
  process.env.PI_HARDWARE_CURSOR ??= "1";
  // Pi asks the terminal whether it shows an agent's state. On Windows the answer never arrives, so these are taken at their name.
  if (process.platform === "win32" && showsState(process.env)) process.env.PI_PROGRAM_STATUS ??= "1";
  // No update check and no model list from Pi's makers. fd and rg, which Pi would fetch otherwise, come with RobinCLI.
  process.env.PI_OFFLINE = "1";
  process.env.PI_SKIP_VERSION_CHECK = "1";
  // One hour for Claude. Models that don't take it opt out in models.ts.
  process.env.PI_CACHE_RETENTION = "long";
  process.env.AI_AGENT = "robincode";
}
