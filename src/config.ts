import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const HOME = process.env.CLAPPROOF_HOME ?? path.join(os.homedir(), ".clapproof");
export const STATE_FILE = path.join(HOME, "daemon.json");
export const LOG_FILE = path.join(HOME, "daemon.log");
export const PORT = Number(process.env.CLAPPROOF_PORT ?? 47800);
export const SESSIONS_DIR = process.env.CLAPPROOF_SESSIONS ?? path.join(os.homedir(), "Movies", "Clapproof");
export const FPS = 30;
/** An extension that has polled within this window counts as connected. */
export const EXT_TIMEOUT_MS = 25_000;

/**
 * ffmpeg binary. The daemon may be launched from an environment without Homebrew on PATH
 * (e.g. a browser automation runtime), so also look in the usual install locations.
 */
export const FFMPEG: string | null = (() => {
  if (process.env.CLAPPROOF_FFMPEG) return process.env.CLAPPROOF_FFMPEG;
  const dirs = [...(process.env.PATH ?? "").split(path.delimiter), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"];
  for (const d of dirs) {
    const f = path.join(d, "ffmpeg");
    try { fs.accessSync(f, fs.constants.X_OK); return f; } catch { /* next */ }
  }
  return null;
})();
