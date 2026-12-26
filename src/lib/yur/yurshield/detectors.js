// YurShield Batch 1 — detektor teks (strict, linear untuk email & PEM).
//
// Semua detektor mengembalikan span [{ start, end, type }] pada koordinat
// teks asli, sudah bebas tumpang tindih dan sudah membuang kandidat yang
// jatuh di dalam span yang di-ignore: URL, UUID (36/32 hex), data URI /
// base64 opaque, placeholder lama [EMAIL_1] / placeholder YurShield, dan
// nilai placeholder (your-password-here, <...>, ${...}, dst).

import { luhnValid } from "../native.js";
import { JSON_DENY_KEYS } from "./constants.js";

// ─── Guard nilai placeholder ────────────────────────────────────────────────
const PLACEHOLDER_RE = /^(?:your[-_]?|my[-_]?|example[-_]?|sample[-_]?|placeholder[-_]?|dummy[-_]?|test[-_]?|changeme|redacted|hidden|secret[-_]?here)/i;
const TEMPLATE_VALUE_RE = /^(?:<[^>]+>|\$\{[^}]+\}|\{\{[^}]+\}\}|\$[A-Za-z_][\w]*)$/;
const REPEATED_CHAR_RE = /^(x+|X+|\*+|\.+|-+|_+|0+)$/;
const GENERIC_PLACEHOLDER_RE = /^(?:your[-_]?)?(?:password|passwd|api[-_]?key|apikey|token|secret|private[-_]?key|project|project[-_]?name|repo|repository)(?:[-_]?here)?$/i;

export function isPlaceholderValue(value) {
  const s = String(value ?? "").trim();
  if (!s) return true;
  if (TEMPLATE_VALUE_RE.test(s)) return true;
  if (REPEATED_CHAR_RE.test(s)) return true;
  if (GENERIC_PLACEHOLDER_RE.test(s)) return true;
  if (PLACEHOLDER_RE.test(s)) return true;
  return false;
}

// ─── Guard opaque (base64 / data URI) ──────────────────────────────────────
export function isOpaqueString(value) {
  if (typeof value !== "string" || !value) return false;
  if (/^data:[^,]*;base64,/i.test(value)) return true;
  if (value.length < 256) return false;
  const compact = value.replace(/\s+/g, "");
  if (compact.length < 256) return false;
  return /^[A-Za-z0-9+/=]+$/.test(compact);
}

// ─── Span yang di-ignore ────────────────────────────────────────────────────
function collectIgnoreSpans(text) {
  const spans = [];
  const add = (start, end) => {
    if (end > start) spans.push([start, end]);
  };
  let m;
  const urlRe = /(?:https?|ftp|file|ws|wss):\/\/[^\s"'`<>]+|mailto:[^\s"'`<>]+/gi;
  while ((m = urlRe.exec(text))) add(m.index, m.index + m[0].length);
  const dataUriRe = /data:[^\s"'`)]+/gi;
  while ((m = dataUriRe.exec(text))) add(m.index, m.index + m[0].length);
  const base64Re = /[A-Za-z0-9+/]{256,}={0,2}/g;
  while ((m = base64Re.exec(text))) add(m.index, m.index + m[0].length);
  const uuidRe = /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/g;
  while ((m = uuidRe.exec(text))) add(m.index, m.index + m[0].length);
  const hex32Re = /\b[0-9a-fA-F]{32}\b/g;
  while ((m = hex32Re.exec(text))) add(m.index, m.index + m[0].length);
  const oldPlaceholderRe = /\[(?:EMAIL|PHONE|NIK|CARD|NPWP|CUSTOM)_\d+\]|\[YS:[^\]\s]+\]/g;
  while ((m = oldPlaceholderRe.exec(text))) add(m.index, m.index + m[0].length);
  spans.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  // Gabung span yang tumpang tindih
  const merged = [];
  for (const s of spans) {
    const last = merged[merged.length - 1];
    if (last && s[0] <= last[1]) last[1] = Math.max(last[1], s[1]);
    else merged.push([s[0], s[1]]);
  }
  return merged;
}

function isInsideSpans(spans, start, end) {
  let lo = 0;
  let hi = spans.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const [s, e] = spans[mid];
    if (end <= s) hi = mid - 1;
    else if (start >= e) lo = mid + 1;
    else return true;
  }
  return false;
}

