// Builds dist/robincode, the whole program: our code, Pi's own published bundle beside it, and the search tools.
//
// Pi's published bundle is the input, not its source: its files are joined with our code into one script, unchanged apart
// from how they import each other. The script lies in the folder those files came from, because Pi finds workers and
// lazy modules next to itself.
//
// Why one script: V8 can then keep the compiled code of a whole start in one file (cli.js). Node's own compile cache only
// keeps what is compiled before a module runs, and everything else is compiled again on every start.
//
//   dist/robincode/cli.js               starts the script, with its compiled code
//   dist/robincode/pi/chunks/robincode.js   our code and Pi's
//   dist/robincode/pi/                  the workers of Pi's bundle, loaded by name, and its native parts
//   dist/robincode/dist/                Pi's themes and export pages, where Pi looks for them
//   dist/robincode/node_modules/        packages that Pi's bundle loads by name: two with WebAssembly, and what reads a
//                                       person's own extensions
//   dist/robincode/tools/               fd and rg
import { homedir } from "node:os";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { copyShared } from "./shared.mjs";
import { asPublished, searchTools } from "./vendor.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const modules = join(root, "node_modules");
const piPackage = join(modules, "@earendil-works/pi-coding-agent");
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

const wanted = manifest.dependencies["@earendil-works/pi-coding-agent"];
const installed = JSON.parse(readFileSync(join(piPackage, "package.json"), "utf8")).version;
if (installed !== wanted) throw new Error(`Pi ${installed} is installed, but package.json pins ${wanted}. Run npm ci.`);

/** The modules Pi hands to extensions, which live inside its bundle, as if they were packages. */
async function piModules(pi) {
  const chunks = join(piPackage, "dist/bundle/chunks");
  const shared = readdirSync(chunks).filter((name) => /^virtual-modules-\w+\.js$/.test(name));
  if (shared.length !== 1) throw new Error("Pi's bundle no longer has one file with its shared modules. Look at how extensions get them now.");
  const load = (name) => import(pathToFileURL(join(chunks, name)).href);
  const { VIRTUAL_MODULES } = await load(shared[0]);
  // Use the same CLI and config reader Pi ships. Only their hashed bundle paths differ from
  // the published JS module paths we type-check against. No changes to Pi or its interfaces.
  const mcp = readdirSync(chunks).find((name) => /^cli-\w+\.js$/.test(name) && readFileSync(join(chunks, name), "utf8").includes("export{runMcpCommand}"));
  const cli = mcp ? readFileSync(join(chunks, mcp), "utf8") : "";
  const config = /import\{[^}]*\bloadMcpConfig\b[^}]*\}from"\.\/(chunk-\w+\.js)"/.exec(cli)?.[1];
  const runtime = /import\{[^}]*\bMcpServerConnection\b[^}]*\}from"\.\/(chunk-\w+\.js)"/.exec(cli)?.[1];
  if (!mcp || !config || !runtime) throw new Error("Check where Pi ships its MCP commands, connection and configuration reader.");
  // Most of them lie whole in a chunk of their own. Taken from there, the first screen needs pi-tui and not all of Pi.
  const homes = new Map();
  for (const [, name] of readFileSync(join(chunks, shared[0]), "utf8").matchAll(/from"\.\/(chunk-\w+\.js)"/g)) {
    for (const [key, value] of Object.entries(await load(name))) homes.set(value, { name, key });
  }
  if (!homes.has(VIRTUAL_MODULES["@earendil-works/pi-tui"])) throw new Error("Pi's bundle no longer has pi-tui in a chunk of its own. Without that the first screen waits for all of Pi.");
  return {
    name: "pi-modules",
    setup(b) {
      b.onResolve({ filter: /\/pi-coding-agent\/dist\/extensions\/mcp\/(cli|config|runtime)\.js$/ }, ({ path }) => ({ path: join(pi, "chunks", path.endsWith("/cli.js") ? mcp : path.endsWith("/runtime.js") ? runtime : config) }));
      b.onResolve({ filter: /^@earendil-works\/pi-coding-agent$/ }, () => ({ path: join(pi, "index.js") }));
      b.onResolve({ filter: /^(@earendil-works\/|typebox$)/ }, ({ path }) => ({ path, namespace: "pi" }));
      b.onLoad({ filter: /.*/, namespace: "pi" }, ({ path }) => {
        const module = VIRTUAL_MODULES[path];
        if (!module) throw new Error(`Pi's bundle does not share ${path}.`);
        const names = Object.keys(module).filter((name) => name !== "default" && /^[\w$]+$/.test(name));
        const home = homes.get(module);
        const all = home ? `import { ${home.key} as all } from "./${home.name}";` : `import { VIRTUAL_MODULES } from "./${shared[0]}";\nconst all = VIRTUAL_MODULES[${JSON.stringify(path)}];`;
        return { contents: `${all}\nexport const { ${names.join(", ")} } = all;\n`, resolveDir: join(pi, "chunks") };
      });
    },
  };
}

