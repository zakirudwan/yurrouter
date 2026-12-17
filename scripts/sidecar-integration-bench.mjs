// Integrasi + bench sidecar Rust lawan upstream Node mock yang meniru guard
// custom-server: header kepercayaan klien tidak boleh lolos, XFF distempel peer.
//
// Mode --real-node: bench lawan Node YurRouter ASLI (custom-server.js +
// build .next yang ada di repo) di port bebas + DATA_DIR segar sementara,
// BUKAN produksi 20129. Alur: boot -> login INITIAL_PASSWORD acak ->
// buat API key -> matikan pxpipe -> restart Node (RSS bersih) -> spawn
// sidecar -> auth guard matrix + SSE streaming + latency/TTFT interleaved
// direct vs sidecar + /v1/models + burst konkuren + RSS process-group.
// SSE memakai jalur bypass asli Node (claude-cli "Warmup", tanpa provider
// eksternal) SESUDAH auth API key lolos — jadi yang diukur hop
// sidecar+guard+handler Node, bukan latency provider.
// Env: YUR_BENCH_NODE_PORT (20329), YUR_BENCH_SIDECAR_PORT (20330),
// YUR_BENCH_N (60 pasang), YUR_BENCH_KEEP_DATA=1 (simpan DATA_DIR tmp).
import http from "http";
import net from "net";
import os from "os";
import path from "path";
import crypto from "crypto";
import { spawn } from "child_process";
import { fileURLToPath } from "url";
import fs from "fs";

if (process.argv.includes("--real-node")) {
  process.exit(await benchRealNode());
}

