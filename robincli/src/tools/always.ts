/** What "Always" keeps: the narrowest rule that answers the question the next time, and the words for it. */
import { homedir } from "node:os";
import { basename, dirname, parse, relative } from "node:path";
import type { Ran } from "./bash.ts";
import type { Shell } from "./commands.ts";
import { covers, starts } from "./covers.ts";
import { fromHome, look, real, within } from "./paths.ts";

/** A rule that would answer a question. */
export type Need = { tool: string; pattern: string; script?: string };
/** `label`: what the button says. `keep`: the rules, all for this project. `note`: what is said when they are kept. */
export type Always = { label: string; keep: Need[]; note: string };

const words = (text: string) => new Set(text.split(" "));
/** How many words say what a command does is what OpenCode counts (MIT, packages/core/src/shell/parse.ts). Anything else is told by its first word. */
const TWO = words(
  "bazel brew bun cargo cdk cf cmake composer conda consul crictl deno docker dotnet eksctl firebase flyctl git go gradle helm heroku hugo ip kind kubectl kustomize make mc micromamba minikube mise mongosh mysql mvn ng nix npm npx nvm nx openssl pip pipenv pnpm poetry podman psql pulumi pyenv rake rbenv redis-cli rustup serverless skaffold sls sst swift systemctl terraform tmux turbo ufw vault vercel volta wp yarn",
);
const THREE = words("aws az doctl gcloud gh sfdx");
const PAIRS = new Set(
  "bun run,cargo add,cargo run,consul kv,deno task,docker builder,docker compose,docker container,docker image,docker network,docker volume,eksctl create,git config,git remote,git stash,ip addr,ip link,ip netns,ip route,kind create,kubectl kustomize,kubectl rollout,mc admin,npm init,npm run,npm view,openssl req,openssl x509,pnpm run,podman container,podman image,pulumi stack,terraform workspace,vault auth,vault kv,yarn run".split(","),
);
/** A line that is longer doesn't fit on a button. */
const LONGEST = 60;

