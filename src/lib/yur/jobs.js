// YurRouter Fase 7 — resep job Colorful Routing (Fitur 6).
//
// Bila tidak ada SATU model yang menutup semua kebutuhan tugas, tugas
// dipecah per kelompok capability ke model terbaiknya dan dijalankan sebagai
// DAG artefak bertipe — BUKAN "pecah lalu gabung" tanpa urutan:
//   - TTS jalan DULU, karena durasi audio menentukan timing kode Remotion.
//   - Tiap langkah divalidasi (Remotion harus lolos cek struktur, durasi
//     audio harus cocok) + retry per node bila gagal sebagian (bukan ulang
//     semuanya).
//   - Resep umum (mis. Remotion+TTS) bisa diedit pemilik di dashboard
//     (config.recipes).
//
// BATAS SCOPE (plan v3.8): YurRouter me-routing panggilan AI; dia TIDAK
// me-render video. Job mengembalikan kode Remotion + file audio TTS +
// manifest — render tetap di pipeline video yang sudah ada.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { DATA_DIR } from "@/lib/dataDir.js";
import { getRoutingConfig } from "./routingConfig.js";
import { loadLadderEntries } from "./ladder.js";
import { findSingleModelCover, findBestForCapability } from "./capabilities.js";
import { getModelHealthMapSync } from "@/lib/db/index.js";
import { probeChat, getInternalApiKey } from "./probe.js";
import { getModelPricing, priceTokensMicroUsd } from "./savings.js";

export const JOBS_DIRNAME = "yur-jobs";

export function jobsDir() {
  return path.join(DATA_DIR, JOBS_DIRNAME);
}

function fillTemplate(template, vars) {
  let out = String(template || "");
  for (const [k, v] of Object.entries(vars || {})) {
    out = out.split(`{{${k}}}`).join(String(v ?? ""));
  }
  return out;
}

/** Urutkan langkah resep secara topologis (dependsOn). Pure, bisa diuji. */
export function topoSortSteps(steps) {
  const byId = new Map((steps || []).map((s) => [s.id, s]));
  const out = [];
  const visiting = new Set();
  const visited = new Set();
  const visit = (id) => {
    if (visited.has(id)) return;
    if (visiting.has(id)) throw new Error(`resep job: siklus dependsOn di langkah ${id}`);
    const step = byId.get(id);
    if (!step) throw new Error(`resep job: langkah tak dikenal ${id}`);
    visiting.add(id);
    for (const dep of step.dependsOn || []) visit(dep);
    visiting.delete(id);
    visited.add(id);
    out.push(step);
  };
  for (const s of steps || []) visit(s.id);
  return out;
}