async function benchRealNode() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const binRaw = process.env.YUR_SIDECAR_BIN || "rust/yur-sidecar/target/release/yur-sidecar";
  const bin = path.isAbsolute(binRaw) ? binRaw : path.join(root, binRaw);
  if (!fs.existsSync(bin)) { console.error("binary sidecar belum ada:", bin); return 2; }
  const nodePort = +(process.env.YUR_BENCH_NODE_PORT || 20329);
  const sidePort = +(process.env.YUR_BENCH_SIDECAR_PORT || 20330);
  const N = Math.min(500, Math.max(10, +(process.env.YUR_BENCH_N || 60)));
  if ([nodePort, sidePort].includes(20129) || nodePort === sidePort) {
    console.error("port bench tidak boleh 20129 (produksi) / sama:", nodePort, sidePort); return 2;
  }
  const portFree = (p) => new Promise((res) => {
    const s = net.createServer(); s.once("error", () => res(false));
    s.listen(p, "127.0.0.1", () => s.close(() => res(true)));
  });
  for (const p of [nodePort, sidePort]) if (!(await portFree(p))) { console.error("port dipakai:", p); return 2; }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "yur-sidecar-bench-"));
  const dataDir = path.join(tmp, "data"); fs.mkdirSync(dataDir);
  const nodeLog = path.join(tmp, "node.log"), sideLog = path.join(tmp, "sidecar.log");
  const password = crypto.randomBytes(18).toString("hex"); // tidak pernah dicetak
  const cleanEnv = () => {
    const e = { ...process.env };
    for (const k of Object.keys(e)) if (/proxy/i.test(k) || k.startsWith("YUR_SIDECAR") || k === "YUR_NODE_UPSTREAM") delete e[k];
    e.NO_PROXY = e.no_proxy = "127.0.0.1,localhost";
    return e;
  };
  const spawnGroup = (cmd, args, env, logFile) => {
    const fd = fs.openSync(logFile, "a");
    const child = spawn(cmd, args, { cwd: root, env, detached: true, stdio: ["ignore", fd, fd] });
    fs.closeSync(fd); return child;
  };
  const killGroup = async (child) => {
    if (!child) return;
    try { process.kill(-child.pid, "SIGTERM"); } catch {}
    for (let i = 0; i < 40; i++) {
      try { process.kill(-child.pid, 0); } catch { return; }
      await new Promise((r) => setTimeout(r, 250));
    }
    try { process.kill(-child.pid, "SIGKILL"); } catch {}
  };
  // RSS total satu process-group (Node = custom-server + next-server worker).
  const rssGroupMB = (pgid) => {
    let kb = 0;
    for (const name of fs.readdirSync("/proc")) {
      if (!/^\d+$/.test(name)) continue;
      try {
        const stat = fs.readFileSync(`/proc/${name}/stat`, "utf8");
        const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
        if (+fields[2] !== pgid) continue; // pgrp
        kb += +(fs.readFileSync(`/proc/${name}/status`, "utf8").match(/VmRSS:\s+(\d+)/)?.[1] || 0);
      } catch {}
    }
    return +(kb / 1024).toFixed(1);
  };
  const waitHealth = async (url, timeoutMs = 90000) => {
    const t0 = performance.now();
    for (;;) {
      try { const r = await fetch(url, { signal: AbortSignal.timeout(5000) }); if (r.ok) { await r.text(); return Math.round(performance.now() - t0); } } catch {}
      if (performance.now() - t0 > timeoutMs) throw new Error("health timeout " + url);
      await new Promise((r) => setTimeout(r, 250));
    }
  };
  const nodeEnv = () => ({
    ...cleanEnv(), DATA_DIR: dataDir, INITIAL_PASSWORD: password, NODE_ENV: "production",
    HOSTNAME: "127.0.0.1", PORT: String(nodePort), BASE_URL: `http://127.0.0.1:${nodePort}`,
    NEXT_PUBLIC_BASE_URL: `http://127.0.0.1:${nodePort}`, MODEL_CATALOG_SYNC: "off",
    FREEPOOL_SYNC: "off", NEXT_TELEMETRY_DISABLED: "1",
  });
  const startNode = () => spawnGroup(process.execPath,
    ["custom-server.js", "--port", String(nodePort), "--hostname", "127.0.0.1"], nodeEnv(), nodeLog);
  const direct = `http://127.0.0.1:${nodePort}`, via = `http://127.0.0.1:${sidePort}`;
  const loadStart = os.loadavg().map((x) => +x.toFixed(2));
  let node = null, side = null, ok = false;
  try {
    // Boot 1: setup kredensial bench di DATA_DIR segar.
    node = startNode();
    const boot1Ms = await waitHealth(direct + "/api/health");
    const login = await fetch(direct + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password }) });
    if (!login.ok) throw new Error("login bench gagal HTTP " + login.status);
    await login.text();
    const cookie = (login.headers.getSetCookie?.() || []).map((c) => c.split(";")[0]).join("; ");
    const keyRes = await fetch(direct + "/api/keys", { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ name: "sidecar-bench" }) });
    const keyJson = await keyRes.json().catch(() => ({}));
    if (!keyRes.ok || !keyJson.key) throw new Error("buat API key bench gagal HTTP " + keyRes.status);
    const apiKey = keyJson.key; // tidak pernah dicetak
    // Rate limit default 120 rpm/key akan 429 di tengah bench (>200 req);
    // naikkan khusus key bench ini di DATA_DIR sementara.
    const rl = await fetch(direct + "/api/yur/security/rate-limit", { method: "PUT", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ keyId: keyJson.id, rpmLimit: 100000, tpmLimit: 100000000 }) });
    await rl.text();
    if (!rl.ok) throw new Error("set rpmLimit key bench gagal HTTP " + rl.status);
    // pxpipe auto-install saat boot pertama = noise CPU/network; matikan
    // lalu restart supaya bench + RSS bersih. Tunggu boot pxpipe selesai
    // dulu supaya tidak ada npm yatim yang jalan selama bench.
    const patch = await fetch(direct + "/api/settings", { method: "PATCH", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ pxpipeEnabled: false, pxpipeAutoInstall: false }) });
    await patch.text();
    const pxT0 = performance.now(); let pxSettled = false;
    while (performance.now() - pxT0 < 90000) {
      const log = fs.existsSync(nodeLog) ? fs.readFileSync(nodeLog, "utf8") : "";
      if (log.includes("[pxpipe] boot:") || log.includes("[pxpipe] boot failed")) { pxSettled = true; break; }
      await new Promise((r) => setTimeout(r, 500));
    }
    await killGroup(node); node = null;
    for (let i = 0; i < 40 && !(await portFree(nodePort)); i++) await new Promise((r) => setTimeout(r, 250));

    // Boot 2: instance yang di-bench.
    node = startNode();
    const boot2Ms = await waitHealth(direct + "/api/health");
    side = spawnGroup(bin, [], { PATH: process.env.PATH, NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost", YUR_SIDECAR: "1", YUR_SIDECAR_PORT: String(sidePort), YUR_NODE_UPSTREAM: direct }, sideLog);
    await waitHealth(via + "/health", 15000);

    const body = JSON.stringify({ model: "bench/no-provider", stream: true, messages: [{ role: "user", content: "Warmup" }] });
    const chat = async (base, headers = {}) => {
      const t0 = performance.now();
      const r = await fetch(base + "/v1/chat/completions", { method: "POST", signal: AbortSignal.timeout(30000), headers: { "content-type": "application/json", "user-agent": "claude-cli/bench", ...headers }, body });
      const headersMs = performance.now() - t0;
      let firstChunkMs = null, bytes = 0, text = "";
      const reader = r.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (firstChunkMs === null) firstChunkMs = performance.now() - t0;
        bytes += value.length; text += Buffer.from(value).toString("utf8");
      }
      return { status: r.status, headersMs, firstChunkMs: firstChunkMs ?? headersMs, totalMs: performance.now() - t0, bytes, text };
    };
    const errMsg = (t) => { try { const j = JSON.parse(t); return String(j.error?.message || j.error || "").slice(0, 80); } catch { return t.slice(0, 80); } };
    const auth = { authorization: `Bearer ${apiKey}` };
    const spoof = { "x-forwarded-for": "127.0.0.1", "x-9r-real-ip": "127.0.0.1", "cf-connecting-ip": "127.0.0.1", "x-yur-public": "1" };
    // Auth guard matrix (valid SSE direct dulu = cold route, sidecar sesudahnya).
    const m = {};
    m.directNoKey = await chat(direct); m.directInvalid = await chat(direct, { authorization: "Bearer sk-invalid-bench" });
    m.directSpoofNoKey = await chat(direct, { "x-forwarded-for": "1.2.3.4", "x-9r-real-ip": "127.0.0.1" });
    m.directValid = await chat(direct, auth);
    m.sidecarNoKey = await chat(via); m.sidecarInvalid = await chat(via, { authorization: "Bearer sk-invalid-bench" });
    m.sidecarSpoofNoKey = await chat(via, spoof);
    m.sidecarValid = await chat(via, auth);
    const trav = await fetch(via + "/v1/%2e%2e/api/keys"); await trav.text();
    const nonV1 = await fetch(via + "/api/keys"); await nonV1.text();
    // Backslash mentah wajib raw http.request: fetch/URL WHATWG
    // menormalisasi '\' jadi '/' sebelum terkirim, jadi tidak
    // membuktikan apa-apa. Upstream juga menormalisasi begitu,
    // /v1/..\api/keys harus ditolak sidecar 404, bukan diteruskan.
    const rawStatus = (path) => new Promise((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port: sidePort, path, method: "GET" }, (res) => {
        res.resume(); res.on("end", () => resolve(res.statusCode));
      });
      req.on("error", reject); req.end();
    });
    const backslashTrav = await rawStatus("/v1/..\\api/keys");
    const backslashEncoded = await rawStatus("/v1/..%5capi/keys");
    const authMatrix = Object.fromEntries(Object.entries(m).map(([k, v]) => [k, { status: v.status, ms: +v.totalMs.toFixed(1), ...(v.status === 200 ? { sseDone: v.text.includes("[DONE]"), bytes: v.bytes } : { error: errMsg(v.text) }) }]));
    const checks = {
      directNoKey401: m.directNoKey.status === 401,
      directInvalid401: m.directInvalid.status === 401,
      directSpoofNoKey401: m.directSpoofNoKey.status === 401,
      directValidSse: m.directValid.status === 200 && m.directValid.text.includes("[DONE]"),
      sidecarNoKey401: m.sidecarNoKey.status === 401,
      sidecarInvalid401: m.sidecarInvalid.status === 401,
      sidecarSpoofTrustNoKey401: m.sidecarSpoofNoKey.status === 401,
      sidecarValidSse: m.sidecarValid.status === 200 && m.sidecarValid.text.includes("[DONE]"),
      traversal404: trav.status === 404,
      backslashTraversal404: backslashTrav === 404,
      backslashEncoded404: backslashEncoded === 404,
      nonV1_404: nonV1.status === 404,
    };

    const stats = (arr) => {
      const s = [...arr].sort((a, b) => a - b), q = (p) => +s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)].toFixed(2);
      return { n: s.length, min: +s[0].toFixed(2), median: q(0.5), p95: q(0.95), max: +s[s.length - 1].toFixed(2), mean: +(s.reduce((a, b) => a + b, 0) / s.length).toFixed(2) };
    };
    // Warmup 10 pasang, lalu N pasang interleaved AB/BA bergantian urutan
    // supaya drift beban VM tidak menghukum satu jalur. Sekuensial (conc=1).
    for (let i = 0; i < 10; i++) { await chat(direct, auth); await chat(via, auth); }
    const rssStart = { node: rssGroupMB(node.pid), sidecar: rssGroupMB(side.pid) };
    let rssMax = { ...rssStart };
    const pairs = [];
    for (let i = 0; i < N; i++) {
      let d, s;
      if (i % 2 === 0) { d = await chat(direct, auth); s = await chat(via, auth); }
      else { s = await chat(via, auth); d = await chat(direct, auth); }
      if (d.status !== 200 || s.status !== 200 || !d.text.includes("[DONE]") || !s.text.includes("[DONE]"))
        throw new Error(`SSE bench gagal pair ${i}: direct=${d.status} sidecar=${s.status}`);
      pairs.push({ d, s });
      if (i % 10 === 9) { rssMax.node = Math.max(rssMax.node, rssGroupMB(node.pid)); rssMax.sidecar = Math.max(rssMax.sidecar, rssGroupMB(side.pid)); }
    }
    const sseBench = {
      pairs: N, concurrency: 1, order: "interleaved AB/BA",
      direct: { headersMs: stats(pairs.map((p) => p.d.headersMs)), ttftFirstChunkMs: stats(pairs.map((p) => p.d.firstChunkMs)), totalMs: stats(pairs.map((p) => p.d.totalMs)) },
      sidecar: { headersMs: stats(pairs.map((p) => p.s.headersMs)), ttftFirstChunkMs: stats(pairs.map((p) => p.s.firstChunkMs)), totalMs: stats(pairs.map((p) => p.s.totalMs)) },
      pairedDeltaSidecarMinusDirectMs: {
        ttftFirstChunk: stats(pairs.map((p) => p.s.firstChunkMs - p.d.firstChunkMs)),
        total: stats(pairs.map((p) => p.s.totalMs - p.d.totalMs)),
      },
    };

    // /v1/models (JSON besar, tanpa koneksi provider): single + bench kecil.
    const models = async (base) => {
      const t0 = performance.now();
      const r = await fetch(base + "/v1/models", { headers: auth, signal: AbortSignal.timeout(30000) });
      const text = await r.text();
      let count = null; try { count = JSON.parse(text).data?.length ?? null; } catch {}
      return { status: r.status, ms: performance.now() - t0, bytes: Buffer.byteLength(text), count };
    };
    const modD = await models(direct), modS = await models(via);
    checks.modelsDirect200 = modD.status === 200; checks.modelsSidecar200 = modS.status === 200;
    let modelsBench = null;
    if (modD.status === 200 && modS.status === 200 && modD.ms < 2000 && modS.ms < 2000) {
      const mp = [];
      for (let i = 0; i < 15; i++) {
        let d, s;
        if (i % 2 === 0) { d = await models(direct); s = await models(via); } else { s = await models(via); d = await models(direct); }
        mp.push({ d, s });
      }
      modelsBench = { pairs: 15, directMs: stats(mp.map((p) => p.d.ms)), sidecarMs: stats(mp.map((p) => p.s.ms)), pairedDeltaMs: stats(mp.map((p) => p.s.ms - p.d.ms)) };
    }

    // Burst SSE konkuren 20: semua harus 200 + [DONE] di kedua jalur.
    const burst = async (base) => {
      const t0 = performance.now();
      const rs = await Promise.all(Array.from({ length: 20 }, () => chat(base, auth).catch((e) => ({ status: 0, text: String(e) }))));
      return { wallMs: +(performance.now() - t0).toFixed(1), ok: rs.filter((r) => r.status === 200 && r.text.includes("[DONE]")).length, of: 20 };
    };
    const burstDirect = await burst(direct), burstSidecar = await burst(via);
    checks.burstDirectAllOk = burstDirect.ok === 20; checks.burstSidecarAllOk = burstSidecar.ok === 20;
    rssMax.node = Math.max(rssMax.node, rssGroupMB(node.pid)); rssMax.sidecar = Math.max(rssMax.sidecar, rssGroupMB(side.pid));
    const rssEnd = { node: rssGroupMB(node.pid), sidecar: rssGroupMB(side.pid) };

    let buildId = null, buildMtime = null;
    try { buildId = fs.readFileSync(path.join(root, ".next/BUILD_ID"), "utf8").trim(); buildMtime = fs.statSync(path.join(root, ".next/BUILD_ID")).mtime.toISOString(); } catch {}
    ok = Object.values(checks).every(Boolean);
    console.log(JSON.stringify({
      mode: "real-node", ok,
      meta: { nodePort, sidecarPort: sidePort, nodeVersion: process.version, nextBuildId: buildId, nextBuildMtime: buildMtime, cpus: os.cpus().length, loadavgStart: loadStart, loadavgEnd: os.loadavg().map((x) => +x.toFixed(2)), pxpipeSettledBeforeRestart: pxSettled, pxpipeWaitMs: Math.round(performance.now() - pxT0) },
      bootHealthMs: { boot1Setup: boot1Ms, boot2Bench: boot2Ms },
      checks, authMatrix,
      coldSseTotalMs: { directFirst: +m.directValid.totalMs.toFixed(1), sidecarSecond: +m.sidecarValid.totalMs.toFixed(1) },
      sseBench,
      modelsSingle: { direct: { ...modD, ms: +modD.ms.toFixed(1) }, sidecar: { ...modS, ms: +modS.ms.toFixed(1) } },
      modelsBench,
      burst20: { directFirst: burstDirect, sidecarSecond: burstSidecar },
      rssMB: { startAfterWarmup: rssStart, maxSampled: rssMax, end: rssEnd },
    }, null, 2));
    return ok ? 0 : 1;
  } catch (e) {
    console.error("bench real-node gagal:", e?.message || e, "| log:", nodeLog, sideLog);
    return 1;
  } finally {
    await killGroup(side); await killGroup(node);
    if (ok && process.env.YUR_BENCH_KEEP_DATA !== "1") fs.rmSync(tmp, { recursive: true, force: true });
    else console.error("DATA_DIR bench disimpan:", tmp);
  }
}

