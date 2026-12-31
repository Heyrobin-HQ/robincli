/** Editor entry point. Stdout belongs to ACP for the entire connection. */
import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import type { AccountLink } from "../account/link.ts";
import { allSessionFiles, findSession, sessionHeader, sessionTitle } from "../last.ts";
import { planOf } from "../models/defaults.ts";
import { computerOf, look, real } from "../tools/paths.ts";
import { Secrets } from "../tools/secrets.ts";
import { VERSION } from "../version.ts";
import { AppChat } from "./app-chat.ts";
import { appServers } from "./app-servers.ts";
import { AppWire, fields, invalid, Refusal, type Fields, type Id } from "./app-wire.ts";
import { isHeld } from "./chats.ts";

const signIn = () => new Refusal(-32000, "Sign in to HeyRobin first.");

async function authenticate(link: AccountLink, app: AppWire, requestId: Id, signal: AbortSignal, interactive: boolean, expired: boolean): Promise<void> {
  signal.throwIfAborted();
  if (link.ready && !expired) return;
  if (expired && (!interactive || link.onOwnKey)) throw signIn();
  const stop = new AbortController();
  const until = AbortSignal.any([signal, stop.signal]);
  let elicitationId: string | undefined;
  try {
    await link.signIn({
      openBrowser: interactive && !app.url,
      signal: until,
      onUrl: (url) => {
        if (!interactive) throw signIn();
        if (!app.url) return;
        elicitationId = randomUUID();
        void app.ask("elicitation/create", {
          requestId, mode: "url", elicitationId, url, message: "Sign in to HeyRobin and press Continue.",
        }, until).then((result) => {
          if (result?.action !== "accept") stop.abort();
        });
      },
      noBrowser: () => stop.abort(),
    }, !interactive);
    if (elicitationId && !until.aborted) app.tell("elicitation/complete", { elicitationId });
  } catch {
    throw signIn();
  } finally {
    stop.abort();
  }
}

function folder({ cwd }: Fields): string {
  if (typeof cwd !== "string" || !isAbsolute(cwd) || cwd.includes("\0") || computerOf(cwd) !== undefined || !look(cwd)?.isDirectory()) {
    invalid("Give the full path to a folder on this computer.");
  }
  return real(cwd);
}

