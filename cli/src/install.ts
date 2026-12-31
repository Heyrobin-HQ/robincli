/**
 * The single-file install: the `heyrobin` that install.ps1 and install.sh put on the PATH (see scripts/release.mjs).
 * It is Node's own binary with this CLI inside, and it updates itself from the place it was installed from: it reads
 * latest.json there, downloads the new file, checks its SHA-256 and size, then swaps the file in place.
 */
import { createHash } from "node:crypto";
import { rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isSea } from "node:sea";
import { gunzipSync } from "node:zlib";
import type { Io } from "./io.ts";
import { CliError, EXIT } from "./output.ts";

declare const __HEYROBIN_DOWNLOAD_BASE__: string | undefined;

/** Where this file came from and updates from, written in when the file is built; null when Node runs the CLI. */
export const DOWNLOAD_BASE: string | null = typeof __HEYROBIN_DOWNLOAD_BASE__ === "string" ? __HEYROBIN_DOWNLOAD_BASE__ : null;

/** True for the single-file heyrobin, false for the npm package and for `node bin/heyrobin.ts`. */
export function fileInstall(): boolean {
  return DOWNLOAD_BASE !== null && isSea();
}

/** The name of this machine's file in a release, such as windows-x64; null for a machine with none. */
export function target(platform: NodeJS.Platform, arch: string): string | null {
  const os = platform === "win32" ? "windows" : platform === "darwin" ? "darwin" : platform === "linux" ? "linux" : null;
  const cpu = arch === "x64" || arch === "arm64" ? arch : null;
  return os && cpu ? `${os}-${cpu}` : null;
}

export interface Release {
  version: string;
  file: string;
  sha256: string;
  size: number;
}

const VERSION_SHAPE = /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[0-9A-Za-z.]{1,40})?$/;

const FILE_SHAPE = /^heyrobin-[a-z0-9-]{1,40}\.gz$/;

/** This machine's entry in latest.json, or null when the manifest or the entry isn't shaped as a release writes it. */
export function readManifest(body: unknown, name: string, fileShape = FILE_SHAPE): Release | null {
  if (!body || typeof body !== "object") return null;
  const { version, files } = body as { version?: unknown; files?: unknown };
  if (typeof version !== "string" || !VERSION_SHAPE.test(version) || !files || typeof files !== "object") return null;
  const entry = (files as Record<string, unknown>)[name];
  if (!entry || typeof entry !== "object") return null;
  const { file, sha256, size } = entry as { file?: unknown; sha256?: unknown; size?: unknown };
  if (typeof file !== "string" || !fileShape.test(file)) return null;
  if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256)) return null;
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size <= 0) return null;
  return { version, file, sha256, size };
}

/** The latest release for this machine, or null when the place it updates from doesn't answer with one. */
export async function latestRelease(io: Io, base: string, name: string, fileShape = FILE_SHAPE): Promise<Release | null> {
  try {
    const response = await io.fetch(`${base}/latest.json`, { headers: { accept: "application/json", "user-agent": "heyrobin-cli" }, signal: AbortSignal.timeout(5_000) });
    if (!response.ok) return null;
    return readManifest(await response.json(), name, fileShape);
  } catch {
    return null;
  }
}

/**
 * Downloads a release and puts it where `exePath` is. Nothing changes unless the download has the size and SHA-256
 * that latest.json gives. Windows can't overwrite a running program but can rename it, so the running file moves
 * aside to heyrobin.exe.old, which the next start removes.
 */
export async function installRelease(io: Io, base: string, release: Release, exePath: string): Promise<void> {
  const response = await io.fetch(`${base}/${release.version}/${release.file}`, { headers: { "user-agent": "heyrobin-cli" }, signal: AbortSignal.timeout(15 * 60_000) });
  if (!response.ok) throw new CliError(`The download answered ${response.status}, so nothing was changed.`, EXIT.failed);
  const packed = Buffer.from(await response.arrayBuffer());
  const digest = createHash("sha256").update(packed).digest("hex");
  if (packed.length !== release.size || digest !== release.sha256) {
    throw new CliError("The download doesn't match the SHA-256 and size the release gives, so nothing was changed.", EXIT.failed);
  }
  const binary = gunzipSync(packed, { maxOutputLength: 512 * 1024 * 1024 });
  const fresh = join(dirname(exePath), `.heyrobin-update-${process.pid}`);
  try {
    await writeFile(fresh, binary, { mode: 0o755 });
    if (io.platform === "win32") {
      const old = `${exePath}.old`;
      await rm(old, { force: true }).catch(() => {
        throw new CliError(`${old} is still in use. Close the other robin windows and run robin update again.`, EXIT.failed);
      });
      await rename(exePath, old);
      await rename(fresh, exePath).catch(async (error: unknown) => {
        await rename(old, exePath).catch(() => undefined);
        throw error;
      });
    } else {
      await rename(fresh, exePath);
    }
  } catch (error) {
    if (error instanceof CliError) throw error;
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EACCES" || code === "EPERM") {
      throw new CliError(`HeyRobin can't replace itself in ${dirname(exePath)}. Run the install line again.`, EXIT.failed);
    }
    throw error;
  } finally {
    await rm(fresh, { force: true }).catch(() => undefined);
  }
}
