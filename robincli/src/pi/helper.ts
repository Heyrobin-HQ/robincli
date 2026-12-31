/** One kind of helper: it reads, on the light model, the agent file's model (within the plan), or the chat's own where that keeps nothing, and reports back. It has no way to start another. */
import { Agent, type AgentTool } from "@earendil-works/pi-agent-core";
import { isRetryableAssistantError } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { AccountLink } from "../account/link.ts";
import { HELPER_EFFORT, type Helpers } from "../models/defaults.ts";
import { keepsNothing, type Profile } from "../models/profiles.ts";
import type { AgentFile } from "../tools/claude.ts";
import { projectRoot } from "../tools/commands.ts";
import { isLocal } from "../tools/hosts.ts";
import { computerOf, farOf } from "../tools/paths.ts";
import { filesOf, respell, written } from "../tools/places.ts";
import { secluded } from "../tools/private.ts";
import { writtenCall } from "../tools/repair.ts";
import type { PersonalRules } from "../tools/rules.ts";
import type { Secrets } from "../tools/secrets.ts";
import { trusted } from "../tools/trust.ts";
import { explain } from "../words.ts";
import { accountModel, LOOK } from "./claude.ts";
import { lister, reader as readerOfFiles } from "./files.ts";
import { describeHelperStep, type HelperJob, type HelperStep, type JobsRegistry } from "./jobs.ts";
import { REFUSED } from "./limits.ts";
import { type Models, PROVIDER, toPiLevel } from "./models.ts";
import { uncounted } from "./renewal.ts";
import { finder, grepper } from "./search.ts";

const MAX_REPORT = 12_000;
const TASK = `You read code for another agent and report back. You cannot change anything.
Search first, then open only the parts that matter. Answer the question directly in at most 300 words.
Give file paths with line numbers for every claim. Say so when you did not find something.`;

/** Message handed back to the model when the user stops one helper alone via /jobs. */
export const HELPER_STOPPED = "The person stopped this helper. It did not finish.";

export type HelperDetails = {
  helper: {
    id: string;
    agent?: string;
    doing?: string;
    steps: HelperStep[];
    stoppedByUser?: boolean;
  };
};

export type HelperOptions = {
  limits: Helpers;
  model: string;
  link: AccountLink;
  agents: () => readonly AgentFile[];
  rules: PersonalRules;
  keys: Secrets;
  models?: Pick<Models, "profiles">;
  jobs?: JobsRegistry;
};

/** Picks the helper's model: the agent file's `model` when allowed by the plan, credit and privacy rules; else the helper default. */
export function resolveHelperModel(own: AgentFile | undefined, defaultId: string, link: Pick<AccountLink, "payer" | "known">, profiles: readonly Profile[] | undefined,
  ctx: Pick<ExtensionContext, "model" | "modelRegistry"> & Partial<Pick<ExtensionContext, "sessionManager">>, hint?: (why: string) => void) {
  const fallback = keepsNothing(ctx.model?.id) ? ctx.model : ctx.modelRegistry.find(PROVIDER, defaultId);
  const wanted = own?.model?.trim();
  if (!wanted || !profiles) return fallback;
  const pick = accountModel(wanted, { profiles, find: (id) => profiles.find((profile) => profile.id === id) }, link, ctx, fallback?.id);
  if ("id" in pick) return ctx.modelRegistry.find(PROVIDER, pick.id) ?? fallback;
  hint?.(pick.why);
  return fallback;
}

/** Lets at most `size` helpers run at once, while allowing a waiting helper to leave immediately when stopped. */
function cancellableGate(size: number) {
  let used = 0;
  const line: (() => void)[] = [];
  const release = () => {
    const next = line.shift();
    if (next) next();
    else used--;
  };
  return async <T>(signal: AbortSignal, run: () => Promise<T>): Promise<T | undefined> => {
    if (signal.aborted) return undefined;
    if (used >= size) {
      const entered = await new Promise<boolean>((resolve) => {
        const go = () => {
          signal.removeEventListener("abort", cancel);
          resolve(true);
        };
        const cancel = () => {
          const at = line.indexOf(go);
          if (at >= 0) line.splice(at, 1);
          resolve(false);
        };
        line.push(go);
        signal.addEventListener("abort", cancel, { once: true });
      });
      if (!entered) return undefined;
    } else {
      used++;
    }
    try {
      return await run();
    } finally {
      release();
    }
  };
}