/** Validasi struktur kode Remotion (bukan compile penuh — itu tugas pipeline video). */
export function validateRemotionCode(code) {
  const failures = [];
  const src = String(code || "");
  if (src.trim().length < 200) failures.push("kode terlalu pendek (<200 karakter)");
  if (!/(Composition|Sequence|AbsoluteFill)/.test(src)) {
    failures.push("tidak ada penanda Remotion (Composition/Sequence/AbsoluteFill)");
  }
  const balanced = (open, close) => {
    let depth = 0;
    for (const ch of src) {
      if (ch === open) depth++;
      else if (ch === close) { depth--; if (depth < 0) return false; }
    }
    return depth === 0;
  };
  if (!balanced("{", "}")) failures.push("kurung kurawal tidak seimbang");
  if (!balanced("(", ")")) failures.push("kurung biasa tidak seimbang");
  if (!balanced("[", "]")) failures.push("kurung siku tidak seimbang");
  if (/```/.test(src)) failures.push("kode masih dibungkus blok markdown ```");
  if (/^\s*(maaf|sorry)/i.test(src.trim())) failures.push("model menolak (refusal)");
  return { ok: failures.length === 0, failures };
}

/** Validasi durasi audio terhadap target (toleransi 20% atau 2 detik). */
export function validateAudioDuration(actualSec, expectedSec) {
  if (expectedSec === null || expectedSec === undefined) {
    return { ok: true, failures: [], toleranceSec: null };
  }
  const tol = Math.max(2, expectedSec * 0.2);
  const diff = Math.abs(actualSec - expectedSec);
  if (diff > tol) {
    return { ok: false, failures: [`durasi audio ${actualSec.toFixed(1)} dtk, target ${expectedSec} dtk (toleransi ±${tol.toFixed(1)} dtk)`], toleranceSec: tol };
  }
  return { ok: true, failures: [], toleranceSec: tol };
}

function ffprobeDuration(filePath, timeoutMs = 15000) {
  return new Promise((resolve) => {
    execFile(
      "ffprobe",
      ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", filePath],
      { timeout: timeoutMs },
      (err, stdout) => {
        if (err) return resolve(null);
        const v = parseFloat(String(stdout || "").trim());
        resolve(Number.isFinite(v) ? v : null);
      }
    );
  });
}

async function runTtsStep({ model, text, jobDir, timeoutMs = 180000 }) {
  const { handleTts } = await import("@/sse/handlers/tts.js");
  const apiKey = await getInternalApiKey();
  const headers = { "Content-Type": "application/json" };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const reqBody = { model, input: text, response_format: "mp3" };
  const req = new Request("http://127.0.0.1/v1/audio/speech", {
    method: "POST",
    headers,
    body: JSON.stringify(reqBody),
  });
  const raced = await Promise.race([
    handleTts(req, { internal: true }).then((r) => ({ ok: true, res: r })),
    new Promise((resolve) => setTimeout(() => resolve({ ok: false, timeout: true }), timeoutMs)),
  ]);
  if (!raced.ok) {
    return { ok: false, error: raced.timeout ? `timeout TTS setelah ${timeoutMs}ms` : "gagal memanggil handler TTS", status: null };
  }
  const res = raced.res;
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const data = await res.clone().json();
      msg = data?.error?.message || data?.error || msg;
    } catch { /* abaikan */ }
    return { ok: false, error: String(msg), status: res.status };
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (!buf.length) return { ok: false, error: "audio kosong (0 byte)", status: 200 };
  const audioPath = path.join(jobDir, "audio.mp3");
  fs.writeFileSync(audioPath, buf);
  const durationSec = await ffprobeDuration(audioPath);
  return { ok: true, audioPath, bytes: buf.length, durationSec, status: 200 };
}

async function runCodeStep({ model, promptText, timeoutMs = 120000 }) {
  const out = await probeChat({
    model,
    messages: [{ role: "user", content: promptText }],
    temperature: 0,
    maxTokens: 4096,
    endpoint: "yur-job",
    timeoutMs,
  });
  if (!out.ok) return { ok: false, error: out.error || `HTTP ${out.status}`, status: out.status ?? null, usage: null };
  return { ok: true, text: out.text, usage: out.usage, latencyMs: out.latencyMs, status: 200 };
}

/**
 * Jalankan satu resep job.
 * @returns {Promise<{jobId, recipe, steps, artifacts, manifestPath, ok, error?}>}
 */
