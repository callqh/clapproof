import { test } from "node:test";
import assert from "node:assert/strict";
import { cursorPath, keptSegments, magnification, mapTime, outDuration, planShots } from "../src/plan.ts";
import { jpegSize } from "../src/encoder.ts";

test("quiet stretch is compressed, activity kept", () => {
  const segs = keptSegments([0.5, 1, 1.2, 8, 8.3], 10);
  assert.deepEqual(segs.map((s) => [+s.from.toFixed(3), +s.to.toFixed(3)]), [[0, 2], [7.6, 9.1], [9.6, 10]]);
  assert.ok(Math.abs(outDuration(segs) - (2 + 1.5 + 0.4)) < 1e-9);
});

test("no activity means one segment trimmed only at long idle", () => {
  assert.deepEqual(keptSegments([], 1), [{ from: 0, to: 1 }]);
});

test("mapTime shifts later events and snaps times inside a cut", () => {
  const segs = [{ from: 0, to: 2 }, { from: 7, to: 10 }];
  assert.equal(mapTime(segs, 1), 1);
  assert.equal(mapTime(segs, 5), 2);
  assert.equal(mapTime(segs, 8), 3);
  assert.equal(mapTime(segs, 99), 5);
});

test("small targets zoom more than large ones, within bounds", () => {
  const small = magnification({ t: 0, x: 0, y: 0, kind: "click", bbox: { x: 0.1, y: 0.1, w: 0.05, h: 0.03 } });
  const large = magnification({ t: 0, x: 0, y: 0, kind: "click", bbox: { x: 0, y: 0, w: 0.6, h: 0.5 } });
  assert.ok(small > large);
  assert.ok(small <= 2.2 && large >= 1.3);
});

test("nearby clicks merge and shot is centered on the target box", () => {
  const f = (t: number, x: number) => ({ t, x, y: 0.5, kind: "click" as const, bbox: { x: x - 0.02, y: 0.48, w: 0.04, h: 0.04 } });
  const shots = planShots([f(1, 0.3), f(2, 0.32), f(8, 0.9)], 20);
  assert.equal(shots.length, 2);
  assert.ok(Math.abs(shots[0].x - 0.3) < 1e-9);
  assert.ok(shots[0].end > 3.5);
});

test("distant click pans to a new shot, but not right after a shot starts", () => {
  const f = (t: number, x: number) => ({ t, x, y: 0.5, kind: "click" as const });
  const pan = planShots([f(1, 0.2), f(2.2, 0.85)], 20);
  assert.equal(pan.length, 2);
  assert.ok(pan[0].end <= 2.0 + 1e-9 && pan[1].x === 0.85);
  const whip = planShots([f(1, 0.2), f(1.2, 0.85)], 20);
  assert.equal(whip.length, 1);
});

test("cursor glides between consecutive clicks without gaps", () => {
  const m = cursorPath([{ t: 2, x: 0.2, y: 0.2 }, { t: 3, x: 0.6, y: 0.6 }], 10);
  assert.equal(m.length, 2);
  assert.deepEqual(m[1].from, { x: 0.2, y: 0.2 });
  assert.ok(m[0].vanish >= m[1].appear - 1e-9);
  assert.ok(m[1].moveEnd < 3);
});

test("jpegSize reads SOF dimensions", () => {
  // minimal JPEG header: SOI, APP0 (len 16), SOF0 with 1080x1920
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x10, ...Buffer.alloc(14)]);
  const sof = Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, 0x04, 0x38, 0x07, 0x80, 0x03, ...Buffer.alloc(9)]);
  assert.deepEqual(jpegSize(Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof])), { w: 1920, h: 1080 });
});

import { cameraAt, cameraMoves, holdsBefore, withHolds } from "../src/plan.ts";

test("close shots chain without returning to full view", () => {
  const shots = [
    { start: 1, end: 3, x: 0.2, y: 0.3, mag: 2 },
    { start: 4, end: 6, x: 0.7, y: 0.6, mag: 1.5 },
  ];
  const m = cameraMoves(shots);
  assert.equal(m.length, 3); // in, pan, out
  const minZoomBetween = Math.min(...[3, 3.3, 3.6, 3.9, 4.2, 4.5].map((t) => cameraAt(m, t, "dz", 1)));
  assert.ok(minZoomBetween >= 1.5 - 1e-9, `zoom dipped to ${minZoomBetween}`);
  assert.ok(Math.abs(cameraAt(m, 5.0, "dx", 0.5) - 0.7) < 1e-9);
  assert.ok(Math.abs(cameraAt(m, 99, "dz", 1) - 1) < 1e-9);
});

test("distant shots return to full view in between", () => {
  const m = cameraMoves([{ start: 1, end: 3, x: 0.2, y: 0.3, mag: 2 }, { start: 8, end: 10, x: 0.7, y: 0.6, mag: 2 }]);
  assert.equal(m.length, 4);
  assert.ok(Math.abs(cameraAt(m, 5, "dz", 1) - 1) < 1e-9);
});

test("camera moves never overlap", () => {
  const m = cameraMoves([{ start: 1, end: 1.2, x: 0.2, y: 0.3, mag: 2 }, { start: 1.3, end: 2, x: 0.7, y: 0.6, mag: 2 }]);
  for (let i = 1; i < m.length; i++) assert.ok(m[i].t >= m[i - 1].t + m[i - 1].d - 1e-9);
});

test("stepShots: small area zooms, page-wide steps stay wide", async () => {
  const { stepShots } = await import("../src/plan.ts");
  const shots = stepShots([
    { start: 0, end: 5, boxes: [{ x: 0.4, y: 0.1, w: 0.05, h: 0.02 }, { x: 0.3, y: 0.1, w: 0.04, h: 0.02 }] },
    { start: 5, end: 9, boxes: [{ x: 0.02, y: 0.02, w: 0.05, h: 0.02 }, { x: 0.8, y: 0.8, w: 0.1, h: 0.05 }] },
  ]);
  assert.equal(shots.length, 1);
  assert.equal(shots[0].mag, 1.4);
});
