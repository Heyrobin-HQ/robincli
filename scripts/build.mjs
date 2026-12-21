// Builds dist/ for the npm package with no dependencies: Node's own type stripper turns each .ts file under bin/ and
// src/ into .js, and relative imports of .ts files are pointed at the .js files. Node does not strip types inside
// node_modules, so the package must ship JavaScript.
import { stripTypeScriptTypes } from "node:module";
import { mkdir, readdir, readFile, rm, writeFile, chmod } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "dist");

async function* walk(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(path);
    else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") && entry.name !== "heyrobin-sea.ts") yield path;
  }
}

await rm(out, { recursive: true, force: true });
let count = 0;
for (const folder of ["bin", "src"]) {
  for await (const file of walk(join(root, folder))) {
    const source = await readFile(file, "utf8");
    const code = stripTypeScriptTypes(source, { mode: "strip" }).replace(/(from\s+|import\s*\(\s*)(["'])(\.{1,2}\/[^"']+)\.ts\2/g, "$1$2$3.js$2");
    const target = join(out, relative(root, file)).replace(/\.ts$/, ".js");
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, code);
    if (folder === "bin") await chmod(target, 0o755).catch(() => undefined);
    count += 1;
  }
}
process.stdout.write(`Built ${count} files into dist/\n`);
