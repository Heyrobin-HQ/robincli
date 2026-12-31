/**
 * From oppi 0.2.0 by Hugging Face, under the Apache License 2.0 (licences/oppi.txt), taken on 2026-12-22 from the Space
 * harness-hub/harness-leaderboard at d1d38b5f, hlb/data/oppi-v2.ts. oppi is Pi with tools rebuilt from what failed in
 * thousands of public runs. These are its functions for arguments, for an edit that does not fit, and for progress bars.
 * Changed: an edit whose new text is already in the file says so, as in 4 of 50 real failures.
 *
 * Not taken, with the numbers of 400 to 9,255 public runs: its tool descriptions (models wrote calls down instead of making
 * them in 123 runs, against 6 with Pi's), the new lines after an edit (about 130 tokens each, and models looked at the file
 * again just as often, 21.3 against 21.8 percent), its shorter cut of output (no gain, and half of the cuts were followed by
 * another look), and its shell, which needs process groups that Windows lacks and shows nothing while a command runs.
 */
// @ts-nocheck: taken as it is, and written under looser rules than ours.
import { readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

export function alias(args: unknown, map: Record<string, string>): unknown {
	if (!args || typeof args !== "object" || Array.isArray(args)) return args;
	const out: Record<string, unknown> = { ...(args as Record<string, unknown>) };
	for (const [from, to] of Object.entries(map)) {
		if (from in out && !(to in out)) out[to] = out[from];
		if (from in out) delete out[from];
	}
	return out;
}

/**
 * After aliasing: a missing required argument fails here with a message that lists every parameter,
 * instead of reaching the tool (or Pi's validator, which names only the missing one).
 */
export function requireArgs(tool: string, args: unknown, params: Record<string, string>, required: string[]): unknown {
	if (!args || typeof args !== "object" || Array.isArray(args)) return args;
	const given = args as Record<string, unknown>;
	// Changed: Pi says more about arguments it could not read, and those arrive here empty.
	if (Object.keys(given).length === 0) return args;
	const missing = required.filter((name) => given[name] === undefined);
	if (missing.length === 0) return args;
	const unknown = Object.keys(given).filter((k) => !(k in params));
	const expected = Object.entries(params)
		.map(([name, type]) => `${name} (${type}${required.includes(name) ? ", required" : ", optional"})`)
		.join(", ");
	throw new Error(
		`${tool}: missing required argument ${missing.map((m) => `"${m}"`).join(", ")}.` +
			(unknown.length ? ` Unknown argument ${unknown.map((u) => `"${u}"`).join(", ")}.` : "") +
			` ${tool} takes: ${expected}.`,
	);
}

export const PATH_ALIASES = { file_path: "path", filePath: "path", filename: "path", file: "path", absolute_path: "path" };

/** Keep what a terminal would show: text after the last carriage return on each line (progress bars). */
export function collapseCarriageReturns(text: string): string {
	if (!text.includes("\r")) return text;
	return text
		.replace(/\r\n/g, "\n")
		.split("\n")
		.map((line) => {
			const parts = line.split("\r");
			for (let i = parts.length - 1; i >= 0; i--) if (parts[i] !== "") return parts[i];
			return "";
		})
		.join("\n");
}

const lineKey = (line: string) => line.trim().replace(/\s+/g, " ");

/**
 * Why an edit's oldText was not found, and where the file has something close: the best window of
 * lines by matching lines (whitespace ignored), shown with line numbers as the file has them.
 */
export function closestMatch(content: string, oldText: string, maxLines = 12): string | undefined {
	const fileLines = content.split("\n");
	const want = oldText.replace(/\n$/, "").split("\n");
	const keys = want.map(lineKey);
	const anchor = keys.findIndex((k) => k.length >= 3);
	if (anchor === -1) return undefined;
	let best = -1;
	let bestScore = 0;
	for (let i = 0; i < fileLines.length; i++) {
		if (lineKey(fileLines[i]) !== keys[anchor]) continue;
		const start = i - anchor;
		let score = 0;
		for (let j = 0; j < keys.length; j++) if (start + j >= 0 && start + j < fileLines.length && lineKey(fileLines[start + j]) === keys[j]) score++;
		if (score > bestScore) [best, bestScore] = [start, score];
	}
	if (best === -1) {
		// no line matches the anchor: look for the first line as a substring (a renamed or rewrapped line)
		const needle = keys[anchor].slice(0, 40);
		const at = fileLines.findIndex((line) => lineKey(line).includes(needle));
		if (at === -1) return undefined;
		best = Math.max(0, at - anchor);
	}
	const from = Math.max(0, best);
	const to = Math.min(fileLines.length, from + Math.min(Math.max(want.length, 3), maxLines));
	const width = String(to).length;
	const shown = fileLines.slice(from, to).map((line, k) => `${String(from + k + 1).padStart(width, " ")}| ${line.replace(/\t/g, "→\t")}`);
	const sameOnTrim = bestScore === keys.length && bestScore > 0;
	const why = sameOnTrim ? "The same lines are there with different indentation or spacing" : `Closest lines (${bestScore}/${keys.length} lines match ignoring whitespace)`;
	return `${why}, lines ${from + 1}-${to} (tabs shown as →):\n${shown.join("\n")}`;
}

const stripTrailing = (text: string) => text.replace(/[ \t]+$/gm, "");

/**
 * Pi's edit error, plus for every edit whose oldText is not in the file (Pi names only the first):
 * which one, and the closest lines. Pi applies all edits or none, so the error also says the file is
 * unchanged.
 */
export function editFailure(error: unknown, params: any, cwd: string): string {
	const message = error instanceof Error ? error.message : String(error);
	if (!/Could not find/.test(message) || typeof params?.path !== "string" || !Array.isArray(params?.edits)) return message;
	let content: string;
	try {
		const path = params.path.startsWith("~/") ? join(process.env.HOME || "", params.path.slice(2)) : params.path;
		content = readFileSync(isAbsolute(path) ? path : resolve(cwd, path), "utf8").replace(/\r\n/g, "\n");
	} catch {
		return message;
	}
	const plain = stripTrailing(content);
	const notes: string[] = [];
	params.edits.forEach((edit: any, i: number) => {
		const oldText = String(edit?.oldText ?? "").replace(/\r\n/g, "\n");
		if (oldText && (content.includes(oldText) || plain.includes(stripTrailing(oldText)))) return;
		if (edit?.newText?.trim().length >= 20 && content.includes(edit.newText)) return void notes.push(`edits[${i}] not found, but its newText is already in the file, so this change may be done.`);
		const hint = oldText ? closestMatch(content, oldText) : undefined;
		notes.push(`edits[${i}] not found.${hint ? ` ${hint}` : " No similar lines in the file; read it again."}`);
	});
	if (notes.length === 0) return message;
	return `${message} No edit was applied; the file is unchanged.\n${notes.join("\n")}`;
}
