/** RobinCLI's screen: puts our look over Pi's parts, and connects it to the account, the agent and the keys. */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { type ExtensionAPI, type ExtensionCommandContext, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { isViewportTUI } from "@earendil-works/pi-tui";
import type { AccountLink } from "../account/link.ts";
import { CALLED } from "../called.ts";
import { type BesideDesk, type ChatHooks, type WireColors, type WireOpenRequest } from "./beside-protocol.ts";
import type { BesideChild } from "./beside-shim.ts";
import type { FirstChatHandle, FirstHost } from "./beside-window.ts";
import { shortName as shortChatName } from "./screen/open-chats.ts";
import { COPIED, hold, sayCopied } from "./chats.ts";
import { CANT_SEE, excerpt, type MayRead, NO_LINES, type Picture } from "./attachments.ts";
import { Drafts } from "./draft.ts";
import { lastSaid } from "../last.ts";
import { prefersLessMotion } from "../look/motion.ts";
import { Prompts } from "../look/prompts.ts";
import type { LookSettings } from "../look/settings.ts";
import { choicesOf, keepsNothing, type Profile, shortName } from "../models/profiles.ts";
import { runsTests } from "../tools/commands.ts";
import { bodyOf, invocation } from "../tools/invocation.ts";
import { formatCount, type LineCounts } from "../tools/line-counts.ts";
import { fromHome, real } from "../tools/paths.ts";
import { beginsInPlan, type PersonalRules } from "../tools/rules.ts";
import { changesIn, type Mode, PLAN, visible } from "../tools/safety.ts";
import type { Secrets } from "../tools/secrets.ts";
import { folderOf, standing, trusted } from "../tools/trust.ts";
import { budgetOf, clock, creditLines, GAVE_UP, LOW, notOnFree, planLine, trouble, usageLines, usageRows } from "../words.ts";
import { ask, askOnScreen, sayDuring } from "./ask.ts";
import { PLAN_OFF, PLAN_ON } from "./question.ts";
import { DIFF_SUMMARY, type DiffSummary, loadDiff, turnSummary } from "./diff.ts";
import type { Door } from "./door.ts";
import type { Folder } from "./folder.ts";
import { isUnpaid } from "./free.ts";
import type { JobsRegistry } from "./jobs.ts";
import { BAD_KEYBINDINGS, defaultKeybindings, type ResolvedKeybindings } from "./keybindings.ts";
import { HELD, PLAN_LINE } from "./limits.ts";
import type { McpController } from "./mcp.ts";
import { type Models, PROVIDER } from "./models.ts";
import { PR_OPENED } from "./pr.ts";
import { spent } from "./renewal.ts";
import type { Route } from "./route.ts";
import { Around } from "./screen/around.ts";
import { confirmStop, formatQuitLine, openFork, openResume } from "./screen/chats.ts";
import { byName, type Command, COMMANDS, commandFor, commandsLike, commandWords, ELSEWHERE, IN_FRONT, isOurs, matchesCommand, meantModel, nameIn, ownCommand, TAKES_WORDS } from "./screen/commands.ts";
import { Composer } from "./screen/composer.ts";
import { attachKeyFixes, hasCommandHead, isQuitWord, openExternalEditor } from "./screen/keys.ts";
import { palette } from "./screen/palette.ts";
import { newestWaiting, restoreLabels, takeWaiting, type WaitingItem, type WaitingMode } from "./screen/waiting.ts";
import { openCurtain } from "./screen/curtain.ts";
import { diffSummaryRows, openDiff } from "./screen/diff.ts";
import { Footer } from "./screen/footer.ts";
import { createJobsWidget, openJobs } from "./screen/jobs.ts";
import { mountScreen } from "./screen/layout.ts";
import { Look } from "./screen/look.ts";
import { contextOf, effortText, listedModels, modelDetail, nextEffort, usageContextLine, usageContextRows } from "./screen/meter.ts";
import { openFile } from "./screen/open.ts";
import { openPermissions } from "./screen/permissions.ts";
import { cover, pick, show } from "./screen/picker.ts";
import { type Air, EDGES, INDENT, sheet, sheetWidth, stacked } from "./screen/sheet.ts";
import { signInOnScreen } from "./signin.ts";
import { toolRows } from "./screen/steps.ts";
import { asSaid, ends, oneLine, wrap } from "./screen/text.ts";
import { copyAnswer } from "./screen/copy.ts";
import type { Transcript } from "./screen/transcript.ts";
import { planLineRows, undoneRows } from "./screen/undone.ts";
import { bareError, setActiveView, THOUGHT_ENTRY, ViewState } from "./screen/view.ts";
import { lastUndone, UNDONE, undoableTurn, type Undone } from "./undo.ts";
import type { RestoredDraft } from "./quiet.ts";

const LEVELS: Record<string, string> = { off: "Off", minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max" };
const MODES: readonly Mode[] = ["code", "plan", "auto"];
/** In the chat's file: whether it went on in Plan mode. */
const IN_PLAN = "robin-plan";
const keptPlan = (ctx: ExtensionContext): boolean => {
  const kept = ctx.sessionManager.getBranch().findLast((entry) => entry.type === "custom" && entry.customType === IN_PLAN);
  return kept?.type === "custom" && kept.data === true;
};
/** A sentence at the foot stays at least this long, and longer where it takes longer to read. */
const HINT_MS = 2500;
/** When to ask the system whether motion is wanted: after the start, which a new process would slow down. */
const MOTION_LATER = 1500;
/** What is left is asked for again when somebody comes back after this long. */
const STALE = 10 * 60_000;

/** For somebody whose terminal opened in their home folder, or above it. */
const ADVICE = `For a project: exit, cd my-project, ${CALLED}.`;

type ScreenOptions = {
  compactAt: () => number;
  link: AccountLink;
  models: Models;
  route: Pick<Route, "mayGo">;
  settings: LookSettings;
  /** Resolved personal and default keybindings for this run. */
  keybindings?: ResolvedKeybindings;
  /** Initial mode when started with `--plan` or `--auto`. */
  mode?: Mode;
  /** The first screen, when the person signed in there. */
  begun?: Pick<Door, "look" | "typing">;
  /** Robin's opening line when started with `robin pr <number>`. */
  prOpening?: string;
  /** RobinCLI's own folder in the person's home. */
  home: string;
  /** Start with the list of past chats. */
  resume: boolean;
  /** Takes keys out of what the person typed, and puts them back for their own shell. */
  keys: Pick<Secrets, "hide" | "hideTyped" | "show" | "told" | "asTyped">;
  folder: Folder;
  mayRead: MayRead;
  rules: PersonalRules;
  /** What the person said yes to in this chat (safety.ts). */
  granted: ReadonlySet<string>;
  /** Shared untouched draft state from /undo. */
  restored?: RestoredDraft;
  /** Line counts for files that /undo would take back. */
  undoCounts?: (ctx: ExtensionContext, message: string, paths: readonly string[]) => Promise<Map<string, LineCounts>>;
  /** Background commands and helpers running in this chat. */
  jobs?: JobsRegistry;
  /** Interactive `/mcp` sheets and live server count. */
  mcp: Pick<McpController, "hasServers" | "open" | "runSubcommand">;
  /** Pipe shim when running as a further chat process (--beside). */
  beside?: BesideChild;
  /** Opens a new chat process beside this one (lazy window activation in process 1). */
  openBeside?: (request: WireOpenRequest) => Promise<boolean>;
  /** Restored user message text when started as a forked chat process. */
  forkText?: string;
  /** Returns the active InteractiveMode host once run() starts. */
  hostOf?: () => FirstHost | undefined;
  /** Releases per-chat resources (shells, outputs) when this chat shuts down. */
  cleanup?: () => void;
  /** Called once the prompt is on screen. */
  onReady: () => void;
};

/**
 * Pi leaves behind its own name and a long number (main.ts prints it after the program's end). One line says the same
 * with what RobinCLI answers to, and only what works from here: -c opens the newest chat of this folder.
 */
function sayHowToGoOn({ sessionManager }: ExtensionContext, home: string, told: (text: string) => string, shellDir?: string): void {
  const write = process.stdout.write.bind(process.stdout) as (chunk: unknown, ...rest: unknown[]) => boolean;
  process.stdout.write = ((chunk: unknown, ...rest: unknown[]) => {
    if (typeof chunk !== "string" || !chunk.includes("To resume this session:")) return write(chunk, ...rest);
    return write(`${formatQuitLine(sessionManager, home, told, shellDir)}\n`, ...rest);
  }) as typeof process.stdout.write;
}

const messageText = (content: string | readonly { type: string; text?: string }[]) => (typeof content === "string" ? content : content.map((part) => part.text ?? "").join(""));

type Held = { id?: number; text: string; pasted: boolean; mode: WaitingMode; pictures?: Picture[]; send?: () => Promise<void> | false };

export class Screen {
  private readonly options: ScreenOptions;
  private look: Look | undefined;
  /** Other parts have questions before the screen stands. They wait for it. */
  private standing = Promise.withResolvers<Look>();
  private readonly around = new Around((text) => this.options.keys.told(text, ""));
  private composer: Composer | undefined;
  private drafts: Drafts | undefined;
  private outgoingDraft: { drafts: Drafts; session: string; persisted: boolean } | undefined;
  private draftFolder: string | undefined;
  private nextWaitingId = 0;
  private readonly excerpts = new Map<string, string>();
  private openPalette: (() => void) | undefined;
  private transcript: Transcript | undefined;
  private ctx: ExtensionContext | undefined;
  /** Pi can still paint the previous transcript after its extension context has closed. */
  private activeChat: ExtensionContext["sessionManager"] | undefined;
  /** Esc was pressed and the run has not ended yet. What is sent now waits here: Pi would add it to the run that is stopped. */
  private isStopping = false;
  private held: Held[] = [];
  private drainTimer: NodeJS.Timeout | undefined;
  /** When the account was last asked. */
  private asked = 0;
  /** How the answer that just ended went wrong, and how often it has been tried again. */
  private broken: string | undefined;
  private status: number | undefined;
  private tries = 0;
  private ended: "answered" | "stopped" | "failed" = "answered";
  /** The model signalled a finished plan via question({ about: "plan" }) in the active turn. */
  private hasPlan = false;
  private planPrompt: AbortController | undefined;
  private diffOpen = false;
  private reviewing = false;
  private side?: AbortController;
  private pi: ExtensionAPI | undefined;
  private desk: BesideDesk | undefined;
  private stdinFocusHandler: ((data: Buffer | string) => void) | undefined;
  private asking = false;
  private confirmAbort: AbortController | undefined;
  private closingReason: "close" | "exit" | "lost" | undefined;
  private externalEditor: string | undefined;

  constructor(options: ScreenOptions) {
    this.options = options;
    if (options.beside) this.desk = options.beside;
  }

  broadcastTrust(cwd: string): void {
    this.desk?.trust(cwd);
  }
  get keepingWorktree(): boolean { return this.closingReason === "close" || this.closingReason === "lost"; }

  private isBusy(ctx: ExtensionContext | undefined, look: Look | undefined): boolean {
    if (!ctx || !look) return false;
    return !ctx.isIdle() || look.hasRunningJobs() || look.runsShell() || look.activity.kind !== "idle";
  }

  private applyFocus(on: boolean): void {
    this.look?.bird.tell({ type: "focus", on });
    this.around.focus(on);
    if (on && Date.now() - this.asked > STALE) void this.refresh();
  }

  attachDesk(desk: BesideDesk, host: FirstHost): void {
    this.desk = desk;
    if (this.look) {
      this.look.openChats = () => desk.list();
      this.look.changed = () => desk.report();
    }
    this.around.setDesk(desk);
    const term = host.renderer.terminal as unknown as { setProgress(a: boolean): void; restoreOnExit(): void };
    term.setProgress = (active: boolean) => desk.progress(active);
    host.handleCtrlZ = () => desk.suspend();
    if (desk.isChild) {
      term.restoreOnExit = () => {};
      host.unregisterSignalHandlers();
    } else if (this.ctx) this.drafts?.keepWith(this.ctx.sessionManager.getSessionId());
    desk.report();
  }

  chatHooks(host: FirstHost): ChatHooks {
    return {
      state: () => ({
        name: this.around.label,
        state: this.look?.question || this.ended === "failed" ? "waiting" : this.isBusy(this.ctx, this.look) ? "working" : "idle",
        cwd: this.ctx?.cwd ?? process.cwd(),
        ...(this.ctx?.sessionManager.getSessionFile() ? { path: this.ctx.sessionManager.getSessionFile() } : {}),
        ...(this.look ? { theme: this.look.themeId } : {}),
      }),
      onVisible: (on, focused) => {
        const renderer = host.renderer as unknown as { stopped: boolean; cancelRenderTimer(): void; invalidate(): void; renderNow(force?: boolean): void };
        if (!on) {
          this.confirmAbort?.abort();
          this.confirmAbort = undefined;
          this.drafts?.flush();
          if (this.look?.question) this.look.question.armedAt = undefined;
          this.look?.setHidden(true);
          renderer.stopped = true;
          renderer.cancelRenderTimer();
          return;
        }
        this.applyFocus(focused);
        if (this.look) {
          this.look.switchedAt = Date.now() + 400;
          this.look.setHidden(false);
        }
        renderer.stopped = false;
        renderer.invalidate();
        renderer.renderNow(true);
      },
      onFocus: (on) => this.applyFocus(on),
      onColors: (colors: WireColors, scheme: "dark" | "light") => {
        const tc = host.themeController;
        if (!tc) return;
        if (colors.background || colors.foreground || colors.palette) tc.applyTerminalColors?.(colors);
        if (!colors.background) tc.applyTerminalColorSchemeChange?.(scheme);
        if (this.look && this.ctx) this.look.ground = this.ctx.ui.theme;
        if (!this.look?.hidden) {
          host.renderer.invalidate();
          host.updateEditorBorderColor?.();
          host.renderer.requestRender(true);
        }
      },
      onList: () => this.look?.refresh(),
      onTrust: (cwd) => {
        this.options.folder.syncTrust(cwd);
        this.look?.refresh();
      },
      onRename: (name) => {
        if (this.pi && this.ctx && this.look) this.applyRename(this.pi, this.ctx, this.look, name);
      },
      onSay: (text, ink) => this.look?.say(text, ink),
      onShutdown: async (reason) => {
        this.closingReason = reason;
        const ctx = this.ctx;
        const quitLine = reason === "exit" && ctx ? formatQuitLine(ctx.sessionManager, this.options.home, (text) => this.options.keys.told(text, ""), this.options.beside?.startedIn) : undefined;
        let transcript: string | undefined;
        if (reason === "exit" && this.desk?.isChild && this.look && !this.look.hidden && isViewportTUI(host.renderer) && this.transcript && !this.transcript.isEmpty) {
          this.look.leaving = true;
          this.look.touch("all");
          const lines = this.transcript.render(Math.max(1, host.renderer.terminal.columns))
            .map((line) => line.replace(/^(?:\x1b\]133;[ABC](?:\x07|\x1b\\))+/, ""));
          if (lines.length) transcript = `${lines.join("\x1b[0m\r\n")}\x1b[0m\r\n`;
        }
        const renderer = host.renderer as unknown as { stopped: boolean; cancelRenderTimer(): void; exitRestoreHandler?: () => void };
        renderer.stopped = true;
        renderer.cancelRenderTimer();
        if (renderer.exitRestoreHandler) process.off("exit", renderer.exitRestoreHandler);
        host.themeController?.disableAutoSync?.();
        this.confirmAbort?.abort();
        this.look?.dismissQuestions();
        const file = ctx?.sessionManager.getSessionFile();
        if (reason === "close") {
          if (ctx && file && existsSync(file)) this.drafts?.keepWith(ctx.sessionManager.getSessionId());
          else this.drafts?.discard();
        } else this.drafts?.flush(true);
        if (ctx && !ctx.isIdle()) ctx.abort();
        try { await host.runtimeHost.dispose(); } catch { /* Closing. */ }
        try { host.runtimeHost.services.modelRuntime?.dispose?.(); } catch { /* Closing. */ }
        this.options.cleanup?.();
        this.composer?.dispose();
        this.composer = undefined;
        this.look?.dispose();
        return quitLine || transcript ? { ...(quitLine ? { quitLine } : {}), ...(transcript ? { transcript } : {}) } : undefined;
      },
      onForceKill: () => this.options.cleanup?.(),
    };
  }

  firstHandle(host: FirstHost, info: { home: string; startEnv: NodeJS.ProcessEnv; noSession: boolean; leave?: () => Promise<void> }): FirstChatHandle {
    return {
      ...this.chatHooks(host),
      host,
      ...info,
      editor: () => this.externalEditor,
      detachStdin: () => {
        if (!this.stdinFocusHandler) return;
        process.stdin.off("data", this.stdinFocusHandler);
        this.stdinFocusHandler = undefined;
      },
      quitAll: () => {
        if (this.ctx && this.look) this.exit(this.ctx, this.look);
      },
    };
  }

  /** Opens /jobs (or one job by id) from a click or /bgN shortcut. */
  readonly openJobs = (ctx: ExtensionContext, wanted = ""): void => {
    if (this.look && this.options.jobs) void openJobs(ctx.ui, this.look, this.options.jobs, wanted);
  };

  /** How much the person lets the agent do right now. */
  private savedMode: Mode = "code";
  readonly mode = (): Mode => this.look?.mode ?? this.options.mode ?? this.savedMode;
  readonly planReady = (): void => {
    this.hasPlan = true;
  };
  private cancelPlan(): void {
    this.planPrompt?.abort();
    this.planPrompt = undefined;
  }

  /** Looks at every answer before the parts that mend or explain it, so it is known afterwards what they did. */
  readonly watch = (pi: ExtensionAPI): void => {
    pi.on("session_start", (_event, ctx) => {
      this.savedMode = keptPlan(ctx) ? "plan" : "code";
      this.hasPlan = false;
      this.cancelPlan();
    });
    // A chat that was in Plan mode is so again when it is opened another day.
    // Putting the mode in `sections.mode` lets steady.ts turn switches into `<system-update>` without breaking the cache.
    pi.on("before_agent_start", (event, ctx) => {
      this.hasPlan = false;
      this.cancelPlan();
      const isPlan = this.mode() === "plan";
      if (isPlan !== keptPlan(ctx)) pi.appendEntry(IN_PLAN, isPlan);
      const wasPlan = ctx.sessionManager.buildSessionProjection().messages.some(
        (message) =>
          (message.role === "system" && typeof message.sections?.mode === "string" && message.sections.mode.includes("Plan mode is on")) ||
          (message.role === "toolResult" && message.isError && message.content.some((part) => part.type === "text" && part.text.includes(PLAN))),
      );
      if (isPlan) event.systemPromptOptions.sections.mode = PLAN_ON;
      else if (wasPlan) event.systemPromptOptions.sections.mode = PLAN_OFF;
    });
    pi.on("before_provider_headers", () => {
      this.status = undefined;
    });
    pi.on("after_provider_response", ({ status }) => {
      this.status = status;
    });
    pi.on("message_end", ({ message }) => {
      if (message.role === "assistant") this.broken = message.stopReason === "error" ? (message.errorMessage ?? "") : undefined;
    });
  };

  readonly extension = (pi: ExtensionAPI): void => {
    this.pi = pi;
    const { home, resume, onReady } = this.options;
    const prompts = new Prompts(join(home, "prompts.jsonl"));
    pi.on("before_agent_start", (event) => {
      if (event.messageType !== "user") return undefined;
      const content = this.excerpts.get(event.prompt);
      if (!content) return undefined;
      this.excerpts.delete(event.prompt);
      return { message: { customType: "robin-lines", content, display: false } };
    });
    pi.registerEntryRenderer<Undone>(UNDONE, ({ data }) => (this.look && data ? undoneRows(this.look, data, () => this.undone()?.from.end === data.from?.end) : undefined));
    pi.registerEntryRenderer<{ text: string }>(PLAN_LINE, ({ data }) => (this.look && data ? planLineRows(this.look, data.text) : undefined));
    pi.registerEntryRenderer<{ text: string }>(PR_OPENED, ({ data }) => (this.look && data ? {
      invalidate() {},
      render: (width) => wrap(this.look!.paint.fg("ink", this.look!.told(data.text, ""), "page"), width),
    } : undefined));
    pi.registerEntryRenderer<DiffSummary>(DIFF_SUMMARY, ({ data }) => {
      if (this.look && data) return diffSummaryRows(this.look, data, () => {
        if (this.ctx && this.look) void this.showDiff(this.ctx, this.look, "last", data.message);
      });
      return undefined;
    });
    // Pi stores one transformer per extension. Keep the picture label together
    // without displacing the key names on any other surface.
    pi.registerMarkdownTransformer((text, { messageType }) => {
      const shown = this.options.keys.told(text, ""); // A dollar would begin a formula here.
      return messageType === "user" ? shown.replace(/\[picture (\d+)\]/g, "[picture\u00a0$1]") : shown;
    });
    pi.on("context", ({ messages }) => {
      for (const message of messages) {
        if (message.role !== "user") continue;
        if (typeof message.content === "string") message.content = bodyOf(message.content);
        else for (const part of message.content) if (part.type === "text") part.text = bodyOf(part.text);
      }
      return { messages };
    });
    pi.registerToolRenderer((name, next) => (this.look ? toolRows(this.look)(name, next) : next()));
    pi.registerCommand("usage", {
      description: COMMANDS.usage.words,
      handler: async (_args, ctx) => {
        const fresh = this.refresh();
        if (this.look) {
          // What is known stands there at once, and what has changed since comes into it.
          this.look.during("Reaching HeyRobin", fresh);
          return await this.showUsage(ctx, this.look);
        }
        await fresh;
        const hasMessage = ctx.sessionManager.getBranch().some((entry) => entry.type === "message");
        const extra = hasMessage ? usageContextLine(contextOf(ctx.getContextUsage(), this.options.compactAt())) : undefined;
        ctx.ui.notify([...usageLines(this.options.link.known, this.options.link.payer, spent(ctx)), ...(extra ? [extra] : [])].join("\n"));
      },
    });
    this.registerHidden(pi);
    signInOnScreen(async (ui, make) => {
      const look = await this.standing.promise;
      const previous = look.sheetFooter;
      look.sheetFooter = () => "";
      await cover<void>(ui, look, (tui, _keys, done) => {
        const { part, leave } = make(() => tui.requestRender(), done);
        return {
          invalidate() {},
          render(room) {
            const columns = Math.min(room, sheetWidth(look));
            const drawn = (air: Air) => stacked(part.parts(look.paint, columns - INDENT * 2), columns, air);
            // Keep the keys in the sheet even when it covers the composer.
            const { rows, width } = (["around", "between"] as const).map(drawn).find(({ rows }) => rows.length + EDGES <= look.dock().row + look.composerRows) ?? drawn("none");
            return sheet(look, rows, width, room);
          },
          handleInput(data) {
            if (!part.press(data)) leave();
          },
        };
      }).finally(() => { look.sheetFooter = previous; look.refresh(); });
    });
    sayDuring((words, work) => this.look?.during(words, work));
    askOnScreen(async (question, signal) => {
      // A first visit ends when they pick a theme or start writing. Later
      // questions, including the offer to build a plan, belong to this chat.
      if ((this.look?.choosing ?? !this.options.settings.theme) && !question.blocks && !question.soon) return undefined;
      const look = await this.standing.promise;
      if (!this.ctx || signal?.aborted) return undefined;
      return this.around.waits(this.ctx, question, () => look.ask(question, signal));
    });

    pi.on("session_shutdown", (event, ctx) => {
      this.ctx = undefined;
      this.standing = Promise.withResolvers<Look>();
      this.look?.dismissQuestions();
      this.side?.abort();
      this.drafts?.flush(true);
      const file = ctx.sessionManager.getSessionFile();
      this.outgoingDraft = event.reason !== "quit" && this.drafts
        ? { drafts: this.drafts, session: ctx.sessionManager.getSessionId(), persisted: Boolean(file && existsSync(file)) }
        : undefined;
      this.drafts = undefined;
      this.excerpts.clear();
      clearTimeout(this.drainTimer);
      this.drainTimer = undefined;
      this.held.length = 0;
      this.activeChat = undefined;
      if (event.reason === "quit") hold(undefined);
      if (ctx.mode === "tui" && event.reason === "quit" && !this.closingReason) sayHowToGoOn(ctx, home, (text) => this.options.keys.told(text, ""), this.options.beside?.startedIn);
    });

    pi.on("session_start", (event, ctx) => {
      this.ctx = ctx;
      this.activeChat = ctx.sessionManager;
      if (ctx.mode !== "tui") return;
      hold(ctx.sessionManager.getSessionFile());
      const recovered = this.mount(pi, ctx, prompts, event.reason);
      if (this.options.beside) {
        const host = this.options.hostOf?.();
        if (host) {
          const hooks = this.chatHooks(host);
          this.options.beside.attach(hooks);
          this.attachDesk(this.options.beside, host);
          hooks.onColors(this.options.beside.colors, this.options.beside.scheme);
        }
        this.applyFocus(this.options.beside.focused);
      }
      if (sayCopied()) this.look?.say(COPIED, "careful");
      if (event.reason !== "startup") return;
      if (this.options.keybindings?.unreadable) this.look?.say(BAD_KEYBINDINGS, "careful");
      if (this.options.prOpening && !ctx.sessionManager.getBranch().some((entry) => entry.type === "custom" && entry.customType === PR_OPENED)) {
        pi.appendEntry(PR_OPENED, { text: this.options.prOpening });
      }
      if (this.options.forkText !== undefined) {
        this.composer?.setText(asSaid(this.options.forkText));
        this.look?.say("This is a new chat. The old one stays as it was.");
      }
      onReady();
      this.options.beside?.markReady();
      const entered = this.options.begun?.typing.replay((key) => this.composer?.handleInput(key));
      // A recovered draft must never go out because Enter was pressed before it was visible.
      if (entered && !recovered && !this.look?.choosing) {
        const early = this.composer?.getText();
        if (early) setTimeout(() => this.composer?.getText() === early && this.composer.handleInput("\r"), 0);
      }
      // Pi takes commands once this event is over.
      if (resume) setTimeout(() => this.composer?.pass("/robin-resume"), 0);
    });
    this.follow(pi);
  };

  /** Commands that need what only a command is given: to open, fork or start another chat. */
  private registerHidden(pi: ExtensionAPI): void {
    const hidden = (name: string, handler: (ctx: ExtensionCommandContext, look: Look, wanted: string) => Promise<unknown>) =>
      pi.registerCommand(`robin-${name}`, { handler: async (args, ctx) => void (this.look && (await handler(ctx, this.look, args.trim()))) });
    hidden("new", async (ctx, look) => {
      const next = await confirmStop(ctx, look);
      if (next === "beside") {
        if (!(await this.options.openBeside?.({ kind: "new", cwd: ctx.cwd, ...(look.mode === "plan" ? { plan: true } : {}) }))) look.hint("I couldn't open that chat.");
      } else if (next === "replace") await ctx.newSession();
    });
    hidden("resume", (ctx, look, wanted) =>
      openResume({
        pi,
        ctx,
        look,
        home: this.options.home,
        wanted,
        ...(this.options.openBeside ? { openBeside: this.options.openBeside } : {}),
        onNamed: (current) => this.around.name(current),
        onRefreshLast: () => this.refreshLast(ctx, look),
        hideTyped: (text) => this.options.keys.hideTyped(text),
      }),
    );
    hidden("fork", (ctx, look) =>
      openFork(ctx, look, this.options.openBeside, () => {
        const draft = this.composer?.getText() ?? "";
        if (asSaid(draft) !== draft) this.composer?.setText(asSaid(draft));
      }),
    );
  }

  private refreshLast(ctx: ExtensionContext, look: Look): void {
    look.last = visible(oneLine(look.told(asSaid(lastSaid(this.options.home, ctx.cwd) ?? ""), "")));
  }

  private applyRename(pi: ExtensionAPI, ctx: ExtensionContext, look: Look, raw: string): void {
    const clean = oneLine(raw);
    if (!clean) return;
    const hidden = this.options.keys.hideTyped(clean);
    pi.setSessionName(hidden);
    this.around.name(ctx);
    this.refreshLast(ctx, look);
    look.hint(`Named ${visible(look.told(hidden, ""))}.`);
  }

  private mount(pi: ExtensionAPI, ctx: ExtensionContext, prompts: Prompts, reason?: string): boolean {
    const { ui } = ctx;
    const { settings, models } = this.options;
    const look = (this.look ??= this.begin(ctx, settings));
    look.keys = this.options.keybindings ?? defaultKeybindings();
    this.standing.resolve(look);
    // Pi removes extension input listeners on every switch.
    ui.onTerminalInput(() => {
      look.bird.tell({ type: "typing" });
      return undefined;
    });
    const folder = real(ctx.cwd);
    const moved = this.draftFolder !== undefined && this.draftFolder !== folder;
    const outgoing = this.outgoingDraft;
    this.outgoingDraft = undefined;
    const drafts = this.drafts = new Drafts(this.options.home, folder, (text) => this.options.keys.hide(text), ctx.sessionManager.getSessionId(), Boolean(this.desk));
    const saved = drafts.read();
    const prevText = this.composer?.draft ?? "";
    const previous = !moved && this.composer ? this.composer.pictures.in(prevText) : [];
    this.draftFolder = folder;
    look.choosing = !settings.theme && !this.options.beside?.theme;
    look.renaming = false;
    look.queue = [];
    if (keptPlan(ctx) && !this.options.mode) look.mode = "plan";
    look.modelName = models.find(ctx.model?.id)?.name ?? ctx.model?.name ?? "";
    look.effort = effortText(ctx.model, pi.getThinkingLevel());
    look.context = contextOf(ctx.getContextUsage(), this.options.compactAt());
    look.told = (text, before) => this.options.keys.told(text, before);
    look.asTyped = (text) => this.options.keys.asTyped(text);
    look.hide = (text) => this.options.keys.hide(text);
    const cwd = ctx.cwd;
    look.opens = (name) => openFile(look, name, cwd);
    look.openResume = () => this.composer?.pass("/robin-resume");
    look.hasRunningJobs = () => !!this.options.jobs?.running().length;
    look.onlyLooks = () => (trusted(cwd) || this.options.granted.has(changesIn(cwd)) ? [] : [...(standing(cwd) === "home" ? [] : ["only looking, /trust changes it"]), "only looking"]);
    look.cwd = fromHome(ctx.cwd);
    this.refreshLast(ctx, look);
    look.advice = standing(ctx.cwd) !== "home" ? "" : folderOf(ctx.cwd) === real(homedir()) ? `Home folder. ${ADVICE}` : ADVICE;
    look.view = new ViewState();
    look.view.thoughts.attach(() => {
      look.touch("newest");
      look.refresh();
    });
    look.view.thoughts.load(ctx.sessionManager.getBranch());
    setActiveView(look.view.thoughts, () => {
      look.touch("all");
      look.refresh();
    });
    ui.setHiddenThinkingLabel("▸ Thought");
    // Our light shows that work goes on. Pi's own sign would ask for a new frame twelve times a second, unseen.
    ui.setWorkingIndicator({ frames: [] });
    ui.setHeader(() => ({ render: () => [], invalidate() {} }));
    ui.setFooter((_tui, _theme, data) => new Footer(look, data));
    if (this.options.jobs) {
      const registry = this.options.jobs;
      ui.setWidget("robin-jobs", (tui) => createJobsWidget(tui, look, registry, () => void openJobs(ui, look, registry)));
    }
    ui.setEditorComponent((tui, _theme, keys) => {
      this.composer?.dispose();
      look.attach(tui);
      attachKeyFixes(tui, look);
      this.around.attach(tui);
      this.transcript = mountScreen(tui, look);
      this.externalEditor = (pi.getSettings() as { externalEditor?: string }).externalEditor;
      const openEditor = () => void openExternalEditor(
        tui,
        () => composer.getExpandedText(),
        (text) => composer.setText(text),
        look,
        ctx.cwd,
        this.externalEditor,
        this.desk ? (file) => this.desk!.editExternal(file) : undefined,
      );
      const changeWaiting = (index: number): void => {
        const item = look.queue[index];
        if (!item) return;
        const held = this.held.findIndex((line) => line.id === item.id);
        if (held >= 0) this.held.splice(held, 1);
        else {
          const heldIds = new Set(this.held.map((line) => line.id));
          let fromEnd = 0;
          for (let i = index + 1; i < look.queue.length; i++) {
            const later = look.queue[i]!;
            if (!heldIds.has(later.id) && later.mode === item.mode && later.prompt === item.prompt) fromEnd++;
          }
          if (!takeWaiting(tui, { prompt: item.prompt, mode: item.mode, fromEnd })) return;
        }
        look.queue.splice(index, 1);
        composer.keepDraft();
        if (item.pictures.length) composer.pictures.restore(item.pictures);
        composer.setText(item.text);
        look.refresh();
      };
      const cycleMode = () => {
        this.cancelPlan();
        look.mode = MODES[(MODES.indexOf(look.mode) + 1) % MODES.length]!;
        // The mode stands where a note would.
        look.heard();
        look.refresh();
      };
      this.openPalette = () => {
        settings.save({ palette: true });
        const messages = ctx.sessionManager.getBranch().flatMap((entry) => entry.type === "message" ? [entry.message.role] : []);
        const allowed = (name: Command) => {
          if (name === "close") return Boolean(this.desk?.several);
          if (name === "undo") return ctx.isIdle() && !!undoableTurn(ctx.sessionManager).work;
          if (name === "fork") return messages.includes("user");
          if (name === "compact") return ctx.isIdle() && messages.includes("user");
          if (name === "redo") return ctx.isIdle() && this.undone();
          if (name === "jobs") return this.options.jobs?.hasAny() ?? false;
          if (name === "btw") return !ctx.isIdle();
          if (name === "mcp") return this.options.mcp.hasServers();
          if (name === "copy") return messages.includes("assistant");
          if (name === "effort") return ctx.model && getSupportedThinkingLevels(ctx.model).length > 1;
          return true;
        };
        const toggle = (tui as unknown as { toggleSearch?(): void }).toggleSearch;
        void palette(ctx.ui, look, {
          known: trusted(ctx.cwd),
          commands: (Object.keys(COMMANDS) as Command[]).filter(allowed),
          run: (name) => {
            const pass = this.run(pi, look, name, `/${name}`);
            if (pass) composer.fromPalette(pass);
          },
          undo: () => void this.takeBack(ctx, look),
          rename: messages.includes("user") ? () => composer.startRename() : undefined,
          history: () => void this.searchPrompts(ctx, look, prompts),
          editor: openEditor,
          mode: cycleMode,
          change: () => changeWaiting(newestWaiting(look.queue)),
          tools: () => look.view?.toggleLastTurn?.(),
          search: toggle?.bind(tui),
        });
      };
      const composer = new Composer(tui, keys, look, {
        mayRead: this.options.mayRead,
        changed: () => {
          if (this.drafts !== drafts || !this.composer || this.composer !== composer) return;
          drafts.schedule(() => {
            const text = composer.draft;
            return { text, pictures: composer.pictures.in(text) };
          });
        },
        submit: (text, pasted, mode) => this.submit(pi, prompts, look, text, pasted, mode),
        hideTyped: (text) => this.options.keys.hideTyped(text),
        remember: (text) => prompts.add(this.options.keys.hideTyped(text)),
        cycleMode,
        cycleEffort: () => this.cycleEffort(pi, ctx, look),
        searchHistory: () => void this.searchPrompts(ctx, look, prompts),
        openEditor,
        palette: this.openPalette,
        changeWaiting,
        quit: () => this.quit(ctx, look),
        takeBack: () => void this.takeBack(ctx, look),
        stopping: () => {
          restoreLabels(tui, look.queue);
          this.stopping(look);
        },
        compacted: () => {
          if (!this.drainTimer && this.held.length) this.restoreHeld(this.held.splice(0));
        },
        retryReason: () => trouble(this.broken ?? ""),
      });
      for (const text of prompts.entries) composer.addToHistory(text);
      this.composer = composer;
      openCurtain(tui);
      return composer;
    });
    let recovered = false;
    if (this.composer) {
      const carried = this.composer.getExpandedText();
      const takingSaved = Boolean(saved && (moved || !carried || carried === look.asTyped(saved.text) || (reason === "resume" && drafts.hasOwn)));
      if (outgoing && carried && (moved || (takingSaved && (!saved || carried !== look.asTyped(saved.text))))) {
        outgoing.drafts.keepWith(outgoing.session, outgoing.persisted, { text: carried, pictures: previous });
      }
      // Pi copies text, but not attachments, into the next editor. Never carry them to a different folder.
      if (moved) this.composer.setText("");
      const current = this.composer.getExpandedText();
      if (takingSaved && saved) {
        this.composer.pictures.restore(saved.pictures);
        if (!current || current !== look.asTyped(saved.text)) {
          recovered = true;
          this.composer.setText(saved.text);
        }
      } else {
        drafts.forgetOrphan();
        if (current && previous.length) {
          this.composer.pictures.restore(previous);
          this.composer.pictures.keep(current);
        }
        if (current && (!saved || current !== look.asTyped(saved.text))) {
          const box = this.composer;
          drafts.schedule(() => {
            const text = box.draft;
            return { text, pictures: box.pictures.in(text) };
          });
        }
      }
    }
    this.completeCommands(pi, ctx);
    this.around.name(ctx);
    this.updateBudget();
    return recovered;
  }

  /** What happens once per window, however many chats are opened in it. */
  private begin(ctx: ExtensionContext, settings: LookSettings): Look {
    const look = this.options.begun?.look ?? new Look(ctx.ui.theme, settings);
    if (this.options.restored) look.restored = this.options.restored;
    look.ground = ctx.ui.theme;
    if (this.options.mode) look.mode = this.options.mode;
    else if (beginsInPlan()) look.mode = "plan";
    if (this.options.beside?.theme) look.themeId = this.options.beside.theme;
    look.entering = undefined;
    setTimeout(() => {
      prefersLessMotion((still) => {
        look.light.still = still;
        look.bird.setStill(still);
        settings.save({ still });
      });
    }, MOTION_LATER).unref();
    // Pi keeps the terminal's word about its focus to itself, so it is read here a second time.
    if (!this.options.beside) {
      this.stdinFocusHandler = (data: Buffer | string) => {
        for (const [, on] of String(data).matchAll(/\x1b\[([IO])/g)) this.applyFocus(on === "I");
      };
      process.stdin.on("data", this.stdinFocusHandler);
    }
    return look;
  }

  // ---- the account

  /** Asks the account what is left. */
  async refresh(): Promise<void> {
    this.asked = Date.now();
    await this.options.link.refresh();
    this.updateBudget();
  }

  private updateBudget(): void {
    if (!this.look) return;
    if (this.ctx) this.look.context = contextOf(this.ctx.getContextUsage(), this.options.compactAt());
    this.look.setBudget(budgetOf(this.options.link.known, this.options.link.payer));
    this.look.refresh();
  }

  // ---- what the agent does

  private follow(pi: ExtensionAPI): void {
    pi.on("model_select", ({ model }, ctx) => {
      if (!this.look) return;
      this.look.modelName = this.options.models.find(model.id)?.name ?? model.name;
      this.look.effort = effortText(model, pi.getThinkingLevel());
      this.look.context = contextOf(ctx.getContextUsage(), this.options.compactAt());
      this.look.refresh();
    });
    pi.on("thinking_level_select", ({ level }, ctx) => {
      if (!this.look) return;
      this.look.effort = effortText(ctx.model, level);
      this.look.refresh();
    });
    pi.on("turn_end", (_event, ctx) => {
      if (this.look) this.look.context = contextOf(ctx.getContextUsage(), this.options.compactAt());
    });
    pi.on("session_compact", (_event, ctx) => {
      if (!this.look) return;
      this.look.context = contextOf(ctx.getContextUsage(), this.options.compactAt());
      this.look.refresh();
    });
    pi.on("session_tree", (_event, ctx) => {
      if (!this.look) return;
      this.look.context = contextOf(ctx.getContextUsage(), this.options.compactAt());
      this.look.refresh();
    });
    pi.on("agent_start", () => {
      this.ended = "answered";
      this.around.begins();
    });
    pi.on("message_start", ({ message }, ctx) => {
      const { look } = this;
      if (!look) return;
      if (message.role === "user") {
        // Somebody who gives work to do doesn't want to pick a theme now. The next start asks again.
        look.choosing = false;
        const text = messageText(message.content).trim();
        const matches = (queued: WaitingItem, mode: WaitingMode) => queued.mode === mode && (queued.prompt === text || queued.text === text);
        const at = look.queue.findIndex((queued) => matches(queued, "steer"));
        const removed = at >= 0 ? at : look.queue.findIndex((queued) => matches(queued, "followUp"));
        if (removed >= 0) look.queue.splice(removed, 1);
        this.tries = 0;
        look.moves();
        this.around.name(ctx, messageText(message.content));
      }
      if (message.role === "assistant") {
        look.view.thoughts.startMessage(message);
        if (this.tries > 0) this.transcript?.hideBrokenAnswer();
      }
    });
    pi.on("message_update", ({ message, assistantMessageEvent }) => {
      const { type } = assistantMessageEvent;
      if (message.role === "assistant") this.look?.view.thoughts.update(message, assistantMessageEvent);
      // An opened thought can change with every part of the answer.
      if (type === "thinking_delta") this.look?.touch("newest");
      if (type === "text_delta" || type === "toolcall_start") this.look?.moves();
      if (this.look?.bird.isThinking) this.look.bird.tell({ type: "working" });
    });
    pi.on("tool_execution_start", ({ toolCallId }) => {
      this.look?.runs(toolCallId, true);
      this.look?.bird.tell({ type: "tool" });
    });
    pi.on("tool_execution_end", ({ toolCallId }) => this.look?.runs(toolCallId, false));
    pi.on("tool_result", ({ toolName, input, isError }) => {
      if ((toolName === "bash" || toolName === "powershell") && runsTests(String(input.command))) this.look?.bird.tell({ type: "tests", passed: !isError });
    });
    pi.on("message_end", ({ message }) => {
      if (message.role !== "assistant") return;
      this.transcript?.hideCalls(new Set(message.content.flatMap((part) => (part.type === "toolCall" ? [part.id] : []))));
      const thought = this.look?.view.thoughts.finish(message);
      if (thought && message.stopReason !== "error") pi.appendEntry(THOUGHT_ENTRY, thought);
    });
    // Runs after limits.ts and renewal.ts. What is still an error by now, Pi tries again.
    pi.on("message_end", ({ message }) => {
      if (message.role !== "assistant" || !this.look) return;
      const said = (message as { [HELD]?: string })[HELD] ?? messageText(message.content.slice(-1) as { type: string; text?: string }[]);
      if (this.broken === undefined && !GAVE_UP.has(said)) {
        this.tries = 0;
        this.ended = message.stopReason === "aborted" ? "stopped" : "answered";
        this.around.fails(undefined);
        return;
      }
      this.tries++;
      if (message.stopReason === "error") return;
      // Without words of ours the request simply goes out again.
      if (!/\w/.test(said)) return;
      this.tries = 0;
      this.ended = "failed";
      const line = oneLine(said);
      this.look.failures.add(line);
      if (this.broken !== undefined) {
        const { keys } = this.options;
        this.look.view.rememberError(message, line, bareError(this.broken, this.status, (t) => keys.told(keys.hide(t), "")));
      }
      this.around.fails(line);
    });
    pi.on("agent_settled", async (event, ctx) => {
      const wasStopping = this.isStopping;
      this.isStopping = false;
      const askPlan = this.hasPlan && !event.aborted && this.ended === "answered" && this.mode() === "plan" && !this.held.length;
      this.hasPlan = false;
      if (!wasStopping && (event.aborted || this.ended === "failed") && this.held.length) {
        this.restoreHeld(this.held.splice(0), false);
      }
      if (this.look) {
        const keptIds = new Set(this.held.map((line) => line.id).filter((id): id is number => id !== undefined));
        this.look.queue = this.look.queue.filter((item) => keptIds.has(item.id));
        this.look.context = contextOf(ctx.getContextUsage(), this.options.compactAt());
      }
      this.goOn();
      this.look?.bird.ends(this.ended);
      if (ctx.mode === "tui") {
        const { home, mayRead } = this.options;
        const current = this.ctx;
        const session = ctx.sessionManager.getSessionId();
        const summary = await turnSummary(join(home, "undo"), session, ctx.sessionManager.getBranch(), ctx.cwd, undefined, mayRead).catch(() => undefined);
        if (!current || current !== this.ctx) return;
        if (summary && current.sessionManager.getSessionId() === session) pi.appendEntry(DIFF_SUMMARY, summary);
      }
      if (this.ended !== "stopped") this.around.ends(ctx);
      if (askPlan && ctx.hasUI && this.look) {
        this.cancelPlan();
        const stop = (this.planPrompt = new AbortController());
        setTimeout(() => void this.offerPlan(ctx, stop), 0);
      }
      await this.refresh();
    });
    pi.on("session_compact", () => this.goOn());
    pi.on("session_shutdown", () => {
      this.cancelPlan();
      this.look?.view.thoughts.dispose();
      this.look?.setActivity({ kind: "idle" });
    });
  }

  /** Offers to switch out of Plan mode and build once the model signalled a finished plan. */
  private async offerPlan(ctx: ExtensionContext, stop: AbortController): Promise<void> {
    if (stop.signal.aborted || !this.look || this.look.leaving || this.mode() !== "plan") return;
    const choice = await ask(ctx, {
      title: "Shall I build this?",
      choices: [
        { id: "no", label: "Not yet" },
        { id: "yes", label: "Build it" },
        { id: "auto", label: "Build it in Auto" },
      ],
      kind: "question",
      placeholder: "Or tell me what to change",
      instead: "instead",
      signal: stop.signal,
    });
    if (this.planPrompt === stop) this.planPrompt = undefined;
    if (stop.signal.aborted || !this.look || this.look.leaving || this.mode() !== "plan") return;
    if (choice !== "yes" && choice !== "auto") return;
    this.look.mode = choice === "auto" ? "auto" : "code";
    this.look.heard();
    this.look.refresh();
    this.composer?.pass("Build the plan.");
  }

  // ---- what the person types

  private stopping(look: Look): void {
    clearTimeout(this.drainTimer);
    this.drainTimer = undefined;
    // Pi puts the queued words back synchronously after this callback. Reunite the markers with their bytes.
    const pictures = look.queue.flatMap((item) => item.pictures);
    if (pictures.length && this.composer) this.composer.pictures.restore([...pictures, ...this.composer.pictures.in(this.composer.getText())]);
    // Any held lines (queued during /compact, waiting for a later turn, or typed after a first Esc) return to the box.
    if (this.held.length) this.restoreHeld(this.held.splice(0));
    // Stopping a shortening ends no run, so nothing would tell when to go on.
    if (look.activity.kind !== "compacting" && !this.ctx?.isIdle()) this.isStopping = true;
    // Pi puts what waited in line back into the box.
    look.queue = [];
  }

  private restoreHeld(items: readonly Held[], beforeDraft = true): void {
    if (!items.length || !this.ctx) return;
    const ids = new Set(items.map((item) => item.id).filter((id): id is number => id !== undefined));
    const pictures = [
      ...items.flatMap((item) => item.pictures ?? []),
      ...(this.look ? this.look.queue.filter((item) => ids.has(item.id)).flatMap((item) => item.pictures) : []),
    ];
    if (this.look) this.look.queue = this.look.queue.filter((item) => !ids.has(item.id));
    if (pictures.length && this.composer) this.composer.pictures.restore([...pictures, ...this.composer.pictures.in(this.composer.getText())]);
    const lines = items.map(({ text }) => text);
    const draft = this.ctx.ui.getEditorText();
    const parts = beforeDraft ? [...lines, draft] : [draft, ...lines];
    this.ctx.ui.setEditorText(parts.filter((line) => line.trim()).join("\n\n"));
    this.look?.refresh();
  }

  private enqueueHeld(held: Held): void {
    if (held.mode === "steer") {
      const firstLater = this.held.findIndex((queued) => queued.mode === "followUp");
      if (firstLater >= 0) {
        this.held.splice(firstLater, 0, held);
        return;
      }
    }
    this.held.push(held);
  }

  private takeNextHeld(): { line: Held; ids: number[] } {
    const first = this.held.shift()!;
    const ids = first.id !== undefined ? [first.id] : [];
    const plainSteer = (one: Held) => one.mode === "steer" && !one.send && (one.pasted || !hasCommandHead(one.text));
    if (plainSteer(first)) {
      let text = first.text;
      while (this.held.length && plainSteer(this.held[0]!)) {
        const next = this.held.shift()!;
        if (next.id !== undefined) ids.push(next.id);
        text = `${text}\n\n${next.text}`;
      }
      return { line: { ...first, text }, ids };
    }
    return { line: first, ids };
  }

  /** Sends held messages one turn at a time so two never race into Pi while idle, and restores anything unsent to the box. */
  private goOn(): void {
    this.isStopping = false;
    if (!this.held.length || this.drainTimer) return;
    // Once Pi has finished with the end of the run or compaction.
    const current = this.ctx;
    this.drainTimer = setTimeout(() => {
      this.drainTimer = undefined;
      if (this.ctx !== current || !this.ctx || !this.held.length) return;
      const compacting = () => this.look?.activity.kind === "compacting";
      if (compacting() || this.isStopping) return;
      while (this.held.length) {
        const idle = this.ctx.isIdle();
        const peek = this.held[0]!;
        if (!idle && peek.mode === "followUp") return;
        const { line, ids } = idle ? this.takeNextHeld() : { line: this.held.shift()!, ids: peek.id !== undefined ? [peek.id] : [] };
        const isCmd = !line.send && !line.pasted && hasCommandHead(line.text);
        if (idle && this.look && ids.length) this.look.queue = this.look.queue.filter((item) => !ids.includes(item.id));
        let started = false;
        try {
          started = line.send ? line.send() !== false : (this.composer?.resend(line.text, line.pasted, line.mode) ?? false);
        } catch {
          this.restoreHeld([line, ...this.held.splice(0)]);
          return;
        }
        if (started) {
          if (idle) return;
          continue;
        }
        if (isCmd) {
          if (compacting() || !this.ctx.isIdle()) return;
          continue;
        }
        this.restoreHeld(line.send ? [line, ...this.held.splice(0)] : this.held.splice(0), Boolean(line.send));
        return;
      }
    }, 0);
  }

  private enqueueWaiting(look: Look, item: WaitingItem): void {
    if (item.mode === "steer") {
      const firstLater = look.queue.findIndex((queued) => queued.mode === "followUp");
      if (firstLater >= 0) {
        look.queue.splice(firstLater, 0, item);
        return;
      }
    }
    look.queue.push(item);
  }

  /** Returns the text Pi should get, a sender for literal pasted text, or undefined when handled here. */
  private submit(pi: ExtensionAPI, prompts: Prompts, look: Look, text: string, pasted = false, mode: WaitingMode = "steer"): string | (() => unknown) | undefined {
    const before = this.nextWaitingId;
    const passed = this.route(pi, prompts, look, text, pasted, mode);
    if (passed && !this.composer?.getText()) this.drafts?.flush();
    if (passed === undefined || !this.isStopping || this.ctx?.isIdle()) return passed;
    const kept = this.options.keys.hideTyped(text).trim();
    const added = this.nextWaitingId > before ? look.queue.find((item) => item.id === this.nextWaitingId) : undefined;
    const held: Held = { ...(added ? { id: added.id, pictures: added.pictures } : {}), text, pasted, mode, ...(typeof passed === "function" ? { send: passed as Held["send"] } : {}) };
    this.enqueueHeld(held);
    // A message stands in line already.
    if (!pasted && /^\s*[!/]/.test(text)) {
      const item: WaitingItem = { id: ++this.nextWaitingId, text: kept, prompt: kept, mode, pictures: [], pasted };
      held.id = item.id;
      this.enqueueWaiting(look, item);
    }
    return undefined;
  }

  private route(pi: ExtensionAPI, prompts: Prompts, look: Look, text: string, pasted = false, mode: WaitingMode = "steer"): string | (() => unknown) | undefined {
    if (look.renaming) {
      look.renaming = false;
      if (this.ctx) this.applyRename(pi, this.ctx, look, text);
      look.refresh();
      return undefined;
    }
    if (!pasted) {
      const name = nameIn(text, () => pi.getCommands());
      // As in Claude Code: from here on in Plan mode, and what stands behind it is the first message there.
      if (name === "plan" && !ownCommand(pi.getCommands(), name)) {
        look.mode = "plan";
        look.heard();
        look.refresh();
        const wish = text.trim().slice(name.length + 1).trim();
        return wish ? this.route(pi, prompts, look, wish, true, mode) : undefined;
      }
      if (name) return this.run(pi, look, name, text.trim());
    }
    // As in a shell. No model has anything to say to it.
    if (!pasted && isQuitWord(text) && this.ctx) return mode === "followUp" ? undefined : void this.quit(this.ctx, look);
    const { keys } = this.options;
    const kept = keys.hideTyped(text);
    // A line that starts with ! is the person's own shell, only when typed. It runs with the keys themselves, and what is kept has marks.
    if (text.trimStart().startsWith("!")) {
      try {
        const line = keys.show(text);
        if (!pasted) {
          prompts.add(kept);
          return line;
        }
      } catch {
        this.ctx?.ui.setEditorText(text);
        look.hint("I no longer know the key in this line. Type it again, then send it.", 5000);
        return undefined;
      }
    }
    const pictures = this.composer?.pictures.in(kept) ?? [];
    const restore = (reason: string) => {
      this.composer?.setText(text);
      look.hint(reason, 5000);
      return undefined;
    };
    if (pictures.length && !this.ctx?.model?.input.includes("image")) return restore(CANT_SEE);
    let lines = "";
    try {
      if (this.ctx) lines = excerpt(kept, this.ctx.cwd, this.options.mayRead, (value) => keys.hide(value));
    } catch {
      return restore(NO_LINES);
    }
    prompts.add(kept);
    let waiting: WaitingItem | undefined;
    if (look.activity.kind !== "idle") {
      waiting = { id: ++this.nextWaitingId, text: kept.trim(), prompt: kept.trim(), mode, pictures, pasted };
      this.enqueueWaiting(look, waiting);
    }
    const hold = look.activity.kind === "compacting" || (mode === "followUp" && this.held.length > 0);
    // Pi's own submit treats leading ! as Bash and leading / as a command; sendUserMessage skips both.
    if ((pasted && hasCommandHead(kept)) || pictures.length || lines) {
      if (!kept.trim()) return undefined;
      const send = (): Promise<void> | false => {
        if (!this.ctx?.model) return false;
        if (pictures.length && !this.ctx.model.input.includes("image")) {
          if (this.composer) this.composer.pictures.restore([...pictures, ...this.composer.pictures.in(this.composer.getText())]);
          look.hint(CANT_SEE, 5000);
          return false;
        }
        this.composer?.addToHistory(kept);
        const idle = this.ctx.isIdle();
        if (lines && idle) this.excerpts.set(kept, lines);
        const prompt = lines && !idle ? `${kept}\n\n${lines}` : kept;
        if (waiting) waiting.prompt = prompt.trim();
        const images = pictures.map(({ type, mimeType, data }) => ({ type, mimeType, data }));
        try {
          pi.sendUserMessage(images.length ? [{ type: "text", text: prompt }, ...images] : prompt, { expandPromptTemplates: false, deliverAs: mode });
        } catch {
          this.excerpts.delete(kept);
          return false;
        }
        return new Promise<void>((resolve) => setImmediate(resolve));
      };
      if (!hold) return send;
      this.enqueueHeld({ ...(waiting ? { id: waiting.id } : {}), text, pasted: true, mode, pictures, send });
      return undefined;
    }
    if (hold) {
      if (!kept.trim()) return undefined;
      this.enqueueHeld({ ...(waiting ? { id: waiting.id } : {}), text, pasted, mode, pictures });
      return undefined;
    }
    return kept;
  }

  private run(pi: ExtensionAPI, look: Look, name: string, text: string): string | undefined {
    const { ctx } = this;
    if (!ctx) return undefined;
    const wanted = text.slice(name.length + 1).trim();
    if (!wanted && /^bg\d+$/i.test(name) && this.options.jobs?.get(name.toLowerCase())) return void this.openJobs(ctx, name.toLowerCase());
    if (!wanted && ["help", "keys", "hotkeys"].includes(name)) return void this.openPalette?.();
    const own = ownCommand(pi.getCommands(), name);
    const command = own ? undefined : commandFor(name);
    // Once Pi has finished with the sent line, the box is free for what was written behind the name.
    const stays = () => queueMicrotask(() => ctx.ui.setEditorText(text));
    const say = (sentence: string) => look.hint(sentence, Math.max(HINT_MS, sentence.length * 60));
    if (command && !TAKES_WORDS.has(command) && /\s/.test(wanted)) return say(`/${name} stands alone. ${IN_FRONT}`), void stays();
    switch (command) {
      case undefined: {
        if (name === "rename" && !own) {
          if (wanted) this.applyRename(pi, ctx, look, wanted);
          else {
            look.renaming = true;
            look.refresh();
          }
          return undefined;
        }
        if (own) return `/${own}${text.slice(name.length + 1).replace(/^(?=[\r\n\t])/, " ")}`;
        if (!isOurs(name) && pi.getCommands().some((known) => known.name === `project:${name}`)) return text;
        const sentence = Object.hasOwn(ELSEWHERE, name) ? ELSEWHERE[name]! : name === "help" ? "" : `There is no /${name}.${wanted ? ` ${IN_FRONT}` : ""}`;
        if (sentence) say(sentence);
        if (wanted) stays();
        else if (!Object.hasOwn(ELSEWHERE, name)) queueMicrotask(() => this.composer?.offerCommands());
        return undefined;
      }
      case "model":
        return void this.chooseModel(pi, ctx, look, wanted);
      case "effort":
        return void this.chooseEffort(pi, ctx, look, wanted);
      case "permissions":
        return void openPermissions(ctx.ui, look, ctx.cwd, wanted);
      case "mcp":
        return void (wanted ? this.options.mcp.runSubcommand(wanted, ctx, look) : this.options.mcp.open(ctx, look));
      case "undo":
      case "redo":
        return `/${command}`;
      case "diff":
        return void this.showDiff(ctx, look, wanted);
      case "review":
        return void this.review(pi, ctx, look, text, wanted);
      case "close":
        if (!this.desk?.several) return void look.hint("This is the only chat open.");
        return void this.closeChat(ctx, look);
      case "exit":
        return void this.quit(ctx, look);
      case "theme":
        look.choosing = true;
        return void look.refresh();
      case "robin":
        return void look.bird.toggle();
      case "new":
      case "resume":
      case "fork":
        return `/robin-${command} ${wanted}`.trim();
      case "jobs":
        return void (this.options.jobs && openJobs(ctx.ui, look, this.options.jobs, wanted));
      case "btw":
        if (!wanted) return void queueMicrotask(() => ctx.ui.setEditorText("/btw "));
        return void this.askBeside(pi, ctx, look, wanted);
      case "trust":
        return void this.options.folder.ask(ctx).then(() => look.refresh());
      case "usage":
      case "compact":
        return `/${command} ${wanted}`.trim();
      case "copy":
        return void copyAnswer(ctx, look, wanted);
      default: {
        const never: never = command;
        return never;
      }
    }
  }

  /** The /undo that /redo would bring back. */
  private readonly undone = () => this.activeChat && lastUndone(this.activeChat.getBranch(), this.activeChat.getSessionId());

  /** Completes our commands and the person's own ones, which show once a letter of them is typed. */
  private completeCommands(pi: ExtensionAPI, { ui, cwd }: ExtensionContext): void {
    const working = () => this.ctx && !this.ctx.isIdle();
    const { undone } = this;
    const literal = () => this.composer?.literal;
    const isSeveral = () => Boolean(this.desk?.several);
    const jobs = this.options.jobs;
    const { mcp } = this.options;
    ui.addAutocompleteProvider((inner) => ({
      ...(inner.triggerCharacters ? { triggerCharacters: inner.triggerCharacters } : {}),
      applyCompletion: (...args) => inner.applyCompletion(...args),
      shouldTriggerFileCompletion: (...args) => inner.shouldTriggerFileCompletion?.(...args) ?? true,
      async getSuggestions(lines, line, column, request) {
        // What stands behind these is a wish or a rule in the person's words. Pi would put its own inner names there.
        const before = (lines[line] ?? "").slice(0, column);
        if (line === 0 && before.startsWith("/") && literal()) return null;
        const asked = line === 0 ? /^\/(\S+)\s/.exec(before)?.[1] : undefined;
        if (asked && ["model", "effort", "permissions", "review", "copy", "btw"].includes(commandFor(asked) ?? "")) return null;
        const typed = /^\/(\S*)$/.exec((lines[line] ?? "").slice(0, column))?.[1];
        if (typed === undefined || line > 0) return inner.getSuggestions(lines, line, column, request);
        const theirs = pi.getCommands().map((command) => ({ ...command, name: command.name.replace(/^skill:/, "") }));
        const others = theirs.filter(({ name, description }) => typed && !/^(robin-|own:|bg$)/.test(name) && !Object.hasOwn(COMMANDS, name) && (!name.startsWith("project:") || trusted(cwd)) && matchesCommand(typed, name, description ?? ""));
        // A full command outside the short list wins over words in a description, e.g. /plan over “Credit and plan”.
        if (!commandFor(typed) && (isOurs(typed) || Object.hasOwn(ELSEWHERE, typed)) && !others.some(({ name }) => name === typed)) return null;
        const known = typed !== "" && trusted(cwd);
        const hasJobs = jobs?.hasAny() ?? false;
        const items = [
          ...commandsLike(typed, known, isSeveral()).filter((name) => (name !== "redo" || undone()) && (name !== "jobs" || hasJobs) && (name !== "mcp" || mcp.hasServers()) && (name !== "btw" || working())).map((name) => ({ value: name, label: `/${name}`, description: commandWords(name, known) })),
          ...others.map(({ name, description }) => ({ value: name, label: `/${name}`, description: oneLine(description ?? "") })),
        ];
        return items.length ? { items: items.toSorted(byName(typed)), prefix: `/${typed}` } : null;
      },
    }));
  }

  private async chooseModel(pi: ExtensionAPI, ctx: ExtensionContext, look: Look, wanted: string): Promise<void> {
    const current = ctx.model?.id;
    const start = this.options.link.known.start;
    const offered = this.options.models.profiles.filter((profile) => start?.models?.includes(profile.id) ?? true);
    const isPaid = (profile: Profile) => isUnpaid(this.options.link, profile);
    const choices = choicesOf(offered, current, isPaid);
    const search = ["Search models", ...(offered.some(({ id }) => keepsNothing(id)) ? ["Search models, such as private or uncensored"] : [])];
    const word = wanted.toLowerCase().replace(`${PROVIDER}/`, "");
    const meant = word ? (choices.find(({ value }) => value === word) ?? meantModel(choices, word)) : undefined;
    const listed = listedModels(offered, this.options.models.recent);
    const compactAt = this.options.compactAt();
    const listedChoices = choicesOf(listed, current, isPaid).map((choice, index) => ({ ...choice, lit: modelDetail(listed[index]!, this.options.link.payer, compactAt) }));
    const id = meant?.value ?? (await pick(ctx.ui, look, { title: "Model", search, choices: listedChoices, query: word }));
    const model = id && ctx.modelRegistry.find(PROVIDER, id);
    if (!model || !(await this.options.route.mayGo(ctx, id)) || !(await pi.setModel(model)) || !meant) return;
    // Whoever picked it in the list has read this there.
    const paid = offered.find((profile) => profile.id === id && isPaid(profile));
    if (paid) ctx.ui.notify(notOnFree(this.options.link.server, paid), "warning");
    else look.hint(`Now on ${meant.label}.`);
  }

  private async chooseEffort(pi: ExtensionAPI, { model, ui }: ExtensionContext, look: Look, wanted: string): Promise<void> {
    if (!model) return;
    const current = pi.getThinkingLevel();
    const levels = getSupportedThinkingLevels(model);
    if (levels.length < 2) return look.hint(`${shortName(look.modelName)} has one effort level.`);
    const choices = levels.map((value) => ({ value, label: LEVELS[value] ?? value, current: value === current }));
    const word = wanted.toLowerCase();
    const named = ({ value, label }: (typeof choices)[number]) => [value, label.toLowerCase()];
    const meant = word ? (choices.find((choice) => named(choice).includes(word)) ?? choices.find((choice) => named(choice).some((name) => name.startsWith(word)))) : undefined;
    const level = meant?.value ?? (await pick(ui, look, { title: "Thinking effort", choices }));
    if (level) pi.setThinkingLevel(level);
    if (meant) look.hint(`Effort is now ${meant.label}.`);
  }

  private cycleEffort(pi: ExtensionAPI, { model }: ExtensionContext, look: Look): void {
    const next = nextEffort(model, pi.getThinkingLevel());
    if (!next) return look.hint(`${shortName(look.modelName)} has one effort level.`);
    pi.setThinkingLevel(next);
    look.effort = effortText(model, next);
    look.heard();
    look.refresh();
  }

  /** Esc twice asks before anything goes back, and names what /undo would bring back. */
  private async takeBack(ctx: ExtensionContext, look: Look): Promise<void> {
    const current = this.ctx;
    const { work, made } = undoableTurn(ctx.sessionManager);
    // /undo says it when there is nothing to take back.
    if (!work) return this.composer?.pass("/undo");
    const changed = made.flatMap(({ paths }) => paths);
    const raw = [...new Set(changed)];
    const shown = raw.slice(0, 5);
    const counts = await this.options.undoCounts?.(ctx, work[0]!.id, shown);
    if (!current || current !== this.ctx) return;
    const base = real(ctx.cwd);
    const named = shown.map((path) => formatCount(relative(base, path).replaceAll("\\", "/"), counts?.get(path))).join(", ") + (raw.length > 5 ? ` and ${raw.length - 5} more` : "");
    const title = `Shall I take back your last message${raw.length ? ` and what it changed in ${named}` : ""}?`;
    const answer = await look.ask({ title, choices: [{ id: "yes", label: "Take it back" }, { id: "no", label: "Don't" }], holds: true });
    if (answer === "yes" && current === this.ctx) this.composer?.pass("/undo");
  }

  private async searchPrompts({ ui }: ExtensionContext, look: Look, { entries }: Prompts): Promise<void> {
    const text = await pick(ui, look, { title: "Past prompts", search: "Search past prompts", empty: "No past prompts yet", choices: entries.toReversed().map((value) => ({ value, label: look.told(value, "") })) });
    if (!text) return;
    this.composer?.keepDraft();
    ui.setEditorText(text);
  }

  /** What pays and how much of it is left. The plan as shares and reset times, never as an amount. */
  private async showUsage(ctx: ExtensionContext, look: Look): Promise<void> {
    const { link } = this.options;
    const cost = spent(ctx);
    await show(ctx.ui, look, "Usage", link.known.label ?? "", (width) => {
      const { paint } = look;
      const account = link.known;
      const rows = creditLines(account, link.payer, cost).map((line) => paint.fg("ink", line, "sheet"));
      if (account.allowance) {
        rows.push(...(rows.length ? [""] : []), paint.fg("muted", planLine(account), "sheet"));
        for (const { label, used, resetsAt } of usageRows(account.allowance)) {
          const ink = used >= 1 ? "bad" : used >= LOW ? "careful" : "ink";
          const share = `${paint.fg("ink", `${Math.min(100, Math.round(used * 100))}%`, "sheet")}${resetsAt ? paint.fg("muted", ` · resets ${clock(resetsAt)}`, "sheet") : ""}`;
          rows.push("", ends(paint.fg("ink", label, "sheet"), share, width), paint.meter(ink, used, width));
        }
      }
      const hasMessage = ctx.sessionManager.getBranch().some((entry) => entry.type === "message");
      const chat = hasMessage ? usageContextRows(paint, contextOf(ctx.getContextUsage(), this.options.compactAt()), width) : [];
      if (chat.length) rows.push(...(rows.length ? [""] : []), ...chat);
      return rows;
    });
  }

  private async askBeside(pi: ExtensionAPI, ctx: ExtensionContext, look: Look, wanted: string): Promise<void> {
    if (this.side || look.sheets) return;
    const stop = this.side = new AbortController();
    const { link, models, keys } = this.options;
    try {
      const { aside } = await import("./aside.ts");
      if (!stop.signal.aborted) await aside(ctx, pi, look, link, models, keys.hideTyped(wanted), stop);
    } catch {
      if (!stop.signal.aborted) look.hint("I couldn't open that question.");
    } finally {
      if (this.side === stop) this.side = undefined;
    }
  }

  private async review(pi: ExtensionAPI, ctx: ExtensionContext, look: Look, text: string, wanted: string): Promise<void> {
    if (this.reviewing) return look.hint("I'm reading the changes.");
    this.reviewing = true;
    const { keys, rules, mayRead } = this.options;
    const clean = (s: string) => keys.told(keys.hide(s), "");
    const sessionId = ctx.sessionManager.getSessionId();
    const here = () => this.look === look && this.ctx?.sessionManager.getSessionId() === sessionId;
    try {
      const { reviewPrompt } = await import("./review.ts");
      if (!here()) return;
      const work = reviewPrompt(ctx, wanted, rules, clean, mayRead);
      look.during("Reading changes", work);
      const prompt = await work;
      if (!here() || !prompt) return;
      const body = invocation(keys.hideTyped(text), prompt);
      pi.sendUserMessage(body, { expandPromptTemplates: false, ...(ctx.isIdle() ? {} : { deliverAs: "followUp" }) });
    } catch (error) {
      if (!here()) return;
      if (!ctx.ui.getEditorText()) ctx.ui.setEditorText(text);
      look.hint(error instanceof Error ? clean(error.message) : "I couldn't read the changes.", 5000);
    } finally {
      this.reviewing = false;
    }
  }

  private async showDiff(ctx: ExtensionContext, look: Look, wanted: string, message?: string): Promise<void> {
    if (this.diffOpen || look.question || look.sheets) return;
    this.diffOpen = true;
    const sessionId = ctx.sessionManager.getSessionId();
    const { keys, mayRead } = this.options;
    try {
      const work = loadDiff({
        journalDir: join(this.options.home, "undo"),
        sessionId,
        branch: ctx.sessionManager.getBranch(),
        cwd: ctx.cwd,
        clean: (text) => keys.told(keys.hide(text), ""),
        mayRead,
        wanted,
        ...(message ? { message } : {}),
      });
      look.during("Reading changes", work);
      const data = await work;
      if (this.look !== look || this.ctx?.sessionManager.getSessionId() !== sessionId || look.question || look.sheets) return;
      await openDiff(ctx.ui, look, data);
    } catch {
      if (this.look === look) look.hint("I couldn't read the changes.");
    } finally {
      this.diffOpen = false;
    }
  }

  private async closeChat(ctx: ExtensionContext, look: Look): Promise<void> {
    const desk = this.desk;
    if (!desk?.several || this.asking || look.leaving) return;
    this.asking = true;
    const ctrl = this.confirmAbort = new AbortController();
    try {
      if (this.isBusy(ctx, look) || look.question) {
        const answer = await look.ask({
          title: "I'm still working. Shall I stop?",
          choices: [{ id: "no", label: "Go on working" }, { id: "yes", label: "Stop and close" }],
          holds: true,
        }, ctrl.signal);
        if (answer !== "yes" || ctrl.signal.aborted || look.hidden) return;
      }
      desk.closeNow();
    } finally {
      if (this.confirmAbort === ctrl) this.confirmAbort = undefined;
      this.asking = false;
    }
  }

  private quit(ctx: ExtensionContext, look: Look): void {
    const desk = this.desk;
    if (!desk?.several) return desk ? desk.leaveNow() : this.exit(ctx, look);
    if (this.asking || look.leaving) return;
    const working = desk.list().filter((chat) =>
      chat.state === "here" ? (this.isBusy(ctx, look) || Boolean(look.question)) : chat.state === "working" || chat.state === "waiting",
    );
    if (!working.length) return desk.leaveNow();
    this.asking = true;
    const ctrl = this.confirmAbort = new AbortController();
    const title = working.length === 1
      ? `${shortChatName(working[0]!.name)} is still working. Shall I leave?`
      : `${working.length} chats are still working. Shall I leave?`;
    void look.ask({
      title,
      choices: [{ id: "no", label: "Stay" }, { id: "yes", label: "Stop and leave" }],
      holds: true,
    }, ctrl.signal).then((answer) => {
      if (answer === "yes" && !ctrl.signal.aborted && !look.hidden) desk.leaveNow();
    }).finally(() => {
      if (this.confirmAbort === ctrl) this.confirmAbort = undefined;
      this.asking = false;
    });
  }

  private exit(ctx: ExtensionContext, look: Look): void {
    look.leaving = true;
    look.dismissQuestions();
    look.refresh();
    // Pi only leaves at the end of a run. Without this the work would go on, paid and unseen.
    if (!ctx.isIdle()) ctx.abort();
    ctx.shutdown();
  }
}
