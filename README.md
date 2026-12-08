<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
    <img src="assets/logo.svg" alt="Clapproof" width="360">
  </picture>
</p>

<p align="center"><b>Screen recording your AI agent controls.</b><br>
Every acceptance criterion gets a take; every take leaves proof a human can review.</p>

<p align="center">English | <a href="README.zh-CN.md">简体中文</a></p>

---

AI coding agents now test their own work in a real browser, but all a human gets back is "all ACs pass". Clapproof lets the agent record that run while it happens. From one self-test you get:

- **`report.html`**: a review page. Each acceptance criterion (AC) shows its verdict, the agent's evidence, what it clicked and a screenshot of the end state, with a button that jumps to that moment in the video. Failed and unverified ACs come first.
- **`demo.mp4`**: a polished video for team demos. Idle time is cut, each AC gets one slow camera move, the agent gets a synthetic cursor, captions show which AC is running, and failures get a red frame.

The agent drives everything through a CLI (or MCP). Capture happens inside the browser through an extension and the Chrome DevTools Protocol, so **no macOS screen-recording permission** is involved and only the page is recorded.

![Demo video frame](docs/images/demo-frame.jpg)

![Review report](docs/images/report.png)

## How it works

```
agent ──drives──▶ browser tab ◀──CDP screencast── Clapproof extension
  │                                                     │ frames + clicked elements
  └── clapproof start / step / stop ──▶ local daemon ◀──┘
                                          │
                              source.mp4 + events.jsonl
                                          │
                                 demo.mp4 + report.html
```

The recorder only observes; it never drives the page. Any agent and any automation (ego lite, Playwright, raw CDP) can use it. Because the agent announces its steps and the extension reports which element was clicked, the renderer knows exactly where to frame and what to caption, with no guessing from mouse motion.

## Requirements

- macOS (Linux should work but is untested), Node.js 22.18+ (TypeScript runs directly; nothing to build)
- FFmpeg with libass (`brew install ffmpeg`)
- A Chromium browser: Chrome, Edge, Arc or ego lite. In regular Chrome the recorded tab must stay in the foreground; ego lite keeps agent tabs rendering in the background.

## Install

1. Open `chrome://extensions`, turn on Developer mode, click **Load unpacked** and pick the [`extension/`](extension/) folder. You only do this once.
2. Make the `clapproof` command available:

```bash
npm link
```

## Quick start

```bash
clapproof start --tab localhost:3000 --title "Order management"
clapproof step start "Cancelling an order marks it Cancelled" --ac AC1
#   ... the agent drives the page ...
clapproof highlight --selector "#rows tr:nth-child(2) .status" --label "status updated"
clapproof step end --result pass --evidence "row 2 status reads 'Cancelled', no console errors"
clapproof stop --render
```

- `--tab` takes part of the URL, part of the title, a tabId, or `active`.
- The first command starts a local daemon on `127.0.0.1:47800`. Every command prints JSON.
- Sessions go to `~/Movies/Clapproof/<time>-<title>/`: `report.html`, `demo.mp4`, `source.mp4`, `events.jsonl`, `keyframes/`, `session.json`, `timeline.json`.
- Re-render with different switches: `clapproof render <dir> [--no-cut] [--no-zoom] [--no-frame] [--no-cursor] [--no-pace]`. Rebuild only the report: `clapproof report <dir>`.

### Rules for the agent (so the video is watchable)

- Wait about 600 ms after each action. Actions fired within about 250 ms of each other cannot be shown, and the render warns about them.
- Click real elements, and type character by character instead of filling fields.
- Wait for the result to be visible, call `highlight`, then leave about 1.5 s before `step end`.
- A `pass` needs evidence. A pass without evidence shows up as **Unverified** in the report.

## Agent skill

[`skills/agent-self-test/`](skills/agent-self-test/SKILL.md) is a ready-made skill (Claude Code format) that tells an agent how to collect ACs, check the setup, record each AC with evidence, and hand back the report. To install it for Claude Code:

```bash
ln -s "$PWD/skills/agent-self-test" ~/.claude/skills/agent-self-test
```

## MCP

For clients that can't run shell commands:

```bash
claude mcp add clapproof -- node /path/to/clapproof/bin/clapproof.js mcp
```

Tools: `recording_start`, `recording_step_start`, `recording_step_end`, `recording_highlight`, `recording_note`, `recording_target`, `recording_stop`, `recording_render`, `recording_status`. They take the same arguments as the CLI.

## Language

The report and video captions come in English or Chinese. The language comes from `CLAPPROOF_LANG` (`en` / `zh`), then `"lang"` in `~/.clapproof/config.json`, then the system locale.

## Security and privacy

- The daemon listens on `127.0.0.1` only. CLI calls need a random token stored in `~/.clapproof/daemon.json` (mode 600). Extension calls need a custom header, and requests with a web Origin are rejected, so web pages cannot reach the daemon.
- The extension attaches only to the tab you name, and detaches on `stop`.
- Typed text is not recorded, but anything visible on the page is. Recordings stay on your machine; review them before you share.

## Limitations

- Browser only for now. iOS Simulator and desktop capture are planned ([architecture notes](docs/ARCHITECTURE.md), in Chinese).
- In regular Chrome, the recorded tab stops producing frames while it is in the background.
- New tabs and popups are not followed automatically. Call `clapproof target --tab ...` to switch.
- There is no automatic masking of sensitive fields yet.

## Development

```bash
npm test
```

[`test/fixtures/demo-app.html`](test/fixtures/demo-app.html) is a small demo app with three ACs. Serve it with `python3 -m http.server 47801` from that folder.

## License

[MIT](LICENSE)
