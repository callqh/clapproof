import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { writeReport } from "../src/report.ts";

test("report: failed and unverified steps come first, evidence-less pass is unverified", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clapproof-report-"));
  fs.writeFileSync(path.join(dir, "session.json"), JSON.stringify({ title: "t", startedAt: 100, origin: 100, target: { url: "http://x" } }));
  const ev = [
    { t: 101, type: "step.start", id: "s1", title: "A", ac: "AC1" },
    { t: 102, type: "step.end", id: "s1", result: "pass", evidence: "ok" },
    { t: 103, type: "step.start", id: "s2", title: "B", ac: "AC2" },
    { t: 104, type: "step.end", id: "s2", result: "pass" },
    { t: 105, type: "step.start", id: "s3", title: "C<script>", ac: "AC3" },
    { t: 106, type: "step.end", id: "s3", result: "fail", evidence: "got 1" },
  ];
  fs.writeFileSync(path.join(dir, "events.jsonl"), ev.map((e) => JSON.stringify(e)).join("\n"));
  const html = fs.readFileSync(writeReport(dir), "utf8");
  const order = ["AC3", "AC2", "AC1"].map((ac) => html.indexOf(`<span class="ac">${ac}</span>`));
  assert.ok(order[0] > 0 && order[0] < order[1] && order[1] < order[2]);
  assert.match(html, /chip unverified">(未证实|Unverified)/);
  assert.match(html, /C&lt;script&gt;/);
  assert.match(html, /src="source.mp4"/); // no demo rendered yet
});
