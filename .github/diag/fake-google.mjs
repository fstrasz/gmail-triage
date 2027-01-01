// Fake Gmail API over TLS with gzip + keep-alive, run as its own process.
import fs from "node:fs";
import https from "node:https";
import path from "node:path";
import zlib from "node:zlib";

const dir = import.meta.dirname;
const PER_LIST = Number(process.env.PER_LIST || 0); // messages returned per scan query
const FAIL_RATE = Number(process.env.FAIL_RATE || 0);
let conns = 0;
let open = 0;
let peakOpen = 0;
let reqs = 0;
const gz = (o) => zlib.gzipSync(JSON.stringify(o));
const labels = gz({
  labels: ["..VIP", "..OK", ".DelPend", ".QWN", ".HKU"].map((name, i) => ({
    id: `Label_${i}`,
    name,
  })),
});
const list = gz({
  messages: Array.from({ length: PER_LIST }, (_, i) => ({ id: `m${i}`, threadId: `t${i}` })),
  resultSizeEstimate: PER_LIST,
});
const meta = gz({
  id: "m0",
  threadId: "t0",
  labelIds: ["INBOX", "UNREAD"],
  snippet: "x".repeat(200),
  internalDate: "1700000000000",
  payload: {
    headers: [
      { name: "From", value: '"Drifted Name" <someone@example.com>' },
      { name: "Subject", value: "Synthetic subject" },
    ],
  },
});
const err = gz({ error: { code: 403, message: "Quota exceeded (synthetic)" } });
const server = https.createServer(
  {
    key: fs.readFileSync(path.join(dir, "key.pem")),
    cert: fs.readFileSync(path.join(dir, "cert.pem")),
    keepAliveTimeout: 240000,
  },
  (req, res) => {
    reqs++;
    if (req.url === "/__stats") return res.end(JSON.stringify({ conns, reqs, peakOpen }));
    const u = req.url;
    let body = list;
    let status = 200;
    if (u.includes("/labels")) body = labels;
    else if (/\/messages\/m\d+/.test(u)) body = meta;
    if (FAIL_RATE && body !== labels && Math.random() < FAIL_RATE) {
      status = 403;
      body = err;
    }
    setTimeout(() => {
      res.writeHead(status, {
        "content-type": "application/json; charset=UTF-8",
        "content-encoding": "gzip",
        "content-length": body.length,
      });
      res.end(body);
    }, Number(process.env.LATENCY_MS || 20));
  },
);
server.on("secureConnection", (s) => {
  conns++;
  peakOpen = Math.max(peakOpen, ++open);
  s.on("close", () => open--);
});
server.listen(Number(process.env.FAKE_PORT), "127.0.0.1", () => console.log("fake up"));
