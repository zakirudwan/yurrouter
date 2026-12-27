// Bench A/B Batch #59: Node YurRouter (custom-server.js) vs sidecar Rust
// (yur-sidecar YUR_API_RUST=1) dengan fixture SQLite yang sama.
//
// Mengukur endpoint read-only Batch #59 lewat HTTP penuh:
//   - GET /api/yur/free-rankings (default 24h)
//   - GET /api/yur/free-rankings?range=1h
//   - GET /api/yur/free-rankings?range=7d
//   - GET /api/yur/free-rankings?range=30d
// masing-masing c=1 dan c=8.
// Kedua target dilayani paralel untuk membandingkan:
//   Node   : klien -> Next production server (custom-server.js)
//   Rust   : klien -> yur-sidecar (handler Rust, YUR_API_RUST=1) -> SQLite
//            (hop HTTP sidecar ikut diukur, bukan pemanggilan fungsi murni)
//
// Body berisi checkedAt (waktu request) sehingga satu-satunya normalisasi
// adalah mengganti nilai checkedAt yang valid ISO-8601 ms dengan <checkedAt>
// sebelum hashing/paritas; field lain dibandingkan mentah.
//
// Skenario interleaved per round (urutan Node/Rust berganti tiap round),
// warmup per skenario, median/p95/p99 latency, throughput, CPU proses
// (/proc/<pid>/stat), RSS nyata + puncak (/proc/<pid>/status).
// Body kedua target diverifikasi sha256 identik sebelum mengukur; setiap
// run memverifikasi ulang sha256 terhadap hash Node dan (untuk target Rust)
// memastikan respons benar-benar dari handler Rust, bukan fallback Node.
//
// Node target WAJIB dijalankan dengan FREEPOOL_SYNC=off (timer boot
// free-pool menambah baris freeCatalog di tengah pengukuran).
//
// Pemakaian:
//   node rust/yur-sidecar/scripts/bench-batch59.mjs \
//     --node-port 20500 --node-pid <pid> \
//     --sidecar-port 20501 --sidecar-pid <pid> \
//     --token-file /home/boxd/bench59/data/bench59-cookie.txt \
//     --rounds 5 --out rust/yur-sidecar/scripts/bench-batch59-results-20261227.json

import http from "node:http";
import fs from "node:fs";
import crypto from "node:crypto";

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return fallback;
  return process.argv[i + 1];
}

const nodePort = Number(arg("node-port", "20500"));
const nodePid = Number(arg("node-pid"));
const sidecarPort = Number(arg("sidecar-port", "20501"));
const sidecarPid = Number(arg("sidecar-pid"));
const rounds = Number(arg("rounds", "5"));
const outPath = arg("out", "");
const warmup = Number(arg("warmup", "50"));
const total1 = Number(arg("total-c1", "1000"));
const total8 = Number(arg("total-c8", "1500"));
const tokenFile = arg("token-file", "");
const tokenArg = arg("token", "");
const cookieToken = tokenArg || (tokenFile ? fs.readFileSync(tokenFile, "utf8").trim() : "");

if (!nodePid || !sidecarPid || !cookieToken) {
  console.error("usage: --node-pid <pid> --sidecar-pid <pid> --token-file <file> [--node-port 20500] [--sidecar-port 20501] [--rounds 5] [--warmup 50] [--total-c1 1000] [--total-c8 1500] [--out file.json]");
  process.exit(2);
}

const targets = {
  node: { label: "Node", port: nodePort, pid: nodePid, agent: new http.Agent({ keepAlive: true, maxSockets: 64 }) },
  rust: { label: "Rust", port: sidecarPort, pid: sidecarPid, agent: new http.Agent({ keepAlive: true, maxSockets: 64 }) },
};

const scenarios = [];
{
  const headers = { cookie: `auth_token=${cookieToken}` };
  for (const [name, p] of [
    ["rankings-default", "/api/yur/free-rankings"],
    ["rankings-1h", "/api/yur/free-rankings?range=1h"],
    ["rankings-7d", "/api/yur/free-rankings?range=7d"],
    ["rankings-30d", "/api/yur/free-rankings?range=30d"],
  ]) {
    for (const [concurrency, total] of [[1, total1], [8, total8]]) {
      scenarios.push({
        name, path: p, headers, concurrency, total, expectStatus: 200,
      });
    }
  }
}

function request(target, scenario) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: "127.0.0.1",
      port: target.port,
      path: scenario.path,
      method: "GET",
      agent: target.agent,
      headers: { connection: "keep-alive", ...scenario.headers },
    }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        if (res.statusCode !== scenario.expectStatus) {
          reject(new Error(`${target.label} ${scenario.path}: HTTP ${res.statusCode}`));
          return;
        }
        resolve({ body: Buffer.concat(chunks), headers: res.headers });
      });
    });
    req.on("error", reject);
    req.end();
  });
}

const ISO_MS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
function normalizeBody(buf) {
  const text = buf.toString("utf8");
  const m = /^\{"checkedAt":"([^"]*)"/.exec(text);
  if (!m || !ISO_MS.test(m[1])) {
    throw new Error("checkedAt tidak valid pada body free-rankings");
  }
  return Buffer.from(text.replace(m[0], '{"checkedAt":"<checkedAt>"'));
}

// Respons handler Rust tidak membawa header keamanan Node (Next) dan
// `vary`-nya persis "Origin". Fallback ke Node akan mem-proxy header Node
// (`x-frame-options`, `content-security-policy`, `vary` berisi rsc, ...),
// jadi ketidakhadiran header itu membuktikan request dilayani Rust.
function assertRustHandled(target, scenario, res) {
  if (target.label !== "Rust") return;
  if (res.headers["x-frame-options"] !== undefined ||
      res.headers["content-security-policy"] !== undefined ||
      res.headers.vary !== "Origin") {
    throw new Error(
      `${target.label} ${scenario.path}: fallback Node terdeteksi ` +
      `(vary=${res.headers.vary})`);
  }
}

