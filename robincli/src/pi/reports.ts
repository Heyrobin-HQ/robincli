/**
 * What the person reads when a command in the background ends or wants attention. pi-background names its jobs bg1, bg2
 * and draws a job that was stopped as a failure. Here the command is named, in the words of the steps. The model keeps
 * the job's number.
 */
import { truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { cleanCommand } from "./jobs.ts";

type Report = { headline: string; last: string; error: boolean; command?: string; name?: string; earlier?: Report[] };
type Message = { customType: string; content: unknown; details?: unknown };
type Theme = { fg(ink: "dim" | "error", text: string): string };

/** The command behind each job's number. */
export const jobCommands = new Map<string, string>();
const commandOf = (id: string, told?: Report) => cleanCommand(told?.command ?? jobCommands.get(id) ?? told?.name ?? id).replace(/\s+/g, " ").trim() || id;

/** A job stopped from outside did not fail, though pi-background reports it as killed. Each report also learns its command. */
export function honest<T extends Message>(message: T, byModel: ReadonlySet<string>): T {
  if (message.customType !== "background-job" || typeof message.content !== "string") return message;
  const named = (report: Report): Report => {
    const id = /^(bg\d+) /.exec(report.headline)?.[1];
    return id ? { ...report, command: commandOf(id, report) } : report;
  };
  const raw = message.details as Report;
  const details: Report = { ...named(raw), ...(raw.earlier ? { earlier: raw.earlier.map(named) } : {}) };
  const id = /^(\S+) killed · /.exec(details.headline)?.[1];
  if (!id) return { ...message, details };
  const lines = message.content.split("\n").filter((line) => !/^\[bg\] (aborted|killed)$/.test(line));
  lines[0] = lines[0]!.replace(/\bkilled\b/, "stopped");
  lines.splice(1, 0, byModel.has(id) ? "You stopped it. It did not finish." : "The person stopped it. It did not finish.");
  const printed = lines.slice(lines.indexOf("Last lines:") + 1).findLast((line) => line.trim()) ?? "";
  return { ...message, content: lines.join("\n"), details: { ...details, headline: details.headline.replace(" killed · ", " stopped · "), last: printed, error: false } };
}

const spaced = (time: string) => time.replace(/(\d)([hms])\b/g, "$1 $2");

/** One report as one line, and a command that failed with its last line below. */
function rows(report: Report, theme: Theme, width: number): string[] {
  const quiet = (text: string) => theme.fg("dim", text);
  const line = (...parts: (string | false | undefined)[]) => truncateToWidth(parts.filter(Boolean).join(quiet(" · ")), width);
  const { headline, last } = report;
  const still = /^((?:bg\d+, )*bg\d+) still running$/.exec(headline)?.[1];
  if (still) return [line(quiet(`Still running ${still.split(", ").map((id) => commandOf(id)).join(", ")}`))];
  const found = /^(bg\d+) (.*?)(?: · (.*))?$/.exec(headline);
  if (!found) return [line(quiet(headline), last && quiet(last))];
  const [, id = "", state = "", time = ""] = found;
  const command = commandOf(id, report);
  if (state === "stopped") return [line(quiet(`Stopped ${command}`), quiet(spaced(time)), last && quiet(last))];
  if (state === "exited 0") return [line(quiet(`Ran ${command}`), quiet(spaced(time)), last && quiet(last))];
  if (/^(exited|failed)/.test(state)) return [line(`${quiet(`Ran ${command}`)}  ${theme.fg("error", "failed")}`, quiet(spaced(time))), ...(last ? [line(quiet(last))] : [])];
  if (state === "matched") return [line(quiet(`Still running ${command}`), last && quiet(last))];
  return [line(quiet(`Still running ${command}`), quiet(state.replace(/^silent for (.*)$/, (_, time: string) => `nothing printed for ${spaced(time)}`)))];
}

/** Takes the place of pi-background's own drawing. Open, it shows the last lines the command printed. */
export function drawReport(message: Message, { expanded }: { expanded: boolean }, theme: Theme) {
  const report = (message.details ?? {}) as Report;
  const content = String(message.content).split("\n");
  const from = content.indexOf("Last lines:") + 1 || (report.headline?.endsWith(" matched") ? 1 : content.length);
  const all = [...(report.earlier ?? []), report];
  const fine = all.filter(({ headline }) => / exited 0 · /.test(headline));
  return {
    invalidate() {},
    render(width: number): string[] {
      if (!report.headline) return [];
      // Closed, commands that went well share a line.
      const shared = !expanded && fine.length > 1;
      const drawn = shared ? [truncateToWidth(theme.fg("dim", `Ran ${fine.length} commands · ${fine.map((each) => commandOf(each.headline.split(" ")[0]!, each)).join(", ")}`), width)] : [];
      for (const each of all) if (!shared || !fine.includes(each)) drawn.push(...rows(each, theme, width));
      const printed = expanded ? content.slice(from).filter((line) => line.trim()) : [];
      return [...drawn, ...printed.flatMap((line) => wrapTextWithAnsi(theme.fg("dim", line), width))];
    },
  };
}