/** RobinCLI's own version is the one asked for, so that the same code can be packed as the next version. */
const versionIs = (version) => ({
  name: "version",
  setup(b) {
    const own = join(root, "src/version.ts");
    b.onLoad({ filter: /[\\/]version\.ts$/ }, ({ path }) => (path === own ? { contents: `export const VERSION = ${JSON.stringify(version)};\n`, loader: "ts" } : undefined));
  },
});

/**
 * pi-background keeps the logs of its jobs in one folder for every account on the computer, and one it can't write ends the
 * program. In the program it gets them from src/tools/outputs.ts, by way of src/pi/background.ts, and a job without one
 * says so. The same adapter shares job state with our screen and uses PowerShell on Windows without Git Bash.
 * The installed package and Pi stay unchanged.
 */
export function withOwnLogs(text) {
  const changes = [
    // Keep one runner, including its timeout, Ctrl+B, cancellation and job groups, for both shells.
    ['foreignBash = !pi.getAllTools()', 'foreignBash = !(pi as any).powerShell?.exec && !pi.getAllTools()'],
    ['handoff(createLocalBashOperations({ shellPath }), toolCallId)', 'handoff((pi as any).powerShell?.exec ? (pi as any).powerShell : createLocalBashOperations({ shellPath }), toolCallId)'],
    ['const ops = createLocalBashOperations({ shellPath });', 'const ops = (pi as any).powerShell?.exec ? (pi as any).powerShell : createLocalBashOperations({ shellPath });'],
    ['const command = `export PYTHONUNBUFFERED=1; ${params.command}`;',
      'const command = (pi as any).powerShell?.exec ? `$env:PYTHONUNBUFFERED = "1"\\n${params.command}` : `export PYTHONUNBUFFERED=1; ${params.command}`;'],
    // An explicit PowerShell limit still stops the command. Ctrl+B and the normal two-minute handoff stay available.
    ['const running = local.exec(command, cwd, { onData: (d) => sink(d), signal: controller.signal, env });',
      'const limit = (pi as any).powerShell?.exec ? options.timeout : undefined; const running = local.exec(command, cwd, { onData: (d) => sink(d), signal: controller.signal, env, timeout: limit });'],
    ['timer = setTimeout(move, after * 1000);', 'if (limit === undefined) timer = setTimeout(move, after * 1000);'],
    // Esc withdraws the offer and its timers immediately. A shell still winding down cannot become a new job.
    ['options.signal?.removeEventListener("abort", forward);', 'options.signal?.removeEventListener("abort", forward); controller.signal.removeEventListener("abort", settle);'],
    ['running.then(resolve, reject).finally(settle);', 'if (controller.signal.aborted) settle(); else controller.signal.addEventListener("abort", settle, { once: true }); running.then(resolve, reject).finally(settle);'],
    // One notification on start, one after the last output reaches disk, even when separate reports are grouped.
    ['jobs.set(id, job);', 'jobs.set(id, job); (pi as any).job?.(job);'],
    ['job.reporting = false;', 'job.reporting = false; (pi as any).job?.(job);'],
    // Repeated lines must not use up the allowance for later, different matches.
    ['partial = lines.pop() ?? "";', 'partial = (lines.pop() ?? "").slice(-8192);'],
    ['const hits = lines.filter((line) => pattern.test(line));', 'const matches = lines.filter((line) => pattern.test(line)); const hits = (pi as any).fresh?.(job.id, matches) ?? matches;'],
    ['pending.push(...hits);', 'pending = pending.concat(hits).slice(-TAIL_LINES);'],
    ['const dir = join(tmpdir(), "pi-bg");\n\t\tmkdirSync(dir, { recursive: true });\n\t\tconst log = join(dir, `${process.pid}-${id}.log`);\n\t\tconst out = createWriteStream(log);', "const { log, out } = (pi as any).openLog(`${process.pid}-${id}.log`, (said: string) => (job.log = said));"],
    ["${tail(log, TAIL_LINES)}", "${tail(job.log, TAIL_LINES)}"],
    ["last: tail(log, 1)", "last: tail(job.log, 1)"],
    // What stands for a log that isn't there is no path.
    ['\t\tfd = openSync(path, "r");\n\t} catch {\n\t\treturn "(no output)";', '\t\tfd = openSync(path, "r");\n\t} catch {\n\t\treturn /[\\\\/]/.test(path) ? "(no output)" : `(its output is ${path})`;'],
  ];
  return changes.reduce((made, [from, to]) => {
    if (made.split(from).length !== 2) throw new Error(`pi-background no longer has "${from.split("\n")[0].trim()}" once. Check its job adapter.`);
    return made.replace(from, () => to);
  }, text);
}
const ownLogs = {
  name: "own-logs",
  setup(b) {
    let isChanged = false;
    b.onLoad({ filter: /[\\/]pi-background[\\/]extensions[\\/]background\.ts$/ }, ({ path }) => {
      isChanged = true;
      return { contents: withOwnLogs(readFileSync(path, "utf8")), loader: "ts" };
    });
    b.onEnd(() => (isChanged ? undefined : { errors: [{ text: "pi-background is not where its logs are changed." }] }));
  },
};