export async function serve(link: AccountLink, home: string): Promise<void> {
  const app = new AppWire();
  const keys = new Secrets(undefined, () => link.secrets);
  const hide = (text: string) => keys.told(keys.hide(text), "");
  const live = new Set<AppChat>();
  const sessions = new Map<string, AppChat>();
  const pages = new Map<string, { cwd?: string; files: ReturnType<typeof allSessionFiles> }>();
  let initialized = false;
  let expired = false;
  let signingIn = Promise.resolve();
  const ready = (id: Id, signal: AbortSignal, interactive: boolean) => {
    // Opening a chat may need the saved sign-in, but only authenticate can open a browser.
    const result = signingIn.then(() => authenticate(link, app, id, signal, interactive, expired));
    signingIn = result.then(() => { expired = false; }, () => {});
    return result;
  };

  async function open(params: Fields, load: boolean, id: Id, signal: AbortSignal): Promise<object> {
    const cwd = folder(params);
    const servers = appServers(params.mcpServers, home, cwd);
    await ready(id, signal, false);
    signal.throwIfAborted();
    const session = load ? params.sessionId : undefined;
    if (load) {
      if (typeof session !== "string" || !/^[a-zA-Z0-9_-]+$/.test(session)) invalid("Give the chat id.");
      const existing = sessions.get(session);
      if (existing?.cwd === cwd) return existing.describe(true, servers);
      const found = findSession(home, session, cwd);
      if (found.kind !== "found" || found.hit.id !== session || real(found.hit.cwd) !== cwd) invalid("I couldn't find that chat in this folder.");
      if (isHeld(found.hit.path)) invalid("That chat is open in another window.");
    }
    const chat = new AppChat(cwd, typeof session === "string" ? session : undefined, app, servers, hide, () => {
      live.delete(chat);
      if (sessions.get(chat.id) === chat) sessions.delete(chat.id);
    });
    live.add(chat);
    const cancel = () => void chat.close();
    signal.addEventListener("abort", cancel, { once: true });
    try {
      await chat.open();
      if ((load && session !== chat.id) || sessions.has(chat.id)) invalid("That chat is already open.");
      sessions.set(chat.id, chat);
      return await chat.describe(load);
    } catch (error) {
      await chat.close();
      throw error;
    } finally {
      signal.removeEventListener("abort", cancel);
    }
  }

  try {
    await app.listen(async (method, params, id, signal) => {
      if (method === "initialize") {
        if (!Number.isSafeInteger(params.protocolVersion)) invalid("Give the ACP version.");
        const elicitation = fields(fields(params.clientCapabilities)?.elicitation);
        app.form = Boolean(elicitation?.form);
        app.url = Boolean(elicitation?.url);
        initialized = true;
        return {
          protocolVersion: 1,
          agentInfo: { name: "robincode", title: "RobinCLI", version: VERSION },
          authMethods: [{ id: "heyrobin", name: "HeyRobin", description: "Sign in to HeyRobin in your browser" }],
          agentCapabilities: {
            loadSession: true, promptCapabilities: { image: true, embeddedContext: true },
            auth: { status: {} }, mcpCapabilities: { http: true }, sessionCapabilities: { list: {}, close: {} },
          },
        };
      }
      if (!initialized) throw new Refusal(-32002, "Initialize the editor connection first.");
      switch (method) {
        case "auth/status": {
          if (!expired && !link.ready) await ready(id, signal, false).catch(() => undefined);
          signal.throwIfAborted();
          if (!link.ready || expired) return { state: "unauthenticated", accounts: [] };
          const { label, allowance } = link.known;
          const account = link.onOwnKey ? { label: "HeyRobin API key" } :
            { label: `HeyRobin ${planOf(allowance?.plan).name}`, ...(label ? { name: label } : {}) };
          return { state: "authenticated", accounts: [{ ...account, active: true }] };
        }
        case "session/list": {
          const cwd = params.cwd == null ? undefined : folder(params);
          // A chat can be added, edited or removed while the list is open.
          // Keep the order for this scroll, reading each header only when needed.
          const cursor = typeof params.cursor === "string" ? /^([\da-f-]+):(\d+)$/.exec(params.cursor) : null;
          const token = cursor?.[1] ?? randomUUID();
          const page = pages.get(token);
          if (params.cursor != null && (!page || page.cwd !== cwd)) invalid("Open the list of chats again.");
          let offset = Number(cursor?.[2] ?? 0);
          const files = page?.files ?? allSessionFiles(home);
          if (!Number.isSafeInteger(offset) || offset > files.length) invalid("Open the list of chats again.");
          const sessions = [];
          while (sessions.length < 50 && offset < files.length) {
            const { path, at } = files[offset++]!;
            const header = sessionHeader(path);
            if (!header || computerOf(header.cwd) !== undefined || (cwd && real(header.cwd) !== cwd)) continue;
            const title = hide(sessionTitle(path) ?? "").trim().split(/\r?\n/, 1)[0]?.slice(0, 128);
            sessions.push({ sessionId: header.id, cwd: header.cwd, updatedAt: new Date(at).toISOString(), ...(title ? { title } : {}) });
          }
          if (offset === files.length) return { sessions };
          if (!page) {
            if (pages.size >= 8) pages.delete(pages.keys().next().value!);
            pages.set(token, { cwd, files });
          }
          return { sessions, nextCursor: `${token}:${offset}` };
        }
        case "authenticate":
          if (params.methodId !== "heyrobin") invalid("Choose HeyRobin to sign in.");
          await ready(id, signal, true);
          return {};
        case "session/new":
        case "session/load":
          return open(params, method === "session/load", id, signal);
        case "session/set_config_option":
        case "session/set_model":
        case "session/close":
        case "session/cancel":
        case "session/prompt": {
          const chat = typeof params.sessionId === "string" && sessions.get(params.sessionId);
          if (!chat) invalid("Open the chat first.");
          if (method === "session/prompt") {
            if (expired) throw signIn();
            try {
              return await chat.prompt(params.prompt, signal);
            } catch (error) {
              if (error instanceof Refusal && error.code === -32000) expired = true;
              throw error;
            }
          }
          if (method === "session/cancel") { chat.cancel(); return {}; }
          if (method === "session/close") { await chat.close(); return {}; }
          if (method === "session/set_model") return chat.set("model", params.modelId);
          return chat.set(params.configId, params.value);
        }
        default:
          throw new Refusal(-32601, "Unknown method.");
      }
    }, (id) => sessions.get(id)?.cancel());
  } finally {
    await Promise.all(Array.from(live, (chat) => chat.close()));
  }
}
