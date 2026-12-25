// Tauri bundles `target/release/watchflow_thumb.dll` as a resource even in dev,
// so the release DLL must exist before the app's build script runs. The build
// cache gets cleaned when it grows too large, which deletes that DLL; build it
// on demand instead of relying on it being left over from a previous build.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dllName = process.platform === "win32" ? "watchflow_thumb.dll" : "libwatchflow_thumb.dll";
const dllPath = path.join(root, "src-tauri", "target", "release", dllName);

if (!existsSync(dllPath)) {
  console.log("watchflow_thumb.dll is missing — building it once (release)...");
  const result = spawnSync(
    "cargo",
    [
      "build",
      "--manifest-path",
      path.join(root, "src-tauri", "Cargo.toml"),
      "-p",
      "watchflow_thumb",
      "--release",
    ],
    { stdio: "inherit" },
  );
  if (result.status !== 0 || !existsSync(dllPath)) {
    console.error("Failed to build watchflow_thumb.dll.");
    process.exit(1);
  }
}
