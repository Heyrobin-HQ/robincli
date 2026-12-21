// Builds the single-file heyrobin and the files the one-line install serves.
//
//   node scripts/release.mjs --base <url>                  build this machine's file, then write the install files
//   node scripts/release.mjs --base <url> --scripts-only   only write the install files, from the files already built
//
// Options: --out <dir> (default release/), --esbuild <path to esbuild/bin/esbuild> when esbuild isn't installed here.
// The output is laid out as <url> serves it:
//
//   install.ps1  install.sh  latest.json  <version>/heyrobin-<os>-<cpu>.gz
//
// A file is the Node binary running this script with the bundled CLI injected as a single executable application
// (https://nodejs.org/api/single-executable-applications.html), so each OS builds its own: CI runs this on Windows,
// macOS and Linux, gathers the .gz files in one <version>/ folder and runs --scripts-only there. On Windows the blob
// goes in with the Windows resource API and nothing has to be installed; elsewhere it needs postject, and macOS signs
// the file ad hoc after. The macOS and Linux steps follow Node's documentation and haven't been run yet.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const FUSE = "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2";

function option(name) {
  const at = process.argv.indexOf(name);
  return at > 0 ? process.argv[at + 1] : undefined;
}

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: "inherit", ...options });
  if (result.status !== 0) fail(`${command} ${args.join(" ")} failed (${result.error?.message ?? `exit ${result.status}`})`);
}

const base = (option("--base") ?? "").replace(/\/+$/, "");
const local = /^http:\/\/(127\.0\.0\.1|localhost)(:\d{1,5})?(\/[A-Za-z0-9._~\/-]*)?$/.test(base);
if (!/^https:\/\/[A-Za-z0-9.-]+(:\d{1,5})?(\/[A-Za-z0-9._~\/-]*)?$/.test(base) && !local) {
  fail("Give --base as the https URL the files will be served from (http only for 127.0.0.1 or localhost).");
}
const out = resolve(option("--out") ?? join(root, "release"));
const { VERSION, CHANNEL } = await import("../src/version.ts");
const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
if (pkg.version !== VERSION) fail(`package.json says ${pkg.version} but src/version.ts says ${VERSION}.`);
const folder = join(out, VERSION);

function machine() {
  const os = { win32: "windows", darwin: "darwin", linux: "linux" }[process.platform];
  const cpu = { x64: "x64", arm64: "arm64" }[process.arch];
  if (!os || !cpu) fail(`No single-file build for ${process.platform}-${process.arch}.`);
  return `${os}-${cpu}`;
}

function esbuildPath() {
  const given = option("--esbuild");
  if (given) return resolve(given);
  try {
    return createRequire(join(root, "package.json")).resolve("esbuild/bin/esbuild");
  } catch {
    return fail("This needs esbuild: install it here, or pass --esbuild <path to esbuild/bin/esbuild>.");
  }
}

/** Takes Node's Authenticode signature off a copy of node.exe: the signature can't cover the injected blob. */
function stripSignature(buffer) {
  const pe = buffer.readUInt32LE(0x3c);
  if (buffer.toString("latin1", pe, pe + 4) !== "PE\0\0") fail("The Node binary isn't a PE file.");
  const optional = pe + 24;
  const directories = optional + (buffer.readUInt16LE(optional) === 0x20b ? 112 : 96);
  const [offset, size] = [buffer.readUInt32LE(directories + 32), buffer.readUInt32LE(directories + 36)];
  if (!offset) return buffer;
  if (offset + size < buffer.length - 8) fail("The Node binary's signature isn't at its end.");
  const stripped = Buffer.from(buffer.subarray(0, offset));
  stripped.writeUInt32LE(0, directories + 32);
  stripped.writeUInt32LE(0, directories + 36);
  return stripped;
}

function flipFuse(buffer) {
  const sentinel = Buffer.from(`${FUSE}:0`);
  const at = buffer.indexOf(sentinel);
  if (at < 0 || buffer.indexOf(sentinel, at + 1) >= 0) fail("The Node binary doesn't have exactly one SEA fuse.");
  buffer[at + sentinel.length - 1] = "1".charCodeAt(0);
}

const INJECT_PS1 = `param([string]$Exe, [string]$Blob)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices;
public static class SeaResource {
  [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode)] public static extern IntPtr BeginUpdateResource(string file, bool deleteExisting);
  [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode)] public static extern bool UpdateResource(IntPtr h, IntPtr type, string name, ushort language, byte[] data, uint size);
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool EndUpdateResource(IntPtr h, bool discard);
}
"@
$data = [IO.File]::ReadAllBytes($Blob)
$h = [SeaResource]::BeginUpdateResource($Exe, $false)
if ($h -eq [IntPtr]::Zero) { throw "BeginUpdateResource: $([Runtime.InteropServices.Marshal]::GetLastWin32Error())" }
# RT_RCDATA, under the upper-case name Node looks for.
if (-not [SeaResource]::UpdateResource($h, [IntPtr]10, 'NODE_SEA_BLOB', 0, $data, [uint32]$data.Length)) { throw "UpdateResource: $([Runtime.InteropServices.Marshal]::GetLastWin32Error())" }
if (-not [SeaResource]::EndUpdateResource($h, $false)) { throw "EndUpdateResource: $([Runtime.InteropServices.Marshal]::GetLastWin32Error())" }
`;

