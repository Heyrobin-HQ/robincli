/** The websearch and webfetch tools. */
import { calculateCost, type Usage } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { AccountLink } from "../account/link.ts";
import { unknownTool } from "../tools/calls.ts";
import { visible } from "../tools/claude.ts";
import { alwaysFor } from "../tools/always.ts";
import type { PersonalRules } from "../tools/rules.ts";
import { closedTo, type Counted, isNamed, isNear, readPage, searchWeb, standsIn } from "../tools/web.ts";
import { explain } from "../words.ts";
import { ask } from "./ask.ts";
import { keepAll, SAID_INSTEAD, SAID_NO } from "./guard.ts";
import { heard, typed } from "./heard.ts";
import { PROVIDER } from "./models.ts";
import type { Route } from "./route.ts";

/** `open`: what the person said yes to in this chat. A computer that a command may reach is one of them (safety.ts). `rules`: what they allowed for good. */
export const web = (link: AccountLink, model: string, open: Set<string>, route: Pick<Route, "maySearch">, rules?: Pick<PersonalRules, "check" | "lets" | "refresh">, onUnasked?: (id: string) => void) => (pi: ExtensionAPI) => {
  const tool = (name: string, label: string, description: string, argument: string, hint: string, run: (value: string, ctx: ExtensionContext, signal: AbortSignal | undefined, callId: string) => Promise<string>) =>
    pi.registerTool({
      name,
      label,
      description,
      promptSnippet: description,
      parameters: { type: "object", properties: { [argument]: { type: "string", description: hint } }, required: [argument] } as never,
      annotations: { readOnlyHint: true, openWorldHint: true },
      defaultActive: false,
      // Pi asks the tools that are on what to say about one that isn't there. These two always are.
      directCallError: (called, { declared }) => (declared.some((one) => one.name === called) ? undefined : unknownTool(called, declared.map((one) => one.name))),
      async execute(id, params, signal, _update, ctx) {
        const text = await run((params as Record<string, string>)[argument]!, ctx, signal, id).catch((error: unknown) => {
          // What the screen and the model take for the person's Esc (steps.ts, truth.ts).
          throw signal?.aborted ? new Error("Operation aborted") : error;
        });
        return { content: [{ type: "text", text }], details: undefined };
      },
    });
  /** The server's own count, and what it took, fee and all. A plan pays without a sum. */
  const count = (ctx: ExtensionContext, { prompt_tokens: all = 0, completion_tokens: output = 0, prompt_tokens_details: details }: Counted, cost: number | undefined) => {
    const [cacheRead, cacheWrite] = [details?.cached_tokens ?? 0, details?.cache_write_tokens ?? 0];
    const usage: Usage = { input: Math.max(0, all - cacheRead - cacheWrite), output, cacheRead, cacheWrite, totalTokens: all + output, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
    const known = ctx.modelRegistry.find(PROVIDER, model);
    if (known) calculateCost(known, usage);
    if (cost !== undefined && link.payer === "credit") usage.cost.total = cost;
    pi.appendUsage({ kind: "tool", provider: PROVIDER, model, usage, note: "websearch" });
  };
  tool("websearch", "Search the web", "Search the web for current facts and docs", "query", "What to look for", async (query, ctx, signal, callId) => {
    await route.maySearch(ctx, query, callId);
    try {
      const { text, counted, cost } = await searchWeb(query, { server: link.server, stamp: link.stamp, model, ...(signal ? { signal } : {}) });
      if (counted) count(ctx, counted, cost);
      return text;
    } catch (error) {
      signal?.throwIfAborted();
      throw new Error(`The search did not work. ${explain(link, error instanceof Error ? error.message : String(error))}`);
    }
  });
  tool("webfetch", "Read a page", "Read one web page as text", "url", "Full address, starting with https://", async (url, ctx, signal, callId) => {
    const allow = async (target: string, isRedirect: boolean) => {
      if (!URL.canParse(target)) return;
      const parsed = new URL(target);
      const reach = `reach ${parsed.host}`;
      const isOpened = () => open.has(reach) || (parsed.port === "" && open.has(`reach ${parsed.hostname}`));
      if (isRedirect) {
        const verdict = rules?.check("webfetch", { url: target }, ctx.cwd);
        if (verdict?.effect === "deny") throw new Error(`Not run: ${verdict.rule} forbids this. Do not work around it.`);
        if (verdict?.effect === "ask") {
          if (!isOpened() && (await mayRead(target, ctx, callId, () => isOpened() || rules?.lets("page", target, ctx.cwd) === true, rules, onUnasked)) === "yes") open.add(reach);
          return;
        }
      }
      if (!isOpened() && !standsIn(target, heard(ctx)) && !isNamed(parsed, typed)) {
        // No yes would open this one, so none is asked for.
        if (await isNear(parsed.hostname)) throw new Error(closedTo(parsed.host));
        const isAllowed = () => rules?.lets("page", target, ctx.cwd) === true;
        const isOpen = () => isOpened() || isAllowed();
        if (!isAllowed() && (await mayRead(target, ctx, callId, isOpen, rules, onUnasked)) === "yes") open.add(reach);
      }
    };
    await allow(url, false);
    return readPage(url, { typed, ...(signal ? { signal } : {}), check: (next) => allow(next.href, true) });
  });
};

async function mayRead(url: string, ctx: ExtensionContext, callId: string, isOpen: () => boolean, rules: Pick<PersonalRules, "refresh"> | undefined, onUnasked?: (id: string) => void): Promise<"yes" | "kept"> {
  if (!ctx.hasUI) {
    onUnasked?.(callId);
    throw new Error("Not read: this address stands nowhere in the chat, and nobody is here to allow it. Search for the page, or take the address from the user, a search or a page you have read.");
  }
  const { protocol, host, username } = new URL(url);
  const always = rules && !username ? alwaysFor([{ tool: "webfetch", pattern: `${protocol}//${host}/*` }]) : undefined;
  const answer = await ask(ctx, { title: "Shall I read this page? Its address stands nowhere in our chat, so it could carry something out.", detail: { text: visible(url), shell: false }, callId, choices: [{ id: "no", label: "Don't" }, { id: "yes", label: "Read it" }, ...(always ? [{ id: "always", label: always.label } as const] : [])], blocks: true, instead: "instead", given: async () => (isOpen() ? "kept" : undefined) });
  if (answer === "kept") return answer;
  if (answer === "always") return keepAll(rules!, always!, ctx) ? "kept" : "yes";
  if (answer !== "yes") throw new Error(answer === "instead" ? SAID_INSTEAD : SAID_NO);
  return answer;
}
