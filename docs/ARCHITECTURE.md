# Clapproof 技术架构与方案

状态：**P2 已实现**（浏览器录制、演示成片、复核报告、MCP、自测 skill）。下文的验证结论来自 macOS + ego lite / Chrome 实测。

## 1. 要解决的问题

1. **AI 自测缺少证据**：AI 按 AC 自测后只给出“通过”的结论。人看不到它点了什么、页面实际显示了什么，只能信它或者自己重测。
2. **演示录屏成本高**：团队定期演示（比如每周 demo）需要人工录屏。AI 自测的过程本来就可以直接作为演示素材。
3. **系统录屏权限反复出现**：macOS 屏幕录制权限是按应用授权的。录制入口不固定（终端、未签名的重编译应用）就要反复授权，新版系统还会定期要求重新确认。

目标：开放 **CLI + MCP**，让 AI 在自测时开始和停止录制、标注 AC、给出判断依据。一次自测同时产出**演示视频**和**复核证据**。浏览器场景完全不需要系统权限。

## 2. 核心判断

- **录制器只负责观察，不负责操作。** 浏览器由 AI 用 ego／Playwright／Chrome DevTools 操作；录制器只采集画面、接收事件。这样任何 AI 工具、任何驱动方式都能接入，录制器也不必跟各家自动化框架耦合。
- **浏览器场景在浏览器内部采集，不走操作系统。** 用 Chromium 扩展通过 CDP 抓取标签页的渲染帧，任何 Chromium 内核浏览器都适用（Chrome、Edge、Arc、ego 等），不触发 macOS 屏幕录制权限，录到的也只是页面内容。
- **比普通录屏软件强的地方来自结构化事件。** 普通录屏软件只能根据鼠标轨迹猜重点。这里的点击目标元素（包围框、文字）、AC 边界和判断结果都是精确数据，所以能做到精准放大、自动章节字幕、剪掉思考空档、点击前高亮目标。

## 3. 总体架构

```mermaid
flowchart LR
    subgraph Agent[AI 会话]
        AI[Claude / Codex 等]
        Driver[浏览器驱动<br/>ego / Playwright]
    end
    subgraph Browser[任意 Chromium 浏览器]
        Tab[被测标签页]
        Ext[录制扩展<br/>service worker + content script]
    end
    subgraph Local[本机]
        CLI[clapproof CLI]
        MCP[MCP server<br/>薄封装]
        Daemon[录制守护进程]
        FF[FFmpeg]
        Proj[(项目目录)]
    end
    AI -->|操作| Driver --> Tab
    AI -->|开始/AC/判断/停止| MCP --> CLI
    AI -.直接调用.-> CLI
    CLI -->|HTTP 127.0.0.1| Daemon
    Ext -->|chrome.debugger<br/>Page.startScreencast| Tab
    Ext -->|WebSocket + 配对令牌<br/>帧 + DOM 事件| Daemon
    Daemon -->|image2pipe| FF --> Proj
    Daemon -->|events.jsonl / project.json| Proj
    Proj -->|渲染| FF
```

| 组件 | 职责 | 技术 |
|---|---|---|
| 录制扩展 | 挂到指定标签页，抓帧（screencast）；用 content script 记录点击、滚动、导航和元素包围框；不记录键盘输入的内容 | MV3 扩展，权限：`debugger`、`tabs`、`scripting` |
| 守护进程 | 管理会话、维护时钟、接收帧并送给 FFmpeg、写事件日志、渲染、生成报告 | Node + TypeScript（type stripping，不需要构建，零依赖），本地 HTTP 接口；扩展用长轮询拉取命令 |
| CLI `clapproof` | 供 AI 和人调用的稳定接口；守护进程没在运行时自动拉起 | Node + TypeScript；为避免与 SoX 的 `rec` 冲突，命名为 `clapproof` |
| MCP server | 把 CLI 包成 MCP 工具，供不方便直接跑 shell 的客户端使用 | TypeScript，stdio，只做转发 |
| 渲染器 | 读取原片和事件，生成成片：自动放大、字幕、光标、剪掉空档 | FFmpeg zoompan + ASS（libass） |

## 4. 采集方案

### 4.1 浏览器（首版主路径）

**主方案：`chrome.debugger` + `Page.startScreencast`**
- 扩展以自己的 CDP 会话挂到目标标签页，收到 `Page.screencastFrame`（JPEG + 时间戳）后回 `screencastFrameAck`。不需要用户手势，也不需要系统权限。
- 新版 Chromium 支持多个 CDP 客户端同时连接同一标签页，可以和 ego／Playwright 并存。ego 在自己的 API 里拦截了 ack 参数，这是 ego 封装层的限制，扩展有独立会话，不受影响。
- 帧按原时间戳写入（可变帧率），渲染时统一成 30fps。参数：`maxWidth 1920`，JPEG 质量 80–90。
- 本机已验证一条更弱的路径（2026-12-08）：通过 ego 的 `page.cdp` 循环截图约 15fps，页面变化都录到了，截图分辨率 4696×2738。说明“浏览器内部采集，不需要系统权限”成立，帧率由 screencast 主方案来提高。

