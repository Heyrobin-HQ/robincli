// The programs RobinCLI ships beside its own code: fd and ripgrep for searching, and the Node that runs it. Each comes
// from its makers' release and has to match the checksum written here. Downloads are kept in .cache/. And a look at
// packages from npm: whether what is installed is what was published.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

const cache = join(dirname(fileURLToPath(import.meta.url)), "../.cache");
const FD = "https://github.com/sharkdp/fd/releases/download/v10.5.2/fd-v10.5.2-";
const RG = "https://github.com/BurntSushi/ripgrep/releases/download/16.0.0/ripgrep-16.0.0-";

/** Per platform: the archive's name after the prefix above, and its SHA-256. */
const TOOLS = {
  "win32-x64": {
    fd: ["x86_64-pc-windows-msvc.zip", "7edac75ef96b7e9a01ebb251a21ee86ea365a09adcfb865f1ec3346a906153b6"],
    rg: ["x86_64-pc-windows-msvc.zip", "f418ae83e63046a94a7b5f3a44bf3a169f66e689164856ecee02547131c73931"],
  },
  "darwin-arm64": {
    fd: ["aarch64-apple-darwin.tar.gz", "81bf98a16d3d7230e4a9123fcede243d71ea31a577113476ed43f1cdf4773162"],
    rg: ["aarch64-apple-darwin.tar.gz", "5a145656d5067144001bfce6648767fd3254599aa736f1ffdb7fb907760b8ca1"],
  },
  "darwin-x64": {
    fd: ["x86_64-apple-darwin.tar.gz", "0f02e6000a8c896cd254cf4dccc7da1e604e77a32c6783609eed5e4cb07785e3"],
    rg: ["x86_64-apple-darwin.tar.gz", "aa9183b0e0bfac03c5818895ad18b75001c402d230063898abfe5a58cd413caa"],
  },
  "linux-x64": {
    fd: ["x86_64-unknown-linux-musl.tar.gz", "7e2d07fa2b8807642aaec67b7e2972a9fbe4db26fcb340a7372392db42b26694"],
    rg: ["x86_64-unknown-linux-musl.tar.gz", "54268ab4643c00a290a29b0086066d64b3f56236dd805ec64629a86f9bd29fd0"],
  },
  "linux-arm64": {
    fd: ["aarch64-unknown-linux-musl.tar.gz", "63ea52cb31586e6d98efa2f06d73d542f16c7d0c4af0f07b579aaf9714cf907a"],
    rg: ["aarch64-unknown-linux-musl.tar.gz", "374f1886be881e8e8683d7107278f7af1b6017fda75eb97de71f5783f42b0110"],
  },
};

export const NODE_VERSION = "26.15.1";
// Linux gets the 24 line: from 25 on, Node needs libatomic.so.1 there, which a bare Debian does not have.
const LINUX_NODE_VERSION = "24.22.3";
/** Per platform: the file in Node's release and its SHA-256, from SHASUMS256.txt there. */
const NODE = {
  "win32-x64": ["win-x64/node.exe", "b1ace379282a421fdd144e7b4b6870bec23daba268f8919e3405b307d7c5500e"],
  "linux-x64": ["node-v24.22.3-linux-x64.tar.gz", "061ec3e3062115705b56b51fa9cc330ab50d34b6969387d4e4b1a50c6809acc2"],
  "linux-arm64": ["node-v24.22.3-linux-arm64.tar.gz", "261af2af250dfd7e9f25cf151d1b2713a0adf8f10a9ad116c4947f68627affe8"],
  "darwin-arm64": ["node-v26.15.1-darwin-arm64.tar.gz", "61736b6519adcc3142aba5a7cffe0763cd750f96b58a27ea4c95f109d9fe6515"],
  "darwin-x64": ["node-v26.15.1-darwin-x64.tar.gz", "e03baed9ebdf74d98987bff133984d3546458ace517fe6669c6e995ff0c61a32"],
};

const sum = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** The file at `url`, downloaded once. `checksum`: SHA-256 in hex, or what package-lock.json calls integrity. */
async function download(url, checksum, name = basename(url)) {
  const file = join(cache, name);
  const fits = (bytes) => (checksum.startsWith("sha512-") ? `sha512-${createHash("sha512").update(bytes).digest("base64")}` : sum(bytes)) === checksum;
  if (existsSync(file) && fits(readFileSync(file))) return file;
  const response = await fetch(url, { signal: AbortSignal.timeout(300_000) });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!fits(bytes)) throw new Error(`${url} does not match its checksum`);
  mkdirSync(cache, { recursive: true });
  writeFileSync(`${file}.part`, bytes);
  renameSync(`${file}.part`, file);
  return file;
}