const bin = process.env.YUR_SIDECAR_BIN || "rust/yur-sidecar/target/release/yur-sidecar";
if (!fs.existsSync(bin)) { console.error("binary sidecar belum ada:", bin); process.exit(2); }
let seen = null;
const upstream = http.createServer((req, res) => {
  seen = { url: req.url, headers: req.headers };
  if (req.url.startsWith("/v1/chat")) {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write("data: {\"choices\":[{\"delta\":{\"content\":\"hi\"}}]}\n\n");
    setTimeout(() => res.end("data: [DONE]\n\n"), 20);
  } else { res.writeHead(200, { "content-type": "application/json" }); res.end('{"data":[]}'); }
});
await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
const upPort = upstream.address().port;
const side = spawn(bin, [], { env: { ...process.env, YUR_SIDECAR: "1", YUR_SIDECAR_PORT: "20299", YUR_NODE_UPSTREAM: `http://127.0.0.1:${upPort}` }, stdio: "ignore" });
const wait = async (url) => { for (let i = 0; i < 50; i++) { try { const r = await fetch(url); if (r.ok) return r; } catch {} await new Promise((r) => setTimeout(r, 100)); } throw new Error("timeout " + url); };
try {
  await wait("http://127.0.0.1:20299/health");
  const r = await fetch("http://127.0.0.1:20299/v1/chat/completions", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": "1.2.3.4", "x-9r-real-ip": "1.2.3.4", "cf-connecting-ip": "1.2.3.4", authorization: "Bearer test" }, body: "{}" });
  const text = await r.text();
  if (!seen) throw new Error(`upstream tidak kena, status=${r.status} body=${text.slice(0, 200)}`);
  const checks = {
    sse: text.includes("[DONE]"),
    xffPeer: seen.headers["x-forwarded-for"] === "127.0.0.1",
    trustStripped: !seen.headers["x-9r-real-ip"] && !seen.headers["cf-connecting-ip"],
    authKept: seen.headers.authorization === "Bearer test",
    sidecarMark: seen.headers["x-yur-sidecar"] === "1",
  };
  const trav = await fetch("http://127.0.0.1:20299/v1/%2e%2e/api/admin");
  checks.traversal404 = trav.status === 404;
  // Backslash mentah wajib raw http.request (fetch menormalisasi
  // '\' jadi '/' sebelum terkirim). /v1/..\api/keys tidak boleh
  // diteruskan: parser URL upstream mengubahnya jadi /api/keys.
  const rawStatus = (path) => new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port: 20299, path, method: "GET" }, (res) => {
      res.resume(); res.on("end", () => resolve(res.statusCode));
    });
    req.on("error", reject); req.end();
  });
  checks.backslashTraversal404 = (await rawStatus("/v1/..\\api/keys")) === 404;
  checks.backslashEncoded404 = (await rawStatus("/v1/..%5capi/keys")) === 404;
  // Bench TTFT + RSS: direct mock vs sidecar, 30 request SSE.
  const bench = async (base) => { const t = []; for (let i = 0; i < 30; i++) { const s = performance.now(); const rr = await fetch(base + "/v1/chat/completions", { method: "POST", body: "{}" }); await rr.text(); t.push(performance.now() - s); } t.sort((a, b) => a - b); return +t[15].toFixed(2); };
  const directMs = await bench(`http://127.0.0.1:${upPort}`);
  const sidecarMs = await bench("http://127.0.0.1:20299");
  const rssKb = +(fs.readFileSync(`/proc/${side.pid}/status`, "utf8").match(/VmRSS:\s+(\d+)/)?.[1] || 0);
  console.log(JSON.stringify({ checks, benchMedianMs: { directNodeMock: directMs, sidecar: sidecarMs }, sidecarRssMB: +(rssKb / 1024).toFixed(1) }, null, 2));
  if (Object.values(checks).some((v) => !v)) process.exit(1);
} finally { side.kill("SIGTERM"); upstream.close(); }
