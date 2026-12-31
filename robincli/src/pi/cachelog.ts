/** With ROBINCODE_CACHE_LOG=<file>, notes every request that is not the one before it plus something at the end, and why. */
import { appendFileSync } from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export function cacheLog(pi: ExtensionAPI): void {
  const file = process.env.ROBINCODE_CACHE_LOG;
  if (!file) return;
  // Nobody else has to load it.
  const parts = Promise.all([import("../tools/prompt-cache.ts"), import("../tools/prompt-prefix.ts")]).then(([{ PromptCacheLedger }, prefix]) => ({ ledger: new PromptCacheLedger(), ...prefix }));
  let request = 0;
  pi.on("before_provider_request", async ({ payload }) => {
    const { ledger, promptPrefix, protocolOf } = await parts;
    const body = payload as Record<string, unknown>;
    // A summary has no tools. It starts a request of its own on purpose.
    const role = Array.isArray(body.tools) && body.tools.length ? "main" : "compaction";
    ledger.observe({ request: ++request, lane: role, role, protocol: protocolOf(body) }, promptPrefix(body));
    const { break: found, model, reusedTokens, totalTokens, explanation } = ledger.entries().at(-1)!;
    if (found) appendFileSync(file, `${new Date().toISOString()} ${model} keeps ${reusedTokens} of ${totalTokens} tokens: ${found.detail}${explanation ? ` (${explanation})` : ""}\n`);
  });
}