/** What one helper may use in its whole run. It is looked at before every call and every request, not after. */
class Budget {
  private calls = 0;
  private requests = 0;
  private tokens = 0;
  private last = 0;
  private readonly limits: Helpers;

  constructor(limits: Helpers) {
    this.limits = limits;
  }
  /** Why a call may not run any more, or undefined. Room for the report is kept back. */
  call(): string | undefined {
    if (this.tokens + 2 * this.last > this.limits.tokens) return "Not run: your budget is used up. Report now what you have, without another call.";
    if (this.calls >= this.limits.calls) return `Not run: you have used your ${this.limits.calls} calls. Report now what you have, without another call.`;
    this.calls++;
    return undefined;
  }
  /** Before a request goes out. The next one is at least as large as the one before it. */
  request(messages: readonly unknown[]): void {
    const letters = JSON.stringify(messages, (key, value: unknown) => (key === "data" ? "" : value)).length;
    this.last = Math.max(this.last, Math.ceil(letters / 4));
    if (++this.requests > this.limits.calls + 1 || this.tokens + this.last > this.limits.tokens) throw new Error("Its budget was used up before it could report. Do the rest yourself.");
  }
  answer(tokens: number): void {
    this.tokens += tokens;
    this.last = Math.max(this.last, tokens);
  }
}

