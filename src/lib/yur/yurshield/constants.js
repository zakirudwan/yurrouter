// YurShield Batch 1 — konstanta kontrak (strict, fail-closed).
//
// Modul strict TERPISAH dari masking legacy (`src/lib/yur/piiMasking.js`).
// Batch 1 tidak menyentuh legacy/settings/chat. Kontrak: keputusan
// `allow | masked | blocked` + `reasonCode` dari enum tertutup di bawah.

/** Tipe PII lama (nama sama persis dengan piiMasking.js:26). */
export const PII_TYPES = Object.freeze(["EMAIL", "PHONE", "NIK", "CARD", "NPWP", "CUSTOM"]);

/** Tipe secret / kredensial. */
export const SECRET_TYPES = Object.freeze(["SECRET", "API_KEY", "TOKEN", "PASSWORD"]);

/** Tipe lokasi / identitas proyek. */
export const LOCATION_TYPES = Object.freeze(["PATH", "PROJECT"]);

/** Union tertutup tipe yang dikenal YurShield. */
export const YURSHIELD_TYPES = Object.freeze([
  ...PII_TYPES,
  "API_KEY",
  "BEARER_TOKEN",
  "JWT",
  "PRIVATE_KEY",
  "PASSWORD",
  "DB_URI",
  "PATH",
  "PROJECT",
  "MEDIA",
  "SECRET",
  "TOKEN",
]);

/** Keputusan policy tertutup. */
export const DECISIONS = Object.freeze({
  ALLOW: "allow",
  MASKED: "masked",
  BLOCKED: "blocked",
});

/** Enum reasonCode tertutup (dipakai policy/audit/error). */
export const REASON_CODES = Object.freeze({
  ALLOWED_CLEAN: "allowed_clean",
  ALLOWED_TRUSTED_LOCAL: "allowed_trusted_local",
  ALLOWED_TRUSTED_EXPLICIT: "allowed_trusted_explicit",
  MASKED: "masked",
  BLOCKED_CREDENTIAL: "blocked_credential",
  BLOCKED_MEDIA: "blocked_media",
  BLOCKED_SCAN_ERROR: "blocked_scan_error",
  BLOCKED_SCAN_LIMIT: "blocked_scan_limit",
  BLOCKED_FETCH_URL_INVALID: "blocked_fetch_url_invalid",
  BLOCKED_STRICT_OVERRIDE: "blocked_strict_override",
  LEGACY_OVERRIDDEN: "legacy_overridden",
});

export const REASON_CODE_VALUES = Object.freeze(Object.values(REASON_CODES));

/**
 * Kunci JSON yang nilainya TIDAK boleh di-mask (id/kontrol/identitas).
 * Nilai identik dengan `JSON_DENY_KEYS` di `src/lib/yur/piiMasking.js:37`
 * (legacy tidak mengekspornya dan Batch 1 dilarang mengubah legacy;
 * paritasnya diuji di tests/unit/yurshield-masking.test.js).
 */
export const JSON_DENY_KEYS = new Set([
  "id",
  "tool_call_id",
  "tool_use_id",
  "uuid",
  "model",
  "role",
  "type",
]);

/** Batas scan default (fail-closed bila terlampaui). */
export const MAX_STRING_BYTES = 2 * 1024 * 1024; // 2 MiB per string
export const MAX_BODY_BYTES = 8 * 1024 * 1024; // 8 MiB per body

/** Nama header override (semantik dipakai Batch 3; didefinisikan sekarang). */
export const HEADER_OVERRIDE = "x-yurrouter-yurshield-override";

/** Prefix placeholder bernonce: [YS:<nonce>:<TYPE>:<n>]. */
export const PLACEHOLDER_PREFIX = "YS";

/** Pola kunci JSON yang dianggap media (diblokir di strict untrusted). */
export const MEDIA_PART_TYPES = new Set([
  "image",
  "image_url",
  "input_image",
  "audio",
  "input_audio",
  "audio_url",
  "video",
  "video_url",
  "file",
  "document",
  "pdf",
  "inlineData",
  "fileData",
  "inline_data",
  "file_data",
]);

export function isYurShieldType(type) {
  return YURSHIELD_TYPES.includes(type);
}

export function isReasonCode(code) {
  return REASON_CODE_VALUES.includes(code);
}
