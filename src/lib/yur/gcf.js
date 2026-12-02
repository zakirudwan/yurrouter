// YurRouter Fase 3 (item 20) — GCF + headroom eksternal. Flag `gcf`
// default OFF.
//
// Dua bagian, statusnya beda:
// 1. GCF (generative context folding) — NYATA, murni JS, port format
//    9RouterX internal/compression/gcf (MIT): array JSON of objects ->
//    header kolom sekali + baris pipe-delimited, lossless (decode
//    mengembalikan nilai asal). Sentinel: ~ kunci absen, - null,
//    ^<json> attachment, .[N]:a,b array primitif; objek bersarang
//    diratakan jadi kolom path "a>b". Kunci __proto__/constructor/
//    prototype tidak pernah dituruni (attachment) — anti prototype
//    pollution, sama seperti sumbernya.
// 2. Headroom eksternal — HOOK opsional. Hanya jalan bila flag `gcf`
//    menyala DAN binary Python/headroom dikonfigurasi eksplisit
//    (opts.command / env YUR_GCF_PYTHON_BIN) DAN file-nya ada. Tidak ada
//    pencarian PATH, tidak ada install apa pun. Kontrak proses: teks via
//    stdin, teks hasil via stdout; gagal/timeout/hasil tidak lebih kecil
//    = fallback teks asli. Catatan: jalur headroom HTTP yang sudah hidup
//    ada di open-sse/rtk/headroom.js — modul ini tidak menggantikannya.
// WIRING (2 Des 2026): compactTabular ter-wire ke chatPipeline.js
// (flag `gcf` + opt-in combo pipeline.gcf, konten tool-role saja).
// Headroom eksternal tetap hook saja, tidak di-wire.
// Encode GCF unit Rust R2 (native.js, fallback JS identik di sana);
// decode tetap di modul ini.

import { spawn } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { isEnabled } from "./featureFlags.js";
import { encodeGcf, GCF_PROFILE_LINE } from "./native.js";

export { encodeGcf, GCF_PROFILE_LINE };

export function gcfEnabled(opts = {}) {
  if (typeof opts.enabled === "boolean") return opts.enabled;
  return isEnabled("gcf", opts);
}

function parseScalar(s) {
  if (s === "-") return null;
  if (s.startsWith('"')) { try { return JSON.parse(s); } catch { return s; } }
  if (s === "true") return true;
  if (s === "false") return false;
  if (/^-?\d+$/.test(s)) return Number(s);
  if (/^-?(\d+\.\d*|\.\d+|\d+)([eE][+-]?\d+)?$/.test(s) && /[.eE]/.test(s)) return Number(s);
  return s;
}

/** Pisah sel per delimiter, menghormati string JSON ber-quote + attachment. */
function splitCells(line, delimiter) {
  const cells = [];
  let cur = "";
  let inQuote = false;
  let depth = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuote) {
      cur += ch;
      if (ch === "\\") { cur += line[++i] || ""; continue; }
      if (ch === '"') inQuote = false;
      continue;
    }
    if (ch === '"') { inQuote = true; cur += ch; continue; }
    if (ch === "{" || ch === "[") depth++;
    if (ch === "}" || ch === "]") depth = Math.max(0, depth - 1);
    if (ch === delimiter && depth === 0) { cells.push(cur); cur = ""; continue; }
    cur += ch;
  }
  cells.push(cur);
  return cells;
}

function setPath(obj, path, value) {
  const parts = path.split(">");
  let cur = obj;
  for (const part of parts.slice(0, -1)) {
    if (!cur[part] || typeof cur[part] !== "object") {
      Object.defineProperty(cur, part, { value: {}, enumerable: true, writable: true, configurable: true });
    }
    cur = cur[part];
  }
  Object.defineProperty(cur, parts[parts.length - 1], {
    value, enumerable: true, writable: true, configurable: true,
  });
}

