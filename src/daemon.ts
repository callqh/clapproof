// clapproof daemon: owns the recording session. Talks to the browser extension (/ext/*)
// and to the CLI (/api/*). Binds to 127.0.0.1 only.
//   /ext/* requires the x-clapproof-ext header (a web page cannot send a custom header to
//   127.0.0.1 without a CORS preflight, which this server never approves) and rejects any
//   web Origin. The extension has host permission, so it is exempt from CORS.
//   /api/* requires the x-clapproof-token header from ~/.clapproof/daemon.json.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { CfrEncoder } from "./encoder.ts";
import { EXT_TIMEOUT_MS, FFMPEG, FPS, HOME, PORT, SESSIONS_DIR, STATE_FILE } from "./config.ts";
import { render } from "./render.ts";
import { writeReport } from "./report.ts";

type Cmd = { id: string; cmd: string; [k: string]: unknown };
type Step = { id: string; title: string; ac?: string; start: number; end?: number; result?: string; evidence?: string };

interface Session {
  id: string;
  dir: string;
  title: string;
  startedAt: number;
  enc: CfrEncoder;
  events: fs.WriteStream;
  activity: number[];
  steps: Step[];
  target: { tabId: number; url: string; title?: string; viewport?: unknown } | null;
  gaps: { from: number; to?: number; reason: string }[];
  lastFrameAt: number;
}

const token = crypto.randomBytes(16).toString("hex");
let session: Session | null = null;
let extSeen = 0;
let extVersion = "";
const queue: Cmd[] = [];
let pollWaiter: ((cmds: Cmd[]) => void) | null = null;
const pending = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();

const now = () => Date.now() / 1000;
const extConnected = () => Date.now() - extSeen < EXT_TIMEOUT_MS;

function sendToExt(cmd: string, args: Record<string, unknown> = {}, timeoutMs = 8000): Promise<any> {
  const id = crypto.randomUUID();
  const c: Cmd = { id, cmd, ...args };
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`extension did not answer "${cmd}" within ${timeoutMs}ms`)); }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    if (pollWaiter) { const w = pollWaiter; pollWaiter = null; w([c]); } else queue.push(c);
  });
}

function logEvent(e: Record<string, unknown>) {
  if (!session) return;
  session.events.write(JSON.stringify({ t: now(), ...e }) + "\n");
}