async function build() {
  const name = machine();
  const work = join(out, ".work");
  await rm(work, { recursive: true, force: true });
  await mkdir(work, { recursive: true });
  const exe = join(work, process.platform === "win32" ? "heyrobin.exe" : "heyrobin");

  run(process.execPath, [esbuildPath(), join(root, "bin", "heyrobin-sea.ts"), "--bundle", "--platform=node", "--format=cjs", "--target=node22", "--supported:dynamic-import=false", "--log-level=warning", `--define:__HEYROBIN_DOWNLOAD_BASE__=${JSON.stringify(base)}`, `--outfile=${join(work, "heyrobin.cjs")}`]);
  await writeFile(join(work, "sea-config.json"), JSON.stringify({ main: "heyrobin.cjs", output: "sea-prep.blob", disableExperimentalSEAWarning: true }));
  run(process.execPath, ["--experimental-sea-config", "sea-config.json"], { cwd: work });

  if (process.platform === "win32") {
    const binary = stripSignature(await readFile(process.execPath));
    flipFuse(binary);
    await writeFile(exe, binary);
    await writeFile(join(work, "inject.ps1"), INJECT_PS1);
    run("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", join(work, "inject.ps1"), "-Exe", exe, "-Blob", join(work, "sea-prep.blob")]);
  } else {
    await copyFile(process.execPath, exe);
    if (process.platform === "darwin") run("codesign", ["--remove-signature", exe]);
    run("npx", ["--yes", "postject@1.0.0-alpha.6", exe, "NODE_SEA_BLOB", join(work, "sea-prep.blob"), "--sentinel-fuse", FUSE, ...(process.platform === "darwin" ? ["--macho-segment-name", "NODE_SEA"] : [])]);
    if (process.platform === "darwin") run("codesign", ["--sign", "-", exe]);
  }

  const answer = spawnSync(exe, ["--version"], { encoding: "utf8" });
  if (answer.stdout.trim() !== VERSION) fail(`The built file answered "${answer.stdout.trim()}${answer.stderr.trim()}" instead of ${VERSION}.`);
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, `heyrobin-${name}.gz`), gzipSync(await readFile(exe), { level: 9 }));
  await rm(work, { recursive: true, force: true });
  process.stdout.write(`Built ${join(folder, `heyrobin-${name}.gz`)}\n`);
}

async function scripts() {
  const names = (await readdir(folder).catch(() => [])).filter((file) => /^heyrobin-(windows|darwin|linux)-(x64|arm64)\.gz$/.test(file)).sort();
  if (names.length === 0) fail(`No heyrobin-<os>-<cpu>.gz files in ${folder}.`);
  const files = {};
  for (const file of names) {
    const data = await readFile(join(folder, file));
    files[file.slice("heyrobin-".length, -".gz".length)] = { file, sha256: createHash("sha256").update(data).digest("hex"), size: (await stat(join(folder, file))).size };
  }
  const entries = Object.entries(files);
  const fill = (template, rows) => template.replaceAll("__VERSION__", VERSION).replaceAll("__BASE__", base).replace("__FILES__", rows).replace(/\r\n/g, "\n");
  const ps1 = entries.filter(([name]) => name.startsWith("windows-")).map(([name, f]) => `    '${name}' = @('${f.file}', '${f.sha256}', ${f.size})`).join("\n");
  const sh = entries.filter(([name]) => !name.startsWith("windows-")).map(([name, f]) => `    ${name}) file=${f.file} sum=${f.sha256} size=${f.size} ;;`).join("\n");
  await writeFile(join(out, "install.ps1"), fill(await readFile(join(root, "install", "install.ps1"), "utf8"), ps1));
  await writeFile(join(out, "install.sh"), fill(await readFile(join(root, "install", "install.sh"), "utf8"), sh));
  await writeFile(join(out, "latest.json"), `${JSON.stringify({ version: VERSION, channel: CHANNEL, files }, null, 2)}\n`);
  process.stdout.write(`Wrote install.ps1, install.sh and latest.json for ${VERSION} (${Object.keys(files).join(", ")}) in ${out}\n`);
}

if (!process.argv.includes("--scripts-only")) await build();
await scripts();
