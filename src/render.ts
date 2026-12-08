// Renders demo.mp4 from a finished session: idle cuts, one gentle camera shot per step, a
// synthetic cursor, a hold on each step's result, and the page framed on a backdrop with captions.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { encoderArgs } from "./encoder.ts";
import { FFMPEG, FPS } from "./config.ts";
import { t } from "./i18n.ts";
import { cameraMoves, cursorPath, holdsBefore, keptSegments, mapTime, outDuration, stepShots, withHolds, type Box, type CameraMove, type Hold, type Segment } from "./plan.ts";

export type RenderOptions = { cut?: boolean; zoom?: boolean; cursor?: boolean; pace?: boolean; frame?: boolean };

/** Seconds each click is preceded by a freeze-frame (pace option). */
export const HOLD = 0.5;
/** Clicks closer together than this cannot be shown separately. */
export const MIN_GAP = 0.25;
/** Seconds the last frame of each step is held so the result can be read. */
export const RESULT_HOLD = 1.0;
/** Camera: zoom in/out and step-to-step pan durations (slow on purpose). */
const CAM = { stay: 1.5, ramp: 0.9, pan: 1.0 };
const BG = "20283A"; // backdrop, RGB hex

type Ev = { t: number; type: string; [k: string]: any };

const FONT = "PingFang SC";

function assTime(t: number) {
  const c = Math.round(Math.max(0, t) * 100);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${Math.floor(c / 360000)}:${p(Math.floor(c / 6000) % 60)}:${p(Math.floor(c / 100) % 60)}.${p(c % 100)}`;
}
const safe = (s: string) => String(s ?? "").replace(/[{}\\\r\n]+/g, " ").trim();

function header(w: number, h: number) {
  const fs1 = Math.round(w / 40), fs2 = Math.round(w / 52);
  return `[Script Info]
ScriptType: v4.00+
PlayResX: ${w}
PlayResY: ${h}
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,${FONT},${fs2},&H00FFFFFF,&H000000FF,&H00202020,&H99000000,0,0,0,0,100,100,0,0,1,1.5,0,7,20,20,20,1
Style: Caption,${FONT},${Math.round(w / 40)},&H00FFFFFF,&H000000FF,&H00000000,&H00000000,1,0,0,0,100,100,0.5,0,1,0,0,5,0,0,0,1
Style: Label,${FONT},${fs2},&H00FFFFFF,&H000000FF,&H30282828,&H00000000,1,0,0,0,100,100,0,0,3,${Math.round(w / 160)},0,1,0,0,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;
}
const line = (start: number, end: number, style: string, text: string, layer = 0) =>
  `Dialogue: ${layer},${assTime(start)},${assTime(end)},${style},,0,0,0,,${text}\n`;

