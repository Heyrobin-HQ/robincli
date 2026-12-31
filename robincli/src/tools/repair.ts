/** Reads tool calls that a model got almost right. Never invents a value: arguments that were cut off stay an error. */
export type Args = Record<string, unknown>;

/** Stands for the shell this computer has. A model that asks for Bash by name does not mean PowerShell. */
const SHELL = "the shell";
/** The names other coding agents use, to ours. */
const NAMES: Record<string, string> = {
  read_file: "read", view: "read", cat: "read",
  write_file: "write", create_file: "write",
  replace: "edit", search_replace: "edit", str_replace: "edit", str_replace_editor: "edit", multiedit: "edit",
  shell: SHELL, run_shell_command: SHELL, run_terminal_cmd: SHELL, execute_command: SHELL, exec_command: SHELL,
  glob: "find", search: "grep", patch: "apply_patch", applypatch: "apply_patch",
};
const ARGS: Record<string, string> = {
  file_path: "path", filePath: "path", filename: "path", cmd: "command", file_text: "content", contents: "content",
  timeout_ms: "timeout", timeoutMs: "timeout", timeout_seconds: "timeout", timeoutSeconds: "timeout", script: "command", absolute_path: "path",
  old_string: "oldText", oldString: "oldText", old_str: "oldText", new_string: "newText", newString: "newText", new_str: "newText",
};

/** Our own names, for a call that writes them as Command or oldtext. */
const KNOWN = new Map(["path", "command", "timeout", "offset", "limit", "content", "edits", "oldText", "newText", "pattern", "glob"].map((name) => [name.toLowerCase(), name]));
const NUMBERS = new Set(["timeout", "offset", "limit", "context"]);

const isObject = (v: unknown): v is Args => typeof v === "object" && v !== null && !Array.isArray(v);
const parse = (s: string): Args | undefined => {
  try {
    const v = JSON.parse(s);
    return isObject(v) ? v : typeof v === "string" ? parse(v) : undefined;
  } catch {
    return undefined;
  }
};

/** What a model puts behind a whole object without meaning anything by it. */
const STRAY = /[}\]]\s*$/;
const MAX_STRAY = 16;

/** Code fences around JSON, JSON inside a JSON string, trailing commas, brackets too many, and the same object twice. */
export function fixJson(raw: string): Args | undefined {
  const bare = raw.trim().replace(/^```(?:json)?\s*|\s*```$/g, "");
  const escaped = bare.replace(/"(?:[^"\\]|\\.)*"/gs, (s) => s.replace(/\r?\n/g, "\\n").replace(/\t/g, "\\t"));
  const plain = escaped.replace(/("(?:[^"\\]|\\.)*")|,(\s*[}\]])/gs, (_, text, end) => text ?? end);
  const half = plain.slice(0, plain.length / 2);
  let found = parse(bare) ?? parse(escaped) ?? parse(plain) ?? (half + half === plain ? parse(half) : undefined);
  for (let i = 0, rest = plain; !found && i < MAX_STRAY && STRAY.test(rest); i++) {
    rest = rest.replace(STRAY, "");
    found = parse(rest);
  }
  return found;
}

/** Where a tool call in the markup of Hermes, Qwen, GLM, MiniMax, Kimi or DeepSeek begins, at the start of a line. */
const OPEN = /(?<=^|\n)[ \t]*(?:<(?:minimax:)?tool_call>\s*(?:[{<]|[\w.-]+\s*<arg_key>)|<function=[\w.-]+>|<invoke name=|<\|tool_calls?(?:_section)?_begin\|>|<｜DSML｜|<｜tool▁calls?▁begin｜>)/;
const CLOSE = /<\/[^<>]+>|<\|tool_calls?(?:_section)?_end\|>|<｜tool▁calls?▁end｜>/g;

/**
 * Where a tool call begins that the model only wrote down, as the end of its answer. The call may be broken off. What
 * stands in a code block, or has a sentence behind it, is an example for the person. On the last answers of 8,057 public
 * runs of Pi and oppi (Harness Leaderboard, 2026-12-22) it finds the 129 that end this way and no other.
 */
export function writtenCall(answer: string): number | undefined {
  const text = answer.replace(/```[\s\S]*?(```|$)/g, (block) => " ".repeat(block.length));
  const at = OPEN.exec(text)?.index;
  if (at === undefined) return undefined;
  const last = [...text.slice(at).matchAll(CLOSE)].at(-1);
  const behind = last ? text.slice(at + last.index + last[0].length) : "";
  return /^\s*[^<\s]/.test(behind) ? undefined : at;
}