// ─── Parser email linear (tanpa backtracking kuadratik) ─────────────────────
function isEmailLocalCode(c) {
  return (c >= 48 && c <= 57) // 0-9
    || (c >= 65 && c <= 90) // A-Z
    || (c >= 97 && c <= 122) // a-z
    || c === 46 || c === 95 || c === 37 || c === 43 || c === 45; // . _ % + -
}
function isEmailDomainCode(c) {
  return (c >= 48 && c <= 57)
    || (c >= 65 && c <= 90)
    || (c >= 97 && c <= 122)
    || c === 46 || c === 45; // . -
}
function isAsciiLetterCode(c) {
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
}

export function findEmailSpans(text) {
  const out = [];
  const len = text.length;
  let i = 0;
  while (i < len) {
    if (!isEmailLocalCode(text.charCodeAt(i))) {
      i += 1;
      continue;
    }
    const start = i;
    while (i < len && isEmailLocalCode(text.charCodeAt(i))) i += 1;
    const localEnd = i;
    if (localEnd >= len || text.charCodeAt(localEnd) !== 64 /* @ */) continue;
    let j = localEnd + 1;
    while (j < len && isEmailDomainCode(text.charCodeAt(j))) j += 1;
    let domainEnd = j;
    // Buang titik/hyphen ekor (kalimat "budi@mail.com.").
    while (
      domainEnd > localEnd + 1 &&
      (text.charCodeAt(domainEnd - 1) === 46 || text.charCodeAt(domainEnd - 1) === 45)
    ) {
      domainEnd -= 1;
    }
    const domain = text.slice(localEnd + 1, domainEnd);
    // Domain harus punya label + TLD alfabet >= 2.
    const match = /^([A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*)\.([A-Za-z]{2,})$/.exec(domain);
    if (match) {
      out.push({ start, end: domainEnd, type: "EMAIL" });
      i = domainEnd;
    } else {
      i = j;
    }
  }
  return out;
}

// ─── Parser PEM linear ─────────────────────────────────────────────────────
const PEM_BEGIN_RE = /-----BEGIN ((?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?)PRIVATE KEY-----/g;

export function findPemSpans(text) {
  const out = [];
  const re = new RegExp(PEM_BEGIN_RE.source, "g");
  let m;
  while ((m = re.exec(text))) {
    const start = m.index;
    const endMarker = `-----END ${m[1]}PRIVATE KEY-----`;
    const endIdx = text.indexOf(endMarker, start + m[0].length);
    const end = endIdx >= 0 ? endIdx + endMarker.length : text.length;
    out.push({ start, end, type: "SECRET" });
    re.lastIndex = end;
  }
  return out;
}

// ─── PII: telepon / NPWP / angka (NIK/CARD) ────────────────────────────────
function digitsOnly(s) {
  return String(s).replace(/\D/g, "");
}

function validPhoneSpan(span, start, text) {
  // Jangan mask bila menempel karakter alfanumerik (mis. ref A0812...).
  if (start > 0 && /[A-Za-z0-9]/.test(text[start - 1])) return false;
  const end = start + span.length;
  if (end < text.length && /[A-Za-z0-9]/.test(text[end])) return false;
  let d = digitsOnly(span);
  if (d.startsWith("0")) d = `62${d.slice(1)}`;
  return /^628\d{8,11}$/.test(d);
}

const VALID_NIK_PROVINCES = new Set([
  11, 12, 13, 14, 15, 16, 17, 18, 19, 21,
  31, 32, 33, 34, 35, 36,
  51, 52, 53,
  61, 62, 63, 64, 65,
  71, 72, 73, 74, 75, 76,
  81, 82,
  91, 92, 93, 94,
]);

const VALID_NIK_PROVINCE_JS = new Set(VALID_NIK_PROVINCES);

export function isValidNik(digits) {
  if (!/^\d{16}$/.test(digits)) return false;
  const prov = Number(digits.slice(0, 2));
  if (!VALID_NIK_PROVINCE_JS.has(prov)) return false;
  let day = Number(digits.slice(6, 8));
  const month = Number(digits.slice(8, 10));
  if (day > 40) day -= 40;
  if (day < 1 || day > 31) return false;
  if (month < 1 || month > 12) return false;
  return true;
}

/**
 * Deteksi span PII numerik.
 * - 4-4-4-4 berkelompok → CARD bila Luhn valid.
 * - 16 digit kontinu → NIK hanya bila kode provinsi + tanggal lahir valid;
 *   selain itu CARD bila Luhn valid; kalau tidak, biarkan (FP order/timestamp).
 * - 15 digit → Amex CARD bila Luhn valid, selain itu NPWP lama.
 * - 13/14/17/18/19 digit → CARD bila Luhn valid.
 */
export function classifyDigitRun(span) {
  const digits = digitsOnly(span);
  const len = digits.length;
  if (len < 13 || len > 19) return null;
  const grouped = /^\d{4}[ \-]\d{4}[ \-]\d{4}[ \-]\d{4}$/.test(span.trim());
  if (grouped) return luhnValid(digits) ? "CARD" : null;
  if (len === 16) {
    if (isValidNik(digits)) return "NIK";
    return luhnValid(digits) ? "CARD" : null;
  }
  if (len === 15) {
    if ((digits.startsWith("34") || digits.startsWith("37")) && luhnValid(digits)) return "CARD";
    return "NPWP";
  }
  return luhnValid(digits) ? "CARD" : null;
}

// ─── Kumpulan span mentah ──────────────────────────────────────────────────
export const TYPE_PRIORITY = Object.freeze({
  EMAIL: 1,
  API_KEY: 2,
  TOKEN: 2,
  SECRET: 2,
  PASSWORD: 2,
  PATH: 3,
  PROJECT: 4,
  PHONE: 5,
  NPWP: 6,
  CARD: 7,
  NIK: 7,
  CUSTOM: 8,
});

const QUOTED_LITERAL = String.raw`"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\x60(?:[^\x60\\\n]|\\.)*\x60`;

function scanAssignedLiterals(text, keyPattern, type, push) {
  const re = new RegExp(`\\b(?:${keyPattern})\\b\\s*[:=]\\s*(${QUOTED_LITERAL})`, "gi");
  let m;
  while ((m = re.exec(text))) {
    const quoted = m[1];
    const quote = quoted[0];
    const value = quoted.slice(1, -1);
    if (isPlaceholderValue(value)) continue;
    if (/process\.env/i.test(value)) continue;
    const innerStart = m.index + m[0].length - quoted.length + 1;
    const innerEnd = innerStart + value.length;
    if (innerEnd > innerStart) push(innerStart, innerEnd, type);
  }
}

function scanKnownPrefixes(text, regexes, type, push) {
  for (const re of regexes) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text))) {
      push(m.index, m.index + m[0].length, type);
    }
  }
}