/** Decode blok GCF -> rows. Throw bila profil/header tidak dikenal. */
export function decodeGcf(text) {
  const lines = String(text || "").split("\n");
  if (lines[0] !== GCF_PROFILE_LINE) throw new Error("gcf: unknown profile");
  const m = lines[1]?.match(/^## \[(\d+)\]\{(.*)\}$/);
  if (!m) throw new Error("gcf: bad header");
  const count = Number(m[1]);
  const cols = m[2] === "" ? [] : splitCells(m[2], ",").map((c) => String(parseScalar(c)));
  const rows = [];
  for (let i = 0; i < count; i++) {
    const cells = splitCells(lines[2 + i] ?? "", "|");
    const row = {};
    cols.forEach((col, j) => {
      const cell = cells[j];
      if (cell === undefined || cell === "~") return;
      if (cell.startsWith("^")) setPath(row, col, JSON.parse(cell.slice(1)));
      else if (cell.startsWith(".[")) {
        const body = cell.slice(cell.indexOf(":") + 1);
        setPath(row, col, body === "" ? [] : splitCells(body, ",").map(parseScalar));
      } else setPath(row, col, parseScalar(cell));
    });
    rows.push(row);
  }
  return rows;
}

/**
 * Kompakkan teks JSON array-of-objects jadi GCF. Flag OFF / bukan tabular /
 * hasil tidak lebih kecil = teks asli (fallback aman).
 */
export function compactTabular(text, opts = {}) {
  const input = String(text ?? "");
  if (!gcfEnabled(opts)) return { text: input, applied: false, reason: "flag-off" };
  let rows;
  try { rows = JSON.parse(input); } catch { return { text: input, applied: false, reason: "not-json" }; }
  if (!Array.isArray(rows) || rows.length < 2 ||
      rows.some((r) => !r || typeof r !== "object" || Array.isArray(r))) {
    return { text: input, applied: false, reason: "not-tabular" };
  }
  const out = encodeGcf(rows);
  if (out.length >= input.length) return { text: input, applied: false, reason: "no-saving" };
  return { text: out, applied: true, reason: "ok", savedChars: input.length - out.length };
}

// ── Headroom eksternal (hook) ───────────────────────────────────────────

function binaryExists(path, accessFn) {
  try { accessFn(path, constants.X_OK); return true; } catch { return false; }
}

/**
 * Jalankan kompresor Python eksternal. HANYA bila flag on + command
 * terkonfigurasi + binary ada. Semua kegagalan -> fallback teks asli.
 * opts: { command?: string[], env?, timeoutMs?, spawnFn?, accessFn? }
 * Default command: [env.YUR_GCF_PYTHON_BIN, "-m", "headroom", "compress"].
 */
export async function compressWithExternalHeadroom(text, opts = {}) {
  const input = String(text ?? "");
  const fallback = (reason) => ({ text: input, applied: false, reason });
  if (!gcfEnabled(opts)) return fallback("flag-off");
  const env = opts.env || process.env;
  const command = opts.command ||
    (env.YUR_GCF_PYTHON_BIN ? [env.YUR_GCF_PYTHON_BIN, "-m", "headroom", "compress"] : null);
  if (!command || !command[0]) return fallback("no-binary-configured");
  if (!binaryExists(command[0], opts.accessFn || accessSync)) {
    return fallback("binary-not-found");
  }
  const spawnFn = opts.spawnFn || spawn;
  const timeoutMs = opts.timeoutMs ?? 15000;
  try {
    const out = await new Promise((resolve, reject) => {
      const child = spawnFn(command[0], command.slice(1), { stdio: ["pipe", "pipe", "pipe"] });
      let stdout = "";
      const timer = setTimeout(() => { child.kill?.("SIGKILL"); reject(new Error("timeout")); }, timeoutMs);
      child.stdout?.on("data", (d) => { stdout += d; });
      child.on("error", (e) => { clearTimeout(timer); reject(e); });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (code === 0) resolve(stdout);
        else reject(new Error(`exit ${code}`));
      });
      child.stdin?.end(input);
    });
    if (!out || out.length >= input.length) return fallback("no-saving");
    return { text: out, applied: true, reason: "ok", savedChars: input.length - out.length };
  } catch {
    return fallback("external-failed");
  }
}
