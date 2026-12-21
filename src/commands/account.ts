/** login, logout, status, usage and keys: the account, read and managed from the terminal. */
import { allowanceLines, readCatalog, readKey, signedInAccount, type KeyStatus } from "../account.ts";
import type { Args } from "../args.ts";
import { login, logout } from "../auth.ts";
import { keyAccount } from "../credentials.ts";
import { getJson, send, refusal, type Ctx } from "../http.ts";
import { clean, colorOn, paint } from "../io.ts";
import { CliError, EXIT, dollars } from "../output.ts";
import { canAsk, terminalPrompter } from "../prompts.ts";
import { colorDepth, painter } from "../tui/ansi.ts";
import { type UsageData, usageView } from "../tui/usage-view.ts";
import { VERSION } from "../version.ts";

const KEY = /^sk-robin-[A-Za-z0-9_-]{20,200}$/;

async function readSecretLine(ctx: Ctx, question: string): Promise<string> {
  if (!canAsk(ctx.io)) {
    const chunks: Buffer[] = [];
    for await (const chunk of ctx.io.stdin) chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : (chunk as Buffer));
    return Buffer.concat(chunks).toString("utf8").trim();
  }
  const prompter = terminalPrompter(ctx.io);
  try {
    return ((await prompter.question(question)) ?? "").trim();
  } finally {
    prompter.close();
  }
}

export async function loginCommand(ctx: Ctx, args: Args): Promise<number> {
  const io = ctx.io;
  if (args.withKey) {
    const key = await readSecretLine(ctx, "Paste your HeyRobin API key: ");
    if (!KEY.test(key)) throw new CliError("That does not look like an HeyRobin API key (sk-robin-…).", EXIT.usage);
    ctx.key = key;
    const status = await readKey(ctx);
    await ctx.store.set(keyAccount(ctx.server), key);
    io.stderr.write(`Saved ${status.label} for ${ctx.server}.\n`);
    return EXIT.ok;
  }
  const controller = new AbortController();
  const onSigint = () => controller.abort();
  process.once("SIGINT", onSigint);
  try {
    await login(ctx, {
      openBrowser: args.browser,
      signal: controller.signal,
      onUrl: (url) => {
        io.stderr.write(`Sign in to HeyRobin in your browser${args.browser ? " (opening it now)" : ""}:\n  ${url}\n`);
        io.stderr.write("Press Continue there, then come back. Waiting… (Ctrl-C to cancel)\n");
      },
    });
  } finally {
    process.off("SIGINT", onSigint);
  }
  const account = await signedInAccount(ctx);
  if (!account) throw new CliError("The sign-in did not take. Run heyrobin login again.", EXIT.auth);
  io.stderr.write(`Signed in as ${clean(account.account?.label ?? "your account")} on ${ctx.server}.\n`);
  if (!ctx.key) io.stderr.write("For --private and for scripts, add an API key: heyrobin keys create --save\n");
  return EXIT.ok;
}

export async function logoutCommand(ctx: Ctx): Promise<number> {
  const had = Boolean(ctx.session) || ctx.keySource === "saved";
  await logout(ctx);
  if (ctx.keySource === "saved") {
    await ctx.store.remove(keyAccount(ctx.server));
    ctx.io.stderr.write("Forgot the saved API key. It still works until you revoke it (heyrobin keys revoke, or the web's Keys page).\n");
  }
  ctx.io.stderr.write(had ? `Signed out of ${ctx.server}.\n` : "You were not signed in.\n");
  if (ctx.keySource === "env") ctx.io.stderr.write("HEYROBIN_API_KEY is still set in your environment.\n");
  return EXIT.ok;
}

