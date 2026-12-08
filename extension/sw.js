// Clapproof service worker.
// Long-polls the local daemon for commands, captures the named tab with CDP screencast,
// and forwards frames plus DOM interaction events (from content.js) to the daemon.
const DAEMON = "http://127.0.0.1:47800";
let rec = null; // { tabId, url }

const HEADERS = { "content-type": "application/json", "x-clapproof-ext": "1" };
const post = (path, body) => fetch(DAEMON + path, { method: "POST", headers: HEADERS, body: JSON.stringify(body) }).catch(() => {});
const event = (kind, data = {}) => post("/ext/event", { kind, t: Date.now() / 1000, ...data });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function findTab(sel) {
  if (sel === undefined || sel === "active") {
    const [t] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    return t;
  }
  if (/^\d+$/.test(String(sel))) return chrome.tabs.get(Number(sel));
  const tabs = await chrome.tabs.query({});
  const hits = tabs.filter((t) => (t.url || "").includes(sel) || (t.title || "").includes(sel));
  if (hits.length > 1) {
    // Prefer the active one among matches, else the most recently accessed.
    return hits.find((t) => t.active) || hits.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0];
  }
  return hits[0];
}

async function inject(tabId) {
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
  } catch (e) {
    event("warn", { message: "content script not injected: " + (e?.message || e) });
  }
}

async function attach({ tab: sel, maxWidth = 1920, quality = 85 }) {
  const tab = await findTab(sel);
  if (!tab) throw new Error(`no tab matches "${sel}"`);
  if (/^(chrome|edge|about|devtools):/.test(tab.url || "")) throw new Error(`cannot record browser page ${tab.url}`);
  const target = { tabId: tab.id };
  try {
    await chrome.debugger.attach(target, "1.3");
  } catch (e) {
    // A previous session that ended without detaching (e.g. the daemon died) leaves our own
    // debugger on the tab. Drop it and retry once; another tool's debugger still errors.
    if (!/already attached/i.test(e?.message || "")) throw e;
    await chrome.debugger.detach(target).catch(() => {});
    await chrome.debugger.attach(target, "1.3");
  }
  await sleep(300); // let any debugger infobar settle the layout before the first frame
  const vp = await chrome.debugger.sendCommand(target, "Runtime.evaluate", {
    expression: "({w: innerWidth, h: innerHeight, dpr: devicePixelRatio})",
    returnByValue: true,
  });
  rec = { tabId: tab.id, url: tab.url };
  await chrome.debugger.sendCommand(target, "Page.startScreencast", {
    format: "jpeg", quality, maxWidth, maxHeight: maxWidth, everyNthFrame: 1,
  });
  await inject(tab.id);
  return { tabId: tab.id, url: tab.url, title: tab.title, viewport: vp?.result?.value };
}

async function detach() {
  if (!rec) return { detached: false };
  const { tabId } = rec;
  rec = null;
  try { await chrome.debugger.sendCommand({ tabId }, "Page.stopScreencast"); } catch {}
  try { await chrome.debugger.detach({ tabId }); } catch {}
  try { await chrome.tabs.sendMessage(tabId, { type: "clapproof:off" }); } catch {}
  return { detached: true, tabId };
}

async function locate({ selector }) {
  if (!rec) throw new Error("not recording");
  const r = await chrome.tabs.sendMessage(rec.tabId, { type: "clapproof:locate", selector });
  if (!r || r.error) throw new Error(r?.error || "locate failed");
  return r;
}

chrome.debugger.onEvent.addListener((src, method, params) => {
  if (!rec || src.tabId !== rec.tabId || method !== "Page.screencastFrame") return;
  chrome.debugger.sendCommand({ tabId: rec.tabId }, "Page.screencastFrameAck", { sessionId: params.sessionId }).catch(() => {});
  post("/ext/frame", { ts: params.metadata.timestamp, data: params.data });
});

chrome.debugger.onDetach.addListener((src, reason) => {
  if (rec && src.tabId === rec.tabId) {
    rec = null;
    event("capture_lost", { reason });
  }
});

chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (!rec || tabId !== rec.tabId) return;
  if (info.url) event("navigate", { url: info.url });
  if (info.status === "complete") inject(tabId);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  if (rec && tabId === rec.tabId) { rec = null; event("capture_lost", { reason: "tab_closed" }); }
});

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg?.type === "clapproof:dom" && rec && sender.tab?.id === rec.tabId) post("/ext/event", { kind: "dom", ...msg.event });
});

const handlers = {
  attach,
  detach,
  retarget: async (cmd) => { await detach(); return attach(cmd); },
  locate,
  ping: async () => ({ pong: true, recording: !!rec }),
};

async function loop() {
  for (;;) {
    try {
      const r = await fetch(DAEMON + "/ext/poll?v=" + chrome.runtime.getManifest().version, { headers: HEADERS });
      const cmds = r.ok ? await r.json() : [];
      for (const c of cmds) {
        try {
          const result = await handlers[c.cmd](c);
          post("/ext/reply", { id: c.id, ok: true, result });
        } catch (e) {
          post("/ext/reply", { id: c.id, ok: false, error: String(e?.message || e) });
        }
      }
    } catch {
      await sleep(1000); // daemon not running
    }
    chrome.runtime.getPlatformInfo(() => {}); // keep the worker alive between polls
  }
}
loop();
