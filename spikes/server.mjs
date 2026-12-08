// P0 spike receiver. Usage: node server.mjs <outDir>
// Control: curl -XPOST localhost:47800/control -d '{"cmd":"start","tab":"active"}'
import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const out = path.resolve(process.argv[2] || "out/run");
fs.mkdirSync(out, { recursive: true });
const queue = [];
let n = 0;
const ts = [];
const logFile = path.join(out, "log.jsonl");

const body = (req) => new Promise((res) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => res(b ? JSON.parse(b) : {})); });

http.createServer(async (req, res) => {
  if (req.url === "/cmd") { res.end(JSON.stringify(queue.splice(0))); return; }
  const b = req.method === "POST" ? await body(req) : {};
  if (req.url === "/control") { queue.push(b); console.log("queued", b); }
  else if (req.url === "/frame") {
    fs.writeFileSync(path.join(out, `f${String(n++).padStart(5, "0")}.jpg`), Buffer.from(b.data, "base64"));
    ts.push({ ts: b.ts, w: b.w, h: b.h });
    if (n % 30 === 0) fs.writeFileSync(path.join(out, "ts.json"), JSON.stringify(ts));
  } else if (req.url === "/log") {
    fs.appendFileSync(logFile, JSON.stringify(b) + "\n"); console.log("log", JSON.stringify(b));
    if (b.msg === "stopped") fs.writeFileSync(path.join(out, "ts.json"), JSON.stringify(ts));
  }
  res.setHeader("access-control-allow-origin", "*");
  res.end("ok");
}).listen(47800, "127.0.0.1", () => console.log("listening 47800 ->", out));
