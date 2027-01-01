// Runs the app's real scan (app/lib/scheduler.js scanAll) against fake-google and samples memory.
// env: APP (app dir), ENTRIES, SECONDS, GAP_MS, FAKE_PORT, PER_LIST, FAIL_RATE, OUT
import { spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
process.env.ANTHROPIC_API_KEY = "synthetic";
const APP = process.env.APP;
const ENTRIES = Number(process.env.ENTRIES || 781);
const SECONDS = Number(process.env.SECONDS_RUN || 45);
const GAP = Number(process.env.GAP_MS || 200);
const PORT = process.env.FAKE_PORT;
const dir = import.meta.dirname;

const work = fs.mkdtempSync(path.join(os.tmpdir(), "8077-run-"));
process.chdir(work);
const entry = (i) => ({ email: `s${i}@example.com`, name: `Name ${i}`, reason: "r" });
const split = (n) => Array.from({ length: n }, (_, i) => entry(i));
const b = Math.round(ENTRIES * 0.45);
const v = Math.round(ENTRIES * 0.18);
fs.writeFileSync("blocklist.json", JSON.stringify(split(b)));
fs.writeFileSync("viplist.json", JSON.stringify(split(v)));
fs.writeFileSync("oklist.json", JSON.stringify(split(ENTRIES - b - v)));
fs.writeFileSync("rules.json", "[]");
fs.writeFileSync("settings.json", JSON.stringify({ readTriageEnabled: false }));
fs.writeFileSync(
  "credentials.json",
  JSON.stringify({ installed: { client_id: "x", client_secret: "x", redirect_uris: ["http://localhost"] } }),
);
fs.writeFileSync(
  "token.json",
  JSON.stringify({ access_token: "synthetic", refresh_token: "x", expiry_date: Date.now() + 9e8 }),
);

const fake = spawn(process.execPath, [path.join(dir, "fake-google.mjs")], {
  env: { ...process.env, NODE_OPTIONS: "" },
  stdio: ["ignore", "pipe", "inherit"],
});
await new Promise((r) => fake.stdout.once("data", r));

const require = createRequire(path.join(APP, "package.json"));
// Loopback only: any hostname lookup fails, so nothing can leave this machine.
const dns = require("dns");
dns.lookup = (host, opts, cb) => {
  const done = typeof opts === "function" ? opts : cb;
  process.nextTick(done, new Error("BLOCKED non-local host " + host));
};
const blocked = await new Promise((r) =>
  require("https").get("https://gmail.googleapis.com/", () => r(false)).on("error", (e) => r(e.message)),
);
if (!String(blocked).startsWith("BLOCKED")) throw new Error("network guard not active: " + blocked);
console.log("guard:", blocked);
const load = (f) => import(pathToFileURL(path.join(APP, "lib", f)).href);
const { scanAll } = await load("scheduler.js");
const lib = await load("gmail.js");
const gmail = await (lib.getScanGmailClient ?? lib.getGmailClient)();
if (process.env.SOCKETS) gmail.context._options.agent.maxSockets = Number(process.env.SOCKETS);
console.log("client:", gmail.context._options.agent?.maxSockets ?? "default agent");
gmail.context._options.rootUrl = `https://127.0.0.1:${PORT}/`;

const mb = (x) => Math.round(x / 1048576);
const rows = [];
const sample = (tag) => {
  const m = process.memoryUsage();
  rows.push({ tag, rss: mb(m.rss), heapTotal: mb(m.heapTotal), heapUsed: mb(m.heapUsed), external: mb(m.external), arrayBuffers: mb(m.arrayBuffers), handles: process.getActiveResourcesInfo().length });
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
sample("start");
const t0 = Date.now();
let slowest = 0;
let n = 0;
let failed = 0;
while (Date.now() - t0 < SECONDS * 1000) {
  const s0 = Date.now();
  try {
    await scanAll(gmail);
    slowest = Math.max(slowest, Date.now() - s0);
  } catch (e) {
    if (!failed) console.log("FIRST ERROR:", e.message, e.code, e.config?.url, e.cause?.message);
    failed++;
    await sleep(300);
  }
  n++;
  if (n === 1 || n % Number(process.env.EVERY || 5) === 0) sample(`scan ${n}`);
  await sleep(GAP);
}
sample(`scan ${n} (end)`);
if (global.gc) {
  for (let i = 0; i < 3; i++) {
    global.gc();
    await sleep(500);
  }
  sample("after gc");
  await sleep(6000);
  global.gc();
  await sleep(300);
  sample("idle 6s + gc");
}
const stats = await new Promise((r) => {
  require("https").get(`https://127.0.0.1:${PORT}/__stats`, { agent: false, rejectUnauthorized: false }, (res) => {
    let s = "";
    res.on("data", (d) => (s += d));
    res.on("end", () => r(s));
  });
});
console.log(`node ${process.version} entries=${ENTRIES} scans=${n} failed=${failed} slowestScanMs=${slowest} server=${stats}`);
console.table(rows);
fake.kill();
process.exit(0);
