// Pure planning: idle cuts, time remapping, zoom shots, cursor path. All times in seconds.
// Coordinates are normalized to the recorded viewport (0..1).

export type Box = { x: number; y: number; w: number; h: number };
export type Segment = { from: number; to: number };
export type Focus = { t: number; x: number; y: number; bbox?: Box; hold?: number; kind: "click" | "highlight" | "focus" };
export type Shot = { start: number; end: number; x: number; y: number; mag: number };

export const IDLE = { gap: 1.5, keepAfter: 0.8, keepBefore: 0.4 };

/** Keep everything except the middle of quiet stretches (no new frames and no events). */
export function keptSegments(activity: number[], duration: number, opt = IDLE): Segment[] {
  const pts = [0, ...activity.filter((t) => t > 0 && t < duration).sort((a, b) => a - b), duration];
  const segs: Segment[] = [];
  let from = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    if (b - a > opt.gap) {
      const cutFrom = a + opt.keepAfter, cutTo = b - opt.keepBefore;
      if (cutTo - cutFrom > 0.1) {
        if (cutFrom > from) segs.push({ from, to: cutFrom });
        from = cutTo;
      }
    }
  }
  if (duration > from) segs.push({ from, to: duration });
  return segs;
}

export function outDuration(segs: Segment[]) {
  return segs.reduce((s, x) => s + (x.to - x.from), 0);
}

/** Map a source time onto the cut timeline. Times inside a cut land on the cut point. */
export function mapTime(segs: Segment[], t: number): number {
  let acc = 0;
  for (const s of segs) {
    if (t < s.from) return acc;
    if (t <= s.to) return acc + (t - s.from);
    acc += s.to - s.from;
  }
  return acc;
}

/** Zoom so the target region (with context around it) fills a comfortable share of the frame. */
export function magnification(f: Focus, base = 1.7): number {
  if (!f.bbox) return base;
  const regionW = Math.max(f.bbox.w * 3, 0.32);
  const regionH = Math.max(f.bbox.h * 4, 0.32);
  return Math.min(2.2, Math.max(1.3, Math.min(1 / regionW, 1 / regionH)));
}

function center(f: Focus) {
  return f.bbox ? { x: f.bbox.x + f.bbox.w / 2, y: f.bbox.y + f.bbox.h / 2 } : { x: f.x, y: f.y };
}

/**
 * Nearby follow-up clicks extend the current shot. A distant click
 * hands over to a new shot (the camera pans), unless it comes within 0.8s of the shot
 * starting, which would whip the camera back and forth.
 */
export function planShots(foci: Focus[], duration: number): Shot[] {
  const shots: Shot[] = [];
  for (const f of [...foci].sort((a, b) => a.t - b.t)) {
    if (!(f.t >= 0 && f.t < duration)) continue;
    const c = center(f);
    const hold = f.hold ?? 2.3;
    const last = shots.at(-1);
    if (last) {
      const distance = Math.hypot(last.x - c.x, last.y - c.y);
      if (f.t < last.end + 0.6 && distance < 0.18) { last.end = Math.min(f.t + Math.max(1.8, hold - 0.5), duration); continue; }
      if (f.t < last.end + 1.0) {
        if (f.t < last.start + 0.8) continue;
        last.end = Math.max(last.start + 0.7, f.t - 0.2);
      }
    }
    const start = Math.max(f.t - 0.45, 0);
    const end = Math.min(f.t + hold, duration);
    if (end - start >= 0.7) shots.push({ start, end, x: clamp01(c.x), y: clamp01(c.y), mag: magnification(f) });
  }
  return shots;
}

export type CameraMove = { t: number; d: number; dz: number; dx: number; dy: number };
export const CAMERA = { stay: 2.5, ramp: 0.6, pan: 0.7 };

/**
 * Turn shots into a camera path made of eased moves. Shots closer than `stay` seconds are
 * chained: the camera pans/rezooms straight to the next target instead of dipping back to
 * the full view in between. Value at time t = start + Σ delta·smoothstep((t − move.t)/move.d).
 */
