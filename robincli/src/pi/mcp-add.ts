/** Check only the address the person has just added. The same connection carries the challenge into sign-in. */
import type { ReadStream } from "node:tty";
import type { McpServerEntry } from "../../node_modules/@earendil-works/pi-coding-agent/dist/extensions/mcp/config.js";
import {
  createDefaultTransport, McpOAuthCredentialStore, McpServerConnection, McpSignInCancelledError, signInMcpServer,
} from "../../node_modules/@earendil-works/pi-coding-agent/dist/extensions/mcp/runtime.js";
import type { Io } from "../../../cli/src/io.ts";
import { CALLED } from "../called.ts";
import { lastErrorLines, tightenAuthFile } from "./mcp.ts";
import { openBrowserUrl } from "./screen/open.ts";

export const toolCount = (count: number): string => count === 1 ? "1 tool" : `${count} tools`;

export async function connectAdded(io: Io, entry: McpServerEntry, agentDir: string, name: string, hide: (text: string) => string): Promise<void> {
  const added = `Added ${name}.`;
  const later = `Sign in with ${CALLED} mcp login ${name}`;
  const say = (line: string) => io.stdout.write(line + "\n");
  const canSignIn = "url" in entry.config && !Object.keys(entry.config.headers ?? {}).some((key) => key.toLowerCase() === "authorization");
  if (!io.stdin.isTTY || !io.stdout.isTTY || !io.stderr.isTTY) {
    say(canSignIn ? `${added} ${later}` : added);
    return;
  }

  const credentials = new McpOAuthCredentialStore();
  const connection = new McpServerConnection({ entry, cwd: io.cwd, createTransport: createDefaultTransport, credentials, onTools() {} });
  const cancel = new AbortController();
  const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(300_000)]);
  const stop = () => cancel.abort();
  const close = () => { void connection.close(); };
  const input = io.stdin as ReadStream;
  const raw = input.isRaw;
  const flowing = input.readableFlowing;
  const key = (data: Buffer | string) => { if (data.includes("\x03")) stop(); };
  let announced = false;
  try {
    process.on("SIGINT", stop);
    signal.addEventListener("abort", close, { once: true });
    input.setRawMode?.(true);
    input.on("data", key);
    try {
      await connection.getClient();
      say(`${added} ${toolCount(connection.tools.length)}.`);
      return;
    } catch (error) {
      if (signal.aborted || connection.state !== "needs-auth" || !connection.oauthUrl) throw error;
    }

    const url = connection.oauthUrl;
    await signInMcpServer({
      serverUrl: url,
      store: credentials.forServer(entry.name, url),
      settings: connection.oauthSettings(),
      challenge: connection.challenge,
      signal,
      prompt: {
        showAuthorizationUrl(address) {
          if (!announced) say(added);
          announced = true;
          say(`Sign in in your browser:\n${address.href}`);
          void openBrowserUrl(address.href, io.env).catch(() => undefined);
        },
        // The browser returns to Pi's loopback listener. There is no second question in the terminal.
        promptForRedirectUrl: (done) => new Promise((resolve) => {
          if (done.aborted) resolve(undefined);
          else done.addEventListener("abort", () => resolve(undefined), { once: true });
        }),
      },
    });
    connection.challenge = undefined;
    await connection.reconnect();
    say(`Signed in. ${toolCount(connection.tools.length)}.`);
  } catch (error) {
    const prefix = announced ? "" : added + " ";
    if (signal.aborted || error instanceof McpSignInCancelledError) {
      say(prefix + later);
    } else {
      const detail = error instanceof Error ? error.message : String(error);
      say(prefix + "It doesn't answer yet.");
      for (const line of lastErrorLines(connection.state === "needs-auth" ? detail : connection.error ?? detail, hide)) say(line);
      if (connection.state === "needs-auth") say(later);
    }
  } finally {
    input.off("data", key);
    if (!flowing) input.pause();
    input.setRawMode?.(raw);
    process.off("SIGINT", stop);
    signal.removeEventListener("abort", close);
    await connection.close();
    tightenAuthFile(agentDir);
  }
}
