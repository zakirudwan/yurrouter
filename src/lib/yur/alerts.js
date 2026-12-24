// YurRouter Fase 3 (kandidat 2) — alert multi-target + scanner latar.
//
// Port perilaku dari 9RouterX (MIT) internal/telegram, internal/webhooks,
// internal/notifications/scanner.go — implementasi ulang, bukan salin kode.
// Target: telegram / discord / slack / generic / pushover / dingtalk /
// serverchan, fan-out ke banyak target, dedupe 1 notifikasi per tipe event
// per menit (dibagi semua target), scanner berkala: kunci kedaluwarsa,
// lonjakan error, update tersedia. Pushover/DingTalk/ServerChan diadaptasi
// dari 9RouterX (MIT) commit cd4f7a4.
//
// Digate flag `telegramAlerts` (default OFF). Pengiriman memakai ulang
// deliverWebhookOnce (SSRF guard + redirect manual + timeout) dari
// webhookDispatch.js — tidak ada jalur fetch baru yang tanpa guard.
// Token bot Telegram dan kredensial URL target push TIDAK PERNAH ditulis
// ke log / dikembalikan API (lihat alertTargetSecrets.js).

import { createHmac } from "node:crypto";
import { isEnabled } from "./featureFlags.js";
import { deliverWebhookOnce } from "./webhookDispatch.js";
import {
  redactAlertTargetForResponse, restoreAlertTargetUrl,
  alertRedactionMark, hasAlertRedactionMarker,
} from "./alertTargetSecrets.js";

export const ALERT_TARGET_TYPES = [
  "telegram", "discord", "slack", "generic",
  "pushover", "dingtalk", "serverchan",
];
export const ALERT_DEDUPE_WINDOW_MS = 60_000;
export const ALERT_SCAN_INTERVAL_MS = 5 * 60_000;
export const ALERT_ERROR_SPIKE_MIN = 10; // error/jam/provider (ambang 9RouterX)

// Batas panjang pesan per channel (byte UTF-8, mengikuti adapter 9RouterX).
export const PUSHOVER_MAX_TITLE_BYTES = 250;
export const PUSHOVER_MAX_MESSAGE_BYTES = 1024;
export const DINGTALK_MAX_CONTENT_BYTES = 4096;
export const SERVERCHAN_MAX_TITLE_BYTES = 32;
export const SERVERCHAN_MAX_DESP_BYTES = 32 * 1024;

// Bentuk token bot Telegram: id numerik, ":", >=35 char [A-Za-z0-9_-].
const BOT_TOKEN_RE = /^\d+:[A-Za-z0-9_-]{35,}$/;
export function isValidBotToken(token) {
  return BOT_TOKEN_RE.test(String(token || ""));
}

