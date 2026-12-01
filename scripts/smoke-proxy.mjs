// YurRouter Fase C — Smoke test proxy (Langkah 0).
// Node tanpa dependensi baru. Membaca "Preview Probe Key" dari DB preview
// (sqlite3 CLI), TIDAK PERNAH mencetak nilai key ke stdout/log.
//
// Tes A (smart):  POST /v1/chat/completions model auto/smart
//                  -> 200 + choices[0].message.content + header x-yurrouter-decision-id
//                  -> GET /api/yur/route-explain?id=<decisionId>
// Tes B (direct): POST model ag/gemini-2.5-flash -> 200
// Tes C (combo):  POST model Ny-b -> 200 ATAU kegagalan tercatat rapi
// Tes D (health): yurHealthRollup punya baris baru + GET /api/yur/health?range=1h
//
// Lapisan kegagalan dibedakan: routing (tanpa decision-id / tanpa baris log)
// vs upstream (4xx/5xx provider, kuota, 401 token) vs egress (timeout >60 dtk
// -> abort tes itu, laporkan "egress", bukan bug kode).
// Exit 0 hanya bila Tes A + B lolos. Tes C/D boleh "temuan" dengan alasan jelas.
//
// Pemakaian: node scripts/smoke-proxy.mjs [--base http://127.0.0.1:20129]
//   [--db /home/hatch/.yurrouter/db/data.sqlite] [--password 123456]
//   [--model ag/gemini-2.5-flash] [--combo Ny-b]
// Env: SMOKE_BASE, SMOKE_DB, SMOKE_PASSWORD juga dibaca.

import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const args = process.argv.slice(2);
function arg(name, fallback) {
  const i = args.indexOf(name);
  if (i >= 0 && args[i + 1]) return args[i + 1];
  return fallback;
}

const BASE = arg("--base", process.env.SMOKE_BASE || "http://127.0.0.1:20129");
const DB = arg("--db", process.env.SMOKE_DB || "/home/hatch/.yurrouter/db/data.sqlite");
const PASSWORD = arg("--password", process.env.SMOKE_PASSWORD || "123456");
const DIRECT_MODEL = arg("--model", process.env.SMOKE_DIRECT_MODEL || "ag/gemini-2.5-flash");
const COMBO_NAME = arg("--combo", process.env.SMOKE_COMBO || "Ny-b");
const TIMEOUT_MS = 60_000;
const PROMPT = "Reply with exactly: ok";
const MAX_TOKENS = 16;

const results = [];
function record(name, status, detail) {
  results.push({ name, status, detail });
  console.log(`[${status}] ${name}: ${detail}`);
}

async function readProbeKey() {
  // sqlite3 CLI: tanpa binding native. Output hanya key-nya; tidak dicetak.
  const { stdout } = await execFileAsync("sqlite3", [
    DB,
    "SELECT key FROM apiKeys WHERE name='Preview Probe Key' AND isActive=1 LIMIT 1;",
  ], { timeout: 10_000 });
  const key = stdout.trim();
  if (!key || !key.startsWith("sk-")) throw new Error("Preview Probe Key tidak ditemukan di DB preview");
  return key;
}

async function queryDb(sql) {
  const { stdout } = await execFileAsync("sqlite3", [DB, sql], { timeout: 10_000 });
  return stdout.trim();
}

async function fetchWithTimeout(url, options = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { ...options, signal: ctrl.signal });
    return res;
  } finally {
    clearTimeout(timer);
  }
}

