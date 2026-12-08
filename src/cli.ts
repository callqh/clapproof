// clapproof CLI. Every command prints one JSON object; failures exit 1 with {"error": "..."}.
import { parseArgs } from "node:util";
import path from "node:path";
import { alive, call, ensureDaemon, waitForExtension } from "./client.ts";

const HELP = `clapproof — record AI browser self-tests as demo videos

  clapproof start --tab <url-part|title-part|tabId|active> [--title T] [--out DIR]
  clapproof step start <title> [--ac ID]
  clapproof step end --result pass|fail|unknown [--evidence TEXT]
  clapproof highlight --selector CSS [--label TEXT]
  clapproof note <text>
  clapproof target --tab <...>        switch the recorded tab
  clapproof stop [--render]            finish (writes report.html); --render also makes demo.mp4
  clapproof render <session-dir> [--no-cut] [--no-zoom] [--no-frame] [--no-cursor] [--no-pace]
  clapproof report <session-dir>       rebuild report.html
  clapproof status
  clapproof daemon start|stop|status
  clapproof mcp                        run as an MCP server (stdio)

Sessions are saved under ~/Movies/Clapproof/ by default.`;

const out = (data: unknown) => { process.stdout.write(JSON.stringify(data, null, 2) + "\n"); };
const fail = (msg: string): never => { out({ error: msg }); process.exit(1); };

async function main() {
  const { values: v, positionals: pos } = parseArgs({
    allowPositionals: true,
    options: {
      tab: { type: "string" }, title: { type: "string" }, out: { type: "string" },
      ac: { type: "string" }, result: { type: "string" }, evidence: { type: "string" },
      selector: { type: "string" }, label: { type: "string" },
      render: { type: "boolean" }, "no-cut": { type: "boolean" }, "no-zoom": { type: "boolean" }, "no-frame": { type: "boolean" }, "no-cursor": { type: "boolean" }, "no-pace": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [cmd, sub, ...rest] = pos;
  if (cmd === "mcp") { (await import("./mcp.ts")).serve(); return; }
  if (!cmd || v.help) { console.log(HELP); return; }
  const renderOptions = { cut: !v["no-cut"], zoom: !v["no-zoom"], frame: !v["no-frame"], cursor: !v["no-cursor"], pace: !v["no-pace"] };

  switch (cmd) {
    case "start":
      await ensureDaemon();
      await waitForExtension();
      return out(await call("start", { tab: v.tab ?? "active", title: v.title, out: v.out }));
    case "step":
      if (sub === "start") return out(await call("step", { action: "start", title: [v.title, ...rest].filter(Boolean).join(" ") || rest.join(" "), ac: v.ac }));
      if (sub === "end") return out(await call("step", { action: "end", result: v.result ?? "unknown", evidence: v.evidence }));
      return fail("usage: clapproof step start <title> | step end --result pass|fail|unknown");
    case "highlight":
      return out(await call("highlight", { selector: v.selector, label: v.label ?? [sub, ...rest].filter(Boolean).join(" ") }));
    case "note":
      return out(await call("note", { text: [sub, ...rest].filter(Boolean).join(" ") }));
    case "target":
      return out(await call("target", { tab: v.tab ?? sub }));
    case "stop":
      return out(await call("stop", { render: !!v.render, renderOptions }));
    case "render": {
      if (!sub) return fail("usage: clapproof render <session-dir>");
      await ensureDaemon();
      return out(await call("render", { dir: path.resolve(sub), options: renderOptions }));
    }
    case "report": {
      if (!sub) return fail("usage: clapproof report <session-dir>");
      await ensureDaemon();
      return out(await call("report", { dir: path.resolve(sub) }));
    }
    case "status":
      if (!(await alive())) return out({ daemon: "stopped" });
      return out(await call("health"));
    case "daemon":
      if (sub === "start") { await ensureDaemon(); return out(await call("health")); }
      if (sub === "stop") {
        if (!(await alive())) return out({ daemon: "stopped" });
        await call("shutdown", {});
        return out({ daemon: "stopped" });
      }
      return out((await alive()) ? await call("health") : { daemon: "stopped" });
  }
  fail(`unknown command "${cmd}". Run clapproof --help`);
}

main().catch((e) => fail(e.message));