/** Escape karakter markup Markdown-v1 Telegram. */
export function escapeTelegramMarkdown(s) {
  return String(s ?? "").replace(/([`_*[\]])/g, "\\$1");
}

function severityEmoji(severity) {
  if (severity === "critical") return "\u{1F6A8}";
  if (severity === "warn") return "⚠️";
  return "\u{1F4E1}";
}

/**
 * Normalisasi satu event alert dari bentuk webhookBus ({event,title,message})
 * maupun bentuk 9RouterX ({type,title,body,severity}).
 */
export function normalizeAlertEvent(input = {}) {
  const type = String(input.type || input.event || "notification.info");
  const severity = ["info", "warn", "critical"].includes(input.severity)
    ? input.severity
    : type.includes("quota") || type.includes("dead") || type.includes("auth")
      ? "warn"
      : "info";
  return {
    type,
    title: String(input.title || type),
    body: String(input.body ?? input.message ?? ""),
    severity,
    timestamp: input.timestamp || new Date().toISOString(),
  };
}

/** Potong teks ke maksimum byte UTF-8 tanpa memutus code point. */
export function clipAlertText(value, maxBytes) {
  const text = String(value ?? "");
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  let out = "";
  let bytes = 0;
  for (const ch of text) {
    const n = Buffer.byteLength(ch, "utf8");
    if (bytes + n > maxBytes) break;
    out += ch;
    bytes += n;
  }
  return out;
}

function alertPushText(event) {
  return event.body ? `${event.title}\n${event.body}` : event.title;
}

/** Payload per tipe target (murni — diuji unit). */
export function buildAlertPayload(targetType, eventInput) {
  const event = normalizeAlertEvent(eventInput);
  switch (targetType) {
    case "pushover":
      return {
        title: clipAlertText(event.title, PUSHOVER_MAX_TITLE_BYTES),
        message: clipAlertText(alertPushText(event), PUSHOVER_MAX_MESSAGE_BYTES),
      };
    case "dingtalk":
      return {
        msgtype: "text",
        text: { content: clipAlertText(alertPushText(event), DINGTALK_MAX_CONTENT_BYTES) },
      };
    case "serverchan":
      return {
        title: clipAlertText(event.title, SERVERCHAN_MAX_TITLE_BYTES),
        desp: clipAlertText(alertPushText(event), SERVERCHAN_MAX_DESP_BYTES),
      };
    case "discord": {
      const content = `**${event.title}**${event.body ? `\n${event.body}` : ""}`;
      return { content: content.slice(0, 2000) };
    }
    case "slack": {
      const text = `*${event.title}*${event.body ? `\n${event.body}` : ""}`;
      return { text: text.slice(0, 40_000) };
    }
    case "telegram":
      // chat_id diisi pemanggil dari target; di sini hanya teksnya.
      return {
        text: `${severityEmoji(event.severity)} *${escapeTelegramMarkdown(event.title)}*${
          event.body ? `\n${escapeTelegramMarkdown(event.body)}` : ""
        }`,
        parse_mode: "Markdown",
      };
    case "generic":
    default:
      return {
        event: event.type,
        title: event.title,
        body: event.body,
        severity: event.severity,
        timestamp: event.timestamp,
      };
  }
}

/**
 * Parse URL target Telegram tersimpan:
 * https://api.telegram.org/bot<token>/sendMessage?chat_id=<id>
 * (chat id juga diterima sebagai segmen path terakhir selain sendMessage).
 * @returns {{botToken: string, chatId: string} | null}
 */
export function parseTelegramTargetUrl(raw) {
  let url;
  try {
    url = new URL(String(raw || "").trim());
  } catch {
    return null;
  }
  let botToken = "";
  let chatId = url.searchParams.get("chat_id") || "";
  for (const seg of url.pathname.split("/").filter(Boolean)) {
    if (seg.startsWith("bot") && !botToken) botToken = seg.slice(3);
    else if (!chatId && seg !== "sendMessage") chatId = seg;
  }
  if (!botToken || !chatId) return null;
  return { botToken, chatId };
}

/**
 * Parse URL target Pushover: endpoint pesan dengan token + user aplikasi di
 * query. Keduanya diambil lalu dihapus dari URL tujuan (dikirim di body form,
 * mengikuti adapter 9RouterX).
 * @returns {{token: string, user: string, destination: string} | null}
 */
export function parsePushoverTargetUrl(raw) {
  let url;
  try {
    url = new URL(String(raw || "").trim());
  } catch {
    return null;
  }
  const token = url.searchParams.get("token") || "";
  const user = url.searchParams.get("user") || "";
  if (!token || !user) return null;
  url.searchParams.delete("token");
  url.searchParams.delete("user");
  return { token, user, destination: url.toString() };
}

/**
 * URL robot DingTalk mode bertanda tangan (加签): parameter `secret` diambil
 * dari query, lalu `timestamp` (ms) + `sign` =
 * base64(HMAC-SHA256(secret, "${timestamp}\n${secret}")) ditambahkan.
 * Tanpa `secret`, URL dikembalikan apa adanya.
 */
export function dingTalkSignedUrl(raw, nowMs = Date.now()) {
  const url = new URL(String(raw || "").trim());
  const secret = url.searchParams.get("secret") || "";
  if (!secret) return url.toString();
  url.searchParams.delete("secret");
  const timestamp = String(Math.trunc(nowMs));
  const sign = createHmac("sha256", secret)
    .update(`${timestamp}\n${secret}`, "utf8")
    .digest("base64");
  url.searchParams.set("timestamp", timestamp);
  url.searchParams.set("sign", sign);
  return url.toString();
}

/**
 * Normalisasi + validasi satu target dari settings.
 * Bentuk diterima: {type, url, enabled?, events?, secret?} atau untuk
 * telegram {type:"telegram", botToken, chatId, ...}.
 * @returns target ternormalisasi atau null bila tidak valid/nonaktif bentuk.
 */
export function normalizeAlertTarget(raw) {
  if (!raw || typeof raw !== "object") return null;
  const type = String(raw.type || "generic").toLowerCase();
  if (!ALERT_TARGET_TYPES.includes(type)) return null;
  const events = Array.isArray(raw.events) ? raw.events.filter((e) => typeof e === "string") : [];
  const base = {
    type,
    enabled: raw.enabled !== false,
    events,
    secret: typeof raw.secret === "string" ? raw.secret : "",
  };
  if (type === "telegram") {
    const parsed = raw.botToken || raw.chatId
      ? { botToken: String(raw.botToken || ""), chatId: String(raw.chatId || "") }
      : parseTelegramTargetUrl(raw.url);
    if (!parsed || !isValidBotToken(parsed.botToken) || !parsed.chatId) return null;
    return { ...base, botToken: parsed.botToken, chatId: parsed.chatId, url: "" };
  }
  const url = String(raw.url || "").trim();
  let parsedUrl;
  try {
    parsedUrl = new URL(url);
  } catch {
    return null;
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") return null;
  // Userinfo ditolak (konsisten dengan parseWebhookUrl di webhookDispatch).
  if (parsedUrl.username || parsedUrl.password) return null;
  // Placeholder redaksi tidak boleh pernah tersimpan sebagai kredensial.
  if (["pushover", "dingtalk", "serverchan"].includes(type) && hasAlertRedactionMarker(url)) {
    return null;
  }
  return { ...base, url };
}

/** Apakah target berlangganan tipe event ini (kosong / "*" = semua). */
export function alertTargetMatches(target, eventType) {
  const events = target?.events || [];
  if (!events.length || events.includes("*")) return true;
  return events.includes(eventType);
}

/** Salinan target aman ditampilkan: token/secret/kredensial URL tidak keluar. */
export function redactAlertTarget(target) {
  const t = normalizeAlertTarget(target);
  if (!t) return null;
  return redactAlertTargetForResponse(t);
}

/**
 * Gabungkan target masuk dari UI dengan yang tersimpan: UI hanya
 * menerima bentuk redaksi (botTokenConfigured/secretConfigured, tanpa
 * nilai), jadi entri yang menandai configured tapi tidak membawa nilai
 * baru mewarisi token/secret tersimpan yang cocok (tipe + chatId/url).
 * Nilai baru yang dikirim eksplisit menang. Hasil ternormalisasi;
 * entri tak valid dibuang (pemanggil membandingkan jumlah untuk
 * menampilkan error ke UI).
 */
export function mergeAlertTargets(incoming, stored) {
  const storedList = (Array.isArray(stored) ? stored : [])
    .map((t) => normalizeAlertTarget(t))
    .filter(Boolean);
  const findStored = (raw) => {
    const type = String(raw?.type || "generic").toLowerCase();
    const incomingUrl = String(raw?.url || "").trim();
    return storedList.find((t) => {
      if (t.type !== type) return false;
      if (t.type === "telegram") return t.chatId === String(raw?.chatId || "");
      if (!incomingUrl) return false;
      if (t.url === incomingUrl) return true;
      if (redactAlertTargetForResponse(t).url === incomingUrl) return true;
      // Edit parsial URL teredaksi: marker hash asli target ini masih ada
      // di URL masuk (mis. user menambah query `&sound=`).
      return hasAlertRedactionMarker(incomingUrl)
        && incomingUrl.includes(alertRedactionMark(t.url));
    });
  };
  const out = [];
  for (const raw of Array.isArray(incoming) ? incoming : []) {
    if (!raw || typeof raw !== "object") continue;
    const prev = findStored(raw);
    const merged = { ...raw };
    if (prev) {
      if (!merged.botToken && raw.botTokenConfigured) merged.botToken = prev.botToken;
      if (!merged.secret && raw.secretConfigured) merged.secret = prev.secret;
      // URL dari UI bisa berupa bentuk teredaksi (persis atau diedit
      // sebagian): pulihkan kredensial dari URL tersimpan supaya
      // token/SendKey tidak tertimpa placeholder.
      const incomingUrl = String(merged.url || "").trim();
      if (prev.type !== "telegram" && prev.url) {
        if (!incomingUrl) merged.url = prev.url;
        else {
          const restored = restoreAlertTargetUrl(prev.type, incomingUrl, prev.url);
          if (!hasAlertRedactionMarker(restored)) merged.url = restored;
        }
      }
    }
    delete merged.botTokenConfigured;
    delete merged.secretConfigured;
    const t = normalizeAlertTarget(merged);
    if (t) out.push(t);
  }
  return out.slice(0, 20);
}

/**
 * Daftar target dari settings: `alertTargets` (array) + webhook generik
 * lama (webhookEnabled/webhookUrl) sebagai satu target generic, supaya
 * konfigurasi Fase D tetap jalan saat flag menyala.
 */
export function alertTargetsFromSettings(settings = {}) {
  const out = [];
  if (Array.isArray(settings.alertTargets)) {
    for (const raw of settings.alertTargets) {
      const t = normalizeAlertTarget(raw);
      if (t) out.push(t);
    }
  }
  if (settings.webhookEnabled === true && String(settings.webhookUrl || "").trim()) {
    const t = normalizeAlertTarget({
      type: "generic",
      url: settings.webhookUrl,
      secret: settings.webhookSecret || "",
      events: Array.isArray(settings.webhookEvents) ? settings.webhookEvents : [],
    });
    if (t) out.push(t);
  }
  return out;
}

// ---- Dedupe 1/tipe/menit (factory supaya test tidak bocor state) ----

export function createAlertDeduper(windowMs = ALERT_DEDUPE_WINDOW_MS) {
  const lastSentAt = new Map();
  return {
    /** true + catat bila boleh kirim; false bila masih dalam jendela. */
    allow(eventType, now = Date.now()) {
      const last = lastSentAt.get(eventType);
      if (last !== undefined && now - last < windowMs) return false;
      lastSentAt.set(eventType, now);
      return true;
    },
    reset() {
      lastSentAt.clear();
    },
  };
}

const defaultDeduper = createAlertDeduper();
export const resetAlertDedupe = () => defaultDeduper.reset();

/**
 * URL + payload + opsi kirim untuk satu target (murni).
 * Opsi `contentType` diteruskan ke deliverWebhookOnce: string = header itu,
 * null = tanpa header Content-Type (ServerChan mengirim data di query).
 */
export function alertDeliveryFor(target, eventInput, nowMs = Date.now()) {
  const event = normalizeAlertEvent(eventInput);
  if (target.type === "telegram") {
    return {
      url: `https://api.telegram.org/bot${target.botToken}/sendMessage`,
      payload: { chat_id: target.chatId, ...buildAlertPayload("telegram", event) },
    };
  }
  if (target.type === "pushover") {
    const parsed = parsePushoverTargetUrl(target.url);
    if (!parsed) throw new Error("Pushover butuh parameter token dan user di URL");
    const body = buildAlertPayload("pushover", event);
    const form = new URLSearchParams({
      token: parsed.token,
      user: parsed.user,
      title: body.title,
      message: body.message,
    });
    return {
      url: parsed.destination,
      payload: form.toString(),
      options: {
        contentType: "application/x-www-form-urlencoded",
        crossOriginCredentialBody: "reject",
      },
    };
  }
  if (target.type === "dingtalk") {
    return {
      url: dingTalkSignedUrl(target.url, nowMs),
      payload: buildAlertPayload("dingtalk", event),
      options: { crossOriginCredentialBody: "reject" },
    };
  }
  if (target.type === "serverchan") {
    const url = new URL(String(target.url || "").trim());
    const body = buildAlertPayload("serverchan", event);
    url.searchParams.set("title", body.title);
    url.searchParams.set("desp", body.desp);
    return {
      url: url.toString(),
      payload: "",
      options: { contentType: null, crossOriginCredentialBody: "reject" },
    };
  }
  return { url: target.url, payload: buildAlertPayload(target.type, event) };
}

/**
 * Fan-out satu event ke semua target aktif yang berlangganan.
 * Fire-and-forget secara semantik: tidak pernah melempar; hasil per target
 * dilaporkan. Slot dedupe hanya dikonsumsi bila ada target yang cocok
 * (target mati semua tidak boleh menelan alert berikutnya).
 * opts: {enabled, now, deduper, deliver} — deliver(url,payload,opts)
 * default deliverWebhookOnce (SSRF guard); di-inject di test.
 */
export async function dispatchAlerts(eventInput, targets, opts = {}) {
  const enabled = opts.enabled ?? isEnabled("telegramAlerts");
  if (!enabled) return { sent: 0, deduped: false, reason: "flag-off", results: [] };
  const event = normalizeAlertEvent(eventInput);
  const pending = (targets || [])
    .map((t) => normalizeAlertTarget(t) || t)
    .filter((t) => t && t.enabled !== false && alertTargetMatches(t, event.type));
  if (!pending.length) return { sent: 0, deduped: false, reason: "no-target", results: [] };
  const deduper = opts.deduper || defaultDeduper;
  if (!deduper.allow(event.type, opts.now ?? Date.now())) {
    return { sent: 0, deduped: true, reason: "deduped", results: [] };
  }
  const deliver = opts.deliver || deliverWebhookOnce;
  const results = await Promise.all(
    pending.map(async (target) => {
      try {
        const { url, payload, options } = alertDeliveryFor(target, event, opts.now ?? Date.now());
        const res = await deliver(url, payload, {
          secret: target.secret || "",
          fetchImpl: opts.fetchImpl,
          ...(options || {}),
        });
        return { type: target.type, ok: res?.ok === true, status: res?.status ?? null, error: res?.ok ? undefined : res?.error };
      } catch (e) {
        return { type: target.type, ok: false, status: null, error: String(e?.message || e) };
      }
    })
  );
  return { sent: results.filter((r) => r.ok).length, deduped: false, results };
}

// ---- Scanner latar (murni: data masuk -> temuan keluar) ----

/**
 * Deteksi kondisi dari snapshot data. Semua input opsional:
 * - keys: [{id,name,isActive,expiresAt}] (YurRouter saat ini belum punya
 *   expiresAt di apiKeys — field diterima bila kelak ada)
 * - errorRates: [{provider, errors, total, hour}]
 * - update: {hasUpdate, latestVersion} | null (self-update YurRouter
 *   sengaja mati; sumber update di-inject pemanggil bila ada)
 * @returns temuan [{type,severity,title,body,dedupeKey}]
 */
export function scanAlertConditions({ keys = [], errorRates = [], update = null, now = Date.now() } = {}) {
  const findings = [];
  for (const k of keys || []) {
    if (!k || k.isActive === false || k.isActive === 0) continue;
    if (!k.expiresAt) continue;
    const exp = Date.parse(k.expiresAt);
    if (!Number.isFinite(exp) || now <= exp) continue;
    const label = k.name || k.id;
    findings.push({
      type: "key.expired",
      severity: "warn",
      title: `API key kedaluwarsa: ${label}`,
      body: `Kunci kedaluwarsa pada ${k.expiresAt} dan akan ditolak 401.`,
      dedupeKey: `key_expired:${k.id}`,
    });
  }
  for (const r of errorRates || []) {
    if (!r || !(r.errors >= ALERT_ERROR_SPIKE_MIN)) continue;
    const rate = r.total > 0 ? ((r.errors / r.total) * 100).toFixed(1) : "?";
    findings.push({
      type: "request.failed",
      severity: "warn",
      title: `Lonjakan error ${r.provider}: ${rate}%`,
      body: `${r.errors} dari ${r.total} request gagal${r.hour ? ` pada jam ${r.hour}` : " dalam sejam terakhir"}.`,
      dedupeKey: `spike:errors:${r.provider}:${r.hour || ""}`,
    });
  }
  if (update?.hasUpdate && update.latestVersion) {
    findings.push({
      type: "update.available",
      severity: "info",
      title: `Update tersedia: ${update.latestVersion}`,
      body: update.releaseNotes || `Versi ${update.latestVersion} tersedia.`,
      dedupeKey: `update:${update.latestVersion}`,
    });
  }
  return findings;
}

/**
 * Satu putaran scanner: ambil snapshot lewat deps inject, dispatch temuan.
 * deps: {loadSnapshot: async () => ({keys,errorRates,update}), targets,
 *        enabled, deduper, deliver, now}
 */
export async function runAlertScan(deps = {}) {
  const enabled = deps.enabled ?? isEnabled("telegramAlerts");
  if (!enabled) return { scanned: false, reason: "flag-off", findings: [] };
  const snapshot = deps.loadSnapshot ? await deps.loadSnapshot() : {};
  const findings = scanAlertConditions({ ...snapshot, now: deps.now ?? Date.now() });
  const dispatched = [];
  for (const f of findings) {
    dispatched.push(await dispatchAlerts(f, deps.targets || [], deps));
  }
  return { scanned: true, findings, dispatched };
}

let scannerTimer = null;

/**
 * Scanner latar berkala (5 menit, unref supaya tidak menahan proses).
 * Idempoten; mengembalikan fungsi stop. Tidak jalan bila flag mati —
 * pemanggil (route/boot) yang memutuskan kapan memanggil ini.
 */
export function startAlertScanner(deps = {}, intervalMs = ALERT_SCAN_INTERVAL_MS) {
  if (scannerTimer) return () => stopAlertScanner();
  if (!(deps.enabled ?? isEnabled("telegramAlerts"))) return () => {};
  const tick = () => {
    runAlertScan(deps).catch(() => {});
  };
  scannerTimer = setInterval(tick, intervalMs);
  scannerTimer.unref?.();
  return () => stopAlertScanner();
}

export function stopAlertScanner() {
  if (scannerTimer) clearInterval(scannerTimer);
  scannerTimer = null;
}