**备选：`chrome.tabCapture` + MediaRecorder**
- 拿到的是真实视频流，30/60fps，最流畅，标签页在后台也能保持渲染。
- 风险：通常要求用户先在该标签页点一下扩展图标（activeTab），不符合全自动的目标。只作为“演示画质”增强档位，由人点一下开启。需要做原型验证。

**已知问题与对策**
- 调试提示条：`chrome.debugger` 挂载后，浏览器顶部会出现“正在调试此浏览器”提示条，视口高度会变。提示条本身不进画面，但开始录制时页面会跳一下。对策：先挂载、等布局稳定再开始采集；能控制启动参数的浏览器可以加 `--silent-debugger-extension-api`。
- 后台标签页：标签页不可见时 screencast 可能不出帧。开始录制时检查可见性并提示；必要时切到 tabCapture。
- 敏感信息：开始采集时可选注入 CSS，模糊 `input[type=password]` 和标注为敏感的元素。

### 4.2 iOS 模拟器（第二阶段）

`xcrun simctl io <device> recordVideo` 直接录模拟器画面，**不需要屏幕录制权限**。AI 的点按坐标作为事件写入，用于放大。

### 4.3 桌面应用（第二阶段，按需）

用 ScreenCaptureKit 实现。权限问题的根因是每次重编译都是未签名的新应用：用固定的开发者签名构建、固定安装位置，就只需授权一次。CLI 统一控制这个已签名应用，不让终端去申请权限。

## 5. 事件模型

事件统一记录会话时间（微秒）：

| 事件 | 来源 | 用途 |
|---|---|---|
| `click {x,y, target:{bbox,text,role,selector}}` | content script 自动采集 | 以元素包围框作为放大目标，比只用点击点更准 |
| `scroll` / `navigate {url}` / `viewport {w,h,dpr}` | 扩展自动采集 | 处理坐标变换；导航时切镜头 |
| `step.start {id,title,ac}` / `step.end {result,evidence}` | AI 通过 CLI 发出 | 章节、字幕、报告分节 |
| `highlight {selector \| rect, label}` | AI 发出 | 标出结果所在元素：用于镜头取景和报告（成片不画框） |
| `note {text}` | AI 发出 | 旁白文字，预留后续 TTS 配音 |
| `idle` | 守护进程推断：画面不变且没有事件 | 剪掉思考空档 |

`evidence` 字段由 AI 填写判断依据，比如断言、快照里的关键文字、console／网络错误摘要。没有依据的“通过”在报告里标为**未证实**。

## 6. 对外接口

### CLI

```bash
clapproof start --tab <url片段|标题片段|tabId|active> --title "订单取消 minidemo" [--out DIR]
clapproof step start "AC2：取消订单后状态变为已取消"
clapproof highlight --selector ".order-status" --label "状态已更新"
clapproof step end --result pass --evidence "快照中 .order-status 文本为『已取消』，无 console 错误"
clapproof stop [--render]   # 结束采集，原片落盘；--render 同时出成片
clapproof render <会话目录> [--no-cut] [--no-zoom] [--no-frame] [--no-cursor] [--no-pace]
clapproof status | clapproof target --tab … | clapproof note … | clapproof daemon start|stop
```

所有命令都输出 JSON（会话 ID、状态、产物路径），方便 AI 解析。守护进程没在运行时，`clapproof start` 会自动拉起；扩展没连上时明确报错，不做“假录制”。

### MCP 工具

`recording_start`、`recording_step_start`、`recording_step_end`、`recording_highlight`、`recording_note`、`recording_stop`、`recording_render`、`recording_status`。参数与 CLI 一一对应。

### Skill

提供一个 skill，约定 AI 自测的标准流程：读 AC（对话、需求文档或 issue）→ `clapproof start` → 每条 AC 依次执行 `step start` → 操作 → 断言 → `step end`（带依据）→ `clapproof stop --render` → 把报告链接交给人。演示模式下要求 AI 每步操作后停顿约 0.5 秒，并使用 ego 光标标签。

## 7. 渲染与产出

每次录制生成一个会话目录：

```text
<session>/
  source.mp4        # 原片（可变帧率转固定帧率），永不覆盖
  events.jsonl      # 追加写入的事件日志
  session.json      # 元数据、步骤、画面缺失区间
  timeline.json     # 每条 AC 在成片中的起止时间（报告跳转用）
  demo.mp4          # 演示成片
  report.html       # 复核报告
  keyframes/        # 每条 AC 的关键截图
```

