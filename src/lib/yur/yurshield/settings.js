// YurShield Batch 2 — default, normalisasi, dan validasi settings.
//
// Semua default disetujui eksplisit (26 Des 2026 07:15 WIB):
//   yurshieldEnabled:            true
//   yurshieldMode:               "strict"
//   yurshieldProviderTrust:      {} (explicit map: trusted|bansos|unknown)
//   yurshieldContextBudget:      { trusted: 0, unknown: 24000, bansos: 8000 }
//   yurshieldBypassCache:        true
//   yurshieldCanaryInject:       false
//   yurshieldMinimizeContext:    "off"
//   yurshieldAllowRawOverride:   false (TIDAK BISA diubah jadi true)
//
// Settings legacy (piiMaskingEnabled default false) TIDAK diubah di sini.

export const YURSHIELD_TRUST_LEVELS = Object.freeze(["trusted", "bansos", "unknown"]);
export const YURSHIELD_MODES = Object.freeze(["strict"]);
export const YURSHIELD_MINIMIZE_MODES = Object.freeze(["off", "trim-tools", "last-user-turn"]);

export const YURSHIELD_CONTEXT_BUDGET_DEFAULTS = Object.freeze({
  trusted: 0,
  unknown: 24000,
  bansos: 8000,
});
export const YURSHIELD_CONTEXT_BUDGET_MAX = 1_000_000;

export const YURSHIELD_CANARY_ROTATION_DAYS = 30;
export const YURSHIELD_AUDIT_MAX_FILE_BYTES = 5 * 1024 * 1024; // 5 MiB x 5 file
export const YURSHIELD_AUDIT_MAX_FILES = 5;
export const YURSHIELD_AUDIT_RETENTION_DAYS = 30;
export const YURSHIELD_AUDIT_RING_MAX = 1000;

export const YURSHIELD_DEFAULT_SETTINGS = Object.freeze({
  yurshieldEnabled: true,
  yurshieldMode: "strict",
  yurshieldProviderTrust: Object.freeze({}),
  yurshieldContextBudget: Object.freeze({ ...YURSHIELD_CONTEXT_BUDGET_DEFAULTS }),
  yurshieldBypassCache: true,
  yurshieldCanaryInject: false,
  yurshieldMinimizeContext: "off",
  yurshieldAllowRawOverride: false,
});

export const YURSHIELD_SETTING_KEYS = Object.freeze(Object.keys(YURSHIELD_DEFAULT_SETTINGS));
export const YURSHIELD_PROVIDER_TRUST_MAX_ENTRIES = 1000;
export const YURSHIELD_PROVIDER_ID_MAX_LENGTH = 160;