export async function runJobRecipe({
  recipeId = "remotion-tts",
  prompt,
  durationSec = null,
  voice = null,
  language = "id",
  apiKeyHash = "local",
} = {}) {
  const started = Date.now();
  if (!prompt || !String(prompt).trim()) throw new Error("prompt wajib diisi");
  const cfg = await getRoutingConfig();
  const recipe = cfg.recipes?.[recipeId];
  if (!recipe) throw new Error(`resep tak dikenal: ${recipeId}`);
  const steps = topoSortSteps(recipe.steps || []);
  if (!steps.length) throw new Error(`resep ${recipeId} tidak punya langkah`);

  const jobId = `${recipeId}-${crypto.randomBytes(6).toString("hex")}`;
  const jobDir = path.join(jobsDir(), jobId);
  fs.mkdirSync(jobDir, { recursive: true });

  const entries = await loadLadderEntries(cfg);
  let healthMap = null;
  try { healthMap = getModelHealthMapSync(); } catch { healthMap = new Map(); }
  // Fase 8: model PALSU tidak boleh dipilih untuk job (lihat capabilities.js).
  let maskingMap = null;
  try { const { getMaskingStatusMapSync } = await import("@/lib/db/index.js"); maskingMap = getMaskingStatusMapSync(); } catch { maskingMap = new Map(); }
  const minLevel = cfg.capabilityMinLevel ?? 5;
  const keyMaxPower = cfg.keyMaxPower?.[apiKeyHash] ?? null;

  // Jalan pintas single-model: satu model menutup SEMUA capability resep.
  const allCaps = [...new Set(steps.map((s) => s.capability))];
  const single = await findSingleModelCover({ requiredCaps: allCaps, entries, healthMap, maskingMap, minLevel, keyMaxPower });
  const stepResults = {};
  const stepReports = [];
  let audioDurationSec = null;
  let ok = true;
  let error = null;

  for (const step of steps) {
    const maxRetries = step.maxRetries ?? 2;
    let attempt = 0;
    let done = null;
    let lastError = null;
    // Kandidat per langkah: shortcut dulu, lalu terbaik per capability.
    // findSingleModelCover mengembalikan ENTIRE entry — yang dipakai di
    // sini adalah modelStr-nya (string), sama seperti jalur per-capability.
    let stepModel = single?.modelStr || null;
    let stepLevel = null;
    if (!stepModel) {
      const best = await findBestForCapability({ capability: step.capability, entries, healthMap, maskingMap, minLevel, keyMaxPower });
      stepModel = best?.entry?.modelStr || null;
      stepLevel = best?.level ?? null;
    }
    if (!stepModel) {
      ok = false;
      error = `tidak ada model sehat dengan capability ${step.capability} (level ≥${minLevel})`;
      stepReports.push({ id: step.id, capability: step.capability, model: null, status: "failed", attempts: 0, error });
      break;
    }
    while (attempt <= maxRetries && !done) {
      attempt++;
      const attemptStarted = Date.now();
      try {
        if (step.outputType === "audio") {
          const text = fillTemplate(step.promptTemplate, { prompt, durationSec, voice, language });
          const r = await runTtsStep({ model: stepModel, text, jobDir });
          if (!r.ok) {
            lastError = r.error;
            stepReports.push({ id: step.id, capability: step.capability, model: stepModel, status: "attempt_failed", attempts: attempt, error: r.error, latencyMs: Date.now() - attemptStarted });
            continue;
          }
          const v = validateAudioDuration(r.durationSec, durationSec);
          if (!v.ok) {
            lastError = v.failures.join("; ");
            stepReports.push({ id: step.id, capability: step.capability, model: stepModel, status: "validation_failed", attempts: attempt, error: lastError, latencyMs: Date.now() - attemptStarted, durationSec: r.durationSec });
            continue;
          }
          audioDurationSec = r.durationSec;
          done = {
            id: step.id, capability: step.capability, model: stepModel, level: stepLevel,
            status: "ok", attempts: attempt, latencyMs: Date.now() - attemptStarted,
            audioPath: r.audioPath, bytes: r.bytes, durationSec: r.durationSec,
          };
        } else {
          const text = fillTemplate(step.promptTemplate, { prompt, durationSec, voice, language, audioDurationSec: audioDurationSec ?? durationSec ?? "?" });
          const r = await runCodeStep({ model: stepModel, promptText: text });
          if (!r.ok) {
            lastError = r.error;
            stepReports.push({ id: step.id, capability: step.capability, model: stepModel, status: "attempt_failed", attempts: attempt, error: r.error, latencyMs: Date.now() - attemptStarted });
            continue;
          }
          const v = step.validate === "remotion" ? validateRemotionCode(r.text) : { ok: true, failures: [] };
          if (!v.ok) {
            lastError = v.failures.join("; ");
            stepReports.push({ id: step.id, capability: step.capability, model: stepModel, status: "validation_failed", attempts: attempt, error: lastError, latencyMs: Date.now() - attemptStarted });
            continue;
          }
          const codePath = path.join(jobDir, "code.tsx");
          fs.writeFileSync(codePath, r.text);
          let costMicroUsd = null;
          try {
            const pricing = await getModelPricing(stepModel);
            if (pricing && r.usage) costMicroUsd = priceTokensMicroUsd(pricing, r.usage.prompt_tokens, r.usage.completion_tokens);
          } catch { /* abaikan */ }
          done = {
            id: step.id, capability: step.capability, model: stepModel, level: stepLevel,
            status: "ok", attempts: attempt, latencyMs: Date.now() - attemptStarted,
            codePath, codeChars: r.text.length, usage: r.usage || null, costMicroUsd,
          };
        }
      } catch (e) {
        lastError = String(e?.message || e);
        stepReports.push({ id: step.id, capability: step.capability, model: stepModel, status: "attempt_failed", attempts: attempt, error: lastError, latencyMs: Date.now() - attemptStarted });
      }
    }
    if (!done) {
      ok = false;
      error = lastError || `langkah ${step.id} gagal setelah ${attempt} percobaan`;
      stepReports.push({ id: step.id, capability: step.capability, model: stepModel, status: "failed", attempts: attempt, error });
      break;
    }
    stepResults[step.id] = done;
    stepReports.push(done);
  }

  const codeStep = stepResults.code || Object.values(stepResults).find((s) => s.codePath);
  const ttsStep = stepResults.tts || Object.values(stepResults).find((s) => s.audioPath);
  const manifest = {
    jobId,
    recipe: recipeId,
    label: recipe.label || recipeId,
    createdAt: new Date().toISOString(),
    durationMs: Date.now() - started,
    ok,
    error: ok ? null : error,
    singleModel: single || null,
    promptChars: String(prompt).length,
    targetDurationSec: durationSec,
    audioDurationSec,
    steps: stepReports,
    artifacts: {
      code: codeStep?.codePath ? "code.tsx" : null,
      audio: ttsStep?.audioPath ? "audio.mp3" : null,
      audioDurationSec,
      audioBytes: ttsStep?.bytes ?? null,
    },
    note: "Router TIDAK me-render video. Render code + audio ini di pipeline video yang sudah ada.",
  };
  fs.writeFileSync(path.join(jobDir, "manifest.json"), JSON.stringify(manifest, null, 2));

  let code = null;
  let audioBase64 = null;
  try {
    if (codeStep?.codePath && fs.existsSync(codeStep.codePath)) code = fs.readFileSync(codeStep.codePath, "utf8");
  } catch { /* abaikan */ }
  try {
    if (ttsStep?.audioPath && fs.existsSync(ttsStep.audioPath)) {
      const buf = fs.readFileSync(ttsStep.audioPath);
      if (buf.length < 1_500_000) audioBase64 = buf.toString("base64");
    }
  } catch { /* abaikan */ }

  return { ...manifest, manifestPath: path.join(jobDir, "manifest.json"), code, audioBase64 };
}

/** Daftar job yang pernah jalan (dari manifest di disk). */
export function listJobs(limit = 50) {
  const dir = jobsDir();
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const name of fs.readdirSync(dir)) {
    try {
      const m = JSON.parse(fs.readFileSync(path.join(dir, name, "manifest.json"), "utf8"));
      out.push({ jobId: m.jobId, recipe: m.recipe, createdAt: m.createdAt, ok: m.ok, audioDurationSec: m.audioDurationSec ?? null, singleModel: m.singleModel || null });
    } catch { /* abaikan */ }
  }
  return out.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, limit);
}

export function getJob(jobId) {
  if (!/^[A-Za-z0-9_-]+$/.test(String(jobId||""))) return null;
  const base = path.resolve(jobsDir());
  const dir = path.resolve(base, String(jobId));
  if (!dir.startsWith(base + path.sep)) return null;
  const manifestPath = path.join(dir, "manifest.json");
  if (!fs.existsSync(manifestPath)) return null;
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  let code = null;
  try { if (manifest.artifacts?.code) code = fs.readFileSync(path.join(dir, "code.tsx"), "utf8"); } catch { /* abaikan */ }
  return { ...manifest, manifestPath, code };
}