**演示成片（demo preset）**
- 镜头：每个 AC 一个缓慢镜头（框住该步所有点击和结果，≤1.4 倍，整步不动），步与步之间平移或拉回。2026-12-08 试看反馈迭代：逐次点击跟镜头太晃；固定全景 + 放大镜/波纹/聚光灯等叠加特效显得突兀。结论：靠镜头语言和版式（深色背景、圆角阴影、字幕带、macOS 光标、结果定格 1 秒）表达重点，不在画面上叠框。
- 判定标记：通过不标；失败时页面外框变红 + 红色字幕。
- 合成光标：AI 没有真实鼠标，在相邻点击点之间画一条缓动的光标轨迹。
- 点击前停顿：在点击时刻前插入 0.5 秒定格帧，光标先停在目标上；每条 AC 结束时定格 1 秒。
- 剪掉空档：超过 1.5 秒的空闲压缩到 0.3 秒，通过“源时间 → 成片时间”映射实现。
- 字幕：AC 编号和标题显示在画面下方的字幕带。

**复核报告（review preset）**
- 每条 AC 一行：结果、依据、关键截图，再加一个跳到视频对应时间的播放按钮。
- 失败和未证实的 AC 排在最前，人只需看这些片段。
- 单个 HTML 文件，视频用相对路径引用，可以附到 PR 或 issue。
- 判定通过但没有依据的 AC 标为“未证实”；画面缺失区间单独提示。

## 8. 安全与隐私

- 扩展只在 `clapproof start` 指定的标签页上挂载，`clapproof stop` 后立即卸载，不长期调试其他标签页。
- 守护进程只监听 127.0.0.1。CLI 调用 `/api/*` 需要带上 `~/.clapproof/daemon.json` 中的随机令牌（文件权限 600）。扩展调用 `/ext/*` 需要带自定义请求头 `x-clapproof-ext`，并且拒绝任何网页 Origin：网页向 127.0.0.1 发送自定义请求头必须先通过 CORS 预检，而守护进程从不放行；扩展有 host 权限，不受 CORS 限制。
- 不记录键盘输入内容；可选模糊密码框和敏感区域；产物只存本地，不上传。

## 9. 技术验证（先做，每项半天以内）

| # | 验证项 | 通过标准 | 不通过时 |
|---|---|---|---|
| S1 | ego 能否加载未打包扩展 | 扩展能在 ego 里正常运行并挂到标签页 | 请 ego 放开 ack 或内置录制 API；ego 之外的浏览器照常使用 |
| S2 | screencast 帧率与清晰度 | 1080p 视口 ≥25fps，文字清晰；记录 CPU 占用 | 降低 maxWidth；演示档改用 tabCapture |
| S3 | 与 ego／Playwright 同时连接同一标签页 | 双方互不干扰，ack 正常 | 改由驱动侧转发帧（需要驱动方配合） |
| S4 | 调试提示条和后台标签页的影响 | 开始录制后布局稳定；能识别不可见状态 | 先挂载再导航；提示用户切到前台 |
| S5 | tabCapture 能否免手势 | 无点击就能拿到视频流 | 保留“人点一下开启高画质”档位 |

## 10. 分期

| 阶段 | 内容 | 验收 |
|---|---|---|
| P0 | S1–S5 技术验证 | 结论见 [spikes/RESULTS.md](../spikes/RESULTS.md)；**已完成**：S1–S4 在 ego 下全部通过（需手动装一次扩展；后台、最小化、遮挡都不断帧）；Chrome 后台标签页会断帧；tabCapture 需手势 |
| P1 浏览器 MVP | 扩展 + 守护进程 + CLI；原片 + 事件；基础渲染（放大、字幕、剪空档） | **已完成（2026-12-08）**：ego 驱动 3 条 AC 全部判定通过，`clapproof stop --render` 一条命令产出 demo.mp4（原片 17.6 秒 → 成片 13.3 秒，5 个镜头），全程没有系统权限弹窗 |
| P2 证据与接入 | report.html、MCP、自测 skill、从需求文档读取 AC | 人在 2 分钟内看完报告，定位到失败的 AC 片段。**已完成（2026-12-08）**：`stop` 自动生成 report.html（失败/未证实置顶、依据、操作列表、截图、跳转成片）；`clapproof mcp` 提供 9 个 MCP 工具；skills/agent-self-test 约定 AC 来源与录制流程。ego 端到端：3 条 AC（含 1 条故意失败）一次产出成片和报告 |
| P3 更多采集源 | 模拟器（simctl）、桌面（签名后的 ScreenCaptureKit） | 同一套 CLI 录模拟器 |
| P4 打磨 | 合成光标、点击前停顿、tabCapture 高画质档、TTS 配音（候选） | 周会可以直接播放，不需要人工剪辑 |

## 11. 待定问题

1. 首版是否只覆盖浏览器（建议是）。
2. 是否接受首版产出两种视频（演示版和复核版）、共用同一份原片。
