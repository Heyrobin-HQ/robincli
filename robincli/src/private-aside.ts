/** Private conversations use the shared CLI's two terminal sizes, outside Pi. Hold the reply only in the input view. */
import type { AgentMessage, TurnOutcome } from "../../cli/src/agent-turn.ts";
import { clean, type Io } from "../../cli/src/io.ts";
import { Renderer } from "../../cli/src/render.ts";
import { wrap } from "../../cli/src/tui/ansi.ts";
import type { Tui } from "../../cli/src/tui/app.ts";
import { Stage } from "../../cli/src/tui/stage.ts";
import { osc52 } from "../../cli/src/tui/clipboard.ts";

type Run = (question: string, sink: Renderer, signal: AbortSignal) => Promise<TurnOutcome>;
type Aside = { stop: AbortController; question: string; text: string; note: string; top: number; end: number };

/** The Private API accepts user and assistant only. Keep an unanswered message and the question in one turn. */
export function privateQuestion(history: AgentMessage[], question: string): AgentMessage[] {
  const last = history.at(-1);
  if (last?.role !== "user") return [...history, { role: "user", content: question }];
  const content = `This message is still being answered. Use it only for context:\n\n${last.content}\n\nAnswer only this side question:\n\n${question}`;
  return [...history.slice(0, -1), { role: "user", content }];
}

export function privateAside(io: Io, ui: Tui | null, run: Run) {
  let active: Aside | undefined;
  const copy = async (text: string) => {
    const sequence = osc52(text);
    if (sequence) io.stdout.write(sequence);
    if (io.env.ROBINCODE_CLIPBOARD !== "osc52" && io.copy) await io.copy(text);
    else if (!sequence) throw new Error("The answer is too long for this terminal.");
  };
  const close = () => {
    active?.stop.abort();
    active = undefined;
    ui?.draw();
  };
  const ask = async (line: string, stop = new AbortController()) => {
    const question = line.trim().slice(4).trim();
    if (!question || active) return;
    const state: Aside = { question, text: "", stop, note: "", top: Infinity, end: 0 };
    active = state;
    const sink = new Renderer(io, "text");
    if (ui) {
      sink.event = (event) => {
        if (event.type !== "text_delta" || typeof event.text !== "string" || state !== active) return;
        state.text += clean(event.text);
        ui.draw();
      };
      sink.line = () => {};
      ui.draw();
    }
    try {
      const outcome = await run(question, sink, stop.signal);
      if (outcome.error) throw new Error("I couldn't get a Private answer.");
      if (ui && !state.text) state.text = clean(outcome.text) || "I didn't get an answer.";
    } catch {
      if (stop.signal.aborted) return;
      state.text = "I couldn't get a Private answer.";
      if (!ui) sink.line(state.text);
    } finally {
      if (!ui) {
        sink.endLine();
        close();
      }
      else if (state === active) ui.draw();
    }
  };

  if (ui) {
    const rows = (state: Aside, width: number) => {
      const p = ui.paint;
      const title = wrap(p.bold(clean(state.question)), width);
      const answer = wrap(state.text || "…", width);
      const all = [...title, "", ...answer];
      const room = Math.max(3, ui.screen.rows() - 12);
      state.end = Math.max(0, all.length - room);
      const at = Math.min(state.end, state.top);
      const foot = state.note || (state.text ? `c${p.dim(" copy   ")}` : "") + `esc${p.dim(" close")}`;
      return [...all.slice(at, at + room), "", foot];
    };
    if (ui instanceof Stage) {
      const panel = ui["panelRows"].bind(ui);
      ui["panelRows"] = (width) => active ? { rows: rows(active, width), indent: 5, caret: null } : panel(width);
    } else {
      let partial = ui["partial"];
      Object.defineProperty(ui, "partial", {
        get: () => active ? rows(active, ui.columns() - 5).map((row) => "  " + row) : partial,
        set: (next: string[]) => { partial = next; },
      });
    }
    const view = ui as Tui;
    const handle = view["key"].bind(view);
    view["key"] = (text, key) => {
      const state = active;
      if (state) {
        if (key.name === "escape" || (key.ctrl && key.name === "c")) return close();
        // A busy terminal can deliver Esc and the first typed letter in the same read.
        const next = /^\x1b([^\x00-\x1f\x7f])$/u.exec(key.sequence ?? "")?.[1];
        if (next) {
          close();
          return handle(next, { name: next.toLowerCase(), sequence: next });
        }
        if (text === "c" && state.text) {
          void copy(state.text).then(() => { state.note = "Copied."; }, () => { state.note = "I couldn't copy that."; }).finally(() => ui.draw());
        }
        if (key.name === "up" || key.name === "down") {
          const top = Math.max(0, Math.min(state.top, state.end) + (key.name === "up" ? -1 : 1));
          state.top = top >= state.end ? Infinity : top;
          ui.draw();
        }
        return;
      }
      const editor = ui["editor"];
      if (ui["mode"].kind === "input" && !ui["pasting"] && !ui["pager"] && key.name === "return" && !key.meta && /^\/btw(?:\s|$)/.test(editor.text.trim())) {
        const line = editor.text.trim();
        editor.set(line.length === 4 ? "/btw " : "");
        void ask(line);
        ui.draw();
        return;
      }
      handle(text, key);
    };
  }
  return { ask, close };
}
