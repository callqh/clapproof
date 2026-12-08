// Shared by the CLI and the MCP server: find, start and call the local daemon.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HOME, LOG_FILE, PORT, STATE_FILE } from "./config.ts";

export function state(): { port: number; token: string; pid: number } | null {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, "utf8")); } catch { return null; }
}

export async function call(route: string, body?: unknown, st = state()): Promise<any> {
  if (!st) throw new Error("daemon not running");
  const r = await fetch(`http://127.0.0.1:${st.port}/api/${route}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", "x-clapproof-token": st.token },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await r.json();
  if (!r.ok) throw new Error(data.error ?? `HTTP ${r.status}`);
  return data;
}

export async function alive(): Promise<boolean> {
  try { await call("health"); return true; } catch { return false; }
}

export async function ensureDaemon() {
  if (await alive()) return;
  fs.mkdirSync(HOME, { recursive: true });
  const log = fs.openSync(LOG_FILE, "a");
  const daemon = path.join(path.dirname(fileURLToPath(import.meta.url)), "daemon.ts");
  spawn(process.execPath, [daemon], { detached: true, stdio: ["ignore", log, log], env: process.env }).unref();
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 150));
    if (await alive()) return;
  }
  throw new Error(`daemon did not start on port ${PORT}; see ${LOG_FILE}`);
}

/** Give a just-started daemon a moment to hear from the extension's long poll. */
export async function waitForExtension(ms = 4000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const h = await call("health");
    if (h.extension.connected) return;
    await new Promise((r) => setTimeout(r, 250));
  }
}