function slug(s: string) {
  return s.replace(/[\\/:*?"<>|\s]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "session";
}
function stamp(d = new Date()) {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function summary() {
  if (!session) return null;
  const s = session;
  return {
    id: s.id, dir: s.dir, title: s.title, target: s.target,
    elapsed: +(now() - s.startedAt).toFixed(1),
    videoSeconds: +(s.enc.written / FPS).toFixed(1),
    steps: s.steps.map(({ id, title, result }) => ({ id, title, result })),
    openStep: s.steps.find((x) => x.end === undefined)?.id ?? null,
    gaps: s.gaps,
  };
}

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

async function api(route: string, body: any): Promise<unknown> {
  switch (route) {
    case "health":
      return { ok: true, pid: process.pid, ffmpeg: FFMPEG, extension: { connected: extConnected(), version: extVersion, lastSeen: extSeen ? new Date(extSeen).toISOString() : null }, session: summary() };

    case "start": {
      if (session) throw new HttpError(409, `already recording session ${session.id}; run "clapproof stop" first`);
      if (!FFMPEG) throw new HttpError(500, "ffmpeg not found. Install it (brew install ffmpeg) or set CLAPPROOF_FFMPEG.");
      if (!extConnected()) throw new HttpError(503, "browser extension is not connected. Install extension/ via chrome://extensions → Load unpacked, and make sure the browser is open.");
      const title = String(body.title ?? "Agent recording");
      const id = `${stamp()}-${slug(title)}`;
      const dir = path.resolve(body.out ?? path.join(SESSIONS_DIR, id));
      fs.mkdirSync(path.join(dir, "keyframes"), { recursive: true });
      const s: Session = {
        id, dir, title, startedAt: now(),
        enc: new CfrEncoder(path.join(dir, "source.mp4")),
        events: fs.createWriteStream(path.join(dir, "events.jsonl"), { flags: "a" }),
        activity: [], steps: [], target: null, gaps: [], lastFrameAt: 0,
      };
      session = s;
      try {
        s.target = await sendToExt("attach", { tab: body.tab ?? "active", maxWidth: body.maxWidth ?? 1920 });
      } catch (e) {
        s.events.end();
        session = null;
        throw new HttpError(502, (e as Error).message);
      }
      logEvent({ type: "session.start", title, target: s.target });
      return { session: summary() };
    }

    case "step": {
      const s = requireSession();
      if (body.action === "start") {
        const open = s.steps.find((x) => x.end === undefined);
        if (open) { open.end = now(); open.result ??= "unknown"; logEvent({ type: "step.end", id: open.id, result: open.result, implicit: true }); }
        const step: Step = { id: `s${s.steps.length + 1}`, title: String(body.title ?? ""), ac: body.ac, start: now() };
        s.steps.push(step);
        logEvent({ type: "step.start", id: step.id, title: step.title, ac: step.ac });
        return { step };
      }
      if (body.action === "end") {
        const step = s.steps.findLast((x) => x.end === undefined);
        if (!step) throw new HttpError(409, "no open step; run \"clapproof step start\" first");
        step.end = now();
        step.result = ["pass", "fail", "unknown"].includes(body.result) ? body.result : "unknown";
        step.evidence = body.evidence ? String(body.evidence) : undefined;
        const keyframe = saveKeyframe(s, step.id);
        logEvent({ type: "step.end", id: step.id, result: step.result, evidence: step.evidence, keyframe });
        return { step, keyframe };
      }
      throw new HttpError(400, "step action must be start or end");
    }

    case "highlight": {
      const s = requireSession();
      let target: unknown = null;
      if (body.selector) target = await sendToExt("locate", { selector: body.selector });
      logEvent({ type: "highlight", selector: body.selector, label: body.label, target });
      return { target };
    }

    case "note": {
      requireSession();
      logEvent({ type: "note", text: String(body.text ?? "") });
      return { ok: true };
    }

    case "target": {
      const s = requireSession();
      s.target = await sendToExt("retarget", { tab: body.tab });
      logEvent({ type: "target", target: s.target });
      return { target: s.target };
    }

    case "stop": {
      const s = requireSession();
      try { await sendToExt("detach", {}, 4000); } catch { /* extension gone; keep what we have */ }
      const open = s.steps.find((x) => x.end === undefined);
      if (open) { open.end = now(); open.result ??= "unknown"; logEvent({ type: "step.end", id: open.id, result: open.result, implicit: true }); }
      const stoppedAt = now();
      logEvent({ type: "session.stop" });
      const video = await s.enc.finish(stoppedAt);
      await new Promise((r) => s.events.end(r));
      const meta = {
        id: s.id, title: s.title, startedAt: s.startedAt, stoppedAt,
        origin: s.enc.origin, fps: FPS, width: s.enc.width, height: s.enc.height,
        frames: video.frames, duration: video.duration, target: s.target, steps: s.steps, gaps: s.gaps,
        ffmpegExit: video.code, ffmpegError: video.code ? s.enc.stderr : undefined,
      };
      fs.writeFileSync(path.join(s.dir, "session.json"), JSON.stringify(meta, null, 2));
      fs.writeFileSync(path.join(s.dir, "activity.json"), JSON.stringify(s.activity.map((t) => +t.toFixed(3))));
      session = null;
      if (!video.frames) throw new HttpError(500, `no frames were captured; session kept at ${s.dir}`);
      if (video.code) throw new HttpError(500, `encoder failed (${video.code}): ${s.enc.stderr.slice(-400)}`);
      const out: Record<string, unknown> = { dir: s.dir, source: path.join(s.dir, "source.mp4"), duration: +video.duration.toFixed(2), steps: s.steps.length };
      if (body.render) out.render = await render(s.dir, body.renderOptions ?? {});
      out.report = writeReport(s.dir);
      return out;
    }

    case "render": {
      const dir = path.resolve(String(body.dir));
      const r = await render(dir, body.options ?? {});
      return { ...r, report: writeReport(dir) };
    }
    case "report":
      return { report: writeReport(path.resolve(String(body.dir))) };

    case "shutdown":
      setTimeout(() => process.exit(0), 50);
      return { ok: true };
  }
  throw new HttpError(404, `unknown api ${route}`);
}

function requireSession(): Session {
  if (!session) throw new HttpError(409, "not recording; run \"clapproof start\" first");
  return session;
}

let lastFrame: Buffer | null = null;
function saveKeyframe(s: Session, name: string): string | null {
  if (!lastFrame) return null;
  const file = path.join(s.dir, "keyframes", `${name}.jpg`);
  fs.writeFileSync(file, lastFrame);
  return path.relative(s.dir, file);
}

function ext(route: string, body: any, url: URL): unknown {
  extSeen = Date.now();
  switch (route) {
    case "frame": {
      if (!session || typeof body.data !== "string") return "ignored";
      const buf = Buffer.from(body.data, "base64");
      const ts = Number(body.ts) || now();
      const s = session;
      const openGap = s.gaps.at(-1);
      if (openGap && openGap.to === undefined) openGap.to = ts; // capture resumed (e.g. after retarget)
      s.lastFrameAt = ts;
      s.activity.push(ts);
      lastFrame = buf;
      s.enc.push(buf, ts);
      return "ok";
    }
    case "event": {
      if (body.kind === "dom") logEvent({ ...body, kind: undefined, type: body.type ?? "dom" });
      else if (body.kind === "capture_lost") { session?.gaps.push({ from: now(), reason: String(body.reason) }); logEvent({ type: "capture_lost", reason: body.reason }); }
      else logEvent({ type: body.kind, ...body, kind: undefined });
      return "ok";
    }
    case "reply": {
      const p = pending.get(body.id);
      if (p) {
        clearTimeout(p.timer);
        pending.delete(body.id);
        body.ok ? p.resolve(body.result) : p.reject(new Error(body.error));
      }
      return "ok";
    }
  }
  extVersion = url.searchParams.get("v") ?? extVersion;
  return null;
}

function readBody(req: http.IncomingMessage): Promise<any> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString();
      try { resolve(raw ? JSON.parse(raw) : {}); } catch { reject(new HttpError(400, "invalid JSON")); }
    });
    req.on("error", reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const [, scope, route] = url.pathname.split("/");
  const json = (status: number, data: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(data)); };
  try {
    if (scope === "ext") {
      const origin = String(req.headers.origin ?? "");
      if (req.headers["x-clapproof-ext"] !== "1" || (origin && !origin.startsWith("chrome-extension://"))) return json(403, { error: "extension only" });
      if (route === "poll") {
        extSeen = Date.now();
        extVersion = url.searchParams.get("v") ?? extVersion;
        if (queue.length) return json(200, queue.splice(0));
        const timer = setTimeout(() => { if (pollWaiter === waiter) pollWaiter = null; json(200, []); }, 20_000);
        const waiter = (cmds: Cmd[]) => { clearTimeout(timer); json(200, cmds); };
        if (pollWaiter) pollWaiter([]); // only one poller at a time; release the stale one
        pollWaiter = waiter;
        req.on("close", () => { if (pollWaiter === waiter) { pollWaiter = null; clearTimeout(timer); } });
        return;
      }
      return json(200, ext(route, await readBody(req), url));
    }
    if (scope === "api") {
      if (req.headers["x-clapproof-token"] !== token) return json(401, { error: "bad token" });
      return json(200, await api(route, req.method === "POST" ? await readBody(req) : {}));
    }
    json(404, { error: "not found" });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    json(status, { error: (e as Error).message });
  }
});

// Fill constant-rate slots while the page is static (screencast sends no frames then).
setInterval(() => { if (session) session.enc.flushTo(now()); }, 500).unref();

fs.mkdirSync(HOME, { recursive: true });
server.on("error", (e) => { console.error(`daemon failed: ${e.message}`); process.exit(1); });
server.listen(PORT, "127.0.0.1", () => {
  fs.writeFileSync(STATE_FILE, JSON.stringify({ pid: process.pid, port: PORT, token, startedAt: new Date().toISOString() }), { mode: 0o600 });
  console.log(`clapproof daemon on 127.0.0.1:${PORT} (pid ${process.pid})`);
});
const cleanup = () => { try { const st = JSON.parse(fs.readFileSync(STATE_FILE, "utf8")); if (st.pid === process.pid) fs.unlinkSync(STATE_FILE); } catch {} process.exit(0); };
process.on("SIGTERM", cleanup);
process.on("SIGINT", cleanup);
