/**
 * Where the session and a saved API key are kept: the OS's own store when it has one (the macOS Keychain, the Secret
 * Service through secret-tool on Linux, the per-user data protection API on Windows), else an owner-only file with a
 * warning. Secrets never travel on a command line: each helper reads them from stdin. HEYROBIN_API_KEY is never written.
 */
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { heyrobinHome, writePrivateFile } from "./config.ts";
import type { Io } from "./io.ts";
import { powershellOf } from "./programs.ts";

export interface SecretStore {
  readonly kind: string;
  get(account: string): Promise<string | null>;
  set(account: string, secret: string): Promise<void>;
  remove(account: string): Promise<void>;
}

/** `ms`: the longest it may take. */
export type Runner = (command: string, args: string[], input?: string, ms?: number) => Promise<{ code: number; stdout: string; stderr: string }>;

/** Runs a helper with its input on stdin; a helper that is not installed or takes too long answers code -1. */
export const runCommand: Runner = (command, args, input, ms) =>
  new Promise((resolve) => {
    const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true, ...(ms ? { timeout: ms, killSignal: "SIGKILL" } : {}) });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    child.once("error", () => resolve({ code: -1, stdout: "", stderr: "" }));
    child.once("close", (code) => resolve({ code: code ?? -1, stdout, stderr }));
    child.stdin.on("error", () => undefined);
    child.stdin.end(input ?? "");
  });

class Unavailable extends Error {}

const SERVICE = "heyrobin-cli";

async function readEntries(path: string): Promise<Record<string, string>> {
  try {
    const raw = JSON.parse(await readFile(path, "utf8")) as unknown;
    return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, string>) : {};
  } catch {
    return {};
  }
}

export function fileStore(home: string, name = "credentials.json"): SecretStore {
  const path = join(home, name);
  return {
    kind: "file",
    async get(account) {
      const value = (await readEntries(path))[account];
      return typeof value === "string" ? value : null;
    },
    async set(account, secret) {
      const entries = await readEntries(path);
      entries[account] = secret;
      await writePrivateFile(path, `${JSON.stringify(entries, null, 2)}\n`);
    },
    async remove(account) {
      const entries = await readEntries(path);
      if (!(account in entries)) return;
      delete entries[account];
      await writePrivateFile(path, `${JSON.stringify(entries, null, 2)}\n`);
    },
  };
}

const PS = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command"];
const PROTECT = "Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($b,$null,'CurrentUser'))";
const UNPROTECT = "Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect($b,$null,'CurrentUser'))";

/** Windows: each secret sealed to this Windows account by DPAPI, the sealed bytes kept in a file. */
export function dpapiStore(home: string, run: Runner): SecretStore {
  const sealed = fileStore(home, "credentials.dpapi.json");
  return {
    kind: "windows-dpapi",
    async get(account) {
      const blob = await sealed.get(account);
      if (!blob) return null;
      const result = await run(powershellOf(), [...PS, UNPROTECT], blob);
      if (result.code !== 0) return null;
      return Buffer.from(result.stdout.trim(), "base64").toString("utf8");
    },
    async set(account, secret) {
      const result = await run(powershellOf(), [...PS, PROTECT], Buffer.from(secret, "utf8").toString("base64"));
      const blob = result.stdout.trim();
      if (result.code !== 0 || !/^[A-Za-z0-9+/=]+$/.test(blob)) throw new Unavailable();
      await sealed.set(account, blob);
    },
    remove: (account) => sealed.remove(account),
  };
}

const quote = (value: string) => `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

/** macOS: the login Keychain. The add goes through `security -i` so the secret is read from stdin. */
export function keychainStore(run: Runner): SecretStore {
  return {
    kind: "macos-keychain",
    async get(account) {
      const result = await run("security", ["find-generic-password", "-a", account, "-s", SERVICE, "-w"]);
      return result.code === 0 ? result.stdout.replace(/\n$/, "") : null;
    },
    async set(account, secret) {
      const result = await run("security", ["-i"], `add-generic-password -U -a ${quote(account)} -s ${SERVICE} -l ${quote("HeyRobin CLI")} -w ${quote(secret)}\n`);
      if (result.code !== 0) throw new Unavailable();
    },
    async remove(account) {
      await run("security", ["delete-generic-password", "-a", account, "-s", SERVICE]);
    },
  };
}

/** A keyring that is locked asks for its password on the computer's own screen, which nobody sees over SSH. */
const UNSEEN = 5_000;

/** Linux: the Secret Service (GNOME Keyring, KWallet) through secret-tool. */
export function secretToolStore(run: Runner, ms?: number): SecretStore {
  return {
    kind: "secret-service",
    async get(account) {
      const result = await run("secret-tool", ["lookup", "service", SERVICE, "account", account], undefined, ms);
      return result.code === 0 && result.stdout ? result.stdout.replace(/\n$/, "") : null;
    },
    async set(account, secret) {
      const result = await run("secret-tool", ["store", "--label", "HeyRobin CLI", "service", SERVICE, "account", account], secret, ms);
      if (result.code !== 0) throw new Unavailable();
    },
    async remove(account) {
      await run("secret-tool", ["clear", "service", SERVICE, "account", account], undefined, ms);
    },
  };
}

/**
 * The OS store, falling back to the owner-only file when it can't keep a secret. A read looks in both, so a secret the
 * fallback kept is still found. `warn` is told once, the first time the file is used instead.
 */
export function withFallback(primary: SecretStore, file: SecretStore, warn: (text: string) => void): SecretStore {
  let warned = false;
  return {
    kind: primary.kind,
    async get(account) {
      const found = await primary.get(account).catch(() => null);
      return found ?? (await file.get(account));
    },
    async set(account, secret) {
      try {
        await primary.set(account, secret);
        await file.remove(account);
      } catch {
        if (!warned) warn(`The ${primary.kind} store is not available, so the credential is kept in an owner-only file under the HeyRobin folder.`);
        warned = true;
        // A read asks the primary first: what it kept before would hide the newer one in the file.
        await primary.remove(account).catch(() => undefined);
        await file.set(account, secret);
      }
    },
    async remove(account) {
      await primary.remove(account).catch(() => undefined);
      await file.remove(account);
    },
  };
}

export function openStore(io: Pick<Io, "env" | "platform">, warn: (text: string) => void, run: Runner = runCommand): SecretStore {
  const home = heyrobinHome(io);
  const file = fileStore(home);
  const choice = io.env.HEYROBIN_CREDENTIAL_STORE;
  if (choice === "file") return file;
  if (io.platform === "win32") return withFallback(dpapiStore(home, run), file, warn);
  if (io.platform === "darwin") return withFallback(keychainStore(run), file, warn);
  return withFallback(secretToolStore(run, io.env.SSH_CONNECTION ? UNSEEN : undefined), file, warn);
}

export const sessionAccount = (server: string) => `session ${server}`;
export const keyAccount = (server: string) => `key ${server}`;
