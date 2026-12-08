// UI language for the report and video captions: CLAPPROOF_LANG, else "lang" in
// ~/.clapproof/config.json, else the system locale.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { HOME } from "./config.ts";

export type Lang = "en" | "zh";

function systemLocale(): string {
  const env = process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG;
  if (env) return env;
  if (process.platform === "darwin") {
    try { return execFileSync("defaults", ["read", "-g", "AppleLocale"], { encoding: "utf8", timeout: 1000 }).trim(); } catch { /* fall through */ }
  }
  return Intl.DateTimeFormat().resolvedOptions().locale;
}

function configLang(): string | undefined {
  try { return JSON.parse(fs.readFileSync(path.join(HOME, "config.json"), "utf8")).lang; } catch { return undefined; }
}

export const LANG: Lang = (process.env.CLAPPROOF_LANG || configLang() || systemLocale()).toLowerCase().startsWith("zh") ? "zh" : "en";

const STRINGS = {
  en: {
    fail: "Failed", unverified: "Unverified", unknown: "No verdict", pass: "Passed",
    total: (n: number) => `${n} AC in total`, title: "self-test review",
    click: "Click", check: "Check", note: "Note", navigate: "Go to",
    noEvidenceUnverified: "The agent marked this as passed but gave no evidence. Check the video.",
    unfinished: "This step had no verdict when the recording ended.",
    noEvidence: "No evidence given.",
    endFrame: "Screen at the end of the step",
    gap: (from: string, to: string, why: string) => `⚠️ Missing frames ${from}–${to} (${why}): the still picture in this part of the video is not the real page state.`,
    end: "end",
    demoNote: "Demo cut: idle time removed, short pauses before clicks.",
    sourceNote: "Raw recording (no demo rendered).",
    jumpNote: "Press ▶ on a step to jump to it.",
    failCaption: "Failed",
    locale: "en-US", htmlLang: "en",
  },
  zh: {
    fail: "未通过", unverified: "未证实", unknown: "未判定", pass: "通过",
    total: (n: number) => `共 ${n} 条 AC`, title: "自测复核",
    click: "点击", check: "检查", note: "备注", navigate: "跳转",
    noEvidenceUnverified: "AI 判定通过，但没有给出依据。请看视频确认。",
    unfinished: "录制结束时这一步还没有判定。",
    noEvidence: "没有给出依据。",
    endFrame: "结束时画面",
    gap: (from: string, to: string, why: string) => `⚠️ 画面缺失 ${from}–${to}（${why}）：这段视频里的静止画面不是真实状态。`,
    end: "结束",
    demoNote: "演示成片：空档已剪掉，点击前有定格。",
    sourceNote: "原片（未渲染成片）。",
    jumpNote: "点左侧 ▶ 跳到对应 AC。",
    failCaption: "未通过",
    locale: "zh-CN", htmlLang: "zh-CN",
  },
};
export const t = STRINGS[LANG];
