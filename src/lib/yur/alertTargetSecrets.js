// Redaksi kredensial yang menempel di URL target alert push:
//  - Pushover  : query token + user
//  - DingTalk  : query access_token + secret
//  - ServerChan: SendKey di segmen path terakhir (…/<SendKey>.send)
//
// Dipakai GET /api/settings (settingsSecrets.js) dan GET /api/yur/alerts
// (alerts.js). mergeAlertTargets() memakai fungsi yang sama untuk mengenali
// URL teredaksi dan mewarisi/memulihkan kredensial asli yang tersimpan,
// sehingga edit/toggle tidak pernah menimpa kredensial dengan nilai ***.
//
// Tanda redaksi membawa potongan hash 8 hex dari URL asli: dua target
// berbeda tetap punya bentuk redaksi berbeda (tidak tertukar saat merge),
// tanpa membuka token aslinya.
import { createHash } from "node:crypto";

const PUSHOVER_SECRET_PARAMS = ["token", "user"];
const DINGTALK_SECRET_PARAMS = ["access_token", "secret"];
const PUSH_TYPES = ["pushover", "dingtalk", "serverchan"];
export const ALERT_REDACTION_MARKER_RE = /\*\*\*[0-9a-f]{8}/;

function redactionMark(rawUrl) {
  const digest = createHash("sha256").update(String(rawUrl)).digest("hex").slice(0, 8);
  return `***${digest}`;
}

/** Tanda redaksi URL (deterministik, 8 hex pertama SHA-256 URL asli). */
export function alertRedactionMark(rawUrl) {
  return redactionMark(rawUrl);
}

/** Apakah string masih mengandung placeholder redaksi (***<8hex>). */
export function hasAlertRedactionMarker(value) {
  return ALERT_REDACTION_MARKER_RE.test(String(value ?? ""));
}

function redactQueryParams(url, names, mark) {
  let changed = false;
  for (const name of names) {
    if (url.searchParams.has(name)) {
      url.searchParams.set(name, mark);
      changed = true;
    }
  }
  return changed;
}

function redactServerChanPath(url, mark) {
  const parts = url.pathname.split("/");
  for (let i = parts.length - 1; i >= 0; i--) {
    if (!parts[i]) continue;
    parts[i] = parts[i].endsWith(".send") ? `${mark}.send` : mark;
    url.pathname = parts.join("/");
    return true;
  }
  return false;
}

function restoreQueryParams(incoming, stored, names, mark) {
  for (const name of names) {
    if (incoming.searchParams.get(name) !== mark) continue;
    const original = stored.searchParams.get(name);
    if (!original) return false;
    incoming.searchParams.set(name, original);
  }
  return true;
}

function restoreServerChanPath(incoming, stored, mark) {
  const incomingParts = incoming.pathname.split("/");
  const storedParts = stored.pathname.split("/");
  for (let i = incomingParts.length - 1; i >= 0; i--) {
    if (!incomingParts[i]) continue;
    if (!incomingParts[i].includes(mark)) return true;
    let j = storedParts.length - 1;
    while (j >= 0 && !storedParts[j]) j--;
    if (j < 0) return false;
    incomingParts[i] = storedParts[j];
    incoming.pathname = incomingParts.join("/");
    return true;
  }
  return true;
}

/**
 * URL target aman ditampilkan. Kredensial query/path push diredaksi; userinfo
 * URL diredaksi untuk semua tipe; URL yang tidak bisa di-parse tidak pernah
 * dikembalikan mentah (fail-closed "***").
 */
export function redactAlertTargetUrl(type, rawUrl) {
  const kind = String(type || "").toLowerCase();
  const value = String(rawUrl || "").trim();
  if (!value) return value;
  let url;
  try {
    url = new URL(value);
  } catch {
    return "***";
  }
  const mark = redactionMark(value);
  let changed = false;
  if (url.username || url.password) {
    url.username = mark;
    url.password = "";
    changed = true;
  }
  if (kind === "pushover") changed = redactQueryParams(url, PUSHOVER_SECRET_PARAMS, mark) || changed;
  else if (kind === "dingtalk") changed = redactQueryParams(url, DINGTALK_SECRET_PARAMS, mark) || changed;
  else if (kind === "serverchan") changed = redactServerChanPath(url, mark) || changed;
  return changed ? url.toString() : value;
}

/**
 * Pulihkan kredensial tersimpan pada URL masuk yang masih berupa bentuk
 * teredaksi (baik persis maupun hasil edit parsial, mis. menambah `&sound=`).
 * Fungsi murni: mengembalikan URL asli bila semua marker bisa dipulihkan,
 * atau string apa adanya (masih bermarker -> ditolak normalizeAlertTarget).
 */
export function restoreAlertTargetUrl(type, incomingUrl, storedUrl) {
  const kind = String(type || "").toLowerCase();
  const incomingRaw = String(incomingUrl || "").trim();
  const storedRaw = String(storedUrl || "").trim();
  if (!incomingRaw || !storedRaw) return incomingRaw;
  if (incomingRaw === storedRaw) return storedRaw;
  if (!PUSH_TYPES.includes(kind)) return incomingRaw;
  const mark = redactionMark(storedRaw);
  if (!incomingRaw.includes(mark)) return incomingRaw;
  let incoming;
  let stored;
  try {
    incoming = new URL(incomingRaw);
    stored = new URL(storedRaw);
  } catch {
    return incomingRaw;
  }
  let restored = true;
  if (kind === "pushover") restored = restoreQueryParams(incoming, stored, PUSHOVER_SECRET_PARAMS, mark);
  else if (kind === "dingtalk") restored = restoreQueryParams(incoming, stored, DINGTALK_SECRET_PARAMS, mark);
  else if (kind === "serverchan") restored = restoreServerChanPath(incoming, stored, mark);
  if (!restored) return incomingRaw;
  const out = incoming.toString();
  return hasAlertRedactionMarker(out) ? incomingRaw : out;
}

/**
 * Salinan target untuk API: secret/botToken diganti flag *Configured,
 * URL push diredaksi. `includeBotTokenFlag` mempertahankan bentuk lama
 * GET /api/settings (botTokenConfigured selalu ada).
 */
export function redactAlertTargetForResponse(target, { includeBotTokenFlag = false } = {}) {
  const { botToken, secret, ...rest } = target || {};
  if (rest.url) rest.url = redactAlertTargetUrl(rest.type, rest.url);
  const isTelegram = String(rest.type || "").toLowerCase() === "telegram";
  return {
    ...rest,
    secretConfigured: Boolean(secret),
    ...(isTelegram || includeBotTokenFlag
      ? { botTokenConfigured: Boolean(botToken) }
      : {}),
  };
}
