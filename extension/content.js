// Clapproof content script: reports what was clicked or focused (never typed values).
(() => {
  if (window.__agentRec) { window.__agentRec.on = true; return; }
  const state = (window.__agentRec = { on: true });
  const INTERACTIVE = 'button,a,input,select,textarea,label,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=radio],[role=option],[onclick]';
  const norm = (r) => ({ x: r.left / innerWidth, y: r.top / innerHeight, w: r.width / innerWidth, h: r.height / innerHeight });
  const clean = (s) => (s || "").replace(/\s+/g, " ").trim().slice(0, 80);
  function selectorOf(el) {
    if (el.id) return "#" + CSS.escape(el.id);
    const parts = [];
    for (let n = el; n && n.nodeType === 1 && parts.length < 4; n = n.parentElement) {
      let p = n.tagName.toLowerCase();
      if (n.classList.length) p += "." + [...n.classList].slice(0, 2).map((c) => CSS.escape(c)).join(".");
      parts.unshift(p);
      if (n.id) { parts[0] = "#" + CSS.escape(n.id); break; }
    }
    return parts.join(" > ");
  }
  function describe(raw) {
    const el = (raw.closest && raw.closest(INTERACTIVE)) || raw;
    const isField = /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName);
    return {
      bbox: norm(el.getBoundingClientRect()),
      text: clean(el.getAttribute("aria-label") || (isField ? el.getAttribute("placeholder") || el.name : el.innerText || el.value)),
      role: el.getAttribute("role") || el.tagName.toLowerCase(),
      selector: selectorOf(el),
    };
  }
  const send = (event) => {
    if (!state.on) return;
    try { chrome.runtime.sendMessage({ type: "clapproof:dom", event: { t: Date.now() / 1000, ...event } }); } catch {}
  };
  addEventListener("pointerdown", (e) => {
    if (!e.isPrimary) return;
    send({ type: "click", x: e.clientX / innerWidth, y: e.clientY / innerHeight, target: describe(e.target) });
  }, true);
  addEventListener("focusin", (e) => {
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable) send({ type: "focus", target: describe(e.target) });
  }, true);
  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg?.type === "clapproof:off") state.on = false;
    if (msg?.type === "clapproof:locate") {
      const el = document.querySelector(msg.selector);
      if (!el) reply({ error: `selector not found: ${msg.selector}` });
      else reply(describe(el));
    }
  });
})();
