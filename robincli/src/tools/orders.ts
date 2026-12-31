/**
 * What programs take from the files of a project without being told: a registry in .npmrc, a dependency in package.json, a
 * recipe in the Makefile. bash.ts asks for the files that were written in this chat, and an address in them counts like one
 * on the line. What stands there without being fetched, such as a homepage or a comment, is left out.
 */
import { isFromPlace } from "./fetches.ts";

/** `words`: addresses that it goes to. `code`: what it runs. */
type Orders = { words: string[]; code: string[] };
/** The text of a file beside the program, or undefined when it wasn't written in this chat. */
type Read = (file: string) => string | undefined;

const NODE = /^(npm|pnpm|yarn|bun|npx|pnpx|bunx)$/;
const TOOLS = /^(vite|vitest|jest|webpack|rollup|next|astro|nuxt|playwright|eslint|tsup|postcss|babel)$/;
/** Code that goes out or starts something. Settings name addresses that nobody goes to, such as that of the finished page. */
const GOES = /\b(fetch|axios|got|request|get|post|urlopen|urlretrieve|connect|exec\w*|spawn\w*|system|popen|run|check_\w+|WebSocket)\s*\(|\bimport\s*\(/;
const urls = (text: string): string[] => text.match(/\b[a-z][\w+.-]*:\/\/[^\s"'`<>,;]+/gi) ?? [];
const without = (text: string, comment: RegExp) => text.replace(comment, "");
const HASH = /(^|\s)#.*$/gm;
const SLASHES = /\/\*[\s\S]*?\*\/|(^|\s)\/\/.*$/gm;
const behind = (args: string[], option: RegExp) => args.flatMap((arg, i) => (option.test(args[i - 1] ?? "") ? [arg] : (new RegExp(`${option.source.replace(/\$$/, "")}=(.+)$`).exec(arg)?.at(-1) ?? [])));

/** The addresses among the dependencies of a package.json. */
function dependencies(text: string): string[] {
  const values = (from: unknown): string[] => (typeof from === "string" ? [from] : from && typeof from === "object" ? Object.values(from).flatMap(values) : []);
  try {
    const all = JSON.parse(text) as Record<string, unknown>;
    return ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies", "overrides", "resolutions", "pnpm"].flatMap((key) => values(all[key])).filter((word) => /:\/\//.test(word));
  } catch {
    return [];
  }
}
/** The lines that `make` runs for these goals, with what they depend on. Without a goal it is the first one. */
function recipes(text: string, goals: string[]): string[] {
  const set = new Map([...text.matchAll(/^(\w+)\s*[:?+]?=\s*(.*)$/gm)].map(([, name, value]) => [name!, value!]));
  const filled = (line: string) => line.replace(/\$[({](\w+)[)}]/g, (all, name: string) => set.get(name) ?? all);
  const rules = [...text.matchAll(/^([^\s:#=][^:=\n]*):(?!=)([^\n]*)((?:\n(?:\t[^\n]*|[^\S\n]*(?=\n\t)))*)/gm)].map(([, names, needs, lines]) => ({ names: names!.split(/\s+/), needs: needs!.replace(/[#;].*$/, "").split(/\s+/), lines: lines! }));
  const seen = new Set<string>(goals.length ? goals : (rules.find(({ names }) => !names[0]!.startsWith("."))?.names ?? []));
  for (const goal of seen) for (const { names, needs } of rules) if (names.includes(goal)) for (const need of needs) if (need) seen.add(need);
  return [...rules.filter(({ names }) => names.some((name) => seen.has(name) || name.includes("%"))).map(({ lines }) => lines), ...(text.match(/(?<=\$\(shell ).*$/gm) ?? [])].map(filled);
}

export function ordersOf(name: string, args: string[], read: Read): Orders {
  const [verb = "", ...rest] = args.filter((arg) => !arg.startsWith("-"));
  const lines = (files: string[], comment: RegExp, only = /(?:)/) => files.flatMap((file) => without(read(file) ?? "", comment).split("\n").filter((line) => only.test(line)));
  const words: string[] = [];
  const code: string[] = [];
  const isInstall = /^(install|i|in|ci|add|update|up|upgrade)$/.test(verb) || (/^(yarn|bun)$/.test(name) && !verb);
  if (NODE.test(name) && (name.endsWith("x") || isInstall || /^(exec|x|dlx|create|init)$/.test(verb))) {
    words.push(...lines([".npmrc", ".yarnrc", ".yarnrc.yml", "bunfig.toml"], /^\s*[#;].*$/gm, /registry|proxy/i).flatMap(urls));
    if (isInstall) words.push(...dependencies(read("package.json") ?? "").flatMap(urls));
  } else if (/^(pip[\d.]*|uv|poetry|pdm)$/.test(name)) {
    words.push(...lines(behind(args, /^(-[rc]|--(requirement|constraint)s?)$/), HASH).flatMap(urls));
    if (!/^(show|list|freeze|config|--version)$/.test(verb)) words.push(...(read("pyproject.toml") ?? "").replace(/^\[project\.urls\][^[]*/m, "").split("\n").filter((line) => /\b(url|index|git|find-links)\b.*=|@\s*\w+:\/\//.test(line)).flatMap(urls));
  } else if (/^[gn]?make$/.test(name)) {
    const files = behind(args, /^(-f|--(make)?file)$/);
    const goals = args.filter((arg, i) => !/^-|=/.test(arg) && !/^-[fCIjo]$/.test(args[i - 1] ?? ""));
    for (const file of files.length ? files : ["GNUmakefile", "makefile", "Makefile"]) code.push(...recipes(read(file) ?? "", goals));
  } else if (/^(docker|podman|nerdctl|docker-compose)$/.test(name) && [verb, ...rest].some((word) => /^(build|up)$/.test(word))) {
    const files = verb === "compose" || name === "docker-compose" ? [] : behind(args, /^(-f|--file)$/);
    code.push(...lines(files.length ? files : ["Dockerfile", "Containerfile"], /^\s*#.*$/gm, /^(?!\s*(LABEL|ENV|ARG|EXPOSE|FROM)\b)/i));
  } else if (name === "cargo" && /^(build|b|run|r|test|t|check|c|bench|install|clippy)$/.test(verb)) {
    code.push(...lines(["build.rs"], SLASHES));
    words.push(...lines(["Cargo.toml", ".cargo/config.toml"], HASH, /\b(git|index|registry|replace-with)\s*=/).flatMap(urls));
  } else if (name === "git" && verb === "submodule" && rest[0] !== "status") words.push(...lines([".gitmodules"], HASH, /url\s*=/).flatMap(urls));
  else if (/^(pytest|py\.test)$/.test(name)) for (const file of ["conftest.py", "tests/conftest.py", "test/conftest.py"]) code.push(...[without(read(file) ?? "", HASH)].filter((text) => GOES.test(text)));
  else if (TOOLS.test(name)) for (const end of ["ts", "js", "mjs", "cjs", "mts", "cts"]) code.push(...[without(read(`${name}.config.${end}`) ?? "", SLASHES)].filter((text) => GOES.test(text)));
  return { words: words.filter((word) => !isFromPlace(word)), code: code.filter((text) => /\S/.test(text)) };
}