export async function statusCommand(ctx: Ctx, args: Args): Promise<number> {
  const io = ctx.io;
  const account = ctx.session ? await signedInAccount(ctx) : null;
  let key: KeyStatus | null = null;
  let keyError: string | null = null;
  if (ctx.key) {
    try {
      key = await readKey(ctx);
    } catch (error) {
      keyError = error instanceof Error ? error.message : String(error);
    }
  }
  if (args.output === "json") {
    io.stdout.write(`${JSON.stringify({
      v: 1,
      version: VERSION,
      server: ctx.server,
      signedIn: Boolean(account),
      account: account?.account ? { label: account.account.label, credit: account.account.available, freeCredit: account.account.free ?? null } : null,
      allowance: account?.allowance ?? null,
      key: key ? { ...key, source: ctx.keySource } : null,
      keyError,
      private: { route: "provider_reported", sealed: "not_in_this_version" },
    }, null, 2)}\n`);
    return account || key ? EXIT.ok : EXIT.auth;
  }
  const on = colorOn(io.stdout, io.env);
  const out = (text = "") => io.stdout.write(`${text}\n`);
  out(paint(on, "bold", `RobinCLI ${VERSION}`) + ` · ${ctx.server}`);
  if (account) {
    out(`Signed in as ${clean(account.account?.label ?? "your account")}`);
    if (account.account) out(`Credit: ${dollars(account.account.available)}${account.account.free && account.account.free !== "0" ? ` (and ${dollars(account.account.free)} free credit)` : ""}`);
    if (account.allowance) for (const line of allowanceLines(account.allowance, io.now())) out(line);
  } else {
    out("Not signed in. Run heyrobin login.");
  }
  if (key) {
    out(`API key: ${key.label} from ${ctx.keySource === "env" ? "HEYROBIN_API_KEY" : "the credential store"}`);
    out(`  limit ${key.limit === null ? "none" : `$${key.limit}`}, used $${key.usage}${key.expires_at ? `, expires ${key.expires_at.slice(0, 10)}` : ""}`);
  } else if (keyError) {
    out(`API key: refused (${keyError})`);
  } else {
    out("API key: none");
  }
  if (account) out("Private: sealed turns. Each request is sealed to the model's enclave and each answer is checked on this machine (heyrobin verify shows the evidence).");
  else if (key) out("Private: the API's Private route on the key, provider-reported. HeyRobin's gateway reads the request and there is no receipt per answer.");
  return account || key ? EXIT.ok : EXIT.auth;
}

type UsageBody = UsageData;

export async function usageCommand(ctx: Ctx, args: Args): Promise<number> {
  const io = ctx.io;
  if (!ctx.session) {
    if (!ctx.key) throw new CliError("You are not signed in. Run heyrobin login.", EXIT.auth);
    const key = await readKey(ctx);
    if (args.output === "json") io.stdout.write(`${JSON.stringify({ v: 1, key }, null, 2)}\n`);
    else io.stdout.write(`${key.label}: used $${key.usage}${key.limit === null ? "" : ` of $${key.limit}`}, account credit $${key.credit_available}\n`);
    return EXIT.ok;
  }
  const range = args.range ?? "7d";
  if (!/^[0-9a-z]{1,8}$/.test(range)) throw new CliError("--range takes a range such as 24h, 7d or 30d.", EXIT.usage);
  const [catalog, usage] = await Promise.all([readCatalog(ctx, true), getJson<UsageBody>(ctx, "session", `/api/app/usage?range=${range}`)]);
  if (!catalog.signedIn) throw new CliError("Your HeyRobin session has ended. Run heyrobin login.", EXIT.auth);
  if (args.output === "json") {
    io.stdout.write(`${JSON.stringify({ v: 1, allowance: catalog.allowance, credit: catalog.account?.available ?? null, usage }, null, 2)}\n`);
    return EXIT.ok;
  }
  const out = (text = "") => io.stdout.write(`${text}\n`);
  const depth = colorDepth(io.stdout, io.env);
  if (depth > 0) {
    const lines = usageView(painter(depth), io.stdout.columns ?? 100, { usage, credit: catalog.account?.available ?? null, money: dollars, clean });
    for (const line of lines) out(line);
    if (catalog.allowance) for (const line of allowanceLines(catalog.allowance, io.now())) out(`  ${line}`);
    return EXIT.ok;
  }
  if (catalog.allowance) for (const line of allowanceLines(catalog.allowance, io.now())) out(line);
  if (catalog.account) out(`Credit: ${dollars(catalog.account.available)}`);
  out(`Last ${usage.range}: ${usage.current.requests} requests${usage.current.planRequests === undefined ? "" : ` (${usage.current.planRequests} on the plan)`}, ${usage.current.tokens.toLocaleString("en-US")} tokens, ${dollars(usage.current.spend)} of credit`);
  out(`The ${usage.range} before: ${usage.previous.requests} requests, ${dollars(usage.previous.spend)}`);
  const models = usage.breakdowns.model.slice(0, 5);
  if (models.length) {
    out("Top models");
    for (const row of models) out(`  ${clean(row.label).padEnd(40)} ${String(row.requests).padStart(6)} requests  ${dollars(row.spend)}`);
  }
  return EXIT.ok;
}

