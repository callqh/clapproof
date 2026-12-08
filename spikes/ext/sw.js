// P0 spike service worker. Polls the local server for commands, records via CDP screencast.
const SERVER = "http://127.0.0.1:47800";
let rec = null; // { tabId, frames, startedAt }

async function post(path, body) {
  try {
    await fetch(SERVER + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  } catch (e) { /* server down */ }
}
const log = (msg, extra = {}) => post("/log", { t: Date.now(), msg, ...extra });

async function findTab(sel) {
  if (sel && sel !== "active") {
    const tabs = await chrome.tabs.query({});
    return tabs.find((t) => (t.url || "").includes(sel));
  }
  const [t] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return t;
}

async function evalIn(tabId, expression) {
  const r = await chrome.debugger.sendCommand({ tabId }, "Runtime.evaluate", { expression, returnByValue: true });
  return r?.result?.value;
}

chrome.debugger.onEvent.addListener(async (src, method, params) => {
  if (!rec || src.tabId !== rec.tabId) return;
  if (method === "Page.screencastFrame") {
    rec.frames++;
    const { data, metadata, sessionId } = params;
    // ack first so the browser keeps producing frames
    chrome.debugger.sendCommand({ tabId: rec.tabId }, "Page.screencastFrameAck", { sessionId }).catch(() => {});
    post("/frame", { ts: metadata.timestamp, w: metadata.deviceWidth, h: metadata.deviceHeight, data });
  }
});
chrome.debugger.onDetach.addListener((src, reason) => log("detached", { tabId: src.tabId, reason }));

async function start(cmd) {
  const tab = await findTab(cmd.tab);
  if (!tab) return log("no tab", { sel: cmd.tab });
  const target = { tabId: tab.id };
  await chrome.debugger.attach(target, "1.3");
  const before = await evalIn(tab.id, "({h: innerHeight, w: innerWidth, vis: document.visibilityState})");
  if (cmd.settleMs) await new Promise((r) => setTimeout(r, cmd.settleMs));
  const after = await evalIn(tab.id, "({h: innerHeight, w: innerWidth, vis: document.visibilityState, dpr: devicePixelRatio})");
  rec = { tabId: tab.id, frames: 0, startedAt: Date.now() };
  await chrome.debugger.sendCommand(target, "Page.startScreencast", {
    format: "jpeg", quality: cmd.quality ?? 85, maxWidth: cmd.maxWidth ?? 1920, maxHeight: cmd.maxHeight ?? 1920, everyNthFrame: 1,
  });
  log("started", { tabId: tab.id, url: tab.url, before, after });
}

async function stop() {
  if (!rec) return log("not recording");
  const { tabId, frames, startedAt } = rec;
  try { await chrome.debugger.sendCommand({ tabId }, "Page.stopScreencast"); } catch {}
  const vis = await evalIn(tabId, "document.visibilityState").catch(() => null);
  try { await chrome.debugger.detach({ tabId }); } catch {}
  rec = null;
  const secs = (Date.now() - startedAt) / 1000;
  log("stopped", { frames, secs, fps: +(frames / secs).toFixed(1), visAtStop: vis });
}

async function tryTabCapture(cmd) {
  const tab = await findTab(cmd.tab);
  try {
    const id = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
    log("tabCapture ok (no gesture)", { idPrefix: String(id).slice(0, 8) });
  } catch (e) {
    log("tabCapture failed", { error: String(e?.message || e) });
  }
}

async function isolate(cmd) {
  // Move the target tab into its own window so other tabs opened by the driver can't push it to the background.
  const tab = await findTab(cmd.tab);
  const w = await chrome.windows.create({ tabId: tab.id, focused: cmd.focused ?? false, left: cmd.left ?? 0, top: cmd.top ?? 0, width: cmd.width ?? 1280, height: cmd.height ?? 800 });
  log("isolated", { tabId: tab.id, windowId: w.id });
}
async function windowState(cmd) {
  const tab = await findTab(cmd.tab);
  await chrome.windows.update(tab.windowId, { state: cmd.state });
  log("windowState", { state: cmd.state });
}
let cover = null;
async function coverOn(cmd) {
  // Open a focused window exactly over the recorded tab's window to simulate occlusion.
  const tab = await findTab(cmd.tab);
  const w = await chrome.windows.get(tab.windowId);
  cover = await chrome.windows.create({ url: "about:blank", focused: true, left: w.left, top: w.top, width: w.width, height: w.height });
  log("cover on", { bounds: [w.left, w.top, w.width, w.height] });
}
async function coverOff() { if (cover) await chrome.windows.remove(cover.id); cover = null; log("cover off"); }
async function vis(cmd) {
  const tab = await findTab(cmd.tab);
  const v = await evalIn(tab.id, "document.visibilityState").catch((e) => "ERR " + e.message);
  log("vis", { tag: cmd.tag, v, frames: rec?.frames });
}
const handlers = { coverOn, coverOff, vis, start, stop, isolate, windowState, tabCapture: tryTabCapture, reload: () => chrome.runtime.reload(), ping: () => log("pong") };

async function loop() {
  try {
    const r = await fetch(SERVER + "/cmd");
    const cmds = await r.json();
    for (const c of cmds) {
      try { await handlers[c.cmd]?.(c); } catch (e) { log("cmd error", { cmd: c.cmd, error: String(e?.message || e) }); }
    }
  } catch (e) { /* server not up */ }
  chrome.runtime.getPlatformInfo(() => {}); // keep the worker alive
  setTimeout(loop, 300);
}
log("worker boot");
loop();