async function chatCompletion(key, model) {
  const res = await fetchWithTimeout(`${BASE}/v1/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({
      model,
      messages: [{ role: "user", content: PROMPT }],
      max_tokens: MAX_TOKENS,
      stream: false,
    }),
  });
  const decisionId = res.headers.get("x-yurrouter-decision-id");
  let bodyText = "";
  let bodyJson = null;
  try {
    bodyText = await res.text();
    bodyJson = JSON.parse(bodyText);
  } catch { /* body bukan JSON */ }
  return { res, decisionId, bodyText, bodyJson };
}

function contentOf(bodyJson) {
  return bodyJson?.choices?.[0]?.message?.content ?? null;
}

async function loginCookie() {
  const res = await fetchWithTimeout(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: PASSWORD }),
  });
  if (!res.ok) return null;
  const setCookie = res.headers.get("set-cookie");
  if (!setCookie) return null;
  // Ambil cookie pertama (nama=nilai) saja.
  return setCookie.split(";")[0];
}

async function main() {
  console.log(`Smoke proxy Fase C — base=${BASE} db=${DB}`);
  const key = await readProbeKey();
  console.log("Preview Probe Key: ditemukan di DB (nilai tidak dicetak)");

  // --- Tes A: auto/smart ---
  let decisionIdA = null;
  let testAPass = false;
  try {
    const { res, decisionId, bodyJson, bodyText } = await chatCompletion(key, "auto/smart");
    decisionIdA = decisionId;
    const content = contentOf(bodyJson);
    if (res.status === 200 && content) {
      if (decisionId) {
        testAPass = true;
        record("A smart", "PASS", `HTTP 200, decision-id=${decisionId}, content=${JSON.stringify(content.slice(0, 60))}`);
      } else {
        record("A smart", "FAIL-routing", "HTTP 200 + content ada tapi header x-yurrouter-decision-id HILANG (lapisan routing: keputusan tidak dicatat)");
      }
    } else {
      const layer = res.status >= 400 && res.status < 500 ? "upstream" : "upstream";
      record("A smart", `FAIL-${layer}`, `HTTP ${res.status}: ${bodyText.slice(0, 300)}`);
    }
  } catch (e) {
    if (e?.name === "AbortError" || /aborted|timeout/i.test(e?.message || "")) {
      record("A smart", "FAIL-egress", "timeout >60 dtk — jaringan egress VM, bukan bug kode (abort, tanpa retry)");
    } else {
      record("A smart", "FAIL-egress", `fetch gagal: ${e?.message || e}`);
    }
  }

  // Route-explain untuk decision-id Tes A
  if (decisionIdA) {
    try {
      const cookie = await loginCookie();
      const headers = cookie ? { Cookie: cookie } : {};
      const res = await fetchWithTimeout(`${BASE}/api/yur/route-explain?id=${encodeURIComponent(decisionIdA)}`, { headers });
      const json = await res.json().catch(() => null);
      if (res.ok && json) {
        record("A route-explain", json.complete ? "PASS" : "INFO", `HTTP 200, strategy=${json.strategy ?? "?"}, complete=${json.complete}, whyNot=${Array.isArray(json.alternatives) ? json.alternatives.filter((a) => a.whyNot).length + "/" + json.alternatives.length : "?"}`);
      } else {
        record("A route-explain", "FAIL-routing", `HTTP ${res.status}: ${JSON.stringify(json)?.slice(0, 200)}`);
      }
    } catch (e) {
      record("A route-explain", "FAIL-egress", `fetch gagal: ${e?.message || e}`);
    }
  } else {
    record("A route-explain", "SKIP", "tidak ada decision-id dari Tes A");
  }

  // --- Tes B: direct ---
  let testBPass = false;
  try {
    const { res, bodyJson, bodyText } = await chatCompletion(key, DIRECT_MODEL);
    const content = contentOf(bodyJson);
    if (res.status === 200 && content) {
      testBPass = true;
      record("B direct", "PASS", `HTTP 200 model=${DIRECT_MODEL}, content=${JSON.stringify(content.slice(0, 60))}`);
    } else {
      record("B direct", "FAIL-upstream", `HTTP ${res.status}: ${bodyText.slice(0, 300)}`);
    }
  } catch (e) {
    if (e?.name === "AbortError" || /aborted|timeout/i.test(e?.message || "")) {
      record("B direct", "FAIL-egress", "timeout >60 dtk — jaringan egress VM, bukan bug kode (abort, tanpa retry)");
    } else {
      record("B direct", "FAIL-egress", `fetch gagal: ${e?.message || e}`);
    }
  }

  // --- Tes C: combo ---
  try {
    const { res, bodyJson, bodyText } = await chatCompletion(key, COMBO_NAME);
    const content = contentOf(bodyJson);
    if (res.status === 200 && content) {
      record("C combo", "PASS", `HTTP 200 combo=${COMBO_NAME}, content=${JSON.stringify(content.slice(0, 60))}`);
    } else {
      record("C combo", "TEMUAN-upstream", `HTTP ${res.status}: ${bodyText.slice(0, 300)} (temuan, bukan penentu exit code)`);
    }
  } catch (e) {
    if (e?.name === "AbortError" || /aborted|timeout/i.test(e?.message || "")) {
      record("C combo", "TEMUAN-egress", "timeout >60 dtk — jaringan egress VM (temuan, bukan penentu exit code)");
    } else {
      record("C combo", "TEMUAN-egress", `fetch gagal: ${e?.message || e}`);
    }
  }

  // --- Tes D: health ---
  try {
    const before = await queryDb("SELECT COUNT(*) FROM yurHealthRollup;");
    const rows = await queryDb("SELECT provider || '/' || model || ' req=' || requests || ' ok=' || successes FROM yurHealthRollup ORDER BY rowid DESC LIMIT 5;");
    const cookie = await loginCookie();
    const headers = cookie ? { Cookie: cookie } : {};
    const res = await fetchWithTimeout(`${BASE}/api/yur/health?range=1h`, { headers });
    const json = await res.json().catch(() => null);
    const matrixHas = JSON.stringify(json || {}).includes("gemini-2.5-flash") || JSON.stringify(json || {}).includes("antigravity");
    record("D health", res.ok && matrixHas ? "PASS" : "TEMUAN-routing", `rollup rows=${before}, GET /api/yur/health HTTP ${res.status}, matrix memuat model terpakai=${matrixHas}\n  rollup terbaru:\n  ${rows.split("\n").join("\n  ")}`);
  } catch (e) {
    record("D health", "TEMUAN-egress", `cek health gagal: ${e?.message || e}`);
  }

  const failed = results.filter((r) => r.status.startsWith("FAIL"));
  console.log("\n=== RINGKASAN ===");
  for (const r of results) console.log(`- ${r.name}: ${r.status}`);
  console.log(`Tes A (smart): ${testAPass ? "LOLOS" : "GAGAL"}; Tes B (direct): ${testBPass ? "LOLOS" : "GAGAL"}`);
  if (testAPass && testBPass) {
    console.log("SMOKE PROXY LOLOS (A+B). Tes C/D yang berstatus TEMUAN tetap tercatat di atas.");
    process.exit(0);
  }
  console.log("SMOKE PROXY GAGAL — lihat lapisan kegagalan di atas.");
  process.exit(1);
}

main().catch((e) => {
  console.error(`FATAL: ${e?.message || e}`);
  process.exit(2);
});
