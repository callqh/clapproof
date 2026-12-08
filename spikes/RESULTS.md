# P0 技术验证结果

日期：2026-12-08。环境：macOS（Apple Silicon，120Hz 屏），Google Chrome（独立测试 profile）、ego lite v2.2.1。

原型：
- [ext/](ext/)：MV3 扩展，用 `chrome.debugger` + `Page.startScreencast` 抓帧，通过 HTTP POST 把帧发到本机。
- [server.mjs](server.mjs)：接收服务，在 127.0.0.1:47800 接收帧和日志，并通过轮询向扩展下发命令。
- [pages/test.html](pages/test.html)：测试页，有 rAF 动画、帧计数器、中英文小字和一个"取消订单"按钮。

驱动脚本和输出帧在本地 `out/` 和 scratchpad 中，不纳入 git。

## 结论一览

| # | 验证项 | 结果 | 依据 |
|---|---|---|---|
| S1 | ego 能否加载未打包扩展 | **通过（需手动装一次）** | 人工通过 `chrome://extensions` → Load unpacked 装好后，扩展立即连上接收服务。ego 封装层拒绝 CDP `Extensions.loadUnpacked`，文件夹选择框也没法自动操作，所以首次安装必须由人完成；之后可以通过扩展页的 Reload 按钮（ego 可以点）更新代码 |
| S2 | screencast 帧率与清晰度 | **通过** | 前台标签页 58–61fps（帧间隔 p50 12.5ms，与 120Hz 屏对齐，p95 13.2ms）；dpr=2 时输出 1885×1920 JPEG，中文小字清晰；6 秒约 22MB 原始 JPEG，编码成 30fps H.264 后约 150KB |
| S3 | 与其他 CDP 客户端同时连接同一标签页 | **通过（Chrome + ego）** | Chrome：独立 CDP 客户端在同一标签页导航、点击、滚动，录制没有中断。ego：录制期间 ego 的 `click`、`mouse.wheel`、`screenshot` 都正常，点击生效，录制达到 70–95fps |
| S4a | 调试提示条 | **Chrome 有影响，ego 没有** | Chrome：挂载 debugger 后视口高度从 1278 变为 1222（−56px），等待 300–800ms 再开始采集就能避开。ego：挂载前后视口都是 1369，没有提示条 |
| S4b | 后台标签页 | **Chrome 不通过；ego 通过** | Chrome：用 `Target.createTarget` 新开标签页后，被录制的标签页 3 秒内**一帧都没有**，切回后立即恢复。ego（2026-12-08 补测）：新开页面、切换到其他标签页（已确认 active 状态改变）、最小化窗口（`windows.update` 成功）、用另一个窗口完全盖住，四种情况下都持续出帧，65–91fps，帧内计数器连续增长，`document.visibilityState` 始终为 `visible`。推断 ego 会让 agent 的标签页在后台保持渲染 |
| S4c | 静止页面 | 注意 | 页面不重绘就不出帧（只发变化帧）。按时间戳生成可变帧率片段即可；渲染时要把最后一帧延长到停止时刻 |
| S4d | 移到独立窗口（规避方案） | **ego 下不可用** | 录制可以继续，但 ego 任务空间跟丢了这个标签页（p1 从 tabs 中消失，后续关闭页面超时），会破坏 AI 驱动 |
| S4e | ego 的 AI 光标 | 不会被录进去 | ego 光标属于浏览器界面层，不在页面帧里；成片需要自己合成光标 |
| S5 | tabCapture 能否免手势 | **不通过** | 报错 `Extension has not been invoked for the current page (see activeTab permission)`，必须用户先点一下扩展 |

## 对架构的影响

1. **主方案成立**：`chrome.debugger` screencast 能达到 60fps，清晰度足够，不需要系统权限，也能和驱动方并存。tabCapture 只作为"人点一下开启"的可选档位。
2. **后台标签页：ego 下不是问题，Chrome 下是问题**。ego 下切换标签页、最小化、被遮挡都不断帧，AI 在后台录制时人可以照常用电脑。普通 Chrome 下标签页一进后台就断帧。对策：
   - 首版以 ego 为主要支持浏览器；Chrome 和 Edge 标为"被录制标签页需要保持前台"；
   - 不采用"移到独立窗口"（会破坏 ego 的任务空间）；
   - 录制器支持切换录制目标（`rec target <tab>`）：AI 换到新页面操作时跟着切换；
   - 断帧时在报告里标出"画面缺失区间"，不能让这段静默地显示成静止画面。
3. **帧率按需降采样**：60fps 的 JPEG 流约 3.7MB/s。守护进程应边接收边送给 FFmpeg，不落盘成单张 JPEG；或者降低 `everyNthFrame` 和 JPEG 质量。
4. **传输方式**：原型用每帧一次 HTTP POST，60fps 下没有问题；正式版改用 WebSocket，并加配对令牌。

## 待做

P0 完成。结论：主路径（扩展 + debugger screencast）可以进入 P1，首版以 ego 为主要浏览器；P1 需要包含"切换录制目标"和"断帧标记"。

遗留：
- ego 后台渲染属于观察到的行为，不是 ego 公开承诺的能力，ego 升级后需要回归测试；
- 验证用的扩展需要换成正式扩展（P1 已完成）。
