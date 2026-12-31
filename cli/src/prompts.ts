/**
 * Questions to the person at the terminal: the agent's own questions, and approvals for what the server asks about.
 * With nobody to ask, a question is skipped and an approval is declined, and both are recorded for the result.
 */
import { createInterface, type Interface } from "node:readline";
import type { ApprovalCall, AskAnswer, AskEvent, TurnHooks } from "./agent-turn.ts";
import { argumentRows, connectorCall } from "./calls.ts";
import { clean, type Io } from "./io.ts";
import type { Renderer } from "./render.ts";
import type { RunResult } from "./output.ts";

/** One answer to a choice: the key a plain prompt takes ([y]), its label there, and a longer label for a menu. */
export interface Choice {
  key: string;
  label: string;
  long?: string;
  aliases?: string[];
}

export interface ChooseOptions {
  /** Before a plain prompt, such as two spaces. */
  indent?: string;
  /** The heading of the interactive menu, when it differs from the plain question. */
  title?: string;
  /** Lines under the heading of the interactive menu. */
  detail?: string[];
  /** What the call would do, as "label  value" rows shown in full colour above the detail (an order's symbol, side, amount). */
  facts?: string[];
  /** A line set apart in yellow under the detail, such as "this can move money". */
  warning?: string;
}

export interface Prompter {
  question(text: string): Promise<string | null>;
  /** One of the choices' keys, or null for no answer. */
  choose(question: string, choices: Choice[], options?: ChooseOptions): Promise<string | null>;
  close(): void;
  /** True for the interactive screen, which draws menus; false for a plain line prompt. */
  rich?: boolean;
}

/** A plain prompt for a choice, "  Apply? [y] yes  [n] no > ", that takes a key or one of its aliases. */
export async function plainChoose(question: (text: string) => Promise<string | null>, text: string, choices: Choice[], options: ChooseOptions = {}): Promise<string | null> {
  const listed = choices.map((choice) => `[${choice.key}] ${choice.label}`).join("  ");
  const answer = ((await question(`${options.indent ?? ""}${text ? `${text} ` : ""}${listed} > `)) ?? "").trim().toLowerCase();
  return choices.find((choice) => choice.key === answer || choice.aliases?.includes(answer))?.key ?? null;
}

/** A prompter on the terminal; prompts go to stderr so stdout stays the answer. */
export function terminalPrompter(io: Io, rl?: Interface): Prompter {
  const own = !rl;
  const reader = rl ?? createInterface({ input: io.stdin, output: io.stderr as NodeJS.WritableStream, terminal: Boolean(io.stdin.isTTY && io.stderr.isTTY) });
  let closed = false;
  reader.once("close", () => (closed = true));
  const question = (text: string) => new Promise<string | null>((resolve) => {
    if (closed) return resolve(null);
    const onClose = () => resolve(null);
    reader.once("close", onClose);
    reader.question(text, (answer) => {
      reader.off("close", onClose);
      resolve(answer);
    });
  });
  return {
    question,
    choose: (text, choices, options) => plainChoose(question, text, choices, options),
    close: () => {
      if (own) reader.close();
    },
  };
}

export function canAsk(io: Io): boolean {
  return Boolean(io.stdin.isTTY && io.stderr.isTTY);
}

