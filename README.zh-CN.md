<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
    <img src="assets/logo.svg" alt="Clapproof" width="360">
  </picture>
</p>

# Clapproof

> 给 AI 自测打板留证：每条 AC 一个镜头，录下来给人复核。

[English](README.md) | 简体中文

让 AI 在自测时录屏：开放 CLI 和 MCP，由 AI 开始和停止录制、标注 AC、写下判断依据。一次自测同时产出演示视频（demo.mp4）和复核报告（report.html）。浏览器场景在浏览器内部采集，不需要 macOS 屏幕录制权限。

![演示成片](docs/images/demo-frame.jpg)

状态：浏览器录制、演示成片、复核报告、MCP、自测 skill 均已可用（macOS 上验证）。下一步：iOS 模拟器、桌面应用等更多采集源。

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)：技术架构、事件模型、接口、分期。
- [spikes/RESULTS.md](spikes/RESULTS.md)：P0 技术验证结论。

## 安装

需要 Node 22.18+（直接运行 TypeScript，不需要构建）和带 libass 的 FFmpeg。

1. 在 ego（或 Chrome/Edge）打开 `chrome://extensions`，开启开发者模式，点 **Load unpacked**，选择本项目的 [extension/](extension/) 目录。只需装一次。
2. 让 `clapproof` 命令可用（二选一）：

```bash
npm link
```

```bash
alias clapproof="node $PWD/bin/clapproof.js"
```

## 用法

```bash
clapproof start --tab demo-app.html --title "订单管理演示"
clapproof step start "取消订单后状态变为已取消" --ac AC1
# ……AI 用 ego / Playwright 操作页面……
clapproof highlight --selector "#rows tr:nth-child(2) .st" --label "状态已更新"
clapproof step end --result pass --evidence "第 2 行状态为『已取消』"
clapproof stop --render
```

- `--tab` 可以填 URL 片段、标题片段、tabId 或 `active`。在 ego 里建议用 URL 片段，避免录到你自己的标签页。
- 第一次运行命令时会自动启动守护进程（127.0.0.1:47800）。所有命令都输出 JSON。
- 产物默认放在 `~/Movies/Clapproof/<时间>-<标题>/`：`report.html` 复核报告、`demo.mp4` 演示成片、`source.mp4` 原片、`events.jsonl` 事件、`keyframes/` 每条 AC 结束时的截图、`session.json` 元数据、`timeline.json` 每条 AC 在成片里的时间。
- `clapproof stop` 总会生成 report.html；`clapproof report <会话目录>` 可单独重建。
- 重新渲染：`clapproof render <会话目录> [--no-cut] [--no-zoom] [--no-frame] [--no-cursor] [--no-pace]`。

## 复核报告

`report.html` 是单个 HTML 文件，视频用相对路径引用（直接双击打开即可，播放和跳转都能用）：

- 顶部汇总：未通过 / 未证实 / 未判定 / 通过的数量；
- 每条 AC 一张卡片：结论、AI 写的依据、这一步做了哪些操作、结束时截图、▶ 跳到成片中对应时间；
- 未通过和未证实（判定通过但没写依据）的 AC 排在最前；
- 有画面缺失（标签页丢失等）时单独提示，避免把静止画面当成真实状态。

## MCP

```bash
claude mcp add clapproof -- node <本项目路径>/bin/clapproof.js mcp
```

提供 `recording_start / step_start / step_end / highlight / note / target / stop / render / status`，参数与 CLI 一致；`recording_stop` 默认同时渲染成片。

## 自测 skill

[skills/agent-self-test/](skills/agent-self-test/SKILL.md) 约定 AI 按 AC 自测并录屏的流程：收集 AC（对话、需求文档 / PRD、issue）→ 预检 → 每条 AC `step start` → 操作 → 断言 → `step end`（带依据）→ `stop --render` → 交付报告和成片。安装：

```bash
ln -sfn "$PWD/skills/agent-self-test" ~/.claude/skills/agent-self-test
```

## 成片效果

- 剪掉 AI 思考时留下的静止画面（超过 1.5 秒的空闲压缩到约 1.2 秒）；
- 每个 AC 一个镜头：开始时缓慢推近到这一步涉及的区域（最多 1.4 倍），整步不动，结束后拉回或平移到下一步；区域铺满整页时保持全景（`--no-zoom` 全程固定全景）；
- 页面放在深色背景上，圆角 + 柔和阴影；AC 标题显示在画面下方的字幕带（`--no-frame` 关闭外框）；
- 光标是 macOS 风格指针，点击只做轻微按压，不画框、不画波纹；
- 每个 AC 结束时定格 1 秒，让人看清结果；
- 合成光标从上一个点滑到点击位置；`highlight` 不在画面上画东西，只用于镜头取景和报告；
- 每次点击前定格 0.5 秒：光标先停在目标上，再点下去（`--no-pace` 关闭）。连续点击间隔不到 0.25 秒时页面来不及画出中间状态，会跳过定格并在结果里给出 warning；
- 通过不做标记；判定失败的步骤，页面外框变红 2.5 秒，字幕变为「未通过 · AC 标题」。

## 界面语言

报告和视频字幕支持中文和英文：优先读环境变量 `CLAPPROOF_LANG`（`zh` / `en`），其次是 `~/.clapproof/config.json` 里的 `"lang"`，否则跟随系统语言。

## 开发

```bash
npm test
```

[test/fixtures/demo-app.html](test/fixtures/demo-app.html) 是验收用的演示页（3 条 AC），可以用 `python3 -m http.server 47801` 在该目录下启动。

## 已知限制

- 普通 Chrome 里被录制的标签页必须保持在前台；ego 不受影响（见 P0 结论）。
- 静态页面不出新帧，靠守护进程补帧，时间轴仍然正确；页面上有持续动画时，空闲剪辑不会生效。
- 弹出窗口、新标签页不会自动跟随，需要 AI 调用 `clapproof target --tab …` 切换录制目标。
- 只记录点击和聚焦的元素，不记录输入内容；还没有做密码框打码。
- 报告和视频可能包含页面上的客户数据，只存在本机；需要分享时由人决定。

## 录演示时给 AI 的约定

AI 操作得太快时（比如在一个脚本里连续点击、输入），页面来不及画出中间状态，视频里就看不到那几步。录演示时，每个操作之后等约 600ms，输入时逐字输入。

## 许可证

[MIT](LICENSE)