/** Unpacks one archive into an empty folder. Windows' own tar reads zip files too, but only with plain letters in the names it is given. */
function unpack(archive, folder, ...only) {
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  const tar = process.platform === "win32" ? join(process.env.SystemRoot ?? "C:/Windows", "System32/tar.exe") : "tar";
  const result = spawnSync(tar, ["-xf", basename(archive), "-C", basename(folder), ...only], { cwd: dirname(archive), stdio: "inherit" });
  if (result.status !== 0) throw new Error(`Could not unpack ${archive}`);
}

/** Puts fd and rg for one platform into `folder`, with their licences. */
export async function searchTools(platform, folder) {
  const archives = TOOLS[platform];
  if (!archives) throw new Error(`No fd and ripgrep are listed for ${platform}.`);
  mkdirSync(folder, { recursive: true });
  const exe = platform.startsWith("win32") ? ".exe" : "";
  await Promise.all(
    Object.entries(archives).map(async ([name, [file, sha256]]) => {
      const url = `${name === "fd" ? FD : RG}${file}`;
      const unpacked = join(cache, `${name}-${platform}`);
      const archive = await download(url, sha256);
      // Every time: a new version has the same folder here, and one cut short would stay.
      unpack(archive, unpacked);
      const inside = readdirSync(unpacked, { recursive: true });
      const find = (test) => join(unpacked, inside.find((path) => test(basename(path))) ?? "missing");
      copyFileSync(find((path) => path === `${name}${exe}`), join(folder, `${name}${exe}`));
      copyFileSync(find((path) => path === "LICENSE-MIT"), join(folder, `${name}-LICENSE`));
    }),
  );
}

/** Puts the unchanged Node program for one platform into `folder`: node.exe, or node. */
export async function nodeProgram(platform, folder) {
  const entry = NODE[platform];
  if (!entry) throw new Error(`No Node is listed for ${platform}.`);
  const [path, sha256] = entry;
  const url = `https://nodejs.org/dist/v${platform.startsWith("linux") ? LINUX_NODE_VERSION : NODE_VERSION}/${path}`;
  if (platform.startsWith("win32")) {
    copyFileSync(await download(url, sha256, `node-${NODE_VERSION}-${platform}.exe`), join(folder, "node.exe"));
    return;
  }
  const archive = await download(url, sha256);
  const unpacked = join(cache, `node-${platform}`);
  // Only the program: the rest of the archive holds links, which Windows may not make.
  const inside = `${path.replace(/\.tar\.gz$/, "")}/bin/node`;
  unpack(archive, unpacked, inside);
  copyFileSync(join(unpacked, inside), join(folder, "node"));
  chmodSync(join(folder, "node"), 0o755);
}

/** The files in a package from npm, each with its SHA-256. */
export function packed(tgz) {
  const tar = gunzipSync(tgz);
  const files = new Map();
  let long;
  for (let at = 0; at + 512 <= tar.length && tar[at]; ) {
    const field = (from, length) => tar.toString("utf8", at + from, at + from + length).replace(/\0[\s\S]*$/, "");
    const size = Number.parseInt(field(124, 12), 8);
    const kind = field(156, 1);
    const bytes = tar.subarray(at + 512, at + 512 + size);
    // A name of more than 100 letters stands in an entry of its own before the file.
    if (kind === "x") long = /\d+ path=([^\n]*)\n/.exec(bytes.toString("utf8"))?.[1];
    else if (kind !== "g") {
      const name = long ?? [field(345, 155), field(0, 100)].filter(Boolean).join("/");
      if (kind === "0" || kind === "") files.set(name.replace(/^[^/]+\//, ""), sum(bytes));
      long = undefined;
    }
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

/** Throws unless `folder` holds exactly the published files: none changed, none missing and none added. */
export function compare(folder, published) {
  const here = readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => relative(folder, join(entry.parentPath, entry.name)).replaceAll("\\", "/")).filter((path) => !path.startsWith("node_modules/"));
  const wrong = [...here.filter((path) => published.get(path) !== sum(readFileSync(join(folder, path)))), ...[...published.keys()].filter((path) => !here.includes(path))];
  if (wrong.length) throw new Error(`${folder} is not the package that was published. Not the same: ${wrong.slice(0, 5).join(", ")}${wrong.length > 5 ? ` and ${wrong.length - 5} more` : ""}. Run npm ci.`);
}

/** Checks an installed package file by file against the one on npm, which has to be the one package-lock.json names. */
export async function asPublished(root, name) {
  const { resolved, integrity } = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8")).packages[`node_modules/${name}`];
  compare(join(root, "node_modules", name), packed(readFileSync(await download(resolved, integrity))));
}