const API_KEY_PREFIX_RES = [
  /sk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{16,}/g,
  /sk_(?:live|test)_[A-Za-z0-9]{16,}/g,
  /rk_(?:live|test)_[A-Za-z0-9]{16,}/g,
  /AKIA[0-9A-Z]{16}/g,
  /ASIA[0-9A-Z]{16}/g,
  /gh[pousr]_[A-Za-z0-9]{20,}/g,
  /github_pat_[A-Za-z0-9_]{20,}/g,
  /AIza[0-9A-Za-z_-]{35}/g,
  /xox[baprs]-[A-Za-z0-9-]{10,}/g,
  /SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/g,
  /hf_[A-Za-z0-9]{20,}/g,
  /npm_[A-Za-z0-9]{36}/g,
  /glpat-[A-Za-z0-9_-]{20,}/g,
  /pypi-[A-Za-z0-9_-]{20,}/g,
  /SK[0-9a-fA-F]{32}/g,
];

const TOKEN_PREFIX_RES = [
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
];

const API_KEY_ASSIGN_KEYS = "api[_-]?key|apikey|access[_-]?key|secret[_-]?key|aws[_-]?access[_-]?key[_-]?id";
const TOKEN_ASSIGN_KEYS = "access[_-]?token|refresh[_-]?token|id[_-]?token|auth[_-]?token|bearer[_-]?token|token";
const SECRET_ASSIGN_KEYS = "secret|client[_-]?secret|api[_-]?secret|private[_-]?key|signing[_-]?key|encryption[_-]?key|webhook[_-]?secret|aws[_-]?secret[_-]?access[_-]?key";
const PASSWORD_ASSIGN_KEYS = "password|passwd|pwd|passphrase|db[_-]?password|database[_-]?password";