function run(args: string[], cwd: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn(FFMPEG ?? "ffmpeg", args, { cwd, stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    p.stderr.on("data", (d) => (err = (err + d).slice(-4000)));
    p.on("error", (e) => reject(new Error(`cannot run ffmpeg: ${e.message}`)));
    p.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}: ${err.slice(-800)}`))));
  });
}

export async function render(dir: string, opts: RenderOptions = {}) {
  const o = { cut: true, zoom: true, cursor: true, pace: true, frame: true, ...opts };
  const meta = JSON.parse(fs.readFileSync(path.join(dir, "session.json"), "utf8"));
  const W: number = meta.width, H: number = meta.height, origin: number = meta.origin, duration: number = meta.duration;
  const events: Ev[] = fs.readFileSync(path.join(dir, "events.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const activitySrc: number[] = JSON.parse(fs.readFileSync(path.join(dir, "activity.json"), "utf8"));
  const rel = (t: number) => Math.min(duration, Math.max(0, t - origin));

  // 1. Idle cuts. Events count as activity so nothing the agent announced gets cut away.
  const activity = [...activitySrc.map(rel), ...events.map((e) => rel(e.t))];
  const segs: Segment[] = o.cut ? keptSegments(activity, duration) : [{ from: 0, to: duration }];
  const Tc = (t: number) => mapTime(segs, rel(t)); // time on the cut timeline

  // 2. Pacing: freeze before each click (target visible before the press) and at each step's
  // end (the result stays on screen long enough to read).
  const clicks = events.filter((e) => e.type === "click" && e.target);
  // Clicks fired in a burst leave no frame showing their target; only clicks at least MIN_GAP
  // after the previous one get a hold and a cursor.
  const seen = clicks.map((e, i) => i === 0 || e.t - clicks[i - 1].t >= MIN_GAP);
  const tooFast = seen.filter((x) => !x).length;
  const starts = events.filter((e) => e.type === "step.start");
  const ends = events.filter((e) => e.type === "step.end");
  const byFrame = new Map<number, number>();
  if (o.pace) {
    for (const h of holdsBefore(clicks.filter((_, i) => seen[i]).map((e) => Tc(e.t)), HOLD, FPS)) byFrame.set(h.frame, (byFrame.get(h.frame) ?? 0) + h.dur);
    const last = Math.max(0, Math.floor(outDuration(segs) * FPS) - 1);
    for (const e of ends) { const f = Math.min(last, Math.max(0, Math.floor(Tc(e.t) * FPS) - 1)); byFrame.set(f, (byFrame.get(f) ?? 0) + RESULT_HOLD); }
  }
  const holds: Hold[] = [...byFrame].sort((a, b) => a[0] - b[0]).map(([frame, dur]) => ({ frame, at: (frame + 0.5) / FPS, dur }));
  const lead = o.pace ? HOLD : 0;
  const T = (t: number) => withHolds(holds, Tc(t)); // final output time
  const total = outDuration(segs) + holds.reduce((s, h) => s + h.dur, 0);

  // 3. Camera: one shot per step, framing every click target and result of that step.
  const highlights = events.filter((e) => e.type === "highlight" && e.target?.bbox);
  const stepEnd = (st: Ev) => ends.find((e) => e.id === st.id)?.t ?? starts[starts.indexOf(st) + 1]?.t ?? origin + duration;
  const steps = starts.map((st) => {
    const a = st.t, b = stepEnd(st);
    const inStep = (t: number) => t >= a && t <= b + 0.05;
    const boxes = [...clicks.filter((e, i) => seen[i] && inStep(e.t)), ...highlights.filter((e) => inStep(e.t))].map((e) => e.target.bbox as Box);
    return { start: T(a), end: Math.min(total, T(b) + 0.2 + CAM.ramp), boxes };
  });
  const shots = o.zoom ? stepShots(steps) : [];
  const moves = cameraMoves(shots, CAM);

  // 4. Page layer (moves with the camera): the cursor.
  let page = header(W, H);
  if (o.cursor) {
    // macOS-style pointer: black with a white edge and a soft shadow; a click is a light squeeze.
    const sc = (W / 1920) * 150;
    for (const m of cursorPath(clicks.filter((_, i) => seen[i]).map((e) => ({ t: T(e.t), x: e.x, y: e.y })), total, lead)) {
      const [x1, y1, x2, y2] = [m.from.x * W, m.from.y * H, m.to.x * W, m.to.y * H].map((n) => n.toFixed(1));
      const t1 = Math.round((m.moveStart - m.appear) * 1000), t2 = Math.round((m.moveEnd - m.appear) * 1000);
      const press = Math.round((m.moveEnd + 0.05 + lead - m.appear) * 1000);
      page += line(m.appear, m.vanish, "Default",
        `{\\an7\\move(${x1},${y1},${x2},${y2},${t1},${t2})\\fscx${sc.toFixed(0)}\\fscy${sc.toFixed(0)}\\bord1.6\\shad1.2\\blur0.6\\1c&H101010&\\3c&HFFFFFF&\\4c&H000000&\\4a&HA0&\\fad(150,250)\\t(${press - 70},${press + 30},\\fscx${(sc * 0.86).toFixed(0)}\\fscy${(sc * 0.86).toFixed(0)})\\t(${press + 30},${press + 230},\\fscx${sc.toFixed(0)}\\fscy${sc.toFixed(0)})\\p1}m 0 0 l 0 27 7 21 12 32 17 30 12 19 22 18 0 0`, 2);
    }
  }
  // Result labels are not drawn: a tag on the page covers the very thing it points at. The
  // result hold shows the outcome; the label stays in events.jsonl for the report.
  fs.writeFileSync(path.join(dir, "page.ass"), page);

  // 5. Screen layer: the page sits on a dark backdrop with rounded corners and a soft shadow;
  // step captions live in the band below it. Only a failed step gets a red outline.
  const k = W / 1920;
  const even = (n: number) => Math.round(n / 2) * 2;
  const M = o.frame ? even(W * 0.04) : 0;
  const IW = W - 2 * M, IH = o.frame ? even((H * IW) / W) : H;
  const BAND = o.frame ? even(W * 0.075) : 0;
  const CW = W, CH = o.frame ? M + IH + BAND : H;
  const win = { x: M, y: M, w: IW, h: IH }, R = 22 * k;
  let screen = header(CW, CH);
  if (o.frame) {
    const full = `m 0 0 l ${CW} 0 ${CW} ${CH} 0 ${CH}`;
    screen += line(0, total, "Default", `{\\an7\\pos(0,0)\\bord0\\shad0\\1c${bgr(BG)}\\p1}${full} ${rrect(win, R, true)}`, 0);
    screen += line(0, total, "Default", `{\\an7\\pos(0,0)\\bord0\\shad0\\blur${(160 * k).toFixed(0)}\\1c&H6B4A3A&\\alpha&H70&\\iclip(${rrect(win, R)})\\p1}${ellipse(CW * 0.18, CH * 0.12, CW * 0.45, CH * 0.3)}`, 1);
    screen += line(0, total, "Default", `{\\an7\\pos(0,0)\\bord0\\shad0\\blur${(34 * k).toFixed(0)}\\1c&H000000&\\alpha&H60&\\iclip(${rrect(win, R)})\\p1}${rrect({ ...win, y: win.y + 14 * k }, R)}`, 2);
    screen += line(0, total, "Default", `{\\an7\\pos(0,0)\\shad0\\bord${(1.2 * k).toFixed(1)}\\1a&HFF&\\3c&HFFFFFF&\\3a&HC8&\\p1}${rrect(win, R)}`, 3);
  }
  const capAt = o.frame ? `\\an5\\pos(${CW / 2},${M + IH + BAND / 2})` : `\\an2\\pos(${CW / 2},${CH - Math.round(CH / 18)})\\bord0\\3a&HFF&\\4a&H60&\\shad3`;
  const tagOf = (e: Ev, i: number) => (e.ac ? safe(e.ac) : `${i + 1}/${starts.length}`);
  let from = 0;
  starts.forEach((e, i) => {
    const t = Math.max(T(e.t), from);
    const next = starts[i + 1] ? T(starts[i + 1].t) : total;
    const fail = ends.find((x) => x.id === e.id && x.result === "fail" && !x.implicit);
    const ft = fail ? T(fail.t) - RESULT_HOLD : Infinity;
    if (Math.min(next, ft) > t) screen += line(t, Math.min(next, ft), "Caption", `{${capAt}\\fad(250,${ft < next ? 0 : 250})\\c&HD9C2A6&}${tagOf(e, i)}{\\c&HFFFFFF&}   ${safe(e.title)}`, 5);
    from = next;
    if (fail) {
      const fe = Math.max(next, ft + 2.5);
      screen += line(ft, Math.min(total, fe), "Caption", `{${capAt}\\fad(150,250)\\c&H6B6BFF&}${t.failCaption} · ${tagOf(e, i)}{\\c&HFFFFFF&}   ${safe(e.title)}`, 5);
      const ring = o.frame ? rrect({ x: win.x - 3 * k, y: win.y - 3 * k, w: win.w + 6 * k, h: win.h + 6 * k }, R + 3 * k) : `m 0 0 l ${CW} 0 ${CW} ${CH} 0 ${CH}`;
      screen += line(ft, Math.min(total, ft + 2.5), "Default", `{\\an7\\pos(0,0)\\shad0\\bord${(5 * k).toFixed(1)}\\blur${(2 * k).toFixed(1)}\\1a&HFF&\\3c&H5050F0&\\fad(150,400)\\p1}${ring}`, 6);
      from = fe;
    }
  });
  fs.writeFileSync(path.join(dir, "screen.ass"), screen);

  // 6. Filter graph: cut → holds → page layer → camera → frame on backdrop → screen layer.
  const ease = (m: CameraMove) => { const u = `clip((in_time-${m.t.toFixed(3)})/${m.d.toFixed(3)},0,1)`; return `(${u})*(${u})*(3-2*(${u}))`; };
  const expr = (key: "dz" | "dx" | "dy", base: string) => base + moves.map((m) => (Math.abs(m[key]) > 1e-4 ? `+${m[key].toFixed(4)}*${ease(m)}` : "")).join("");
  const z = expr("dz", "1"), cx = expr("dx", "0.5"), cy = expr("dy", "0.5");
  const chain: string[] = [];
  if (segs.length > 1 || segs[0].from > 0 || segs[0].to < duration) {
    chain.push(`select='${segs.map((s) => `between(t,${s.from.toFixed(3)},${s.to.toFixed(3)})`).join("+")}'`, `setpts=N/${FPS}/TB`);
  }
  if (holds.length) {
    // Insert from the last hold backwards so earlier frame indices stay valid.
    for (const h of [...holds].reverse()) chain.push(`loop=loop=${Math.round(h.dur * FPS)}:size=1:start=${h.frame}`);
    chain.push(`setpts=N/${FPS}/TB`);
  }
  chain.push("subtitles=page.ass");
  if (moves.length) {
    chain.push(`zoompan=z='${z}':x='max(0,min(iw-iw/zoom,iw*(${cx})-iw/zoom/2))':y='max(0,min(ih-ih/zoom,ih*(${cy})-ih/zoom/2))':d=1:s=${W}x${H}:fps=${FPS}`);
  }
  if (o.frame) chain.push(`scale=${IW}:${IH}:flags=lanczos`, `pad=${CW}:${CH}:${M}:${M}:color=0x${BG}`);
  chain.push("subtitles=screen.ass", "format=yuv420p");
  fs.writeFileSync(path.join(dir, "filter.txt"), `[0:v]${chain.join(",")}[v]`);

  // Where each step lands in demo.mp4, for the review report's jump buttons.
  fs.writeFileSync(path.join(dir, "timeline.json"), JSON.stringify({
    demoSeconds: +total.toFixed(2),
    steps: starts.map((st) => ({ id: st.id, start: +T(st.t).toFixed(2), end: +Math.min(total, T(stepEnd(st))).toFixed(2) })),
  }, null, 2));

  await run(["-hide_banner", "-loglevel", "error", "-y", "-i", "source.mp4", "-/filter_complex", "filter.txt", "-map", "[v]", "-r", String(FPS), ...encoderArgs(), "-movflags", "+faststart", "demo.mp4"], dir);

  return {
    demo: path.join(dir, "demo.mp4"),
    sourceSeconds: +duration.toFixed(2),
    demoSeconds: +total.toFixed(2),
    cuts: segs.length - 1,
    holds: holds.length,
    shots: shots.length,
    clicks: clicks.length,
    steps: starts.length,
    ...(tooFast ? { warning: `${tooFast} click(s) happened before the page repainted, so the video cannot show them. When recording a demo, wait ~600ms after each action.` } : {}),
  };
}

const bgr = (hex: string) => `&H${hex.slice(4, 6)}${hex.slice(2, 4)}${hex.slice(0, 2)}&`;
const f1 = (n: number) => n.toFixed(1);

/** Rounded rectangle as an ASS drawing; `ccw` reverses the winding so it cuts a hole. */
function rrect(b: { x: number; y: number; w: number; h: number }, r: number, ccw = false) {
  const { x, y, w, h } = b, c = r * 0.5523;
  if (!ccw) return `m ${f1(x + r)} ${f1(y)} l ${f1(x + w - r)} ${f1(y)} b ${f1(x + w - r + c)} ${f1(y)} ${f1(x + w)} ${f1(y + r - c)} ${f1(x + w)} ${f1(y + r)} l ${f1(x + w)} ${f1(y + h - r)} b ${f1(x + w)} ${f1(y + h - r + c)} ${f1(x + w - r + c)} ${f1(y + h)} ${f1(x + w - r)} ${f1(y + h)} l ${f1(x + r)} ${f1(y + h)} b ${f1(x + r - c)} ${f1(y + h)} ${f1(x)} ${f1(y + h - r + c)} ${f1(x)} ${f1(y + h - r)} l ${f1(x)} ${f1(y + r)} b ${f1(x)} ${f1(y + r - c)} ${f1(x + r - c)} ${f1(y)} ${f1(x + r)} ${f1(y)}`;
  return `m ${f1(x + r)} ${f1(y)} b ${f1(x + r - c)} ${f1(y)} ${f1(x)} ${f1(y + r - c)} ${f1(x)} ${f1(y + r)} l ${f1(x)} ${f1(y + h - r)} b ${f1(x)} ${f1(y + h - r + c)} ${f1(x + r - c)} ${f1(y + h)} ${f1(x + r)} ${f1(y + h)} l ${f1(x + w - r)} ${f1(y + h)} b ${f1(x + w - r + c)} ${f1(y + h)} ${f1(x + w)} ${f1(y + h - r + c)} ${f1(x + w)} ${f1(y + h - r)} l ${f1(x + w)} ${f1(y + r)} b ${f1(x + w)} ${f1(y + r - c)} ${f1(x + w - r + c)} ${f1(y)} ${f1(x + w - r)} ${f1(y)} l ${f1(x + r)} ${f1(y)}`;
}

function ellipse(cx: number, cy: number, rx: number, ry: number) {
  const a = rx * 0.5523, b = ry * 0.5523;
  return `m ${f1(cx - rx)} ${f1(cy)} b ${f1(cx - rx)} ${f1(cy - b)} ${f1(cx - a)} ${f1(cy - ry)} ${f1(cx)} ${f1(cy - ry)} b ${f1(cx + a)} ${f1(cy - ry)} ${f1(cx + rx)} ${f1(cy - b)} ${f1(cx + rx)} ${f1(cy)} b ${f1(cx + rx)} ${f1(cy + b)} ${f1(cx + a)} ${f1(cy + ry)} ${f1(cx)} ${f1(cy + ry)} b ${f1(cx - a)} ${f1(cy + ry)} ${f1(cx - rx)} ${f1(cy + b)} ${f1(cx - rx)} ${f1(cy)}`;
}
