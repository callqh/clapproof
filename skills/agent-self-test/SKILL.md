---
name: agent-self-test
description: Run an AI self-test of a web feature against its acceptance criteria (AC) while recording the browser with Clapproof, then hand the human a review report (report.html) and a demo video (demo.mp4). Use when the user asks to "自测并录屏", "按 AC 自测", "录一个 minidemo", "留视频证据", "self-test with recording", or wants evidence that a frontend change works. Not for unit tests, or for recording a person's own screen.
---

# Agent self-test with recording

Goal: verify each AC in a real browser, and leave evidence a human can check in two minutes:
`report.html` (verdicts, evidence and jump-to-video buttons, failures first) and `demo.mp4`
(a polished video for team demos).

Recorder: `clapproof` CLI (or the `recording_*` MCP tools, which take the same arguments).
Browser: any Chromium browser your agent can drive (ego lite, Chrome via Playwright/CDP, ...).
The examples use ego lite's page API; adapt them to your driver. Recording uses the Clapproof extension
inside the browser, so no macOS screen-recording permission is needed.

## 1. Collect the AC

Use the first source that exists, and show the list to the user before starting if you had to
write or rewrite any AC yourself:

1. AC the user gave in the conversation.
2. The AC section of a requirement doc / PRD / spec the user points to.
3. The issue or story in the team's tracker (through whatever tool or MCP server you have for it).

Make each AC one checkable sentence with an id: `AC1 取消订单后状态变为已取消`. For each,
note the actions, the element that shows the result, and the assertion (exact text, count,
attribute or request). If an AC cannot be checked in the browser, say so and skip it rather
than recording a guess.

## 2. Preflight

```bash
clapproof status
```

- `extension.connected` must be `true`. If not: the `extension/` folder of the Clapproof repo
  must be loaded in the browser (`chrome://extensions` → Load unpacked, once, by the human). Ask the
  user; do not try to install it yourself.
- Open the page under test in ego and get it into the starting state (logged in, right data)
  **before** starting the recording, so the video starts at the feature, not at setup.

## 3. Record

```bash
clapproof start --tab "<part of the page URL>" --title "<功能名> 自测"
```

For each AC, in order:

```bash
clapproof step start "<AC 描述>" --ac AC1
#   ... drive the page in ego ...
clapproof highlight --selector "<result element>" --label "<短说明>"
clapproof step end --result pass|fail|unknown --evidence "<what you checked and saw>"
```

Then:

```bash
clapproof stop --render
```

It prints `render.demo` (demo.mp4) and `report` (report.html).

### Driving rules (they decide whether the video is watchable)

- **One action, then wait ~600ms** (`page.waitForTimeout(600)`) before the next. Actions fired
  within ~250ms of each other cannot be shown; the render warns when that happens.
- Use `page.click(selector, { label: "<3-6 words>" })` so clicks land on real elements (the
  recorder reads the clicked element to frame the shot).
- Type with `page.keyboard.type(text)` after clicking the field, not `fill()`, so typing is visible.
- Wait for the result to be visible (`waitForSelector` / `waitForFunction`) before `highlight`,
  then leave ~1.5s before `step end`.
- Think between steps, not inside them: idle time between steps is cut automatically.
- If the app opens a new tab, `clapproof target --tab <...>`.

### Verdict rules

- `pass` only when the assertion was actually checked in the page. Evidence names the element
  and the observed value: `第 2 行 .st 文本为「已取消」，无 console 错误`. A pass without
  evidence is reported as **未证实**.
- `fail` when the observed value differs. Record it and continue with the remaining AC; do not
  fix code in the middle of a recording. Fix afterwards and record again.
- `unknown` when the check could not be completed (page error, missing data). Say why in the evidence.
- Never mark an AC `pass` because the code "should" work.

## 4. Hand over

Reply with:

- one line per AC: verdict + evidence;
- the report path (`open "<dir>/report.html"`) and the demo path;
- any render `warning`, and any AC you skipped and why.

Do not upload the video or report anywhere unless the user asks; they may contain customer data.

## Troubleshooting

- `daemon not running` / port busy: `clapproof daemon stop`, then retry (`start` auto-launches it).
- No frames: the tab was closed or the extension lost the debugger; check `clapproof status`
  and re-run `start`.
- Re-render after changing options: `clapproof render <dir> [--no-zoom] [--no-frame] [--no-cut] [--no-pace]`.