export function cameraMoves(shots: Shot[], opt = CAMERA): CameraMove[] {
  const moves: CameraMove[] = [];
  let cur = { z: 1, x: 0.5, y: 0.5 };
  let free = 0; // earliest time the next move may start
  const go = (t: number, d: number, to: { z: number; x: number; y: number }) => {
    const start = Math.max(t, free);
    moves.push({ t: start, d, dz: to.z - cur.z, dx: to.x - cur.x, dy: to.y - cur.y });
    cur = to;
    free = start + d;
  };
  const sorted = [...shots].sort((a, b) => a.start - b.start);
  sorted.forEach((s, i) => {
    const target = { z: s.mag, x: s.x, y: s.y };
    go(s.start, cur.z === 1 ? opt.ramp : opt.pan, target);
    const next = sorted[i + 1];
    if (!next || next.start - s.end >= opt.stay) go(Math.max(free, s.end - opt.ramp), opt.ramp, { z: 1, x: 0.5, y: 0.5 });
  });
  return moves;
}

/** Camera value (zoom or center) at time t; mirrors the ffmpeg expression built from the moves. */
export function cameraAt(moves: CameraMove[], t: number, key: "dz" | "dx" | "dy", base: number) {
  return moves.reduce((v, m) => {
    const u = Math.min(1, Math.max(0, (t - m.t) / m.d));
    return v + m[key] * u * u * (3 - 2 * u);
  }, base);
}

/**
 * Freeze-frames inserted just before each click (on the cut timeline) so viewers can see the
 * target before it is pressed. `at` is the cut-timeline time of the frozen frame.
 */
export type Hold = { at: number; frame: number; dur: number };
export function holdsBefore(clickTimes: number[], dur: number, fps: number): Hold[] {
  const frames = [...new Set(clickTimes.map((t) => Math.max(0, Math.floor(t * fps) - 1)))].sort((a, b) => a - b);
  return frames.map((frame) => ({ frame, at: (frame + 0.5) / fps, dur }));
}

/** Map a cut-timeline time onto the final timeline that contains the holds. */
export function withHolds(holds: Hold[], t: number) {
  return t + holds.reduce((s, h) => (h.at < t ? s + h.dur : s), 0);
}

export type CursorMove = { appear: number; moveStart: number; moveEnd: number; vanish: number; from: { x: number; y: number }; to: { x: number; y: number }; click: boolean };

/**
 * The agent has no real mouse: glide a synthetic cursor onto each click point. `lead` is how
 * long before the press the cursor should already be resting on the target (the hold).
 */
export function cursorPath(clicks: { t: number; x: number; y: number }[], duration: number, lead = 0): CursorMove[] {
  const out: CursorMove[] = [];
  let prev: { x: number; y: number; t: number } | null = null;
  const sorted = [...clicks].sort((a, b) => a.t - b.t);
  sorted.forEach((c, i) => {
    const next = sorted[i + 1];
    const arrive = c.t - lead; // cursor lands here, then rests until the press at c.t
    const near = prev && arrive - prev.t < 4;
    const from = near ? { x: prev!.x, y: prev!.y } : { x: c.x + 0.06, y: c.y + 0.08 };
    const appear = Math.max(0, near ? Math.max(prev!.t, arrive - 0.7) : arrive - 0.7);
    out.push({
      appear,
      moveStart: Math.max(appear, arrive - 0.55),
      moveEnd: Math.max(appear, arrive - 0.05),
      vanish: Math.min(duration, next && next.t - lead - c.t < 4 ? Math.max(c.t + 0.1, next.t - lead - 0.7) : c.t + 1.4),
      from, to: { x: c.x, y: c.y }, click: true,
    });
    prev = { ...c };
  });
  return out.filter((m) => m.vanish > m.appear);
}

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

/**
 * One shot per step: frame everything the step touches (click targets, results) with a
 * modest zoom, held for the whole step. Steps whose actions span most of the page stay wide.
 */
export function stepShots(steps: { start: number; end: number; boxes: Box[] }[], opt = { pad: 0.12, maxMag: 1.4, minMag: 1.12 }): Shot[] {
  const shots: Shot[] = [];
  for (const s of steps) {
    if (!s.boxes.length || !(s.end > s.start)) continue;
    const x0 = Math.min(...s.boxes.map((b) => b.x)) - opt.pad, y0 = Math.min(...s.boxes.map((b) => b.y)) - opt.pad;
    const x1 = Math.max(...s.boxes.map((b) => b.x + b.w)) + opt.pad, y1 = Math.max(...s.boxes.map((b) => b.y + b.h)) + opt.pad;
    const mag = Math.min(opt.maxMag, 1 / (x1 - x0), 1 / (y1 - y0));
    if (mag < opt.minMag) continue;
    shots.push({ start: s.start, end: s.end, x: clamp01((x0 + x1) / 2), y: clamp01((y0 + y1) / 2), mag });
  }
  return shots;
}
