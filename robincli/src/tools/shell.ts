/** What a shell command gets and gives back: an exit code a person would see, and output a model can use. */
import { stripVTControlCharacters } from "node:util";
import { POWERSHELL_FIRST } from "./quiet.ts";

/** Seconds a PowerShell command may take, unless the call sets its own. In Bash a long command goes on in the background. */
export const SHELL_LIMIT = 120;
/** No call waits longer, so the model looks at its work, and the person hears from it, every ten minutes at the latest. */
export const LONGEST = 600;
/** What the tool says about `timeout`. Pi's own words promise that there is no limit. */
export const LIMIT_RULE = `Seconds until the command is stopped. Default ${SHELL_LIMIT}, at most ${LONGEST}. Run longer work in the background with its output in a file, and look at that file.`;
export const LIMIT_HINT = `The limit is ${SHELL_LIMIT} seconds unless the call sets \`timeout\`, ${LONGEST} at most. Start servers and longer work in the background and send their output to a file.`;

/** How the model is told that a command was ended from outside, not that it failed. The screen reads these too. */
export const STOPPED = "The person stopped this command. It did not finish.";
export const atLimit = (seconds: string): string => `This command was stopped at its time limit of ${seconds} seconds. It did not finish.`;
export const ENDED = /(?:^|\n\n)(?:The person stopped this command|This command was stopped at its time limit of (\d+) seconds)\. It did not finish\.(?=\n|$)/;

export const limitOf = (asked: number | undefined): number => Math.min(asked ?? SHELL_LIMIT, LONGEST);

/**
 * PowerShell started with a command ends with 0 or 1 only. This passes on the real exit code when the last statement was
 * a program that failed. Windows PowerShell also calls a program failed when it only wrote to stderr, so 0 wins there.
 */
export const withExitCode = (command: string): string =>
  [
    POWERSHELL_FIRST,
    "$global:LASTEXITCODE = 0",
    command,
    ";",
    "$robinOk = $?",
    "if ($robinOk) { exit 0 }",
    "if ($LASTEXITCODE) { exit $LASTEXITCODE }",
    'if ("$($Error[0].FullyQualifiedErrorId)" -like "NativeCommandError*") { exit 0 }',
    "exit 1",
  ].join("\n");

/** Without colours and control characters, which a model pays for and some hosts refuse. */
export const plain = (raw: string): string => stripVTControlCharacters(raw.replace(/\x1b\[<[\d;]*[Mm]/g, "")).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "");

type Answer = "search" | "comparison" | undefined;
const answerOf = (part: string): Answer => (/^([ef]?grep|rg|findstr|git grep)\b/.test(part) ? "search" : /^(diff|cmp|test|git diff)\b|^\[/.test(part) ? "comparison" : undefined);

/** Exit code 1 is how a search says that nothing was found, and a comparison that things differ. Neither is a failure. */
export function isAnswer(command: string): Answer {
  // Every other one is what stands between two parts.
  const parts = command.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, "x").trim().split(/(\|\|?|&&|;|\n)/).map((part) => part.trim());
  const answer = answerOf(parts.at(-1)!);
  // Behind && the code can be that of what stands before it, and then the search never ran.
  for (let i = parts.length - 2; i > 0 && /^(\||&&)$/.test(parts[i]!); i -= 2) {
    const before = parts[i - 1]!;
    if (parts[i] === "&&" && !/^cd(\s[^<>]*)?$/.test(before) && !(answer === "comparison" && answerOf(before) === answer)) return undefined;
  }
  return answer;
}