export function turnHooks(renderer: Renderer, prompter: Prompter | null, refused: RunResult["refused"]): TurnHooks {
  return {
    onEvent: (event) => renderer.event(event),
    ask: async (ask: AskEvent): Promise<AskAnswer> => {
      if (!prompter) {
        refused.push({ kind: "question", name: ask.question.slice(0, 200) });
        renderer.line(`  HeyRobin asked: ${clean(ask.question)} (skipped: nobody to answer)`, "yellow");
        return { skipped: true };
      }
      renderer.endLine();
      if (prompter.rich && ask.options.length) {
        const choices = ask.options.map((option, index) => ({ key: String(index + 1), label: clean(option) }));
        if (ask.allowFreeText) choices.push({ key: "t", label: "Type my own answer" });
        choices.push({ key: "s", label: "Skip" });
        const picked = await prompter.choose(clean(ask.question), choices, { title: clean(ask.question) });
        if (picked === "t") {
          const text = ((await prompter.question("Your answer")) ?? "").trim();
          return text ? { text: text.slice(0, 2_000) } : { skipped: true };
        }
        const index = Number(picked);
        return Number.isInteger(index) && index >= 1 && index <= ask.options.length ? { choice: ask.options[index - 1]! } : { skipped: true };
      }
      renderer.line(`  ${clean(ask.question)}`, "cyan");
      ask.options.forEach((option, index) => renderer.line(`    ${index + 1}. ${clean(option)}`));
      const hint = ask.options.length ? (ask.allowFreeText ? "a number, your own answer, or Enter to skip" : "a number, or Enter to skip") : "your answer, or Enter to skip";
      const answer = (await prompter.question(`  (${hint}) > `))?.trim() ?? "";
      if (!answer) return { skipped: true };
      const picked = Number(answer);
      if (Number.isInteger(picked) && picked >= 1 && picked <= ask.options.length) return { choice: ask.options[picked - 1]! };
      return ask.allowFreeText || !ask.options.length ? { text: answer.slice(0, 2_000) } : { skipped: true };
    },
    approve: async (calls: ApprovalCall[]) => {
      const decided: Record<string, boolean> = {};
      for (const call of calls) {
        const app = connectorCall(call.name);
        const what = call.summary ?? (app ? `${app.app} · ${app.tool}` : call.connector ? `${call.connector} · ${call.name}` : call.name);
        // A connector call shows what it would do (the order's symbol, side and amount), whatever else the server says.
        const rows = app && !call.summary ? argumentRows(call.arguments) : [];
        const money = Boolean(app) && call.trust === false;
        const warning = money ? "This can move money or change an order. It asks every time and never runs when nobody is here." : "";
        if (!prompter) {
          refused.push({ kind: "approval", name: call.name, summary: what });
          renderer.line(`  Declined ${clean(what)}: it needs your approval and nobody could give it.`, "yellow");
          decided[call.id] = false;
          continue;
        }
        renderer.endLine();
        const width = Math.max(0, ...rows.map((row) => row.label.length));
        const facts = rows.map((row) => `${row.label.padEnd(width)}  ${row.value}`);
        const details = [
          ...(call.details ?? []).map((detail) => `${clean(detail.label)}: ${clean(detail.value)}`),
          ...(!rows.length && !call.details?.length && call.arguments ? [clean(call.arguments.slice(0, 300))] : []),
          ...(call.note ? [clean(call.note)] : []),
        ];
        if (!prompter.rich) {
          renderer.line(`  HeyRobin wants to: ${clean(what)}`, "cyan");
          for (const row of rows) renderer.line(`    ${row.label.padEnd(width)}  ${row.value}`);
          for (const detail of call.details ?? []) renderer.line(`    ${clean(detail.label)}: ${clean(detail.value)}`, "dim");
          if (!rows.length && !call.details?.length && call.arguments) renderer.line(`    ${clean(call.arguments.slice(0, 300))}`, "dim");
          if (call.note) renderer.line(`    ${clean(call.note)}`, "yellow");
          if (warning) renderer.line(`    ${warning}`, "yellow");
        }
        const answer = await prompter.choose("Allow?", [{ key: "y", label: "yes", long: "Yes, allow it", aliases: ["yes"] }, { key: "n", label: "no", long: "No", aliases: ["no"] }], { indent: "  ", title: `Allow HeyRobin to ${clean(what)}?`, detail: details, facts, ...(warning ? { warning } : {}) });
        if (prompter.rich) renderer.line(`  ${answer === "y" ? "✓ Allowed" : "✗ Not allowed"}: ${clean(what)}`, answer === "y" ? "dim" : "yellow");
        decided[call.id] = answer === "y";
      }
      return decided;
    },
  };
}
