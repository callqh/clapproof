// MCP server (stdio, newline-delimited JSON-RPC 2.0). A thin wrapper over the daemon API so
// clients that cannot run shell commands can record. Nothing but protocol goes to stdout.
import path from "node:path";
import readline from "node:readline";
import { alive, call, ensureDaemon, waitForExtension } from "./client.ts";

const VERSION = "0.2.0";
const str = (description: string) => ({ type: "string", description });
const renderOpts = {
  type: "object",
  description: "Rendering switches; all default to true.",
  properties: { cut: { type: "boolean" }, zoom: { type: "boolean" }, frame: { type: "boolean" }, cursor: { type: "boolean" }, pace: { type: "boolean" } },
};

type Tool = { name: string; description: string; inputSchema: object; run: (a: any) => Promise<unknown> };
const tools: Tool[] = [
  {
    name: "recording_start",
    description: "Start recording a browser tab (Chromium with the Clapproof extension, e.g. ego). Call before driving the page. For demos, wait ~600ms after each action so every step is visible.",
    inputSchema: { type: "object", properties: { tab: str("Tab to record: part of its URL or title, a tabId, or \"active\"."), title: str("Session title, e.g. the feature under test."), out: str("Optional output directory.") }, required: ["tab"] },
    run: async (a) => { await ensureDaemon(); await waitForExtension(); return call("start", { tab: a.tab, title: a.title, out: a.out }); },
  },
  {
    name: "recording_step_start",
    description: "Begin one acceptance criterion (AC). Its title becomes the video caption and a report section.",
    inputSchema: { type: "object", properties: { title: str("What this step verifies."), ac: str("AC id, e.g. AC2.") }, required: ["title"] },
    run: (a) => call("step", { action: "start", title: a.title, ac: a.ac }),
  },
  {
    name: "recording_step_end",
    description: "Finish the current step with a verdict. Always give evidence (asserted text, element state, console/network errors); a pass without evidence is shown as unverified.",
    inputSchema: { type: "object", properties: { result: { type: "string", enum: ["pass", "fail", "unknown"] }, evidence: str("Why: what was checked and what was observed.") }, required: ["result"] },
    run: (a) => call("step", { action: "end", result: a.result, evidence: a.evidence }),
  },
  {
    name: "recording_highlight",
    description: "Mark the element that shows the result of the current step (used for camera framing and the report).",
    inputSchema: { type: "object", properties: { selector: str("CSS selector of the result element."), label: str("Short description, e.g. \"状态已更新\".") }, required: ["selector"] },
    run: (a) => call("highlight", { selector: a.selector, label: a.label }),
  },
  {
    name: "recording_note",
    description: "Add a free-form note to the session log and report.",
    inputSchema: { type: "object", properties: { text: str("Note text.") }, required: ["text"] },
    run: (a) => call("note", { text: a.text }),
  },
  {
    name: "recording_target",
    description: "Switch recording to another tab (e.g. after the app opens a new page).",
    inputSchema: { type: "object", properties: { tab: str("URL part, title part, tabId or \"active\".") }, required: ["tab"] },
    run: (a) => call("target", { tab: a.tab }),
  },
  {
    name: "recording_stop",
    description: "Stop recording. Writes source.mp4 and report.html; with render=true also demo.mp4. Give the report path to the human reviewer.",
    inputSchema: { type: "object", properties: { render: { type: "boolean", description: "Also render demo.mp4 (default true)." }, options: renderOpts } },
    run: (a) => call("stop", { render: a.render ?? true, renderOptions: a.options ?? {} }),
  },
  {
    name: "recording_render",
    description: "Re-render demo.mp4 and report.html for a finished session directory.",
    inputSchema: { type: "object", properties: { dir: str("Session directory."), options: renderOpts }, required: ["dir"] },
    run: async (a) => { await ensureDaemon(); return call("render", { dir: path.resolve(a.dir), options: a.options ?? {} }); },
  },
  {
    name: "recording_status",
    description: "Daemon, extension and current session status.",
    inputSchema: { type: "object", properties: {} },
    run: async () => ((await alive()) ? call("health") : { daemon: "stopped" }),
  },
];

const send = (msg: object) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");

async function handle(req: any) {
  const { id, method, params } = req;
  if (id === undefined || id === null) return; // notification
  try {
    switch (method) {
      case "initialize":
        return send({ id, result: { protocolVersion: params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "clapproof", version: VERSION } } });
      case "ping":
        return send({ id, result: {} });
      case "tools/list":
        return send({ id, result: { tools: tools.map(({ run, ...t }) => t) } });
      case "tools/call": {
        const tool = tools.find((t) => t.name === params?.name);
        if (!tool) return send({ id, error: { code: -32602, message: `unknown tool ${params?.name}` } });
        try {
          const data = await tool.run(params.arguments ?? {});
          return send({ id, result: { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] } });
        } catch (e: any) {
          return send({ id, result: { content: [{ type: "text", text: `error: ${e.message}` }], isError: true } });
        }
      }
      default:
        return send({ id, error: { code: -32601, message: `method not found: ${method}` } });
    }
  } catch (e: any) {
    send({ id, error: { code: -32603, message: e.message } });
  }
}

export function serve() {
  const rl = readline.createInterface({ input: process.stdin });
  rl.on("line", (l) => {
    if (!l.trim()) return;
    let req: any;
    try { req = JSON.parse(l); } catch { return send({ id: null, error: { code: -32700, message: "parse error" } }); }
    void handle(req);
  });
}