const ENV_ASSIGN_RE = /\b([A-Z][A-Z0-9_]*(?:PASSWORD|PASSWD|PWD|SECRET|API_KEY|APIKEY|TOKEN))\s*=\s*([^\s"'\x60;)]+)/g;

const DB_URI_RE = /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|rediss|amqp|amqps|mssql|sqlserver):\/\/[^\s:@/]+:[^\s@/]+@[^\s"'`<>]+/gi;

const BEARER_RE = /\bBearer\s+([A-Za-z0-9._~+/-]{8,}=*)/gi;

const PHONE_RE = /(?:\+62|62|0)[\s-]?8\d[\d\s-]{6,12}\d/g;
const NPWP_DOTTED_RE = /\d{2}\.\d{3}\.\d{3}\.\d-\d{3}\.\d{3}/g;
const DIGIT_RUN_RE = /\d(?:[.\s-]?\d){7,19}/g;

const PATH_RE = /(?:~\/|\/(?:home|Users|root|etc|var|opt|srv|usr|tmp|mnt|media|proc|sys|dev)\/|[A-Za-z]:[\\/]|\\\\[A-Za-z0-9_.-]+\\[A-Za-z0-9_.-]+\\?)[A-Za-z0-9_@%+=.,:/\\~-]*/g;

const PROJECT_ASSIGN_RE = /\b(project|project_name|projectName|repo|repository|workspace|package_name|cwd|root_dir)\s*[:=]\s*("(?:[^"\\\n]|\\.){1,200}"|'(?:[^'\\\n]|\\.){1,200}'|\x60(?:[^\x60\\\n]|\\.){1,200}\x60|[A-Za-z0-9_.-]{2,100})/gi;

const CODE_CONST_LINE_RE = /^\s*(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=\s*\d+\s*;?\s*$/;

function lineOf(text, index) {
  const start = text.lastIndexOf("\n", index - 1) + 1;
  let end = text.indexOf("\n", index);
  if (end < 0) end = text.length;
  return { start, end, line: text.slice(start, end) };
}

function validateCustomPatterns(patterns) {
  if (!Array.isArray(patterns)) return [];
  const out = [];
  for (const p of patterns) {
    if (typeof p !== "string") continue;
    const t = p.trim();
    if (!t || t.length > 500) continue;
    if (out.some((x) => x.toLowerCase() === t.toLowerCase())) continue;
    out.push(t);
    if (out.length >= 20) break;
  }
  return out;
}

/**
 * Deteksi semua span sensitif di satu teks.
 * @param {string} text
 * @param {{ customPatterns?: string[] }} [opts]
 * @returns {Array<{start:number,end:number,type:string}>}
 */
export function detectSensitiveSpans(text, opts = {}) {
  if (typeof text !== "string" || !text) return [];
  if (isOpaqueString(text)) return [];

  const ignore = collectIgnoreSpans(text);
  const candidates = [];
  const push = (start, end, type) => {
    if (!(end > start)) return;
    if (isInsideSpans(ignore, start, end)) return;
    candidates.push({ start, end, type });
  };

  // PEM dulu (span besar, menang atas detektor prefix di dalamnya).
  for (const s of findPemSpans(text)) push(s.start, s.end, s.type);
  for (const s of findEmailSpans(text)) push(s.start, s.end, s.type);

  // Prefix secret / API key / token
  scanKnownPrefixes(text, API_KEY_PREFIX_RES, "API_KEY", push);
  scanKnownPrefixes(text, TOKEN_PREFIX_RES, "TOKEN", push);

  // Bearer token: mask hanya nilai token, bukan kata "Bearer"
  BEARER_RE.lastIndex = 0;
  let bm;
  while ((bm = BEARER_RE.exec(text))) {
    const value = bm[1];
    if (isPlaceholderValue(value)) continue;
    const start = bm.index + bm[0].indexOf(value);
    if (!/\[YS:/.test(value)) push(start, start + value.length, "TOKEN");
  }

  // DB URI (kredensial di dalam connection string)
  DB_URI_RE.lastIndex = 0;
  let dm;
  while ((dm = DB_URI_RE.exec(text))) {
    push(dm.index, dm.index + dm[0].length, "SECRET");
  }

  // Assignment literal (quoted)
  scanAssignedLiterals(text, API_KEY_ASSIGN_KEYS, "API_KEY", push);
  scanAssignedLiterals(text, TOKEN_ASSIGN_KEYS, "TOKEN", push);
  scanAssignedLiterals(text, SECRET_ASSIGN_KEYS, "SECRET", push);
  scanAssignedLiterals(text, PASSWORD_ASSIGN_KEYS, "PASSWORD", push);

  // Assignment gaya .env (ALL_CAPS, nilai tanpa kutip)
  ENV_ASSIGN_RE.lastIndex = 0;
  let em;
  while ((em = ENV_ASSIGN_RE.exec(text))) {
    const key = em[1];
    const value = em[2];
    if (/process\.env/i.test(value)) continue;
    if (/[().?$]/.test(value)) continue;
    if (isPlaceholderValue(value)) continue;
    // Hanya literal yang tampak seperti nilai rahasia (punya digit/simbol),
    // bukan identifier/ekspresi kode.
    if (!/[^A-Za-z]/.test(value)) continue;
    if (value.length < 4) continue;
    const type = /PASSWORD|PASSWD|PWD/.test(key)
      ? "PASSWORD"
      : /API_?KEY/.test(key)
        ? "API_KEY"
        : /TOKEN/.test(key)
          ? "TOKEN"
          : "SECRET";
    const start = em.index + em[0].length - value.length;
    push(start, start + value.length, type);
  }

  // PATH (filesystem) — URL path sudah tercakup ignore span URL.
  PATH_RE.lastIndex = 0;
  let pm;
  while ((pm = PATH_RE.exec(text))) {
    let raw = pm[0];
    // Trim tanda baca ekor (kalimat/kode).
    const trimmed = raw.replace(/[.,;:!?)\]}"']+$/, "");
    if (trimmed.length <= 1) continue;
    // Minimal root + segmen (mis. "/home/x", "C:\\x", "~/a").
    const isDrive = /^[A-Za-z]:[\\/]/.test(trimmed);
    const isUnc = trimmed.startsWith("\\\\");
    const isHome = trimmed.startsWith("~/");
    const isUnixRoot = /^\/(?:home|Users|root|etc|var|opt|srv|usr|tmp|mnt|media|proc|sys|dev)\/.+/.test(trimmed);
    if (!isDrive && !isUnc && !isHome && !isUnixRoot) continue;
    // Hindari path relatif yang hanya root (mis. "/tmp/").
    if (/^(?:~\/|\/(?:home|Users|root|etc|var|opt|srv|usr|tmp|mnt|media|proc|sys|dev)\/|[A-Za-z]:[\\/])$/.test(trimmed)) continue;
    push(pm.index, pm.index + trimmed.length, "PATH");
  }

  // PROJECT
  PROJECT_ASSIGN_RE.lastIndex = 0;
  let prm;
  while ((prm = PROJECT_ASSIGN_RE.exec(text))) {
    const rawValue = prm[2];
    let value = rawValue;
    let valueStart = prm.index + prm[0].length - rawValue.length;
    const quote = rawValue[0];
    if (quote === '"' || quote === "'" || quote === "`") {
      value = rawValue.slice(1, -1);
      valueStart += 1;
    }
    if (isPlaceholderValue(value)) continue;
    if (/process\.env/i.test(value)) continue;
    if (/[()?;$]/.test(value) || value.includes("?.")) continue;
    if (value.length < 2) continue;
    push(valueStart, valueStart + value.length, "PROJECT");
  }

  // PHONE
  PHONE_RE.lastIndex = 0;
  let phm;
  while ((phm = PHONE_RE.exec(text))) {
    const span = phm[0].replace(/[\s-]+$/, "");
    if (!validPhoneSpan(span, phm.index, text)) continue;
    push(phm.index, phm.index + span.length, "PHONE");
  }

  // NPWP bertitik
  NPWP_DOTTED_RE.lastIndex = 0;
  let nm;
  while ((nm = NPWP_DOTTED_RE.exec(text))) {
    push(nm.index, nm.index + nm[0].length, "NPWP");
  }

  // NIK / CARD / NPWP numerik
  DIGIT_RUN_RE.lastIndex = 0;
  let dm2;
  while ((dm2 = DIGIT_RUN_RE.exec(text))) {
    const span = dm2[0];
    const start = dm2.index;
    const end = start + span.length;
    // Guard: constant/numeric assignment di kode (mis. const CHECK = 4111...).
    const { line } = lineOf(text, start);
    if (CODE_CONST_LINE_RE.test(line)) continue;
    // Guard: tepat setelah tanda '=' pada ekspresi assignment angka.
    const before = text.slice(Math.max(0, start - 4), start);
    if (/=\s*$/.test(before)) {
      const beforeLine = line.trim();
      if (/^(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=/.test(beforeLine)) continue;
    }
    const type = classifyDigitRun(span);
    if (!type) continue;
    // NPWP 15 digit tanpa format bertitik hanya dianggap NPWP bila ada
    // konteks NPWP/pajak di sekitarnya — mencegah FP nomor id acak.
    if (type === "NPWP" && digitsOnly(span).length === 15) {
      const around = text.slice(Math.max(0, start - 24), Math.min(text.length, end + 24));
      if (!/\b(?:npwp|pajak|tax(?:payer)?|tax[_-]?id)\b/i.test(around)) continue;
    }
    push(start, end, type);
  }

  // CUSTOM literal (case-insensitive, maks 20 pola)
  const customPatterns = validateCustomPatterns(opts.customPatterns);
  if (customPatterns.length) {
    const lower = text.toLowerCase();
    for (const pattern of customPatterns) {
      const needle = pattern.toLowerCase();
      let from = 0;
      let found = 0;
      while (found < 100) {
        const idx = lower.indexOf(needle, from);
        if (idx < 0) break;
        push(idx, idx + pattern.length, "CUSTOM");
        from = idx + pattern.length;
        found += 1;
      }
    }
  }

  // Selesaikan tumpang tindih: start asc, prioritas, span terpanjang.
  candidates.sort((a, b) =>
    a.start - b.start
    || (TYPE_PRIORITY[a.type] ?? 99) - (TYPE_PRIORITY[b.type] ?? 99)
    || (b.end - b.start) - (a.end - a.start));
  const accepted = [];
  let lastEnd = -1;
  for (const c of candidates) {
    if (c.start < lastEnd) continue;
    accepted.push(c);
    lastEnd = c.end;
  }
  return accepted;
}

/** Daftar tipe unik terdeteksi dari span (urutan stabil sesuai kemunculan). */
export function typesFromSpans(spans) {
  const seen = new Set();
  const out = [];
  for (const s of Array.isArray(spans) ? spans : []) {
    if (!seen.has(s.type)) {
      seen.add(s.type);
      out.push(s.type);
    }
  }
  return out;
}

export { JSON_DENY_KEYS };