type KeyRow = { id: string; name: string; masked: string; creditLimit: string | null; spent: string; status: string; expiresAt: string | null; lastUsedAt: string | null; createdAt: string };

export async function keysCommand(ctx: Ctx, args: Args): Promise<number> {
  const io = ctx.io;
  const [action = "list", id] = args.rest;
  if (!ctx.session) throw new CliError("Managing keys needs a signed-in session. Run heyrobin login.", EXIT.auth);
  if (action === "list") {
    const { keys } = await getJson<{ keys: KeyRow[] }>(ctx, "session", "/api/app/keys");
    if (args.output === "json") {
      io.stdout.write(`${JSON.stringify({ v: 1, keys }, null, 2)}\n`);
      return EXIT.ok;
    }
    if (!keys.length) io.stdout.write("No keys. Create one with heyrobin keys create --save\n");
    for (const key of keys) {
      io.stdout.write(`${key.id}  ${clean(key.name).padEnd(28)} ${key.masked}  ${key.status.padEnd(8)} limit ${key.creditLimit === null ? "none" : dollars(key.creditLimit)}, spent ${dollars(key.spent)}${key.expiresAt ? `, expires ${key.expiresAt.slice(0, 10)}` : ""}\n`);
    }
    return EXIT.ok;
  }
  if (action === "create") {
    const host = (() => {
      try {
        return new URL(ctx.server).host;
      } catch {
        return "heyrobin";
      }
    })();
    const name = args.name ?? `RobinCLI ${new Date(io.now()).toISOString().slice(0, 10)}`;
    const body = { name: name.slice(0, 200), creditLimitUsd: args.limit ?? "5", expiresInDays: args.days ?? 30 };
    const response = await send(ctx, "session", "/api/app/keys", { body, timeoutMs: 30_000 });
    if (!response.ok) throw await refusal(response);
    const created = (await response.json()) as { key: string; row: KeyRow };
    if (!KEY.test(created.key)) throw new CliError("The server's answer did not hold a key.", EXIT.failed);
    if (args.save) {
      await ctx.store.set(keyAccount(ctx.server), created.key);
      io.stderr.write(`Created ${created.row.masked} (limit ${dollars(created.row.creditLimit)}, expires ${created.row.expiresAt?.slice(0, 10) ?? "never"}) and saved it for ${host}.\n`);
      if (args.output === "json") io.stdout.write(`${JSON.stringify({ v: 1, saved: true, row: created.row }, null, 2)}\n`);
      return EXIT.ok;
    }
    io.stderr.write(`Created ${created.row.masked}, limit ${dollars(created.row.creditLimit)}, expires ${created.row.expiresAt?.slice(0, 10) ?? "never"}. This is the only time the key is shown:\n`);
    io.stdout.write(args.output === "json" ? `${JSON.stringify({ v: 1, key: created.key, row: created.row }, null, 2)}\n` : `${created.key}\n`);
    return EXIT.ok;
  }
  if (action === "revoke") {
    if (!id || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new CliError("Name the key: heyrobin keys revoke <id> (heyrobin keys list shows the ids).", EXIT.usage);
    if (!args.yes) {
      if (!canAsk(io)) throw new CliError("Revoking a key needs a yes. Add --yes to do it without asking.", EXIT.needsApproval);
      const prompter = terminalPrompter(io);
      const answer = ((await prompter.question(`Revoke key ${id}? It stops working at once and is deleted. [y/N] `)) ?? "").trim().toLowerCase();
      prompter.close();
      if (answer !== "y" && answer !== "yes") {
        io.stderr.write("Kept.\n");
        return EXIT.ok;
      }
    }
    const disabled = await send(ctx, "session", "/api/app/keys", { method: "PATCH", body: { id, action: "disable" }, timeoutMs: 30_000 });
    if (!disabled.ok) throw await refusal(disabled);
    await disabled.body?.cancel().catch(() => undefined);
    const deleted = await send(ctx, "session", `/api/app/keys?id=${encodeURIComponent(id)}`, { method: "DELETE", timeoutMs: 30_000 });
    await deleted.body?.cancel().catch(() => undefined);
    io.stderr.write(deleted.ok ? `Revoked and deleted ${id}.\n` : `Revoked ${id}; it could not be deleted (${deleted.status}).\n`);
    return EXIT.ok;
  }
  throw new CliError("heyrobin keys takes list, create or revoke.", EXIT.usage);
}