/** The pattern that is kept for a command, or undefined where none can say what it does. */
export function patternOf(ran: Ran, shell: Shell): string | undefined {
  const { name, args, set, typed, program } = ran;
  const head = program === undefined ? typed.split(/\s/, 1)[0]! : typedPath(program, ran.at);
  if (!name || head === undefined) return undefined;
  // `bash < a.sh`: what runs stands in the file, and the rule would hold for any other.
  if (!args.length && ran.stdin !== "unknown" && ran.stdin !== "none" && starts(name.toLowerCase(), args)) return undefined;
  const line = [head, ...args].join(" ");
  const own = name.toLowerCase();
  const count = PAIRS.has(`${own} ${args[0]}`) || THREE.has(own) ? 3 : TWO.has(own) ? 2 : 1;
  const first = [head, ...args.slice(0, count - 1)];
  const isPlain = first.length === count && first.slice(1).every((word) => /^[\w@][\w./:@+-]*$/.test(word));
  const all = `${first.join(" ")} *`;
  if (isPlain && !set.length && !starts(own, args) && /^[\w@.~/\\:+-]+$/.test(head) && covers(all, ran, shell)) return all;
  // Without its quotes a word with a space in it would look like two.
  const whole = [...set, line].join(" ");
  return whole.length <= LONGEST && [...set, head, ...args].every((word) => word && !/[\s*?;|&<>$`"'(){}[\]\\]/.test(word)) ? whole : undefined;
}
/** A program by its path, as somebody in this folder would type it. */
function typedPath(program: string, at: string | undefined): string | undefined {
  if (at === undefined) return undefined;
  return within(at, program) ? `./${slash(relative(at, program))}` : fromHome(program);
}
/** How a command can stand in a rule that allows it: with what is set for it, and a program that was started by a path with that path. `./git` is not `git`. */
export function spelled({ set, typed, program, args, at }: Ran): string[] {
  const path = program === undefined ? undefined : typedPath(program, at);
  const heads = program === undefined ? [typed] : [...(path === undefined ? [] : [path, ...(/^\.\/.*\//.test(path) ? [path.slice(2)] : [])]), slash(program)].map((head) => [head, ...args].join(" "));
  return heads.map((line) => [...set, line].join(" ").trim().replace(/\s+/g, " "));
}

const slash = (path: string) => path.replaceAll("\\", "/");
/** Where something can start by itself, or other programs keep what they go by. No rule opens it for writing, and none is offered. */
export function isOwned(path: string): boolean {
  const home = real(homedir());
  const root = parse(path).root;
  if (path === root || within(path, home)) return true;
  const [first = ""] = slash(relative(home, path)).split("/");
  if (within(home, path)) return /^(\.|AppData$|Library$)/i.test(first) || /(^|\/)(Windows)?PowerShell(\/|$)|profile\.ps1$/i.test(slash(path));
  return /^(windows|program files.*|programdata|etc|usr|bin|sbin|lib\d*|boot|dev|proc|sys|system|library|var|private|opt|root|applications)$/i.test(slash(path.slice(root.length)).split("/")[0]!);
}
/** Files that say what an agent or an editor starts, wherever they lie. */
export const isSetting = (path: string): boolean => /(^|\/)(\.(claude|vscode|husky|github|envrc|mcp\.json)|\.\w*(rc|profile|login))(\/|$)/i.test(slash(path));
/** Files whose words an agent follows by itself. No allow for an outside folder opens them. */
export const isAgentFile = (name: string): boolean => /^(claude(\.local)?|agents(\.override)?|gemini)\.md$/i.test(name);

/** The folder that a file lies in, as a rule names it. In the project's root it is the file itself, and a folder inside it keeps its files (`src/*`). */
export function placeFor(file: string, root: string): string | undefined {
  const isDir = look(file)?.isDirectory() === true;
  const folder = isDir ? file : dirname(file);
  const inside = within(root, file);
  if (inside && isDir && real(file) === root) return undefined;
  const place = inside ? slash(relative(root, folder === root ? file : folder)) : isOwned(folder) || isOwned(file) ? undefined : fromHome(folder);
  const clean = (part: string) => part.replace(/\p{Cf}/gu, "").replace(/(?<=[^\\/. ])[. ]+$/, "");
  // Outside the project no such rule answers for a dot-folder, a name that begins with a dot, or a file that tells an agent what to do (mayWrite in rules.ts).
  const name = clean(basename(file));
  const hasDotFolder = !inside && (place?.replace(/^~\//, "").split("/").some((part) => clean(part).startsWith(".")) ?? false);
  if (!place || /[*?]/.test(place) || (!inside && (hasDotFolder || name.startsWith(".") || isAgentFile(name)))) return undefined;
  return !isDir && folder === root ? place : `${place}/*`;
}
/** An address as it stands in a rule. */
export const isPlainHost = (host: string): boolean => /^(\w+:\/\/)?[\w.-]+$/.test(host);

const listed = (all: string[]) => all.join(", ").replace(/, ([^,]*)$/, " and $1");
function wordsOf({ tool, pattern }: Need): { before: string; what: string } {
  if (tool === "read_mcp_resource") return { before: "read from ", what: pattern.replace(/:\*$/, "") };
  if (tool === "list_mcp_resources" || tool === "list_mcp_resource_templates") return { before: "look at ", what: pattern };
  if (tool === "send" || tool === "connect") return { before: "to ", what: pattern };
  if (tool === "webfetch") return { before: "", what: URL.parse(pattern)?.host ?? pattern };
  if (/^(read|edit|external_directory)$/.test(tool)) return pattern.endsWith("/*") ? { before: "in ", what: pattern.slice(0, -2) } : { before: "", what: basename(pattern) };
  if (tool === "bash" || (tool === "task" && pattern !== "*")) return { before: "", what: pattern };
  return { before: "", what: tool === "glob" ? "find" : tool.replace(/^mcp__.+?__/, "") };
}
/** The button for these rules. None for more than three, nor for more words than fit on it. */
export function alwaysFor(needs: Need[]): Always | undefined {
  const all = needs.map(wordsOf).filter(({ what }, i, every) => every.findIndex((each) => each.what === what) === i);
  if (!all.length || all.length > 3) return undefined;
  const said = listed(all.map(({ before, what }) => before + what));
  if (said.length > LONGEST || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(said)) return undefined;
  return { label: `Always ${said}`, keep: needs, note: `I won't ask about ${listed(all.map(({ what }) => what))} here again. /permissions takes it back.` };
}