function isPlainObject(value) {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/**
 * Sanitasi peta trust provider untuk jalur baca (tidak pernah throw):
 * entri tidak valid dibuang, kunci di-trim, nilai di luar
 * trusted|bansos|unknown dibuang. Maks 1000 entri.
 */
export function sanitizeYurShieldProviderTrust(value) {
  const out = {};
  if (!isPlainObject(value)) return out;
  let count = 0;
  for (const [rawKey, rawLevel] of Object.entries(value)) {
    if (count >= YURSHIELD_PROVIDER_TRUST_MAX_ENTRIES) break;
    const key = typeof rawKey === "string" ? rawKey.trim() : "";
    if (!key || key.length > YURSHIELD_PROVIDER_ID_MAX_LENGTH) continue;
    if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
    if (!YURSHIELD_TRUST_LEVELS.includes(rawLevel)) continue;
    Object.defineProperty(out, key, {
      value: rawLevel,
      enumerable: true,
      writable: true,
      configurable: true,
    });
    count += 1;
  }
  return out;
}

/**
 * Sanitasi context budget (jalur baca): angka finite di-clamp 0..1_000_000,
 * nilai invalid jatuh ke default per field.
 */
export function sanitizeYurShieldContextBudget(value) {
  const src = isPlainObject(value) ? value : {};
  const out = {};
  for (const level of YURSHIELD_TRUST_LEVELS) {
    const raw = src[level];
    if (typeof raw === "number" && Number.isFinite(raw)) {
      const rounded = Math.round(raw);
      out[level] = Math.min(YURSHIELD_CONTEXT_BUDGET_MAX, Math.max(0, rounded));
    } else {
      out[level] = YURSHIELD_CONTEXT_BUDGET_DEFAULTS[level];
    }
  }
  return out;
}

/** Apakah request YurShield aktif? Default true; hanya `false` eksplisit yang mematikan. */
export function isYurShieldEnabled(settings) {
  if (!settings || typeof settings !== "object") return true;
  return settings.yurshieldEnabled !== false;
}

/**
 * Normalisasi lengkap 8 kunci YurShield dari settings tersimpan/mentah.
 * Fail-closed: yurshieldAllowRawOverride SELALU false.
 */
export function normalizeYurShieldSettings(settings) {
  const src = isPlainObject(settings) ? settings : {};
  return {
    yurshieldEnabled:
      src.yurshieldEnabled === undefined
        ? YURSHIELD_DEFAULT_SETTINGS.yurshieldEnabled
        : src.yurshieldEnabled !== false,
    yurshieldMode: YURSHIELD_MODES.includes(src.yurshieldMode) ? src.yurshieldMode : "strict",
    yurshieldProviderTrust: sanitizeYurShieldProviderTrust(src.yurshieldProviderTrust),
    yurshieldContextBudget: sanitizeYurShieldContextBudget(src.yurshieldContextBudget),
    yurshieldBypassCache:
      typeof src.yurshieldBypassCache === "boolean"
        ? src.yurshieldBypassCache
        : YURSHIELD_DEFAULT_SETTINGS.yurshieldBypassCache,
    yurshieldCanaryInject:
      typeof src.yurshieldCanaryInject === "boolean"
        ? src.yurshieldCanaryInject
        : YURSHIELD_DEFAULT_SETTINGS.yurshieldCanaryInject,
    yurshieldMinimizeContext: YURSHIELD_MINIMIZE_MODES.includes(src.yurshieldMinimizeContext)
      ? src.yurshieldMinimizeContext
      : "off",
    yurshieldAllowRawOverride: false,
  };
}

/** Apakah patch menyentuh minimal satu kunci YurShield? */
export function hasYurShieldSettingsPatch(patch) {
  if (!isPlainObject(patch)) return false;
  return YURSHIELD_SETTING_KEYS.some((key) => Object.prototype.hasOwnProperty.call(patch, key));
}

/**
 * Validasi ketat patch settings YurShield (dipakai PATCH /api/settings).
 * Mengembalikan { value, error }; error berisi pesan 400.
 */
export function validateYurShieldSettingsPatch(patch) {
  const value = {};
  if (!isPlainObject(patch)) return { value, error: null };

  for (const key of ["yurshieldEnabled", "yurshieldBypassCache", "yurshieldCanaryInject"]) {
    if (!Object.prototype.hasOwnProperty.call(patch, key)) continue;
    if (typeof patch[key] !== "boolean") {
      return { value: null, error: `${key} harus boolean` };
    }
    value[key] = patch[key];
  }

  if (Object.prototype.hasOwnProperty.call(patch, "yurshieldAllowRawOverride")) {
    if (patch.yurshieldAllowRawOverride !== false) {
      return {
        value: null,
        error:
          "yurshieldAllowRawOverride tidak boleh diubah menjadi true: override YurShield selalu memakai data bermask",
      };
    }
    value.yurshieldAllowRawOverride = false;
  }

  if (Object.prototype.hasOwnProperty.call(patch, "yurshieldMode")) {
    if (!YURSHIELD_MODES.includes(patch.yurshieldMode)) {
      return { value: null, error: `yurshieldMode harus salah satu dari: ${YURSHIELD_MODES.join(", ")}` };
    }
    value.yurshieldMode = patch.yurshieldMode;
  }

  if (Object.prototype.hasOwnProperty.call(patch, "yurshieldMinimizeContext")) {
    if (!YURSHIELD_MINIMIZE_MODES.includes(patch.yurshieldMinimizeContext)) {
      return {
        value: null,
        error: `yurshieldMinimizeContext harus salah satu dari: ${YURSHIELD_MINIMIZE_MODES.join(", ")}`,
      };
    }
    value.yurshieldMinimizeContext = patch.yurshieldMinimizeContext;
  }

  if (Object.prototype.hasOwnProperty.call(patch, "yurshieldProviderTrust")) {
    const raw = patch.yurshieldProviderTrust;
    if (!isPlainObject(raw)) {
      return { value: null, error: "yurshieldProviderTrust harus object { providerId: trusted|bansos|unknown }" };
    }
    const keys = Object.keys(raw);
    if (keys.length > YURSHIELD_PROVIDER_TRUST_MAX_ENTRIES) {
      return {
        value: null,
        error: `yurshieldProviderTrust maksimal ${YURSHIELD_PROVIDER_TRUST_MAX_ENTRIES} entri`,
      };
    }
    const clean = {};
    for (const rawKey of keys) {
      const key = typeof rawKey === "string" ? rawKey.trim() : "";
      if (!key || key.length > YURSHIELD_PROVIDER_ID_MAX_LENGTH) {
        return { value: null, error: "providerId di yurshieldProviderTrust tidak valid" };
      }
      if (key === "__proto__" || key === "constructor" || key === "prototype") {
        return { value: null, error: "providerId di yurshieldProviderTrust tidak valid" };
      }
      if (!YURSHIELD_TRUST_LEVELS.includes(raw[rawKey])) {
        return {
          value: null,
          error: `Trust untuk provider "${key}" harus salah satu dari: ${YURSHIELD_TRUST_LEVELS.join(", ")}`,
        };
      }
      Object.defineProperty(clean, key, {
        value: raw[rawKey],
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    value.yurshieldProviderTrust = clean;
  }

  if (Object.prototype.hasOwnProperty.call(patch, "yurshieldContextBudget")) {
    const raw = patch.yurshieldContextBudget;
    if (!isPlainObject(raw)) {
      return {
        value: null,
        error: "yurshieldContextBudget harus object { trusted, unknown, bansos }",
      };
    }
    for (const k of Object.keys(raw)) {
      if (!YURSHIELD_TRUST_LEVELS.includes(k)) {
        return {
          value: null,
          error: `yurshieldContextBudget: kunci tidak dikenal "${k}"`,
        };
      }
    }
    const out = {};
    for (const level of YURSHIELD_TRUST_LEVELS) {
      const v = raw[level] === undefined ? YURSHIELD_CONTEXT_BUDGET_DEFAULTS[level] : raw[level];
      if (typeof v !== "number" || !Number.isFinite(v) || !Number.isInteger(v)) {
        return {
          value: null,
          error: `yurshieldContextBudget.${level} harus bilangan bulat`,
        };
      }
      if (v < 0 || v > YURSHIELD_CONTEXT_BUDGET_MAX) {
        return {
          value: null,
          error: `yurshieldContextBudget.${level} harus di rentang 0..${YURSHIELD_CONTEXT_BUDGET_MAX}`,
        };
      }
      out[level] = v;
    }
    value.yurshieldContextBudget = out;
  }

  return { value, error: null };
}
