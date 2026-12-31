/**
 * MCP servers in RobinCLI, built on Pi's own `extensions/mcp` (`index.js` and `cli.js`).
 *
 * Personal servers from `~/.robincode/agent/mcp.json` start directly through `servers.ts` (env stripping, RobinCLI
 * OAuth client name, Windows PATH resolution, quiet cwd in unknown folders). Project servers in `.robincode/mcp.json`
 * and `.mcp.json` never start without RobinCLI's folder trust and per-server fingerprint yes in `claude.ts`.
 * Offline servers are kept out of `<mcp_servers>`, sign-in opens the browser through `screen/open.ts`, and every
 * server name or error shown to the person goes through secret hiding and `visible`.
 */
import { chmodSync, existsSync, lstatSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { createMcpExtension, type ExtensionAPI, type ExtensionCommandContext, type ExtensionContext, type ExtensionFactory, getAgentDir, type LoadedMcpConfig, type McpServerEntry } from "@earendil-works/pi-coding-agent";
import { loadMcpConfig } from "../../node_modules/@earendil-works/pi-coding-agent/dist/extensions/mcp/config.js";
import { visible } from "../tools/claude.ts";
import { trusted } from "../tools/trust.ts";
import { serversNeed } from "../words.ts";
import type { Look } from "./screen/look.ts";
import { NO_SERVERS, openMcpManager, openMcpSignIn, type McpAction, type McpManagerDriver, type McpSignInView } from "./screen/mcp.ts";
import { openBrowserUrl } from "./screen/open.ts";
import { readyServer } from "./servers.ts";

export type McpServerState = "connected" | "needs-auth" | "failed" | "starting" | "off";
export type McpToolEntry = { name: string; description: string };

export type McpServerRow = {
  /** Pi's internal server key. */
  key: string;
  /** Name as the person wrote it, safe to draw. */
  label: string;
  state: McpServerState;
  toolCount: number;
  status: string;
  ink: "muted" | "careful" | "bad";
};

export type McpServerDetail = McpServerRow & {
  /** Server's own last words, sanitized and capped at three lines. */
  errorLines: string[];
  /** Live tools offered by this server, sanitized. */
  tools: McpToolEntry[];
  /** Actions available right now. */
  actions: McpAction[];
};

const MCP_ACTIONS = new Set<McpAction>(["signin", "reconnect", "signout", "disable", "enable"]);

/** Strips secrets and control/escape sequences line by line so nothing from a server can leak or spoof the screen. */
export function sanitizeMcpText(text: string, hide: (raw: string) => string): string {
  const hidden = hide(text);
  return hidden
    .replaceAll("\r\n", "\n")
    .replaceAll("\r", "\n")
    .split("\n")
    .map((line) => visible(line))
    .join("\n");
}

/** Extracts the server's own last words (at most `maxLines` lines), hiding secrets and escape sequences. */
export function lastErrorLines(raw: string | undefined, hide: (text: string) => string, maxLines = 3): string[] {
  if (!raw) return [];
  const rawLines = raw
    .replaceAll("\r\n", "\n")
    .replaceAll("\r", "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  if (!rawLines.length) return [];
  // Pi puts "Connection closed" or "MCP server ... failed to connect: ..." ahead of stderr; show the server's own lines when present.
  const withoutWrapper = rawLines.length > 1 && /^(?:MCP )?connection closed$/i.test(rawLines[0]!) ? rawLines.slice(1) : rawLines;
  const cleaned = withoutWrapper
    .map((line) => line.replace(/^MCP server "[^"]*" failed to connect:\s*/, ""))
    .map((line) => sanitizeMcpText(line, hide).trim())
    .filter(Boolean);
  return cleaned.slice(-maxLines);
}

/** Turns Pi's `describeState` text into RobinCLI's short state word and colour. */
export function parseMenuState(description: string): Pick<McpServerRow, "state" | "toolCount" | "status" | "ink"> {
  const head = description.trim();
  if (head === "disabled" || head.startsWith("disabled ·")) return { state: "off", toolCount: 0, status: "off", ink: "muted" };
  if (head === "needs sign-in" || head.startsWith("needs sign-in ·")) return { state: "needs-auth", toolCount: 0, status: "needs sign-in", ink: "careful" };
  if (head === "starting" || head.startsWith("starting ·") || head.startsWith("connecting")) return { state: "starting", toolCount: 0, status: "starting", ink: "muted" };
  const connected = /^connected · (\d+) tools?/.exec(head);
  if (connected) {
    const count = Number(connected[1]);
    return { state: "connected", toolCount: count, status: count === 1 ? "1 tool" : `${count} tools`, ink: "muted" };
  }
  return { state: "failed", toolCount: 0, status: "doesn't answer", ink: "bad" };
}

/** Order in `/mcp`: working and starting first, then needs sign-in, doesn't answer, and off last. */
const STATE_ORDER: Record<McpServerState, number> = { connected: 0, starting: 1, "needs-auth": 2, failed: 3, off: 4 };

export function sortServerRows(rows: readonly McpServerRow[]): McpServerRow[] {
  return [...rows].sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || a.label.localeCompare(b.label));
}

/**
 * Drops offline servers from Pi's `<mcp_servers>` system prompt section. Pi lists failed and needs-auth servers there
 * whenever codemode didn't list them; only namespaces with live tools stay.
 */
export function filterOfflineServersSection(section: string | undefined, activeNamespaces: ReadonlySet<string>): string | undefined {
  if (!section) return undefined;
  const lines = section.split("\n");
  const kept = lines.slice(1).filter((line) => {
    const match = /^- (mcp__[A-Za-z0-9_]+)\b/.exec(line);
    return match !== null && activeNamespaces.has(match[1]!);
  });
  if (!kept.length) return undefined;
  return [lines[0]!, ...kept].join("\n");
}

/** Pi also names servers before they finish connecting. An unreachable one would otherwise
 * be in the first request and its cached history, even after it failed. Keep other namespaces. */
export function availableTools(section: string | undefined, live: ReadonlySet<string>): string | undefined {
  if (!section?.includes("- mcp__")) return section;
  const kept = section.split("\n").filter((line) => {
    const name = /^- (mcp__[\w]+)(?:[: ]|$)/.exec(line)?.[1];
    return !name || live.has(name);
  });
  if (!kept.some((line) => /^- [\w]+(?:[: ]|$)/.test(line))) {
    const heading = kept.findIndex((line) => line.startsWith("Namespaces of tools scripts can call"));
    if (heading >= 0) kept.splice(heading, 1);
  }
  return kept.join("\n") || undefined;
}

/** Read the same entries as the CLI. Only the person's own servers may start without a question.
 * Project entries go through claude.ts, which matches consent against the full command and files. */
export function loadOwnMcpConfig(agentDir: string, quiet: string, isKnown: boolean): LoadedMcpConfig {
  const loaded = loadMcpConfig({ agentDir, cwd: quiet, projectTrusted: false });
  const errors = loaded.errors.map((line) => {
    // A JSON parser can quote the input, including an authentication header.
    if (/JSON|unexpected token|unterminated string/i.test(line.slice(line.indexOf("mcp.json: ") + 10))) return "Check the format of ~/.robincode/agent/mcp.json.";
    return visible(line.replace(/server "([^"]+)": legacy SSE transport.*/, "$1 uses an older connection I don't speak. Look for its newer address, often ending in /mcp."));
  });
  const servers: McpServerEntry[] = [];
  for (const entry of loaded.servers) {
    try {
      if (!isKnown) mkdirSync(quiet, { recursive: true });
      const config = readyServer(entry.config, { isOwn: true, pi: true, ...(isKnown ? {} : { quiet }) });
      servers.push({ ...entry, config: config as McpServerEntry["config"] });
    } catch (error) {
      errors.push(visible(`${entry.name}: ${error instanceof Error ? error.message : String(error)}`));
    }
  }
  return { ...loaded, servers, errors };
}

/** Pi's `McpManagerView` menu shape, as built by `extensions/mcp/index.js`. */
type PiMenu = {
  title: string;
  details?: string;
  error?: string;
  items: { value: string; label: string; description?: string }[];
  selected?: string;
  empty?: string;
};

type RawDriver = {
  menu(build: () => PiMenu, subscribe?: (cb: () => void) => () => void): Promise<string | undefined>;
  status(title: string, message: string, onCancel?: () => void): void;
  redirectUrl(title: string, authorizationUrl: string, signal: AbortSignal): Promise<string | undefined>;
};

/** Pi opens the first list while constructing its view. Forward it to our sheet, then let
 * this one instance call the sheet driver directly. Pi owns its subscriptions and actions. */
type PiView = {
  inputHandler?: { items?: PiMenu["items"]; onSelect?(item: PiMenu["items"][number]): void };
  handleInput(data: string): void;
};
type MakeView = (tui: { requestRender(): void }, theme: ExtensionContext["ui"]["theme"], keys: { matches(key: string, id: string): boolean }, done: () => void) => PiView;

function mountManager(factory: MakeView, ctx: ExtensionContext, driver: RawDriver, signIn?: string): Promise<void> {
  return new Promise<void>((done, reject) => {
    let changed: (() => void) | undefined;
    const view = factory({ requestRender: () => changed?.() }, ctx.ui.theme, {
      matches: (key, id) => key === "\x1b" && id === "tui.select.cancel",
    }, done);
    Object.assign(view, driver);
    const cancel = () => view.handleInput("\x1b");
    if (signIn) {
      driver.status(`Sign in to ${signIn}`, "Contacting the server…", cancel);
      return;
    }
    const menu = () => ({ title: "MCP servers", items: view.inputHandler?.items ?? [] });
    void driver.menu(menu, (redraw) => {
      changed = redraw;
      return () => { changed = undefined; };
    }).then((key) => {
      const picked = menu().items.find((row) => row.value === key);
      if (picked && view.inputHandler?.onSelect) view.inputHandler.onSelect(picked);
      else cancel();
    }).catch((error) => {
      reject(error);
      cancel();
    });
  });
}

/** Keeps `mcp-auth.json` readable by the person alone when present. */
export function tightenAuthFile(agentDir: string): void {
  const file = join(agentDir, "mcp-auth.json");
  if (!existsSync(file)) return;
  try {
    const info = lstatSync(file);
    if (info.isFile() && info.nlink === 1) chmodSync(file, 0o600);
  } catch {
    // Filesystems without POSIX modes ignore chmod.
  }
}

export type McpController = {
  extension: ExtensionFactory;
  /** Records the display name the person wrote for a registered server key. */
  registerLabel(called: string, label: string, setEnabled?: (enabled: boolean) => void): void;
  /** Display name safe to draw on screen. */
  labelOf(called: string): string;
  /** Whether any MCP server is configured or registered right now. */
  hasServers(): boolean;
  /** Server keys included by an unnamed resource or template request, even while connecting. */
  resourceServers(): string[];
  /** Opens our interactive `/mcp` manager sheet. */
  open(ctx: ExtensionContext, look: Look): Promise<void>;
  /** Runs `/mcp login|logout|reconnect [name]` with our sheets and words. */
  runSubcommand(args: string, ctx: ExtensionContext, look: Look): Promise<void>;
};

export type RobinMcpOptions = {
  quiet: string;
  hide: (text: string) => string;
};

export function createRobinMcp({ quiet, hide }: RobinMcpOptions): McpController {
  const labels = new Map<string, string>();
  const importedSwitches = new Map<string, (enabled: boolean) => void>();
  /** Tools per Pi server key, captured lossless from `pi.registerTool` calls. */
  const serverTools = new Map<string, Map<string, McpToolEntry>>();
  const namespaceFor = new Map<string, string>();
  let ownServers: McpServerEntry[] = [];
  const switched = new Map<string, boolean>();
  let firstPrompt = true;
  let piApi: ExtensionAPI | undefined;
  let piMcpCommand: { handler: (args: string, ctx: ExtensionCommandContext) => Promise<void>; getArgumentCompletions?: (prefix: string) => unknown } | undefined;

  const labelOf = (called: string): string => visible(labels.get(called) ?? called);

  const keyFor = (typed: string): string => {
    const trimmed = typed.trim();
    if (!trimmed) return trimmed;
    for (const [key, label] of labels) if (label === trimmed || visible(label) === trimmed) return key;
    const lower = trimmed.toLowerCase();
    for (const [key, label] of labels) if (label.toLowerCase() === lower) return key;
    return trimmed;
  };

  const toolsFor = (key: string): McpToolEntry[] => [...(serverTools.get(key)?.values() ?? [])];

  /** Translates Pi's `notify` strings from `extensions/mcp/index.js` into RobinCLI's words, labels and safe text. */
  const formatNotify = (raw: string): { text: string; level?: "info" | "warning" | "error" } => {
    if (raw.startsWith("MCP servers need attention:")) {
      const lines = raw
        .split("\n")
        .slice(1, -1)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
          const match = /^([^:]+): (.*)$/.exec(line);
          if (!match) return sanitizeMcpText(line, hide);
          const [, name = "", rest = ""] = match;
          const shown = name === "config" ? "config" : labelOf(name);
          return `${shown}: ${sanitizeMcpText(rest, hide)}`;
        });
      return { text: serversNeed(lines), level: "warning" };
    }
    const clean = (value: string) => sanitizeMcpText(value, hide);
    const notFound = /^No MCP server named "([^"]+)"\.$/.exec(raw);
    if (notFound) return { text: `There is no MCP server called ${labelOf(notFound[1]!)}.`, level: "error" };
    const signedIn = /^Signed in to MCP server "([^"]+)" \((\d+) tools?\)\.$/.exec(raw);
    if (signedIn) {
      const count = Number(signedIn[2]);
      return { text: `Signed in to ${labelOf(signedIn[1]!)} (${count} ${count === 1 ? "tool" : "tools"}).`, level: "info" };
    }
    const signedOut = /^Signed out of MCP server "([^"]+)"\.$/.exec(raw);
    if (signedOut) return { text: `Signed out of ${labelOf(signedOut[1]!)}.`, level: "info" };
    const noCreds = /^No stored credentials for MCP server "([^"]+)"\.$/.exec(raw);
    if (noCreds) return { text: `${labelOf(noCreds[1]!)} wasn't signed in.`, level: "info" };
    const reconnected = /^Reconnected to MCP server "([^"]+)" \((.*)\)\.$/.exec(raw);
    if (reconnected) return { text: `${labelOf(reconnected[1]!)} is connected (${parseMenuState(reconnected[2]!).status}).`, level: "info" };
    if (raw.startsWith("MCP servers are still connecting")) return { text: "Some MCP servers are still starting.", level: "info" };
    if (raw.startsWith("No enabled MCP server uses OAuth")) return { text: "No MCP server here uses browser sign-in.", level: "info" };
    if (raw.startsWith("No enabled MCP server to reconnect")) return { text: "No MCP server is switched on to try again.", level: "info" };
    if (raw.startsWith("Usage: /mcp")) return { text: "Use /mcp, /mcp login <name>, /mcp logout <name> or /mcp reconnect <name>.", level: "warning" };
    if (raw.startsWith("No MCP servers configured")) {
      return { text: NO_SERVERS, level: "info" };
    }
    return { text: clean(raw) };
  };

  const wrapCtx = <T extends ExtensionContext>(ctx: T): T => ({
    ...ctx,
    ui: {
      ...ctx.ui,
      notify: (message: string, level?: "info" | "warning" | "error") => {
        const formatted = formatNotify(message);
        ctx.ui.notify(formatted.text, formatted.level ?? level);
      },
    },
  });

  /** Builds a `RawDriver` that renders Pi's manager flow through our RobinCLI sheets. */
  const buildDriver = (ctx: ExtensionContext, look: Look, mode: "manager" | "signin"): { driver: RawDriver; run: (work: () => Promise<void>) => Promise<void> } => {
    let activeSignIn: McpSignInView | undefined;
    let cancelSignIn: (() => void) | undefined;
    let currentManager: McpManagerDriver | undefined;

    const toRow = (item: { value: string; label: string; description?: string }): McpServerRow => ({
      key: item.value,
      label: labelOf(item.value),
      ...parseMenuState(item.description ?? ""),
    });

    const toDetail = (key: string, menu: PiMenu): McpServerDetail => {
      const stateLine = menu.details?.split("\n").find((line) => line.startsWith("State: "))?.slice(7) ?? "";
      const parsed = parseMenuState(stateLine);
      const actions = menu.items.map((item) => item.value).filter((value): value is McpAction => {
        if (parsed.state === "connected") return value === "disable";
        if (value === "reconnect") return parsed.state === "failed";
        return MCP_ACTIONS.has(value as McpAction);
      });
      return {
        key,
        label: labelOf(key),
        ...parsed,
        errorLines: lastErrorLines(menu.error, hide, 3),
        tools: toolsFor(key),
        actions,
      };
    };

    const driver: RawDriver = {
      async menu(build, subscribe) {
        activeSignIn = undefined;
        const first = build();
        if (first.title === "MCP servers") {
          return await currentManager!.servers(() => sortServerRows(build().items.map(toRow)), subscribe);
        }
        if (first.title.startsWith("MCP server ")) {
          const key = first.title.slice("MCP server ".length);
          const action = await currentManager!.server(() => toDetail(key, build()), subscribe);
          if (action === "enable" || action === "disable") {
            switched.set(key, action === "enable");
            try {
              importedSwitches.get(key)?.(action === "enable");
            } catch {
              ctx.ui.notify("I couldn't save this switch. It applies to this chat only.", "warning");
            }
          }
          return action;
        }
        return undefined;
      },
      status(title, message, onCancel) {
        cancelSignIn = onCancel;
        const name = title.startsWith("Sign in to ") ? labelOf(title.slice("Sign in to ".length)) : visible(title);
        const words = message.includes("Contacting") ? "Contacting the server…" : message.includes("Connecting") ? "Connecting…" : sanitizeMcpText(message, hide);
        if (activeSignIn) activeSignIn.setStatus(name, words, onCancel);
        else if (currentManager) activeSignIn = currentManager.signIn(name, words, onCancel);
      },
      async redirectUrl(title, authorizationUrl, signal) {
        const name = title.startsWith("Sign in to ") ? labelOf(title.slice("Sign in to ".length)) : visible(title);
        if (!activeSignIn && currentManager) activeSignIn = currentManager.signIn(name, "", cancelSignIn);
        return await activeSignIn!.askRedirect(name, authorizationUrl, signal, cancelSignIn);
      },
    };

    const run = async (work: () => Promise<void>) => {
      if (mode === "signin") {
        await openMcpSignIn(ctx.ui, look, async (signIn) => {
          activeSignIn = signIn;
          await work();
          tightenAuthFile(getAgentDir());
        });
        return;
      }
      await openMcpManager(ctx.ui, look, async (manager) => {
        currentManager = manager;
        await work();
        tightenAuthFile(getAgentDir());
      });
    };

    return { driver, run };
  };

  const runPiManager = async (args: string, ctx: ExtensionContext, look: Look, mode: "manager" | "signin"): Promise<void> => {
    if (!piMcpCommand) return;
    const { driver, run } = buildDriver(ctx, look, mode);
    const wrapped = wrapCtx(ctx);
    const bridgeCtx = {
      ...wrapped,
      mode: "tui",
      ui: {
        ...wrapped.ui,
        custom: (factory: MakeView) => run(() => mountManager(factory, ctx, driver, mode === "signin" ? args.split(/\s+/)[1] : undefined)),
      },
    } as unknown as ExtensionCommandContext;
    await piMcpCommand.handler(args, bridgeCtx);
  };

  const extension: ExtensionFactory = (pi) => {
    labels.clear();
    importedSwitches.clear();
    serverTools.clear();
    namespaceFor.clear();
    ownServers = [];
    switched.clear();
    piMcpCommand = undefined;
    piApi = pi;
    const inner = createMcpExtension({
      loadConfig: (ctx) => {
        firstPrompt = true;
        const loaded = loadOwnMcpConfig(getAgentDir(), quiet, trusted(ctx.cwd));
        ownServers = loaded.servers;
        return loaded;
      },
      openUrl: (url) => {
        void openBrowserUrl(url).catch(() => undefined);
      },
    });

    const proxy = new Proxy(pi, {
      get(target, prop, receiver) {
        if (prop === "registerTool") {
          return (definition: Parameters<ExtensionAPI["registerTool"]>[0]) => {
            const label = (definition as { label?: string }).label ?? "";
            const slash = label.indexOf("/");
            if (slash > 0 && definition.name.startsWith("mcp__")) {
              const server = label.slice(0, slash);
              const toolName = label.slice(slash + 1);
              if (definition.namespace) namespaceFor.set(server, definition.namespace.name);
              let map = serverTools.get(server);
              if (!map) serverTools.set(server, (map = new Map()));
              if (definition.exposure === "hidden") map.delete(toolName);
              else map.set(toolName, { name: visible(toolName), description: sanitizeMcpText((definition.description ?? "").split("\n", 1)[0] ?? "", hide) });
            }
            return target.registerTool(definition);
          };
        }
        if (prop === "registerCommand") {
          return (name: string, options: Parameters<ExtensionAPI["registerCommand"]>[1]) => {
            if (name === "mcp") {
              piMcpCommand = options as typeof piMcpCommand;
              return target.registerCommand("mcp", {
                description: "MCP servers",
                getArgumentCompletions: (prefix: string) => {
                  const raw = piMcpCommand?.getArgumentCompletions?.(prefix) as { value: string; label: string; description?: string }[] | null | undefined;
                  if (!raw) return raw ?? null;
                  return raw.map((item) => ({
                    ...item,
                    label: labels.has(item.label) ? labelOf(item.label) : visible(item.label),
                    ...(item.description ? { description: sanitizeMcpText(item.description, hide) } : {}),
                  }));
                },
                handler: async (args, ctx) => {
                  const [action = "", rawName = "", ...rest] = args.trim().split(/\s+/).filter(Boolean);
                  const mapped = rawName ? [action, keyFor(rawName), ...rest].join(" ") : args;
                  await piMcpCommand!.handler(mapped, wrapCtx(ctx));
                  if (action === "login") tightenAuthFile(getAgentDir());
                },
              });
            }
            return target.registerCommand(name, options);
          };
        }
        if (prop === "on") {
          return (event: string, handler: (...args: unknown[]) => unknown) => {
            if (event === "before_agent_start") {
              return target.on("before_agent_start", async (ev, ctx) => {
                const result = await (handler as (e: typeof ev, c: typeof ctx) => Promise<unknown>)(ev, wrapCtx(ctx));
                if (firstPrompt) {
                  firstPrompt = false;
                  // Give local tools a moment on an immediate first message. A hung server
                  // must never hold the chat through its connection timeout or every turn.
                  const pending = target.getPendingNamespaces().filter(({ namespace }) => namespace.name.startsWith("mcp__"));
                  if (pending.length) {
                    const { promise, resolve } = Promise.withResolvers<void>();
                    const timer = setTimeout(resolve, 350);
                    await Promise.race([Promise.allSettled(pending.map((one) => one.ready)), promise]);
                    clearTimeout(timer);
                  }
                }
                // Pi deliberately keeps the tools of a disconnected server registered for a later retry.
                // Its reconnect menu reads the live connections, just like the server sheet.
                const menu = piMcpCommand?.getArgumentCompletions?.("reconnect ") as PiMenu["items"] | null | undefined;
                const live = new Set(menu?.flatMap(({ label, description }) => {
                  const namespace = namespaceFor.get(label);
                  return namespace && parseMenuState(description ?? "").toolCount > 0 ? [namespace] : [];
                }));
                const activeNamespaces = new Set(
                  target
                    .getAllTools()
                    .filter((tool) => tool.name.startsWith("mcp__") && tool.exposure !== "hidden")
                    .map((tool) => tool.namespace?.name)
                    .filter((ns): ns is string => ns !== undefined && live.has(ns)),
                );
                const filtered = filterOfflineServersSection(ev.systemPromptOptions.sections.mcp_servers, activeNamespaces);
                if (filtered) ev.systemPromptOptions.sections.mcp_servers = filtered;
                else delete ev.systemPromptOptions.sections.mcp_servers;
                const scripts = availableTools(ev.systemPromptOptions.sections.codemode, activeNamespaces);
                if (scripts) ev.systemPromptOptions.sections.codemode = scripts;
                else delete ev.systemPromptOptions.sections.codemode;
                return result as never;
              });
            }
            if (event === "session_start" || event === "mcp_servers_change") {
              return target.on(event as "session_start", (ev, ctx) => (handler as (e: unknown, c: ExtensionContext) => unknown)(ev, wrapCtx(ctx)) as never);
            }
            return target.on(event as never, handler as never);
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });

    inner(proxy);
  };

  return {
    extension,
    registerLabel(called, label, setEnabled) {
      switched.delete(called);
      labels.set(called, label);
      if (setEnabled) importedSwitches.set(called, setEnabled);
    },
    labelOf,
    hasServers() {
      return ownServers.length > 0 || (piApi?.getMcpServers().length ?? 0) > 0;
    },
    resourceServers() {
      // Pi's reconnect menu omits servers without a transport yet. A list call can wait for those servers.
      const registered = [...ownServers, ...(piApi?.getMcpServers() ?? [])];
      return [...new Set(registered.filter(({ name, config }) => switched.get(name) ?? config.enabled !== false).map(({ name }) => name))];
    },
    async open(ctx, look) {
      await runPiManager("", ctx, look, "manager");
    },
    async runSubcommand(args, ctx, look) {
      const [action = "", rawName = "", ...rest] = args.trim().split(/\s+/).filter(Boolean);
      const mapped = rawName ? [action, keyFor(rawName), ...rest].join(" ") : args.trim();
      if (action === "login") {
        await runPiManager(mapped, ctx, look, "signin");
        return;
      }
      if (!piMcpCommand) return;
      await piMcpCommand.handler(mapped, wrapCtx(ctx as ExtensionCommandContext));
    },
  };
}