/** Only RobinCLI's private window gets /btw. The separately published CLI keeps its own command loop. */
const sideInPrivate = {
  name: "private-side",
  setup(b) {
    // Readline normally waits half a second after Esc. The first letter of the next message
    // then arrives as an Alt shortcut, instead of closing the sheet and beginning a new draft.
    b.onLoad({ filter: /[\\/]cli[\\/]src[\\/]tui[\\/](app|stage)\.ts$/ }, ({ path }) => {
      const source = readFileSync(path, "utf8");
      const contents = source.replace(/emitKeypressEvents\((stdin|keys)\);/, "emitKeypressEvents($1, { escapeCodeTimeout: 30 });");
      if (contents === source) throw new Error("Check the Private window's Escape key.");
      return { contents, loader: "ts" };
    });
    b.onLoad({ filter: /[\\/]cli[\\/]src[\\/]session\.ts$/ }, ({ path }) => {
      const source = readFileSync(path, "utf8");
      const edits = [
        ["let running: AbortController | null = null;", `
          let running: AbortController | null = null;
          let beside: AgentMessage[] | undefined;
          const side = unsaved(route) ? privateAside(io, ui, (question, sink, signal) =>
            runTurnOn(ctx, route, privateQuestion(beside ?? messages, question),
              { effort, web: false, payWithCredit: args.payWithCredit }, sink, null, [], signal)) : null;`],
        ["checkpoints.start(text, before);", "if (side) beside = turnMessages; checkpoints.start(text, before);"],
        ["checkpoints.end();", "beside = undefined; checkpoints.end();"],
        ["renderer.userMessage(line);", `
          if (side && /^\\/btw(?:\\s|$)/.test(trimmed)) {
            running = new AbortController();
            try { await side.ask(trimmed, running); } finally { running = null; }
            continue;
          }
          renderer.userMessage(line);`],
        ["await project?.close();", "side?.close(); await project?.close();"],
      ];
      const contents = edits.reduce((text, [from, to]) => {
        if (text.split(from).length !== 2) throw new Error("Check the private conversation adapter against the CLI.");
        return text.replace(from, () => to);
      }, source);
      return { contents: 'import { privateAside, privateQuestion } from "../../robincli/src/private-aside.ts";\n' + contents, loader: "ts" };
    });
  },
};

/** What cli.js hands to the script. A script has no import.meta, and no import() that knows where it is. */
const GIVEN = ["require", "module", "exports", "__robincode"];

/**
 * esbuild names a CommonJS module by its path, and from a node_modules that lies elsewhere that is a whole path of this
 * computer, with the person's name in it. Only the part from node_modules on is kept.
 */