function procStats(pid) {
  const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
  const close = stat.lastIndexOf(")");
  const fields = stat.slice(close + 2).split(" ");
  const ticks = Number(fields[11]) + Number(fields[12]); // utime + stime
  const status = fs.readFileSync(`/proc/${pid}/status`, "utf8");
  const rssKb = Number((status.match(/VmRSS:\s+(\d+)/) || [])[1] || 0);
  const hwmKb = Number((status.match(/VmHWM:\s+(\d+)/) || [])[1] || 0);
  return { ticks, rssKb, hwmKb };
}

function quantile(sorted, q) {
  const idx = Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

function sha256(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

async function measure(target, scenario) {
  for (let i = 0; i < warmup; i++) {
    const res = await request(target, scenario);
    assertRustHandled(target, scenario, res);
    normalizeBody(res.body);
  }
  const lat = [];
  let bytes = -1;
  const s0 = procStats(target.pid);
  const t0 = process.hrtime.bigint();
  let next = 0;
  async function worker() {
    for (;;) {
      const i = next++;
      if (i >= scenario.total) return;
      const a = process.hrtime.bigint();
      const res = await request(target, scenario);
      const b = process.hrtime.bigint();
      assertRustHandled(target, scenario, res);
      const body = res.body;
      lat.push(Number(b - a) / 1e6);
      if (bytes === -1) bytes = body.length;
      else if (bytes !== body.length) throw new Error(`${target.label} ${scenario.path}: ukuran body berubah ${bytes} -> ${body.length}`);
      normalizeBody(body);
    }
  }
  await Promise.all(Array.from({ length: scenario.concurrency }, worker));
  const t1 = process.hrtime.bigint();
  const s1 = procStats(target.pid);
  const sorted = [...lat].sort((a, b) => a - b);
  const durSec = Number(t1 - t0) / 1e9;
  const cpuSec = (s1.ticks - s0.ticks) / 100;
  const after = await request(target, scenario);
  assertRustHandled(target, scenario, after);
  if (after.body.length !== bytes) {
    throw new Error(`${target.label} ${scenario.path}: ukuran body berubah ${bytes} -> ${after.body.length}`);
  }
  const afterSha = sha256(normalizeBody(after.body));
  if (afterSha !== scenario.expectedSha256) {
    throw new Error(
      `${target.label} ${scenario.path}: sha256 berubah ` +
      `${scenario.expectedSha256} -> ${afterSha}`);
  }
  return {
    scenario: scenario.name,
    path: scenario.path,
    concurrency: scenario.concurrency,
    total: scenario.total,
    bytes,
    bodyNormalization: "checkedAt -> <checkedAt>",
    sha256: afterSha,
    rps: scenario.total / durSec,
    durSec,
    meanMs: lat.reduce((a, b) => a + b, 0) / lat.length,
    p50Ms: quantile(sorted, 0.5),
    p95Ms: quantile(sorted, 0.95),
    p99Ms: quantile(sorted, 0.99),
    maxMs: sorted[sorted.length - 1],
    cpuSec,
    cpuPerReqMs: (cpuSec * 1000) / scenario.total,
    rssKb: s1.rssKb,
    hwmKb: s1.hwmKb,
  };
}

// Sanity: body parity for every scenario before measuring.
for (const sc of scenarios) {
  const [a, b] = await Promise.all([
    request(targets.node, sc),
    request(targets.rust, sc),
  ]);
  assertRustHandled(targets.rust, sc, b);
  const na = normalizeBody(a.body);
  const nb = normalizeBody(b.body);
  if (sha256(na) !== sha256(nb)) {
    console.error(`PARITY FAIL ${sc.name} ${sc.path}: Node ${a.body.length}B vs Rust ${b.body.length}B`);
    process.exit(1);
  }
  sc.expectedSha256 = sha256(na);
  console.log(`parity ok ${sc.name} c=${sc.concurrency} bytes=${a.body.length} sha256=${sc.expectedSha256} normalization=checkedAt rust_handler=ok`);
}

const runs = [];
for (let round = 1; round <= rounds; round++) {
  const order = round % 2 === 1 ? ["node", "rust"] : ["rust", "node"];
  for (const scenario of scenarios) {
    for (const key of order) {
      const r = await measure(targets[key], scenario);
      const entry = { round, target: key, label: targets[key].label, ...r };
      runs.push(entry);
      console.log(
        `${entry.label} r${round} ${entry.scenario} c=${entry.concurrency} n=${entry.total} ` +
        `rps=${entry.rps.toFixed(1)} p50=${entry.p50Ms.toFixed(2)} p95=${entry.p95Ms.toFixed(2)} ` +
        `p99=${entry.p99Ms.toFixed(2)} cpu/req=${entry.cpuPerReqMs.toFixed(3)}ms ` +
        `rss=${(entry.rssKb / 1024).toFixed(1)}MB hwm=${(entry.hwmKb / 1024).toFixed(1)}MB bytes=${entry.bytes}`,
      );
    }
  }
}

const finalStats = {
  node: procStats(nodePid),
  rust: procStats(sidecarPid),
  pids: { node: nodePid, rust: sidecarPid },
  ports: { node: nodePort, rust: sidecarPort },
};

if (outPath) fs.writeFileSync(outPath, JSON.stringify({ runs, finalStats }, null, 2));
for (const t of Object.values(targets)) t.agent.destroy();