export const helper = ({ limits, model: modelId, link, agents, rules, keys, models, jobs }: HelperOptions) => (pi: ExtensionAPI) => {
  const slot = cancellableGate(limits.atOnce);
  let started = 0;
  let seq = 0;
  const activeStops = new Set<() => void>();
  pi.on("before_agent_start", () => {
    started = 0;
  });
  pi.on("session_shutdown", () => {
    for (const stop of [...activeStops]) stop();
    activeStops.clear();
  });
  pi.registerTool({
    name: "helper",
    label: "Helper",
    description:
      "Ask a read-only helper to look through many files and report back. It starts fresh, so put everything it needs in the task. " +
      "Use it for wide questions across the code. For one or two files, read them yourself.",
    promptSnippet: "Send a read-only helper to search across many files",
    parameters: {
      type: "object",
      properties: {
        task: { type: "string", description: "The question, with names, paths and what to report" },
        agent: { type: "string", description: "Optional: name of one of the user's own agents" },
      },
      required: ["task"],
    } as never,
    exposure: "model-only",
    defaultActive: false,
    async execute(_id, params, signal, update, ctx) {
      const { task, agent: wanted } = params as { task: string; agent?: string };
      const own = wanted ? agents().find((agent) => agent.name === wanted) : undefined;
      if (wanted && !own) throw new Error(`There is no agent called ${wanted}. Known: ${agents().map((agent) => agent.name).join(", ") || "none"}.`);
      const first = resolveHelperModel(own, modelId, link, models?.profiles, ctx, (why) => {
        if (ctx.hasUI) ctx.ui.notify(why, "warning");
      });
      if (!first) throw new Error("The helper's model is not available.");
      let model = first;
      /** Before each request, because the person can change to a model that keeps nothing while it reads. It never goes back. */
      const follow = () => {
        if (ctx.model && keepsNothing(ctx.model.id) && !keepsNothing(model.id)) model = ctx.model;
        return model;
      };
      if (++started > limits.perMessage) throw new Error(`This message already used ${limits.perMessage} helpers. Do the rest yourself.`);

      const helperId = `helper-${++seq}`;
      const shortTask = keys.hide(task).replace(/\s+/g, " ").trim();
      const ownAbort = new AbortController();
      let stoppedByUser = false;
      let abortReader: (() => void) | undefined;

      const job: HelperJob = {
        kind: "helper",
        id: helperId,
        ...(own?.name ? { agent: own.name } : {}),
        task: shortTask,
        label: own?.name ? `${own.name}: ${shortTask}` : shortTask,
        barName: own?.name ?? "helper",
        started: Date.now(),
        status: "running",
        steps: [],
        stop: () => {
          if (job.status !== "running") return;
          stoppedByUser = true;
          job.stoppedByUser = true;
          job.status = "stopped";
          job.ended = Date.now();
          job.doing = undefined;
          for (const step of job.steps) step.running = false;
          jobs?.notify();
          ownAbort.abort();
          abortReader?.();
        },
      };
      jobs?.add(job);
      const shutdownStop = () => {
        ownAbort.abort();
        abortReader?.();
      };
      activeStops.add(shutdownStop);

      const snapshot = (): HelperDetails => ({
        helper: {
          id: job.id,
          ...(own?.name ? { agent: own.name } : {}),
          ...(job.doing ? { doing: job.doing } : {}),
          steps: job.steps.map((step) => ({ ...step })),
          ...(stoppedByUser ? { stoppedByUser: true } : {}),
        },
      });
      const stoppedResult = () => ({ content: [{ type: "text" as const, text: HELPER_STOPPED }], details: snapshot() });

      const forwardTurnAbort = () => ownAbort.abort();
      signal?.addEventListener("abort", forwardTurnAbort, { once: true });
      if (signal?.aborted) ownAbort.abort();

      try {
        const result = await slot(ownAbort.signal, async () => {
          if (stoppedByUser) return stoppedResult();
          // In the words that the chat stops with, so it stands as stopped and not as a fault.
          const stopped = () => {
            if (signal?.aborted && !stoppedByUser) throw new Error("Operation aborted");
          };
          stopped();
          // The chat's own tools for looking: ls follows no link to another computer, grep and find leave .git out.
          const tools = [readerOfFiles, grepper, finder, lister].map((make) => {
            const tool = make(ctx.cwd);
            return { ...tool, execute: (id: string, params: never, abort?: AbortSignal, update?: never) => tool.execute(id, params, abort, update, ctx) } as unknown as AgentTool;
          });
          const budget = new Budget(limits);
          let sent: unknown;
          const reader = new Agent({
            initialState: { systemPrompt: `${own ? `${keys.hide(own.body)}\n\n` : ""}${TASK}\n${trusted(ctx.cwd) ? "" : `${LOOK}\n`}Working folder: ${ctx.cwd.replaceAll("\\", "/")}`, model, tools, thinkingLevel: toPiLevel(HELPER_EFFORT) },
            streamFn: (_model, context, options) => {
              budget.request(context.messages);
              return ctx.modelRegistry.streamSimple(follow(), context as never, { ...options, maxRetries: 8, onPayload: (payload: unknown) => void (sent = payload) } as never);
            },
            sessionId: `${ctx.sessionManager.getSessionId()}-helper`,
            beforeToolCall: async ({ toolCall, args }) => {
              const used = budget.call();
              if (used) return { block: true, reason: used };
              respell(toolCall.name, args as Record<string, unknown>, ctx.cwd);
              const rule = rules.check(toolCall.name, args as Record<string, unknown>, ctx.cwd);
              if (rule) return { block: true, reason: `Not run: ${rule.rule} covers this.` };
              const closed = secluded(toolCall.name, args as Record<string, unknown>, undefined, ctx.cwd, projectRoot(ctx.cwd));
              if (closed) return { block: true, reason: `Not run: ${"reason" in closed ? closed.reason : `${closed.path} is private, and nobody is asked for a helper.`}` };
              const shown = keys.showFor(toolCall.name, args as Record<string, unknown>) as Record<string, unknown>;
              // With the keys in: none may leave as a part of a name. Windows signs in wherever it looks.
              const gone = filesOf(toolCall.name, shown, ctx.cwd).some((path) => {
                const far = farOf(path);
                return far !== undefined && !isLocal(computerOf(far) ?? "");
              });
              if (gone) return { block: true, reason: "Not run: this is on another computer, and nobody is asked for a helper." };
              Object.assign(args as object, shown);
              return undefined;
            },
            afterToolCall: async ({ result, toolCall, args }) => {
              const open = (text: string) => (toolCall.name === "grep" ? rules.withoutClosed(text, written(String((args as { path?: unknown }).path ?? "."), ctx.cwd), ctx.cwd) : text);
              return { content: result.content.map((part) => (part.type === "text" ? { ...part, text: keys.hide(open(part.text)) } : part)) };
            },
          });
          abortReader = () => reader.abort();
          const activeSteps = new Map<string, HelperStep>();
          const emitProgress = () => {
            update?.({ content: [{ type: "text", text: job.doing ?? "" }], details: snapshot() });
          };
          reader.subscribe((event) => {
            if (event.type === "tool_execution_start") {
              const info = describeHelperStep(event.toolName, (event.args ?? {}) as Record<string, unknown>, ctx.cwd, (text) => keys.told(keys.hide(text), ""));
              const entry: HelperStep = { ...info, running: true };
              activeSteps.set(event.toolCallId, entry);
              job.steps.push(entry);
              job.doing = entry.doing;
              jobs?.notify();
              emitProgress();
            } else if (event.type === "tool_execution_end") {
              const entry = activeSteps.get(event.toolCallId);
              if (entry) {
                entry.running = false;
                entry.failed = Boolean(event.isError);
                activeSteps.delete(event.toolCallId);
              }
              // Keep the latest step visible while the helper thinks between fast read/grep calls.
              job.doing = job.steps.findLast((step) => step.running)?.doing ?? job.steps.at(-1)?.doing;
              jobs?.notify();
              emitProgress();
            }
            if (event.type !== "message_end" || event.message.role !== "assistant") return;
            const { provider, model: used, usage } = event.message;
            const note = own?.name ?? "helper";
            pi.appendUsage({ kind: "subagent", provider, model: used, usage, note });
            const missing = uncounted(link, model, sent, event.message);
            // The budget can end it before the next request is sent.
            sent = undefined;
            if (missing) pi.appendUsage({ kind: "stopped", provider, model: used, usage: missing, note });
            budget.answer(usage.totalTokens);
          });
          const stop = () => reader.abort();
          ownAbort.signal.addEventListener("abort", stop, { once: true });
          const answered = () => {
            const last = reader.state.messages.findLast((message) => message.role === "assistant");
            if (last?.role !== "assistant") throw new Error("The helper came back without an answer.");
            return { last, text: last.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n").trim() };
          };
          /** Runs `ask`. An answer that the line broke off is taken away and asked for again, twice at most. */
          const whole = async (ask: () => Promise<void>) => {
            await ask();
            if (stoppedByUser) return undefined;
            for (let again = 0; again < 2; again++) {
              const { last, text } = answered();
              const raw = last.errorMessage ?? "";
              const broke = last.stopReason === "error" && (isRetryableAssistantError(last) || (!REFUSED.test(raw) && text !== "" && isRetryableAssistantError({ ...last, errorMessage: `The stream was interrupted: ${raw}` })));
              if (!broke || ownAbort.signal.aborted) break;
              reader.state.messages = reader.state.messages.slice(0, -1);
              await reader.continue();
              if (stoppedByUser) return undefined;
            }
            if (stoppedByUser) return undefined;
            // Esc ends the run without an error, and what it had said by then is no report.
            stopped();
            return answered();
          };
          try {
            let outcome = await whole(() => reader.prompt(task));
            if (stoppedByUser || !outcome) return stoppedResult();
            if (writtenCall(outcome.text) !== undefined) {
              outcome = await whole(() => reader.prompt("You wrote that call as text, so nothing ran. Make it as a real call, then report."));
              if (stoppedByUser || !outcome) return stoppedResult();
              if (writtenCall(outcome.text) !== undefined) throw new Error("The helper wrote its next step down instead of doing it. Do the rest yourself.");
            }
            const { last, text: report } = outcome;
            if (last.stopReason === "error") {
              // What it says about picking another model is for the chat's own. The helper's can't be picked.
              const why = explain(link, last.errorMessage ?? "").split(/(?<=\.) /).filter((sentence) => !sentence.includes("/model"));
              throw new Error(["The helper stopped.", ...why].join(" "));
            }
            if (!report) throw new Error("The helper came back without an answer.");
            const isCut = last.stopReason === "length" || report.length > MAX_REPORT;
            const text = `${report.slice(0, MAX_REPORT)}${isCut ? "\n[The report was cut off here.]" : ""}`;
            job.status = "done";
            job.ended = Date.now();
            job.doing = undefined;
            job.answer = keys.hide(text);
            for (const step of job.steps) step.running = false;
            jobs?.notify();
            return { content: [{ type: "text" as const, text }], details: snapshot() };
          } catch (error) {
            if (stoppedByUser) return stoppedResult();
            job.ended = Date.now();
            job.doing = undefined;
            for (const step of job.steps) step.running = false;
            if (signal?.aborted) {
              job.status = "stopped";
            } else {
              job.status = "failed";
              job.answer = keys.hide(error instanceof Error ? error.message : String(error));
            }
            jobs?.notify();
            throw error;
          } finally {
            ownAbort.signal.removeEventListener("abort", stop);
          }
        });
        if (result === undefined) {
          if (stoppedByUser) return stoppedResult();
          job.status = "stopped";
          job.ended = Date.now();
          job.doing = undefined;
          jobs?.notify();
          throw new Error("Operation aborted");
        }
        return result;
      } finally {
        activeStops.delete(shutdownStop);
        // A finished row no longer needs its reader or the tool context it captured.
        abortReader = undefined;
        job.stop = () => {};
        signal?.removeEventListener("abort", forwardTurnAbort);
      }
    },
  });
};