/** A whole call in each markup: a name, and its arguments as JSON or as tags. */
const WRITTEN: RegExp[] = [
  /<(?:｜DSML｜)?invoke name="(?<name>[\w.-]+)">(?<tags>[\s\S]*?)<\/(?:｜DSML｜|minimax:)?invoke>/g,
  /<function=(?<name>[\w.-]+)>(?<tags>[\s\S]*?)<\/function>/g,
  /<(?:minimax:)?tool_call>\s*(?<name>[\w.-]+)\s*(?<tags><arg_key>[\s\S]*?)<\/(?:minimax:)?tool_call>/g,
  /<(?:minimax:)?tool_call>\s*(?<call>\{[\s\S]*?\})\s*<\/(?:minimax:)?tool_call>/g,
  /<\|tool_call_begin\|>\s*(?<name>[\w.:-]+)\s*<\|tool_call_argument_begin\|>(?<json>[\s\S]*?)<\|tool_call_end\|>/g,
  /<｜tool▁call▁begin｜>\s*function<｜tool▁sep｜>(?<name>[\w.-]+)\s*```(?:json)?(?<json>[\s\S]*?)```\s*<｜tool▁call▁end｜>/g,
];
const TAGS = [
  /<(?:｜DSML｜)?parameter(?:=| name=")(?<key>[\w.-]+)"?[^>]*>\n?(?<value>[\s\S]*?)\n?<\/(?:｜DSML｜)?parameter>/g,
  /<arg_key>(?<key>[\s\S]*?)<\/arg_key>\s*<arg_value>\n?(?<value>[\s\S]*?)\n?<\/arg_value>/g,
];
/** What is left of a call that did not come whole, or of markup inside a value. */
const MARKUP = /<\/?(?:｜DSML｜)?(?:invoke|parameter)\b|<\/?function[=>]|<\/?(?:minimax:)?tool_call>|<\/?arg_(?:key|value)>|<\|tool_call_|<｜tool▁call▁|<｜DSML｜(?:invoke|parameter)/;

/**
 * What the calls a model wrote down wanted, as `name {arguments}`. Undefined unless every one of them can be read whole,
 * for one of the tools offered: nothing is guessed.
 */
export function readWritten(markup: string, tools: string[]): string | undefined {
  const found: string[] = [];
  let rest = markup;
  for (const form of WRITTEN) {
    rest = rest.replace(form, (...match) => {
      const { name, tags, json, call } = match.at(-1) as Record<string, string | undefined>;
      const whole = call === undefined ? undefined : fixJson(call);
      let args = json === undefined ? ((whole?.arguments ?? whole?.parameters) as Args | undefined) : fixJson(json);
      if (tags !== undefined) {
        const read: Args = {};
        let other = tags;
        for (const tag of TAGS) other = other.replace(tag, (...one) => ((read[(one.at(-1) as { key: string }).key.trim()] = (one.at(-1) as { value: string }).value), ""));
        args = other.trim() ? undefined : read;
      }
      const tool = toolName(String(name ?? whole?.name ?? ""), tools);
      const said = args && JSON.stringify(args);
      if (!tools.includes(tool) || !said || MARKUP.test(said)) return match[0];
      found.push(`${tool} ${said}`);
      return "";
    });
  }
  // An envelope with nothing left in it says nothing.
  rest = rest.replace(/<(?:minimax:)?tool_call>\s*<\/(?:minimax:)?tool_call>/g, "");
  return found.length && !MARKUP.test(rest) ? found.join("; ") : undefined;
}

/** The offered tool a model meant, or the name as it was. */
export function toolName(name: string, tools: string[]): string {
  if (tools.includes(name)) return name;
  // gpt-oss lets its own markup run into the name: bash<|channel|>commentary.
  const base = name.replace(/<\|.*$/s, "").trim().replace(/^functions[._]/, "").replace(/[:_]\d+$/, "").toLowerCase();
  const to = NAMES[base] ?? base;
  return tools.find((tool) => tool === to || (to === SHELL && (tool === "bash" || tool === "powershell"))) ?? name;
}

/** Tools of others keep the argument names they were called with. Two names for one argument stay, so the call is refused. */
const OURS = new Set(["read", "bash", "powershell", "edit", "write", "grep", "find", "ls"]);
export function toolArgs(tool: string, args: Args): Args {
  if (!OURS.has(tool)) return args;
  const out: Args = {};
  for (const [key, value] of Object.entries(args)) {
    const to = ARGS[key] ?? KNOWN.get(key.toLowerCase());
    const name = to && !(to in args) && !(to in out) ? to : key;
    // Nothing was given: {} for text, a number or a list, and "" for a number. Some hosts make a model fill in every argument.
    if ((isObject(value) && !Object.keys(value).length) || (value === "" && NUMBERS.has(name))) continue;
    out[name] = /ms$/i.test(key) && name === "timeout" ? Number(value) / 1000 : value;
  }
  // A path that was turned into a link to itself, such as src/[a.ts](http://a.ts).
  if (typeof out.path === "string") out.path = out.path.replace(/\[([^\][]+)\]\((?:https?:\/\/)?(?:[^()]*\/)?\1\)$/, "$1");
  // Pi reads a list that came as text. This is for one with a slip in it.
  const list = typeof out.edits === "string" ? fixJson(`{"edits":${out.edits}}`)?.edits : undefined;
  if (Array.isArray(list)) out.edits = list;
  return out;
}
