/**
 * The evidence behind Private mode, checked on this machine with a nonce of its own: the same checks the browser runs
 * before it seals anything (src/private/attest.ts). Phala: the gateway's Intel TDX quote against Intel's root, debug
 * off, TCB up to date, the production OS image, the keyset bound to the report, the measured compose. NEAR: each model
 * enclave's quote, the model key and this machine's nonce in its report data, the measured compose and event log.
 * Calls no model. --out saves the exact evidence bytes. The exit code is 0 only when every provider checked passed.
 */
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { readCatalog } from "../account.ts";
import type { Args } from "../args.ts";
import type { Ctx } from "../http.ts";
import { clean } from "../io.ts";
import { EXIT } from "../output.ts";
import { verifyNearModel, verifyPhalaGateway, type EvidenceSource } from "../private/attest.ts";
import { evidenceSource } from "../private/sealed.ts";
import { VerificationError, type PrivateProviderName, type VerificationCheck } from "../private/wire.ts";

type Result = {
  provider: PrivateProviderName;
  model?: string;
  checkedAt: string;
  verified: boolean;
  checks: VerificationCheck[];
  error?: string;
  files?: string[];
};

/** Keeps a copy of every evidence document fetched, for --out. */
function recording(source: EvidenceSource, saved: { name: string; bytes: Uint8Array }[]): EvidenceSource {
  return {
    ...source,
    async get(provider, query) {
      const bytes = await source.get(provider, query);
      saved.push({ name: `${provider}-${query.kind ?? "evidence"}`, bytes });
      return bytes;
    },
  };
}

async function check(ctx: Ctx, provider: PrivateProviderName, model: string | undefined, outDir: string | null, base: EvidenceSource): Promise<Result> {
  const result: Result = { provider, ...(model ? { model } : {}), checkedAt: new Date(ctx.io.now()).toISOString(), verified: false, checks: [] };
  const saved: { name: string; bytes: Uint8Array }[] = [];
  const source = outDir ? recording(base, saved) : base;
  try {
    const identity = provider === "phala" ? await verifyPhalaGateway(source) : await verifyNearModel(source, model!);
    result.checks = identity.checks;
    result.verified = identity.checks.every((item) => item.status !== "fail");
  } catch (error) {
    if (error instanceof VerificationError) result.checks = error.checks;
    result.error = error instanceof Error ? error.message : String(error);
  }
  if (outDir && saved.length) {
    await mkdir(outDir, { recursive: true });
    result.files = [];
    const stamp = result.checkedAt.replace(/[:.]/g, "-");
    for (const [index, item] of saved.entries()) {
      const file = join(outDir, `${item.name}-${stamp}${saved.length > 1 ? `-${index + 1}` : ""}.json`);
      await writeFile(file, item.bytes);
      result.files.push(`${file} (sha256 ${createHash("sha256").update(item.bytes).digest("hex")})`);
    }
  }
  return result;
}

export async function verifyCommand(ctx: Ctx, args: Args, source: EvidenceSource = evidenceSource(ctx)): Promise<number> {
  const wanted = args.rest[0];
  if (wanted && wanted !== "phala" && wanted !== "near") {
    ctx.io.stderr.write("heyrobin verify takes phala, near, or nothing for both.\n");
    return EXIT.usage;
  }
  const outDir = args.out ? resolve(ctx.io.cwd, args.out) : null;
  const results: Result[] = [];
  if (!wanted || wanted === "phala") results.push(await check(ctx, "phala", undefined, outDir, source));
  if (!wanted || wanted === "near") {
    let model = args.model && args.model !== "auto" ? args.model : undefined;
    if (!model) {
      const catalog = await readCatalog(ctx, false).catch(() => null);
      const near = catalog?.private.find((item) => item.provider === "near");
      model = near ? near.upstreamId || near.id.replace(/^near:/, "") : undefined;
    }
    if (model) results.push(await check(ctx, "near", model.replace(/^near:/, ""), outDir, source));
    else results.push({ provider: "near", checkedAt: new Date(ctx.io.now()).toISOString(), verified: false, checks: [], error: "No NEAR model could be listed. Name one with -m." });
  }
  if (args.output === "json") {
    ctx.io.stdout.write(`${JSON.stringify({ v: 1, server: ctx.server, checkedLocally: true, results }, null, 2)}\n`);
  } else {
    ctx.io.stdout.write(`Private evidence from ${ctx.server}, checked on this machine with a fresh nonce\n`);
    for (const item of results) {
      const label = `${item.provider}${item.model ? ` (${clean(item.model)})` : ""}`;
      const counted = item.checks.filter((entry) => entry.status !== "skip");
      const passed = counted.filter((entry) => entry.status === "pass").length;
      ctx.io.stdout.write(`  ${label}: ${item.verified ? `verified, ${passed} of ${counted.length} checks passed` : `NOT verified${item.error ? `: ${clean(item.error)}` : ""}`}\n`);
      for (const entry of item.checks) {
        const mark = entry.status === "pass" ? "ok  " : entry.status === "skip" ? "skip" : "FAIL";
        ctx.io.stdout.write(`    ${mark}  ${clean(entry.label)}${entry.detail && entry.status !== "pass" ? ` (${clean(entry.detail).slice(0, 160)})` : ""}\n`);
      }
      for (const file of item.files ?? []) ctx.io.stdout.write(`    saved ${file}\n`);
    }
  }
  return results.length && results.every((item) => item.verified) ? EXIT.ok : EXIT.failed;
}