export function withoutPaths(text) {
  return text.replace(/\{"(?:[A-Za-z]:\/|\/|(?:\.\.\/)+)[^"\n]*?node_modules\/([^"\n]*)"(?=\()/g, '{"node_modules/$1"');
}

export async function buildProgram({ out: folder = join(root, "dist/robincode"), version = manifest.version, platform = `${process.platform}-${process.arch}`, updateBase = null } = {}) {
  const out = resolve(folder);
  copyShared();
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  // Whatever happens to Pi's files here happens to those its makers published, byte for byte.
  await Promise.all(["pi-coding-agent", "pi-tui"].map((name) => asPublished(root, `@earendil-works/${name}`)));
  const pi = join(out, "pi");
  const copy = (from, to, keep) => cpSync(from, join(out, to), { recursive: true, ...(keep ? { filter: keep } : {}) });
  copy(join(piPackage, "dist/bundle"), "pi", (path) => !/\.(map|d\.ts)$/.test(path));

  const script = join(pi, "chunks/robincode.js");
  const { metafile } = await build({
    absWorkingDir: root,
    entryPoints: [join(root, "bin/robincode.ts")],
    outfile: script,
    bundle: true,
    format: "cjs",
    platform: "node",
    target: "node22.19",
    // Names stay as they are: some of Pi's are looked up by name.
    minifySyntax: true,
    minifyWhitespace: true,
    legalComments: "none",
    logLevel: "warning",
    logOverride: { "empty-import-meta": "error" },
    metafile: true,
    define: {
      __ROBINCODE_UPDATE_BASE__: JSON.stringify(updateBase),
      __ROBINCODE_REMOVE_WINDOWS__: JSON.stringify(readFileSync(join(root, "install/uninstall.ps1"), "utf8")),
      __ROBINCODE_REMOVE_UNIX__: JSON.stringify(readFileSync(join(root, "install/uninstall.sh"), "utf8")),
      "import.meta.url": "__robincode.url", "import.meta.resolve": "__robincode.resolve",
    },
    // Its other build is one that esbuild can only take whole.
    alias: { "jsonc-parser": join(modules, "jsonc-parser/lib/esm/main.js") },
    external: ["@silvia-odwyer/photon-node", "quickjs-wasi", "jiti", "kerberos", "bufferutil", "utf-8-validate", "supports-color"],
    plugins: [versionIs(version), ownLogs, sideInPrivate, await piModules(pi)],
  });
  // import() of what is not in the script: packages beside it, and names only known later. Not a method of that name, nor a sentence about it.
  const text = withoutPaths(readFileSync(script, "utf8"))
    .replace(/(?<![\w$.'"`])import\((?![')]|[^()]*\)\{)/g, "__robincode.import(")
    // V8 keeps text of one byte per character in half the room. esbuild leaves other characters in regular expressions.
    .replace(/[^\x00-\x7f]/g, (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`);
  const named = [root, homedir()].flatMap((path) => [path, path.replaceAll("\\", "/")]).find((path) => text.includes(path));
  if (named) throw new Error(`The built program still names ${named}.`);
  writeFileSync(script, `(function (${GIVEN.join(", ")}) { "use strict";\n${text}\n})`);
  // What is in the script now, so that nothing can load a second copy of it.
  const joined = Object.keys(metafile.inputs).map((path) => resolve(root, path)).filter((path) => path.startsWith(pi) && existsSync(path));
  for (const path of [...joined, ...["cli.js", "cli-runtime.js", "rpc-entry.js"].map((name) => join(pi, name))]) rmSync(path, { force: true });
  // What is left beside the script: workers. The others speak to other makers or sign in with them, and nothing of ours
  // gets there: every model is HeyRobin's and Pi's /login is not one of our commands.
  for (const name of readdirSync(join(pi, "chunks"))) if (!/^robincode\.js$|-worker\.js$/.test(name)) rmSync(join(pi, "chunks", name), { recursive: true });
  copy(join(root, "scripts/cli.js"), "cli.js");
  writeFileSync(join(out, "package.json"), `${JSON.stringify({ name: "robincode", version, private: true, type: "module", bin: Object.fromEntries(["robin", "robincode", "heyrobin", "heyrobincli"].map((name) => [name, "cli.js"])), piConfig: { name: "robincode", configDir: ".robincode" } }, null, 2)}\n`);

  copy(join(root, "assets/icon.png"), "icon.png");
  const data = (path) => !/\.(js|ts|map)$/.test(path);
  copy(join(piPackage, "dist/modes/interactive/theme"), "dist/modes/interactive/theme", data);
  copy(join(piPackage, "dist/core/export-html"), "dist/core/export-html", (path) => data(path) || /[\\/](template\.js|vendor[\\/].*\.js)$/.test(path));
  const code = (path) => !/\.(map|ts|mts|md)$/.test(path) || /LICENSE/i.test(path);
  copy(join(modules, "@silvia-odwyer/photon-node"), "node_modules/@silvia-odwyer/photon-node", code);
  copy(join(modules, "quickjs-wasi"), "node_modules/quickjs-wasi", code);
  copy(join(modules, "jiti"), "node_modules/jiti", code);
  const native = `native/${platform.split("-")[0]}/prebuilds/${platform}`;
  if (existsSync(join(modules, "@earendil-works/pi-tui", native))) copy(join(modules, "@earendil-works/pi-tui", native), `pi/${native}`);
  await searchTools(platform, join(out, "tools"));
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = await buildProgram();
  console.log(`Built ${relative(root, out)}, the script ${(statSync(join(out, "pi/chunks/robincode.js")).size / 1e6).toFixed(1)} MB`);
}
