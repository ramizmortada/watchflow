// Downloads the pinned mpv Windows build used by the built-in player and
// places mpv.exe where Tauri expects the sidecar binary:
//   src-tauri/binaries/mpv-x86_64-pc-windows-msvc.exe
//
// Usage: npm run player:fetch-mpv [-- --force]
// The archive is cached in the OS temp directory and its SHA-256 is verified
// on every run. The binary is not committed to git.

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const MPV = {
  tag: "20261210",
  asset: "mpv-x86_64-20261210-git-afd386480c.7z",
  url: "https://github.com/shinchiro/mpv-winbuild-cmake/releases/download/20261210/mpv-x86_64-20261210-git-afd386480c.7z",
  sha256: "F91B579ECBBF620C7DCD4DE100E5A79589FB5EA224E9D2E95C78C792D5EEA63A",
  version: "v0.42.0-269-gafd386480",
};

const force = process.argv.includes("--force");
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const binDir = join(repoRoot, "src-tauri", "binaries");
const dest = join(binDir, "mpv-x86_64-pc-windows-msvc.exe");
const cacheDir = join(tmpdir(), "watchflow-mpv");
const archivePath = join(cacheDir, MPV.asset);
const extractDir = join(cacheDir, "extract");

function fail(message) {
  console.error(`fetch-mpv: ${message}`);
  process.exit(1);
}

function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex").toUpperCase();
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", ...options });
  if (result.error) fail(`${command}: ${result.error.message}`);
  if (result.status !== 0) fail(`${command} exited ${result.status}: ${(result.stderr || result.stdout || "").trim()}`);
  return result;
}

async function download(url, target) {
  console.log(`fetch-mpv: downloading ${MPV.asset} ...`);
  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok || !response.body) fail(`download failed (${response.status}) for ${url}`);
  const temp = `${target}.part`;
  const hash = createHash("sha256");
  const file = createWriteStream(temp);
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      hash.update(value);
      if (!file.write(Buffer.from(value))) {
        await new Promise((ok) => file.once("drain", ok));
      }
    }
  } finally {
    await new Promise((ok) => file.end(ok));
  }
  const actual = hash.digest("hex").toUpperCase();
  if (actual !== MPV.sha256) {
    rmSync(temp, { force: true });
    fail(`SHA-256 mismatch for ${MPV.asset}\n  expected ${MPV.sha256}\n  got      ${actual}`);
  }
  renameSync(temp, target);
}

async function main() {
  if (process.platform !== "win32") {
    fail("the bundled mpv sidecar is currently Windows-only");
  }
  if (existsSync(dest) && !force) {
    console.log(`fetch-mpv: already present at ${dest} (use --force to re-download)`);
    return;
  }

  mkdirSync(cacheDir, { recursive: true });
  if (!existsSync(archivePath) || force) {
    await download(MPV.url, archivePath);
  } else {
    const cached = sha256File(archivePath);
    if (cached !== MPV.sha256) {
      console.warn("fetch-mpv: cached archive hash mismatch, downloading again");
      await download(MPV.url, archivePath);
    }
  }
  if (sha256File(archivePath) !== MPV.sha256) fail("archive SHA-256 verification failed");

  // Windows' built-in bsdtar can read .7z; extract only what the player needs.
  mkdirSync(extractDir, { recursive: true });
  run("tar.exe", ["-xf", archivePath, "-C", extractDir, "mpv.exe"]);
  const extracted = join(extractDir, "mpv.exe");
  if (!existsSync(extracted)) fail("mpv.exe missing from archive");

  mkdirSync(binDir, { recursive: true });
  const staging = `${dest}.part`;
  writeFileSync(staging, readFileSync(extracted));
  if (Math.abs(statSync(staging).size - statSync(extracted).size) !== 0) fail("copied mpv.exe size mismatch");
  renameSync(staging, dest);

  // Ship the GPL notice alongside the binary.
  const license = join(repoRoot, "src-tauri", "mpv-LICENSE.txt");
  if (existsSync(license)) {
    writeFileSync(join(binDir, "mpv-LICENSE.txt"), readFileSync(license));
  }

  const version = run(dest, ["--version"]).stdout.split(/\r?\n/)[0];
  console.log(`fetch-mpv: installed ${dest}`);
  console.log(`fetch-mpv: ${version}`);
}

main().catch((error) => fail(error?.stack || String(error)));
