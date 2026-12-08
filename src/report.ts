// Builds report.html: a single-file review page for a session. Failed and unverified steps
// come first; each step shows its verdict, evidence, keyframe, what the agent did, and a
// button that jumps the video to that step. The video is referenced by relative path.
import fs from "node:fs";
import path from "node:path";
import { t } from "./i18n.ts";

type Ev = { t: number; type: string; [k: string]: any };
type Verdict = "fail" | "unverified" | "unknown" | "pass";

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const clock = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
const LABEL: Record<Verdict, string> = { fail: t.fail, unverified: t.unverified, unknown: t.unknown, pass: t.pass };
const ORDER: Verdict[] = ["fail", "unverified", "unknown", "pass"];

export function writeReport(dir: string) {
  const meta = JSON.parse(fs.readFileSync(path.join(dir, "session.json"), "utf8"));
  const events: Ev[] = fs.readFileSync(path.join(dir, "events.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const hasDemo = fs.existsSync(path.join(dir, "demo.mp4"));
  const timeline = hasDemo && fs.existsSync(path.join(dir, "timeline.json")) ? JSON.parse(fs.readFileSync(path.join(dir, "timeline.json"), "utf8")) : null;
  const video = timeline ? "demo.mp4" : "source.mp4";
  const rel = (t: number) => Math.max(0, t - meta.origin);

  const starts = events.filter((e) => e.type === "step.start");
  const steps = starts.map((st, i) => {
    const end = events.find((e) => e.type === "step.end" && e.id === st.id);
    const until = end?.t ?? starts[i + 1]?.t ?? Infinity;
    const inStep = events.filter((e) => e.t >= st.t && e.t <= until);
    const result: string = end?.result ?? "unknown";
    const evidence: string = end?.evidence ?? "";
    const verdict: Verdict = result === "fail" ? "fail" : result === "pass" ? (evidence.trim() ? "pass" : "unverified") : "unknown";
    const at = timeline?.steps.find((x: any) => x.id === st.id)?.start ?? rel(st.t);
    const actions = inStep.flatMap((e) => {
      if (e.type === "click") return [`${t.click} ${e.target?.text ? `“${e.target.text.slice(0, 30)}”` : e.target?.selector ?? ""}`];
      if (e.type === "highlight") return [`${t.check} ${e.label ? `“${e.label}”` : ""}${e.target?.text ? `: ${e.target.text.slice(0, 40)}` : ""}`];
      if (e.type === "note") return [`${t.note}: ${e.text}`];
      if (e.type === "navigate") return [`${t.navigate} ${e.url}`];
      return [];
    });
    return { n: i + 1, id: st.id, ac: st.ac, title: st.title, verdict, evidence, implicit: !!end?.implicit, keyframe: end?.keyframe, at, actions };
  });
  steps.sort((a, b) => ORDER.indexOf(a.verdict) - ORDER.indexOf(b.verdict) || a.n - b.n);
  const count = (v: Verdict) => steps.filter((s) => s.verdict === v).length;
  const gaps = (meta.gaps ?? []).filter((g: any) => g.to === undefined || g.to - g.from > 0.5);
  const notes = events.filter((e) => e.type === "note" && !starts.some((st, i) => e.t >= st.t && e.t <= (starts[i + 1]?.t ?? Infinity)));
  const when = new Date(meta.startedAt * 1000).toLocaleString(t.locale, { hour12: false });

  const card = (s: (typeof steps)[number]) => `
  <article class="step ${s.verdict}">
    <header>
      <span class="chip ${s.verdict}">${LABEL[s.verdict]}</span>
      <h2>${s.ac ? `<span class="ac">${esc(s.ac)}</span>` : ""}${esc(s.title)}</h2>
      <button class="play" data-t="${s.at}">▶ ${clock(s.at)}</button>
    </header>
    <div class="body">
      <div class="text">
        <p class="evidence">${s.evidence ? esc(s.evidence) : s.verdict === "unverified" ? t.noEvidenceUnverified : s.implicit ? t.unfinished : t.noEvidence}</p>
        ${s.actions.length ? `<ol class="actions">${s.actions.map((a) => `<li>${esc(a)}</li>`).join("")}</ol>` : ""}
      </div>
      ${s.keyframe ? `<a class="shot" href="${esc(s.keyframe)}" target="_blank"><img src="${esc(s.keyframe)}" alt="${t.endFrame}" loading="lazy"></a>` : ""}
    </div>
  </article>`;

  const html = `<!DOCTYPE html>
<html lang="${t.htmlLang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(meta.title)} · ${t.title}</title>
<style>
:root{--bg:#f5f6f8;--card:#fff;--ink:#1d2129;--sub:#646a73;--line:#e5e6eb;--pass:#1f9d55;--fail:#e5484d;--warn:#d97706;--muted:#8f959e}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.6 -apple-system,"PingFang SC","Helvetica Neue",sans-serif}
.wrap{max-width:1320px;margin:0 auto;padding:28px 24px 60px;display:grid;grid-template-columns:minmax(0,1fr) 560px;gap:24px;align-items:start}
.top{grid-column:1/-1}.top h1{margin:0 0 4px;font-size:22px}.meta{color:var(--sub);font-size:13px;word-break:break-all}
.summary{display:flex;gap:10px;margin-top:14px;flex-wrap:wrap}.summary span{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:6px 12px;font-size:13px}
.summary b{font-size:16px;margin-left:4px}.summary .fail b{color:var(--fail)}.summary .unverified b,.summary .unknown b{color:var(--warn)}.summary .pass b{color:var(--pass)}
.player{position:sticky;top:20px;grid-column:2;grid-row:2}video{width:100%;border-radius:10px;background:#000;display:block}
.player p{color:var(--muted);font-size:12px;margin:8px 2px}
.steps{grid-column:1;grid-row:2;display:flex;flex-direction:column;gap:14px}
.step{background:var(--card);border:1px solid var(--line);border-left:4px solid var(--line);border-radius:10px;padding:14px 16px}
.step.fail{border-left-color:var(--fail)}.step.unverified,.step.unknown{border-left-color:var(--warn)}.step.pass{border-left-color:var(--pass)}
.step header{display:flex;align-items:center;gap:10px}.step h2{font-size:15px;margin:0;flex:1;font-weight:600}
.ac{color:var(--sub);font-weight:500;margin-right:8px}
.chip{font-size:12px;border-radius:999px;padding:1px 9px;color:#fff;white-space:nowrap}.chip.pass{background:var(--pass)}.chip.fail{background:var(--fail)}.chip.unverified,.chip.unknown{background:var(--warn)}
.play{border:1px solid var(--line);background:#fff;border-radius:6px;padding:3px 10px;font-size:12px;cursor:pointer;color:var(--ink)}.play:hover{border-color:#3370ff;color:#3370ff}
.body{display:flex;gap:16px;margin-top:10px}.text{flex:1;min-width:0}.evidence{margin:0 0 6px}
.actions{margin:0;padding-left:18px;color:var(--sub);font-size:13px}.shot img{width:200px;border-radius:6px;border:1px solid var(--line);display:block}
.extra{grid-column:1;background:var(--card);border:1px solid var(--line);border-radius:10px;padding:12px 16px;color:var(--sub);font-size:13px}
@media (max-width:900px){.wrap{grid-template-columns:1fr}.player{position:static;grid-column:1;grid-row:auto}.steps{grid-row:auto}.body{flex-direction:column}}
</style></head><body><div class="wrap">
  <section class="top">
    <h1>${esc(meta.title)}</h1>
    <div class="meta">${esc(when)} · ${esc(meta.target?.title ?? "")} · ${esc(meta.target?.url ?? "")}</div>
    <div class="summary">${ORDER.filter((v) => count(v)).map((v) => `<span class="${v}">${LABEL[v]}<b>${count(v)}</b></span>`).join("")}<span>${t.total(steps.length)}</span></div>
  </section>
  <section class="steps">${steps.map(card).join("")}
  ${gaps.length || notes.length ? `<div class="extra">${gaps.map((g: any) => `<div>${esc(t.gap(clock(rel(g.from)), g.to ? clock(rel(g.to)) : t.end, g.reason))}</div>`).join("")}${notes.map((n) => `<div>${t.note}: ${esc(n.text)}</div>`).join("")}</div>` : ""}
  </section>
  <aside class="player"><video id="v" src="${video}" controls preload="metadata"></video>
    <p>${timeline ? t.demoNote : t.sourceNote} ${t.jumpNote}</p></aside>
</div>
<script>
const v=document.getElementById("v");
document.querySelectorAll(".play").forEach(b=>b.addEventListener("click",()=>{v.currentTime=+b.dataset.t;v.play();}));
</script></body></html>`;
  const file = path.join(dir, "report.html");
  fs.writeFileSync(file, html);
  return file;
}
