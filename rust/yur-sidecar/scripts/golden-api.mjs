// Golden differential batch API #1+#2+#3+#4+#5 + mutasi combos/settings/node-pool/keys/providers/models-alias-disabled/usage-readonly/models-custom-availability/pricing-summary/keys-put-delete/providers-put-delete/nodes-pools-put-delete/get-by-id/key-templates/pricing/providers-priority-name/keys-access-group-template-rules/usage-chart/models-test-get/usage-request-details/models-list/usage-stats-history/cli-tools-profiles/tunnel-status/tags-search-presets: sidecar Rust hidup
// lawan referensi JS route (health/version/require-login/auth-status +
// settings/combos/provider-nodes/proxy-pools berauth + guard +
// providers dekripsi connCrypto + katalog registry catalog=1 +
// keys read-only quotaUsage/fxRate).
// DB WAL dibuat node:sqlite dan TIDAK ditutup (penulis Node hidup),
// token HS256 node:crypto, mock Node = penanda fallback.
// Pakai: node golden-api.mjs [path-binary-sidecar]
import { DatabaseSync } from "node:sqlite";
import { createHmac, createHash, scryptSync, hkdfSync, createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
// Referensi masking SSRF2 hidup: maskRelaySecret asli
// open-sse, bukan salinan regex lama.
const { maskRelaySecret: refMaskRelaySecret } = await import(
  new URL("../../../open-sse/utils/proxyShared.js", import.meta.url));
const bin = process.argv[2] || path.resolve(here, "../target/debug/yur-sidecar");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "yur-api-golden-"));
const dataDir = path.join(tmp, "data");
fs.mkdirSync(path.join(dataDir, "db"), { recursive: true });
const SECRET = "golden-secret-0123456789abcdef0123456789";
fs.writeFileSync(path.join(dataDir, "jwt-secret"), SECRET + "\n");

const db = new DatabaseSync(path.join(dataDir, "db", "data.sqlite"));
db.exec(`
PRAGMA journal_mode = WAL;
CREATE TABLE _meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
INSERT INTO _meta VALUES ('schemaVersion', '9');
CREATE TABLE settings (id INTEGER PRIMARY KEY CHECK (id = 1), data TEXT NOT NULL);
CREATE TABLE apiKeys (id TEXT PRIMARY KEY, key TEXT UNIQUE NOT NULL, name TEXT,
  machineId TEXT, isActive INTEGER DEFAULT 1, createdAt TEXT NOT NULL,
  accessRestricted INTEGER DEFAULT 0, accessAllow TEXT, rpmLimit INTEGER,
  tpmLimit INTEGER, keyGroup TEXT, keyTemplate TEXT, routingRules TEXT,
  quotaTokenDaily INTEGER, quotaTokenMonthly INTEGER,
  quotaUsdDailyMicro INTEGER, quotaUsdMonthlyMicro INTEGER,
  quotaIdrDaily INTEGER, quotaIdrMonthly INTEGER,
  keyHash TEXT, keyPrefix TEXT, mustRotate INTEGER DEFAULT 0);
CREATE TABLE apiKeyQuotaUsage (apiKeyId TEXT NOT NULL, periodType TEXT NOT NULL,
  periodKey TEXT NOT NULL, tokensUsed INTEGER NOT NULL DEFAULT 0,
  costMicroUsdUsed INTEGER NOT NULL DEFAULT 0,
  costIdrMicroUsed INTEGER NOT NULL DEFAULT 0,
  requests INTEGER NOT NULL DEFAULT 0,
  unknownCostRequests INTEGER NOT NULL DEFAULT 0,
  updatedAt TEXT NOT NULL, PRIMARY KEY (apiKeyId, periodType, periodKey));
CREATE TABLE kv (scope TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL,
  PRIMARY KEY (scope, key));
INSERT INTO kv VALUES ('yur', 'sessionVersion', '3');
INSERT INTO kv VALUES ('yur', 'revokedSessions', '{"jti-revoked": 9999999999}');
CREATE TABLE combos (id TEXT PRIMARY KEY, name TEXT UNIQUE NOT NULL, kind TEXT,
  models TEXT NOT NULL, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL);
INSERT INTO combos VALUES
  ('c2','kedua',NULL,'["m2","m3"]','2026-12-17T02:00:00.000Z','2026-12-17T02:00:00.000Z'),
  ('c1','pertama','fallback','["m1"]','2026-12-17T01:00:00.000Z','2026-12-17T01:00:00.000Z'),
  ('c3','rusak',NULL,'bukan-json','2026-12-17T03:00:00.000Z','2026-12-17T03:00:00.000Z');
CREATE TABLE providerNodes (id TEXT PRIMARY KEY, type TEXT, name TEXT,
  data TEXT NOT NULL, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL);
INSERT INTO providerNodes VALUES
  ('n1','openai-compatible','Node Satu','{"id":"evil","prefix":"p1","baseUrl":"https://api.example/v1"}','2026-12-17T01:00:00.000Z','2026-12-17T01:00:00.000Z'),
  ('n2','anthropic-compatible','Node Dua','["x"]','2026-12-17T01:00:00.000Z','2026-12-17T01:00:00.000Z');
CREATE TABLE proxyPools (id TEXT PRIMARY KEY, isActive INTEGER DEFAULT 1,
  testStatus TEXT, data TEXT NOT NULL, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL);
INSERT INTO proxyPools VALUES
  ('p1',1,NULL,'{"name":"Pool A","proxyUrl":"http://relay.example/?relay_secret=abc123&y=1","type":"http"}','2026-12-17T01:00:00.000Z','2026-12-17T01:00:00.000Z'),
  ('p2',0,'ok','{"name":"Pool B","type":"http"}','2026-12-17T01:00:00.000Z','2026-12-17T02:00:00.000Z'),
  ('p3',1,'ok','{"name":"Pool C","proxyUrl":"http://proxy.example:8080","type":"http"}','2026-12-17T01:00:00.000Z','2026-12-17T03:00:00.000Z');
CREATE TABLE providerConnections (id TEXT PRIMARY KEY, provider TEXT, authType TEXT,
  name TEXT, email TEXT, priority INTEGER, isActive INTEGER DEFAULT 1,
  data TEXT NOT NULL, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL);
INSERT INTO providerConnections (id, provider, data, createdAt, updatedAt) VALUES
  ('k1','openai','{"providerSpecificData":{"proxyPoolId":"p1"}}','2026-12-17T01:00:00.000Z','2026-12-17T01:00:00.000Z'),
  ('k2','openai','{"providerSpecificData":{"proxyPoolId":"p1"}}','2026-12-17T01:00:00.000Z','2026-12-17T01:00:00.000Z'),
  ('k3','openai','{"providerSpecificData":{"proxyPoolId":"p3"}}','2026-12-17T01:00:00.000Z','2026-12-17T01:00:00.000Z'),
  ('k4','openai','{"providerSpecificData":{}}','2026-12-17T01:00:00.000Z','2026-12-17T01:00:00.000Z');
`);
fs.writeFileSync(path.join(dataDir, "machine-id"), "golden-machine\n");
fs.mkdirSync(path.join(dataDir, "auth"), { recursive: true });
fs.writeFileSync(path.join(dataDir, "auth", "cli-secret"), "golden-cli-secret\n");
const CLI_TOKEN = createHash("sha256")
  .update("golden-machine" + "9r-cli-auth" + "golden-cli-secret")
  .digest("hex").substring(0, 16);
// Batch #3: master secret file + envelope connCrypto dibuat JS
// hidup persis src/lib/yur/connCrypto.js (scrypt KEK, HKDF per
// koneksi, AES-256-GCM). Rust hanya mendekripsi, tidak membuat file.
const MASTER_SECRET = "golden-master-secret-0123456789abcdef0123456789abcdef";
fs.writeFileSync(path.join(dataDir, "yur-master-secret"), MASTER_SECRET + "\n");
const KEK = scryptSync(Buffer.from(MASTER_SECRET, "utf8"),
  "yurrouter-conn-kek-v1", 32, { N: 131072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 });
function encryptEnvelope(secrets, connectionId) {
  const salt = randomBytes(16), iv = randomBytes(12);
  const key = hkdfSync("sha256", KEK, salt, `yurrouter-conn-v1:${connectionId}`, 32);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(secrets), "utf8"), cipher.final()]);
  return { v: 1, salt: salt.toString("base64"), iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"), data: data.toString("base64") };
}
const SECRET_RE = /(token|secret|password|cookie|api[-_]?key|authorization|credential|privatekey|controlkey)/i;
const SECRET_NAMES = new Set(["apiKey","accessToken","refreshToken","clientSecret","idToken","token","api_key","client_secret","sessionToken","copilotToken","opendesignControlKey","cloudideToken","cookie","password","authorization","connectionProxyUrl","proxyUrl","outboundProxyUrl","webhookSecret","botToken","oidcClientSecret"]);
const isSecretField = (k) => SECRET_NAMES.has(k) || SECRET_RE.test(k);
function countSecrets(node) {
  if (!node || typeof node !== "object") return 0;
  let n = 0;
  for (const [k, v] of Object.entries(node)) {
    if (isSecretField(k) && typeof v === "string" && v.length > 0) n++;
    else if (v && typeof v === "object") n += countSecrets(v);
  }
  return n;
}
// Referensi decryptConnectionData + rowToConn + route GET providers.
function refDecrypt(data, connectionId, masterSecret = MASTER_SECRET) {
  const copy = JSON.parse(JSON.stringify(data || {}));
  const envelope = copy._yurEnc && typeof copy._yurEnc === "object" ? copy._yurEnc : null;
  delete copy._yurEnc;
  if (!envelope) return { data: copy, state: countSecrets(copy) > 0 ? "plaintext" : "none" };
  try {
    if (envelope.v !== 1) throw new Error("Envelope enkripsi koneksi tidak dikenal / rusak");
    const salt = Buffer.from(envelope.salt || "", "base64");
    const iv = Buffer.from(envelope.iv || "", "base64");
    const tag = Buffer.from(envelope.tag || "", "base64");
    const enc = Buffer.from(envelope.data || "", "base64");
    if (salt.length !== 16 || iv.length !== 12 || tag.length !== 16)
      throw new Error("Envelope enkripsi koneksi rusak (panjang salt/iv/tag salah)");
    if (masterSecret === null)
      throw new Error("Gagal mendekripsi kredensial koneksi (kunci master tidak cocok / data rusak)");
    const kek = masterSecret === MASTER_SECRET ? KEK
      : scryptSync(Buffer.from(masterSecret, "utf8"), "yurrouter-conn-kek-v1", 32,
          { N: 131072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 });
    const key = hkdfSync("sha256", kek, salt, `yurrouter-conn-v1:${connectionId}`, 32);
    let plain;
    try {
      const d = createDecipheriv("aes-256-gcm", key, iv);
      d.setAuthTag(tag);
      plain = Buffer.concat([d.update(enc), d.final()]);
    } catch { throw new Error("Gagal mendekripsi kredensial koneksi (kunci master tidak cocok / data rusak)"); }
    const secrets = JSON.parse(plain.toString("utf8"));
    for (const [pathJson, value] of Object.entries(secrets)) {
      const path = JSON.parse(pathJson);
      let cur = copy, ok = true;
      for (let i = 0; i < path.length - 1; i++) {
        if (cur === null || typeof cur !== "object" || !(path[i] in cur)) { ok = false; break; }
        cur = cur[path[i]];
      }
      if (ok && cur !== null && typeof cur === "object") cur[path[path.length - 1]] = value;
    }
    return { data: copy, state: "encrypted" };
  } catch (e) {
    return { data: copy, state: "error", error: e.message };
  }
}
const AWS_FORM = ["bedrock", "bedrock-xai"];
const NON_SECRET_FIELDS = new Set(["quotaTokenDaily","quotaTokenMonthly","monthlyTokenBudget","requireApiKey","maxTokens","max_tokens","tokenBudget","tokensUsed","copilotTokenExpiresAt","expiresAt","apiKeys","providerConnections","tokenSaver"]);
const URL_FIELDS = new Set(["connectionProxyUrl","proxyUrl","outboundProxyUrl","vercelRelayUrl","baseUrl","url","azureEndpoint","kimchiEndpoint","resourceUrl"]);
function stripSecretsDeepRef(node) {
  if (Array.isArray(node)) return node.map(stripSecretsDeepRef);
  if (!node || typeof node !== "object") return node;
  const out = {};
  for (const [k, v] of Object.entries(node)) {
    if (k === "_yurEnc") continue;
    if (URL_FIELDS.has(k) && typeof v === "string") {
      out[k] = refMaskRelaySecret(v); continue;
    }
    if (isSecretField(k) && !NON_SECRET_FIELDS.has(k)) continue;
    out[k] = stripSecretsDeepRef(v);
  }
  return out;
}
function refProviders(masterSecret = MASTER_SECRET) {
  const parseJson = (str, fb) => {
    if (str == null) return fb;
    if (typeof str !== "string") return str;
    try { return JSON.parse(str); } catch { return fb; }
  };
  const nodes = db.prepare("SELECT * FROM providerNodes").all().map((row) => ({
    ...parseJson(row.data, {}), id: row.id, type: row.type, name: row.name,
    createdAt: row.createdAt, updatedAt: row.updatedAt }));
  const nodeNameMap = {};
  for (const n of nodes) if (n.id && n.name) nodeNameMap[n.id] = n.name;
  const conns = db.prepare("SELECT * FROM providerConnections").all().map((row) => {
    const { data: extra, state, error } = refDecrypt(parseJson(row.data, {}), row.id, masterSecret);
    const conn = { ...extra, id: row.id, provider: row.provider, authType: row.authType,
      name: row.name, email: row.email, priority: row.priority,
      isActive: row.isActive === 1 || row.isActive === true,
      createdAt: row.createdAt, updatedAt: row.updatedAt, encryptionState: state };
    if (state === "error") conn.encryptionError = error || "Gagal dekripsi";
    return conn;
  });
  conns.sort((a, b) => (a.priority || 999) - (b.priority || 999));
  const isCompat = (p) => typeof p === "string" &&
    (p.startsWith("openai-compatible-") || p.startsWith("anthropic-compatible-"));
  return { connections: conns.map((c) => {
    const out = stripSecretsDeepRef(c);
    const name = isCompat(c.provider)
      ? (c.name || nodeNameMap[c.provider] || c.providerSpecificData?.nodeName || c.provider)
      : c.name;
    return { ...out, name };
  }) };
}
// ===== Batch #5: seed keys + quotaUsage + fx cache segar =====
const KEY_HASHED = "sk-yur-goldenhashedkey000000000000000000000000";
const KEY_LEGACY = "sk-yur-goldenlegacyplaintext00000000000000000";
const HASHED_HEX = createHash("sha256").update(KEY_HASHED).digest("hex");
const insKey = db.prepare(`INSERT INTO apiKeys (id, key, name, machineId,
  isActive, createdAt, accessRestricted, accessAllow, rpmLimit, tpmLimit,
  keyGroup, keyTemplate, routingRules, quotaTokenDaily, quotaTokenMonthly,
  quotaUsdDailyMicro, quotaUsdMonthlyMicro, quotaIdrDaily, quotaIdrMonthly,
  keyHash, keyPrefix, mustRotate) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
insKey.run("k-hashed", `hash:${HASHED_HEX}`, "Hashed", "m1", 1,
  "2026-12-17T02:00:00.000Z", 1, '[" GPT-5 ", "gpt-5", "", 7, "claude"]',
  60, null, "grup-a", "tpl-a", '{"b":1,"2":2}', 1000, 20000, null, null,
  50000, null, HASHED_HEX, KEY_HASHED.slice(0, 12), 1);
insKey.run("k-legacy", KEY_LEGACY, null, null, 1,
  "2026-12-17T01:00:00.000Z", 0, '["x"]', null, null, "", null, "rusak",
  null, null, null, null, null, null, null, null, 0);
insKey.run("k-off", "hash:deadbeefcafe", "Off", "m2", 0,
  "2026-12-17T03:00:00.000Z", 1, "bukan-json", null, 5000, null, null, null,
  null, null, 123, null, null, 999, "deadbeefcafe", null, 0);
// periodKeys/resetAt persis keyQuota.js (Intl Asia/Jakarta hidup).
function refPeriodKeys(date = new Date()) {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta",
    year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
  return { day, month: day.slice(0, 7) };
}
function refResetAt(period, date = new Date()) {
  const wib = new Date(date.getTime() + 7 * 3600e3);
  const next = period === "day"
    ? Date.UTC(wib.getUTCFullYear(), wib.getUTCMonth(), wib.getUTCDate() + 1)
    : Date.UTC(wib.getUTCFullYear(), wib.getUTCMonth() + 1, 1);
  return new Date(next - 7 * 3600e3).toISOString();
}
const seedPk = refPeriodKeys();
const insUsage = db.prepare("INSERT INTO apiKeyQuotaUsage VALUES (?,?,?,?,?,?,?,?,?)");
insUsage.run("k-hashed", "day", seedPk.day, 42, 7, 9, 3, 1, "2026-12-17T02:00:00.000Z");
insUsage.run("k-hashed", "month", seedPk.month, 100, 20, 30, 8, 2, "2026-12-17T02:00:00.000Z");
insUsage.run("k-legacy", "day", seedPk.day, 5, 0, 0, 1, 0, "2026-12-17T01:00:00.000Z");
let fxCache = { rate: 16000.5, date: seedPk.day, fetchedAt: Date.now() - 60_000 };
const setFxCache = (entry) => {
  fxCache = entry;
  if (entry === null) db.prepare("DELETE FROM kv WHERE scope='yur' AND key='fxRateUsdIdr'").run();
  else db.prepare("INSERT OR REPLACE INTO kv VALUES ('yur','fxRateUsdIdr',?)")
    .run(JSON.stringify(entry));
};
setFxCache(fxCache);
const setFxOverride = (entry) => {
  if (entry === null) db.prepare("DELETE FROM kv WHERE scope='yur' AND key='fxRateOverride'").run();
  else db.prepare("INSERT OR REPLACE INTO kv VALUES ('yur','fxRateOverride',?)")
    .run(JSON.stringify(entry));
};
// Referensi GET /api/keys: rowToKey + getQuotaUsage ditulis ulang
// dari apiKeysRepo.js/keyQuota.js; fxRate diharapkan per skenario
// (jalur pasti getFxRate.js: override manual / cache segar).
function refKeys(fxRate) {
  const parseJson = (str, fb) => {
    if (str == null) return fb;
    if (typeof str !== "string") return str;
    try { return JSON.parse(str); } catch { return fb; }
  };
  const normalize = (list) => {
    if (!Array.isArray(list)) return [];
    const seen = new Set(), out = [];
    for (const item of list) {
      if (typeof item !== "string") continue;
      const entry = item.trim();
      if (!entry || seen.has(entry.toLowerCase())) continue;
      seen.add(entry.toLowerCase()); out.push(entry);
    }
    return out;
  };
  const access = (restrictedCol, allowCol) => {
    if (!(restrictedCol === 1 || restrictedCol === true))
      return { restricted: false, allow: [] };
    let parsed = [];
    if (typeof allowCol === "string" && allowCol) {
      try { parsed = JSON.parse(allowCol); } catch { parsed = []; }
    }
    return { restricted: true, allow: normalize(parsed) };
  };
  const QUOTA = ["quotaTokenDaily","quotaTokenMonthly","quotaUsdDailyMicro",
    "quotaUsdMonthlyMicro","quotaIdrDaily","quotaIdrMonthly"];
  const keys = db.prepare("SELECT * FROM apiKeys ORDER BY createdAt ASC").all()
    .map((row) => ({
      id: row.id, key: null, name: row.name, machineId: row.machineId,
      isActive: row.isActive === 1 || row.isActive === true,
      createdAt: row.createdAt,
      access: access(row.accessRestricted, row.accessAllow),
      rpmLimit: row.rpmLimit ?? null, tpmLimit: row.tpmLimit ?? null,
      keyGroup: row.keyGroup || null, keyTemplate: row.keyTemplate || null,
      routingRules: parseJson(row.routingRules, null),
      ...Object.fromEntries(QUOTA.map((f) => [f, row[f] ?? null])),
      keyPrefix: row.keyPrefix || (row.key && !String(row.key).startsWith("hash:")
        ? String(row.key).slice(0, 12) : null),
      mustRotate: row.mustRotate === 1,
    }));
  const pk = refPeriodKeys();
  for (const k of keys) {
    const out = {};
    for (const period of ["day", "month"]) {
      out[period] = db.prepare(
        "SELECT * FROM apiKeyQuotaUsage WHERE apiKeyId=? AND periodType=? AND periodKey=?")
        .get(k.id, period, pk[period])
        || { apiKeyId: k.id, periodType: period, periodKey: pk[period],
             tokensUsed: 0, costMicroUsdUsed: 0, costIdrMicroUsed: 0,
             requests: 0, unknownCostRequests: 0 };
    }
    out.resetDay = refResetAt("day");
    out.resetMonth = refResetAt("month");
    k.quotaUsage = out;
  }
  return { keys, fxRate };
}
const refFxCache = () => ({ rate: fxCache.rate, date: fxCache.date,
  source: "cache", fetchedAt: fxCache.fetchedAt });

const setSettings = (obj) =>
  db.prepare("INSERT OR REPLACE INTO settings VALUES (1, ?)").run(JSON.stringify(obj));

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
function token(claims, expOffset = 3600) {
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: "HS256", typ: "JWT" });
  const body = b64({ iat: now, exp: now + expOffset, ...claims });
  const sig = createHmac("sha256", SECRET).update(`${head}.${body}`).digest("base64url");
  return `${head}.${body}.${sig}`;
}
const TOKENS = {
  none: null,
  oidc: token({ authenticated: true, jti: "j1", sv: 3, oidc: true, oidcName: " Ana ", oidcEmail: "ana@example.com" }),
  saml: token({ authenticated: true, jti: "j2", sv: 3, saml: true, samlEmail: "s@example.com" }),
  plain: token({ authenticated: true, jti: "j3", sv: 3 }),
  revoked: token({ authenticated: true, jti: "jti-revoked", sv: 3 }),
  expired: token({ authenticated: true, jti: "j4", sv: 3 }, -60),
  mfa: token({ mfaPending: true, jti: "j5" }),
  wrongSv: token({ authenticated: true, jti: "j6", sv: 2 }),
  garbage: "bukan.jwt.sama-sekali",
  totp: token({ authenticated: true, jti: "j7", sv: 3, totpVerified: true }),
};

// Referensi JS (route.js + settingsRepo default + oidc/saml helper).
function refRequireLogin(s) {
  return { requireLogin: s.requireLogin !== false, tunnelDashboardAccess: s.tunnelDashboardAccess !== false };
}
function refAuthStatus(s, claims) {
  const oidcName = String(claims?.oidcName || "").trim();
  const oidcEmail = String(claims?.oidcEmail || "").trim();
  const samlName = String(claims?.samlName || "").trim();
  const samlEmail = String(claims?.samlEmail || "").trim();
  return {
    requireLogin: s.requireLogin !== false,
    authMode: s.authMode || "password",
    ssoType: s.ssoType || "oidc",
    oidcConfigured: !!((s.oidcIssuerUrl || "").replace(/\/+$/, "") && (s.oidcClientId || "").trim() && (s.oidcClientSecret || "").trim()),
    oidcLoginLabel: (s.oidcLoginLabel || "Sign in with OIDC").trim() || "Sign in with OIDC",
    samlConfigured: Boolean(s.samlEntryPoint && s.samlCert),
    samlLoginLabel: (s.samlLoginLabel || "Sign in with SAML SSO").trim() || "Sign in with SAML SSO",
    hasPassword: !!s.password,
    displayName: samlName || samlEmail || oidcName || oidcEmail ||
      (claims?.saml ? "SAML user" : claims?.oidc ? "OIDC user" : "Password user"),
    loginMethod: claims?.saml ? "SAML" : claims?.oidc ? "OIDC" : "Password",
    authenticated: !!claims,
    oidcName: oidcName || null, oidcEmail: oidcEmail || null, oidcLogin: !!claims?.oidc,
    samlName: samlName || null, samlEmail: samlEmail || null, samlLogin: !!claims?.saml,
  };
}
const VALID_CLAIMS = {
  oidc: { oidc: true, oidcName: " Ana ", oidcEmail: "ana@example.com" },
  saml: { saml: true, samlEmail: "s@example.com" },
  plain: {},
  totp: {},
};

let fallbackHits = 0;
// Kanal invalidasi Rust->Node: mock mencatat notify terpisah
// dari hit fallback (notify bukan fallback).
const INVALIDATE_TOKEN = "g".repeat(64);
const invalidations = [];
const settingsInvalidations = [];
const nodeInvalidations = [];
const keyInvalidations = [];
const connectionInvalidations = [];
const pricingInvalidations = [];
const modelsInvalidations = [];
let invalidateFail = false;
// Kanal state Rust<-Node (batch #23): mock melayani
// snapshot pending/errorProvider statis yang bisa
// diganti per kasus; hit + token dicatat terpisah dari
// fallback/notify.
const STATE_TOKEN = "state-token-golden-0123456789abcdef0123";
const usageStateHits = [];
let usageStatePayload = { v: 1,
  pending: { byModel: {}, byAccount: {} }, errorProvider: "" };
let usageStateFail = false;
// Kanal state tunnel (batch #26): snapshot probe
// tri-state statis yang bisa diganti per kasus; raw/
// redirect untuk bentuk aneh di wire.
const tunnelStateHits = [];
let tunnelStatePayload = { v: 1, tunnelRunning: null,
  tailscaleLoggedIn: null, tailscaleRunning: null,
  download: { downloading: false, progress: 0 } };
let tunnelStateFail = false;
let tunnelStateRaw = null;
let tunnelStateRedirect = false;
const mock = http.createServer((req, res) => {
  // Buffer.concat dulu baru decode: chunk TCP bisa
  // memecah sekuens UTF-8 multibyte; `body += c` per
  // chunk mengkorupnya jadi U+FFFD (flaky CI #54
  // models-list 1,1 MB berisi —/🆓).
  const parts = [];
  req.on("data", (c) => parts.push(c));
  req.on("end", () => {
    const body = Buffer.concat(parts).toString("utf8");
    if (req.url === "/api/yur/internal/settings-invalidate") {
      settingsInvalidations.push({
        token: req.headers["x-yur-internal-token"] || null,
        cookie: req.headers.cookie || null,
        payload: body ? JSON.parse(body) : null,
      });
      res.writeHead(invalidateFail ? 500 : 200, { "content-type": "application/json" });
      res.end(JSON.stringify(invalidateFail ? { error: "mock gagal" } : { ok: true }));
      return;
    }
    if (req.url === "/api/yur/internal/provider-node-invalidate") {
      nodeInvalidations.push({
        token: req.headers["x-yur-internal-token"] || null,
        cookie: req.headers.cookie || null,
        payload: body ? JSON.parse(body) : null,
      });
      res.writeHead(invalidateFail ? 500 : 200, { "content-type": "application/json" });
      res.end(JSON.stringify(invalidateFail ? { error: "mock gagal" } : { ok: true }));
      return;
    }
    if (req.url === "/api/yur/internal/api-key-invalidate") {
      keyInvalidations.push({
        token: req.headers["x-yur-internal-token"] || null,
        cookie: req.headers.cookie || null,
        payload: body ? JSON.parse(body) : null,
      });
      res.writeHead(invalidateFail ? 500 : 200, { "content-type": "application/json" });
      res.end(JSON.stringify(invalidateFail ? { error: "mock gagal" } : { ok: true }));
      return;
    }
    if (req.url === "/api/yur/internal/connection-invalidate") {
      connectionInvalidations.push({
        token: req.headers["x-yur-internal-token"] || null,
        cookie: req.headers.cookie || null,
        payload: body ? JSON.parse(body) : null,
      });
      res.writeHead(invalidateFail ? 500 : 200, { "content-type": "application/json" });
      res.end(JSON.stringify(invalidateFail ? { error: "mock gagal" } : { ok: true }));
      return;
    }
    if (req.url === "/api/yur/internal/pricing-invalidate") {
      pricingInvalidations.push({
        token: req.headers["x-yur-internal-token"] || null,
        cookie: req.headers.cookie || null,
        payload: body ? JSON.parse(body) : null,
      });
      res.writeHead(invalidateFail ? 500 : 200, { "content-type": "application/json" });
      res.end(JSON.stringify(invalidateFail ? { error: "mock gagal" } : { ok: true }));
      return;
    }
    if (req.url === "/api/yur/internal/models-invalidate") {
      modelsInvalidations.push({
        token: req.headers["x-yur-internal-token"] || null,
        cookie: req.headers.cookie || null,
        payload: body ? JSON.parse(body) : null,
      });
      res.writeHead(invalidateFail ? 500 : 200, { "content-type": "application/json" });
      res.end(JSON.stringify(invalidateFail ? { error: "mock gagal" } : { ok: true }));
      return;
    }
    if (req.url === "/api/yur/internal/combo-invalidate") {
      invalidations.push({
        token: req.headers["x-yur-internal-token"] || null,
        cookie: req.headers.cookie || null,
        payload: body ? JSON.parse(body) : null,
      });
      res.writeHead(invalidateFail ? 500 : 200, { "content-type": "application/json" });
      res.end(JSON.stringify(invalidateFail ? { error: "mock gagal" } : { ok: true }));
      return;
    }
    if (req.url === "/api/yur/internal/usage-state") {
      usageStateHits.push({
        token: req.headers["x-yur-internal-token"] || null,
        cookie: req.headers.cookie || null,
      });
      const ok = !usageStateFail &&
        req.headers["x-yur-internal-token"] === STATE_TOKEN;
      res.writeHead(ok ? 200 : 403, { "content-type": "application/json" });
      res.end(JSON.stringify(ok ? usageStatePayload : { error: "Forbidden" }));
      return;
    }
    if (req.url === "/api/yur/internal/tunnel-state") {
      tunnelStateHits.push({
        token: req.headers["x-yur-internal-token"] || null,
        cookie: req.headers.cookie || null,
      });
      const ok = !tunnelStateFail &&
        req.headers["x-yur-internal-token"] === STATE_TOKEN;
      if (ok && tunnelStateRedirect) {
        res.writeHead(302, { location: "/api/tunnel/status" });
        res.end();
        return;
      }
      res.writeHead(ok ? 200 : 403, { "content-type": "application/json" });
      res.end(ok
        ? (tunnelStateRaw ?? JSON.stringify(tunnelStatePayload))
        : JSON.stringify({ error: "Forbidden" }));
      return;
    }
    fallbackHits++;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ fallback: true, url: req.url,
      cliToken: !!req.headers["x-9r-cli-token"],
      internalToken: !!req.headers["x-yur-internal-token"],
      public: req.headers["x-yur-public"] || null }));
  });
});
await new Promise((r) => mock.listen(0, "127.0.0.1", r));
const mockPort = mock.address().port;

async function startSidecar(env, opts = {}) {
  const port = 21000 + Math.floor(Math.random() * 2000);
  const clean = { ...process.env };
  for (const k of Object.keys(clean)) {
    if (k.startsWith("YUR_FEATURE_") || k.startsWith("NEXT_PUBLIC_YUR_FEATURE_") ||
        ["YUR_PUBLIC_MODE", "ENABLE_REQUEST_LOGS", "ENABLE_TRANSLATOR", "HEADROOM_URL",
         "YUR_API_RUST", "YUR_API_RUST_WRITE", "DATA_DIR", "JWT_SECRET", "YUR_DB_PATH", "YUR_VERSION", "YUR_MASTER_SECRET", "YUR_INTERNAL_INVALIDATE_TOKEN", "YUR_INTERNAL_STATE_TOKEN", "MACHINE_ID_SALT", "TZ",
         // Hermetik: proxy egress mesin dev/CI tidak boleh
         // membelokkan fallback sidecar ke mock upstream lokal
         // (providers anon/catalog jadi 200/502 palsu).
         "HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy",
         "ALL_PROXY", "all_proxy", "NODE_USE_ENV_PROXY"].includes(k)) {
      delete clean[k];
    }
  }
  const binPath = path.isAbsolute(bin) || bin.includes(path.sep)
    ? path.resolve(bin) : bin;
  const child = spawn(binPath, [], {
    env: { ...clean, YUR_SIDECAR: "1", YUR_SIDECAR_PORT: String(port),
      YUR_NODE_UPSTREAM: `http://127.0.0.1:${mockPort}`, ...env },
    ...(opts.cwd ? { cwd: opts.cwd } : {}),
    stdio: ["ignore", "inherit", "inherit"],
  });
  for (let i = 0; i < 300; i++) {
    try { const r = await fetch(`http://127.0.0.1:${port}/health`); if (r.ok) return { child, port }; }
    catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("sidecar tidak naik");
}

let pass = 0, fail = 0;
function check(name, got, want) {
  const g = String(JSON.stringify(got));
  const w = String(JSON.stringify(want));
  if (g === w) { pass++; return; }
  fail++;
  // Diff pertama di baris FAIL: annotation CI hanya
  // mengangkat baris itu, log penuh admin-only —
  // payload raksasa (models-list) tetap terdiagnosis.
  let i = 0;
  while (i < g.length && i < w.length && g[i] === w[i]) i++;
  const snip = (s) => JSON.stringify(s.slice(Math.max(0, i - 40), i + 40));
  console.log(`FAIL ${name} diff@${i} got=${snip(g)} want=${snip(w)}\n got  ${g}\n want ${w}`);
}

const SETTINGS_VARIANTS = [
  {},
  { requireLogin: false, tunnelDashboardAccess: false, password: "$2a$hash" },
  { authMode: "oidc", oidcIssuerUrl: "https://idp.example/", oidcClientId: "cid",
    oidcClientSecret: "sec", oidcLoginLabel: "Masuk SSO", samlEntryPoint: "https://saml",
    samlCert: "CERT", samlLoginLabel: "  " },
];

// Referensi batch #2 dari source JS hidup: DEFAULT_SETTINGS +
// FEATURE_FLAGS diekstrak dari file repo, bukan disalin tangan.
const repoRoot = path.resolve(here, "../../..");
const settingsSrc = fs.readFileSync(
  path.join(repoRoot, "src/lib/db/repos/settingsRepo.js"), "utf8");
const defaultsLiteral = settingsSrc.match(/const DEFAULT_SETTINGS = (\{[\s\S]*?\n\});/)[1];
const DEFAULT_SETTINGS = new Function(
  "DEFAULT_MITM_ROUTER_BASE", "DEFAULT_HEADROOM_URL",
  `return (${defaultsLiteral});`)(
  "http://localhost:20129", "http://localhost:9999");
const flagsSrc = fs.readFileSync(
  path.join(repoRoot, "src/lib/yur/featureFlags.js"), "utf8");
const FEATURE_FLAGS = [...flagsSrc.match(/FEATURE_FLAGS = Object\.freeze\(\[([\s\S]*?)\]\)/)[1]
  .matchAll(/"([a-zA-Z0-9]+)"/g)].map((m) => m[1]);
const FLAG_ENV = { persona: false, mitm: true }; // env sidecar di bawah
function refSettings(raw) {
  const merged = { ...DEFAULT_SETTINGS, ...raw };
  if (merged.capacityAdapter && typeof merged.capacityAdapter === "object") {
    for (const k of Object.keys(merged.capacityAdapter)) {
      const e = merged.capacityAdapter[k];
      if (Array.isArray(e?.models)) {
        e.models = e.models.map((m) => m === "oc/mimo-v2.5-free" ? "oc/mimo-v2.6-flash-free" : m);
      }
    }
  }
  const { password, oidcClientSecret, webhookSecret, mitmSudoEncrypted,
    jwtSecret, apiKeySecret, initialPassword, masterKey,
    alertTargets, ...safe } = merged;
  safe.alertTargets = Array.isArray(alertTargets)
    ? alertTargets.map((t) => { const { botToken, secret, ...rest } = t || {};
        return { ...rest, botTokenConfigured: !!botToken, secretConfigured: !!secret }; })
    : [];
  safe.oidcConfigured = !!(safe.oidcIssuerUrl && safe.oidcClientId && oidcClientSecret);
  safe.webhookSecretConfigured = !!webhookSecret;
  const norm = {};
  if (safe.featureFlags && typeof safe.featureFlags === "object" && !Array.isArray(safe.featureFlags)) {
    for (const n of FEATURE_FLAGS) if (typeof safe.featureFlags[n] === "boolean") norm[n] = safe.featureFlags[n];
  }
  safe.featureFlags = norm;
  safe.featureFlagEnv = Object.fromEntries(
    FEATURE_FLAGS.filter((n) => FLAG_ENV[n] !== undefined).map((n) => [n, FLAG_ENV[n]]));
  safe.featureFlagsEffective = Object.fromEntries(FEATURE_FLAGS.map((n) =>
    [n, FLAG_ENV[n] !== undefined ? FLAG_ENV[n] : (norm[n] ?? false)]));
  return { ...safe, enableRequestLogs: false, enableTranslator: true, hasPassword: !!password };
}
// Respons PATCH route.js: decorateFeatureFlags(safeSettings)
// tanpa tiga kunci khusus GET.
function refPatchSettings(raw) {
  const { enableRequestLogs, enableTranslator, hasPassword, ...rest } =
    refSettings(structuredClone(raw));
  return rest;
}
// Request mentah (fetch melarang Host/Origin bebas).
function rawReq(port, p, headers = {}, method = "GET") {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: "127.0.0.1", port, path: p, method, headers }, (res) => {
      // Buffer.concat dulu baru decode (lihat mock):
      // batas chunk di tengah —/🆓 mengkorup body
      // per-chunk jadi U+FFFD, JSON tetap parse tapi
      // beda referensi — flaky tergantung chunking.
      const parts = [];
      res.on("data", (c) => parts.push(c));
      res.on("end", () => {
        const body = Buffer.concat(parts).toString("utf8");
        resolve({ status: res.statusCode, headers: res.headers,
          body, json: body ? JSON.parse(body) : null });
      });
    });
    r.on("error", reject);
    r.end();
  });
}

const { child, port } = await startSidecar({
  YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
  HEADROOM_URL: "http://localhost:9999", ENABLE_TRANSLATOR: "true",
  YUR_FEATURE_PERSONA: "0", NEXT_PUBLIC_YUR_FEATURE_MITM: "1",
});
const base = `http://127.0.0.1:${port}`;
try {
  check("health", await (await fetch(`${base}/api/health`)).json(), { ok: true });
  const opt = await fetch(`${base}/api/health`, { method: "OPTIONS" });
  check("health OPTIONS status", opt.status, 204);
  check("health OPTIONS cors", opt.headers.get("access-control-allow-origin"), "*");
  check("version", await (await fetch(`${base}/api/version`)).json(),
    { currentVersion: "1.13.4", latestVersion: null, hasUpdate: false });
  for (const [i, s] of SETTINGS_VARIANTS.entries()) {
    setSettings(s);
    check(`require-login[${i}]`, await (await fetch(`${base}/api/settings/require-login`)).json(), refRequireLogin(s));
    for (const [name, tok] of Object.entries(TOKENS)) {
      const r = await fetch(`${base}/api/auth/status`,
        tok ? { headers: { cookie: `auth_token=${tok}` } } : {});
      check(`auth/status[${i}/${name}]`, await r.json(), refAuthStatus(s, VALID_CLAIMS[name] || null));
    }
  }
  check("flag-on tanpa fallback", fallbackHits, 0);
  // Method mutasi -> fallback Node.
  const post = await (await fetch(`${base}/api/auth/status`, { method: "POST" })).json();
  check("POST fallback", post.fallback, true);

  // ===== Batch #2: guard + settings/combos/nodes/pools =====
  const auth = { cookie: `auth_token=${TOKENS.plain}` };
  const RICH = {
    password: "$2a$hash", oidcIssuerUrl: "https://idp.example",
    oidcClientId: "cid", oidcClientSecret: "rahasia-oidc",
    webhookSecret: "rahasia-webhook", customKey: 42,
    mitmSudoEncrypted: "rahasia-mitm", jwtSecret: "rahasia-jwt",
    masterKey: "rahasia-master",
    alertTargets: [
      { type: "telegram", chatId: "9", botToken: "tok-bot" },
      { type: "generic", url: "https://hook.example" }, null],
    featureFlags: { persona: true, mitm: false, bogus: true, tray: "yes" },
    capacityAdapter: { vision: { enabled: true, roundRobin: false, models: ["oc/mimo-v2.5-free", "x/y"] } },
  };
  setSettings(RICH);
  const hits0 = fallbackHits;
  // Tanpa auth / token sampah / revoked -> 401 guard, bukan fallback.
  for (const [name, headers] of [["anon", {}],
      ["garbage", { cookie: `auth_token=${TOKENS.garbage}` }],
      ["revoked", { cookie: `auth_token=${TOKENS.revoked}` }],
      ["mfa-pending", { cookie: `auth_token=${TOKENS.mfa}` }],
      ["cli-salah", { "x-9r-cli-token": "0000000000000000" }]]) {
    const r = await rawReq(port, "/api/settings", headers);
    check(`guard 401 ${name}`, [r.status, r.json, r.headers.vary],
      [401, { error: "Unauthorized" }, "Origin"]);
  }
  const st = await rawReq(port, "/api/settings", auth);
  check("settings status+header", [st.status, st.headers["cache-control"], st.headers.vary],
    [200, "no-store", "Origin"]);
  check("settings kontrak penuh", st.json, refSettings(structuredClone(RICH)));
  check("settings secret tidak keluar",
    JSON.stringify(st.json).includes("rahasia"), false);
  const cli = await rawReq(port, "/api/combos", { "x-9r-cli-token": CLI_TOKEN });
  check("cli token lolos", cli.status, 200);
  check("combos kontrak", cli.json, { combos: [
    { id: "c1", name: "pertama", kind: "fallback", models: ["m1"],
      createdAt: "2026-12-17T01:00:00.000Z", updatedAt: "2026-12-17T01:00:00.000Z" },
    { id: "c2", name: "kedua", kind: null, models: ["m2", "m3"],
      createdAt: "2026-12-17T02:00:00.000Z", updatedAt: "2026-12-17T02:00:00.000Z" },
    { id: "c3", name: "rusak", kind: null, models: [],
      createdAt: "2026-12-17T03:00:00.000Z", updatedAt: "2026-12-17T03:00:00.000Z" },
  ]});
  const nodes = await rawReq(port, "/api/provider-nodes", auth);
  check("nodes kontrak", nodes.json, { nodes: [
    { id: "n1", prefix: "p1", baseUrl: "https://api.example/v1",
      type: "openai-compatible", name: "Node Satu",
      createdAt: "2026-12-17T01:00:00.000Z", updatedAt: "2026-12-17T01:00:00.000Z" },
    { 0: "x", id: "n2", type: "anthropic-compatible", name: "Node Dua",
      createdAt: "2026-12-17T01:00:00.000Z", updatedAt: "2026-12-17T01:00:00.000Z" },
  ]});
  const pools = await rawReq(port, "/api/proxy-pools", auth);
  check("pools urut+mask", pools.json.proxyPools.map((p) => [p.id, p.proxyUrl, p.isActive]),
    [["p3", "http://proxy.example:8080", true],
     ["p2", "", false],
     ["p1", "http://relay.example/?relay_secret=***&y=1", true]]);
  const poolsActive = await rawReq(port, "/api/proxy-pools?isActive=true&includeUsage=true", auth);
  check("pools filter+usage", poolsActive.json.proxyPools.map((p) => [p.id, p.boundConnectionCount]),
    [["p3", 1], ["p1", 2]]);
  const poolsBogus = await rawReq(port, "/api/proxy-pools?isActive=ya", auth);
  check("pools isActive tak dikenal = tanpa filter", poolsBogus.json.proxyPools.length, 3);
  check("batch2 tanpa fallback", fallbackHits, hits0);

  // TOTP nyala: token tanpa klaim ditolak, totpVerified lolos.
  db.prepare("INSERT OR REPLACE INTO kv VALUES ('dashboardMfa','state',?)")
    .run(JSON.stringify({ enabled: true }));
  check("mfa nyala token biasa 401",
    (await rawReq(port, "/api/combos", auth)).status, 401);
  check("mfa nyala totpVerified 200",
    (await rawReq(port, "/api/combos", { cookie: `auth_token=${TOKENS.totp}` })).status, 200);
  db.prepare("DELETE FROM kv WHERE scope='dashboardMfa'").run();

  // requireLogin=false: hanya lokal murni yang lolos tanpa sesi.
  setSettings({ requireLogin: false });
  check("requireLogin=false lokal 200",
    (await rawReq(port, "/api/combos", { host: `127.0.0.1:${port}` })).status, 200);
  check("requireLogin=false Origin lokal 200",
    (await rawReq(port, "/api/combos", { origin: `http://localhost:${port}` })).status, 200);
  check("requireLogin=false Origin asing 401",
    (await rawReq(port, "/api/combos", { origin: "https://evil.example" })).status, 401);
  check("requireLogin=false XFF 401",
    (await rawReq(port, "/api/combos", { "x-forwarded-for": "203.0.113.9" })).status, 401);
  check("requireLogin=false Host publik 401",
    (await rawReq(port, "/api/combos", { host: "tunnel.example" })).status, 401);
  check("requireLogin=false x-yur-public tanpa mode publik 401",
    (await rawReq(port, "/api/combos", { "x-yur-public": "1" })).status, 401);
  check("requireLogin=false keys lokal 200",
    (await rawReq(port, "/api/keys", { host: `127.0.0.1:${port}` })).status, 200);
  check("requireLogin=false keys Origin asing 401",
    (await rawReq(port, "/api/keys", { origin: "https://evil.example" })).status, 401);
  setSettings(RICH);

  // ===== Batch #3: providers + dekripsi connCrypto =====
  // Himpunan credentialForm aws diverifikasi dari registry hidup.
  const regDir = path.join(repoRoot, "open-sse/providers/registry");
  const awsIds = fs.readdirSync(regDir).filter((f) => f.endsWith(".js"))
    .filter((f) => fs.readFileSync(path.join(regDir, f), "utf8").includes('credentialForm: "aws"'))
    .map((f) => fs.readFileSync(path.join(regDir, f), "utf8").match(/id: "([^"]+)"/)[1])
    .sort();
  check("registry credentialForm aws", awsIds, ["bedrock", "bedrock-xai"]);
  const T = "2026-12-17T01:00:00.000Z";
  const insConn = db.prepare(`INSERT INTO providerConnections
    (id, provider, authType, name, email, priority, isActive, data, createdAt, updatedAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const encData = { displayName: "Enc", accounts: [{}],
    providerSpecificData: { proxyPoolId: "p1", nested: {} },
    _yurEnc: encryptEnvelope({
      '["apiKey"]': "sk-enc-secret",
      '["providerSpecificData","sessionToken"]': "sess-enc",
      '["providerSpecificData","nested","refreshToken"]': "nested-refresh",
      '["accounts","0","token"]': "tok-arr",
    }, "enc1") };
  insConn.run("enc1", "openai", "apikey", "Enc Conn", null, 2, 1, JSON.stringify(encData), T, T);
  insConn.run("plain1", "openai", "apikey", "Plain", null, 1, 1,
    JSON.stringify({ apiKey: "sk-plain-secret", providerSpecificData: {
      sessionToken: "sess-plain",
      connectionProxyUrl: "https://user:pass@relay.example/?relay_secret=plain-relay&Relay_Secret=plain-relay2",
    } }), T, T);
  db.prepare("INSERT INTO providerNodes VALUES (?,?,?,?,?,?)").run(
    "openai-compatible-n1", "openai-compatible", "Node Kompat", "{}", T, T);
  insConn.run("compat1", "openai-compatible-n1", "apikey", null, null, 3, 1, "{}", T, T);
  insConn.run("compat2", "anthropic-compatible-x", "apikey", "", null, 4, 0,
    JSON.stringify({ providerSpecificData: { nodeName: "Dari PSD" } }), T, T);
  insConn.run("compat3", "openai-compatible-y", "apikey", null, null, 5, 1, "{}", T, T);
  insConn.run("bedrock1", "bedrock", "apikey", "Bedrock", null, 6, 1,
    JSON.stringify({ providerSpecificData: { profile: "default", sessionToken: "aws-sess", opendesignControlKey: "odk" } }), T, T);
  insConn.run("od1", "openai", "apikey", "OD", null, 7, 1,
    JSON.stringify({ providerSpecificData: { opendesignControlKey: "odk2", sessionToken: "sess-od", keep: 1 } }), T, T);
  const tampered = encryptEnvelope({ '["apiKey"]': "sk-err" }, "err1");
  const tagBytes = Buffer.from(tampered.tag, "base64"); tagBytes[0] ^= 1;
  tampered.tag = tagBytes.toString("base64");
  insConn.run("err1", "openai", "apikey", "Err", null, 8, 1,
    JSON.stringify({ displayName: "Err", _yurEnc: tampered }), T, T);
  insConn.run("v2conn", "openai", "apikey", "V2", null, 9, 1,
    JSON.stringify({ displayName: "V2", _yurEnc: { v: 2 } }), T, T);
  insConn.run("rusak1", "openai", "apikey", "Rusak", null, 10, 1, "bukan-json", T, T);
  insConn.run("arr1", "openai", "apikey", "Arr", null, 11, 1,
    JSON.stringify(["x", { apiKey: "sk-arr" }]), T, T);
  insConn.run("intkey", "openai", "apikey", "Int", null, 12, 1,
    '{"b":1,"2":2,"apiKey":"sk-int"}', T, T);
  const hitsP = fallbackHits;
  const prov = await rawReq(port, "/api/providers", auth);
  check("providers status+vary", [prov.status, prov.headers.vary], [200, "Origin"]);
  check("providers kontrak penuh (urutan kunci termasuk)", prov.json, refProviders());
  check("providers apiKey terenkripsi tidak keluar",
    JSON.stringify(prov.json).includes("sk-enc-secret"), false);
  check("providers apiKey plaintext tidak keluar",
    JSON.stringify(prov.json).includes("sk-plain-secret"), false);
  check("providers relay_secret+userinfo connectionProxyUrl tidak keluar",
    [JSON.stringify(prov.json).includes("plain-relay"),
     JSON.stringify(prov.json).includes("user:pass")], [false, false]);
  check("providers envelope tidak keluar",
    JSON.stringify(prov.json).includes("_yurEnc"), false);
  check("providers anon 401", (await rawReq(port, "/api/providers", {})).status, 401);
  check("providers catalog=0 rust",
    (await rawReq(port, "/api/providers?catalog=0", auth)).status, 200);
  // ===== Batch #4: katalog registry ?catalog=1 =====
  // Referensi JS hidup: REGISTRY asli + getProviderMetadata asli
  // (alias @/ ditulis ulang ke path file), persis getProviderCatalog.
  // Gagal di sini = registry berubah tanpa codegen ulang:
  // node rust/yur-sidecar/scripts/gen-provider-catalog.mjs
  const { default: REGISTRY } = await import(
    new URL("../../../open-sse/providers/registry/index.js", import.meta.url));
  const metaSrc = fs.readFileSync(
    path.join(repoRoot, "src/lib/yur/providerMetadata.js"), "utf8")
    .replace("@/shared/constants/providerMeta.js",
      new URL("../../../src/shared/constants/providerMeta.js", import.meta.url).href);
  const { getProviderMetadata } = await import(
    "data:text/javascript," + encodeURIComponent(metaSrc));
  const refCatalog = REGISTRY.map((r) => getProviderMetadata(r));
  const cat = await rawReq(port, "/api/providers?catalog=1", auth);
  check("providers catalog=1 status+vary", [cat.status, cat.headers.vary], [200, "Origin"]);
  check("providers catalog=1 kontrak penuh JS hidup (urutan kunci termasuk)",
    cat.json, { ...refProviders(), catalog: refCatalog });
  check("providers catalog jumlah+id unik",
    [cat.json.catalog?.length, new Set((cat.json.catalog ?? []).map((e) => e.id)).size],
    [refCatalog.length, refCatalog.length]);
  // alias undefined di JS hilang di JSON (gitlab/mmf).
  check("providers catalog alias hilang gitlab/mmf",
    (cat.json.catalog ?? []).filter((e) => !("alias" in e)).map((e) => e.id),
    refCatalog.filter((e) => e.alias === undefined).map((e) => e.id));
  check("providers catalog=1 anon 401 bukan fallback",
    (await rawReq(port, "/api/providers?catalog=1", {})).status, 401);
  for (const q of ["catalog=true", "catalog=", "catalog", "Catalog=1", "catalog=1;x=2"]) {
    const r = await rawReq(port, `/api/providers?${q}`, auth);
    check(`providers ${q} tanpa katalog`,
      [r.status, "catalog" in r.json], [200, false]);
  }
  check("providers catalog=%31 menyala",
    (await rawReq(port, "/api/providers?catalog=%31", auth)).json.catalog?.length,
    refCatalog.length);
  check("providers catalog duplikat nilai pertama mati",
    "catalog" in (await rawReq(port, "/api/providers?catalog=0&catalog=1", auth)).json,
    false);
  check("providers catalog duplikat nilai pertama menyala",
    (await rawReq(port, "/api/providers?catalog=1&catalog=0", auth)).json.catalog.length,
    refCatalog.length);
  check("providers catalog=1 POST fallback",
    (await rawReq(port, "/api/providers?catalog=1", auth, "POST")).json.fallback, true);
  check("providers POST fallback",
    (await rawReq(port, "/api/providers", auth, "POST")).json.fallback, true);
  check("providers kapital fallback",
    (await rawReq(port, "/API/PROVIDERS", auth)).json.fallback, true);
  // includeUsage sekarang menghitung koneksi terenkripsi (enc1->p1).
  const usage = await rawReq(port, "/api/proxy-pools?isActive=true&includeUsage=true", auth);
  check("pools includeUsage envelope terdekripsi",
    usage.json.proxyPools.map((x) => [x.id, x.boundConnectionCount]),
    [["p3", 1], ["p1", 3]]);
  // Adversarial: nesting JSON dalam (serde limit vs JS) dan
  // indeks array raksasa di envelope -> fallback Node, bukan OOM/{}.
  insConn.run("deep1", "openai", "apikey", "Deep", null, 20, 1,
    '{"a":'.repeat(150) + "1" + "}".repeat(150), T, T);
  check("providers nesting dalam fallback",
    (await rawReq(port, "/api/providers", auth)).json.fallback, true);
  check("providers nesting dalam catalog=1 fallback",
    (await rawReq(port, "/api/providers?catalog=1", auth)).json.fallback, true);
  db.prepare("DELETE FROM providerConnections WHERE id='deep1'").run();
  insConn.run("huge1", "openai", "apikey", "Huge", null, 21, 1,
    JSON.stringify({ accounts: [], _yurEnc: encryptEnvelope(
      { '["accounts","999999999"]': "x" }, "huge1") }), T, T);
  check("providers indeks envelope raksasa fallback",
    (await rawReq(port, "/api/providers", auth)).json.fallback, true);
  db.prepare("DELETE FROM providerConnections WHERE id='huge1'").run();
  check("batch3+4 fallback hanya POST/kapital/catalog-POST/deep/deep-catalog/huge",
    fallbackHits, hitsP + 6);

  // ===== Batch #5: keys read-only quotaUsage + fxRate =====
  const hitsK = fallbackHits;
  const keysRes = await rawReq(port, "/api/keys", auth);
  check("keys status+vary", [keysRes.status, keysRes.headers.vary], [200, "Origin"]);
  check("keys kontrak penuh cache segar (urutan kunci termasuk)",
    keysRes.json, refKeys(refFxCache()));
  check("keys urutan createdAt", keysRes.json.keys.map((k) => k.id),
    ["k-legacy", "k-hashed", "k-off"]);
  const keysBody = JSON.stringify(keysRes.json);
  check("keys hash secret tidak keluar",
    keysBody.includes(HASHED_HEX) || keysBody.includes("hash:") ||
    keysBody.includes("keyHash"), false);
  check("keys plaintext utuh tidak keluar", keysBody.includes(KEY_LEGACY), false);
  check("keys anon 401 bukan fallback",
    (await rawReq(port, "/api/keys", {})).status, 401);
  check("keys cli token lolos",
    (await rawReq(port, "/api/keys", { "x-9r-cli-token": CLI_TOKEN })).status, 200);
  check("keys query diabaikan",
    (await rawReq(port, "/api/keys?foo=1", auth)).json, refKeys(refFxCache()));
  // Override manual menang atas cache; tanpa setAt date hilang.
  setFxOverride({ rate: 15500, setAt: "2026-12-18T01:02:03.000Z" });
  check("keys fx override manual",
    (await rawReq(port, "/api/keys", auth)).json,
    refKeys({ rate: 15500, date: "2026-12-18", source: "manual",
      fetchedAt: Date.parse("2026-12-18T01:02:03.000Z") }));
  setFxOverride({ rate: 15500 });
  check("keys fx override tanpa setAt",
    (await rawReq(port, "/api/keys", auth)).json,
    refKeys({ rate: 15500, source: "manual", fetchedAt: 0 }));
  setFxOverride({ rate: 0, setAt: "2026-12-18T01:02:03.000Z" });
  check("keys fx override invalid jatuh cache",
    (await rawReq(port, "/api/keys", auth)).json, refKeys(refFxCache()));
  setFxOverride(null);
  check("batch5 jalur pasti tanpa fallback", fallbackHits, hitsK);
  // fx tidak pasti -> fallback Node (fetch/stale/unknown milik Node).
  setFxCache({ rate: 16000.5, date: seedPk.day,
    fetchedAt: Date.now() - 7 * 60 * 60 * 1000 });
  check("keys fx cache basi fallback",
    (await rawReq(port, "/api/keys", auth)).json.fallback, true);
  setFxCache(null);
  check("keys fx tanpa cache fallback",
    (await rawReq(port, "/api/keys", auth)).json.fallback, true);
  setFxOverride({ rate: "15500", setAt: "2026-12-18T01:02:03.000Z" });
  setFxCache({ rate: 16000.5, date: seedPk.day, fetchedAt: Date.now() - 60_000 });
  check("keys fx override bentuk aneh fallback",
    (await rawReq(port, "/api/keys", auth)).json.fallback, true);
  setFxOverride(null);
  check("keys fx cache segar lagi rust",
    (await rawReq(port, "/api/keys", auth)).json, refKeys(refFxCache()));
  // Bentuk data tak tercerminkan -> fallback.
  db.prepare(`INSERT INTO apiKeys (id, key, name, createdAt)
    VALUES ('k-blob', 'hash:blob', X'00ff', '2026-12-17T04:00:00.000Z')`).run();
  check("keys BLOB fallback",
    (await rawReq(port, "/api/keys", auth)).json.fallback, true);
  db.prepare("DELETE FROM apiKeys WHERE id='k-blob'").run();
  db.exec("ALTER TABLE apiKeyQuotaUsage ADD COLUMN extra TEXT");
  check("keys kolom usage ekstra fallback",
    (await rawReq(port, "/api/keys", auth)).json.fallback, true);
  db.exec("ALTER TABLE apiKeyQuotaUsage DROP COLUMN extra");
  db.exec("ALTER TABLE apiKeyQuotaUsage RENAME TO apiKeyQuotaUsageBak");
  check("keys tabel usage hilang fallback",
    (await rawReq(port, "/api/keys", auth)).json.fallback, true);
  db.exec("ALTER TABLE apiKeyQuotaUsageBak RENAME TO apiKeyQuotaUsage");
  check("keys pulih sesudah bentuk normal",
    (await rawReq(port, "/api/keys", auth)).json, refKeys(refFxCache()));
  check("keys POST fallback",
    (await rawReq(port, "/api/keys", auth, "POST")).json.fallback, true);
  check("keys kapital fallback",
    (await rawReq(port, "/API/KEYS", auth)).json.fallback, true);
  check("keys trailing slash fallback",
    (await rawReq(port, "/api/keys/", auth)).json.fallback, true);
  check("keys path ter-encode fallback",
    (await rawReq(port, "/api/%6beys", auth)).json.fallback, true);
  check("keys HEAD fallback",
    (await rawReq(port, "/api/keys", auth, "HEAD")).status, 200);
  check("batch5 fallback hanya fx-tidak-pasti/bentuk/mutasi/varian",
    fallbackHits, hitsK + 11);

  // Mutasi + varian path -> fallback Node (guard/handler JS).
  check("POST settings fallback",
    (await rawReq(port, "/api/settings", auth, "POST")).json.fallback, true);
  check("path kapital fallback",
    (await rawReq(port, "/API/SETTINGS", auth)).json.fallback, true);
  check("trailing slash fallback",
    (await rawReq(port, "/api/settings/", auth)).json.fallback, true);
} finally { child.kill(); }

// Mode publik: header x-yur-public -> batch2 404, health tetap
// boleh, tanpa header + sesi valid tetap 200 (akses loopback admin).
const pub = await startSidecar({
  YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4", YUR_PUBLIC_MODE: "1",
});
try {
  const r = await rawReq(pub.port, "/api/settings",
    { "x-yur-public": "1", cookie: `auth_token=${TOKENS.plain}` });
  check("mode publik settings 404", [r.status, r.json], [404, { error: "Not found" }]);
  const h = await rawReq(pub.port, "/api/health", { "x-yur-public": "1" });
  check("mode publik health 200", [h.status, h.json], [200, { ok: true }]);
  check("mode publik auth/status 404",
    (await rawReq(pub.port, "/api/auth/status", { "x-yur-public": "1" })).status, 404);
  check("mode publik require-login 404",
    (await rawReq(pub.port, "/api/settings/require-login", { "x-yur-public": "1" })).status, 404);
  check("mode publik version 200",
    (await rawReq(pub.port, "/api/version", { "x-yur-public": "1" })).status, 200);
  check("mode publik providers 404",
    (await rawReq(pub.port, "/api/providers", { "x-yur-public": "1",
      cookie: `auth_token=${TOKENS.plain}` })).status, 404);
  check("mode publik providers catalog=1 404",
    (await rawReq(pub.port, "/api/providers?catalog=1", { "x-yur-public": "1",
      cookie: `auth_token=${TOKENS.plain}` })).status, 404);
  check("mode publik keys 404",
    (await rawReq(pub.port, "/api/keys", { "x-yur-public": "1",
      cookie: `auth_token=${TOKENS.plain}` })).status, 404);
  const ok = await rawReq(pub.port, "/api/settings",
    { cookie: `auth_token=${TOKENS.plain}` });
  check("mode publik tanpa header + sesi 200", ok.status, 200);
} finally { pub.child.kill(); }

// Flag mati -> semua fallback.
const off = await startSidecar({ DATA_DIR: dataDir, YUR_VERSION: "1.13.4" });
try {
  const r = await (await fetch(`http://127.0.0.1:${off.port}/api/health`)).json();
  check("flag-off fallback", r.fallback, true);
  const s = await rawReq(off.port, "/api/settings",
    { cookie: `auth_token=${TOKENS.plain}` });
  check("flag-off settings fallback", s.json.fallback, true);
  const pv = await rawReq(off.port, "/api/providers",
    { cookie: `auth_token=${TOKENS.plain}` });
  check("flag-off providers fallback", pv.json.fallback, true);
  const pc = await rawReq(off.port, "/api/providers?catalog=1",
    { cookie: `auth_token=${TOKENS.plain}` });
  check("flag-off providers catalog=1 fallback", pc.json.fallback, true);
  const ky = await rawReq(off.port, "/api/keys",
    { cookie: `auth_token=${TOKENS.plain}` });
  check("flag-off keys fallback", ky.json.fallback, true);
} finally { off.child.kill(); }

// DB hilang -> require-login/auth fallback, health tetap Rust.
const nodb = await startSidecar({
  YUR_API_RUST: "1", DATA_DIR: path.join(tmp, "tidak-ada"), YUR_VERSION: "1.13.4",
});
try {
  const r = await (await fetch(`http://127.0.0.1:${nodb.port}/api/settings/require-login`)).json();
  check("db-hilang fallback", r.fallback, true);
  const h = await (await fetch(`http://127.0.0.1:${nodb.port}/api/health`)).json();
  check("db-hilang health rust", h, { ok: true });
} finally { nodb.child.kill(); }

// Master secret file hilang: state error persis JS, Rust TIDAK
// membuat file baru (read-only).
fs.renameSync(path.join(dataDir, "yur-master-secret"),
  path.join(dataDir, "yur-master-secret.bak"));
const noMaster = await startSidecar({
  YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
});
try {
  const r = await rawReq(noMaster.port, "/api/providers",
    { cookie: `auth_token=${TOKENS.plain}` });
  check("master hilang kontrak error", r.json, refProviders(null));
  check("master hilang file tidak dibuat Rust",
    fs.existsSync(path.join(dataDir, "yur-master-secret")), false);
} finally { noMaster.child.kill(); }
// Env YUR_MASTER_SECRET benar meng-override file yang hilang.
const envMaster = await startSidecar({
  YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
  YUR_MASTER_SECRET: MASTER_SECRET,
});
try {
  const r = await rawReq(envMaster.port, "/api/providers",
    { cookie: `auth_token=${TOKENS.plain}` });
  check("env master override kontrak", r.json, refProviders());
} finally { envMaster.child.kill(); }
// Env master terlalu pendek: pesan error persis JS.
const shortMaster = await startSidecar({
  YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
  YUR_MASTER_SECRET: "pendek",
});
try {
  const r = await rawReq(shortMaster.port, "/api/providers",
    { cookie: `auth_token=${TOKENS.plain}` });
  const enc = r.json.connections.find((c) => c.id === "enc1");
  check("env master pendek error",
    [enc.encryptionState, enc.encryptionError],
    ["error", "YUR_MASTER_SECRET minimal 32 byte"]);
} finally { shortMaster.child.kill(); }
fs.renameSync(path.join(dataDir, "yur-master-secret.bak"),
  path.join(dataDir, "yur-master-secret"));


const auth = { cookie: `auth_token=${TOKENS.plain}` };
// ===== Batch mutasi #1: combos POST/PUT/DELETE + CSRF + writer WAL =====
// Referensi JS hidup: normalizeStep/validateComboGraph/
// findComboReferrers diekstrak dari comboSteps.js asli.
const stepsSrc = fs.readFileSync(
  path.join(repoRoot, "src/sse/services/comboSteps.js"), "utf8");
const extractFn = (startMark, endMark) => {
  const a = stepsSrc.indexOf(startMark);
  const b = endMark ? stepsSrc.indexOf(endMark, a) : stepsSrc.length;
  if (a < 0 || b < 0) throw new Error(`ekstrak comboSteps gagal: ${startMark}`);
  return stepsSrc.slice(a, b).replace(/^export /gm, "");
};
const comboStepsRef = new Function(`
  const lower = (s) => String(s).toLowerCase();
  ${extractFn("export function normalizeStep", "/** Label satu langkah")}
  ${extractFn("export function isComboRefTo", "/** Daftar combo")}
  ${extractFn("export function findComboReferrers", "// ─── Wildcard")}
  ${extractFn("export function validateComboGraph", null)}
  return { validateComboGraph, findComboReferrers };
`)();
const refCombos = () => db.prepare("SELECT * FROM combos ORDER BY createdAt ASC").all()
  .map((r) => ({ ...r, models: (() => { try { return JSON.parse(r.models); } catch { return []; } })() }));
db.prepare("INSERT INTO combos VALUES (?,?,?,?,?,?)").run(
  "v1", "auto/smart", "smart", "[]", "2026-12-17T04:00:00.000Z", "2026-12-17T04:00:00.000Z");
db.prepare("INSERT INTO combos VALUES (?,?,?,?,?,?)").run(
  "r1", "perujuk", null, '[{"type":"combo-ref","combo":"pertama"}]',
  "2026-12-17T05:00:00.000Z", "2026-12-17T05:00:00.000Z");
setSettings({ password: "$2a$hash" });
function rawReqBody(port, p, headers = {}, method = "POST", body = "") {
  return new Promise((resolve, reject) => {
    const payload = typeof body === "string" ? body : JSON.stringify(body);
    const r = http.request({ host: "127.0.0.1", port, path: p, method,
      headers: { "content-type": "application/json",
        "content-length": Buffer.byteLength(payload), ...headers } }, (res) => {
      const parts = [];
      res.on("data", (c) => parts.push(c));
      res.on("end", () => {
        const data = Buffer.concat(parts).toString("utf8");
        resolve({ status: res.statusCode, headers: res.headers,
          json: data ? JSON.parse(data) : null });
      });
    });
    r.on("error", reject);
    r.end(payload);
  });
}
const comboCount = () => db.prepare("SELECT COUNT(*) AS n FROM combos").get().n;
const comboByName = (name) => db.prepare("SELECT * FROM combos WHERE name = ?").get(name);

const mut = await startSidecar({
  YUR_API_RUST: "1", YUR_API_RUST_WRITE: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
  YUR_INTERNAL_INVALIDATE_TOKEN: INVALIDATE_TOKEN,
});
try {
  const sameOrigin = { ...auth, origin: `http://127.0.0.1:${mut.port}` };
  const hitsM = fallbackHits;
  // POST sukses + urutan kunci + baris DB cocok.
  const created = await rawReqBody(mut.port, "/api/combos", sameOrigin, "POST",
    { name: "baru", models: ["openai/gpt-x", { type: "wildcard", pattern: "claude-*" }], kind: null });
  check("mutasi POST status+vary", [created.status, created.headers.vary], [201, "Origin"]);
  check("mutasi POST urutan kunci", Object.keys(created.json),
    ["id", "name", "kind", "models", "createdAt", "updatedAt"]);
  check("mutasi POST id uuid v4",
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(created.json.id), true);
  check("mutasi POST isi", [created.json.name, created.json.kind, created.json.models,
    created.json.createdAt === created.json.updatedAt],
    ["baru", null, ["openai/gpt-x", { type: "wildcard", pattern: "claude-*" }], true]);
  check("mutasi POST baris DB", comboByName("baru")?.id, created.json.id);
  // Invalidasi tiba sebelum respons klien: tepat satu, payload
  // persis, token benar, tanpa cookie klien yang bocor.
  check("invalidasi POST satu + token + tanpa cookie",
    [invalidations.length, invalidations[0]?.token, invalidations[0]?.cookie],
    [1, INVALIDATE_TOKEN, null]);
  check("invalidasi POST payload",
    [invalidations[0]?.payload?.v, invalidations[0]?.payload?.type,
     invalidations[0]?.payload?.id, invalidations[0]?.payload?.name,
     invalidations[0]?.payload?.modelsCount,
     /^[0-9a-f-]{36}$/.test(invalidations[0]?.payload?.eventId || "")],
    [1, "combo.created", created.json.id, "baru", 2, true]);
  // Wildcard tanpa glob -> warnings persis referensi JS.
  const warnRef = comboStepsRef.validateComboGraph(
    { name: "warn", models: [{ type: "wildcard", pattern: "tetap" }], allCombos: refCombos() });
  const warned = await rawReqBody(mut.port, "/api/combos", auth, "POST",
    { name: "warn", models: [{ type: "wildcard", pattern: "tetap" }] });
  check("mutasi POST warnings", [warned.status, warned.json.warnings],
    [201, warnRef.warnings]);
  // Combo-ref ke combo yang ada.
  const refCreated = await rawReqBody(mut.port, "/api/combos", auth, "POST",
    { name: "refcombo", models: [{ type: "combo-ref", combo: "baru" }] });
  check("mutasi POST combo-ref", refCreated.status, 201);
  // Error kontrak POST.
  for (const [label, body, want] of [
    ["duplikat", { name: "baru" }, "Combo name already exists"],
    ["tanpa nama", { models: [] }, "Name is required"],
    ["format nama", { name: "nama jelek!" }, "Name can only contain letters, numbers, -, _ and ."],
  ]) {
    const r = await rawReqBody(mut.port, "/api/combos", auth, "POST", body);
    check(`mutasi POST 400 ${label}`, [r.status, r.json], [400, { error: want }]);
  }
  for (const [label, models] of [
    ["ref tak ada", [{ type: "combo-ref", combo: "hantu" }]],
    ["ref virtual", [{ type: "combo-ref", combo: "auto/smart" }]],
    ["langkah aneh", [{ type: "aneh", x: 1 }]],
    ["entri angka", [42]],
  ]) {
    const ref = comboStepsRef.validateComboGraph(
      { name: "uji", models, allCombos: refCombos() });
    const r = await rawReqBody(mut.port, "/api/combos", auth, "POST", { name: "uji", models });
    check(`mutasi POST 400 ${label} persis JS`, [r.status, r.json],
      [400, { error: ref.errors.join("; ") }]);
  }
  // CSRF sebelum auth; Origin sama/tanpa Origin lolos.
  const csrfCross = await rawReqBody(mut.port, "/api/combos",
    { ...auth, "sec-fetch-site": "cross-site" }, "POST", { name: "csrf1" });
  check("mutasi CSRF cross-site", [csrfCross.status, csrfCross.json, csrfCross.headers.vary],
    [403, { error: "CSRF: cross-site ditolak" }, "Origin"]);
  const csrfOrigin = await rawReqBody(mut.port, "/api/combos",
    { ...auth, origin: "https://evil.example" }, "POST", { name: "csrf2" });
  check("mutasi CSRF Origin beda", [csrfOrigin.status, csrfOrigin.json],
    [403, { error: "CSRF: Origin tidak sama" }]);
  const csrfInvalid = await rawReqBody(mut.port, "/api/combos",
    { ...auth, origin: "null" }, "POST", { name: "csrf3" });
  check("mutasi CSRF Origin rusak", [csrfInvalid.status, csrfInvalid.json],
    [403, { error: "CSRF: Origin tidak valid" }]);
  const csrfAnon = await rawReqBody(mut.port, "/api/combos",
    { "sec-fetch-site": "cross-site" }, "POST", { name: "csrf4" });
  check("mutasi CSRF sebelum auth 403 bukan 401", csrfAnon.status, 403);
  const anon = await rawReqBody(mut.port, "/api/combos", {}, "POST", { name: "anon" });
  check("mutasi anon 401", [anon.status, anon.json], [401, { error: "Unauthorized" }]);
  const cliCreate = await rawReqBody(mut.port, "/api/combos",
    { "x-9r-cli-token": CLI_TOKEN }, "POST", { name: "via-cli", models: ["m"] });
  check("mutasi CLI token 201", cliCreate.status, 201);
  check("mutasi jalur Rust tanpa fallback", fallbackHits, hitsM);
  // warn + refcombo + via-cli: total 4 created; error/CSRF/anon
  // di antaranya tidak mengirim invalidasi.
  check("invalidasi hanya mutasi sukses",
    invalidations.map((i) => [i.payload.type, i.payload.name]),
    [["combo.created", "baru"], ["combo.created", "warn"],
     ["combo.created", "refcombo"], ["combo.created", "via-cli"]]);
  check("mutasi CSRF/anon tidak menulis",
    ["csrf1", "csrf2", "csrf3", "csrf4", "anon"].map((n) => !!comboByName(n)),
    [false, false, false, false, false]);
  // PUT: siklus, 409 rename dirujuk, update biasa, 404, nama.
  const cycleRef = comboStepsRef.validateComboGraph({ name: "baru",
    models: [{ type: "combo-ref", combo: "refcombo" }], allCombos: refCombos() });
  const cycle = await rawReqBody(mut.port, `/api/combos/${created.json.id}`, auth, "PUT",
    { models: [{ type: "combo-ref", combo: "refcombo" }] });
  check("mutasi PUT siklus 400 persis JS", [cycle.status, cycle.json],
    [400, { error: cycleRef.errors.join("; ") }]);
  const referrers = comboStepsRef.findComboReferrers("pertama", refCombos());
  const rename = await rawReqBody(mut.port, "/api/combos/c1", auth, "PUT", { name: "pertama-baru" });
  check("mutasi PUT rename dirujuk 409", [rename.status, rename.json],
    [409, { error: `Combo "pertama" masih dirujuk oleh: ${referrers.join(", ")}. Hapus dulu ref-nya dari combo tersebut sebelum ganti nama.` }]);
  const delRef = await rawReqBody(mut.port, "/api/combos/c1", auth, "DELETE", "");
  check("mutasi DELETE dirujuk 409", [delRef.status, delRef.json],
    [409, { error: `Combo "pertama" masih dirujuk oleh: ${referrers.join(", ")}. Hapus dulu ref-nya dari combo tersebut sebelum menghapus combo ini.` }]);
  const updated = await rawReqBody(mut.port, "/api/combos/c2", auth, "PUT",
    { models: ["m9"], kind: "round-robin" });
  check("mutasi PUT update", [updated.status, updated.json.name, updated.json.kind,
    updated.json.models, updated.json.createdAt],
    [200, "kedua", "round-robin", ["m9"], "2026-12-17T02:00:00.000Z"]);
  check("mutasi PUT baris DB", JSON.parse(comboByName("kedua").models), ["m9"]);
  check("invalidasi PUT payload fields urutan body",
    [invalidations.length, invalidations[4]?.payload],
    [5, { v: 1, eventId: invalidations[4]?.payload?.eventId,
          type: "combo.updated", id: "c2", name: "kedua",
          prevName: "kedua", fields: ["models", "kind"] }]);
  check("mutasi PUT nama sendiri 200",
    (await rawReqBody(mut.port, "/api/combos/c2", auth, "PUT", { name: "kedua" })).status, 200);
  const putTaken = await rawReqBody(mut.port, "/api/combos/c2", auth, "PUT", { name: "baru" });
  check("mutasi PUT nama dipakai 400", [putTaken.status, putTaken.json],
    [400, { error: "Combo name already exists" }]);
  const put404 = await rawReqBody(mut.port, "/api/combos/tidak-ada", auth, "PUT", { models: [] });
  check("mutasi PUT 404", [put404.status, put404.json], [404, { error: "Combo not found" }]);
  // Nama format buruk menang atas 404 (urutan route JS).
  const putOrder = await rawReqBody(mut.port, "/api/combos/tidak-ada", auth, "PUT", { name: "jelek!" });
  check("mutasi PUT format sebelum 404", putOrder.status, 400);
  // DELETE sukses lalu 404.
  const deleted = await rawReqBody(mut.port, `/api/combos/${warned.json.id}`, auth, "DELETE", "");
  check("mutasi DELETE sukses", [deleted.status, deleted.json], [200, { success: true }]);
  // +PUT nama sendiri (fields [name]) +DELETE warn = 7.
  check("invalidasi PUT nama sendiri + DELETE",
    [invalidations.length, invalidations[5]?.payload?.fields,
     invalidations[6]?.payload?.type, invalidations[6]?.payload?.prevName],
    [7, ["name"], "combo.deleted", "warn"]);
  check("mutasi DELETE lagi 404",
    (await rawReqBody(mut.port, `/api/combos/${warned.json.id}`, auth, "DELETE", "")).status, 404);
  // JSON rusak -> 500 generik route.
  const malformed = await rawReqBody(mut.port, "/api/combos", auth, "POST", "{rusak");
  check("mutasi POST JSON rusak 500", [malformed.status, malformed.json],
    [500, { error: "Failed to create combo" }]);
  const malformedPut = await rawReqBody(mut.port, "/api/combos/c2", auth, "PUT", "{rusak");
  check("mutasi PUT JSON rusak 500", [malformedPut.status, malformedPut.json],
    [500, { error: "Failed to update combo" }]);
  check("mutasi error kontrak tanpa fallback", fallbackHits, hitsM);
  // Bentuk aneh / varian path / subroute statis -> fallback Node,
  // DB tidak berubah.
  const countBefore = comboCount();
  const fallbackCases = [
    ["POST", "/api/combos", { name: 123 }],
    ["POST", "/api/combos", { name: "x1", extra: 1 }],
    ["POST", "/api/combos", { name: "x2", models: ["prov/mød"] }],
    ["POST", "/api/combos", { name: "x3", models: "bukan-array" }],
    ["PUT", "/api/combos/c2", { name: "" }],
    ["PUT", "/api/combos/c2", { name: "kedua", foo: 1 }],
    ["GET", "/api/combos/c1", ""],
    ["POST", "/api/combos/presets", { name: "preset" }],
    ["PUT", "/api/combos/preview", { models: [] }],
    ["POST", "/API/COMBOS", { name: "kapital" }],
    ["POST", "/api/combos/", { name: "slash" }],
  ];
  for (const [method, p, body] of fallbackCases) {
    const r = await rawReqBody(mut.port, p, auth, method, body);
    check(`mutasi fallback ${method} ${p}`, r.json?.fallback, true);
  }
  // Fallback mempertahankan kredensial CLI + id ter-encode.
  const cliFallback = await rawReqBody(mut.port, "/api/combos",
    { "x-9r-cli-token": CLI_TOKEN }, "POST", { name: 123 });
  check("mutasi fallback cli token diteruskan",
    [cliFallback.json?.fallback, cliFallback.json?.cliToken], [true, true]);
  const encodedId = await rawReqBody(mut.port, "/api/combos/a%2Fb", auth, "PUT", { models: [] });
  check("mutasi id %2F fallback", encodedId.json?.fallback, true);
  check("mutasi fallback tepat sejumlah kasus", fallbackHits, hitsM + fallbackCases.length + 2);
  check("mutasi fallback tidak mengubah DB", comboCount(), countBefore);
  check("invalidasi fallback/error nol tambahan", invalidations.length, 7);
  // Klien tidak bisa mencapai endpoint internal lewat sidecar,
  // bahkan membawa token yang benar: 404, mock tidak disentuh.
  const hitsBeforeInternal = fallbackHits;
  const internalViaSidecar = await rawReqBody(mut.port,
    "/api/yur/internal/combo-invalidate",
    { "x-yur-internal-token": INVALIDATE_TOKEN }, "POST",
    { v: 1, eventId: "evt-klien", type: "combo.deleted", id: "c1", prevName: "pertama" });
  check("invalidasi endpoint internal via sidecar 404",
    [internalViaSidecar.status, fallbackHits, invalidations.length],
    [404, hitsBeforeInternal, 7]);
  // requireLogin=false lokal murni boleh mutasi; Origin asing
  // kena CSRF Origin-beda-host lebih dulu.
  setSettings({ requireLogin: false });
  const localCreate = await rawReqBody(mut.port, "/api/combos",
    { host: `127.0.0.1:${mut.port}` }, "POST", { name: "lokal", models: ["m"] });
  check("mutasi requireLogin=false lokal 201", localCreate.status, 201);
  const foreignOrigin = await rawReqBody(mut.port, "/api/combos",
    { origin: "https://evil.example" }, "POST", { name: "asing" });
  check("mutasi Origin asing 403", foreignOrigin.status, 403);
  setSettings({ password: "$2a$hash" });
  // Konkurensi: dua POST nama sama -> tepat satu 201, satu 400.
  const race = await Promise.all([
    rawReqBody(mut.port, "/api/combos", auth, "POST", { name: "balapan", models: ["a"] }),
    rawReqBody(mut.port, "/api/combos", auth, "POST", { name: "balapan", models: ["b"] }),
  ]);
  check("mutasi balapan nama sama", race.map((r) => r.status).sort(), [201, 400]);
  check("mutasi balapan satu baris",
    db.prepare("SELECT COUNT(*) AS n FROM combos WHERE name='balapan'").get().n, 1);
  // GET combos Rust melihat hasil tulis Rust.
  const list = await rawReq(mut.port, "/api/combos", auth);
  check("mutasi GET melihat hasil tulis",
    list.json.combos.some((c) => c.name === "balapan"), true);
  // lokal + pemenang balapan: tepat 9, yang kalah 400 tidak notify.
  check("invalidasi lokal + balapan tepat satu",
    [invalidations.length, invalidations[8]?.payload?.name], [9, "balapan"]);
} finally { mut.child.kill(); }

// ===== Batch mutasi #2: PATCH settings allowlist + invalidasi =====
// Referensi allowlist diekstrak dari settingsInvalidate.js hidup.
const settingsInvSrc = fs.readFileSync(
  path.join(repoRoot, "src/lib/yur/settingsInvalidate.js"), "utf8");
const SAFE_FIELDS = [...settingsInvSrc
  .match(/SETTINGS_PATCH_SAFE_FIELDS = Object\.freeze\(\[([\s\S]*?)\]\)/)[1]
  .matchAll(/"([a-zA-Z0-9]+)"/g)].map((m) => m[1]);
const settingsRaw = () =>
  JSON.parse(db.prepare("SELECT data FROM settings WHERE id = 1").get().data);
const setMut = await startSidecar({
  YUR_API_RUST: "1", YUR_API_RUST_WRITE: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
  HEADROOM_URL: "http://localhost:9999", ENABLE_TRANSLATOR: "true",
  YUR_FEATURE_PERSONA: "0", NEXT_PUBLIC_YUR_FEATURE_MITM: "1",
  YUR_INTERNAL_INVALIDATE_TOKEN: INVALIDATE_TOKEN,
});
try {
  const RICH_RAW = {
    password: "$2a$hash", oidcClientSecret: "oidc-sec", webhookSecret: "wh-sec",
    mitmSudoEncrypted: "mitm-sec", jwtSecret: "jwt-sec",
    masterKey: "master-sec",
    alertTargets: [{ id: "t1", botToken: "bot-sec", secret: "al-sec" }],
    featureFlags: { securityLog: true, bogus: true },
    kunciAsing: { tetap: [1, 2] }, rtkEnabled: true, "2": "kunci-integer",
  };
  setSettings(structuredClone(RICH_RAW));
  const hitsS = fallbackHits;
  const patch = { cavemanLevel: "ultra", rtkEnabled: false,
    customPrompt: "jawab ringkas é", pxpipeMinChars: 12345 };
  const patched = await rawReqBody(setMut.port, "/api/settings",
    { ...auth, origin: `http://127.0.0.1:${setMut.port}` }, "PATCH", patch);
  check("settings PATCH status+header",
    [patched.status, patched.headers.vary, patched.headers["cache-control"]],
    [200, "Origin", "no-store"]);
  check("settings PATCH kontrak penuh persis JS (urutan kunci termasuk)",
    patched.json, refPatchSettings({ ...structuredClone(RICH_RAW), ...patch }));
  check("settings PATCH secret tidak keluar",
    [patched.json.password, patched.json.oidcClientSecret,
     patched.json.webhookSecret, patched.json.mitmSudoEncrypted,
     patched.json.jwtSecret, patched.json.masterKey,
     patched.json.alertTargets[0].botToken,
     patched.json.hasPassword, patched.json.enableTranslator],
    [undefined, undefined, undefined, undefined, undefined,
     undefined, undefined, undefined, undefined]);
  check("settings PATCH DB raw mempertahankan asing+secret",
    [settingsRaw().kunciAsing, settingsRaw().password, settingsRaw().rtkEnabled,
     settingsRaw().cavemanLevel],
    [{ tetap: [1, 2] }, "$2a$hash", false, "ultra"]);
  check("settings invalidasi satu + token + tanpa cookie",
    [settingsInvalidations.length, settingsInvalidations[0]?.token,
     settingsInvalidations[0]?.cookie],
    [1, INVALIDATE_TOKEN, null]);
  check("settings invalidasi payload fields urutan body",
    [settingsInvalidations[0]?.payload?.v,
     settingsInvalidations[0]?.payload?.type,
     settingsInvalidations[0]?.payload?.fields,
     /^[0-9a-f-]{36}$/.test(settingsInvalidations[0]?.payload?.eventId || "")],
    [1, "settings.updated",
     ["cavemanLevel", "rtkEnabled", "customPrompt", "pxpipeMinChars"], true]);
  // Tiap kunci allowlist bertipe benar ditangani Rust.
  const typedValue = (k) => k.endsWith("Enabled") || k.endsWith("CompressUserMessages") ||
      k === "pxpipeAutoInstall" || k === "enableObservability" ? true
    : ["headroomUrl", "cavemanLevel", "ponytailLevel", "customPrompt"].includes(k)
      ? (k === "headroomUrl" ? "http://localhost:8787" : "full")
    : k === "featureFlags" ? { rtk: true }
    : k === "comboStrategy" ? "round-robin"
    : k === "fallbackStrategy" ? "least-used"
    : ["comboStickyRoundRobinLimit", "stickyRoundRobinLimit"].includes(k) ? 7
      : 4242;
  for (const k of SAFE_FIELDS) {
    const r = await rawReqBody(setMut.port, "/api/settings", auth, "PATCH",
      { [k]: typedValue(k) });
    check(`settings PATCH allowlist ${k}`, [r.status, settingsRaw()[k]],
      [200, typedValue(k)]);
  }
  check("settings allowlist 26 kunci", SAFE_FIELDS.length, 26);
  // Batch #3: featureFlags normalisasi urutan FEATURE_FLAGS +
  // flag env-locked (persona=0, mitm=1) terhapus dari DB,
  // respons persis referensi JS hidup.
  setSettings(structuredClone(RICH_RAW));
  const flagsPatch = { svelteDashboard: true, persona: true, mitm: false, rtk: true };
  const flagsRes = await rawReqBody(setMut.port, "/api/settings", auth, "PATCH",
    { featureFlags: flagsPatch, comboStrategy: "smart",
      comboStickyRoundRobinLimit: 100, fallbackStrategy: "fill-first",
      stickyRoundRobinLimit: 1 });
  check("settings batch3 campuran status", flagsRes.status, 200);
  check("settings batch3 featureFlags tersimpan ternormalisasi tanpa env-locked",
    settingsRaw().featureFlags, { rtk: true, svelteDashboard: true });
  check("settings batch3 urutan kunci featureFlags tersimpan",
    Object.keys(settingsRaw().featureFlags), ["rtk", "svelteDashboard"]);
  check("settings batch3 respons kontrak penuh persis JS",
    flagsRes.json, refPatchSettings({ ...structuredClone(RICH_RAW),
      featureFlags: { rtk: true, svelteDashboard: true },
      comboStrategy: "smart", comboStickyRoundRobinLimit: 100,
      fallbackStrategy: "fill-first", stickyRoundRobinLimit: 1 }));
  check("settings batch3 notify fields urutan body",
    settingsInvalidations.at(-1)?.payload?.fields,
    ["featureFlags", "comboStrategy", "comboStickyRoundRobinLimit",
     "fallbackStrategy", "stickyRoundRobinLimit"]);
  // Tiap enum strategi dikenal tersimpan; batas sticky 1/100.
  for (const s of ["fallback", "round-robin", "smart", "fusion", "p2c",
      "least-used", "cost-optimized", "reset-aware", "expiry-first",
      "headroom", "quota-weighted", "quota-share"]) {
    const r = await rawReqBody(setMut.port, "/api/settings", auth, "PATCH",
      { comboStrategy: s });
    check(`settings comboStrategy ${s}`, [r.status, settingsRaw().comboStrategy],
      [200, s]);
  }
  for (const s of ["fill-first", "round-robin", "least-used"]) {
    const r = await rawReqBody(setMut.port, "/api/settings", auth, "PATCH",
      { fallbackStrategy: s });
    check(`settings fallbackStrategy ${s}`, [r.status, settingsRaw().fallbackStrategy],
      [200, s]);
  }
  const flagsEmpty = await rawReqBody(setMut.port, "/api/settings", auth, "PATCH",
    { featureFlags: {} });
  check("settings featureFlags kosong mengosongkan",
    [flagsEmpty.status, settingsRaw().featureFlags,
     flagsEmpty.json.featureFlagsEffective.rtk], [200, {}, false]);
  // Body kosong: tulis + notify fields kosong (refresh flag).
  const empty = await rawReqBody(setMut.port, "/api/settings", auth, "PATCH", {});
  check("settings PATCH kosong 200 + notify fields []",
    [empty.status, settingsInvalidations.at(-1)?.payload?.fields], [200, []]);
  check("settings jalur Rust tanpa fallback", fallbackHits, hitsS);
  const notifyCount = settingsInvalidations.length;
  // Guard: CSRF sebelum auth, anon 401, CLI token lolos.
  const csrf = await rawReqBody(setMut.port, "/api/settings",
    { ...auth, "sec-fetch-site": "cross-site" }, "PATCH", { rtkEnabled: true });
  check("settings CSRF cross-site", [csrf.status, csrf.json, csrf.headers.vary],
    [403, { error: "CSRF: cross-site ditolak" }, "Origin"]);
  const csrfOrigin = await rawReqBody(setMut.port, "/api/settings",
    { ...auth, origin: "https://evil.example" }, "PATCH", { rtkEnabled: true });
  check("settings CSRF Origin beda", [csrfOrigin.status, csrfOrigin.json],
    [403, { error: "CSRF: Origin tidak sama" }]);
  check("settings CSRF sebelum auth",
    (await rawReqBody(setMut.port, "/api/settings",
      { "sec-fetch-site": "cross-site" }, "PATCH", { rtkEnabled: true })).status, 403);
  const anonS = await rawReqBody(setMut.port, "/api/settings", {}, "PATCH",
    { rtkEnabled: true });
  check("settings anon 401", [anonS.status, anonS.json], [401, { error: "Unauthorized" }]);
  check("settings CLI token 200",
    (await rawReqBody(setMut.port, "/api/settings",
      { "x-9r-cli-token": CLI_TOKEN }, "PATCH", { ponytailEnabled: true })).status, 200);
  check("settings guard tanpa fallback, notify hanya CLI",
    [fallbackHits, settingsInvalidations.length], [hitsS, notifyCount + 1]);
  // Fallback: di luar allowlist/salah tipe/bentuk aneh -> Node,
  // DB utuh, nol notify.
  const rawBefore = settingsRaw();
  const fallbackPatches = [
    ["password", { password: "x" }],
    ["newPassword", { newPassword: "x" }],
    ["requireLogin", { requireLogin: false }],
    ["comboStrategies", { comboStrategies: {} }],
    ["featureFlags flag asing", { featureFlags: { bogus: true } }],
    ["featureFlags non-boolean", { featureFlags: { rtk: "yes" } }],
    ["featureFlags null", { featureFlags: null }],
    ["featureFlags array", { featureFlags: [] }],
    ["comboStrategy tak dikenal", { comboStrategy: "rr" }],
    ["comboStrategy smart-ladder", { comboStrategy: "smart-ladder" }],
    ["comboStrategy bukan string", { comboStrategy: 123 }],
    ["fallbackStrategy tak dikenal", { fallbackStrategy: "acak" }],
    ["comboSticky 0", { comboStickyRoundRobinLimit: 0 }],
    ["comboSticky 101", { comboStickyRoundRobinLimit: 101 }],
    ["sticky float", { stickyRoundRobinLimit: 1.5 }],
    ["campur batch3+comboStrategies",
      { comboStrategy: "smart", comboStrategies: {} }],
    ["outboundProxyUrl", { outboundProxyUrl: "http://x" }],
    ["webhookUrl", { webhookUrl: "http://x" }],
    ["piiMaskingEnabled", { piiMaskingEnabled: true }],
    ["tak dikenal", { bogus: 1 }],
    ["campur allowlist+asing", { rtkEnabled: true, bogus: 1 }],
    ["bool salah tipe", { rtkEnabled: "yes" }],
    ["string salah tipe", { customPrompt: 123 }],
    ["int float", { pxpipeMinChars: 1.5 }],
    ["int null", { pxpipeMinChars: null }],
    ["array body", [1, 2]],
    ["string body", "\"teks\""],
    ["json rusak", "{rusak"],
    ["surrogate", "{\"customPrompt\":\"\\ud800\"}"],
  ];
  for (const [label, body] of fallbackPatches) {
    const r = await rawReqBody(setMut.port, "/api/settings", auth, "PATCH", body);
    check(`settings fallback ${label}`, r.json?.fallback, true);
  }
  for (const p of ["/API/SETTINGS", "/api/settings/"]) {
    const r = await rawReqBody(setMut.port, p, auth, "PATCH", { rtkEnabled: true });
    check(`settings fallback varian ${p}`, r.json?.fallback, true);
  }
  check("settings fallback tepat sejumlah kasus",
    fallbackHits, hitsS + fallbackPatches.length + 2);
  check("settings fallback DB utuh + nol notify",
    [settingsRaw(), settingsInvalidations.length],
    [rawBefore, notifyCount + 1]);
  // Keadaan OIDC-saja tersimpan: JS bisa 400, Node yang jawab.
  setSettings({ authMode: "oidc", password: "$2a$hash" });
  const oidcPatch = await rawReqBody(setMut.port, "/api/settings", auth, "PATCH",
    { rtkEnabled: true });
  check("settings OIDC-saja fallback", oidcPatch.json?.fallback, true);
  // Raw bukan objek: spread JS, Node.
  db.prepare("UPDATE settings SET data = '[1,2]' WHERE id = 1").run();
  const rawArr = await rawReqBody(setMut.port, "/api/settings", auth, "PATCH",
    { rtkEnabled: true });
  check("settings raw array fallback", rawArr.json?.fallback, true);
  // Raw rusak = {} persis parseJson JS: Rust menulis update saja.
  db.prepare("UPDATE settings SET data = '{rusak' WHERE id = 1").run();
  const rawBad = await rawReqBody(setMut.port, "/api/settings", auth, "PATCH",
    { rtkEnabled: false });
  check("settings raw rusak ditulis ulang",
    [rawBad.status, settingsRaw()], [200, { rtkEnabled: false }]);
  // requireLogin=false lokal murni boleh PATCH.
  setSettings({ requireLogin: false });
  const localPatch = await rawReqBody(setMut.port, "/api/settings",
    { host: `127.0.0.1:${setMut.port}` }, "PATCH", { cavemanEnabled: true });
  check("settings requireLogin=false lokal 200", localPatch.status, 200);
  // Konkurensi dua PATCH kunci beda: keduanya ada (transaksi).
  setSettings({ password: "$2a$hash" });
  const raceS = await Promise.all([
    rawReqBody(setMut.port, "/api/settings", auth, "PATCH", { rtkEnabled: false }),
    rawReqBody(setMut.port, "/api/settings", auth, "PATCH", { ponytailLevel: "lite" }),
  ]);
  check("settings balapan kunci beda",
    [raceS.map((r) => r.status), settingsRaw().rtkEnabled, settingsRaw().ponytailLevel],
    [[200, 200], false, "lite"]);
  // Klien tidak bisa mencapai endpoint internal lewat sidecar.
  const hitsBeforeInternalS = fallbackHits;
  const notifyBeforeInternalS = settingsInvalidations.length;
  const internalS = await rawReqBody(setMut.port,
    "/api/yur/internal/settings-invalidate",
    { "x-yur-internal-token": INVALIDATE_TOKEN }, "POST",
    { v: 1, eventId: "evt-klien", type: "settings.updated", fields: ["rtkEnabled"] });
  check("settings endpoint internal via sidecar 404",
    [internalS.status, fallbackHits, settingsInvalidations.length],
    [404, hitsBeforeInternalS, notifyBeforeInternalS]);
} finally { setMut.child.kill(); }

// ===== Batch mutasi #4: POST provider-nodes + proxy-pools =====
// Konstanta referensi diekstrak dari source JS hidup
// (providerMeta prefix, default baseUrl route node,
// VALID_PROXY_TYPES route pool) — berubah tanpa port ulang
// Rust = golden merah.
const providerMetaSrc = fs.readFileSync(
  path.join(repoRoot, "src/shared/constants/providerMeta.js"), "utf8");
const nodePrefix = (name) =>
  providerMetaSrc.match(new RegExp(`${name} = "([^"]+)"`))[1];
const nodeRouteSrc = fs.readFileSync(
  path.join(repoRoot, "src/app/api/provider-nodes/route.js"), "utf8");
const nodeDefaultBase = (name) =>
  nodeRouteSrc.match(new RegExp(`${name} = \\{\\s*baseUrl: "([^"]+)"`))[1];
const poolRouteSrc = fs.readFileSync(
  path.join(repoRoot, "src/app/api/proxy-pools/route.js"), "utf8");
const VALID_POOL_TYPES = [...poolRouteSrc
  .match(/VALID_PROXY_TYPES = \[([^\]]+)\]/)[1]
  .matchAll(/"([a-z]+)"/g)].map((m) => m[1]);
const refMaskPool = (s) => refMaskRelaySecret(s);
const nodeCount = () =>
  db.prepare("SELECT COUNT(*) AS n FROM providerNodes").get().n;
const poolCount = () =>
  db.prepare("SELECT COUNT(*) AS n FROM proxyPools").get().n;
const nodeRowById = (id) =>
  db.prepare("SELECT * FROM providerNodes WHERE id = ?").get(id);
const poolRowById = (id) =>
  db.prepare("SELECT * FROM proxyPools WHERE id = ?").get(id);
setSettings({ password: "$2a$hash" });
const npMut = await startSidecar({
  YUR_API_RUST: "1", YUR_API_RUST_WRITE: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
  YUR_INTERNAL_INVALIDATE_TOKEN: INVALIDATE_TOKEN,
});
try {
  const hitsNP = fallbackHits;
  const nonLocal = { ...auth, "x-forwarded-for": "203.0.113.9" };
  // Node openai default (non-lokal pun boleh: tanpa baseUrl
  // JS tidak cek SSRF).
  const nodeA = await rawReqBody(npMut.port, "/api/provider-nodes", nonLocal, "POST",
    { name: "  Node A ", prefix: " pa ", apiType: "responses" });
  check("node POST status+vary", [nodeA.status, nodeA.headers.vary], [201, "Origin"]);
  check("node POST urutan kunci", Object.keys(nodeA.json.node),
    ["id", "type", "name", "prefix", "apiType", "baseUrl", "createdAt", "updatedAt"]);
  check("node POST id prefix+uuid",
    [nodeA.json.node.id.startsWith(
       `${nodePrefix("OPENAI_COMPATIBLE_PREFIX")}responses-`),
     /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
       .test(nodeA.json.node.id.slice(-36))],
    [true, true]);
  check("node POST isi default JS",
    [nodeA.json.node.name, nodeA.json.node.prefix, nodeA.json.node.apiType,
     nodeA.json.node.baseUrl,
     nodeA.json.node.createdAt === nodeA.json.node.updatedAt],
    ["Node A", "pa", "responses",
     nodeDefaultBase("OPENAI_COMPATIBLE_DEFAULTS"), true]);
  const nodeARow = nodeRowById(nodeA.json.node.id);
  check("node POST baris DB",
    [nodeARow.type, nodeARow.name, JSON.parse(nodeARow.data),
     Object.keys(JSON.parse(nodeARow.data))],
    ["openai-compatible", "Node A",
     { prefix: "pa", apiType: "responses",
       baseUrl: nodeDefaultBase("OPENAI_COMPATIBLE_DEFAULTS") },
     ["prefix", "apiType", "baseUrl"]]);
  check("node invalidasi satu + token + tanpa cookie",
    [nodeInvalidations.length, nodeInvalidations[0]?.token,
     nodeInvalidations[0]?.cookie],
    [1, INVALIDATE_TOKEN, null]);
  check("node invalidasi payload",
    [nodeInvalidations[0]?.payload?.v, nodeInvalidations[0]?.payload?.type,
     nodeInvalidations[0]?.payload?.id, nodeInvalidations[0]?.payload?.name,
     nodeInvalidations[0]?.payload?.nodeType,
     /^[0-9a-f-]{36}$/.test(nodeInvalidations[0]?.payload?.eventId || "")],
    [1, "provider_node.created", nodeA.json.node.id, "Node A",
     "openai-compatible", true]);
  // Anthropic lokal: /messages/ ter-strip, tanpa apiType.
  const nodeB = await rawReqBody(npMut.port, "/api/provider-nodes", auth, "POST",
    { name: "Node B", prefix: "pb", type: "anthropic-compatible",
      baseUrl: "http://127.0.0.1:8080/v1/messages/" });
  check("node anthropic lokal sanitasi",
    [nodeB.status, nodeB.json.node.baseUrl,
     nodeB.json.node.id.startsWith(nodePrefix("ANTHROPIC_COMPATIBLE_PREFIX")),
     "apiType" in nodeB.json.node],
    [201, "http://127.0.0.1:8080/v1", true, false]);
  check("node anthropic data DB tanpa apiType",
    Object.keys(JSON.parse(nodeRowById(nodeB.json.node.id).data)),
    ["prefix", "baseUrl"]);
  // Embedding lokal: /embeddings ter-strip.
  const nodeC = await rawReqBody(npMut.port, "/api/provider-nodes", auth, "POST",
    { name: "Node C", prefix: "pc", type: "custom-embedding",
      baseUrl: "https://emb.example/v1/embeddings" });
  check("node embedding lokal sanitasi",
    [nodeC.status, nodeC.json.node.baseUrl,
     nodeC.json.node.id.startsWith(nodePrefix("CUSTOM_EMBEDDING_PREFIX"))],
    [201, "https://emb.example/v1", true]);
  // OpenAI lokal: slash ekor dipertahankan.
  const nodeD = await rawReqBody(npMut.port, "/api/provider-nodes", auth, "POST",
    { name: "Node D", prefix: "pd", apiType: "chat",
      baseUrl: "https://api.example/v1/" });
  check("node openai slash ekor utuh",
    [nodeD.status, nodeD.json.node.baseUrl], [201, "https://api.example/v1/"]);
  // Duplikat prefix sah di JS: dua-duanya 201 id beda.
  const dup1 = await rawReqBody(npMut.port, "/api/provider-nodes", auth, "POST",
    { name: "Dup 1", prefix: "dup", apiType: "chat" });
  const dup2 = await rawReqBody(npMut.port, "/api/provider-nodes", auth, "POST",
    { name: "Dup 2", prefix: "dup", apiType: "chat" });
  check("node duplikat prefix dua 201",
    [dup1.status, dup2.status, dup1.json.node.id !== dup2.json.node.id],
    [201, 201, true]);
  // Pool default lokal + mask relay_secret.
  const notifyBeforePool = nodeInvalidations.length;
  const poolA = await rawReqBody(npMut.port, "/api/proxy-pools",
    { ...auth, origin: `http://127.0.0.1:${npMut.port}` }, "POST",
    { name: " Pool A ",
      proxyUrl: " https://relay.example/?relay_secret=s3cr3t&x=1 " });
  check("pool POST status+vary", [poolA.status, poolA.headers.vary], [201, "Origin"]);
  check("pool POST urutan kunci", Object.keys(poolA.json.proxyPool),
    ["id", "name", "proxyUrl", "noProxy", "type", "isActive", "strictProxy",
     "testStatus", "lastTestedAt", "lastError", "createdAt", "updatedAt"]);
  check("pool POST isi default+mask persis regex JS",
    [poolA.json.proxyPool.name, poolA.json.proxyPool.proxyUrl,
     poolA.json.proxyPool.noProxy, poolA.json.proxyPool.type,
     poolA.json.proxyPool.isActive, poolA.json.proxyPool.strictProxy,
     poolA.json.proxyPool.testStatus, poolA.json.proxyPool.lastTestedAt,
     poolA.json.proxyPool.lastError],
    ["Pool A", refMaskPool("https://relay.example/?relay_secret=s3cr3t&x=1"),
     "", "http", true, false, "unknown", null, null]);
  const poolARow = poolRowById(poolA.json.proxyPool.id);
  check("pool POST baris DB tak ter-mask",
    [poolARow.isActive, poolARow.testStatus, JSON.parse(poolARow.data),
     Object.keys(JSON.parse(poolARow.data))],
    [1, "unknown",
     { name: "Pool A", proxyUrl: "https://relay.example/?relay_secret=s3cr3t&x=1",
       noProxy: "", type: "http", strictProxy: false,
       lastTestedAt: null, lastError: null },
     ["name", "proxyUrl", "noProxy", "type", "strictProxy",
      "lastTestedAt", "lastError"]]);
  check("pool POST tanpa notify (JS tanpa efek in-memory)",
    nodeInvalidations.length, notifyBeforePool);
  // Semua type pool valid dari source JS.
  for (const t of VALID_POOL_TYPES) {
    const r = await rawReqBody(npMut.port, "/api/proxy-pools", auth, "POST",
      { name: `Pool ${t}`, proxyUrl: "socks5://127.0.0.1:1080", type: t,
        isActive: false, strictProxy: true, noProxy: " localhost " });
    check(`pool type ${t}`,
      [r.status, r.json.proxyPool.type, r.json.proxyPool.isActive,
       r.json.proxyPool.strictProxy, r.json.proxyPool.noProxy],
      [201, t, false, true, "localhost"]);
  }
  // Mask SSRF2: semua kemunculan, termasuk nilai kosong.
  const poolMask2 = await rawReqBody(npMut.port, "/api/proxy-pools", auth, "POST",
    { name: "Pool Mask", proxyUrl: "https://r.example/?relay_secret=&relay_secret=abc&x=1" });
  check("pool mask semua kemunculan SSRF2",
    poolMask2.json.proxyPool.proxyUrl,
    refMaskPool("https://r.example/?relay_secret=&relay_secret=abc&x=1"));
  // Mask SSRF2 kompleks: userinfo + multi + encoded-name
  // persis maskRelaySecret JS hidup, nol secret keluar.
  const poolSsrf2Url = "https://user:pass@relay.example/?relay_secret=ssrf2-a&Relay_Secret=ssrf2-b&relay%5fsecret=ssrf2-c#relay_secret=ssrf2-d";
  const poolSsrf2 = await rawReqBody(npMut.port, "/api/proxy-pools", auth, "POST",
    { name: "Pool SSRF2", proxyUrl: poolSsrf2Url });
  check("pool POST mask SSRF2 userinfo/multi/encoded/hash persis JS",
    [poolSsrf2.status, poolSsrf2.json.proxyPool.proxyUrl,
     JSON.stringify(poolSsrf2.json).includes("ssrf2-"),
     JSON.stringify(poolSsrf2.json).includes("user:pass")],
    [201, refMaskPool(poolSsrf2Url), false, false]);
  // Type invalid -> http, boolean null dicerminkan.
  const poolNull = await rawReqBody(npMut.port, "/api/proxy-pools", auth, "POST",
    { name: "Pool Null", proxyUrl: "http://proxy.example:8080",
      type: "aneh", isActive: null, strictProxy: null });
  check("pool type invalid+null boolean",
    [poolNull.status, poolNull.json.proxyPool.type,
     poolNull.json.proxyPool.isActive, poolNull.json.proxyPool.strictProxy],
    [201, "http", false, false]);
  // Error deterministik urutan JS.
  for (const [label, body, want] of [
    ["tanpa nama", { prefix: "p" }, "Name is required"],
    ["tanpa prefix", { name: "a" }, "Prefix is required"],
    ["baseUrl spasi", { name: "a", prefix: "p", baseUrl: "   ", type: "aneh" },
      "Only http/https URLs allowed"],
    ["type aneh", { name: "a", prefix: "p", type: "aneh" },
      "Invalid provider node type"],
    ["apiType aneh", { name: "a", prefix: "p", apiType: "embeddings" },
      "Invalid OpenAI compatible API type"],
    ["apiType absen", { name: "a", prefix: "p" },
      "Invalid OpenAI compatible API type"],
  ]) {
    const r = await rawReqBody(npMut.port, "/api/provider-nodes", auth, "POST", body);
    check(`node POST 400 ${label}`, [r.status, r.json], [400, { error: want }]);
  }
  for (const [label, body, want] of [
    ["tanpa nama", {}, "Name is required"],
    ["tanpa proxyUrl", { name: "a" }, "Proxy URL is required"],
  ]) {
    const r = await rawReqBody(npMut.port, "/api/proxy-pools", auth, "POST", body);
    check(`pool POST 400 ${label}`, [r.status, r.json], [400, { error: want }]);
  }
  // Non-lokal: error mendahului SSRF tetap 400 Rust.
  const nonLocalErr = await rawReqBody(npMut.port, "/api/proxy-pools",
    nonLocal, "POST", {});
  check("pool non-lokal tanpa nama 400 Rust",
    [nonLocalErr.status, nonLocalErr.json], [400, { error: "Name is required" }]);
  // JSON rusak -> 500 generik route.
  const nodeMalformed = await rawReqBody(npMut.port, "/api/provider-nodes",
    auth, "POST", "{rusak");
  check("node JSON rusak 500", [nodeMalformed.status, nodeMalformed.json],
    [500, { error: "Failed to create provider node" }]);
  const poolMalformed = await rawReqBody(npMut.port, "/api/proxy-pools",
    auth, "POST", "{rusak");
  check("pool JSON rusak 500", [poolMalformed.status, poolMalformed.json],
    [500, { error: "Failed to create proxy pool" }]);
  // Guard: CSRF sebelum auth, anon 401, CLI token 201.
  const csrfNode = await rawReqBody(npMut.port, "/api/provider-nodes",
    { ...auth, "sec-fetch-site": "cross-site" }, "POST",
    { name: "csrf", prefix: "p", apiType: "chat" });
  check("node CSRF cross-site", [csrfNode.status, csrfNode.json],
    [403, { error: "CSRF: cross-site ditolak" }]);
  const csrfPool = await rawReqBody(npMut.port, "/api/proxy-pools",
    { ...auth, origin: "https://evil.example" }, "POST",
    { name: "csrf", proxyUrl: "http://proxy.example" });
  check("pool CSRF Origin beda", [csrfPool.status, csrfPool.json],
    [403, { error: "CSRF: Origin tidak sama" }]);
  check("pool CSRF sebelum auth",
    (await rawReqBody(npMut.port, "/api/proxy-pools",
      { "sec-fetch-site": "cross-site" }, "POST",
      { name: "csrf", proxyUrl: "x" })).status, 403);
  const anonNode = await rawReqBody(npMut.port, "/api/provider-nodes", {}, "POST",
    { name: "anon", prefix: "p", apiType: "chat" });
  const anonPool = await rawReqBody(npMut.port, "/api/proxy-pools", {}, "POST",
    { name: "anon", proxyUrl: "x" });
  check("node+pool anon 401", [anonNode.status, anonPool.status], [401, 401]);
  const cliNode = await rawReqBody(npMut.port, "/api/provider-nodes",
    { "x-9r-cli-token": CLI_TOKEN }, "POST",
    { name: "Node CLI", prefix: "cli", apiType: "chat" });
  const cliPool = await rawReqBody(npMut.port, "/api/proxy-pools",
    { "x-9r-cli-token": CLI_TOKEN }, "POST",
    { name: "Pool CLI", proxyUrl: "http://proxy.example:3128" });
  check("node+pool CLI token 201", [cliNode.status, cliPool.status], [201, 201]);
  check("node+pool jalur Rust tanpa fallback", fallbackHits, hitsNP);
  // Notify hanya node sukses: A,B,C,D,dup x2,CLI = 7.
  check("node invalidasi hanya sukses",
    [nodeInvalidations.length,
     nodeInvalidations.every((i) => i.payload.type === "provider_node.created")],
    [7, true]);
  // Fallback: bentuk aneh / SSRF non-lokal / URL tak ketat.
  const countsBeforeFallback = [nodeCount(), poolCount()];
  const fallbackCasesNP = [
    ["node kunci asing", "/api/provider-nodes", auth,
      { name: "x", prefix: "p", apiType: "chat", extra: 1 }],
    ["node nama angka", "/api/provider-nodes", auth,
      { name: 123, prefix: "p", apiType: "chat" }],
    ["node body array", "/api/provider-nodes", auth, [1, 2]],
    ["node surrogate", "/api/provider-nodes", auth,
      "{\"name\":\"\\ud800\",\"prefix\":\"p\",\"apiType\":\"chat\"}"],
    ["node kapital", "/API/PROVIDER-NODES", auth,
      { name: "x", prefix: "p", apiType: "chat" }],
    ["node slash", "/api/provider-nodes/", auth,
      { name: "x", prefix: "p", apiType: "chat" }],
    ["node non-lokal baseUrl", "/api/provider-nodes", nonLocal,
      { name: "x", prefix: "p", apiType: "chat",
        baseUrl: "https://api.example/v1" }],
    ["node lokal ftp", "/api/provider-nodes", auth,
      { name: "x", prefix: "p", apiType: "chat", baseUrl: "ftp://api.example/v1" }],
    ["node lokal userinfo", "/api/provider-nodes", auth,
      { name: "x", prefix: "p", apiType: "chat",
        baseUrl: "https://user:pass@api.example/v1" }],
    ["node lokal underscore host", "/api/provider-nodes", auth,
      { name: "x", prefix: "p", apiType: "chat", baseUrl: "https://api_example/v1" }],
    ["node lokal port raksasa", "/api/provider-nodes", auth,
      { name: "x", prefix: "p", apiType: "chat",
        baseUrl: "https://api.example:99999/v1" }],
    ["node nama kepanjangan", "/api/provider-nodes", auth,
      { name: "n".repeat(4001), prefix: "p", apiType: "chat" }],
    ["pool kunci asing", "/api/proxy-pools", auth,
      { name: "x", proxyUrl: "http://proxy.example", extra: 1 }],
    ["pool isActive string", "/api/proxy-pools", auth,
      { name: "x", proxyUrl: "http://proxy.example", isActive: "true" }],
    ["pool non-lokal SSRF Node", "/api/proxy-pools", nonLocal,
      { name: "x", proxyUrl: "https://proxy.example:8080" }],
    ["pool kapital", "/API/PROXY-POOLS", auth,
      { name: "x", proxyUrl: "http://proxy.example" }],
    ["pool slash", "/api/proxy-pools/", auth,
      { name: "x", proxyUrl: "http://proxy.example" }],
  ];
  for (const [label, p, headers, body] of fallbackCasesNP) {
    const r = await rawReqBody(npMut.port, p, headers, "POST", body);
    check(`node+pool fallback ${label}`, r.json?.fallback, true);
  }
  check("node+pool fallback tepat sejumlah kasus",
    fallbackHits, hitsNP + fallbackCasesNP.length);
  check("node+pool fallback DB utuh + nol notify",
    [[nodeCount(), poolCount()], nodeInvalidations.length],
    [countsBeforeFallback, 7]);
  // Klien tidak bisa mencapai endpoint internal lewat sidecar.
  const hitsBeforeInternalNP = fallbackHits;
  const internalNP = await rawReqBody(npMut.port,
    "/api/yur/internal/provider-node-invalidate",
    { "x-yur-internal-token": INVALIDATE_TOKEN }, "POST",
    { v: 1, eventId: "evt-klien-1", type: "provider_node.created",
      id: "x", name: "x", nodeType: "openai-compatible" });
  check("node endpoint internal via sidecar 404",
    [internalNP.status, fallbackHits, nodeInvalidations.length],
    [404, hitsBeforeInternalNP, 7]);
  // requireLogin=false lokal murni boleh create.
  setSettings({ requireLogin: false });
  const localNode = await rawReqBody(npMut.port, "/api/provider-nodes",
    { host: `127.0.0.1:${npMut.port}` }, "POST",
    { name: "Node Lokal", prefix: "lokal", apiType: "chat" });
  const localPool = await rawReqBody(npMut.port, "/api/proxy-pools",
    { host: `127.0.0.1:${npMut.port}` }, "POST",
    { name: "Pool Lokal", proxyUrl: "http://127.0.0.1:8080" });
  check("node+pool requireLogin=false lokal 201",
    [localNode.status, localPool.status], [201, 201]);
  setSettings({ password: "$2a$hash" });
  // Konkurensi: create bersamaan semua 201 id beda.
  const racePools = await Promise.all([
    rawReqBody(npMut.port, "/api/proxy-pools", auth, "POST",
      { name: "Pool Balap 1", proxyUrl: "http://proxy.example:8081" }),
    rawReqBody(npMut.port, "/api/proxy-pools", auth, "POST",
      { name: "Pool Balap 2", proxyUrl: "http://proxy.example:8082" }),
  ]);
  check("pool balapan dua 201 id beda",
    [racePools.map((r) => r.status),
     racePools[0].json.proxyPool.id !== racePools[1].json.proxyPool.id],
    [[201, 201], true]);
  const raceNodes = await Promise.all([
    rawReqBody(npMut.port, "/api/provider-nodes", auth, "POST",
      { name: "Node Balap 1", prefix: "balap", apiType: "chat" }),
    rawReqBody(npMut.port, "/api/provider-nodes", auth, "POST",
      { name: "Node Balap 2", prefix: "balap", apiType: "chat" }),
  ]);
  check("node balapan prefix sama dua 201",
    raceNodes.map((r) => r.status), [201, 201]);
  // GET Rust melihat hasil tulis Rust.
  const nodeList = await rawReq(npMut.port, "/api/provider-nodes", auth);
  check("node GET melihat hasil tulis",
    nodeList.json.nodes.some((n) => n.id === nodeA.json.node.id), true);
  const poolList = await rawReq(npMut.port, "/api/proxy-pools", auth);
  check("pool GET melihat hasil tulis ter-mask",
    poolList.json.proxyPools.find((p) => p.id === poolA.json.proxyPool.id)?.proxyUrl,
    refMaskPool("https://relay.example/?relay_secret=s3cr3t&x=1"));
} finally { npMut.child.kill(); }

// ===== Batch mutasi #5: POST /api/keys create name-only =====
// Konstanta referensi diekstrak dari source JS hidup
// (apiKeysRepo prefix/randomBytes/kolom INSERT/audit,
// machineId salt default) — berubah tanpa port ulang
// Rust = golden merah. Secret tidak pernah dicetak:
// pemeriksaan key/hash selalu boolean/regex.
const apiKeysRepoSrc = fs.readFileSync(
  path.join(repoRoot, "src/lib/db/repos/apiKeysRepo.js"), "utf8");
const machineIdSrc = fs.readFileSync(
  path.join(repoRoot, "src/shared/utils/machineId.js"), "utf8");
const KEY_PREFIX_REF = apiKeysRepoSrc.match(/key: `([^`$]+)\$\{randomBytes\((\d+)\)/);
const KEY_SALT_DEFAULT = machineIdSrc.match(
  /MACHINE_ID_SALT \|\| '([^']+)'/)[1];
const KEY_INSERT_COLS = apiKeysRepoSrc
  .match(/INSERT INTO apiKeys\(([^)]+)\)/)[1]
  .split(",").map((s) => s.trim());
check("keys konstanta source JS (prefix/byte/kolom/audit)",
  [KEY_PREFIX_REF[1], Number(KEY_PREFIX_REF[2]), KEY_INSERT_COLS,
   apiKeysRepoSrc.includes('type: "api_key.created"')],
  ["sk-yur-", 32,
   ["id", "key", "name", "machineId", "isActive", "createdAt",
    "accessRestricted", "accessAllow", "rpmLimit", "tpmLimit",
    "keyHash", "keyPrefix"],
   true]);
const refMachineId = (salt = KEY_SALT_DEFAULT) => createHash("sha256")
  .update("golden-machine" + salt).digest("hex").substring(0, 16);
const keyCount = () =>
  db.prepare("SELECT COUNT(*) AS n FROM apiKeys").get().n;
const keyRowById = (id) =>
  db.prepare("SELECT * FROM apiKeys WHERE id = ?").get(id);
const KEY_FORMAT_RE = new RegExp(
  `^${KEY_PREFIX_REF[1]}[A-Za-z0-9_-]{43}$`);
setSettings({ password: "$2a$hash" });
const keyMut = await startSidecar({
  YUR_API_RUST: "1", YUR_API_RUST_WRITE: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
  YUR_INTERNAL_INVALIDATE_TOKEN: INVALIDATE_TOKEN,
});
try {
  const hitsK5 = fallbackHits;
  const keyA = await rawReqBody(keyMut.port, "/api/keys", auth, "POST",
    { name: "Kunci A" });
  check("keys POST status+vary+no-store",
    [keyA.status, keyA.headers.vary, keyA.headers["cache-control"]],
    [201, "Origin", "no-store"]);
  check("keys POST urutan kunci", Object.keys(keyA.json),
    ["key", "name", "id", "machineId"]);
  check("keys POST format key+id+machineId referensi JS",
    [KEY_FORMAT_RE.test(keyA.json.key || ""),
     /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
       .test(keyA.json.id || ""),
     keyA.json.name, keyA.json.machineId === refMachineId()],
    [true, true, "Kunci A", true]);
  const keyARow = keyRowById(keyA.json.id);
  const keyAHashOk = !!keyARow &&
    createHash("sha256").update(keyA.json.key).digest("hex") === keyARow.keyHash &&
    keyARow.key === `hash:${keyARow.keyHash}`;
  check("keys POST baris DB persis create JS (hash boolean)",
    [keyAHashOk, keyARow.name, keyARow.machineId === refMachineId(),
     keyARow.isActive, keyARow.accessRestricted, keyARow.accessAllow,
     keyARow.rpmLimit, keyARow.tpmLimit, keyARow.keyGroup,
     keyARow.keyTemplate, keyARow.routingRules,
     keyARow.quotaTokenDaily, keyARow.quotaTokenMonthly,
     keyARow.quotaUsdDailyMicro, keyARow.quotaUsdMonthlyMicro,
     keyARow.quotaIdrDaily, keyARow.quotaIdrMonthly,
     keyARow.keyPrefix === keyA.json.key.slice(0, 12),
     keyARow.mustRotate,
     /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(keyARow.createdAt)],
    [true, "Kunci A", true, 1, 0, "[]", null, null, null, null, null,
     null, null, null, null, null, null, true, 0, true]);
  check("keys invalidasi satu + token + tanpa cookie",
    [keyInvalidations.length, keyInvalidations[0]?.token,
     keyInvalidations[0]?.cookie],
    [1, INVALIDATE_TOKEN, null]);
  check("keys invalidasi payload tanpa key/hash",
    [Object.keys(keyInvalidations[0]?.payload || {}),
     keyInvalidations[0]?.payload?.v,
     keyInvalidations[0]?.payload?.type,
     keyInvalidations[0]?.payload?.id,
     keyInvalidations[0]?.payload?.name,
     /^[0-9a-f-]{36}$/.test(keyInvalidations[0]?.payload?.eventId || ""),
     JSON.stringify(keyInvalidations[0]?.payload || {})
       .includes(keyA.json.key),
     JSON.stringify(keyInvalidations[0]?.payload || {})
       .includes(keyARow.keyHash)],
    [["v", "eventId", "type", "id", "name"], 1, "api_key.created",
     keyA.json.id, "Kunci A", true, false, false]);
  // GET Rust melihat hasil tulis, key null, secret tidak keluar.
  const keyList = await rawReq(keyMut.port, "/api/keys", auth);
  const listedA = keyList.json.keys.find((k) => k.id === keyA.json.id);
  const keyListBody = JSON.stringify(keyList.json);
  check("keys GET melihat hasil tulis tanpa secret",
    [listedA?.key, listedA?.name, listedA?.keyPrefix,
     listedA?.mustRotate, listedA?.quotaTokenDaily,
     keyListBody.includes(keyA.json.key),
     keyListBody.includes(keyARow.keyHash),
     keyListBody.includes("keyHash")],
    [null, "Kunci A", keyA.json.key.slice(0, 12), false, null,
     false, false, false]);
  // Nama whitespace verbatim + duplikat nama sah.
  const keyWs = await rawReqBody(keyMut.port, "/api/keys", auth, "POST",
    { name: "   " });
  check("keys nama whitespace verbatim",
    [keyWs.status, keyWs.json.name,
     keyRowById(keyWs.json.id)?.name], [201, "   ", "   "]);
  const dupK1 = await rawReqBody(keyMut.port, "/api/keys", auth, "POST",
    { name: "Kunci A" });
  check("keys duplikat nama 201 key+id beda",
    [dupK1.status, dupK1.json.id !== keyA.json.id,
     dupK1.json.key !== keyA.json.key], [201, true, true]);
  // Error deterministik: name absen/null/"" + JSON rusak.
  for (const [label, body] of [
    ["tanpa nama", {}], ["nama null", { name: null }],
    ["nama kosong", { name: "" }],
  ]) {
    const r = await rawReqBody(keyMut.port, "/api/keys", auth, "POST", body);
    check(`keys POST 400 ${label}`, [r.status, r.json],
      [400, { error: "Name is required" }]);
  }
  const keyMalformed = await rawReqBody(keyMut.port, "/api/keys",
    auth, "POST", "{rusak");
  check("keys JSON rusak 500", [keyMalformed.status, keyMalformed.json],
    [500, { error: "Failed to create key" }]);
  // Guard: CSRF sebelum auth, anon 401, CLI token 201.
  const csrfKey = await rawReqBody(keyMut.port, "/api/keys",
    { ...auth, "sec-fetch-site": "cross-site" }, "POST", { name: "csrf" });
  check("keys CSRF cross-site", [csrfKey.status, csrfKey.json],
    [403, { error: "CSRF: cross-site ditolak" }]);
  const csrfKeyOrigin = await rawReqBody(keyMut.port, "/api/keys",
    { ...auth, origin: "https://evil.example" }, "POST", { name: "csrf" });
  check("keys CSRF Origin beda", [csrfKeyOrigin.status, csrfKeyOrigin.json],
    [403, { error: "CSRF: Origin tidak sama" }]);
  check("keys CSRF sebelum auth",
    (await rawReqBody(keyMut.port, "/api/keys",
      { "sec-fetch-site": "cross-site" }, "POST", { name: "csrf" })).status,
    403);
  check("keys anon 401",
    (await rawReqBody(keyMut.port, "/api/keys", {}, "POST",
      { name: "anon" })).status, 401);
  const cliKey = await rawReqBody(keyMut.port, "/api/keys",
    { "x-9r-cli-token": CLI_TOKEN }, "POST", { name: "Kunci CLI" });
  check("keys CLI token 201", cliKey.status, 201);
  check("keys jalur Rust tanpa fallback", fallbackHits, hitsK5);
  // Notify hanya sukses: A, whitespace, duplikat, CLI = 4.
  check("keys invalidasi hanya sukses",
    [keyInvalidations.length,
     keyInvalidations.every((i) => i.payload.type === "api_key.created")],
    [4, true]);
  // Fallback: patch/kuota/tipe aneh/varian path/nama panjang.
  const countBeforeFallbackK = keyCount();
  const fallbackCasesK = [
    ["kuota budget-per-key", "/api/keys", { name: "x", quotaTokenDaily: 100 }],
    ["kuota null", "/api/keys", { name: "x", quotaUsdDailyMicro: null }],
    ["keyGroup", "/api/keys", { name: "x", keyGroup: "g" }],
    ["keyTemplate", "/api/keys", { name: "x", keyTemplate: "t" }],
    ["routingRules", "/api/keys", { name: "x", routingRules: {} }],
    ["access", "/api/keys", { name: "x", access: { restricted: true, allow: [] } }],
    ["resetQuotaUsage", "/api/keys", { name: "x", resetQuotaUsage: true }],
    ["rpmLimit", "/api/keys", { name: "x", rpmLimit: 60 }],
    ["kunci asing", "/api/keys", { name: "x", extra: 1 }],
    ["nama angka", "/api/keys", { name: 123 }],
    ["nama boolean", "/api/keys", { name: true }],
    ["nama objek", "/api/keys", { name: {} }],
    ["body array", "/api/keys", [1, 2]],
    ["surrogate", "/api/keys", "{\"name\":\"\\ud800\"}"],
    ["kapital", "/API/KEYS", { name: "x" }],
    ["slash", "/api/keys/", { name: "x" }],
    ["nama kepanjangan", "/api/keys", { name: "n".repeat(4001) }],
  ];
  for (const [label, p, body] of fallbackCasesK) {
    const r = await rawReqBody(keyMut.port, p, auth, "POST", body);
    check(`keys fallback ${label}`, r.json?.fallback, true);
  }
  check("keys fallback tepat sejumlah kasus",
    fallbackHits, hitsK5 + fallbackCasesK.length);
  check("keys fallback DB utuh + nol notify",
    [keyCount(), keyInvalidations.length], [countBeforeFallbackK, 4]);
  // Klien tidak bisa mencapai endpoint internal lewat sidecar.
  const hitsBeforeInternalK = fallbackHits;
  const internalK = await rawReqBody(keyMut.port,
    "/api/yur/internal/api-key-invalidate",
    { "x-yur-internal-token": INVALIDATE_TOKEN }, "POST",
    { v: 1, eventId: "evt-klien-1", type: "api_key.created",
      id: "x", name: "x" });
  check("keys endpoint internal via sidecar 404",
    [internalK.status, fallbackHits, keyInvalidations.length],
    [404, hitsBeforeInternalK, 4]);
  // machine-id hilang: fallback Node, Rust tidak membuat file.
  const machineIdPath = path.join(dataDir, "machine-id");
  fs.renameSync(machineIdPath, machineIdPath + ".bak");
  try {
    const noMachine = await rawReqBody(keyMut.port, "/api/keys", auth,
      "POST", { name: "tanpa-machine" });
    check("keys machine-id hilang fallback + file tidak dibuat",
      [noMachine.json?.fallback, fs.existsSync(machineIdPath)],
      [true, false]);
  } finally {
    fs.renameSync(machineIdPath + ".bak", machineIdPath);
  }
  // requireLogin=false lokal murni boleh create.
  setSettings({ requireLogin: false });
  const localKey = await rawReqBody(keyMut.port, "/api/keys",
    { host: `127.0.0.1:${keyMut.port}` }, "POST", { name: "Kunci Lokal" });
  check("keys requireLogin=false lokal 201", localKey.status, 201);
  setSettings({ password: "$2a$hash" });
  // Konkurensi: dua create bersamaan 201 id+key beda.
  const raceKeys = await Promise.all([
    rawReqBody(keyMut.port, "/api/keys", auth, "POST", { name: "Balap 1" }),
    rawReqBody(keyMut.port, "/api/keys", auth, "POST", { name: "Balap 2" }),
  ]);
  check("keys balapan dua 201 id+key beda",
    [raceKeys.map((r) => r.status),
     raceKeys[0].json.id !== raceKeys[1].json.id,
     raceKeys[0].json.key !== raceKeys[1].json.key],
    [[201, 201], true, true]);
} finally { keyMut.child.kill(); }

// Salt kustom: machineId mengikuti MACHINE_ID_SALT persis JS;
// salt kosong = default (cermin || JS).
for (const [label, salt, wantSalt] of [
  ["kustom", "salt-kustom-golden", "salt-kustom-golden"],
  ["kosong=default", "", KEY_SALT_DEFAULT],
]) {
  const saltMut = await startSidecar({
    YUR_API_RUST: "1", YUR_API_RUST_WRITE: "1", DATA_DIR: dataDir,
    YUR_VERSION: "1.13.4", YUR_INTERNAL_INVALIDATE_TOKEN: INVALIDATE_TOKEN,
    MACHINE_ID_SALT: salt,
  });
  try {
    const r = await rawReqBody(saltMut.port, "/api/keys", auth, "POST",
      { name: `Kunci Salt ${label}` });
    check(`keys salt ${label} machineId referensi`,
      [r.status, r.json.machineId === refMachineId(wantSalt)],
      [201, true]);
  } finally { saltMut.child.kill(); }
}

// ===== Batch mutasi #6: POST /api/providers create apikey =====
// Konstanta referensi diekstrak dari source JS hidup
// (route error, connectionsRepo audit/konflik, connCrypto
// envelope) — berubah tanpa port ulang Rust = golden
// merah. Secret tidak pernah dicetak: pemeriksaan apiKey
// selalu boolean hasil dekripsi referensi JS.
const providersRouteSrc = fs.readFileSync(
  path.join(repoRoot, "src/app/api/providers/route.js"), "utf8");
const connectionsRepoSrc = fs.readFileSync(
  path.join(repoRoot, "src/lib/db/repos/connectionsRepo.js"), "utf8");
const connCryptoSrc = fs.readFileSync(
  path.join(repoRoot, "src/lib/yur/connCrypto.js"), "utf8");
check("providers konstanta source JS (error/audit/konflik/envelope)",
  [providersRouteSrc.includes('{ error: "Invalid provider" }'),
   providersRouteSrc.includes('"API Key"'),
   providersRouteSrc.includes('{ error: "Failed to create provider" }'),
   connectionsRepoSrc.includes('type: "connection.saved"'),
   connectionsRepoSrc.includes('err.code = "PROVIDER_NAME_CONFLICT"'),
   connectionsRepoSrc.includes("Pass allowOverwrite: true to replace it."),
   connCryptoSrc.includes("CONN_ENVELOPE_VERSION = 1"),
   connCryptoSrc.includes("const SALT_LEN = 16"),
   connCryptoSrc.includes("const IV_LEN = 12"),
   connCryptoSrc.includes("yurrouter-conn-v1:")],
  [true, true, true, true, true, true, true, true, true, true]);
const connCount = () =>
  db.prepare("SELECT COUNT(*) AS n FROM providerConnections").get().n;
const connRowById = (id) =>
  db.prepare("SELECT * FROM providerConnections WHERE id = ?").get(id);
// Boolean saja: nilai secret tidak masuk check/log.
const connSecretOk = (row, secret, masterSecret = MASTER_SECRET) =>
  !!row && refDecrypt(JSON.parse(row.data), row.id, masterSecret)
    .data.apiKey === secret;
setSettings({ password: "$2a$hash" });
const provMut = await startSidecar({
  YUR_API_RUST: "1", YUR_API_RUST_WRITE: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
  YUR_INTERNAL_INVALIDATE_TOKEN: INVALIDATE_TOKEN,
});
try {
  const hitsP6 = fallbackHits;
  const SECRET_A = "sk-golden-provider-a-0123456789";
  const connA = await rawReqBody(provMut.port, "/api/providers", auth, "POST",
    { provider: "anthropic", name: "Kunci A", apiKey: SECRET_A,
      priority: 1, proxyPoolId: null, testStatus: "unknown" });
  check("providers POST status+vary", [connA.status, connA.headers.vary],
    [201, "Origin"]);
  check("providers POST urutan kunci connection",
    Object.keys(connA.json.connection || {}),
    ["id", "provider", "authType", "name", "priority", "isActive",
     "createdAt", "updatedAt", "testStatus", "providerSpecificData"]);
  check("providers POST respons persis tanpa apiKey",
    [connA.json.connection?.provider, connA.json.connection?.authType,
     connA.json.connection?.name, connA.json.connection?.priority,
     connA.json.connection?.isActive, connA.json.connection?.testStatus,
     connA.json.connection?.providerSpecificData,
     connA.json.connection?.createdAt === connA.json.connection?.updatedAt,
     /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
       .test(connA.json.connection?.id || ""),
     JSON.stringify(connA.json).includes(SECRET_A),
     "apiKey" in (connA.json.connection || {})],
    ["anthropic", "apikey", "Kunci A", 1, true, "unknown",
     { connectionProxyEnabled: false, connectionProxyUrl: "",
       connectionNoProxy: "" },
     true, true, false, false]);
  const connARow = connRowById(connA.json.connection.id);
  const connAData = JSON.parse(connARow.data);
  check("providers POST baris DB persis create JS (secret boolean)",
    [connARow.provider, connARow.authType, connARow.name, connARow.email,
     connARow.priority, connARow.isActive,
     connARow.createdAt === connA.json.connection.createdAt,
     Object.keys(connAData), connAData.testStatus,
     connAData.providerSpecificData,
     Object.keys(connAData._yurEnc || {}), connAData._yurEnc?.v,
     Buffer.from(connAData._yurEnc?.salt || "", "base64").length,
     Buffer.from(connAData._yurEnc?.iv || "", "base64").length,
     Buffer.from(connAData._yurEnc?.tag || "", "base64").length,
     connSecretOk(connARow, SECRET_A),
     connARow.data.includes(SECRET_A)],
    ["anthropic", "apikey", "Kunci A", null, 1, 1, true,
     ["testStatus", "providerSpecificData", "_yurEnc"], "unknown",
     { connectionProxyEnabled: false, connectionNoProxy: "" },
     ["v", "salt", "iv", "tag", "data"], 1, 16, 12, 16, true, false]);
  check("providers invalidasi satu + token + tanpa cookie",
    [connectionInvalidations.length, connectionInvalidations[0]?.token,
     connectionInvalidations[0]?.cookie],
    [1, INVALIDATE_TOKEN, null]);
  check("providers invalidasi payload tanpa secret",
    [Object.keys(connectionInvalidations[0]?.payload || {}),
     connectionInvalidations[0]?.payload?.v,
     connectionInvalidations[0]?.payload?.type,
     connectionInvalidations[0]?.payload?.id,
     connectionInvalidations[0]?.payload?.provider,
     connectionInvalidations[0]?.payload?.authType,
     /^[0-9a-f-]{36}$/.test(connectionInvalidations[0]?.payload?.eventId || ""),
     JSON.stringify(connectionInvalidations[0]?.payload || {}).includes(SECRET_A)],
    [["v", "eventId", "type", "id", "provider", "authType"], 1,
     "connection.saved", connA.json.connection.id, "anthropic", "apikey",
     true, false]);
  // GET Rust melihat hasil tulis encrypted, secret tidak keluar.
  const provList = await rawReq(provMut.port, "/api/providers", auth);
  const listedA = provList.json.connections
    .find((c) => c.id === connA.json.connection.id);
  const provListBody = JSON.stringify(provList.json);
  check("providers GET melihat hasil tulis encrypted tanpa secret",
    [listedA?.name, listedA?.encryptionState, listedA?.testStatus,
     listedA?.providerSpecificData,
     provListBody.includes(SECRET_A), provListBody.includes("_yurEnc")],
    ["Kunci A", "encrypted", "unknown",
     { connectionProxyEnabled: false, connectionNoProxy: "" },
     false, false]);
  // Varian sukses: display name, whitespace verbatim,
  // priority/testStatus, falsy, __none__/PSD {}, freeTier,
  // dual-auth oauth+apikey.
  const variants = [
    ["display name", { provider: "openai", apiKey: "sk-golden-b" },
     "OpenAI", 1, "unknown"],
    ["whitespace verbatim",
     { provider: "anthropic", name: "   ", apiKey: "sk-golden-c" },
     "   ", 1, "unknown"],
    ["priority+active",
     { provider: "anthropic", name: "Prioritas", apiKey: "sk-golden-d",
       priority: 7, testStatus: "active" }, "Prioritas", 7, "active"],
    ["falsy priority/testStatus",
     { provider: "anthropic", name: "Falsy", apiKey: "sk-golden-e",
       priority: 0, testStatus: "" }, "Falsy", 1, "unknown"],
    ["none+psd kosong",
     { provider: "anthropic", name: "None Pool", apiKey: "sk-golden-f",
       proxyPoolId: "__none__", providerSpecificData: {} },
     "None Pool", 1, "unknown"],
    ["freeTier", { provider: "openrouter", name: "OR", apiKey: "sk-golden-g" },
     "OR", 1, "unknown"],
    ["dual-auth", { provider: "xai", name: "XAI", apiKey: "sk-golden-h" },
     "XAI", 1, "unknown"],
  ];
  for (const [label, body, wantName, wantPriority, wantStatus] of variants) {
    const r = await rawReqBody(provMut.port, "/api/providers", auth, "POST", body);
    check(`providers POST varian ${label}`,
      [r.status, r.json.connection?.name, r.json.connection?.priority,
       r.json.connection?.testStatus,
       connSecretOk(connRowById(r.json.connection?.id), body.apiKey)],
      [201, wantName, wantPriority, wantStatus, true]);
  }
  // Konflik nama: 409 persis, DB utuh, nol notify tambahan.
  const countBeforeConflict = connCount();
  const notifyBeforeConflict = connectionInvalidations.length;
  const conflict = await rawReqBody(provMut.port, "/api/providers", auth,
    "POST", { provider: "anthropic", name: "Kunci A", apiKey: "sk-lain" });
  check("providers konflik 409 persis",
    [conflict.status, Object.keys(conflict.json), conflict.json],
    [409, ["error", "code", "existingId", "existingName"],
     { error: "A connection named \"Kunci A\" already exists for provider " +
         "\"anthropic\". Pass allowOverwrite: true to replace it.",
       code: "PROVIDER_NAME_CONFLICT",
       existingId: connA.json.connection.id, existingName: "Kunci A" }]);
  check("providers konflik DB utuh + nol notify + secret lama utuh",
    [connCount(), connectionInvalidations.length,
     connSecretOk(connRowById(connA.json.connection.id), SECRET_A)],
    [countBeforeConflict, notifyBeforeConflict, true]);
  const sameNameOther = await rawReqBody(provMut.port, "/api/providers",
    auth, "POST",
    { provider: "openrouter", name: "Kunci A", apiKey: "sk-golden-i" });
  check("providers nama sama provider beda 201", sameNameOther.status, 201);
  // Error deterministik: provider/apiKey absen + JSON rusak.
  for (const [label, body, want] of [
    ["tanpa provider", { apiKey: "k" }, "Invalid provider"],
    ["provider null", { provider: null, apiKey: "k" }, "Invalid provider"],
    ["provider kosong", { provider: "", apiKey: "k" }, "Invalid provider"],
    ["tanpa apiKey", { provider: "anthropic", name: "x" }, "API Key is required"],
    ["apiKey null", { provider: "anthropic", apiKey: null }, "API Key is required"],
    ["apiKey kosong", { provider: "anthropic", apiKey: "" }, "API Key is required"],
  ]) {
    const r = await rawReqBody(provMut.port, "/api/providers", auth, "POST", body);
    check(`providers POST 400 ${label}`, [r.status, r.json],
      [400, { error: want }]);
  }
  const provMalformed = await rawReqBody(provMut.port, "/api/providers",
    auth, "POST", "{rusak");
  check("providers JSON rusak 500", [provMalformed.status, provMalformed.json],
    [500, { error: "Failed to create provider" }]);
  // Guard: CSRF sebelum auth, anon 401, CLI token 201.
  const csrfProv = await rawReqBody(provMut.port, "/api/providers",
    { ...auth, "sec-fetch-site": "cross-site" }, "POST",
    { provider: "anthropic", name: "csrf", apiKey: "k" });
  check("providers CSRF cross-site", [csrfProv.status, csrfProv.json],
    [403, { error: "CSRF: cross-site ditolak" }]);
  const csrfProvOrigin = await rawReqBody(provMut.port, "/api/providers",
    { ...auth, origin: "https://evil.example" }, "POST",
    { provider: "anthropic", name: "csrf", apiKey: "k" });
  check("providers CSRF Origin beda", [csrfProvOrigin.status, csrfProvOrigin.json],
    [403, { error: "CSRF: Origin tidak sama" }]);
  check("providers CSRF sebelum auth",
    (await rawReqBody(provMut.port, "/api/providers",
      { "sec-fetch-site": "cross-site" }, "POST",
      { provider: "anthropic", apiKey: "k" })).status, 403);
  check("providers anon 401",
    (await rawReqBody(provMut.port, "/api/providers", {}, "POST",
      { provider: "anthropic", apiKey: "k" })).status, 401);
  const cliProv = await rawReqBody(provMut.port, "/api/providers",
    { "x-9r-cli-token": CLI_TOKEN }, "POST",
    { provider: "anthropic", name: "CLI Conn", apiKey: "sk-golden-cli" });
  check("providers CLI token 201", cliProv.status, 201);
  const queryProv = await rawReqBody(provMut.port, "/api/providers?catalog=1",
    auth, "POST",
    { provider: "anthropic", name: "Query Conn", apiKey: "sk-golden-query" });
  check("providers query diabaikan route JS 201", queryProv.status, 201);
  check("providers jalur Rust tanpa fallback", fallbackHits, hitsP6);
  // Fallback: di luar subset aman, DB utuh, nol notify.
  const countBeforeFallbackP = connCount();
  const notifyBeforeFallbackP = connectionInvalidations.length;
  const fallbackCasesP = [
    ["displayName", "/api/providers",
     { provider: "anthropic", apiKey: "k", displayName: "x" }],
    ["defaultModel", "/api/providers",
     { provider: "anthropic", apiKey: "k", defaultModel: "m" }],
    ["id overwrite", "/api/providers",
     { provider: "anthropic", apiKey: "k", id: "c1" }],
    ["allowOverwrite", "/api/providers",
     { provider: "anthropic", apiKey: "k", allowOverwrite: true }],
    ["connectionProxy", "/api/providers",
     { provider: "anthropic", apiKey: "k", connectionProxyEnabled: true }],
    ["psd tak kosong", "/api/providers",
     { provider: "anthropic", apiKey: "k",
       providerSpecificData: { region: "us" } }],
    ["proxyPoolId terisi", "/api/providers",
     { provider: "anthropic", apiKey: "k", proxyPoolId: "p1" }],
    ["provider nama display", "/api/providers",
     { provider: "Anthropic", apiKey: "k" }],
    ["provider spasi", "/api/providers",
     { provider: " anthropic ", apiKey: "k" }],
    ["kompatibel", "/api/providers",
     { provider: "openai-compatible-n1", apiKey: "k" }],
    ["webCookie", "/api/providers", { provider: "grok-web", apiKey: "k" }],
    ["oauth saja", "/api/providers", { provider: "codex", apiKey: "k" }],
    ["ollama-local", "/api/providers",
     { provider: "ollama-local", apiKey: "k" }],
    ["bedrock", "/api/providers", { provider: "bedrock", apiKey: "k" }],
    ["tak dikenal", "/api/providers",
     { provider: "tidak-ada", apiKey: "k" }],
    ["apiKey angka", "/api/providers",
     { provider: "anthropic", apiKey: 123 }],
    ["name angka", "/api/providers",
     { provider: "anthropic", apiKey: "k", name: 123 }],
    ["priority float", "/api/providers",
     { provider: "anthropic", apiKey: "k", priority: 1.5 }],
    ["testStatus angka", "/api/providers",
     { provider: "anthropic", apiKey: "k", testStatus: 5 }],
    ["body array", "/api/providers", [1, 2]],
    ["surrogate", "/api/providers",
     "{\"provider\":\"anthropic\",\"apiKey\":\"\\ud800\"}"],
    ["kapital", "/API/PROVIDERS", { provider: "anthropic", apiKey: "k" }],
    ["slash", "/api/providers/", { provider: "anthropic", apiKey: "k" }],
  ];
  for (const [label, p, body] of fallbackCasesP) {
    const r = await rawReqBody(provMut.port, p, auth, "POST", body);
    check(`providers fallback ${label}`, r.json?.fallback, true);
  }
  check("providers fallback tepat sejumlah kasus",
    fallbackHits, hitsP6 + fallbackCasesP.length);
  check("providers fallback DB utuh + nol notify",
    [connCount(), connectionInvalidations.length],
    [countBeforeFallbackP, notifyBeforeFallbackP]);
  // Klien tidak bisa mencapai endpoint internal lewat sidecar.
  const hitsBeforeInternalP = fallbackHits;
  const internalP = await rawReqBody(provMut.port,
    "/api/yur/internal/connection-invalidate",
    { "x-yur-internal-token": INVALIDATE_TOKEN }, "POST",
    { v: 1, eventId: "evt-klien-1", type: "connection.saved",
      id: "x", provider: "anthropic", authType: "apikey" });
  check("providers endpoint internal via sidecar 404",
    [internalP.status, fallbackHits, connectionInvalidations.length],
    [404, hitsBeforeInternalP, notifyBeforeFallbackP]);
  // Master secret hilang: konflik tetap 409 (sebelum master
  // disentuh), create baru fallback, Rust tidak membuat file.
  const masterPath = path.join(dataDir, "yur-master-secret");
  fs.renameSync(masterPath, masterPath + ".bak");
  try {
    const conflictNoMaster = await rawReqBody(provMut.port, "/api/providers",
      auth, "POST",
      { provider: "anthropic", name: "Kunci A", apiKey: "sk-lain" });
    check("providers konflik tanpa master tetap 409",
      conflictNoMaster.status, 409);
    const noMaster = await rawReqBody(provMut.port, "/api/providers", auth,
      "POST", { provider: "anthropic", name: "Tanpa Master", apiKey: "k" });
    check("providers master hilang fallback + file tidak dibuat",
      [noMaster.json?.fallback, fs.existsSync(masterPath)], [true, false]);
  } finally {
    fs.renameSync(masterPath + ".bak", masterPath);
  }
  // requireLogin=false lokal murni boleh create.
  setSettings({ requireLogin: false });
  const localProv = await rawReqBody(provMut.port, "/api/providers",
    { host: `127.0.0.1:${provMut.port}` }, "POST",
    { provider: "anthropic", name: "Lokal Conn", apiKey: "sk-golden-lokal" });
  check("providers requireLogin=false lokal 201", localProv.status, 201);
  setSettings({ password: "$2a$hash" });
  // Konkurensi: nama beda dua 201; nama sama satu 201 satu 409.
  const raceProv = await Promise.all([
    rawReqBody(provMut.port, "/api/providers", auth, "POST",
      { provider: "anthropic", name: "Balap 1", apiKey: "sk-balap-1" }),
    rawReqBody(provMut.port, "/api/providers", auth, "POST",
      { provider: "anthropic", name: "Balap 2", apiKey: "sk-balap-2" }),
  ]);
  check("providers balapan nama beda dua 201 id beda",
    [raceProv.map((r) => r.status),
     raceProv[0].json.connection.id !== raceProv[1].json.connection.id],
    [[201, 201], true]);
  const countBeforeRaceSame = connCount();
  const raceSame = await Promise.all([
    rawReqBody(provMut.port, "/api/providers", auth, "POST",
      { provider: "anthropic", name: "Balap Sama", apiKey: "sk-balap-3" }),
    rawReqBody(provMut.port, "/api/providers", auth, "POST",
      { provider: "anthropic", name: "Balap Sama", apiKey: "sk-balap-4" }),
  ]);
  check("providers balapan nama sama satu 201 satu 409 satu baris",
    [raceSame.map((r) => r.status).sort(), connCount()],
    [[201, 409], countBeforeRaceSame + 1]);
} finally { provMut.child.kill(); }

// Env master kustom sah: envelope terikat secret env itu;
// env pendek: fallback Node (JS yang melempar 500).
const ENV_MASTER = "golden-env-master-0123456789abcdef0123456789";
const envProv = await startSidecar({
  YUR_API_RUST: "1", YUR_API_RUST_WRITE: "1", DATA_DIR: dataDir,
  YUR_VERSION: "1.13.4", YUR_INTERNAL_INVALIDATE_TOKEN: INVALIDATE_TOKEN,
  YUR_MASTER_SECRET: ENV_MASTER,
});
try {
  const r = await rawReqBody(envProv.port, "/api/providers", auth, "POST",
    { provider: "anthropic", name: "Env Master", apiKey: "sk-golden-env" });
  check("providers env master kustom 201 + dekripsi boolean secret env",
    [r.status,
     connSecretOk(connRowById(r.json.connection?.id), "sk-golden-env", ENV_MASTER)],
    [201, true]);
  const list = await rawReq(envProv.port, "/api/providers", auth);
  check("providers env master GET encrypted",
    list.json.connections.find((c) => c.id === r.json.connection.id)
      ?.encryptionState, "encrypted");
} finally { envProv.child.kill(); }
const shortProv = await startSidecar({
  YUR_API_RUST: "1", YUR_API_RUST_WRITE: "1", DATA_DIR: dataDir,
  YUR_VERSION: "1.13.4", YUR_INTERNAL_INVALIDATE_TOKEN: INVALIDATE_TOKEN,
  YUR_MASTER_SECRET: "pendek",
});
try {
  const countShort = connCount();
  const r = await rawReqBody(shortProv.port, "/api/providers", auth, "POST",
    { provider: "anthropic", name: "Master Pendek", apiKey: "k" });
  check("providers env master pendek fallback + DB utuh",
    [r.json?.fallback, connCount()], [true, countShort]);
} finally { shortProv.child.kill(); }


// ===== Batch API #7: models alias/disabled kv murni =====
// Konstanta referensi diekstrak dari source JS hidup
// (route error, scope repo) — berubah tanpa port ulang
// Rust = golden merah. Referensi getAll/getDisabledModels
// JS hidup atas DB yang sama (urutan kunci objek JS,
// parseJson fallback).
const aliasRouteSrc = fs.readFileSync(
  path.join(repoRoot, "src/app/api/models/alias/route.js"), "utf8");
const disabledRouteSrc = fs.readFileSync(
  path.join(repoRoot, "src/app/api/models/disabled/route.js"), "utf8");
const aliasRepoSrc = fs.readFileSync(
  path.join(repoRoot, "src/lib/db/repos/aliasRepo.js"), "utf8");
const disabledRepoSrc = fs.readFileSync(
  path.join(repoRoot, "src/lib/db/repos/disabledModelsRepo.js"), "utf8");
const allowlistSrc = fs.readFileSync(
  path.join(repoRoot, "src/shared/utils/modelAllowlist.js"), "utf8");
check("models konstanta source JS (error/scope)",
  [aliasRouteSrc.includes('{ error: "Model and alias required" }'),
   aliasRouteSrc.includes('{ error: "Alias required" }'),
   aliasRouteSrc.includes('{ error: "Failed to update alias" }'),
   aliasRouteSrc.includes('{ error: "Failed to delete alias" }'),
   disabledRouteSrc.includes(
     '{ error: "providerAlias must be a non-empty string" }'),
   disabledRouteSrc.includes('{ error: "providerAlias required" }'),
   disabledRouteSrc.includes('{ error: "id must be non-empty" }'),
   disabledRouteSrc.includes(
     'checked.error.replace("enabledModels", "ids")'),
   allowlistSrc.includes(
     '"enabledModels must be an array of model id strings"'),
   allowlistSrc.includes(
     '"enabledModels must contain at most 500 entries"'),
   allowlistSrc.includes(
     '"enabledModels entries must be non-empty strings"'),
   disabledRouteSrc.includes('{ error: "Failed to disable models" }'),
   disabledRouteSrc.includes('{ error: "Failed to enable models" }'),
   aliasRepoSrc.includes('makeKv("modelAliases")'),
   disabledRepoSrc.includes('const SCOPE = "disabledModels"'),
   disabledRepoSrc.includes("new Set([...current, ...ids])")],
  [true, true, true, true, true, true, true, true, true, true,
   true, true, true, true, true, true]);
const kvRow = (scope, key) =>
  db.prepare("SELECT value FROM kv WHERE scope = ? AND key = ?").get(scope, key)?.value;
const kvCount = (scope) =>
  db.prepare("SELECT COUNT(*) AS n FROM kv WHERE scope = ?").get(scope).n;
function refKvObject(scope, fallback) {
  const out = {};
  for (const r of db.prepare("SELECT key, value FROM kv WHERE scope = ?").all(scope)) {
    try { out[r.key] = JSON.parse(r.value); } catch { out[r.key] = fallback; }
  }
  return out;
}
const notifyTotals = () => [invalidations.length, settingsInvalidations.length,
  nodeInvalidations.length, keyInvalidations.length, connectionInvalidations.length,
  pricingInvalidations.length, modelsInvalidations.length];
setSettings({ password: "$2a$hash" });
db.exec(`INSERT INTO kv VALUES
  ('modelAliases', 'b-alias', '"prov/model-b"'),
  ('modelAliases', '10', '"prov/model-10"'),
  ('modelAliases', 'a-alias', '"prov/model-a"'),
  ('modelAliases', '2', '"prov/model-2"'),
  ('disabledModels', 'prov-b', '["m1","m2"]'),
  ('disabledModels', 'prov-a', '[]')`);
const modelsMut = await startSidecar({
  YUR_API_RUST: "1", YUR_API_RUST_WRITE: "1", DATA_DIR: dataDir,
  YUR_VERSION: "1.13.4", YUR_INTERNAL_INVALIDATE_TOKEN: INVALIDATE_TOKEN,
});
try {
  const hitsM7 = fallbackHits;
  const notifyM7 = notifyTotals();
  // GET alias: urutan kunci integer-like JS persis referensi.
  const getAlias = await rawReq(modelsMut.port, "/api/models/alias", auth);
  check("models GET alias status+vary", [getAlias.status, getAlias.headers.vary],
    [200, "Origin"]);
  check("models GET alias persis referensi JS hidup",
    [Object.keys(getAlias.json.aliases), getAlias.json],
    [Object.keys(refKvObject("modelAliases", null)),
     { aliases: refKvObject("modelAliases", null) }]);
  check("models GET alias anon 401",
    (await rawReq(modelsMut.port, "/api/models/alias", {})).status, 401);
  // GET disabled: semua + per-provider + tak dikenal + kosong.
  const getDisabled = await rawReq(modelsMut.port, "/api/models/disabled", auth);
  check("models GET disabled persis referensi JS hidup",
    [Object.keys(getDisabled.json.disabled), getDisabled.json],
    [Object.keys(refKvObject("disabledModels", [])),
     { disabled: refKvObject("disabledModels", []) }]);
  check("models GET disabled per-provider",
    (await rawReq(modelsMut.port,
      "/api/models/disabled?providerAlias=prov-b", auth)).json,
    { ids: ["m1", "m2"] });
  check("models GET disabled provider tak dikenal + kosong=semua",
    [(await rawReq(modelsMut.port,
       "/api/models/disabled?providerAlias=tidak-ada", auth)).json,
     (await rawReq(modelsMut.port,
       "/api/models/disabled?providerAlias=", auth)).json],
    [{ ids: [] }, { disabled: refKvObject("disabledModels", []) }]);
  check("models GET disabled nilai pertama menang + plus=spasi",
    (await rawReq(modelsMut.port,
      "/api/models/disabled?providerAlias=prov-b&providerAlias=prov-a", auth)).json,
    { ids: ["m1", "m2"] });
  check("models GET disabled warisan tanpa baris ids kosong",
    [(await rawReq(modelsMut.port,
       "/api/models/disabled?providerAlias=toString", auth)).json,
     (await rawReq(modelsMut.port,
       "/api/models/disabled?providerAlias=constructor", auth)).json,
     (await rawReq(modelsMut.port,
       "/api/models/disabled?providerAlias=%20%20", auth)).json],
    [{ ids: [] }, { ids: [] },
     { disabled: refKvObject("disabledModels", []) }]);
  // PUT alias baru + timpa + whitespace verbatim + query diabaikan.
  const putAlias = await rawReqBody(modelsMut.port, "/api/models/alias?x=1",
    auth, "PUT", { model: "prov/model-baru", alias: "baru" });
  check("models PUT alias respons urutan kunci persis",
    [putAlias.status, Object.keys(putAlias.json), putAlias.json,
     kvRow("modelAliases", "baru")],
    [200, ["success", "model", "alias"],
     { success: true, model: "prov/model-baru", alias: "baru" },
     '"prov/model-baru"']);
  const putTimpa = await rawReqBody(modelsMut.port, "/api/models/alias",
    auth, "PUT", { model: "prov/model-timpa", alias: "baru" });
  check("models PUT alias timpa satu baris",
    [putTimpa.status, kvRow("modelAliases", "baru"), kvCount("modelAliases")],
    [200, '"prov/model-timpa"', 5]);
  const putSpasi = await rawReqBody(modelsMut.port, "/api/models/alias",
    auth, "PUT", { model: "  m  ", alias: " spasi " });
  check("models PUT alias whitespace verbatim",
    [putSpasi.status, kvRow("modelAliases", " spasi ")],
    [200, '"  m  "']);
  const getAlias2 = await rawReq(modelsMut.port, "/api/models/alias", auth);
  check("models GET alias melihat hasil tulis",
    getAlias2.json.aliases.baru, "prov/model-timpa");
  // 400 deterministik PUT + JSON rusak 500.
  for (const [label, body] of [
    ["kosong", {}], ["tanpa alias", { model: "m" }],
    ["model kosong", { model: "", alias: "a" }],
    ["alias null", { model: "m", alias: null }],
    ["model false", { model: false, alias: "a" }],
    ["alias 0", { model: "m", alias: 0 }],
    ["model angka alias kosong", { model: 123, alias: "" }],
  ]) {
    const r = await rawReqBody(modelsMut.port, "/api/models/alias",
      auth, "PUT", body);
    check(`models PUT alias 400 ${label}`, [r.status, r.json],
      [400, { error: "Model and alias required" }]);
  }
  const aliasMalformed = await rawReqBody(modelsMut.port,
    "/api/models/alias", auth, "PUT", "{rusak");
  check("models PUT alias JSON rusak 500",
    [aliasMalformed.status, aliasMalformed.json],
    [500, { error: "Failed to update alias" }]);
  // DELETE alias: ada, idempoten, query absen/kosong 400.
  const delAlias = await rawReqBody(modelsMut.port,
    "/api/models/alias?alias=baru", auth, "DELETE", "body-diabaikan");
  check("models DELETE alias + body diabaikan",
    [delAlias.status, delAlias.json, kvRow("modelAliases", "baru")],
    [200, { success: true }, undefined]);
  check("models DELETE alias idempoten",
    (await rawReqBody(modelsMut.port, "/api/models/alias?alias=baru",
      auth, "DELETE", "")).status, 200);
  for (const [label, p] of [["absen", "/api/models/alias"],
      ["kosong", "/api/models/alias?alias="]]) {
    const r = await rawReqBody(modelsMut.port, p, auth, "DELETE", "");
    check(`models DELETE alias 400 ${label}`, [r.status, r.json],
      [400, { error: "Alias required" }]);
  }
  // POST disabled: merge dedupe, ids kosong baris [], utuh.
  const postDisabled = await rawReqBody(modelsMut.port,
    "/api/models/disabled", auth, "POST",
    { providerAlias: "prov-b", ids: ["m2", "m3", "m3"] });
  check("models POST disabled merge dedupe urutan pertama",
    [postDisabled.status, postDisabled.json, kvRow("disabledModels", "prov-b")],
    [200, { success: true }, '["m1","m2","m3"]']);
  const postKosong = await rawReqBody(modelsMut.port,
    "/api/models/disabled", auth, "POST",
    { providerAlias: "prov-kosong", ids: [] });
  check("models POST disabled ids kosong membuat baris []",
    [postKosong.status, kvRow("disabledModels", "prov-kosong")],
    [200, "[]"]);
  const postUtuh = await rawReqBody(modelsMut.port,
    "/api/models/disabled", auth, "POST",
    { providerAlias: "prov-b", ids: ["m1"] });
  check("models POST disabled semua sudah ada utuh",
    [postUtuh.status, kvRow("disabledModels", "prov-b")],
    [200, '["m1","m2","m3"]']);
  for (const [label, body, msg] of [
    ["kosong", {}, "providerAlias must be a non-empty string"],
    ["tanpa ids", { providerAlias: "p" },
     "ids must be an array of model id strings"],
    ["provider kosong", { providerAlias: "", ids: [] },
     "providerAlias must be a non-empty string"],
    ["provider spasi", { providerAlias: "   ", ids: [] },
     "providerAlias must be a non-empty string"],
    ["provider false", { providerAlias: false, ids: [] },
     "providerAlias must be a non-empty string"],
    ["provider angka", { providerAlias: 123, ids: [] },
     "providerAlias must be a non-empty string"],
    ["ids string", { providerAlias: "p", ids: "m" },
     "ids must be an array of model id strings"],
    ["ids objek", { providerAlias: "p", ids: {} },
     "ids must be an array of model id strings"],
    ["ids angka", { providerAlias: "p", ids: 3 },
     "ids must be an array of model id strings"],
    ["provider angka ids bukan array", { providerAlias: 123, ids: "x" },
     "providerAlias must be a non-empty string"],
    ["ids entri angka", { providerAlias: "p", ids: [1] },
     "ids entries must be non-empty strings"],
    ["ids entri kosong", { providerAlias: "p", ids: [""] },
     "ids entries must be non-empty strings"],
    ["ids entri spasi", { providerAlias: "p", ids: ["  "] },
     "ids entries must be non-empty strings"],
    ["ids kebanyakan", { providerAlias: "p",
       ids: Array.from({ length: 501 }, (_, i) => `m${i}`) },
     "ids must contain at most 500 entries"],
  ]) {
    const r = await rawReqBody(modelsMut.port, "/api/models/disabled",
      auth, "POST", body);
    check(`models POST disabled 400 ${label}`, [r.status, r.json],
      [400, { error: msg }]);
  }
  const disabledMalformed = await rawReqBody(modelsMut.port,
    "/api/models/disabled", auth, "POST", "{rusak");
  check("models POST disabled JSON rusak 500",
    [disabledMalformed.status, disabledMalformed.json],
    [500, { error: "Failed to disable models" }]);
  // DELETE disabled: satu id, terakhir hapus baris, tanpa
  // id hapus baris, id tak ada utuh, baris absen sukses.
  const delOne = await rawReqBody(modelsMut.port,
    "/api/models/disabled?providerAlias=prov-b&id=m2", auth, "DELETE", "");
  check("models DELETE disabled satu id",
    [delOne.status, kvRow("disabledModels", "prov-b")],
    [200, '["m1","m3"]']);
  const delMissingId = await rawReqBody(modelsMut.port,
    "/api/models/disabled?providerAlias=prov-b&id=tidak-ada", auth, "DELETE", "");
  check("models DELETE disabled id tak ada utuh",
    [delMissingId.status, kvRow("disabledModels", "prov-b")],
    [200, '["m1","m3"]']);
  await rawReqBody(modelsMut.port,
    "/api/models/disabled?providerAlias=prov-b&id=m1", auth, "DELETE", "");
  const delLast = await rawReqBody(modelsMut.port,
    "/api/models/disabled?providerAlias=prov-b&id=m3", auth, "DELETE", "");
  check("models DELETE disabled id terakhir menghapus baris",
    [delLast.status, kvRow("disabledModels", "prov-b")], [200, undefined]);
  const delAll = await rawReqBody(modelsMut.port,
    "/api/models/disabled?providerAlias=prov-kosong", auth, "DELETE", "");
  check("models DELETE disabled tanpa id menghapus baris",
    [delAll.status, kvRow("disabledModels", "prov-kosong")], [200, undefined]);
  check("models DELETE disabled baris absen sukses",
    (await rawReqBody(modelsMut.port,
      "/api/models/disabled?providerAlias=tidak-ada&id=m1",
      auth, "DELETE", "")).status, 200);
  for (const [label, p] of [["absen", "/api/models/disabled"],
      ["kosong", "/api/models/disabled?providerAlias="],
      ["spasi", "/api/models/disabled?providerAlias=%20%20"]]) {
    const r = await rawReqBody(modelsMut.port, p, auth, "DELETE", "");
    check(`models DELETE disabled 400 ${label}`, [r.status, r.json],
      [400, { error: "providerAlias required" }]);
  }
  // C2/P3-1 trim + varian case satu kunci deterministik.
  const postTrim = await rawReqBody(modelsMut.port,
    "/api/models/disabled", auth, "POST",
    { providerAlias: " prov-trim ", ids: [" m1 ", "m2", "m1"] });
  check("models POST disabled trim provider+ids dedupe",
    [postTrim.status, kvRow("disabledModels", "prov-trim"),
     kvRow("disabledModels", " prov-trim ")],
    [200, '["m1","m2"]', undefined]);
  check("models GET disabled varian case",
    (await rawReq(modelsMut.port,
      "/api/models/disabled?providerAlias=PROV-TRIM", auth)).json,
    { ids: ["m1", "m2"] });
  const delVariant = await rawReqBody(modelsMut.port,
    "/api/models/disabled?providerAlias=PROV-TRIM&id=M1",
    auth, "DELETE", "");
  check("models DELETE disabled varian case id",
    [delVariant.status, kvRow("disabledModels", "prov-trim")],
    [200, '["m2"]']);
  const delEmptyId = await rawReqBody(modelsMut.port,
    "/api/models/disabled?providerAlias=prov-trim&id=%20",
    auth, "DELETE", "");
  check("models DELETE disabled id kosong 400 bukan clear-all",
    [delEmptyId.status, delEmptyId.json,
     kvRow("disabledModels", "prov-trim")],
    [400, { error: "id must be non-empty" }, '["m2"]']);
  const delClearVariant = await rawReqBody(modelsMut.port,
    "/api/models/disabled?providerAlias=Prov-Trim", auth, "DELETE", "");
  check("models DELETE disabled clear-all varian case",
    [delClearVariant.status, kvRow("disabledModels", "prov-trim")],
    [200, undefined]);
  // Guard mutasi: CSRF sebelum auth, anon 401, CLI token.
  const csrfModels = await rawReqBody(modelsMut.port, "/api/models/alias",
    { ...auth, "sec-fetch-site": "cross-site" }, "PUT",
    { model: "m", alias: "csrf" });
  check("models CSRF cross-site", [csrfModels.status, csrfModels.json],
    [403, { error: "CSRF: cross-site ditolak" }]);
  check("models CSRF Origin beda",
    (await rawReqBody(modelsMut.port, "/api/models/disabled",
      { ...auth, origin: "https://evil.example" }, "POST",
      { providerAlias: "p", ids: [] })).status, 403);
  check("models CSRF sebelum auth",
    (await rawReqBody(modelsMut.port, "/api/models/alias",
      { "sec-fetch-site": "cross-site" }, "PUT",
      { model: "m", alias: "csrf" })).status, 403);
  check("models anon mutasi 401",
    (await rawReqBody(modelsMut.port, "/api/models/alias", {}, "PUT",
      { model: "m", alias: "anon" })).status, 401);
  check("models CLI token PUT 200",
    (await rawReqBody(modelsMut.port, "/api/models/alias",
      { "x-9r-cli-token": CLI_TOKEN }, "PUT",
      { model: "prov/cli", alias: "cli-alias" })).status, 200);
  check("models jalur Rust tanpa fallback + nol notify internal",
    [fallbackHits, notifyTotals()], [hitsM7, notifyM7]);
  // Fallback: di luar subset, DB utuh. Seed multi-varian
  // case: GET merge deterministik, DELETE multi-op
  // fallback Node.
  db.exec(`INSERT INTO kv VALUES
    ('disabledModels', 'OpenAI', '["Model-A"]'),
    ('disabledModels', 'openai', '["model-a","m2"]')`);
  check("models GET disabled merge multi-varian case",
    (await rawReq(modelsMut.port,
      "/api/models/disabled?providerAlias=OPENAI", auth)).json,
    { ids: ["Model-A", "model-a", "m2"] });
  const aliasCountBefore = kvCount("modelAliases");
  const disabledCountBefore = kvCount("disabledModels");
  const fallbackCasesM = [
    ["alias kunci asing", "/api/models/alias", "PUT",
     { model: "m", alias: "a", asing: 1 }],
    ["alias model angka", "/api/models/alias", "PUT",
     { model: 123, alias: "a" }],
    ["alias __proto__", "/api/models/alias", "PUT",
     { model: "m", alias: "__proto__" }],
    ["alias body array", "/api/models/alias", "PUT", [1, 2]],
    ["alias surrogate", "/api/models/alias", "PUT",
     "{\"model\":\"\\ud800\",\"alias\":\"a\"}"],
    ["alias kapital", "/API/MODELS/ALIAS", "PUT",
     { model: "m", alias: "a" }],
    ["alias slash", "/api/models/alias/", "PUT",
     { model: "m", alias: "a" }],
    ["alias POST method lain", "/api/models/alias", "POST",
     { model: "m", alias: "a" }],
    ["alias delete __proto__", "/api/models/alias?alias=__proto__",
     "DELETE", ""],
    ["disabled kunci asing", "/api/models/disabled", "POST",
     { providerAlias: "p", ids: [], asing: 1 }],
    ["disabled provider __proto__", "/api/models/disabled", "POST",
     { providerAlias: "__proto__", ids: [] }],
    ["disabled PUT method lain", "/api/models/disabled", "PUT",
     { providerAlias: "p", ids: [] }],
    ["disabled delete multi-varian id",
     "/api/models/disabled?providerAlias=OPENAI&id=model-a", "DELETE", ""],
    ["disabled delete multi-varian clear-all",
     "/api/models/disabled?providerAlias=OPENAI", "DELETE", ""],
    ["alias kepanjangan", "/api/models/alias", "PUT",
     { model: "m", alias: "a".repeat(4001) }],
  ];
  for (const [label, p, method, body] of fallbackCasesM) {
    const r = method === "GET"
      ? await rawReq(modelsMut.port, p, auth)
      : await rawReqBody(modelsMut.port, p, auth, method, body);
    check(`models fallback ${label}`, r.json?.fallback, true);
  }
  check("models fallback tepat sejumlah kasus",
    fallbackHits, hitsM7 + fallbackCasesM.length);
  check("models fallback DB utuh + nol notify",
    [kvCount("modelAliases"), kvCount("disabledModels"), notifyTotals()],
    [aliasCountBefore, disabledCountBefore, notifyM7]);
  db.exec(`DELETE FROM kv WHERE scope = 'disabledModels'
    AND key IN ('OpenAI', 'openai')`);
  // Value kv aneh seed: GET + mutasi terkait fallback,
  // lalu dibersihkan supaya batch berikut tidak terganggu.
  db.exec(`INSERT INTO kv VALUES
    ('modelAliases', 'aneh', '123'),
    ('disabledModels', 'prov-aneh', '"bukan-array"')`);
  try {
    const hitsWeird = fallbackHits;
    check("models GET alias value bukan string fallback",
      (await rawReq(modelsMut.port, "/api/models/alias", auth)).json?.fallback,
      true);
    check("models GET disabled value bukan array fallback",
      (await rawReq(modelsMut.port, "/api/models/disabled", auth)).json?.fallback,
      true);
    check("models POST disabled baris lama aneh fallback",
      (await rawReqBody(modelsMut.port, "/api/models/disabled", auth, "POST",
        { providerAlias: "prov-aneh", ids: ["m"] })).json?.fallback, true);
    check("models DELETE disabled id baris aneh fallback",
      (await rawReqBody(modelsMut.port,
        "/api/models/disabled?providerAlias=prov-aneh&id=m",
        auth, "DELETE", "")).json?.fallback, true);
    check("models value aneh fallback tepat 4 + DB utuh",
      [fallbackHits, kvRow("disabledModels", "prov-aneh")],
      [hitsWeird + 4, '"bukan-array"']);
    // Tanpa id: JS tidak membaca baris, Rust hapus utuh.
    const delWeird = await rawReqBody(modelsMut.port,
      "/api/models/disabled?providerAlias=prov-aneh", auth, "DELETE", "");
    check("models DELETE disabled tanpa id baris aneh tetap hapus",
      [delWeird.status, kvRow("disabledModels", "prov-aneh")],
      [200, undefined]);
  } finally {
    db.exec(`DELETE FROM kv WHERE (scope = 'modelAliases' AND key = 'aneh')
      OR (scope = 'disabledModels' AND key = 'prov-aneh')`);
  }
  // requireLogin=false lokal murni boleh mutasi.
  setSettings({ requireLogin: false });
  const localModels = await rawReqBody(modelsMut.port, "/api/models/alias",
    { host: `127.0.0.1:${modelsMut.port}` }, "PUT",
    { model: "prov/lokal", alias: "lokal-alias" });
  check("models requireLogin=false lokal 200", localModels.status, 200);
  setSettings({ password: "$2a$hash" });
  // Konkurensi: POST disabled provider sama ids beda ->
  // gabungan utuh; PUT alias sama -> satu baris.
  const raceDisabled = await Promise.all([
    rawReqBody(modelsMut.port, "/api/models/disabled", auth, "POST",
      { providerAlias: "prov-balap", ids: ["m1"] }),
    rawReqBody(modelsMut.port, "/api/models/disabled", auth, "POST",
      { providerAlias: "prov-balap", ids: ["m2"] }),
  ]);
  check("models balapan disabled gabungan utuh",
    [raceDisabled.map((r) => r.status),
     JSON.parse(kvRow("disabledModels", "prov-balap")).sort()],
    [[200, 200], ["m1", "m2"]]);
  const raceAlias = await Promise.all([
    rawReqBody(modelsMut.port, "/api/models/alias", auth, "PUT",
      { model: "prov/balap-1", alias: "balap" }),
    rawReqBody(modelsMut.port, "/api/models/alias", auth, "PUT",
      { model: "prov/balap-2", alias: "balap" }),
  ]);
  check("models balapan alias dua 200 satu baris",
    [raceAlias.map((r) => r.status),
     db.prepare(`SELECT COUNT(*) AS n FROM kv
       WHERE scope = 'modelAliases' AND key = 'balap'`).get().n],
    [[200, 200], 1]);
  check("models nol notify internal sesudah semua mutasi",
    notifyTotals(), notifyM7);
} finally { modelsMut.child.kill(); }

// Token invalidasi absen: models tetap Rust (tanpa audit/
// cache, disengaja — beda batch mutasi sebelumnya).
const modelsNoToken = await startSidecar({
  YUR_API_RUST: "1", YUR_API_RUST_WRITE: "1", DATA_DIR: dataDir,
  YUR_VERSION: "1.13.4",
});
try {
  const hitsNoToken = fallbackHits;
  const r = await rawReqBody(modelsNoToken.port, "/api/models/alias",
    auth, "PUT", { model: "prov/tanpa-token", alias: "tanpa-token" });
  check("models token absen tetap Rust 200 tanpa fallback",
    [r.status, fallbackHits, kvRow("modelAliases", "tanpa-token")],
    [200, hitsNoToken, '"prov/tanpa-token"']);
} finally { modelsNoToken.child.kill(); }

// Flag tulis mati: GET Rust, mutasi fallback Node utuh.
const modelsOff = await startSidecar({
  YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
});
try {
  check("models flag tulis mati GET tetap Rust",
    (await rawReq(modelsOff.port, "/api/models/alias", auth)).json
      .aliases?.["a-alias"], "prov/model-a");
  const countsOff = [kvCount("modelAliases"), kvCount("disabledModels")];
  const putOff = await rawReqBody(modelsOff.port, "/api/models/alias",
    auth, "PUT", { model: "m", alias: "mati" });
  const postOff = await rawReqBody(modelsOff.port, "/api/models/disabled",
    auth, "POST", { providerAlias: "p-mati", ids: ["m"] });
  const delOff = await rawReqBody(modelsOff.port,
    "/api/models/alias?alias=a-alias", auth, "DELETE", "");
  check("models flag tulis mati mutasi fallback + DB utuh",
    [[putOff.json?.fallback, postOff.json?.fallback, delOff.json?.fallback],
     [kvCount("modelAliases"), kvCount("disabledModels")]],
    [[true, true, true], countsOff]);
} finally { modelsOff.child.kill(); }

// Mode publik: GET+mutasi 404, CSRF tetap duluan.
const modelsPub = await startSidecar({
  YUR_API_RUST: "1", YUR_API_RUST_WRITE: "1", DATA_DIR: dataDir,
  YUR_VERSION: "1.13.4", YUR_PUBLIC_MODE: "1",
  YUR_INTERNAL_INVALIDATE_TOKEN: INVALIDATE_TOKEN,
});
try {
  const pubHeaders = { "x-yur-public": "1", ...auth };
  check("models mode publik GET 404",
    [(await rawReq(modelsPub.port, "/api/models/alias", pubHeaders)).status,
     (await rawReq(modelsPub.port, "/api/models/disabled", pubHeaders)).status],
    [404, 404]);
  const pubPut = await rawReqBody(modelsPub.port, "/api/models/alias",
    pubHeaders, "PUT", { model: "m", alias: "publik" });
  check("models mode publik PUT 404 + tidak menulis",
    [pubPut.status, kvRow("modelAliases", "publik")], [404, undefined]);
  check("models mode publik CSRF duluan 403",
    (await rawReqBody(modelsPub.port, "/api/models/alias",
      { ...pubHeaders, "sec-fetch-site": "cross-site" }, "PUT",
      { model: "m", alias: "publik" })).status, 403);
} finally { modelsPub.child.kill(); }

// ===== Batch API #8: usage read-only aman =====
// logs + request-logs (getRecentLogs(200)) + providers
// (DISTINCT + nama node/katalog). Konstanta diekstrak source
// JS hidup; referensi formatLogDate via Intl zona yang sama
// dengan TZ sidecar, AI_PROVIDERS dari REGISTRY hidup.
const usageLogsRouteSrc = fs.readFileSync(
  path.join(repoRoot, "src/app/api/usage/logs/route.js"), "utf8");
const usageReqLogsRouteSrc = fs.readFileSync(
  path.join(repoRoot, "src/app/api/usage/request-logs/route.js"), "utf8");
const usageProvidersRouteSrc = fs.readFileSync(
  path.join(repoRoot, "src/app/api/usage/providers/route.js"), "utf8");
const usageRepoSrc = fs.readFileSync(
  path.join(repoRoot, "src/lib/db/repos/usageRepo.js"), "utf8");
const reqDetailsRepoSrc = fs.readFileSync(
  path.join(repoRoot, "src/lib/db/repos/requestDetailsRepo.js"), "utf8");
const providersConstSrc = fs.readFileSync(
  path.join(repoRoot, "src/shared/constants/providers.js"), "utf8");
check("usage konstanta source JS (route/query/kategori)",
  [usageLogsRouteSrc.includes("getRecentLogs(200)"),
   usageReqLogsRouteSrc.includes("getRecentLogs(200)"),
   usageProvidersRouteSrc.includes("getDistinctProviders()"),
   usageProvidersRouteSrc.includes("getProviderByAlias(providerId) || AI_PROVIDERS[providerId]"),
   usageRepoSrc.includes("ORDER BY id DESC LIMIT ?"),
   usageRepoSrc.includes("connMap[c.id] = c.name || c.email"),
   reqDetailsRepoSrc.includes(
     "SELECT DISTINCT provider FROM requestDetails WHERE provider IS NOT NULL ORDER BY provider ASC"),
   providersConstSrc.includes(
     "{ ...FREE_PROVIDERS, ...FREE_TIER_PROVIDERS, ...OAUTH_PROVIDERS, ...APIKEY_PROVIDERS, ...WEB_COOKIE_PROVIDERS }"),
   providersConstSrc.includes("alias: r.uiAlias || r.alias")],
  [true, true, true, true, true, true, true, true, true]);
db.exec(`
CREATE TABLE usageHistory (id INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp TEXT, provider TEXT, model TEXT, connectionId TEXT,
  apiKey TEXT, endpoint TEXT, promptTokens INTEGER DEFAULT 0,
  completionTokens INTEGER DEFAULT 0, cost REAL DEFAULT 0,
  status TEXT, tokens TEXT, meta TEXT);
CREATE TABLE requestDetails (id TEXT PRIMARY KEY, timestamp TEXT NOT NULL,
  provider TEXT, model TEXT, connectionId TEXT, status TEXT,
  data TEXT NOT NULL);`);
function refLogDate(epochMs, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(epochMs)).map((p) => [p.type, p.value]));
  return `${parts.day}-${parts.month}-${parts.year} ${parts.hour}:${parts.minute}:${parts.second}`;
}
function refRecentLogs(timeZone) {
  const rows = db.prepare(
    `SELECT timestamp, provider, model, connectionId, promptTokens,
     completionTokens, status, tokens FROM usageHistory
     ORDER BY id DESC LIMIT 200`).all();
  if (!rows.length) return [];
  const connMap = {};
  for (const c of db.prepare(
    "SELECT id, name, email FROM providerConnections").all()) {
    connMap[c.id] = c.name || c.email || "";
  }
  const parseJson = (str, fb) => {
    if (str == null) return fb;
    if (typeof str !== "string") return str;
    try { return JSON.parse(str); } catch { return fb; }
  };
  return rows.map((r) => {
    const ts = refLogDate(new Date(r.timestamp).getTime(), timeZone);
    const p = r.provider?.toUpperCase() || "-";
    const m = r.model || "-";
    const account = connMap[r.connectionId] ||
      (r.connectionId ? r.connectionId.slice(0, 8) : "-");
    const tk = r.tokens ? parseJson(r.tokens, {}) : {};
    const sent = r.promptTokens ?? tk.prompt_tokens ?? "-";
    const received = r.completionTokens ?? tk.completion_tokens ?? "-";
    return `${ts} | ${m} | ${p} | ${account} | ${sent} | ${received} | ${r.status || "-"}`;
  });
}
const { default: REGISTRY_USAGE } = await import(
  new URL("../../../open-sse/providers/registry/index.js", import.meta.url));
function refUsageProviders() {
  const byCategory = (cat) => Object.fromEntries(
    REGISTRY_USAGE.filter((r) => r.category === cat)
      .map((r) => [r.id, {
        id: r.id, alias: r.uiAlias || r.alias, name: r.display?.name,
      }]));
  const AI_PROVIDERS = { ...byCategory("free"), ...byCategory("freeTier"),
    ...byCategory("oauth"), ...byCategory("apikey"),
    ...byCategory("webCookie") };
  const getProviderByAlias = (alias) => {
    for (const provider of Object.values(AI_PROVIDERS)) {
      if (provider.alias === alias || provider.id === alias) return provider;
    }
    return null;
  };
  const providerIds = db.prepare(
    `SELECT DISTINCT provider FROM requestDetails
     WHERE provider IS NOT NULL ORDER BY provider ASC`)
    .all().map((r) => r.provider);
  const nodeMap = {};
  for (const node of db.prepare("SELECT id, name FROM providerNodes").all()) {
    nodeMap[node.id] = node.name;
  }
  return { providers: providerIds.map((providerId) => {
    let name = providerId;
    if (nodeMap[providerId]) {
      name = nodeMap[providerId];
    } else {
      const providerConfig = getProviderByAlias(providerId) ||
        AI_PROVIDERS[providerId];
      if (providerConfig?.name) name = providerConfig.name;
    }
    return { id: providerId, name };
  }) };
}
setSettings({ password: "$2a$hash" });
const TU = "2026-12-17T01:00:00.000Z";
const usageJakarta = await startSidecar({
  YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
  TZ: "Asia/Jakarta",
});
try {
  const hitsU = fallbackHits;
  const notifyU = notifyTotals();
  check("usage logs kosong + providers kosong",
    [(await rawReq(usageJakarta.port, "/api/usage/logs", auth)).json,
     (await rawReq(usageJakarta.port, "/api/usage/request-logs", auth)).json,
     (await rawReq(usageJakarta.port, "/api/usage/providers", auth)).json],
    [[], [], { providers: [] }]);
  const insConnLog = db.prepare(
    `INSERT INTO providerConnections (id, provider, authType, name, email,
     priority, isActive, data, createdAt, updatedAt)
     VALUES (?, 'openai', 'apikey', ?, ?, 50, 1, '{}', ?, ?)`);
  insConnLog.run("conn-log-a", "Akun Log A", null, TU, TU);
  insConnLog.run("conn-log-b", null, "b@example.com", TU, TU);
  insConnLog.run("conn-empty", "", "", TU, TU);
  insConnLog.run("null", "NullConn", null, TU, TU);
  insConnLog.run("toString", "Punya Sendiri", null, TU, TU);
  const insLog = db.prepare(
    `INSERT INTO usageHistory (timestamp, provider, model, connectionId,
     apiKey, endpoint, promptTokens, completionTokens, cost, status, tokens)
     VALUES (?, ?, ?, ?, ?, '/v1/chat', ?, ?, 0, ?, ?)`);
  insLog.run("2026-12-17T01:02:03.000Z", "openai", "gpt-x", "conn-log-a",
    "sk-usage-secret-marker", 10, null, "ok", '{"completion_tokens": 5}');
  insLog.run("2026-12-17", null, "", null, null, null, 0, null,
    '{"prompt_tokens": "7"}');
  insLog.run("2026-12-17T08:02:03+07:00", "anthropic", "claude|pipe\nbaris",
    "unknown-123456", null, 1.5, 1e21, "error", "bukan-json");
  insLog.run("2026-12-17T01:02:03.123Z", "cx", "codex-model", "",
    null, "banyak", null, "ok", "[1,2]");
  insLog.run("2026-07-01T01:02:03.000Z", "openai", "musim-panas",
    "toString", null, null, null, "ok",
    '{"prompt_tokens": true, "completion_tokens": false}');
  insLog.run("2026-01-01T01:02:03.000Z", "", "musim-dingin", "conn-log-b",
    null, 0, -0.0, "", "");
  insLog.run(null, "openai", "m-null-ts", "conn-empty",
    null, 3, 4, "ok", null);
  const logsRes = await rawReq(usageJakarta.port, "/api/usage/logs", auth);
  check("usage logs status+vary", [logsRes.status, logsRes.headers.vary],
    [200, "Origin"]);
  check("usage logs persis referensi JS hidup Asia/Jakarta",
    logsRes.json, refRecentLogs("Asia/Jakarta"));
  check("usage request-logs identik logs",
    (await rawReq(usageJakarta.port, "/api/usage/request-logs", auth)).json,
    logsRes.json);
  check("usage logs query diabaikan + CLI token",
    [(await rawReq(usageJakarta.port, "/api/usage/logs?x=1", auth)).json,
     (await rawReq(usageJakarta.port, "/api/usage/logs",
       { "x-9r-cli-token": CLI_TOKEN })).status],
    [logsRes.json, 200]);
  check("usage logs apiKey tidak keluar",
    JSON.stringify(logsRes.json).includes("sk-usage-secret-marker"), false);
  check("usage logs anon 401",
    [(await rawReq(usageJakarta.port, "/api/usage/logs", {})).status,
     (await rawReq(usageJakarta.port, "/api/usage/providers", {})).status],
    [401, 401]);
  const insDetail = db.prepare(
    `INSERT INTO requestDetails (id, timestamp, provider, model,
     connectionId, status, data) VALUES (?, ?, ?, 'm', NULL, 'ok', '{}')`);
  for (const [i, provider] of
    ["openai", "cx", "anthropic", "tidak-ada", "",
     "openai-compatible-n1", "openai", null].entries()) {
    insDetail.run(`rd-${i}`, TU, provider);
  }
  const usageProv = await rawReq(
    usageJakarta.port, "/api/usage/providers?x=1", auth);
  check("usage providers persis referensi REGISTRY hidup",
    [usageProv.status, usageProv.json], [200, refUsageProviders()]);
  check("usage jalur Rust tanpa fallback + nol notify",
    [fallbackHits, notifyTotals()], [hitsU, notifyU]);
  // >200 baris: tepat 200 teratas id DESC.
  const insFiller = db.prepare(
    `INSERT INTO usageHistory (timestamp, provider, model, connectionId,
     promptTokens, completionTokens, status, tokens)
     VALUES ('2026-12-17T00:00:00.000Z', 'openai', ?, NULL, 1, 1, 'ok', NULL)`);
  for (let i = 0; i < 205; i++) insFiller.run(`filler-${i}`);
  const capped = await rawReq(usageJakarta.port, "/api/usage/logs", auth);
  check("usage logs cap 200 teratas persis referensi",
    [capped.json.length, capped.json],
    [200, refRecentLogs("Asia/Jakarta")]);
  db.prepare("DELETE FROM usageHistory WHERE model LIKE 'filler-%'").run();
  // Bentuk di luar subset: fallback Node satu per satu.
  const fallbackLogRows = [
    ["provider non-ascii", ["2026-12-17T01:02:03Z", "straße", "m", null, null, 1, 1, "ok", null]],
    ["timestamp bebas", ["17/12/2026", "openai", "m", null, null, 1, 1, "ok", null]],
    ["timestamp tanpa zona", ["2026-12-17T01:02:03", "openai", "m", null, null, 1, 1, "ok", null]],
    ["timestamp mustahil", ["2026-02-31T01:02:03Z", "openai", "m", null, null, 1, 1, "ok", null]],
    ["tokens null", ["2026-12-17T01:02:03Z", "openai", "m", null, null, null, 1, "ok", "null"]],
    ["tokens objek bersarang", ["2026-12-17T01:02:03Z", "openai", "m", null, null, null, 1, "ok", '{"prompt_tokens":{"x":1}}']],
    ["connection __proto__", ["2026-12-17T01:02:03Z", "openai", "m", "__proto__", null, 1, 1, "ok", null]],
    ["connection warisan", ["2026-12-17T01:02:03Z", "openai", "m", "constructor", null, 1, 1, "ok", null]],
    ["tokens surrogate", ["2026-12-17T01:02:03Z", "openai", "m", null, null, null, 1, "ok", '{"prompt_tokens":"\\ud800"}']],
    ["connection slice surrogate", ["2026-12-17T01:02:03Z", "openai", "m", "abcdefg\u{1F600}", null, 1, 1, "ok", null]],
  ];
  for (const [label, args] of fallbackLogRows) {
    insLog.run(...args);
    check(`usage logs fallback ${label}`,
      (await rawReq(usageJakarta.port, "/api/usage/logs", auth)).json?.fallback,
      true);
    db.prepare("DELETE FROM usageHistory WHERE id = (SELECT MAX(id) FROM usageHistory)").run();
  }
  for (const [label, sql] of [
    ["model blob", `INSERT INTO usageHistory (timestamp, provider, model, promptTokens, completionTokens, status)
       VALUES ('2026-12-17T01:02:03Z', 'openai', x'00ff', 1, 1, 'ok')`],
    ["prompt blob", `INSERT INTO usageHistory (timestamp, provider, model, promptTokens, completionTokens, status)
       VALUES ('2026-12-17T01:02:03Z', 'openai', 'm', x'00ff', 1, 'ok')`],
    ["prompt integer raksasa", `INSERT INTO usageHistory (timestamp, provider, model, promptTokens, completionTokens, status)
       VALUES ('2026-12-17T01:02:03Z', 'openai', 'm', 9007199254740993, 1, 'ok')`],
  ]) {
    db.exec(sql);
    check(`usage logs fallback ${label}`,
      (await rawReq(usageJakarta.port, "/api/usage/logs", auth)).json?.fallback,
      true);
    db.prepare("DELETE FROM usageHistory WHERE id = (SELECT MAX(id) FROM usageHistory)").run();
  }
  insDetail.run("rd-warisan", TU, "toString");
  check("usage providers fallback warisan",
    (await rawReq(usageJakarta.port, "/api/usage/providers", auth)).json?.fallback,
    true);
  db.prepare("DELETE FROM requestDetails WHERE id = 'rd-warisan'").run();
  db.exec(`INSERT INTO requestDetails (id, timestamp, provider, data)
    VALUES ('rd-blob', '${TU}', x'00ff', '{}')`);
  check("usage providers fallback provider blob",
    (await rawReq(usageJakarta.port, "/api/usage/providers", auth)).json?.fallback,
    true);
  db.prepare("DELETE FROM requestDetails WHERE id = 'rd-blob'").run();
  // Method/kapital/slash/ter-encode = fallback Node.
  for (const [label, p, method] of [
    ["logs POST", "/api/usage/logs", "POST"],
    ["logs kapital", "/API/USAGE/LOGS", "GET"],
    ["logs slash", "/api/usage/logs/", "GET"],
    ["providers ter-encode", "/api/usage/%70roviders", "GET"],
  ]) {
    const r = method === "GET"
      ? await rawReq(usageJakarta.port, p, auth)
      : await rawReqBody(usageJakarta.port, p, auth, method, "");
    check(`usage fallback ${label}`, r.json?.fallback, true);
  }
  const hitsHead = fallbackHits;
  const headRes = await rawReq(usageJakarta.port, "/api/usage/providers",
    auth, "HEAD");
  check("usage fallback providers HEAD (body kosong, hit fallback)",
    [headRes.status, fallbackHits], [200, hitsHead + 1]);
  setSettings({ requireLogin: false });
  check("usage requireLogin=false lokal 200 + origin asing 401",
    [(await rawReq(usageJakarta.port, "/api/usage/logs",
       { host: `127.0.0.1:${usageJakarta.port}` })).status,
     (await rawReq(usageJakarta.port, "/api/usage/logs",
       { origin: "https://evil.example" })).status],
    [200, 401]);
  setSettings({ password: "$2a$hash" });
} finally { usageJakarta.child.kill(); }

// Zona lain: DST New York, POSIX tetap, TZ kosong, tanpa TZ.
for (const [label, tz, refZone] of [
  ["America/New_York DST", "America/New_York", "America/New_York"],
  ["POSIX UTC0", "UTC0", "UTC"],
  ["POSIX WIB-7", "WIB-7", "Asia/Jakarta"],
  ["TZ kosong UTC", "", "UTC"],
]) {
  const inst = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4", TZ: tz,
  });
  try {
    check(`usage logs zona ${label} persis referensi`,
      (await rawReq(inst.port, "/api/usage/logs", auth)).json,
      refRecentLogs(refZone));
  } finally { inst.child.kill(); }
}
{
  const inst = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
  });
  try {
    const got = (await rawReq(inst.port, "/api/usage/logs", auth)).json;
    // Tanpa TZ sidecar membaca /etc/localtime; referensi Intl
    // proses golden hanya sebanding bila TZ golden juga absen.
    check("usage logs tanpa TZ persis localtime sistem",
      process.env.TZ === undefined
        ? got
        : refRecentLogs(Intl.DateTimeFormat().resolvedOptions().timeZone),
      refRecentLogs(Intl.DateTimeFormat().resolvedOptions().timeZone));
  } finally { inst.child.kill(); }
}
for (const [label, tz] of [
  ["POSIX DST beraturan", "EST5EDT,M3.2.0/2,M11.1.0"],
  ["zona tak dikenal", "Zona/TidakAda"],
]) {
  const inst = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4", TZ: tz,
  });
  try {
    check(`usage logs fallback TZ ${label}`,
      (await rawReq(inst.port, "/api/usage/logs", auth)).json?.fallback, true);
    check(`usage providers tetap Rust TZ ${label}`,
      (await rawReq(inst.port, "/api/usage/providers", auth)).json,
      refUsageProviders());
  } finally { inst.child.kill(); }
}
// Mode publik 404; flag mati fallback; tabel hilang fallback.
const usagePub = await startSidecar({
  YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
  YUR_PUBLIC_MODE: "1", TZ: "Asia/Jakarta",
});
try {
  const pubHeaders = { "x-yur-public": "1", ...auth };
  check("usage mode publik 404",
    [(await rawReq(usagePub.port, "/api/usage/logs", pubHeaders)).status,
     (await rawReq(usagePub.port, "/api/usage/providers", pubHeaders)).status],
    [404, 404]);
} finally { usagePub.child.kill(); }
const usageOff = await startSidecar({
  DATA_DIR: dataDir, YUR_VERSION: "1.13.4", TZ: "Asia/Jakarta",
});
try {
  check("usage flag mati fallback semua",
    [(await rawReq(usageOff.port, "/api/usage/logs", auth)).json?.fallback,
     (await rawReq(usageOff.port, "/api/usage/request-logs", auth)).json?.fallback,
     (await rawReq(usageOff.port, "/api/usage/providers", auth)).json?.fallback],
    [true, true, true]);
} finally { usageOff.child.kill(); }
const usageDrop = await startSidecar({
  YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
  TZ: "Asia/Jakarta",
});
try {
  db.exec("DROP TABLE usageHistory");
  check("usage logs tabel hilang fallback Node",
    (await rawReq(usageDrop.port, "/api/usage/logs", auth)).json?.fallback,
    true);
  db.exec("DROP TABLE requestDetails");
  check("usage providers tabel hilang fallback Node",
    (await rawReq(usageDrop.port, "/api/usage/providers", auth)).json?.fallback,
    true);
} finally { usageDrop.child.kill(); }


// ===== Batch API #9: models custom/availability read-only =====
// GET custom (Object.values kv customModels) + GET availability
// (lock cooldown + unavailable koneksi terdekripsi). Mutasi
// POST/DELETE custom + POST availability tetap Node, termasuk
// flag tulis nyala. Konstanta diekstrak source JS hidup.
const customRouteSrc = fs.readFileSync(
  path.join(repoRoot, "src/app/api/models/custom/route.js"), "utf8");
const availabilityRouteSrc = fs.readFileSync(
  path.join(repoRoot, "src/app/api/models/availability/route.js"), "utf8");
const aliasRepoSrc9 = fs.readFileSync(
  path.join(repoRoot, "src/lib/db/repos/aliasRepo.js"), "utf8");
const connRepoSrc9 = fs.readFileSync(
  path.join(repoRoot, "src/lib/db/repos/connectionsRepo.js"), "utf8");
check("models-read konstanta source JS (route/repo)",
  [customRouteSrc.includes("const models = await getCustomModels()"),
   customRouteSrc.includes("return NextResponse.json({ models })"),
   availabilityRouteSrc.includes('const MODEL_LOCK_PREFIX = "modelLock_"'),
   availabilityRouteSrc.includes("new Date(value).getTime() > now"),
   availabilityRouteSrc.includes('connection.testStatus === "unavailable"'),
   availabilityRouteSrc.includes("unavailableCount: models.length"),
   aliasRepoSrc9.includes('makeKv("customModels")'),
   aliasRepoSrc9.includes("return Object.values(all)"),
   connRepoSrc9.includes("list.sort((a, b) => (a.priority || 999) - (b.priority || 999))")],
  [true, true, true, true, true, true, true, true, true]);
function refCustomModels() {
  const out = {};
  for (const r of db.prepare(
    "SELECT key, value FROM kv WHERE scope = 'customModels'").all()) {
    try { out[r.key] = JSON.parse(r.value); } catch { out[r.key] = null; }
  }
  return { models: Object.values(out) };
}
function refAvailability(masterSecret = MASTER_SECRET) {
  const parseJson = (str, fb) => {
    if (str == null) return fb;
    if (typeof str !== "string") return str;
    try { return JSON.parse(str); } catch { return fb; }
  };
  const connections = db.prepare("SELECT * FROM providerConnections").all()
    .map((row) => {
      const { data: extra, state, error } =
        refDecrypt(parseJson(row.data, {}), row.id, masterSecret);
      const conn = { ...extra, id: row.id, provider: row.provider,
        authType: row.authType, name: row.name, email: row.email,
        priority: row.priority,
        isActive: row.isActive === 1 || row.isActive === true,
        createdAt: row.createdAt, updatedAt: row.updatedAt,
        encryptionState: state };
      if (state === "error") conn.encryptionError = error || "Gagal dekripsi";
      return conn;
    });
  connections.sort((a, b) => (a.priority || 999) - (b.priority || 999));
  const models = [];
  for (const connection of connections) {
    const now = Date.now();
    const locks = Object.entries(connection)
      .filter(([key, value]) => key.startsWith("modelLock_") && value)
      .map(([key, value]) => ({
        key,
        model: key.slice("modelLock_".length) || "__all",
        until: value,
        active: new Date(value).getTime() > now,
      }))
      .filter((lock) => lock.active);
    for (const lock of locks) {
      models.push({
        provider: connection.provider,
        model: lock.model,
        status: "cooldown",
        until: lock.until,
        connectionId: connection.id,
        connectionName: connection.name || connection.email || connection.id,
        lastError: connection.lastError || null,
      });
    }
    if (locks.length === 0 && connection.testStatus === "unavailable") {
      models.push({
        provider: connection.provider,
        model: "__all",
        status: "unavailable",
        connectionId: connection.id,
        connectionName: connection.name || connection.email || connection.id,
        lastError: connection.lastError || null,
      });
    }
  }
  return { models, unavailableCount: models.length };
}
setSettings({ password: "$2a$hash" });
const modelsRead = await startSidecar({
  YUR_API_RUST: "1", YUR_API_RUST_WRITE: "1", DATA_DIR: dataDir,
  YUR_VERSION: "1.13.4", YUR_INTERNAL_INVALIDATE_TOKEN: INVALIDATE_TOKEN,
});
try {
  const hits9 = fallbackHits;
  const notify9 = notifyTotals();
  check("models-read baseline custom kosong + availability persis referensi",
    [(await rawReq(modelsRead.port, "/api/models/custom", auth)).json,
     (await rawReq(modelsRead.port, "/api/models/availability", auth)).json],
    [{ models: [] }, refAvailability()]);
  db.exec(`INSERT INTO kv VALUES
    ('customModels', 'openai|gpt-x|llm',
     '{"providerAlias":"openai","id":"gpt-x","type":"llm","name":"GPT X","caps":{"vision":true,"reasoning":false}}'),
    ('customModels', 'cx|stt-1|stt',
     '{"providerAlias":"cx","id":"stt-1","type":"stt","name":"STT 1","transport":"whisper","upstreamModelId":"whisper-1","source":"upstream","lastSeenAt":"2026-12-17T01:00:00.000Z"}'),
    ('customModels', '10', '{"id":"sepuluh"}'),
    ('customModels', '2', '{"id":"dua"}'),
    ('customModels', 'zz|nested|llm',
     '{"b":1,"2":2,"a":3,"1":4,"b":5,"n":1.0,"big":1e21}')`);
  const customRes = await rawReq(modelsRead.port, "/api/models/custom", auth);
  check("models custom status+vary",
    [customRes.status, customRes.headers.vary], [200, "Origin"]);
  check("models custom persis Object.values JS hidup",
    customRes.json, refCustomModels());
  check("models custom query diabaikan + CLI token",
    [(await rawReq(modelsRead.port, "/api/models/custom?x=1", auth)).json,
     (await rawReq(modelsRead.port, "/api/models/custom",
       { "x-9r-cli-token": CLI_TOKEN })).status],
    [customRes.json, 200]);
  const FUTURE = "2030-01-01T00:00:00.000Z";
  const PAST = "2020-01-01T00:00:00.000Z";
  const insAvail = db.prepare(`INSERT INTO providerConnections
    (id, provider, authType, name, email, priority, isActive, data,
     createdAt, updatedAt) VALUES (?, ?, 'apikey', ?, ?, ?, 1, ?, ?, ?)`);
  const T9 = "2026-12-17T01:00:00.000Z";
  insAvail.run("av-lock", "openai", "Lock A", null, 1, JSON.stringify({
    testStatus: "active", lastError: "429",
    "modelLock_gpt-x": FUTURE,
    modelLock_lama: PAST, modelLock_kosong: "", modelLock_nol: 0,
    modelLock_null: null,
  }), T9, T9);
  insAvail.run("av-unavail", "anthropic", null, "b@example.com", 2,
    JSON.stringify({ testStatus: "unavailable", lastError: "habis",
      modelLock_lama: PAST }), T9, T9);
  insAvail.run("av-unavail-lock", "cx", "", "", 3, JSON.stringify({
    testStatus: "unavailable", lastError: "",
    modelLock___all: FUTURE, modelLock_: "2030-06-01T00:00:00.000Z",
  }), T9, T9);
  insAvail.run("av-enc", "openai", "Enc Avail", null, 4, JSON.stringify({
    testStatus: "active", modelLock_plain: "2030-02-01T00:00:00.000Z",
    _yurEnc: encryptEnvelope({
      '["apiKey"]': "sk-av-secret",
      '["modelLock_token-model"]': "2030-03-01T00:00:00.000Z",
    }, "av-enc"),
  }), T9, T9);
  const tampered9 = encryptEnvelope({ '["apiKey"]': "sk-av-err" }, "av-err");
  const tag9 = Buffer.from(tampered9.tag, "base64"); tag9[0] ^= 1;
  tampered9.tag = tag9.toString("base64");
  insAvail.run("av-err", "openai", "Err Avail", null, 5, JSON.stringify({
    testStatus: "unavailable", lastError: "err", _yurEnc: tampered9,
  }), T9, T9);
  insAvail.run("av-sehat", "openai", "Sehat", null, 6,
    JSON.stringify({ testStatus: "active", lastError: 123 }), T9, T9);
  insAvail.run("av-tie-a", "openai", "Tie A", null, 7,
    JSON.stringify({ modelLock_m: FUTURE }), T9, T9);
  insAvail.run("av-tie-b", "openai", "Tie B", null, 7,
    JSON.stringify({ modelLock_m: FUTURE }), T9, T9);
  const availRes = await rawReq(
    modelsRead.port, "/api/models/availability", auth);
  check("models availability status+vary",
    [availRes.status, availRes.headers.vary], [200, "Origin"]);
  check("models availability persis referensi route JS hidup",
    availRes.json, refAvailability());
  check("models availability secret+envelope tidak keluar",
    JSON.stringify(availRes.json).includes("sk-av-secret") ||
    JSON.stringify(availRes.json).includes("_yurEnc"), false);
  check("models-read anon 401",
    [(await rawReq(modelsRead.port, "/api/models/custom", {})).status,
     (await rawReq(modelsRead.port, "/api/models/availability", {})).status],
    [401, 401]);
  check("models-read jalur Rust tanpa fallback + nol notify",
    [fallbackHits, notifyTotals()], [hits9, notify9]);
  // Fallback custom: satu baris aneh, GET fallback, bersihkan.
  const customWeird = [
    ["kunci __proto__", "__proto__", '{"id":"p"}'],
    ["value rusak", "aneh|m|llm", "bukan-json"],
    ["value string", "aneh|m|llm", '"string"'],
    ["value array", "aneh|m|llm", "[1,2]"],
    ["integer raksasa", "aneh|m|llm", '{"n":9007199254740993}'],
    ["minus nol float", "aneh|m|llm", '{"n":-0.0}'],
    ["overflow", "aneh|m|llm", '{"n":1e999}'],
    ["surrogate", "aneh|m|llm", '{"id":"\\ud800"}'],
  ];
  for (const [label, key, value] of customWeird) {
    db.prepare("INSERT INTO kv VALUES ('customModels', ?, ?)").run(key, value);
    check(`models custom fallback ${label}`,
      (await rawReq(modelsRead.port, "/api/models/custom", auth)).json?.fallback,
      true);
    db.prepare("DELETE FROM kv WHERE scope = 'customModels' AND key = ?")
      .run(key);
  }
  db.exec(`INSERT INTO kv VALUES
    ('customModels', 'blob|m|llm', CAST(x'00ff' AS BLOB))`);
  check("models custom fallback value blob",
    (await rawReq(modelsRead.port, "/api/models/custom", auth)).json?.fallback,
    true);
  db.exec("DELETE FROM kv WHERE scope = 'customModels' AND key = 'blob|m|llm'");
  // Fallback availability: satu koneksi aneh, GET fallback.
  const availWeird = [
    ["lock angka", 50, '{"modelLock_m":123}'],
    ["lock bool", 50, '{"modelLock_m":true}'],
    ["lock objek", 50, '{"modelLock_m":{}}'],
    ["lock tanggal bebas", 50, '{"modelLock_m":"besok"}'],
    ["lock tanpa zona", 50, '{"modelLock_m":"2030-01-01T00:00:00"}'],
    ["lock tanggal mustahil", 50, '{"modelLock_m":"2030-02-30T00:00:00Z"}'],
    ["priority teks", "abc", "{}"],
    ["data surrogate", 50, '{"modelLock_m":"\\ud800"}'],
    ["data overflow", 50, '{"modelLock_m":1e999}'],
    ["lastError angka unavailable", 50,
     '{"testStatus":"unavailable","lastError":123}'],
  ];
  for (const [label, priority, data] of availWeird) {
    insAvail.run("av-aneh", "openai", "Aneh", null, priority, data, T9, T9);
    check(`models availability fallback ${label}`,
      (await rawReq(modelsRead.port, "/api/models/availability", auth))
        .json?.fallback, true);
    db.prepare("DELETE FROM providerConnections WHERE id = 'av-aneh'").run();
  }
  db.exec(`INSERT INTO providerConnections
    (id, provider, authType, name, priority, isActive, data, createdAt, updatedAt)
    VALUES ('av-aneh', 'openai', 'apikey', CAST(x'00ff' AS BLOB), 50, 1,
     '{}', '${T9}', '${T9}')`);
  check("models availability fallback name blob",
    (await rawReq(modelsRead.port, "/api/models/availability", auth))
      .json?.fallback, true);
  db.prepare("DELETE FROM providerConnections WHERE id = 'av-aneh'").run();
  db.exec(`INSERT INTO providerConnections
    (id, provider, authType, name, priority, isActive, data, createdAt, updatedAt)
    VALUES ('av-aneh', 'openai', 'apikey', 'Aneh', 50, 1,
     CAST(x'00ff' AS BLOB), '${T9}', '${T9}')`);
  check("models availability fallback data blob",
    (await rawReq(modelsRead.port, "/api/models/availability", auth))
      .json?.fallback, true);
  db.prepare("DELETE FROM providerConnections WHERE id = 'av-aneh'").run();
  // Mutasi + varian path tetap Node walau flag tulis nyala.
  const counts9 = [kvCount("customModels"), connCount()];
  const avLockData = db.prepare(
    "SELECT data FROM providerConnections WHERE id = 'av-lock'").get().data;
  const fallbackPaths9 = [
    ["custom POST", "/api/models/custom", "POST",
     { providerAlias: "x", id: "y" }],
    ["custom DELETE", "/api/models/custom?providerAlias=x&id=y", "DELETE", ""],
    ["custom PUT", "/api/models/custom", "PUT", { providerAlias: "x", id: "y" }],
    ["availability POST clearCooldown", "/api/models/availability", "POST",
     { action: "clearCooldown", provider: "openai", model: "gpt-x" }],
    ["custom kapital", "/API/MODELS/CUSTOM", "GET", null],
    ["availability slash", "/api/models/availability/", "GET", null],
    ["custom ter-encode", "/api/models/%63ustom", "GET", null],
  ];
  for (const [label, p, method, body] of fallbackPaths9) {
    const r = method === "GET"
      ? await rawReq(modelsRead.port, p, auth)
      : await rawReqBody(modelsRead.port, p, auth, method, body);
    check(`models-read fallback ${label}`, r.json?.fallback, true);
  }
  const hitsHead9 = fallbackHits;
  await rawReq(modelsRead.port, "/api/models/availability", auth, "HEAD");
  check("models-read fallback availability HEAD (hit fallback)",
    fallbackHits, hitsHead9 + 1);
  check("models-read fallback DB utuh + nol notify",
    [[kvCount("customModels"), connCount()],
     db.prepare("SELECT data FROM providerConnections WHERE id = 'av-lock'")
       .get().data === avLockData,
     notifyTotals()],
    [counts9, true, notify9]);
  // requireLogin=false lokal murni boleh, origin asing tidak.
  setSettings({ requireLogin: false });
  check("models-read requireLogin=false lokal 200 + origin asing 401",
    [(await rawReq(modelsRead.port, "/api/models/custom",
       { host: `127.0.0.1:${modelsRead.port}` })).status,
     (await rawReq(modelsRead.port, "/api/models/availability",
       { host: `127.0.0.1:${modelsRead.port}`,
         origin: "https://evil.example" })).status],
    [200, 401]);
  setSettings({ password: "$2a$hash" });
} finally { modelsRead.child.kill(); }
// Master beda: envelope tidak terbuka, lock plaintext +
// unavailable tetap persis JS state error; custom utuh.
const WRONG_MASTER = "master-lain-0123456789abcdef0123456789";
const modelsWrongMaster = await startSidecar({
  YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
  YUR_MASTER_SECRET: WRONG_MASTER,
});
try {
  check("models availability master beda persis referensi JS",
    (await rawReq(modelsWrongMaster.port, "/api/models/availability", auth)).json,
    refAvailability(WRONG_MASTER));
  check("models custom master beda tetap Rust",
    (await rawReq(modelsWrongMaster.port, "/api/models/custom", auth)).json,
    refCustomModels());
} finally { modelsWrongMaster.child.kill(); }
const modelsReadPub = await startSidecar({
  YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
  YUR_PUBLIC_MODE: "1",
});
try {
  const pubHeaders9 = { "x-yur-public": "1", ...auth };
  check("models-read mode publik 404",
    [(await rawReq(modelsReadPub.port, "/api/models/custom", pubHeaders9)).status,
     (await rawReq(modelsReadPub.port, "/api/models/availability", pubHeaders9)).status],
    [404, 404]);
} finally { modelsReadPub.child.kill(); }
const modelsReadOff = await startSidecar({
  DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
});
try {
  check("models-read flag mati fallback semua",
    [(await rawReq(modelsReadOff.port, "/api/models/custom", auth)).json?.fallback,
     (await rawReq(modelsReadOff.port, "/api/models/availability", auth)).json?.fallback],
    [true, true]);
} finally { modelsReadOff.child.kill(); }
// Tabel hilang: fallback Node; tabel dibuat ulang supaya
// batch sesudahnya utuh (sesi kv dipulihkan).
const modelsReadDrop = await startSidecar({
  YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
});
try {
  db.exec("DROP TABLE providerConnections");
  check("models availability tabel hilang fallback Node",
    (await rawReq(modelsReadDrop.port, "/api/models/availability", auth))
      .json?.fallback, true);
  db.exec(`CREATE TABLE providerConnections (id TEXT PRIMARY KEY, provider TEXT,
    authType TEXT, name TEXT, email TEXT, priority INTEGER,
    isActive INTEGER DEFAULT 1, data TEXT NOT NULL, createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL)`);
  db.exec("DROP TABLE kv");
  check("models custom tabel hilang fallback Node",
    (await rawReq(modelsReadDrop.port, "/api/models/custom", auth))
      .json?.fallback, true);
  db.exec(`CREATE TABLE kv (scope TEXT NOT NULL, key TEXT NOT NULL,
    value TEXT NOT NULL, PRIMARY KEY (scope, key));
    INSERT INTO kv VALUES ('yur', 'sessionVersion', '3');
    INSERT INTO kv VALUES ('yur', 'revokedSessions', '{"jti-revoked": 9999999999}')`);
} finally { modelsReadDrop.child.kill(); }



// ===== Batch API #10: models pricing-summary read-only =====
// POST read-only flag API saja (bukan flag tulis): kv pricing
// segar + tabel konstanta pricing.js. Referensi memakai
// fungsi pricing.js ASLI yang diimpor hidup + route/repo
// ditulis ulang dari source; semua kunci tabel diminta.
const pricingRouteSrc = fs.readFileSync(
  path.join(repoRoot, "src/app/api/models/pricing-summary/route.js"), "utf8");
const pricingRepoSrc = fs.readFileSync(
  path.join(repoRoot, "src/lib/db/repos/pricingRepo.js"), "utf8");
check("pricing-summary konstanta source JS (route/repo)",
  [pricingRouteSrc.includes("body.models.slice(0, 1000)"),
   pricingRouteSrc.includes('id.endsWith(":free")'),
   pricingRouteSrc.includes("isZeroPricing(resolved)"),
   pricingRepoSrc.includes('makeKv("pricing")'),
   pricingRepoSrc.includes("userPricing[provider]?.[model]")],
  [true, true, true, true, true]);
const pricingJs = await import(
  pathToFileURL(path.join(repoRoot, "open-sse/providers/pricing.js")).href);
function refResolvePricing(provider, model) {
  const userPricing = {};
  for (const r of db.prepare(
    "SELECT key, value FROM kv WHERE scope = 'pricing'").all()) {
    try { userPricing[r.key] = JSON.parse(r.value); }
    catch { userPricing[r.key] = null; }
  }
  if (!model) return null;
  if (provider && userPricing[provider]?.[model])
    return userPricing[provider][model];
  return pricingJs.getPricingForModel(provider, model);
}
function refPricingSummary(body) {
  const isZeroPricing = (pricing) => {
    if (!pricing || typeof pricing !== "object") return false;
    return ["input", "output", "cached", "reasoning", "cache_creation"]
      .map((key) => Number(pricing[key] || 0))
      .every((value) => value === 0);
  };
  const providerId = typeof body.providerId === "string" ? body.providerId : "";
  const providerAlias =
    typeof body.providerAlias === "string" ? body.providerAlias : providerId;
  const models = Array.isArray(body.models) ? body.models.slice(0, 1000) : [];
  const pricing = {};
  for (const rawId of models) {
    const id = String(rawId || "");
    if (!id) continue;
    const resolved = refResolvePricing(providerId, id) ||
      (providerAlias !== providerId
        ? refResolvePricing(providerAlias, id) : null);
    const free = isZeroPricing(resolved) || pricingJs.isFreeModel(id) ||
      pricingJs.isFreeModel(`${providerAlias}/${id}`) ||
      id.endsWith(":free");
    pricing[id] = { pricing: resolved, isFree: free,
      isPaid: !!resolved && !free && !isZeroPricing(resolved) };
  }
  return { pricing };
}
setSettings({ password: "$2a$hash" });
db.exec(`INSERT INTO kv VALUES
  ('pricing', 'prov-x',
   '{"m-user":{"input":9,"output":9,"extra":{"2":2,"a":1}},"m-zero":{"input":0,"output":0},"m-falsy":null,"claude-sonnet-4-6":{"input":99}}'),
  ('pricing', 'alias-x',
   '{"m-alias":{"input":2,"output":4},"m-falsy":{"input":2}}'),
  ('pricing', 'rusak-x', 'bukan-json')`);
const pricingRead = await startSidecar({
  YUR_API_RUST: "1", YUR_API_RUST_WRITE: "1", DATA_DIR: dataDir,
  YUR_VERSION: "1.13.4", YUR_INTERNAL_INVALIDATE_TOKEN: INVALIDATE_TOKEN,
});
const PS = "/api/models/pricing-summary";
try {
  const hits10 = fallbackHits;
  const notify10 = notifyTotals();
  const post10 = (body, headers = auth, p = PS) =>
    rawReqBody(pricingRead.port, p, headers, "POST", body);
  check("pricing-summary kosong + models absen/bukan array",
    [(await post10({})).json,
     (await post10({ providerId: "prov-x", models: "m" })).json],
    [{ pricing: {} }, { pricing: {} }]);
  const allModelBody = { models: Object.keys(pricingJs.MODEL_PRICING) };
  const allModelRes = await post10(allModelBody);
  check("pricing-summary status+vary",
    [allModelRes.status, allModelRes.headers.vary], [200, "Origin"]);
  check("pricing-summary semua MODEL_PRICING persis JS asli",
    allModelRes.json, refPricingSummary(allModelBody));
  for (const provider of Object.keys(pricingJs.PROVIDER_PRICING)) {
    const body = { providerId: provider,
      models: Object.keys(pricingJs.PROVIDER_PRICING[provider]) };
    check(`pricing-summary semua PROVIDER_PRICING ${provider} persis JS asli`,
      (await post10(body)).json, refPricingSummary(body));
  }
  const patternBody = { providerId: "prov-x", models: [
    "gpt-5-codex-xhigh", "x-codex-mini-y", "codex-1", "CLAUDE-OPUS-9-9",
    "claude-\nopus", "gemini-9-flash-lite", "gemini-9-pro", "gpt-5.9-x",
    "gpt-4o", "gpt-4o-mini-x", "o1-x", "o3-x", "qwen3-coder-x",
    "qwen9-x", "kimi-k9-thinking", "deepseek-v9", "glm-9", "MiniMax-M9",
    "grok-code-9", "vendor/claude-sonnet-4-6", "tidak-ada-xyz",
  ] };
  check("pricing-summary pola glob persis JS asli",
    (await post10(patternBody)).json, refPricingSummary(patternBody));
  const userBody = { providerId: "prov-x", providerAlias: "alias-x",
    models: ["m-user", "m-zero", "m-falsy", "m-alias",
      "claude-sonnet-4-6", "x:free", "CLINE-FREE/m"] };
  check("pricing-summary user kv + alias + free persis referensi",
    (await post10(userBody)).json, refPricingSummary(userBody));
  const aliasFreeBody = { providerId: "prov-x",
    providerAlias: "cline-free", models: ["m-user"] };
  check("pricing-summary alias cline-free free persis referensi",
    (await post10(aliasFreeBody)).json, refPricingSummary(aliasFreeBody));
  const rusakBody = { providerId: "rusak-x",
    models: ["claude-sonnet-4-6"] };
  check("pricing-summary kv rusak lanjut konstanta persis referensi",
    (await post10(rusakBody)).json, refPricingSummary(rusakBody));
  const orderBody = { models: ["10", "2", "b", null, false, 0, "", "b"] };
  check("pricing-summary urutan integer-like + duplikat + falsy",
    (await post10(orderBody)).json, refPricingSummary(orderBody));
  const sliceBody = { models: [
    ...Array.from({ length: 1000 }, (_, i) => `m${i}`), 12345] };
  const sliceRes = await post10(sliceBody);
  check("pricing-summary slice 1000 persis referensi",
    [sliceRes.json, Object.keys(sliceRes.json.pricing).length],
    [refPricingSummary(sliceBody), 1000]);
  check("pricing-summary body rusak/kosong/bukan objek persis JS",
    [(await post10("bukan json")).json, (await post10("")).json,
     (await post10("[1,2]")).json, (await post10('"teks"')).json],
    [{ pricing: {} }, { pricing: {} }, { pricing: {} }, { pricing: {} }]);
  const nullRes = await post10("null");
  check("pricing-summary body null 500 persis JS",
    [nullRes.status, nullRes.json],
    [500, { error: "Failed to fetch pricing summary" }]);
  check("pricing-summary query diabaikan + CLI token",
    [(await post10(userBody, auth, `${PS}?x=1`)).json,
     (await post10(userBody, { "x-9r-cli-token": CLI_TOKEN })).status],
    [refPricingSummary(userBody), 200]);
  check("pricing-summary jalur Rust tanpa fallback + nol notify",
    [fallbackHits, notifyTotals()], [hits10, notify10]);
  check("pricing-summary anon 401 + CSRF 403 duluan (anon juga)",
    [(await post10(userBody, {})).status,
     (await post10(userBody,
       { ...auth, "sec-fetch-site": "cross-site" })).status,
     (await post10(userBody, { "sec-fetch-site": "cross-site" })).status,
     (await post10(userBody,
       { ...auth, origin: "https://evil.example" })).status,
     (await post10(userBody, { ...auth, origin: "bukan url" })).status],
    [401, 403, 403, 403, 403]);
  // Fallback bentuk body aneh: Node yang menjawab persis JS.
  const bodyWeird10 = [
    ["entri angka", { models: [123] }],
    ["entri bool", { models: [true] }],
    ["entri objek", { models: [{}] }],
    ["entri array", { models: [["m"]] }],
    ["id __proto__", { models: ["__proto__"] }],
    ["base constructor", { models: ["x/constructor"] }],
    ["provider constructor", { providerId: "constructor", models: ["m"] }],
    ["id non-ASCII", { models: ["mé"] }],
    ["surrogate body", '{"models":["\\ud800"]}'],
    ["overflow body", '{"models":["m"],"x":1e999}'],
  ];
  for (const [label, body] of bodyWeird10) {
    check(`pricing-summary fallback ${label}`,
      (await post10(body)).json?.fallback, true);
  }
  // Fallback kv aneh satu per satu, lalu bersihkan.
  const kvWeird10 = [
    ["kunci __proto__", "__proto__", "{}", "prov-x"],
    ["value string", "aneh-x", '"string"', "aneh-x"],
    ["value array", "aneh-x", "[1,2]", "aneh-x"],
    ["harga bukan objek", "aneh-x", '{"m":"mahal"}', "aneh-x"],
    ["field string", "aneh-x", '{"m":{"input":"0"}}', "aneh-x"],
    ["field true", "aneh-x", '{"m":{"input":true}}', "aneh-x"],
    ["integer raksasa", "aneh-x", '{"m":{"input":9007199254740993}}', "aneh-x"],
    ["minus nol", "aneh-x", '{"m":{"input":-0.0}}', "aneh-x"],
    ["surrogate kv", "aneh-x", '{"m":{"input":1,"x":"\\ud800"}}', "aneh-x"],
  ];
  for (const [label, key, value, providerId] of kvWeird10) {
    db.prepare("INSERT INTO kv VALUES ('pricing', ?, ?)").run(key, value);
    check(`pricing-summary fallback kv ${label}`,
      (await post10({ providerId, models: ["m"] })).json?.fallback, true);
    db.prepare("DELETE FROM kv WHERE scope = 'pricing' AND key = ?")
      .run(key);
  }
  db.exec(`INSERT INTO kv VALUES
    ('pricing', 'aneh-x', CAST(x'00ff' AS BLOB))`);
  check("pricing-summary fallback kv value blob",
    (await post10({ providerId: "aneh-x", models: ["m"] })).json?.fallback,
    true);
  db.exec("DELETE FROM kv WHERE scope = 'pricing' AND key = 'aneh-x'");
  // Method/path lain tetap Node walau flag tulis nyala.
  const counts10 = kvCount("pricing");
  const fallbackPaths10 = [
    ["GET", PS, "GET", null],
    ["PUT", PS, "PUT", userBody],
    ["DELETE", PS, "DELETE", ""],
    ["kapital", "/API/MODELS/PRICING-SUMMARY", "POST", userBody],
    ["slash", `${PS}/`, "POST", userBody],
    ["ter-encode", "/api/models/%70ricing-summary", "POST", userBody],
  ];
  for (const [label, p, method, body] of fallbackPaths10) {
    const r = method === "GET"
      ? await rawReq(pricingRead.port, p, auth)
      : await rawReqBody(pricingRead.port, p, auth, method, body);
    check(`pricing-summary fallback ${label}`, r.json?.fallback, true);
  }
  const hitsHead10 = fallbackHits;
  await rawReq(pricingRead.port, PS, auth, "HEAD");
  check("pricing-summary fallback HEAD (hit fallback)",
    fallbackHits, hitsHead10 + 1);
  check("pricing-summary DB utuh + nol notify",
    [kvCount("pricing"), notifyTotals()], [counts10, notify10]);
  // requireLogin=false lokal murni boleh, forwarding tidak.
  setSettings({ requireLogin: false });
  check("pricing-summary requireLogin=false lokal 200 + forwarding 401",
    [(await post10(userBody,
       { host: `127.0.0.1:${pricingRead.port}` })).status,
     (await post10(userBody,
       { host: `127.0.0.1:${pricingRead.port}`,
         "x-forwarded-for": "1.2.3.4" })).status],
    [200, 401]);
  setSettings({ password: "$2a$hash" });
} finally { pricingRead.child.kill(); }
// Flag tulis mati: hasil sama persis (read-only bukan mutasi).
const pricingNoWrite = await startSidecar({
  YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
});
try {
  const body = { providerId: "prov-x", providerAlias: "alias-x",
    models: ["m-user", "claude-sonnet-4-6"] };
  check("pricing-summary flag tulis mati tetap Rust persis referensi",
    (await rawReqBody(pricingNoWrite.port, PS, auth, "POST", body)).json,
    refPricingSummary(body));
} finally { pricingNoWrite.child.kill(); }
const pricingPub = await startSidecar({
  YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
  YUR_PUBLIC_MODE: "1",
});
try {
  const body = { models: ["m"] };
  check("pricing-summary mode publik 404 + CSRF duluan 403",
    [(await rawReqBody(pricingPub.port, PS,
       { "x-yur-public": "1", ...auth }, "POST", body)).status,
     (await rawReqBody(pricingPub.port, PS,
       { "x-yur-public": "1", "sec-fetch-site": "cross-site", ...auth },
       "POST", body)).status],
    [404, 403]);
} finally { pricingPub.child.kill(); }
const pricingOff = await startSidecar({
  DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
});
try {
  check("pricing-summary flag mati fallback",
    (await rawReqBody(pricingOff.port, PS, auth, "POST",
      { models: ["m"] })).json?.fallback, true);
} finally { pricingOff.child.kill(); }
// Tabel kv hilang: fallback Node; dibuat ulang + sesi pulih.
const pricingDrop = await startSidecar({
  YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
});
try {
  db.exec("DROP TABLE kv");
  check("pricing-summary tabel kv hilang fallback Node",
    (await rawReqBody(pricingDrop.port, PS, auth, "POST",
      { models: ["m"] })).json?.fallback, true);
  db.exec(`CREATE TABLE kv (scope TEXT NOT NULL, key TEXT NOT NULL,
    value TEXT NOT NULL, PRIMARY KEY (scope, key));
    INSERT INTO kv VALUES ('yur', 'sessionVersion', '3');
    INSERT INTO kv VALUES ('yur', 'revokedSessions', '{"jti-revoked": 9999999999}')`);
} finally { pricingDrop.child.kill(); }


// ===== Batch API #11: PUT {isActive} + DELETE /api/keys/:id =====
// Konstanta referensi diekstrak dari source JS hidup
// (route [id] error, apiKeysRepo audit/UPDATE/DELETE
// usage) — berubah tanpa port ulang Rust = golden merah.
// Referensi rowToKey ditulis ulang JS hidup dari baris DB;
// secret hanya diperiksa boolean, tidak pernah dicetak.
const keysIdRouteSrc = fs.readFileSync(
  path.join(repoRoot, "src/app/api/keys/[id]/route.js"), "utf8");
const KEY_UPDATE_COLS = apiKeysRepoSrc
  .match(/UPDATE apiKeys SET (name = \?[^`]+?) WHERE id/)[1]
  .split(",").map((s) => s.trim().split(/[ =]/)[0]);
check("keys-id konstanta source JS (error/audit/update/delete-usage)",
  [keysIdRouteSrc.includes('{ error: "Key not found" }'),
   keysIdRouteSrc.includes('{ error: "Failed to update key" }'),
   keysIdRouteSrc.includes('{ error: "Failed to delete key" }'),
   keysIdRouteSrc.includes('{ message: "Key deleted successfully" }'),
   apiKeysRepoSrc.includes('type: "api_key.updated"'),
   apiKeysRepoSrc.includes('type: "api_key.deleted"'),
   apiKeysRepoSrc.includes("DELETE FROM apiKeyQuotaUsage WHERE apiKeyId = ?"),
   KEY_UPDATE_COLS],
  [true, true, true, true, true, true, true,
   ["name", "machineId", "isActive", "accessRestricted", "accessAllow",
    "rpmLimit", "tpmLimit", "keyGroup", "keyTemplate", "routingRules",
    "quotaTokenDaily", "quotaTokenMonthly", "quotaUsdDailyMicro",
    "quotaUsdMonthlyMicro", "quotaIdrDaily", "quotaIdrMonthly"]]);
// rowToKey persis apiKeysRepo.js (tanpa quotaUsage).
function refKeyById(id) {
  const row = keyRowById(id);
  if (!row) return null;
  const normalize = (list) => {
    if (!Array.isArray(list)) return [];
    const seen = new Set(), out = [];
    for (const item of list) {
      if (typeof item !== "string") continue;
      const entry = item.trim();
      if (!entry || seen.has(entry.toLowerCase())) continue;
      seen.add(entry.toLowerCase()); out.push(entry);
    }
    return out;
  };
  const restricted = row.accessRestricted === 1;
  let parsedAllow = [];
  if (restricted && typeof row.accessAllow === "string" && row.accessAllow) {
    try { parsedAllow = JSON.parse(row.accessAllow); } catch { parsedAllow = []; }
  }
  const QUOTA = ["quotaTokenDaily", "quotaTokenMonthly", "quotaUsdDailyMicro",
    "quotaUsdMonthlyMicro", "quotaIdrDaily", "quotaIdrMonthly"];
  return {
    id: row.id, key: null, name: row.name, machineId: row.machineId,
    isActive: row.isActive === 1, createdAt: row.createdAt,
    access: restricted
      ? { restricted: true, allow: normalize(parsedAllow) }
      : { restricted: false, allow: [] },
    rpmLimit: row.rpmLimit ?? null, tpmLimit: row.tpmLimit ?? null,
    keyGroup: row.keyGroup || null, keyTemplate: row.keyTemplate || null,
    routingRules: (() => {
      if (row.routingRules == null) return null;
      try { return JSON.parse(row.routingRules); } catch { return null; }
    })(),
    ...Object.fromEntries(QUOTA.map((f) => [f, row[f] ?? null])),
    keyPrefix: row.keyPrefix || (row.key && !String(row.key).startsWith("hash:")
      ? String(row.key).slice(0, 12) : null),
    mustRotate: row.mustRotate === 1,
  };
}
const KD_HASH = "kdhash0123456789abcdef0123456789abcdef0123456789abcdef01234567";
const seedCanonicalKey = (id) => insKey.run(id, `hash:${KD_HASH}-${id}`,
  `Kunci ${id}`, "m-kd", 1, "2026-12-18T01:00:00.000Z",
  1, '["gpt-5","claude"]', 60, null, "grup-a", "tpl-a", '{"2":2,"b":1}',
  1000, null, 123, null, 50000, null, `${KD_HASH}-${id}`, "sk-yur-kdput", 1);
seedCanonicalKey("kd-put");
seedCanonicalKey("kd-del");
setSettings({ password: "$2a$hash" });
const keyIdMut = await startSidecar({
  YUR_API_RUST: "1", YUR_API_RUST_WRITE: "1", DATA_DIR: dataDir,
  YUR_VERSION: "1.13.4", YUR_INTERNAL_INVALIDATE_TOKEN: INVALIDATE_TOKEN,
});
try {
  const hitsKD = fallbackHits;
  const notifyKD = keyInvalidations.length;
  const beforePut = { ...keyRowById("kd-put") };
  const putOff = await rawReqBody(keyIdMut.port, "/api/keys/kd-put",
    auth, "PUT", { isActive: false });
  check("keys-id PUT status+vary", [putOff.status, putOff.headers.vary],
    [200, "Origin"]);
  check("keys-id PUT isi persis referensi rowToKey JS",
    putOff.json, { key: refKeyById("kd-put") });
  check("keys-id PUT urutan kunci rowToKey",
    Object.keys(putOff.json.key),
    ["id", "key", "name", "machineId", "isActive", "createdAt", "access",
     "rpmLimit", "tpmLimit", "keyGroup", "keyTemplate", "routingRules",
     "quotaTokenDaily", "quotaTokenMonthly", "quotaUsdDailyMicro",
     "quotaUsdMonthlyMicro", "quotaIdrDaily", "quotaIdrMonthly",
     "keyPrefix", "mustRotate"]);
  const afterPut = { ...keyRowById("kd-put") };
  check("keys-id PUT hanya isActive berubah (kuota utuh)",
    [{ ...afterPut, isActive: beforePut.isActive }, afterPut.isActive],
    [beforePut, 0]);
  check("keys-id invalidasi updated satu + token + tanpa cookie/secret",
    [keyInvalidations.length, keyInvalidations.at(-1)?.token,
     keyInvalidations.at(-1)?.cookie,
     Object.keys(keyInvalidations.at(-1)?.payload || {}),
     keyInvalidations.at(-1)?.payload?.type,
     keyInvalidations.at(-1)?.payload?.id,
     keyInvalidations.at(-1)?.payload?.fields,
     JSON.stringify(keyInvalidations.at(-1)?.payload || {}).includes(KD_HASH)],
    [notifyKD + 1, INVALIDATE_TOKEN, null,
     ["v", "eventId", "type", "id", "fields"], "api_key.updated",
     "kd-put", ["isActive"], false]);
  // Toggle balik + nilai sama: tetap 200 + audit tiap sukses.
  const putOn = await rawReqBody(keyIdMut.port, "/api/keys/kd-put",
    auth, "PUT", { isActive: true });
  const putSame = await rawReqBody(keyIdMut.port, "/api/keys/kd-put",
    auth, "PUT", { isActive: true });
  check("keys-id PUT balik + nilai sama 200 audit dua",
    [[putOn.status, putSame.status], putSame.json.key.isActive,
     keyInvalidations.length],
    [[200, 200], true, notifyKD + 3]);
  // 404 deterministik + JSON rusak 500 mendahului 404.
  const put404 = await rawReqBody(keyIdMut.port, "/api/keys/tidak-ada",
    auth, "PUT", { isActive: true });
  check("keys-id PUT tidak ada 404", [put404.status, put404.json],
    [404, { error: "Key not found" }]);
  const del404 = await rawReqBody(keyIdMut.port, "/api/keys/tidak-ada",
    auth, "DELETE", "");
  check("keys-id DELETE tidak ada 404", [del404.status, del404.json],
    [404, { error: "Key not found" }]);
  const putMalformed = await rawReqBody(keyIdMut.port, "/api/keys/kd-put",
    auth, "PUT", "{rusak");
  const putMalformed404 = await rawReqBody(keyIdMut.port,
    "/api/keys/tidak-ada", auth, "PUT", "{rusak");
  check("keys-id PUT JSON rusak 500 (parse sebelum 404)",
    [[putMalformed.status, putMalformed.json],
     [putMalformed404.status, putMalformed404.json]],
    [[500, { error: "Failed to update key" }],
     [500, { error: "Failed to update key" }]]);
  check("keys-id error nol notify + tanpa fallback",
    [keyInvalidations.length, fallbackHits], [notifyKD + 3, hitsKD]);
  // Guard: CSRF sebelum auth, anon 401, CLI token lolos.
  check("keys-id CSRF PUT cross-site sebelum auth",
    (await rawReqBody(keyIdMut.port, "/api/keys/kd-put",
      { "sec-fetch-site": "cross-site" }, "PUT",
      { isActive: false })).status, 403);
  check("keys-id CSRF DELETE Origin beda",
    (await rawReqBody(keyIdMut.port, "/api/keys/kd-del",
      { ...auth, origin: "https://evil.example" }, "DELETE", "")).status,
    403);
  check("keys-id anon PUT/DELETE 401",
    [(await rawReqBody(keyIdMut.port, "/api/keys/kd-put", {}, "PUT",
      { isActive: false })).status,
     (await rawReqBody(keyIdMut.port, "/api/keys/kd-del", {}, "DELETE",
      "")).status],
    [401, 401]);
  check("keys-id CLI token PUT 200",
    (await rawReqBody(keyIdMut.port, "/api/keys/kd-put",
      { "x-9r-cli-token": CLI_TOKEN }, "PUT",
      { isActive: true })).status, 200);
  // Fallback body: patch/kuota/koersi/varian path/method.
  const fallbackBodyKD = [
    ["kuota budget-per-key", "/api/keys/kd-put", "PUT",
      { isActive: false, quotaTokenDaily: 100 }],
    ["kuota null", "/api/keys/kd-put", "PUT",
      { isActive: false, quotaIdrMonthly: null }],
    // access/keyGroup/routingRules kini subset Rust
    // batch #18 (kasus suksesnya di section batch #18).
    ["resetQuotaUsage", "/api/keys/kd-put", "PUT",
      { isActive: false, resetQuotaUsage: true }],
    ["rpmLimit", "/api/keys/kd-put", "PUT",
      { isActive: false, rpmLimit: 60 }],
    ["body kosong", "/api/keys/kd-put", "PUT", {}],
    ["isActive angka", "/api/keys/kd-put", "PUT", { isActive: 0 }],
    ["isActive string", "/api/keys/kd-put", "PUT", { isActive: "false" }],
    ["body null", "/api/keys/kd-put", "PUT", "null"],
    ["body array", "/api/keys/kd-put", "PUT", [{ isActive: false }]],
    ["kapital", "/API/KEYS/kd-put", "PUT", { isActive: false }],
    ["trailing slash", "/api/keys/kd-put/", "PUT", { isActive: false }],
    ["segmen tambahan", "/api/keys/kd-put/extra", "PUT",
      { isActive: false }],
    ["id kepanjangan", `/api/keys/${"i".repeat(401)}`, "PUT",
      { isActive: false }],
    ["POST by id tetap Node", "/api/keys/kd-put", "POST",
      { isActive: false }],
    ["PATCH by id tetap Node", "/api/keys/kd-put", "PATCH",
      { isActive: false }],
    ["id ter-encode slash", "/api/keys/kd%2fput", "PUT",
      { isActive: false }],
  ];
  for (const [label, p, method, body] of fallbackBodyKD) {
    const r = await rawReqBody(keyIdMut.port, p, auth, method, body);
    check(`keys-id fallback ${label}`, r.json?.fallback, true);
  }
  check("keys-id fallback body DB utuh",
    [keyRowById("kd-put").isActive, keyRowById("kd-put").quotaTokenDaily],
    [1, 1000]);
  // Traversal backslash hasil decode ditolak sidecar,
  // tidak di-proxy berubah path ke Node.
  const hitsBeforeTraversal = fallbackHits;
  const traversal = await rawReqBody(keyIdMut.port,
    "/api/keys/%2e%2e%5csettings", auth, "PUT", { isActive: false });
  check("keys-id traversal backslash 404 tanpa proxy",
    [traversal.status, fallbackHits], [404, hitsBeforeTraversal]);
  // Fallback baris non-kanonis satu per satu.
  const nonCanonicalKD = [
    ["accessAllow belum normalize", { accessAllow: '[" GPT-5 ","gpt-5"]' }],
    ["accessRestricted null", { accessRestricted: null }],
    ["accessRestricted 2", { accessRestricted: 2 }],
    ["keyGroup kosong", { keyGroup: "" }],
    ["routingRules rusak", { routingRules: "rusak" }],
    ["routingRules 1e2", { routingRules: '{"x":1e2}' }],
    ["routingRules urutan bukan JS", { routingRules: '{"b":1,"2":2}' }],
    ["kuota teks", { quotaTokenDaily: "1000x" }],
    ["keyPrefix kosong", { keyPrefix: null }],
    ["nama blob", { name: Buffer.from([1, 2, 3]) }],
  ];
  for (const [label, patch] of nonCanonicalKD) {
    seedCanonicalKey("kd-nc");
    const cols = Object.keys(patch);
    db.prepare(`UPDATE apiKeys SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE id = 'kd-nc'`)
      .run(...cols.map((c) => patch[c]));
    const r = await rawReqBody(keyIdMut.port, "/api/keys/kd-nc",
      auth, "PUT", { isActive: false });
    check(`keys-id fallback non-kanonis ${label}`,
      [r.json?.fallback, keyRowById("kd-nc").isActive], [true, 1]);
    db.prepare("DELETE FROM apiKeys WHERE id = 'kd-nc'").run();
  }
  // DELETE usage masih ada / yatim: fallback, semua utuh.
  seedCanonicalKey("kd-usage");
  insUsage.run("kd-usage", "day", seedPk.day, 1, 0, 0, 1, 0,
    "2026-12-18T01:00:00.000Z");
  insUsage.run("kd-yatim", "day", seedPk.day, 1, 0, 0, 1, 0,
    "2026-12-18T01:00:00.000Z");
  check("keys-id DELETE usage ada fallback + utuh",
    [(await rawReqBody(keyIdMut.port, "/api/keys/kd-usage", auth,
      "DELETE", "")).json?.fallback,
     !!keyRowById("kd-usage"),
     db.prepare("SELECT COUNT(*) AS n FROM apiKeyQuotaUsage WHERE apiKeyId = 'kd-usage'").get().n],
    [true, true, 1]);
  check("keys-id DELETE usage yatim fallback + utuh",
    [(await rawReqBody(keyIdMut.port, "/api/keys/kd-yatim", auth,
      "DELETE", "")).json?.fallback,
     db.prepare("SELECT COUNT(*) AS n FROM apiKeyQuotaUsage WHERE apiKeyId = 'kd-yatim'").get().n],
    [true, 1]);
  db.exec("DELETE FROM apiKeyQuotaUsage WHERE apiKeyId IN ('kd-usage', 'kd-yatim'); DELETE FROM apiKeys WHERE id = 'kd-usage'");
  // DELETE sukses + notify + GET list tidak melihatnya.
  const notifyBeforeDel = keyInvalidations.length;
  const delOk = await rawReqBody(keyIdMut.port, "/api/keys/kd-del",
    auth, "DELETE", "");
  check("keys-id DELETE sukses pesan persis",
    [delOk.status, delOk.json, !!keyRowById("kd-del")],
    [200, { message: "Key deleted successfully" }, false]);
  check("keys-id invalidasi deleted satu + payload persis",
    [keyInvalidations.length,
     Object.keys(keyInvalidations.at(-1)?.payload || {}),
     keyInvalidations.at(-1)?.payload?.type,
     keyInvalidations.at(-1)?.payload?.id,
     JSON.stringify(keyInvalidations.at(-1)?.payload || {}).includes(KD_HASH)],
    [notifyBeforeDel + 1, ["v", "eventId", "type", "id"],
     "api_key.deleted", "kd-del", false]);
  setFxCache({ ...fxCache, fetchedAt: Date.now() });
  const listAfterDel = await rawReqBody(keyIdMut.port, "/api/keys",
    auth, "GET", "");
  check("keys-id GET list sesudah DELETE tanpa kd-del/secret",
    [listAfterDel.json.keys.some((k) => k.id === "kd-del"),
     JSON.stringify(listAfterDel.json).includes(KD_HASH)],
    [false, false]);
  check("keys-id DELETE ulang 404 nol notify",
    [(await rawReqBody(keyIdMut.port, "/api/keys/kd-del", auth,
      "DELETE", "")).status, keyInvalidations.length],
    [404, notifyBeforeDel + 1]);
  // requireLogin=false lokal murni boleh toggle.
  setSettings({ requireLogin: false });
  check("keys-id requireLogin=false lokal PUT 200",
    (await rawReqBody(keyIdMut.port, "/api/keys/kd-put",
      { host: `127.0.0.1:${keyIdMut.port}` }, "PUT",
      { isActive: false })).status, 200);
  setSettings({ password: "$2a$hash" });
  // Konkurensi: PUT berlawanan dua 200; PUT+DELETE tanpa 500.
  const racePut = await Promise.all([
    rawReqBody(keyIdMut.port, "/api/keys/kd-put", auth, "PUT",
      { isActive: true }),
    rawReqBody(keyIdMut.port, "/api/keys/kd-put", auth, "PUT",
      { isActive: false }),
  ]);
  check("keys-id balapan PUT dua 200",
    racePut.map((r) => r.status), [200, 200]);
  seedCanonicalKey("kd-race");
  const racePutDel = await Promise.all([
    rawReqBody(keyIdMut.port, "/api/keys/kd-race", auth, "PUT",
      { isActive: false }),
    rawReqBody(keyIdMut.port, "/api/keys/kd-race", auth, "DELETE", ""),
  ]);
  check("keys-id balapan PUT+DELETE tanpa 500 baris hilang",
    [racePutDel.every((r) => [200, 404].includes(r.status)),
     !!keyRowById("kd-race")],
    [true, false]);
  // Trigger di apiKeys: fallback PUT+DELETE, lalu dibuang.
  db.exec("CREATE TRIGGER kd_trg AFTER UPDATE ON apiKeys BEGIN SELECT 1; END");
  check("keys-id trigger fallback PUT+DELETE + utuh",
    [(await rawReqBody(keyIdMut.port, "/api/keys/kd-put", auth, "PUT",
      { isActive: true })).json?.fallback,
     (await rawReqBody(keyIdMut.port, "/api/keys/kd-put", auth,
      "DELETE", "")).json?.fallback,
     !!keyRowById("kd-put")],
    [true, true, true]);
  db.exec("DROP TRIGGER kd_trg");
  // Tabel usage hilang: DELETE fallback (JS menelan error).
  db.exec("DROP TABLE apiKeyQuotaUsage");
  check("keys-id DELETE tabel usage hilang fallback + utuh",
    [(await rawReqBody(keyIdMut.port, "/api/keys/kd-put", auth,
      "DELETE", "")).json?.fallback, !!keyRowById("kd-put")],
    [true, true]);
  db.exec(`CREATE TABLE apiKeyQuotaUsage (apiKeyId TEXT NOT NULL,
    periodType TEXT NOT NULL, periodKey TEXT NOT NULL,
    tokensUsed INTEGER NOT NULL DEFAULT 0,
    costMicroUsdUsed INTEGER NOT NULL DEFAULT 0,
    costIdrMicroUsed INTEGER NOT NULL DEFAULT 0,
    requests INTEGER NOT NULL DEFAULT 0,
    unknownCostRequests INTEGER NOT NULL DEFAULT 0,
    updatedAt TEXT NOT NULL,
    PRIMARY KEY (apiKeyId, periodType, periodKey))`);
} finally { keyIdMut.child.kill(); }


// ===== Batch API #12: PUT {isActive} + DELETE /api/providers/:id =====
// Konstanta referensi diekstrak dari source JS hidup
// (route [id] error, connectionsRepo audit deleted +
// reorderInTx) — berubah tanpa port ulang Rust = golden
// merah. Referensi respons PUT ditulis ulang JS hidup
// dari baris DB; secret hanya diperiksa boolean.
const providersIdRouteSrc = fs.readFileSync(
  path.join(repoRoot, "src/app/api/providers/[id]/route.js"), "utf8");
check("providers-id konstanta source JS (error/audit/reorder)",
  [providersIdRouteSrc.includes('{ error: "Connection not found" }'),
   providersIdRouteSrc.includes('{ error: "Failed to update connection" }'),
   providersIdRouteSrc.includes('{ error: "Failed to delete connection" }'),
   providersIdRouteSrc.includes('{ message: "Connection deleted successfully" }'),
   connectionsRepoSrc.includes('type: "connection.deleted"'),
   connectionsRepoSrc.includes("reorderInTx(db, row.provider)"),
   connectionsRepoSrc.includes("(a.priority || 0) - (b.priority || 0)"),
   connectionsRepoSrc.includes("new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0)"),
   connectionsRepoSrc.includes("if (data.priority !== undefined) reorderInTx")],
  [true, true, true, true, true, true, true, true, true]);
// Referensi PUT route+repo: rowToConn -> merge isActive +
// PSD existing -> updatedAt baris sesudah tulis ->
// toProviderConnectionResponse (strip empat field; PSD
// strip session/opendesign hanya aws/opendesign ada).
function refConnPutResponse(id, active) {
  const row = connRowById(id);
  const { data: extra, state, error } = refDecrypt(JSON.parse(row.data), row.id);
  const conn = { ...extra, id: row.id, provider: row.provider,
    authType: row.authType, name: row.name, email: row.email,
    priority: row.priority, isActive: active,
    createdAt: row.createdAt, updatedAt: row.updatedAt,
    encryptionState: state };
  if (state === "error") conn.encryptionError = error || "Gagal dekripsi";
  if (extra.providerSpecificData !== undefined)
    conn.providerSpecificData = { ...extra.providerSpecificData };
  return { connection: stripSecretsDeepRef(conn) };
}
const insConn12 = db.prepare(
  "INSERT INTO providerConnections VALUES (?,?,?,?,?,?,?,?,?,?)");
const seedConn12 = (id, provider, authType, name, email, priority,
    isActive, data, updatedAt = "2026-12-18T01:00:00.000Z") =>
  insConn12.run(id, provider, authType, name, email, priority, isActive,
    typeof data === "string" ? data : JSON.stringify(data),
    "2026-12-18T01:00:00.000Z", updatedAt);
const PD_SECRET = "sk-golden-provider-id-0123456789";
seedConn12("pd-put", "anthropic", "apikey", "Kunci PD", null, 2, 1, {
  testStatus: "unknown",
  providerSpecificData: { connectionProxyEnabled: false, connectionNoProxy: "" },
  _yurEnc: encryptEnvelope({ '["apiKey"]': PD_SECRET }, "pd-put"),
});
seedConn12("pd-oauth", "codex", "oauth", "OAuth PD", "pd@example.com", 1, 1, {
  displayName: "PD OAuth", defaultModel: "gpt-5",
  providerSpecificData: { chatgptAccountId: "ws-pd" },
  _yurEnc: encryptEnvelope({
    '["accessToken"]': "at-pd-rahasia",
    '["refreshToken"]': "rt-pd-rahasia",
    '["idToken"]': "it-pd-rahasia",
  }, "pd-oauth"),
});
seedConn12("pd-none", "openrouter", "apikey", "None PD", null, 3, 0,
  { testStatus: "active" });
setSettings({ password: "$2a$hash" });
const provIdMut = await startSidecar({
  YUR_API_RUST: "1", YUR_API_RUST_WRITE: "1", DATA_DIR: dataDir,
  YUR_VERSION: "1.13.4", YUR_INTERNAL_INVALIDATE_TOKEN: INVALIDATE_TOKEN,
});
try {
  const hitsPD = fallbackHits;
  const notifyPD = connectionInvalidations.length;
  const beforePutPD = { ...connRowById("pd-put") };
  const putOffPD = await rawReqBody(provIdMut.port, "/api/providers/pd-put",
    auth, "PUT", { isActive: false });
  check("providers-id PUT status+vary", [putOffPD.status, putOffPD.headers.vary],
    [200, "Origin"]);
  check("providers-id PUT isi persis referensi JS",
    putOffPD.json, refConnPutResponse("pd-put", false));
  check("providers-id PUT urutan kunci respons",
    Object.keys(putOffPD.json.connection || {}),
    ["testStatus", "providerSpecificData", "id", "provider", "authType",
     "name", "email", "priority", "isActive", "createdAt", "updatedAt",
     "encryptionState"]);
  const afterPutPD = { ...connRowById("pd-put") };
  check("providers-id PUT data byte-identik + kolom lain utuh",
    [afterPutPD.data === beforePutPD.data,
     { ...afterPutPD, isActive: beforePutPD.isActive,
       updatedAt: beforePutPD.updatedAt },
     afterPutPD.isActive,
     /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(afterPutPD.updatedAt),
     afterPutPD.updatedAt !== beforePutPD.updatedAt,
     connSecretOk(afterPutPD, PD_SECRET),
     JSON.stringify(putOffPD.json).includes(PD_SECRET)],
    [true, beforePutPD, 0, true, true, true, false]);
  check("providers-id PUT nol notify (JS tanpa audit)",
    connectionInvalidations.length, notifyPD);
  const putOnPD = await rawReqBody(provIdMut.port, "/api/providers/pd-put",
    auth, "PUT", { isActive: true });
  const putSamePD = await rawReqBody(provIdMut.port, "/api/providers/pd-put",
    auth, "PUT", { isActive: true });
  check("providers-id PUT balik + nilai sama 200 nol notify",
    [[putOnPD.status, putSamePD.status],
     putSamePD.json.connection.isActive, connectionInvalidations.length],
    [[200, 200], true, notifyPD]);
  // OAuth: tiga token terenkripsi di-strip, extra utuh.
  const putOauth = await rawReqBody(provIdMut.port, "/api/providers/pd-oauth",
    auth, "PUT", { isActive: false });
  check("providers-id PUT oauth persis referensi tanpa token keluar",
    [putOauth.status, putOauth.json,
     ["at-pd-rahasia", "rt-pd-rahasia", "it-pd-rahasia"]
       .some((s) => JSON.stringify(putOauth.json).includes(s))],
    [200, refConnPutResponse("pd-oauth", false), false]);
  // State none tanpa PSD/secret.
  const putNone = await rawReqBody(provIdMut.port, "/api/providers/pd-none",
    auth, "PUT", { isActive: true });
  check("providers-id PUT state none persis referensi",
    [putNone.status, putNone.json],
    [200, refConnPutResponse("pd-none", true)]);
  // Id panjang: PUT tanpa audit tetap Rust, DELETE fallback.
  const longIdPD = "p".repeat(401);
  seedConn12(longIdPD, "anthropic", "apikey", "Panjang", null, 1, 1,
    { testStatus: "active" });
  check("providers-id PUT id 401 tetap 200",
    (await rawReqBody(provIdMut.port, `/api/providers/${longIdPD}`,
      auth, "PUT", { isActive: false })).status, 200);
  check("providers-id DELETE id 401 fallback + utuh",
    [(await rawReqBody(provIdMut.port, `/api/providers/${longIdPD}`,
      auth, "DELETE", "")).json?.fallback, !!connRowById(longIdPD)],
    [true, true]);
  db.prepare("DELETE FROM providerConnections WHERE id = ?").run(longIdPD);
  // 404 deterministik + JSON rusak 500 mendahului 404.
  const put404PD = await rawReqBody(provIdMut.port,
    "/api/providers/tidak-ada", auth, "PUT", { isActive: true });
  check("providers-id PUT tidak ada 404", [put404PD.status, put404PD.json],
    [404, { error: "Connection not found" }]);
  const del404PD = await rawReqBody(provIdMut.port,
    "/api/providers/tidak-ada", auth, "DELETE", "");
  check("providers-id DELETE tidak ada 404",
    [del404PD.status, del404PD.json],
    [404, { error: "Connection not found" }]);
  const putMalformedPD = await rawReqBody(provIdMut.port,
    "/api/providers/pd-put", auth, "PUT", "{rusak");
  const putMalformed404PD = await rawReqBody(provIdMut.port,
    "/api/providers/tidak-ada", auth, "PUT", "{rusak");
  check("providers-id PUT JSON rusak 500 (parse sebelum 404)",
    [[putMalformedPD.status, putMalformedPD.json],
     [putMalformed404PD.status, putMalformed404PD.json]],
    [[500, { error: "Failed to update connection" }],
     [500, { error: "Failed to update connection" }]]);
  // +1 fallback: DELETE id 401 di atas memang fallback Node.
  check("providers-id error nol notify + tanpa fallback lain",
    [connectionInvalidations.length, fallbackHits], [notifyPD, hitsPD + 1]);
  // Guard: CSRF sebelum auth, anon 401, CLI token lolos.
  check("providers-id CSRF PUT cross-site sebelum auth",
    (await rawReqBody(provIdMut.port, "/api/providers/pd-put",
      { "sec-fetch-site": "cross-site" }, "PUT",
      { isActive: false })).status, 403);
  check("providers-id CSRF DELETE Origin beda",
    (await rawReqBody(provIdMut.port, "/api/providers/pd-put",
      { ...auth, origin: "https://evil.example" }, "DELETE", "")).status,
    403);
  check("providers-id anon PUT/DELETE 401",
    [(await rawReqBody(provIdMut.port, "/api/providers/pd-put", {}, "PUT",
      { isActive: false })).status,
     (await rawReqBody(provIdMut.port, "/api/providers/pd-put", {},
      "DELETE", "")).status],
    [401, 401]);
  check("providers-id CLI token PUT 200",
    (await rawReqBody(provIdMut.port, "/api/providers/pd-put",
      { "x-9r-cli-token": CLI_TOKEN }, "PUT",
      { isActive: true })).status, 200);
  // Fallback body/path/method/subroute statis.
  const fallbackBodyPD = [
    // {priority}/{name} sukses Rust sejak batch #17,
    // diuji di seksi providers-pn di akhir file.
    ["apiKey", "/api/providers/pd-put", "PUT",
      { isActive: false, apiKey: "sk-baru" }],
    ["PSD", "/api/providers/pd-put", "PUT",
      { providerSpecificData: { syncedModelsAt: "x" } }],
    ["proxyPoolId", "/api/providers/pd-put", "PUT", { proxyPoolId: null }],
    ["connectionProxy", "/api/providers/pd-put", "PUT",
      { connectionProxyEnabled: false }],
    ["testStatus", "/api/providers/pd-put", "PUT",
      { isActive: false, testStatus: "active" }],
    ["body kosong", "/api/providers/pd-put", "PUT", {}],
    ["isActive angka", "/api/providers/pd-put", "PUT", { isActive: 0 }],
    ["isActive string", "/api/providers/pd-put", "PUT",
      { isActive: "false" }],
    ["body null", "/api/providers/pd-put", "PUT", "null"],
    ["body array", "/api/providers/pd-put", "PUT", [{ isActive: false }]],
    ["kapital", "/API/PROVIDERS/pd-put", "PUT", { isActive: false }],
    ["trailing slash", "/api/providers/pd-put/", "PUT",
      { isActive: false }],
    ["segmen tambahan", "/api/providers/pd-put/models", "PUT",
      { isActive: false }],
    ["POST by id tetap Node", "/api/providers/pd-put", "POST",
      { isActive: false }],
    ["PATCH by id tetap Node", "/api/providers/pd-put", "PATCH",
      { isActive: false }],
    ["subroute statis validate", "/api/providers/validate", "PUT",
      { isActive: false }],
    ["subroute statis import", "/api/providers/import", "DELETE", ""],
    ["id ter-encode slash", "/api/providers/pd%2fput", "PUT",
      { isActive: false }],
  ];
  for (const [label, p, method, body] of fallbackBodyPD) {
    const r = await rawReqBody(provIdMut.port, p, auth, method, body);
    check(`providers-id fallback ${label}`, r.json?.fallback, true);
  }
  check("providers-id fallback body DB utuh",
    [connRowById("pd-put").isActive,
     connSecretOk(connRowById("pd-put"), PD_SECRET)],
    [1, true]);
  const hitsBeforeTraversalPD = fallbackHits;
  const traversalPD = await rawReqBody(provIdMut.port,
    "/api/providers/%2e%2e%5csettings", auth, "PUT", { isActive: false });
  check("providers-id traversal backslash 404 tanpa proxy",
    [traversalPD.status, fallbackHits], [404, hitsBeforeTraversalPD]);
  // Fallback baris non-kanonis satu per satu.
  const tamperedPD = encryptEnvelope({ '["apiKey"]': "sk-err-pd" }, "pd-nc");
  tamperedPD.data = (tamperedPD.data[0] === "A" ? "B" : "A") +
    tamperedPD.data.slice(1);
  const nonCanonicalPD = [
    ["plaintext secret", { apiKey: "sk-plain-pd" }, {}],
    ["envelope error", { _yurEnc: tamperedPD }, {}],
    ["envelope tanpa secret",
      { _yurEnc: encryptEnvelope({}, "pd-nc") }, {}],
    ["secret PSD proxy kosong", {
      providerSpecificData: { connectionProxyUrl: "" },
      _yurEnc: encryptEnvelope({ '["apiKey"]': "sk-x" }, "pd-nc"),
    }, {}],
    ["clientSecret level atas", {
      clientSecret: "s3cr3t-pd",
      _yurEnc: encryptEnvelope({ '["apiKey"]': "sk-x" }, "pd-nc"),
    }, {}],
    ["PSD null", { providerSpecificData: null }, {}],
    ["data spasi", '{ "testStatus": "active" }', {}],
    ["data angka 1e2", '{"globalPriority":1e2}', {}],
    ["kunci kolom extra", { id: "evil" }, {}],
    ["priority teks", { testStatus: "active" }, { priority: "2x" }],
    ["nama blob", { testStatus: "active" },
      { name: Buffer.from([1, 2, 3]) }],
  ];
  for (const [label, data, patch] of nonCanonicalPD) {
    seedConn12("pd-nc", "anthropic", "apikey", "NC", null, 1, 1, data);
    const cols = Object.keys(patch);
    if (cols.length) {
      db.prepare(`UPDATE providerConnections SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE id = 'pd-nc'`)
        .run(...cols.map((c) => patch[c]));
    }
    const r = await rawReqBody(provIdMut.port, "/api/providers/pd-nc",
      auth, "PUT", { isActive: false });
    check(`providers-id fallback non-kanonis ${label}`,
      [r.json?.fallback, connRowById("pd-nc").isActive], [true, 1]);
    db.prepare("DELETE FROM providerConnections WHERE id = 'pd-nc'").run();
  }
  // PSD sessionToken kini kanonis (strip rekursif JS/Rust):
  // PUT sukses di Rust, bukan fallback. Kasus ini menggantikan
  // entri non-kanonis yang dihapus b8f39945, total tetap 1488.
  seedConn12("pd-nc", "anthropic", "apikey", "NC", null, 1, 1,
    { providerSpecificData: { sessionToken: null } });
  const psdToken = await rawReqBody(provIdMut.port,
    "/api/providers/pd-nc", auth, "PUT", { isActive: false });
  check("providers-id PSD sessionToken kanonis strip rekursif",
    [psdToken.status, psdToken.json?.fallback ?? null,
     connRowById("pd-nc").isActive, psdToken.json],
    [200, null, 0, refConnPutResponse("pd-nc", false)]);
  db.prepare("DELETE FROM providerConnections WHERE id = 'pd-nc'").run();
  // DELETE tengah pool: sibling ternomori ulang 1..N.
  for (let i = 1; i <= 4; i++) {
    seedConn12(`pd-pool-${i}`, "pd-pool", "apikey", `Pool ${i}`, null,
      i, 1, { testStatus: "active" },
      `2026-12-18T0${i}:00:00.000Z`);
  }
  const notifyBeforeDelPD = connectionInvalidations.length;
  const delOkPD = await rawReqBody(provIdMut.port,
    "/api/providers/pd-pool-2", auth, "DELETE", "");
  check("providers-id DELETE sukses pesan persis",
    [delOkPD.status, delOkPD.json, !!connRowById("pd-pool-2")],
    [200, { message: "Connection deleted successfully" }, false]);
  check("providers-id DELETE reorder sibling 1..N",
    [1, 3, 4].map((i) => connRowById(`pd-pool-${i}`).priority),
    [1, 2, 3]);
  check("providers-id invalidasi deleted satu + payload persis",
    [connectionInvalidations.length,
     connectionInvalidations.at(-1)?.token,
     connectionInvalidations.at(-1)?.cookie,
     Object.keys(connectionInvalidations.at(-1)?.payload || {}),
     connectionInvalidations.at(-1)?.payload?.type,
     connectionInvalidations.at(-1)?.payload?.id,
     JSON.stringify(connectionInvalidations.at(-1)?.payload || {})
       .includes(PD_SECRET)],
    [notifyBeforeDelPD + 1, INVALIDATE_TOKEN, null,
     ["v", "eventId", "type", "id"], "connection.deleted",
     "pd-pool-2", false]);
  const listAfterDelPD = await rawReqBody(provIdMut.port, "/api/providers",
    auth, "GET", "");
  check("providers-id GET list sesudah DELETE tanpa id/secret",
    [listAfterDelPD.json.connections.some((c) => c.id === "pd-pool-2"),
     JSON.stringify(listAfterDelPD.json).includes(PD_SECRET)],
    [false, false]);
  check("providers-id DELETE ulang 404 nol notify",
    [(await rawReqBody(provIdMut.port, "/api/providers/pd-pool-2", auth,
      "DELETE", "")).status, connectionInvalidations.length],
    [404, notifyBeforeDelPD + 1]);
  // DELETE tie priority/updatedAt/null/epoch persis reorder JS.
  seedConn12("pd-tie-b", "pd-tie", "apikey", "B", null, 2, 1, {},
    "2026-12-18T01:00:00.000Z");
  seedConn12("pd-tie-a", "pd-tie", "apikey", "A", null, 2, 1, {},
    "2026-12-18T02:00:00.000Z");
  // updatedAt "" = epoch 0 persis `updatedAt || 0` JS
  // (skema golden NOT NULL; NULL sibling di unit Rust).
  seedConn12("pd-tie-c", "pd-tie", "apikey", "C", null, null, 1, {}, "");
  seedConn12("pd-tie-d", "pd-tie", "apikey", "D", null, 0, 1, {},
    "2026-12-18T03:00:00.000Z");
  seedConn12("pd-tie-target", "pd-tie", "apikey", "T", null, 9, 1, {});
  const delTie = await rawReqBody(provIdMut.port,
    "/api/providers/pd-tie-target", auth, "DELETE", "");
  check("providers-id DELETE reorder tie/null/epoch persis JS",
    [delTie.status,
     ["pd-tie-d", "pd-tie-c", "pd-tie-a", "pd-tie-b"]
       .map((id) => connRowById(id).priority)],
    [200, [1, 2, 3, 4]]);
  // Fallback DELETE sibling/provider non-kanonis.
  seedConn12("pd-bad-target", "pd-bad", "apikey", "T", null, 1, 1, {});
  seedConn12("pd-bad-sib", "pd-bad", "apikey", "S", null, "1x", 1, {});
  check("providers-id DELETE sibling priority teks fallback + utuh",
    [(await rawReqBody(provIdMut.port, "/api/providers/pd-bad-target",
      auth, "DELETE", "")).json?.fallback,
     !!connRowById("pd-bad-target")],
    [true, true]);
  db.prepare("UPDATE providerConnections SET priority = 2, updatedAt = '17 Dec 2026' WHERE id = 'pd-bad-sib'").run();
  check("providers-id DELETE sibling updatedAt bebas fallback + utuh",
    [(await rawReqBody(provIdMut.port, "/api/providers/pd-bad-target",
      auth, "DELETE", "")).json?.fallback,
     !!connRowById("pd-bad-target")],
    [true, true]);
  db.exec("DELETE FROM providerConnections WHERE provider = 'pd-bad'");
  seedConn12("pd-blobprov", Buffer.from([9, 9]), "apikey", "BP", null,
    1, 1, {});
  check("providers-id DELETE provider blob fallback + utuh",
    [(await rawReqBody(provIdMut.port, "/api/providers/pd-blobprov",
      auth, "DELETE", "")).json?.fallback,
     !!connRowById("pd-blobprov")],
    [true, true]);
  db.prepare("DELETE FROM providerConnections WHERE id = 'pd-blobprov'").run();
  // requireLogin=false lokal murni boleh toggle.
  setSettings({ requireLogin: false });
  check("providers-id requireLogin=false lokal PUT 200",
    (await rawReqBody(provIdMut.port, "/api/providers/pd-put",
      { host: `127.0.0.1:${provIdMut.port}` }, "PUT",
      { isActive: false })).status, 200);
  setSettings({ password: "$2a$hash" });
  // Konkurensi: PUT berlawanan dua 200 nol notify;
  // PUT+DELETE tanpa 500; DELETE sibling pool tetap 1..N.
  const notifyBeforeRacePD = connectionInvalidations.length;
  const racePutPD = await Promise.all([
    rawReqBody(provIdMut.port, "/api/providers/pd-put", auth, "PUT",
      { isActive: true }),
    rawReqBody(provIdMut.port, "/api/providers/pd-put", auth, "PUT",
      { isActive: false }),
  ]);
  check("providers-id balapan PUT dua 200 nol notify",
    [racePutPD.map((r) => r.status), connectionInvalidations.length],
    [[200, 200], notifyBeforeRacePD]);
  seedConn12("pd-race", "pd-race-pool", "apikey", "Race", null, 1, 1,
    { testStatus: "active" });
  const racePutDelPD = await Promise.all([
    rawReqBody(provIdMut.port, "/api/providers/pd-race", auth, "PUT",
      { isActive: false }),
    rawReqBody(provIdMut.port, "/api/providers/pd-race", auth, "DELETE", ""),
  ]);
  check("providers-id balapan PUT+DELETE tanpa 500 baris hilang",
    [racePutDelPD.every((r) => [200, 404].includes(r.status)),
     !!connRowById("pd-race")],
    [true, false]);
  for (let i = 1; i <= 4; i++) {
    seedConn12(`pd-r${i}`, "pd-race2", "apikey", `R${i}`, null, i, 1, {},
      `2026-12-18T0${i}:00:00.000Z`);
  }
  const raceDelPD = await Promise.all([
    rawReqBody(provIdMut.port, "/api/providers/pd-r2", auth, "DELETE", ""),
    rawReqBody(provIdMut.port, "/api/providers/pd-r3", auth, "DELETE", ""),
  ]);
  check("providers-id balapan DELETE sibling pool akhir 1..N",
    [raceDelPD.map((r) => r.status),
     [connRowById("pd-r1").priority, connRowById("pd-r4").priority]
       .sort((a, b) => a - b)],
    [[200, 200], [1, 2]]);
  // Trigger di providerConnections: fallback PUT+DELETE.
  db.exec("CREATE TRIGGER pd_trg AFTER UPDATE ON providerConnections BEGIN SELECT 1; END");
  check("providers-id trigger fallback PUT+DELETE + utuh",
    [(await rawReqBody(provIdMut.port, "/api/providers/pd-put", auth,
      "PUT", { isActive: true })).json?.fallback,
     (await rawReqBody(provIdMut.port, "/api/providers/pd-put", auth,
      "DELETE", "")).json?.fallback,
     !!connRowById("pd-put")],
    [true, true, true]);
  db.exec("DROP TRIGGER pd_trg");
} finally { provIdMut.child.kill(); }


// ===== Batch API #13: PUT/DELETE provider-nodes + proxy-pools =====
// Konstanta referensi diekstrak dari source JS hidup
// (route [id] error/urutan, nodesRepo audit fields/LIKE,
// proxyPoolsRepo tanpa audit, route pool 409/mask) —
// berubah tanpa port ulang Rust = golden merah.
const nodeIdRouteSrc = fs.readFileSync(
  path.join(repoRoot, "src/app/api/provider-nodes/[id]/route.js"), "utf8");
const poolIdRouteSrc = fs.readFileSync(
  path.join(repoRoot, "src/app/api/proxy-pools/[id]/route.js"), "utf8");
const nodesRepoSrc13 = fs.readFileSync(
  path.join(repoRoot, "src/lib/db/repos/nodesRepo.js"), "utf8");
const poolsRepoSrc13 = fs.readFileSync(
  path.join(repoRoot, "src/lib/db/repos/proxyPoolsRepo.js"), "utf8");
check("nodes-pools-id konstanta source JS (error/audit/LIKE/409)",
  [nodeIdRouteSrc.includes('{ error: "Provider node not found" }'),
   nodeIdRouteSrc.includes('{ error: "Failed to update provider node" }'),
   nodeIdRouteSrc.includes('{ error: "Failed to delete provider node" }'),
   nodeIdRouteSrc.includes('{ error: "Base URL is required" }'),
   nodeIdRouteSrc.includes("getProviderConnections({ provider: id })"),
   nodesRepoSrc13.includes('type: "provider_node.updated"'),
   nodesRepoSrc13.includes("fields: Object.keys(data || {})"),
   nodesRepoSrc13.includes('type: "provider_node.deleted"'),
   nodesRepoSrc13.includes("key LIKE ?"),
   poolIdRouteSrc.includes('{ error: "Proxy pool not found" }'),
   poolIdRouteSrc.includes('{ error: "Failed to update proxy pool" }'),
   poolIdRouteSrc.includes('{ error: "Failed to delete proxy pool" }'),
   poolIdRouteSrc.includes('error: "Proxy pool is currently in use"'),
   poolIdRouteSrc.includes('maskRelaySecret(pool.proxyUrl||"")'),
   poolIdRouteSrc.includes(
     "Masked credentials can only be restored for the same origin and path"),
   poolIdRouteSrc.includes('k.toLowerCase() === "relay_secret" && v === "***"'),
   !poolsRepoSrc13.includes("recordAuditEvent")],
  Array(17).fill(true));
const insNode13 = db.prepare(
  "INSERT INTO providerNodes VALUES (?,?,?,?,?,?)");
const seedNode13 = (id, type, name, data) => insNode13.run(
  id, type, name, typeof data === "string" ? data : JSON.stringify(data),
  "2026-12-18T01:00:00.000Z", "2026-12-18T01:00:00.000Z");
const insPool13 = db.prepare(
  "INSERT INTO proxyPools VALUES (?,?,?,?,?,?)");
const seedPool13 = (id, isActive, testStatus, data) => insPool13.run(
  id, isActive, testStatus,
  typeof data === "string" ? data : JSON.stringify(data),
  "2026-12-18T01:00:00.000Z", "2026-12-18T01:00:00.000Z");
seedNode13("np-put", "openai-compatible", "Node NP",
  { prefix: "np", apiType: "chat", baseUrl: "https://lama.example/v1" });
seedNode13("np-anth", "anthropic-compatible", "Node Anth",
  { prefix: "na", baseUrl: "https://lama.example/v1" });
seedNode13("np-emb", "custom-embedding", "Node Emb",
  { prefix: "ne", baseUrl: "https://lama.example/v1" });
seedNode13("np-conn", "openai-compatible", "Node Conn",
  { prefix: "nc", apiType: "chat", baseUrl: "https://lama.example/v1" });
seedNode13("np-extra", "openai-compatible", "Node Extra",
  { prefix: "nx", apiType: "chat", baseUrl: "https://lama.example/v1", extra: 1 });
seedNode13("np-del", "openai-compatible", "Node Hapus",
  { prefix: "nd", apiType: "chat", baseUrl: "https://lama.example/v1" });
seedNode13("np%wild", "openai-compatible", "Node Wild",
  { prefix: "nw", apiType: "chat", baseUrl: "https://lama.example/v1" });
seedNode13("np-race", "openai-compatible", "Node Race",
  { prefix: "nr", apiType: "chat", baseUrl: "https://lama.example/v1" });
seedConn12("np-conn-1", "np-conn", "apikey", "Conn NP", null, 1, 1,
  { testStatus: "active" });
const NP_POOL_SECRET = "relay-secret-np13";
seedPool13("pool-put", 1, "ok", {
  name: "Pool NP",
  proxyUrl: `https://relay.example/?relay_secret=${NP_POOL_SECRET}&x=1`,
  noProxy: "", type: "http", strictProxy: false,
  lastTestedAt: null, lastError: null,
});
seedPool13("pool-min", 1, null, { name: "Pool Min" });
seedPool13("pool-del", 1, "ok", { name: "Pool Hapus", proxyUrl: "http://p.example", type: "http" });
seedPool13("pool-bound", 1, "ok", { name: "Pool Terikat", proxyUrl: "http://p.example", type: "http" });
seedPool13("pool-secret-extra", 1, "ok", { name: "Pool Secret", apiKey: "sk-pool13" });
const NP_SSRF2_URL = "https://user:pass@relay.example/?relay_secret=np-a&Relay_Secret=np-b&relay%5fsecret=np-c#relay_secret=np-d";
seedPool13("pool-ssrf2", 1, "ok", {
  name: "Pool SSRF2", proxyUrl: NP_SSRF2_URL, type: "http",
});
setSettings({ password: "$2a$hash" });
const npIdMut = await startSidecar({
  YUR_API_RUST: "1", YUR_API_RUST_WRITE: "1", DATA_DIR: dataDir,
  YUR_VERSION: "1.13.4", YUR_INTERNAL_INVALIDATE_TOKEN: INVALIDATE_TOKEN,
});
try {
  const hitsNP13 = fallbackHits;
  const notifyNP13 = nodeInvalidations.length;
  // Node PUT openai sukses: urutan kunci rowToNode, data
  // DB persis, notify updated fields persis.
  const nodePut = await rawReqBody(npIdMut.port, "/api/provider-nodes/np-put",
    auth, "PUT", { name: " Node NP Baru ", prefix: "np2",
      apiType: "responses", baseUrl: "https://baru.example/v1/" });
  check("nodes-id PUT openai status+vary+urutan kunci",
    [nodePut.status, nodePut.headers.vary, Object.keys(nodePut.json.node || {})],
    [200, "Origin",
     ["prefix", "apiType", "baseUrl", "id", "type", "name",
      "createdAt", "updatedAt"]]);
  check("nodes-id PUT openai isi+DB persis",
    [[nodePut.json.node.name, nodePut.json.node.prefix,
      nodePut.json.node.apiType, nodePut.json.node.baseUrl,
      nodePut.json.node.createdAt],
     nodeRowById("np-put").name, nodeRowById("np-put").data],
    [["Node NP Baru", "np2", "responses", "https://baru.example/v1/",
      "2026-12-18T01:00:00.000Z"],
     "Node NP Baru",
     '{"prefix":"np2","apiType":"responses","baseUrl":"https://baru.example/v1/"}']);
  check("nodes-id invalidasi updated satu + payload persis",
    [nodeInvalidations.length,
     nodeInvalidations.at(-1)?.token,
     nodeInvalidations.at(-1)?.cookie,
     Object.keys(nodeInvalidations.at(-1)?.payload || {}),
     nodeInvalidations.at(-1)?.payload?.type,
     nodeInvalidations.at(-1)?.payload?.id,
     nodeInvalidations.at(-1)?.payload?.fields],
    [notifyNP13 + 1, INVALIDATE_TOKEN, null,
     ["v", "eventId", "type", "id", "fields"],
     "provider_node.updated", "np-put",
     ["name", "prefix", "baseUrl", "apiType"]]);
  // Anthropic + embedding sanitasi, fields tanpa apiType.
  const anthPut = await rawReqBody(npIdMut.port, "/api/provider-nodes/np-anth",
    auth, "PUT", { name: "Anth Baru", prefix: "na2",
      baseUrl: "http://127.0.0.1:8080/v1/messages/" });
  const embPut = await rawReqBody(npIdMut.port, "/api/provider-nodes/np-emb",
    auth, "PUT", { name: "Emb Baru", prefix: "ne2",
      baseUrl: "https://emb.example/v1/embeddings" });
  check("nodes-id PUT anthropic/embedding sanitasi persis",
    [[anthPut.status, anthPut.json.node.baseUrl,
      "apiType" in anthPut.json.node],
     [embPut.status, embPut.json.node.baseUrl],
     nodeInvalidations.at(-1)?.payload?.fields],
    [[200, "http://127.0.0.1:8080/v1", false],
     [200, "https://emb.example/v1"],
     ["name", "prefix", "baseUrl"]]);
  const nodeList13 = await rawReqBody(npIdMut.port, "/api/provider-nodes",
    auth, "GET", "");
  check("nodes-id GET list Rust melihat PUT",
    nodeList13.json.nodes.find((n) => n.id === "np-put")?.name,
    "Node NP Baru");
  // Error urutan JS: JSON rusak 500 sebelum 404; 404
  // sebelum name; name/prefix/apiType/baseUrl.
  check("nodes-id PUT JSON rusak 500 sebelum 404",
    [(await rawReqBody(npIdMut.port, "/api/provider-nodes/tidak-ada",
      auth, "PUT", "{rusak")).status,
     (await rawReqBody(npIdMut.port, "/api/provider-nodes/tidak-ada",
      auth, "PUT", {})).json],
    [500, { error: "Provider node not found" }]);
  for (const [body, want] of [
    [{}, "Name is required"],
    [{ name: "a" }, "Prefix is required"],
    [{ name: "a", prefix: "p" }, "Invalid OpenAI compatible API type"],
    [{ name: "a", prefix: "p", apiType: "chat" }, "Base URL is required"],
  ]) {
    check(`nodes-id PUT error ${want}`,
      (await rawReqBody(npIdMut.port, "/api/provider-nodes/np-put",
        auth, "PUT", body)).json,
      { error: want });
  }
  // Pool PUT toggle: data utuh byte-per-byte, mask, nol notify.
  const poolBefore13 = { ...poolRowById("pool-put") };
  const poolToggle = await rawReqBody(npIdMut.port, "/api/proxy-pools/pool-put",
    auth, "PUT", { isActive: false });
  check("pools-id PUT toggle status+urutan+mask tanpa secret",
    [poolToggle.status, Object.keys(poolToggle.json.proxyPool || {}),
     poolToggle.json.proxyPool.isActive,
     poolToggle.json.proxyPool.proxyUrl,
     JSON.stringify(poolToggle.json).includes(NP_POOL_SECRET),
     nodeInvalidations.length],
    [200,
     ["name", "proxyUrl", "noProxy", "type", "strictProxy",
      "lastTestedAt", "lastError", "id", "isActive", "testStatus",
      "createdAt", "updatedAt"],
     false, "https://relay.example/?relay_secret=***&x=1",
     false, notifyNP13 + 3]);
  const poolSsrf2Get = await rawReqBody(npIdMut.port,
    "/api/proxy-pools/pool-ssrf2", auth, "GET", "");
  check("pools-id GET mask SSRF2 userinfo/multi/encoded/hash persis JS",
    [poolSsrf2Get.status, poolSsrf2Get.json.proxyPool.proxyUrl,
     JSON.stringify(poolSsrf2Get.json).includes("np-a"),
     JSON.stringify(poolSsrf2Get.json).includes("user:pass")],
    [200, refMaskPool(NP_SSRF2_URL), false, false]);
  check("pools-id PUT toggle data byte-identik kolom lain utuh",
    [poolRowById("pool-put").data === poolBefore13.data,
     poolRowById("pool-put").isActive, poolRowById("pool-put").testStatus],
    [true, 0, "ok"]);
  // Pool PUT edit parsial lokal penuh + kunci baru urutan merge.
  const poolEdit = await rawReqBody(npIdMut.port, "/api/proxy-pools/pool-min",
    auth, "PUT", { noProxy: " localhost ", type: "aneh", strictProxy: true });
  check("pools-id PUT parsial urutan merge+data persis",
    [poolEdit.status, Object.keys(poolEdit.json.proxyPool || {}),
     poolEdit.json.proxyPool.type, poolEdit.json.proxyPool.proxyUrl,
     poolRowById("pool-min").data],
    [200,
     ["name", "id", "isActive", "testStatus", "createdAt", "updatedAt",
      "noProxy", "strictProxy", "type", "proxyUrl"],
     "http", "",
     '{"name":"Pool Min","noProxy":"localhost","strictProxy":true,"type":"http"}']);
  const poolEmpty = await rawReqBody(npIdMut.port, "/api/proxy-pools/pool-min",
    auth, "PUT", {});
  check("pools-id PUT {} hanya updatedAt",
    [poolEmpty.status, poolRowById("pool-min").data],
    [200, '{"name":"Pool Min","noProxy":"localhost","strictProxy":true,"type":"http"}']);
  // Pool error: 404 sebelum JSON rusak; name sebelum proxyUrl.
  check("pools-id PUT 404 sebelum JSON rusak + error urutan",
    [(await rawReqBody(npIdMut.port, "/api/proxy-pools/tidak-ada",
      auth, "PUT", "{rusak")).json,
     (await rawReqBody(npIdMut.port, "/api/proxy-pools/pool-put",
      auth, "PUT", "{rusak")).json,
     (await rawReqBody(npIdMut.port, "/api/proxy-pools/pool-put",
      auth, "PUT", { name: null, proxyUrl: null })).json,
     (await rawReqBody(npIdMut.port, "/api/proxy-pools/pool-put",
      auth, "PUT", { proxyUrl: " " })).json],
    [{ error: "Proxy pool not found" },
     { error: "Failed to update proxy pool" },
     { error: "Name is required" },
     { error: "Proxy URL is required" }]);
  check("nodes-pools-id jalur Rust tanpa fallback",
    fallbackHits, hitsNP13);
  // Fallback sebelum tulis (DB utuh, nol notify tambahan).
  const notifyBeforeFb13 = nodeInvalidations.length;
  const fallbackCases13 = [
    // Node PUT ada koneksi (PSD re-enkripsi JS).
    ["/api/provider-nodes/np-conn", "PUT",
      { name: "X", prefix: "x", apiType: "chat", baseUrl: "https://x.example/v1" }, auth],
    // Node PUT data extra non-kanonis.
    ["/api/provider-nodes/np-extra", "PUT",
      { name: "X", prefix: "x", apiType: "chat", baseUrl: "https://x.example/v1" }, auth],
    // Node PUT non-lokal (SSRF DNS JS).
    ["/api/provider-nodes/np-put", "PUT",
      { name: "X", prefix: "x", apiType: "chat", baseUrl: "https://x.example/v1" },
      { ...auth, "x-forwarded-for": "203.0.113.9" }],
    // Node PUT URL tak ketat (userinfo; WHATWG JS).
    ["/api/provider-nodes/np-put", "PUT",
      { name: "X", prefix: "x", apiType: "chat", baseUrl: "https://user:pass@x.example/v1" }, auth],
    // Node PUT kunci asing.
    ["/api/provider-nodes/np-put", "PUT",
      { name: "X", prefix: "x", apiType: "chat", baseUrl: "https://x.example/v1", type: "openai-compatible" }, auth],
    // Node DELETE id wildcard LIKE.
    ["/api/provider-nodes/np%25wild", "DELETE", "", auth],
    // Pool PUT restore relay_secret=*** milik JS.
    ["/api/proxy-pools/pool-put", "PUT",
      { proxyUrl: "https://relay.example/?relay_secret=***&x=1" }, auth],
    // Pool PUT restore bentuk termasking lain (case/encoded/userinfo).
    ["/api/proxy-pools/pool-put", "PUT",
      { proxyUrl: "https://relay.example/?Relay_Secret=***" }, auth],
    ["/api/proxy-pools/pool-put", "PUT",
      { proxyUrl: "https://relay.example/?relay%5fsecret=%2A%2A%2A" }, auth],
    ["/api/proxy-pools/pool-put", "PUT",
      { proxyUrl: "https://***@relay.example/" }, auth],
    // Pool PUT proxyUrl non-lokal (SSRF JS).
    ["/api/proxy-pools/pool-put", "PUT",
      { proxyUrl: "https://relay.example" },
      { ...auth, "x-forwarded-for": "203.0.113.9" }],
    // Pool PUT data secret extra non-kanonis.
    ["/api/proxy-pools/pool-secret-extra", "PUT", { isActive: false }, auth],
    // Pool DELETE envelope koneksi ada (scan tak cermin).
    ["/api/proxy-pools/pool-del", "DELETE", "", auth],
    // Subroute statis tetap Node (GET pool by id batch #14).
    ["/api/provider-nodes/validate", "PUT", { name: "x" }, auth],
    ["/api/proxy-pools/vercel-deploy", "PUT", { name: "x" }, auth],
    // Id ter-encode slash diteruskan Node.
    ["/api/provider-nodes/a%2Fb", "PUT", { name: "x" }, auth],
  ];
  for (const [p, method, body, headers] of fallbackCases13) {
    const r = await rawReqBody(npIdMut.port, p, headers, method, body);
    check(`nodes-pools-id fallback ${method} ${p}`, r.json?.fallback, true);
  }
  check("nodes-pools-id fallback tepat + DB utuh + nol notify",
    [fallbackHits, nodeInvalidations.length,
     nodeRowById("np-conn").name, !!nodeRowById("np%wild"),
     poolRowById("pool-put").isActive, !!poolRowById("pool-del")],
    [hitsNP13 + fallbackCases13.length, notifyBeforeFb13,
     "Node Conn", true, 0, true]);
  // Guard: CSRF sebelum auth, anon 401, traversal 404.
  check("nodes-pools-id CSRF cross-site 403 sebelum auth",
    (await rawReqBody(npIdMut.port, "/api/provider-nodes/np-put",
      { "sec-fetch-site": "cross-site" }, "PUT", { name: "x" })).status, 403);
  check("nodes-pools-id anon 401",
    [(await rawReqBody(npIdMut.port, "/api/provider-nodes/np-put",
      {}, "PUT", { name: "x" })).status,
     (await rawReqBody(npIdMut.port, "/api/proxy-pools/pool-put",
      {}, "DELETE", "")).status],
    [401, 401]);
  const hitsBeforeTrav13 = fallbackHits;
  const trav13 = await rawReqBody(npIdMut.port,
    "/api/provider-nodes/..%5csettings", auth, "PUT", { name: "x" });
  check("nodes-pools-id traversal backslash 404 tanpa fallback",
    [trav13.status, fallbackHits], [404, hitsBeforeTrav13]);
  // DELETE node + pool dengan koneksi bersih terkontrol:
  // snapshot semua koneksi, kosongkan, seed plaintext,
  // pulihkan sesudahnya (batch lain bergantung pd-*).
  const connSnapshot13 = db.prepare(
    "SELECT * FROM providerConnections").all();
  db.exec("DELETE FROM providerConnections");
  seedConn12("np-del-1", "np-del", "apikey", "Del 1", null, 1, 1,
    { providerSpecificData: { proxyPoolId: "pool-bound" } });
  seedConn12("np-del-2", "np-del", "apikey", "Del 2", null, 2, 1, {});
  seedConn12("np-bound-1", "anthropic", "apikey", "Bound 1", null, 1, 1,
    { providerSpecificData: { proxyPoolId: "pool-bound" } });
  db.exec(`INSERT INTO kv VALUES
    ('customModels','np-del|m1|chat','{}'),
    ('customModels','lain|m1|chat','{}'),
    ('modelAliases','np-del|m1','{}')`);
  const notifyBeforeDel13 = nodeInvalidations.length;
  const nodeDel = await rawReqBody(npIdMut.port, "/api/provider-nodes/np-del",
    auth, "DELETE", "");
  check("nodes-id DELETE sukses koneksi+kv LIKE terhapus lain utuh",
    [nodeDel.status, nodeDel.json, !!nodeRowById("np-del"),
     db.prepare("SELECT COUNT(*) AS n FROM providerConnections WHERE provider = 'np-del'").get().n,
     kvRow("customModels", "np-del|m1|chat"),
     !!kvRow("customModels", "lain|m1|chat"),
     !!kvRow("modelAliases", "np-del|m1")],
    [200, { success: true }, false, 0, undefined, true, true]);
  check("nodes-id invalidasi deleted payload persis",
    [nodeInvalidations.length,
     Object.keys(nodeInvalidations.at(-1)?.payload || {}),
     nodeInvalidations.at(-1)?.payload?.type,
     nodeInvalidations.at(-1)?.payload?.id,
     nodeInvalidations.at(-1)?.payload?.name],
    [notifyBeforeDel13 + 1, ["v", "eventId", "type", "id", "name"],
     "provider_node.deleted", "np-del", "Node Hapus"]);
  check("nodes-id DELETE ulang 404 nol notify",
    [(await rawReqBody(npIdMut.port, "/api/provider-nodes/np-del",
      auth, "DELETE", "")).status, nodeInvalidations.length],
    [404, notifyBeforeDel13 + 1]);
  // Pool terikat plaintext: 409 hitungan persis (satu
  // koneksi np-bound-1; np-del-1 ikut terhapus node).
  const poolBound = await rawReqBody(npIdMut.port, "/api/proxy-pools/pool-bound",
    auth, "DELETE", "");
  check("pools-id DELETE terikat 409 hitungan persis + utuh",
    [poolBound.status, poolBound.json, !!poolRowById("pool-bound")],
    [409, { error: "Proxy pool is currently in use", boundConnectionCount: 1 },
     true]);
  const poolDel = await rawReqBody(npIdMut.port, "/api/proxy-pools/pool-del",
    auth, "DELETE", "");
  check("pools-id DELETE bebas 200 + ulang 404 nol notify",
    [poolDel.status, poolDel.json, !!poolRowById("pool-del"),
     (await rawReqBody(npIdMut.port, "/api/proxy-pools/pool-del",
       auth, "DELETE", "")).status,
     nodeInvalidations.length],
    [200, { success: true }, false, 404, notifyBeforeDel13 + 1]);
  // Scan tak cermin: escape \\u + data rusak = fallback.
  seedConn12("np-esc", "anthropic", "apikey", "Esc", null, 1, 1,
    '{"providerSpecificData":{"proxyPoolId":"pool\\u002dbound"}}');
  check("pools-id DELETE escape unicode fallback + utuh",
    [(await rawReqBody(npIdMut.port, "/api/proxy-pools/pool-bound",
      auth, "DELETE", "")).json?.fallback, !!poolRowById("pool-bound")],
    [true, true]);
  db.prepare("DELETE FROM providerConnections WHERE id = 'np-esc'").run();
  seedConn12("np-rusak", "anthropic", "apikey", "Rusak", null, 1, 1, "{rusak");
  check("pools-id DELETE data koneksi rusak fallback + utuh",
    [(await rawReqBody(npIdMut.port, "/api/proxy-pools/pool-bound",
      auth, "DELETE", "")).json?.fallback, !!poolRowById("pool-bound")],
    [true, true]);
  db.exec("DELETE FROM providerConnections");
  const insConn13 = db.prepare(
    "INSERT INTO providerConnections VALUES (?,?,?,?,?,?,?,?,?,?)");
  for (const row of connSnapshot13) insConn13.run(...Object.values(row));
  // Trigger tabel target: fallback PUT node+pool.
  db.exec("CREATE TRIGGER np_trg AFTER UPDATE ON providerNodes BEGIN SELECT 1; END");
  db.exec("CREATE TRIGGER pp_trg AFTER UPDATE ON proxyPools BEGIN SELECT 1; END");
  check("nodes-pools-id trigger fallback PUT + utuh",
    [(await rawReqBody(npIdMut.port, "/api/provider-nodes/np-put", auth,
      "PUT", { name: "X", prefix: "x", apiType: "chat",
        baseUrl: "https://x.example/v1" })).json?.fallback,
     (await rawReqBody(npIdMut.port, "/api/proxy-pools/pool-put", auth,
      "PUT", { isActive: true })).json?.fallback,
     nodeRowById("np-put").name, poolRowById("pool-put").isActive],
    [true, true, "Node NP Baru", 0]);
  db.exec("DROP TRIGGER np_trg");
  db.exec("DROP TRIGGER pp_trg");
  // Konkurensi: PUT node berlawanan dua 200; PUT+DELETE
  // node tanpa 500 baris hilang.
  const raceNodePut = await Promise.all([
    rawReqBody(npIdMut.port, "/api/provider-nodes/np-put", auth, "PUT",
      { name: "Race A", prefix: "ra", apiType: "chat", baseUrl: "https://a.example/v1" }),
    rawReqBody(npIdMut.port, "/api/provider-nodes/np-put", auth, "PUT",
      { name: "Race B", prefix: "rb", apiType: "responses", baseUrl: "https://b.example/v1" }),
  ]);
  check("nodes-id balapan PUT dua 200",
    raceNodePut.map((r) => r.status), [200, 200]);
  const raceNodePutDel = await Promise.all([
    rawReqBody(npIdMut.port, "/api/provider-nodes/np-race", auth, "PUT",
      { name: "Race", prefix: "rr", apiType: "chat", baseUrl: "https://r.example/v1" }),
    rawReqBody(npIdMut.port, "/api/provider-nodes/np-race", auth, "DELETE", ""),
  ]);
  check("nodes-id balapan PUT+DELETE tanpa 500 baris hilang",
    [raceNodePutDel.every((r) => [200, 404].includes(r.status)),
     !!nodeRowById("np-race")],
    [true, false]);
  const racePoolPut = await Promise.all([
    rawReqBody(npIdMut.port, "/api/proxy-pools/pool-put", auth, "PUT",
      { isActive: true }),
    rawReqBody(npIdMut.port, "/api/proxy-pools/pool-put", auth, "PUT",
      { isActive: false }),
  ]);
  check("pools-id balapan PUT dua 200",
    racePoolPut.map((r) => r.status), [200, 200]);
} finally { npIdMut.child.kill(); }

// Flag tulis mati (YUR_API_RUST saja): mutasi fallback Node utuh.
const mutOff = await startSidecar({
  YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
});
try {
  const before = comboCount();
  const r = await rawReqBody(mutOff.port, "/api/combos", auth, "POST", { name: "mati" });
  check("mutasi flag tulis mati fallback", r.json?.fallback, true);
  const d = await rawReqBody(mutOff.port, "/api/combos/c2", auth, "DELETE", "");
  check("mutasi flag tulis mati DELETE fallback", d.json?.fallback, true);
  check("mutasi flag tulis mati DB utuh", comboCount(), before);
  const sp = await rawReqBody(mutOff.port, "/api/settings", auth, "PATCH",
    { rtkEnabled: true });
  check("settings flag tulis mati fallback", sp.json?.fallback, true);
  const countsOff = [nodeCount(), poolCount()];
  const nodeOff = await rawReqBody(mutOff.port, "/api/provider-nodes", auth,
    "POST", { name: "mati", prefix: "p", apiType: "chat" });
  const poolOff = await rawReqBody(mutOff.port, "/api/proxy-pools", auth,
    "POST", { name: "mati", proxyUrl: "http://proxy.example" });
  check("node+pool flag tulis mati fallback + DB utuh",
    [[nodeOff.json?.fallback, poolOff.json?.fallback],
     [nodeCount(), poolCount()]],
    [[true, true], countsOff]);
  const countOffK = keyCount();
  const keyOff = await rawReqBody(mutOff.port, "/api/keys", auth,
    "POST", { name: "mati" });
  check("keys flag tulis mati fallback + DB utuh",
    [keyOff.json?.fallback, keyCount()], [true, countOffK]);
  const keyIdOffPut = await rawReqBody(mutOff.port, "/api/keys/kd-put",
    auth, "PUT", { isActive: true });
  const keyIdOffDel = await rawReqBody(mutOff.port, "/api/keys/kd-put",
    auth, "DELETE", "");
  check("keys-id flag tulis mati PUT/DELETE fallback + DB utuh",
    [[keyIdOffPut.json?.fallback, keyIdOffDel.json?.fallback],
     !!keyRowById("kd-put")],
    [[true, true], true]);
  const countOffP = connCount();
  const provOff = await rawReqBody(mutOff.port, "/api/providers", auth,
    "POST", { provider: "anthropic", name: "mati", apiKey: "k" });
  check("providers flag tulis mati fallback + DB utuh",
    [provOff.json?.fallback, connCount()], [true, countOffP]);
  const provIdOffPut = await rawReqBody(mutOff.port, "/api/providers/pd-put",
    auth, "PUT", { isActive: true });
  const provIdOffDel = await rawReqBody(mutOff.port, "/api/providers/pd-put",
    auth, "DELETE", "");
  check("providers-id flag tulis mati PUT/DELETE fallback + DB utuh",
    [[provIdOffPut.json?.fallback, provIdOffDel.json?.fallback],
     !!connRowById("pd-put")],
    [[true, true], true]);
  const npIdOffPut = await rawReqBody(mutOff.port, "/api/provider-nodes/np-put",
    auth, "PUT", { name: "mati", prefix: "m", apiType: "chat",
      baseUrl: "https://m.example/v1" });
  const poolIdOffDel = await rawReqBody(mutOff.port, "/api/proxy-pools/pool-put",
    auth, "DELETE", "");
  check("nodes-pools-id flag tulis mati PUT/DELETE fallback + DB utuh",
    [[npIdOffPut.json?.fallback, poolIdOffDel.json?.fallback],
     !!nodeRowById("np-put"), !!poolRowById("pool-put")],
    [[true, true], true, true]);
} finally { mutOff.child.kill(); }

// Mode publik + flag tulis: x-yur-public 404, CSRF tetap duluan.
const mutPub = await startSidecar({
  YUR_API_RUST: "1", YUR_API_RUST_WRITE: "1", DATA_DIR: dataDir,
  YUR_VERSION: "1.13.4", YUR_PUBLIC_MODE: "1",
  YUR_INTERNAL_INVALIDATE_TOKEN: INVALIDATE_TOKEN,
});
try {
  const r = await rawReqBody(mutPub.port, "/api/combos",
    { "x-yur-public": "1", ...auth }, "POST", { name: "publik" });
  check("mutasi mode publik 404", [r.status, r.json], [404, { error: "Not found" }]);
  const c = await rawReqBody(mutPub.port, "/api/combos",
    { "x-yur-public": "1", "sec-fetch-site": "cross-site", ...auth }, "POST", { name: "publik2" });
  check("mutasi mode publik CSRF duluan 403", c.status, 403);
  check("mutasi mode publik tidak menulis", !!comboByName("publik"), false);
  check("invalidasi mode publik nol tambahan", invalidations.length, 9);
  const spub = await rawReqBody(mutPub.port, "/api/settings",
    { "x-yur-public": "1", ...auth }, "PATCH", { rtkEnabled: true });
  check("settings mode publik 404", [spub.status, spub.json],
    [404, { error: "Not found" }]);
  const spubCsrf = await rawReqBody(mutPub.port, "/api/settings",
    { "x-yur-public": "1", "sec-fetch-site": "cross-site", ...auth },
    "PATCH", { rtkEnabled: true });
  check("settings mode publik CSRF duluan 403", spubCsrf.status, 403);
  const nodePub = await rawReqBody(mutPub.port, "/api/provider-nodes",
    { "x-yur-public": "1", ...auth }, "POST",
    { name: "publik", prefix: "p", apiType: "chat" });
  const poolPub = await rawReqBody(mutPub.port, "/api/proxy-pools",
    { "x-yur-public": "1", ...auth }, "POST",
    { name: "publik", proxyUrl: "http://proxy.example" });
  check("node+pool mode publik 404",
    [nodePub.status, poolPub.status], [404, 404]);
  const poolPubCsrf = await rawReqBody(mutPub.port, "/api/proxy-pools",
    { "x-yur-public": "1", "sec-fetch-site": "cross-site", ...auth }, "POST",
    { name: "publik2", proxyUrl: "http://proxy.example" });
  check("pool mode publik CSRF duluan 403", poolPubCsrf.status, 403);
  const keyPub = await rawReqBody(mutPub.port, "/api/keys",
    { "x-yur-public": "1", ...auth }, "POST", { name: "publik" });
  check("keys mode publik 404", [keyPub.status, keyPub.json],
    [404, { error: "Not found" }]);
  const keyPubCsrf = await rawReqBody(mutPub.port, "/api/keys",
    { "x-yur-public": "1", "sec-fetch-site": "cross-site", ...auth },
    "POST", { name: "publik2" });
  check("keys mode publik CSRF duluan 403", keyPubCsrf.status, 403);
  const keyIdPub = await rawReqBody(mutPub.port, "/api/keys/kd-put",
    { "x-yur-public": "1", ...auth }, "PUT", { isActive: true });
  const keyIdPubCsrf = await rawReqBody(mutPub.port, "/api/keys/kd-put",
    { "x-yur-public": "1", "sec-fetch-site": "cross-site", ...auth },
    "DELETE", "");
  check("keys-id mode publik 404 + CSRF duluan 403",
    [keyIdPub.status, keyIdPubCsrf.status], [404, 403]);
  const provPub = await rawReqBody(mutPub.port, "/api/providers",
    { "x-yur-public": "1", ...auth }, "POST",
    { provider: "anthropic", name: "publik", apiKey: "k" });
  check("providers mode publik 404", [provPub.status, provPub.json],
    [404, { error: "Not found" }]);
  const provPubCsrf = await rawReqBody(mutPub.port, "/api/providers",
    { "x-yur-public": "1", "sec-fetch-site": "cross-site", ...auth },
    "POST", { provider: "anthropic", name: "publik2", apiKey: "k" });
  check("providers mode publik CSRF duluan 403", provPubCsrf.status, 403);
  const provIdPub = await rawReqBody(mutPub.port, "/api/providers/pd-put",
    { "x-yur-public": "1", ...auth }, "PUT", { isActive: true });
  const provIdPubCsrf = await rawReqBody(mutPub.port, "/api/providers/pd-put",
    { "x-yur-public": "1", "sec-fetch-site": "cross-site", ...auth },
    "DELETE", "");
  check("providers-id mode publik 404 + CSRF duluan 403",
    [provIdPub.status, provIdPubCsrf.status], [404, 403]);
  const npIdPub = await rawReqBody(mutPub.port, "/api/provider-nodes/np-put",
    { "x-yur-public": "1", ...auth }, "PUT", { name: "publik" });
  const poolIdPubCsrf = await rawReqBody(mutPub.port, "/api/proxy-pools/pool-put",
    { "x-yur-public": "1", "sec-fetch-site": "cross-site", ...auth },
    "DELETE", "");
  check("nodes-pools-id mode publik 404 + CSRF duluan 403",
    [npIdPub.status, poolIdPubCsrf.status], [404, 403]);
} finally { mutPub.child.kill(); }

// Token invalidasi absen: mutasi fallback Node sebelum tulis,
// DB tidak berubah oleh Rust, nol notify.
const mutNoToken = await startSidecar({
  YUR_API_RUST: "1", YUR_API_RUST_WRITE: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
});
try {
  const before = comboCount();
  const r = await rawReqBody(mutNoToken.port, "/api/combos", auth, "POST", { name: "tanpa-token" });
  check("invalidasi token absen fallback Node", r.json?.fallback, true);
  check("invalidasi token absen DB utuh + nol notify",
    [comboCount(), invalidations.length], [before, 9]);
  const sNoToken = await rawReqBody(mutNoToken.port, "/api/settings", auth,
    "PATCH", { rtkEnabled: true });
  check("settings token absen fallback Node", sNoToken.json?.fallback, true);
  const countsNoToken = [nodeCount(), poolCount()];
  const notifyNoToken = nodeInvalidations.length;
  const nodeNoToken = await rawReqBody(mutNoToken.port, "/api/provider-nodes",
    auth, "POST", { name: "tanpa-token", prefix: "p", apiType: "chat" });
  const poolNoToken = await rawReqBody(mutNoToken.port, "/api/proxy-pools",
    auth, "POST", { name: "tanpa-token", proxyUrl: "http://proxy.example" });
  check("node+pool token absen fallback + DB utuh + nol notify",
    [[nodeNoToken.json?.fallback, poolNoToken.json?.fallback],
     [nodeCount(), poolCount()], nodeInvalidations.length],
    [[true, true], countsNoToken, notifyNoToken]);
  const countNoTokenK = keyCount();
  const notifyNoTokenK = keyInvalidations.length;
  const keyNoToken = await rawReqBody(mutNoToken.port, "/api/keys",
    auth, "POST", { name: "tanpa-token" });
  check("keys token absen fallback + DB utuh + nol notify",
    [keyNoToken.json?.fallback, keyCount(), keyInvalidations.length],
    [true, countNoTokenK, notifyNoTokenK]);
  const keyIdNoTokenPut = await rawReqBody(mutNoToken.port,
    "/api/keys/kd-put", auth, "PUT", { isActive: true });
  const keyIdNoTokenDel = await rawReqBody(mutNoToken.port,
    "/api/keys/kd-put", auth, "DELETE", "");
  check("keys-id token absen PUT/DELETE fallback + DB utuh + nol notify",
    [[keyIdNoTokenPut.json?.fallback, keyIdNoTokenDel.json?.fallback],
     !!keyRowById("kd-put"), keyInvalidations.length],
    [[true, true], true, notifyNoTokenK]);
  const countNoTokenP = connCount();
  const notifyNoTokenP = connectionInvalidations.length;
  const provNoToken = await rawReqBody(mutNoToken.port, "/api/providers",
    auth, "POST", { provider: "anthropic", name: "tanpa-token", apiKey: "k" });
  check("providers token absen fallback + DB utuh + nol notify",
    [provNoToken.json?.fallback, connCount(), connectionInvalidations.length],
    [true, countNoTokenP, notifyNoTokenP]);
  const provIdNoTokenPut = await rawReqBody(mutNoToken.port,
    "/api/providers/pd-put", auth, "PUT", { isActive: true });
  const provIdNoTokenDel = await rawReqBody(mutNoToken.port,
    "/api/providers/pd-put", auth, "DELETE", "");
  check("providers-id token absen PUT/DELETE fallback + DB utuh + nol notify",
    [[provIdNoTokenPut.json?.fallback, provIdNoTokenDel.json?.fallback],
     !!connRowById("pd-put"), connectionInvalidations.length],
    [[true, true], true, notifyNoTokenP]);
  const notifyNoTokenNP = nodeInvalidations.length;
  const npIdNoTokenPut = await rawReqBody(mutNoToken.port,
    "/api/provider-nodes/np-put", auth, "PUT",
    { name: "tanpa-token", prefix: "t", apiType: "chat",
      baseUrl: "https://t.example/v1" });
  const poolIdNoTokenDel = await rawReqBody(mutNoToken.port,
    "/api/proxy-pools/pool-put", auth, "DELETE", "");
  check("nodes-pools-id token absen PUT/DELETE fallback + DB utuh + nol notify",
    [[npIdNoTokenPut.json?.fallback, poolIdNoTokenDel.json?.fallback],
     !!nodeRowById("np-put"), !!poolRowById("pool-put"),
     nodeInvalidations.length],
    [[true, true], true, true, notifyNoTokenNP]);
} finally { mutNoToken.child.kill(); }

// Notify gagal (Node 500): mutasi sudah commit, respons tetap
// 201 + baris DB ada (fail-open jujur, tanpa retry).
const mutNotifyFail = await startSidecar({
  YUR_API_RUST: "1", YUR_API_RUST_WRITE: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
  YUR_INTERNAL_INVALIDATE_TOKEN: INVALIDATE_TOKEN,
});
try {
  invalidateFail = true;
  const r = await rawReqBody(mutNotifyFail.port, "/api/combos", auth, "POST",
    { name: "notify-gagal", models: ["m"] });
  invalidateFail = false;
  check("invalidasi notify gagal respons tetap 201", r.status, 201);
  check("invalidasi notify gagal baris DB ada + tepat satu percobaan",
    [!!comboByName("notify-gagal"), invalidations.length], [true, 10]);
  invalidateFail = true;
  const sNotifyFail = await rawReqBody(mutNotifyFail.port, "/api/settings",
    auth, "PATCH", { headroomTimeoutMs: 7777 });
  invalidateFail = false;
  check("settings notify gagal respons tetap 200 + DB berubah",
    [sNotifyFail.status, settingsRaw().headroomTimeoutMs], [200, 7777]);
  const notifyBeforeFailNP = nodeInvalidations.length;
  invalidateFail = true;
  const nodeNotifyFail = await rawReqBody(mutNotifyFail.port,
    "/api/provider-nodes", auth, "POST",
    { name: "Node Notify Gagal", prefix: "nf", apiType: "chat" });
  invalidateFail = false;
  check("node notify gagal respons tetap 201 + baris DB + satu percobaan",
    [nodeNotifyFail.status,
     !!nodeRowById(nodeNotifyFail.json.node.id),
     nodeInvalidations.length],
    [201, true, notifyBeforeFailNP + 1]);
  const poolNotifyFail = await rawReqBody(mutNotifyFail.port,
    "/api/proxy-pools", auth, "POST",
    { name: "Pool Notify Gagal", proxyUrl: "http://proxy.example:8083" });
  check("pool create 201 tanpa notify",
    [poolNotifyFail.status, nodeInvalidations.length],
    [201, notifyBeforeFailNP + 1]);
  const notifyBeforeFailK = keyInvalidations.length;
  invalidateFail = true;
  const keyNotifyFail = await rawReqBody(mutNotifyFail.port,
    "/api/keys", auth, "POST", { name: "Kunci Notify Gagal" });
  invalidateFail = false;
  check("keys notify gagal respons tetap 201 + baris DB + satu percobaan",
    [keyNotifyFail.status,
     !!keyRowById(keyNotifyFail.json.id),
     keyInvalidations.length],
    [201, true, notifyBeforeFailK + 1]);
  const notifyBeforeFailKD = keyInvalidations.length;
  invalidateFail = true;
  const keyIdNotifyFail = await rawReqBody(mutNotifyFail.port,
    "/api/keys/kd-put", auth, "PUT", { isActive: true });
  invalidateFail = false;
  check("keys-id notify gagal PUT tetap 200 + DB berubah + satu percobaan",
    [keyIdNotifyFail.status, keyRowById("kd-put").isActive,
     keyInvalidations.length],
    [200, 1, notifyBeforeFailKD + 1]);
  const notifyBeforeFailP = connectionInvalidations.length;
  invalidateFail = true;
  const provNotifyFail = await rawReqBody(mutNotifyFail.port,
    "/api/providers", auth, "POST",
    { provider: "anthropic", name: "Conn Notify Gagal", apiKey: "sk-notify-gagal" });
  invalidateFail = false;
  check("providers notify gagal respons tetap 201 + baris DB + satu percobaan",
    [provNotifyFail.status,
     !!connRowById(provNotifyFail.json.connection.id),
     connectionInvalidations.length],
    [201, true, notifyBeforeFailP + 1]);
  const notifyBeforeFailPD = connectionInvalidations.length;
  invalidateFail = true;
  const provIdNotifyFail = await rawReqBody(mutNotifyFail.port,
    "/api/providers/pd-none", auth, "DELETE", "");
  invalidateFail = false;
  check("providers-id notify gagal DELETE tetap 200 + DB terhapus + satu percobaan",
    [provIdNotifyFail.status, !!connRowById("pd-none"),
     connectionInvalidations.length],
    [200, false, notifyBeforeFailPD + 1]);
  const notifyBeforeFailNP13 = nodeInvalidations.length;
  invalidateFail = true;
  const nodeIdNotifyFail = await rawReqBody(mutNotifyFail.port,
    "/api/provider-nodes/np-put", auth, "PUT",
    { name: "Node Notify Gagal 13", prefix: "nf13", apiType: "chat",
      baseUrl: "https://nf.example/v1" });
  invalidateFail = false;
  check("nodes-id notify gagal PUT tetap 200 + DB berubah + satu percobaan",
    [nodeIdNotifyFail.status, nodeRowById("np-put").name,
     nodeInvalidations.length],
    [200, "Node Notify Gagal 13", notifyBeforeFailNP13 + 1]);
  const poolIdNotifyFail = await rawReqBody(mutNotifyFail.port,
    "/api/proxy-pools/pool-put", auth, "PUT", { isActive: true });
  check("pools-id PUT 200 tanpa notify",
    [poolIdNotifyFail.status, nodeInvalidations.length],
    [200, notifyBeforeFailNP13 + 1]);
} finally { mutNotifyFail.child.kill(); }


// ===== Batch API #14: GET by id keys/providers/proxy-pools =====
// Read-only flag YUR_API_RUST saja (tanpa flag tulis/token/
// notify). Referensi JS hidup: rowToKey (refKeyById batch
// #11), rowToConn+toProviderConnectionResponse tanpa
// enrich nama list, rowToPool+maskPool tanpa bound count.
const keyByIdRouteSrc = fs.readFileSync(
  path.join(repoRoot, "src/app/api/keys/[id]/route.js"), "utf8");
const provByIdRouteSrc = fs.readFileSync(
  path.join(repoRoot, "src/app/api/providers/[id]/route.js"), "utf8");
const poolByIdRouteSrc = fs.readFileSync(
  path.join(repoRoot, "src/app/api/proxy-pools/[id]/route.js"), "utf8");
const provRespSrc = fs.readFileSync(
  path.join(repoRoot, "src/lib/providerConnectionResponse.js"), "utf8");
check("get-by-id konstanta source JS (envelope/error/tanpa enrich)",
  [keyByIdRouteSrc.includes("getApiKeyById(id)"),
   keyByIdRouteSrc.includes("NextResponse.json({ key })"),
   !keyByIdRouteSrc.includes("quotaUsage"),
   provByIdRouteSrc.includes("toProviderConnectionResponse(connection)"),
   provByIdRouteSrc.includes('{ error: "Connection not found" }'),
   !provByIdRouteSrc.includes("nodeNameMap"),
   poolByIdRouteSrc.includes("maskPool(proxyPool)"),
   poolByIdRouteSrc.includes('{ error: "Proxy pool not found" }'),
   poolByIdRouteSrc.includes("boundConnectionCount"),
   provRespSrc.includes("stripSecretsDeep"),
   poolByIdRouteSrc.includes('maskRelaySecret(pool.proxyUrl||"")'),
   provRespSrc.includes("return maskRelaySecret(v);")],
  Array(12).fill(true));
function refProviderById(id, masterSecret = MASTER_SECRET) {
  const row = connRowById(id);
  if (!row) return null;
  const parseJson = (str, fb) => {
    if (str == null) return fb;
    if (typeof str !== "string") return str;
    try { return JSON.parse(str); } catch { return fb; }
  };
  const { data: extra, state, error } =
    refDecrypt(parseJson(row.data, {}), row.id, masterSecret);
  const conn = { ...extra, id: row.id, provider: row.provider,
    authType: row.authType, name: row.name, email: row.email,
    priority: row.priority, isActive: row.isActive === 1,
    createdAt: row.createdAt, updatedAt: row.updatedAt,
    encryptionState: state };
  if (state === "error") conn.encryptionError = error || "Gagal dekripsi";
  return stripSecretsDeepRef(conn);
}
function refPoolById(id) {
  const row = poolRowById(id);
  if (!row) return null;
  const parseJson = (str, fb) => {
    if (str == null) return fb;
    if (typeof str !== "string") return str;
    try { return JSON.parse(str); } catch { return fb; }
  };
  const pool = { ...parseJson(row.data, {}), id: row.id,
    isActive: row.isActive === 1, testStatus: row.testStatus,
    createdAt: row.createdAt, updatedAt: row.updatedAt };
  return { ...pool, proxyUrl: refMaskRelaySecret(pool.proxyUrl || "") };
}
const T14 = "2026-12-18T02:00:00.000Z";
const G14_HASH = "g14hash0123456789abcdef0123456789abcdef0123456789abcdef0123456";
insKey.run("g14-key", `hash:${G14_HASH}`, "Kunci G14", "m-g14", 1, T14,
  1, '[" GPT-5 ", "gpt-5", "", 7, "claude"]', 0, null, "", null,
  '{"b":1,"2":2}', 0, null, null, null, 50000, null,
  G14_HASH, "sk-yur-g14ke", 1);
insKey.run("g14-legacy", "sk-yur-g14legacyplaintext", null, null, 1, T14,
  0, '["\\ud800"]', null, null, "grup", null, "rusak",
  null, null, null, null, null, null, null, null, 0);
insKey.run("g14-nonascii-key", "sk-yur-éééééééé-a", "NonASCII", "m", 1, T14,
  0, null, null, null, null, null, null,
  null, null, null, null, null, null, null, null, 0);
insKey.run("g14-nonascii-prefix", "sk-yur-éééééééé-b", "NonASCII B", "m", 1, T14,
  0, null, null, null, null, null, null,
  null, null, null, null, null, null, null, "sk-yur-éé", 0);
for (const [id, key] of [["g14 key", "hash:g14space"], ["g14+plus", "hash:g14plus"],
    ["g14-🔑", "hash:g14emoji"], ["g14%2Fkey", "hash:g14pct"],
    ["validate", "hash:g14validate"]]) {
  insKey.run(id, key, `Kunci ${id}`, "m", 1, T14, 0, null, null, null,
    null, null, null, null, null, null, null, null, null, null,
    "sk-yur-g14id", 0);
}
const deep14 = '{"a":'.repeat(101) + "1" + "}".repeat(101);
for (const [id, routing] of [["g14-key-surrogate", '{"id":"\\ud800"}'],
    ["g14-key-overflow", '{"n":1e999}'],
    ["g14-key-huge-num", '{"n":9007199254740993}'],
    ["g14-key-deep", deep14]]) {
  insKey.run(id, `hash:${id}`, "Rusak", "m", 1, T14, 0, null, null, null,
    null, null, routing, null, null, null, null, null, null, null,
    "sk-yur-g14bad", 0);
}
insKey.run("g14-key-blob", "hash:g14blob", "Blob", "m", 1, T14, 0, null,
  null, null, null, null, null, null, null, null, null, null, null,
  null, "sk-yur-g14blob", 0);
db.prepare("UPDATE apiKeys SET name = ? WHERE id = 'g14-key-blob'")
  .run(new Uint8Array([0, 255]));
insKey.run("g14-key-huge-quota", "hash:g14hugequota", "Huge", "m", 1, T14,
  0, null, null, null, null, null, null, null, null, null, null, null,
  null, null, "sk-yur-g14huge", 0);
db.exec("UPDATE apiKeys SET quotaTokenDaily = 9007199254740993 " +
  "WHERE id = 'g14-key-huge-quota'");
const insConn14 = db.prepare(`INSERT INTO providerConnections
  (id, provider, authType, name, email, priority, isActive, data,
   createdAt, updatedAt) VALUES (?, ?, 'apikey', ?, ?, ?, ?, ?, ?, ?)`);
const seedConn14 = (id, provider, name, priority, data) => insConn14.run(
  id, provider, name, null, priority, 1,
  typeof data === "string" ? data : JSON.stringify(data), T14, T14);
seedConn14("g14-conn", "openai", "Conn G14", "lima", {
  apiKey: "sk-g14-rahasia", displayName: "Tampil G14",
  providerSpecificData: { nodeName: "Node PSD", sessionToken: "tok-g14",
    proxyPoolId: "g14-pool" } });
db.prepare("INSERT INTO providerNodes VALUES (?,?,?,?,?,?)").run(
  "openai-compatible-g14node", "openai-compatible", "Node G14",
  '{"prefix":"g14","apiType":"chat","baseUrl":"https://g14.example/v1"}',
  T14, T14);
seedConn14("g14-compat", "openai-compatible-g14node", null, 2, {
  providerSpecificData: { nodeName: "Node PSD G14" } });
seedConn14("g14-aws", "bedrock", "AWS G14", 3, {
  providerSpecificData: { sessionToken: "tok-aws-g14", region: "us" } });
seedConn14("g14-opendesign", "openai", "OD G14", 4, {
  providerSpecificData: { sessionToken: "tok-od-g14",
    opendesignControlKey: null, keep: 1 } });
seedConn14("g14-enc", "openai", "Enc G14", 5, {
  testStatus: "active",
  providerSpecificData: { proxyPoolId: "g14-pool" },
  _yurEnc: encryptEnvelope({
    '["apiKey"]': "sk-g14-enc-rahasia",
    '["providerSpecificData","sessionToken"]': "sess-g14-enc",
  }, "g14-enc") });
seedConn14("g14-conn-bad", "openai", "Bad G14", 6, "bukan-json");
seedConn14("g14-conn-array", "openai", "Array G14", 7, '["x",{"a":1}]');
seedConn14("validate", "openai", "Statis", 8, {});
for (const [id, data] of [["g14-conn-surrogate", '{"id":"\\ud800"}'],
    ["g14-conn-overflow", '{"n":1e999}'],
    ["g14-conn-huge-num", '{"n":9007199254740993}'],
    ["g14-conn-deep", deep14]]) {
  seedConn14(id, "openai", "Rusak", 9, data);
}
seedConn14("g14-conn-blob", "openai", "Blob", 10, {});
db.prepare("UPDATE providerConnections SET data = ? WHERE id = 'g14-conn-blob'")
  .run(new Uint8Array([0, 255]));
seedPool13("g14-pool", 1, "ok",
  '{"2":2,"name":"Pool G14","1":1,"proxyUrl":"http://relay.example/?relay_secret=g14secret&y=1","type":"http"}');
db.exec("UPDATE proxyPools SET updatedAt = 'bukan-tanggal' WHERE id = 'g14-pool'");
seedPool13("g14-pool-min", 0, null, { name: "Pool Min G14" });
seedPool13("g14-pool-num", 1, null, { name: "Num", proxyUrl: 12345 });
seedPool13("g14-pool-bool", 1, null, { name: "Bool", proxyUrl: true });
seedPool13("g14-pool-obj", 1, null, { name: "Obj", proxyUrl: { x: 1 } });
seedPool13("g14-pool-bad", 1, null, "bukan-json");
seedPool13("g14-pool-array", 1, null, '["x"]');
seedPool13("cloudflare-deploy", 1, null, { name: "Statis", proxyUrl: "http://x.example" });
for (const [id, data] of [["g14-pool-surrogate", '{"id":"\\ud800"}'],
    ["g14-pool-overflow", '{"n":1e999}'],
    ["g14-pool-huge-num", '{"n":9007199254740993}'],
    ["g14-pool-deep", deep14]]) {
  seedPool13(id, 1, null, data);
}
seedPool13("g14-pool-blob", 1, null, { name: "Blob" });
db.prepare("UPDATE proxyPools SET data = ? WHERE id = 'g14-pool-blob'")
  .run(new Uint8Array([0, 255]));
setSettings({ password: "$2a$hash" });
const read14 = await startSidecar({
  YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
});
try {
  const hits14 = fallbackHits;
  const notify14 = notifyTotals();
  const keyRes = await rawReq(read14.port, "/api/keys/g14-key", auth);
  check("get-by-id key status+vary+persis ref rowToKey",
    [keyRes.status, keyRes.headers.vary, keyRes.json],
    [200, "Origin", { key: refKeyById("g14-key") }]);
  check("get-by-id key tanpa quotaUsage/fxRate + secret tidak keluar",
    [keyRes.json.key.quotaUsage, keyRes.json.fxRate,
     JSON.stringify(keyRes.json).includes(G14_HASH),
     JSON.stringify(keyRes.json).includes("keyHash")],
    [undefined, undefined, false, false]);
  check("get-by-id key legacy prefix derivasi + accessAllow diabaikan",
    (await rawReq(read14.port, "/api/keys/g14-legacy", auth)).json,
    { key: refKeyById("g14-legacy") });
  check("get-by-id key prefix tersimpan + key non-ASCII tetap Rust",
    (await rawReq(read14.port, "/api/keys/g14-nonascii-prefix", auth)).json,
    { key: refKeyById("g14-nonascii-prefix") });
  const connRes = await rawReq(read14.port, "/api/providers/g14-conn", auth);
  check("get-by-id provider persis ref + strip top-level saja",
    [connRes.status, connRes.headers.vary, connRes.json,
     JSON.stringify(connRes.json).includes("sk-g14-rahasia")],
    [200, "Origin", { connection: refProviderById("g14-conn") }, false]);
  check("get-by-id provider kompatibel name null tanpa enrich list",
    (await rawReq(read14.port, "/api/providers/g14-compat", auth)).json,
    { connection: refProviderById("g14-compat") });
  check("get-by-id provider aws+opendesign sessionToken strip",
    [(await rawReq(read14.port, "/api/providers/g14-aws", auth)).json,
     (await rawReq(read14.port, "/api/providers/g14-opendesign", auth)).json],
    [{ connection: refProviderById("g14-aws") },
     { connection: refProviderById("g14-opendesign") }]);
  const encRes = await rawReq(read14.port, "/api/providers/g14-enc", auth);
  check("get-by-id provider envelope terdekripsi + apiKey strip",
    [encRes.json, JSON.stringify(encRes.json).includes("sk-g14-enc-rahasia")],
    [{ connection: refProviderById("g14-enc") }, false]);
  check("get-by-id provider data rusak/array persis ref",
    [(await rawReq(read14.port, "/api/providers/g14-conn-bad", auth)).json,
     (await rawReq(read14.port, "/api/providers/g14-conn-array", auth)).json],
    [{ connection: refProviderById("g14-conn-bad") },
     { connection: refProviderById("g14-conn-array") }]);
  const poolRes = await rawReq(read14.port, "/api/proxy-pools/g14-pool", auth);
  check("get-by-id pool persis ref mask+integer-key+updatedAt sampah",
    [poolRes.status, poolRes.headers.vary, poolRes.json,
     JSON.stringify(poolRes.json).includes("g14secret")],
    [200, "Origin", { proxyPool: refPoolById("g14-pool") }, false]);
  check("get-by-id pool query includeUsage diabaikan tanpa bound count",
    (await rawReq(read14.port,
      "/api/proxy-pools/g14-pool?includeUsage=true", auth)).json,
    poolRes.json);
  check("get-by-id pool min/angka/bool proxyUrl persis ref",
    [(await rawReq(read14.port, "/api/proxy-pools/g14-pool-min", auth)).json,
     (await rawReq(read14.port, "/api/proxy-pools/g14-pool-num", auth)).json,
     (await rawReq(read14.port, "/api/proxy-pools/g14-pool-bool", auth)).json],
    [{ proxyPool: refPoolById("g14-pool-min") },
     { proxyPool: refPoolById("g14-pool-num") },
     { proxyPool: refPoolById("g14-pool-bool") }]);
  check("get-by-id pool data rusak/array persis ref",
    [(await rawReq(read14.port, "/api/proxy-pools/g14-pool-bad", auth)).json,
     (await rawReq(read14.port, "/api/proxy-pools/g14-pool-array", auth)).json],
    [{ proxyPool: refPoolById("g14-pool-bad") },
     { proxyPool: refPoolById("g14-pool-array") }]);
  const notFound14 = await Promise.all([
    rawReq(read14.port, "/api/keys/tidak-ada-g14", auth),
    rawReq(read14.port, "/api/providers/tidak-ada-g14", auth),
    rawReq(read14.port, "/api/proxy-pools/tidak-ada-g14", auth)]);
  check("get-by-id 404 spesifik tiga resource",
    notFound14.map((r) => [r.status, r.headers.vary, r.json]),
    [[404, "Origin", { error: "Key not found" }],
     [404, "Origin", { error: "Connection not found" }],
     [404, "Origin", { error: "Proxy pool not found" }]]);
  const anon14 = await Promise.all([
    rawReq(read14.port, "/api/keys/g14-key"),
    rawReq(read14.port, "/api/providers/tidak-ada-g14"),
    rawReq(read14.port, "/api/proxy-pools/g14-pool")]);
  check("get-by-id anon 401 mendahului 404",
    anon14.map((r) => [r.status, r.json]),
    [[401, { error: "Unauthorized" }], [401, { error: "Unauthorized" }],
     [401, { error: "Unauthorized" }]]);
  check("get-by-id CLI token + query diabaikan",
    [(await rawReq(read14.port, "/api/keys/g14-key?x=1",
       { "x-9r-cli-token": CLI_TOKEN })).status,
     (await rawReq(read14.port, "/api/providers/g14-conn?catalog=1", auth)).json],
    [200, connRes.json]);
  const idForms14 = await Promise.all([
    rawReq(read14.port, "/api/keys/g14%20key", auth),
    rawReq(read14.port, "/api/keys/g14+plus", auth),
    rawReq(read14.port, `/api/keys/${encodeURIComponent("g14-🔑")}`, auth),
    rawReq(read14.port, "/api/keys/g14%252Fkey", auth)]);
  check("get-by-id id spasi/plus/unicode/persen ditemukan",
    idForms14.map((r) => [r.status, r.json.key?.id]),
    [[200, "g14 key"], [200, "g14+plus"], [200, "g14-🔑"],
     [200, "g14%2Fkey"]]);
  check("get-by-id key id validate bukan statis tetap Rust",
    (await rawReq(read14.port, "/api/keys/validate", auth)).json.key?.id,
    "validate");
  // --- fallback: statis/method/varian/id/header/bentuk ---
  const fb14 = [];
  const expectFb = async (p, headers = auth, method = "GET") => {
    const r = await rawReq(read14.port, p, headers, method);
    fb14.push(r.json?.fallback === true);
  };
  await expectFb("/api/providers/validate");
  await expectFb("/api/proxy-pools/cloudflare-deploy");
  const hitsBeforeHead14 = fallbackHits;
  await rawReq(read14.port, "/api/keys/g14-key", auth, "HEAD");
  fb14.push(fallbackHits === hitsBeforeHead14 + 1);
  await expectFb("/api/providers/g14-conn", auth, "POST");
  await expectFb("/api/proxy-pools/g14-pool", auth, "PATCH");
  await expectFb("/API/KEYS/g14-key");
  await expectFb("/api/keys/g14-key/");
  await expectFb("/api/providers/g14-conn/models");
  await expectFb("/api/keys/g14%2Fkey");
  await expectFb("/api/keys/g14%00key");
  await expectFb("/api/keys/%FF");
  await expectFb("/api/keys/g14-key",
    { ...auth, "x-9r-cli-token": [CLI_TOKEN, CLI_TOKEN] });
  await expectFb("/api/keys/g14-key", { ...auth, "x-aneh": "\xe9" });
  for (const id of ["g14-nonascii-key", "g14-key-surrogate",
      "g14-key-overflow", "g14-key-huge-num", "g14-key-deep",
      "g14-key-blob", "g14-key-huge-quota"]) {
    await expectFb(`/api/keys/${id}`);
  }
  for (const id of ["g14-conn-surrogate", "g14-conn-overflow",
      "g14-conn-huge-num", "g14-conn-deep", "g14-conn-blob"]) {
    await expectFb(`/api/providers/${id}`);
  }
  for (const id of ["g14-pool-obj", "g14-pool-surrogate",
      "g14-pool-overflow", "g14-pool-huge-num", "g14-pool-deep",
      "g14-pool-blob"]) {
    await expectFb(`/api/proxy-pools/${id}`);
  }
  check("get-by-id fallback statis/method/varian/id/header/bentuk",
    fb14, Array(31).fill(true));
  const hitsBeforeTraversal14 = fallbackHits;
  const traversal14 = await Promise.all([
    rawReq(read14.port, "/api/keys/g14%5Ckey", auth),
    rawReq(read14.port, "/api/keys/..", auth),
    rawReq(read14.port, "/api/proxy-pools/%2e%2e", auth)]);
  check("get-by-id traversal backslash/dot 404 sidecar tanpa fallback",
    [traversal14.map((r) => r.status), fallbackHits],
    [[404, 404, 404], hitsBeforeTraversal14]);
  check("get-by-id fallback hanya yang diharapkan + nol notify",
    [fallbackHits, notifyTotals()], [hits14 + 31, notify14]);
  // requireLogin=false lokal murni: anon lokal lolos.
  setSettings({ requireLogin: false });
  check("get-by-id requireLogin=false lokal anon 200",
    (await rawReq(read14.port, "/api/keys/g14-key")).status, 200);
  setSettings({ password: "$2a$hash" });
  // Duplikat id + tabel hilang = fallback Node.
  db.exec(`ALTER TABLE proxyPools RENAME TO proxyPoolsG14Bak;
    CREATE TABLE proxyPools (id TEXT, isActive INTEGER, testStatus TEXT,
      data TEXT, createdAt TEXT, updatedAt TEXT);
    INSERT INTO proxyPools VALUES ('g14-dup',1,NULL,'{}','t','t'),
      ('g14-dup',0,NULL,'{}','t','t');`);
  check("get-by-id pool duplikat id fallback",
    (await rawReq(read14.port, "/api/proxy-pools/g14-dup", auth)).json.fallback,
    true);
  db.exec(`DROP TABLE proxyPools;
    ALTER TABLE proxyPoolsG14Bak RENAME TO proxyPools;
    ALTER TABLE apiKeys RENAME TO apiKeysG14Bak;`);
  check("get-by-id tabel keys hilang fallback",
    (await rawReq(read14.port, "/api/keys/g14-key", auth)).json.fallback, true);
  db.exec("ALTER TABLE apiKeysG14Bak RENAME TO apiKeys;");
  check("get-by-id sesudah tabel pulih Rust lagi + DB utuh",
    [(await rawReq(read14.port, "/api/keys/g14-key", auth)).status,
     keyRowById("g14-key").name, connRowById("g14-conn").name,
     poolRowById("g14-pool").testStatus],
    [200, "Kunci G14", "Conn G14", "ok"]);
} finally { read14.child.kill(); }
// Mode publik: x-yur-public 404, tanpa tanda auth normal.
const pub14 = await startSidecar({
  YUR_API_RUST: "1", YUR_PUBLIC_MODE: "1", DATA_DIR: dataDir,
  YUR_VERSION: "1.13.4",
});
try {
  const pubHits14 = fallbackHits;
  const pubRes14 = await Promise.all([
    rawReq(pub14.port, "/api/keys/g14-key", { ...auth, "x-yur-public": "1" }),
    rawReq(pub14.port, "/api/providers/g14-conn", { ...auth, "x-yur-public": "1" }),
    rawReq(pub14.port, "/api/proxy-pools/g14-pool", { ...auth, "x-yur-public": "1" })]);
  check("get-by-id mode publik 404 tiga resource tanpa fallback",
    [pubRes14.map((r) => [r.status, r.json]), fallbackHits],
    [[[404, { error: "Not found" }], [404, { error: "Not found" }],
      [404, { error: "Not found" }]], pubHits14]);
  check("get-by-id mode publik tanpa tanda tetap auth Rust",
    (await rawReq(pub14.port, "/api/keys/g14-key", auth)).status, 200);
} finally { pub14.child.kill(); }
// Flag API mati = fallback; flag tulis hidup tanpa token
// tetap Rust (read-only tidak butuh kanal invalidasi).
const off14 = await startSidecar({ DATA_DIR: dataDir, YUR_VERSION: "1.13.4" });
try {
  check("get-by-id flag API mati fallback tiga resource",
    [(await rawReq(off14.port, "/api/keys/g14-key", auth)).json.fallback,
     (await rawReq(off14.port, "/api/providers/g14-conn", auth)).json.fallback,
     (await rawReq(off14.port, "/api/proxy-pools/g14-pool", auth)).json.fallback],
    [true, true, true]);
} finally { off14.child.kill(); }
const write14 = await startSidecar({
  YUR_API_RUST: "1", YUR_API_RUST_WRITE: "1", DATA_DIR: dataDir,
  YUR_VERSION: "1.13.4",
});
try {
  check("get-by-id flag tulis hidup tanpa token tetap Rust",
    [(await rawReq(write14.port, "/api/keys/g14-key", auth)).status,
     (await rawReq(write14.port, "/api/providers/g14-conn", auth)).status,
     (await rawReq(write14.port, "/api/proxy-pools/g14-pool", auth)).status],
    [200, 200, 200]);
} finally { write14.child.kill(); }
// Master salah: envelope state error persis JS tanpa
// secret, plaintext tetap Rust.
const WRONG_MASTER14 = "master-salah-g14-0123456789abcdef0123456789";
const wrong14 = await startSidecar({
  YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
  YUR_MASTER_SECRET: WRONG_MASTER14,
});
try {
  const wrongEnc14 = await rawReq(wrong14.port, "/api/providers/g14-enc", auth);
  check("get-by-id envelope master salah state error tanpa secret",
    [wrongEnc14.json,
     JSON.stringify(wrongEnc14.json).includes("sk-g14-enc-rahasia"),
     JSON.stringify(wrongEnc14.json).includes("sess-g14-enc")],
    [{ connection: refProviderById("g14-enc", WRONG_MASTER14) }, false, false]);
  check("get-by-id master salah plaintext tetap Rust",
    (await rawReq(wrong14.port, "/api/providers/g14-conn", auth)).status, 200);
} finally { wrong14.child.kill(); }



// ===== Batch API #15: key-templates =====
// GET flag YUR_API_RUST, mutasi flag tulis, TANPA token
// invalidasi/notify (route+repo JS tanpa audit/cache).
// Referensi JS hidup: rowToTemplate + validateRoutingRules
// ditulis ulang dari keyTemplatesRepo.js/native.js,
// konstanta source diekstrak. Bug in-use DELETE JS
// (repo boolean vs route res.ok) = fallback Node.
const tplRouteSrc = fs.readFileSync(
  path.join(repoRoot, "src/app/api/key-templates/route.js"), "utf8");
const tplNameRouteSrc = fs.readFileSync(
  path.join(repoRoot, "src/app/api/key-templates/[name]/route.js"), "utf8");
const tplRepoSrc = fs.readFileSync(
  path.join(repoRoot, "src/lib/db/repos/keyTemplatesRepo.js"), "utf8");
const nativeSrc15 = fs.readFileSync(
  path.join(repoRoot, "src/lib/yur/native.js"), "utf8");
check("key-templates konstanta source JS (envelope/error/bug in-use)",
  [tplRouteSrc.includes("NextResponse.json({ templates })"),
   tplRouteSrc.includes("status: 201"),
   tplRouteSrc.includes('"nama templat sudah dipakai"'),
   tplNameRouteSrc.includes("decodeURIComponent(name)"),
   tplNameRouteSrc.includes('"Templat tidak ditemukan"'),
   tplNameRouteSrc.includes('res.reason === "in_use"'),
   tplRepoSrc.includes("ORDER BY name ASC"),
   tplRepoSrc.includes("return (res?.changes ?? 0) > 0"),
   nativeSrc15.includes('"aturan routing harus berupa objek"'),
   nativeSrc15.includes('"maxPower harus 1-10"')],
  Array(10).fill(true));
db.exec(`CREATE TABLE keyTemplates (id TEXT PRIMARY KEY,
  name TEXT UNIQUE NOT NULL, rules TEXT,
  createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL);
CREATE INDEX idx_kt_name ON keyTemplates(name);`);
const T15 = "2026-12-18T03:00:00.000Z";
const insTpl = db.prepare(
  "INSERT INTO keyTemplates VALUES (?, ?, ?, ?, ?)");
const seedTpl = (id, name, rules) => insTpl.run(id, name, rules, T15, T15);
seedTpl("tpl-alpha", "alpha",
  '{"allowCombos":["c1"],"maxPower":5,"defaultTier":"light"}');
seedTpl("tpl-beta", "beta", "rusak");
seedTpl("tpl-scalar", "skalar", "5");
seedTpl("tpl-array", "larik", '["x"]');
seedTpl("tpl-falsy", "falsy", "0");
seedTpl("tpl-null", "nul", null);
seedTpl("tpl-norm", "norm", '{"b":1,"2":2}');
seedTpl("tpl-spasi", "nama spasi", "{}");
seedTpl("tpl-plus", "nama+plus", "{}");
seedTpl("tpl-unicode", "nama-🔑", "{}");
seedTpl("tpl-persen", "100%", "{}");
const tplRow = (name) =>
  db.prepare("SELECT * FROM keyTemplates WHERE name = ?").get(name);
function refTemplate(row) {
  if (!row) return null;
  const parseJson = (str, fb) => {
    if (str == null) return fb;
    if (typeof str !== "string") return str;
    try { return JSON.parse(str); } catch { return fb; }
  };
  return { id: row.id, name: row.name,
    rules: parseJson(row.rules, {}) || {},
    createdAt: row.createdAt, updatedAt: row.updatedAt };
}
const refTemplates = () => ({
  templates: db.prepare(
    "SELECT * FROM keyTemplates ORDER BY name ASC").all().map(refTemplate),
});
setSettings({ password: "$2a$hash" });
const tpl15 = await startSidecar({
  YUR_API_RUST: "1", YUR_API_RUST_WRITE: "1", DATA_DIR: dataDir,
  YUR_VERSION: "1.13.4",
});
try {
  const hits15 = fallbackHits;
  const notify15 = notifyTotals();
  const list15 = await rawReq(tpl15.port, "/api/key-templates?x=1", auth);
  check("key-templates GET list status+vary+persis ref urut nama",
    [list15.status, list15.headers.vary, list15.json],
    [200, "Origin", refTemplates()]);
  check("key-templates GET by name persis ref + 404 spesifik",
    [(await rawReq(tpl15.port, "/api/key-templates/alpha", auth)).json,
     await rawReq(tpl15.port, "/api/key-templates/tidak-ada", auth)
       .then((r) => [r.status, r.json])],
    [{ template: refTemplate(tplRow("alpha")) },
     [404, { error: "Templat tidak ditemukan" }]]);
  check("key-templates anon 401 list/by-name/POST mendahului 404/400",
    [(await rawReq(tpl15.port, "/api/key-templates")).status,
     (await rawReq(tpl15.port, "/api/key-templates/tidak-ada")).status,
     (await rawReqBody(tpl15.port, "/api/key-templates", {}, "POST",
       { name: "" })).status],
    [401, 401, 401]);
  check("key-templates CLI token + nama spasi/plus/unicode",
    [(await rawReq(tpl15.port, "/api/key-templates",
       { "x-9r-cli-token": CLI_TOKEN })).status,
     (await rawReq(tpl15.port, "/api/key-templates/nama%20spasi", auth))
       .json.template?.name,
     (await rawReq(tpl15.port, "/api/key-templates/nama+plus", auth))
       .json.template?.name,
     (await rawReq(tpl15.port,
       `/api/key-templates/${encodeURIComponent("nama-🔑")}`, auth))
       .json.template?.name],
    [200, "nama spasi", "nama+plus", "nama-🔑"]);
  // POST sukses: trim, dedup, floor, urutan kunci,
  // field budget dibuang persis validateRoutingRules.
  const post15 = await rawReqBody(tpl15.port, "/api/key-templates", auth,
    "POST", { name: "  gamma  ", rules: {
      chaosMode: "slow", allowCombos: [" b ", "a", "b"],
      maxPower: 7.9, allowTiers: ["light", "light"],
      quotaTokenDaily: 1000, budgetUsd: 5 } });
  check("key-templates POST 201 trim+dedup+floor+budget dibuang",
    [post15.status, Object.keys(post15.json.template),
     post15.json.template.name, post15.json.template.rules,
     tplRow("gamma").rules,
     post15.json.template.createdAt === post15.json.template.updatedAt,
     /^[0-9a-f-]{36}$/.test(post15.json.template.id)],
    [201, ["id", "name", "rules", "createdAt", "updatedAt"], "gamma",
     { allowCombos: ["b", "a"], allowTiers: ["light"], maxPower: 7,
       chaosMode: "slow" },
     '{"allowCombos":["b","a"],"allowTiers":["light"],"maxPower":7,"chaosMode":"slow"}',
     true, true]);
  const postKosong15 = await rawReqBody(tpl15.port, "/api/key-templates",
    auth, "POST", { name: "delta" });
  const postNull15 = await rawReqBody(tpl15.port, "/api/key-templates",
    auth, "POST", { name: "epsilon", rules: null });
  check("key-templates POST rules absen/null jadi {}",
    [[postKosong15.status, postKosong15.json.template.rules],
     [postNull15.status, tplRow("epsilon").rules]],
    [[201, {}], [201, "{}"]]);
  check("key-templates POST duplikat 409",
    await rawReqBody(tpl15.port, "/api/key-templates", auth, "POST",
      { name: " alpha " }).then((r) => [r.status, r.json]),
    [409, { error: "nama templat sudah dipakai" }]);
  for (const [label, body, msg] of [
    ["nama kosong", { name: "  " }, "name wajib diisi"],
    ["nama angka", { name: 7 }, "name wajib diisi"],
    ["rules string", { name: "x1", rules: "a" },
      "aturan routing harus berupa objek"],
    ["allowCombos string", { name: "x2", rules: { allowCombos: "a" } },
      "allowCombos harus berupa daftar string"],
    ["allowModels entri kosong",
      { name: "x3", rules: { allowModels: [" "] } },
      "allowModels harus berupa daftar string"],
    ["allowTiers ultra", { name: "x4", rules: { allowTiers: ["ultra"] } },
      "allowTiers hanya boleh berisi light/medium/heavy"],
    ["maxPower 10.9", { name: "x5", rules: { maxPower: 10.9 } },
      "maxPower harus 1-10"],
    ["defaultTier ultra", { name: "x6", rules: { defaultTier: "ultra" } },
      "defaultTier harus light/medium/heavy"],
    ["contextCompression zip",
      { name: "x7", rules: { contextCompression: "zip" } },
      "contextCompression harus off/lite/dedup/trim"],
    ["chaosMode boom", { name: "x8", rules: { chaosMode: "boom" } },
      "chaosMode harus off/timeout/error-500/slow/garbage"],
  ]) {
    const r = await rawReqBody(tpl15.port, "/api/key-templates",
      auth, "POST", body);
    check(`key-templates POST 400 ${label}`, [r.status, r.json],
      [400, { error: msg }]);
  }
  check("key-templates POST body rusak/null 500 + array 400",
    [await rawReqBody(tpl15.port, "/api/key-templates", auth, "POST",
       "{rusak").then((r) => [r.status, r.json]),
     await rawReqBody(tpl15.port, "/api/key-templates", auth, "POST",
       "null").then((r) => [r.status, r.json]),
     await rawReqBody(tpl15.port, "/api/key-templates", auth, "POST",
       "[1]").then((r) => [r.status, r.json])],
    [[500, { error: "Failed to create key template" }],
     [500, { error: "Failed to create key template" }],
     [400, { error: "name wajib diisi" }]]);
  // Fallback POST: kunci asing + koersi maxPower string.
  const fbPost15 = fallbackHits;
  check("key-templates POST kunci asing/maxPower string/overflow fallback",
    [(await rawReqBody(tpl15.port, "/api/key-templates", auth, "POST",
       { name: "asing", ekstra: 1 })).json.fallback,
     (await rawReqBody(tpl15.port, "/api/key-templates", auth, "POST",
       { name: "koersi", rules: { maxPower: "5" } })).json.fallback,
     (await rawReqBody(tpl15.port, "/api/key-templates", auth, "POST",
       '{"name":"overflow","rules":{"maxPower":1e999}}')).json.fallback,
     tplRow("asing"), tplRow("koersi"), tplRow("overflow"), fallbackHits],
    [true, true, true, undefined, undefined, undefined, fbPost15 + 3]);
  // PUT rename + rules; key penunjuk nama lama yatim.
  db.prepare(`INSERT INTO apiKeys (id, key, createdAt, keyTemplate)
    VALUES ('k-tpl15', 'hash:tpl15', ?, 'delta')`).run(T15);
  const put15 = await rawReqBody(tpl15.port, "/api/key-templates/delta",
    auth, "PUT", { name: " delta-baru ",
      rules: { allowModels: ["p/m"], maxPower: 3 } });
  check("key-templates PUT rename+rules + key yatim persis JS",
    [put15.status, put15.json.template.name, put15.json.template.rules,
     tplRow("delta"), tplRow("delta-baru").rules,
     db.prepare("SELECT keyTemplate FROM apiKeys WHERE id='k-tpl15'")
       .get().keyTemplate],
    [200, "delta-baru", { allowModels: ["p/m"], maxPower: 3 },
     undefined, '{"allowModels":["p/m"],"maxPower":3}', "delta"]);
  // Patch kosong: rules ternormalisasi + updatedAt baru.
  const putKosong15 = await rawReqBody(tpl15.port,
    "/api/key-templates/norm", auth, "PUT", {});
  check("key-templates PUT patch kosong normalisasi rules",
    [putKosong15.status, tplRow("norm").rules,
     putKosong15.json.template.rules,
     putKosong15.json.template.updatedAt !== T15,
     putKosong15.json.template.createdAt],
    [200, '{"2":2,"b":1}', { 2: 2, b: 1 }, true, T15]);
  const putNull15 = await rawReqBody(tpl15.port,
    "/api/key-templates/epsilon", auth, "PUT", { rules: null });
  check("key-templates PUT rules null jadi {}",
    [putNull15.status, tplRow("epsilon").rules], [200, "{}"]);
  check("key-templates PUT 404 mendahului body rusak + nama kosong 400",
    [await rawReqBody(tpl15.port, "/api/key-templates/tidak-ada",
       auth, "PUT", "{rusak").then((r) => [r.status, r.json]),
     await rawReqBody(tpl15.port, "/api/key-templates/alpha",
       auth, "PUT", { name: " " }).then((r) => [r.status, r.json]),
     await rawReqBody(tpl15.port, "/api/key-templates/alpha",
       auth, "PUT", "null").then((r) => [r.status, r.json])],
    [[404, { error: "Templat tidak ditemukan" }],
     [400, { error: "name wajib diisi" }],
     [500, { error: "Failed to update key template" }]]);
  check("key-templates PUT rename duplikat 409 + sendiri 200",
    [await rawReqBody(tpl15.port, "/api/key-templates/alpha",
       auth, "PUT", { name: "beta" }).then((r) => [r.status, r.json]),
     (await rawReqBody(tpl15.port, "/api/key-templates/alpha",
       auth, "PUT", { name: "alpha" })).status,
     tplRow("alpha").name],
    [[409, { error: "nama templat sudah dipakai" }], 200, "alpha"]);
  const fbPut15 = fallbackHits;
  check("key-templates PUT kunci asing fallback tanpa tulis",
    [(await rawReqBody(tpl15.port, "/api/key-templates/alpha",
       auth, "PUT", { name: "alpha2", ekstra: 1 })).json.fallback,
     tplRow("alpha2"), fallbackHits],
    [true, undefined, fbPut15 + 1]);
  // DELETE: sukses, 404, body diabaikan, in-use fallback.
  const del15 = await rawReqBody(tpl15.port, "/api/key-templates/gamma",
    auth, "DELETE", "body-diabaikan");
  check("key-templates DELETE sukses + 404",
    [[del15.status, del15.json, tplRow("gamma")],
     await rawReqBody(tpl15.port, "/api/key-templates/tidak-ada",
       auth, "DELETE", "").then((r) => [r.status, r.json])],
    [[200, { message: "Templat dihapus" }, undefined],
     [404, { error: "Templat tidak ditemukan" }]]);
  db.prepare("UPDATE apiKeys SET keyTemplate = 'beta' WHERE id='k-tpl15'")
    .run();
  const fbDel15 = fallbackHits;
  const delInUse15 = await rawReqBody(tpl15.port,
    "/api/key-templates/beta", auth, "DELETE", "");
  check("key-templates DELETE in-use fallback bug JS via Node",
    [delInUse15.json.fallback, !!tplRow("beta"), fallbackHits],
    [true, true, fbDel15 + 1]);
  db.prepare("UPDATE apiKeys SET keyTemplate = NULL WHERE id='k-tpl15'")
    .run();
  // CSRF mendahului auth/publik persis dashboardGuard.
  check("key-templates CSRF cross-site + origin beda 403",
    [(await rawReqBody(tpl15.port, "/api/key-templates",
       { "sec-fetch-site": "cross-site" }, "POST",
       { name: "csrf" })).status,
     await rawReqBody(tpl15.port, "/api/key-templates",
       { ...auth, origin: "http://evil.example", host: "127.0.0.1" },
       "POST", { name: "csrf2" }).then((r) => [r.status, r.json]),
     tplRow("csrf"), tplRow("csrf2")],
    [403, [403, { error: "CSRF: Origin tidak sama" }],
     undefined, undefined]);
  // Fallback method/varian/nama/header.
  const fb15 = [];
  const expectFb15 = async (p, headers = auth, method = "GET", body) => {
    const r = body === undefined
      ? await rawReq(tpl15.port, p, headers, method)
      : await rawReqBody(tpl15.port, p, headers, method, body);
    fb15.push(r.json?.fallback === true);
  };
  await expectFb15("/api/key-templates", auth, "PATCH", {});
  const hitsHead15 = fallbackHits;
  await rawReq(tpl15.port, "/api/key-templates/alpha", auth, "HEAD");
  fb15.push(fallbackHits === hitsHead15 + 1);
  await expectFb15("/api/key-templates/alpha", auth, "OPTIONS");
  await expectFb15("/API/KEY-TEMPLATES");
  await expectFb15("/api/key-templates/");
  await expectFb15("/api/key-templates/alpha/");
  await expectFb15("/api/key-templates/alpha/extra");
  await expectFb15("/api/key-templates/100%25");
  await expectFb15("/api/key-templates/a%2Fb");
  await expectFb15("/api/key-templates/a%00b");
  await expectFb15("/api/key-templates/%FF");
  await expectFb15("/api/key-templates",
    { ...auth, "x-9r-cli-token": [CLI_TOKEN, CLI_TOKEN] });
  await expectFb15("/api/key-templates/alpha", { ...auth, "x-aneh": "\xe9" });
  check("key-templates fallback method/varian/nama/header",
    fb15, Array(13).fill(true));
  const hitsTrav15 = fallbackHits;
  const trav15 = await Promise.all([
    rawReq(tpl15.port, "/api/key-templates/a%5Cb", auth),
    rawReq(tpl15.port, "/api/key-templates/..", auth)]);
  check("key-templates traversal backslash/dot 404 tanpa fallback",
    [trav15.map((r) => r.status), fallbackHits],
    [[404, 404], hitsTrav15]);
  // Bentuk rules aneh: by-name + list fallback.
  const deep15 = '{"a":'.repeat(101) + "1" + "}".repeat(101);
  seedTpl("tpl-surrogate", "surrogate", '{"x":"\\ud800"}');
  seedTpl("tpl-overflow", "overflow", '{"x":1e999}');
  seedTpl("tpl-deep", "deep", deep15);
  seedTpl("tpl-huge", "huge", '{"x":9007199254740993}');
  seedTpl("tpl-blob", "blob", "{}");
  db.prepare("UPDATE keyTemplates SET rules = ? WHERE name='blob'")
    .run(new Uint8Array([0, 255]));
  const fbBad15 = [];
  for (const n of ["surrogate", "overflow", "deep", "huge", "blob"]) {
    fbBad15.push(
      (await rawReq(tpl15.port, `/api/key-templates/${n}`, auth))
        .json.fallback === true);
  }
  fbBad15.push(
    (await rawReq(tpl15.port, "/api/key-templates", auth))
      .json.fallback === true);
  check("key-templates rules surrogate/overflow/deep/huge/blob fallback",
    fbBad15, Array(6).fill(true));
  db.exec(`DELETE FROM keyTemplates WHERE name IN
    ('surrogate','overflow','deep','huge','blob')`);
  check("key-templates sesudah baris aneh dibersihkan Rust lagi",
    (await rawReq(tpl15.port, "/api/key-templates", auth)).status, 200);
  // requireLogin=false lokal murni.
  setSettings({ requireLogin: false });
  check("key-templates requireLogin=false lokal anon GET 200",
    (await rawReq(tpl15.port, "/api/key-templates/alpha")).status, 200);
  setSettings({ password: "$2a$hash" });
  // Duplikat nama (tanpa UNIQUE) + tabel hilang fallback.
  db.exec(`ALTER TABLE keyTemplates RENAME TO keyTemplatesBak15;
    CREATE TABLE keyTemplates (id TEXT, name TEXT, rules TEXT,
      createdAt TEXT, updatedAt TEXT);
    INSERT INTO keyTemplates VALUES ('d1','dup','{}','t','t'),
      ('d2','dup','{}','t','t');`);
  check("key-templates duplikat nama GET/POST fallback",
    [(await rawReq(tpl15.port, "/api/key-templates/dup", auth))
       .json.fallback,
     (await rawReqBody(tpl15.port, "/api/key-templates", auth, "POST",
       { name: "baru15" })).json.fallback],
    [true, true]);
  db.exec(`DROP TABLE keyTemplates;
    ALTER TABLE keyTemplatesBak15 RENAME TO keyTemplates;
    ALTER TABLE keyTemplates RENAME TO keyTemplatesBak15;`);
  check("key-templates tabel hilang fallback",
    (await rawReq(tpl15.port, "/api/key-templates", auth)).json.fallback,
    true);
  db.exec("ALTER TABLE keyTemplatesBak15 RENAME TO keyTemplates;");
  check("key-templates nol notify sepanjang batch + fallback terhitung",
    [notifyTotals(), fallbackHits > hits15], [notify15, true]);
} finally { tpl15.child.kill(); }
// Mode publik: 404 tanpa fallback; tanpa tanda auth normal.
const pub15 = await startSidecar({
  YUR_API_RUST: "1", YUR_API_RUST_WRITE: "1", YUR_PUBLIC_MODE: "1",
  DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
});
try {
  const pubHits15 = fallbackHits;
  check("key-templates mode publik 404 GET/POST tanpa fallback",
    [(await rawReq(pub15.port, "/api/key-templates",
       { ...auth, "x-yur-public": "1" })).status,
     (await rawReqBody(pub15.port, "/api/key-templates",
       { ...auth, "x-yur-public": "1" }, "POST",
       { name: "publik" })).status,
     tplRow("publik"), fallbackHits],
    [404, 404, undefined, pubHits15]);
  check("key-templates mode publik tanpa tanda tetap Rust",
    (await rawReq(pub15.port, "/api/key-templates/alpha", auth)).status,
    200);
} finally { pub15.child.kill(); }
// Flag tulis mati: GET Rust, mutasi fallback.
const read15 = await startSidecar({
  YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
});
try {
  check("key-templates flag tulis mati GET Rust mutasi fallback",
    [(await rawReq(read15.port, "/api/key-templates", auth)).status,
     (await rawReqBody(read15.port, "/api/key-templates", auth, "POST",
       { name: "tulis-mati" })).json.fallback,
     (await rawReqBody(read15.port, "/api/key-templates/alpha",
       auth, "DELETE", "")).json.fallback,
     tplRow("tulis-mati"), !!tplRow("alpha")],
    [200, true, true, undefined, true]);
} finally { read15.child.kill(); }
// Flag API mati: semua fallback.
const off15 = await startSidecar({ DATA_DIR: dataDir, YUR_VERSION: "1.13.4" });
try {
  check("key-templates flag API mati fallback semua",
    [(await rawReq(off15.port, "/api/key-templates", auth)).json.fallback,
     (await rawReq(off15.port, "/api/key-templates/alpha", auth))
       .json.fallback,
     (await rawReqBody(off15.port, "/api/key-templates", auth, "POST",
       { name: "api-mati" })).json.fallback,
     tplRow("api-mati")],
    [true, true, true, undefined]);
} finally { off15.child.kill(); }

// ===== Batch API #16: pricing GET/PATCH/DELETE =====
// GET flag YUR_API_RUST segar DB (cache Node 5 detik tidak
// ditiru), PATCH/DELETE flag tulis + token + notify
// pricing-invalidate. Referensi JS hidup: PROVIDER_PRICING
// diimpor asli (pricingJs batch #10), merge/validasi/reset
// ditulis ulang dari route.js + pricingRepo.js.
const pricingRoute16Src = fs.readFileSync(
  path.join(repoRoot, "src/app/api/pricing/route.js"), "utf8");
const pricingRepo16Src = fs.readFileSync(
  path.join(repoRoot, "src/lib/db/repos/pricingRepo.js"), "utf8");
const guard16Src = fs.readFileSync(
  path.join(repoRoot, "src/dashboardGuard.js"), "utf8");
check("pricing konstanta source JS (route/repo/guard/kanal)",
  [pricingRoute16Src.includes('"Failed to fetch pricing"'),
   pricingRoute16Src.includes('"Invalid pricing data format"'),
   pricingRoute16Src.includes("must be non-negative number"),
   pricingRoute16Src.includes('"Failed to reset pricing"'),
   pricingRepo16Src.includes("CACHE_TTL_MS = 5000"),
   pricingRepo16Src.includes("export function invalidatePricingCache"),
   pricingRepo16Src.includes("ON CONFLICT(scope, key) DO UPDATE"),
   guard16Src.includes("PRICING_INVALIDATE_PATH")],
  Array(8).fill(true));
const clearPricing16 = () =>
  db.exec("DELETE FROM kv WHERE scope = 'pricing'");
const setPricing16 = (k, v) => db.prepare(
  "INSERT INTO kv VALUES ('pricing', ?, ?) ON CONFLICT(scope, key) DO UPDATE SET value = excluded.value")
  .run(k, v);
const pricingRow16 = (k) => db.prepare(
  "SELECT value FROM kv WHERE scope = 'pricing' AND key = ?").get(k)?.value;
const pricingCount16 = () => db.prepare(
  "SELECT COUNT(*) AS n FROM kv WHERE scope = 'pricing'").get().n;
function refUser16() {
  const out = {};
  for (const r of db.prepare(
    "SELECT key, value FROM kv WHERE scope = 'pricing'").all()) {
    try { out[r.key] = JSON.parse(r.value); } catch { out[r.key] = null; }
  }
  return out;
}
function refMerged16() {
  const userPricing = refUser16();
  const merged = {};
  for (const [provider, models] of Object.entries(pricingJs.PROVIDER_PRICING)) {
    merged[provider] = { ...models };
    if (userPricing[provider]) {
      for (const [model, pricing] of Object.entries(userPricing[provider])) {
        merged[provider][model] = merged[provider][model]
          ? { ...merged[provider][model], ...pricing }
          : pricing;
      }
    }
  }
  for (const [provider, models] of Object.entries(userPricing)) {
    if (!merged[provider]) {
      merged[provider] = { ...models };
    } else {
      for (const [model, pricing] of Object.entries(models)) {
        if (!merged[provider][model]) merged[provider][model] = pricing;
      }
    }
  }
  return merged;
}
clearPricing16();
setPricing16("gh",
  '{"gpt-5.3-codex":{"input":9},"model-baru":{"input":1},"model-null":null}');
setPricing16("tokenrouter", "0");
setPricing16("prov-saya", '{"m":{"input":2,"ekstra":3},"2":{"input":4}}');
setPricing16("prov-kosong", "rusak");
setSettings({ password: "$2a$hash" });
const prc16 = await startSidecar({
  YUR_API_RUST: "1", YUR_API_RUST_WRITE: "1", DATA_DIR: dataDir,
  YUR_VERSION: "1.13.4", YUR_INTERNAL_INVALIDATE_TOKEN: INVALIDATE_TOKEN,
});
try {
  const hits16 = fallbackHits;
  const notify16 = pricingInvalidations.length;
  const get16 = await rawReq(prc16.port, "/api/pricing?x=1", auth);
  check("pricing GET merged status+vary+persis ref JS hidup",
    [get16.status, get16.headers.vary, get16.json],
    [200, "Origin", refMerged16()]);
  check("pricing GET semua kunci PROVIDER_PRICING persis JS asli",
    Object.keys(pricingJs.PROVIDER_PRICING).map((p) =>
      Object.keys(get16.json[p]).filter((m) =>
        pricingJs.PROVIDER_PRICING[p][m] &&
        JSON.stringify(get16.json[p][m]) !==
          JSON.stringify({ ...pricingJs.PROVIDER_PRICING[p][m],
            ...(p === "gh" && m === "gpt-5.3-codex" ? { input: 9 } : {}) })).length),
    Object.keys(pricingJs.PROVIDER_PRICING).map(() => 0));
  check("pricing anon 401 GET/PATCH/DELETE mendahului validasi",
    [(await rawReq(prc16.port, "/api/pricing")).status,
     (await rawReqBody(prc16.port, "/api/pricing", {}, "PATCH",
       { p: null })).status,
     (await rawReqBody(prc16.port, "/api/pricing", {}, "DELETE", "")).status,
     pricingInvalidations.length],
    [401, 401, 401, notify16]);
  // Null di provider default: Object.entries(null) JS
  // throw 500, Rust fallback Node (tidak dikodifikasi).
  setPricing16("tokenrouter", "null");
  check("pricing GET tokenrouter null fallback bug JS via Node",
    (await rawReq(prc16.port, "/api/pricing", auth)).json.fallback, true);
  setPricing16("tokenrouter", "0");
  check("pricing CLI token GET 200",
    (await rawReq(prc16.port, "/api/pricing",
      { "x-9r-cli-token": CLI_TOKEN })).status, 200);
  // PATCH multi-provider: ganti model utuh, provider baru,
  // respons user saja, notify tepat satu payload persis.
  const patch16 = await rawReqBody(prc16.port, "/api/pricing", auth,
    "PATCH", { "prov-saya": { m: { output: 7 } },
      "prov-baru": { "model-x": { input: 1.5, output: 2 } } });
  check("pricing PATCH respons user persis ref + DB + notify",
    [patch16.status, patch16.headers.vary, patch16.json, refUser16(),
     pricingRow16("prov-saya"), pricingRow16("prov-baru"),
     pricingInvalidations.length,
     pricingInvalidations.at(-1).token === INVALIDATE_TOKEN,
     pricingInvalidations.at(-1).cookie,
     Object.keys(pricingInvalidations.at(-1).payload),
     pricingInvalidations.at(-1).payload.type,
     /^[A-Za-z0-9-]{8,64}$/.test(pricingInvalidations.at(-1).payload.eventId)],
    [200, "Origin", refUser16(), refUser16(),
     '{"2":{"input":4},"m":{"output":7}}',
     '{"model-x":{"input":1.5,"output":2}}',
     notify16 + 1, true, null, ["v", "eventId", "type"],
     "pricing.updated", true]);
  check("pricing PATCH model diganti utuh bukan merge field",
    patch16.json["prov-saya"].m, { output: 7 });
  // PATCH {} tanpa tulis tetap notify + respons user.
  const patchKosong16 = await rawReqBody(prc16.port, "/api/pricing",
    auth, "PATCH", {});
  check("pricing PATCH kosong 200 + notify + DB utuh",
    [patchKosong16.status, patchKosong16.json,
     pricingInvalidations.length, pricingCount16()],
    [200, refUser16(), notify16 + 2, 5]);
  // Bentuk PricingModal: PATCH seluruh merged defaults.
  clearPricing16();
  const mergedDefaults16 = (await rawReq(prc16.port, "/api/pricing", auth)).json;
  check("pricing GET tanpa user = PROVIDER_PRICING persis",
    mergedDefaults16, pricingJs.PROVIDER_PRICING);
  const patchModal16 = await rawReqBody(prc16.port, "/api/pricing",
    auth, "PATCH", mergedDefaults16);
  check("pricing PATCH bentuk PricingModal penuh 200 user=defaults",
    [patchModal16.status, patchModal16.json, pricingCount16(),
     pricingInvalidations.length],
    [200, pricingJs.PROVIDER_PRICING, 2, notify16 + 3]);
  // 400 tiap cabang + urutan entri + body rusak 500.
  for (const [label, body, status, msg] of [
    ["null", "null", 400, "Invalid pricing data format"],
    ["skalar", '"teks"', 400, "Invalid pricing data format"],
    ["provider null", { p: null }, 400, "Invalid pricing for provider: p"],
    ["model skalar", { p: { m: 5 } }, 400, "Invalid pricing for model: p/m"],
    ["field asing", { p: { m: { salah: 1 } } }, 400,
      "Invalid pricing field: salah for p/m"],
    ["nilai string", { p: { m: { input: "1" } } }, 400,
      "Invalid pricing value for input in p/m: must be non-negative number"],
    ["nilai negatif", { p: { m: { input: -1 } } }, 400,
      "Invalid pricing value for input in p/m: must be non-negative number"],
    ["urutan integer provider", '{"b":null,"2":null}', 400,
      "Invalid pricing for provider: 2"],
    ["body rusak", "{rusak", 500, "Failed to update pricing"],
  ]) {
    const r = await rawReqBody(prc16.port, "/api/pricing", auth, "PATCH", body);
    check(`pricing PATCH ${label} ${status}`,
      [r.status, r.json, pricingInvalidations.length],
      [status, { error: msg }, notify16 + 3]);
  }
  // Fallback PATCH: DB utuh, nol notify.
  const fbPatch16 = fallbackHits;
  const dbBeforeFb16 = JSON.stringify(refUser16());
  check("pricing PATCH proto/array/infinity/huge fallback DB utuh",
    [(await rawReqBody(prc16.port, "/api/pricing", auth, "PATCH",
       '{"__proto__":{"m":{"input":1}}}')).json.fallback,
     (await rawReqBody(prc16.port, "/api/pricing", auth, "PATCH",
       [{ m: { input: 1 } }])).json.fallback,
     (await rawReqBody(prc16.port, "/api/pricing", auth, "PATCH",
       '{"p":{"m":{"input":1e999}}}')).json.fallback,
     (await rawReqBody(prc16.port, "/api/pricing", auth, "PATCH",
       '{"p":{"m":{"input":9007199254740993}}}')).json.fallback,
     JSON.stringify(refUser16()) === dbBeforeFb16,
     pricingInvalidations.length, fallbackHits],
    [true, true, true, true, true, notify16 + 3, fbPatch16 + 4]);
  // DELETE cabang JS: model, provider, model-saja reset semua.
  setPricing16("prov-a", '{"m1":{"input":1},"m2":{"input":2}}');
  setPricing16("prov b", '{"m":{"input":3}}');
  const delModel16 = await rawReqBody(prc16.port,
    "/api/pricing?provider=prov-a&model=m1", auth, "DELETE", "body-diabaikan");
  check("pricing DELETE model respons merged ref + sisa DB + notify",
    [delModel16.status, delModel16.json, pricingRow16("prov-a"),
     pricingInvalidations.length],
    [200, refMerged16(), '{"m2":{"input":2}}', notify16 + 4]);
  const delProv16 = await rawReqBody(prc16.port,
    "/api/pricing?provider=prov+b", auth, "DELETE", "");
  check("pricing DELETE provider plus=spasi",
    [delProv16.status, pricingRow16("prov b"), delProv16.json],
    [200, undefined, refMerged16()]);
  const delDup16 = await rawReqBody(prc16.port,
    "/api/pricing?provider=prov-a&provider=gh&model=m2&model=lain",
    auth, "DELETE", "");
  check("pricing DELETE query duplikat nilai pertama + baris kosong hilang",
    [delDup16.status, pricingRow16("prov-a"), !!pricingRow16("gh")],
    [200, undefined, true]);
  const delModelSaja16 = await rawReqBody(prc16.port,
    "/api/pricing?model=m2", auth, "DELETE", "");
  check("pricing DELETE model saja reset SEMUA persis JS",
    [delModelSaja16.status, pricingCount16(), delModelSaja16.json],
    [200, 0, pricingJs.PROVIDER_PRICING]);
  const delKosong16 = await rawReqBody(prc16.port, "/api/pricing",
    auth, "DELETE", "");
  check("pricing DELETE kosong tetap notify + merged defaults",
    [delKosong16.status, delKosong16.json, pricingInvalidations.length],
    [200, pricingJs.PROVIDER_PRICING, notify16 + 8]);
  // CSRF mendahului auth.
  check("pricing CSRF cross-site + origin beda 403 tanpa notify",
    [(await rawReqBody(prc16.port, "/api/pricing",
       { "sec-fetch-site": "cross-site" }, "PATCH", {})).status,
     (await rawReqBody(prc16.port, "/api/pricing",
       { ...auth, origin: "http://evil.example", host: "127.0.0.1" },
       "DELETE", "")).status,
     pricingInvalidations.length],
    [403, 403, notify16 + 8]);
  // Konkurensi PATCH provider beda: dua 200, dua notify.
  const race16 = await Promise.all([
    rawReqBody(prc16.port, "/api/pricing", auth, "PATCH",
      { "race-a": { m: { input: 1 } } }),
    rawReqBody(prc16.port, "/api/pricing", auth, "PATCH",
      { "race-b": { m: { input: 2 } } })]);
  check("pricing PATCH konkuren dua 200 + dua notify + DB lengkap",
    [race16.map((r) => r.status), pricingInvalidations.length,
     !!pricingRow16("race-a"), !!pricingRow16("race-b")],
    [[200, 200], notify16 + 10, true, true]);
  // Notify gagal: mutasi commit, respons tetap 200.
  invalidateFail = true;
  const notifyFail16 = await rawReqBody(prc16.port, "/api/pricing",
    auth, "PATCH", { "race-a": { m: { input: 5 } } });
  invalidateFail = false;
  check("pricing notify gagal respons tetap 200 DB commit",
    [notifyFail16.status, pricingRow16("race-a")],
    [200, '{"m":{"input":5}}']);
  // Fallback method/subpath/varian/header.
  const fb16 = [];
  const expectFb16 = async (p, headers = auth, method = "GET", body) => {
    const r = body === undefined
      ? await rawReq(prc16.port, p, headers, method)
      : await rawReqBody(prc16.port, p, headers, method, body);
    fb16.push(r.json?.fallback === true);
  };
  await expectFb16("/api/pricing", auth, "POST", {});
  await expectFb16("/api/pricing", auth, "PUT", {});
  const hitsHead16 = fallbackHits;
  await rawReq(prc16.port, "/api/pricing", auth, "HEAD");
  fb16.push(fallbackHits === hitsHead16 + 1);
  await expectFb16("/api/pricing/defaults");
  await expectFb16("/API/PRICING");
  await expectFb16("/api/pricing/");
  await expectFb16("/api/pricing", { ...auth, "x-9r-cli-token": [CLI_TOKEN, CLI_TOKEN] });
  await expectFb16("/api/pricing", { ...auth, "x-aneh": "\xe9" });
  check("pricing fallback method/subpath/varian/header",
    fb16, Array(8).fill(true));
  const hitsTrav16 = fallbackHits;
  const trav16 = await rawReq(prc16.port, "/api/pricing/..%5Csettings", auth);
  check("pricing traversal backslash 404 tanpa fallback",
    [trav16.status, fallbackHits], [404, hitsTrav16]);
  // Baris aneh: GET/PATCH/DELETE-provider fallback, DB utuh;
  // DELETE semua tetap Rust (clear + defaults).
  setPricing16("__proto__", '{"m":{"input":1}}');
  const fbWeird16 = fallbackHits;
  const notifyWeird16 = pricingInvalidations.length;
  check("pricing baris proto GET/PATCH/DELETE-provider fallback DB utuh",
    [(await rawReq(prc16.port, "/api/pricing", auth)).json.fallback,
     (await rawReqBody(prc16.port, "/api/pricing", auth, "PATCH",
       { p: { m: { input: 1 } } })).json.fallback,
     (await rawReqBody(prc16.port, "/api/pricing?provider=race-a",
       auth, "DELETE", "")).json.fallback,
     !!pricingRow16("__proto__"), !!pricingRow16("race-a"),
     pricingInvalidations.length, fallbackHits],
    [true, true, true, true, true, notifyWeird16, fbWeird16 + 3]);
  const delAllWeird16 = await rawReqBody(prc16.port, "/api/pricing",
    auth, "DELETE", "");
  check("pricing DELETE semua sesudah baris aneh Rust + defaults",
    [delAllWeird16.status, pricingCount16(), delAllWeird16.json],
    [200, 0, pricingJs.PROVIDER_PRICING]);
  // BLOB value fallback GET.
  db.prepare("INSERT INTO kv VALUES ('pricing', 'blob', ?)").run(new Uint8Array([0, 255]));
  check("pricing BLOB GET fallback",
    (await rawReq(prc16.port, "/api/pricing", auth)).json.fallback, true);
  db.exec("DELETE FROM kv WHERE scope = 'pricing' AND key = 'blob'");
  // Trigger kv: mutasi fallback, GET tetap Rust.
  db.exec("CREATE TRIGGER trg_kv16 AFTER INSERT ON kv BEGIN SELECT 1; END");
  check("pricing trigger mutasi fallback GET Rust",
    [(await rawReqBody(prc16.port, "/api/pricing", auth, "PATCH",
       { p: { m: { input: 1 } } })).json.fallback,
     (await rawReq(prc16.port, "/api/pricing", auth)).status,
     pricingRow16("p")],
    [true, 200, undefined]);
  db.exec("DROP TRIGGER trg_kv16");
  // requireLogin=false lokal murni.
  setSettings({ requireLogin: false });
  check("pricing requireLogin=false lokal anon GET 200",
    (await rawReq(prc16.port, "/api/pricing")).status, 200);
  setSettings({ password: "$2a$hash" });
  // Tabel kv hilang fallback, pulih Rust lagi.
  db.exec("ALTER TABLE kv RENAME TO kvBak16");
  check("pricing tabel kv hilang GET/PATCH fallback",
    [(await rawReq(prc16.port, "/api/pricing", auth)).json.fallback,
     (await rawReqBody(prc16.port, "/api/pricing", auth, "PATCH",
       { p: { m: { input: 1 } } })).json.fallback],
    [true, true]);
  db.exec("ALTER TABLE kvBak16 RENAME TO kv");
  check("pricing sesudah tabel pulih Rust lagi + fallback terhitung",
    [(await rawReq(prc16.port, "/api/pricing", auth)).status,
     fallbackHits > hits16],
    [200, true]);
} finally { prc16.child.kill(); }
// Mode publik: 404 tanpa fallback; tanpa tanda auth normal.
const pub16 = await startSidecar({
  YUR_API_RUST: "1", YUR_API_RUST_WRITE: "1", YUR_PUBLIC_MODE: "1",
  DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
  YUR_INTERNAL_INVALIDATE_TOKEN: INVALIDATE_TOKEN,
});
try {
  const pubHits16 = fallbackHits;
  check("pricing mode publik 404 GET/PATCH/DELETE tanpa fallback",
    [(await rawReq(pub16.port, "/api/pricing",
       { ...auth, "x-yur-public": "1" })).status,
     (await rawReqBody(pub16.port, "/api/pricing",
       { ...auth, "x-yur-public": "1" }, "PATCH", {})).status,
     (await rawReqBody(pub16.port, "/api/pricing",
       { ...auth, "x-yur-public": "1" }, "DELETE", "")).status,
     fallbackHits],
    [404, 404, 404, pubHits16]);
  check("pricing mode publik tanpa tanda tetap Rust",
    (await rawReq(pub16.port, "/api/pricing", auth)).status, 200);
} finally { pub16.child.kill(); }
// Flag tulis mati: GET Rust, mutasi fallback.
const read16 = await startSidecar({
  YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
});
try {
  check("pricing flag tulis mati GET Rust mutasi fallback",
    [(await rawReq(read16.port, "/api/pricing", auth)).status,
     (await rawReqBody(read16.port, "/api/pricing", auth, "PATCH",
       { p: { m: { input: 1 } } })).json.fallback,
     (await rawReqBody(read16.port, "/api/pricing", auth, "DELETE", ""))
       .json.fallback,
     pricingRow16("p")],
    [200, true, true, undefined]);
} finally { read16.child.kill(); }
// Token absen: GET Rust, mutasi fallback (cache Node aman).
const noToken16 = await startSidecar({
  YUR_API_RUST: "1", YUR_API_RUST_WRITE: "1", DATA_DIR: dataDir,
  YUR_VERSION: "1.13.4",
});
try {
  check("pricing token absen GET Rust mutasi fallback DB utuh",
    [(await rawReq(noToken16.port, "/api/pricing", auth)).status,
     (await rawReqBody(noToken16.port, "/api/pricing", auth, "PATCH",
       { p: { m: { input: 1 } } })).json.fallback,
     (await rawReqBody(noToken16.port, "/api/pricing", auth, "DELETE", ""))
       .json.fallback,
     pricingRow16("p")],
    [200, true, true, undefined]);
} finally { noToken16.child.kill(); }
// Flag API mati: semua fallback.
const off16 = await startSidecar({ DATA_DIR: dataDir, YUR_VERSION: "1.13.4" });
try {
  check("pricing flag API mati fallback semua",
    [(await rawReq(off16.port, "/api/pricing", auth)).json.fallback,
     (await rawReqBody(off16.port, "/api/pricing", auth, "PATCH", {}))
       .json.fallback,
     (await rawReqBody(off16.port, "/api/pricing", auth, "DELETE", ""))
       .json.fallback],
    [true, true, true]);
} finally { off16.child.kill(); }



// ===== Batch API #17: PUT providers priority/name =====
// Subset PUT diperluas {isActive?, priority?, name?}:
// priority memicu reorderInTx pool (respons = diminta,
// DB ternormalisasi 1..N), name tanpa cek unik, nol
// audit/notify JS untuk ketiganya. Konstanta diekstrak
// dari source JS hidup; referensi respons ditulis ulang
// dari baris DB sesudah tulis + nilai patch.
check("providers-pn konstanta source JS (patch/reorder/merged)",
  [providersIdRouteSrc.includes("if (name !== undefined) updateData.name = name;"),
   providersIdRouteSrc.includes("if (priority !== undefined) updateData.priority = priority;"),
   connectionsRepoSrc.includes("result = merged;"),
   connectionsRepoSrc.includes("name: name ?? null,"),
   connectionsRepoSrc.includes("priority: priority ?? null,"),
   connectionsRepoSrc.includes("isActive: isActive === false ? 0 : 1,")],
  [true, true, true, true, true, true]);
function refConnPatchResponse17(id, patch) {
  const row = connRowById(id);
  const { data: extra, state, error } = refDecrypt(JSON.parse(row.data), row.id);
  const conn = { ...extra, id: row.id, provider: row.provider,
    authType: row.authType,
    name: "name" in patch ? patch.name : row.name, email: row.email,
    priority: "priority" in patch ? patch.priority : row.priority,
    isActive: "isActive" in patch ? patch.isActive : row.isActive === 1,
    createdAt: row.createdAt, updatedAt: row.updatedAt,
    encryptionState: state };
  if (state === "error") conn.encryptionError = error || "Gagal dekripsi";
  if (extra.providerSpecificData !== undefined)
    conn.providerSpecificData = { ...extra.providerSpecificData };
  return { connection: stripSecretsDeepRef(conn) };
}
const PN_SECRET = "sk-pn-rahasia-17";
for (let i = 1; i <= 4; i++) {
  seedConn12(`pn-${i}`, "pn-pool", "apikey", `PN ${i}`, null, i, 1,
    i === 2 ? {
      testStatus: "unknown",
      providerSpecificData: { connectionProxyEnabled: false, connectionNoProxy: "" },
      _yurEnc: encryptEnvelope({ '["apiKey"]': PN_SECRET }, "pn-2"),
    } : { testStatus: "active" },
    `2026-12-18T0${i}:00:00.000Z`);
}
setSettings({ password: "$2a$hash" });
const pn17 = await startSidecar({
  YUR_API_RUST: "1", YUR_API_RUST_WRITE: "1", DATA_DIR: dataDir,
  YUR_VERSION: "1.13.4", YUR_INTERNAL_INVALIDATE_TOKEN: INVALIDATE_TOKEN,
});
try {
  const hits17 = fallbackHits;
  const notify17 = connectionInvalidations.length;
  const dataPn2 = connRowById("pn-2").data;
  // Priority 0 dashboard: respons 0, DB target 1.
  const putP0 = await rawReqBody(pn17.port, "/api/providers/pn-2",
    auth, "PUT", { priority: 0 });
  check("providers-pn priority 0 respons diminta persis ref JS",
    [putP0.status, putP0.json, putP0.headers.vary],
    [200, refConnPatchResponse17("pn-2", { priority: 0 }), "Origin"]);
  check("providers-pn priority 0 DB pool ternormalisasi 1..N",
    [1, 2, 3, 4].map((i) => connRowById(`pn-${i}`).priority),
    [2, 1, 3, 4]);
  check("providers-pn priority data byte-identik secret aman nol notify",
    [connRowById("pn-2").data === dataPn2,
     connSecretOk(connRowById("pn-2"), PN_SECRET),
     JSON.stringify(putP0.json).includes(PN_SECRET),
     connectionInvalidations.length, fallbackHits],
    [true, true, false, notify17, hits17]);
  // Priority 99: respons 99, DB target terakhir (4).
  const putP99 = await rawReqBody(pn17.port, "/api/providers/pn-2",
    auth, "PUT", { priority: 99 });
  check("providers-pn priority 99 respons 99 DB ternormalisasi",
    [putP99.status, putP99.json,
     [1, 2, 3, 4].map((i) => connRowById(`pn-${i}`).priority)],
    [200, refConnPatchResponse17("pn-2", { priority: 99 }), [1, 4, 2, 3]]);
  // Name + isActive: priority/data lama utuh.
  const putName = await rawReqBody(pn17.port, "/api/providers/pn-3",
    auth, "PUT", { name: "Nama Baru é", isActive: false });
  check("providers-pn name+isActive persis ref JS kolom lain utuh",
    [putName.status, putName.json, connRowById("pn-3").name,
     connRowById("pn-3").isActive, connRowById("pn-3").priority],
    [200, refConnPatchResponse17("pn-3",
       { name: "Nama Baru é", isActive: false }),
     "Nama Baru é", 0, 2]);
  // Name kosong/null/duplikat: persis JS tanpa cek unik.
  const putEmpty = await rawReqBody(pn17.port, "/api/providers/pn-1",
    auth, "PUT", { name: "" });
  const putNullName = await rawReqBody(pn17.port, "/api/providers/pn-1",
    auth, "PUT", { name: null });
  const putDupName = await rawReqBody(pn17.port, "/api/providers/pn-4",
    auth, "PUT", { name: "Nama Baru é" });
  check("providers-pn name kosong/null/duplikat sukses persis JS",
    [[putEmpty.status, putNullName.status, putDupName.status],
     putNullName.json.connection.name, connRowById("pn-1").name,
     connRowById("pn-4").name, connRowById("pn-3").name],
    [[200, 200, 200], null, null, "Nama Baru é", "Nama Baru é"]);
  // Kombinasi penuh atomik: priority negatif terdepan.
  const putCombo = await rawReqBody(pn17.port, "/api/providers/pn-4",
    auth, "PUT", { name: "Combo", priority: -5, isActive: true });
  check("providers-pn kombinasi name+priority+isActive atomik",
    [putCombo.status, putCombo.json,
     [1, 2, 3, 4].map((i) => connRowById(`pn-${i}`).priority),
     connRowById("pn-4").name, connectionInvalidations.length],
    [200, refConnPatchResponse17("pn-4",
       { name: "Combo", priority: -5, isActive: true }),
     [2, 4, 3, 1], "Combo", notify17]);
  // Tie priority: sibling masa depan di depan target,
  // sibling null/epoch di belakang.
  seedConn12("pn-tie-f", "pn-tie", "apikey", "F", null, 0, 1, {},
    "2999-01-01T00:00:00.000Z");
  seedConn12("pn-tie-e", "pn-tie", "apikey", "E", null, 0, 1, {},
    "2026-12-17T03:00:00.000Z");
  seedConn12("pn-tie-n", "pn-tie", "apikey", "N", null, null, 1, {}, "");
  seedConn12("pn-tie-t", "pn-tie", "apikey", "T", null, 9, 1, {});
  const putTie = await rawReqBody(pn17.port, "/api/providers/pn-tie-t",
    auth, "PUT", { priority: 0 });
  check("providers-pn reorder tie masa-depan/null/epoch persis JS",
    [putTie.status,
     ["pn-tie-f", "pn-tie-t", "pn-tie-e", "pn-tie-n"]
       .map((id) => connRowById(id).priority)],
    [200, [1, 2, 3, 4]]);
  // Sibling plaintext secret: reorder sukses, data sibling
  // utuh, secret tidak keluar (data sibling tak di-SELECT).
  seedConn12("pn-plain-t", "pn-plain", "apikey", "T", null, 2, 1,
    { testStatus: "active" });
  seedConn12("pn-plain-s", "pn-plain", "apikey", "S", null, 1, 1,
    { apiKey: "sk-plain-sibling-17" });
  const plainSibData = connRowById("pn-plain-s").data;
  const putPlain = await rawReqBody(pn17.port, "/api/providers/pn-plain-t",
    auth, "PUT", { priority: 0 });
  check("providers-pn sibling plaintext reorder sukses secret aman",
    [putPlain.status, connRowById("pn-plain-t").priority,
     connRowById("pn-plain-s").priority,
     connRowById("pn-plain-s").data === plainSibData,
     JSON.stringify(putPlain.json).includes("sk-plain-sibling-17")],
    [200, 1, 2, true, false]);
  // Provider NULL: priority verbatim tanpa reorder.
  seedConn12("pn-null", null, "apikey", "NullProv", null, 2, 1,
    { testStatus: "active" });
  const putNullProv = await rawReqBody(pn17.port, "/api/providers/pn-null",
    auth, "PUT", { priority: 99, name: "NullProv Baru" });
  check("providers-pn provider null priority verbatim 99",
    [putNullProv.status, putNullProv.json.connection.priority,
     connRowById("pn-null").priority, connRowById("pn-null").name],
    [200, 99, 99, "NullProv Baru"]);
  // OAuth rename: token terenkripsi tetap di-strip.
  seedConn12("pn-oauth", "codex", "oauth", "OAuth PN", "pn@example.com",
    1, 1, {
      displayName: "PN OAuth",
      providerSpecificData: { chatgptAccountId: "ws-pn" },
      _yurEnc: encryptEnvelope({
        '["accessToken"]': "at-pn-rahasia",
        '["refreshToken"]': "rt-pn-rahasia",
      }, "pn-oauth"),
    });
  const putOauthName = await rawReqBody(pn17.port, "/api/providers/pn-oauth",
    auth, "PUT", { name: "OAuth Baru" });
  check("providers-pn oauth rename persis ref tanpa token keluar",
    [putOauthName.status, putOauthName.json,
     JSON.stringify(putOauthName.json).includes("at-pn-rahasia")],
    [200, refConnPatchResponse17("pn-oauth", { name: "OAuth Baru" }), false]);
  // 404 + JSON rusak 500 mendahului 404, nol notify.
  const put404pn = await rawReqBody(pn17.port, "/api/providers/tidak-ada",
    auth, "PUT", { priority: 1, name: "X" });
  const putBad17 = await rawReqBody(pn17.port, "/api/providers/tidak-ada",
    auth, "PUT", "{rusak");
  check("providers-pn 404 + JSON rusak 500 nol notify",
    [[put404pn.status, put404pn.json], [putBad17.status, putBad17.json],
     connectionInvalidations.length],
    [[404, { error: "Connection not found" }],
     [500, { error: "Failed to update connection" }], notify17]);
  // Guard: CSRF sebelum auth, anon 401.
  check("providers-pn CSRF priority cross-site sebelum auth",
    (await rawReqBody(pn17.port, "/api/providers/pn-1",
      { "sec-fetch-site": "cross-site" }, "PUT",
      { priority: 1 })).status, 403);
  check("providers-pn anon name 401",
    (await rawReqBody(pn17.port, "/api/providers/pn-1", {}, "PUT",
      { name: "Anon" })).status, 401);
  // Fallback body di luar subset: DB utuh, nol notify.
  const beforeFb17 = { ...connRowById("pn-1") };
  const fallbackBody17 = [
    ["apiKey+name", { name: "X", apiKey: "sk-baru" }],
    ["PSD", { name: "X", providerSpecificData: {} }],
    ["proxyPoolId", { priority: 1, proxyPoolId: null }],
    ["globalPriority", { globalPriority: 1 }],
    ["defaultModel", { defaultModel: "m" }],
    ["testStatus", { name: "X", testStatus: "active" }],
    ["lastError", { lastError: null }],
    ["body kosong", {}],
    ["priority pecahan", { priority: 1.5 }],
    ["priority string", { priority: "1" }],
    ["priority null", { priority: null }],
    ["priority bool", { priority: true }],
    ["priority >aman", "{\"priority\":9007199254740992}"],
    ["priority overflow", "{\"priority\":1e999}"],
    ["name angka", { name: 123 }],
    ["name kontrol", "{\"name\":\"a\\u0001b\"}"],
    ["name surrogate", "{\"name\":\"\\ud800\"}"],
    ["isActive angka+name", { name: "X", isActive: 0 }],
  ];
  for (const [label, body] of fallbackBody17) {
    const r = await rawReqBody(pn17.port, "/api/providers/pn-1",
      auth, "PUT", body);
    check(`providers-pn fallback ${label}`, r.json?.fallback, true);
  }
  check("providers-pn fallback body DB utuh nol notify",
    [connRowById("pn-1").name, connRowById("pn-1").priority,
     connRowById("pn-1").updatedAt === beforeFb17.updatedAt,
     connectionInvalidations.length],
    [beforeFb17.name, beforeFb17.priority, true, notify17]);
  // Sibling junk: priority fallback, name saja sukses.
  seedConn12("pn-junk-t", "pn-junk", "apikey", "T", null, 1, 1, {});
  seedConn12("pn-junk-s", "pn-junk", "apikey", "S", null, "1x", 1, {});
  check("providers-pn sibling junk priority fallback utuh",
    [(await rawReqBody(pn17.port, "/api/providers/pn-junk-t",
      auth, "PUT", { priority: 0 })).json?.fallback,
     connRowById("pn-junk-t").priority],
    [true, 1]);
  check("providers-pn sibling junk name saja sukses tanpa reorder",
    [(await rawReqBody(pn17.port, "/api/providers/pn-junk-t",
      auth, "PUT", { name: "Tetap Bisa" })).status,
     connRowById("pn-junk-t").name, connRowById("pn-junk-s").priority],
    [200, "Tetap Bisa", "1x"]);
  // isActive lama 2: name saja fallback (JS normalisasi),
  // ikut isActive sukses tertimpa.
  seedConn12("pn-act2", "pn-act", "apikey", "A2", null, 1, 2, {});
  check("providers-pn isActive lama 2 name saja fallback utuh",
    [(await rawReqBody(pn17.port, "/api/providers/pn-act2",
      auth, "PUT", { name: "Baru" })).json?.fallback,
     connRowById("pn-act2").name, connRowById("pn-act2").isActive],
    [true, "A2", 2]);
  check("providers-pn isActive lama 2 ikut isActive sukses",
    [(await rawReqBody(pn17.port, "/api/providers/pn-act2",
      auth, "PUT", { name: "Baru", isActive: true })).status,
     connRowById("pn-act2").name, connRowById("pn-act2").isActive],
    [200, "Baru", 1]);
  // Target plaintext non-kanonis: name/priority fallback.
  seedConn12("pn-nc", "pn-nc-pool", "apikey", "NC", null, 1, 1,
    { apiKey: "sk-plain-target-17" });
  check("providers-pn target plaintext name+priority fallback utuh",
    [(await rawReqBody(pn17.port, "/api/providers/pn-nc",
      auth, "PUT", { name: "Baru" })).json?.fallback,
     (await rawReqBody(pn17.port, "/api/providers/pn-nc",
      auth, "PUT", { priority: 0 })).json?.fallback,
     connRowById("pn-nc").name],
    [true, true, "NC"]);
  // Trigger: fallback priority+name.
  db.exec("CREATE TRIGGER pn_trg AFTER UPDATE ON providerConnections BEGIN SELECT 1; END");
  check("providers-pn trigger fallback priority+name utuh",
    [(await rawReqBody(pn17.port, "/api/providers/pn-1",
      auth, "PUT", { priority: 1, name: "Trig" })).json?.fallback,
     connRowById("pn-1").name],
    [true, beforeFb17.name]);
  db.exec("DROP TRIGGER pn_trg");
  // Konkurensi swap dashboard: dua 200, pool permutasi.
  for (let i = 1; i <= 3; i++) {
    seedConn12(`pn-r${i}`, "pn-race", "apikey", `R${i}`, null, i, 1, {},
      `2026-12-18T0${i}:00:00.000Z`);
  }
  const notifyRace17 = connectionInvalidations.length;
  const raceSwap17 = await Promise.all([
    rawReqBody(pn17.port, "/api/providers/pn-r1", auth, "PUT",
      { priority: 1 }),
    rawReqBody(pn17.port, "/api/providers/pn-r2", auth, "PUT",
      { priority: 0 }),
  ]);
  check("providers-pn balapan swap priority dua 200 pool 1..N nol notify",
    [raceSwap17.map((r) => r.status),
     [1, 2, 3].map((i) => connRowById(`pn-r${i}`).priority)
       .sort((a, b) => a - b),
     connectionInvalidations.length],
    [[200, 200], [1, 2, 3], notifyRace17]);
  // Konkurensi priority + DELETE sibling: tanpa 500,
  // pool akhir 1..N, audit deleted tepat satu.
  for (let i = 1; i <= 3; i++) {
    seedConn12(`pn-d${i}`, "pn-race-del", "apikey", `D${i}`, null, i, 1, {},
      `2026-12-18T0${i}:00:00.000Z`);
  }
  const raceDel17 = await Promise.all([
    rawReqBody(pn17.port, "/api/providers/pn-d1", auth, "PUT",
      { priority: 99 }),
    rawReqBody(pn17.port, "/api/providers/pn-d2", auth, "DELETE", ""),
  ]);
  check("providers-pn balapan priority+DELETE pool 1..N audit satu",
    [raceDel17.map((r) => r.status),
     [connRowById("pn-d1").priority, connRowById("pn-d3").priority]
       .sort((a, b) => a - b),
     connectionInvalidations.length],
    [[200, 200], [1, 2], notifyRace17 + 1]);
} finally { pn17.child.kill(); }
// Mode publik: 404 tanpa fallback; CSRF duluan; tanpa
// tanda tetap Rust.
const pub17 = await startSidecar({
  YUR_API_RUST: "1", YUR_API_RUST_WRITE: "1", YUR_PUBLIC_MODE: "1",
  DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
  YUR_INTERNAL_INVALIDATE_TOKEN: INVALIDATE_TOKEN,
});
try {
  const pubHits17 = fallbackHits;
  check("providers-pn mode publik 404 CSRF duluan tanpa fallback",
    [(await rawReqBody(pub17.port, "/api/providers/pn-1",
       { ...auth, "x-yur-public": "1" }, "PUT",
       { priority: 1 })).status,
     (await rawReqBody(pub17.port, "/api/providers/pn-1",
       { "sec-fetch-site": "cross-site", "x-yur-public": "1" }, "PUT",
       { priority: 1 })).status,
     fallbackHits],
    [404, 403, pubHits17]);
  check("providers-pn mode publik tanpa tanda tetap Rust",
    (await rawReqBody(pub17.port, "/api/providers/pn-1", auth, "PUT",
      { name: "Publik OK" })).status, 200);
} finally { pub17.child.kill(); }
// Flag tulis mati + token absen: fallback, DB utuh.
const read17 = await startSidecar({
  YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
});
try {
  check("providers-pn flag tulis mati priority+name fallback utuh",
    [(await rawReqBody(read17.port, "/api/providers/pn-1", auth, "PUT",
       { priority: 1 })).json.fallback,
     (await rawReqBody(read17.port, "/api/providers/pn-1", auth, "PUT",
       { name: "Mati" })).json.fallback,
     connRowById("pn-1").name],
    [true, true, "Publik OK"]);
} finally { read17.child.kill(); }
const noToken17 = await startSidecar({
  YUR_API_RUST: "1", YUR_API_RUST_WRITE: "1", DATA_DIR: dataDir,
  YUR_VERSION: "1.13.4",
});
try {
  check("providers-pn token absen priority+name fallback utuh",
    [(await rawReqBody(noToken17.port, "/api/providers/pn-1", auth, "PUT",
       { priority: 1 })).json.fallback,
     (await rawReqBody(noToken17.port, "/api/providers/pn-1", auth, "PUT",
       { name: "Tanpa Token" })).json.fallback,
     connRowById("pn-1").name],
    [true, true, "Publik OK"]);
} finally { noToken17.child.kill(); }

// ===== Batch API #18: PUT keys access/grup/templat/aturan =====
// Subset PUT /api/keys/:id diperluas {isActive?, access?,
// keyGroup?, keyTemplate?, routingRules?} tanpa
// budget-per-key (kuota/reset/rpm/tpm tetap fallback
// Node). Konstanta validasi diekstrak dari source JS
// hidup (route [id], keyAccess.js + konstanta,
// keyInvalidate.js) — berubah tanpa port ulang Rust =
// golden merah. Referensi respons rowToKey batch #11.
const keyAccessSrc18 = fs.readFileSync(
  path.join(repoRoot, "src/shared/utils/keyAccess.js"), "utf8");
const keyAccessConst18 = fs.readFileSync(
  path.join(repoRoot, "src/shared/constants/keyAccess.js"), "utf8");
const keyInvalidateSrc18 = fs.readFileSync(
  path.join(repoRoot, "src/lib/yur/keyInvalidate.js"), "utf8");
check("keys-access konstanta source JS (validasi/batas/fields)",
  [keysIdRouteSrc.includes("validateKeyAccessInput(access)"),
   keysIdRouteSrc.includes('"keyGroup harus berupa string atau null"'),
   keysIdRouteSrc.includes('"keyTemplate harus berupa string atau null"'),
   keysIdRouteSrc.includes('templat "${name}" tidak ada'),
   keysIdRouteSrc.includes("validateRoutingRules(routingRules)"),
   keyAccessSrc18.includes('"access must be an object { restricted, allow }"'),
   keyAccessSrc18.includes('"access.restricted must be a boolean"'),
   keyAccessSrc18.includes('"access.allow must be an array of strings"'),
   keyAccessConst18.includes("KEY_ACCESS_MAX_ENTRIES = 200"),
   keyAccessConst18.includes("KEY_ACCESS_MAX_ENTRY_LENGTH = 256"),
   keyInvalidateSrc18.includes(
     '"isActive", "access", "keyGroup", "keyTemplate", "routingRules"')],
  Array(11).fill(true));
seedTpl("tpl-18", "tpl18", '{"maxPower":5}');
seedCanonicalKey("k18-main");
setSettings({ password: "$2a$hash" });
const k18 = await startSidecar({
  YUR_API_RUST: "1", YUR_API_RUST_WRITE: "1", DATA_DIR: dataDir,
  YUR_VERSION: "1.13.4", YUR_INTERNAL_INVALIDATE_TOKEN: INVALIDATE_TOKEN,
});
try {
  const hits18 = fallbackHits;
  const notify18 = keyInvalidations.length;
  // Access restricted: trim/dedupe case-insensitive,
  // ejaan pertama menang; kolom lain (kuota) utuh.
  const before18 = { ...keyRowById("k18-main") };
  const access18 = await rawReqBody(k18.port, "/api/keys/k18-main",
    auth, "PUT", { access: { restricted: true,
      allow: [" GPT-5 ", "gpt-5", "", "Claude"] } });
  check("keys-access PUT restricted status+isi ref rowToKey",
    [access18.status, access18.json],
    [200, { key: refKeyById("k18-main") }]);
  const afterAccess18 = { ...keyRowById("k18-main") };
  check("keys-access kolom allow ternormalisasi + lain utuh",
    [afterAccess18.accessRestricted, afterAccess18.accessAllow,
     { ...afterAccess18, accessRestricted: before18.accessRestricted,
       accessAllow: before18.accessAllow }],
    [1, '["GPT-5","Claude"]', before18]);
  check("keys-access invalidasi fields access + token + tanpa secret",
    [keyInvalidations.length, keyInvalidations.at(-1)?.token,
     keyInvalidations.at(-1)?.cookie,
     Object.keys(keyInvalidations.at(-1)?.payload || {}),
     keyInvalidations.at(-1)?.payload?.type,
     keyInvalidations.at(-1)?.payload?.id,
     keyInvalidations.at(-1)?.payload?.fields,
     JSON.stringify(keyInvalidations.at(-1)?.payload || {})
       .includes(KD_HASH)],
    [notify18 + 1, INVALIDATE_TOKEN, null,
     ["v", "eventId", "type", "id", "fields"], "api_key.updated",
     "k18-main", ["access"], false]);
  // Unrestricted: allow yang dikirim dibuang persis JS.
  const unrestrict18 = await rawReqBody(k18.port, "/api/keys/k18-main",
    auth, "PUT", { access: { restricted: false, allow: ["gpt-5"] } });
  check("keys-access unrestricted allow dibuang DB+respons",
    [unrestrict18.status, unrestrict18.json.key.access,
     keyRowById("k18-main").accessRestricted,
     keyRowById("k18-main").accessAllow],
    [200, { restricted: false, allow: [] }, 0, "[]"]);
  // Grup trim lalu null.
  const group18 = await rawReqBody(k18.port, "/api/keys/k18-main",
    auth, "PUT", { keyGroup: "  grup-b  " });
  check("keys-access keyGroup trim DB+respons+fields",
    [group18.status, group18.json.key.keyGroup,
     keyRowById("k18-main").keyGroup,
     keyInvalidations.at(-1)?.payload?.fields],
    [200, "grup-b", "grup-b", ["keyGroup"]]);
  const groupNull18 = await rawReqBody(k18.port, "/api/keys/k18-main",
    auth, "PUT", { keyGroup: null });
  check("keys-access keyGroup null DB+respons",
    [groupNull18.status, groupNull18.json.key.keyGroup,
     keyRowById("k18-main").keyGroup],
    [200, null, null]);
  // Templat ada lalu "" lepas.
  const tplPut18 = await rawReqBody(k18.port, "/api/keys/k18-main",
    auth, "PUT", { keyTemplate: "tpl18" });
  check("keys-access keyTemplate ada DB+respons+fields",
    [tplPut18.status, tplPut18.json.key.keyTemplate,
     keyRowById("k18-main").keyTemplate,
     keyInvalidations.at(-1)?.payload?.fields],
    [200, "tpl18", "tpl18", ["keyTemplate"]]);
  const tplOff18 = await rawReqBody(k18.port, "/api/keys/k18-main",
    auth, "PUT", { keyTemplate: "" });
  check("keys-access keyTemplate kosong lepas jadi null",
    [tplOff18.status, tplOff18.json.key.keyTemplate,
     keyRowById("k18-main").keyTemplate],
    [200, null, null]);
  // Aturan penuh: trim/dedup/floor, field budget dibuang,
  // urutan field tersimpan persis validateRoutingRules.
  const rules18 = await rawReqBody(k18.port, "/api/keys/k18-main",
    auth, "PUT", { routingRules: { chaosMode: "slow",
      allowCombos: [" b ", "a", "b"], maxPower: 7.9,
      quotaTokenDaily: 5, budgetUsd: 9 } });
  check("keys-access routingRules normalisasi DB+respons+fields",
    [rules18.status, rules18.json, keyRowById("k18-main").routingRules,
     keyRowById("k18-main").quotaTokenDaily,
     keyInvalidations.at(-1)?.payload?.fields],
    [200, { key: refKeyById("k18-main") },
     '{"allowCombos":["b","a"],"maxPower":7,"chaosMode":"slow"}',
     1000, ["routingRules"]]);
  const rulesNull18 = await rawReqBody(k18.port, "/api/keys/k18-main",
    auth, "PUT", { routingRules: null });
  check("keys-access routingRules null hapus aturan",
    [rulesNull18.status, rulesNull18.json.key.routingRules,
     keyRowById("k18-main").routingRules],
    [200, null, null]);
  const rulesEmpty18 = await rawReqBody(k18.port, "/api/keys/k18-main",
    auth, "PUT", { routingRules: { quotaTokenDaily: 5 } });
  check("keys-access routingRules hasil kosong jadi null",
    [rulesEmpty18.status, rulesEmpty18.json.key.routingRules,
     keyRowById("k18-main").routingRules],
    [200, null, null]);
  const rulesList18 = await rawReqBody(k18.port, "/api/keys/k18-main",
    auth, "PUT", { routingRules: { allowCombos: [] } });
  check("keys-access routingRules allowCombos kosong dipertahankan",
    [rulesList18.status, rulesList18.json.key.routingRules,
     keyRowById("k18-main").routingRules],
    [200, { allowCombos: [] }, '{"allowCombos":[]}']);
  // Kombinasi urutan body acak: fields audit urutan rute.
  const combo18 = await rawReqBody(k18.port, "/api/keys/k18-main",
    auth, "PUT", { routingRules: { maxPower: 3 }, keyTemplate: "tpl18",
      keyGroup: "grup-c", access: { restricted: true, allow: ["m1"] },
      isActive: false });
  check("keys-access kombinasi semua field + fields urutan rute",
    [combo18.status, combo18.json, keyInvalidations.at(-1)?.payload?.fields,
     keyRowById("k18-main").quotaTokenDaily,
     keyRowById("k18-main").quotaIdrDaily],
    [200, { key: refKeyById("k18-main") },
     ["isActive", "access", "keyGroup", "keyTemplate", "routingRules"],
     1000, 50000]);
  // Junk di kolom yang ditimpa patch: sukses persis JS.
  seedCanonicalKey("k18-junk");
  db.exec(`UPDATE apiKeys SET accessAllow = 'rusak',
    routingRules = 'rusak', keyGroup = '', isActive = 2
    WHERE id = 'k18-junk'`);
  const junk18 = await rawReqBody(k18.port, "/api/keys/k18-junk",
    auth, "PUT", { isActive: true,
      access: { restricted: false }, keyGroup: "baru",
      routingRules: null });
  check("keys-access junk kolom patch ditimpa sukses",
    [junk18.status, junk18.json.key.isActive, junk18.json.key.access,
     junk18.json.key.keyGroup, junk18.json.key.routingRules],
    [200, true, { restricted: false, allow: [] }, "baru", null]);
  // Error deterministik + urutan JS; nol notify/fallback.
  const notifyErr18 = keyInvalidations.length;
  const hitsErr18 = fallbackHits;
  const rowErr18 = { ...keyRowById("k18-main") };
  check("keys-access 404 id mendahului validasi field",
    await rawReqBody(k18.port, "/api/keys/tidak-ada-18", auth, "PUT",
      { access: { restricted: "x" }, keyGroup: 7 })
      .then((r) => [r.status, r.json]),
    [404, { error: "Key not found" }]);
  for (const [label, body, status, msg] of [
    ["access bukan objek", { access: null }, 400,
      "access must be an object { restricted, allow }"],
    ["access kunci ekstra urutan JS",
      { access: { restricted: true, zeta: 1, 2: 1, alpha: 1 } }, 400,
      "access: unexpected field(s) 2, zeta, alpha"],
    ["access restricted bukan boolean", { access: {} }, 400,
      "access.restricted must be a boolean"],
    ["access allow bukan array",
      { access: { restricted: true, allow: "m1" } }, 400,
      "access.allow must be an array of strings"],
    ["access allow entri bukan string",
      { access: { restricted: true, allow: [7] } }, 400,
      "access.allow must be an array of strings"],
    ["access allow >200",
      { access: { restricted: true, allow: Array(201).fill("a") } }, 400,
      "access.allow has more than 200 entries"],
    ["access allow entri >256",
      { access: { restricted: true, allow: ["a".repeat(257)] } }, 400,
      "access.allow entries must be at most 256 characters"],
    ["keyGroup kosong", { keyGroup: "  " }, 400,
      "keyGroup harus berupa string atau null"],
    ["keyGroup angka", { keyGroup: 7 }, 400,
      "keyGroup harus berupa string atau null"],
    ["keyTemplate angka", { keyTemplate: 7 }, 400,
      "keyTemplate harus berupa string atau null"],
    ["keyTemplate tidak ada", { keyTemplate: "tidak-ada-tpl" }, 404,
      'templat "tidak-ada-tpl" tidak ada'],
    ["keyTemplate whitespace tanpa trim", { keyTemplate: " " }, 404,
      'templat " " tidak ada'],
    ["templat 404 mendahului aturan invalid",
      { keyTemplate: "tidak-ada-tpl", routingRules: { maxPower: 99 } },
      404, 'templat "tidak-ada-tpl" tidak ada'],
    ["access 400 mendahului templat 404",
      { access: { restricted: "x" }, keyTemplate: "tidak-ada-tpl" },
      400, "access.restricted must be a boolean"],
    ["routingRules bukan objek", { routingRules: "x" }, 400,
      "aturan routing harus berupa objek"],
    ["routingRules maxPower 10.9", { routingRules: { maxPower: 10.9 } },
      400, "maxPower harus 1-10"],
  ]) {
    const r = await rawReqBody(k18.port, "/api/keys/k18-main",
      auth, "PUT", body);
    check(`keys-access error ${label}`, [r.status, r.json],
      [status, { error: msg }]);
  }
  check("keys-access error nol notify/fallback + DB utuh",
    [keyInvalidations.length, fallbackHits,
     { ...keyRowById("k18-main") }],
    [notifyErr18, hitsErr18, rowErr18]);
  // Guard: CSRF sebelum auth, anon 401, CLI token lolos.
  check("keys-access CSRF cross-site sebelum auth",
    (await rawReqBody(k18.port, "/api/keys/k18-main",
      { "sec-fetch-site": "cross-site" }, "PUT",
      { keyGroup: "x" })).status, 403);
  check("keys-access anon 401",
    (await rawReqBody(k18.port, "/api/keys/k18-main", {}, "PUT",
      { keyGroup: "x" })).status, 401);
  check("keys-access CLI token PUT 200",
    (await rawReqBody(k18.port, "/api/keys/k18-main",
      { "x-9r-cli-token": CLI_TOKEN }, "PUT",
      { keyGroup: "grup-c" })).status, 200);
  // Fallback: budget-per-key/asing/koersi/overflow/
  // non-ASCII; DB utuh, nol notify.
  const notifyFb18 = keyInvalidations.length;
  const rowFb18 = { ...keyRowById("k18-main") };
  for (const [label, body] of [
    ["kuota bersama access",
      { access: { restricted: false }, quotaTokenDaily: 100 }],
    ["resetQuotaUsage", { keyGroup: "x", resetQuotaUsage: true }],
    ["rpmLimit", { keyGroup: "x", rpmLimit: 60 }],
    ["name", { keyGroup: "x", name: "baru" }],
    ["body kosong", {}],
    ["isActive angka", { isActive: 0, keyGroup: "x" }],
    ["body null", "null"],
    ["overflow maxPower", '{"routingRules":{"maxPower":1e999}}'],
    ["access non-ASCII",
      { access: { restricted: true, allow: ["modél"] } }],
    ["maxPower string", { routingRules: { maxPower: "5" } }],
    ["surrogate", '{"keyGroup":"\\ud800"}'],
  ]) {
    const r = await rawReqBody(k18.port, "/api/keys/k18-main",
      auth, "PUT", body);
    check(`keys-access fallback ${label}`, r.json?.fallback, true);
  }
  check("keys-access fallback DB utuh nol notify",
    [{ ...keyRowById("k18-main") }, keyInvalidations.length],
    [rowFb18, notifyFb18]);
  // Non-kanonis di luar patch: fallback, DB utuh.
  for (const [label, patch, body] of [
    ["isActive 2 tanpa isActive", { isActive: 2 }, { keyGroup: "x" }],
    ["accessAllow junk tanpa access", { accessAllow: "rusak" },
      { keyGroup: "x" }],
    ["routingRules rusak tanpa aturan", { routingRules: "rusak" },
      { access: { restricted: false } }],
    ["kuota teks", { quotaTokenDaily: "1000x" }, { keyGroup: "x" }],
    ["keyPrefix kosong", { keyPrefix: null }, { keyGroup: "x" }],
  ]) {
    seedCanonicalKey("k18-nc");
    const cols = Object.keys(patch);
    db.prepare(`UPDATE apiKeys SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE id = 'k18-nc'`)
      .run(...cols.map((c) => patch[c]));
    const r = await rawReqBody(k18.port, "/api/keys/k18-nc",
      auth, "PUT", body);
    check(`keys-access fallback non-kanonis ${label}`,
      [r.json?.fallback, keyRowById("k18-nc").keyGroup],
      [true, patch.keyGroup ?? "grup-a"]);
    db.prepare("DELETE FROM apiKeys WHERE id = 'k18-nc'").run();
  }
  // Tabel templat hilang: cek templat fallback Node,
  // patch tanpa templat tetap Rust.
  db.exec("DROP TABLE keyTemplates");
  check("keys-access tabel templat hilang fallback + grup tetap Rust",
    [(await rawReqBody(k18.port, "/api/keys/k18-main", auth, "PUT",
       { keyTemplate: "tpl18" })).json?.fallback,
     (await rawReqBody(k18.port, "/api/keys/k18-main", auth, "PUT",
       { keyGroup: "grup-c" })).status],
    [true, 200]);
  db.exec(`CREATE TABLE keyTemplates (id TEXT PRIMARY KEY,
    name TEXT UNIQUE NOT NULL, rules TEXT,
    createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL);
    CREATE INDEX idx_kt_name ON keyTemplates(name)`);
  seedTpl("tpl-18", "tpl18", '{"maxPower":5}');
  // Trigger apiKeys (termasuk kapital): fallback.
  db.exec("CREATE TRIGGER k18_trg AFTER UPDATE ON APIKEYS BEGIN SELECT 1; END");
  check("keys-access trigger kapital fallback + utuh",
    [(await rawReqBody(k18.port, "/api/keys/k18-main", auth, "PUT",
       { keyGroup: "trigger" })).json?.fallback,
     keyRowById("k18-main").keyGroup],
    [true, "grup-c"]);
  db.exec("DROP TRIGGER k18_trg");
  // Notify gagal: commit tetap, respons 200.
  const notifyFail18 = keyInvalidations.length;
  invalidateFail = true;
  const fail18 = await rawReqBody(k18.port, "/api/keys/k18-main",
    auth, "PUT", { keyGroup: "grup-notify-gagal" });
  invalidateFail = false;
  check("keys-access notify gagal tetap 200 + DB berubah",
    [fail18.status, keyRowById("k18-main").keyGroup,
     keyInvalidations.length],
    [200, "grup-notify-gagal", notifyFail18 + 1]);
  // Konkurensi field berbeda: dua 200, kedua patch bertahan.
  const race18 = await Promise.all([
    rawReqBody(k18.port, "/api/keys/k18-main", auth, "PUT",
      { access: { restricted: true, allow: ["race"] } }),
    rawReqBody(k18.port, "/api/keys/k18-main", auth, "PUT",
      { keyGroup: "grup-race" }),
  ]);
  check("keys-access balapan field berbeda dua 200 dua patch bertahan",
    [race18.map((r) => r.status), keyRowById("k18-main").accessAllow,
     keyRowById("k18-main").keyGroup],
    [[200, 200], '["race"]', "grup-race"]);
  seedCanonicalKey("k18-race");
  const raceDel18 = await Promise.all([
    rawReqBody(k18.port, "/api/keys/k18-race", auth, "PUT",
      { keyGroup: "x" }),
    rawReqBody(k18.port, "/api/keys/k18-race", auth, "DELETE", ""),
  ]);
  check("keys-access balapan PUT+DELETE tanpa 500 baris hilang",
    [raceDel18.every((r) => [200, 404].includes(r.status)),
     !!keyRowById("k18-race")],
    [true, false]);
  // Fallback persis kasus yang dirancang: 11 body +
  // 5 non-kanonis + 1 tabel templat hilang + 1 trigger.
  check("keys-access fallback hanya kasus yang dirancang",
    fallbackHits, hits18 + 18);
} finally { k18.child.kill(); }
// Mode publik: 404 tanpa fallback; CSRF duluan.
const pub18 = await startSidecar({
  YUR_API_RUST: "1", YUR_API_RUST_WRITE: "1", YUR_PUBLIC_MODE: "1",
  DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
  YUR_INTERNAL_INVALIDATE_TOKEN: INVALIDATE_TOKEN,
});
try {
  const pubHits18 = fallbackHits;
  check("keys-access mode publik 404 CSRF duluan tanpa fallback",
    [(await rawReqBody(pub18.port, "/api/keys/k18-main",
       { ...auth, "x-yur-public": "1" }, "PUT",
       { keyGroup: "x" })).status,
     (await rawReqBody(pub18.port, "/api/keys/k18-main",
       { "sec-fetch-site": "cross-site", "x-yur-public": "1" }, "PUT",
       { keyGroup: "x" })).status,
     fallbackHits],
    [404, 403, pubHits18]);
} finally { pub18.child.kill(); }
// Flag tulis mati + token absen: fallback, DB utuh.
const read18 = await startSidecar({
  YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
});
try {
  check("keys-access flag tulis mati fallback utuh",
    [(await rawReqBody(read18.port, "/api/keys/k18-main", auth, "PUT",
       { keyGroup: "mati" })).json.fallback,
     (await rawReqBody(read18.port, "/api/keys/k18-main", auth, "PUT",
       { access: { restricted: false } })).json.fallback,
     keyRowById("k18-main").keyGroup],
    [true, true, "grup-race"]);
} finally { read18.child.kill(); }
const noToken18 = await startSidecar({
  YUR_API_RUST: "1", YUR_API_RUST_WRITE: "1", DATA_DIR: dataDir,
  YUR_VERSION: "1.13.4",
});
try {
  check("keys-access token absen fallback utuh",
    [(await rawReqBody(noToken18.port, "/api/keys/k18-main", auth, "PUT",
       { routingRules: null })).json.fallback,
     keyRowById("k18-main").routingRules],
    [true, '{"maxPower":3}']);
} finally { noToken18.child.kill(); }


// ===== Batch API #19: usage chart read-only aman =====
// GET /api/usage/chart (getChartData murni DB). Konstanta
// diekstrak source JS hidup; referensi mereplikasi
// getChartData dengan Date/Intl/node:sqlite hidup di zona
// yang sama dengan TZ sidecar.
const chartRouteSrc = fs.readFileSync(
  path.join(repoRoot, "src/app/api/usage/chart/route.js"), "utf8");
const chartRepoSrc = fs.readFileSync(
  path.join(repoRoot, "src/lib/db/repos/usageRepo.js"), "utf8");
check("chart konstanta source JS (route/repo)",
  [chartRouteSrc.includes(
     'const VALID_PERIODS = new Set(["today", "24h", "7d", "30d", "60d", "all"]);'),
   chartRouteSrc.includes('const period = searchParams.get("period") || "7d";'),
   chartRouteSrc.includes('{ error: "Invalid period" }'),
   chartRouteSrc.includes("const data = await getChartData(period);"),
   chartRepoSrc.includes('export async function getChartData(period = "7d")'),
   chartRepoSrc.includes(
     'new Date(ts).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false })'),
   chartRepoSrc.includes(
     'd.toLocaleDateString("en-US", { month: "short", day: "numeric" })'),
   chartRepoSrc.includes(
     "SELECT timestamp, promptTokens, completionTokens, cost FROM usageHistory WHERE timestamp >= ?"),
   chartRepoSrc.includes(
     "SELECT dateKey, data FROM usageDaily WHERE dateKey >= ? ORDER BY dateKey ASC"),
   chartRepoSrc.includes(
     "SELECT dateKey, data FROM usageDaily ORDER BY dateKey ASC"),
   chartRepoSrc.includes(
     "Math.max(1, Math.round((today - earliest) / 86400000) + 1)"),
   chartRepoSrc.includes(
     'const bucketCount = period === "7d" ? 7 : period === "30d" ? 30 : 60;')],
  [true, true, true, true, true, true, true, true, true, true, true, true]);
db.exec(`
CREATE TABLE usageHistory (id INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp TEXT, provider TEXT, model TEXT, connectionId TEXT,
  apiKey TEXT, endpoint TEXT, promptTokens INTEGER DEFAULT 0,
  completionTokens INTEGER DEFAULT 0, cost REAL DEFAULT 0,
  status TEXT, tokens TEXT, meta TEXT);
CREATE TABLE usageDaily (dateKey TEXT PRIMARY KEY, data TEXT NOT NULL);`);
function zonedParts(epochMs, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
    timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(epochMs)).map((x) => [x.type, Number(x.value)]));
  return p;
}
function zonedMidnightMs(y, m, d, tz) {
  let guess = Date.UTC(y, m - 1, d);
  for (let i = 0; i < 3; i++) {
    const p = zonedParts(guess, tz);
    const offset = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second)
      - Math.floor(guess / 1000) * 1000;
    guess = Date.UTC(y, m - 1, d) - offset;
  }
  return guess;
}
const civilAdd = (y, m, d, delta) => {
  const t = new Date(Date.UTC(y, m - 1, d + delta));
  return [t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()];
};
const dateKeyFmt = ([y, m, d]) =>
  `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
function refChart(period, tz, now = Date.now()) {
  const parseJson = (str, fb) => {
    if (str == null) return fb;
    if (typeof str !== "string") return str;
    try { return JSON.parse(str); } catch { return fb; }
  };
  if (period === "today" || period === "24h") {
    const bucketCount = 24, bucketMs = 3600000;
    let startTime, endTime = null;
    if (period === "today") {
      const p = zonedParts(now, tz);
      startTime = zonedMidnightMs(p.year, p.month, p.day, tz);
      endTime = startTime + bucketCount * bucketMs;
    } else {
      startTime = now - bucketCount * bucketMs;
    }
    const labelFn = (ts) => new Date(ts).toLocaleTimeString("en-US",
      { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false });
    const buckets = Array.from({ length: bucketCount }, (_, i) =>
      ({ label: labelFn(startTime + i * bucketMs), tokens: 0, cost: 0, requests: 0 }));
    const rows = db.prepare(
      `SELECT timestamp, promptTokens, completionTokens, cost
       FROM usageHistory WHERE timestamp >= ?`)
      .all(new Date(startTime).toISOString());
    for (const r of rows) {
      const t = new Date(r.timestamp).getTime();
      if (period === "today") {
        if (t < startTime || t >= endTime) continue;
        const idx = Math.floor((t - startTime) / bucketMs);
        if (idx >= 0 && idx < bucketCount) {
          buckets[idx].tokens += (r.promptTokens || 0) + (r.completionTokens || 0);
          buckets[idx].cost += r.cost || 0;
          buckets[idx].requests += 1;
        }
      } else {
        if (t < startTime || t > now) continue;
        const idx = Math.min(Math.floor((t - startTime) / bucketMs), bucketCount - 1);
        buckets[idx].tokens += (r.promptTokens || 0) + (r.completionTokens || 0);
        buckets[idx].cost += r.cost || 0;
        buckets[idx].requests += 1;
      }
    }
    return buckets;
  }
  const labelFn = ([y, m, d]) => new Date(Date.UTC(y, m - 1, d, 12))
    .toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
  const p = zonedParts(now, tz);
  const todayCivil = [p.year, p.month, p.day];
  if (period === "all") {
    const dayRows = db.prepare(
      "SELECT dateKey, data FROM usageDaily ORDER BY dateKey ASC").all();
    if (!dayRows.length) return [];
    const dayMap = {};
    for (const r of dayRows) dayMap[r.dateKey] = parseJson(r.data, {});
    const [ey, em, ed] = dayRows[0].dateKey.split("-").map(Number);
    const earliest = zonedMidnightMs(ey, em, ed, tz);
    const today = zonedMidnightMs(...todayCivil, tz);
    const diffDays = Math.max(1, Math.round((today - earliest) / 86400000) + 1);
    return Array.from({ length: diffDays }, (_, i) => {
      const civil = civilAdd(ey, em, ed, i);
      const dayData = dayMap[dateKeyFmt(civil)];
      return {
        label: labelFn(civil),
        tokens: dayData ? (dayData.promptTokens || 0) + (dayData.completionTokens || 0) : 0,
        cost: dayData ? (dayData.cost || 0) : 0,
        requests: dayData ? (dayData.requests || 0) : 0,
      };
    });
  }
  const bucketCount = period === "7d" ? 7 : period === "30d" ? 30 : 60;
  const cutoffKey = dateKeyFmt(civilAdd(...todayCivil, -bucketCount + 1));
  const dayRows = db.prepare(
    "SELECT dateKey, data FROM usageDaily WHERE dateKey >= ? ORDER BY dateKey ASC")
    .all(cutoffKey);
  const dayMap = {};
  for (const r of dayRows) dayMap[r.dateKey] = parseJson(r.data, {});
  return Array.from({ length: bucketCount }, (_, i) => {
    const civil = civilAdd(...todayCivil, -(bucketCount - 1 - i));
    const dayData = dayMap[dateKeyFmt(civil)];
    return {
      label: labelFn(civil),
      tokens: dayData ? (dayData.promptTokens || 0) + (dayData.completionTokens || 0) : 0,
      cost: dayData ? (dayData.cost || 0) : 0,
      requests: dayData ? (dayData.requests || 0) : 0,
    };
  });
}
// Chart 24h label menit = menit "now" Rust saat request;
// referensi yang dihitung sesudah response bisa beda satu
// menit bila batas menit lewat di tengah (flaky CI #101
// POSIX WIB-7 18:55 vs 18:56). Bracket: catat waktu
// sebelum+sesudah request, terima hanya bila hasil persis
// referensi pada salah satu now yang sah di dalam bracket
// (ujung + tiap batas menit di antaranya) — bukan toleransi
// label bebas: bucket/isi tetap persis, now di luar bracket
// tetap merah.
async function checkChart(name, gotFn, wantFn) {
  const before = Date.now();
  const got = await gotFn();
  const after = Date.now();
  const candidates = [before, after];
  for (let t = Math.floor(before / 60000) * 60000 + 60000;
       t <= after && candidates.length < 130; t += 60000) {
    candidates.push(t + 1);
  }
  const wants = candidates.map((t) => wantFn(t));
  const hit = wants.find(
    (w) => JSON.stringify(w) === JSON.stringify(got));
  check(name, got, hit === undefined ? wants[0] : hit);
}
setSettings({ password: "$2a$hash" });
const chartJakarta = await startSidecar({
  YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
  TZ: "Asia/Jakarta",
});
try {
  const hitsC = fallbackHits;
  const notifyC = notifyTotals();
  await checkChart("chart kosong status+vary+default 7d persis referensi",
    async () => {
      const r = await rawReq(chartJakarta.port, "/api/usage/chart", auth);
      return [r.status, r.headers.vary, r.json];
    },
    (now) => [200, "Origin", refChart("7d", "Asia/Jakarta", now)]);
  await checkChart("chart kosong all [] persis referensi",
    async () => (await rawReq(chartJakarta.port,
      "/api/usage/chart?period=all", auth)).json,
    () => []);
  await checkChart("chart kosong today nol persis referensi",
    async () => (await rawReq(chartJakarta.port,
      "/api/usage/chart?period=today", auth)).json,
    (now) => refChart("today", "Asia/Jakarta", now));
  await checkChart("chart kosong 24h nol persis referensi",
    async () => (await rawReq(chartJakarta.port,
      "/api/usage/chart?period=24h", auth)).json,
    (now) => refChart("24h", "Asia/Jakarta", now));
  const nowC = Date.now();
  const insHist = db.prepare(
    `INSERT INTO usageHistory (timestamp, provider, model, apiKey,
     promptTokens, completionTokens, cost, status)
     VALUES (?, 'openai', 'm', ?, ?, ?, ?, 'ok')`);
  const iso = (ms) => new Date(ms).toISOString();
  insHist.run(iso(nowC - 30 * 60000), "chart-secret-hist", 10, 5, 0.5);
  insHist.run(iso(nowC - 2 * 3600000), null, 1.5, null, 0.25);
  insHist.run(iso(nowC - 23 * 3600000), null, 100, 0, 1);
  insHist.run(iso(nowC - 25 * 3600000), null, 999, 999, 9);
  insHist.run(iso(nowC + 2 * 3600000), null, 7, 3, 2);
  insHist.run(iso(nowC - 10 * 60000), null, null, "", "");
  insHist.run(new Date(nowC - 45 * 60000 + 7 * 3600000).toISOString()
    .slice(0, 19) + "+07:00", null, 4, 1, 0.125);
  insHist.run(dateKeyFmt(civilAdd(...(() => {
    const t = new Date(nowC);
    return [t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()];
  })(), 1)), null, 1000, 0, 0);
  insHist.run("123", null, 555, 0, 0);
  const jp = zonedParts(nowC, "Asia/Jakarta");
  const insDaily = db.prepare(
    "INSERT INTO usageDaily (dateKey, data) VALUES (?, ?)");
  for (const [off, data] of [
    [-70, { promptTokens: 70, completionTokens: 7, cost: 7.5, requests: 7 }],
    [-61, { promptTokens: 61, completionTokens: 0, cost: 6.1, requests: 6 }],
    [-60, { promptTokens: 60, completionTokens: 6, cost: 6, requests: 6 }],
    [-31, { promptTokens: 31, completionTokens: 3, cost: 3.1, requests: 3 }],
    [-30, { promptTokens: 30, completionTokens: 3, cost: 3, requests: 3 }],
    [-8, { promptTokens: 8, completionTokens: 0, cost: 0.8, requests: 1 }],
    [-7, { promptTokens: 7, completionTokens: 0, cost: 0.7, requests: 1 }],
    [-6, { promptTokens: 6, completionTokens: 6, cost: 0.6, requests: 2,
            byModel: { x: { requests: 2 } }, apiKey: "chart-secret-daily" }],
    [-5, { promptTokens: "", completionTokens: false, cost: null, requests: 3 }],
    [-4, '"teks"'],
    [-3, "null"],
    [-2, "bukan-json"],
    [-1, { promptTokens: 1.5, completionTokens: 2.5, cost: 0.1, requests: 4 }],
    [0, { promptTokens: 20, completionTokens: 5, cost: 1.25, requests: 5 }],
    [1, { promptTokens: 111, completionTokens: 0, cost: 11, requests: 11 }],
  ]) {
    insDaily.run(dateKeyFmt(civilAdd(jp.year, jp.month, jp.day, off)),
      typeof data === "string" ? data : JSON.stringify(data));
  }
  for (const period of ["today", "24h", "7d", "30d", "60d", "all"]) {
    await checkChart(`chart ${period} persis referensi JS hidup Asia/Jakarta`,
      async () => (await rawReq(chartJakarta.port,
        `/api/usage/chart?period=${period}`, auth)).json,
      (now) => refChart(period, "Asia/Jakarta", now));
  }
  await checkChart("chart period kosong = default 7d persis referensi",
    async () => (await rawReq(chartJakarta.port,
      "/api/usage/chart?period=", auth)).json,
    (now) => refChart("7d", "Asia/Jakarta", now));
  await checkChart("chart period duplikat-pertama 24h persis referensi",
    async () => (await rawReq(chartJakarta.port,
      "/api/usage/chart?period=24h&period=7d", auth)).json,
    (now) => refChart("24h", "Asia/Jakarta", now));
  await checkChart("chart period encoded 7d persis referensi",
    async () => (await rawReq(chartJakarta.port,
      "/api/usage/chart?period=%37d", auth)).json,
    (now) => refChart("7d", "Asia/Jakarta", now));
  check("chart period CLI token 200",
    (await rawReq(chartJakarta.port, "/api/usage/chart?period=7d&x=1",
      { "x-9r-cli-token": CLI_TOKEN })).status, 200);
  const chartTodayBody = JSON.stringify(
    (await rawReq(chartJakarta.port, "/api/usage/chart?period=today", auth)).json);
  const chartWeekBody = JSON.stringify(
    (await rawReq(chartJakarta.port, "/api/usage/chart?period=7d", auth)).json);
  check("chart apiKey history/daily tidak keluar",
    [chartTodayBody.includes("chart-secret-hist"),
     chartWeekBody.includes("chart-secret-daily")],
    [false, false]);
  for (const q of ["7D", "%zz", "7d+", "tahun", "7d%26x", "all%00"]) {
    const r = await rawReq(chartJakarta.port,
      `/api/usage/chart?period=${q}`, auth);
    check(`chart period invalid ${q} 400 persis JS`,
      [r.status, r.json], [400, { error: "Invalid period" }]);
  }
  check("chart anon 401 + anon invalid tetap 401 guard duluan",
    [(await rawReq(chartJakarta.port, "/api/usage/chart", {})).status,
     (await rawReq(chartJakarta.port, "/api/usage/chart?period=xxx", {})).status],
    [401, 401]);
  check("chart jalur Rust tanpa fallback + nol notify",
    [fallbackHits, notifyTotals()], [hitsC, notifyC]);
  // Bentuk history di luar subset: fallback satu per satu.
  for (const [label, sql] of [
    ["timestamp bebas", `INSERT INTO usageHistory (timestamp, promptTokens)
       VALUES ('zzzz', 1)`],
    ["timestamp blob", `INSERT INTO usageHistory (timestamp, promptTokens)
       VALUES (x'00ff', 1)`],
    ["prompt teks angka", `INSERT INTO usageHistory (timestamp, promptTokens)
       VALUES ('${iso(nowC)}', '5x')`],
    ["prompt blob", `INSERT INTO usageHistory (timestamp, promptTokens)
       VALUES ('${iso(nowC)}', x'00ff')`],
    ["cost inf", `INSERT INTO usageHistory (timestamp, cost)
       VALUES ('${iso(nowC)}', 9e999)`],
    ["prompt integer raksasa", `INSERT INTO usageHistory (timestamp, promptTokens)
       VALUES ('${iso(nowC)}', 9007199254740993)`],
  ]) {
    db.exec(sql);
    check(`chart today fallback ${label}`,
      (await rawReq(chartJakarta.port, "/api/usage/chart?period=today", auth))
        .json?.fallback, true);
    db.prepare("DELETE FROM usageHistory WHERE id = (SELECT MAX(id) FROM usageHistory)").run();
  }
  await checkChart("chart today pulih Rust sesudah bentuk normal",
    async () => (await rawReq(chartJakarta.port,
      "/api/usage/chart?period=today", auth)).json,
    (now) => refChart("today", "Asia/Jakarta", now));
  // Bentuk daily di luar subset: fallback satu per satu.
  const futureKey = (off) =>
    dateKeyFmt(civilAdd(jp.year, jp.month, jp.day, off));
  for (const [label, sql, key] of [
    ["proto", `INSERT INTO usageDaily VALUES ('__proto__', '{}')`, "__proto__"],
    ["dateKey blob", `INSERT INTO usageDaily VALUES (x'00ff', '{}')`, null],
    ["data blob", `INSERT INTO usageDaily VALUES ('${futureKey(2)}', x'00ff')`, futureKey(2)],
    ["field string", `INSERT INTO usageDaily VALUES ('${futureKey(3)}', '{"promptTokens":"5"}')`, futureKey(3)],
    ["field true", `INSERT INTO usageDaily VALUES ('${futureKey(4)}', '{"cost":true}')`, futureKey(4)],
    ["field overflow", `INSERT INTO usageDaily VALUES ('${futureKey(5)}', '{"cost":1e999}')`, futureKey(5)],
  ]) {
    db.exec(sql);
    check(`chart 7d fallback daily ${label}`,
      (await rawReq(chartJakarta.port, "/api/usage/chart?period=7d", auth))
        .json?.fallback, true);
    if (key) db.prepare("DELETE FROM usageDaily WHERE dateKey = ?").run(key);
    else db.exec("DELETE FROM usageDaily WHERE typeof(dateKey) = 'blob'");
  }
  // Method/kapital/slash/ter-encode/header ganda fallback.
  for (const [label, p, method] of [
    ["POST", "/api/usage/chart", "POST"],
    ["kapital", "/API/USAGE/CHART", "GET"],
    ["slash", "/api/usage/chart/", "GET"],
    ["ter-encode", "/api/usage/%63hart", "GET"],
  ]) {
    const r = method === "GET"
      ? await rawReq(chartJakarta.port, p, auth)
      : await rawReqBody(chartJakarta.port, p, auth, method, "");
    check(`chart fallback ${label}`, r.json?.fallback, true);
  }
  const hitsHeadC = fallbackHits;
  const headC = await rawReq(chartJakarta.port, "/api/usage/chart", auth, "HEAD");
  check("chart fallback HEAD (body kosong, hit fallback)",
    [headC.status, fallbackHits], [200, hitsHeadC + 1]);
  const net = await import("node:net");
  const hitsDupC = fallbackHits;
  const dupPublic = await new Promise((resolve, reject) => {
    const sock = net.connect(chartJakarta.port, "127.0.0.1", () => {
      // write, bukan end: FIN langsung bisa membatalkan
      // proxy sebelum mock Node menerima fallback.
      sock.write(`GET /api/usage/chart HTTP/1.1\r\nHost: 127.0.0.1\r\n` +
        `Cookie: ${auth.cookie}\r\nx-yur-public: 1\r\nx-yur-public: 1\r\n` +
        `Connection: close\r\n\r\n`);
    });
    let buf = "";
    const timer = setTimeout(() => { sock.destroy(); resolve(buf); }, 5000);
    sock.on("data", (c) => buf += c);
    sock.on("end", () => { clearTimeout(timer); resolve(buf); });
    sock.on("error", (e) => { clearTimeout(timer); reject(e); });
  });
  // Body proxy chunked bisa memecah string JSON; bukti
  // fallback = hit mock bertambah tepat satu.
  check("chart fallback header x-yur-public ganda",
    [dupPublic.includes("200"), fallbackHits], [true, hitsDupC + 1]);
  setSettings({ requireLogin: false });
  check("chart requireLogin=false lokal 200 + origin asing 401",
    [(await rawReq(chartJakarta.port, "/api/usage/chart",
       { host: `127.0.0.1:${chartJakarta.port}` })).status,
     (await rawReq(chartJakarta.port, "/api/usage/chart",
       { origin: "https://evil.example" })).status],
    [200, 401]);
  setSettings({ password: "$2a$hash" });
  // Fallback persis kasus yang dirancang: 6 history +
  // 6 daily + 4 method/varian + 1 HEAD + 1 header ganda.
  check("chart fallback hanya kasus yang dirancang",
    fallbackHits, hitsC + 18);
} finally { chartJakarta.child.kill(); }
// Zona lain: DST New York, POSIX tetap, TZ kosong.
for (const [label, tz, refZone] of [
  ["America/New_York", "America/New_York", "America/New_York"],
  ["POSIX WIB-7", "WIB-7", "Asia/Jakarta"],
  ["TZ kosong UTC", "", "UTC"],
]) {
  const inst = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4", TZ: tz,
  });
  try {
    for (const period of ["today", "24h", "7d", "all"]) {
      await checkChart(`chart zona ${label} ${period} persis referensi`,
        async () => (await rawReq(inst.port,
          `/api/usage/chart?period=${period}`, auth)).json,
        (now) => refChart(period, refZone, now));
    }
  } finally { inst.child.kill(); }
}
const chartBadTz = await startSidecar({
  YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
  TZ: "EST5EDT,M3.2.0/2,M11.1.0",
});
try {
  const badValid = await rawReq(chartBadTz.port, "/api/usage/chart?period=7d", auth);
  const badInvalid = await rawReq(chartBadTz.port, "/api/usage/chart?period=xxx", auth);
  check("chart TZ rusak valid fallback + invalid tetap 400 Rust",
    [badValid.json?.fallback, badInvalid.status, badInvalid.json],
    [true, 400, { error: "Invalid period" }]);
} finally { chartBadTz.child.kill(); }
const chartPub = await startSidecar({
  YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
  YUR_PUBLIC_MODE: "1", TZ: "Asia/Jakarta",
});
try {
  const pubHeaders = { "x-yur-public": "1", ...auth };
  check("chart mode publik 404 + invalid tetap 404 guard duluan",
    [(await rawReq(chartPub.port, "/api/usage/chart", pubHeaders)).status,
     (await rawReq(chartPub.port, "/api/usage/chart?period=xxx", pubHeaders)).status],
    [404, 404]);
} finally { chartPub.child.kill(); }
const chartOff = await startSidecar({
  DATA_DIR: dataDir, YUR_VERSION: "1.13.4", TZ: "Asia/Jakarta",
});
try {
  check("chart flag mati fallback",
    (await rawReq(chartOff.port, "/api/usage/chart", auth)).json?.fallback, true);
} finally { chartOff.child.kill(); }
const chartWrite = await startSidecar({
  YUR_API_RUST: "1", YUR_API_RUST_WRITE: "1", DATA_DIR: dataDir,
  YUR_VERSION: "1.13.4", TZ: "Asia/Jakarta",
});
try {
  const notifyW = notifyTotals();
  await checkChart("chart flag tulis nyala tetap Rust read-only nol notify",
    async () => [(await rawReq(chartWrite.port,
      "/api/usage/chart?period=7d", auth)).json, notifyTotals()],
    (now) => [refChart("7d", "Asia/Jakarta", now), notifyW]);
} finally { chartWrite.child.kill(); }
// all kosong/masa depan/non-kanonis/diff raksasa + tabel hilang.
const chartTail = await startSidecar({
  YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
  TZ: "Asia/Jakarta",
});
try {
  db.exec("DELETE FROM usageDaily");
  await checkChart("chart all daily kosong [] persis referensi",
    async () => (await rawReq(chartTail.port,
      "/api/usage/chart?period=all", auth)).json,
    () => []);
  await checkChart("chart 7d daily kosong nol persis referensi",
    async () => (await rawReq(chartTail.port,
      "/api/usage/chart?period=7d", auth)).json,
    (now) => refChart("7d", "Asia/Jakarta", now));
  const jp2 = zonedParts(Date.now(), "Asia/Jakarta");
  db.prepare("INSERT INTO usageDaily VALUES (?, ?)")
    .run(dateKeyFmt(civilAdd(jp2.year, jp2.month, jp2.day, 10)),
      '{"promptTokens":3,"requests":1}');
  await checkChart("chart all earliest masa depan 1 bucket persis referensi",
    async () => (await rawReq(chartTail.port,
      "/api/usage/chart?period=all", auth)).json,
    (now) => refChart("all", "Asia/Jakarta", now));
  db.exec("DELETE FROM usageDaily");
  db.exec("INSERT INTO usageDaily VALUES ('garbage', '{}')");
  check("chart all earliest non-kanonis fallback",
    (await rawReq(chartTail.port, "/api/usage/chart?period=all", auth))
      .json?.fallback, true);
  db.exec("DELETE FROM usageDaily");
  db.exec("INSERT INTO usageDaily VALUES ('2000-01-01', '{}')");
  check("chart all diff raksasa fallback",
    (await rawReq(chartTail.port, "/api/usage/chart?period=all", auth))
      .json?.fallback, true);
  db.exec("DROP TABLE usageDaily");
  check("chart daily hilang 7d fallback + invalid 400",
    [(await rawReq(chartTail.port, "/api/usage/chart?period=7d", auth))
       .json?.fallback,
     (await rawReq(chartTail.port, "/api/usage/chart?period=xxx", auth)).status],
    [true, 400]);
  await checkChart("chart daily hilang today tetap Rust persis referensi",
    async () => (await rawReq(chartTail.port,
      "/api/usage/chart?period=today", auth)).json,
    (now) => refChart("today", "Asia/Jakarta", now));
  db.exec("DROP TABLE usageHistory");
  check("chart history hilang today fallback + invalid tetap 400",
    [(await rawReq(chartTail.port, "/api/usage/chart?period=today", auth))
       .json?.fallback,
     (await rawReq(chartTail.port, "/api/usage/chart?period=xxx", auth)).status],
    [true, 400]);
} finally { chartTail.child.kill(); }



// ===== Batch API #20: models test GET read-only aman =====
// GET /api/models/test (kv modelTestResults murni).
// POST ping + catalog-sync (state in-memory/jaringan/
// tulis) tetap Node. Konstanta diekstrak source JS
// hidup; referensi mereplikasi getModelTestResults
// dengan node:sqlite + Object.fromEntries hidup.
const testRouteSrc = fs.readFileSync(
  path.join(repoRoot, "src/app/api/models/test/route.js"), "utf8");
const testRepoSrc = fs.readFileSync(
  path.join(repoRoot, "src/lib/yur/modelTestResults.js"), "utf8");
const catalogSyncSrc = fs.readFileSync(
  path.join(repoRoot, "src/app/api/models/catalog-sync/route.js"), "utf8");
const kvStoreSrc = fs.readFileSync(
  path.join(repoRoot, "src/lib/db/helpers/kvStore.js"), "utf8");
check("models-test konstanta source JS (route/repo/kv)",
  [testRouteSrc.includes('searchParams.get("providerAlias")'),
   testRouteSrc.includes("getModelTestResults(providerAlias || null)"),
   testRouteSrc.includes("pingModelByKind("),
   testRouteSrc.includes("recordModelTestResult(model, result)"),
   testRepoSrc.includes('makeKv("modelTestResults")'),
   testRepoSrc.includes("const prefix = `${providerAlias}/`;"),
   testRepoSrc.includes("Object.fromEntries("),
   testRepoSrc.includes("model.startsWith(prefix)"),
   kvStoreSrc.includes("SELECT key, value FROM kv WHERE scope = ?"),
   catalogSyncSrc.includes("getSyncState()"),
   catalogSyncSrc.includes("await syncModelCatalog()")],
  [true, true, true, true, true, true, true, true, true, true, true]);
function refTestResults(providerAlias) {
  const parseJson = (str, fb = null) => {
    if (str == null) return fb;
    if (typeof str !== "string") return str;
    try { return JSON.parse(str); } catch { return fb; }
  };
  const all = {};
  for (const r of db.prepare(
    "SELECT key, value FROM kv WHERE scope = ?").all("modelTestResults")) {
    all[r.key] = parseJson(r.value);
  }
  if (!providerAlias) return { results: all };
  const prefix = `${providerAlias}/`;
  return { results: Object.fromEntries(
    Object.entries(all).filter(([model]) => model.startsWith(prefix))) };
}
db.exec("DELETE FROM kv WHERE scope = 'modelTestResults'");
setSettings({ password: "$2a$hash" });
const testMain = await startSidecar({
  YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
});
try {
  const hitsT = fallbackHits;
  const notifyT = notifyTotals();
  const emptyT = await rawReq(testMain.port, "/api/models/test", auth);
  check("models-test kosong status+vary+results {}",
    [emptyT.status, emptyT.headers.vary, emptyT.json,
     (await rawReq(testMain.port,
       "/api/models/test?providerAlias=ag", auth)).json],
    [200, "Origin", { results: {} }, { results: {} }]);
  const insTest = db.prepare(
    "INSERT INTO kv (scope, key, value) VALUES ('modelTestResults', ?, ?)");
  const rec = (ok, extra = {}) => JSON.stringify({
    ok, inconclusive: false, status: ok ? 200 : 502,
    latencyMs: ok ? 12.5 : null, error: ok ? null : "gagal",
    testedAt: "2026-12-18T00:00:00.000Z", ...extra });
  insTest.run("ag/model-b", rec(true));
  insTest.run("10", rec(false));
  insTest.run("agx/model-a", rec(true));
  insTest.run("2", "bukan-json");
  insTest.run("ag/model-a", rec(false));
  insTest.run("tanpa-slash", '"teks"');
  insTest.run("a b/model-spasi", rec(true));
  insTest.run("a/b/model-nested", rec(true));
  insTest.run("constructor", rec(true));
  insTest.run("toString/model-x", rec(false));
  insTest.run("", "null");
  insTest.run("ag/array", "[1,2]");
  insTest.run("ag/dup", '{"b":1,"2":2,"b":5,"__proto__":{"x":1}}');
  check("models-test semua persis referensi JS hidup (urutan kunci)",
    (await rawReq(testMain.port, "/api/models/test", auth)).json,
    refTestResults(null));
  check("models-test filter ag persis referensi (bukan agx)",
    (await rawReq(testMain.port,
      "/api/models/test?providerAlias=ag", auth)).json,
    refTestResults("ag"));
  check("models-test alias kosong/duplikat-pertama/encoded/param-lain",
    [(await rawReq(testMain.port,
       "/api/models/test?providerAlias=", auth)).json,
     (await rawReq(testMain.port,
       "/api/models/test?providerAlias=ag&providerAlias=agx", auth)).json,
     (await rawReq(testMain.port,
       "/api/models/test?providerAlias=%61g", auth)).json,
     (await rawReq(testMain.port,
       "/api/models/test?providerAlias=ag&x=1", auth)).json],
    [refTestResults(null), refTestResults("ag"),
     refTestResults("ag"), refTestResults("ag")]);
  check("models-test alias spasi + dan nested %2F persis referensi",
    [(await rawReq(testMain.port,
       "/api/models/test?providerAlias=a+b", auth)).json,
     (await rawReq(testMain.port,
       "/api/models/test?providerAlias=a%2Fb", auth)).json,
     (await rawReq(testMain.port,
       "/api/models/test?providerAlias=tidak-ada", auth)).json],
    [refTestResults("a b"), refTestResults("a/b"),
     { results: {} }]);
  check("models-test CLI token + anon 401 guard duluan",
    [(await rawReq(testMain.port, "/api/models/test?providerAlias=ag",
       { "x-9r-cli-token": CLI_TOKEN })).json,
     (await rawReq(testMain.port, "/api/models/test", {})).status,
     (await rawReq(testMain.port,
       "/api/models/test?providerAlias=ag", {})).status],
    [refTestResults("ag"), 401, 401]);
  check("models-test jalur Rust tanpa fallback + nol notify",
    [fallbackHits, notifyTotals()], [hitsT, notifyT]);
  // Isi aneh di luar prefix tidak mengubah hasil filter
  // JS (parseJson tidak melempar): filter tetap Rust,
  // semua fallback karena baris itu ikut keluar.
  insTest.run("zz/model-z", '{"n":1e999}');
  check("models-test luar-prefix aneh filter tetap Rust + semua fallback",
    [(await rawReq(testMain.port,
       "/api/models/test?providerAlias=ag", auth)).json,
     (await rawReq(testMain.port, "/api/models/test", auth))
       .json?.fallback],
    [refTestResults("ag"), true]);
  db.exec("DELETE FROM kv WHERE scope = 'modelTestResults' AND key = 'zz/model-z'");
  // Bentuk aneh di dalam filter = fallback Node.
  const weirdT = [
    ["1e999", '{"n":1e999}'],
    ["integer-raksasa", '{"n":9007199254740993}'],
    ["minus-nol", '{"n":-0.0}'],
    ["surrogate-tunggal", '{"error":"\\ud800"}'],
    ["surrogate-pasangan", '{"error":"\\ud83d\\ude00"}'],
    ["deep", `{"a":${"[".repeat(101)}1${"]".repeat(101)}}`],
    ["value-raksasa", `"${"x".repeat(65537)}"`],
  ];
  for (const [label, raw] of weirdT) {
    insTest.run("ag/weird", raw);
    check(`models-test fallback ${label}`,
      (await rawReq(testMain.port,
        "/api/models/test?providerAlias=ag", auth)).json?.fallback, true);
    db.exec("DELETE FROM kv WHERE scope = 'modelTestResults' AND key = 'ag/weird'");
  }
  insTest.run("__proto__", rec(true));
  check("models-test fallback kunci __proto__ (prototipe JS)",
    (await rawReq(testMain.port,
      "/api/models/test?providerAlias=ag", auth)).json?.fallback, true);
  db.exec("DELETE FROM kv WHERE scope = 'modelTestResults' AND key = '__proto__'");
  insTest.run("ag/blob", new Uint8Array([1, 2, 3]));
  check("models-test fallback value BLOB",
    (await rawReq(testMain.port,
      "/api/models/test?providerAlias=ag", auth)).json?.fallback, true);
  db.exec("DELETE FROM kv WHERE scope = 'modelTestResults' AND key = 'ag/blob'");
  insTest.run(new Uint8Array([0x61, 0x67, 0x2f, 0x62]), rec(true));
  check("models-test fallback kunci BLOB",
    (await rawReq(testMain.port,
      "/api/models/test?providerAlias=ag", auth)).json?.fallback, true);
  db.exec("DELETE FROM kv WHERE scope = 'modelTestResults' AND typeof(key) = 'blob'");
  check("models-test pulih Rust sesudah bentuk normal",
    (await rawReq(testMain.port,
      "/api/models/test?providerAlias=ag", auth)).json,
    refTestResults("ag"));
  // POST ping + varian path/method = fallback Node utuh.
  for (const [label, p, method] of [
    ["POST ping", "/api/models/test", "POST"],
    ["kapital", "/API/MODELS/TEST", "GET"],
    ["slash", "/api/models/test/", "GET"],
    ["ter-encode", "/api/models%2Ftest", "GET"],
    ["subpath", "/api/models/test/extra", "GET"],
  ]) {
    const r = method === "GET"
      ? await rawReq(testMain.port, p, auth)
      : await rawReqBody(testMain.port, p, auth, method,
          { model: "ag/model-a", kind: "llm" });
    check(`models-test fallback ${label}`, r.json?.fallback, true);
  }
  const hitsHeadT = fallbackHits;
  const headT = await rawReq(testMain.port, "/api/models/test", auth, "HEAD");
  check("models-test fallback HEAD (body kosong, hit fallback)",
    [headT.status, fallbackHits], [200, hitsHeadT + 1]);
  // Header x-yur-public ganda: Node menggabung, bukan
  // "1" — fallback sebelum mode publik (pola chart).
  const netT = await import("node:net");
  const hitsDupT = fallbackHits;
  const dupT = await new Promise((resolve, reject) => {
    const sock = netT.connect(testMain.port, "127.0.0.1", () => {
      // write, bukan end: FIN langsung bisa membatalkan
      // proxy sebelum mock Node menerima fallback.
      sock.write(`GET /api/models/test HTTP/1.1\r\nHost: 127.0.0.1\r\n` +
        `Cookie: ${auth.cookie}\r\n` +
        `x-yur-public: 1\r\nx-yur-public: 1\r\nConnection: close\r\n\r\n`);
    });
    let buf = "";
    const timer = setTimeout(() => { sock.destroy(); resolve(buf); }, 5000);
    sock.on("data", (c) => buf += c);
    sock.on("end", () => { clearTimeout(timer); resolve(buf); });
    sock.on("error", (e) => { clearTimeout(timer); reject(e); });
  });
  check("models-test fallback header x-yur-public ganda",
    [dupT.includes("200"), fallbackHits], [true, hitsDupT + 1]);
  // catalog-sync tidak didaftarkan sidecar: 404 sidecar,
  // bukan fallback (route tetap Node langsung).
  const hitsCat = fallbackHits;
  check("models-test catalog-sync tidak didaftarkan (404, nol fallback)",
    [(await rawReq(testMain.port, "/api/models/catalog-sync", auth)).status,
     (await rawReqBody(testMain.port, "/api/models/catalog-sync",
       auth, "POST", {})).status,
     fallbackHits],
    [404, 404, hitsCat]);
  setSettings({ requireLogin: false });
  check("models-test requireLogin=false lokal 200 + origin asing 401",
    [(await rawReq(testMain.port, "/api/models/test",
       { host: `127.0.0.1:${testMain.port}` })).status,
     (await rawReq(testMain.port, "/api/models/test",
       { origin: "https://evil.example" })).status],
    [200, 401]);
  setSettings({ password: "$2a$hash" });
  // Fallback persis kasus yang dirancang: 1 semua-aneh +
  // 7 weird + proto + 2 BLOB + 5 method/varian + 1 HEAD
  // + 1 header ganda.
  check("models-test fallback hanya kasus yang dirancang",
    fallbackHits, hitsT + 18);
} finally { testMain.child.kill(); }
const testPub = await startSidecar({
  YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
  YUR_PUBLIC_MODE: "1",
});
try {
  const pubHeaders = { "x-yur-public": "1", ...auth };
  check("models-test mode publik 404 guard duluan",
    [(await rawReq(testPub.port, "/api/models/test", pubHeaders)).status,
     (await rawReq(testPub.port,
       "/api/models/test?providerAlias=ag", pubHeaders)).status],
    [404, 404]);
} finally { testPub.child.kill(); }
const testOff = await startSidecar({
  DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
});
try {
  check("models-test flag mati fallback",
    (await rawReq(testOff.port, "/api/models/test", auth)).json?.fallback,
    true);
} finally { testOff.child.kill(); }
const testWrite = await startSidecar({
  YUR_API_RUST: "1", YUR_API_RUST_WRITE: "1", DATA_DIR: dataDir,
  YUR_VERSION: "1.13.4",
});
try {
  const notifyW = notifyTotals();
  check("models-test flag tulis GET Rust nol notify + POST ping fallback",
    [(await rawReq(testWrite.port,
       "/api/models/test?providerAlias=ag", auth)).json,
     (await rawReqBody(testWrite.port, "/api/models/test", auth, "POST",
       { model: "ag/model-a" })).json?.fallback,
     notifyTotals()],
    [refTestResults("ag"), true, notifyW]);
  // Tabel kv hilang: 500 JS milik Node (CLI token supaya
  // guard lolos tanpa sesi kv, handler yang fallback).
  db.exec("DROP TABLE kv");
  check("models-test tabel kv hilang fallback",
    (await rawReq(testWrite.port, "/api/models/test",
      { "x-9r-cli-token": CLI_TOKEN })).json?.fallback, true);
} finally { testWrite.child.kill(); }

// ===== Batch API #21: usage request-details read-only =====
// GET /api/usage/request-details (baca DB + redaksi
// payload). Export tetap Node. Konstanta diekstrak
// source JS hidup; referensi mereplikasi route +
// getRequestDetails dengan parseInt/Date/spread/
// redaksi JS hidup + node:sqlite SQL identik.
const rdRouteSrc = fs.readFileSync(
  path.join(repoRoot, "src/app/api/usage/request-details/route.js"), "utf8");
const rdRepoSrc = fs.readFileSync(
  path.join(repoRoot, "src/lib/db/repos/requestDetailsRepo.js"), "utf8");
const rdExportSrc = fs.readFileSync(
  path.join(repoRoot, "src/lib/yur/logExport.js"), "utf8");
check("request-details konstanta source JS (route/repo/redaksi)",
  [rdRouteSrc.includes('parseInt(searchParams.get("page"))'),
   rdRouteSrc.includes('parseInt(searchParams.get("pageSize"))'),
   rdRouteSrc.includes('"Page must be >= 1"'),
   rdRouteSrc.includes('"PageSize must be between 1 and 100"'),
   rdRouteSrc.includes('["request", "providerRequest", "providerResponse", "response"]'),
   rdRouteSrc.includes("redacted[key] = { redacted: true }"),
   rdRepoSrc.includes("SELECT COUNT(*) as c FROM requestDetails"),
   rdRepoSrc.includes("SELECT data FROM requestDetails"),
   rdRepoSrc.includes("ORDER BY timestamp DESC LIMIT ? OFFSET ?"),
   rdRepoSrc.includes("parseJson(r.data, {})"),
   rdRepoSrc.includes("new Date(filter.startDate).toISOString()"),
   rdExportSrc.includes('REDACTED_PAYLOAD_KEYS = ["request", "providerRequest", "providerResponse", "response"]')],
  [true, true, true, true, true, true, true, true, true, true, true, true]);
// kv di-drop batch #20 + requestDetails di-drop batch
// #8: buat ulang persis skema + sesi golden.
db.exec(`
CREATE TABLE kv (scope TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL,
  PRIMARY KEY (scope, key));
INSERT INTO kv VALUES ('yur', 'sessionVersion', '3');
INSERT INTO kv VALUES ('yur', 'revokedSessions', '{"jti-revoked": 9999999999}');
CREATE TABLE requestDetails (id TEXT PRIMARY KEY, timestamp TEXT NOT NULL,
  provider TEXT, model TEXT, connectionId TEXT, status TEXT,
  data TEXT NOT NULL);
CREATE INDEX idx_rd_ts ON requestDetails(timestamp DESC);
CREATE INDEX idx_rd_provider ON requestDetails(provider);
CREATE INDEX idx_rd_model ON requestDetails(model);
CREATE INDEX idx_rd_conn ON requestDetails(connectionId);`);
function refDetails(q = {}) {
  const pageRaw = parseInt(q.page);
  const page = Number.isNaN(pageRaw) ? 1 : pageRaw;
  const pageSizeRaw = parseInt(q.pageSize);
  const pageSize = Number.isNaN(pageSizeRaw) ? 20 : pageSizeRaw;
  const conds = [], params = [];
  if (q.provider) { conds.push("provider = ?"); params.push(q.provider); }
  if (q.model) { conds.push("model = ?"); params.push(q.model); }
  if (q.connectionId) { conds.push("connectionId = ?"); params.push(q.connectionId); }
  if (q.status) { conds.push("status = ?"); params.push(q.status); }
  if (q.startDate) { conds.push("timestamp >= ?"); params.push(new Date(q.startDate).toISOString()); }
  if (q.endDate) { conds.push("timestamp <= ?"); params.push(new Date(q.endDate).toISOString()); }
  const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
  const totalItems = db.prepare(
    `SELECT COUNT(*) as c FROM requestDetails ${where}`).get(...params).c;
  const totalPages = Math.ceil(totalItems / pageSize);
  const rows = db.prepare(
    `SELECT data FROM requestDetails ${where} ORDER BY timestamp DESC LIMIT ? OFFSET ?`)
    .all(...params, pageSize, (page - 1) * pageSize);
  const parseJson = (str, fb = null) => {
    if (str == null) return fb;
    if (typeof str !== "string") return str;
    try { return JSON.parse(str); } catch { return fb; }
  };
  const details = rows.map((r) => parseJson(r.data, {})).map((d) => {
    const redacted = { ...d };
    for (const key of ["request", "providerRequest", "providerResponse", "response"]) {
      if (redacted[key] !== undefined) redacted[key] = { redacted: true };
    }
    return redacted;
  });
  return { details, pagination: { page, pageSize, totalItems, totalPages,
    hasNext: page < totalPages, hasPrev: page > 1 } };
}
setSettings({ password: "$2a$hash" });
const rdMain = await startSidecar({
  YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
});
try {
  const hitsR = fallbackHits;
  const notifyR = notifyTotals();
  const emptyR = await rawReq(rdMain.port, "/api/usage/request-details", auth);
  check("request-details kosong status+vary+pagination",
    [emptyR.status, emptyR.headers.vary, emptyR.json],
    [200, "Origin", refDetails()]);
  const insRd = db.prepare(`INSERT INTO requestDetails
    (id, timestamp, provider, model, connectionId, status, data)
    VALUES (?, ?, ?, ?, ?, ?, ?)`);
  const recRd = (id, ts, provider, model, conn, status, extra = {}) =>
    JSON.stringify({ id, timestamp: ts, provider, model, connectionId: conn,
      status, latency: { total: 120 }, tokens: { prompt_tokens: 10, completion_tokens: 5 },
      request: { messages: [{ role: "user", content: "RAHASIA-PROMPT" }] },
      providerRequest: { headers: { authorization: "RAHASIA-KEY" } },
      providerResponse: { choices: ["RAHASIA-RESP"] },
      response: { content: "RAHASIA-OUT" }, ...extra });
  insRd.run("rd1", "2026-12-17T01:00:00.000Z", "ag", "model-a", "c1", "success",
    recRd("rd1", "2026-12-17T01:00:00.000Z", "ag", "model-a", "c1", "success"));
  insRd.run("rd2", "2026-12-17T03:00:00.000Z", "openai", "model spasi", "c2", "error",
    recRd("rd2", "2026-12-17T03:00:00.000Z", "openai", "model spasi", "c2", "error",
      { response: null }));
  insRd.run("rd3", "2026-12-17T03:00:00.000Z", "ag", "model-b", "c1", "success",
    recRd("rd3", "2026-12-17T03:00:00.000Z", "ag", "model-b", "c1", "success"));
  insRd.run("rd4", "2026-12-18T00:30:00.000Z", "ag", "model-a", "c3", "success",
    JSON.stringify({ id: "rd4", timestamp: "2026-12-18T00:30:00.000Z",
      provider: "ag", model: "model-a", status: "success" }));
  insRd.run("rd5", "2026-12-16T23:00:00.000Z", null, null, null, null,
    recRd("rd5", "2026-12-16T23:00:00.000Z", null, null, null, null));
  const allR = await rawReq(rdMain.port, "/api/usage/request-details", auth);
  check("request-details semua persis referensi + payload tidak bocor",
    [allR.json, JSON.stringify(allR.json).includes("RAHASIA")],
    [refDetails(), false]);
  check("request-details pagination page2/page3 persis referensi",
    [(await rawReq(rdMain.port,
       "/api/usage/request-details?page=2&pageSize=2", auth)).json,
     (await rawReq(rdMain.port,
       "/api/usage/request-details?page=3&pageSize=2", auth)).json,
     (await rawReq(rdMain.port,
       "/api/usage/request-details?page=9&pageSize=2", auth)).json],
    [refDetails({ page: "2", pageSize: "2" }),
     refDetails({ page: "3", pageSize: "2" }),
     refDetails({ page: "9", pageSize: "2" })]);
  check("request-details parseInt longgar persis JS",
    [(await rawReq(rdMain.port,
       "/api/usage/request-details?page=2.9&pageSize=0x2", auth)).json,
     (await rawReq(rdMain.port,
       "/api/usage/request-details?page=%20%2B1px&pageSize=1e3", auth)).json,
     (await rawReq(rdMain.port,
       "/api/usage/request-details?page=abc&pageSize=", auth)).json],
    [refDetails({ page: "2.9", pageSize: "0x2" }),
     refDetails({ page: " +1px", pageSize: "1e3" }),
     refDetails({ page: "abc", pageSize: "" })]);
  check("request-details filter provider/model/connection/status",
    [(await rawReq(rdMain.port,
       "/api/usage/request-details?provider=ag", auth)).json,
     (await rawReq(rdMain.port,
       "/api/usage/request-details?model=model-a&status=success", auth)).json,
     (await rawReq(rdMain.port,
       "/api/usage/request-details?connectionId=c1", auth)).json,
     (await rawReq(rdMain.port,
       "/api/usage/request-details?provider=tidak-ada", auth)).json],
    [refDetails({ provider: "ag" }),
     refDetails({ model: "model-a", status: "success" }),
     refDetails({ connectionId: "c1" }),
     refDetails({ provider: "tidak-ada" })]);
  check("request-details filter kosong/duplikat/encoded/plus",
    [(await rawReq(rdMain.port,
       "/api/usage/request-details?provider=&x=1", auth)).json,
     (await rawReq(rdMain.port,
       "/api/usage/request-details?provider=ag&provider=openai", auth)).json,
     (await rawReq(rdMain.port,
       "/api/usage/request-details?provider=%61g", auth)).json,
     (await rawReq(rdMain.port,
       "/api/usage/request-details?model=model+spasi", auth)).json],
    [refDetails(), refDetails({ provider: "ag" }),
     refDetails({ provider: "ag" }),
     refDetails({ model: "model spasi" })]);
  check("request-details tanggal kanonis + batas inklusif",
    [(await rawReq(rdMain.port,
       "/api/usage/request-details?startDate=2026-12-17", auth)).json,
     (await rawReq(rdMain.port,
       "/api/usage/request-details?endDate=2026-12-17T03:00:00.000Z", auth)).json,
     (await rawReq(rdMain.port,
       "/api/usage/request-details?startDate=2026-12-17T10:00%2B07:00", auth)).json,
     (await rawReq(rdMain.port,
       "/api/usage/request-details?startDate=2026-12-17T03:00:00.5Z&endDate=2026-12-18", auth)).json],
    [refDetails({ startDate: "2026-12-17" }),
     refDetails({ endDate: "2026-12-17T03:00:00.000Z" }),
     refDetails({ startDate: "2026-12-17T10:00+07:00" }),
     refDetails({ startDate: "2026-12-17T03:00:00.5Z", endDate: "2026-12-18" })]);
  check("request-details CLI token + anon 401 guard duluan (page invalid)",
    [(await rawReq(rdMain.port, "/api/usage/request-details?provider=ag",
       { "x-9r-cli-token": CLI_TOKEN })).json,
     (await rawReq(rdMain.port, "/api/usage/request-details?page=0", {})).status],
    [refDetails({ provider: "ag" }), 401]);
  check("request-details 400 page/pageSize urutan JS",
    [(await rawReq(rdMain.port, "/api/usage/request-details?page=0", auth)).json,
     (await rawReq(rdMain.port, "/api/usage/request-details?page=-1&pageSize=101", auth)).status,
     (await rawReq(rdMain.port, "/api/usage/request-details?pageSize=0", auth)).json,
     (await rawReq(rdMain.port, "/api/usage/request-details?pageSize=0x65", auth)).status],
    [{ error: "Page must be >= 1" }, 400,
     { error: "PageSize must be between 1 and 100" }, 400]);
  check("request-details jalur Rust tanpa fallback + nol notify",
    [fallbackHits, notifyTotals()], [hitsR, notifyR]);
  // Data aneh yang dicerminkan persis spread/parseJson JS.
  const weirdOk = [
    ["rdw1", "bukan-json"], ["rdw2", '["x","y"]'], ["rdw3", '"ab"'],
    ["rdw4", "42"], ["rdw5", "null"],
    ["rdw6", '{"b":1,"2":2,"b":5,"__proto__":{"x":1},"request":"isi"}'],
  ];
  weirdOk.forEach(([id, data], i) => insRd.run(id,
    `2026-12-19T0${i}:00:00.000Z`, "ag", "model-a", "c1", "success", data));
  check("request-details data aneh cermin spread/parseJson persis referensi",
    (await rawReq(rdMain.port,
      "/api/usage/request-details?pageSize=100", auth)).json,
    refDetails({ pageSize: "100" }));
  db.exec("DELETE FROM requestDetails WHERE id LIKE 'rdw%'");
  // Tanggal di luar subset kanonis = fallback Node.
  for (const [label, q] of [
    ["longgar", "startDate=12/17/2026"],
    ["tanpa-zona", "startDate=2026-12-17T10:00"],
    ["rollover", "startDate=2026-02-30"],
    ["invalid", "startDate=bukan-tanggal"],
  ]) {
    check(`request-details fallback tanggal ${label}`,
      (await rawReq(rdMain.port,
        `/api/usage/request-details?${q}`, auth)).json?.fallback, true);
  }
  check("request-details fallback page raksasa/digit/filter raksasa",
    [(await rawReq(rdMain.port,
       "/api/usage/request-details?page=1000001", auth)).json?.fallback,
     (await rawReq(rdMain.port,
       "/api/usage/request-details?page=9999999999999999", auth)).json?.fallback,
     (await rawReq(rdMain.port,
       `/api/usage/request-details?provider=${"x".repeat(4001)}`, auth)).json?.fallback,
     (await rawReq(rdMain.port,
       "/api/usage/request-details?provider=%FF", auth)).json?.fallback],
    [true, true, true, true]);
  const weirdRd = [
    ["1e999-payload", '{"request":{"n":1e999}}'],
    ["integer-raksasa", '{"n":9007199254740993}'],
    ["minus-nol", '{"n":-0.0}'],
    ["surrogate", '{"error":"\\ud800"}'],
    ["deep", `{"a":${"[".repeat(101)}1${"]".repeat(101)}}`],
    ["string-astral", '"😀"'],
    ["data-raksasa", `"${"x".repeat(1024 * 1024)}"`],
  ];
  for (const [label, raw] of weirdRd) {
    insRd.run("rd-weird", "2026-12-20T00:00:00.000Z", "ag", "model-a",
      "c1", "success", raw);
    check(`request-details fallback ${label}`,
      (await rawReq(rdMain.port, "/api/usage/request-details", auth))
        .json?.fallback, true);
    db.exec("DELETE FROM requestDetails WHERE id = 'rd-weird'");
  }
  insRd.run("rd-blob", "2026-12-20T00:00:00.000Z", "ag", "model-a",
    "c1", "success", new Uint8Array([1, 2, 3]));
  check("request-details fallback data BLOB",
    (await rawReq(rdMain.port, "/api/usage/request-details", auth))
      .json?.fallback, true);
  db.exec("DELETE FROM requestDetails WHERE id = 'rd-blob'");
  check("request-details pulih Rust sesudah bentuk normal",
    (await rawReq(rdMain.port, "/api/usage/request-details", auth)).json,
    refDetails());
  for (const [label, p, method] of [
    ["POST", "/api/usage/request-details", "POST"],
    ["kapital", "/API/USAGE/REQUEST-DETAILS", "GET"],
    ["slash", "/api/usage/request-details/", "GET"],
    ["ter-encode", "/api/usage%2Frequest-details", "GET"],
    ["subpath", "/api/usage/request-details/extra", "GET"],
  ]) {
    const r = method === "GET"
      ? await rawReq(rdMain.port, p, auth)
      : await rawReqBody(rdMain.port, p, auth, method, {});
    check(`request-details fallback ${label}`, r.json?.fallback, true);
  }
  const hitsHeadR = fallbackHits;
  const headR = await rawReq(rdMain.port, "/api/usage/request-details", auth, "HEAD");
  check("request-details fallback HEAD (body kosong, hit fallback)",
    [headR.status, fallbackHits], [200, hitsHeadR + 1]);
  const netR = await import("node:net");
  const hitsDupR = fallbackHits;
  const dupR = await new Promise((resolve, reject) => {
    const sock = netR.connect(rdMain.port, "127.0.0.1", () => {
      sock.write(`GET /api/usage/request-details HTTP/1.1\r\nHost: 127.0.0.1\r\n` +
        `Cookie: ${auth.cookie}\r\n` +
        `x-yur-public: 1\r\nx-yur-public: 1\r\nConnection: close\r\n\r\n`);
    });
    let buf = "";
    const timer = setTimeout(() => { sock.destroy(); resolve(buf); }, 5000);
    sock.on("data", (c) => buf += c);
    sock.on("end", () => { clearTimeout(timer); resolve(buf); });
    sock.on("error", (e) => { clearTimeout(timer); reject(e); });
  });
  check("request-details fallback header x-yur-public ganda",
    [dupR.includes("200"), fallbackHits], [true, hitsDupR + 1]);
  const hitsExp = fallbackHits;
  check("request-details export tidak didaftarkan (404, nol fallback)",
    [(await rawReq(rdMain.port,
       "/api/usage/export?source=request-details&format=json", auth)).status,
     fallbackHits],
    [404, hitsExp]);
  setSettings({ requireLogin: false });
  check("request-details requireLogin=false lokal 200 + origin asing 401",
    [(await rawReq(rdMain.port, "/api/usage/request-details",
       { host: `127.0.0.1:${rdMain.port}` })).status,
     (await rawReq(rdMain.port, "/api/usage/request-details",
       { origin: "https://evil.example" })).status],
    [200, 401]);
  setSettings({ password: "$2a$hash" });
  // Fallback persis: 4 tanggal + 4 raksasa/FFFD + 7 data
  // aneh + 1 BLOB + 5 method/varian + 1 HEAD + 1 header.
  check("request-details fallback hanya kasus yang dirancang",
    fallbackHits, hitsR + 23);
} finally { rdMain.child.kill(); }
const rdPub = await startSidecar({
  YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
  YUR_PUBLIC_MODE: "1",
});
try {
  const pubHeaders = { "x-yur-public": "1", ...auth };
  check("request-details mode publik 404 guard duluan",
    [(await rawReq(rdPub.port, "/api/usage/request-details", pubHeaders)).status,
     (await rawReq(rdPub.port, "/api/usage/request-details?page=0", pubHeaders)).status],
    [404, 404]);
} finally { rdPub.child.kill(); }
const rdOff = await startSidecar({
  DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
});
try {
  check("request-details flag mati fallback",
    (await rawReq(rdOff.port, "/api/usage/request-details", auth)).json?.fallback,
    true);
} finally { rdOff.child.kill(); }
const rdWrite = await startSidecar({
  YUR_API_RUST: "1", YUR_API_RUST_WRITE: "1", DATA_DIR: dataDir,
  YUR_VERSION: "1.13.4",
});
try {
  const notifyW = notifyTotals();
  check("request-details flag tulis GET Rust nol notify + POST fallback",
    [(await rawReq(rdWrite.port, "/api/usage/request-details", auth)).json,
     (await rawReqBody(rdWrite.port, "/api/usage/request-details",
       auth, "POST", {})).json?.fallback,
     notifyTotals()],
    [refDetails(), true, notifyW]);
  db.exec("DROP TABLE requestDetails");
  check("request-details tabel hilang fallback + page invalid tetap 400",
    [(await rawReq(rdWrite.port, "/api/usage/request-details",
       { "x-9r-cli-token": CLI_TOKEN })).json?.fallback,
     (await rawReq(rdWrite.port, "/api/usage/request-details?page=0",
       { "x-9r-cli-token": CLI_TOKEN })).status],
    [true, 400]);
} finally { rdWrite.child.kill(); }


// ===== Batch API #22: GET/PUT /api/models aman =====
// Katalog statis ter-embed + alias/disabled/custom kv;
// custom selamat/file catalog-sync/bentuk aneh fallback
// Node. Referensi mereplikasi route GET dengan modul
// katalog/caps/thinking JS HIDUP + node:sqlite getAll,
// konstanta diekstrak source supaya drift memerahkan.
const listRouteSrc = fs.readFileSync(
  path.join(repoRoot, "src/app/api/models/route.js"), "utf8");
const listCacheSrc = fs.readFileSync(
  path.join(repoRoot, "src/lib/yur/modelsListCache.js"), "utf8");
const listGuardSrc = fs.readFileSync(
  path.join(repoRoot, "src/dashboardGuard.js"), "utf8");
const catalogOverrideSrc = fs.readFileSync(
  path.join(repoRoot, "open-sse/providers/catalogOverride.js"), "utf8");
check("models-list konstanta source JS (route/cache/guard/katalog)",
  [listRouteSrc.includes("getCachedModelsList()"),
   listRouteSrc.includes("setModelAlias(model, alias)"),
   listRouteSrc.includes('"Alias already in use"'),
   listRouteSrc.includes('"Model and alias required"'),
   listRouteSrc.includes("clearModelsListCache()"),
   listCacheSrc.includes("const CACHE_TTL_MS = 30_000;"),
   listGuardSrc.includes("MODELS_INVALIDATE_PATH"),
   catalogOverrideSrc.includes('"model-catalog.json"')],
  [true, true, true, true, true, true, true, true]);
const { PROVIDER_MODELS: REF_PROVIDER_MODELS } = await import(
  pathToFileURL(path.join(repoRoot, "open-sse/config/providerModels.js")));
const { default: REF_REGISTRY } = await import(
  pathToFileURL(path.join(repoRoot, "open-sse/providers/registry/index.js")));
const { getCapabilitiesForModel: refCaps } = await import(
  pathToFileURL(path.join(repoRoot, "open-sse/providers/capabilities.js")));
const { getThinkingLevels: refThinking } = await import(
  pathToFileURL(path.join(repoRoot, "open-sse/providers/thinkingLevels.js")));
const REF_AI_PROVIDERS = {};
for (const cat of ["free", "freeTier", "oauth", "apikey", "webCookie"]) {
  for (const r of REF_REGISTRY.filter((x) => x.category === cat)) {
    REF_AI_PROVIDERS[r.id] = { id: r.id, alias: r.uiAlias || r.alias };
  }
}
const refProviderAlias = (p) => REF_AI_PROVIDERS[p]?.alias || p;
const REF_ALIAS_TO_ID = Object.values(REF_AI_PROVIDERS).reduce((acc, p) => {
  acc[p.alias] = p.id;
  return acc;
}, {});
const REF_AI_MODELS = Object.entries(REF_PROVIDER_MODELS).flatMap(([alias, models]) =>
  models.map((m) => ({ provider: alias, model: m.id, name: m.name,
    ...((m.kind || m.type) ? { kind: m.kind || m.type } : {}) })));
function refKvAll(scope, fallback = null) {
  const out = {};
  for (const r of db.prepare(
    "SELECT key, value FROM kv WHERE scope = ?").all(scope)) {
    try { out[r.key] = JSON.parse(r.value); } catch { out[r.key] = fallback; }
  }
  return out;
}
function refModelsList() {
  const modelAliases = refKvAll("modelAliases");
  const disabled = {};
  for (const r of db.prepare(
    "SELECT key, value FROM kv WHERE scope = ?").all("disabledModels")) {
    try { disabled[r.key] = JSON.parse(r.value); } catch { disabled[r.key] = []; }
  }
  const models = REF_AI_MODELS
    .filter((m) => {
      const alias = refProviderAlias(m.provider) || m.provider;
      const list = disabled[alias] || disabled[m.provider] || [];
      return !list.includes(m.model);
    })
    .map((m) => {
      const fullModel = `${m.provider}/${m.model}`;
      const providerAlias = refProviderAlias(m.provider) || m.provider;
      const routedModel = `${providerAlias}/${m.model}`;
      const c = refCaps(m.provider, m.model);
      const thinkingLevels = refThinking(m.provider, m.model);
      return {
        ...m,
        fullModel,
        routedModel,
        alias: modelAliases[fullModel] || m.model,
        ...(Array.isArray(thinkingLevels) && thinkingLevels.length > 0
          ? { thinking_levels: thinkingLevels } : {}),
        caps: {
          vision: c.vision, pdf: c.pdf, audioInput: c.audioInput,
          videoInput: c.videoInput, search: c.search,
          reasoning: c.reasoning, contextWindow: c.contextWindow,
          maxOutput: c.maxOutput,
        },
      };
    });
  const seenFull = new Set(models.map((m) => m.fullModel));
  const seenRouted = new Set(models.map((m) => m.routedModel));
  const customModels = Object.values(refKvAll("customModels")).filter((m) => {
    if (!m?.id || (m.kind || m.type || "llm") !== "llm") return false;
    if (seenRouted.has(`${m.providerAlias}/${m.id}`)) return false;
    return !seenFull.has(`${m.providerAlias}/${m.id}`);
  });
  for (const m of customModels) {
    const fullModel = `${m.providerAlias}/${m.id}`;
    const providerId = REF_ALIAS_TO_ID[m.providerAlias] || m.providerAlias;
    const c = refCaps(providerId, m.id);
    const thinkingLevels = refThinking(providerId, m.id);
    models.push({
      provider: m.providerAlias,
      model: m.id,
      name: m.name || m.id,
      fullModel,
      routedModel: fullModel,
      alias: modelAliases[fullModel] || m.id,
      ...(Array.isArray(thinkingLevels) && thinkingLevels.length > 0
        ? { thinking_levels: thinkingLevels } : {}),
      caps: {
        vision: c.vision, pdf: c.pdf, audioInput: c.audioInput,
        videoInput: c.videoInput, search: c.search,
        reasoning: c.reasoning, contextWindow: c.contextWindow,
        maxOutput: c.maxOutput,
        ...(m.caps || {}),
      },
    });
  }
  return { models };
}
// kv di-drop batch #20: buat ulang + sesi.
db.exec(`CREATE TABLE IF NOT EXISTS kv (scope TEXT NOT NULL,
  key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (scope, key));
  INSERT OR REPLACE INTO kv VALUES ('yur', 'sessionVersion', '3');
  INSERT OR REPLACE INTO kv VALUES
    ('yur', 'revokedSessions', '{"jti-revoked": 9999999999}');`);
db.exec("DELETE FROM kv WHERE scope IN ('modelAliases','disabledModels','customModels')");
setSettings({ password: "$2a$hash" });
const insKv22 = db.prepare(
  "INSERT INTO kv (scope, key, value) VALUES (?, ?, ?)");
const refFirst = REF_AI_MODELS[0];
const refFirstFull = `${refFirst.provider}/${refFirst.model}`;
const refDiff = REF_AI_MODELS.find(
  (m) => refProviderAlias(m.provider) !== m.provider);
const refDiffPa = refProviderAlias(refDiff.provider);
const listMain = await startSidecar({
  HOME: tmp,
  YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
});
try {
  const hitsL = fallbackHits;
  const notifyL = notifyTotals();
  const emptyL = await rawReq(listMain.port, "/api/models", auth);
  check("models-list GET kosong status+vary+persis referensi hidup",
    [emptyL.status, emptyL.headers.vary, emptyL.json],
    [200, "Origin", refModelsList()]);
  check("models-list GET query diabaikan persis referensi",
    (await rawReq(listMain.port, "/api/models?x=1&providerAlias=ag", auth)).json,
    refModelsList());
  insKv22.run("modelAliases", refFirstFull, '"alias-saya"');
  insKv22.run("modelAliases", "asing/model", "123");
  insKv22.run("disabledModels", "asing", '"teks"');
  check("models-list alias relevan + baris asing aneh persis referensi",
    (await rawReq(listMain.port, "/api/models", auth)).json,
    refModelsList());
  // Disabled: [] di providerAlias (truthy) mengalahkan
  // daftar provider; null lanjut ke provider.
  insKv22.run("disabledModels", refDiffPa, "[]");
  insKv22.run("disabledModels", refDiff.provider,
    JSON.stringify([refDiff.model]));
  check("models-list disabled [] alias menang persis referensi",
    (await rawReq(listMain.port, "/api/models", auth)).json,
    refModelsList());
  db.prepare("UPDATE kv SET value = 'null' WHERE scope='disabledModels' AND key=?")
    .run(refDiffPa);
  check("models-list disabled null alias lanjut provider persis referensi",
    (await rawReq(listMain.port, "/api/models", auth)).json,
    refModelsList());
  db.exec("DELETE FROM kv WHERE scope = 'disabledModels'");
  insKv22.run("disabledModels", refFirst.provider, "bukan-json");
  insKv22.run("customModels", "x|y|tts",
    '{"providerAlias":"x","id":"y","type":"tts"}');
  insKv22.run("customModels", "x||llm", '{"providerAlias":"x"}');
  insKv22.run("customModels", "bukan-objek", '"teks"');
  insKv22.run("customModels", "rusak", "bukan-json");
  insKv22.run("customModels", "shadow-routed", JSON.stringify({
    providerAlias: refProviderAlias(refFirst.provider), id: refFirst.model }));
  insKv22.run("customModels", "shadow-full", JSON.stringify({
    providerAlias: refFirst.provider, id: refFirst.model, kind: "llm" }));
  check("models-list disabled invalid + custom terbuang persis referensi",
    (await rawReq(listMain.port, "/api/models", auth)).json,
    refModelsList());
  check("models-list CLI token 200 + anon 401 guard duluan",
    [(await rawReq(listMain.port, "/api/models",
       { "x-9r-cli-token": CLI_TOKEN })).status,
     (await rawReq(listMain.port, "/api/models", {})).status],
    [200, 401]);
  check("models-list jalur Rust tanpa fallback + nol notify",
    [fallbackHits, notifyTotals()], [hitsL, notifyL]);
  // Fallback yang dirancang: custom selamat/angka,
  // alias relevan truthy bukan string, disabled
  // relevan string, __proto__, file catalog-sync.
  const fallbackCases22 = [
    ["custom selamat", () => insKv22.run("customModels", "x|baru|llm",
      '{"providerAlias":"x","id":"baru"}'),
     () => db.exec("DELETE FROM kv WHERE scope='customModels' AND key='x|baru|llm'")],
    ["custom id angka", () => insKv22.run("customModels", "x|123|llm",
      '{"providerAlias":"x","id":123}'),
     () => db.exec("DELETE FROM kv WHERE scope='customModels' AND key='x|123|llm'")],
    ["alias relevan 123", () => db.prepare(
      "UPDATE kv SET value='123' WHERE scope='modelAliases' AND key=?").run(refFirstFull),
     () => db.prepare(
      "UPDATE kv SET value='\"alias-saya\"' WHERE scope='modelAliases' AND key=?").run(refFirstFull)],
    ["disabled relevan teks", () => db.prepare(
      "UPDATE kv SET value='\"teks\"' WHERE scope='disabledModels' AND key=?").run(refFirst.provider),
     () => db.prepare(
      "UPDATE kv SET value='bukan-json' WHERE scope='disabledModels' AND key=?").run(refFirst.provider)],
    ["proto alias", () => insKv22.run("modelAliases", "__proto__", '{"x":1}'),
     () => db.exec("DELETE FROM kv WHERE scope='modelAliases' AND key='__proto__'")],
    ["file catalog-sync", () => fs.writeFileSync(
      path.join(dataDir, "model-catalog.json"), '{"models":{},"providers":{}}'),
     () => fs.rmSync(path.join(dataDir, "model-catalog.json"), { force: true })],
  ];
  for (const [label, setup, teardown] of fallbackCases22) {
    setup();
    check(`models-list fallback ${label}`,
      (await rawReq(listMain.port, "/api/models", auth)).json?.fallback, true);
    teardown();
  }
  check("models-list pulih Rust sesudah bentuk normal",
    (await rawReq(listMain.port, "/api/models", auth)).json,
    refModelsList());
  for (const [label, p, method] of [
    ["POST", "/api/models", "POST"],
    ["kapital", "/API/MODELS", "GET"],
    ["slash", "/api/models/", "GET"],
    ["ter-encode", "/api%2Fmodels", "GET"],
  ]) {
    const r = method === "GET"
      ? await rawReq(listMain.port, p, auth)
      : await rawReqBody(listMain.port, p, auth, method, {});
    check(`models-list fallback ${label}`, r.json?.fallback, true);
  }
  const hitsHeadL = fallbackHits;
  const headL = await rawReq(listMain.port, "/api/models", auth, "HEAD");
  check("models-list fallback HEAD (body kosong, hit fallback)",
    [headL.status, fallbackHits], [200, hitsHeadL + 1]);
  const netL = await import("node:net");
  const hitsDupL = fallbackHits;
  const dupL = await new Promise((resolve, reject) => {
    const sock = netL.connect(listMain.port, "127.0.0.1", () => {
      sock.write(`GET /api/models HTTP/1.1\r\nHost: 127.0.0.1\r\n` +
        `Cookie: ${auth.cookie}\r\n` +
        `x-yur-public: 1\r\nx-yur-public: 1\r\nConnection: close\r\n\r\n`);
    });
    let buf = "";
    const timer = setTimeout(() => { sock.destroy(); resolve(buf); }, 5000);
    sock.on("data", (c) => buf += c);
    sock.on("end", () => { clearTimeout(timer); resolve(buf); });
    sock.on("error", (e) => { clearTimeout(timer); reject(e); });
  });
  check("models-list fallback header x-yur-public ganda",
    [dupL.includes("200"), fallbackHits], [true, hitsDupL + 1]);
  const hitsExtraL = fallbackHits;
  check("models-list subpath tak dikenal 404 sidecar nol fallback",
    [(await rawReq(listMain.port, "/api/models/extra", auth)).status,
     fallbackHits],
    [404, hitsExtraL]);
  setSettings({ requireLogin: false });
  check("models-list requireLogin=false lokal 200 + origin asing 401",
    [(await rawReq(listMain.port, "/api/models",
       { host: `127.0.0.1:${listMain.port}` })).status,
     (await rawReq(listMain.port, "/api/models",
       { origin: "https://evil.example" })).status],
    [200, 401]);
  setSettings({ password: "$2a$hash" });
  // Fallback persis: 6 bentuk + 4 method/varian + HEAD
  // + header ganda.
  check("models-list fallback hanya kasus yang dirancang",
    fallbackHits, hitsL + 12);
} finally { listMain.child.kill(); }
const listPub = await startSidecar({
  HOME: tmp,
  YUR_API_RUST: "1", YUR_API_RUST_WRITE: "1", DATA_DIR: dataDir,
  YUR_VERSION: "1.13.4", YUR_PUBLIC_MODE: "1",
  YUR_INTERNAL_INVALIDATE_TOKEN: INVALIDATE_TOKEN,
});
try {
  const pubHeaders = { "x-yur-public": "1", ...auth };
  check("models-list mode publik GET+PUT 404 guard duluan",
    [(await rawReq(listPub.port, "/api/models", pubHeaders)).status,
     (await rawReqBody(listPub.port, "/api/models", pubHeaders, "PUT",
       { model: refFirstFull, alias: "x" })).status],
    [404, 404]);
} finally { listPub.child.kill(); }
const listOff = await startSidecar({
  HOME: tmp,
  DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
});
try {
  check("models-list flag mati GET+PUT fallback",
    [(await rawReq(listOff.port, "/api/models", auth)).json?.fallback,
     (await rawReqBody(listOff.port, "/api/models", auth, "PUT",
       { model: refFirstFull, alias: "x" })).json?.fallback],
    [true, true]);
} finally { listOff.child.kill(); }
const listWrite = await startSidecar({
  HOME: tmp,
  YUR_API_RUST: "1", YUR_API_RUST_WRITE: "1", DATA_DIR: dataDir,
  YUR_VERSION: "1.13.4",
  YUR_INTERNAL_INVALIDATE_TOKEN: INVALIDATE_TOKEN,
});
try {
  const hitsW = fallbackHits;
  const notifyW = modelsInvalidations.length;
  const put1 = await rawReqBody(listWrite.port, "/api/models", auth, "PUT",
    { model: refFirstFull, alias: "alias-baru" });
  check("models-list PUT sukses body+DB key=model+notify sekali",
    [put1.status, put1.json,
     db.prepare("SELECT value FROM kv WHERE scope='modelAliases' AND key=?")
       .get(refFirstFull)?.value,
     modelsInvalidations.length,
     modelsInvalidations.at(-1).token === INVALIDATE_TOKEN,
     modelsInvalidations.at(-1).cookie,
     Object.keys(modelsInvalidations.at(-1).payload),
     modelsInvalidations.at(-1).payload.type],
    [200, { success: true, model: refFirstFull, alias: "alias-baru" },
     '"alias-baru"', notifyW + 1, true, null,
     ["v", "eventId", "type"], "models.updated"]);
  check("models-list GET sesudah PUT segar persis referensi + nol notify",
    [(await rawReq(listWrite.port, "/api/models", auth)).json,
     modelsInvalidations.length],
    [refModelsList(), notifyW + 1]);
  const putSelf = await rawReqBody(listWrite.port, "/api/models", auth, "PUT",
    { model: refFirstFull, alias: "alias-baru" });
  const putDup = await rawReqBody(listWrite.port, "/api/models", auth, "PUT",
    { model: "prov/lain", alias: "alias-baru" });
  check("models-list PUT timpa sendiri 200 + duplikat 400 tanpa tulis",
    [putSelf.status, putDup.status, putDup.json,
     db.prepare("SELECT COUNT(*) AS n FROM kv WHERE scope='modelAliases' AND key='prov/lain'")
       .get().n,
     modelsInvalidations.length],
    [200, 400, { error: "Alias already in use" }, 0, notifyW + 2]);
  const missingStatuses = [];
  for (const body of [{}, { model: refFirstFull },
      { model: "", alias: "a" }, { model: 123, alias: "" },
      { model: null, alias: false }]) {
    const r = await rawReqBody(listWrite.port, "/api/models", auth, "PUT", body);
    missingStatuses.push([r.status, r.json?.error]);
  }
  const rusak = await rawReqBody(listWrite.port, "/api/models", auth, "PUT", "{rusak");
  check("models-list PUT missing 400 + rusak 500 tanpa notify",
    [missingStatuses, rusak.status, rusak.json,
     modelsInvalidations.length],
    [Array(5).fill([400, "Model and alias required"]),
     500, { error: "Failed to update alias" }, notifyW + 2]);
  for (const [label, body] of [
    ["kunci asing", { model: refFirstFull, alias: "a", asing: 1 }],
    ["model proto", { model: "__proto__", alias: "a" }],
    ["model angka", { model: 123, alias: "a" }],
    ["alias angka", { model: refFirstFull, alias: 123 }],
  ]) {
    check(`models-list PUT fallback ${label}`,
      (await rawReqBody(listWrite.port, "/api/models", auth, "PUT", body))
        .json?.fallback, true);
  }
  const csrf = await rawReqBody(listWrite.port, "/api/models",
    { ...auth, origin: "https://evil.example" }, "PUT",
    { model: refFirstFull, alias: "csrf" });
  const anonPut = await rawReqBody(listWrite.port, "/api/models", {}, "PUT",
    { model: refFirstFull, alias: "anon" });
  const cliPut = await rawReqBody(listWrite.port, "/api/models",
    { "x-9r-cli-token": CLI_TOKEN }, "PUT",
    { model: refFirstFull, alias: "alias-cli" });
  check("models-list PUT CSRF 403 + anon 401 + CLI token 200",
    [csrf.status, anonPut.status, cliPut.status, cliPut.json,
     modelsInvalidations.length],
    [403, 401, 200,
     { success: true, model: refFirstFull, alias: "alias-cli" },
     notifyW + 3]);
  check("models-list PUT fallback hanya 4 bentuk yang dirancang",
    fallbackHits, hitsW + 4);
} finally { listWrite.child.kill(); }
const listNoToken = await startSidecar({
  HOME: tmp,
  YUR_API_RUST: "1", YUR_API_RUST_WRITE: "1", DATA_DIR: dataDir,
  YUR_VERSION: "1.13.4",
});
try {
  check("models-list PUT tanpa token fallback + GET tetap Rust",
    [(await rawReqBody(listNoToken.port, "/api/models", auth, "PUT",
       { model: refFirstFull, alias: "x" })).json?.fallback,
     (await rawReq(listNoToken.port, "/api/models", auth)).json],
    [true, refModelsList()]);
} finally { listNoToken.child.kill(); }


// ===== Batch API #23: usage stats/history via kanal state Node =====
// GET /api/usage/stats + /api/usage/history
// (getUsageStats: agregasi DB + pending/errorProvider
// in-memory Node lewat kanal state internal). Konstanta
// diekstrak source JS hidup; referensi mereplikasi
// getUsageStats dengan Date/node:sqlite/crypto hidup di
// zona yang sama dengan TZ sidecar + payload state mock.
const statsRouteSrc = fs.readFileSync(
  path.join(repoRoot, "src/app/api/usage/stats/route.js"), "utf8");
const historyRouteSrc = fs.readFileSync(
  path.join(repoRoot, "src/app/api/usage/history/route.js"), "utf8");
const usageQuerySrc = fs.readFileSync(
  path.join(repoRoot, "src/app/api/usage/usageQuery.js"), "utf8");
const keysRouteSrc = fs.readFileSync(
  path.join(repoRoot, "src/app/api/usage/keys/route.js"), "utf8");
const usageStateSrc = fs.readFileSync(
  path.join(repoRoot, "src/lib/yur/usageState.js"), "utf8");
const apiKeysRepoSrc23 = fs.readFileSync(
  path.join(repoRoot, "src/lib/db/repos/apiKeysRepo.js"), "utf8");
check("stats/history/keys konstanta source JS (route/query/repo/state)",
  [usageQuerySrc.includes(
     'const VALID_PERIODS = new Set(["today", "24h", "7d", "30d", "60d", "all"]);'),
   usageQuerySrc.includes('const period = params.get("period") || "7d";'),
   usageQuerySrc.includes('{ error: "Invalid period" }'),
   usageQuerySrc.includes('{ error: "Invalid keyId" }'),
   statsRouteSrc.includes("const { period, keyId, error } = parseUsageQuery(request);"),
   statsRouteSrc.includes('{ error: "Unknown keyId" }'),
   statsRouteSrc.includes("const stats = await getUsageStats(period, keyId);"),
   keysRouteSrc.includes("const result = await getKeyUsage(period, keyId);"),
   keysRouteSrc.includes('{ error: "Unknown keyId" }'),
   historyRouteSrc.includes("const stats = await getUsageStats();"),
   chartRepoSrc.includes('export function usageStart(period)'),
   chartRepoSrc.includes('export async function getKeyUsage(period = "7d", keyId = null)'),
   chartRepoSrc.includes('export async function getUsageStats(period = "all", keyId = null)'),
   chartRepoSrc.includes("const pending = selected ? { byAccount: {}, byModel: {} } : pendingRequests;"),
   chartRepoSrc.includes("pending: pending,"),
   chartRepoSrc.includes(
     "errorProvider: !selected && (Date.now() - lastErrorProvider.ts < 10000) ? lastErrorProvider.provider : \"\","),
   chartRepoSrc.includes(
     'SELECT timestamp, provider, model, tokens, status FROM usageHistory ${selected ? "WHERE apiKey = ?" : ""} ORDER BY id DESC LIMIT 100'),
   chartRepoSrc.includes(
     'SELECT timestamp, promptTokens, completionTokens, cost FROM usageHistory WHERE timestamp >= ? AND timestamp <= ? ${selected ? "AND apiKey = ?" : ""}'),
   chartRepoSrc.includes("const useDailySummary = !selected && period !== \"24h\" && period !== \"today\";"),
   chartRepoSrc.includes("export function getUsageStateSnapshot"),
   // rowToKey selalu key:null -> apiKeyMap JS selalu
   // kosong; Rust tidak menyentuh tabel apiKeys.
   apiKeysRepoSrc23.includes("    key: null,"),
   apiKeysRepoSrc23.includes("export function apiKeyUsageHash(row)"),
   apiKeysRepoSrc23.includes("export async function getApiKeyUsageTargets()"),
   usageStateSrc.includes('export const USAGE_STATE_PATH = "/api/yur/internal/usage-state";'),
   usageStateSrc.includes("process.env.YUR_INTERNAL_STATE_TOKEN")],
  Array(25).fill(true));
db.exec(`
CREATE TABLE usageHistory (id INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp TEXT, provider TEXT, model TEXT, connectionId TEXT,
  apiKey TEXT, endpoint TEXT, promptTokens INTEGER DEFAULT 0,
  completionTokens INTEGER DEFAULT 0, cost REAL DEFAULT 0,
  status TEXT, tokens TEXT, meta TEXT);
CREATE TABLE usageDaily (dateKey TEXT PRIMARY KEY, data TEXT NOT NULL);
DELETE FROM providerConnections;
DELETE FROM providerNodes;
INSERT INTO providerConnections (id, provider, authType, name, email, priority, isActive, data, createdAt, updatedAt) VALUES
  ('conn-a','openai',NULL,'Akun A','a@example.com',2,1,'{}','2026-12-17T01:00:00.000Z','2026-12-17T01:00:00.000Z'),
  ('conn-b','n1',NULL,NULL,'b@example.com',1,1,'{}','2026-12-17T01:00:00.000Z','2026-12-17T01:00:00.000Z'),
  ('conn-c','anthropic',NULL,'','',NULL,1,'{}','2026-12-17T01:00:00.000Z','2026-12-17T01:00:00.000Z');
INSERT INTO providerNodes VALUES
  ('n1','openai-compatible','Node Satu','{}','2026-12-17T01:00:00.000Z','2026-12-17T01:00:00.000Z'),
  ('n2','anthropic-compatible','','{}','2026-12-17T01:00:00.000Z','2026-12-17T01:00:00.000Z');`);
function refStats(period, tz) {
  const parseJson = (str, fb) => {
    if (str == null) return fb;
    if (typeof str !== "string") return str;
    try { return JSON.parse(str); } catch { return fb; }
  };
  const maskApiKey = (key) => {
    if (!key || typeof key !== "string") return null;
    const trimmed = key.trim();
    if (trimmed.length <= 12) return trimmed.charAt(0) + "***";
    return trimmed.slice(0, 8) + "***" + trimmed.slice(-4);
  };
  const bucketKey = (apiKey, model, provider) =>
    `${createHash("sha256").update(String(apiKey)).digest("hex").slice(0, 16)}|${model}|${provider || "unknown"}`;
  const conns = db.prepare(
    "SELECT id, name, email, priority FROM providerConnections").all();
  conns.sort((a, b) => (a.priority || 999) - (b.priority || 999));
  const connectionMap = {};
  for (const c of conns) connectionMap[c.id] = c.name || c.email || c.id;
  const providerNodeNameMap = {};
  for (const n of db.prepare("SELECT id, name FROM providerNodes").all()) {
    if (n.id && n.name) providerNodeNameMap[n.id] = n.name;
  }
  const recentRows = db.prepare(
    `SELECT timestamp, provider, model, tokens, status
     FROM usageHistory ORDER BY id DESC LIMIT 100`).all();
  const seen = new Set();
  const recentRequests = recentRows
    .map((r) => {
      const t = parseJson(r.tokens, {}) || {};
      return {
        timestamp: r.timestamp, model: r.model, provider: r.provider || "",
        promptTokens: t.prompt_tokens || t.input_tokens || 0,
        completionTokens: t.completion_tokens || t.output_tokens || 0,
        cachedTokens: t.cached_tokens || t.cache_read_input_tokens || 0,
        status: r.status || "ok",
      };
    })
    .filter((e) => {
      if (e.promptTokens === 0 && e.completionTokens === 0) return false;
      const minute = e.timestamp ? e.timestamp.slice(0, 16) : "";
      const key = `${e.model}|${e.provider}|${e.promptTokens}|${e.completionTokens}|${minute}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 20);
  const pending = structuredClone(usageStatePayload.pending);
  const stats = {
    totalRequests: 0,
    totalPromptTokens: 0, totalCompletionTokens: 0, totalCachedTokens: 0, totalCost: 0,
    byProvider: {}, byModel: {}, byAccount: {}, byApiKey: {}, byEndpoint: {},
    last10Minutes: [],
    pending,
    activeRequests: [],
    recentRequests,
    errorProvider: usageStatePayload.errorProvider,
  };
  for (const [connectionId, models] of Object.entries(pending.byAccount)) {
    for (const [modelKey, count] of Object.entries(models)) {
      if (count > 0) {
        const accountName = connectionMap[connectionId] || `Account ${connectionId.slice(0, 8)}...`;
        const match = modelKey.match(/^(.*) \((.*)\)$/);
        stats.activeRequests.push({
          model: match ? match[1] : modelKey,
          provider: match ? match[2] : "unknown",
          account: accountName, count,
        });
      }
    }
  }
  const now = new Date();
  const currentMinuteStart = new Date(Math.floor(now.getTime() / 60000) * 60000);
  const tenMinutesAgo = new Date(currentMinuteStart.getTime() - 9 * 60 * 1000);
  const bucketMap = {};
  for (let i = 0; i < 10; i++) {
    const ts = currentMinuteStart.getTime() - (9 - i) * 60 * 1000;
    bucketMap[ts] = { requests: 0, promptTokens: 0, completionTokens: 0, cost: 0 };
    stats.last10Minutes.push(bucketMap[ts]);
  }
  for (const r of db.prepare(
    `SELECT timestamp, promptTokens, completionTokens, cost
     FROM usageHistory WHERE timestamp >= ? AND timestamp <= ?`)
    .all(tenMinutesAgo.toISOString(), now.toISOString())) {
    const minuteStart = Math.floor(new Date(r.timestamp).getTime() / 60000) * 60000;
    if (bucketMap[minuteStart]) {
      bucketMap[minuteStart].requests++;
      bucketMap[minuteStart].promptTokens += r.promptTokens || 0;
      bucketMap[minuteStart].completionTokens += r.completionTokens || 0;
      bucketMap[minuteStart].cost += r.cost || 0;
    }
  }
  const useDailySummary = period !== "24h" && period !== "today";
  if (useDailySummary) {
    const periodDays = { "7d": 7, "30d": 30, "60d": 60 };
    const maxDays = periodDays[period] || null;
    let dayRows;
    if (maxDays == null) {
      dayRows = db.prepare(
        "SELECT dateKey, data FROM usageDaily ORDER BY dateKey ASC").all();
    } else {
      const p = zonedParts(Date.now(), tz);
      const cutoffKey = dateKeyFmt(civilAdd(p.year, p.month, p.day, -maxDays + 1));
      dayRows = db.prepare(
        "SELECT dateKey, data FROM usageDaily WHERE dateKey >= ? ORDER BY dateKey ASC")
        .all(cutoffKey);
    }
    for (const dr of dayRows) {
      const dateKey = dr.dateKey;
      const day = parseJson(dr.data, {});
      stats.totalPromptTokens += day.promptTokens || 0;
      stats.totalCompletionTokens += day.completionTokens || 0;
      stats.totalCachedTokens += day.cachedTokens || 0;
      stats.totalCost += day.cost || 0;
      for (const [prov, p] of Object.entries(day.byProvider || {})) {
        if (!stats.byProvider[prov]) stats.byProvider[prov] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0 };
        stats.byProvider[prov].requests += p.requests || 0;
        stats.byProvider[prov].promptTokens += p.promptTokens || 0;
        stats.byProvider[prov].completionTokens += p.completionTokens || 0;
        stats.byProvider[prov].cachedTokens += p.cachedTokens || 0;
        stats.byProvider[prov].cost += p.cost || 0;
      }
      for (const [mk, m] of Object.entries(day.byModel || {})) {
        const rawModel = m.rawModel || mk.split("|")[0];
        const provider = m.provider || mk.split("|")[1] || "";
        const statsKey = provider ? `${rawModel} (${provider})` : rawModel;
        const providerDisplayName = providerNodeNameMap[provider] || provider;
        if (!stats.byModel[statsKey]) {
          stats.byModel[statsKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, rawModel, provider: providerDisplayName, lastUsed: dateKey };
        }
        stats.byModel[statsKey].requests += m.requests || 0;
        stats.byModel[statsKey].promptTokens += m.promptTokens || 0;
        stats.byModel[statsKey].completionTokens += m.completionTokens || 0;
        stats.byModel[statsKey].cachedTokens += m.cachedTokens || 0;
        stats.byModel[statsKey].cost += m.cost || 0;
        if (dateKey > (stats.byModel[statsKey].lastUsed || "")) stats.byModel[statsKey].lastUsed = dateKey;
      }
      for (const [connId, a] of Object.entries(day.byAccount || {})) {
        const accountName = connectionMap[connId] || `Account ${connId.slice(0, 8)}...`;
        const rawModel = a.rawModel || "";
        const provider = a.provider || "";
        const providerDisplayName = providerNodeNameMap[provider] || provider;
        const accountKey = `${rawModel} (${provider} - ${accountName})`;
        if (!stats.byAccount[accountKey]) {
          stats.byAccount[accountKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, rawModel, provider: providerDisplayName, connectionId: connId, accountName, lastUsed: dateKey };
        }
        stats.byAccount[accountKey].requests += a.requests || 0;
        stats.byAccount[accountKey].promptTokens += a.promptTokens || 0;
        stats.byAccount[accountKey].completionTokens += a.completionTokens || 0;
        stats.byAccount[accountKey].cachedTokens += a.cachedTokens || 0;
        stats.byAccount[accountKey].cost += a.cost || 0;
        if (dateKey > (stats.byAccount[accountKey].lastUsed || "")) stats.byAccount[accountKey].lastUsed = dateKey;
      }
      for (const [, ak] of Object.entries(day.byApiKey || {})) {
        const rawModel = ak.rawModel || "";
        const provider = ak.provider || "";
        const providerDisplayName = providerNodeNameMap[provider] || provider;
        const apiKeyVal = ak.apiKey ? ak.apiKey.trim() : null;
        const apiKeyMasked = maskApiKey(apiKeyVal);
        const keyName = apiKeyVal ? (apiKeyMasked || apiKeyVal.slice(0, 8) + "...") : "Local (No API Key)";
        const apiKeyKey = apiKeyMasked || "local-no-key";
        const bk = apiKeyVal ? bucketKey(apiKeyVal, rawModel, provider) : "local-no-key";
        if (!stats.byApiKey[bk]) {
          stats.byApiKey[bk] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, rawModel, provider: providerDisplayName, apiKeyMasked, keyName, apiKeyKey, lastUsed: dateKey };
        }
        stats.byApiKey[bk].requests += ak.requests || 0;
        stats.byApiKey[bk].promptTokens += ak.promptTokens || 0;
        stats.byApiKey[bk].completionTokens += ak.completionTokens || 0;
        stats.byApiKey[bk].cachedTokens += ak.cachedTokens || 0;
        stats.byApiKey[bk].cost += ak.cost || 0;
        if (dateKey > (stats.byApiKey[bk].lastUsed || "")) stats.byApiKey[bk].lastUsed = dateKey;
      }
      for (const [epKey, ep] of Object.entries(day.byEndpoint || {})) {
        const endpoint = ep.endpoint || epKey.split("|")[0] || "Unknown";
        const rawModel = ep.rawModel || "";
        const provider = ep.provider || "";
        const providerDisplayName = providerNodeNameMap[provider] || provider;
        if (!stats.byEndpoint[epKey]) {
          stats.byEndpoint[epKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, endpoint, rawModel, provider: providerDisplayName, lastUsed: dateKey };
        }
        stats.byEndpoint[epKey].requests += ep.requests || 0;
        stats.byEndpoint[epKey].promptTokens += ep.promptTokens || 0;
        stats.byEndpoint[epKey].completionTokens += ep.completionTokens || 0;
        stats.byEndpoint[epKey].cachedTokens += ep.cachedTokens || 0;
        stats.byEndpoint[epKey].cost += ep.cost || 0;
        if (dateKey > (stats.byEndpoint[epKey].lastUsed || "")) stats.byEndpoint[epKey].lastUsed = dateKey;
      }
    }
    const overlayCutoff = Math.max(
      maxDays ? Date.now() - maxDays * 86400000 : 0,
      Date.now() - 2 * 86400000);
    for (const e of db.prepare(
      `SELECT timestamp, provider, model, connectionId, apiKey, endpoint
       FROM usageHistory WHERE timestamp >= ?`)
      .all(new Date(overlayCutoff).toISOString())) {
      const ts = e.timestamp;
      const modelKey = e.provider ? `${e.model} (${e.provider})` : e.model;
      if (stats.byModel[modelKey] && new Date(ts) > new Date(stats.byModel[modelKey].lastUsed)) stats.byModel[modelKey].lastUsed = ts;
      if (e.connectionId) {
        const accountName = connectionMap[e.connectionId] || `Account ${e.connectionId.slice(0, 8)}...`;
        const accountKey = `${e.model} (${e.provider} - ${accountName})`;
        if (stats.byAccount[accountKey] && new Date(ts) > new Date(stats.byAccount[accountKey].lastUsed)) stats.byAccount[accountKey].lastUsed = ts;
      }
      const akKey = (e.apiKey && typeof e.apiKey === "string")
        ? bucketKey(e.apiKey, e.model, e.provider) : "local-no-key";
      if (stats.byApiKey[akKey] && new Date(ts) > new Date(stats.byApiKey[akKey].lastUsed)) stats.byApiKey[akKey].lastUsed = ts;
      const endpoint = e.endpoint || "Unknown";
      const endpointKey = `${endpoint}|${e.model}|${e.provider || "unknown"}`;
      if (stats.byEndpoint[endpointKey] && new Date(ts) > new Date(stats.byEndpoint[endpointKey].lastUsed)) stats.byEndpoint[endpointKey].lastUsed = ts;
    }
  } else {
    let cutoff;
    if (period === "today") {
      const p = zonedParts(Date.now(), tz);
      cutoff = new Date(zonedMidnightMs(p.year, p.month, p.day, tz)).toISOString();
    } else {
      cutoff = new Date(Date.now() - 86400000).toISOString();
    }
    for (const r of db.prepare(
      `SELECT timestamp, provider, model, connectionId, apiKey, endpoint,
              promptTokens, completionTokens, cost, tokens
       FROM usageHistory WHERE timestamp >= ?`).all(cutoff)) {
      const tokens = parseJson(r.tokens, {}) || {};
      const promptTokens = tokens.prompt_tokens || tokens.input_tokens || r.promptTokens || 0;
      const completionTokens = tokens.completion_tokens || tokens.output_tokens || r.completionTokens || 0;
      const cachedTokens = tokens.cached_tokens || tokens.cache_read_input_tokens || 0;
      const entryCost = r.cost || 0;
      const providerDisplayName = providerNodeNameMap[r.provider] || r.provider;
      stats.totalPromptTokens += promptTokens;
      stats.totalCompletionTokens += completionTokens;
      stats.totalCachedTokens += cachedTokens;
      stats.totalCost += entryCost;
      if (!stats.byProvider[r.provider]) stats.byProvider[r.provider] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0 };
      stats.byProvider[r.provider].requests++;
      stats.byProvider[r.provider].promptTokens += promptTokens;
      stats.byProvider[r.provider].completionTokens += completionTokens;
      stats.byProvider[r.provider].cachedTokens += cachedTokens;
      stats.byProvider[r.provider].cost += entryCost;
      const modelKey = r.provider ? `${r.model} (${r.provider})` : r.model;
      if (!stats.byModel[modelKey]) {
        stats.byModel[modelKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, rawModel: r.model, provider: providerDisplayName, lastUsed: r.timestamp };
      }
      stats.byModel[modelKey].requests++;
      stats.byModel[modelKey].promptTokens += promptTokens;
      stats.byModel[modelKey].completionTokens += completionTokens;
      stats.byModel[modelKey].cachedTokens += cachedTokens;
      stats.byModel[modelKey].cost += entryCost;
      if (new Date(r.timestamp) > new Date(stats.byModel[modelKey].lastUsed)) stats.byModel[modelKey].lastUsed = r.timestamp;
      if (r.connectionId) {
        const accountName = connectionMap[r.connectionId] || `Account ${r.connectionId.slice(0, 8)}...`;
        const accountKey = `${r.model} (${r.provider} - ${accountName})`;
        if (!stats.byAccount[accountKey]) {
          stats.byAccount[accountKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, rawModel: r.model, provider: providerDisplayName, connectionId: r.connectionId, accountName, lastUsed: r.timestamp };
        }
        stats.byAccount[accountKey].requests++;
        stats.byAccount[accountKey].promptTokens += promptTokens;
        stats.byAccount[accountKey].completionTokens += completionTokens;
        stats.byAccount[accountKey].cachedTokens += cachedTokens;
        stats.byAccount[accountKey].cost += entryCost;
        if (new Date(r.timestamp) > new Date(stats.byAccount[accountKey].lastUsed)) stats.byAccount[accountKey].lastUsed = r.timestamp;
      }
      if (r.apiKey && typeof r.apiKey === "string") {
        const apiKeyVal = r.apiKey.trim();
        const apiKeyMasked = maskApiKey(apiKeyVal);
        const keyName = apiKeyMasked || r.apiKey.slice(0, 8) + "...";
        const akKey = bucketKey(r.apiKey, r.model, r.provider);
        if (!stats.byApiKey[akKey]) {
          stats.byApiKey[akKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, rawModel: r.model, provider: providerDisplayName, apiKeyMasked, keyName, apiKeyKey: apiKeyMasked, lastUsed: r.timestamp };
        }
        const ake = stats.byApiKey[akKey];
        ake.requests++; ake.promptTokens += promptTokens; ake.completionTokens += completionTokens; ake.cachedTokens += cachedTokens; ake.cost += entryCost;
        if (new Date(r.timestamp) > new Date(ake.lastUsed)) ake.lastUsed = r.timestamp;
      } else {
        if (!stats.byApiKey["local-no-key"]) {
          stats.byApiKey["local-no-key"] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, rawModel: r.model, provider: providerDisplayName, apiKeyMasked: null, keyName: "Local (No API Key)", apiKeyKey: "local-no-key", lastUsed: r.timestamp };
        }
        const ake = stats.byApiKey["local-no-key"];
        ake.requests++; ake.promptTokens += promptTokens; ake.completionTokens += completionTokens; ake.cachedTokens += cachedTokens; ake.cost += entryCost;
        if (new Date(r.timestamp) > new Date(ake.lastUsed)) ake.lastUsed = r.timestamp;
      }
      const endpoint = r.endpoint || "Unknown";
      const epKey = `${endpoint}|${r.model}|${r.provider || "unknown"}`;
      if (!stats.byEndpoint[epKey]) {
        stats.byEndpoint[epKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, endpoint, rawModel: r.model, provider: providerDisplayName, lastUsed: r.timestamp };
      }
      const epe = stats.byEndpoint[epKey];
      epe.requests++; epe.promptTokens += promptTokens; epe.completionTokens += completionTokens; epe.cachedTokens += cachedTokens; epe.cost += entryCost;
      if (new Date(r.timestamp) > new Date(epe.lastUsed)) epe.lastUsed = r.timestamp;
    }
  }
  stats.totalRequests = Object.values(stats.byProvider)
    .reduce((sum, p) => sum + (p.requests || 0), 0);
  return stats;
}
setSettings({ password: "$2a$hash" });
const statsJakarta = await startSidecar({
  YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
  TZ: "Asia/Jakarta", YUR_INTERNAL_STATE_TOKEN: STATE_TOKEN,
});
try {
  const hits23 = fallbackHits;
  const notify23 = notifyTotals();
  const stateHits23 = usageStateHits.length;
  const emptyStats = await rawReq(statsJakarta.port, "/api/usage/stats", auth);
  check("stats kosong status+vary+default 7d persis referensi",
    [emptyStats.status, emptyStats.headers.vary, emptyStats.json],
    [200, "Origin", refStats("7d", "Asia/Jakarta")]);
  check("history kosong = all + query period diabaikan persis referensi",
    [(await rawReq(statsJakarta.port, "/api/usage/history", auth)).json,
     (await rawReq(statsJakarta.port, "/api/usage/history?period=xxx", auth)).json,
     (await rawReq(statsJakarta.port, "/api/usage/stats?period=today", auth)).json],
    [refStats("all", "Asia/Jakarta"), refStats("all", "Asia/Jakarta"),
     refStats("today", "Asia/Jakarta")]);
  const now23 = Date.now();
  const iso23 = (ms) => new Date(ms).toISOString();
  const insStats = db.prepare(
    `INSERT INTO usageHistory (timestamp, provider, model, connectionId,
     apiKey, endpoint, promptTokens, completionTokens, cost, status, tokens)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const RAW_KEY23 = "stats-secret-key-0001";
  insStats.run(iso23(now23 - 3 * 60000), "openai", "gpt-x", "conn-a", RAW_KEY23,
    "/v1/chat", 999, 999, 0.5, "ok",
    JSON.stringify({ prompt_tokens: 10, completion_tokens: 5, cached_tokens: 2 }));
  // Duplikat menit yang sama: dedupe recentRequests.
  insStats.run(iso23(now23 - 3 * 60000 + 30000), "openai", "gpt-x", "conn-a", RAW_KEY23,
    "/v1/chat", 999, 999, 0.5, "ok",
    JSON.stringify({ prompt_tokens: 10, completion_tokens: 5, cached_tokens: 2 }));
  insStats.run(iso23(now23 - 12 * 60000), "n1", "model-n", "conn-b", null,
    null, 7, 3, 0.25, "error", "{}");
  insStats.run(iso23(now23 - 2 * 3600000), "openai", "gpt-x", "conn-a",
    `  ${RAW_KEY23}  `, "/v1/chat", 0, 0, 0.1, "ok",
    JSON.stringify({ input_tokens: 4, output_tokens: 2, cache_read_input_tokens: 1 }));
  insStats.run(iso23(now23 - 23 * 3600000), "anthropic", "claude", "conn-unknown",
    "", "/v1/messages", 100, 50, 1, "ok", null);
  insStats.run(iso23(now23 - 25 * 3600000), "openai", "gpt-old", "conn-a", null,
    "/v1/chat", 40, 20, 0.4, "ok",
    JSON.stringify({ prompt_tokens: 40, completion_tokens: 20 }));
  insStats.run(iso23(now23 + 2 * 3600000), "openai", "gpt-x", "conn-a", RAW_KEY23,
    "/v1/chat", 1, 1, 0.01, "ok",
    JSON.stringify({ prompt_tokens: 1, completion_tokens: 1 }));
  insStats.run(iso23(now23 - 60000), null, null, null, null, null, 0, 0, 0, null,
    JSON.stringify({ prompt_tokens: 3, completion_tokens: 0 }));
  insStats.run(iso23(now23 - 4 * 60000), "", "model-kosong", "conn-c", null,
    "", 0, 0, 0, "",
    JSON.stringify({ prompt_tokens: 0, input_tokens: 6, completion_tokens: 2 }));
  const jp23 = zonedParts(now23, "Asia/Jakarta");
  const insDaily23 = db.prepare(
    "INSERT INTO usageDaily (dateKey, data) VALUES (?, ?)");
  const cnt = (requests, promptTokens, completionTokens, cachedTokens, cost, extra = {}) =>
    ({ requests, promptTokens, completionTokens, cachedTokens, cost, ...extra });
  for (const [off, data] of [
    [0, { requests: 3, promptTokens: 20, completionTokens: 10, cachedTokens: 3, cost: 2,
      byProvider: { openai: cnt(2, 20, 10, 3, 2), "123": cnt(1, 0, 0, 0, 0) },
      byModel: {
        "gpt-x|openai": cnt(2, 20, 10, 3, 2, { rawModel: "gpt-x", provider: "openai" }),
        "model-n|n1": cnt(1, 7, 3, 0, 0.25, { rawModel: "model-n", provider: "n1" }),
      },
      byAccount: {
        "conn-a": cnt(2, 20, 10, 3, 2, { rawModel: "gpt-x", provider: "openai" }),
        "conn-unknown": cnt(1, 100, 50, 0, 1, { rawModel: "claude", provider: "anthropic" }),
      },
      byApiKey: {
        bucketX: cnt(2, 20, 10, 3, 2, { rawModel: "gpt-x", provider: "openai", apiKey: RAW_KEY23 }),
        local: cnt(1, 7, 3, 0, 0.25, { rawModel: "model-n", provider: "n1", apiKey: null }),
      },
      byEndpoint: {
        "/v1/chat|gpt-x|openai": cnt(2, 20, 10, 3, 2,
          { endpoint: "/v1/chat", rawModel: "gpt-x", provider: "openai" }),
      } }],
    [-1, { requests: 1, promptTokens: 5, completionTokens: 2, cachedTokens: 0, cost: 0.5,
      byProvider: { openai: cnt(1, 5, 2, 0, 0.5) },
      byModel: { "gpt-x|openai": cnt(1, 5, 2, 0, 0.5, { rawModel: "gpt-x", provider: "openai" }) } }],
    [-2, '"teks"'],
    [-3, "bukan-json"],
    [-4, { promptTokens: "", completionTokens: false, cost: null, requests: 0, byProvider: {} }],
    [-8, { requests: 8, promptTokens: 80, completionTokens: 8, cachedTokens: 0, cost: 0.8,
      byProvider: { anthropic: cnt(8, 80, 8, 0, 0.8) } }],
    [-70, { requests: 70, promptTokens: 700, completionTokens: 70, cachedTokens: 0, cost: 7,
      byProvider: { openai: cnt(70, 700, 70, 0, 7) } }],
    [1, { requests: 1, promptTokens: 11, completionTokens: 1, cachedTokens: 0, cost: 0.11,
      byProvider: { openai: cnt(1, 11, 1, 0, 0.11) } }],
  ]) {
    insDaily23.run(dateKeyFmt(civilAdd(jp23.year, jp23.month, jp23.day, off)),
      typeof data === "string" ? data : JSON.stringify(data));
  }
  for (const period of ["today", "24h", "7d", "30d", "60d", "all"]) {
    check(`stats ${period} persis referensi JS hidup Asia/Jakarta`,
      (await rawReq(statsJakarta.port,
        `/api/usage/stats?period=${period}`, auth)).json,
      refStats(period, "Asia/Jakarta"));
  }
  check("history kaya = all persis referensi + query varian stats",
    [(await rawReq(statsJakarta.port, "/api/usage/history", auth)).json,
     (await rawReq(statsJakarta.port, "/api/usage/stats?period=", auth)).json,
     (await rawReq(statsJakarta.port, "/api/usage/stats?period=24h&period=7d", auth)).json,
     (await rawReq(statsJakarta.port, "/api/usage/stats?period=%37d", auth)).json,
     (await rawReq(statsJakarta.port, "/api/usage/stats?period=7d&x=1",
       { "x-9r-cli-token": CLI_TOKEN })).status],
    [refStats("all", "Asia/Jakarta"), refStats("7d", "Asia/Jakarta"),
     refStats("24h", "Asia/Jakarta"), refStats("7d", "Asia/Jakarta"), 200]);
  const statsBody23 = JSON.stringify(
    (await rawReq(statsJakarta.port, "/api/usage/stats?period=24h", auth)).json);
  check("stats apiKey mentah tidak keluar, mask keluar",
    [statsBody23.includes(RAW_KEY23), statsBody23.includes("stats-se***0001")],
    [false, true]);
  // State pending aktif: regex greedy, count 0 dilewati,
  // kunci newline tidak match, errorProvider apa adanya.
  usageStatePayload = { v: 1,
    pending: {
      byModel: { "gpt-x (openai)": 2, "a (b) (c)": 1 },
      byAccount: {
        "conn-a": { "gpt-x (openai)": 2, "tanpa-paren": 1, "nol (x)": 0 },
        "conn-asing-123": { "a (b) (c)": 1, "baris\nbaru (x)": 3 },
      },
    },
    errorProvider: "openai" };
  check("stats pending aktif + activeRequests + errorProvider persis state",
    (await rawReq(statsJakarta.port, "/api/usage/stats?period=7d", auth)).json,
    refStats("7d", "Asia/Jakarta"));
  usageStatePayload = { v: 1,
    pending: { byModel: {}, byAccount: {} }, errorProvider: "" };
  const stateHitsBeforeInvalid = usageStateHits.length;
  for (const q of ["7D", "%zz", "7d+", "tahun", "all%00"]) {
    const r = await rawReq(statsJakarta.port, `/api/usage/stats?period=${q}`, auth);
    check(`stats period invalid ${q} 400 persis JS`,
      [r.status, r.json], [400, { error: "Invalid period" }]);
  }
  check("stats anon 401 + anon invalid + usage/keys anon 401 guard duluan",
    [(await rawReq(statsJakarta.port, "/api/usage/stats", {})).status,
     (await rawReq(statsJakarta.port, "/api/usage/stats?period=xxx", {})).status,
     (await rawReq(statsJakarta.port, "/api/usage/history", {})).status,
     (await rawReq(statsJakarta.port, "/api/usage/keys", {})).status],
    [401, 401, 401, 401]);
  const hitsAnonKey23 = fallbackHits;
  check("stats/history anon keyId tetap 401 tanpa fallback",
    [(await rawReq(statsJakarta.port, "/api/usage/stats?keyId=a", {})).status,
     (await rawReq(statsJakarta.port, "/api/usage/history?keyId=a", {})).status,
     fallbackHits],
    [401, 401, hitsAnonKey23]);
  check("stats jalur Rust tanpa fallback + nol notify + state token benar",
    [fallbackHits, notifyTotals(),
     usageStateHits.slice(stateHits23).every(
       (h) => h.token === STATE_TOKEN && !h.cookie),
     usageStateHits.length > stateHits23],
    [hits23, notify23, true, true]);
  check("stats invalid/anon tidak memicu fetch state",
    usageStateHits.length, stateHitsBeforeInvalid);

  // Batch usage-by-key: keyId hadir (kosong/berulang/ter-encode,
  // period invalid sekalipun) = fallback utuh ke Node tanpa fetch
  // state, supaya Rust tidak pernah membalas stats global.
  const stateHitsKeyId = usageStateHits.length;
  const hitsKeyId = fallbackHits;
  const keyIdQueries = [
    "/api/usage/stats?keyId=",
    "/api/usage/stats?keyId=a",
    "/api/usage/stats?period=7d&keyId=a&keyId=b",
    "/api/usage/stats?period=7d&%6BeyId=abc",
    "/api/usage/stats?period=xxx&keyId=a",
    "/api/usage/history?keyId=a",
  ];
  const keyIdBodies = [];
  for (const p of keyIdQueries) {
    keyIdBodies.push((await rawReq(statsJakarta.port, p, auth)).json);
  }
  check("stats/history keyId hadir selalu fallback utuh ke Node tanpa fetch state",
    [keyIdBodies.every((j, i) => j?.fallback === true && j.url === keyIdQueries[i]),
     fallbackHits, usageStateHits.length],
    [true, hitsKeyId + keyIdQueries.length, stateHitsKeyId]);
  const keysHits = fallbackHits;
  const keysAuth23 = await rawReq(statsJakarta.port, "/api/usage/keys", auth);
  const keysQuery23 = await rawReq(
    statsJakarta.port, "/api/usage/keys?keyId=", auth);
  check("usage/keys auth fallback utuh ke Node tanpa parse di Rust",
    [keysAuth23.status, keysAuth23.json?.fallback, keysAuth23.json?.url,
     keysQuery23.json?.fallback, keysQuery23.json?.url,
     fallbackHits, usageStateHits.length],
    [200, true, "/api/usage/keys", true, "/api/usage/keys?keyId=",
     keysHits + 2, stateHitsKeyId]);
  // Bentuk di luar subset: fallback satu per satu.
  const futureKey23 = (off) =>
    dateKeyFmt(civilAdd(jp23.year, jp23.month, jp23.day, off));
  for (const [label, sql, cleanup] of [
    ["model blob",
     `INSERT INTO usageHistory (timestamp, provider, model, promptTokens, status)
      VALUES ('${iso23(now23)}', 'openai', x'00ff', 1, 'ok')`,
     "DELETE FROM usageHistory WHERE id = (SELECT MAX(id) FROM usageHistory)"],
    ["timestamp blob",
     `INSERT INTO usageHistory (timestamp, provider, model, promptTokens, status)
      VALUES (x'00ff', 'openai', 'm', 1, 'ok')`,
     "DELETE FROM usageHistory WHERE id = (SELECT MAX(id) FROM usageHistory)"],
    ["token field string",
     `INSERT INTO usageHistory (timestamp, provider, model, tokens, status)
      VALUES ('${iso23(now23)}', 'openai', 'm', '{"prompt_tokens":"5"}', 'ok')`,
     "DELETE FROM usageHistory WHERE id = (SELECT MAX(id) FROM usageHistory)"],
    ["daily dateKey non-kanonis",
     `INSERT INTO usageDaily VALUES ('garbage', '{}')`,
     "DELETE FROM usageDaily WHERE dateKey = 'garbage'"],
    ["daily byProvider proto",
     `INSERT INTO usageDaily VALUES ('${futureKey23(2)}',
       '{"byProvider":{"__proto__":{"requests":1}}}')`,
     `DELETE FROM usageDaily WHERE dateKey = '${futureKey23(2)}'`],
    ["daily entri null",
     `INSERT INTO usageDaily VALUES ('${futureKey23(3)}',
       '{"byModel":{"m|p":null}}')`,
     `DELETE FROM usageDaily WHERE dateKey = '${futureKey23(3)}'`],
    ["daily field string",
     `INSERT INTO usageDaily VALUES ('${futureKey23(4)}',
       '{"promptTokens":"5"}')`,
     `DELETE FROM usageDaily WHERE dateKey = '${futureKey23(4)}'`],
  ]) {
    db.exec(sql);
    check(`stats all fallback ${label}`,
      (await rawReq(statsJakarta.port, "/api/usage/stats?period=all", auth))
        .json?.fallback, true);
    db.exec(cleanup);
  }
  db.exec("UPDATE providerConnections SET priority = '5x' WHERE id = 'conn-a'");
  check("stats fallback priority koneksi teks",
    (await rawReq(statsJakarta.port, "/api/usage/stats", auth)).json?.fallback,
    true);
  db.exec("UPDATE providerConnections SET priority = 2 WHERE id = 'conn-a'");
  // State aneh / fetch gagal = fallback utuh.
  for (const [label, payload] of [
    ["versi 2", { v: 2, pending: { byModel: {}, byAccount: {} }, errorProvider: "" }],
    ["pending proto", { v: 1, pending: { byModel: { ["__proto__"]: 1 }, byAccount: {} }, errorProvider: "" }],
    ["count negatif", { v: 1, pending: { byModel: { m: -1 }, byAccount: {} }, errorProvider: "" }],
    ["errorProvider angka", { v: 1, pending: { byModel: {}, byAccount: {} }, errorProvider: 3 }],
  ]) {
    usageStatePayload = payload;
    check(`stats fallback state ${label}`,
      (await rawReq(statsJakarta.port, "/api/usage/stats", auth)).json?.fallback,
      true);
  }
  usageStatePayload = { v: 1,
    pending: { byModel: {}, byAccount: {} }, errorProvider: "" };
  usageStateFail = true;
  check("stats fallback fetch state gagal",
    (await rawReq(statsJakarta.port, "/api/usage/history", auth)).json?.fallback,
    true);
  usageStateFail = false;
  check("stats pulih Rust sesudah bentuk normal",
    (await rawReq(statsJakarta.port, "/api/usage/stats?period=all", auth)).json,
    refStats("all", "Asia/Jakarta"));
  // Method/kapital/slash/subpath/header ganda fallback;
  // path internal via sidecar 404 tanpa fallback.
  for (const [label, p, method] of [
    ["POST stats", "/api/usage/stats", "POST"],
    ["POST history", "/api/usage/history", "POST"],
    ["kapital", "/API/USAGE/STATS", "GET"],
    ["slash", "/api/usage/stats/", "GET"],
    ["subpath", "/api/usage/history/extra", "GET"],
    ["ter-encode", "/api/usage/%73tats", "GET"],
  ]) {
    const r = method === "GET"
      ? await rawReq(statsJakarta.port, p, auth)
      : await rawReqBody(statsJakarta.port, p, auth, method, "");
    check(`stats fallback ${label}`, r.json?.fallback, true);
  }
  const hitsHead23 = fallbackHits;
  const head23 = await rawReq(statsJakarta.port, "/api/usage/stats", auth, "HEAD");
  check("stats fallback HEAD (body kosong, hit fallback)",
    [head23.status, fallbackHits], [200, hitsHead23 + 1]);
  const internal23 = await rawReq(
    statsJakarta.port, "/api/yur/internal/usage-state", auth);
  check("usage-state via sidecar 404 tanpa fallback",
    [internal23.status, fallbackHits], [404, hitsHead23 + 1]);
  const net23 = await import("node:net");
  const hitsDup23 = fallbackHits;
  const dupPublic23 = await new Promise((resolve, reject) => {
    const sock = net23.connect(statsJakarta.port, "127.0.0.1", () => {
      sock.write(`GET /api/usage/stats HTTP/1.1\r\nHost: 127.0.0.1\r\n` +
        `Cookie: ${auth.cookie}\r\nx-yur-public: 1\r\nx-yur-public: 1\r\n` +
        `Connection: close\r\n\r\n`);
    });
    let buf = "";
    const timer = setTimeout(() => { sock.destroy(); resolve(buf); }, 5000);
    sock.on("data", (c) => buf += c);
    sock.on("end", () => { clearTimeout(timer); resolve(buf); });
    sock.on("error", (e) => { clearTimeout(timer); reject(e); });
  });
  check("stats fallback header x-yur-public ganda",
    [dupPublic23.includes("200"), fallbackHits], [true, hitsDup23 + 1]);
  setSettings({ requireLogin: false });
  check("stats requireLogin=false lokal 200 + origin asing 401",
    [(await rawReq(statsJakarta.port, "/api/usage/stats",
       { host: `127.0.0.1:${statsJakarta.port}` })).status,
     (await rawReq(statsJakarta.port, "/api/usage/stats",
       { origin: "https://evil.example" })).status],
    [200, 401]);
  setSettings({ password: "$2a$hash" });
  // Fallback persis kasus yang dirancang: 7 bentuk +
  // priority + 4 state + fetch gagal + 6 method/varian +
  // HEAD + header ganda + 6 query keyId + 2 usage/keys.
  check("stats fallback hanya kasus yang dirancang",
    fallbackHits, hits23 + 29);
} finally { statsJakarta.child.kill(); }
// Zona rusak: all/history/24h tetap Rust, 7d/today
// fallback, invalid tetap 400.
const statsBadTz = await startSidecar({
  YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
  TZ: "EST5EDT,M3.2.0/2,M11.1.0", YUR_INTERNAL_STATE_TOKEN: STATE_TOKEN,
});
try {
  check("stats TZ rusak all/history/24h Rust + 7d/today fallback + invalid 400",
    [(await rawReq(statsBadTz.port, "/api/usage/stats?period=all", auth)).json,
     (await rawReq(statsBadTz.port, "/api/usage/history", auth)).json,
     (await rawReq(statsBadTz.port, "/api/usage/stats?period=24h", auth)).json,
     (await rawReq(statsBadTz.port, "/api/usage/stats?period=7d", auth)).json?.fallback,
     (await rawReq(statsBadTz.port, "/api/usage/stats?period=today", auth)).json?.fallback,
     (await rawReq(statsBadTz.port, "/api/usage/stats?period=xxx", auth)).status],
    [refStats("all", "Asia/Jakarta"), refStats("all", "Asia/Jakarta"),
     refStats("24h", "Asia/Jakarta"), true, true, 400]);
} finally { statsBadTz.child.kill(); }
const statsPub = await startSidecar({
  YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
  YUR_PUBLIC_MODE: "1", TZ: "Asia/Jakarta",
  YUR_INTERNAL_STATE_TOKEN: STATE_TOKEN,
});
try {
  const pubHeaders23 = { "x-yur-public": "1", ...auth };
  const stateHitsPub = usageStateHits.length;
  check("stats mode publik 404 + invalid + keyId + usage/keys tetap 404 + tanpa fetch state",
    [(await rawReq(statsPub.port, "/api/usage/stats", pubHeaders23)).status,
     (await rawReq(statsPub.port, "/api/usage/stats?period=xxx", pubHeaders23)).status,
     (await rawReq(statsPub.port, "/api/usage/stats?keyId=a", pubHeaders23)).status,
     (await rawReq(statsPub.port, "/api/usage/history", pubHeaders23)).status,
     (await rawReq(statsPub.port, "/api/usage/keys", pubHeaders23)).status,
     usageStateHits.length],
    [404, 404, 404, 404, 404, stateHitsPub]);
} finally { statsPub.child.kill(); }
const statsOff = await startSidecar({
  DATA_DIR: dataDir, YUR_VERSION: "1.13.4", TZ: "Asia/Jakarta",
  YUR_INTERNAL_STATE_TOKEN: STATE_TOKEN,
});
try {
  check("stats flag mati fallback",
    (await rawReq(statsOff.port, "/api/usage/stats", auth)).json?.fallback, true);
} finally { statsOff.child.kill(); }
const statsNoToken = await startSidecar({
  YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
  TZ: "Asia/Jakarta",
});
try {
  const stateHitsNoToken = usageStateHits.length;
  check("stats tanpa token state fallback tanpa fetch",
    [(await rawReq(statsNoToken.port, "/api/usage/stats", auth)).json?.fallback,
     (await rawReq(statsNoToken.port, "/api/usage/history", auth)).json?.fallback,
     usageStateHits.length],
    [true, true, stateHitsNoToken]);
} finally { statsNoToken.child.kill(); }
const statsWrongToken = await startSidecar({
  YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
  TZ: "Asia/Jakarta",
  YUR_INTERNAL_STATE_TOKEN: "token-state-salah-0123456789abcdef0123",
});
try {
  check("stats token state salah fallback (mock 403)",
    (await rawReq(statsWrongToken.port, "/api/usage/stats", auth)).json?.fallback,
    true);
} finally { statsWrongToken.child.kill(); }
const statsWrite = await startSidecar({
  YUR_API_RUST: "1", YUR_API_RUST_WRITE: "1", DATA_DIR: dataDir,
  YUR_VERSION: "1.13.4", TZ: "Asia/Jakarta",
  YUR_INTERNAL_STATE_TOKEN: STATE_TOKEN,
  YUR_INTERNAL_INVALIDATE_TOKEN: INVALIDATE_TOKEN,
});
try {
  const notifyW23 = notifyTotals();
  check("stats flag tulis nyala tetap Rust read-only nol notify",
    [(await rawReq(statsWrite.port, "/api/usage/stats?period=7d", auth)).json,
     notifyTotals()],
    [refStats("7d", "Asia/Jakarta"), notifyW23]);
} finally { statsWrite.child.kill(); }
// Tabel hilang terpisah.
const statsTail = await startSidecar({
  YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
  TZ: "Asia/Jakarta", YUR_INTERNAL_STATE_TOKEN: STATE_TOKEN,
});
try {
  db.exec("DROP TABLE usageDaily");
  check("stats daily hilang 7d fallback + today tetap Rust + invalid 400",
    [(await rawReq(statsTail.port, "/api/usage/stats?period=7d", auth))
       .json?.fallback,
     (await rawReq(statsTail.port, "/api/usage/stats?period=today", auth)).json,
     (await rawReq(statsTail.port, "/api/usage/stats?period=xxx", auth)).status],
    [true, refStats("today", "Asia/Jakarta"), 400]);
  db.exec("DROP TABLE usageHistory");
  check("stats history hilang fallback + invalid tetap 400",
    [(await rawReq(statsTail.port, "/api/usage/stats?period=today", auth))
       .json?.fallback,
     (await rawReq(statsTail.port, "/api/usage/history", auth)).json?.fallback,
     (await rawReq(statsTail.port, "/api/usage/stats?period=xxx", auth)).status],
    [true, true, 400]);
} finally { statsTail.child.kill(); }

// ===== Batch API #24: cli-tools profiles read-only =====
// GET /api/cli-tools/hermes-profiles +
// GET /api/cli-tools/codex-profiles (filesystem HOME).
// Referensi hermes = listProfiles JS hidup diimpor
// apa adanya; codex = replikasi route (impor route
// butuh next/server) dengan konstanta source dikunci.
const hermesRouteSrc24 = fs.readFileSync(
  path.join(repoRoot, "src/app/api/cli-tools/hermes-profiles/route.js"), "utf8");
const hermesProfilesSrc24 = fs.readFileSync(
  path.join(repoRoot, "src/app/api/cli-tools/hermes-settings/hermesProfiles.js"), "utf8");
const hermesYamlSrc24 = fs.readFileSync(
  path.join(repoRoot, "src/app/api/cli-tools/hermes-settings/hermesYaml.js"), "utf8");
const codexRouteSrc24 = fs.readFileSync(
  path.join(repoRoot, "src/app/api/cli-tools/codex-profiles/route.js"), "utf8");
const launcherSrc24 = fs.readFileSync(
  path.join(repoRoot, "scripts/sidecar-launcher.cjs"), "utf8");
check("cli-profiles konstanta source JS (route/helper/launcher)",
  [hermesRouteSrc24.includes("const profiles = await listProfiles();"),
   hermesRouteSrc24.includes('{ error: "Failed to list hermes profiles" }'),
   hermesProfilesSrc24.includes(
     'export const PROFILE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;'),
   hermesProfilesSrc24.includes(
     'export const IDENTITY_FILES = ["config.yaml", ".env", "SOUL.md", "profile.yaml", "auth.json", "state.db"];'),
   hermesProfilesSrc24.includes(".filter((d) => d.isDirectory())"),
   hermesProfilesSrc24.includes("hasYurRouter: hasYurRouterConfig(model)"),
   hermesYamlSrc24.includes("export const MODEL_BLOCK_RE ="),
   hermesYamlSrc24.includes("export const parseAuxRoles ="),
   codexRouteSrc24.includes('file.endsWith(".config.toml") && file !== "config.toml"'),
   codexRouteSrc24.includes(String.raw`content.match(/^\s*model\s*=\s*(["'])([^"\n]+)\1/m)`),
   codexRouteSrc24.includes("profiles.sort((a, b) => a.name.localeCompare(b.name));"),
   codexRouteSrc24.includes('{ error: "Failed to read profiles" }'),
   launcherSrc24.includes('"HOME", "USERPROFILE", "APPDATA"')],
  Array(13).fill(true));
const { listProfiles: listProfiles24 } = await import(pathToFileURL(
  path.join(repoRoot, "src/app/api/cli-tools/hermes-settings/hermesProfiles.js")).href);
const home24 = path.join(tmp, "home24");
const write24 = (rel, content) => {
  const file = path.join(home24, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
};
const HERMES_DEFAULT_CFG24 =
  'model:\n  default: "anthropic/claude-sonnet-4-6"\n  provider: "custom"\n' +
  '  base_url: "http://127.0.0.1:20129/v1"\n  api_key: sk-jangan-bocor-24\n';
write24(".hermes/config.yaml", HERMES_DEFAULT_CFG24);
write24(".hermes/profile.yaml", 'display_name: "Default Bot"\n');
write24(".hermes/profiles/coder/config.yaml",
  "model:\r\n  provider: openrouter\r\n  default: anthropic/claude-opus-4.7\r\n");
write24(".hermes/profiles/coder/profile.yaml", "display_name: Coder Bot\n");
write24(".hermes/profiles/research/SOUL.md", "You are a researcher.");
write24(".hermes/profiles/bare/out.log", "noise");
write24(".hermes/profiles/Bad.Name/config.yaml", HERMES_DEFAULT_CFG24);
write24(".hermes/profiles/default/config.yaml", HERMES_DEFAULT_CFG24);
write24(".hermes/profiles/envonly/.env", "OPENAI_API_KEY=sk-env-jangan-bocor-24\n");
write24(".hermes/profiles/auxbot/config.yaml",
  'model: ""\nauxiliary:\n  vision:\n    provider: custom\n' +
  "    base_url: http://localhost:20129/v1\ndelegation:\n  provider: openrouter\n" +
  "  base_url: https://openrouter.ai/api/v1\n");
fs.symlinkSync(path.join(home24, ".hermes/profiles/coder"),
  path.join(home24, ".hermes/profiles/linkdir"));
const CODEX_ALPHA24 = '# codex -p alpha\nmodel = "openai/gpt-5"\nmodel_provider = "yurrouter"\n';
write24(".codex/config.toml", 'model = "ignored"\n');
write24(".codex/alpha.config.toml", CODEX_ALPHA24);
write24(".codex/beta.config.toml", "model = 'single' trailing 'greedy'\n");
write24(".codex/gamma.config.toml", 'model_provider = "yurrouter"\n');
write24(".codex/.config.toml", 'model = "empty-name"\n');
write24(".codex/multi.config.toml", '  model\n=\n"multi-line"\n');
write24(".codex/comment.config.toml", '# model = "commented"\n');
fs.mkdirSync(path.join(home24, ".codex/dir.config.toml"));
fs.symlinkSync(path.join(home24, ".codex/tidak-ada.toml"),
  path.join(home24, ".codex/broken.config.toml"));
const refHermes24 = async (home = home24) =>
  ({ profiles: await listProfiles24(path.join(home, ".hermes")) });
function refCodex24(home = home24) {
  const codexDir = path.join(home, ".codex");
  let files;
  try { files = fs.readdirSync(codexDir); }
  catch (err) {
    if (err.code === "ENOENT") return { profiles: [] };
    throw err;
  }
  const profiles = files
    .filter((file) => file.endsWith(".config.toml") && file !== "config.toml")
    .map((file) => {
      const name = file.replace(/\.config\.toml$/, "");
      try {
        const content = fs.readFileSync(path.join(codexDir, file), "utf-8");
        const match = content.match(/^\s*model\s*=\s*(["'])([^"\n]+)\1/m);
        return { name, model: match ? match[2] : "", command: `codex -p ${name}` };
      } catch {
        return { name, model: "", command: `codex -p ${name}` };
      }
    });
  profiles.sort((a, b) => a.name.localeCompare(b.name));
  return { profiles };
}
setSettings({ password: "$2a$hash" });
const cli24 = await startSidecar({
  YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4", HOME: home24,
});
try {
  const hits24 = fallbackHits;
  const hermesRes24 = await rawReq(cli24.port, "/api/cli-tools/hermes-profiles", auth);
  check("hermes-profiles kaya persis listProfiles JS hidup + vary",
    [hermesRes24.json, hermesRes24.headers.vary],
    [await refHermes24(), "Origin"]);
  check("hermes-profiles api_key/.env tidak bocor",
    JSON.stringify(hermesRes24.json).includes("jangan-bocor"), false);
  check("codex-profiles kaya persis replikasi route JS",
    (await rawReq(cli24.port, "/api/cli-tools/codex-profiles", auth)).json,
    refCodex24());
  check("cli-profiles query diabaikan + CLI token",
    [(await rawReq(cli24.port, "/api/cli-tools/hermes-profiles?x=1", auth)).json,
     (await rawReq(cli24.port, "/api/cli-tools/codex-profiles",
       { "x-9r-cli-token": CLI_TOKEN })).json],
    [await refHermes24(), refCodex24()]);
  check("cli-profiles anon 401 guard",
    [(await rawReq(cli24.port, "/api/cli-tools/hermes-profiles")).status,
     (await rawReq(cli24.port, "/api/cli-tools/codex-profiles")).status],
    [401, 401]);
  check("cli-profiles kaya tanpa fallback", fallbackHits, hits24);
  // Method/varian/subpath fallback Node (mutasi codex utuh).
  const hitsVar24 = fallbackHits;
  const var24 = [];
  for (const [method, p] of [
    ["POST", "/api/cli-tools/codex-profiles"],
    ["DELETE", "/api/cli-tools/codex-profiles"],
    ["POST", "/api/cli-tools/hermes-profiles"],
    ["GET", "/API/CLI-TOOLS/HERMES-PROFILES"],
    ["GET", "/api/cli-tools/codex-profiles/"],
    ["GET", "/api/cli-tools/%63odex-profiles"],
    ["GET", "/api/cli-tools/hermes-profiles/extra"],
  ]) {
    var24.push((await rawReq(cli24.port, p, auth, method)).json?.fallback);
  }
  check("cli-profiles method/varian/subpath fallback",
    [var24, fallbackHits], [Array(7).fill(true), hitsVar24 + 7]);
  const hits404_24 = fallbackHits;
  check("cli-tools lain tidak didaftarkan sidecar 404 tanpa fallback",
    [(await rawReq(cli24.port, "/api/cli-tools/unregistered-settings", auth)).status,
     fallbackHits],
    [404, hits404_24]);
  const hitsHead24 = fallbackHits;
  const head24 = await rawReq(cli24.port, "/api/cli-tools/codex-profiles", auth, "HEAD");
  check("cli-profiles HEAD fallback (hit fallback)",
    [head24.status, fallbackHits], [200, hitsHead24 + 1]);
  const net24 = await import("node:net");
  const hitsDup24 = fallbackHits;
  const dup24 = await new Promise((resolve, reject) => {
    const sock = net24.connect(cli24.port, "127.0.0.1", () => {
      sock.write("GET /api/cli-tools/hermes-profiles HTTP/1.1\r\nHost: 127.0.0.1\r\n" +
        `Cookie: ${auth.cookie}\r\nx-yur-public: 1\r\nx-yur-public: 1\r\n` +
        "Connection: close\r\n\r\n");
    });
    let buf = "";
    const timer = setTimeout(() => { sock.destroy(); resolve(buf); }, 5000);
    sock.on("data", (c) => buf += c);
    sock.on("end", () => { clearTimeout(timer); resolve(buf); });
    sock.on("error", (e) => { clearTimeout(timer); reject(e); });
  });
  check("cli-profiles fallback header x-yur-public ganda",
    [dup24.includes("200"), fallbackHits], [true, hitsDup24 + 1]);
  setSettings({ requireLogin: false });
  check("cli-profiles requireLogin=false lokal 200 + origin asing 401",
    [(await rawReq(cli24.port, "/api/cli-tools/codex-profiles",
       { host: `127.0.0.1:${cli24.port}` })).status,
     (await rawReq(cli24.port, "/api/cli-tools/codex-profiles",
       { origin: "https://evil.example" })).status],
    [200, 401]);
  setSettings({ password: "$2a$hash" });
  // Bentuk aneh fallback satu per satu, lalu pulih.
  const hitsWeird24 = fallbackHits;
  const weird24 = [];
  const hermesCfg24 = path.join(home24, ".hermes/config.yaml");
  fs.rmSync(hermesCfg24);
  fs.mkdirSync(hermesCfg24);
  weird24.push((await rawReq(cli24.port, "/api/cli-tools/hermes-profiles", auth)).json?.fallback);
  fs.rmdirSync(hermesCfg24);
  fs.writeFileSync(hermesCfg24, HERMES_DEFAULT_CFG24);
  const profilesDir24 = path.join(home24, ".hermes/profiles");
  fs.renameSync(profilesDir24, `${profilesDir24}-simpan`);
  fs.writeFileSync(profilesDir24, "bukan direktori");
  weird24.push((await rawReq(cli24.port, "/api/cli-tools/hermes-profiles", auth)).json?.fallback);
  fs.rmSync(profilesDir24);
  fs.renameSync(`${profilesDir24}-simpan`, profilesDir24);
  const codexDir24 = path.join(home24, ".codex");
  fs.renameSync(codexDir24, `${codexDir24}-simpan`);
  fs.writeFileSync(codexDir24, "bukan direktori");
  weird24.push((await rawReq(cli24.port, "/api/cli-tools/codex-profiles", auth)).json?.fallback);
  fs.rmSync(codexDir24);
  fs.renameSync(`${codexDir24}-simpan`, codexDir24);
  const alpha24 = path.join(home24, ".codex/alpha.config.toml");
  fs.writeFileSync(alpha24, Buffer.from([0x6d, 0x6f, 0x64, 0x65, 0x6c, 0x20, 0x3d, 0x20, 0x22, 0xff, 0x22, 0x0a]));
  weird24.push((await rawReq(cli24.port, "/api/cli-tools/codex-profiles", auth)).json?.fallback);
  fs.writeFileSync(alpha24, CODEX_ALPHA24);
  const coderCfg24 = path.join(home24, ".hermes/profiles/coder/config.yaml");
  const coderCfgAsli24 = fs.readFileSync(coderCfg24, "utf8");
  fs.writeFileSync(coderCfg24, "model:\r  default: lone-cr\n");
  weird24.push((await rawReq(cli24.port, "/api/cli-tools/hermes-profiles", auth)).json?.fallback);
  fs.writeFileSync(coderCfg24, coderCfgAsli24);
  write24(".codex/ab.config.toml", 'model = "ab"\n');
  write24(".codex/a-b.config.toml", 'model = "a-b"\n');
  weird24.push((await rawReq(cli24.port, "/api/cli-tools/codex-profiles", auth)).json?.fallback);
  fs.rmSync(path.join(home24, ".codex/ab.config.toml"));
  fs.rmSync(path.join(home24, ".codex/a-b.config.toml"));
  write24(".hermes/profiles/A/config.yaml", "");
  write24(".hermes/profiles/a/config.yaml", "");
  weird24.push((await rawReq(cli24.port, "/api/cli-tools/hermes-profiles", auth)).json?.fallback);
  fs.rmSync(path.join(home24, ".hermes/profiles/A"), { recursive: true });
  fs.rmSync(path.join(home24, ".hermes/profiles/a"), { recursive: true });
  fs.writeFileSync(alpha24, CODEX_ALPHA24 + `#${"x".repeat(1024 * 1024)}\n`);
  weird24.push((await rawReq(cli24.port, "/api/cli-tools/codex-profiles", auth)).json?.fallback);
  fs.writeFileSync(alpha24, CODEX_ALPHA24);
  check("cli-profiles bentuk aneh fallback (config dir/profiles file/codex file/utf8/lone-cr/sort ambigu x2/cap)",
    [weird24, fallbackHits], [Array(8).fill(true), hitsWeird24 + 8]);
  check("cli-profiles pulih Rust sesudah bentuk aneh",
    [(await rawReq(cli24.port, "/api/cli-tools/hermes-profiles", auth)).json,
     (await rawReq(cli24.port, "/api/cli-tools/codex-profiles", auth)).json],
    [await refHermes24(), refCodex24()]);
} finally { cli24.child.kill(); }
// Home kosong: hermes [default], codex [].
const homeEmpty24 = path.join(tmp, "home-empty24");
fs.mkdirSync(homeEmpty24, { recursive: true });
const cliEmpty24 = await startSidecar({
  YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4", HOME: homeEmpty24,
});
try {
  check("cli-profiles home kosong persis JS hidup",
    [(await rawReq(cliEmpty24.port, "/api/cli-tools/hermes-profiles", auth)).json,
     (await rawReq(cliEmpty24.port, "/api/cli-tools/codex-profiles", auth)).json],
    [await refHermes24(homeEmpty24), refCodex24(homeEmpty24)]);
} finally { cliEmpty24.child.kill(); }
// HOME relatif/kosong fallback (passwd tidak ditebak).
for (const badHome24 of ["relative-home", ""]) {
  const cliBadHome24 = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4", HOME: badHome24,
  });
  try {
    check(`cli-profiles HOME ${JSON.stringify(badHome24)} fallback`,
      [(await rawReq(cliBadHome24.port, "/api/cli-tools/hermes-profiles", auth)).json?.fallback,
       (await rawReq(cliBadHome24.port, "/api/cli-tools/codex-profiles", auth)).json?.fallback],
      [true, true]);
  } finally { cliBadHome24.child.kill(); }
}
const cliPub24 = await startSidecar({
  YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
  YUR_PUBLIC_MODE: "1", HOME: home24,
});
try {
  const pub24 = { "x-yur-public": "1", ...auth };
  check("cli-profiles mode publik 404",
    [(await rawReq(cliPub24.port, "/api/cli-tools/hermes-profiles", pub24)).status,
     (await rawReq(cliPub24.port, "/api/cli-tools/codex-profiles", pub24)).status],
    [404, 404]);
} finally { cliPub24.child.kill(); }
const cliOff24 = await startSidecar({
  DATA_DIR: dataDir, YUR_VERSION: "1.13.4", HOME: home24,
});
try {
  check("cli-profiles flag mati fallback",
    [(await rawReq(cliOff24.port, "/api/cli-tools/hermes-profiles", auth)).json?.fallback,
     (await rawReq(cliOff24.port, "/api/cli-tools/codex-profiles", auth)).json?.fallback],
    [true, true]);
} finally { cliOff24.child.kill(); }
const cliWrite24 = await startSidecar({
  YUR_API_RUST: "1", YUR_API_RUST_WRITE: "1", DATA_DIR: dataDir,
  YUR_VERSION: "1.13.4", HOME: home24,
  YUR_INTERNAL_INVALIDATE_TOKEN: INVALIDATE_TOKEN,
});
try {
  const notifyW24 = notifyTotals();
  check("cli-profiles flag tulis nyala tetap Rust read-only nol notify",
    [(await rawReq(cliWrite24.port, "/api/cli-tools/hermes-profiles", auth)).json,
     (await rawReq(cliWrite24.port, "/api/cli-tools/codex-profiles", auth)).json,
     notifyTotals()],
    [await refHermes24(), refCodex24(), notifyW24]);
} finally { cliWrite24.child.kill(); }


// ===== Batch API #26: tunnel status via kanal state Node =====
// GET /api/tunnel/status (getTunnelStatus +
// getTailscaleStatus + getDownloadStatus; probe proses
// Node lewat kanal state internal tri-state, assembly
// settings DB + DATA_DIR/tunnel/state.json di Rust).
// Konstanta/logika diekstrak source JS hidup;
// referensi mereplikasi manager + route apa adanya.
const tunnelStatusRouteSrc = fs.readFileSync(
  path.join(repoRoot, "src/app/api/tunnel/status/route.js"), "utf8");
const cfManagerSrc26 = fs.readFileSync(
  path.join(repoRoot, "src/lib/tunnel/cloudflare/manager.js"), "utf8");
const tsManagerSrc26 = fs.readFileSync(
  path.join(repoRoot, "src/lib/tunnel/tailscale/manager.js"), "utf8");
const cloudflaredSrc26 = fs.readFileSync(
  path.join(repoRoot, "src/lib/tunnel/cloudflare/cloudflared.js"), "utf8");
const tunnelSharedStateSrc26 = fs.readFileSync(
  path.join(repoRoot, "src/lib/tunnel/shared/state.js"), "utf8");
const tunnelStateSrc26 = fs.readFileSync(
  path.join(repoRoot, "src/lib/yur/tunnelState.js"), "utf8");
const tunnelStateRouteSrc26 = fs.readFileSync(
  path.join(repoRoot, "src/app/api/yur/internal/tunnel-state/route.js"), "utf8");
const dashboardGuardSrc26 = fs.readFileSync(
  path.join(repoRoot, "src/dashboardGuard.js"), "utf8");
check("tunnel-status konstanta source JS (route/manager/state/guard)",
  [tunnelStatusRouteSrc.includes(
     'import { getTunnelStatus, getTailscaleStatus, getDownloadStatus } from "@/lib/tunnel";'),
   tunnelStatusRouteSrc.includes("return NextResponse.json({ ...probes, download });"),
   cfManagerSrc26.includes("const settingsEnabled = settings.tunnelEnabled === true;"),
   cfManagerSrc26.includes("const running = settingsEnabled ? isCloudflaredRunning() : false;"),
   cfManagerSrc26.includes("enabled: settingsEnabled && running,"),
   cfManagerSrc26.includes("const publicUrl = shortId ? `https://r${shortId}.abc-tunnel.us` : \"\";"),
   tsManagerSrc26.includes("const settingsEnabled = settings.tailscaleEnabled === true;"),
   tsManagerSrc26.includes("const loggedIn = settingsEnabled ? isTailscaleLoggedIn() : false;"),
   tsManagerSrc26.includes("const running = loggedIn ? isTailscaleRunning() : false;"),
   tsManagerSrc26.includes('const tunnelUrl = settings.tailscaleUrl || "";'),
   cloudflaredSrc26.includes(
     "return { downloading: dlState.downloading, progress: dlState.progress };"),
   tunnelSharedStateSrc26.includes('const STATE_FILE = path.join(TUNNEL_DIR, "state.json");'),
   tunnelSharedStateSrc26.includes('const TUNNEL_DIR = path.join(DATA_DIR, "tunnel");'),
   tunnelStateSrc26.includes(
     'export const TUNNEL_STATE_PATH = "/api/yur/internal/tunnel-state";'),
   tunnelStateSrc26.includes("settings.tunnelEnabled === true"),
   tunnelStateSrc26.includes("settings.tailscaleEnabled === true"),
   tunnelStateRouteSrc26.includes('} from "@/lib/tunnel";'),
   tunnelStateRouteSrc26.includes('import { getSettings } from "@/lib/localDb";'),
   dashboardGuardSrc26.includes("pathname === TUNNEL_STATE_PATH"),
   dashboardGuardSrc26.includes('"/api/tunnel",'),
   // Status BUKAN local-only (enable/disable/tailscale-* iya).
   !dashboardGuardSrc26.includes('"/api/tunnel/status",'),
   DEFAULT_SETTINGS.tunnelEnabled === false &&
     DEFAULT_SETTINGS.tailscaleEnabled === false &&
     DEFAULT_SETTINGS.tailscaleUrl === ""],
  Array(22).fill(true));
// Referensi assembly manager + route persis, dari
// settings mentah DB + snapshot kanal + state.json.
function refTunnel26(rawSettings, snap, stateObj) {
  const s = { ...DEFAULT_SETTINGS, ...rawSettings };
  const tEnabled = s.tunnelEnabled === true;
  const shortId = stateObj?.shortId || "";
  const tRunning = tEnabled ? snap.tunnelRunning : false;
  const tunnel = {
    enabled: tEnabled && tRunning,
    settingsEnabled: tEnabled,
    tunnelUrl: stateObj?.tunnelUrl || "",
    shortId,
    publicUrl: shortId ? `https://r${shortId}.abc-tunnel.us` : "",
    running: tRunning,
  };
  const tsEnabled = s.tailscaleEnabled === true;
  const loggedIn = tsEnabled ? snap.tailscaleLoggedIn : false;
  const tsRunning = loggedIn ? snap.tailscaleRunning : false;
  const tailscale = {
    enabled: tsEnabled && tsRunning,
    settingsEnabled: tsEnabled,
    tunnelUrl: s.tailscaleUrl || "",
    running: tsRunning,
    loggedIn,
  };
  return { tunnel, tailscale, download: snap.download };
}
const tunnelStateFile26 = path.join(dataDir, "tunnel", "state.json");
const writeTunnelStateFile26 = (content) => {
  if (content === null) {
    fs.rmSync(tunnelStateFile26, { force: true });
    return;
  }
  fs.mkdirSync(path.dirname(tunnelStateFile26), { recursive: true });
  fs.writeFileSync(tunnelStateFile26,
    typeof content === "string" ? content : JSON.stringify(content));
};
const snap26 = (tunnelRunning, tailscaleLoggedIn, tailscaleRunning,
  download = { downloading: false, progress: 0 }) =>
  ({ v: 1, tunnelRunning, tailscaleLoggedIn, tailscaleRunning, download });
const tunnel26 = await startSidecar({
  YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
  YUR_INTERNAL_STATE_TOKEN: STATE_TOKEN,
});
try {
  const hits26 = fallbackHits;
  const notify26 = notifyTotals();
  const stateHits26 = tunnelStateHits.length;
  // Off/off tanpa state.json: snapshot null semua.
  writeTunnelStateFile26(null);
  let settings26 = { password: "$2a$hash" };
  setSettings(settings26);
  tunnelStatePayload = snap26(null, null, null);
  const off26 = await rawReq(tunnel26.port, "/api/tunnel/status", auth);
  check("tunnel-status off/off status+vary+persis referensi",
    [off26.status, off26.headers.vary, off26.json],
    [200, "Origin", refTunnel26(settings26, tunnelStatePayload, null)]);
  check("tunnel-status fetch state token benar tanpa cookie klien",
    tunnelStateHits.slice(stateHits26)
      .every((h) => h.token === STATE_TOKEN && !h.cookie) &&
      tunnelStateHits.length > stateHits26,
    true);
  // On/on jalan semua + download aktif + state.json.
  const stateObj26 = { shortId: "abc234",
    tunnelUrl: "https://x.trycloudflare.com" };
  writeTunnelStateFile26(stateObj26);
  settings26 = { password: "$2a$hash", tunnelEnabled: true,
    tailscaleEnabled: true, tailscaleUrl: "https://host.ts.net" };
  setSettings(settings26);
  tunnelStatePayload = snap26(true, true, true,
    { downloading: true, progress: 42 });
  const settingsRow26 = db.prepare(
    "SELECT data FROM settings WHERE id = 1").get().data;
  const on26 = await rawReq(tunnel26.port, "/api/tunnel/status?x=1", auth);
  check("tunnel-status on/on + download + query diabaikan persis referensi",
    [on26.status, on26.json],
    [200, refTunnel26(settings26, tunnelStatePayload, stateObj26)]);
  check("tunnel-status nol mutasi settings/state.json + nol notify",
    [db.prepare("SELECT data FROM settings WHERE id = 1").get().data,
     fs.readFileSync(tunnelStateFile26, "utf8"), notifyTotals()],
    [settingsRow26, JSON.stringify(stateObj26), notify26]);
  // Kombinasi gating lain persis referensi.
  for (const [label, raw, snap] of [
    ["tunnel on mati, tailscale belum login",
      { password: "$2a$hash", tunnelEnabled: true, tailscaleEnabled: true,
        tailscaleUrl: "https://host.ts.net" },
      snap26(false, false, null)],
    ["tunnel off probe true diabaikan, tailscale login tak jalan",
      { password: "$2a$hash", tunnelEnabled: false, tailscaleEnabled: true },
      snap26(true, true, false)],
    ["enabled bukan boolean true = mati",
      { password: "$2a$hash", tunnelEnabled: "true", tailscaleEnabled: 1 },
      snap26(null, null, null)],
    ["download selesai + progress >100 server bohong",
      { password: "$2a$hash" },
      snap26(null, null, null, { downloading: true, progress: 150 })],
  ]) {
    setSettings(raw);
    tunnelStatePayload = snap;
    check(`tunnel-status ${label} persis referensi`,
      (await rawReq(tunnel26.port, "/api/tunnel/status", auth)).json,
      refTunnel26(raw, snap, stateObj26));
  }
  // Token internal kiriman klien (tunggal) diabaikan:
  // auth tetap cookie, fetch internal tetap token state.
  setSettings(settings26);
  tunnelStatePayload = snap26(true, true, true);
  const clientToken26 = await rawReq(tunnel26.port, "/api/tunnel/status",
    { ...auth, "x-yur-internal-token": "token-klien-sampah" });
  check("tunnel-status token internal klien diabaikan, fetch tetap token state",
    [clientToken26.status, clientToken26.json,
     tunnelStateHits.at(-1).token],
    [200, refTunnel26(settings26, tunnelStatePayload, stateObj26),
     STATE_TOKEN]);
  // BUKAN local-only: sesi sah dari host/origin asing
  // tetap 200 (headroom extras akan 403 di sini).
  check("tunnel-status auth sesi host asing 200 (bukan local-only) + CLI 200",
    [(await rawReq(tunnel26.port, "/api/tunnel/status",
       { ...auth, host: "tunnel.example",
         origin: "https://evil.example" })).status,
     (await rawReq(tunnel26.port, "/api/tunnel/status",
       { "x-9r-cli-token": CLI_TOKEN })).status],
    [200, 200]);
  // Guard anon: 401, token state klien bukan auth
  // dashboard, nol fetch state.
  const stateHitsAnon26 = tunnelStateHits.length;
  check("tunnel-status anon 401 + anon bawa token state tetap 401",
    [(await rawReq(tunnel26.port, "/api/tunnel/status", {})).status,
     (await rawReq(tunnel26.port, "/api/tunnel/status",
       { "x-yur-internal-token": STATE_TOKEN })).status,
     tunnelStateHits.length],
    [401, 401, stateHitsAnon26]);
  setSettings({ requireLogin: false });
  tunnelStatePayload = snap26(null, null, null);
  check("tunnel-status requireLogin=false lokal 200 + origin asing 401",
    [(await rawReq(tunnel26.port, "/api/tunnel/status",
       { host: `127.0.0.1:${tunnel26.port}` })).status,
     (await rawReq(tunnel26.port, "/api/tunnel/status",
       { origin: "https://evil.example" })).status],
    [200, 401]);
  setSettings(settings26);
  tunnelStatePayload = snap26(true, true, true);
  // Header ganda fallback SEBELUM publik/auth/fetch:
  // token internal ganda + cookie ganda via socket mentah.
  const net26 = await import("node:net");
  const rawSocket26 = (lines) => new Promise((resolve, reject) => {
    const sock = net26.connect(tunnel26.port, "127.0.0.1", () => {
      sock.write(lines.join("\r\n") + "\r\nConnection: close\r\n\r\n");
    });
    let buf = "";
    const timer = setTimeout(() => { sock.destroy(); resolve(buf); }, 5000);
    sock.on("data", (c) => buf += c);
    sock.on("end", () => { clearTimeout(timer); resolve(buf); });
    sock.on("error", (e) => { clearTimeout(timer); reject(e); });
  });
  const hitsDup26 = fallbackHits;
  const stateHitsDup26 = tunnelStateHits.length;
  const dupToken26 = await rawSocket26([
    "GET /api/tunnel/status HTTP/1.1", "Host: 127.0.0.1",
    `Cookie: ${auth.cookie}`,
    "x-yur-internal-token: satu", "x-yur-internal-token: dua",
  ]);
  const dupCookie26 = await rawSocket26([
    "GET /api/tunnel/status HTTP/1.1", "Host: 127.0.0.1",
    `Cookie: ${auth.cookie}`, `Cookie: ${auth.cookie}`,
  ]);
  check("tunnel-status fallback header ganda token/cookie + strip token + nol fetch",
    [dupToken26.includes('"fallback":true'),
     dupToken26.includes('"internalToken":false'),
     dupCookie26.includes('"fallback":true'),
     fallbackHits, tunnelStateHits.length],
    [true, true, true, hitsDup26 + 2, stateHitsDup26]);
  // Method/kapital/slash/subpath/encode fallback Node;
  // token internal klien dibuang di proxy.
  const hitsVariant26 = fallbackHits;
  for (const [label, p, method] of [
    ["POST", "/api/tunnel/status", "POST"],
    ["kapital", "/API/TUNNEL/STATUS", "GET"],
    ["slash", "/api/tunnel/status/", "GET"],
    ["subpath", "/api/tunnel/status/extra", "GET"],
    ["ter-encode", "/api/tunnel/%73tatus", "GET"],
  ]) {
    const headers26 = { ...auth, "x-yur-internal-token": STATE_TOKEN };
    const r = method === "GET"
      ? await rawReq(tunnel26.port, p, headers26)
      : await rawReqBody(tunnel26.port, p, headers26, method, "");
    check(`tunnel-status fallback ${label} + token internal dibuang`,
      [r.json?.fallback, r.json?.internalToken], [true, false]);
  }
  const head26 = await rawReq(tunnel26.port, "/api/tunnel/status", auth, "HEAD");
  check("tunnel-status fallback HEAD (body kosong, hit fallback)",
    [head26.status, fallbackHits], [200, hitsVariant26 + 6]);
  // Enable/disable/tailscale-* + path internal tidak
  // didaftarkan: 404 sidecar tanpa fallback/fetch.
  const hits40426 = fallbackHits;
  const stateHits40426 = tunnelStateHits.length;
  const notFound26 = [];
  for (const [p, method] of [
    ["/api/yur/internal/tunnel-state", "GET"],
    ["/api/tunnel/enable", "POST"],
    ["/api/tunnel/disable", "POST"],
    ["/api/tunnel/tailscale-enable", "POST"],
    ["/api/tunnel/tailscale-disable", "POST"],
    ["/api/tunnel/tailscale-check", "POST"],
    ["/api/tunnel/tailscale-install", "POST"],
  ]) {
    const r = method === "GET"
      ? await rawReq(tunnel26.port, p, auth)
      : await rawReqBody(tunnel26.port, p, auth, method, "");
    notFound26.push(r.status);
  }
  check("tunnel enable/disable/tailscale-*/internal 404 sidecar nol fallback/fetch",
    [notFound26, fallbackHits, tunnelStateHits.length],
    [Array(7).fill(404), hits40426, stateHits40426]);
  // State aneh / skew / fetch gagal = fallback utuh,
  // lalu pulih.
  const hitsBadState26 = fallbackHits;
  for (const [label, payload] of [
    ["versi 2", { ...snap26(true, true, true), v: 2 }],
    ["kunci ekstra url", { ...snap26(true, true, true),
      tunnelUrl: "https://bocor.example" }],
    ["tunnelRunning string", snap26("yes", true, true)],
    ["loggedIn angka", snap26(true, 1, true)],
    ["progress negatif", snap26(true, true, true,
      { downloading: false, progress: -1 })],
    ["progress pecahan", snap26(true, true, true,
      { downloading: false, progress: 42.5 })],
    ["progress string", snap26(true, true, true,
      { downloading: false, progress: "42" })],
    ["download hilang", { v: 1, tunnelRunning: true,
      tailscaleLoggedIn: true, tailscaleRunning: true }],
    ["skew enabled snapshot null", snap26(null, null, null)],
    ["skew loggedIn true running null", snap26(true, true, null)],
  ]) {
    tunnelStatePayload = payload;
    check(`tunnel-status fallback state ${label}`,
      (await rawReq(tunnel26.port, "/api/tunnel/status", auth))
        .json?.fallback, true);
  }
  tunnelStateRaw = '{"v":1,"v":1,"tunnelRunning":true,' +
    '"tailscaleLoggedIn":true,"tailscaleRunning":true,' +
    '"download":{"downloading":false,"progress":0}}';
  check("tunnel-status fallback state kunci duplikat",
    (await rawReq(tunnel26.port, "/api/tunnel/status", auth))
      .json?.fallback, true);
  tunnelStateRaw = JSON.stringify({ ...snap26(true, true, true),
    pad: "x".repeat(70_000) });
  check("tunnel-status fallback state >64KiB",
    (await rawReq(tunnel26.port, "/api/tunnel/status", auth))
      .json?.fallback, true);
  tunnelStateRaw = null;
  tunnelStateRedirect = true;
  check("tunnel-status fallback state redirect tidak diikuti",
    (await rawReq(tunnel26.port, "/api/tunnel/status", auth))
      .json?.fallback, true);
  tunnelStateRedirect = false;
  tunnelStateFail = true;
  check("tunnel-status fallback fetch state gagal",
    (await rawReq(tunnel26.port, "/api/tunnel/status", auth))
      .json?.fallback, true);
  tunnelStateFail = false;
  tunnelStatePayload = snap26(true, true, true);
  check("tunnel-status pulih Rust sesudah state normal + fallback hanya yang dirancang",
    [(await rawReq(tunnel26.port, "/api/tunnel/status", auth)).json,
     fallbackHits],
    [refTunnel26(settings26, tunnelStatePayload, stateObj26),
     hitsBadState26 + 14]);
  // state.json aneh: korup/bukan-objek/falsy = kosong
  // persis loadState; duplikat terakhir menang; bentuk
  // beda tafsir = fallback, lalu pulih.
  for (const [label, content, stateRef] of [
    ["korup", "bukan-json", null],
    ["array", "[1,2]", null],
    ["falsy", { shortId: false, tunnelUrl: 0 }, { shortId: "", tunnelUrl: "" }],
    ["duplikat terakhir menang",
      '{"shortId":"lamaaa","shortId":"baruuu","tunnelUrl":"https://u.example"}',
      { shortId: "baruuu", tunnelUrl: "https://u.example" }],
  ]) {
    writeTunnelStateFile26(content);
    check(`tunnel-status state.json ${label} persis referensi`,
      (await rawReq(tunnel26.port, "/api/tunnel/status", auth)).json,
      refTunnel26(settings26, tunnelStatePayload, stateRef));
  }
  const hitsBadFile26 = fallbackHits;
  for (const [label, content] of [
    ["shortId angka", { shortId: 123, tunnelUrl: "https://u.example" }],
    ["tunnelUrl objek", { shortId: "abc234", tunnelUrl: { x: 1 } }],
    ["lone surrogate", '{"shortId":"\\ud800"}'],
    ["overflow", '{"shortId":1e999}'],
    [">64KiB", JSON.stringify({ shortId: "abc234",
      tunnelUrl: "https://u.example", pad: "x".repeat(70_000) })],
  ]) {
    writeTunnelStateFile26(content);
    check(`tunnel-status fallback state.json ${label}`,
      (await rawReq(tunnel26.port, "/api/tunnel/status", auth))
        .json?.fallback, true);
  }
  setSettings({ ...settings26, tailscaleUrl: 42 });
  writeTunnelStateFile26(stateObj26);
  check("tunnel-status fallback tailscaleUrl settings angka",
    (await rawReq(tunnel26.port, "/api/tunnel/status", auth))
      .json?.fallback, true);
  setSettings(settings26);
  check("tunnel-status pulih sesudah state.json/settings normal",
    [(await rawReq(tunnel26.port, "/api/tunnel/status", auth)).json,
     fallbackHits, notifyTotals()],
    [refTunnel26(settings26, tunnelStatePayload, stateObj26),
     hitsBadFile26 + 6, notify26]);
  check("tunnel-status fallback hanya kasus yang dirancang di main",
    fallbackHits, hits26 + 2 + 6 + 14 + 6);
} finally { tunnel26.child.kill(); }
// Mode publik: 404 sebelum auth/fetch; tanpa tanda
// publik (loopback admin) tetap Rust.
const tunnelPub26 = await startSidecar({
  YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
  YUR_PUBLIC_MODE: "1", YUR_INTERNAL_STATE_TOKEN: STATE_TOKEN,
});
try {
  const stateHitsPub26 = tunnelStateHits.length;
  const hitsPub26 = fallbackHits;
  check("tunnel-status mode publik 404 + nol fetch/fallback, loopback tetap 200",
    [(await rawReq(tunnelPub26.port, "/api/tunnel/status",
       { "x-yur-public": "1", ...auth })).status,
     (await rawReq(tunnelPub26.port, "/api/tunnel/status",
       { "x-yur-public": "1" })).status,
     tunnelStateHits.length, fallbackHits,
     (await rawReq(tunnelPub26.port, "/api/tunnel/status", auth)).status],
    [404, 404, stateHitsPub26, hitsPub26, 200]);
} finally { tunnelPub26.child.kill(); }
const tunnelOff26 = await startSidecar({
  DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
  YUR_INTERNAL_STATE_TOKEN: STATE_TOKEN,
});
try {
  check("tunnel-status flag mati fallback",
    (await rawReq(tunnelOff26.port, "/api/tunnel/status", auth))
      .json?.fallback, true);
} finally { tunnelOff26.child.kill(); }
const tunnelNoToken26 = await startSidecar({
  YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
});
try {
  const stateHitsNoToken26 = tunnelStateHits.length;
  check("tunnel-status tanpa token state fallback tanpa fetch",
    [(await rawReq(tunnelNoToken26.port, "/api/tunnel/status", auth))
       .json?.fallback,
     tunnelStateHits.length],
    [true, stateHitsNoToken26]);
} finally { tunnelNoToken26.child.kill(); }
const tunnelWrongToken26 = await startSidecar({
  YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
  YUR_INTERNAL_STATE_TOKEN: "token-state-salah-0123456789abcdef0123",
});
try {
  check("tunnel-status token state salah fallback (mock 403)",
    (await rawReq(tunnelWrongToken26.port, "/api/tunnel/status", auth))
      .json?.fallback, true);
} finally { tunnelWrongToken26.child.kill(); }
const tunnelWrite26 = await startSidecar({
  YUR_API_RUST: "1", YUR_API_RUST_WRITE: "1", DATA_DIR: dataDir,
  YUR_VERSION: "1.13.4", YUR_INTERNAL_STATE_TOKEN: STATE_TOKEN,
  YUR_INTERNAL_INVALIDATE_TOKEN: INVALIDATE_TOKEN,
});
try {
  const notifyW26 = notifyTotals();
  check("tunnel-status flag tulis nyala tetap Rust read-only nol notify",
    [(await rawReq(tunnelWrite26.port, "/api/tunnel/status", auth)).json,
     notifyTotals()],
    [refTunnel26({ password: "$2a$hash", tunnelEnabled: true,
       tailscaleEnabled: true, tailscaleUrl: "https://host.ts.net" },
       snap26(true, true, true),
       { shortId: "abc234", tunnelUrl: "https://x.trycloudflare.com" }),
     notifyW26]);
} finally { tunnelWrite26.child.kill(); }
writeTunnelStateFile26(null);
setSettings({ password: "$2a$hash" });
tunnelStatePayload = snap26(null, null, null);

// ===== Batch #27: tags + search-by-model + combos presets =====
{
  const repoRoot27 = path.resolve(here, "../../..");
  const { PROVIDER_MODELS } = await import(pathToFileURL(path.join(repoRoot27, "open-sse/config/providerModels.js")));
  const REGISTRY27 = (await import(pathToFileURL(path.join(repoRoot27, "open-sse/providers/registry/index.js")))).default;
  const { ollamaModels } = await import(pathToFileURL(path.join(repoRoot27, "open-sse/config/ollamaModels.js")));
  const { CLI_TOOLS } = await import(pathToFileURL(path.join(repoRoot27, "src/shared/constants/cliTools.js")));
  const CATS27 = ["free", "freeTier", "oauth", "apikey", "webCookie"];
  const AI27 = {};
  for (const cat of CATS27) for (const r of REGISTRY27) {
    if (r.category !== cat) continue;
    AI27[r.id] = { id: r.id, name: r.display?.name, alias: r.uiAlias || r.alias };
  }
  const ALIAS27 = Object.values(AI27).reduce((a, p) => { a[p.alias] = p.id; return a; }, {});
  const refSearch27 = (raw) => {
    const q = (raw || "").trim().toLowerCase();
    if (!q || q.length < 2) return { query: q, providers: [] };
    const byId = new Map();
    for (const [alias, models] of Object.entries(PROVIDER_MODELS)) {
      if (!Array.isArray(models) || !models.length) continue;
      const matched = [];
      for (const m of models) {
        const id = String(m?.id || ""), name = String(m?.name || "");
        if (id.toLowerCase().includes(q) || name.toLowerCase().includes(q)) {
          matched.push(id);
          if (matched.length >= 10) break;
        }
      }
      if (!matched.length) continue;
      const id = ALIAS27[alias] || alias;
      byId.set(id, { id, name: AI27[id]?.name || id, matchType: "model", matchedModels: matched });
    }
    for (const [id, info] of Object.entries(AI27)) {
      if (byId.has(id)) continue;
      if (String(info?.name || "").toLowerCase().includes(q))
        byId.set(id, { id, name: info.name, matchType: "name", matchedModels: [] });
    }
    const providers = [...byId.values()].sort((a, b) =>
      a.matchType !== b.matchType ? (a.matchType === "model" ? -1 : 1)
        : a.name.localeCompare(b.name)).slice(0, 100);
    return { query: q, providers };
  };
  const refPresets27 = (source, existing) => {
    const seen = new Set(); const items = [];
    const push = (name, models) => {
      if (!/^[a-zA-Z0-9_.\-]+$/.test(name || "") || seen.has(name) || !models?.length) return;
      seen.add(name); items.push({ name, models });
    };
    const alias = source === "cursor" ? "cu" : "cc";
    for (const e of PROVIDER_MODELS[alias] || []) if (e?.id) push(e.id, [`${alias}/${e.id}`]);
    if (source === "claude") {
      for (const e of CLI_TOOLS.claude?.defaultModels || []) {
        const name = e.alias || e.id;
        if (name && e.defaultValue) push(name, [e.defaultValue]);
      }
      for (const a of CLI_TOOLS.claude?.modelAliases || []) {
        if (seen.has(a)) continue;
        const t = { default: "cc/claude-sonnet-5", opusplan: "cc/claude-opus-5" }[a];
        if (t) push(a, [t]);
      }
    }
    const out = items.map((i) => ({ ...i, exists: existing.includes(i.name) }));
    return { source, items: out,
      toCreate: out.filter((i) => !i.exists).length,
      toSkip: out.filter((i) => i.exists).length };
  };
  // Source assert: logika JS asli berubah tanpa Rust/golden
  // ikut = merah di sini, bukan hijau palsu.
  const srcTags27 = fs.readFileSync(path.join(repoRoot27, "src/app/api/tags/route.js"), "utf8");
  const srcSearch27 = fs.readFileSync(path.join(repoRoot27, "src/app/api/providers/search-by-model/route.js"), "utf8");
  const srcPresets27 = fs.readFileSync(path.join(repoRoot27, "src/app/api/combos/presets/route.js"), "utf8");
  const srcComboPresets27 = fs.readFileSync(path.join(repoRoot27, "src/lib/comboPresets.js"), "utf8");
  check("batch27 source assert tags CORS+ollamaModels",
    srcTags27.includes('"Access-Control-Allow-Origin": "*"') &&
    srcTags27.includes('"Access-Control-Allow-Methods": "GET, OPTIONS"') &&
    srcTags27.includes('"Access-Control-Allow-Headers": "*"') &&
    srcTags27.includes("ollamaModels"), true);
  check("batch27 source assert search cap+localeCompare",
    srcSearch27.includes("MAX_MODELS_PER_PROVIDER = 10") &&
    srcSearch27.includes("MAX_PROVIDERS = 100") &&
    srcSearch27.includes("a.name.localeCompare(b.name)") &&
    srcSearch27.includes("ALIAS_TO_ID[alias]") &&
    srcSearch27.includes('.trim().toLowerCase()') &&
    srcSearch27.includes("q.length < 2") &&
    srcSearch27.includes(".slice(0, MAX_PROVIDERS)"), true);
  check("batch27 source assert presets cursor aktif+source",
    srcPresets27.includes('c.provider === "cursor" && c.isActive !== false') &&
    srcPresets27.includes("source must be 'cursor' or 'claude'") &&
    srcComboPresets27.includes("buildPresetItems") &&
    srcComboPresets27.includes("cc/claude-sonnet-5") &&
    srcComboPresets27.includes("cc/claude-opus-5"), true);
  const auth27 = { cookie: `auth_token=${TOKENS.plain}` };
  const s27 = await startSidecar({ YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4" });
  try {
    const hits27 = fallbackHits;
    // Fixture exists/toSkip + cursor nonaktif: combo bernama
    // preset "default" dan koneksi cursor isActive=0.
    db.prepare("INSERT INTO combos VALUES ('c27','default',NULL,'[\"cc/claude-sonnet-5\"]','2026-12-18T01:00:00.000Z','2026-12-18T01:00:00.000Z')").run();
    db.prepare("INSERT INTO providerConnections (id, provider, isActive, data, createdAt, updatedAt) VALUES ('cur27','cursor',0,'{}','2026-12-18T01:00:00.000Z','2026-12-18T01:00:00.000Z')").run();
    const tags27 = await rawReq(s27.port, "/api/tags", auth27);
    check("tags persis ollamaModels JS hidup", tags27.json, ollamaModels);
    check("tags CORS header persis JS + Vary",
      [tags27.headers["access-control-allow-origin"],
       tags27.headers["access-control-allow-methods"],
       tags27.headers["access-control-allow-headers"],
       tags27.headers["vary"], tags27.headers["content-type"]],
      ["*", "GET, OPTIONS", "*", "Origin", "application/json"]);
    for (const q of ["claude", "gpt", "sonnet", "a", "", "  Claude  ", "zzzzqq", "te", "code", "api"]) {
      check(`search-by-model q=${JSON.stringify(q)} persis referensi`,
        (await rawReq(s27.port, `/api/providers/search-by-model?q=${encodeURIComponent(q)}`, auth27)).json,
        refSearch27(q));
    }
    check("search-by-model tanpa q persis referensi",
      (await rawReq(s27.port, "/api/providers/search-by-model", auth27)).json, refSearch27(""));
    const cap27 = await rawReq(s27.port, "/api/providers/search-by-model?q=te", auth27);
    check("search cap100 kena + tanpa CORS",
      [cap27.json.providers.length, refSearch27("te").providers.length,
       cap27.headers["access-control-allow-origin"] ?? null],
      [100, 100, null]);
    const name27 = await rawReq(s27.port, "/api/providers/search-by-model?q=api", auth27);
    check("search matchType name teruji",
      name27.json.providers.filter((x) => x.matchType === "name").length > 5, true);
    // Sorting ambigu tanda baca -> fallback Node utuh.
    for (const q of ["cloud", "qwen", "open"]) {
      const r = await rawReq(s27.port, `/api/providers/search-by-model?q=${q}`, auth27);
      check(`search sorting ambigu q=${q} fallback`, r.json?.fallback, true);
    }
    // Query duplikat nilai pertama + ter-encode persis referensi.
    check("search query duplikat nilai pertama",
      (await rawReq(s27.port, "/api/providers/search-by-model?q=claude&q=gpt", auth27)).json,
      refSearch27("claude"));
    check("search query ter-encode",
      (await rawReq(s27.port, "/api/providers/search-by-model?q=%20Claude%20", auth27)).json,
      refSearch27(" Claude "));
    const existing27 = db.prepare("SELECT name FROM combos").all().map((r) => r.name);
    for (const src of ["claude", "cursor"]) {
      check(`combos presets ${src} persis referensi`,
        (await rawReq(s27.port, `/api/combos/presets?source=${src}`, auth27)).json,
        refPresets27(src, existing27));
    }
    const presets27 = await rawReq(s27.port, "/api/combos/presets?source=claude", auth27);
    check("presets exists=true + toSkip teruji, tanpa CORS",
      [presets27.json.items.find((i) => i.name === "default")?.exists,
       presets27.json.toSkip >= 1,
       presets27.headers["access-control-allow-origin"] ?? null],
      [true, true, null]);
    // Cursor aktif: katalog live Node -> fallback end-to-end.
    db.prepare("UPDATE providerConnections SET isActive=1 WHERE id='cur27'").run();
    check("presets cursor aktif fallback",
      (await rawReq(s27.port, "/api/combos/presets?source=cursor", auth27)).json?.fallback, true);
    db.prepare("DELETE FROM providerConnections WHERE id='cur27'").run();
    check("combos presets source invalid 400 persis JS",
      [(await rawReq(s27.port, "/api/combos/presets?source=x", auth27)).status,
       (await rawReq(s27.port, "/api/combos/presets", auth27)).json],
      [400, { error: "source must be 'cursor' or 'claude'" }]);
    const anonTags27 = await rawReq(s27.port, "/api/tags");
    check("batch27 anon 401 tanpa CORS",
      [anonTags27.status, anonTags27.headers["access-control-allow-origin"] ?? null],
      [401, null]);
    check("batch27 anon 401 nol fallback + source invalid anon tetap 401",
      [(await rawReq(s27.port, "/api/providers/search-by-model?q=claude")).status,
       (await rawReq(s27.port, "/api/combos/presets?source=claude")).status,
       (await rawReq(s27.port, "/api/combos/presets?source=x")).status,
       fallbackHits],
      [401, 401, 401, hits27 + 4]);
    // Header ganda -> fallback sebelum publik/auth.
    check("batch27 header ganda fallback",
      (await rawReq(s27.port, "/api/tags",
        { ...auth27, "x-9r-cli-token": ["satu", "dua"] })).json?.fallback,
      true);
    // OPTIONS/HEAD tags tetap Node (fallback), bukan Rust.
    for (const m27 of ["OPTIONS", "HEAD"]) {
      const hitsM27 = fallbackHits;
      const r = await rawReq(s27.port, "/api/tags", auth27, m27);
      check(`batch27 tags ${m27} fallback`,
        [r.json?.fallback ?? null, fallbackHits], [m27 === "HEAD" ? null : true, hitsM27 + 1]);
    }
    // Varian/method/non-ASCII/preview/health tetap Node (fallback).
    for (const [label, path27, opts] of [
      ["tags kapital", "/API/TAGS", auth27],
      ["tags slash", "/api/tags/", auth27],
      ["search subpath", "/api/providers/search-by-model/x?q=claude", auth27],
      ["presets POST", "/api/combos/presets", auth27],
      ["preview POST tetap Node", "/api/combos/preview", auth27],
      ["health tetap Node", "/api/combos/health", auth27],
      ["search non-ascii fallback", "/api/providers/search-by-model?q=claud%C3%A9", auth27],
    ]) {
      const method27 = label.includes("POST") ? "POST" : "GET";
      const r = method27 === "POST"
        ? await rawReqBody(s27.port, path27, opts, "POST", {})
        : await rawReq(s27.port, path27, opts);
      check(`batch27 fallback ${label}`, r.json?.fallback, true);
    }
  } finally { s27.child.kill(); }
  const pub27 = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4", YUR_PUBLIC_MODE: "1",
  });
  try {
    const pubTags27 = await rawReq(pub27.port, "/api/tags",
      { "x-yur-public": "1", ...auth27 });
    check("batch27 mode publik 404 tanpa CORS",
      [pubTags27.status,
       (await rawReq(pub27.port, "/api/providers/search-by-model?q=claude",
         { "x-yur-public": "1", ...auth27 })).status,
       (await rawReq(pub27.port, "/api/combos/presets?source=claude",
         { "x-yur-public": "1", ...auth27 })).status,
       pubTags27.headers["access-control-allow-origin"] ?? null],
      [404, 404, 404, null]);
  } finally { pub27.child.kill(); }
  const off27 = await startSidecar({ DATA_DIR: dataDir, YUR_VERSION: "1.13.4" });
  try {
    check("batch27 flag mati fallback",
      [(await rawReq(off27.port, "/api/tags", auth27)).json?.fallback,
       (await rawReq(off27.port, "/api/providers/search-by-model?q=claude", auth27)).json?.fallback,
       (await rawReq(off27.port, "/api/combos/presets?source=claude", auth27)).json?.fallback],
      [true, true, true]);
  } finally { off27.child.kill(); }
}

// ===== Batch #28: pxpipe/headroom (batch #25) + batas route belum di-port =====
{
  const repoRoot28 = path.resolve(here, "../../..");
  const logsRouteSrc28 = fs.readFileSync(
    path.join(repoRoot28, "src/app/api/pxpipe/logs/route.js"), "utf8");
  const statsRouteSrc28 = fs.readFileSync(
    path.join(repoRoot28, "src/app/api/pxpipe/stats/route.js"), "utf8");
  const extrasRouteSrc28 = fs.readFileSync(
    path.join(repoRoot28, "src/app/api/headroom/extras/route.js"), "utf8");
  const eventsSrc28 = fs.readFileSync(
    path.join(repoRoot28, "src/lib/pxpipe/events.js"), "utf8");
  const installSrc28 = fs.readFileSync(
    path.join(repoRoot28, "src/lib/pxpipe/install.js"), "utf8");
  const headroomProcSrc28 = fs.readFileSync(
    path.join(repoRoot28, "src/lib/headroom/process.js"), "utf8");
  // Source assert: konstanta/logika JS asli berubah tanpa Rust/golden
  // ikut = merah di sini, bukan hijau palsu.
  check("batch28 source assert pxpipe/headroom logs+stats",
    [logsRouteSrc28.includes(
       'const limit = Math.min(Number(searchParams.get("limit")) || 100, 500);'),
     logsRouteSrc28.includes("installLog: getInstallLogTail(),"),
     logsRouteSrc28.includes("events: readPxpipeEvents({ limit }).reverse(),"),
     statsRouteSrc28.includes(
       'const recentLimit = Math.min(Number(searchParams.get("limit")) || 100, 500);'),
     statsRouteSrc28.includes("return NextResponse.json(getPxpipeStats({ recentLimit }));"),
     extrasRouteSrc28.includes(
       'if (new URL(req.url).searchParams.get("log") === "1") {'),
     extrasRouteSrc28.includes("return NextResponse.json({ log: getInstallLogTail() });"),
     eventsSrc28.includes('const EVENTS_FILE = path.join(PXPIPE_DIR, "events.jsonl");'),
     eventsSrc28.includes('const ROTATED_FILE = path.join(PXPIPE_DIR, "events.jsonl.1");'),
     eventsSrc28.includes("const MAX_FILE_BYTES = 5 * 1024 * 1024;"),
     eventsSrc28.includes("for (const file of [ROTATED_FILE, EVENTS_FILE])"),
     eventsSrc28.includes(
       'ev.reason === "transform_error" || ev.reason === "timeout"'),
     eventsSrc28.includes("export function getPxpipeStats({ timelineDays = 30, recentLimit = 100 } = {})"),
     eventsSrc28.includes("ev.ts >= startOfToday"),
     eventsSrc28.includes("ev.ts >= startOfToday - DAY_MS"),
     eventsSrc28.includes("ev.ts >= now - 7 * DAY_MS"),
     eventsSrc28.includes("ev.ts >= now - 30 * DAY_MS"),
     eventsSrc28.includes("events.slice(-limit)"),
     installSrc28.includes("export function getInstallLogTail(maxLines = 200) {"),
     headroomProcSrc28.includes("export function getInstallLogTail(maxLines = 15) {")],
    Array(20).fill(true));

  const p28Dir = path.join(dataDir, "pxpipe");
  const h28Dir = path.join(dataDir, "headroom");
  fs.mkdirSync(p28Dir, { recursive: true });
  fs.mkdirSync(h28Dir, { recursive: true });
  const TZ28 = "Asia/Jakarta";
  const DAY28 = 86400000;
  const now28 = Date.now();
  const parts28 = zonedParts(now28, TZ28);
  const todayStart28 = zonedMidnightMs(parts28.year, parts28.month, parts28.day, TZ28);
  // Jam 02:00 lokal: kunci tanggal UTC event jatuh di bucket lokal yang sama.
  const at28 = (daysAgo) => todayStart28 - daysAgo * DAY28 + 2 * 3600000;
  const line28 = (o) => JSON.stringify(o);
  const eventsRotated28 = [
    line28({ ts: at28(40), applied: true, tokensBeforeEst: 200,
      tokensAfterEst: 100, tokensSavedEst: 100, imageCount: 1,
      durationMs: 10, tag: "rot-40d" }),
    line28({ ts: at28(8), applied: false, reason: "skipped", tag: "rot-8d" }),
  ];
  const eventsMain28 = [
    "bukan-json",
    line28({ ts: at28(3), applied: true, tokensBeforeEst: 250,
      tokensAfterEst: 100, tokensSavedEst: 150, imageCount: 0,
      durationMs: 40, tag: "main-3d" }),
    line28({ ts: at28(1), applied: true, tokensBeforeEst: 500,
      tokensAfterEst: 250, tokensSavedEst: 250, imageCount: 1,
      durationMs: 50, tag: "main-yest" }),
    line28({ ts: at28(0) + 1000, applied: true, tokensBeforeEst: 1000,
      tokensAfterEst: 400, tokensSavedEst: 600, imageCount: 2,
      durationMs: 120, tag: "main-today-applied" }),
    line28({ ts: at28(0) + 2000, applied: false, reason: "transform_error",
      durationMs: 30, tag: "main-today-error" }),
    line28({ ts: at28(0) + 3000, applied: false, reason: "timeout",
      durationMs: 20, tag: "main-today-timeout" }),
    line28({ ts: at28(0) + 4000, applied: false, reason: "bypass",
      tag: "main-today-bypass" }),
  ];
  fs.writeFileSync(path.join(p28Dir, "events.jsonl.1"),
    eventsRotated28.join("\n") + "\n");
  fs.writeFileSync(path.join(p28Dir, "events.jsonl"),
    eventsMain28.join("\n") + "\n");
  const pxLog28 = Array.from({ length: 205 }, (_, i) => `px-${i + 1}`);
  fs.writeFileSync(path.join(p28Dir, "install.log"),
    pxLog28.join("\r\n") + "\r\n");
  const hrLog28 = Array.from({ length: 20 }, (_, i) => `hr-${i + 1}`);
  fs.writeFileSync(path.join(h28Dir, "install.log"),
    hrLog28.join("\n") + "\n");

  const readEvents28 = () => {
    const events = [];
    for (const name of ["events.jsonl.1", "events.jsonl"]) {
      const text = fs.readFileSync(path.join(p28Dir, name), "utf8");
      for (const line of text.split("\n")) {
        if (!line) continue;
        try {
          const ev = JSON.parse(line);
          if (ev && typeof ev === "object") events.push(ev);
        } catch {}
      }
    }
    events.sort((a, b) => a.ts - b.ts);
    return events;
  };
  const refLimit28 = (raw) => Math.min(Number(raw) || 100, 500);
  const refLogs28 = (rawLimit) => ({
    installLog: pxLog28.slice(-200).join("\n"),
    events: readEvents28().slice(-refLimit28(rawLimit)).reverse(),
  });
  const emptyTotals28 = () => ({ requests: 0, compressed: 0, bypassed: 0,
    errors: 0, tokensBeforeEst: 0, tokensAfterEst: 0, tokensSavedEst: 0,
    savedPct: 0, imagesGenerated: 0, compressionTimeMs: 0, avgCompressionMs: 0 });
  const accumulate28 = (t, ev) => {
    t.requests++;
    if (ev.applied) {
      t.compressed++;
      t.tokensBeforeEst += ev.tokensBeforeEst || 0;
      t.tokensAfterEst += ev.tokensAfterEst || 0;
      t.tokensSavedEst += ev.tokensSavedEst || 0;
      t.imagesGenerated += ev.imageCount || 0;
      t.compressionTimeMs += ev.durationMs || 0;
    } else if (ev.reason === "transform_error" || ev.reason === "timeout") {
      t.errors++;
    } else {
      t.bypassed++;
    }
  };
  const finalize28 = (t) => {
    t.savedPct = t.tokensBeforeEst > 0
      ? +((t.tokensSavedEst / t.tokensBeforeEst) * 100).toFixed(2) : 0;
    t.avgCompressionMs = t.compressed > 0
      ? Math.round(t.compressionTimeMs / t.compressed) : 0;
    return t;
  };
  function refStats28(nowMs, recentLimit) {
    const events = readEvents28();
    const p = zonedParts(nowMs, TZ28);
    const startOfToday = zonedMidnightMs(p.year, p.month, p.day, TZ28);
    const windows = { all: emptyTotals28(), today: emptyTotals28(),
      yesterday: emptyTotals28(), last7d: emptyTotals28(),
      last30d: emptyTotals28() };
    const timeline = new Map();
    for (let i = 29; i >= 0; i--) {
      const key = new Date(startOfToday - i * DAY28).toISOString().slice(0, 10);
      timeline.set(key, { date: key, tokensSavedEst: 0, compressed: 0, requests: 0 });
    }
    for (const ev of events) {
      accumulate28(windows.all, ev);
      if (ev.ts >= startOfToday) accumulate28(windows.today, ev);
      else if (ev.ts >= startOfToday - DAY28) accumulate28(windows.yesterday, ev);
      if (ev.ts >= nowMs - 7 * DAY28) accumulate28(windows.last7d, ev);
      if (ev.ts >= nowMs - 30 * DAY28) accumulate28(windows.last30d, ev);
      const key = new Date(ev.ts).toISOString().slice(0, 10);
      const bucket = timeline.get(key);
      if (bucket) {
        bucket.requests++;
        if (ev.applied) {
          bucket.compressed++;
          bucket.tokensSavedEst += ev.tokensSavedEst || 0;
        }
      }
    }
    for (const w of Object.values(windows)) finalize28(w);
    return { windows, timeline: [...timeline.values()],
      recent: events.slice(-recentLimit).reverse() };
  }

  const auth28 = { cookie: `auth_token=${TOKENS.plain}` };
  const s28 = await startSidecar({ YUR_API_RUST: "1", DATA_DIR: dataDir,
    YUR_VERSION: "1.13.4", TZ: TZ28 });
  try {
    const hits28 = fallbackHits;
    const logs28 = await rawReq(s28.port, "/api/pxpipe/logs", auth28);
    check("pxpipe logs default persis referensi + header",
      [logs28.status, logs28.headers.vary, logs28.json],
      [200, "Origin", refLogs28(null)]);
    check("pxpipe logs limit=2 persis referensi",
      (await rawReq(s28.port, "/api/pxpipe/logs?limit=2", auth28)).json,
      refLogs28("2"));
    check("pxpipe logs limit=-1 (slice positif) persis referensi",
      (await rawReq(s28.port, "/api/pxpipe/logs?limit=-1", auth28)).json,
      refLogs28("-1"));
    const logsBad28 = await rawReq(s28.port, "/api/pxpipe/logs?limit=abc", auth28);
    check("pxpipe logs limit=abc fallback Node",
      [logsBad28.status, logsBad28.json?.fallback, logsBad28.json?.url],
      [200, true, "/api/pxpipe/logs?limit=abc"]);
    check("pxpipe logs tanpa fallback (limit valid)",
      fallbackHits, hits28 + 1);

    const stats28 = await rawReq(s28.port, "/api/pxpipe/stats", auth28);
    check("pxpipe stats default persis referensi + header",
      [stats28.status, stats28.headers.vary, stats28.json],
      [200, "Origin", refStats28(Date.now(), 100)]);
    check("pxpipe stats ringkasan window (today/yesterday/7d/30d/all)",
      ["all", "today", "yesterday", "last7d", "last30d"].map((k) => {
        const w = stats28.json.windows[k];
        return [k, w.requests, w.compressed, w.bypassed, w.errors,
          w.tokensSavedEst, w.savedPct, w.avgCompressionMs];
      }),
      [["all", 8, 4, 2, 2, 1100, 56.41, 55],
       ["today", 4, 1, 1, 2, 600, 60, 120],
       ["yesterday", 1, 1, 0, 0, 250, 50, 50],
       ["last7d", 6, 3, 1, 2, 1000, 57.14, 70],
       ["last30d", 7, 3, 2, 2, 1000, 57.14, 70]]);
    const todayKey28 = new Date(todayStart28).toISOString().slice(0, 10);
    const yestKey28 = new Date(todayStart28 - DAY28).toISOString().slice(0, 10);
    check("pxpipe stats timeline 30 hari + bucket lokal",
      [stats28.json.timeline.length,
       stats28.json.timeline.find((b) => b.date === todayKey28),
       stats28.json.timeline.find((b) => b.date === yestKey28)],
      [30,
       { date: todayKey28, tokensSavedEst: 600, compressed: 1, requests: 4 },
       { date: yestKey28, tokensSavedEst: 250, compressed: 1, requests: 1 }]);
    check("pxpipe stats limit=2 persis referensi",
      (await rawReq(s28.port, "/api/pxpipe/stats?limit=2", auth28)).json,
      refStats28(Date.now(), 2));
    check("pxpipe stats limit=0 (|| 100) & limit=999 (cap 500) jumlah recent",
      [(await rawReq(s28.port, "/api/pxpipe/stats?limit=0", auth28)).json.recent.length,
       (await rawReq(s28.port, "/api/pxpipe/stats?limit=999", auth28)).json.recent.length],
      [8, 8]);
    check("pxpipe stats limit=2.7 truncate persis referensi",
      (await rawReq(s28.port, "/api/pxpipe/stats?limit=2.7", auth28)).json,
      refStats28(Date.now(), refLimit28("2.7")));
    const statsBad28 = await rawReq(s28.port, "/api/pxpipe/stats?limit=abc", auth28);
    check("pxpipe stats limit=abc fallback Node",
      [statsBad28.status, statsBad28.json?.fallback, statsBad28.json?.url],
      [200, true, "/api/pxpipe/stats?limit=abc"]);

    const hr28 = await rawReq(s28.port, "/api/headroom/extras?log=1", auth28);
    check("headroom extras log=1 persis referensi + header",
      [hr28.status, hr28.headers.vary, hr28.json],
      [200, "Origin", { log: hrLog28.slice(-15).join("\n") }]);
    const hrAnon28 = await rawReq(s28.port, "/api/headroom/extras?log=1");
    check("headroom extras log=1 anon 403 lokal-only",
      [hrAnon28.status, hrAnon28.json, hrAnon28.headers.vary],
      [403, { error: "Local only: CLI token required" }, "Origin"]);
    for (const [label, p] of [
      ["log=01", "/api/headroom/extras?log=01"],
      ["tanpa log", "/api/headroom/extras"],
    ]) {
      const r = await rawReq(s28.port, p, auth28);
      check(`headroom extras ${label} fallback Node`,
        [r.status, r.json?.fallback, r.json?.url], [200, true, p]);
    }
    check("pxpipe/headroom total fallback sesuai kasus non-subset",
      fallbackHits, hits28 + 4);

    // Route yang belum di-port ke Rust: 404 sidecar (bukan diproxy ke Node),
    // dan tidak mengubah fallbackHits.
    const hitsBoundary28 = fallbackHits;
    for (const [label, method, p] of [
      ["GET /api/yur/routing/labels", "GET", "/api/yur/routing/labels"],
      ["GET /api/yur/security/rate-limit", "GET", "/api/yur/security/rate-limit"],
      ["GET /api/auth/mfa/status", "GET", "/api/auth/mfa/status"],
      ["POST /api/yur/probe", "POST", "/api/yur/probe"],
    ]) {
      const r = await rawReq(s28.port, p, auth28, method);
      check(`route belum di-port ${label} 404 sidecar tanpa proxy Node`,
        [r.status, r.json, fallbackHits],
        [404, { error: { message: "not found", type: "sidecar_error" } },
         hitsBoundary28]);
    }

    // Varian path/method di luar subset Rust -> fallback Node utuh.
    for (const [label, method, p] of [
      ["GET /api/health/", "GET", "/api/health/"],
      ["GET /API/HEALTH", "GET", "/API/HEALTH"],
      ["POST /api/version", "POST", "/api/version"],
      ["PUT /api/settings?x=1", "PUT", "/api/settings?x=1"],
      ["DELETE /api/combos", "DELETE", "/api/combos"],
      ["OPTIONS /api/settings", "OPTIONS", "/api/settings"],
    ]) {
      const hits = fallbackHits;
      const r = await rawReq(s28.port, p, auth28, method);
      check(`route varian/method ${label} fallback Node`,
        [r.status, r.json?.fallback, r.json?.url, fallbackHits],
        [200, true, p, hits + 1]);
    }
  } finally { s28.child.kill(); }

  const pub28 = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    YUR_PUBLIC_MODE: "1", TZ: TZ28, YUR_INTERNAL_STATE_TOKEN: STATE_TOKEN,
  });
  try {
    const pubHeaders28 = { "x-yur-public": "1", ...auth28 };
    const pubTunnel28 = await rawReq(pub28.port, "/api/tunnel/status", pubHeaders28);
    check("mode publik tunnel/status 404",
      [pubTunnel28.status, pubTunnel28.json, pubTunnel28.headers.vary],
      [404, { error: "Not found" }, "Origin"]);
    const pubUsage28 = await rawReq(pub28.port, "/api/usage/stats", pubHeaders28);
    check("mode publik usage/stats 404",
      [pubUsage28.status, pubUsage28.json, pubUsage28.headers.vary],
      [404, { error: "Not found" }, "Origin"]);
    const pubPx28 = await rawReq(pub28.port, "/api/pxpipe/stats", pubHeaders28);
    check("mode publik pxpipe/stats 404",
      [pubPx28.status, pubPx28.json], [404, { error: "Not found" }]);
    const pubOpt28 = await rawReq(pub28.port, "/api/health",
      { "x-yur-public": "1" }, "OPTIONS");
    check("mode publik health OPTIONS tetap 204 CORS",
      [pubOpt28.status,
       pubOpt28.headers["access-control-allow-origin"],
       pubOpt28.headers["access-control-allow-methods"],
       pubOpt28.headers["access-control-allow-headers"]],
      [204, "*", "GET, OPTIONS", "Content-Type"]);
  } finally { pub28.child.kill(); }
}

// ===== Batch API #29: yur/health + claude-settings read-only =====
// GET /api/yur/health (yurHealthRollup -> matrix / stats model)
// + GET /api/cli-tools/claude-settings (HOME settings.json +
// .claude.json, deteksi `which claude` / fs.access). Referensi
// route + collector JS direplikasi persis dengan isi file hidup;
// konstanta/logika JS dikunci source assert di bawah.
{
  const net = await import("node:net");
  const repoRoot29 = path.resolve(here, "../../..");
  const healthRouteSrc29 = fs.readFileSync(
    path.join(repoRoot29, "src/app/api/yur/health/route.js"), "utf8");
  const healthCollectorSrc29 = fs.readFileSync(
    path.join(repoRoot29, "src/lib/yur/healthCollector.js"), "utf8");
  const claudeRouteSrc29 = fs.readFileSync(
    path.join(repoRoot29, "src/app/api/cli-tools/claude-settings/route.js"), "utf8");
  check("batch29 source assert health + claude-settings",
    [healthRouteSrc29.includes(
       'const range = HEALTH_RANGES[params.get("range")] ? params.get("range") : "24h";'),
     healthRouteSrc29.includes('const provider = params.get("provider") || null;'),
     healthRouteSrc29.includes('const model = params.get("model") || null;'),
     healthRouteSrc29.includes("if (provider && model) {"),
     healthRouteSrc29.includes(
       'return NextResponse.json({ error: e?.message || "Gagal memuat health matrix" }, { status: 500 });'),
     healthCollectorSrc29.includes("export const HEALTH_RANGES = {"),
     healthCollectorSrc29.includes('if (r?.source === "chaos") continue;'),
     healthCollectorSrc29.includes(
       'for (const r of rows.filter((r) => r?.source !== "chaos"))'),
     healthCollectorSrc29.includes(
       "const score = Math.max(0, Math.min(1, 1 - (errorModels / total) * 0.5 - (degradedModels / total) * 0.2));"),
     healthCollectorSrc29.includes(
       "providers.sort((a, b) => a.score - b.score || b.requests - a.requests);"),
     healthCollectorSrc29.includes(
       'const stats = aggregateRollupRows(rows.filter((r) => r?.source !== "chaos"));'),
     claudeRouteSrc29.includes('content.replace(/,(\\s*[}\\]])/g, "$1")'),
     claudeRouteSrc29.includes('command = isWindows ? "where claude" : "which claude";'),
     claudeRouteSrc29.includes("await fs.access(getClaudeSettingsPath());"),
     claudeRouteSrc29.includes("const hasYurRouter = !!(settings?.env?.ANTHROPIC_BASE_URL);"),
     claudeRouteSrc29.includes("exaMcpEnabled: !!claudeJson?.mcpServers?.exa,"),
     claudeRouteSrc29.includes("settingsPath: getClaudeSettingsPath(),")],
    Array(17).fill(true));

  // ---- Referensi healthCollector.js (fungsi hidup yang sama) ----
  const HEALTH_RANGES29 = { "1h": 3600000, "24h": 86400000,
    "7d": 604800000, "30d": 2592000000 };
  const LATENCY_COLS29 = ["latLt500", "latLt1000", "latLt2000",
    "latLt5000", "latLt15000", "latGte15000"];
  const LATENCY_MAX29 = [500, 1000, 2000, 5000, 15000, 15000];
  const refAggregate29 = (rows) => {
    const out = { requests: 0, successes: 0, failures: 0, successRate: null,
      avgLatencyMs: null, p95LatencyMs: null, latencyCount: 0,
      lastError: null, lastStatus: null, firstBucketHour: null,
      lastBucketHour: null };
    let latencySum = 0;
    const buckets = Object.fromEntries(LATENCY_COLS29.map((c) => [c, 0]));
    for (const r of rows || []) {
      if (r?.source === "chaos") continue;
      out.requests += Number(r.requests || 0);
      out.successes += Number(r.successes || 0);
      out.failures += Number(r.failures || 0);
      latencySum += Number(r.latencySumMs || 0);
      out.latencyCount += Number(r.latencyCount || 0);
      for (const c of LATENCY_COLS29) buckets[c] += Number(r[c] || 0);
      if (r.lastError && !out.lastError) out.lastError = r.lastError;
      if (r.lastStatus) out.lastStatus = r.lastStatus;
      if (r.bucketHour !== null && r.bucketHour !== undefined) {
        if (out.firstBucketHour === null ||
            r.bucketHour < out.firstBucketHour) out.firstBucketHour = r.bucketHour;
        if (out.lastBucketHour === null ||
            r.bucketHour > out.lastBucketHour) out.lastBucketHour = r.bucketHour;
      }
    }
    if (out.requests > 0) out.successRate = out.successes / out.requests;
    if (out.latencyCount > 0) {
      out.avgLatencyMs = Math.round(latencySum / out.latencyCount);
    }
    if (out.latencyCount > 0) {
      const target = Math.ceil(0.95 * out.latencyCount);
      let cumulative = 0;
      for (let i = 0; i < LATENCY_COLS29.length; i++) {
        cumulative += buckets[LATENCY_COLS29[i]];
        if (cumulative >= target) { out.p95LatencyMs = LATENCY_MAX29[i]; break; }
      }
    }
    return out;
  };
  const refClassify29 = (stats) => {
    if (stats.requests === 0) return "idle";
    if (stats.lastStatus === "error" ||
        (typeof stats.lastStatus === "number" &&
         (stats.lastStatus < 200 || stats.lastStatus >= 400))) return "error";
    const sr = stats.requests > 0
      ? Math.round((stats.successes / stats.requests) * 100) : null;
    if (sr !== null && sr < 95) return "degraded";
    return "healthy";
  };
  const refSinceHour29 = (range) => Math.floor(
    (Date.now() - (HEALTH_RANGES29[range] ?? HEALTH_RANGES29["24h"])) / 3600000);

  // Tabel + data yurHealthRollup (skema sama dengan migrations).
  db.exec(`
CREATE TABLE yurHealthRollup (
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  connectionId TEXT NOT NULL DEFAULT '',
  bucketHour INTEGER NOT NULL,
  source TEXT DEFAULT 'traffic',
  requests INTEGER NOT NULL DEFAULT 0,
  successes INTEGER NOT NULL DEFAULT 0,
  failures INTEGER NOT NULL DEFAULT 0,
  latencySumMs INTEGER NOT NULL DEFAULT 0,
  latencyCount INTEGER NOT NULL DEFAULT 0,
  latLt500 INTEGER NOT NULL DEFAULT 0,
  latLt1000 INTEGER NOT NULL DEFAULT 0,
  latLt2000 INTEGER NOT NULL DEFAULT 0,
  latLt5000 INTEGER NOT NULL DEFAULT 0,
  latLt15000 INTEGER NOT NULL DEFAULT 0,
  latGte15000 INTEGER NOT NULL DEFAULT 0,
  lastError TEXT,
  lastStatus TEXT,
  updatedAt TEXT NOT NULL DEFAULT '2026-01-01T00:00:00.000Z',
  PRIMARY KEY (provider, model, connectionId, bucketHour, source)
);`);
  const insHealth29 = db.prepare(`INSERT INTO yurHealthRollup
    (provider, model, connectionId, bucketHour, source, requests, successes,
     failures, latencySumMs, latencyCount, latLt500, latLt1000, latLt2000,
     latLt5000, latLt15000, latGte15000, lastError, lastStatus)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const healthRows29 = [];
  const pushHealth29 = (o) => {
    const row = {
      provider: o.provider, model: o.model, connectionId: "",
      bucketHour: o.bucketHour, source: o.source ?? "traffic",
      requests: o.requests ?? 0, successes: o.successes ?? 0,
      failures: o.failures ?? 0, latencySumMs: o.latencySumMs ?? 0,
      latencyCount: o.latencyCount ?? 0,
      latLt500: o.latLt500 ?? 0, latLt1000: o.latLt1000 ?? 0,
      latLt2000: o.latLt2000 ?? 0, latLt5000: o.latLt5000 ?? 0,
      latLt15000: o.latLt15000 ?? 0, latGte15000: o.latGte15000 ?? 0,
      lastError: o.lastError ?? null, lastStatus: o.lastStatus ?? null,
    };
    healthRows29.push(row);
    insHealth29.run(row.provider, row.model, row.connectionId,
      row.bucketHour, row.source, row.requests, row.successes, row.failures,
      row.latencySumMs, row.latencyCount, row.latLt500, row.latLt1000,
      row.latLt2000, row.latLt5000, row.latLt15000, row.latGte15000,
      row.lastError, row.lastStatus);
    return row;
  };
  const hour29 = Math.floor(Date.now() / 3600000);
  pushHealth29({ provider: "provA", model: "m1", source: "traffic",
    bucketHour: hour29 - 1, requests: 12, successes: 12, failures: 0,
    latencySumMs: 1200, latencyCount: 12, latLt500: 12, lastStatus: "ok" });
  pushHealth29({ provider: "provA", model: "m2", source: "traffic",
    bucketHour: hour29, requests: 8, successes: 6, failures: 2,
    latencySumMs: 400, latencyCount: 8, latLt1000: 4, latLt2000: 4,
    lastError: "boom", lastStatus: "ok" });
  pushHealth29({ provider: "provB", model: "m3", source: "probe",
    bucketHour: hour29 - 2, requests: 4, successes: 1, failures: 3,
    latencySumMs: 1600, latencyCount: 4, latLt5000: 4,
    lastError: "err", lastStatus: "error" });
  pushHealth29({ provider: "provC", model: "m4", source: "traffic",
    bucketHour: hour29, requests: 30, successes: 30, failures: 0,
    latencySumMs: 3000, latencyCount: 30, latLt500: 30, lastStatus: "ok" });
  pushHealth29({ provider: "provC", model: "m5", source: "probe",
    bucketHour: hour29 - 3, requests: 2, successes: 2, failures: 0,
    latencySumMs: 200, latencyCount: 2, latLt500: 2, lastStatus: "ok" });
  pushHealth29({ provider: "provD", model: "m6", source: "traffic",
    bucketHour: hour29 - 4, requests: 2, successes: 2, failures: 0,
    latencySumMs: 200, latencyCount: 2, latLt500: 2,
    lastError: "olderr", lastStatus: "ok" });
  pushHealth29({ provider: "provD", model: "m6", source: "traffic",
    bucketHour: hour29 - 3, requests: 3, successes: 3, failures: 0,
    latencySumMs: 300, latencyCount: 3, latLt500: 3,
    lastError: "newerr", lastStatus: "ok" });
  pushHealth29({ provider: "provNull", model: "mNull", source: null,
    bucketHour: hour29 - 5, requests: 2, successes: 2, failures: 0,
    latencySumMs: 200, latencyCount: 2, latLt500: 2, lastStatus: "ok" });
  pushHealth29({ provider: "provOld", model: "mOld", source: "traffic",
    bucketHour: hour29 - 40, requests: 3, successes: 3, failures: 0,
    latencySumMs: 600, latencyCount: 3, latLt1000: 3, lastStatus: "ok" });
  // Baris chaos: dilewati sebelum kolom lain dibaca (termasuk
  // nilai aneh yang akan fallback kalau bukan chaos).
  pushHealth29({ provider: "provA", model: "mChaos", source: "chaos",
    bucketHour: hour29, requests: 5, successes: 0, failures: 5,
    latencySumMs: 999, latencyCount: 5, latLt500: 5,
    lastError: "chaoserr", lastStatus: "error" });
  pushHealth29({ provider: "provChaosOnly", model: "mX", source: "chaos",
    bucketHour: hour29, requests: 9, successes: 9, failures: 0,
    latencySumMs: 900, latencyCount: 9, latLt500: 9, lastStatus: "ok" });
  pushHealth29({ provider: "provChaosBad", model: "mX", source: "chaos",
    bucketHour: hour29, requests: "abc", successes: 0, failures: 0,
    latencyCount: 0, lastStatus: "error" });

  const rowsInRange29 = (range, provider = null, model = null) => {
    const since = refSinceHour29(range);
    return healthRows29
      .filter((r) => (provider === null || r.provider === provider) &&
        (model === null || r.model === model) && r.bucketHour >= since)
      .slice().sort((a, b) => a.bucketHour - b.bucketHour);
  };
  const refStats29 = (provider, model, range) => {
    const stats = refAggregate29(rowsInRange29(range, provider, model));
    return { provider, model, range, status: refClassify29(stats), ...stats };
  };
  const refMatrix29 = (range) => {
    const byProvider = new Map();
    for (const r of rowsInRange29(range).filter((r) => r?.source !== "chaos")) {
      if (!byProvider.has(r.provider)) byProvider.set(r.provider, new Map());
      const models = byProvider.get(r.provider);
      const key = `${r.provider}/${r.model}`;
      if (!models.has(key)) {
        models.set(key, { provider: r.provider, model: r.model, rows: [] });
      }
      models.get(key).rows.push(r);
    }
    const providers = [];
    let healthyCount = 0, degradedCount = 0, downCount = 0, modelCount = 0;
    for (const [providerId, models] of byProvider) {
      const modelRows = [];
      let errorModels = 0, degradedModels = 0, requests = 0, successes = 0;
      for (const m of models.values()) {
        const stats = refAggregate29(m.rows);
        const status = refClassify29(stats);
        if (status === "error") errorModels++;
        else if (status === "degraded") degradedModels++;
        requests += stats.requests;
        successes += stats.successes;
        modelCount++;
        modelRows.push({ provider: m.provider, model: m.model, status, ...stats });
      }
      const total = modelRows.length || 1;
      const score = Math.max(0, Math.min(1,
        1 - (errorModels / total) * 0.5 - (degradedModels / total) * 0.2));
      const state = errorModels > 0 && errorModels === total ? "down"
        : errorModels > 0 || degradedModels > 0 ? "degraded" : "healthy";
      if (state === "healthy") healthyCount++;
      else if (state === "degraded") degradedCount++;
      else downCount++;
      providers.push({ provider: providerId, state,
        score: Math.round(score * 100) / 100, requests,
        successRate: requests > 0 ? successes / requests : null,
        models: modelRows.sort((a, b) => b.requests - a.requests) });
    }
    providers.sort((a, b) => a.score - b.score || b.requests - a.requests);
    return { checkedAt: "<iso>", range,
      summary: { providerCount: providers.length, modelCount,
        healthyCount, degradedCount, downCount }, providers };
  };
  const isIso29 = (s) => typeof s === "string" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(s);
  const norm29 = (body) => {
    if (!body || typeof body !== "object") return body;
    const out = {};
    for (const [k, v] of Object.entries(body)) {
      out[k] = k === "checkedAt" ? "<iso>" : v;
    }
    return out;
  };
  const healthMatrixReq29 = async (port, url, headers = auth) => {
    const r = await rawReq(port, url, headers);
    return [r.status, r.headers.vary, Object.keys(r.json || {}),
      isIso29(r.json?.checkedAt), norm29(r.json)];
  };

  setSettings({ password: "$2a$hash" });
  const healthSidecar29 = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
  });
  try {
    const hitsHealth29 = fallbackHits;
    check("health matrix default 24h persis referensi",
      await healthMatrixReq29(healthSidecar29.port, "/api/yur/health"),
      [200, "Origin",
       ["checkedAt", "range", "summary", "providers"], true,
       refMatrix29("24h")]);
    for (const [label, url, range] of [
      ["range=1h", "/api/yur/health?range=1h", "1h"],
      ["range=7d", "/api/yur/health?range=7d", "7d"],
      ["range=30d", "/api/yur/health?range=30d", "30d"],
      ["range invalid -> 24h", "/api/yur/health?range=2h", "24h"],
      ["range kosong -> 24h", "/api/yur/health?range=", "24h"],
      ["range ganda first wins", "/api/yur/health?range=1h&range=7d", "1h"],
      ["provider saja -> matrix", "/api/yur/health?provider=provA", "24h"],
      ["model saja -> matrix", "/api/yur/health?model=m1", "24h"],
      ["provider+model kosong -> matrix",
       "/api/yur/health?provider=&model=", "24h"],
    ]) {
      check(`health matrix ${label}`, await healthMatrixReq29(
        healthSidecar29.port, url),
        [200, "Origin",
         ["checkedAt", "range", "summary", "providers"], true,
         refMatrix29(range)]);
    }
    check("health matrix provider chaos-only tidak muncul",
      (await rawReq(healthSidecar29.port, "/api/yur/health", auth))
        .json.providers.map((p) => p.provider),
      refMatrix29("24h").providers.map((p) => p.provider));
    for (const [label, provider, model, range, url] of [
      ["provA/m1 healthy", "provA", "m1", "24h",
       "/api/yur/health?provider=provA&model=m1"],
      ["provA/m2 degraded", "provA", "m2", "24h",
       "/api/yur/health?provider=provA&model=m2"],
      ["provB/m3 error", "provB", "m3", "24h",
       "/api/yur/health?provider=provB&model=m3"],
      ["provD/m6 agregat 2 baris", "provD", "m6", "24h",
       "/api/yur/health?provider=provD&model=m6"],
      ["provA/mChaos hanya chaos -> idle", "provA", "mChaos", "24h",
       "/api/yur/health?provider=provA&model=mChaos"],
      ["model tidak ada -> idle", "nope", "nope", "24h",
       "/api/yur/health?provider=nope&model=nope"],
      ["provOld/mOld 24h kosong -> idle", "provOld", "mOld", "24h",
       "/api/yur/health?provider=provOld&model=mOld&range=24h"],
      ["provOld/mOld 7d masuk", "provOld", "mOld", "7d",
       "/api/yur/health?provider=provOld&model=mOld&range=7d"],
      ["provider persen-decode", "provA", "m1", "24h",
       "/api/yur/health?provider=prov%41&model=m1"],
      ["provider ganda first wins", "provA", "m1", "24h",
       "/api/yur/health?provider=provA&provider=provB&model=m1"],
    ]) {
      const r = await rawReq(healthSidecar29.port, url, auth);
      check(`health stats ${label}`,
        [r.status, r.headers.vary, Object.keys(r.json || {}), r.json],
        [200, "Origin",
         ["provider", "model", "range", "status", "requests", "successes",
          "failures", "successRate", "avgLatencyMs", "p95LatencyMs",
          "latencyCount", "lastError", "lastStatus", "firstBucketHour",
          "lastBucketHour"],
         refStats29(provider, model, range)]);
    }
    check("health matrix+stats CLI token persis",
      [await healthMatrixReq29(healthSidecar29.port, "/api/yur/health",
         { "x-9r-cli-token": CLI_TOKEN }),
       (await rawReq(healthSidecar29.port,
         "/api/yur/health?provider=provA&model=m1",
         { "x-9r-cli-token": CLI_TOKEN })).json],
      [[200, "Origin",
        ["checkedAt", "range", "summary", "providers"], true,
        refMatrix29("24h")],
       refStats29("provA", "m1", "24h")]);
    const anonHealth29 = await rawReq(healthSidecar29.port,
      "/api/yur/health");
    check("health anon 401 guard + vary",
      [anonHealth29.status, anonHealth29.json, anonHealth29.headers.vary],
      [401, { error: "Unauthorized" }, "Origin"]);
    const badTokenHealth29 = await rawReq(healthSidecar29.port,
      "/api/yur/health", { "x-9r-cli-token": "0000000000000000" });
    check("health token salah 401",
      [badTokenHealth29.status, badTokenHealth29.json],
      [401, { error: "Unauthorized" }]);
    check("health nol fallback untuk kasus subset", fallbackHits, hitsHealth29);

    // Query range warisan Object.prototype -> fallback Node.
    const hitsProto29 = fallbackHits;
    const protoHealth29 = await rawReq(healthSidecar29.port,
      "/api/yur/health?range=toString", auth);
    check("health range=toString fallback Node",
      [protoHealth29.status, protoHealth29.json?.fallback,
       protoHealth29.json?.url, fallbackHits],
      [200, true, "/api/yur/health?range=toString", hitsProto29 + 1]);

    // Baris dengan nilai tidak pasti -> fallback Node, lalu pulih.
    const hitsBad29 = fallbackHits;
    db.prepare(`INSERT INTO yurHealthRollup
      (provider, model, connectionId, bucketHour, source, requests, successes,
       failures, latencySumMs, latencyCount, latLt500, latLt1000, latLt2000,
       latLt5000, latLt15000, latGte15000, lastError, lastStatus)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run("provBad", "mBad", "", hour29, "traffic", "abc", 0, 0, 0, 0,
        0, 0, 0, 0, 0, 0, null, "ok");
    const badMatrix29 = await rawReq(healthSidecar29.port,
      "/api/yur/health", auth);
    const badStats29 = await rawReq(healthSidecar29.port,
      "/api/yur/health?provider=provBad&model=mBad", auth);
    db.prepare("DELETE FROM yurHealthRollup WHERE provider='provBad'")
      .run();
    check("health baris non-numerik fallback Node lalu pulih",
      [badMatrix29.json?.fallback, badStats29.json?.fallback,
       (await rawReq(healthSidecar29.port, "/api/yur/health", auth))
         .json?.providers?.length,
       fallbackHits],
      [true, true, refMatrix29("24h").providers.length, hitsBad29 + 2]);

    // Method/varian/subpath fallback Node utuh.
    for (const [label, method, p] of [
      ["POST method", "POST", "/api/yur/health"],
      ["DELETE method", "DELETE", "/api/yur/health"],
      ["kapital", "GET", "/API/YUR/HEALTH"],
      ["trailing slash", "GET", "/api/yur/health/"],
      ["subpath", "GET", "/api/yur/health/extra"],
    ]) {
      const hits = fallbackHits;
      const r = await rawReq(healthSidecar29.port, p, auth, method);
      check(`health varian ${label} fallback Node`,
        [r.status, r.json?.fallback, r.json?.url, fallbackHits],
        [200, true, p, hits + 1]);
    }
    {
      const hits = fallbackHits;
      const r = await rawReq(healthSidecar29.port, "/api/yur/health",
        auth, "HEAD");
      check("health HEAD fallback Node",
        [r.status, fallbackHits], [200, hits + 1]);
    }
    // Header x-yur-public ganda -> fallback sebelum mode publik.
    {
      const hits = fallbackHits;
      const buf = await new Promise((resolve, reject) => {
        const sock = net.connect(healthSidecar29.port, "127.0.0.1", () => {
          sock.write("GET /api/yur/health HTTP/1.1\r\nHost: 127.0.0.1\r\n" +
            `Cookie: ${auth.cookie}\r\nx-yur-public: 1\r\nx-yur-public: 1\r\n` +
            "Connection: close\r\n\r\n");
        });
        let data = "";
        const timer = setTimeout(() => { sock.destroy(); resolve(data); }, 5000);
        sock.on("data", (c) => data += c);
        sock.on("end", () => { clearTimeout(timer); resolve(data); });
        sock.on("error", (e) => { clearTimeout(timer); reject(e); });
      });
      check("health header x-yur-public ganda fallback",
        [buf.includes('"fallback":true'), fallbackHits],
        [true, hits + 1]);
    }
    // Tabel hilang -> fallback Node.
    db.exec("DROP TABLE yurHealthRollup");
    {
      const hits = fallbackHits;
      const r = await rawReq(healthSidecar29.port, "/api/yur/health", auth);
      check("health tabel hilang fallback Node",
        [r.status, r.json?.fallback, fallbackHits],
        [200, true, hits + 1]);
    }
  } finally { healthSidecar29.child.kill(); }

  // ---- claude-settings ----
  const binFake29 = path.join(tmp, "bin29-fake");
  const binEmpty29 = path.join(tmp, "bin29-empty");
  fs.mkdirSync(binFake29, { recursive: true });
  fs.mkdirSync(binEmpty29, { recursive: true });
  fs.writeFileSync(path.join(binFake29, "claude"),
    "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const PATH29_INSTALLED = `${binFake29}:/usr/bin:/bin`;
  const PATH29_NOT = `${binEmpty29}:/usr/bin:/bin`;
  const home29 = path.join(tmp, "home29");
  const home29b = path.join(tmp, "home29b");
  const settings29 = path.join(home29, ".claude", "settings.json");
  const claudeJson29 = path.join(home29, ".claude.json");
  const write29 = (file, content) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  };
  const SETTINGS29_JSONC = `{
  "env": {
    "ANTHROPIC_BASE_URL": "http://127.0.0.1:20128/v1",
    "ANTHROPIC_AUTH_TOKEN": "sk-test-29",
  },
  "permissions": {
    "allow": ["Bash", "Read",],
  },
  "number": 12.5,
}`;
  const CLAUDE_JSON29_JSONC = `{
  "mcpServers": {
    "exa": { "type": "http", "url": "https://mcp.exa.ai/mcp", },
    "other": { "type": "stdio" },
  },
  "projects": { "/home/boxd/proj": { "allowedTools": ["Bash",], }, },
}`;
  write29(settings29, SETTINGS29_JSONC);
  write29(claudeJson29, CLAUDE_JSON29_JSONC);
  const refClaude29 = (home, whichOk) => {
    const settingsPath = path.join(home, ".claude", "settings.json");
    let installed = whichOk;
    if (!installed) {
      try { fs.accessSync(settingsPath); installed = true; }
      catch { installed = false; }
    }
    if (!installed) {
      return { installed: false, settings: null,
        message: "Claude CLI is not installed" };
    }
    let settings = null;
    try {
      settings = JSON.parse(fs.readFileSync(settingsPath, "utf-8")
        .replace(/,(\s*[}\]])/g, "$1"));
    } catch { settings = null; }
    let claudeJson = null;
    try {
      claudeJson = JSON.parse(fs.readFileSync(
        path.join(home, ".claude.json"), "utf-8")
        .replace(/,(\s*[}\]])/g, "$1"));
    } catch { claudeJson = null; }
    return { installed: true, settings,
      hasYurRouter: !!(settings?.env?.ANTHROPIC_BASE_URL),
      exaMcpEnabled: !!claudeJson?.mcpServers?.exa,
      settingsPath };
  };
  const cli29 = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: home29, PATH: PATH29_INSTALLED,
  });
  try {
    const hitsCli29 = fallbackHits;
    const cli29Res = await rawReq(cli29.port,
      "/api/cli-tools/claude-settings", auth);
    check("claude-settings JSONC terpasang persis referensi + urutan kunci",
      [cli29Res.status, cli29Res.headers.vary,
       Object.keys(cli29Res.json || {}), cli29Res.json],
      [200, "Origin",
       ["installed", "settings", "hasYurRouter", "exaMcpEnabled",
        "settingsPath"],
       refClaude29(home29, true)]);
    check("claude-settings query diabaikan",
      (await rawReq(cli29.port,
        "/api/cli-tools/claude-settings?x=1", auth)).json,
      refClaude29(home29, true));
    check("claude-settings CLI token",
      (await rawReq(cli29.port, "/api/cli-tools/claude-settings",
        { "x-9r-cli-token": CLI_TOKEN })).json,
      refClaude29(home29, true));
    check("claude-settings anon 401 + vary",
      await (async () => {
        const r = await rawReq(cli29.port,
          "/api/cli-tools/claude-settings");
        return [r.status, r.json, r.headers.vary];
      })(),
      [401, { error: "Unauthorized" }, "Origin"]);
    setSettings({ requireLogin: false });
    check("claude-settings requireLogin=false lokal 200 + origin asing 401",
      [(await rawReq(cli29.port, "/api/cli-tools/claude-settings",
         { host: `127.0.0.1:${cli29.port}` })).status,
       (await rawReq(cli29.port, "/api/cli-tools/claude-settings",
         { origin: "https://evil.example" })).status],
      [200, 401]);
    setSettings({ password: "$2a$hash" });
    // ANTHROPIC_BASE_URL kosong -> hasYurRouter false.
    write29(settings29,
      '{"env":{"ANTHROPIC_BASE_URL":""},"z":1}');
    check("claude-settings ANTHROPIC_BASE_URL kosong -> false",
      (await rawReq(cli29.port,
        "/api/cli-tools/claude-settings", auth)).json,
      refClaude29(home29, true));
    // Regex trailing comma bekerja juga di dalam string (persis JS).
    write29(settings29,
      '{"a":"x,}","env":{"ANTHROPIC_BASE_URL":"u"}}');
    const regexRes29 = await rawReq(cli29.port,
      "/api/cli-tools/claude-settings", auth);
    check("claude-settings regex koma dalam string persis JS",
      [regexRes29.json, regexRes29.json?.settings?.a],
      [refClaude29(home29, true), "x}"]);
    // JSON rusak -> settings null, bukan 500.
    write29(settings29, "{rusak");
    check("claude-settings JSON rusak -> settings null",
      (await rawReq(cli29.port,
        "/api/cli-tools/claude-settings", auth)).json,
      refClaude29(home29, true));
    // Settings hilang tapi which sukses -> installed true.
    fs.rmSync(settings29);
    check("claude-settings settings hilang tapi installed true",
      (await rawReq(cli29.port,
        "/api/cli-tools/claude-settings", auth)).json,
      refClaude29(home29, true));
    // ~/.claude.json rusak/hilang -> exaMcpEnabled false.
    fs.rmSync(claudeJson29);
    write29(settings29, SETTINGS29_JSONC);
    check("claude-settings .claude.json hilang -> exaMcpEnabled false",
      (await rawReq(cli29.port,
        "/api/cli-tools/claude-settings", auth)).json,
      refClaude29(home29, true));
    write29(claudeJson29, '{"mcpServers":{"exa":0}}');
    check("claude-settings exa falsy -> false",
      (await rawReq(cli29.port,
        "/api/cli-tools/claude-settings", auth)).json,
      refClaude29(home29, true));
    write29(claudeJson29, CLAUDE_JSON29_JSONC);
    check("claude-settings nol fallback kasus subset",
      fallbackHits, hitsCli29);

    // Bentuk file di luar subset -> fallback Node, lalu pulih.
    const big29 = '{"pad":"' + "a".repeat(1024 * 1024) + '"}';
    write29(settings29, big29);
    {
      const hits = fallbackHits;
      const r = await rawReq(cli29.port,
        "/api/cli-tools/claude-settings", auth);
      check("claude-settings settings >1MiB fallback Node",
        [r.status, r.json?.fallback, fallbackHits],
        [200, true, hits + 1]);
    }
    write29(settings29, Buffer.concat([Buffer.from('{"x":"'),
      Buffer.from([0xff, 0xfe]), Buffer.from('"}')]));
    {
      const hits = fallbackHits;
      const r = await rawReq(cli29.port,
        "/api/cli-tools/claude-settings", auth);
      check("claude-settings settings non-UTF8 fallback Node",
        [r.status, r.json?.fallback, fallbackHits],
        [200, true, hits + 1]);
    }
    fs.rmSync(settings29);
    fs.mkdirSync(settings29, { recursive: true });
    {
      const hits = fallbackHits;
      const r = await rawReq(cli29.port,
        "/api/cli-tools/claude-settings", auth);
      check("claude-settings settings direktori fallback Node",
        [r.status, r.json?.fallback, fallbackHits],
        [200, true, hits + 1]);
    }
    fs.rmdirSync(settings29);
    write29(settings29, SETTINGS29_JSONC);
    write29(settings29, '{"x":1e999}');
    {
      const hits = fallbackHits;
      const r = await rawReq(cli29.port,
        "/api/cli-tools/claude-settings", auth);
      check("claude-settings settings 1e999 fallback Node",
        [r.status, r.json?.fallback, fallbackHits],
        [200, true, hits + 1]);
    }
    write29(settings29, SETTINGS29_JSONC);
    write29(claudeJson29, big29);
    {
      const hits = fallbackHits;
      const r = await rawReq(cli29.port,
        "/api/cli-tools/claude-settings", auth);
      check("claude-settings .claude.json >1MiB fallback Node",
        [r.status, r.json?.fallback, fallbackHits],
        [200, true, hits + 1]);
    }
    write29(claudeJson29, CLAUDE_JSON29_JSONC);
    check("claude-settings pulih sesudah fallback",
      (await rawReq(cli29.port,
        "/api/cli-tools/claude-settings", auth)).json,
      refClaude29(home29, true));
  } finally { cli29.child.kill(); }

  // Tanpa `claude` di PATH: fs.access settingsPath menentukan.
  const cli29b = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: home29b, PATH: PATH29_NOT,
  });
  try {
    const notInstalled29 = await rawReq(cli29b.port,
      "/api/cli-tools/claude-settings", auth);
    check("claude-settings tidak terpasang persis referensi + urutan kunci",
      [notInstalled29.status, notInstalled29.headers.vary,
       Object.keys(notInstalled29.json || {}), notInstalled29.json],
      [200, "Origin", ["installed", "settings", "message"],
       refClaude29(home29b, false)]);
    const settings29b = path.join(home29b, ".claude", "settings.json");
    write29(settings29b, SETTINGS29_JSONC);
    check("claude-settings tanpa which tapi file settings ada -> installed",
      (await rawReq(cli29b.port,
        "/api/cli-tools/claude-settings", auth)).json,
      refClaude29(home29b, false));
    write29(path.join(home29b, ".claude.json"), CLAUDE_JSON29_JSONC);
    check("claude-settings fs.access + exaMcpEnabled true",
      (await rawReq(cli29b.port,
        "/api/cli-tools/claude-settings", auth)).json,
      refClaude29(home29b, false));
    fs.rmSync(settings29b);
    check("claude-settings file dihapus -> tidak terpasang lagi",
      (await rawReq(cli29b.port,
        "/api/cli-tools/claude-settings", auth)).json,
      refClaude29(home29b, false));
  } finally { cli29b.child.kill(); }

  // HOME relatif (bukan absolut ternormalisasi) -> fallback Node.
  const cli29c = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: "relative-home29", PATH: PATH29_NOT,
  });
  try {
    const hits = fallbackHits;
    const r = await rawReq(cli29c.port,
      "/api/cli-tools/claude-settings", auth);
    check("claude-settings HOME relatif fallback Node",
      [r.status, r.json?.fallback, r.json?.url, fallbackHits],
      [200, true, "/api/cli-tools/claude-settings", hits + 1]);
  } finally { cli29c.child.kill(); }

  // Method/varian/subpath claude-settings fallback Node utuh
  // (mutasi POST/DELETE tetap Node).
  {
    const cli29d = await startSidecar({
      YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
      HOME: home29, PATH: PATH29_INSTALLED,
    });
    try {
      for (const [label, method, p] of [
        ["POST method", "POST", "/api/cli-tools/claude-settings"],
        ["DELETE method", "DELETE", "/api/cli-tools/claude-settings"],
        ["PUT method", "PUT", "/api/cli-tools/claude-settings"],
        ["kapital", "GET", "/API/CLI-TOOLS/CLAUDE-SETTINGS"],
        ["trailing slash", "GET", "/api/cli-tools/claude-settings/"],
        ["subpath", "GET", "/api/cli-tools/claude-settings/extra"],
        ["persen-encode", "GET", "/api/cli-tools/%63laude-settings"],
      ]) {
        const hits = fallbackHits;
        const r = await rawReq(cli29d.port, p, auth, method);
        check(`claude-settings varian ${label} fallback Node`,
          [r.status, r.json?.fallback, r.json?.url, fallbackHits],
          [200, true, p, hits + 1]);
      }
      {
        const hits = fallbackHits;
        const r = await rawReq(cli29d.port,
          "/api/cli-tools/claude-settings", auth, "HEAD");
        check("claude-settings HEAD fallback Node",
          [r.status, fallbackHits], [200, hits + 1]);
      }
      {
        const hits = fallbackHits;
        const buf = await new Promise((resolve, reject) => {
          const sock = net.connect(cli29d.port, "127.0.0.1", () => {
            sock.write("GET /api/cli-tools/claude-settings HTTP/1.1\r\n" +
              "Host: 127.0.0.1\r\n" +
              `Cookie: ${auth.cookie}\r\nx-yur-public: 1\r\n` +
              "x-yur-public: 1\r\nConnection: close\r\n\r\n");
          });
          let data = "";
          const timer = setTimeout(() => {
            sock.destroy(); resolve(data);
          }, 5000);
          sock.on("data", (c) => data += c);
          sock.on("end", () => { clearTimeout(timer); resolve(data); });
          sock.on("error", (e) => { clearTimeout(timer); reject(e); });
        });
        check("claude-settings header x-yur-public ganda fallback",
          [buf.includes('"fallback":true'), fallbackHits],
          [true, hits + 1]);
      }
    } finally { cli29d.child.kill(); }
  }

  // Mode publik: kedua route 404 sebelum handler.
  const pub29 = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    YUR_PUBLIC_MODE: "1", HOME: home29, PATH: PATH29_INSTALLED,
  });
  try {
    const pubHeaders29 = { "x-yur-public": "1", ...auth };
    for (const p of ["/api/yur/health",
      "/api/cli-tools/claude-settings"]) {
      const r = await rawReq(pub29.port, p, pubHeaders29);
      check(`mode publik ${p} 404`,
        [r.status, r.json, r.headers.vary],
        [404, { error: "Not found" }, "Origin"]);
    }
  } finally { pub29.child.kill(); }
}

// ===== Batch API #30: yur/notifications + yur/rtk/filters read-only =====
// GET /api/yur/notifications (yurNotifications: list limit 100 id DESC +
// count active) + GET /api/yur/rtk/filters (katalog 55 filter live JS +
// validasi allowlist filters/categories). Referensi notifikasi dari DB,
// referensi filter dari modul JS hidup (rtk.js + pipelineSettings.js).
{
  const net = await import("node:net");
  const repoRoot30 = path.resolve(here, "../../..");
  const notifRouteSrc30 = fs.readFileSync(
    path.join(repoRoot30, "src/app/api/yur/notifications/route.js"), "utf8");
  const rtkRouteSrc30 = fs.readFileSync(
    path.join(repoRoot30, "src/app/api/yur/rtk/filters/route.js"), "utf8");
  check("batch30 source assert notifications + rtk filters",
    [notifRouteSrc30.includes("listNotifications({ limit: 100 })"),
     notifRouteSrc30.includes("countActiveNotifications()"),
     notifRouteSrc30.includes("return NextResponse.json({ notifications, unreadCount });"),
     notifRouteSrc30.includes('const CLIENT_KINDS = new Set(["success", "error", "warning", "info"]);'),
     rtkRouteSrc30.includes("if (value === null) return undefined;"),
     rtkRouteSrc30.includes('if (value === "") return [];'),
     rtkRouteSrc30.includes('parseList(searchParams.get("filters")), "Filter", RTK_FILTER_IDS,'),
     rtkRouteSrc30.includes('parseList(searchParams.get("categories")), "Kategori", RTK_CATEGORIES, RTK_CATEGORY_ALIASES,'),
     rtkRouteSrc30.includes("categories: [...new Set(filters.map((f) => f.category))].sort(),"),
     rtkRouteSrc30.includes('"Gagal memuat katalog filter RTK"')],
    Array(10).fill(true));

  // Tabel yurNotifications sesuai schema.js + 103 baris (lebih dari limit
  // 100) dengan status campuran active/recovered/dismissed.
  db.exec(`
CREATE TABLE yurNotifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  provider TEXT,
  model TEXT,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  dedupKey TEXT,
  createdAt TEXT NOT NULL,
  resolvedAt TEXT
);
CREATE INDEX idx_yn_status ON yurNotifications(status);
CREATE INDEX idx_yn_dedup ON yurNotifications(dedupKey);
`);
  const insNotif30 = db.prepare(`INSERT INTO yurNotifications
    (kind, provider, model, title, message, status, dedupKey, createdAt, resolvedAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (let i = 1; i <= 103; i++) {
    const status = i % 5 === 0 ? "recovered" : i % 7 === 0 ? "dismissed" : "active";
    insNotif30.run(
      ["info", "error", "warning", "success"][i % 4],
      i % 3 === 0 ? "prov-a" : null,
      i % 4 === 0 ? "model-x" : null,
      `Notif ${i}`, `Pesan ${i}`, status,
      i % 6 === 0 ? `dedup-${i}` : null,
      `2026-12-20T00:${String(i % 60).padStart(2, "0")}:00.000Z`,
      status === "active" ? null : "2026-12-21T00:00:00.000Z");
  }
  const refNotif30 = () => ({
    notifications: db.prepare(
      "SELECT * FROM yurNotifications ORDER BY id DESC LIMIT ?").all(100),
    unreadCount: db.prepare(
      "SELECT COUNT(*) AS c FROM yurNotifications WHERE status = 'active'").get()?.c ?? 0,
  });

  const rtkMod30 = await import(pathToFileURL(
    path.join(repoRoot30, "src/lib/yur/rtk.js")).href);
  const psMod30 = await import(pathToFileURL(
    path.join(repoRoot30, "src/lib/yur/pipelineSettings.js")).href);
  const parseList30 = (value) => {
    if (value === null) return undefined;
    if (value === "") return [];
    return value.split(",").map((v) => v.trim()).filter(Boolean);
  };
  const refRtk30 = (p) => {
    const { searchParams } = new URL(`http://127.0.0.1${p}`);
    const filtersAllow = psMod30.normalizeRtkAllowlist(
      parseList30(searchParams.get("filters")), "Filter", psMod30.RTK_FILTER_IDS);
    if (filtersAllow.error) return { status: 400, body: { error: filtersAllow.error } };
    const categoriesAllow = psMod30.normalizeRtkAllowlist(
      parseList30(searchParams.get("categories")), "Kategori",
      psMod30.RTK_CATEGORIES, psMod30.RTK_CATEGORY_ALIASES);
    if (categoriesAllow.error) return { status: 400, body: { error: categoriesAllow.error } };
    const filters = rtkMod30.rtkFilterCatalog({
      filters: filtersAllow.value, categories: categoriesAllow.value });
    return { status: 200, body: {
      total: filters.length,
      categories: [...new Set(filters.map((f) => f.category))].sort(),
      filters,
    } };
  };

  const cli30 = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
  });
  try {
    // ---- notifications ----
    const notif30 = await rawReq(cli30.port, "/api/yur/notifications", auth);
    check("notifications persis referensi + urutan kunci",
      [notif30.status, notif30.headers.vary,
       Object.keys(notif30.json || {}), notif30.json],
      [200, "Origin", ["notifications", "unreadCount"], refNotif30()]);
    check("notifications limit 100 + id DESC + unreadCount active",
      [notif30.json.notifications.length,
       notif30.json.notifications[0].id,
       notif30.json.notifications[99].id,
       notif30.json.notifications.some((n) => n.id === 1),
       notif30.json.unreadCount],
      [100, 103, 4, false, refNotif30().unreadCount]);

    const notifCli30 = await rawReq(cli30.port, "/api/yur/notifications",
      { "x-9r-cli-token": CLI_TOKEN });
    check("notifications CLI token",
      [notifCli30.status, notifCli30.json], [200, refNotif30()]);

    for (const p of ["/api/yur/notifications", "/api/yur/rtk/filters",
      "/api/yur/rtk/filters?filters=bad"]) {
      const r = await rawReq(cli30.port, p);
      check(`batch30 anon 401 ${p}`, [r.status, r.json, r.headers.vary],
        [401, { error: "Unauthorized" }, "Origin"]);
    }

    // BLOB -> fallback Node; pulih sesudah dihapus.
    {
      const hits = fallbackHits;
      db.prepare(`INSERT INTO yurNotifications
        (kind, provider, model, title, message, status, dedupKey, createdAt, resolvedAt)
        VALUES ('info', NULL, NULL, 'blob', x'00', 'active', NULL,
          '2026-12-21T00:00:00.000Z', NULL)`).run();
      const r = await rawReq(cli30.port, "/api/yur/notifications", auth);
      check("notifications BLOB fallback Node",
        [r.status, r.json?.fallback, r.json?.url, fallbackHits],
        [200, true, "/api/yur/notifications", hits + 1]);
      db.prepare("DELETE FROM yurNotifications WHERE typeof(message) = 'blob'").run();
      const ok = await rawReq(cli30.port, "/api/yur/notifications", auth);
      check("notifications pulih sesudah BLOB",
        [ok.status, ok.json], [200, refNotif30()]);
    }

    // Varian/ method notifications fallback Node utuh.
    for (const [label, method, p] of [
      ["POST method", "POST", "/api/yur/notifications"],
      ["PUT method", "PUT", "/api/yur/notifications"],
      ["DELETE method", "DELETE", "/api/yur/notifications"],
      ["kapital", "GET", "/API/YUR/NOTIFICATIONS"],
      ["trailing slash", "GET", "/api/yur/notifications/"],
      ["subpath", "GET", "/api/yur/notifications/extra"],
      ["persen-encode", "GET", "/api/yur/%6eotifications"],
    ]) {
      const hits = fallbackHits;
      const r = await rawReq(cli30.port, p, auth, method);
      check(`notifications varian ${label} fallback Node`,
        [r.status, r.json?.fallback, r.json?.url, fallbackHits],
        [200, true, p, hits + 1]);
    }
    {
      const hits = fallbackHits;
      const r = await rawReq(cli30.port, "/api/yur/notifications", auth, "HEAD");
      check("notifications HEAD fallback Node",
        [r.status, fallbackHits], [200, hits + 1]);
    }
    {
      const hits = fallbackHits;
      const buf = await new Promise((resolve, reject) => {
        const sock = net.connect(cli30.port, "127.0.0.1", () => {
          sock.write("GET /api/yur/notifications HTTP/1.1\r\n" +
            "Host: 127.0.0.1\r\n" +
            `Cookie: ${auth.cookie}\r\nx-yur-public: 1\r\n` +
            "x-yur-public: 1\r\nConnection: close\r\n\r\n");
        });
        let data = "";
        const timer = setTimeout(() => { sock.destroy(); resolve(data); }, 5000);
        sock.on("data", (c) => data += c);
        sock.on("end", () => { clearTimeout(timer); resolve(data); });
        sock.on("error", (e) => { clearTimeout(timer); reject(e); });
      });
      check("notifications header x-yur-public ganda fallback",
        [buf.includes('"fallback":true'), fallbackHits],
        [true, hits + 1]);
    }

    // Tabel hilang -> fallback Node (500 route JS tidak ditiru).
    {
      const hits = fallbackHits;
      db.exec("DROP TABLE yurNotifications");
      const r = await rawReq(cli30.port, "/api/yur/notifications", auth);
      check("notifications tabel hilang fallback Node",
        [r.status, r.json?.fallback, r.json?.url, fallbackHits],
        [200, true, "/api/yur/notifications", hits + 1]);
    }

    // ---- rtk filters ----
    const rtkDef30 = await rawReq(cli30.port, "/api/yur/rtk/filters", auth);
    check("rtk filters default bentuk + urutan kunci",
      [rtkDef30.status, rtkDef30.headers.vary,
       Object.keys(rtkDef30.json || {}),
       rtkDef30.json.total,
       rtkDef30.json.categories,
       rtkDef30.json.filters.length,
       Object.keys(rtkDef30.json.filters?.[0] || {}),
       rtkDef30.json.filters.every((f) => f.enabled === true)],
      [200, "Origin", ["total", "categories", "filters"], 55,
       ["build", "docker", "git", "package", "system", "test"], 55,
       ["id", "label", "category", "description", "priority", "enabled"], true]);

    const rtkCli30 = await rawReq(cli30.port, "/api/yur/rtk/filters",
      { "x-9r-cli-token": CLI_TOKEN });
    check("rtk filters CLI token",
      [rtkCli30.status, rtkCli30.json], [200, refRtk30("/api/yur/rtk/filters").body]);

    const rtkSel30 = await rawReq(cli30.port,
      "/api/yur/rtk/filters?filters=git-status,build-typescript", auth);
    check("rtk filters hanya filter terpilih enabled",
      [rtkSel30.status,
       rtkSel30.json.filters.filter((f) => f.enabled).map((f) => f.id)],
      [200, ["git-status", "build-typescript"]]);

    const rtkAlias30 = await rawReq(cli30.port,
      "/api/yur/rtk/filters?categories=cloud", auth);
    check("rtk filters alias cloud -> docker",
      [rtkAlias30.status,
       rtkAlias30.json.filters.filter((f) => f.enabled)
         .every((f) => f.category === "docker"),
       rtkAlias30.json.filters.some((f) => f.enabled && f.category === "docker")],
      [200, true, true]);

    const rtkBad30 = await rawReq(cli30.port,
      "/api/yur/rtk/filters?filters=toString", auth);
    check("rtk filters 400 pesan persis",
      [rtkBad30.status, rtkBad30.headers.vary, rtkBad30.json],
      [400, "Origin",
       { error: 'Filter RTK tidak dikenal: "toString" (lihat GET /api/yur/rtk/filters)' }]);

    for (const [label, p] of [
      ["default", "/api/yur/rtk/filters"],
      ["filters valid", "/api/yur/rtk/filters?filters=git-status,build-typescript"],
      ["filters trim/lower/dedupe",
        "/api/yur/rtk/filters?filters=%20GIT-STATUS%20,git-status,test-vitest"],
      ["filters plus first-match",
        "/api/yur/rtk/filters?filters=git-status+&filters=build-typescript"],
      ["categories alias", "/api/yur/rtk/filters?categories=cloud,git"],
      ["categories alias 2",
        "/api/yur/rtk/filters?categories=INFRA,%20shell"],
      ["AND", "/api/yur/rtk/filters?filters=git-status,docker-logs&categories=docker"],
      ["filters kosong", "/api/yur/rtk/filters?filters="],
      ["categories kosong", "/api/yur/rtk/filters?categories="],
      ["kedua kosong", "/api/yur/rtk/filters?filters=&categories="],
      ["query asing", "/api/yur/rtk/filters?x=1&y=2"],
      ["400 filter", "/api/yur/rtk/filters?filters=%20NOPE%20"],
      ["400 kategori", "/api/yur/rtk/filters?categories=nope"],
      ["400 filter dulu", "/api/yur/rtk/filters?filters=bad1&categories=bad2"],
      ["400 toString", "/api/yur/rtk/filters?filters=toString"],
    ]) {
      const r = await rawReq(cli30.port, p, auth);
      const ref = refRtk30(p);
      check(`rtk filters ${label} persis referensi`,
        [r.status, r.headers.vary, r.json],
        [ref.status, "Origin", ref.body]);
    }

    // Varian/method rtk filters fallback Node utuh.
    for (const [label, method, p] of [
      ["POST method", "POST", "/api/yur/rtk/filters"],
      ["PUT method", "PUT", "/api/yur/rtk/filters"],
      ["DELETE method", "DELETE", "/api/yur/rtk/filters"],
      ["kapital", "GET", "/API/YUR/RTK/FILTERS"],
      ["trailing slash", "GET", "/api/yur/rtk/filters/"],
      ["subpath", "GET", "/api/yur/rtk/filters/extra"],
      ["persen-encode", "GET", "/api/yur/rtk/%66ilters"],
    ]) {
      const hits = fallbackHits;
      const r = await rawReq(cli30.port, p, auth, method);
      check(`rtk filters varian ${label} fallback Node`,
        [r.status, r.json?.fallback, r.json?.url, fallbackHits],
        [200, true, p, hits + 1]);
    }
    {
      const hits = fallbackHits;
      const r = await rawReq(cli30.port, "/api/yur/rtk/filters", auth, "HEAD");
      check("rtk filters HEAD fallback Node",
        [r.status, fallbackHits], [200, hits + 1]);
    }
    {
      const hits = fallbackHits;
      const buf = await new Promise((resolve, reject) => {
        const sock = net.connect(cli30.port, "127.0.0.1", () => {
          sock.write("GET /api/yur/rtk/filters HTTP/1.1\r\n" +
            "Host: 127.0.0.1\r\n" +
            `Cookie: ${auth.cookie}\r\nx-yur-public: 1\r\n` +
            "x-yur-public: 1\r\nConnection: close\r\n\r\n");
        });
        let data = "";
        const timer = setTimeout(() => { sock.destroy(); resolve(data); }, 5000);
        sock.on("data", (c) => data += c);
        sock.on("end", () => { clearTimeout(timer); resolve(data); });
        sock.on("error", (e) => { clearTimeout(timer); reject(e); });
      });
      check("rtk filters header x-yur-public ganda fallback",
        [buf.includes('"fallback":true'), fallbackHits],
        [true, hits + 1]);
    }
  } finally { cli30.child.kill(); }

  // Mode publik: kedua route 404 sebelum handler.
  const pub30 = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    YUR_PUBLIC_MODE: "1",
  });
  try {
    const pubHeaders30 = { "x-yur-public": "1", ...auth };
    for (const p of ["/api/yur/notifications", "/api/yur/rtk/filters"]) {
      const r = await rawReq(pub30.port, p, pubHeaders30);
      check(`mode publik ${p} 30 404`,
        [r.status, r.json, r.headers.vary],
        [404, { error: "Not found" }, "Origin"]);
    }
  } finally { pub30.child.kill(); }
}

// ===== Batch API #31: yur/routing/config + yur/evals read-only =====
// GET /api/yur/routing/config (kv yur/routing:config -> mergeRoutingConfig
// di atas DEFAULT_CONFIG, respons { config }) + GET /api/yur/evals
// (yurScanResults kind='eval' filter provider/model + limit Math clamp,
// respons { results, config } dengan getEvalConfig dari routing config).
// Referensi pakai modul JS hidup (configFallbackNative, jsonCol).
{
  const net = await import("node:net");
  const repoRoot31 = path.resolve(here, "../../..");
  const routingRouteSrc31 = fs.readFileSync(
    path.join(repoRoot31, "src/app/api/yur/routing/config/route.js"), "utf8");
  const routingCfgSrc31 = fs.readFileSync(
    path.join(repoRoot31, "src/lib/yur/routingConfig.js"), "utf8");
  const evalsRouteSrc31 = fs.readFileSync(
    path.join(repoRoot31, "src/app/api/yur/evals/route.js"), "utf8");
  const evalsSrc31 = fs.readFileSync(
    path.join(repoRoot31, "src/lib/yur/evals.js"), "utf8");
  const yurRepoSrc31 = fs.readFileSync(
    path.join(repoRoot31, "src/lib/db/repos/yurRepo.js"), "utf8");
  check("batch31 source assert routing/config + evals",
    [routingRouteSrc31.includes("return NextResponse.json({ config: await getRoutingConfig() });"),
     routingRouteSrc31.includes('"Gagal memuat konfigurasi routing"'),
     routingCfgSrc31.includes("const stored = await yurKv.get(ROUTING_CONFIG_KEY, null);"),
     routingCfgSrc31.includes("return mergeRoutingConfig(stored);"),
     routingCfgSrc31.includes("return defaultRoutingConfig();"),
     evalsRouteSrc31.includes('const provider = searchParams.get("provider") || undefined;'),
     evalsRouteSrc31.includes('const model = searchParams.get("model") || undefined;'),
     evalsRouteSrc31.includes("const limit = Math.max(1, Math.min(200, Number(searchParams.get(\"limit\")) || 50));"),
     evalsRouteSrc31.includes("return NextResponse.json({ results, config });"),
     evalsRouteSrc31.includes('"Gagal memuat eval"'),
     evalsSrc31.includes("evalEnabled: cfg?.evalEnabled === true,"),
     evalsSrc31.includes("evalBudgetTokens: Number(cfg?.evalBudgetTokens) || 2000,"),
     evalsSrc31.includes("evalMaxQuestions: Number(cfg?.evalMaxQuestions) || 6,"),
     yurRepoSrc31.includes("SELECT * FROM yurScanResults WHERE ${where.join(\" AND \")} ORDER BY id DESC LIMIT ?"),
     yurRepoSrc31.includes("return rows.map((r) => ({ ...r, tests: parseJson(r.tests, null) }));")],
    Array(15).fill(true));

  const { defaultRoutingConfig: defaultRoutingConfig31,
    mergeRoutingConfig: mergeRoutingConfig31 } = await import(pathToFileURL(
      path.join(repoRoot31, "src/lib/yur/configFallbackNative.js")).href);
  const { parseJson: parseJson31 } = await import(pathToFileURL(
    path.join(repoRoot31, "src/lib/db/helpers/jsonCol.js")).href);
  // Pastikan codegen JSON Rust masih sama dengan DEFAULT_CONFIG JS hidup.
  check("batch31 defaultRoutingConfig JS = codegen routing_config_default.json",
    JSON.parse(fs.readFileSync(path.join(
      repoRoot31, "rust/yur-sidecar/src/routing_config_default.json"), "utf8")),
    defaultRoutingConfig31());

  const storedRouting31 = () => {
    const row = db.prepare(
      "SELECT value FROM kv WHERE scope = 'yur' AND key = 'routing:config'").get();
    return row ? parseJson31(row.value, null) : null;
  };
  const refRoutingConfig31 = () => ({
    config: mergeRoutingConfig31(storedRouting31()),
  });
  const setRouting31 = (raw) => {
    db.prepare("DELETE FROM kv WHERE scope = 'yur' AND key = 'routing:config'").run();
    if (raw !== null) {
      db.prepare("INSERT INTO kv VALUES ('yur', 'routing:config', ?)").run(raw);
    }
  };
  const refEvalConfig31 = () => {
    const cfg = mergeRoutingConfig31(storedRouting31());
    return {
      evalEnabled: cfg?.evalEnabled === true,
      evalBudgetTokens: Number(cfg?.evalBudgetTokens) || 2000,
      evalMaxQuestions: Number(cfg?.evalMaxQuestions) || 6,
    };
  };
  const refEvals31 = (p) => {
    const { searchParams } = new URL(`http://127.0.0.1${p}`);
    const provider = searchParams.get("provider") || undefined;
    const model = searchParams.get("model") || undefined;
    const limit = Math.max(1, Math.min(200, Number(searchParams.get("limit")) || 50));
    const where = ["kind = 'eval'"];
    const params = [];
    if (provider) { where.push("provider = ?"); params.push(provider); }
    if (model) { where.push("model = ?"); params.push(model); }
    params.push(limit);
    const rows = db.prepare(
      `SELECT * FROM yurScanResults WHERE ${where.join(" AND ")} ORDER BY id DESC LIMIT ?`
    ).all(...params);
    return {
      results: rows.map((r) => ({ ...r, tests: parseJson31(r.tests, null) })),
      config: refEvalConfig31(),
    };
  };

  db.exec(`
CREATE TABLE yurScanResults (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  claimedModel TEXT,
  kind TEXT NOT NULL,
  verdict TEXT NOT NULL,
  score INTEGER,
  tests TEXT,
  latencyMs INTEGER,
  error TEXT,
  createdAt TEXT NOT NULL
);
CREATE INDEX idx_ysr_model ON yurScanResults(provider, model);
CREATE INDEX idx_ysr_created ON yurScanResults(createdAt DESC);
`);
  const insEval31 = db.prepare(`INSERT INTO yurScanResults
    (provider, model, claimedModel, kind, verdict, score, tests, latencyMs, error, createdAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  insEval31.run("prov-a", "model-1", null, "eval", "pass", 80,
    '[{"q":"2+2","a":"4"}]', 120, null, "2026-12-20T00:01:00.000Z");
  insEval31.run("prov-a", "model-1", null, "liveness", "pass", 99,
    '{}', 10, null, "2026-12-20T00:02:00.000Z");
  insEval31.run("prov-b", "model-1", "claimed-x", "eval", "fail", 20,
    "{rusak", 70, "boom", "2026-12-20T00:03:00.000Z");
  insEval31.run("prov-a", "model-2", null, "eval", "pass", 90,
    null, 30, null, "2026-12-20T00:04:00.000Z");
  insEval31.run("prov-c", "model-3", null, "eval", "warn", 55,
    '{"b":1,"2":2}', 50, null, "2026-12-20T00:05:00.000Z");
  insEval31.run("prov-c", "model-3", null, "eval", "pass", 60,
    "123", 40, null, "2026-12-20T00:06:00.000Z");
  insEval31.run("prov-a", "model-2", null, "eval", "pass", 70,
    "null", 20, null, "2026-12-20T00:07:00.000Z");
  insEval31.run("prov-b", "model-2", null, "eval", "fail", 10,
    '"teks"', 10, "err", "2026-12-20T00:08:00.000Z");
  insEval31.run("prov-b", "model-1", "claimed-y", "eval", "pass", 85,
    '[1,2,3]', 110, null, "2026-12-20T00:09:00.000Z");

  const cli31 = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
  });
  try {
    // ---- routing/config default ----
    const rcDef31 = await rawReq(cli31.port, "/api/yur/routing/config", auth);
    check("routing config default persis referensi",
      [rcDef31.status, rcDef31.headers.vary,
       Object.keys(rcDef31.json || {}), rcDef31.json],
      [200, "Origin", ["config"], refRoutingConfig31()]);
    check("routing config default 53 kunci urutan JS",
      [Object.keys(rcDef31.json.config).length,
       Object.keys(rcDef31.json.config).slice(0, 3),
       rcDef31.json.config.lightMax, rcDef31.json.config.heavyMin,
       rcDef31.json.config.evalEnabled, rcDef31.json.config.evalBudgetTokens,
       rcDef31.json.config.evalMaxQuestions,
       rcDef31.json.config.samplingRate,
       Object.keys(rcDef31.json.config).slice(-3)],
      [53, ["lightMax", "heavyMin", "heavyKeywords"], 40, 70, false, 2000, 6, 0.01,
       ["chaosEnabled", "contextCompressionEnabled", "contextCompressionMode"]]);
    const rcCli31 = await rawReq(cli31.port, "/api/yur/routing/config",
      { "x-9r-cli-token": CLI_TOKEN });
    check("routing config CLI token",
      [rcCli31.status, rcCli31.json], [200, refRoutingConfig31()]);

    // ---- evals default ----
    const evDef31 = await rawReq(cli31.port, "/api/yur/evals", auth);
    check("evals default persis referensi",
      [evDef31.status, evDef31.headers.vary,
       Object.keys(evDef31.json || {}), evDef31.json],
      [200, "Origin", ["results", "config"], refEvals31("/api/yur/evals")]);
    check("evals default hasil 8 (kind eval saja), id DESC, tests ter-parse",
      [evDef31.json.results.length,
       evDef31.json.results.map((r) => r.id),
       Object.keys(evDef31.json.results[0]),
       evDef31.json.results.map((r) => r.tests),
       evDef31.json.config],
      [8, [9, 8, 7, 6, 5, 4, 3, 1],
       ["id", "provider", "model", "claimedModel", "kind", "verdict",
        "score", "tests", "latencyMs", "error", "createdAt"],
       [[1, 2, 3], "teks", null, 123, { "2": 2, b: 1 }, null, null,
        [{ q: "2+2", a: "4" }]],
       { evalEnabled: false, evalBudgetTokens: 2000, evalMaxQuestions: 6 }]);

    for (const [label, p] of [
      ["provider only", "/api/yur/evals?provider=prov-a"],
      ["model only", "/api/yur/evals?model=model-1"],
      ["provider+model", "/api/yur/evals?provider=prov-b&model=model-1"],
      ["provider tak ada", "/api/yur/evals?provider=prov-z"],
      ["provider kosong", "/api/yur/evals?provider="],
      ["provider+model kosong", "/api/yur/evals?provider=&model="],
      ["persen-encode", "/api/yur/evals?provider=prov%2Da&model=model%2D1"],
      ["plus jadi spasi", "/api/yur/evals?provider=prov+a"],
      ["limit 2", "/api/yur/evals?limit=2"],
      ["limit 0 -> 50", "/api/yur/evals?limit=0"],
      ["limit negatif -> 1", "/api/yur/evals?limit=-5"],
      ["limit >200 -> 200", "/api/yur/evals?limit=201"],
      ["limit kosong -> 50", "/api/yur/evals?limit="],
      ["limit 5.0", "/api/yur/evals?limit=5.0"],
      ["limit 0x2", "/api/yur/evals?limit=0x2"],
      ["limit spasi", "/api/yur/evals?limit=%203%20"],
      ["limit Infinity", "/api/yur/evals?limit=Infinity"],
      ["limit -Infinity", "/api/yur/evals?limit=-Infinity"],
      ["limit 1e999", "/api/yur/evals?limit=1e999"],
      ["limit pertama menang", "/api/yur/evals?limit=2&limit=5"],
    ]) {
      const r = await rawReq(cli31.port, p, auth);
      check(`evals ${label} persis referensi`,
        [r.status, r.headers.vary, r.json],
        [200, "Origin", refEvals31(p)]);
    }

    for (const [label, p] of [
      ["limit=abc", "/api/yur/evals?limit=abc"],
      ["limit=2.7", "/api/yur/evals?limit=2.7"],
      ["limit=NaN", "/api/yur/evals?limit=NaN"],
    ]) {
      const hits = fallbackHits;
      const r = await rawReq(cli31.port, p, auth);
      check(`evals ${label} fallback Node`,
        [r.status, r.json?.fallback, r.json?.url, fallbackHits],
        [200, true, p, hits + 1]);
    }

    const evCli31 = await rawReq(cli31.port, "/api/yur/evals",
      { "x-9r-cli-token": CLI_TOKEN });
    check("evals CLI token",
      [evCli31.status, evCli31.json], [200, refEvals31("/api/yur/evals")]);

    // ---- stored routing config merge ----
    const storedObj31 = {
      lightMax: 11, evalEnabled: true, evalBudgetTokens: "5000",
      evalMaxQuestions: "3", baru: "x", nested: { b: 1, "2": 2 },
      "10": "a", "2": "b",
    };
    setRouting31(JSON.stringify(storedObj31));
    const rcMerge31 = await rawReq(cli31.port, "/api/yur/routing/config", auth);
    check("routing config merge objek persis referensi",
      [rcMerge31.status, rcMerge31.headers.vary, rcMerge31.json],
      [200, "Origin", refRoutingConfig31()]);
    check("routing config merge override, kunci baru ekor, integer dulu",
      [Object.keys(rcMerge31.json.config).slice(0, 4),
       rcMerge31.json.config.lightMax,
       rcMerge31.json.config.evalEnabled,
       rcMerge31.json.config.evalBudgetTokens,
       rcMerge31.json.config.evalMaxQuestions,
       rcMerge31.json.config.baru,
       Object.keys(rcMerge31.json.config).slice(-2),
       rcMerge31.json.config.nested],
      [["2", "10", "lightMax", "heavyMin"], 11, true, "5000", "3", "x",
       ["baru", "nested"], { "2": 2, b: 1 }]);

    const evStored31 = await rawReq(cli31.port, "/api/yur/evals", auth);
    check("evals config dari routing config tersimpan persis referensi",
      [evStored31.status, evStored31.json],
      [200, refEvals31("/api/yur/evals")]);
    check("evals config tersimpan string -> Number",
      evStored31.json.config,
      { evalEnabled: true, evalBudgetTokens: 5000, evalMaxQuestions: 3 });

    for (const [label, raw] of [
      ["JSON null -> default", "null"],
      ["JSON string -> default", "\"teks\""],
      ["JSON number -> default", "123"],
      ["JSON bool -> default", "false"],
      ["JSON rusak -> default", "{rusak"],
      ["array kosong -> default", "[]"],
    ]) {
      setRouting31(raw);
      const r = await rawReq(cli31.port, "/api/yur/routing/config", auth);
      check(`routing config ${label}`,
        [r.status, r.headers.vary, r.json],
        [200, "Origin", refRoutingConfig31()]);
    }

    setRouting31("[9,null]");
    const rcArr31 = await rawReq(cli31.port, "/api/yur/routing/config", auth);
    check("routing config array spread persis referensi",
      [rcArr31.status, rcArr31.json],
      [200, refRoutingConfig31()]);
    check("routing config array kunci 0/1 dulu",
      [Object.keys(rcArr31.json.config).slice(0, 3),
       rcArr31.json.config["0"], rcArr31.json.config["1"]],
      [["0", "1", "lightMax"], 9, null]);

    // SQLite INTEGER di kolom kv.value (tanpa NOT NULL)
    db.prepare("DELETE FROM kv WHERE scope = 'yur' AND key = 'routing:config'").run();
    db.prepare("INSERT INTO kv VALUES ('yur', 'routing:config', 123)").run();
    const rcInt31 = await rawReq(cli31.port, "/api/yur/routing/config", auth);
    check("routing config SQL integer -> default",
      [rcInt31.status, rcInt31.json],
      [200, refRoutingConfig31()]);

    // BLOB -> fallback Node; pulih sesudah dihapus.
    db.prepare("DELETE FROM kv WHERE scope = 'yur' AND key = 'routing:config'").run();
    db.prepare("INSERT INTO kv VALUES ('yur', 'routing:config', x'00')").run();
    {
      const hits = fallbackHits;
      const r = await rawReq(cli31.port, "/api/yur/routing/config", auth);
      check("routing config BLOB fallback Node",
        [r.status, r.json?.fallback, r.json?.url, fallbackHits],
        [200, true, "/api/yur/routing/config", hits + 1]);
    }
    setRouting31(null);
    const rcRecover31 = await rawReq(cli31.port, "/api/yur/routing/config", auth);
    check("routing config pulih sesudah BLOB",
      [rcRecover31.status, rcRecover31.json],
      [200, refRoutingConfig31()]);

    // Angka yang format serde beda dari JSON.stringify JS -> fallback.
    setRouting31('{"x":1.0}');
    {
      const hits = fallbackHits;
      const r = await rawReq(cli31.port, "/api/yur/routing/config", auth);
      check("routing config angka 1.0 fallback Node",
        [r.status, r.json?.fallback, r.json?.url, fallbackHits],
        [200, true, "/api/yur/routing/config", hits + 1]);
    }

    // getEvalConfig: koersi Number + || default + strict true.
    for (const [label, raw, wantConfig] of [
      ["evalEnabled=1 bukan true",
        '{"evalEnabled":1,"evalBudgetTokens":0,"evalMaxQuestions":"abc"}',
        { evalEnabled: false, evalBudgetTokens: 2000, evalMaxQuestions: 6 }],
      ["evalBudgetTokens Infinity -> null",
        '{"evalEnabled":"true","evalBudgetTokens":"Infinity","evalMaxQuestions":-2}',
        { evalEnabled: false, evalBudgetTokens: null, evalMaxQuestions: -2 }],
      ["evalBudgetTokens true -> 1",
        '{"evalBudgetTokens":true,"evalMaxQuestions":"2.5"}',
        { evalEnabled: false, evalBudgetTokens: 1, evalMaxQuestions: 2.5 }],
    ]) {
      setRouting31(raw);
      const r = await rawReq(cli31.port, "/api/yur/evals", auth);
      check(`evals config ${label} persis referensi`,
        [r.status, r.headers.vary, r.json],
        [200, "Origin", refEvals31("/api/yur/evals")]);
      check(`evals config ${label} nilai`, r.json?.config, wantConfig);
    }

    // Array di evalBudgetTokens: routing/config 200 echo, evals fallback.
    setRouting31('{"evalBudgetTokens":[1]}');
    const rcArrEval31 = await rawReq(cli31.port, "/api/yur/routing/config", auth);
    check("routing config evalBudgetTokens array tetap 200",
      [rcArrEval31.status, rcArrEval31.json?.config?.evalBudgetTokens],
      [200, [1]]);
    {
      const hits = fallbackHits;
      const r = await rawReq(cli31.port, "/api/yur/evals", auth);
      check("evals config evalBudgetTokens array fallback Node",
        [r.status, r.json?.fallback, r.json?.url, fallbackHits],
        [200, true, "/api/yur/evals", hits + 1]);
    }
    setRouting31(null);

    // ---- guard ----
    for (const p of ["/api/yur/routing/config", "/api/yur/evals"]) {
      const r = await rawReq(cli31.port, p);
      check(`batch31 anon 401 ${p}`,
        [r.status, r.json, r.headers.vary],
        [401, { error: "Unauthorized" }, "Origin"]);
    }

    for (const [route, base, enc] of [
      ["routing/config", "/api/yur/routing/config", "/api/yur/%72outing/config"],
      ["evals", "/api/yur/evals", "/api/yur/%65vals"],
    ]) {
      for (const [label, method, p] of [
        ["POST method", "POST", base],
        ["PUT method", "PUT", base],
        ["DELETE method", "DELETE", base],
        ["kapital", "GET", base.toUpperCase()],
        ["trailing slash", "GET", `${base}/`],
        ["subpath", "GET", `${base}/extra`],
        ["persen-encode", "GET", enc],
      ]) {
        const hits = fallbackHits;
        const r = await rawReq(cli31.port, p, auth, method);
        check(`${route} varian ${label} fallback Node`,
          [r.status, r.json?.fallback, r.json?.url, fallbackHits],
          [200, true, p, hits + 1]);
      }
      {
        const hits = fallbackHits;
        const r = await rawReq(cli31.port, base, auth, "HEAD");
        check(`${route} HEAD fallback Node`,
          [r.status, fallbackHits], [200, hits + 1]);
      }
      {
        const hits = fallbackHits;
        const buf = await new Promise((resolve, reject) => {
          const sock = net.connect(cli31.port, "127.0.0.1", () => {
            sock.write(`GET ${base} HTTP/1.1\r\n` +
              "Host: 127.0.0.1\r\n" +
              `Cookie: ${auth.cookie}\r\nx-yur-public: 1\r\n` +
              "x-yur-public: 1\r\nConnection: close\r\n\r\n");
          });
          let data = "";
          const timer = setTimeout(() => { sock.destroy(); resolve(data); }, 5000);
          sock.on("data", (c) => data += c);
          sock.on("end", () => { clearTimeout(timer); resolve(data); });
          sock.on("error", (e) => { clearTimeout(timer); reject(e); });
        });
        check(`${route} header x-yur-public ganda fallback`,
          [buf.includes('"fallback":true'), fallbackHits],
          [true, hits + 1]);
      }
    }

    // Tabel hilang -> fallback Node utuh.
    db.exec("DROP TABLE kv");
    for (const [label, p] of [
      ["routing config", "/api/yur/routing/config"],
      ["evals", "/api/yur/evals"],
    ]) {
      const hits = fallbackHits;
      const r = await rawReq(cli31.port, p, auth);
      check(`${label} tabel kv hilang fallback Node`,
        [r.status, r.json?.fallback, r.json?.url, fallbackHits],
        [200, true, p, hits + 1]);
    }
    // Kembalikan kv sesudah tes drop: guard sesi (session_claims)
    // membaca kv, tanpa ini semua batch sesudah #31 fallback.
    db.exec(`
CREATE TABLE kv (scope TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL,
  PRIMARY KEY (scope, key));
INSERT INTO kv VALUES ('yur', 'sessionVersion', '3');
INSERT INTO kv VALUES ('yur', 'revokedSessions', '{"jti-revoked": 9999999999}');
`);
    db.exec("DROP TABLE yurScanResults");
    {
      const hits = fallbackHits;
      const r = await rawReq(cli31.port, "/api/yur/evals", auth);
      check("evals tabel yurScanResults hilang fallback Node",
        [r.status, r.json?.fallback, r.json?.url, fallbackHits],
        [200, true, "/api/yur/evals", hits + 1]);
    }
  } finally { cli31.child.kill(); }

  // Mode publik: kedua route 404 sebelum handler.
  const pub31 = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    YUR_PUBLIC_MODE: "1",
  });
  try {
    const pubHeaders31 = { "x-yur-public": "1", ...auth };
    for (const p of ["/api/yur/routing/config", "/api/yur/evals"]) {
      const r = await rawReq(pub31.port, p, pubHeaders31);
      check(`mode publik ${p} 31 404`,
        [r.status, r.json, r.headers.vary],
        [404, { error: "Not found" }, "Origin"]);
    }
  } finally { pub31.child.kill(); }
}

// ===== Batch API #32: yur/routing/decisions + yur/chat read-only =====
// GET /api/yur/routing/decisions (yurRoutingLog list/count atau detail by id,
// parseJson kolom JSON) + GET /api/yur/chat (yurChatSessions + yurChatMessages
// daftar limit 50 atau detail + messages). Referensi pakai node:sqlite lokal
// dan modul jsonCol hidup.
{
  const net = await import("node:net");
  const repoRoot32 = path.resolve(here, "../../..");
  const decisionsRouteSrc32 = fs.readFileSync(
    path.join(repoRoot32, "src/app/api/yur/routing/decisions/route.js"), "utf8");
  const chatRouteSrc32 = fs.readFileSync(
    path.join(repoRoot32, "src/app/api/yur/chat/route.js"), "utf8");
  const yurRepoSrc32 = fs.readFileSync(
    path.join(repoRoot32, "src/lib/db/repos/yurRepo.js"), "utf8");
  const jsonColSrc32 = fs.readFileSync(
    path.join(repoRoot32, "src/lib/db/helpers/jsonCol.js"), "utf8");
  check("batch32 source assert routing/decisions + chat",
    [decisionsRouteSrc32.includes('const id = searchParams.get("id");'),
     decisionsRouteSrc32.includes('if (!row) return NextResponse.json({ error: "keputusan tidak ditemukan" }, { status: 404 });'),
     decisionsRouteSrc32.includes("return NextResponse.json({ decision: row });"),
     decisionsRouteSrc32.includes('const mode = searchParams.get("mode") || null;'),
     decisionsRouteSrc32.includes("const limit = Math.max(1, Math.min(500, Number(searchParams.get(\"limit\")) || 100));"),
     decisionsRouteSrc32.includes("return NextResponse.json({ decisions, total, liveCount, shadowCount });"),
     decisionsRouteSrc32.includes('"Gagal memuat log routing"'),
     chatRouteSrc32.includes('const sessionId = searchParams.get("sessionId");'),
     chatRouteSrc32.includes('if (!session) return NextResponse.json({ error: "Sesi tidak ditemukan" }, { status: 404 });'),
     chatRouteSrc32.includes("return NextResponse.json({ session });"),
     chatRouteSrc32.includes("const sessions = await listChatSessions(50);"),
     chatRouteSrc32.includes("return NextResponse.json({ sessions });"),
     chatRouteSrc32.includes('"Gagal memuat chat"'),
     yurRepoSrc32.includes('SELECT * FROM yurRoutingLog${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY id DESC LIMIT ?${offsetClause}'),
     yurRepoSrc32.includes("reasons: parseJson(r.reasons, []),"),
     yurRepoSrc32.includes("judge: parseJson(r.judge, null),"),
     yurRepoSrc32.includes("SELECT * FROM yurRoutingLog WHERE id = ?"),
     yurRepoSrc32.includes("SELECT COUNT(*) AS c FROM yurRoutingLog WHERE mode = ?"),
     yurRepoSrc32.includes("FROM yurChatSessions s ORDER BY s.updatedAt DESC LIMIT ?"),
     yurRepoSrc32.includes("SELECT * FROM yurChatMessages WHERE sessionId = ? ORDER BY id ASC"),
     jsonColSrc32.includes("export function parseJson(str, fallback = null)"),
     jsonColSrc32.includes("try { return JSON.parse(str); } catch { return fallback; }")],
    Array(22).fill(true));

  const { parseJson: parseJson32 } = await import(pathToFileURL(
    path.join(repoRoot32, "src/lib/db/helpers/jsonCol.js")).href);
  const stripNul32 = (s) => s.includes("\0") ? s.replace(/\0/g, "") : s;

  db.exec(`
CREATE TABLE yurRoutingLog (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  createdAt TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'live',
  sessionId TEXT,
  apiKeyHash TEXT,
  promptChars INTEGER,
  score INTEGER,
  tier TEXT,
  strategy TEXT,
  reasons TEXT,
  steps TEXT,
  chosenModel TEXT,
  actualModel TEXT,
  candidates TEXT,
  escalations TEXT,
  outcome TEXT,
  latencyMs INTEGER,
  costMicroUsd INTEGER,
  shadowDiffers INTEGER DEFAULT 0,
  judge TEXT
);
CREATE INDEX idx_yrl_created ON yurRoutingLog(createdAt DESC);
CREATE INDEX idx_yrl_mode ON yurRoutingLog(mode);
CREATE TABLE yurChatSessions (
  id TEXT PRIMARY KEY,
  title TEXT,
  provider TEXT,
  model TEXT,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);
CREATE TABLE yurChatMessages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sessionId TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  model TEXT,
  latencyMs INTEGER,
  promptTokens INTEGER,
  completionTokens INTEGER,
  createdAt TEXT NOT NULL
);
CREATE INDEX idx_ycm_session ON yurChatMessages(sessionId, id);
`);
  const insDec32 = db.prepare(`INSERT INTO yurRoutingLog
    (createdAt, mode, sessionId, apiKeyHash, promptChars, score, tier, strategy,
     reasons, steps, chosenModel, actualModel, candidates, escalations, outcome,
     latencyMs, costMicroUsd, shadowDiffers, judge)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  insDec32.run("2026-12-20T00:01:00.000Z", "live", "s1", "h1", 120, 80, "ringan", "direct",
    '["skor"]', '[{"x":1}]', "prov-a/m1", "prov-a/m1", '"teks"', null, "ok",
    50, 10, 0, '{"model":"j","tier":"abu","2":1,"a":true}');
  insDec32.run("2026-12-20T00:02:00.000Z", "live", null, null, null, 70, "sedang", "ladder",
    '123', 'null', "prov-a/m2", "prov-b/m3", '{rusak', 'true', "ok",
    80, 20, 0, null);
  insDec32.run("2026-12-20T00:03:00.000Z", "shadow", "s2", "h2", 30, 60, "berat", "smart",
    '{"b":1,"2":2}', '[]', "prov-b/m1", null, '{}', '"str"', "fail",
    90, 0, 1, '[]');
  insDec32.run("2026-12-20T00:04:00.000Z", "live", null, null, 10, 50, "ringan", "direct",
    null, null, "prov-a/m1", "prov-a/m1", null, null, "ok",
    10, 5, 0, null);
  insDec32.run("2026-12-20T00:05:00.000Z", "chaos", null, "h3", 0, 0, null, "chaos:slow",
    '[1,2]', '"x"', null, "prov-c/m9", 'false', '0', "error",
    999, 100, 0, '0');
  insDec32.run("2026-12-20T00:06:00.000Z", "shadow", null, null, 5, 65, "sedang", "smart",
    'null', 'null', "prov-a/m2", "prov-a/m2", 'null', 'null', "ok",
    40, 8, 1, 'null');
  insDec32.run("2026-12-20T00:07:00.000Z", "live", "s3", "h4", 200, 75, "berat", "ladder",
    '[{"nested":{"z":1,"1":2}}]', '{"a":[1,2]}', "prov-b/m2", "prov-b/m2",
    '[{"c":3}]', '[{"e":4}]', "ok", 60, 15, 0, '{"raw":"x"}');

  const refDecisionRow32 = (r) => ({
    ...r,
    reasons: parseJson32(r.reasons, []),
    steps: parseJson32(r.steps, []),
    candidates: parseJson32(r.candidates, []),
    escalations: parseJson32(r.escalations, []),
    judge: parseJson32(r.judge, null),
  });
  const countDec32 = (mode) => mode
    ? db.prepare("SELECT COUNT(*) AS c FROM yurRoutingLog WHERE mode = ?")
        .get(stripNul32(mode)).c
    : db.prepare("SELECT COUNT(*) AS c FROM yurRoutingLog").get().c;
  const refDecisions32 = (p) => {
    const { searchParams } = new URL(`http://127.0.0.1${p}`);
    const mode = searchParams.get("mode") || null;
    const limit = Math.max(1, Math.min(500, Number(searchParams.get("limit")) || 100));
    const rows = mode
      ? db.prepare("SELECT * FROM yurRoutingLog WHERE mode = ? ORDER BY id DESC LIMIT ?")
          .all(stripNul32(mode), limit)
      : db.prepare("SELECT * FROM yurRoutingLog ORDER BY id DESC LIMIT ?").all(limit);
    return {
      decisions: rows.map(refDecisionRow32),
      total: countDec32(null),
      liveCount: countDec32("live"),
      shadowCount: countDec32("shadow"),
    };
  };
  const refDecisionDetail32 = (rawId) => {
    const r = db.prepare("SELECT * FROM yurRoutingLog WHERE id = ?").get(Number(rawId));
    return r ? { decision: refDecisionRow32(r) }
      : { error: "keputusan tidak ditemukan" };
  };

  const insSess32 = db.prepare(`INSERT INTO yurChatSessions
    (id, title, provider, model, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)`);
  insSess32.run("s1", "Sesi satu 🚀", "prov-a", "m1",
    "2026-12-19T01:00:00.000Z", "2026-12-20T05:00:00.000Z");
  insSess32.run("s2", null, null, null,
    "2026-12-19T02:00:00.000Z", "2026-12-20T01:00:00.000Z");
  insSess32.run("s3", "Sesi tiga", "prov-b", null,
    "2026-12-19T03:00:00.000Z", "2026-12-20T03:00:00.000Z");
  for (let i = 1; i <= 50; i++) {
    insSess32.run(`g${String(i).padStart(2, "0")}`, `Sesi ${i}`, null, "m-x",
      "2026-12-18T00:00:00.000Z",
      `2026-12-18T00:${String(i).padStart(2, "0")}:00.000Z`);
  }
  const insMsg32 = db.prepare(`INSERT INTO yurChatMessages
    (sessionId, role, content, model, latencyMs, promptTokens, completionTokens, createdAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  insMsg32.run("s1", "user", "Halo 🚀\nbaris 2", "m1", null, null, null,
    "2026-12-20T04:00:00.000Z");
  insMsg32.run("s1", "assistant", "Hai!", "m1", 120, 10, 5,
    "2026-12-20T04:00:01.000Z");
  insMsg32.run("s1", "system", "Sistem", "m1", 0, 0, 0,
    "2026-12-20T04:00:02.000Z");
  insMsg32.run("s3", "user", "Tanya", "m1", 50, 3, 2,
    "2026-12-20T03:00:01.000Z");
  insMsg32.run("g01", "user", "x", null, 1, 1, 1,
    "2026-12-18T00:01:01.000Z");
  insMsg32.run("g01", "assistant", "y", null, 2, 2, 2,
    "2026-12-18T00:01:02.000Z");

  const refSessions32 = () => ({
    sessions: db.prepare(
      `SELECT s.*, (SELECT COUNT(*) FROM yurChatMessages m WHERE m.sessionId = s.id) AS messageCount
       FROM yurChatSessions s ORDER BY s.updatedAt DESC LIMIT ?`).all(50),
  });
  const refChatDetail32 = (idRaw) => {
    const id = stripNul32(idRaw);
    const session = db.prepare("SELECT * FROM yurChatSessions WHERE id = ?").get(id);
    if (!session) return { error: "Sesi tidak ditemukan" };
    session.messages = db.prepare(
      "SELECT * FROM yurChatMessages WHERE sessionId = ? ORDER BY id ASC").all(id);
    return { session };
  };

  const cli32 = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
  });
  try {
    // ---- routing/decisions daftar default ----
    const decDef32 = await rawReq(cli32.port, "/api/yur/routing/decisions", auth);
    check("routing decisions default persis referensi",
      [decDef32.status, decDef32.headers.vary,
       Object.keys(decDef32.json || {}), decDef32.json],
      [200, "Origin", ["decisions", "total", "liveCount", "shadowCount"],
       refDecisions32("/api/yur/routing/decisions")]);
    check("routing decisions default 7 baris id DESC + urutan kolom + parseJson",
      [decDef32.json.decisions.length,
       decDef32.json.decisions.map((r) => r.id),
       Object.keys(decDef32.json.decisions[0]),
       decDef32.json.decisions.map((r) => r.reasons),
       decDef32.json.decisions.map((r) => r.steps),
       decDef32.json.decisions.map((r) => r.candidates),
       decDef32.json.decisions.map((r) => r.escalations),
       decDef32.json.decisions.map((r) => r.judge),
       decDef32.json.total, decDef32.json.liveCount, decDef32.json.shadowCount],
      [7, [7, 6, 5, 4, 3, 2, 1],
       ["id", "createdAt", "mode", "sessionId", "apiKeyHash", "promptChars",
        "score", "tier", "strategy", "reasons", "steps", "chosenModel",
        "actualModel", "candidates", "escalations", "outcome", "latencyMs",
        "costMicroUsd", "shadowDiffers", "judge"],
       [[{ nested: { "1": 2, z: 1 } }], null, [1, 2], [],
        { "2": 2, b: 1 }, 123, ["skor"]],
       [{ a: [1, 2] }, null, "x", [], [], null, [{ x: 1 }]],
       [[{ c: 3 }], null, false, [], {}, [], "teks"],
       [[{ e: 4 }], null, 0, [], "str", true, []],
       [{ raw: "x" }, null, 0, null, [], null,
        { "2": 1, model: "j", tier: "abu", a: true }],
       7, 4, 2]);

    // ---- routing/decisions detail by id ----
    for (const [label, idRaw] of [
      ["id 7", "7"], ["id 1", "1"], ["id 0x2", "0x2"], ["id 1.0", "1.0"],
      ["id 1e0", "1e0"], ["id 01", "01"], ["id spasi", "%201%20"],
    ]) {
      const p = `/api/yur/routing/decisions?id=${idRaw}`;
      const r = await rawReq(cli32.port, p, auth);
      check(`routing decisions detail ${label} persis referensi`,
        [r.status, r.headers.vary, r.json],
        [200, "Origin", refDecisionDetail32(
          new URL(`http://127.0.0.1${p}`).searchParams.get("id"))]);
    }
    for (const [label, p] of [
      ["id 0", "/api/yur/routing/decisions?id=0"],
      ["id 999", "/api/yur/routing/decisions?id=999"],
      ["id 1.5", "/api/yur/routing/decisions?id=1.5"],
      ["id 1e3", "/api/yur/routing/decisions?id=1e3"],
      ["id spasi", "/api/yur/routing/decisions?id=%20%20"],
    ]) {
      const r = await rawReq(cli32.port, p, auth);
      check(`routing decisions detail ${label} 404`,
        [r.status, r.headers.vary, r.json],
        [404, "Origin", { error: "keputusan tidak ditemukan" }]);
    }
    {
      const r = await rawReq(cli32.port,
        "/api/yur/routing/decisions?id=3&mode=live&limit=1", auth);
      check("routing decisions id menang atas mode/limit",
        [r.status, r.json], [200, refDecisionDetail32("3")]);
    }
    {
      const r = await rawReq(cli32.port,
        "/api/yur/routing/decisions?id=&mode=shadow", auth);
      check("routing decisions id kosong -> daftar mode shadow",
        [r.status, r.json],
        [200, refDecisions32("/api/yur/routing/decisions?id=&mode=shadow")]);
    }
    {
      const r = await rawReq(cli32.port,
        "/api/yur/routing/decisions?id=1&id=2", auth);
      check("routing decisions id duplikat pakai pertama",
        [r.status, r.json?.decision?.id], [200, 1]);
    }

    // ---- routing/decisions filter mode + limit ----
    for (const [label, p] of [
      ["mode live", "/api/yur/routing/decisions?mode=live"],
      ["mode shadow", "/api/yur/routing/decisions?mode=shadow"],
      ["mode chaos", "/api/yur/routing/decisions?mode=chaos"],
      ["mode tak ada", "/api/yur/routing/decisions?mode=entah"],
      ["mode kosong", "/api/yur/routing/decisions?mode="],
      ["mode persen-encode", "/api/yur/routing/decisions?mode=li%76e"],
      ["mode plus jadi spasi", "/api/yur/routing/decisions?mode=li+ve"],
      ["mode NUL strip", "/api/yur/routing/decisions?mode=live%00"],
      ["mode duplikat pertama", "/api/yur/routing/decisions?mode=shadow&mode=live"],
      ["limit 2", "/api/yur/routing/decisions?limit=2"],
      ["limit 0 -> 100", "/api/yur/routing/decisions?limit=0"],
      ["limit -5 -> 1", "/api/yur/routing/decisions?limit=-5"],
      ["limit 501 -> 500", "/api/yur/routing/decisions?limit=501"],
      ["limit kosong -> 100", "/api/yur/routing/decisions?limit="],
      ["limit 5.0", "/api/yur/routing/decisions?limit=5.0"],
      ["limit 0x2", "/api/yur/routing/decisions?limit=0x2"],
      ["limit spasi", "/api/yur/routing/decisions?limit=%203%20"],
      ["limit Infinity", "/api/yur/routing/decisions?limit=Infinity"],
      ["limit -Infinity", "/api/yur/routing/decisions?limit=-Infinity"],
      ["limit 1e999", "/api/yur/routing/decisions?limit=1e999"],
      ["limit pertama menang", "/api/yur/routing/decisions?limit=2&limit=5"],
      ["mode+limit", "/api/yur/routing/decisions?mode=live&limit=2"],
    ]) {
      const r = await rawReq(cli32.port, p, auth);
      check(`routing decisions ${label} persis referensi`,
        [r.status, r.headers.vary, r.json],
        [200, "Origin", refDecisions32(p)]);
    }
    for (const [label, p] of [
      ["limit=abc", "/api/yur/routing/decisions?limit=abc"],
      ["limit=2.7", "/api/yur/routing/decisions?limit=2.7"],
      ["limit=NaN", "/api/yur/routing/decisions?limit=NaN"],
      ["id=abc", "/api/yur/routing/decisions?id=abc"],
      ["id=Infinity", "/api/yur/routing/decisions?id=Infinity"],
    ]) {
      const hits = fallbackHits;
      const r = await rawReq(cli32.port, p, auth);
      check(`routing decisions ${label} fallback Node`,
        [r.status, r.json?.fallback, r.json?.url, fallbackHits],
        [200, true, p, hits + 1]);
    }
    db.prepare(`INSERT INTO yurRoutingLog (createdAt, mode, reasons)
      VALUES ('2026-12-20T00:08:00.000Z', 'live', '{"x":1e20}')`).run();
    {
      const hits = fallbackHits;
      const r = await rawReq(cli32.port, "/api/yur/routing/decisions", auth);
      check("routing decisions JSON angka format serde beda fallback",
        [r.status, r.json?.fallback, fallbackHits], [200, true, hits + 1]);
    }
    db.prepare("UPDATE yurRoutingLog SET reasons = x'00' WHERE id = 8").run();
    {
      const hits = fallbackHits;
      const r = await rawReq(cli32.port, "/api/yur/routing/decisions?id=8", auth);
      check("routing decisions BLOB reasons fallback",
        [r.status, r.json?.fallback, fallbackHits], [200, true, hits + 1]);
    }
    db.prepare("DELETE FROM yurRoutingLog WHERE id = 8").run();
    db.prepare("UPDATE yurRoutingLog SET latencyMs = 1e20 WHERE id = 1").run();
    {
      const hits = fallbackHits;
      const r = await rawReq(cli32.port, "/api/yur/routing/decisions", auth);
      check("routing decisions REAL non-JSON 1e20 daftar fallback",
        [r.status, r.json?.fallback, fallbackHits], [200, true, hits + 1]);
    }
    {
      const hits = fallbackHits;
      const r = await rawReq(cli32.port, "/api/yur/routing/decisions?id=1", auth);
      check("routing decisions REAL non-JSON 1e20 detail fallback",
        [r.status, r.json?.fallback, fallbackHits], [200, true, hits + 1]);
    }
    db.prepare("UPDATE yurRoutingLog SET latencyMs = 50 WHERE id = 1").run();

    // ---- chat daftar + detail ----
    const chatList32 = await rawReq(cli32.port, "/api/yur/chat", auth);
    check("chat daftar default persis referensi",
      [chatList32.status, chatList32.headers.vary,
       Object.keys(chatList32.json || {}), chatList32.json],
      [200, "Origin", ["sessions"], refSessions32()]);
    check("chat daftar limit 50, updatedAt DESC, messageCount, urutan kolom",
      [chatList32.json.sessions.length,
       chatList32.json.sessions.slice(0, 4).map((s) => [s.id, s.messageCount]),
       chatList32.json.sessions.map((s) => s.id).slice(-2),
       Object.keys(chatList32.json.sessions[0]),
       "messages" in chatList32.json.sessions[0]],
      [50, [["s1", 3], ["s3", 1], ["s2", 0], ["g50", 0]],
       ["g05", "g04"],
       ["id", "title", "provider", "model", "createdAt", "updatedAt", "messageCount"],
       false]);
    {
      const r = await rawReq(cli32.port, "/api/yur/chat?sessionId=s1", auth);
      check("chat detail s1 urutan kolom + messages id ASC",
        [Object.keys(r.json.session),
         r.json.session.messages.map((m) => m.id),
         r.json.session.messages.map((m) => m.content),
         r.json.session.messages.map((m) => m.role),
         r.json.session.title],
        [["id", "title", "provider", "model", "createdAt", "updatedAt", "messages"],
         [1, 2, 3],
         ["Halo 🚀\nbaris 2", "Hai!", "Sistem"],
         ["user", "assistant", "system"],
         "Sesi satu 🚀"]);
    }
    {
      const r = await rawReq(cli32.port, "/api/yur/chat?sessionId=s2", auth);
      check("chat detail s2 tanpa pesan -> messages []",
        [r.status, r.json.session.messages], [200, []]);
    }
    for (const [label, p] of [
      ["s1", "/api/yur/chat?sessionId=s1"],
      ["s2", "/api/yur/chat?sessionId=s2"],
      ["s3", "/api/yur/chat?sessionId=s3"],
      ["g01", "/api/yur/chat?sessionId=g01"],
      ["persen-encode", "/api/yur/chat?sessionId=s%31"],
      ["NUL strip", "/api/yur/chat?sessionId=s1%00"],
    ]) {
      const r = await rawReq(cli32.port, p, auth);
      const id = new URL(`http://127.0.0.1${p}`).searchParams.get("sessionId");
      check(`chat detail ${label} persis referensi`,
        [r.status, r.headers.vary, r.json],
        [200, "Origin", refChatDetail32(id)]);
    }
    for (const [label, p] of [
      ["tidak ada", "/api/yur/chat?sessionId=nope"],
      ["spasi", "/api/yur/chat?sessionId=s+1"],
      ["kapital", "/api/yur/chat?sessionId=S1"],
    ]) {
      const r = await rawReq(cli32.port, p, auth);
      check(`chat detail ${label} 404`,
        [r.status, r.headers.vary, r.json],
        [404, "Origin", { error: "Sesi tidak ditemukan" }]);
    }
    {
      const r = await rawReq(cli32.port, "/api/yur/chat?sessionId=", auth);
      check("chat sessionId kosong -> daftar",
        [r.status, r.json], [200, refSessions32()]);
    }
    {
      const r = await rawReq(cli32.port, "/api/yur/chat?sessionId=s1&sessionId=s2", auth);
      check("chat sessionId duplikat pakai pertama",
        [r.status, r.json?.session?.id], [200, "s1"]);
    }
    {
      const r = await rawReq(cli32.port, "/api/yur/chat?sessionId=s1&limit=1", auth);
      check("chat parameter lain diabaikan",
        [r.status, r.json?.session?.id], [200, "s1"]);
    }

    // ---- CLI token ----
    {
      const r = await rawReq(cli32.port, "/api/yur/routing/decisions",
        { "x-9r-cli-token": CLI_TOKEN });
      check("routing decisions CLI token",
        [r.status, r.json],
        [200, refDecisions32("/api/yur/routing/decisions")]);
    }
    {
      const r = await rawReq(cli32.port, "/api/yur/chat",
        { "x-9r-cli-token": CLI_TOKEN });
      check("chat CLI token",
        [r.status, r.json], [200, refSessions32()]);
    }

    // ---- nilai tak tercerminkan -> fallback Node utuh ----
    db.prepare("UPDATE yurChatMessages SET latencyMs = 1e20 WHERE sessionId = 's1' AND role = 'user'").run();
    {
      const hits = fallbackHits;
      const r = await rawReq(cli32.port, "/api/yur/chat?sessionId=s1", auth);
      check("chat detail angka 1e20 fallback",
        [r.status, r.json?.fallback, fallbackHits], [200, true, hits + 1]);
    }
    db.prepare("UPDATE yurChatMessages SET latencyMs = NULL WHERE sessionId = 's1' AND role = 'user'").run();
    db.prepare("UPDATE yurChatMessages SET content = x'00' WHERE sessionId = 'g01' AND role = 'assistant'").run();
    {
      const hits = fallbackHits;
      const r = await rawReq(cli32.port, "/api/yur/chat?sessionId=g01", auth);
      check("chat detail BLOB content fallback",
        [r.status, r.json?.fallback, fallbackHits], [200, true, hits + 1]);
    }
    db.prepare("UPDATE yurChatMessages SET content = 'y' WHERE sessionId = 'g01' AND role = 'assistant'").run();
    db.prepare("UPDATE yurChatMessages SET latencyMs = 9223372036854775807 WHERE sessionId = 's3'").run();
    {
      const hits = fallbackHits;
      const r = await rawReq(cli32.port, "/api/yur/chat?sessionId=s3", auth);
      check("chat detail integer raksasa fallback",
        [r.status, r.json?.fallback, fallbackHits], [200, true, hits + 1]);
    }
    db.prepare("UPDATE yurChatMessages SET latencyMs = 50 WHERE sessionId = 's3'").run();
    db.prepare("UPDATE yurChatSessions SET title = x'00' WHERE id = 's2'").run();
    {
      const hits = fallbackHits;
      const r = await rawReq(cli32.port, "/api/yur/chat", auth);
      check("chat daftar BLOB title fallback",
        [r.status, r.json?.fallback, fallbackHits], [200, true, hits + 1]);
    }
    {
      const hits = fallbackHits;
      const r = await rawReq(cli32.port, "/api/yur/chat?sessionId=s2", auth);
      check("chat detail BLOB title fallback",
        [r.status, r.json?.fallback, fallbackHits], [200, true, hits + 1]);
    }
    db.prepare("UPDATE yurChatSessions SET title = NULL WHERE id = 's2'").run();

    // ---- guard ----
    for (const p of ["/api/yur/routing/decisions", "/api/yur/chat"]) {
      const r = await rawReq(cli32.port, p);
      check(`batch32 anon 401 ${p}`,
        [r.status, r.json, r.headers.vary],
        [401, { error: "Unauthorized" }, "Origin"]);
    }
    for (const [route, base, enc] of [
      ["routing/decisions", "/api/yur/routing/decisions", "/api/yur/%72outing/decisions"],
      ["chat", "/api/yur/chat", "/api/yur/%63hat"],
    ]) {
      for (const [label, method, p] of [
        ["POST method", "POST", base],
        ["PUT method", "PUT", base],
        ["DELETE method", "DELETE", base],
        ["kapital", "GET", base.toUpperCase()],
        ["trailing slash", "GET", `${base}/`],
        ["subpath", "GET", `${base}/extra`],
        ["persen-encode", "GET", enc],
      ]) {
        const hits = fallbackHits;
        const r = await rawReq(cli32.port, p, auth, method);
        check(`${route} varian ${label} fallback Node`,
          [r.status, r.json?.fallback, r.json?.url, fallbackHits],
          [200, true, p, hits + 1]);
      }
      {
        const hits = fallbackHits;
        const r = await rawReq(cli32.port, base, auth, "HEAD");
        check(`${route} HEAD fallback Node`,
          [r.status, fallbackHits], [200, hits + 1]);
      }
      {
        const hits = fallbackHits;
        const buf = await new Promise((resolve, reject) => {
          const sock = net.connect(cli32.port, "127.0.0.1", () => {
            sock.write(`GET ${base} HTTP/1.1\r\n` +
              "Host: 127.0.0.1\r\n" +
              `Cookie: ${auth.cookie}\r\nx-yur-public: 1\r\n` +
              "x-yur-public: 1\r\nConnection: close\r\n\r\n");
          });
          let data = "";
          const timer = setTimeout(() => { sock.destroy(); resolve(data); }, 5000);
          sock.on("data", (c) => data += c);
          sock.on("end", () => { clearTimeout(timer); resolve(data); });
          sock.on("error", (e) => { clearTimeout(timer); reject(e); });
        });
        check(`${route} header x-yur-public ganda fallback`,
          [buf.includes('"fallback":true'), fallbackHits],
          [true, hits + 1]);
      }
    }

    // ---- tabel hilang -> fallback Node utuh ----
    db.exec("DROP TABLE yurRoutingLog");
    for (const [label, p] of [
      ["daftar", "/api/yur/routing/decisions"],
      ["detail", "/api/yur/routing/decisions?id=1"],
    ]) {
      const hits = fallbackHits;
      const r = await rawReq(cli32.port, p, auth);
      check(`routing decisions tabel hilang ${label} fallback Node`,
        [r.status, r.json?.fallback, r.json?.url, fallbackHits],
        [200, true, p, hits + 1]);
    }
    db.exec("DROP TABLE yurChatMessages");
    {
      const hits = fallbackHits;
      const r = await rawReq(cli32.port, "/api/yur/chat", auth);
      check("chat tabel yurChatMessages hilang fallback Node",
        [r.status, r.json?.fallback, r.json?.url, fallbackHits],
        [200, true, "/api/yur/chat", hits + 1]);
    }
    db.exec("DROP TABLE yurChatSessions");
    for (const [label, p] of [
      ["daftar", "/api/yur/chat"],
      ["detail", "/api/yur/chat?sessionId=s1"],
    ]) {
      const hits = fallbackHits;
      const r = await rawReq(cli32.port, p, auth);
      check(`chat tabel hilang ${label} fallback Node`,
        [r.status, r.json?.fallback, r.json?.url, fallbackHits],
        [200, true, p, hits + 1]);
    }
  } finally { cli32.child.kill(); }

  // Mode publik: kedua route 404 sebelum handler.
  const pub32 = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    YUR_PUBLIC_MODE: "1",
  });
  try {
    const pubHeaders32 = { "x-yur-public": "1", ...auth };
    for (const p of ["/api/yur/routing/decisions", "/api/yur/chat"]) {
      const r = await rawReq(pub32.port, p, pubHeaders32);
      check(`mode publik ${p} 32 404`,
        [r.status, r.json, r.headers.vary],
        [404, { error: "Not found" }, "Origin"]);
    }
  } finally { pub32.child.kill(); }
}

// ===== Batch API #33: yur/route-explain read-only =====
// GET /api/yur/route-explain?id=<decisionId> — penjelasan satu keputusan
// routing dari yurRoutingLog + health 24h model terpilih
// (actualModel || chosenModel). Referensi memakai node:sqlite lokal dan
// salinan aturan routeExplain.js hidup.
{
  const net = await import("node:net");
  const repoRoot33 = path.resolve(here, "../../..");
  const routeExplainSrc33 = fs.readFileSync(
    path.join(repoRoot33, "src/lib/yur/routeExplain.js"), "utf8");
  const routeSrc33 = fs.readFileSync(
    path.join(repoRoot33, "src/app/api/yur/route-explain/route.js"), "utf8");
  check("batch33 source assert route-explain",
    [routeSrc33.includes('if (!id || Number.isNaN(Number(id))) {'),
     routeSrc33.includes('return NextResponse.json({ error: "Parameter id (decisionId) wajib" }, { status: 400 });'),
     routeSrc33.includes('if (!explanation) {'),
     routeSrc33.includes('return NextResponse.json({ error: "Keputusan routing tidak ditemukan" }, { status: 404 });'),
     routeExplainSrc33.includes('const chosen = row.actualModel || row.chosenModel;'),
     routeExplainSrc33.includes('health = await getHealthStats({ provider, model: rest.join("/"), range: "24h" });'),
     routeExplainSrc33.includes("const complete = !!row.strategy"),
     routeExplainSrc33.includes("export const ROUTE_EXPLAIN_VERSION = 1;")],
    Array(8).fill(true));

  db.exec(`
CREATE TABLE yurRoutingLog (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  createdAt TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'live',
  sessionId TEXT,
  apiKeyHash TEXT,
  promptChars INTEGER,
  score INTEGER,
  tier TEXT,
  strategy TEXT,
  reasons TEXT,
  steps TEXT,
  chosenModel TEXT,
  actualModel TEXT,
  candidates TEXT,
  escalations TEXT,
  outcome TEXT,
  latencyMs INTEGER,
  costMicroUsd INTEGER,
  shadowDiffers INTEGER DEFAULT 0,
  judge TEXT
);
CREATE TABLE yurHealthRollup (
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  connectionId TEXT NOT NULL DEFAULT '',
  bucketHour INTEGER NOT NULL,
  source TEXT DEFAULT 'traffic',
  requests INTEGER NOT NULL DEFAULT 0,
  successes INTEGER NOT NULL DEFAULT 0,
  failures INTEGER NOT NULL DEFAULT 0,
  latencySumMs INTEGER NOT NULL DEFAULT 0,
  latencyCount INTEGER NOT NULL DEFAULT 0,
  latLt500 INTEGER NOT NULL DEFAULT 0,
  latLt1000 INTEGER NOT NULL DEFAULT 0,
  latLt2000 INTEGER NOT NULL DEFAULT 0,
  latLt5000 INTEGER NOT NULL DEFAULT 0,
  latLt15000 INTEGER NOT NULL DEFAULT 0,
  latGte15000 INTEGER NOT NULL DEFAULT 0,
  lastError TEXT,
  lastStatus TEXT,
  updatedAt TEXT NOT NULL DEFAULT '2026-01-01T00:00:00.000Z',
  PRIMARY KEY (provider, model, connectionId, bucketHour, source)
);`);
  const hour33 = Math.floor(Date.now() / 3600000);
  const insHealth33 = db.prepare(`INSERT INTO yurHealthRollup
    (provider, model, connectionId, bucketHour, source, requests, successes,
     failures, latencySumMs, latencyCount, latLt500, latLt1000, latLt2000,
     latLt5000, latLt15000, latGte15000, lastError, lastStatus)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const hrow33 = (provider, model, bucketHour, source, requests, successes,
    latencySumMs, latencyCount, latLt500, latLt1000, latLt2000, lastStatus) =>
    insHealth33.run(provider, model, "", bucketHour, source, requests, successes,
      requests - successes, latencySumMs, latencyCount, latLt500, latLt1000,
      latLt2000, 0, 0, 0, null, lastStatus);
  hrow33("provA", "m1", hour33 - 1, "traffic", 10, 10, 1000, 10, 10, 0, 0, "ok");
  hrow33("provA", "m1", hour33 - 2, "traffic", 5, 4, 500, 5, 0, 5, 0, "ok");
  hrow33("provB", "m2/sub", hour33 - 1, "traffic", 4, 4, 200, 4, 0, 0, 4, "ok");
  hrow33("provB", "m2/sub", hour33, "chaos", 99, 0, 999, 99, 99, 0, 0, "error");
  hrow33("provB", "m2/sub", hour33 - 50, "traffic", 100, 100, 1000, 100, 100, 0, 0, "ok");
  hrow33("provD", "m7", hour33 - 1, "traffic", 3, 0, 300, 3, 3, 0, 0, "error");
  hrow33("provE", "m8", hour33 - 1, "chaos", 7, 7, 700, 7, 7, 0, 0, "ok");

  const insDec33 = db.prepare(`INSERT INTO yurRoutingLog
    (id, createdAt, mode, sessionId, apiKeyHash, promptChars, score, tier, strategy,
     reasons, steps, chosenModel, actualModel, candidates, escalations, outcome,
     latencyMs, costMicroUsd, shadowDiffers, judge)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  insDec33.run(1, "2026-12-20T00:01:00.000Z", "live", "s1", "h1", 120, 80,
    "ringan", "direct", '["skor"]', '[{"step":1}]', "provA/m1", "provA/m1",
    '[{"model":"provA/m1","tier":"ringan","reason":"dipilih"},{"model":"provA/m2","tier":"sedang","reason":"mahal"},{"model":"provA/m3","tier":"berat","whyNot":"lambat"}]',
    null, "ok", 50, 10, 0, '{"model":"j","tier":"abu","cached":0}');
  insDec33.run(2, "2026-12-20T00:02:00.000Z", "shadow", null, null, null, null,
    null, null, '[1, null, true, ["a", "b"], {"x":1}]', 'null',
    "provX/mX", "provB/m2/sub",
    '[{"model":"provX/mX","reason":"x"},{"model":"provB/m2/sub","reason":"y"}]',
    null, null, null, null, 0, '"teks"');
  insDec33.run(3, "2026-12-20T00:03:00.000Z", "live", null, null, null, null,
    "berat", null, '"bukan-array"', '[]', "tidak-ada-slash", null,
    '{"bukan":"array"}', '[{"from":"a","to":"b"}, null]', "fail", 80, 20, 0, 'false');
  insDec33.run(4, "2026-12-20T00:04:00.000Z", "combo", null, null, null, null,
    null, "manual", '["ok"]', '[]', "provA/m1", null,
    '[]', '[]', "ok", 30, 5, 0, '{"model":"j2","cached":true}');
  insDec33.run(5, "2026-12-20T00:05:00.000Z", "combo", null, null, null, null,
    null, null, '[]', '[]', "/m", null,
    '[]', '[]', "ok", 10, 1, 0, null);
  insDec33.run(6, "2026-12-20T00:06:00.000Z", "shadow", null, null, null, null,
    null, null, '[]', '[]', "provC/", null,
    '[]', '[]', "ok", 10, 1, 0, null);
  insDec33.run(7, "2026-12-20T00:07:00.000Z", "live", null, null, null, null,
    null, null, '[]', '[]', "provD/m7", null,
    '[{"model":""},{"model":null},{"model":"provD/m7"},{"model":"provD/m8","reason":""},{"model":"provD/m9","reason":null,"whyNot":"x"}]',
    '[]', "ok", 10, 1, 0, null);
  insDec33.run(8, "2026-12-20T00:08:00.000Z", "live", null, null, null, null,
    null, "skor-strategi", '["x"]', '[]', "provE/m8", null,
    '[]', '[]', "ok", 10, 1, 0, null);

  const parseJson33 = (str, fb) => {
    if (str == null) return fb;
    if (typeof str !== "string") return str;
    try { return JSON.parse(str); } catch { return fb; }
  };
  const dbRow33 = (idNum) => {
    const r = db.prepare("SELECT * FROM yurRoutingLog WHERE id = ?").get(idNum);
    if (!r) return null;
    return {
      ...r,
      reasons: parseJson33(r.reasons, []),
      steps: parseJson33(r.steps, []),
      candidates: parseJson33(r.candidates, []),
      escalations: parseJson33(r.escalations, []),
      judge: parseJson33(r.judge, null),
    };
  };
  const healthStats33 = (provider, model) => {
    if (!provider || !model) return null;
    const since = Math.floor((Date.now() - 86400000) / 3600000);
    const rows = db.prepare(
      "SELECT * FROM yurHealthRollup WHERE provider = ? AND model = ? AND bucketHour >= ? ORDER BY bucketHour ASC"
    ).all(provider, model, since);
    const stats = {
      requests: 0, successes: 0, failures: 0, successRate: null,
      avgLatencyMs: null, p95LatencyMs: null, latencyCount: 0,
      lastError: null, lastStatus: null, firstBucketHour: null,
      lastBucketHour: null,
    };
    const buckets = {
      latLt500: 0, latLt1000: 0, latLt2000: 0,
      latLt5000: 0, latLt15000: 0, latGte15000: 0,
    };
    let latencySum = 0;
    for (const r of rows) {
      if (r?.source === "chaos") continue;
      stats.requests += Number(r.requests || 0);
      stats.successes += Number(r.successes || 0);
      stats.failures += Number(r.failures || 0);
      latencySum += Number(r.latencySumMs || 0);
      stats.latencyCount += Number(r.latencyCount || 0);
      for (const col of Object.keys(buckets)) buckets[col] += Number(r[col] || 0);
      if (r.lastError && !stats.lastError) stats.lastError = r.lastError;
      if (r.lastStatus) stats.lastStatus = r.lastStatus;
      if (r.bucketHour !== null && r.bucketHour !== undefined) {
        if (stats.firstBucketHour === null || r.bucketHour < stats.firstBucketHour) stats.firstBucketHour = r.bucketHour;
        if (stats.lastBucketHour === null || r.bucketHour > stats.lastBucketHour) stats.lastBucketHour = r.bucketHour;
      }
    }
    if (stats.requests > 0) stats.successRate = stats.successes / stats.requests;
    if (stats.latencyCount > 0) stats.avgLatencyMs = Math.round(latencySum / stats.latencyCount);
    if (!(stats.latencyCount <= 0)) {
      const target = Math.ceil(0.95 * stats.latencyCount);
      const maxes = [500, 1000, 2000, 5000, 15000, 15000];
      const cols = Object.keys(buckets);
      let cum = 0;
      for (let i = 0; i < cols.length; i++) {
        cum += buckets[cols[i]];
        if (cum >= target) { stats.p95LatencyMs = maxes[i]; break; }
      }
    }
    let status;
    if (stats.requests === 0) status = "idle";
    else if (stats.lastStatus === "error" ||
      (typeof stats.lastStatus === "number" && (stats.lastStatus < 200 || stats.lastStatus >= 400))) status = "error";
    else {
      const sr = Math.round((stats.successes / stats.requests) * 100);
      status = sr < 95 ? "degraded" : "healthy";
    }
    return {
      status,
      successRate: stats.successRate,
      p95LatencyMs: stats.p95LatencyMs,
      requests: stats.requests,
    };
  };
  const refExplain33 = (idRaw) => {
    if (!idRaw || Number.isNaN(Number(idRaw))) {
      return { status: 400, body: { error: "Parameter id (decisionId) wajib" } };
    }
    const row = dbRow33(Number(idRaw));
    if (!row) return { status: 404, body: { error: "Keputusan routing tidak ditemukan" } };
    let health = null;
    const chosenH = row.actualModel || row.chosenModel;
    if (chosenH && chosenH.includes("/")) {
      const [provider, ...rest] = chosenH.split("/");
      health = healthStats33(provider, rest.join("/"));
    }
    const reasons = (Array.isArray(row.reasons) ? row.reasons : [])
      .map((text) => ({ text: String(text) }));
    const escalations = Array.isArray(row.escalations) ? row.escalations : [];
    const storedSteps = Array.isArray(row.steps) ? row.steps : [];
    const steps = [
      ...storedSteps,
      ...escalations.map((e) => ({
        type: "escalation",
        from: e?.from ?? null,
        to: e?.to ?? null,
        reason: e?.reason ?? null,
        at: e?.at ?? null,
      })),
      {
        type: "chosen",
        model: row.actualModel || row.chosenModel || null,
        outcome: row.outcome ?? null,
        latencyMs: row.latencyMs ?? null,
      },
    ];
    const chosen = row.chosenModel || null;
    const alternatives = (Array.isArray(row.candidates) ? row.candidates : [])
      .filter((c) => c?.model && c.model !== chosen)
      .map((c) => ({ model: c.model, tier: c.tier ?? null, whyNot: c.reason ?? c.whyNot ?? null }));
    const strategy = row.strategy || (row.mode === "shadow" ? "shadow" : row.mode === "combo" ? "combo" : (row.tier ? "smart-ladder" : "unknown"));
    const complete = !!row.strategy && reasons.length > 0 && alternatives.every((a) => a.whyNot);
    const judge = row.judge
      ? { model: row.judge.model ?? null, tier: row.judge.tier ?? null, cached: !!row.judge.cached }
      : null;
    const note = complete
      ? (row.mode === "shadow"
        ? "Bayangan (yang AKAN dipilih smart routing bila request itu lewat auto/smart) — direkam langsung saat memilih. Health = kondisi 24 jam terakhir, bukan snapshot saat keputusan."
        : "Direkam langsung strategi saat memilih (Fase C). Health = kondisi 24 jam terakhir, bukan snapshot saat keputusan.")
      : "Rekonstruksi post-hoc dari yurRoutingLog (baris lama tanpa strategy eksplisit dan/atau tanpa whyNot alternatif). Health = kondisi 24 jam terakhir, bukan snapshot saat keputusan.";
    return {
      status: 200,
      body: {
        version: 1, complete, decisionId: row.id ?? null,
        createdAt: row.createdAt ?? null, mode: row.mode ?? "live",
        strategy, tier: row.tier ?? null, score: row.score ?? null,
        promptChars: row.promptChars ?? null, chosenModel: row.chosenModel || null,
        actualModel: row.actualModel ?? null, reasons, steps, alternatives,
        outcome: row.outcome ?? null, latencyMs: row.latencyMs ?? null,
        costMicroUsd: row.costMicroUsd ?? null, judge, health, note,
      },
    };
  };

  const cli33 = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
  });
  try {
    // ---- 400: id kosong / NaN ----
    for (const [label, p] of [
      ["tanpa id", "/api/yur/route-explain"],
      ["id kosong", "/api/yur/route-explain?id="],
      ["id abc", "/api/yur/route-explain?id=abc"],
      ["id NaN", "/api/yur/route-explain?id=NaN"],
      ["id NUL", "/api/yur/route-explain?id=1%00"],
    ]) {
      const r = await rawReq(cli33.port, p, auth);
      check(`route-explain ${label} 400`,
        [r.status, r.headers.vary, r.json],
        [400, "Origin", { error: "Parameter id (decisionId) wajib" }]);
    }

    // ---- 200: paritas penuh incl urutan kunci ----
    for (const [label, idRaw, refId] of [
      ["id 1", "1", "1"],
      ["id 2", "2", "2"],
      ["id 3", "3", "3"],
      ["id 4", "4", "4"],
      ["id 5", "5", "5"],
      ["id 6", "6", "6"],
      ["id 7", "7", "7"],
      ["id 8", "8", "8"],
      ["id 0x2", "0x2", "2"],
      ["id 1.0", "1.0", "1"],
      ["id 1e0", "1e0", "1"],
      ["id 01", "01", "1"],
      ["id spasi", "%201%20", "1"],
      ["id duplikat", "1&id=2", "1"],
    ]) {
      const p = `/api/yur/route-explain?id=${idRaw}`;
      const ref = refExplain33(refId);
      const r = await rawReq(cli33.port, p, auth);
      check(`route-explain ${label} persis referensi`,
        [r.status, r.headers.vary, r.json],
        [ref.status, "Origin", ref.body]);
    }
    {
      const r = await rawReq(cli33.port, "/api/yur/route-explain?id=1", auth);
      check("route-explain urutan kunci respons",
        Object.keys(r.json || {}),
        ["version", "complete", "decisionId", "createdAt", "mode", "strategy",
         "tier", "score", "promptChars", "chosenModel", "actualModel",
         "reasons", "steps", "alternatives", "outcome", "latencyMs",
         "costMicroUsd", "judge", "health", "note"]);
      const r2 = await rawReq(cli33.port, "/api/yur/route-explain?id=2", auth);
      check("route-explain model dengan slash ganda + reasons koersi",
        [r2.json?.health, r2.json?.steps, r2.json?.reasons, r2.json?.judge],
        [refExplain33("2").body.health, refExplain33("2").body.steps,
         [{ text: "1" }, { text: "null" }, { text: "true" },
          { text: "a,b" }, { text: "[object Object]" }],
         { model: null, tier: null, cached: false }]);
    }

    // ---- 404: baris tidak ada ----
    for (const [label, p] of [
      ["id 0", "/api/yur/route-explain?id=0"],
      ["id 999", "/api/yur/route-explain?id=999"],
      ["id 1.5", "/api/yur/route-explain?id=1.5"],
      ["id 1e3", "/api/yur/route-explain?id=1e3"],
      ["id -1", "/api/yur/route-explain?id=-1"],
      ["id spasi kosong", "/api/yur/route-explain?id=%20%20"],
    ]) {
      const r = await rawReq(cli33.port, p, auth);
      check(`route-explain ${label} 404`,
        [r.status, r.headers.vary, r.json],
        [404, "Origin", { error: "Keputusan routing tidak ditemukan" }]);
    }

    // ---- fallback Node: id non-finite/raksasa ----
    for (const [label, p] of [
      ["id Infinity", "/api/yur/route-explain?id=Infinity"],
      ["id 1e999", "/api/yur/route-explain?id=1e999"],
      ["id 9007199254740992", "/api/yur/route-explain?id=9007199254740992"],
    ]) {
      const hits = fallbackHits;
      const r = await rawReq(cli33.port, p, auth);
      check(`route-explain ${label} fallback Node`,
        [r.status, r.json?.fallback, r.json?.url, fallbackHits],
        [200, true, p, hits + 1]);
    }

    // ---- fallback Node: nilai JSON tak tercerminkan / BLOB ----
    db.prepare(`INSERT INTO yurRoutingLog (id, createdAt, mode, reasons)
      VALUES (9, '2026-12-20T00:09:00.000Z', 'live', '{"x":1.0}')`).run();
    {
      const hits = fallbackHits;
      const r = await rawReq(cli33.port, "/api/yur/route-explain?id=9", auth);
      check("route-explain JSON angka format serde beda fallback",
        [r.status, r.json?.fallback, fallbackHits], [200, true, hits + 1]);
    }
    db.prepare("UPDATE yurRoutingLog SET reasons = x'00' WHERE id = 9").run();
    {
      const hits = fallbackHits;
      const r = await rawReq(cli33.port, "/api/yur/route-explain?id=9", auth);
      check("route-explain BLOB reasons fallback",
        [r.status, r.json?.fallback, fallbackHits], [200, true, hits + 1]);
    }
    db.prepare("DELETE FROM yurRoutingLog WHERE id = 9").run();

    // ---- CLI token + guard ----
    {
      const r = await rawReq(cli33.port, "/api/yur/route-explain?id=1",
        { "x-9r-cli-token": CLI_TOKEN });
      check("route-explain CLI token",
        [r.status, r.json], [200, refExplain33("1").body]);
    }
    {
      const r = await rawReq(cli33.port, "/api/yur/route-explain?id=1");
      check("batch33 anon 401",
        [r.status, r.json, r.headers.vary],
        [401, { error: "Unauthorized" }, "Origin"]);
    }
    for (const [label, method, p] of [
      ["POST method", "POST", "/api/yur/route-explain?id=1"],
      ["PUT method", "PUT", "/api/yur/route-explain?id=1"],
      ["DELETE method", "DELETE", "/api/yur/route-explain?id=1"],
      ["kapital", "GET", "/API/YUR/ROUTE-EXPLAIN?id=1"],
      ["trailing slash", "GET", "/api/yur/route-explain/?id=1"],
      ["subpath", "GET", "/api/yur/route-explain/extra?id=1"],
      ["persen-encode", "GET", "/api/yur/route%2Dexplain?id=1"],
    ]) {
      const hits = fallbackHits;
      const r = await rawReq(cli33.port, p, auth, method);
      check(`route-explain varian ${label} fallback Node`,
        [r.status, r.json?.fallback, r.json?.url, fallbackHits],
        [200, true, p, hits + 1]);
    }
    {
      const hits = fallbackHits;
      const r = await rawReq(cli33.port, "/api/yur/route-explain?id=1", auth, "HEAD");
      check("route-explain HEAD fallback Node",
        [r.status, fallbackHits], [200, hits + 1]);
    }
    {
      const hits = fallbackHits;
      const buf = await new Promise((resolve, reject) => {
        const sock = net.connect(cli33.port, "127.0.0.1", () => {
          sock.write("GET /api/yur/route-explain?id=1 HTTP/1.1\r\n" +
            "Host: 127.0.0.1\r\n" +
            `Cookie: ${auth.cookie}\r\nx-yur-public: 1\r\n` +
            "x-yur-public: 1\r\nConnection: close\r\n\r\n");
        });
        let data = "";
        const timer = setTimeout(() => { sock.destroy(); resolve(data); }, 5000);
        sock.on("data", (c) => data += c);
        sock.on("end", () => { clearTimeout(timer); resolve(data); });
        sock.on("error", (e) => { clearTimeout(timer); reject(e); });
      });
      check("route-explain header x-yur-public ganda fallback",
        [buf.includes('"fallback":true'), fallbackHits],
        [true, hits + 1]);
    }

    // ---- tabel hilang -> fallback Node utuh ----
    db.exec("DROP TABLE yurHealthRollup");
    {
      const hits = fallbackHits;
      const r = await rawReq(cli33.port, "/api/yur/route-explain?id=1", auth);
      check("route-explain tabel yurHealthRollup hilang fallback Node",
        [r.status, r.json?.fallback, r.json?.url, fallbackHits],
        [200, true, "/api/yur/route-explain?id=1", hits + 1]);
    }
    {
      const r = await rawReq(cli33.port, "/api/yur/route-explain?id=3", auth);
      check("route-explain tanpa health tetap jalan saat yurHealthRollup hilang",
        [r.status, r.json], [200, refExplain33("3").body]);
    }
    db.exec("DROP TABLE yurRoutingLog");
    {
      const hits = fallbackHits;
      const r = await rawReq(cli33.port, "/api/yur/route-explain?id=1", auth);
      check("route-explain tabel yurRoutingLog hilang fallback Node",
        [r.status, r.json?.fallback, r.json?.url, fallbackHits],
        [200, true, "/api/yur/route-explain?id=1", hits + 1]);
    }
  } finally { cli33.child.kill(); }

  // Mode publik: 404 sebelum handler.
  const pub33 = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    YUR_PUBLIC_MODE: "1",
  });
  try {
    const pubHeaders33 = { "x-yur-public": "1", ...auth };
    const r = await rawReq(pub33.port, "/api/yur/route-explain?id=1", pubHeaders33);
    check("mode publik /api/yur/route-explain 33 404",
      [r.status, r.json, r.headers.vary],
      [404, { error: "Not found" }, "Origin"]);
  } finally { pub33.child.kill(); }
}

// ===== Batch API #34: yur/routing/autotune read-only =====
// GET /api/yur/routing/autotune — analisis yurRoutingLog live 30 hari +
// usulan ambang lightMax/heavyMin + riwayat kv autotune:history. POST
// {apply:true} tetap Node. Referensi memakai modul JS hidup
// (configFallbackNative, jsonCol) dan salinan analyzeDecisions persis.
{
  const net = await import("node:net");
  const repoRoot34 = path.resolve(here, "../../..");
  const autoTuneRouteSrc34 = fs.readFileSync(
    path.join(repoRoot34, "src/app/api/yur/routing/autotune/route.js"), "utf8");
  const autoTuneSrc34 = fs.readFileSync(
    path.join(repoRoot34, "src/lib/yur/autoTune.js"), "utf8");
  const yurRepoSrc34 = fs.readFileSync(
    path.join(repoRoot34, "src/lib/db/repos/yurRepo.js"), "utf8");
  const kvStoreSrc34 = fs.readFileSync(
    path.join(repoRoot34, "src/lib/db/helpers/kvStore.js"), "utf8");
  check("batch34 source assert routing/autotune",
    [autoTuneRouteSrc34.includes("const [analysis, history] = await Promise.all([getAutoTuneAnalysis(), getAutoTuneHistory()]);"),
     autoTuneRouteSrc34.includes("return NextResponse.json({ ...analysis, history });"),
     autoTuneRouteSrc34.includes('"Gagal menganalisis log routing"'),
     autoTuneSrc34.includes("const minSamples = Number(config.autoTuneMinSamples ?? 50);"),
     autoTuneSrc34.includes("const rows = await listRoutingDecisions({ mode: \"live\", limit: 5000, since }).catch(() => []);"),
     autoTuneSrc34.includes("return { ...analysis, days, mode: cfg.autoTuneMode || \"suggest\", current: { lightMax: cfg.lightMax, heavyMin: cfg.heavyMin } };"),
     autoTuneSrc34.includes("return (await yurKv.get(AUTOTUNE_HISTORY_KEY, [])) || [];"),
     autoTuneSrc34.includes("Sampel belum cukup (${samples}/${minSamples} keputusan live) — auto-tune tidak mengusulkan apa pun."),
     autoTuneSrc34.includes("proposals.sort((a, b) => b.severity - a.severity);"),
     yurRepoSrc34.includes("if (mode) { where.push(\"mode = ?\"); params.push(mode); }"),
     yurRepoSrc34.includes("if (since) { where.push(\"createdAt >= ?\"); params.push(since); }"),
     kvStoreSrc34.includes("return row ? parseJson(row.value, fallback) : fallback;")],
    Array(12).fill(true));

  const { mergeRoutingConfig: mergeRoutingConfig34 } = await import(pathToFileURL(
    path.join(repoRoot34, "src/lib/yur/configFallbackNative.js")).href);
  const { parseJson: parseJson34 } = await import(pathToFileURL(
    path.join(repoRoot34, "src/lib/db/helpers/jsonCol.js")).href);

  db.exec(`
CREATE TABLE yurRoutingLog (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  createdAt TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'live',
  sessionId TEXT,
  apiKeyHash TEXT,
  promptChars INTEGER,
  score INTEGER,
  tier TEXT,
  strategy TEXT,
  reasons TEXT,
  steps TEXT,
  chosenModel TEXT,
  actualModel TEXT,
  candidates TEXT,
  escalations TEXT,
  outcome TEXT,
  latencyMs INTEGER,
  costMicroUsd INTEGER,
  shadowDiffers INTEGER DEFAULT 0,
  judge TEXT
);`);
  const ins34 = db.prepare(`INSERT INTO yurRoutingLog
    (id, createdAt, mode, tier, reasons, escalations, outcome, latencyMs)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  const now34 = Date.now();
  const recent34 = (i) => new Date(now34 - 86400000 - i * 1000).toISOString();
  let id34 = 0;
  const add34 = (createdAt, mode, tier, reasons, escalations, outcome) =>
    ins34.run(++id34, createdAt, mode, tier, reasons, escalations, outcome, 10);
  // light 40: 20 eskalasi (0.5), 2 gagal (0.05); sebagian escalations
  // non-array/JSON rusak harus dianggap tidak eskalasi.
  for (let i = 0; i < 40; i++) {
    const esc = i < 20 ? '[{"from":"light","to":"medium"}]'
      : i === 20 ? "{rusak"
      : i === 21 ? '{"a":1}'
      : i === 22 ? '"x"'
      : "[]";
    const outcome = i === 38 ? "all_failed" : i === 39 ? "no_candidate" : "ok";
    add34(recent34(i), "live", "light", "[]", esc, outcome);
  }
  // medium 30: 3 eskalasi (0.1), 1 gagal (0.033).
  for (let i = 0; i < 30; i++) {
    add34(recent34(40 + i), "live", "medium", "[]",
      i < 3 ? '[{"from":"medium","to":"heavy"}]' : "[]",
      i === 0 ? "all_failed" : "ok");
  }
  // heavy 20: 2 eskalasi (0.1), 0 gagal.
  for (let i = 0; i < 20; i++) {
    add34(recent34(70 + i), "live", "heavy", "[]",
      i < 2 ? '[{"from":"heavy","to":"heavy"}]' : "[]", "ok");
  }
  // tier asing / NULL tetap dihitung samples, tidak di perTier.
  for (let i = 0; i < 5; i++) {
    add34(recent34(90 + i), "live", i % 2 ? "ringan" : null, "[]",
      '[{"x":1}]', "ok");
  }
  // shadow terbaru + live lama di luar 30 hari tidak ikut.
  add34(recent34(95), "shadow", "light", "[]", '[{"from":"light"}]', "all_failed");
  add34(new Date(now34 - 60 * 86400000).toISOString(), "live", "light",
    "[]", '[{"from":"light"}]', "all_failed");

  const history34 = [
    { field: "lightMax", from: 40, to: 35,
      reason: "80% request ringan naik tingkat (ambang 30%) — skor aturan meremehkan tugas.",
      at: "2026-12-24T10:00:00.000Z", samples: 95 },
  ];
  const setKv34 = (key, raw) => {
    db.prepare("DELETE FROM kv WHERE scope = 'yur' AND key = ?").run(key);
    if (raw !== null) {
      db.prepare("INSERT INTO kv VALUES ('yur', ?, ?)").run(key, raw);
    }
  };
  setKv34("routing:config", null);
  setKv34("autotune:history", JSON.stringify(history34));

  const analyze34 = (rows, config = {}) => {
    const minSamples = Number(config.autoTuneMinSamples ?? 50);
    const perTierMin = 20;
    const step = Number(config.autoTuneMaxStep ?? 5);
    const lightMax = Number(config.lightMax ?? 40);
    const heavyMin = Number(config.heavyMin ?? 70);
    const stats = {
      light: { n: 0, escalated: 0, failed: 0 },
      medium: { n: 0, escalated: 0, failed: 0 },
      heavy: { n: 0, escalated: 0, failed: 0 },
    };
    for (const r of rows || []) {
      const tier = r.tier;
      if (!stats[tier]) continue;
      stats[tier].n++;
      const esc = Array.isArray(r.escalations) ? r.escalations : [];
      if (esc.length > 0) stats[tier].escalated++;
      if (r.outcome === "all_failed" || r.outcome === "no_candidate") stats[tier].failed++;
    }
    const perTier = {};
    for (const [tier, s] of Object.entries(stats)) {
      perTier[tier] = {
        ...s,
        escalationRate: s.n ? Math.round((s.escalated / s.n) * 1000) / 1000 : null,
        failureRate: s.n ? Math.round((s.failed / s.n) * 1000) / 1000 : null,
      };
    }
    const samples = rows?.length ?? 0;
    const proposals = [];
    if (samples < minSamples) {
      return { samples, perTier, proposals, note: `Sampel belum cukup (${samples}/${minSamples} keputusan live) — auto-tune tidak mengusulkan apa pun.` };
    }
    if (perTier.light.n >= perTierMin && perTier.light.escalationRate > 0.3) {
      proposals.push({
        field: "lightMax", from: lightMax, to: Math.max(20, lightMax - step),
        reason: `${Math.round(perTier.light.escalationRate * 100)}% request ringan naik tingkat (ambang ${0.3 * 100}%) — skor aturan meremehkan tugas.`,
        severity: perTier.light.escalationRate - 0.3,
      });
    } else if (perTier.light.n >= perTierMin && perTier.light.escalationRate !== null && perTier.light.escalationRate < 0.05 && perTier.light.failureRate < 0.1) {
      proposals.push({
        field: "lightMax", from: lightMax, to: Math.min(heavyMin - 15, lightMax + step),
        reason: `Hanya ${Math.round(perTier.light.escalationRate * 100)}% request ringan naik tingkat dan gagal <10% — ambang ringan bisa dinaikkan (lebih hemat).`,
        severity: 0.05 - perTier.light.escalationRate,
      });
    }
    if (perTier.medium.n >= perTierMin && perTier.medium.escalationRate > 0.3) {
      proposals.push({
        field: "heavyMin", from: heavyMin, to: Math.max(lightMax + 15, heavyMin - step),
        reason: `${Math.round(perTier.medium.escalationRate * 100)}% request menengah naik ke berat — skor aturan meremehkan tugas menengah.`,
        severity: perTier.medium.escalationRate - 0.3,
      });
    } else if (perTier.medium.n >= perTierMin && perTier.medium.escalationRate !== null && perTier.medium.escalationRate < 0.05 && perTier.medium.failureRate < 0.1) {
      proposals.push({
        field: "heavyMin", from: heavyMin, to: Math.min(90, heavyMin + step),
        reason: `Hanya ${Math.round(perTier.medium.escalationRate * 100)}% request menengah naik ke berat dan gagal <10% — ambang berat bisa dinaikkan (lebih hemat).`,
        severity: 0.05 - perTier.medium.escalationRate,
      });
    }
    proposals.sort((a, b) => b.severity - a.severity);
    return { samples, perTier, proposals, note: proposals.length ? "Ada usulan penyesuaian (maks 1 diterapkan per run)." : "Tidak ada usulan — rasio eskalasi dalam batas wajar." };
  };
  const storedRouting34 = () => {
    try {
      const row = db.prepare(
        "SELECT value FROM kv WHERE scope = 'yur' AND key = 'routing:config'").get();
      return row ? parseJson34(row.value, null) : null;
    } catch {
      return null;
    }
  };
  const storedHistory34 = () => {
    try {
      const row = db.prepare(
        "SELECT value FROM kv WHERE scope = 'yur' AND key = 'autotune:history'").get();
      return (row ? parseJson34(row.value, []) : []) || [];
    } catch {
      return [];
    }
  };
  const refAutoTune34 = () => {
    const cfg = mergeRoutingConfig34(storedRouting34());
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    let rows;
    try {
      rows = db.prepare(
        "SELECT * FROM yurRoutingLog WHERE mode = ? AND createdAt >= ? ORDER BY id DESC LIMIT ?"
      ).all("live", since, 5000).map((r) => ({
        ...r,
        reasons: parseJson34(r.reasons, []),
        steps: parseJson34(r.steps, []),
        candidates: parseJson34(r.candidates, []),
        escalations: parseJson34(r.escalations, []),
        judge: parseJson34(r.judge, null),
      }));
    } catch {
      rows = [];
    }
    const analysis = analyze34(rows, cfg);
    return { ...analysis, days: 30, mode: cfg.autoTuneMode || "suggest",
      current: { lightMax: cfg.lightMax, heavyMin: cfg.heavyMin },
      history: storedHistory34() };
  };

  const cli34 = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
  });
  try {
    // ---- default config + history ada: paritas penuh incl urutan kunci ----
    const def34 = await rawReq(cli34.port, "/api/yur/routing/autotune", auth);
    check("autotune default persis referensi",
      [def34.status, def34.headers.vary,
       Object.keys(def34.json || {}), def34.json],
      [200, "Origin",
       ["samples", "perTier", "proposals", "note", "days", "mode", "current", "history"],
       refAutoTune34()]);
    check("autotune default angka, usulan, riwayat",
      [def34.json.samples, def34.json.perTier.light, def34.json.perTier.medium,
       def34.json.perTier.heavy, def34.json.proposals, def34.json.note,
       def34.json.days, def34.json.mode, def34.json.current, def34.json.history],
      [95,
       { n: 40, escalated: 20, failed: 2, escalationRate: 0.5, failureRate: 0.05 },
       { n: 30, escalated: 3, failed: 1, escalationRate: 0.1, failureRate: 0.033 },
       { n: 20, escalated: 2, failed: 0, escalationRate: 0.1, failureRate: 0 },
       [{ field: "lightMax", from: 40, to: 35,
          reason: "50% request ringan naik tingkat (ambang 30%) — skor aturan meremehkan tugas.",
          severity: 0.2 }],
       "Ada usulan penyesuaian (maks 1 diterapkan per run).",
       30, "suggest", { lightMax: 40, heavyMin: 70 }, history34]);

    // ---- config angka string, mode kosong, current mentah ----
    setKv34("routing:config", JSON.stringify({
      lightMax: "35", heavyMin: 80, autoTuneMode: "",
      autoTuneMinSamples: 10, autoTuneMaxStep: "2",
    }));
    {
      const r = await rawReq(cli34.port, "/api/yur/routing/autotune", auth);
      check("autotune config string + mode kosong persis referensi",
        [r.status, r.json], [200, refAutoTune34()]);
      check("autotune current mentah string, mode suggest, usulan 35 -> 33",
        [r.json.current, r.json.mode, r.json.proposals[0].from,
         r.json.proposals[0].to, r.json.proposals[0].severity],
        [{ lightMax: "35", heavyMin: 80 }, "suggest", 35, 33, 0.2]);
    }

    // ---- sampel kurang (minSamples 1000) + lightMax null mentah ----
    setKv34("routing:config", JSON.stringify({
      autoTuneMinSamples: 1000, lightMax: null,
    }));
    {
      const r = await rawReq(cli34.port, "/api/yur/routing/autotune", auth);
      check("autotune sampel kurang persis referensi",
        [r.status, r.json], [200, refAutoTune34()]);
      check("autotune sampel kurang note + current null + mode default",
        [r.json.proposals, r.json.note, r.json.current, r.json.mode],
        [[], "Sampel belum cukup (95/1000 keputusan live) — auto-tune tidak mengusulkan apa pun.",
         { lightMax: null, heavyMin: 70 }, "suggest"]);
    }

    // ---- rasio rendah: naikkan lightMax & heavyMin, urutan stabil ----
    db.prepare("UPDATE yurRoutingLog SET escalations = '[]' WHERE tier IN ('light','medium')").run();
    setKv34("routing:config", JSON.stringify({ autoTuneMinSamples: 0 }));
    {
      const r = await rawReq(cli34.port, "/api/yur/routing/autotune", auth);
      check("autotune rasio rendah persis referensi",
        [r.status, r.json], [200, refAutoTune34()]);
      check("autotune dua usulan naik urutan lightMax lalu heavyMin",
        [r.json.proposals.map((p) => [p.field, p.from, p.to, p.severity]),
         r.json.proposals.map((p) => p.reason)],
        [[["lightMax", 40, 45, 0.05], ["heavyMin", 70, 75, 0.05]],
         ["Hanya 0% request ringan naik tingkat dan gagal <10% — ambang ringan bisa dinaikkan (lebih hemat).",
          "Hanya 0% request menengah naik ke berat dan gagal <10% — ambang berat bisa dinaikkan (lebih hemat)."]]);
    }
    setKv34("routing:config", null);

    // ---- riwayat: hilang / rusak / falsy / truthy non-array ----
    for (const [label, raw, want] of [
      ["hilang", null, []],
      ["JSON rusak", "{rusak", []],
      ["null", "null", []],
      ["nol", "0", []],
      ["string kosong", '""', []],
      ["array kosong", "[]", []],
      ["angka truthy", "5", 5],
      ["string truthy", '"teks"', "teks"],
      ["objek", '{"2":2,"b":1}', { 2: 2, b: 1 }],
      ["array", '[{"field":"heavyMin"}]', [{ field: "heavyMin" }]],
    ]) {
      setKv34("autotune:history", raw);
      const r = await rawReq(cli34.port, "/api/yur/routing/autotune", auth);
      check(`autotune history ${label}`,
        [r.status, r.json.history], [200, want]);
    }
    setKv34("autotune:history", JSON.stringify(history34));
    {
      const r = await rawReq(cli34.port, "/api/yur/routing/autotune", auth);
      check("autotune history pulih persis referensi",
        [r.status, r.json], [200, refAutoTune34()]);
    }

    // ---- nilai tak tercerminkan -> fallback Node utuh ----
    const fallbackCases34 = [
      ["history angka 1.0", () => {
        setKv34("autotune:history", "[1.0]");
      }, () => setKv34("autotune:history", JSON.stringify(history34))],
      ["config BLOB", () => {
        db.prepare("INSERT OR REPLACE INTO kv (scope, key, value) VALUES ('yur', 'routing:config', x'00')").run();
      }, () => setKv34("routing:config", null)],
      ["baris reasons BLOB", () => {
        db.prepare("UPDATE yurRoutingLog SET reasons = x'00' WHERE id = 1").run();
      }, () => db.prepare("UPDATE yurRoutingLog SET reasons = '[]' WHERE id = 1").run()],
      ["baris latencyMs 1e20", () => {
        db.prepare("UPDATE yurRoutingLog SET latencyMs = 1e20 WHERE id = 1").run();
      }, () => db.prepare("UPDATE yurRoutingLog SET latencyMs = 10 WHERE id = 1").run()],
      ["escalations JSON 1.0", () => {
        db.prepare("UPDATE yurRoutingLog SET escalations = '{\"x\":1.0}' WHERE id = 1").run();
      }, () => db.prepare("UPDATE yurRoutingLog SET escalations = '[]' WHERE id = 1").run()],
    ];
    for (const [label, breakFn, restoreFn] of fallbackCases34) {
      breakFn();
      const hits = fallbackHits;
      const r = await rawReq(cli34.port, "/api/yur/routing/autotune", auth);
      check(`autotune ${label} fallback Node`,
        [r.status, r.json?.fallback, fallbackHits], [200, true, hits + 1]);
      restoreFn();
    }

    // ---- CLI token + guard ----
    {
      const r = await rawReq(cli34.port, "/api/yur/routing/autotune",
        { "x-9r-cli-token": CLI_TOKEN });
      check("autotune CLI token",
        [r.status, r.json], [200, refAutoTune34()]);
    }
    {
      const r = await rawReq(cli34.port, "/api/yur/routing/autotune");
      check("batch34 anon 401",
        [r.status, r.json, r.headers.vary],
        [401, { error: "Unauthorized" }, "Origin"]);
    }
    for (const [label, method, p] of [
      ["POST method", "POST", "/api/yur/routing/autotune"],
      ["PUT method", "PUT", "/api/yur/routing/autotune"],
      ["DELETE method", "DELETE", "/api/yur/routing/autotune"],
      ["kapital", "GET", "/API/YUR/ROUTING/AUTOTUNE"],
      ["trailing slash", "GET", "/api/yur/routing/autotune/"],
      ["subpath", "GET", "/api/yur/routing/autotune/extra"],
      ["persen-encode", "GET", "/api/yur/routing/autotun%65"],
    ]) {
      const hits = fallbackHits;
      const r = await rawReq(cli34.port, p, auth, method);
      check(`autotune varian ${label} fallback Node`,
        [r.status, r.json?.fallback, r.json?.url, fallbackHits],
        [200, true, p, hits + 1]);
    }
    {
      const hits = fallbackHits;
      const r = await rawReq(cli34.port, "/api/yur/routing/autotune", auth, "HEAD");
      check("autotune HEAD fallback Node",
        [r.status, fallbackHits], [200, hits + 1]);
    }
    {
      const hits = fallbackHits;
      const buf = await new Promise((resolve, reject) => {
        const sock = net.connect(cli34.port, "127.0.0.1", () => {
          sock.write("GET /api/yur/routing/autotune HTTP/1.1\r\n" +
            "Host: 127.0.0.1\r\n" +
            `Cookie: ${auth.cookie}\r\nx-yur-public: 1\r\n` +
            "x-yur-public: 1\r\nConnection: close\r\n\r\n");
        });
        let data = "";
        const timer = setTimeout(() => { sock.destroy(); resolve(data); }, 5000);
        sock.on("data", (c) => data += c);
        sock.on("end", () => { clearTimeout(timer); resolve(data); });
        sock.on("error", (e) => { clearTimeout(timer); reject(e); });
      });
      check("autotune header x-yur-public ganda fallback",
        [buf.includes('"fallback":true'), fallbackHits],
        [true, hits + 1]);
    }

    // ---- tabel yurRoutingLog hilang -> catch JS [] (200, bukan fallback) ----
    db.exec("DROP TABLE yurRoutingLog");
    {
      const hits = fallbackHits;
      const r = await rawReq(cli34.port, "/api/yur/routing/autotune", auth);
      check("autotune tabel yurRoutingLog hilang -> 200 samples 0 (catch JS)",
        [r.status, r.json?.fallback, r.json?.url, fallbackHits, r.json],
        [200, undefined, undefined, hits, refAutoTune34()]);
    }
  } finally { cli34.child.kill(); }

  // Mode publik: 404 sebelum handler.
  const pub34 = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    YUR_PUBLIC_MODE: "1",
  });
  try {
    const pubHeaders34 = { "x-yur-public": "1", ...auth };
    const r = await rawReq(pub34.port, "/api/yur/routing/autotune", pubHeaders34);
    check("mode publik /api/yur/routing/autotune 34 404",
      [r.status, r.json, r.headers.vary],
      [404, { error: "Not found" }, "Origin"]);
  } finally { pub34.child.kill(); }
}

// ===== Batch API #35: yur/routing/autopromote read-only =====
// GET /api/yur/routing/autopromote — status flag + parameter hysteresis +
// promosi aktif yang belum kedaluwarsa dari kv yur/routing:config. POST
// evaluasi tetap Node. Referensi memakai modul JS hidup
// (configFallbackNative, jsonCol) + salinan isExpired/
// pruneExpiredAutoOverrides persis dari src/lib/yur/autoPromote.js.
{
  const net = await import("node:net");
  const repoRoot35 = path.resolve(here, "../../..");
  const autoPromoteRouteSrc35 = fs.readFileSync(
    path.join(repoRoot35, "src/app/api/yur/routing/autopromote/route.js"), "utf8");
  const autoPromoteSrc35 = fs.readFileSync(
    path.join(repoRoot35, "src/lib/yur/autoPromote.js"), "utf8");
  const routingCfgSrc35 = fs.readFileSync(
    path.join(repoRoot35, "src/lib/yur/routingConfig.js"), "utf8");
  check("batch35 source assert routing/autopromote",
    [autoPromoteRouteSrc35.includes("const cfg = await getRoutingConfig();"),
     autoPromoteRouteSrc35.includes("const ttlMs = cfg.autoPromoteTtlMs ?? 24 * 3600_000;"),
     autoPromoteRouteSrc35.includes("const promotions = pruneExpiredAutoOverrides(cfg.powerOverridesAuto || {}, ttlMs);"),
     autoPromoteRouteSrc35.includes("enabled: !!cfg.autoPromoteEnabled,"),
     autoPromoteRouteSrc35.includes("minWins: cfg.autoPromoteMinWins ?? 3,"),
     autoPromoteRouteSrc35.includes("minRequests: cfg.autoPromoteMinRequests ?? 5,"),
     autoPromoteRouteSrc35.includes("minSuccessRate: cfg.autoPromoteMinSuccessRate ?? 0.9,"),
     autoPromoteRouteSrc35.includes("cooldownMs: cfg.autoPromoteCooldownMs ?? 3600_000,"),
     autoPromoteRouteSrc35.includes("ttlMs,"),
     autoPromoteRouteSrc35.includes("promotions,"),
     autoPromoteRouteSrc35.includes('return NextResponse.json({ error: e?.message || "Gagal memuat status auto-promote" }, { status: 500 });'),
     autoPromoteSrc35.includes("function isExpired(entry, ttlMs, now) {"),
     autoPromoteSrc35.includes('const at = Date.parse(entry.promotedAt || "");'),
     autoPromoteSrc35.includes("if (!Number.isFinite(at)) return true;"),
     autoPromoteSrc35.includes("return now - at > ttlMs;"),
     autoPromoteSrc35.includes("export function pruneExpiredAutoOverrides(powerOverridesAuto = {}, ttlMs, now = Date.now()) {"),
     autoPromoteSrc35.includes("if (!isExpired(v, ttlMs, now)) out[k] = v;"),
     routingCfgSrc35.includes("const stored = await yurKv.get(ROUTING_CONFIG_KEY, null);"),
     routingCfgSrc35.includes("return mergeRoutingConfig(stored);"),
     routingCfgSrc35.includes("return defaultRoutingConfig();")],
    Array(20).fill(true));

  const { mergeRoutingConfig: mergeRoutingConfig35 } = await import(pathToFileURL(
    path.join(repoRoot35, "src/lib/yur/configFallbackNative.js")).href);
  const { parseJson: parseJson35 } = await import(pathToFileURL(
    path.join(repoRoot35, "src/lib/db/helpers/jsonCol.js")).href);

  const storedRouting35 = () => {
    try {
      const row = db.prepare(
        "SELECT value FROM kv WHERE scope = 'yur' AND key = 'routing:config'").get();
      return row ? parseJson35(row.value, null) : null;
    } catch {
      return null;
    }
  };
  const isExpired35 = (entry, ttlMs, now) => {
    if (!entry || typeof entry !== "object") return true;
    const at = Date.parse(entry.promotedAt || "");
    if (!Number.isFinite(at)) return true;
    return now - at > ttlMs;
  };
  const pruneExpiredAutoOverrides35 = (powerOverridesAuto = {}, ttlMs, now = Date.now()) => {
    const out = {};
    for (const [k, v] of Object.entries(powerOverridesAuto || {})) {
      if (!isExpired35(v, ttlMs, now)) out[k] = v;
    }
    return out;
  };
  const refAutoPromote35 = (now = Date.now()) => {
    const cfg = mergeRoutingConfig35(storedRouting35());
    const ttlMs = cfg.autoPromoteTtlMs ?? 24 * 3600_000;
    const promotions = pruneExpiredAutoOverrides35(cfg.powerOverridesAuto || {}, ttlMs, now);
    return {
      enabled: !!cfg.autoPromoteEnabled,
      minWins: cfg.autoPromoteMinWins ?? 3,
      minRequests: cfg.autoPromoteMinRequests ?? 5,
      minSuccessRate: cfg.autoPromoteMinSuccessRate ?? 0.9,
      cooldownMs: cfg.autoPromoteCooldownMs ?? 3600_000,
      ttlMs,
      promotions,
    };
  };
  const setKv35 = (raw) => {
    db.prepare("DELETE FROM kv WHERE scope = 'yur' AND key = 'routing:config'").run();
    if (raw !== null) {
      db.prepare("INSERT INTO kv VALUES ('yur', 'routing:config', ?)").run(raw);
    }
  };
  const now35 = Date.now();
  const iso35 = (ms) => new Date(ms).toISOString();

  const cli35 = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
  });
  try {
    // ---- default config: semua nilai default + promotions kosong ----
    setKv35(null);
    const def35 = await rawReq(cli35.port, "/api/yur/routing/autopromote", auth);
    check("autopromote default persis referensi",
      [def35.status, def35.headers.vary,
       Object.keys(def35.json || {}), def35.json],
      [200, "Origin",
       ["enabled", "minWins", "minRequests", "minSuccessRate", "cooldownMs", "ttlMs", "promotions"],
       refAutoPromote35()]);
    check("autopromote default nilai",
      [def35.json.enabled, def35.json.minWins, def35.json.minRequests,
       def35.json.minSuccessRate, def35.json.cooldownMs, def35.json.ttlMs,
       def35.json.promotions],
      [false, 3, 5, 0.9, 3600000, 86400000, {}]);

    // ---- config penuh: promosi fresh/expired + entri non-objek/rusak,
    // urutan kunci integer-like ikut JS ----
    const cfgPromo35 = {
      autoPromoteEnabled: true,
      autoPromoteMinWins: 4,
      autoPromoteMinRequests: 10,
      autoPromoteMinSuccessRate: 0.75,
      autoPromoteCooldownMs: 120000,
      autoPromoteTtlMs: 3600000,
      powerOverridesAuto: {
        "provider/model-a": { power: 10, source: "auto-promote", combo: "c1",
          promotedAt: iso35(now35 - 60000), wins: 5, reason: "juara" },
        "10": { power: 9, combo: "c-num10",
          promotedAt: iso35(now35 - 120000), wins: 6 },
        "provider/model-old": { power: 4, combo: "c-old",
          promotedAt: iso35(now35 - 3600000 - 60000), wins: 9 },
        "2": { power: 8, combo: "c-num2",
          promotedAt: iso35(now35 - 3540000), wins: 7 },
        "provider/model-missing": { power: 5 },
        "provider/model-empty": { power: 5, promotedAt: "" },
        "provider/model-zero": { power: 5, promotedAt: 0 },
        "provider/model-false": { power: 5, promotedAt: false },
        "provider/model-null": { power: 5, promotedAt: null },
        "provider/model-string": "bukan-objek",
        "provider/model-number": 42,
        "provider/model-array": [],
        "provider/model-nullentry": null,
      },
    };
    setKv35(JSON.stringify(cfgPromo35));
    {
      const r = await rawReq(cli35.port, "/api/yur/routing/autopromote", auth);
      check("autopromote config penuh persis referensi",
        [r.status, r.json], [200, refAutoPromote35()]);
      check("autopromote promosi tersisa + urutan kunci JS",
        [Object.keys(r.json.promotions), r.json.promotions,
         r.json.enabled, r.json.minWins, r.json.minRequests,
         r.json.minSuccessRate, r.json.cooldownMs, r.json.ttlMs],
        [["2", "10", "provider/model-a"],
         { "2": cfgPromo35.powerOverridesAuto["2"],
           "10": cfgPromo35.powerOverridesAuto["10"],
           "provider/model-a": cfgPromo35.powerOverridesAuto["provider/model-a"] },
         true, 4, 10, 0.75, 120000, 3600000]);
    }

    // ---- nullish fields: null -> default, 0/false/string dipertahankan ----
    setKv35(JSON.stringify({
      autoPromoteEnabled: "ya",
      autoPromoteMinWins: null,
      autoPromoteMinRequests: 0,
      autoPromoteMinSuccessRate: null,
      autoPromoteCooldownMs: false,
      autoPromoteTtlMs: null,
      powerOverridesAuto: null,
    }));
    {
      const r = await rawReq(cli35.port, "/api/yur/routing/autopromote", auth);
      check("autopromote nullish persis referensi",
        [r.status, r.json], [200, refAutoPromote35()]);
      check("autopromote nullish nilai",
        [r.json.enabled, r.json.minWins, r.json.minRequests,
         r.json.minSuccessRate, r.json.cooldownMs, r.json.ttlMs,
         r.json.promotions],
        [true, 3, 0, 0.9, false, 86400000, {}]);
    }

    // ---- TTL string: respons tetap string, prune pakai Number(TTL) ----
    setKv35(JSON.stringify({
      autoPromoteTtlMs: "5000",
      powerOverridesAuto: {
        fresh: { power: 10, promotedAt: iso35(now35 - 1000) },
        expired: { power: 4, promotedAt: iso35(now35 - 6000) },
      },
    }));
    {
      const r = await rawReq(cli35.port, "/api/yur/routing/autopromote", auth);
      check("autopromote TTL string persis referensi",
        [r.status, r.json], [200, refAutoPromote35()]);
      check("autopromote TTL string nilai + prune",
        [r.json.ttlMs, Object.keys(r.json.promotions)],
        ["5000", ["fresh"]]);
    }

    // ---- TTL 0: promotedAt masa depan (now - at negatif) tetap aktif ----
    setKv35(JSON.stringify({
      autoPromoteTtlMs: 0,
      powerOverridesAuto: {
        future: { power: 10, promotedAt: iso35(now35 + 60000) },
        past: { power: 4, promotedAt: iso35(now35 - 1000) },
      },
    }));
    {
      const r = await rawReq(cli35.port, "/api/yur/routing/autopromote", auth);
      check("autopromote TTL 0 persis referensi",
        [r.status, r.json], [200, refAutoPromote35()]);
      check("autopromote TTL 0 nilai + prune",
        [r.json.ttlMs, Object.keys(r.json.promotions)], [0, ["future"]]);
    }

    // ---- powerOverridesAuto primitif: Object.entries -> tidak ada yang lolos ----
    for (const [label, value] of [
      ["null", null],
      ["false", false],
      ["nol", 0],
      ["string kosong", ""],
      ["string", "abcdef"],
    ]) {
      setKv35(JSON.stringify({ powerOverridesAuto: value }));
      const r = await rawReq(cli35.port, "/api/yur/routing/autopromote", auth);
      check(`autopromote powerOverridesAuto ${label}`,
        [r.status, r.json.promotions], [200, {}]);
    }

    // ---- config rusak/non-objek -> default; array spread tetap sebanding ----
    for (const [label, raw] of [
      ["JSON rusak", "{rusak"],
      ["array", "[9,null]"],
      ["string", '"cfg"'],
      ["null", "null"],
    ]) {
      setKv35(raw);
      const r = await rawReq(cli35.port, "/api/yur/routing/autopromote", auth);
      check(`autopromote config ${label} persis referensi`,
        [r.status, r.json], [200, refAutoPromote35()]);
    }
    db.prepare("DELETE FROM kv WHERE scope = 'yur' AND key = 'routing:config'").run();
    db.prepare("INSERT INTO kv VALUES ('yur', 'routing:config', 123)").run();
    {
      const r = await rawReq(cli35.port, "/api/yur/routing/autopromote", auth);
      check("autopromote config SQL integer -> default persis referensi",
        [r.status, r.json], [200, refAutoPromote35()]);
    }

    // ---- nilai tak tercerminkan -> fallback Node utuh ----
    const fallbackCases35 = [
      ["config BLOB", () => {
        db.prepare("DELETE FROM kv WHERE scope = 'yur' AND key = 'routing:config'").run();
        db.prepare("INSERT INTO kv VALUES ('yur', 'routing:config', x'00')").run();
      }, () => setKv35(null)],
      ["powerOverridesAuto array", () => {
        setKv35(JSON.stringify({ powerOverridesAuto: [{ power: 10, promotedAt: iso35(now35) }] }));
      }, () => setKv35(null)],
      ["TTL non-numerik", () => {
        setKv35(JSON.stringify({ autoPromoteTtlMs: "abc" }));
      }, () => setKv35(null)],
      ["TTL array", () => {
        setKv35(JSON.stringify({ autoPromoteTtlMs: [1] }));
      }, () => setKv35(null)],
      ["TTL angka 1.0", () => {
        setKv35('{"autoPromoteTtlMs":1.0}');
      }, () => setKv35(null)],
      ["promotedAt angka", () => {
        setKv35(JSON.stringify({ powerOverridesAuto: { m: { promotedAt: 1700000000000 } } }));
      }, () => setKv35(null)],
      ["promotedAt non-ISO", () => {
        setKv35(JSON.stringify({ powerOverridesAuto: { m: { promotedAt: "bukan-tanggal" } } }));
      }, () => setKv35(null)],
    ];
    for (const [label, breakFn, restoreFn] of fallbackCases35) {
      breakFn();
      const hits = fallbackHits;
      const r = await rawReq(cli35.port, "/api/yur/routing/autopromote", auth);
      check(`autopromote ${label} fallback Node`,
        [r.status, r.json?.fallback, r.json?.url, fallbackHits],
        [200, true, "/api/yur/routing/autopromote", hits + 1]);
      restoreFn();
    }

    // ---- CLI token + guard ----
    {
      const r = await rawReq(cli35.port, "/api/yur/routing/autopromote",
        { "x-9r-cli-token": CLI_TOKEN });
      check("autopromote CLI token",
        [r.status, r.json], [200, refAutoPromote35()]);
    }
    {
      const r = await rawReq(cli35.port, "/api/yur/routing/autopromote");
      check("batch35 anon 401",
        [r.status, r.json, r.headers.vary],
        [401, { error: "Unauthorized" }, "Origin"]);
    }
    for (const [label, method, p] of [
      ["POST method", "POST", "/api/yur/routing/autopromote"],
      ["PUT method", "PUT", "/api/yur/routing/autopromote"],
      ["DELETE method", "DELETE", "/api/yur/routing/autopromote"],
      ["kapital", "GET", "/API/YUR/ROUTING/AUTOPROMOTE"],
      ["trailing slash", "GET", "/api/yur/routing/autopromote/"],
      ["subpath", "GET", "/api/yur/routing/autopromote/extra"],
      ["persen-encode", "GET", "/api/yur/routing/autopromot%65"],
    ]) {
      const hits = fallbackHits;
      const r = await rawReq(cli35.port, p, auth, method);
      check(`autopromote varian ${label} fallback Node`,
        [r.status, r.json?.fallback, r.json?.url, fallbackHits],
        [200, true, p, hits + 1]);
    }
    {
      const hits = fallbackHits;
      const r = await rawReq(cli35.port, "/api/yur/routing/autopromote", auth, "HEAD");
      check("autopromote HEAD fallback Node",
        [r.status, fallbackHits], [200, hits + 1]);
    }
    {
      const hits = fallbackHits;
      const buf = await new Promise((resolve, reject) => {
        const sock = net.connect(cli35.port, "127.0.0.1", () => {
          sock.write("GET /api/yur/routing/autopromote HTTP/1.1\r\n" +
            "Host: 127.0.0.1\r\n" +
            `Cookie: ${auth.cookie}\r\nx-yur-public: 1\r\n` +
            "x-yur-public: 1\r\nConnection: close\r\n\r\n");
        });
        let data = "";
        const timer = setTimeout(() => { sock.destroy(); resolve(data); }, 5000);
        sock.on("data", (c) => data += c);
        sock.on("end", () => { clearTimeout(timer); resolve(data); });
        sock.on("error", (e) => { clearTimeout(timer); reject(e); });
      });
      check("autopromote header x-yur-public ganda fallback",
        [buf.includes('"fallback":true'), fallbackHits],
        [true, hits + 1]);
    }
    setKv35(null);
  } finally { cli35.child.kill(); }

  // Mode publik: 404 sebelum handler.
  const pub35 = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    YUR_PUBLIC_MODE: "1",
  });
  try {
    const pubHeaders35 = { "x-yur-public": "1", ...auth };
    const r = await rawReq(pub35.port, "/api/yur/routing/autopromote", pubHeaders35);
    check("mode publik /api/yur/routing/autopromote 35 404",
      [r.status, r.json, r.headers.vary],
      [404, { error: "Not found" }, "Origin"]);
  } finally { pub35.child.kill(); }
}

// ===== Batch API #36: cli-tools kilo-settings + cline-settings read-only =====
// GET /api/cli-tools/kilo-settings (HOME/.local/share/kilo/auth.json)
// + GET /api/cli-tools/cline-settings (HOME/.cline/data/globalState.json),
// deteksi `which kilo|cline` / fs.access. Referensi route JS direplikasi
// persis; konstanta dikunci source assert.
{
  const net = await import("node:net");
  const repoRoot36 = path.resolve(here, "../../..");
  const kiloRouteSrc36 = fs.readFileSync(
    path.join(repoRoot36, "src/app/api/cli-tools/kilo-settings/route.js"), "utf8");
  const clineRouteSrc36 = fs.readFileSync(
    path.join(repoRoot36, "src/app/api/cli-tools/cline-settings/route.js"), "utf8");
  check("batch36 source assert kilo + cline settings",
    [kiloRouteSrc36.includes('const getAuthPath = () => path.join(getDataDir(), "auth.json");'),
     kiloRouteSrc36.includes('message: "Kilo Code CLI is not installed"'),
     kiloRouteSrc36.includes('const entry = auth["openai-compatible"] || auth["yurrouter"];'),
     kiloRouteSrc36.includes('const baseUrl = entry.baseUrl || entry.baseURL || "";'),
     kiloRouteSrc36.includes('settings: { auth: auth ? Object.keys(auth) : [] }'),
     clineRouteSrc36.includes('const getGlobalStatePath = () => path.join(getDataDir(), "globalState.json");'),
     clineRouteSrc36.includes('message: "Cline CLI is not installed"'),
     clineRouteSrc36.includes('globalState.actModeApiProvider === "openai" || globalState.planModeApiProvider === "openai"'),
     clineRouteSrc36.includes('const baseUrl = globalState.openAiBaseUrl || "";'),
     clineRouteSrc36.includes('globalStatePath: getGlobalStatePath()')],
    [true, true, true, true, true, true, true, true, true, true]);

  const binFake36 = path.join(tmp, "bin36-fake");
  const binEmpty36 = path.join(tmp, "bin36-empty");
  fs.mkdirSync(binFake36, { recursive: true });
  fs.mkdirSync(binEmpty36, { recursive: true });
  for (const name of ["kilo", "cline"]) {
    fs.writeFileSync(path.join(binFake36, name),
      "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  }
  const PATH36_INSTALLED = `${binFake36}:/usr/bin:/bin`;
  const PATH36_NOT = `${binEmpty36}:/usr/bin:/bin`;
  const home36 = path.join(tmp, "home36");
  const home36b = path.join(tmp, "home36b");
  const write36 = (file, content) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  };

  const kiloAuthPath = path.join(home36, ".local", "share", "kilo", "auth.json");
  const clineGlobalPath = path.join(home36, ".cline", "data", "globalState.json");
  const KILO36_JSONC = `{
  "10": "idx",
  "2": "idx2",
  "openai-compatible": {
    "baseUrl": "http://localhost:20129/v1",
    "apiKey": "sk-test-36",
  },
  "yurrouter": { "baseURL": "https://api.example/v1", },
}`;
  const CLINE36_JSONC = `{
  "openAiModelId": "model-36",
  "actModeApiProvider": "openai",
  "planModeApiProvider": "anthropic",
  "openAiBaseUrl": "http://127.0.0.1:20129",
  "other": 1,
}`;
  write36(kiloAuthPath, KILO36_JSONC);
  write36(clineGlobalPath, CLINE36_JSONC);

  const readJsonRef36 = (file) => {
    try {
      return JSON.parse(fs.readFileSync(file, "utf-8")
        .replace(/,(\s*[}\]])/g, "$1"));
    } catch { return null; }
  };
  const refKilo36 = (home, whichOk) => {
    const authPath = path.join(home, ".local", "share", "kilo", "auth.json");
    let installed = whichOk;
    if (!installed) {
      try { fs.accessSync(authPath); installed = true; }
      catch { installed = false; }
    }
    if (!installed) {
      return { installed: false, settings: null,
        message: "Kilo Code CLI is not installed" };
    }
    const auth = readJsonRef36(authPath);
    const hasYurRouterConfig = (auth) => {
      if (!auth) return false;
      const entry = auth["openai-compatible"] || auth["yurrouter"];
      if (!entry) return false;
      const baseUrl = entry.baseUrl || entry.baseURL || "";
      return baseUrl.includes("localhost") ||
        baseUrl.includes("127.0.0.1") || baseUrl.includes("yurrouter");
    };
    return {
      installed: true,
      settings: { auth: auth ? Object.keys(auth) : [] },
      hasYurRouter: hasYurRouterConfig(auth),
      authPath,
    };
  };
  const refCline36 = (home, whichOk) => {
    const globalStatePath = path.join(home, ".cline", "data", "globalState.json");
    let installed = whichOk;
    if (!installed) {
      try { fs.accessSync(globalStatePath); installed = true; }
      catch { installed = false; }
    }
    if (!installed) {
      return { installed: false, settings: null,
        message: "Cline CLI is not installed" };
    }
    const globalState = readJsonRef36(globalStatePath);
    const hasYurRouterConfig = (globalState) => {
      if (!globalState) return false;
      const isOpenAi = globalState.actModeApiProvider === "openai" ||
        globalState.planModeApiProvider === "openai";
      const baseUrl = globalState.openAiBaseUrl || "";
      return isOpenAi && (baseUrl.includes("localhost") ||
        baseUrl.includes("127.0.0.1") || baseUrl.includes("yurrouter"));
    };
    return {
      installed: true,
      settings: {
        actModeApiProvider: globalState?.actModeApiProvider,
        planModeApiProvider: globalState?.planModeApiProvider,
        openAiBaseUrl: globalState?.openAiBaseUrl,
        openAiModelId: globalState?.openAiModelId,
      },
      hasYurRouter: hasYurRouterConfig(globalState),
      globalStatePath,
    };
  };

  const cli36 = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: home36, PATH: PATH36_INSTALLED,
  });
  try {
    const hitsCli36 = fallbackHits;
    const kiloRes36 = await rawReq(cli36.port,
      "/api/cli-tools/kilo-settings", auth);
    check("kilo-settings JSONC terpasang persis referensi + urutan kunci",
      [kiloRes36.status, kiloRes36.headers.vary,
       Object.keys(kiloRes36.json || {}), kiloRes36.json],
      [200, "Origin",
       ["installed", "settings", "hasYurRouter", "authPath"],
       refKilo36(home36, true)]);
    const clineRes36 = await rawReq(cli36.port,
      "/api/cli-tools/cline-settings", auth);
    check("cline-settings JSONC terpasang persis referensi + urutan kunci",
      [clineRes36.status, clineRes36.headers.vary,
       Object.keys(clineRes36.json || {}),
       Object.keys(clineRes36.json?.settings || {}), clineRes36.json],
      [200, "Origin",
       ["installed", "settings", "hasYurRouter", "globalStatePath"],
       ["actModeApiProvider", "planModeApiProvider", "openAiBaseUrl",
        "openAiModelId"],
       refCline36(home36, true)]);
    check("kilo-settings query diabaikan",
      (await rawReq(cli36.port,
        "/api/cli-tools/kilo-settings?x=1", auth)).json,
      refKilo36(home36, true));
    check("cline-settings query diabaikan",
      (await rawReq(cli36.port,
        "/api/cli-tools/cline-settings?x=1", auth)).json,
      refCline36(home36, true));
    check("kilo-settings CLI token",
      (await rawReq(cli36.port, "/api/cli-tools/kilo-settings",
        { "x-9r-cli-token": CLI_TOKEN })).json,
      refKilo36(home36, true));
    check("cline-settings CLI token",
      (await rawReq(cli36.port, "/api/cli-tools/cline-settings",
        { "x-9r-cli-token": CLI_TOKEN })).json,
      refCline36(home36, true));
    for (const p of ["/api/cli-tools/kilo-settings",
      "/api/cli-tools/cline-settings"]) {
      const r = await rawReq(cli36.port, p);
      check(`${p} anon 401 + vary`,
        [r.status, r.json, r.headers.vary],
        [401, { error: "Unauthorized" }, "Origin"]);
    }
    setSettings({ requireLogin: false });
    check("kilo/cline requireLogin=false lokal 200 + origin asing 401",
      [(await rawReq(cli36.port, "/api/cli-tools/kilo-settings",
         { host: `127.0.0.1:${cli36.port}` })).status,
       (await rawReq(cli36.port, "/api/cli-tools/cline-settings",
         { host: `127.0.0.1:${cli36.port}` })).status,
       (await rawReq(cli36.port, "/api/cli-tools/kilo-settings",
         { origin: "https://evil.example" })).status,
       (await rawReq(cli36.port, "/api/cli-tools/cline-settings",
         { origin: "https://evil.example" })).status],
      [200, 200, 401, 401]);
    setSettings({ password: "$2a$hash" });

    // Kilo: hasYurRouter varian.
    write36(kiloAuthPath,
      '{"openai-compatible":false,"yurrouter":{"baseURL":"http://127.0.0.1:20129/v1"}}');
    check("kilo-settings yurrouter baseURL 127.0.0.1 -> true",
      (await rawReq(cli36.port,
        "/api/cli-tools/kilo-settings", auth)).json,
      refKilo36(home36, true));
    write36(kiloAuthPath,
      '{"openai-compatible":{"baseUrl":"","baseURL":"https://x/yurrouter"}}');
    check("kilo-settings baseUrl kosong fallback baseURL yurrouter -> true",
      (await rawReq(cli36.port,
        "/api/cli-tools/kilo-settings", auth)).json,
      refKilo36(home36, true));
    write36(kiloAuthPath,
      '{"openai-compatible":{"baseUrl":"https://api.example/v1"}}');
    check("kilo-settings baseUrl remote -> false",
      (await rawReq(cli36.port,
        "/api/cli-tools/kilo-settings", auth)).json,
      refKilo36(home36, true));
    write36(kiloAuthPath, '{"openai-compatible":"x"}');
    check("kilo-settings entry truthy non-object -> false",
      (await rawReq(cli36.port,
        "/api/cli-tools/kilo-settings", auth)).json,
      refKilo36(home36, true));
    check("kilo/cline nol fallback kasus subset",
      fallbackHits, hitsCli36);
    write36(kiloAuthPath,
      '{"openai-compatible":{"baseUrl":42}}');
    {
      const hits = fallbackHits;
      const r = await rawReq(cli36.port,
        "/api/cli-tools/kilo-settings", auth);
      check("kilo-settings baseUrl truthy non-string fallback Node",
        [r.status, r.json?.fallback, fallbackHits],
        [200, true, hits + 1]);
    }
    write36(kiloAuthPath, "{rusak");
    check("kilo-settings JSON rusak -> auth kosong",
      (await rawReq(cli36.port,
        "/api/cli-tools/kilo-settings", auth)).json,
      refKilo36(home36, true));
    fs.rmSync(kiloAuthPath);
    check("kilo-settings auth hilang tapi which sukses -> installed",
      (await rawReq(cli36.port,
        "/api/cli-tools/kilo-settings", auth)).json,
      refKilo36(home36, true));
    write36(kiloAuthPath, '"abc"');
    check("kilo-settings auth string -> Object.keys indeks",
      (await rawReq(cli36.port,
        "/api/cli-tools/kilo-settings", auth)).json,
      refKilo36(home36, true));
    write36(kiloAuthPath, "[1,2]");
    check("kilo-settings auth array -> Object.keys indeks",
      (await rawReq(cli36.port,
        "/api/cli-tools/kilo-settings", auth)).json,
      refKilo36(home36, true));

    // Cline: varian hasYurRouter dan properti undefined/null.
    write36(clineGlobalPath,
      '{"planModeApiProvider":"openai","openAiBaseUrl":"https://my.yurrouter.dev"}');
    check("cline-settings planMode openai + yurrouter -> true",
      (await rawReq(cli36.port,
        "/api/cli-tools/cline-settings", auth)).json,
      refCline36(home36, true));
    write36(clineGlobalPath,
      '{"planModeApiProvider":"openai","openAiBaseUrl":""}');
    check("cline-settings openAiBaseUrl kosong -> false",
      (await rawReq(cli36.port,
        "/api/cli-tools/cline-settings", auth)).json,
      refCline36(home36, true));
    write36(clineGlobalPath,
      '{"actModeApiProvider":"anthropic","openAiBaseUrl":{"x":1}}');
    check("cline-settings non-openai short-circuit baseUrl non-string",
      (await rawReq(cli36.port,
        "/api/cli-tools/cline-settings", auth)).json,
      refCline36(home36, true));
    write36(clineGlobalPath,
      '{"actModeApiProvider":"openai","openAiBaseUrl":123}');
    {
      const hits = fallbackHits;
      const r = await rawReq(cli36.port,
        "/api/cli-tools/cline-settings", auth);
      check("cline-settings openAiBaseUrl truthy non-string fallback Node",
        [r.status, r.json?.fallback, fallbackHits],
        [200, true, hits + 1]);
    }
    write36(clineGlobalPath,
      '{"actModeApiProvider":"openai","planModeApiProvider":null,"openAiBaseUrl":"http://localhost:1"}');
    check("cline-settings null ikut, properti hilang tidak ikut",
      (await rawReq(cli36.port,
        "/api/cli-tools/cline-settings", auth)).json,
      refCline36(home36, true));
    write36(clineGlobalPath,
      '{"actModeApiProvider":"openai","openAiBaseUrl":"http://localhost:1","openAiModelId":{"b":1,"2":2,"a":3},"planModeApiProvider":7}');
    check("cline-settings angka aman + urutan kunci objek bersarang",
      (await rawReq(cli36.port,
        "/api/cli-tools/cline-settings", auth)).json,
      refCline36(home36, true));
    write36(clineGlobalPath,
      '{"actModeApiProvider":"openai","openAiBaseUrl":["localhost"]}');
    {
      const hits = fallbackHits;
      const r = await rawReq(cli36.port,
        "/api/cli-tools/cline-settings", auth);
      check("cline-settings openAiBaseUrl array fallback Node",
        [r.status, r.json?.fallback, fallbackHits],
        [200, true, hits + 1]);
    }
    write36(clineGlobalPath, "{rusak");
    check("cline-settings JSON rusak -> settings kosong",
      (await rawReq(cli36.port,
        "/api/cli-tools/cline-settings", auth)).json,
      refCline36(home36, true));
    write36(clineGlobalPath, '"xyz"');
    check("cline-settings globalState primitif -> settings kosong",
      (await rawReq(cli36.port,
        "/api/cli-tools/cline-settings", auth)).json,
      refCline36(home36, true));
    fs.rmSync(clineGlobalPath);
    check("cline-settings globalState hilang tapi which sukses -> installed",
      (await rawReq(cli36.port,
        "/api/cli-tools/cline-settings", auth)).json,
      refCline36(home36, true));
    write36(kiloAuthPath, KILO36_JSONC);
    write36(clineGlobalPath, CLINE36_JSONC);

    // Bentuk file di luar subset -> fallback Node, lalu pulih.
    const big36 = '{"pad":"' + "a".repeat(1024 * 1024) + '"}';
    for (const [label, target] of [
      ["kilo auth", kiloAuthPath], ["cline globalState", clineGlobalPath],
    ]) {
      write36(target, big36);
      {
        const hits = fallbackHits;
        const p = target === kiloAuthPath
          ? "/api/cli-tools/kilo-settings"
          : "/api/cli-tools/cline-settings";
        const r = await rawReq(cli36.port, p, auth);
        check(`${label} >1MiB fallback Node`,
          [r.status, r.json?.fallback, fallbackHits],
          [200, true, hits + 1]);
      }
      write36(target, Buffer.concat([Buffer.from('{"x":"'),
        Buffer.from([0xff, 0xfe]), Buffer.from('"}')]));
      {
        const hits = fallbackHits;
        const p = target === kiloAuthPath
          ? "/api/cli-tools/kilo-settings"
          : "/api/cli-tools/cline-settings";
        const r = await rawReq(cli36.port, p, auth);
        check(`${label} non-UTF8 fallback Node`,
          [r.status, r.json?.fallback, fallbackHits],
          [200, true, hits + 1]);
      }
      fs.rmSync(target);
      fs.mkdirSync(target, { recursive: true });
      {
        const hits = fallbackHits;
        const p = target === kiloAuthPath
          ? "/api/cli-tools/kilo-settings"
          : "/api/cli-tools/cline-settings";
        const r = await rawReq(cli36.port, p, auth);
        check(`${label} direktori fallback Node`,
          [r.status, r.json?.fallback, fallbackHits],
          [200, true, hits + 1]);
      }
      fs.rmdirSync(target);
      write36(target, '{"x":1e999}');
      {
        const hits = fallbackHits;
        const p = target === kiloAuthPath
          ? "/api/cli-tools/kilo-settings"
          : "/api/cli-tools/cline-settings";
        const r = await rawReq(cli36.port, p, auth);
        check(`${label} 1e999 fallback Node`,
          [r.status, r.json?.fallback, fallbackHits],
          [200, true, hits + 1]);
      }
      for (const num of ["1.0", "1e20"]) {
        write36(target, `{"x":${num}}`);
        {
          const hits = fallbackHits;
          const p = target === kiloAuthPath
            ? "/api/cli-tools/kilo-settings"
            : "/api/cli-tools/cline-settings";
          const r = await rawReq(cli36.port, p, auth);
          check(`${label} ${num} format serde beda JS fallback Node`,
            [r.status, r.json?.fallback, fallbackHits],
            [200, true, hits + 1]);
        }
      }
      for (const [labelRaw, raw] of [
        ["integer tak aman", "9007199254740992"],
        ["surrogate tunggal", "\\ud800"],
        ["kedalaman >100", `${"[".repeat(120)}0${"]".repeat(120)}`],
      ]) {
        const content = labelRaw === "kedalaman >100"
          ? raw
          : `{"x":${labelRaw === "integer tak aman" ? raw : `"${raw}"`}}`;
        write36(target, content);
        {
          const hits = fallbackHits;
          const p = target === kiloAuthPath
            ? "/api/cli-tools/kilo-settings"
            : "/api/cli-tools/cline-settings";
          const r = await rawReq(cli36.port, p, auth);
          check(`${label} ${labelRaw} fallback Node`,
            [r.status, r.json?.fallback, fallbackHits],
            [200, true, hits + 1]);
        }
      }
      write36(target,
        target === kiloAuthPath ? KILO36_JSONC : CLINE36_JSONC);
    }
    check("kilo-settings pulih sesudah fallback",
      (await rawReq(cli36.port,
        "/api/cli-tools/kilo-settings", auth)).json,
      refKilo36(home36, true));
    check("cline-settings pulih sesudah fallback",
      (await rawReq(cli36.port,
        "/api/cli-tools/cline-settings", auth)).json,
      refCline36(home36, true));
  } finally { cli36.child.kill(); }

  // Tanpa binary di PATH: fs.access file menentukan.
  const cli36b = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: home36b, PATH: PATH36_NOT,
  });
  try {
    for (const [label, p, ref] of [
      ["kilo", "/api/cli-tools/kilo-settings", refKilo36],
      ["cline", "/api/cli-tools/cline-settings", refCline36],
    ]) {
      const notInstalled = await rawReq(cli36b.port, p, auth);
      check(`${label}-settings tidak terpasang persis referensi + urutan kunci`,
        [notInstalled.status, notInstalled.headers.vary,
         Object.keys(notInstalled.json || {}), notInstalled.json],
        [200, "Origin", ["installed", "settings", "message"],
         ref(home36b, false)]);
    }
    write36(path.join(home36b, ".local", "share", "kilo", "auth.json"),
      KILO36_JSONC);
    write36(path.join(home36b, ".cline", "data", "globalState.json"),
      CLINE36_JSONC);
    check("kilo-settings tanpa which tapi file ada -> installed",
      (await rawReq(cli36b.port,
        "/api/cli-tools/kilo-settings", auth)).json,
      refKilo36(home36b, false));
    check("cline-settings tanpa which tapi file ada -> installed",
      (await rawReq(cli36b.port,
        "/api/cli-tools/cline-settings", auth)).json,
      refCline36(home36b, false));
    fs.rmSync(path.join(home36b, ".local", "share", "kilo", "auth.json"));
    fs.rmSync(path.join(home36b, ".cline", "data", "globalState.json"));
    check("kilo-settings file dihapus -> tidak terpasang lagi",
      (await rawReq(cli36b.port,
        "/api/cli-tools/kilo-settings", auth)).json,
      refKilo36(home36b, false));
    check("cline-settings file dihapus -> tidak terpasang lagi",
      (await rawReq(cli36b.port,
        "/api/cli-tools/cline-settings", auth)).json,
      refCline36(home36b, false));
  } finally { cli36b.child.kill(); }

  // HOME relatif -> fallback Node.
  const cli36c = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: "relative-home36", PATH: PATH36_NOT,
  });
  try {
    for (const p of ["/api/cli-tools/kilo-settings",
      "/api/cli-tools/cline-settings"]) {
      const hits = fallbackHits;
      const r = await rawReq(cli36c.port, p, auth);
      check(`${p} HOME relatif fallback Node`,
        [r.status, r.json?.fallback, r.json?.url, fallbackHits],
        [200, true, p, hits + 1]);
    }
  } finally { cli36c.child.kill(); }

  // Method/varian/subpath fallback Node utuh (mutasi POST/DELETE tetap Node).
  const cli36d = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: home36, PATH: PATH36_INSTALLED,
  });
  try {
    for (const base of ["kilo-settings", "cline-settings"]) {
      for (const [label, method, p] of [
        ["POST method", "POST", `/api/cli-tools/${base}`],
        ["DELETE method", "DELETE", `/api/cli-tools/${base}`],
        ["PUT method", "PUT", `/api/cli-tools/${base}`],
        ["kapital", "GET", `/API/CLI-TOOLS/${base.toUpperCase()}`],
        ["trailing slash", "GET", `/api/cli-tools/${base}/`],
        ["subpath", "GET", `/api/cli-tools/${base}/extra`],
        ["persen-encode", "GET", base === "kilo-settings"
          ? "/api/cli-tools/%6bilo-settings"
          : "/api/cli-tools/%63line-settings"],
      ]) {
        const hits = fallbackHits;
        const r = await rawReq(cli36d.port, p, auth, method);
        check(`${base} varian ${label} fallback Node`,
          [r.status, r.json?.fallback, r.json?.url, fallbackHits],
          [200, true, p, hits + 1]);
      }
      {
        const hits = fallbackHits;
        const r = await rawReq(cli36d.port,
          `/api/cli-tools/${base}`, auth, "HEAD");
        check(`${base} HEAD fallback Node`,
          [r.status, fallbackHits], [200, hits + 1]);
      }
      {
        const hits = fallbackHits;
        const buf = await new Promise((resolve, reject) => {
          const sock = net.connect(cli36d.port, "127.0.0.1", () => {
            sock.write(`GET /api/cli-tools/${base} HTTP/1.1\r\n` +
              "Host: 127.0.0.1\r\n" +
              `Cookie: ${auth.cookie}\r\nx-yur-public: 1\r\n` +
              "x-yur-public: 1\r\nConnection: close\r\n\r\n");
          });
          let data = "";
          const timer = setTimeout(() => {
            sock.destroy(); resolve(data);
          }, 5000);
          sock.on("data", (c) => data += c);
          sock.on("end", () => { clearTimeout(timer); resolve(data); });
          sock.on("error", (e) => { clearTimeout(timer); reject(e); });
        });
        check(`${base} header x-yur-public ganda fallback`,
          [buf.includes('"fallback":true'), fallbackHits],
          [true, hits + 1]);
      }
    }
  } finally { cli36d.child.kill(); }

  // Mode publik: kedua route 404 sebelum handler.
  const pub36 = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    YUR_PUBLIC_MODE: "1", HOME: home36, PATH: PATH36_INSTALLED,
  });
  try {
    const pubHeaders36 = { "x-yur-public": "1", ...auth };
    for (const p of ["/api/cli-tools/kilo-settings",
      "/api/cli-tools/cline-settings"]) {
      const r = await rawReq(pub36.port, p, pubHeaders36);
      check(`mode publik ${p} 36 404`,
        [r.status, r.json, r.headers.vary],
        [404, { error: "Not found" }, "Origin"]);
    }
  } finally { pub36.child.kill(); }
}

// ===== Batch API #37: cli-tools droid-settings + opencode-settings read-only =====
// GET /api/cli-tools/droid-settings (HOME/.factory/settings.json)
// + GET /api/cli-tools/opencode-settings (HOME/.config/opencode/opencode.json),
// deteksi `which droid|opencode` / fs.access. Referensi route JS direplikasi
// persis; konstanta dikunci source assert.
{
  const net = await import("node:net");
  const repoRoot37 = path.resolve(here, "../../..");
  const droidRouteSrc37 = fs.readFileSync(
    path.join(repoRoot37, "src/app/api/cli-tools/droid-settings/route.js"), "utf8");
  const opencodeRouteSrc37 = fs.readFileSync(
    path.join(repoRoot37, "src/app/api/cli-tools/opencode-settings/route.js"), "utf8");
  check("batch37 source assert droid + opencode settings",
    [droidRouteSrc37.includes('const getDroidDir = () => path.join(os.homedir(), ".factory");'),
     droidRouteSrc37.includes('message: "Factory Droid CLI is not installed"'),
     droidRouteSrc37.includes('return settings.customModels.some(m => m.id?.startsWith("custom:YurRouter"));'),
     droidRouteSrc37.includes('settingsPath: getDroidSettingsPath()'),
     opencodeRouteSrc37.includes('const getConfigDir = () => path.join(os.homedir(), ".config", "opencode");'),
     opencodeRouteSrc37.includes('message: "OpenCode CLI is not installed"'),
     opencodeRouteSrc37.includes('return !!config.provider["yurrouter"];'),
     opencodeRouteSrc37.includes('models: Object.keys(modelMap)'),
     opencodeRouteSrc37.includes('activeModel: config?.model?.startsWith("yurrouter/") ? config.model.replace(/^yurrouter\\//, "") : null'),
     opencodeRouteSrc37.includes('baseURL: providerConfig?.options?.baseURL || null')],
    [true, true, true, true, true, true, true, true, true, true]);

  const binFake37 = path.join(tmp, "bin37-fake");
  const binEmpty37 = path.join(tmp, "bin37-empty");
  fs.mkdirSync(binFake37, { recursive: true });
  fs.mkdirSync(binEmpty37, { recursive: true });
  for (const name of ["droid", "opencode"]) {
    fs.writeFileSync(path.join(binFake37, name),
      "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  }
  const PATH37_INSTALLED = `${binFake37}:/usr/bin:/bin`;
  const PATH37_NOT = `${binEmpty37}:/usr/bin:/bin`;
  const home37 = path.join(tmp, "home37");
  const home37b = path.join(tmp, "home37b");
  const write37 = (file, content) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  };

  const droidSettingsPath = path.join(home37, ".factory", "settings.json");
  const opencodeConfigPath = path.join(home37, ".config", "opencode", "opencode.json");
  const DROID37_JSONC = `{
  "customModels": [
    { "id": "custom:YurRouter-0", "model": "m-37",
      "nested": { "b": 1, "2": 2, "a": 3 }, },
  ],
  "theme": "dark",
}`;
  const OPENCODE37_JSONC = `{
  "provider": {
    "yurrouter": {
      "models": { "10": {}, "2": {}, "m1": {} },
      "options": { "baseURL": "http://localhost:20129/v1", },
    },
  },
  "model": "yurrouter/m1",
  "editor": { "b": 1, "2": 2, "a": 3 },
}`;
  write37(droidSettingsPath, DROID37_JSONC);
  write37(opencodeConfigPath, OPENCODE37_JSONC);

  const readJsonRef37 = (file) => {
    try {
      return JSON.parse(fs.readFileSync(file, "utf-8")
        .replace(/,(\s*[}\]])/g, "$1"));
    } catch { return null; }
  };
  const refDroid37 = (home, whichOk) => {
    const p = path.join(home, ".factory", "settings.json");
    let installed = whichOk;
    if (!installed) {
      try { fs.accessSync(p); installed = true; }
      catch { installed = false; }
    }
    if (!installed) {
      return { installed: false, settings: null,
        message: "Factory Droid CLI is not installed" };
    }
    const settings = readJsonRef37(p);
    const hasYurRouterConfig = (settings) => {
      if (!settings || !settings.customModels) return false;
      return settings.customModels.some(m => m.id?.startsWith("custom:YurRouter"));
    };
    return {
      installed: true,
      settings,
      hasYurRouter: hasYurRouterConfig(settings),
      settingsPath: p,
    };
  };
  const refOpencode37 = (home, whichOk) => {
    const p = path.join(home, ".config", "opencode", "opencode.json");
    let installed = whichOk;
    if (!installed) {
      try { fs.accessSync(p); installed = true; }
      catch { installed = false; }
    }
    if (!installed) {
      return { installed: false, config: null,
        message: "OpenCode CLI is not installed" };
    }
    const config = readJsonRef37(p);
    const providerConfig = config?.provider?.["yurrouter"];
    const modelMap = providerConfig?.models || {};
    return {
      installed: true,
      config,
      hasYurRouter: (() => {
        if (!config?.provider) return false;
        return !!config.provider["yurrouter"];
      })(),
      configPath: p,
      opencode: {
        models: Object.keys(modelMap),
        activeModel: config?.model?.startsWith("yurrouter/")
          ? config.model.replace(/^yurrouter\//, "") : null,
        baseURL: providerConfig?.options?.baseURL || null,
      },
    };
  };

  const cli37 = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: home37, PATH: PATH37_INSTALLED,
  });
  try {
    const hitsCli37 = fallbackHits;
    const droidRes37 = await rawReq(cli37.port,
      "/api/cli-tools/droid-settings", auth);
    check("droid-settings JSONC terpasang persis referensi + urutan kunci",
      [droidRes37.status, droidRes37.headers.vary,
       Object.keys(droidRes37.json || {}), droidRes37.json],
      [200, "Origin",
       ["installed", "settings", "hasYurRouter", "settingsPath"],
       refDroid37(home37, true)]);
    const ocRes37 = await rawReq(cli37.port,
      "/api/cli-tools/opencode-settings", auth);
    check("opencode-settings JSONC terpasang persis referensi + urutan kunci",
      [ocRes37.status, ocRes37.headers.vary,
       Object.keys(ocRes37.json || {}),
       Object.keys(ocRes37.json?.opencode || {}), ocRes37.json],
      [200, "Origin",
       ["installed", "config", "hasYurRouter", "configPath", "opencode"],
       ["models", "activeModel", "baseURL"],
       refOpencode37(home37, true)]);
    check("droid-settings query diabaikan",
      (await rawReq(cli37.port,
        "/api/cli-tools/droid-settings?x=1", auth)).json,
      refDroid37(home37, true));
    check("opencode-settings query diabaikan",
      (await rawReq(cli37.port,
        "/api/cli-tools/opencode-settings?x=1", auth)).json,
      refOpencode37(home37, true));
    check("droid-settings CLI token",
      (await rawReq(cli37.port, "/api/cli-tools/droid-settings",
        { "x-9r-cli-token": CLI_TOKEN })).json,
      refDroid37(home37, true));
    check("opencode-settings CLI token",
      (await rawReq(cli37.port, "/api/cli-tools/opencode-settings",
        { "x-9r-cli-token": CLI_TOKEN })).json,
      refOpencode37(home37, true));
    for (const p of ["/api/cli-tools/droid-settings",
      "/api/cli-tools/opencode-settings"]) {
      const r = await rawReq(cli37.port, p);
      check(`${p} anon 401 + vary`,
        [r.status, r.json, r.headers.vary],
        [401, { error: "Unauthorized" }, "Origin"]);
    }
    setSettings({ requireLogin: false });
    check("droid/opencode requireLogin=false lokal 200 + origin asing 401",
      [(await rawReq(cli37.port, "/api/cli-tools/droid-settings",
         { host: `127.0.0.1:${cli37.port}` })).status,
       (await rawReq(cli37.port, "/api/cli-tools/opencode-settings",
         { host: `127.0.0.1:${cli37.port}` })).status,
       (await rawReq(cli37.port, "/api/cli-tools/droid-settings",
         { origin: "https://evil.example" })).status,
       (await rawReq(cli37.port, "/api/cli-tools/opencode-settings",
         { origin: "https://evil.example" })).status],
      [200, 200, 401, 401]);
    setSettings({ password: "$2a$hash" });

    // Droid: varian hasYurRouter dan tipe.
    for (const [label, body] of [
      ["customModels hilang", '{"theme":"dark"}'],
      ["customModels null", '{"customModels":null}'],
      ["customModels kosong", '{"customModels":[]}'],
      ["id lain", '{"customModels":[{"id":"custom:X"}]}'],
      ["id kosong", '{"customModels":[{"id":""}]}'],
      ["item primitif", '{"customModels":["abc",1,false]}'],
      ["short-circuit id cocok lalu null",
        '{"customModels":[{"id":"custom:YurRouter"},null]}'],
    ]) {
      write37(droidSettingsPath, body);
      const r = await rawReq(cli37.port, "/api/cli-tools/droid-settings", auth);
      check(`droid-settings ${label} sesuai referensi`,
        [r.status, r.json], [200, refDroid37(home37, true)]);
    }
    check("droid/opencode nol fallback kasus subset awal",
      fallbackHits, hitsCli37);
    for (const [label, body] of [
      ["customModels non-array", '{"customModels":"x"}'],
      ["elemen null", '{"customModels":[null]}'],
      ["id angka", '{"customModels":[{"id":5}]}'],
      ["id boolean", '{"customModels":[{"id":false}]}'],
      ["id objek", '{"customModels":[{"id":{}}]}'],
    ]) {
      write37(droidSettingsPath, body);
      const hits = fallbackHits;
      const r = await rawReq(cli37.port,
        "/api/cli-tools/droid-settings", auth);
      check(`droid-settings ${label} fallback Node`,
        [r.status, r.json?.fallback, fallbackHits],
        [200, true, hits + 1]);
    }
    write37(droidSettingsPath, "{rusak");
    check("droid-settings JSON rusak -> settings null",
      (await rawReq(cli37.port,
        "/api/cli-tools/droid-settings", auth)).json,
      refDroid37(home37, true));
    fs.rmSync(droidSettingsPath);
    check("droid-settings file hilang tapi which sukses -> installed",
      (await rawReq(cli37.port,
        "/api/cli-tools/droid-settings", auth)).json,
      refDroid37(home37, true));
    write37(droidSettingsPath, '"abc"');
    check("droid-settings settings primitif -> hasYurRouter false",
      (await rawReq(cli37.port,
        "/api/cli-tools/droid-settings", auth)).json,
      refDroid37(home37, true));
    write37(droidSettingsPath, DROID37_JSONC);

    // OpenCode: varian provider/models/activeModel/baseURL.
    for (const [label, body] of [
      ["urutan indeks models",
        '{"provider":{"yurrouter":{"models":{"10":1,"2":2,"b":3}}}}'],
      ["models string UTF-16",
        '{"provider":{"yurrouter":{"models":"a😀"}}}'],
      ["models array", '{"provider":{"yurrouter":{"models":["a","b"]}}}'],
      ["models null -> kosong",
        '{"provider":{"yurrouter":{"models":null}}}'],
      ["baseURL angka aman",
        '{"provider":{"yurrouter":{"options":{"baseURL":123}}}}'],
      ["baseURL objek urut",
        '{"provider":{"yurrouter":{"options":{"baseURL":{"b":1,"2":2,"a":3}}}}}'],
      ["baseURL kosong -> null",
        '{"provider":{"yurrouter":{"options":{"baseURL":""}}}}'],
      ["baseURL false -> null",
        '{"provider":{"yurrouter":{"options":{"baseURL":false}}}}'],
      ["yurrouter null -> default",
        '{"provider":{"yurrouter":null}}'],
      ["yurrouter false -> default",
        '{"provider":{"yurrouter":false}}'],
      ["yurrouter 0 -> default", '{"provider":{"yurrouter":0}}'],
      ["yurrouter array -> default",
        '{"provider":{"yurrouter":[]}}'],
      ["models angka -> kosong",
        '{"provider":{"yurrouter":{"models":5}}}'],
      ["models boolean -> kosong",
        '{"provider":{"yurrouter":{"models":true}}}'],
      ["provider string -> default", '{"provider":"x"}'],
      ["provider array -> default", '{"provider":[1,2]}'],
      ["activeModel prefix", '{"model":"yurrouter/a/b"}'],
      ["activeModel kosong -> null", '{"model":""}'],
      ["activeModel null -> null", '{"model":null}'],
      ["config array -> default", '[1,2]'],
    ]) {
      write37(opencodeConfigPath, body);
      const r = await rawReq(cli37.port,
        "/api/cli-tools/opencode-settings", auth);
      check(`opencode-settings ${label} sesuai referensi`,
        [r.status, r.json], [200, refOpencode37(home37, true)]);
    }
    for (const [label, body] of [
      ["activeModel angka", '{"model":42}'],
      ["activeModel nol", '{"model":0}'],
      ["activeModel boolean", '{"model":true}'],
      ["activeModel false", '{"model":false}'],
      ["activeModel objek", '{"model":{"x":1}}'],
      ["activeModel array", '{"model":["yurrouter/x"]}'],
    ]) {
      write37(opencodeConfigPath, body);
      const hits = fallbackHits;
      const r = await rawReq(cli37.port,
        "/api/cli-tools/opencode-settings", auth);
      check(`opencode-settings ${label} fallback Node`,
        [r.status, r.json?.fallback, fallbackHits],
        [200, true, hits + 1]);
    }
    write37(opencodeConfigPath, "{rusak");
    check("opencode-settings JSON rusak -> config null",
      (await rawReq(cli37.port,
        "/api/cli-tools/opencode-settings", auth)).json,
      refOpencode37(home37, true));
    fs.rmSync(opencodeConfigPath);
    check("opencode-settings file hilang tapi which sukses -> installed",
      (await rawReq(cli37.port,
        "/api/cli-tools/opencode-settings", auth)).json,
      refOpencode37(home37, true));
    write37(opencodeConfigPath, '"abc"');
    check("opencode-settings config primitif -> default",
      (await rawReq(cli37.port,
        "/api/cli-tools/opencode-settings", auth)).json,
      refOpencode37(home37, true));
    write37(opencodeConfigPath, OPENCODE37_JSONC);
    check("opencode-settings nol fallback tambahan sesudah kasus fallback",
      fallbackHits, hitsCli37 + 11);

    // Bentuk file di luar subset -> fallback Node, lalu pulih.
    const big37 = '{"pad":"' + "a".repeat(1024 * 1024) + '"}';
    for (const [label, target, route] of [
      ["droid settings", droidSettingsPath, "/api/cli-tools/droid-settings"],
      ["opencode config", opencodeConfigPath, "/api/cli-tools/opencode-settings"],
    ]) {
      write37(target, big37);
      {
        const hits = fallbackHits;
        const r = await rawReq(cli37.port, route, auth);
        check(`${label} >1MiB fallback Node`,
          [r.status, r.json?.fallback, fallbackHits],
          [200, true, hits + 1]);
      }
      write37(target, Buffer.concat([Buffer.from('{"x":"'),
        Buffer.from([0xff, 0xfe]), Buffer.from('"}')]));
      {
        const hits = fallbackHits;
        const r = await rawReq(cli37.port, route, auth);
        check(`${label} non-UTF8 fallback Node`,
          [r.status, r.json?.fallback, fallbackHits],
          [200, true, hits + 1]);
      }
      fs.rmSync(target);
      fs.mkdirSync(target, { recursive: true });
      {
        const hits = fallbackHits;
        const r = await rawReq(cli37.port, route, auth);
        check(`${label} direktori fallback Node`,
          [r.status, r.json?.fallback, fallbackHits],
          [200, true, hits + 1]);
      }
      fs.rmdirSync(target);
      for (const [labelNum, rawNum] of [
        ["1e999", '{"x":1e999}'],
        ["1.0", '{"x":1.0}'],
        ["1e20", '{"x":1e20}'],
        ["integer tak aman", '{"x":9007199254740992}'],
        ["surrogate tunggal", '{"x":"\\ud800"}'],
        ["kedalaman >100", `${"[".repeat(120)}0${"]".repeat(120)}`],
      ]) {
        write37(target, rawNum);
        {
          const hits = fallbackHits;
          const r = await rawReq(cli37.port, route, auth);
          check(`${label} ${labelNum} fallback Node`,
            [r.status, r.json?.fallback, fallbackHits],
            [200, true, hits + 1]);
        }
      }
      write37(target,
        target === droidSettingsPath ? DROID37_JSONC : OPENCODE37_JSONC);
    }
    check("droid-settings pulih sesudah fallback",
      (await rawReq(cli37.port,
        "/api/cli-tools/droid-settings", auth)).json,
      refDroid37(home37, true));
    check("opencode-settings pulih sesudah fallback",
      (await rawReq(cli37.port,
        "/api/cli-tools/opencode-settings", auth)).json,
      refOpencode37(home37, true));
  } finally { cli37.child.kill(); }

  // Tanpa binary di PATH: fs.access file menentukan.
  const cli37b = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: home37b, PATH: PATH37_NOT,
  });
  try {
    for (const [label, p, ref] of [
      ["droid", "/api/cli-tools/droid-settings", refDroid37],
      ["opencode", "/api/cli-tools/opencode-settings", refOpencode37],
    ]) {
      const notInstalled = await rawReq(cli37b.port, p, auth);
      check(`${label}-settings tidak terpasang persis referensi + urutan kunci`,
        [notInstalled.status, notInstalled.headers.vary,
         Object.keys(notInstalled.json || {}), notInstalled.json],
        [200, "Origin", ["installed", label === "droid" ? "settings" : "config", "message"],
         ref(home37b, false)]);
    }
    write37(path.join(home37b, ".factory", "settings.json"),
      DROID37_JSONC);
    write37(path.join(home37b, ".config", "opencode", "opencode.json"),
      OPENCODE37_JSONC);
    check("droid-settings tanpa which tapi file ada -> installed",
      (await rawReq(cli37b.port,
        "/api/cli-tools/droid-settings", auth)).json,
      refDroid37(home37b, false));
    check("opencode-settings tanpa which tapi file ada -> installed",
      (await rawReq(cli37b.port,
        "/api/cli-tools/opencode-settings", auth)).json,
      refOpencode37(home37b, false));
    fs.rmSync(path.join(home37b, ".factory", "settings.json"));
    fs.rmSync(path.join(home37b, ".config", "opencode", "opencode.json"));
    check("droid-settings file dihapus -> tidak terpasang lagi",
      (await rawReq(cli37b.port,
        "/api/cli-tools/droid-settings", auth)).json,
      refDroid37(home37b, false));
    check("opencode-settings file dihapus -> tidak terpasang lagi",
      (await rawReq(cli37b.port,
        "/api/cli-tools/opencode-settings", auth)).json,
      refOpencode37(home37b, false));
  } finally { cli37b.child.kill(); }

  // HOME relatif -> fallback Node.
  const cli37c = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: "relative-home37", PATH: PATH37_NOT,
  });
  try {
    for (const p of ["/api/cli-tools/droid-settings",
      "/api/cli-tools/opencode-settings"]) {
      const hits = fallbackHits;
      const r = await rawReq(cli37c.port, p, auth);
      check(`${p} HOME relatif fallback Node`,
        [r.status, r.json?.fallback, r.json?.url, fallbackHits],
        [200, true, p, hits + 1]);
    }
  } finally { cli37c.child.kill(); }

  // Method/varian/subpath fallback Node utuh (mutasi POST/DELETE tetap Node).
  const cli37d = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: home37, PATH: PATH37_INSTALLED,
  });
  try {
    for (const base of ["droid-settings", "opencode-settings"]) {
      for (const [label, method, p] of [
        ["POST method", "POST", `/api/cli-tools/${base}`],
        ["DELETE method", "DELETE", `/api/cli-tools/${base}`],
        ["PUT method", "PUT", `/api/cli-tools/${base}`],
        ["kapital", "GET", `/API/CLI-TOOLS/${base.toUpperCase()}`],
        ["trailing slash", "GET", `/api/cli-tools/${base}/`],
        ["subpath", "GET", `/api/cli-tools/${base}/extra`],
        ["persen-encode", "GET", base === "droid-settings"
          ? "/api/cli-tools/%64roid-settings"
          : "/api/cli-tools/%6fpencode-settings"],
      ]) {
        const hits = fallbackHits;
        const r = await rawReq(cli37d.port, p, auth, method);
        check(`${base} varian ${label} fallback Node`,
          [r.status, r.json?.fallback, r.json?.url, fallbackHits],
          [200, true, p, hits + 1]);
      }
      {
        const hits = fallbackHits;
        const r = await rawReq(cli37d.port,
          `/api/cli-tools/${base}`, auth, "HEAD");
        check(`${base} HEAD fallback Node`,
          [r.status, fallbackHits], [200, hits + 1]);
      }
      {
        const hits = fallbackHits;
        const buf = await new Promise((resolve, reject) => {
          const sock = net.connect(cli37d.port, "127.0.0.1", () => {
            sock.write(`GET /api/cli-tools/${base} HTTP/1.1\r\n` +
              "Host: 127.0.0.1\r\n" +
              `Cookie: ${auth.cookie}\r\nx-yur-public: 1\r\n` +
              "x-yur-public: 1\r\nConnection: close\r\n\r\n");
          });
          let data = "";
          const timer = setTimeout(() => {
            sock.destroy(); resolve(data);
          }, 5000);
          sock.on("data", (c) => data += c);
          sock.on("end", () => { clearTimeout(timer); resolve(data); });
          sock.on("error", (e) => { clearTimeout(timer); reject(e); });
        });
        check(`${base} header x-yur-public ganda fallback`,
          [buf.includes('"fallback":true'), fallbackHits],
          [true, hits + 1]);
      }
    }
  } finally { cli37d.child.kill(); }

  // Mode publik: kedua route 404 sebelum handler.
  const pub37 = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    YUR_PUBLIC_MODE: "1", HOME: home37, PATH: PATH37_INSTALLED,
  });
  try {
    const pubHeaders37 = { "x-yur-public": "1", ...auth };
    for (const p of ["/api/cli-tools/droid-settings",
      "/api/cli-tools/opencode-settings"]) {
      const r = await rawReq(pub37.port, p, pubHeaders37);
      check(`mode publik ${p} 37 404`,
        [r.status, r.json, r.headers.vary],
        [404, { error: "Not found" }, "Origin"]);
    }
  } finally { pub37.child.kill(); }
}

// ===== Batch API #38: cli-tools copilot-settings read-only =====
// GET /api/cli-tools/copilot-settings
// (HOME/.config/Code/User/chatLanguageModels.json; darwin
// HOME/Library/Application Support/Code/User/chatLanguageModels.json),
// JSONC trailing comma, selalu installed:true. Referensi route JS
// direplikasi persis; konstanta dikunci source assert.
{
  const net = await import("node:net");
  const repoRoot38 = path.resolve(here, "../../..");
  const copilotRouteSrc38 = fs.readFileSync(
    path.join(repoRoot38, "src/app/api/cli-tools/copilot-settings/route.js"), "utf8");
  check("batch38 source assert copilot settings",
    [copilotRouteSrc38.includes('return path.join(home, ".config", "Code", "User", "chatLanguageModels.json");'),
     copilotRouteSrc38.includes('return path.join(home, "Library", "Application Support", "Code", "User", "chatLanguageModels.json");'),
     copilotRouteSrc38.includes('const stripped = content.replace(/,(\\s*[}\\]])/g, "$1");'),
     copilotRouteSrc38.includes('return JSON.parse(stripped);'),
     copilotRouteSrc38.includes('return config.some((entry) => entry.name === "YurRouter");'),
     copilotRouteSrc38.includes('return config.find((entry) => entry.name === "YurRouter") || null;'),
     copilotRouteSrc38.includes('installed: true,'),
     copilotRouteSrc38.includes('currentModel: entry?.models?.[0]?.id || null,'),
     copilotRouteSrc38.includes('currentUrl: entry?.models?.[0]?.url || null,')],
    [true, true, true, true, true, true, true, true, true]);

  const PATH38 = "/usr/bin:/bin";
  const home38 = path.join(tmp, "home38");
  const copilotRel38 = process.platform === "darwin"
    ? ["Library", "Application Support", "Code", "User", "chatLanguageModels.json"]
    : [".config", "Code", "User", "chatLanguageModels.json"];
  const copilotPath38 = path.join(home38, ...copilotRel38);
  const write38 = (file, content) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  };
  const COPILOT38_JSONC = `[
  { "name": "Other", "models": [{ "id": "other-model", "url": "http://other" }], },
  {
    "10": "index-ten",
    "2": "index-two",
    "name": "YurRouter",
    "models": [
      { "id": "yurrouter/auto", "url": "http://localhost:20129/v1/chat/completions",
        "nested": { "b": 1, "2": 2, "a": 3 }, },
    ],
  },
]`;
  const readCopilotRef38 = (file) => {
    try {
      return JSON.parse(fs.readFileSync(file, "utf-8")
        .replace(/,(\s*[}\]])/g, "$1"));
    } catch { return null; }
  };
  const refCopilot38 = (home) => {
    const p = path.join(home, ...copilotRel38);
    const config = readCopilotRef38(p);
    const getYurRouterEntry = (cfg) => {
      if (!Array.isArray(cfg)) return null;
      return cfg.find((entry) => entry.name === "YurRouter") || null;
    };
    const entry = getYurRouterEntry(config);
    return {
      installed: true,
      config,
      hasYurRouter: (() => {
        if (!Array.isArray(config)) return false;
        return config.some((entry) => entry.name === "YurRouter");
      })(),
      configPath: p,
      currentModel: entry?.models?.[0]?.id || null,
      currentUrl: entry?.models?.[0]?.url || null,
    };
  };

  write38(copilotPath38, COPILOT38_JSONC);
  const cli38 = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: home38, PATH: PATH38,
  });
  try {
    const hitsCli38 = fallbackHits;
    const res38 = await rawReq(cli38.port,
      "/api/cli-tools/copilot-settings", auth);
    check("copilot-settings JSONC terpasang persis referensi + urutan kunci",
      [res38.status, res38.headers.vary,
       Object.keys(res38.json || {}), res38.json],
      [200, "Origin",
       ["installed", "config", "hasYurRouter", "configPath", "currentModel", "currentUrl"],
       refCopilot38(home38)]);
    check("copilot-settings nested urutan kunci JS",
      Object.keys(res38.json?.config?.[1] || {}),
      ["2", "10", "name", "models"]);
    check("copilot-settings query diabaikan",
      (await rawReq(cli38.port,
        "/api/cli-tools/copilot-settings?x=1", auth)).json,
      refCopilot38(home38));
    check("copilot-settings CLI token",
      (await rawReq(cli38.port, "/api/cli-tools/copilot-settings",
        { "x-9r-cli-token": CLI_TOKEN })).json,
      refCopilot38(home38));
    {
      const r = await rawReq(cli38.port, "/api/cli-tools/copilot-settings");
      check("copilot-settings anon 401 + vary",
        [r.status, r.json, r.headers.vary],
        [401, { error: "Unauthorized" }, "Origin"]);
    }
    setSettings({ requireLogin: false });
    check("copilot-settings requireLogin=false lokal 200 + origin asing 401",
      [(await rawReq(cli38.port, "/api/cli-tools/copilot-settings",
         { host: `127.0.0.1:${cli38.port}` })).status,
       (await rawReq(cli38.port, "/api/cli-tools/copilot-settings",
         { origin: "https://evil.example" })).status],
      [200, 401]);
    setSettings({ password: "$2a$hash" });

    // Varian isi yang tetap dijawab Rust (tanpa fallback).
    for (const [label, body] of [
      ["array kosong", "[]"],
      ["objek bukan array", '{"name":"YurRouter"}'],
      ["string", '"abc"'],
      ["null", "null"],
      ["YurRouter tanpa models", '[{"name":"YurRouter"}]'],
      ["models array kosong", '[{"name":"YurRouter","models":[]}]'],
      ["models array elemen non-objek", '[{"name":"YurRouter","models":["x",1]}]'],
      ["id dan url falsy", '[{"name":"YurRouter","models":[{"id":"","url":false}]}]'],
      ["id dan url null", '[{"name":"YurRouter","models":[{"id":null,"url":0}]}]'],
      ["models objek kunci 0",
        '[{"name":"YurRouter","models":{"0":{"id":"m0","url":"u0"}}}]'],
      ["id truthy non-string",
        '[{"name":"YurRouter","models":[{"id":42,"url":true}]}]'],
      ["elemen primitif sebelum cocok",
        '["x",1,false,{"name":"YurRouter","models":[{"id":"m1"}]}]'],
      ["entri cocok lalu null (short-circuit)",
        '[{"name":"YurRouter","models":[{"id":"m2"}]},null]'],
      ["nama lain semua", '[{"name":"Other"},{"name":"yurrouter"}]'],
      ["name null", '[{"name":null}]'],
      ["name angka", '[{"name":42}]'],
      ["models string", '[{"name":"YurRouter","models":"abc"}]'],
      ["models angka", '[{"name":"YurRouter","models":5}]'],
      ["models boolean", '[{"name":"YurRouter","models":true}]'],
    ]) {
      write38(copilotPath38, body);
      const r = await rawReq(cli38.port, "/api/cli-tools/copilot-settings", auth);
      check(`copilot-settings ${label} sesuai referensi`,
        [r.status, r.json], [200, refCopilot38(home38)]);
    }
    check("copilot-settings nol fallback kasus subset awal",
      fallbackHits, hitsCli38);

    // JSON rusak -> config null (bukan fallback).
    write38(copilotPath38, "{rusak");
    check("copilot-settings JSON rusak -> config null",
      [await rawReq(cli38.port, "/api/cli-tools/copilot-settings", auth)
        .then(r => r.status), fallbackHits],
      [200, hitsCli38]);
    // File hilang -> config null, installed tetap true.
    fs.rmSync(copilotPath38);
    {
      const r = await rawReq(cli38.port, "/api/cli-tools/copilot-settings", auth);
      check("copilot-settings file hilang -> config null installed true",
        [r.status, r.json], [200, refCopilot38(home38)]);
    }

    // Kasus di luar subset pasti -> fallback Node utuh.
    for (const [label, rawBody] of [
      ["elemen null saja", '[null]'],
      ["elemen null sebelum cocok", '[null,{"name":"YurRouter"}]'],
      ["elemen null setelah non-cocok", '[{"name":"Other"},null]'],
      ["1e999", '[{"name":"YurRouter","x":1e999}]'],
      ["1.0", '[{"name":"YurRouter","x":1.0}]'],
      ["1e20", '[{"name":"YurRouter","x":1e20}]'],
      ["integer tak aman", '[{"name":"YurRouter","x":9007199254740992}]'],
      ["surrogate tunggal", '[{"name":"YurRouter","x":"\\ud800"}]'],
      ["kedalaman >100", `${"[".repeat(120)}0${"]".repeat(120)}`],
    ]) {
      write38(copilotPath38, rawBody);
      const hits = fallbackHits;
      const r = await rawReq(cli38.port, "/api/cli-tools/copilot-settings", auth);
      check(`copilot-settings ${label} fallback Node`,
        [r.status, r.json?.fallback, fallbackHits],
        [200, true, hits + 1]);
    }
    write38(copilotPath38, COPILOT38_JSONC);
    check("copilot-settings pulih sesudah fallback",
      (await rawReq(cli38.port, "/api/cli-tools/copilot-settings", auth)).json,
      refCopilot38(home38));

    // File >1 MiB -> fallback.
    write38(copilotPath38, " ".repeat(1024 * 1024 + 10));
    {
      const hits = fallbackHits;
      const r = await rawReq(cli38.port, "/api/cli-tools/copilot-settings", auth);
      check("copilot-settings file >1 MiB fallback Node",
        [r.status, r.json?.fallback, fallbackHits],
        [200, true, hits + 1]);
    }
    // Non-UTF8 -> fallback.
    fs.writeFileSync(copilotPath38, Buffer.from([0xff, 0xfe, 0x00]));
    {
      const hits = fallbackHits;
      const r = await rawReq(cli38.port, "/api/cli-tools/copilot-settings", auth);
      check("copilot-settings non-UTF8 fallback Node",
        [r.status, r.json?.fallback, fallbackHits],
        [200, true, hits + 1]);
    }
    // Direktori di path config -> fallback.
    fs.rmSync(copilotPath38);
    fs.mkdirSync(copilotPath38, { recursive: true });
    {
      const hits = fallbackHits;
      const r = await rawReq(cli38.port, "/api/cli-tools/copilot-settings", auth);
      check("copilot-settings direktori fallback Node",
        [r.status, r.json?.fallback, fallbackHits],
        [200, true, hits + 1]);
    }
    fs.rmdirSync(copilotPath38);
    write38(copilotPath38, COPILOT38_JSONC);
  } finally { cli38.child.kill(); }

  // HOME relatif -> fallback Node.
  const cli38b = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: "relative-home38", PATH: PATH38,
  });
  try {
    const hits = fallbackHits;
    const r = await rawReq(cli38b.port,
      "/api/cli-tools/copilot-settings", auth);
    check("/api/cli-tools/copilot-settings HOME relatif fallback Node",
      [r.status, r.json?.fallback, r.json?.url, fallbackHits],
      [200, true, "/api/cli-tools/copilot-settings", hits + 1]);
  } finally { cli38b.child.kill(); }

  // Method/varian/subpath fallback Node utuh (mutasi POST/DELETE tetap Node).
  const cli38c = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: home38, PATH: PATH38,
  });
  try {
    for (const [label, method, p] of [
      ["POST method", "POST", "/api/cli-tools/copilot-settings"],
      ["DELETE method", "DELETE", "/api/cli-tools/copilot-settings"],
      ["PUT method", "PUT", "/api/cli-tools/copilot-settings"],
      ["kapital", "GET", "/API/CLI-TOOLS/COPILOT-SETTINGS"],
      ["trailing slash", "GET", "/api/cli-tools/copilot-settings/"],
      ["subpath", "GET", "/api/cli-tools/copilot-settings/extra"],
      ["persen-encode", "GET", "/api/cli-tools/%63opilot-settings"],
    ]) {
      const hits = fallbackHits;
      const r = await rawReq(cli38c.port, p, auth, method);
      check(`copilot-settings varian ${label} fallback Node`,
        [r.status, r.json?.fallback, r.json?.url, fallbackHits],
        [200, true, p, hits + 1]);
    }
    {
      const hits = fallbackHits;
      const r = await rawReq(cli38c.port,
        "/api/cli-tools/copilot-settings", auth, "HEAD");
      check("copilot-settings HEAD fallback Node",
        [r.status, fallbackHits], [200, hits + 1]);
    }
    {
      const hits = fallbackHits;
      const buf = await new Promise((resolve, reject) => {
        const sock = net.connect(cli38c.port, "127.0.0.1", () => {
          sock.write("GET /api/cli-tools/copilot-settings HTTP/1.1\r\n" +
            "Host: 127.0.0.1\r\n" +
            `Cookie: ${auth.cookie}\r\nx-yur-public: 1\r\n` +
            "x-yur-public: 1\r\nConnection: close\r\n\r\n");
        });
        let data = "";
        const timer = setTimeout(() => {
          sock.destroy(); resolve(data);
        }, 5000);
        sock.on("data", (c) => data += c);
        sock.on("end", () => { clearTimeout(timer); resolve(data); });
        sock.on("error", (e) => { clearTimeout(timer); reject(e); });
      });
      check("copilot-settings header x-yur-public ganda fallback",
        [buf.includes('"fallback":true'), fallbackHits],
        [true, hits + 1]);
    }
  } finally { cli38c.child.kill(); }

  // Mode publik: route 404 sebelum handler.
  const pub38 = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    YUR_PUBLIC_MODE: "1", HOME: home38, PATH: PATH38,
  });
  try {
    const pubHeaders38 = { "x-yur-public": "1", ...auth };
    const r = await rawReq(pub38.port,
      "/api/cli-tools/copilot-settings", pubHeaders38);
    check("mode publik /api/cli-tools/copilot-settings 38 404",
      [r.status, r.json, r.headers.vary],
      [404, { error: "Not found" }, "Origin"]);
  } finally { pub38.child.kill(); }
}

// ===== Batch API #39: cli-tools omp-settings + smelt-settings read-only =====
// GET /api/cli-tools/omp-settings (HOME/.omp/agent/models.yml, which omp /
// agent.db / models.yml) + GET /api/cli-tools/smelt-settings
// (HOME/.smelt/config.json JSON polos, which smelt / file). Referensi route JS
// direplikasi persis; konstanta dikunci source assert.
{
  const net = await import("node:net");
  const repoRoot39 = path.resolve(here, "../../..");
  const ompRouteSrc39 = fs.readFileSync(
    path.join(repoRoot39, "src/app/api/cli-tools/omp-settings/route.js"), "utf8");
  const smeltRouteSrc39 = fs.readFileSync(
    path.join(repoRoot39, "src/app/api/cli-tools/smelt-settings/route.js"), "utf8");
  check("batch39 source assert omp settings",
    [ompRouteSrc39.includes('const getOmpDir = () => path.join(os.homedir(), ".omp", "agent");'),
     ompRouteSrc39.includes('const getOmpDbPath = () => path.join(getOmpDir(), "agent.db");'),
     ompRouteSrc39.includes('const getOmpModelsYmlPath = () => path.join(getOmpDir(), "models.yml");'),
     ompRouteSrc39.includes('message: "Oh My Pi is not installed",'),
     ompRouteSrc39.includes('return content.includes("yurrouter:") || content.includes("localhost:20129");'),
     ompRouteSrc39.includes('configPath: getOmpModelsYmlPath(),'),
     ompRouteSrc39.includes('installed: true,')],
    [true, true, true, true, true, true, true]);
  check("batch39 source assert smelt settings",
    [smeltRouteSrc39.includes('const getSmeltConfigPath = () => path.join(os.homedir(), ".smelt", "config.json");'),
     smeltRouteSrc39.includes('message: "Smelt CLI is not installed",'),
     smeltRouteSrc39.includes('const content = await fs.readFile(getSmeltConfigPath(), "utf-8");'),
     smeltRouteSrc39.includes('return JSON.parse(content);'),
     smeltRouteSrc39.includes('settings._managedBy === "yurrouter" ||'),
     smeltRouteSrc39.includes('(typeof settings.baseUrl === "string" && settings.baseUrl.length > 0 && settings.baseUrl.includes("20129"))'),
     smeltRouteSrc39.includes('hasYurRouter: hasYurRouterConfig(config),'),
     smeltRouteSrc39.includes('configPath: getSmeltConfigPath(),')],
    [true, true, true, true, true, true, true, true]);

  const binFake39 = path.join(tmp, "bin39-fake");
  const binEmpty39 = path.join(tmp, "bin39-empty");
  fs.mkdirSync(binFake39, { recursive: true });
  fs.mkdirSync(binEmpty39, { recursive: true });
  for (const name of ["omp", "smelt"]) {
    fs.writeFileSync(path.join(binFake39, name),
      "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  }
  const PATH39_INSTALLED = `${binFake39}:/usr/bin:/bin`;
  const PATH39_NOT = `${binEmpty39}:/usr/bin:/bin`;
  const home39 = path.join(tmp, "home39");
  const home39b = path.join(tmp, "home39b");
  const write39 = (file, content) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  };
  const ompYml39 = path.join(home39, ".omp", "agent", "models.yml");
  const smeltPath39 = path.join(home39, ".smelt", "config.json");

  const refOmp39 = (home, whichOk) => {
    const dir = path.join(home, ".omp", "agent");
    const dbp = path.join(dir, "agent.db");
    const ymlp = path.join(dir, "models.yml");
    let installed = whichOk;
    if (!installed) {
      try { fs.accessSync(dbp); installed = true; }
      catch {
        try { fs.accessSync(ymlp); installed = true; }
        catch { installed = false; }
      }
    }
    if (!installed) {
      return { installed: false, config: null, message: "Oh My Pi is not installed" };
    }
    let content = "";
    try { content = fs.readFileSync(ymlp, "utf-8"); } catch { content = ""; }
    const hasYurRouter = (() => {
      if (!content) return false;
      return content.includes("yurrouter:") || content.includes("localhost:20129");
    })();
    return { installed: true, hasYurRouter, configPath: ymlp };
  };
  const refSmelt39 = (home, whichOk) => {
    const cp = path.join(home, ".smelt", "config.json");
    let installed = whichOk;
    if (!installed) {
      try { fs.accessSync(cp); installed = true; }
      catch { installed = false; }
    }
    if (!installed) {
      return { installed: false, config: null, message: "Smelt CLI is not installed" };
    }
    let config = null;
    try { config = JSON.parse(fs.readFileSync(cp, "utf-8")); }
    catch { config = null; }
    const hasYurRouter = (() => {
      if (!config) return false;
      return config._managedBy === "yurrouter" ||
        (typeof config.baseUrl === "string" && config.baseUrl.length > 0 &&
         config.baseUrl.includes("20129"));
    })();
    return { installed: true, config, hasYurRouter, configPath: cp };
  };

  const OMP39_YML = "providers:\n  yurrouter:\n    baseUrl: http://localhost:20129/v1\n  other:\n    baseUrl: http://example.invalid/v1\n";
  const SMELT39_JSON = '{"10":"ten","2":"two","_managedBy":"other","baseUrl":"http://localhost:20129/v1","nested":{"b":1,"2":2,"a":3}}';
  write39(ompYml39, OMP39_YML);
  write39(smeltPath39, SMELT39_JSON);

  const cli39 = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: home39, PATH: PATH39_INSTALLED,
  });
  const h39Omp = "/api/cli-tools/omp-settings";
  const h39Smelt = "/api/cli-tools/smelt-settings";
  try {
    const hitsCli39 = fallbackHits;
    const resOmp = await rawReq(cli39.port, h39Omp, auth);
    check("omp-settings terpasang persis referensi + urutan kunci",
      [resOmp.status, resOmp.headers.vary,
       Object.keys(resOmp.json || {}), resOmp.json],
      [200, "Origin", ["installed", "hasYurRouter", "configPath"],
       refOmp39(home39, true)]);
    const resSmelt = await rawReq(cli39.port, h39Smelt, auth);
    check("smelt-settings terpasang persis referensi + urutan kunci",
      [resSmelt.status, resSmelt.headers.vary,
       Object.keys(resSmelt.json || {}), resSmelt.json],
      [200, "Origin", ["installed", "config", "hasYurRouter", "configPath"],
       refSmelt39(home39, true)]);
    check("smelt-settings urutan kunci config + nested JS",
      [Object.keys(resSmelt.json?.config || {}),
       Object.keys(resSmelt.json?.config?.nested || {})],
      [["2", "10", "_managedBy", "baseUrl", "nested"],
       ["2", "b", "a"]]);
    check("omp-settings query diabaikan",
      (await rawReq(cli39.port, `${h39Omp}?x=1`, auth)).json,
      refOmp39(home39, true));
    check("smelt-settings query diabaikan",
      (await rawReq(cli39.port, `${h39Smelt}?x=1`, auth)).json,
      refSmelt39(home39, true));
    check("omp-settings CLI token",
      (await rawReq(cli39.port, h39Omp,
        { "x-9r-cli-token": CLI_TOKEN })).json,
      refOmp39(home39, true));
    check("smelt-settings CLI token",
      (await rawReq(cli39.port, h39Smelt,
        { "x-9r-cli-token": CLI_TOKEN })).json,
      refSmelt39(home39, true));
    for (const [label, p, ref] of [
      ["omp", h39Omp, refOmp39], ["smelt", h39Smelt, refSmelt39],
    ]) {
      const r = await rawReq(cli39.port, p);
      check(`${label}-settings anon 401 + vary`,
        [r.status, r.json, r.headers.vary],
        [401, { error: "Unauthorized" }, "Origin"]);
    }
    setSettings({ requireLogin: false });
    check("omp/smelt requireLogin=false lokal 200 + origin asing 401",
      [(await rawReq(cli39.port, h39Omp,
         { host: `127.0.0.1:${cli39.port}` })).status,
       (await rawReq(cli39.port, h39Omp,
         { origin: "https://evil.example" })).status,
       (await rawReq(cli39.port, h39Smelt,
         { host: `127.0.0.1:${cli39.port}` })).status,
       (await rawReq(cli39.port, h39Smelt,
         { origin: "https://evil.example" })).status],
      [200, 401, 200, 401]);
    setSettings({ password: "$2a$hash" });

    // Varian isi OMP models.yml yang tetap dijawab Rust.
    for (const [label, body] of [
      ["yurrouter: saja", "providers:\n  yurrouter:\n    baseUrl: http://x/v1\n"],
      ["localhost:20129 saja", "url: http://localhost:20129/v1\n"],
      ["tanpa keyword", "providers:\n  openai:\n    baseUrl: http://example.invalid/v1\n"],
      ["case beda", "providers:\n  YurRouter:\n    url: http://LOCALHOST:20129\n"],
      ["kosong", ""],
    ]) {
      write39(ompYml39, body);
      const r = await rawReq(cli39.port, h39Omp, auth);
      check(`omp-settings ${label} sesuai referensi`,
        [r.status, r.json], [200, refOmp39(home39, true)]);
    }
    fs.rmSync(ompYml39);
    check("omp-settings models.yml hilang (which sukses) sesuai referensi",
      (await rawReq(cli39.port, h39Omp, auth)).json,
      refOmp39(home39, true));

    // Varian isi Smelt config.json yang tetap dijawab Rust.
    for (const [label, body] of [
      ["_managedBy yurrouter", '{"_managedBy":"yurrouter"}'],
      ["_managedBy case beda", '{"_managedBy":"YurRouter","baseUrl":"x"}'],
      ["baseUrl angka", '{"baseUrl":20129}'],
      ["baseUrl kosong", '{"baseUrl":""}'],
      ["baseUrl 20128", '{"baseUrl":"http://localhost:20128/v1"}'],
      ["baseUrl 20129", '{"baseUrl":"http://localhost:20129/v1"}'],
      ["float aman 1e21", '{"x":1e21}'],
      ["array", "[1,2]"],
      ["string", '"abc"'],
      ["angka", "5"],
      ["boolean", "true"],
      ["null", "null"],
      ["trailing comma", '{"_managedBy":"yurrouter",}'],
      ["rusak", "{rusak"],
      ["kosong", ""],
    ]) {
      write39(smeltPath39, body);
      const r = await rawReq(cli39.port, h39Smelt, auth);
      check(`smelt-settings ${label} sesuai referensi`,
        [r.status, r.json], [200, refSmelt39(home39, true)]);
    }
    fs.rmSync(smeltPath39);
    check("smelt-settings config hilang (which sukses) sesuai referensi",
      (await rawReq(cli39.port, h39Smelt, auth)).json,
      refSmelt39(home39, true));

    check("omp/smelt nol fallback kasus subset awal",
      fallbackHits, hitsCli39);

    // Fallback OMP: file >1 MiB, non-UTF8, direktori.
    write39(ompYml39, " ".repeat(1024 * 1024 + 10));
    {
      const hits = fallbackHits;
      const r = await rawReq(cli39.port, h39Omp, auth);
      check("omp-settings file >1 MiB fallback Node",
        [r.status, r.json?.fallback, fallbackHits],
        [200, true, hits + 1]);
    }
    fs.writeFileSync(ompYml39, Buffer.from([0xff, 0xfe, 0x00]));
    {
      const hits = fallbackHits;
      const r = await rawReq(cli39.port, h39Omp, auth);
      check("omp-settings non-UTF8 fallback Node",
        [r.status, r.json?.fallback, fallbackHits],
        [200, true, hits + 1]);
    }
    fs.rmSync(ompYml39);
    fs.mkdirSync(ompYml39, { recursive: true });
    {
      const hits = fallbackHits;
      const r = await rawReq(cli39.port, h39Omp, auth);
      check("omp-settings direktori fallback Node",
        [r.status, r.json?.fallback, fallbackHits],
        [200, true, hits + 1]);
    }
    fs.rmdirSync(ompYml39);
    write39(ompYml39, OMP39_YML);

    // Fallback Smelt: angka/eksponen/integer tak aman/surrogate/kedalaman/
    // >1 MiB/non-UTF8/direktori.
    for (const [label, body] of [
      ["1e999", '[{"x":1e999}]'],
      ["9e308", '{"_managedBy":"yurrouter","x":9e308}'],
      ["integer 310 digit", `{"x":${"9".repeat(310)}}`],
      ["1.0", '{"x":1.0}'],
      ["1e20", '{"x":1e20}'],
      ["-0", '{"x":-0}'],
      ["integer tak aman", '{"x":9007199254740992}'],
      ["surrogate tunggal", '{"x":"\\ud800"}'],
      ["kedalaman >100", `${"[".repeat(120)}0${"]".repeat(120)}`],
    ]) {
      write39(smeltPath39, body);
      const hits = fallbackHits;
      const r = await rawReq(cli39.port, h39Smelt, auth);
      check(`smelt-settings ${label} fallback Node`,
        [r.status, r.json?.fallback, fallbackHits],
        [200, true, hits + 1]);
    }
    write39(smeltPath39, " ".repeat(1024 * 1024 + 10));
    {
      const hits = fallbackHits;
      const r = await rawReq(cli39.port, h39Smelt, auth);
      check("smelt-settings file >1 MiB fallback Node",
        [r.status, r.json?.fallback, fallbackHits],
        [200, true, hits + 1]);
    }
    fs.writeFileSync(smeltPath39, Buffer.from([0xff, 0xfe, 0x00]));
    {
      const hits = fallbackHits;
      const r = await rawReq(cli39.port, h39Smelt, auth);
      check("smelt-settings non-UTF8 fallback Node",
        [r.status, r.json?.fallback, fallbackHits],
        [200, true, hits + 1]);
    }
    fs.rmSync(smeltPath39);
    fs.mkdirSync(smeltPath39, { recursive: true });
    {
      const hits = fallbackHits;
      const r = await rawReq(cli39.port, h39Smelt, auth);
      check("smelt-settings direktori fallback Node",
        [r.status, r.json?.fallback, fallbackHits],
        [200, true, hits + 1]);
    }
    fs.rmdirSync(smeltPath39);
    write39(smeltPath39, SMELT39_JSON);
    check("omp-settings pulih sesudah fallback",
      (await rawReq(cli39.port, h39Omp, auth)).json,
      refOmp39(home39, true));
    check("smelt-settings pulih sesudah fallback",
      (await rawReq(cli39.port, h39Smelt, auth)).json,
      refSmelt39(home39, true));
  } finally { cli39.child.kill(); }

  // Tanpa binary di PATH: fs.access file menentukan.
  const cli39b = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: home39b, PATH: PATH39_NOT,
  });
  try {
    for (const [label, p, ref, keys] of [
      ["omp", h39Omp, refOmp39, ["installed", "config", "message"]],
      ["smelt", h39Smelt, refSmelt39, ["installed", "config", "message"]],
    ]) {
      const r = await rawReq(cli39b.port, p, auth);
      check(`${label}-settings tidak terpasang persis referensi + urutan kunci`,
        [r.status, r.headers.vary, Object.keys(r.json || {}), r.json],
        [200, "Origin", keys, ref(home39b, false)]);
    }
    // agent.db saja -> OMP terpasang; models.yml hilang -> hasYurRouter false.
    const ompDb39b = path.join(home39b, ".omp", "agent", "agent.db");
    write39(ompDb39b, "");
    check("omp-settings agent.db saja -> terpasang",
      (await rawReq(cli39b.port, h39Omp, auth)).json,
      refOmp39(home39b, false));
    fs.rmSync(ompDb39b);
    write39(path.join(home39b, ".omp", "agent", "models.yml"), OMP39_YML);
    check("omp-settings models.yml saja -> terpasang",
      (await rawReq(cli39b.port, h39Omp, auth)).json,
      refOmp39(home39b, false));
    write39(path.join(home39b, ".smelt", "config.json"), SMELT39_JSON);
    check("smelt-settings config.json saja -> terpasang",
      (await rawReq(cli39b.port, h39Smelt, auth)).json,
      refSmelt39(home39b, false));
    fs.rmSync(path.join(home39b, ".omp", "agent", "models.yml"));
    fs.rmSync(path.join(home39b, ".smelt", "config.json"));
    check("omp-settings file dihapus -> tidak terpasang lagi",
      (await rawReq(cli39b.port, h39Omp, auth)).json,
      refOmp39(home39b, false));
    check("smelt-settings file dihapus -> tidak terpasang lagi",
      (await rawReq(cli39b.port, h39Smelt, auth)).json,
      refSmelt39(home39b, false));
  } finally { cli39b.child.kill(); }

  // HOME relatif -> fallback Node.
  const cli39c = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: "relative-home39", PATH: PATH39_NOT,
  });
  try {
    for (const p of [h39Omp, h39Smelt]) {
      const hits = fallbackHits;
      const r = await rawReq(cli39c.port, p, auth);
      check(`${p} HOME relatif fallback Node`,
        [r.status, r.json?.fallback, r.json?.url, fallbackHits],
        [200, true, p, hits + 1]);
    }
  } finally { cli39c.child.kill(); }

  // Method/varian/subpath fallback Node utuh (mutasi POST/DELETE tetap Node).
  const cli39d = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: home39, PATH: PATH39_INSTALLED,
  });
  try {
    for (const base of ["omp-settings", "smelt-settings"]) {
      for (const [label, method, p] of [
        ["POST method", "POST", `/api/cli-tools/${base}`],
        ["DELETE method", "DELETE", `/api/cli-tools/${base}`],
        ["PUT method", "PUT", `/api/cli-tools/${base}`],
        ["kapital", "GET", `/API/CLI-TOOLS/${base.toUpperCase()}`],
        ["trailing slash", "GET", `/api/cli-tools/${base}/`],
        ["subpath", "GET", `/api/cli-tools/${base}/extra`],
        ["persen-encode", "GET", base === "omp-settings"
          ? "/api/cli-tools/%6fmp-settings"
          : "/api/cli-tools/%73melt-settings"],
      ]) {
        const hits = fallbackHits;
        const r = await rawReq(cli39d.port, p, auth, method);
        check(`${base} varian ${label} fallback Node`,
          [r.status, r.json?.fallback, r.json?.url, fallbackHits],
          [200, true, p, hits + 1]);
      }
      {
        const hits = fallbackHits;
        const r = await rawReq(cli39d.port,
          `/api/cli-tools/${base}`, auth, "HEAD");
        check(`${base} HEAD fallback Node`,
          [r.status, fallbackHits], [200, hits + 1]);
      }
      {
        const hits = fallbackHits;
        const buf = await new Promise((resolve, reject) => {
          const sock = net.connect(cli39d.port, "127.0.0.1", () => {
            sock.write(`GET /api/cli-tools/${base} HTTP/1.1\r\n` +
              "Host: 127.0.0.1\r\n" +
              `Cookie: ${auth.cookie}\r\nx-yur-public: 1\r\n` +
              "x-yur-public: 1\r\nConnection: close\r\n\r\n");
          });
          let data = "";
          const timer = setTimeout(() => {
            sock.destroy(); resolve(data);
          }, 5000);
          sock.on("data", (c) => data += c);
          sock.on("end", () => { clearTimeout(timer); resolve(data); });
          sock.on("error", (e) => { clearTimeout(timer); reject(e); });
        });
        check(`${base} header x-yur-public ganda fallback`,
          [buf.includes('"fallback":true'), fallbackHits],
          [true, hits + 1]);
      }
    }
  } finally { cli39d.child.kill(); }

  // Mode publik: kedua route 404 sebelum handler.
  const pub39 = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    YUR_PUBLIC_MODE: "1", HOME: home39, PATH: PATH39_INSTALLED,
  });
  try {
    const pubHeaders39 = { "x-yur-public": "1", ...auth };
    for (const p of [h39Omp, h39Smelt]) {
      const r = await rawReq(pub39.port, p, pubHeaders39);
      check(`mode publik ${p} 39 404`,
        [r.status, r.json, r.headers.vary],
        [404, { error: "Not found" }, "Origin"]);
    }
  } finally { pub39.child.kill(); }
}


// ===== Batch API #40: cli-tools crush-settings + pi-settings read-only =====
// GET /api/cli-tools/crush-settings (($XDG_CONFIG_HOME || HOME/.config)/
// crush/crush.json JSON polos) + GET /api/cli-tools/pi-settings
// (HOME/.pi/agent/models.json fallback HOME/.pi/models.json JSON polos).
// Referensi route JS direplikasi persis; konstanta dikunci source assert.
{
  const net = await import("node:net");
  const repoRoot40 = path.resolve(here, "../../..");
  const crushRouteSrc40 = fs.readFileSync(
    path.join(repoRoot40, "src/app/api/cli-tools/crush-settings/route.js"), "utf8");
  const piRouteSrc40 = fs.readFileSync(
    path.join(repoRoot40, "src/app/api/cli-tools/pi-settings/route.js"), "utf8");
  check("batch40 source assert crush settings",
    [crushRouteSrc40.includes('const getCrushConfigPath = () => {'),
     crushRouteSrc40.includes('const configDir = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");'),
     crushRouteSrc40.includes('message: "Crush CLI is not installed",'),
     crushRouteSrc40.includes('return JSON.parse(content);'),
     crushRouteSrc40.includes('const p = settings.providers["yurrouter"];'),
     crushRouteSrc40.includes('if (p && p.base_url) return true;'),
     crushRouteSrc40.includes('if (prov.base_url && prov.base_url.includes("20129")) return true;'),
     crushRouteSrc40.includes('hasYurRouter: hasYurRouterConfig(config),'),
     crushRouteSrc40.includes('configPath: getCrushConfigPath(),')],
    [true, true, true, true, true, true, true, true, true]);
  check("batch40 source assert pi settings",
    [piRouteSrc40.includes('const agentPath = path.join(os.homedir(), ".pi", "agent", "models.json");'),
     piRouteSrc40.includes('const rootPath = path.join(os.homedir(), ".pi", "models.json");'),
     piRouteSrc40.includes('message: "Pi CLI is not installed",'),
     piRouteSrc40.includes('return JSON.parse(content);'),
     piRouteSrc40.includes('const p = settings.providers["yurrouter"];'),
     piRouteSrc40.includes('if (p && p.baseUrl) return true;'),
     piRouteSrc40.includes('if (prov.baseUrl && prov.baseUrl.includes("20129")) return true;'),
     piRouteSrc40.includes('const config = await readConfig();'),
     piRouteSrc40.includes('const configPath = await resolveModelsJsonPath();'),
     piRouteSrc40.includes('hasYurRouter: hasYurRouterConfig(config),'),
     piRouteSrc40.includes('configPath,')],
    [true, true, true, true, true, true, true, true, true, true, true]);

  const binFake40 = path.join(tmp, "bin40-fake");
  const binEmpty40 = path.join(tmp, "bin40-empty");
  fs.mkdirSync(binFake40, { recursive: true });
  fs.mkdirSync(binEmpty40, { recursive: true });
  for (const name of ["crush", "pi"]) {
    fs.writeFileSync(path.join(binFake40, name),
      "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  }
  const PATH40_INSTALLED = `${binFake40}:/usr/bin:/bin`;
  const PATH40_NOT = `${binEmpty40}:/usr/bin:/bin`;
  const home40 = path.join(tmp, "home40");
  const xdg40 = path.join(home40, "xdg");
  const home40b = path.join(tmp, "home40b");
  const xdg40b = path.join(home40b, "xdg");
  const home40c = path.join(tmp, "home40c");
  const write40 = (file, content) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  };
  const crushPath40 = path.join(xdg40, "crush", "crush.json");
  const crushDefaultPath40 = path.join(home40, ".config", "crush", "crush.json");
  const piAgent40 = path.join(home40, ".pi", "agent", "models.json");
  const piRoot40 = path.join(home40, ".pi", "models.json");

  const refHasYur40 = (config, baseKey) => {
    if (!config || !config.providers) return false;
    const p = config.providers["yurrouter"];
    if (p && p[baseKey]) return true;
    for (const prov of Object.values(config.providers)) {
      if (prov[baseKey] && prov[baseKey].includes("20129")) return true;
    }
    return false;
  };
  const refCrush40 = (home, whichOk, xdg) => {
    const configDir = xdg || path.join(home, ".config");
    const cp = path.join(configDir, "crush", "crush.json");
    let installed = whichOk;
    if (!installed) {
      try { fs.accessSync(cp); installed = true; } catch { installed = false; }
    }
    if (!installed) {
      return { installed: false, config: null, message: "Crush CLI is not installed" };
    }
    let config = null;
    try { config = JSON.parse(fs.readFileSync(cp, "utf-8")); } catch { config = null; }
    return {
      installed: true, config, hasYurRouter: refHasYur40(config, "base_url"),
      configPath: cp,
    };
  };
  const refPi40 = (home, whichOk) => {
    const agent = path.join(home, ".pi", "agent", "models.json");
    const root = path.join(home, ".pi", "models.json");
    const resolve = () => {
      try { fs.accessSync(agent); return agent; } catch {
        try { fs.accessSync(root); return root; } catch { return agent; }
      }
    };
    let installed = whichOk;
    if (!installed) {
      try { fs.accessSync(agent); installed = true; } catch {
        try { fs.accessSync(root); installed = true; } catch { installed = false; }
      }
    }
    if (!installed) {
      return { installed: false, config: null, message: "Pi CLI is not installed" };
    }
    let config = null;
    try { config = JSON.parse(fs.readFileSync(resolve(), "utf-8")); } catch { config = null; }
    const configPath = resolve();
    return {
      installed: true, config, hasYurRouter: refHasYur40(config, "baseUrl"),
      configPath,
    };
  };

  const CRUSH40_JSON = '{"10":"ten","2":"two","providers":{"yurrouter":{"base_url":"http://localhost:20129/v1"},"openai":{"type":"openai-compat"}},"nested":{"b":1,"2":2,"a":3}}';
  const PI40_JSON = '{"10":"ten","2":"two","providers":{"yurrouter":{"baseUrl":"http://localhost:20129/v1"},"other":{"baseUrl":"https://api.example/v1"}},"nested":{"b":1,"2":2,"a":3}}';
  write40(crushPath40, CRUSH40_JSON);
  // Decoy di path default memastikan XDG_CONFIG_HOME menang.
  write40(crushDefaultPath40, '{"providers":{"decoy":{"base_url":"http://x"}}}');
  write40(piAgent40, PI40_JSON);

  const cli40 = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: home40, PATH: PATH40_INSTALLED, XDG_CONFIG_HOME: xdg40,
  });
  const h40Crush = "/api/cli-tools/crush-settings";
  const h40Pi = "/api/cli-tools/pi-settings";
  try {
    const hitsCli40 = fallbackHits;
    const resCrush = await rawReq(cli40.port, h40Crush, auth);
    check("crush-settings terpasang persis referensi + urutan kunci",
      [resCrush.status, resCrush.headers.vary,
       Object.keys(resCrush.json || {}), resCrush.json],
      [200, "Origin", ["installed", "config", "hasYurRouter", "configPath"],
       refCrush40(home40, true, xdg40)]);
    const resPi = await rawReq(cli40.port, h40Pi, auth);
    check("pi-settings terpasang persis referensi + urutan kunci",
      [resPi.status, resPi.headers.vary,
       Object.keys(resPi.json || {}), resPi.json],
      [200, "Origin", ["installed", "config", "hasYurRouter", "configPath"],
       refPi40(home40, true)]);
    check("crush-settings urutan kunci config + nested JS",
      [Object.keys(resCrush.json?.config || {}),
       Object.keys(resCrush.json?.config?.nested || {})],
      [["2", "10", "providers", "nested"], ["2", "b", "a"]]);
    check("pi-settings urutan kunci config + nested JS",
      [Object.keys(resPi.json?.config || {}),
       Object.keys(resPi.json?.config?.nested || {})],
      [["2", "10", "providers", "nested"], ["2", "b", "a"]]);
    check("crush-settings body byte-identik JSON.stringify referensi",
      resCrush.body, JSON.stringify(refCrush40(home40, true, xdg40)));
    check("pi-settings body byte-identik JSON.stringify referensi",
      resPi.body, JSON.stringify(refPi40(home40, true)));
    check("crush-settings query diabaikan",
      (await rawReq(cli40.port, `${h40Crush}?x=1`, auth)).json,
      refCrush40(home40, true, xdg40));
    check("pi-settings query diabaikan",
      (await rawReq(cli40.port, `${h40Pi}?x=1`, auth)).json,
      refPi40(home40, true));
    check("crush-settings CLI token",
      (await rawReq(cli40.port, h40Crush,
        { "x-9r-cli-token": CLI_TOKEN })).json,
      refCrush40(home40, true, xdg40));
    check("pi-settings CLI token",
      (await rawReq(cli40.port, h40Pi,
        { "x-9r-cli-token": CLI_TOKEN })).json,
      refPi40(home40, true));
    for (const [label, p] of [["crush", h40Crush], ["pi", h40Pi]]) {
      const r = await rawReq(cli40.port, p);
      check(`${label}-settings anon 401 + vary`,
        [r.status, r.json, r.headers.vary],
        [401, { error: "Unauthorized" }, "Origin"]);
    }
    setSettings({ requireLogin: false });
    check("crush/pi requireLogin=false lokal 200 + origin asing 401",
      [(await rawReq(cli40.port, h40Crush,
         { host: `127.0.0.1:${cli40.port}` })).status,
       (await rawReq(cli40.port, h40Crush,
         { origin: "https://evil.example" })).status,
       (await rawReq(cli40.port, h40Pi,
         { host: `127.0.0.1:${cli40.port}` })).status,
       (await rawReq(cli40.port, h40Pi,
         { origin: "https://evil.example" })).status],
      [200, 401, 200, 401]);
    setSettings({ password: "$2a$hash" });

    // Varian isi Crush config.json yang tetap dijawab Rust.
    for (const [label, body] of [
      ["providers array base_url 20129", '{"providers":[{"base_url":"http://localhost:20129/v1"}]}'],
      ["providers array tanpa keyword", '{"providers":[{"base_url":"http://localhost:20128/v1"}]}'],
      ["providers string", '{"providers":"abc"}'],
      ["providers number", '{"providers":5}'],
      ["providers boolean", '{"providers":true}'],
      ["providers empty string", '{"providers":""}'],
      ["providers urutan indeks true dulu", '{"providers":{"a":null,"1":{"base_url":"http://localhost:20129/v1"}}}'],
      ["yurrouter shortcut sebelum null", '{"providers":{"yurrouter":{"base_url":"http://x"},"a":null}}'],
      ["yurrouter base_url angka", '{"providers":{"yurrouter":{"base_url":123}}}'],
      ["yurrouter base_url boolean", '{"providers":{"yurrouter":{"base_url":true}}}'],
      ["base_url kosong", '{"providers":{"a":{"base_url":""}}}'],
      ["base_url 20128", '{"providers":{"a":{"base_url":"http://localhost:20128/v1"}}}'],
      ["base_url case beda", '{"providers":{"a":{"base_url":"http://LOCALHOST:20129/v1"}}}'],
      ["array", "[1,2]"],
      ["string", '"abc"'],
      ["angka", "5"],
      ["boolean", "true"],
      ["null", "null"],
      ["trailing comma", '{"providers":{"yurrouter":{"base_url":"http://x"}},}'],
      ["rusak", "{rusak"],
      ["kosong", ""],
    ]) {
      write40(crushPath40, body);
      const r = await rawReq(cli40.port, h40Crush, auth);
      check(`crush-settings ${label} sesuai referensi`,
        [r.status, r.json], [200, refCrush40(home40, true, xdg40)]);
    }
    fs.rmSync(crushPath40);
    check("crush-settings config hilang (which sukses) sesuai referensi",
      (await rawReq(cli40.port, h40Crush, auth)).json,
      refCrush40(home40, true, xdg40));

    // Varian isi Pi models.json yang tetap dijawab Rust.
    for (const [label, body] of [
      ["providers array baseUrl 20129", '{"providers":[{"baseUrl":"http://localhost:20129/v1"}]}'],
      ["providers array tanpa keyword", '{"providers":[{"baseUrl":"http://localhost:20128/v1"}]}'],
      ["providers string", '{"providers":"abc"}'],
      ["providers number", '{"providers":5}'],
      ["providers boolean", '{"providers":true}'],
      ["providers empty string", '{"providers":""}'],
      ["providers urutan indeks true dulu", '{"providers":{"a":null,"1":{"baseUrl":"http://localhost:20129/v1"}}}'],
      ["yurrouter shortcut sebelum null", '{"providers":{"yurrouter":{"baseUrl":"http://x"},"a":null}}'],
      ["yurrouter baseUrl angka", '{"providers":{"yurrouter":{"baseUrl":123}}}'],
      ["yurrouter baseUrl boolean", '{"providers":{"yurrouter":{"baseUrl":true}}}'],
      ["baseUrl kosong", '{"providers":{"a":{"baseUrl":""}}}'],
      ["baseUrl 20128", '{"providers":{"a":{"baseUrl":"http://localhost:20128/v1"}}}'],
      ["baseUrl case beda", '{"providers":{"a":{"baseUrl":"http://LOCALHOST:20129/v1"}}}'],
      ["array", "[1,2]"],
      ["string", '"abc"'],
      ["angka", "5"],
      ["boolean", "true"],
      ["null", "null"],
      ["trailing comma", '{"providers":{"yurrouter":{"baseUrl":"http://x"}},}'],
      ["rusak", "{rusak"],
      ["kosong", ""],
    ]) {
      write40(piAgent40, body);
      const r = await rawReq(cli40.port, h40Pi, auth);
      check(`pi-settings ${label} sesuai referensi`,
        [r.status, r.json], [200, refPi40(home40, true)]);
    }
    fs.rmSync(piAgent40);
    check("pi-settings agent hilang (which sukses) sesuai referensi",
      (await rawReq(cli40.port, h40Pi, auth)).json,
      refPi40(home40, true));

    check("crush/pi nol fallback kasus subset awal",
      fallbackHits, hitsCli40);

    // Resolusi path Pi: root dipakai bila agent hilang, lalu agent menang lagi.
    write40(piRoot40, '{"providers":{"root":{"baseUrl":"http://localhost:20129/v1"}}}');
    {
      const r = await rawReq(cli40.port, h40Pi, auth);
      check("pi-settings root models.json dipakai bila agent hilang",
        [r.status, r.json], [200, refPi40(home40, true)]);
    }
    write40(piAgent40, '{"providers":{"agent":{"baseUrl":"http://localhost:20128/v1"}}}');
    {
      const r = await rawReq(cli40.port, h40Pi, auth);
      check("pi-settings agent models.json menang atas root",
        [r.status, r.json], [200, refPi40(home40, true)]);
    }
    fs.rmSync(piRoot40);
    write40(piAgent40, PI40_JSON);

    // Fallback Crush: angka/eksponen/integer tak aman/surrogate/kedalaman/
    // provider null/base_url non-string/>1 MiB/non-UTF8/direktori.
    for (const [label, body] of [
      ["1e999", '[{"x":1e999}]'],
      ["9e308", '{"providers":{"yurrouter":{"base_url":"http://x"}},"x":9e308}'],
      ["integer 310 digit", `{"x":${"9".repeat(310)}}`],
      ["1.0", '{"x":1.0}'],
      ["1e20", '{"x":1e20}'],
      ["-0", '{"x":-0}'],
      ["integer tak aman", '{"x":9007199254740992}'],
      ["surrogate tunggal", '{"x":"\\ud800"}'],
      ["kedalaman >100", `${"[".repeat(120)}0${"]".repeat(120)}`],
      ["providers berisi null", '{"providers":{"a":null}}'],
      ["providers urutan indeks null dulu", '{"providers":{"a":{"base_url":"http://localhost:20129/v1"},"1":null}}'],
      ["providers array berisi null", '{"providers":[null]}'],
      ["provider base_url angka", '{"providers":{"a":{"base_url":1}}}'],
      ["provider base_url array", '{"providers":{"a":{"base_url":["20129"]}}}'],
    ]) {
      write40(crushPath40, body);
      const hits = fallbackHits;
      const r = await rawReq(cli40.port, h40Crush, auth);
      check(`crush-settings ${label} fallback Node`,
        [r.status, r.json?.fallback, fallbackHits],
        [200, true, hits + 1]);
    }
    write40(crushPath40, " ".repeat(1024 * 1024 + 10));
    {
      const hits = fallbackHits;
      const r = await rawReq(cli40.port, h40Crush, auth);
      check("crush-settings file >1 MiB fallback Node",
        [r.status, r.json?.fallback, fallbackHits],
        [200, true, hits + 1]);
    }
    write40(crushPath40, Buffer.from([0xff, 0xfe, 0x00]));
    {
      const hits = fallbackHits;
      const r = await rawReq(cli40.port, h40Crush, auth);
      check("crush-settings non-UTF8 fallback Node",
        [r.status, r.json?.fallback, fallbackHits],
        [200, true, hits + 1]);
    }
    fs.rmSync(crushPath40);
    fs.mkdirSync(crushPath40, { recursive: true });
    {
      const hits = fallbackHits;
      const r = await rawReq(cli40.port, h40Crush, auth);
      check("crush-settings direktori fallback Node",
        [r.status, r.json?.fallback, fallbackHits],
        [200, true, hits + 1]);
    }
    fs.rmdirSync(crushPath40);
    write40(crushPath40, CRUSH40_JSON);

    // Fallback Pi: setara, dengan kunci baseUrl.
    for (const [label, body] of [
      ["1e999", '[{"x":1e999}]'],
      ["9e308", '{"providers":{"yurrouter":{"baseUrl":"http://x"}},"x":9e308}'],
      ["integer 310 digit", `{"x":${"9".repeat(310)}}`],
      ["1.0", '{"x":1.0}'],
      ["1e20", '{"x":1e20}'],
      ["-0", '{"x":-0}'],
      ["integer tak aman", '{"x":9007199254740992}'],
      ["surrogate tunggal", '{"x":"\\ud800"}'],
      ["kedalaman >100", `${"[".repeat(120)}0${"]".repeat(120)}`],
      ["providers berisi null", '{"providers":{"a":null}}'],
      ["providers urutan indeks null dulu", '{"providers":{"a":{"baseUrl":"http://localhost:20129/v1"},"1":null}}'],
      ["providers array berisi null", '{"providers":[null]}'],
      ["provider baseUrl angka", '{"providers":{"a":{"baseUrl":1}}}'],
      ["provider baseUrl array", '{"providers":{"a":{"baseUrl":["20129"]}}}'],
    ]) {
      write40(piAgent40, body);
      const hits = fallbackHits;
      const r = await rawReq(cli40.port, h40Pi, auth);
      check(`pi-settings ${label} fallback Node`,
        [r.status, r.json?.fallback, fallbackHits],
        [200, true, hits + 1]);
    }
    write40(piAgent40, " ".repeat(1024 * 1024 + 10));
    {
      const hits = fallbackHits;
      const r = await rawReq(cli40.port, h40Pi, auth);
      check("pi-settings file >1 MiB fallback Node",
        [r.status, r.json?.fallback, fallbackHits],
        [200, true, hits + 1]);
    }
    write40(piAgent40, Buffer.from([0xff, 0xfe, 0x00]));
    {
      const hits = fallbackHits;
      const r = await rawReq(cli40.port, h40Pi, auth);
      check("pi-settings non-UTF8 fallback Node",
        [r.status, r.json?.fallback, fallbackHits],
        [200, true, hits + 1]);
    }
    fs.rmSync(piAgent40);
    fs.mkdirSync(piAgent40, { recursive: true });
    {
      const hits = fallbackHits;
      const r = await rawReq(cli40.port, h40Pi, auth);
      check("pi-settings direktori fallback Node",
        [r.status, r.json?.fallback, fallbackHits],
        [200, true, hits + 1]);
    }
    fs.rmdirSync(piAgent40);
    write40(piAgent40, PI40_JSON);

    check("crush-settings pulih sesudah fallback",
      (await rawReq(cli40.port, h40Crush, auth)).json,
      refCrush40(home40, true, xdg40));
    check("pi-settings pulih sesudah fallback",
      (await rawReq(cli40.port, h40Pi, auth)).json,
      refPi40(home40, true));
  } finally { cli40.child.kill(); }

  // Tanpa binary di PATH: fs.access file menentukan + resolusi root/agent Pi.
  const crush40b = path.join(xdg40b, "crush", "crush.json");
  const piAgent40b = path.join(home40b, ".pi", "agent", "models.json");
  const piRoot40b = path.join(home40b, ".pi", "models.json");
  const cli40b = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: home40b, PATH: PATH40_NOT, XDG_CONFIG_HOME: xdg40b,
  });
  try {
    for (const [label, p, ref] of [
      ["crush", h40Crush, () => refCrush40(home40b, false, xdg40b)],
      ["pi", h40Pi, () => refPi40(home40b, false)],
    ]) {
      const r = await rawReq(cli40b.port, p, auth);
      check(`${label}-settings tidak terpasang persis referensi + urutan kunci`,
        [r.status, r.headers.vary, Object.keys(r.json || {}), r.json],
        [200, "Origin", ["installed", "config", "message"], ref()]);
    }
    write40(crush40b, CRUSH40_JSON);
    check("crush-settings config.json saja -> terpasang",
      (await rawReq(cli40b.port, h40Crush, auth)).json,
      refCrush40(home40b, false, xdg40b));
    write40(piRoot40b, '{"providers":{"a":{"baseUrl":"http://localhost:20129/v1"}}}');
    check("pi-settings root models.json saja -> terpasang",
      (await rawReq(cli40b.port, h40Pi, auth)).json,
      refPi40(home40b, false));
    write40(piAgent40b, '{"providers":{"a":{"baseUrl":"http://localhost:20128/v1"}}}');
    check("pi-settings agent + root -> agent dipakai",
      (await rawReq(cli40b.port, h40Pi, auth)).json,
      refPi40(home40b, false));
    fs.rmSync(crush40b);
    fs.rmSync(piAgent40b);
    fs.rmSync(piRoot40b);
    check("crush-settings file dihapus -> tidak terpasang lagi",
      (await rawReq(cli40b.port, h40Crush, auth)).json,
      refCrush40(home40b, false, xdg40b));
    check("pi-settings file dihapus -> tidak terpasang lagi",
      (await rawReq(cli40b.port, h40Pi, auth)).json,
      refPi40(home40b, false));
  } finally { cli40b.child.kill(); }

  // XDG_CONFIG_HOME kosong -> HOME/.config.
  const crush40c = path.join(home40c, ".config", "crush", "crush.json");
  write40(crush40c, CRUSH40_JSON);
  const cli40c = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: home40c, PATH: PATH40_NOT, XDG_CONFIG_HOME: "",
  });
  try {
    check("crush-settings XDG_CONFIG_HOME kosong -> HOME/.config",
      (await rawReq(cli40c.port, h40Crush, auth)).json,
      refCrush40(home40c, false, ""));
  } finally { cli40c.child.kill(); }

  // HOME relatif -> fallback Node.
  const cli40d = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: "relative-home40", PATH: PATH40_NOT,
  });
  try {
    for (const p of [h40Crush, h40Pi]) {
      const hits = fallbackHits;
      const r = await rawReq(cli40d.port, p, auth);
      check(`${p} HOME relatif fallback Node`,
        [r.status, r.json?.fallback, r.json?.url, fallbackHits],
        [200, true, p, hits + 1]);
    }
  } finally { cli40d.child.kill(); }

  // Method/varian/subpath fallback Node utuh (mutasi POST/DELETE tetap Node).
  const cli40e = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: home40, PATH: PATH40_INSTALLED, XDG_CONFIG_HOME: xdg40,
  });
  try {
    for (const base of ["crush-settings", "pi-settings"]) {
      for (const [label, method, p] of [
        ["POST method", "POST", `/api/cli-tools/${base}`],
        ["DELETE method", "DELETE", `/api/cli-tools/${base}`],
        ["PUT method", "PUT", `/api/cli-tools/${base}`],
        ["kapital", "GET", `/API/CLI-TOOLS/${base.toUpperCase()}`],
        ["trailing slash", "GET", `/api/cli-tools/${base}/`],
        ["subpath", "GET", `/api/cli-tools/${base}/extra`],
        ["persen-encode", "GET", base === "crush-settings"
          ? "/api/cli-tools/%63rush-settings"
          : "/api/cli-tools/%70i-settings"],
      ]) {
        const hits = fallbackHits;
        const r = await rawReq(cli40e.port, p, auth, method);
        check(`${base} varian ${label} fallback Node`,
          [r.status, r.json?.fallback, r.json?.url, fallbackHits],
          [200, true, p, hits + 1]);
      }
      {
        const hits = fallbackHits;
        const r = await rawReq(cli40e.port,
          `/api/cli-tools/${base}`, auth, "HEAD");
        check(`${base} HEAD fallback Node`,
          [r.status, fallbackHits], [200, hits + 1]);
      }
      {
        const hits = fallbackHits;
        const buf = await new Promise((resolve, reject) => {
          const sock = net.connect(cli40e.port, "127.0.0.1", () => {
            sock.write(`GET /api/cli-tools/${base} HTTP/1.1\r\n` +
              "Host: 127.0.0.1\r\n" +
              `Cookie: ${auth.cookie}\r\nx-yur-public: 1\r\n` +
              "x-yur-public: 1\r\nConnection: close\r\n\r\n");
          });
          let data = "";
          const timer = setTimeout(() => {
            sock.destroy(); resolve(data);
          }, 5000);
          sock.on("data", (c) => data += c);
          sock.on("end", () => { clearTimeout(timer); resolve(data); });
          sock.on("error", (e) => { clearTimeout(timer); reject(e); });
        });
        check(`${base} header x-yur-public ganda fallback`,
          [buf.includes('"fallback":true'), fallbackHits],
          [true, hits + 1]);
      }
    }
  } finally { cli40e.child.kill(); }

  // XDG relatif/non-normal -> fallback Node (configPath string pasti beda).
  const cli40f = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: home40, PATH: PATH40_INSTALLED, XDG_CONFIG_HOME: "relative-xdg40",
  });
  try {
    const hits = fallbackHits;
    const r = await rawReq(cli40f.port, h40Crush, auth);
    check("crush-settings XDG relatif fallback Node",
      [r.status, r.json?.fallback, r.json?.url, fallbackHits],
      [200, true, h40Crush, hits + 1]);
  } finally { cli40f.child.kill(); }

  // Mode publik: kedua route 404 sebelum handler.
  const pub40 = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    YUR_PUBLIC_MODE: "1", HOME: home40, PATH: PATH40_INSTALLED,
    XDG_CONFIG_HOME: xdg40,
  });
  try {
    const pubHeaders40 = { "x-yur-public": "1", ...auth };
    for (const p of [h40Crush, h40Pi]) {
      const r = await rawReq(pub40.port, p, pubHeaders40);
      check(`mode publik ${p} 40 404`,
        [r.status, r.json, r.headers.vary],
        [404, { error: "Not found" }, "Origin"]);
    }
  } finally { pub40.child.kill(); }
}

// ===== Batch API #41: cli-tools devin-settings + openclaw-settings read-only =====
// GET /api/cli-tools/devin-settings (which/candidate path + `devin --version`)
// + GET /api/cli-tools/openclaw-settings (HOME/.openclaw/openclaw.json JSONC,
// enrich agents[].currentModel dari models.json per-agent). Referensi route JS
// direplikasi persis; konstanta dikunci source assert.
{
  const net = await import("node:net");
  const { spawnSync } = await import("node:child_process");
  const repoRoot41 = path.resolve(here, "../../..");
  const devinRouteSrc41 = fs.readFileSync(
    path.join(repoRoot41, "src/app/api/cli-tools/devin-settings/route.js"), "utf8");
  const openclawRouteSrc41 = fs.readFileSync(
    path.join(repoRoot41, "src/app/api/cli-tools/openclaw-settings/route.js"), "utf8");
  check("batch41 source assert devin settings",
    [devinRouteSrc41.includes('const command = isWindows ? "where devin" : "which devin";'),
     devinRouteSrc41.includes('return { installed: true, source: "path" };'),
     devinRouteSrc41.includes('message: "Devin CLI is not installed. Install it from https://cli.devin.ai and run `devin auth login`.",'),
     devinRouteSrc41.includes('installUrl: "https://cli.devin.ai",'),
     devinRouteSrc41.includes('const { stdout } = await execAsync("devin --version", { windowsHide: true });'),
     devinRouteSrc41.includes('return stdout.trim().split("\\n")[0] || null;'),
     devinRouteSrc41.includes('message: "Devin CLI detected. Make sure `devin auth login` has been run.",')],
    [true, true, true, true, true, true, true]);
  check("batch41 source assert openclaw settings",
    [openclawRouteSrc41.includes('const getOpenClawSettingsPath = () => path.join(getOpenClawDir(), "openclaw.json");'),
     openclawRouteSrc41.includes('message: "Open Claw CLI is not installed",'),
     openclawRouteSrc41.includes('const stripped = content.replace(/,(\\s*[}\\]])/g, "$1");'),
     openclawRouteSrc41.includes('if (!settings || !settings.models || !settings.models.providers) return false;'),
     openclawRouteSrc41.includes('return !!settings.models.providers["yurrouter"];'),
     openclawRouteSrc41.includes('const models = data?.providers?.["yurrouter"]?.models;'),
     openclawRouteSrc41.includes('return models?.[0]?.id || null;'),
     openclawRouteSrc41.includes('const agentList = settings?.agents?.list || [];'),
     openclawRouteSrc41.includes('return { ...agent, model: resolveAgentModel(agent.model), currentModel: agentModel };'),
     openclawRouteSrc41.includes('settingsPath: getOpenClawSettingsPath(),')],
    [true, true, true, true, true, true, true, true, true, true]);

  const binFake41 = path.join(tmp, "bin41-fake");
  const binEmpty41 = path.join(tmp, "bin41-empty");
  fs.mkdirSync(binFake41, { recursive: true });
  fs.mkdirSync(binEmpty41, { recursive: true });
  const fakeDevin41 = path.join(binFake41, "devin");
  fs.writeFileSync(fakeDevin41,
    "#!/bin/sh\nprintf '  v1.2.3  \\nsecond line\\n'\n", { mode: 0o755 });
  fs.writeFileSync(path.join(binFake41, "openclaw"),
    "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const PATH41_INSTALLED = `${binFake41}:/usr/bin:/bin`;
  const PATH41_NOT = `${binEmpty41}:/usr/bin:/bin`;
  const home41 = path.join(tmp, "home41");
  const home41b = path.join(tmp, "home41b");
  const write41 = (file, content) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  };
  const openclawSettings41 = path.join(home41, ".openclaw", "openclaw.json");
  const agentDir41 = path.join(home41, "agent-a");
  const agentDir41b = path.join(home41, "agent-b");
  write41(path.join(agentDir41, "models.json"),
    '{"providers":{"yurrouter":{"models":[{"id":"local/a"},{"id":"other"}]}}}');
  write41(path.join(agentDir41b, "models.json"),
    '{"providers":{"yurrouter":{"models":[{"id":""},{"id":"fallback"}]}}}');
  const OPENCLAW41_JSON = JSON.stringify({
    "10": "ten",
    "2": "two",
    models: {
      providers: {
        yurrouter: { baseUrl: "http://localhost:20129/v1" },
        openai: { baseUrl: "https://api.example/v1" },
      },
    },
    agents: {
      list: [
        { id: "a", model: { primary: "yurrouter/m", fallbacks: ["x"] }, agentDir: agentDir41, nested: { b: 1, "2": 2, a: 3 } },
        { id: "b", model: "yurrouter/plain", agentDir: agentDir41b },
        { id: "c", model: null },
      ],
    },
  });
  write41(openclawSettings41, OPENCLAW41_JSON);

  const refDevin41 = (whichOk, sourceCandidate, pathEnv) => {
    if (!whichOk && !sourceCandidate) {
      return {
        installed: false,
        message: "Devin CLI is not installed. Install it from https://cli.devin.ai and run `devin auth login`.",
        installUrl: "https://cli.devin.ai",
      };
    }
    const r = spawnSync("/bin/sh", ["-c", "devin --version"], {
      env: { ...process.env, PATH: pathEnv }, encoding: "utf8",
    });
    const version = r.status === 0
      ? (r.stdout.trim().split("\n")[0] || null)
      : null;
    return {
      installed: true,
      source: whichOk ? "path" : sourceCandidate,
      version,
      message: "Devin CLI detected. Make sure `devin auth login` has been run.",
    };
  };
  const refOpenclaw41 = (home, whichOk) => {
    const sp = path.join(home, ".openclaw", "openclaw.json");
    let installed = whichOk;
    if (!installed) {
      try { fs.accessSync(sp); installed = true; } catch { installed = false; }
    }
    if (!installed) {
      return { installed: false, settings: null, message: "Open Claw CLI is not installed" };
    }
    const readSettings = () => {
      try {
        const content = fs.readFileSync(sp, "utf-8");
        return JSON.parse(content.replace(/,(\s*[}\]])/g, "$1"));
      } catch { return null; }
    };
    const settings = readSettings();
    const readAgentModel = (agentDir) => {
      try {
        const modelsPath = path.join(agentDir, "models.json");
        const data = JSON.parse(fs.readFileSync(modelsPath, "utf-8"));
        const models = data?.providers?.["yurrouter"]?.models;
        return models?.[0]?.id || null;
      } catch { return null; }
    };
    const resolveAgentModel = (m) => {
      if (typeof m === "string") return m;
      if (m && typeof m === "object") return m.primary ?? "";
      return "";
    };
    const agentList = settings?.agents?.list || [];
    const agents = agentList.map((agent) => {
      const agentModel = agent.agentDir ? readAgentModel(agent.agentDir) : null;
      return { ...agent, model: resolveAgentModel(agent.model), currentModel: agentModel };
    });
    let hasYurRouter = false;
    if (settings && settings.models && settings.models.providers) {
      hasYurRouter = !!settings.models.providers["yurrouter"];
    }
    return {
      installed: true, settings, agents, hasYurRouter,
      settingsPath: sp,
    };
  };

  const h41Devin = "/api/cli-tools/devin-settings";
  const h41Openclaw = "/api/cli-tools/openclaw-settings";
  const cli41 = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: home41, PATH: PATH41_INSTALLED,
  });
  try {
    const rDevin = await rawReq(cli41.port, h41Devin, auth);
    check("devin-settings terpasang persis referensi + urutan kunci",
      [rDevin.status, rDevin.headers.vary,
       Object.keys(rDevin.json || {}), rDevin.json],
      [200, "Origin", ["installed", "source", "version", "message"],
       refDevin41(true, null, PATH41_INSTALLED)]);
    const rOpenclaw = await rawReq(cli41.port, h41Openclaw, auth);
    check("openclaw-settings terpasang persis referensi + urutan kunci",
      [rOpenclaw.status, rOpenclaw.headers.vary,
       Object.keys(rOpenclaw.json || {}), rOpenclaw.json],
      [200, "Origin", ["installed", "settings", "agents", "hasYurRouter", "settingsPath"],
       refOpenclaw41(home41, true)]);
    check("openclaw-settings agent enriched + urutan kunci",
      [rOpenclaw.json?.agents?.map((a) => [a.id, a.model, a.currentModel]),
       Object.keys(rOpenclaw.json?.settings || {}),
       Object.keys(rOpenclaw.json?.agents?.[0]?.nested || {})],
      [[["a", "yurrouter/m", "local/a"], ["b", "yurrouter/plain", null],
        ["c", "", null]],
      ["2", "10", "models", "agents"], ["2", "b", "a"]]);
    check("devin-settings body byte-identik JSON.stringify referensi",
      rDevin.body, JSON.stringify(refDevin41(true, null, PATH41_INSTALLED)));
    check("openclaw-settings body byte-identik JSON.stringify referensi",
      rOpenclaw.body, JSON.stringify(refOpenclaw41(home41, true)));
    check("devin-settings query diabaikan",
      (await rawReq(cli41.port, `${h41Devin}?x=1`, auth)).json,
      refDevin41(true, null, PATH41_INSTALLED));
    check("openclaw-settings query diabaikan",
      (await rawReq(cli41.port, `${h41Openclaw}?x=1`, auth)).json,
      refOpenclaw41(home41, true));
    check("devin-settings CLI token",
      (await rawReq(cli41.port, h41Devin,
        { "x-9r-cli-token": CLI_TOKEN })).json,
      refDevin41(true, null, PATH41_INSTALLED));
    check("openclaw-settings CLI token",
      (await rawReq(cli41.port, h41Openclaw,
        { "x-9r-cli-token": CLI_TOKEN })).json,
      refOpenclaw41(home41, true));
    for (const [label, p] of [["devin", h41Devin], ["openclaw", h41Openclaw]]) {
      const r = await rawReq(cli41.port, p);
      check(`${label}-settings anon 401 + vary`,
        [r.status, r.json, r.headers.vary],
        [401, { error: "Unauthorized" }, "Origin"]);
    }
    setSettings({ requireLogin: false });
    check("devin/openclaw requireLogin=false lokal 200 + origin asing 401",
      [(await rawReq(cli41.port, h41Devin,
         { host: `127.0.0.1:${cli41.port}` })).status,
       (await rawReq(cli41.port, h41Devin,
         { origin: "https://evil.example" })).status,
       (await rawReq(cli41.port, h41Openclaw,
         { host: `127.0.0.1:${cli41.port}` })).status,
       (await rawReq(cli41.port, h41Openclaw,
         { origin: "https://evil.example" })).status],
      [200, 401, 200, 401]);
    setSettings({ password: "$2a$hash" });

    // Variasi output `devin --version`.
    for (const [label, script] of [
      ["baris pertama + spasi", "#!/bin/sh\nprintf '  v1.2.3  \\nsecond\\n'\n"],
      ["baris ganda awal", "#!/bin/sh\nprintf '\\n\\nv2\\n'\n"],
      ["spasi sebelum newline dipertahankan", "#!/bin/sh\nprintf '  v1 \\n second\\n'\n"],
      ["kosong", "#!/bin/sh\nprintf '   \\n\\t'\n"],
      ["exit non-zero", "#!/bin/sh\necho v3\nexit 3\n"],
      ["hanya newline", "#!/bin/sh\nprintf '\\n'\n"],
    ]) {
      fs.writeFileSync(fakeDevin41, script, { mode: 0o755 });
      const r = await rawReq(cli41.port, h41Devin, auth);
      check(`devin-settings version ${label} sesuai referensi`,
        [r.status, r.json], [200, refDevin41(true, null, PATH41_INSTALLED)]);
    }
    fs.writeFileSync(fakeDevin41,
      "#!/bin/sh\nprintf '  v1.2.3  \\nsecond line\\n'\n", { mode: 0o755 });

    // Variasi settings OpenClaw yang tetap dijawab Rust.
    for (const [label, body] of [
      ["JSONC trailing comma", '{"models":{"providers":{"yurrouter":{"baseUrl":"http://x",},},},}'],
      ["models null", '{"models":null}'],
      ["models string", '{"models":"abc"}'],
      ["models string dengan providers", '{"models":{"providers":null}}'],
      ["providers string", '{"models":{"providers":"abc"}}'],
      ["providers array", '{"models":{"providers":[1]}}'],
      ["yurrouter null", '{"models":{"providers":{"yurrouter":null}}}'],
      ["yurrouter kosong", '{"models":{"providers":{"yurrouter":{}}}}'],
      ["yurrouter false", '{"models":{"providers":{"yurrouter":false}}}'],
      ["yurrouter string kosong", '{"models":{"providers":{"yurrouter":""}}}'],
      ["yurrouter angka", '{"models":{"providers":{"yurrouter":7}}}'],
      ["models array", '{"models":[{"providers":{"yurrouter":1}}]}'],
      ["settings array", '[1,2]'],
      ["settings string", '"abc"'],
      ["settings number", "5"],
      ["settings boolean", "true"],
      ["settings null", "null"],
      ["trailing comma parser rusak", "{rusak"],
      ["komentar tidak didukung", '{"x":1 // komentar\n}'],
      ["kosong", ""],
      ["agents list kosong", '{"agents":{"list":[]}}'],
      ["agents list falsy", '{"agents":{"list":null}}'],
      ["agents string", '{"agents":"abc"}'],
      ["agent model primary null", '{"agents":{"list":[{"id":"a","model":{"primary":null}}]}}'],
      ["agent model primary angka", '{"agents":{"list":[{"id":"a","model":{"primary":0}}]}}'],
      ["agent model array", '{"agents":{"list":[{"id":"a","model":["x"]}]}}'],
      ["agent model angka", '{"agents":{"list":[{"id":"a","model":42}]}}'],
      ["agentDir angka", '{"agents":{"list":[{"id":"a","agentDir":7}]}}'],
      ["agentDir boolean", '{"agents":{"list":[{"id":"a","agentDir":true}]}}'],
      ["agentDir kosong", '{"agents":{"list":[{"id":"a","agentDir":""}]}}'],
      ["agentDir hilang", '{"agents":{"list":[{"id":"a"}]}}'],
      ["agent tanpa model", '{"agents":{"list":[{"id":"a"}]}}'],
    ]) {
      write41(openclawSettings41, body);
      const r = await rawReq(cli41.port, h41Openclaw, auth);
      check(`openclaw-settings ${label} sesuai referensi`,
        [r.status, r.json], [200, refOpenclaw41(home41, true)]);
    }

    // Varian models.json per-agent.
    for (const [label, body] of [
      ["models.json rusak", "{rusak"],
      ["models.json null", "null"],
      ["providers null", '{"providers":null}'],
      ["providers string", '{"providers":"abc"}'],
      ["yurrouter null", '{"providers":{"yurrouter":null}}'],
      ["models string", '{"providers":{"yurrouter":{"models":"abc"}}}'],
      ["models kosong", '{"providers":{"yurrouter":{"models":[]}}}'],
      ["first null", '{"providers":{"yurrouter":{"models":[null,{"id":"x"}]}}}'],
      ["first string", '{"providers":{"yurrouter":{"models":["x"]}}}'],
      ["first id kosong", '{"providers":{"yurrouter":{"models":[{"id":""}]}}}'],
      ["first id nol", '{"providers":{"yurrouter":{"models":[{"id":0}]}}}'],
      ["first id false", '{"providers":{"yurrouter":{"models":[{"id":false}]}}}'],
      ["first id object", '{"providers":{"yurrouter":{"models":[{"id":{"10":"x","2":"y"}}]}}}'],
      ["models object key 0", '{"providers":{"yurrouter":{"models":{"0":{"id":"obj"}}}}}'],
      ["models array", '{"providers":{"yurrouter":{"models":[{"id":"ok"},{"id":"two"}]}}}'],
    ]) {
      write41(path.join(agentDir41, "models.json"), body);
      const r = await rawReq(cli41.port, h41Openclaw, auth);
      check(`openclaw-settings agent models ${label} sesuai referensi`,
        [r.status, r.json], [200, refOpenclaw41(home41, true)]);
    }
    write41(path.join(agentDir41, "models.json"),
      '{"providers":{"yurrouter":{"models":[{"id":"local/a"}]}}}');

    // Kasus fallback OpenClaw: JSON tak terrepresentasi / error JS / file besar.
    for (const [label, body] of [
      ["1e999", '[{"x":1e999}]'],
      ["9e308", '{"x":9e308}'],
      ["integer 310 digit", `{"x":${"9".repeat(310)}}`],
      ["1.0", '{"x":1.0}'],
      ["1e20", '{"x":1e20}'],
      ["-0", '{"x":-0}'],
      ["integer tak aman", '{"x":9007199254740992}'],
      ["surrogate tunggal", '{"x":"\\ud800"}'],
      ["kedalaman >100", `${"[".repeat(120)}0${"]".repeat(120)}`],
      ["agents list string", '{"agents":{"list":"abc"}}'],
      ["agents list object", '{"agents":{"list":{"0":{"id":"a"}}}}'],
      ["agents list angka", '{"agents":{"list":1}}'],
      ["agent null", '{"agents":{"list":[null]}}'],
      ["agent string", '{"agents":{"list":["x"]}}'],
      ["agent array", '{"agents":{"list":[[]]}}'],
      ["agentDir relatif", '{"agents":{"list":[{"id":"a","agentDir":"relative-dir"}]}}'],
      ["agentDir tidak ternormalisasi", '{"agents":{"list":[{"id":"a","agentDir":"/tmp//x/../y"}]}}'],
      ["agentDir file NUL", '{"agents":{"list":[{"id":"a","agentDir":"/tmp/a\\u0000b"}]}}'],
    ]) {
      write41(openclawSettings41, body);
      const hits = fallbackHits;
      const r = await rawReq(cli41.port, h41Openclaw, auth);
      check(`openclaw-settings ${label} fallback Node`,
        [r.status, r.json?.fallback, fallbackHits],
        [200, true, hits + 1]);
    }
    write41(openclawSettings41, " ".repeat(1024 * 1024 + 10));
    {
      const hits = fallbackHits;
      const r = await rawReq(cli41.port, h41Openclaw, auth);
      check("openclaw-settings file >1 MiB fallback Node",
        [r.status, r.json?.fallback, fallbackHits],
        [200, true, hits + 1]);
    }
    write41(openclawSettings41, Buffer.from([0xff, 0xfe, 0x00]));
    {
      const hits = fallbackHits;
      const r = await rawReq(cli41.port, h41Openclaw, auth);
      check("openclaw-settings non-UTF8 fallback Node",
        [r.status, r.json?.fallback, fallbackHits],
        [200, true, hits + 1]);
    }
    fs.rmSync(openclawSettings41);
    fs.mkdirSync(openclawSettings41, { recursive: true });
    {
      const hits = fallbackHits;
      const r = await rawReq(cli41.port, h41Openclaw, auth);
      check("openclaw-settings direktori fallback Node",
        [r.status, r.json?.fallback, fallbackHits],
        [200, true, hits + 1]);
    }
    fs.rmdirSync(openclawSettings41);

    // Fallback models.json per-agent: >1 MiB, non-UTF8, angka beda format.
    for (const [label, content] of [
      ["models.json >1 MiB", " ".repeat(1024 * 1024 + 10)],
      ["models.json non-UTF8", Buffer.from([0xff, 0xfe, 0x00])],
      ["models.json 1.0", '{"x":1.0}'],
      ["models.json 9e308", '{"x":9e308}'],
    ]) {
      write41(openclawSettings41,
        JSON.stringify({ agents: { list: [{ id: "a", agentDir: agentDir41 }] } }));
      write41(path.join(agentDir41, "models.json"), content);
      const hits = fallbackHits;
      const r = await rawReq(cli41.port, h41Openclaw, auth);
      check(`openclaw-settings ${label} fallback Node`,
        [r.status, r.json?.fallback, fallbackHits],
        [200, true, hits + 1]);
    }
    write41(openclawSettings41, OPENCLAW41_JSON);
    write41(path.join(agentDir41, "models.json"),
      '{"providers":{"yurrouter":{"models":[{"id":"local/a"}]}}}');
    check("devin-settings pulih sesudah variasi",
      (await rawReq(cli41.port, h41Devin, auth)).json,
      refDevin41(true, null, PATH41_INSTALLED));
    check("openclaw-settings pulih sesudah fallback",
      (await rawReq(cli41.port, h41Openclaw, auth)).json,
      refOpenclaw41(home41, true));
  } finally { cli41.child.kill(); }

  // Tanpa binary di PATH: deteksi via kandidat / settings file.
  const candidate41 = path.join(home41b, ".local/share/devin/bin/devin");
  const candidate41b = path.join(home41b, ".devin/bin/devin");
  const settings41b = path.join(home41b, ".openclaw", "openclaw.json");
  const cli41b = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: home41b, PATH: PATH41_NOT,
  });
  try {
    const hitsNot41 = fallbackHits;
    for (const [label, p, keys, ref] of [
      ["devin", h41Devin, ["installed", "message", "installUrl"],
        () => refDevin41(false, null, PATH41_NOT)],
      ["openclaw", h41Openclaw, ["installed", "settings", "message"],
        () => refOpenclaw41(home41b, false)],
    ]) {
      const r = await rawReq(cli41b.port, p, auth);
      check(`${label}-settings tidak terpasang persis referensi + urutan kunci`,
        [r.status, r.headers.vary, Object.keys(r.json || {}), r.json],
        [200, "Origin", keys, ref()]);
    }
    check("devin/openclaw tidak terpasang tanpa fallback",
      fallbackHits, hitsNot41);
    // Dua kandidat ada: urutan pertama (.local/share) menang.
    write41(candidate41b, "#!/bin/sh\necho v-second\n");
    write41(candidate41, "#!/bin/sh\necho v-first\n");
    const d = await rawReq(cli41b.port, h41Devin, auth);
    check("devin-settings kandidat pertama ada -> source kandidat pertama",
      [d.status, d.json], [200, refDevin41(false, candidate41, PATH41_NOT)]);
    write41(settings41b, OPENCLAW41_JSON);
    const o = await rawReq(cli41b.port, h41Openclaw, auth);
    check("openclaw-settings settings file saja -> terpasang",
      [o.status, o.json], [200, refOpenclaw41(home41b, false)]);
    fs.rmSync(candidate41);
    fs.rmSync(settings41b);
    check("devin-settings kandidat kedua dipakai bila pertama hilang",
      (await rawReq(cli41b.port, h41Devin, auth)).json,
      refDevin41(false, candidate41b, PATH41_NOT));
    fs.rmSync(candidate41b);
    check("devin-settings file dihapus -> tidak terpasang lagi",
      (await rawReq(cli41b.port, h41Devin, auth)).json,
      refDevin41(false, null, PATH41_NOT));
    check("openclaw-settings file dihapus -> tidak terpasang lagi",
      (await rawReq(cli41b.port, h41Openclaw, auth)).json,
      refOpenclaw41(home41b, false));
  } finally { cli41b.child.kill(); }

  // Varian method/path/HEAD/header ganda: fallback Node.
  const cli41c = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: home41, PATH: PATH41_INSTALLED,
  });
  try {
    for (const [base, label] of [["devin-settings", "devin"], ["openclaw-settings", "openclaw"]]) {
      for (const [desc, method, p] of [
        ["POST method", "POST", `/api/cli-tools/${base}`],
        ["DELETE method", "DELETE", `/api/cli-tools/${base}`],
        ["PUT method", "PUT", `/api/cli-tools/${base}`],
        ["kapital", "GET", `/API/CLI-TOOLS/${base.toUpperCase()}`],
        ["trailing slash", "GET", `/api/cli-tools/${base}/`],
        ["subpath", "GET", `/api/cli-tools/${base}/extra`],
        ["persen-encode", "GET", `/api/cli-tools/%${base.charCodeAt(0).toString(16)}${base.slice(1)}`],
      ]) {
        const hits = fallbackHits;
        const r = await rawReq(cli41c.port, p, auth, method);
        check(`${label}-settings varian ${desc} fallback Node`,
          [r.status, r.json?.fallback, r.json?.url, fallbackHits],
          [200, true, p, hits + 1]);
      }
      {
        const hits = fallbackHits;
        const r = await rawReq(cli41c.port,
          `/api/cli-tools/${base}`, auth, "HEAD");
        check(`${label}-settings HEAD fallback Node`,
          [r.status, fallbackHits], [200, hits + 1]);
      }
      {
        const hits = fallbackHits;
        const buf = await new Promise((resolve, reject) => {
          const sock = net.connect(cli41c.port, "127.0.0.1", () => {
            sock.write(`GET /api/cli-tools/${base} HTTP/1.1\r\n` +
              "Host: 127.0.0.1\r\n" +
              `Cookie: ${auth.cookie}\r\nx-yur-public: 1\r\n` +
              "x-yur-public: 1\r\nConnection: close\r\n\r\n");
          });
          let data = "";
          const timer = setTimeout(() => {
            sock.destroy(); resolve(data);
          }, 5000);
          sock.on("data", (c) => data += c);
          sock.on("end", () => { clearTimeout(timer); resolve(data); });
          sock.on("error", (e) => { clearTimeout(timer); reject(e); });
        });
        check(`${label}-settings header x-yur-public ganda fallback`,
          [buf.includes('"fallback":true'), fallbackHits],
          [true, hits + 1]);
      }
    }
  } finally { cli41c.child.kill(); }

  // Mode publik: kedua route 404 sebelum handler.
  const pub41 = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    YUR_PUBLIC_MODE: "1", HOME: home41, PATH: PATH41_INSTALLED,
  });
  try {
    const pubHeaders41 = { "x-yur-public": "1", ...auth };
    for (const p of [h41Devin, h41Openclaw]) {
      const r = await rawReq(pub41.port, p, pubHeaders41);
      check(`mode publik ${p} 41 404`,
        [r.status, r.json, r.headers.vary],
        [404, { error: "Not found" }, "Origin"]);
    }
  } finally { pub41.child.kill(); }
}

// ===== Batch API #42: cli-tools codex-settings + deepseek-tui-settings read-only =====
// GET /api/cli-tools/codex-settings (HOME/.codex/config.toml, raw string) +
// GET /api/cli-tools/deepseek-tui-settings (HOME/.deepseek/config.toml,
// parser TOML line-based). Referensi route JS direplikasi persis;
// konstanta dikunci source assert.
{
  const net = await import("node:net");
  const repoRoot42 = path.resolve(here, "../../..");
  const codexRouteSrc42 = fs.readFileSync(
    path.join(repoRoot42, "src/app/api/cli-tools/codex-settings/route.js"), "utf8");
  const deepseekRouteSrc42 = fs.readFileSync(
    path.join(repoRoot42, "src/app/api/cli-tools/deepseek-tui-settings/route.js"), "utf8");
  check("batch42 source assert codex settings",
    [codexRouteSrc42.includes('const getCodexConfigPath = () => path.join(getCodexDir(), "config.toml");'),
     codexRouteSrc42.includes('const command = isWindows ? "where codex" : "which codex";'),
     codexRouteSrc42.includes('if (error.code === "ENOENT") return null;'),
     codexRouteSrc42.includes('if (!config) return false;'),
     codexRouteSrc42.includes('return config.includes("model_provider = \\"yurrouter\\"") || config.includes("[model_providers.yurrouter]");'),
     codexRouteSrc42.includes('message: "Codex CLI is not installed",'),
     codexRouteSrc42.includes('return NextResponse.json({ error: "Failed to check codex settings" }, { status: 500 });')],
    [true, true, true, true, true, true, true]);
  check("batch42 source assert deepseek-tui settings",
    [deepseekRouteSrc42.includes('const getDeepSeekConfigPath = () => path.join(getDeepSeekDir(), "config.toml");'),
     deepseekRouteSrc42.includes('const command = isWindows ? "where deepseek" : "which deepseek";'),
     deepseekRouteSrc42.includes('const lines = content.split(/\\r?\\n/);'),
     deepseekRouteSrc42.includes('const sectionMatch = trimmed.match(/^\\[([^\\]]+)\\]$/);'),
     deepseekRouteSrc42.includes('const keyValueMatch = trimmed.match(/^(\\w+)\\s*=\\s*"([^"]*)"$/);'),
     deepseekRouteSrc42.includes('const unquotedMatch = trimmed.match(/^(\\w+)\\s*=\\s*(.+)$/);'),
     deepseekRouteSrc42.includes('if (error.code === "ENOENT") return "";'),
     deepseekRouteSrc42.includes('if (provider !== "openai") return false;'),
     deepseekRouteSrc42.includes('if (!openaiSection?.base_url) return false;'),
     deepseekRouteSrc42.includes('return /localhost|127\\.0\\.0\\.1|0\\.0\\.0\\.0/.test(openaiSection.base_url);'),
     deepseekRouteSrc42.includes('message: "DeepSeek TUI is not installed"'),
     deepseekRouteSrc42.includes('return NextResponse.json({ error: "Failed to check deepseek-tui settings" }, { status: 500 });')],
    [true, true, true, true, true, true, true, true, true, true, true, true]);

  const binFake42 = path.join(tmp, "bin42-fake");
  const binEmpty42 = path.join(tmp, "bin42-empty");
  fs.mkdirSync(binFake42, { recursive: true });
  fs.mkdirSync(binEmpty42, { recursive: true });
  for (const name of ["codex", "deepseek"]) {
    fs.writeFileSync(path.join(binFake42, name),
      "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  }
  const PATH42_INSTALLED = `${binFake42}:/usr/bin:/bin`;
  const PATH42_NOT = `${binEmpty42}:/usr/bin:/bin`;
  const home42 = path.join(tmp, "home42");
  const home42b = path.join(tmp, "home42b");
  const write42 = (file, content) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  };
  const codexPath42 = path.join(home42, ".codex", "config.toml");
  const deepseekPath42 = path.join(home42, ".deepseek", "config.toml");

  const refHasYurCodex42 = (config) => {
    if (!config) return false;
    return config.includes('model_provider = "yurrouter"')
      || config.includes("[model_providers.yurrouter]");
  };
  const refCodex42 = (home, whichOk) => {
    const cp = path.join(home, ".codex", "config.toml");
    let installed = whichOk;
    if (!installed) {
      try { fs.accessSync(cp); installed = true; } catch { installed = false; }
    }
    if (!installed) {
      return { installed: false, config: null, message: "Codex CLI is not installed" };
    }
    let config;
    try {
      config = fs.readFileSync(cp, "utf-8");
    } catch (error) {
      if (error.code === "ENOENT") config = null;
      else throw error;
    }
    return {
      installed: true,
      config,
      hasYurRouter: refHasYurCodex42(config),
      configPath: cp,
    };
  };
  const parseToml42 = (content) => {
    const result = {};
    let currentSection = result;
    const lines = content.split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const sectionMatch = trimmed.match(/^\[([^\]]+)\]$/);
      if (sectionMatch) {
        const sectionName = sectionMatch[1];
        if (!result[sectionName]) result[sectionName] = {};
        currentSection = result[sectionName];
        continue;
      }
      const keyValueMatch = trimmed.match(/^(\w+)\s*=\s*"([^"]*)"$/);
      if (keyValueMatch) {
        currentSection[keyValueMatch[1]] = keyValueMatch[2];
        continue;
      }
      const unquotedMatch = trimmed.match(/^(\w+)\s*=\s*(.+)$/);
      if (unquotedMatch) {
        currentSection[unquotedMatch[1]] = unquotedMatch[2].trim();
      }
    }
    return result;
  };
  const refHasYurDeepseek42 = (config) => {
    if (!config) return false;
    const provider = config.provider;
    if (provider !== "openai") return false;
    const openaiSection = config["providers.openai"];
    if (!openaiSection?.base_url) return false;
    return /localhost|127\.0\.0\.1|0\.0\.0\.0/.test(openaiSection.base_url);
  };
  const refDeepseek42 = (home, whichOk) => {
    const cp = path.join(home, ".deepseek", "config.toml");
    let installed = whichOk;
    if (!installed) {
      try { fs.accessSync(cp); installed = true; } catch { installed = false; }
    }
    if (!installed) {
      return { installed: false, settings: null, message: "DeepSeek TUI is not installed" };
    }
    let toml;
    try {
      toml = fs.readFileSync(cp, "utf-8");
    } catch (error) {
      if (error.code === "ENOENT") toml = "";
      else throw error;
    }
    const config = parseToml42(toml);
    return {
      installed: true,
      settings: config,
      hasYurRouter: refHasYurDeepseek42(config),
      configPath: cp,
    };
  };

  const CODEX42 = "model = \"gpt-5\"\n"
    + "model_provider = \"yurrouter\"\n"
    + "[model_providers.yurrouter]\n"
    + "name = \"YurRouter\"\n"
    + "base_url = \"http://localhost:20129/v1\"\n";
  const DEEPSEEK42 = "# YurRouter config\n"
    + "provider = \"openai\"\n"
    + "extra = unquoted value\n"
    + "10 = \"ten\"\n"
    + "2 = \"two\"\n"
    + "\n"
    + "[providers.openai]\n"
    + "base_url = \"http://localhost:20129/v1\"\n"
    + "api_key = \"sk-test\"\n"
    + "model = \"deepseek-chat\"\n"
    + "unknown line\n"
    + "\n"
    + "[providers.openai]\n"
    + "temperature = 0.7\n";
  write42(codexPath42, CODEX42);
  write42(deepseekPath42, DEEPSEEK42);

  const h42Codex = "/api/cli-tools/codex-settings";
  const h42Deepseek = "/api/cli-tools/deepseek-tui-settings";
  const cli42 = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: home42, PATH: PATH42_INSTALLED,
  });
  try {
    const hitsCli42 = fallbackHits;
    const rCodex = await rawReq(cli42.port, h42Codex, auth);
    check("codex-settings terpasang persis referensi + urutan kunci",
      [rCodex.status, rCodex.headers.vary,
       Object.keys(rCodex.json || {}), rCodex.json],
      [200, "Origin", ["installed", "config", "hasYurRouter", "configPath"],
       refCodex42(home42, true)]);
    const rDeepseek = await rawReq(cli42.port, h42Deepseek, auth);
    check("deepseek-tui-settings terpasang persis referensi + urutan kunci",
      [rDeepseek.status, rDeepseek.headers.vary,
       Object.keys(rDeepseek.json || {}), rDeepseek.json],
      [200, "Origin", ["installed", "settings", "hasYurRouter", "configPath"],
       refDeepseek42(home42, true)]);
    check("deepseek-tui-settings urutan kunci settings JS",
      [Object.keys(rDeepseek.json?.settings || {}),
       Object.keys(rDeepseek.json?.settings?.["providers.openai"] || {})],
      [["2", "10", "provider", "extra", "providers.openai"],
       ["base_url", "api_key", "model", "temperature"]]);
    check("codex-settings body byte-identik JSON.stringify referensi",
      rCodex.body, JSON.stringify(refCodex42(home42, true)));
    check("deepseek-tui-settings body byte-identik JSON.stringify referensi",
      rDeepseek.body, JSON.stringify(refDeepseek42(home42, true)));
    check("codex-settings query diabaikan",
      (await rawReq(cli42.port, `${h42Codex}?x=1`, auth)).json,
      refCodex42(home42, true));
    check("deepseek-tui-settings query diabaikan",
      (await rawReq(cli42.port, `${h42Deepseek}?x=1`, auth)).json,
      refDeepseek42(home42, true));
    check("codex-settings CLI token",
      (await rawReq(cli42.port, h42Codex,
        { "x-9r-cli-token": CLI_TOKEN })).json,
      refCodex42(home42, true));
    check("deepseek-tui-settings CLI token",
      (await rawReq(cli42.port, h42Deepseek,
        { "x-9r-cli-token": CLI_TOKEN })).json,
      refDeepseek42(home42, true));
    for (const [label, p] of [["codex", h42Codex], ["deepseek", h42Deepseek]]) {
      const r = await rawReq(cli42.port, p);
      check(`${label}-settings anon 401 + vary`,
        [r.status, r.json, r.headers.vary],
        [401, { error: "Unauthorized" }, "Origin"]);
    }
    setSettings({ requireLogin: false });
    check("codex/deepseek requireLogin=false lokal 200 + origin asing 401",
      [(await rawReq(cli42.port, h42Codex,
         { host: `127.0.0.1:${cli42.port}` })).status,
       (await rawReq(cli42.port, h42Codex,
         { origin: "https://evil.example" })).status,
       (await rawReq(cli42.port, h42Deepseek,
         { host: `127.0.0.1:${cli42.port}` })).status,
       (await rawReq(cli42.port, h42Deepseek,
         { origin: "https://evil.example" })).status],
      [200, 401, 200, 401]);
    setSettings({ password: "$2a$hash" });

    // Varian isi codex config.toml yang tetap dijawab Rust (raw string).
    for (const [label, content] of [
      ["file hilang", null],
      ["empty", ""],
      ["model_provider saja", 'model_provider = "yurrouter"'],
      ["section saja", "[model_providers.yurrouter]"],
      ["substring di tengah", 'x = "pre model_provider = \\"yurrouter\\" post"'],
      ["single quote", "model_provider = 'yurrouter'"],
      ["spasi beda", 'model_provider  =  "yurrouter"'],
      ["CRLF", 'model = "m"\r\nmodel_provider = "yurrouter"\r\n'],
      ["BOM + unicode", '\uFEFFmodel = "h\u00e9llo \ud83c\udd93"\n'],
      ["U+2028 di nilai", 'note = "a\u2028b"\nmodel = "m"'],
      ["JSON-like", '{"model_provider": "yurrouter"}'],
      ["section di komentar", '# [model_providers.yurrouter]\nmodel = "m"'],
    ]) {
      if (content === null) fs.rmSync(codexPath42);
      else write42(codexPath42, content);
      const r = await rawReq(cli42.port, h42Codex, auth);
      const ref = refCodex42(home42, true);
      check(`codex-settings ${label} sesuai referensi`,
        [r.status, r.json, r.body],
        [200, ref, JSON.stringify(ref)]);
    }
    write42(codexPath42, CODEX42);
    check("codex-settings pulih sesudah varian",
      (await rawReq(cli42.port, h42Codex, auth)).json,
      refCodex42(home42, true));

    // Fallback codex: >1 MiB, non-UTF8, direktori.
    for (const [label, prepare] of [
      ["file >1 MiB", () => write42(codexPath42, " ".repeat(1024 * 1024 + 10))],
      ["non-UTF8", () => { fs.rmSync(codexPath42, { force: true });
        write42(codexPath42, Buffer.from([0xff, 0xfe, 0x00])); }],
      ["direktori", () => { fs.rmSync(codexPath42, { force: true });
        fs.mkdirSync(codexPath42, { recursive: true }); }],
    ]) {
      prepare();
      const hits = fallbackHits;
      const r = await rawReq(cli42.port, h42Codex, auth);
      check(`codex-settings ${label} fallback Node`,
        [r.status, r.json?.fallback, r.json?.url, fallbackHits],
        [200, true, h42Codex, hits + 1]);
    }
    fs.rmSync(codexPath42, { recursive: true, force: true });
    write42(codexPath42, CODEX42);
    check("codex-settings pulih sesudah fallback",
      (await rawReq(cli42.port, h42Codex, auth)).json,
      refCodex42(home42, true));

    // Varian isi deepseek config.toml yang tetap dijawab Rust.
    for (const [label, content] of [
      ["file hilang", null],
      ["empty", ""],
      ["komentar dan kosong", "# c\n\n   \n# d"],
      ["root saja", 'provider = "openai"'],
      ["quoted dengan spasi", 'k = "a b"'],
      ["quoted berisi sama-dengan", 'k = "a=b"'],
      ["unquoted berisi sama-dengan", 'k = a=b'],
      ["quoted plus komentar", 'k = "a" # komentar'],
      ["quote di tengah", 'k = "a\\"b"'],
      ["key non-ASCII diabaikan", '\u00e9 = "x"\nprovider = "openai"'],
      ["key konstruktor own", 'constructor = "x"'],
      ["integer-like root dan section",
        '10 = "ten"\n2 = "two"\n[s10]\nb = "b"\n2 = "two"\n[s2]\na = "a"\n10 = "ten"'],
      ["duplikat section", '[s]\na = "1"\n[s]\nb = "2"'],
      ["section string tanpa assignment", 'section = "x"\n[section]\n'],
      ["section string kosong ditimpa object",
        'section = ""\n[section]\na = "y"'],
      ["duplikat key urutan tetap", 'a = "1"\nb = "2"\na = "3"'],
      ["section string lalu section lain",
        'section = "x"\n[section]\n[other]\na = "y"'],
      ["baris bertitik diabaikan",
        'providers.openai = "x"\n[providers.openai]\n'],
      ["malformed diabaikan",
        '= "x"\nkey =\nbad line\nprovider = "openai"'],
      ["BOM + NBSP + CRLF",
        '\uFEFF\u00A0provider\u00A0=\u00A0"openai"\u00A0\r\n[providers.openai]\r\nbase_url = "http://localhost:20129/v1"\r\n'],
      ["trailing newline ganda", 'provider = "openai"\n\n'],
    ]) {
      if (content === null) fs.rmSync(deepseekPath42);
      else write42(deepseekPath42, content);
      const r = await rawReq(cli42.port, h42Deepseek, auth);
      const ref = refDeepseek42(home42, true);
      check(`deepseek-tui-settings ${label} sesuai referensi`,
        [r.status, r.json, r.body],
        [200, ref, JSON.stringify(ref)]);
    }

    // Varian hasYurRouter deepseek-tui.
    for (const [label, content] of [
      ["localhost", 'provider = "openai"\n[providers.openai]\nbase_url = "http://localhost:20129/v1"'],
      ["127.0.0.1", 'provider = "openai"\n[providers.openai]\nbase_url = "http://127.0.0.1:20129/v1"'],
      ["0.0.0.0", 'provider = "openai"\n[providers.openai]\nbase_url = "http://0.0.0.0:20129/v1"'],
      ["host remote", 'provider = "openai"\n[providers.openai]\nbase_url = "https://api.example/v1"'],
      ["LOCALHOST kapital", 'provider = "openai"\n[providers.openai]\nbase_url = "http://LOCALHOST:1"'],
      ["substring localhost", 'provider = "openai"\n[providers.openai]\nbase_url = "http://mylocalhost.example"'],
      ["base_url kosong", 'provider = "openai"\n[providers.openai]\nbase_url = ""'],
      ["provider deepseek", 'provider = "deepseek"\n[providers.openai]\nbase_url = "http://localhost:1"'],
      ["provider hilang", '[providers.openai]\nbase_url = "http://localhost:1"'],
      ["provider unquoted openai", 'provider = openai\n[providers.openai]\nbase_url = "http://localhost:1"'],
      ["base_url unquoted 127", 'provider = "openai"\n[providers.openai]\nbase_url = 127.0.0.1:20129'],
      ["base_url unquoted 0", 'provider = "openai"\n[providers.openai]\nbase_url = 0.0.0.0:1'],
      ["base_url unquoted local", 'provider = "openai"\n[providers.openai]\nbase_url = local'],
      ["section openai string", 'provider = "openai"\nproviders.openai = "x"\n[providers.openai]\n'],
      ["section openai angka-like", 'provider = "openai"\n[providers.openai]\nbase_url = 1'],
    ]) {
      write42(deepseekPath42, content);
      const r = await rawReq(cli42.port, h42Deepseek, auth);
      const ref = refDeepseek42(home42, true);
      check(`deepseek-tui-settings hasYur ${label} sesuai referensi`,
        [r.status, r.json?.hasYurRouter, r.json, r.body],
        [200, ref.hasYurRouter, ref, JSON.stringify(ref)]);
    }

    // Fallback deepseek: parser tidak aman / >1 MiB / non-UTF8 / direktori.
    for (const [label, content] of [
      ["key __proto__", '__proto__ = "x"'],
      ["section constructor", '[constructor]\na = "x"'],
      ["section toString", '[toString]\na = "x"'],
      ["section __proto__", '[__proto__]\na = "x"'],
      ["lone CR", 'provider = "openai"\r[providers.openai]'],
      ["U+2028", 'provider = "openai"\u2028provider = "x"'],
      ["U+2029", 'provider = "openai"\u2029provider = "x"'],
      ["section menimpa string lalu assignment",
        'section = "x"\n[section]\na = "y"'],
    ]) {
      write42(deepseekPath42, content);
      const hits = fallbackHits;
      const r = await rawReq(cli42.port, h42Deepseek, auth);
      check(`deepseek-tui-settings ${label} fallback Node`,
        [r.status, r.json?.fallback, r.json?.url, fallbackHits],
        [200, true, h42Deepseek, hits + 1]);
    }
    for (const [label, prepare] of [
      ["file >1 MiB", () => write42(deepseekPath42, " ".repeat(1024 * 1024 + 10))],
      ["non-UTF8", () => write42(deepseekPath42, Buffer.from([0xff, 0xfe, 0x00]))],
      ["direktori", () => { fs.rmSync(deepseekPath42, { force: true });
        fs.mkdirSync(deepseekPath42, { recursive: true }); }],
    ]) {
      prepare();
      const hits = fallbackHits;
      const r = await rawReq(cli42.port, h42Deepseek, auth);
      check(`deepseek-tui-settings ${label} fallback Node`,
        [r.status, r.json?.fallback, r.json?.url, fallbackHits],
        [200, true, h42Deepseek, hits + 1]);
    }
    fs.rmSync(deepseekPath42, { recursive: true, force: true });
    write42(deepseekPath42, DEEPSEEK42);
    check("deepseek-tui-settings pulih sesudah fallback",
      (await rawReq(cli42.port, h42Deepseek, auth)).json,
      refDeepseek42(home42, true));
    check("codex/deepseek nol fallback kasus subset awal",
      fallbackHits,
      hitsCli42 + 3 + 8 + 3);
  } finally { cli42.child.kill(); }

  // Tanpa binary di PATH: deteksi via file config.
  const cli42b = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: home42b, PATH: PATH42_NOT,
  });
  try {
    const codexPath42b = path.join(home42b, ".codex", "config.toml");
    const deepseekPath42b = path.join(home42b, ".deepseek", "config.toml");
    for (const [label, p, keys, ref] of [
      ["codex", h42Codex, ["installed", "config", "message"],
        () => refCodex42(home42b, false)],
      ["deepseek", h42Deepseek, ["installed", "settings", "message"],
        () => refDeepseek42(home42b, false)],
    ]) {
      const r = await rawReq(cli42b.port, p, auth);
      check(`${label}-settings tidak terpasang persis referensi + urutan kunci`,
        [r.status, r.headers.vary, Object.keys(r.json || {}), r.json],
        [200, "Origin", keys, ref()]);
    }
    write42(codexPath42b, "model_provider = \"yurrouter\"\n");
    const cOnly = await rawReq(cli42b.port, h42Codex, auth);
    check("codex-settings file saja -> terpasang",
      [cOnly.status, cOnly.json], [200, refCodex42(home42b, false)]);
    check("deepseek-tui-settings tetap belum terpasang",
      (await rawReq(cli42b.port, h42Deepseek, auth)).json,
      refDeepseek42(home42b, false));
    write42(deepseekPath42b, "provider = \"openai\"\n[providers.openai]\nbase_url = \"http://127.0.0.1:1\"\n");
    const dOnly = await rawReq(cli42b.port, h42Deepseek, auth);
    check("deepseek-tui-settings file saja -> terpasang",
      [dOnly.status, dOnly.json], [200, refDeepseek42(home42b, false)]);
    fs.rmSync(codexPath42b);
    check("codex-settings file dihapus -> tidak terpasang lagi",
      (await rawReq(cli42b.port, h42Codex, auth)).json,
      refCodex42(home42b, false));
    fs.rmSync(deepseekPath42b);
    check("deepseek-tui-settings file dihapus -> tidak terpasang lagi",
      (await rawReq(cli42b.port, h42Deepseek, auth)).json,
      refDeepseek42(home42b, false));
  } finally { cli42b.child.kill(); }

  // Varian method/path/HEAD/header ganda: fallback Node.
  const cli42c = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: home42, PATH: PATH42_INSTALLED,
  });
  try {
    for (const [base, label, encoded] of [
      ["codex-settings", "codex", "/api/cli-tools/%63odex-settings"],
      ["deepseek-tui-settings", "deepseek",
        "/api/cli-tools/%64eepseek-tui-settings"],
    ]) {
      for (const [desc, method, p] of [
        ["POST method", "POST", `/api/cli-tools/${base}`],
        ["DELETE method", "DELETE", `/api/cli-tools/${base}`],
        ["PUT method", "PUT", `/api/cli-tools/${base}`],
        ["kapital", "GET", `/API/CLI-TOOLS/${base.toUpperCase()}`],
        ["trailing slash", "GET", `/api/cli-tools/${base}/`],
        ["subpath", "GET", `/api/cli-tools/${base}/extra`],
        ["persen-encode", "GET", encoded],
      ]) {
        const hits = fallbackHits;
        const r = await rawReq(cli42c.port, p, auth, method);
        check(`${label}-settings varian ${desc} fallback Node`,
          [r.status, r.json?.fallback, r.json?.url, fallbackHits],
          [200, true, p, hits + 1]);
      }
      {
        const hits = fallbackHits;
        const r = await rawReq(cli42c.port,
          `/api/cli-tools/${base}`, auth, "HEAD");
        check(`${label}-settings HEAD fallback Node`,
          [r.status, fallbackHits], [200, hits + 1]);
      }
      {
        const hits = fallbackHits;
        const buf = await new Promise((resolve, reject) => {
          const sock = net.connect(cli42c.port, "127.0.0.1", () => {
            sock.write(`GET /api/cli-tools/${base} HTTP/1.1\r\n` +
              "Host: 127.0.0.1\r\n" +
              `Cookie: ${auth.cookie}\r\nx-yur-public: 1\r\n` +
              "x-yur-public: 1\r\nConnection: close\r\n\r\n");
          });
          let data = "";
          const timer = setTimeout(() => {
            sock.destroy(); resolve(data);
          }, 5000);
          sock.on("data", (c) => data += c);
          sock.on("end", () => { clearTimeout(timer); resolve(data); });
          sock.on("error", (e) => { clearTimeout(timer); reject(e); });
        });
        check(`${label}-settings header x-yur-public ganda fallback`,
          [buf.includes('"fallback":true'), fallbackHits],
          [true, hits + 1]);
      }
    }
  } finally { cli42c.child.kill(); }

  // Mode publik: kedua route 404 sebelum handler.
  const pub42 = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    YUR_PUBLIC_MODE: "1", HOME: home42, PATH: PATH42_INSTALLED,
  });
  try {
    const pubHeaders42 = { "x-yur-public": "1", ...auth };
    for (const p of [h42Codex, h42Deepseek]) {
      const r = await rawReq(pub42.port, p, pubHeaders42);
      check(`mode publik ${p} 42 404`,
        [r.status, r.json, r.headers.vary],
        [404, { error: "Not found" }, "Origin"]);
    }
  } finally { pub42.child.kill(); }
}

// ===== Batch API #43: cli-tools grok-build-settings read-only =====
// GET /api/cli-tools/grok-build-settings (HOME/.grok/config.toml,
// parser regex parseGrokBuildConfig). Referensi parse memakai
// src/lib/grokBuildConfig.js hidup; route GET direplikasi persis.
{
  const net = await import("node:net");
  const repoRoot43 = path.resolve(here, "../../..");
  const routeSrc43 = fs.readFileSync(
    path.join(repoRoot43, "src/app/api/cli-tools/grok-build-settings/route.js"), "utf8");
  const libSrc43 = fs.readFileSync(
    path.join(repoRoot43, "src/lib/grokBuildConfig.js"), "utf8");
  check("batch43 source assert route grok-build-settings",
    [routeSrc43.includes('const getGrokDir = () => path.join(os.homedir(), ".grok");'),
     routeSrc43.includes('const getGrokConfigPath = () => path.join(getGrokDir(), "config.toml");'),
     routeSrc43.includes('const getGrokBinPath = () => path.join(getGrokDir(), "bin", "grok");'),
     routeSrc43.includes('await execAsync(isWindows ? "where grok" : "which grok", { windowsHide: true });'),
     routeSrc43.includes('if (error.code === "ENOENT") return "";'),
     routeSrc43.includes('const hasYurRouterConfig = (settings) => Boolean(settings?.model?.base_url);'),
     routeSrc43.includes('message: "Grok Build is not installed",'),
     routeSrc43.includes('return NextResponse.json({ error: "Failed to check grok-build settings" }, { status: 500 });')],
    [true, true, true, true, true, true, true, true]);
  check("batch43 source assert parser grokBuildConfig",
    [libSrc43.includes('export const GROK_MAIN_MODEL_SLOT = "yurrouter";'),
     libSrc43.includes('export const GROK_SUBAGENT_TYPES = ["general-purpose", "explore", "plan"];'),
     libSrc43.includes('const sectionRegExp = (section) =>'),
     libSrc43.includes('^\\\\[${escapeRegExp(section)}\\\\][ \\\\t]*\\\\r?\\\\n((?:(?!\\\\[)[^\\\\r\\\\n]*\\\\r?\\\\n?)*)'),
     libSrc43.includes('^[ \\\\t]*${escapeRegExp(key)}[ \\\\t]*=[ \\\\t]*"([^"]*)"'),
     libSrc43.includes('^[ \\\\t]*${escapeRegExp(key)}[ \\\\t]*=[ \\\\t]*([0-9]+(?:\\\\.[0-9]+)?)'),
     libSrc43.includes('const SUBAGENT_MODELS_SECTION = "subagents.models";'),
     libSrc43.includes('sectionRegExp(`model.${slot}`)')],
    [true, true, true, true, true, true, true, true]);

  const { parseGrokBuildConfig: refParseGrok43 } = await import(
    new URL("../../../src/lib/grokBuildConfig.js", import.meta.url));
  const binFake43 = path.join(tmp, "bin43-fake");
  const binEmpty43 = path.join(tmp, "bin43-empty");
  fs.mkdirSync(binFake43, { recursive: true });
  fs.mkdirSync(binEmpty43, { recursive: true });
  fs.writeFileSync(path.join(binFake43, "grok"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const PATH43_INSTALLED = `${binFake43}:/usr/bin:/bin`;
  const PATH43_NOT = `${binEmpty43}:/usr/bin:/bin`;
  const home43 = path.join(tmp, "home43");
  const home43b = path.join(tmp, "home43b");
  const h43 = "/api/cli-tools/grok-build-settings";
  const grokPath43 = path.join(home43, ".grok", "config.toml");
  const write43 = (file, content) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  };
  const refGrok43 = (home, whichOk) => {
    const cp = path.join(home, ".grok", "config.toml");
    const bp = path.join(home, ".grok", "bin", "grok");
    let installed = whichOk;
    if (!installed) {
      for (const candidate of [bp, cp]) {
        try { fs.accessSync(candidate); installed = true; break; } catch { /* try next */ }
      }
    }
    if (!installed) {
      return { installed: false, settings: null, message: "Grok Build is not installed" };
    }
    let toml;
    try {
      toml = fs.readFileSync(cp, "utf-8");
    } catch (error) {
      if (error.code === "ENOENT") toml = "";
      else throw error;
    }
    const settings = refParseGrok43(toml);
    return {
      installed: true,
      settings,
      hasYurRouter: Boolean(settings?.model?.base_url),
      configPath: cp,
    };
  };
  const GROK43 = [
    "# YurRouter grok config",
    "[models]",
    'default = "yurrouter"',
    "",
    "[subagents.models]",
    'general-purpose = "yurrouter-general-purpose"',
    'explore = "lain"',
    'plan = "yurrouter-plan"',
    "",
    "[model.yurrouter]",
    'model = "openai/gpt"',
    'base_url = "http://localhost:20129/v1"',
    'name = "YurRouter"',
    'api_key = "sk-x"',
    'api_backend = "chat_completions"',
    "context_window = 128000",
    "",
    "[model.yurrouter-general-purpose]",
    'model = "openai/mini"',
    'base_url = "http://127.0.0.1:1/v1"',
    "context_window = 32000.5",
    "",
    "[model.yurrouter-plan]",
    'model = "openai/plan"',
    'base_url = ""',
    "",
  ].join("\n");
  write43(grokPath43, GROK43);

  const cli43 = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: home43, PATH: PATH43_INSTALLED,
  });
  try {
    const rGrok43 = await rawReq(cli43.port, h43, auth);
    check("grok-build-settings terpasang persis referensi + urutan kunci",
      [rGrok43.status, rGrok43.headers.vary,
       Object.keys(rGrok43.json || {}), rGrok43.json],
      [200, "Origin",
       ["installed", "settings", "hasYurRouter", "configPath"],
       refGrok43(home43, true)]);
    check("grok-build-settings urutan kunci settings JS",
      [Object.keys(rGrok43.json?.settings || {}),
       Object.keys(rGrok43.json?.settings?.model || {}),
       Object.keys(rGrok43.json?.settings?.subagentModels || {}),
       Object.keys(rGrok43.json?.settings?.subagentMappings || {})],
      [["model", "default", "subagentModels", "subagentMappings"],
       ["model", "base_url", "name", "api_key", "api_backend", "context_window", "raw"],
       ["general-purpose", "explore", "plan"],
       ["general-purpose", "explore", "plan"]]);
    check("grok-build-settings body byte-identik JSON.stringify referensi",
      rGrok43.body, JSON.stringify(refGrok43(home43, true)));
    check("grok-build-settings query diabaikan",
      (await rawReq(cli43.port, `${h43}?x=1`, auth)).json,
      refGrok43(home43, true));
    check("grok-build-settings CLI token",
      (await rawReq(cli43.port, h43, { "x-9r-cli-token": CLI_TOKEN })).json,
      refGrok43(home43, true));
    {
      const rAnon = await rawReq(cli43.port, h43);
      check("grok-build-settings anon 401 + vary",
        [rAnon.status, rAnon.json, rAnon.headers.vary],
        [401, { error: "Unauthorized" }, "Origin"]);
    }
    setSettings({ requireLogin: false });
    check("grok-build-settings requireLogin=false lokal 200 + origin asing 401",
      [(await rawReq(cli43.port, h43,
         { host: `127.0.0.1:${cli43.port}` })).status,
       (await rawReq(cli43.port, h43,
         { origin: "https://evil.example" })).status],
      [200, 401]);
    setSettings({ password: "$2a$hash" });

    // Varian isi config.toml yang tetap dijawab Rust (subset pasti).
    for (const [label, content] of [
      ["empty", ""],
      ["tanpa section", 'model = "x"\nbase_url = "y"\n'],
      ["section EOF tanpa newline", '[model.yurrouter]'],
      ["header trailing spasi-tab", '[model.yurrouter] \t\nbase_url = "http://x"\n'],
      ["header trailing komentar", '[model.yurrouter] # c\nbase_url = "http://x"\n'],
      ["duplikat section", '[model.yurrouter]\nmodel = "first"\nbase_url = "http://first"\n'
        + '[model.yurrouter]\nmodel = "second"\nbase_url = "http://second"\n'],
      ["kurung siku di tengah nilai", '[model.yurrouter]\nmodel = "a[b"\nbase_url = "http://x"\n'
        + '[other]\nmodel = "z"\n'],
      ["nilai lintas baris", '[model.yurrouter]\nmodel = "line1\nline2"\nbase_url = "http://x"\n'],
      ["kutip belum ditutup", '[model.yurrouter]\nname = "unterminated\nname = "ok"\n'
        + 'base_url = "http://x"\n'],
      ["prefix key model_x", '[model.yurrouter]\nmodel_x = "no"\nmodel = "yes"\n'
        + 'base_url = "http://x"\n'],
      ["indentasi tab spasi", '[model.yurrouter]\n\t  base_url = "http://x"\n   model\t=\t"m"\n'],
      ["single quote tidak cocok", "[model.yurrouter]\nmodel = 'm'\nbase_url = 'http://x'\n"],
      ["komentar sesudah nilai", '[model.yurrouter]\nname = "a" # komentar\nbase_url = "http://x"\n'],
      ["baris kurung siku malformed menghentikan body",
        '[model.yurrouter]\nmodel = "m"\n[not real\nbase_url = "http://x"\n'],
      ["CRLF", '[models]\r\ndefault = "yurrouter"\r\n[model.yurrouter]\r\nmodel = "m"\r\n'
        + 'base_url = "http://x"\r\ncontext_window = 128000.0\r\n'],
      ["BOM sebelum section", '\uFEFF[model.yurrouter]\nbase_url = "http://x"\n'],
      ["context_window 00128", '[model.yurrouter]\nbase_url = "http://x"\n'
        + 'context_window = 00128\n'],
      ["context_window desimal", '[model.yurrouter]\nbase_url = "http://x"\n'
        + 'context_window = 128.50\n'],
      ["context_window nol", '[model.yurrouter]\nbase_url = "http://x"\ncontext_window = 0\n'],
      ["context_window nol desimal", '[model.yurrouter]\nbase_url = "http://x"\n'
        + 'context_window = 0.0\n'],
      ["context_window 1e3", '[model.yurrouter]\nbase_url = "http://x"\ncontext_window = 1e3\n'],
      ["context_window negatif", '[model.yurrouter]\nbase_url = "http://x"\n'
        + 'context_window = -5\n'],
      ["context_window titik depan", '[model.yurrouter]\nbase_url = "http://x"\n'
        + 'context_window = .5\n'],
      ["context_window titik akhir", '[model.yurrouter]\nbase_url = "http://x"\n'
        + 'context_window = 128.\n'],
      ["context_window overflow", '[model.yurrouter]\nbase_url = "http://x"\n'
        + `context_window = ${"9".repeat(400)}\n`],
      ["context_window max safe", '[model.yurrouter]\nbase_url = "http://x"\n'
        + 'context_window = 9007199254740991\n'],
      ["context_window 1e21 aman", '[model.yurrouter]\nbase_url = "http://x"\n'
        + 'context_window = 1000000000000000000000\n'],
      ["unicode dan backslash", '[model.yurrouter]\nname = "héllo 世界"\n'
        + 'api_key = "a\\b"\nbase_url = "http://x"\n'],
      ["section lain sebelum model", '[models]\ndefault = "x"\n[other]\nfoo = "bar"\n'
        + '[model.yurrouter]\nbase_url = "http://x"\n'],
      ["subagent mapping non-slot", '[subagents.models]\ngeneral-purpose = "custom-slot"\n'
        + 'explore = "yurrouter-explore"\nplan = "yurrouter-plan"\n'
        + '[model.custom-slot]\nbase_url = "http://should-not"\n'
        + '[model.yurrouter-explore]\nbase_url = "http://explore"\n'
        + '[model.yurrouter-plan]\nbase_url = "http://plan"\n'],
      ["model.yurrouterX bukan yurrouter", '[model.yurrouterX]\nbase_url = "http://x"\n'],
    ]) {
      write43(grokPath43, content);
      const r = await rawReq(cli43.port, h43, auth);
      const ref = refGrok43(home43, true);
      check(`grok-build-settings ${label} sesuai referensi`,
        [r.status, r.json, r.body],
        [200, ref, JSON.stringify(ref)]);
    }

    // Fallback: pola yang tidak dicerminkan aman -> proxy Node.
    const hitsFallback43 = fallbackHits;
    for (const [label, content] of [
      ["lone CR", '[model.yurrouter]\rbase_url = "http://x"'],
      ["U+2028", '[model.yurrouter]\nbase_url = "http://x"\u2028'],
      ["U+2029", '[model.yurrouter]\nbase_url = "http://x"\u2029'],
      ["context_window 1e20", '[model.yurrouter]\nbase_url = "http://x"\n'
        + 'context_window = 100000000000000000000\n'],
    ]) {
      write43(grokPath43, content);
      const hits = fallbackHits;
      const r = await rawReq(cli43.port, h43, auth);
      check(`grok-build-settings ${label} fallback Node`,
        [r.status, r.json?.fallback, r.json?.url, fallbackHits],
        [200, true, h43, hits + 1]);
    }
    for (const [label, prepare] of [
      ["file >1 MiB", () => write43(grokPath43, " ".repeat(1024 * 1024 + 10))],
      ["non-UTF8", () => write43(grokPath43, Buffer.from([0xff, 0xfe, 0x00]))],
      ["direktori", () => { fs.rmSync(grokPath43, { force: true });
        fs.mkdirSync(grokPath43, { recursive: true }); }],
    ]) {
      prepare();
      const hits = fallbackHits;
      const r = await rawReq(cli43.port, h43, auth);
      check(`grok-build-settings ${label} fallback Node`,
        [r.status, r.json?.fallback, r.json?.url, fallbackHits],
        [200, true, h43, hits + 1]);
    }
    check("grok-build-settings jumlah fallback tepat",
      fallbackHits, hitsFallback43 + 4 + 3);
    fs.rmSync(grokPath43, { recursive: true, force: true });
    write43(grokPath43, GROK43);
    const rRecover43 = await rawReq(cli43.port, h43, auth);
    check("grok-build-settings pulih sesudah fallback",
      [rRecover43.status, rRecover43.json],
      [200, refGrok43(home43, true)]);
  } finally { cli43.child.kill(); }

  // Tanpa binary di PATH: deteksi via ~/.grok/bin/grok atau config.
  const cli43b = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: home43b, PATH: PATH43_NOT,
  });
  try {
    const grokPath43b = path.join(home43b, ".grok", "config.toml");
    const grokBin43b = path.join(home43b, ".grok", "bin", "grok");
    const rNone = await rawReq(cli43b.port, h43, auth);
    check("grok-build-settings tidak terpasang persis referensi + urutan kunci",
      [rNone.status, rNone.headers.vary, Object.keys(rNone.json || {}), rNone.json],
      [200, "Origin", ["installed", "settings", "message"],
       refGrok43(home43b, false)]);
    write43(grokBin43b, "#!/bin/sh\nexit 0\n");
    const rBinOnly = await rawReq(cli43b.port, h43, auth);
    check("grok-build-settings bin saja -> terpasang, config ENOENT",
      [rBinOnly.status, rBinOnly.json], [200, refGrok43(home43b, false)]);
    fs.rmSync(grokBin43b);
    write43(grokPath43b, '[model.yurrouter]\nbase_url = "http://127.0.0.1:1/v1"\n');
    const rFileOnly = await rawReq(cli43b.port, h43, auth);
    check("grok-build-settings file saja -> terpasang",
      [rFileOnly.status, rFileOnly.json], [200, refGrok43(home43b, false)]);
    fs.rmSync(grokPath43b);
    const rGone = await rawReq(cli43b.port, h43, auth);
    check("grok-build-settings file dihapus -> tidak terpasang lagi",
      [rGone.status, rGone.json], [200, refGrok43(home43b, false)]);
  } finally { cli43b.child.kill(); }

  // HOME relatif -> fallback Node.
  const cli43rel = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: "relative-home43", PATH: PATH43_NOT,
  });
  try {
    const hits = fallbackHits;
    const r = await rawReq(cli43rel.port, h43, auth);
    check("grok-build-settings HOME relatif fallback Node",
      [r.status, r.json?.fallback, r.json?.url, fallbackHits],
      [200, true, h43, hits + 1]);
  } finally { cli43rel.child.kill(); }

  // Varian method/path/HEAD/header ganda: fallback Node.
  const cli43c = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: home43, PATH: PATH43_INSTALLED,
  });
  try {
    const base = "grok-build-settings";
    const encoded = "/api/cli-tools/%67rok-build-settings";
    for (const [desc, method, p] of [
      ["POST method", "POST", `/api/cli-tools/${base}`],
      ["DELETE method", "DELETE", `/api/cli-tools/${base}`],
      ["PUT method", "PUT", `/api/cli-tools/${base}`],
      ["kapital", "GET", `/API/CLI-TOOLS/${base.toUpperCase()}`],
      ["trailing slash", "GET", `/api/cli-tools/${base}/`],
      ["subpath", "GET", `/api/cli-tools/${base}/extra`],
      ["persen-encode", "GET", encoded],
    ]) {
      const hits = fallbackHits;
      const r = await rawReq(cli43c.port, p, auth, method);
      check(`grok-build-settings varian ${desc} fallback Node`,
        [r.status, r.json?.fallback, r.json?.url, fallbackHits],
        [200, true, p, hits + 1]);
    }
    {
      const hits = fallbackHits;
      const r = await rawReq(cli43c.port, `/api/cli-tools/${base}`, auth, "HEAD");
      check("grok-build-settings HEAD fallback Node",
        [r.status, fallbackHits], [200, hits + 1]);
    }
    {
      const hits = fallbackHits;
      const buf = await new Promise((resolve, reject) => {
        const sock = net.connect(cli43c.port, "127.0.0.1", () => {
          sock.write(`GET /api/cli-tools/${base} HTTP/1.1\r\n` +
            "Host: 127.0.0.1\r\n" +
            `Cookie: ${auth.cookie}\r\nx-yur-public: 1\r\n` +
            "x-yur-public: 1\r\nConnection: close\r\n\r\n");
        });
        let data = "";
        const timer = setTimeout(() => {
          sock.destroy(); resolve(data);
        }, 5000);
        sock.on("data", (c) => data += c);
        sock.on("end", () => { clearTimeout(timer); resolve(data); });
        sock.on("error", (e) => { clearTimeout(timer); reject(e); });
      });
      check("grok-build-settings header x-yur-public ganda fallback",
        [buf.includes('"fallback":true'), fallbackHits],
        [true, hits + 1]);
    }
  } finally { cli43c.child.kill(); }

  // Mode publik: route 404 sebelum handler.
  const pub43 = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    YUR_PUBLIC_MODE: "1", HOME: home43, PATH: PATH43_INSTALLED,
  });
  try {
    const pubHeaders43 = { "x-yur-public": "1", ...auth };
    const r = await rawReq(pub43.port, h43, pubHeaders43);
    check("mode publik grok-build-settings 43 404",
      [r.status, r.json, r.headers.vary],
      [404, { error: "Not found" }, "Origin"]);
  } finally { pub43.child.kill(); }
}

// ===== Batch API #44: cli-tools hermes-settings read-only =====
// GET /api/cli-tools/hermes-settings (HOME/.hermes/config.yaml atau
// HOME/.hermes/profiles/<name>/config.yaml, ?profile=). Referensi parser
// memakai src/app/api/cli-tools/hermes-settings/hermesYaml.js dan
// hermesProfiles.js hidup; route GET direplikasi persis.
{
  const net = await import("node:net");
  const repoRoot44 = path.resolve(here, "../../..");
  const routeSrc44 = fs.readFileSync(
    path.join(repoRoot44, "src/app/api/cli-tools/hermes-settings/route.js"), "utf8");
  const yamlSrc44 = fs.readFileSync(
    path.join(repoRoot44, "src/app/api/cli-tools/hermes-settings/hermesYaml.js"), "utf8");
  const profilesSrc44 = fs.readFileSync(
    path.join(repoRoot44, "src/app/api/cli-tools/hermes-settings/hermesProfiles.js"), "utf8");
  check("batch44 source assert route hermes-settings",
    [routeSrc44.includes('const command = isWindows ? "where hermes" : "which hermes";'),
     routeSrc44.includes('await fs.access(resolveHermesHome(null).configPath);'),
     routeSrc44.includes('return NextResponse.json({ installed: false, settings: null, message: "Hermes Agent is not installed" });'),
     routeSrc44.includes('return NextResponse.json({ error }, { status: 400 });'),
     routeSrc44.includes('return NextResponse.json({ error: `Hermes profile "${home.name}" not found` }, { status: 404 });'),
     routeSrc44.includes('return NextResponse.json({ error: "Failed to check hermes settings" }, { status: 500 });')],
    [true, true, true, true, true, true]);
  check("batch44 source assert hermesYaml/hermesProfiles",
    [yamlSrc44.includes('export const hasYurRouterConfig = (modelCfg) => {'),
     yamlSrc44.includes('return modelCfg.provider === "custom" && /localhost|127\\.0\\.0\\.1|0\\.0\\.0\\.0/.test(modelCfg.base_url);'),
     yamlSrc44.includes('cfg?.provider === "openai" && !!cfg?.base_url && cfg?.api_key === STT_API_KEY_REF;'),
     profilesSrc44.includes('export const PROFILE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;'),
     profilesSrc44.includes('throw new Error("Invalid Hermes profile name (letters, digits, - and _ only, max 64 chars)");'),
     profilesSrc44.includes('throw new Error("Invalid Hermes profile path");')],
    [true, true, true, true, true, true]);

  const {
    parseModelBlock: parseModel44,
    parseDelegationBlock: parseDelegation44,
    parseAuxRoles: parseAuxRoles44,
    parseSttBlock: parseStt44,
    hasYurRouterConfig: hasYur44,
    isYurRouterStt: isYurStt44,
  } = await import(new URL(
    "../../../src/app/api/cli-tools/hermes-settings/hermesYaml.js", import.meta.url));
  const { resolveHermesHome: resolveHermesHome44 } = await import(new URL(
    "../../../src/app/api/cli-tools/hermes-settings/hermesProfiles.js", import.meta.url));

  const binFake44 = path.join(tmp, "bin44-fake");
  const binEmpty44 = path.join(tmp, "bin44-empty");
  fs.mkdirSync(binFake44, { recursive: true });
  fs.mkdirSync(binEmpty44, { recursive: true });
  fs.writeFileSync(path.join(binFake44, "hermes"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const PATH44_INSTALLED = `${binFake44}:/usr/bin:/bin`;
  const PATH44_NOT = `${binEmpty44}:/usr/bin:/bin`;
  const home44 = path.join(tmp, "home44");
  const home44b = path.join(tmp, "home44b");
  const h44 = "/api/cli-tools/hermes-settings";
  const write44 = (file, content) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  };
  const refHermes44 = (home, profileParam, whichOk) => {
    const defaultConfig = path.join(home, ".hermes", "config.yaml");
    let installed = whichOk;
    if (!installed) {
      try { fs.accessSync(defaultConfig); installed = true; } catch { /* absen */ }
    }
    if (!installed) {
      return { status: 200, body: {
        installed: false, settings: null, message: "Hermes Agent is not installed" } };
    }
    let homeInfo;
    try {
      homeInfo = resolveHermesHome44(profileParam, path.join(home, ".hermes"));
    } catch (error) {
      return { status: 400, body: { error: error.message } };
    }
    if (!homeInfo.isDefault) {
      let isDir = false;
      try { isDir = fs.statSync(homeInfo.dir).isDirectory(); } catch { /* absen */ }
      if (!isDir) {
        return { status: 404,
          body: { error: `Hermes profile "${homeInfo.name}" not found` } };
      }
    }
    let yaml;
    try {
      yaml = fs.readFileSync(homeInfo.configPath, "utf-8");
    } catch (error) {
      if (error.code === "ENOENT") yaml = "";
      else return { status: 500, body: { error: "Failed to check hermes settings" } };
    }
    const model = parseModel44(yaml);
    const delegation = parseDelegation44(yaml);
    const auxiliary = parseAuxRoles44(yaml);
    const stt = parseStt44(yaml);
    return { status: 200, body: {
      installed: true,
      profile: {
        name: homeInfo.name, dir: homeInfo.dir, isDefault: homeInfo.isDefault,
      },
      settings: { model, delegation, auxiliary, stt },
      hasYurRouter: hasYur44(model) || hasYur44(delegation)
        || Object.values(auxiliary).some(hasYur44),
      hasYurRouterStt: isYurStt44(stt),
      configPath: homeInfo.configPath,
    } };
  };
  const HERMES44 = [
    "model:",
    '  default: "openai/gpt"',
    '  provider: "custom"',
    '  base_url: "http://localhost:20129/v1"',
    "  api_key: ${OPENAI_API_KEY}",
    "",
    "delegation:",
    '  model: "openai/mini"',
    '  provider: "custom"',
    '  base_url: "http://127.0.0.1:20129/v1"',
    "",
    "auxiliary:",
    "  10:",
    '    model: "openai/ten"',
    "    provider: custom",
    '    base_url: "http://0.0.0.0:20129/v1"',
    "  2:",
    '    model: "openai/two"',
    "    provider: other",
    '    base_url: "http://example.com/v1"',
    "  vision:",
    '    model: "openai/vision"',
    "    provider: custom",
    '    base_url: "http://localhost:20129/v1"',
    "  __proto__:",
    "    provider: custom",
    '    base_url: "http://localhost:20129/v1"',
    "  vision:",
    '    model: "openai/vision2"',
    "    provider: other",
    '    base_url: "http://example.com/2"',
    "",
    "stt:",
    '  enabled: "true"',
    '  provider: "openai"',
    "  openai:",
    '    model: "groq/whisper-large-v3"',
    '    base_url: "http://127.0.0.1:20129/v1"',
    "    api_key: ${OPENAI_API_KEY}",
    "",
  ].join("\n");
  const defaultConfig44 = path.join(home44, ".hermes", "config.yaml");
  const coderConfig44 = path.join(home44, ".hermes", "profiles", "coder", "config.yaml");
  write44(defaultConfig44, HERMES44);
  write44(coderConfig44, "model:\n  default: \"coder/model\"\n  provider: custom\n"
    + "  base_url: \"http://127.0.0.1:20129/v1\"\nstt:\n  provider: openai\n");
  fs.mkdirSync(path.join(home44, ".hermes", "profiles", "emptyprofile"),
    { recursive: true });
  write44(path.join(home44, ".hermes", "profiles", "notdir"), "x");

  const cli44 = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: home44, PATH: PATH44_INSTALLED,
  });
  try {
    const rDefault44 = await rawReq(cli44.port, h44, auth);
    check("hermes-settings default persis referensi + urutan kunci",
      [rDefault44.status, rDefault44.headers.vary,
       Object.keys(rDefault44.json || {}),
       Object.keys(rDefault44.json?.profile || {}),
       Object.keys(rDefault44.json?.settings || {}),
       rDefault44.json],
      [200, "Origin",
       ["installed", "profile", "settings", "hasYurRouter", "hasYurRouterStt", "configPath"],
       ["name", "dir", "isDefault"],
       ["model", "delegation", "auxiliary", "stt"],
       refHermes44(home44, null, true).body]);
    check("hermes-settings urutan kunci settings JS",
      [Object.keys(rDefault44.json?.settings?.model || {}),
       Object.keys(rDefault44.json?.settings?.delegation || {}),
       Object.keys(rDefault44.json?.settings?.auxiliary || {}),
       Object.keys(rDefault44.json?.settings?.stt || {})],
      [["default", "provider", "base_url", "api_key"],
       ["model", "provider", "base_url"],
       ["2", "10", "vision"],
       ["enabled", "provider", "model", "base_url", "api_key"]]);
    check("hermes-settings body byte-identik JSON.stringify referensi",
      rDefault44.body, JSON.stringify(refHermes44(home44, null, true).body));
    check("hermes-settings query lain diabaikan",
      (await rawReq(cli44.port, `${h44}?x=1`, auth)).json,
      refHermes44(home44, null, true).body);
    check("hermes-settings profile kosong = default",
      (await rawReq(cli44.port, `${h44}?profile=`, auth)).json,
      refHermes44(home44, "", true).body);
    check("hermes-settings profile default = default",
      (await rawReq(cli44.port, `${h44}?profile=default`, auth)).json,
      refHermes44(home44, "default", true).body);
    check("hermes-settings profile coder bernama",
      (await rawReq(cli44.port, `${h44}?profile=coder`, auth)).json,
      refHermes44(home44, "coder", true).body);
    check("hermes-settings profile coder plus spasi ter-trim",
      (await rawReq(cli44.port, `${h44}?profile=+coder+`, auth)).json,
      refHermes44(home44, " coder ", true).body);
    check("hermes-settings profile ter-encode",
      (await rawReq(cli44.port, `${h44}?profile=%20coder%20`, auth)).json,
      refHermes44(home44, " coder ", true).body);
    check("hermes-settings profile duplikat = yang pertama",
      (await rawReq(cli44.port, `${h44}?profile=coder&profile=bad+name`, auth)).json,
      refHermes44(home44, "coder", true).body);
    check("hermes-settings profil dir ada tanpa config.yaml -> ENOENT",
      (await rawReq(cli44.port, `${h44}?profile=emptyprofile`, auth)).json,
      refHermes44(home44, "emptyprofile", true).body);
    {
      const rNotFound = await rawReq(cli44.port, `${h44}?profile=notdir`, auth);
      check("hermes-settings profil bukan direktori 404 + vary",
        [rNotFound.status, rNotFound.json, rNotFound.headers.vary],
        [404, { error: 'Hermes profile "notdir" not found' }, "Origin"]);
    }
    {
      const rMissing = await rawReq(cli44.port, `${h44}?profile=hilang`, auth);
      check("hermes-settings profil tidak ada 404",
        [rMissing.status, rMissing.json],
        [404, { error: 'Hermes profile "hilang" not found' }]);
    }
    check("hermes-settings nama 64 char lolos nama lalu 404",
      (await rawReq(cli44.port, `${h44}?profile=${"a".repeat(64)}`, auth)).status, 404);
    check("hermes-settings nama 65 char 400",
      (await rawReq(cli44.port, `${h44}?profile=${"a".repeat(65)}`, auth)).status, 400);
    for (const [label, prof] of [
      ["spasi", "bad+name"],
      ["slash", "a%2Fb"],
      ["traversal", "..%2Fx"],
      ["underscore depan", "__proto__"],
      ["DEFAULT case-insensitive ditolak", "DEFAULT"],
    ]) {
      const rBad = await rawReq(cli44.port, `${h44}?profile=${prof}`, auth);
      check(`hermes-settings profil invalid ${label} 400`, [rBad.status, rBad.json],
        [400, { error: "Invalid Hermes profile name (letters, digits, - and _ only, max 64 chars)" }]);
    }
    check("hermes-settings CLI token",
      (await rawReq(cli44.port, h44, { "x-9r-cli-token": CLI_TOKEN })).json,
      refHermes44(home44, null, true).body);
    {
      const rAnon = await rawReq(cli44.port, h44);
      check("hermes-settings anon 401 + vary",
        [rAnon.status, rAnon.json, rAnon.headers.vary],
        [401, { error: "Unauthorized" }, "Origin"]);
    }
    setSettings({ requireLogin: false });
    check("hermes-settings requireLogin=false lokal 200 + origin asing 401",
      [(await rawReq(cli44.port, h44,
         { host: `127.0.0.1:${cli44.port}` })).status,
       (await rawReq(cli44.port, h44,
         { origin: "https://evil.example" })).status],
      [200, 401]);
    setSettings({ password: "$2a$hash" });

    // Varian isi config.yaml yang tetap dijawab Rust.
    for (const [label, content] of [
      ["empty", ""],
      ["model scalar sentinel", 'model: ""\n'],
      ["model kosong tanpa newline", "model:"],
      ["hanya provider top-level", "provider: custom\nbase_url: http://localhost:20129/v1\n"],
      ["aux only yurrouter",
        "auxiliary:\n  vision:\n    provider: custom\n"
        + "    base_url: http://localhost:20129/v1\n"],
      ["delegation only yurrouter",
        "delegation:\n  model: m\n  provider: custom\n"
        + "  base_url: http://0.0.0.0:20129/v1\n"],
      ["stt bukan yurrouter (api key lain)",
        "stt:\n  provider: openai\n  openai:\n"
        + "    base_url: http://127.0.0.1:20129/v1\n    api_key: k\n"],
      ["stt yurrouter tanpa enabled",
        "stt:\n  provider: openai\n  openai:\n"
        + "    base_url: http://127.0.0.1:20129/v1\n"
        + "    api_key: ${OPENAI_API_KEY}\n"],
      ["stt valueless openai lalu baris lain",
        "stt:\n  provider: openai\n  openai:\n"
        + "    model: \"m\"\n    base_url: \"http://127.0.0.1:20129/v1\"\n"
        + "    api_key: \"${OPENAI_API_KEY}\"\n  language: id\n"],
      ["stt direct kosong tidak menimpa?",
        "stt:\n  enabled:\n  provider: openai\n  openai:\n"
        + "    base_url: http://127.0.0.1:20129/v1\n    api_key: ${OPENAI_API_KEY}\n"],
      ["aux urutan integer + duplikat",
        "auxiliary:\n  10:\n    provider: custom\n    base_url: http://localhost:1/v1\n"
        + "  vision:\n    provider: custom\n    base_url: http://localhost:2/v1\n"
        + "  2:\n    provider: other\n    base_url: http://x/v1\n"
        + "  10:\n    model: dup\n    provider: other\n    base_url: http://x/v2\n"
        + "  __proto__:\n    provider: custom\n    base_url: http://localhost:3/v1\n"],
      ["CRLF penuh", HERMES44.replace(/\n/g, "\r\n")],
      ["tanpa newline akhir", HERMES44.replace(/\n$/, "")],
    ]) {
      write44(defaultConfig44, content);
      const r = await rawReq(cli44.port, h44, auth);
      const ref = refHermes44(home44, null, true);
      check(`hermes-settings varian ${label} persis referensi`,
        [r.status, r.json], [ref.status, ref.body]);
    }

    // Fallback Node utuh: file > 1 MiB, non-UTF8, direktori, lone CR, U+2028/U+2029.
    const hitsFallback44 = fallbackHits;
    for (const [label, prepare] of [
      ["file >1MiB", () => {
        write44(defaultConfig44, "model:\n  default: " + "a".repeat(1024 * 1024));
      }],
      ["non-UTF8", () => { write44(defaultConfig44, Buffer.from([0xff, 0xfe])); }],
      ["config.yaml direktori", () => {
        fs.rmSync(defaultConfig44, { recursive: true, force: true });
        fs.mkdirSync(defaultConfig44, { recursive: true });
      }],
      ["lone CR", () => { write44(defaultConfig44, "model:\r  provider: custom"); }],
      ["U+2028", () => {
        write44(defaultConfig44, "model:\n  provider: custom\u2028");
      }],
      ["U+2029", () => {
        write44(defaultConfig44, "model:\n  provider: custom\u2029");
      }],
    ]) {
      fs.rmSync(defaultConfig44, { recursive: true, force: true });
      prepare();
      const hits = fallbackHits;
      const r = await rawReq(cli44.port, h44, auth);
      check(`hermes-settings ${label} fallback Node`,
        [r.status, r.json?.fallback, r.json?.url, fallbackHits],
        [200, true, h44, hits + 1]);
    }
    check("hermes-settings jumlah fallback tepat",
      fallbackHits, hitsFallback44 + 6);
    fs.rmSync(defaultConfig44, { recursive: true, force: true });
    write44(defaultConfig44, HERMES44);
    {
      const rRecover44 = await rawReq(cli44.port, h44, auth);
      check("hermes-settings pulih sesudah fallback",
        [rRecover44.status, rRecover44.json],
        [200, refHermes44(home44, null, true).body]);
    }
  } finally { cli44.child.kill(); }

  // Tanpa binary di PATH: deteksi via ~/.hermes/config.yaml.
  const cli44b = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: home44b, PATH: PATH44_NOT,
  });
  try {
    const cfg44b = path.join(home44b, ".hermes", "config.yaml");
    {
      const rNone = await rawReq(cli44b.port, h44, auth);
      check("hermes-settings tidak terpasang persis referensi + urutan kunci",
        [rNone.status, rNone.headers.vary, Object.keys(rNone.json || {}), rNone.json],
        [200, "Origin", ["installed", "settings", "message"],
         refHermes44(home44b, null, false).body]);
    }
    write44(cfg44b, "model:\n  provider: custom\n  base_url: http://localhost:20129/v1\n");
    {
      const rFile = await rawReq(cli44b.port, h44, auth);
      check("hermes-settings config.yaml saja -> terpasang",
        [rFile.status, rFile.json], [200, refHermes44(home44b, null, false).body]);
    }
    fs.rmSync(cfg44b, { recursive: true, force: true });
    {
      const rGone = await rawReq(cli44b.port, h44, auth);
      check("hermes-settings config dihapus -> tidak terpasang lagi",
        [rGone.status, rGone.json], [200, refHermes44(home44b, null, false).body]);
    }
    fs.mkdirSync(cfg44b, { recursive: true });
    {
      const hits = fallbackHits;
      const rDir = await rawReq(cli44b.port, h44, auth);
      check("hermes-settings config.yaml direktori saja -> terpasang lalu fallback",
        [rDir.status, rDir.json?.fallback, rDir.json?.url, fallbackHits],
        [200, true, h44, hits + 1]);
    }
  } finally { cli44b.child.kill(); }

  // HOME relatif -> fallback Node.
  const cli44rel = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: "relative-home44", PATH: PATH44_NOT,
  });
  try {
    const hits = fallbackHits;
    const r = await rawReq(cli44rel.port, h44, auth);
    check("hermes-settings HOME relatif fallback Node",
      [r.status, r.json?.fallback, r.json?.url, fallbackHits],
      [200, true, h44, hits + 1]);
  } finally { cli44rel.child.kill(); }

  // Varian method/path/HEAD/header ganda: fallback Node.
  const cli44c = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: home44, PATH: PATH44_INSTALLED,
  });
  try {
    const base = "hermes-settings";
    const encoded = "/api/cli-tools/%68ermes-settings";
    for (const [desc, method, p] of [
      ["POST method", "POST", `/api/cli-tools/${base}`],
      ["DELETE method", "DELETE", `/api/cli-tools/${base}`],
      ["PUT method", "PUT", `/api/cli-tools/${base}`],
      ["kapital", "GET", `/API/CLI-TOOLS/${base.toUpperCase()}`],
      ["trailing slash", "GET", `/api/cli-tools/${base}/`],
      ["subpath", "GET", `/api/cli-tools/${base}/extra`],
      ["persen-encode", "GET", encoded],
    ]) {
      const hits = fallbackHits;
      const r = await rawReq(cli44c.port, p, auth, method);
      check(`hermes-settings varian ${desc} fallback Node`,
        [r.status, r.json?.fallback, r.json?.url, fallbackHits],
        [200, true, p, hits + 1]);
    }
    {
      const hits = fallbackHits;
      const r = await rawReq(cli44c.port, `/api/cli-tools/${base}`, auth, "HEAD");
      check("hermes-settings HEAD fallback Node",
        [r.status, fallbackHits], [200, hits + 1]);
    }
    {
      const hits = fallbackHits;
      const buf = await new Promise((resolve, reject) => {
        const sock = net.connect(cli44c.port, "127.0.0.1", () => {
          sock.write(`GET /api/cli-tools/${base} HTTP/1.1\r\n` +
            "Host: 127.0.0.1\r\n" +
            `Cookie: ${auth.cookie}\r\nx-yur-public: 1\r\n` +
            "x-yur-public: 1\r\nConnection: close\r\n\r\n");
        });
        let data = "";
        const timer = setTimeout(() => {
          sock.destroy(); resolve(data);
        }, 5000);
        sock.on("data", (c) => data += c);
        sock.on("end", () => { clearTimeout(timer); resolve(data); });
        sock.on("error", (e) => { clearTimeout(timer); reject(e); });
      });
      check("hermes-settings header x-yur-public ganda fallback",
        [buf.includes('"fallback":true'), fallbackHits],
        [true, hits + 1]);
    }
  } finally { cli44c.child.kill(); }

  // Mode publik: route 404 sebelum handler.
  const pub44 = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    YUR_PUBLIC_MODE: "1", HOME: home44, PATH: PATH44_INSTALLED,
  });
  try {
    const pubHeaders44 = { "x-yur-public": "1", ...auth };
    const r = await rawReq(pub44.port, h44, pubHeaders44);
    check("mode publik hermes-settings 44 404",
      [r.status, r.json, r.headers.vary],
      [404, { error: "Not found" }, "Origin"]);
  } finally { pub44.child.kill(); }
}

// ===== Batch API #45: cli-tools cowork-settings read-only =====
// GET /api/cli-tools/cowork-settings (HOME/.config/Claude-3p atau
// HOME/.config/Claude; configLibrary/_meta.json + <appliedId>.json JSONC).
// Referensi memakai src/shared/constants/coworkPlugins.js hidup; route GET
// direplikasi persis.
{
  const net = await import("node:net");
  const repoRoot45 = path.resolve(here, "../../..");
  const routeSrc45 = fs.readFileSync(
    path.join(repoRoot45, "src/app/api/cli-tools/cowork-settings/route.js"), "utf8");
  const plugSrc45 = fs.readFileSync(
    path.join(repoRoot45, "src/shared/constants/coworkPlugins.js"), "utf8");
  check("batch45 source assert route cowork-settings",
    [routeSrc45.includes('const PROVIDER = "gateway";'),
     routeSrc45.includes('return NextResponse.json({ installed: false, config: null, message: "Claude Desktop (Cowork mode) not detected" });'),
     routeSrc45.includes('const configPath = appliedId ? path.join(configDir, `${appliedId}.json`) : null;'),
     routeSrc45.includes('const hasYurRouter = !!(config?.inferenceProvider === PROVIDER && baseUrl);'),
     routeSrc45.includes('const stdioNames = new Set(LOCAL_STDIO_PLUGINS.map((p) => p.name));'),
     routeSrc45.includes('return NextResponse.json({ error: "Failed to read cowork settings" }, { status: 500 });')],
    [true, true, true, true, true, true]);
  check("batch45 source assert coworkPlugins",
    [plugSrc45.includes('function buildManagedMcpServers(plugins) {'),
     plugSrc45.includes('module.exports = { DEFAULT_PLUGINS, LOCAL_STDIO_PLUGINS, buildManagedMcpServers };'),
     plugSrc45.includes('name: "exa"'),
     plugSrc45.includes('name: "tavily"'),
     plugSrc45.includes('name: "browsermcp"')],
    [true, true, true, true, true]);

  const {
    DEFAULT_PLUGINS: DEFAULT_PLUGINS45,
    LOCAL_STDIO_PLUGINS: LOCAL_STDIO_PLUGINS45,
  } = await import(new URL("../../../src/shared/constants/coworkPlugins.js", import.meta.url));

  const h45 = "/api/cli-tools/cowork-settings";
  const write45 = (file, content) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  };
  const readJson45 = (filePath) => {
    try {
      const content = fs.readFileSync(filePath, "utf-8");
      const stripped = content.replace(/,(\s*[}\]])/g, "$1");
      return JSON.parse(stripped);
    } catch { return null; }
  };
  const refCowork45 = (home) => {
    const roots = [
      path.join(home, ".config", "Claude-3p"),
      path.join(home, ".config", "Claude"),
    ];
    let installed = false;
    for (const dir of roots) {
      try { fs.accessSync(dir); installed = true; break; } catch { /* next */ }
    }
    if (!installed) {
      return { status: 200, body: {
        installed: false, config: null,
        message: "Claude Desktop (Cowork mode) not detected" } };
    }
    const root = roots.find((dir) => {
      try { fs.accessSync(path.join(dir, "configLibrary")); return true; } catch { return false; }
    }) || roots[0];
    const configDir = path.join(root, "configLibrary");
    const meta = readJson45(path.join(configDir, "_meta.json"));
    const appliedId = meta?.appliedId || null;
    const configPath = appliedId ? path.join(configDir, `${appliedId}.json`) : null;
    const config = configPath ? readJson45(configPath) : null;
    const baseUrl = config?.inferenceGatewayBaseUrl || null;
    const models = Array.isArray(config?.inferenceModels)
      ? config.inferenceModels.map((m) => (typeof m === "string" ? m : m?.name)).filter(Boolean)
      : [];
    const managedMcp = Array.isArray(config?.managedMcpServers)
      ? config.managedMcpServers : [];
    const hasYurRouter = !!(config?.inferenceProvider === "gateway" && baseUrl);
    const stdioNames = new Set(LOCAL_STDIO_PLUGINS45.map((p) => p.name));
    const activeLocalNames = managedMcp
      .filter((m) => stdioNames.has(m.name) && typeof m.url === "string"
        && m.url.includes("/api/mcp/"))
      .map((m) => m.name);
    const activeCustomPlugins = managedMcp
      .filter((m) => m.custom || (!stdioNames.has(m.name)
        && typeof m.url === "string" && m.url.includes("/api/mcp/")))
      .map((m) => ({ name: m.name, url: m.url, transport: m.transport, custom: true }));
    return { status: 200, body: {
      installed: true,
      config,
      hasYurRouter,
      configPath,
      cowork: {
        appliedId,
        baseUrl,
        models,
        provider: config?.inferenceProvider || null,
        plugins: managedMcp
          .filter((m) => !m.custom && !(stdioNames.has(m.name)
            && typeof m.url === "string" && m.url.includes("/api/mcp/")))
          .map((m) => {
            const keys = m.toolPolicy ? Object.keys(m.toolPolicy) : [];
            const prefix = `${m.name}-`;
            const bare = new Set();
            for (const k of keys) {
              let t = k;
              while (t.startsWith(prefix)) t = t.slice(prefix.length);
              bare.add(t);
            }
            const def = DEFAULT_PLUGINS45.find((d) => d.name === m.name);
            const toolNames = def && Array.isArray(def.toolNames)
              ? def.toolNames : Array.from(bare);
            return { name: m.name, url: m.url, transport: m.transport,
              oauth: !!m.oauth, toolNames };
          }),
        localPlugins: activeLocalNames,
        customPlugins: activeCustomPlugins,
      },
      defaultPlugins: DEFAULT_PLUGINS45,
      localStdioPlugins: LOCAL_STDIO_PLUGINS45,
    } };
  };

  const COWORK45_CONFIG = `{
  "2": "dua",
  "1": "satu",
  "inferenceProvider": "gateway",
  "inferenceGatewayBaseUrl": "http://localhost:20129/v1",
  "inferenceModels": ["model-a", {"name": "model-b"}, {"name": ""}, {"name": null},
    {"name": false}, {"name": 0}, {"name": 5}, {"name": ["x"]}, {"name": {"a": 1}}, 5, null, {}, []],
  "managedMcpServers": [
    {"name": "browsermcp", "url": "http://localhost:20129/api/mcp/browsermcp/sse",
     "transport": "sse", "toolPolicy": {"browsermcp-browser_click": "allow"}},
    {"name": "custom-one", "url": "http://localhost:20129/api/mcp/custom-one/sse",
     "custom": true},
    {"name": "custom-two", "url": "https://example.invalid/mcp", "transport": "http", "custom": 1},
    {"name": "other", "url": "http://localhost:20129/api/mcp/other/sse", "transport": "sse"},
    {"name": "exa", "url": "https://mcp.exa.ai/mcp", "transport": "http", "oauth": 0,
     "toolPolicy": {"exa-web_search_exa": "allow", "exa-exa-web_search_exa": "allow"}},
    {"name": "tavily", "url": "https://mcp.tavily.com/mcp", "oauth": "yes"},
    {"name": "acme", "url": "https://acme.invalid/mcp", "oauth": 1,
     "toolPolicy": {"10": "allow", "2": "allow", "acme-foo": "allow",
       "acme-acme-foo": "allow", "acme-10": "allow", "bar": "allow"}},
    {"url": "https://noname.invalid/mcp", "transport": "http",
     "toolPolicy": {"undefined-x": "allow"}}
  ],
  "nested": {"10": "a", "2": "b", "z": [1, {"2": "c", "1": "d"}]},
}`;
  const home45 = path.join(tmp, "home45");
  const cfgDir45 = path.join(home45, ".config", "Claude-3p", "configLibrary");
  const meta45 = path.join(cfgDir45, "_meta.json");
  const cfg45 = path.join(cfgDir45, "id-1.json");
  write45(meta45, '{"appliedId": "id-1",}');
  write45(cfg45, COWORK45_CONFIG);
  const home45none = path.join(tmp, "home45none");
  fs.mkdirSync(home45none, { recursive: true });

  const cli45 = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4", HOME: home45,
  });
  try {
    const rDefault45 = await rawReq(cli45.port, h45, auth);
    const refDefault45 = refCowork45(home45);
    check("cowork-settings kompleks persis referensi + urutan kunci",
      [rDefault45.status, rDefault45.headers.vary,
       Object.keys(rDefault45.json || {}),
       Object.keys(rDefault45.json?.cowork || {}),
       rDefault45.json],
      [200, "Origin",
       ["installed", "config", "hasYurRouter", "configPath", "cowork",
        "defaultPlugins", "localStdioPlugins"],
       ["appliedId", "baseUrl", "models", "provider", "plugins",
        "localPlugins", "customPlugins"],
       refDefault45.body]);
    check("cowork-settings plugins urutan dan nama",
      [(rDefault45.json?.cowork?.plugins || []).map((p) => p.name),
       (rDefault45.json?.cowork?.plugins || []).map((p) => p.toolNames)],
      [["other", "exa", "tavily", "acme", undefined],
       [[], ["web_search_exa", "web_fetch_exa"],
        ["tavily_search", "tavily_extract", "tavily_crawl", "tavily_map"],
        ["2", "10", "foo", "bar"],
        ["x"]]]);
    check("cowork-settings customPlugins dan localPlugins",
      [rDefault45.json?.cowork?.customPlugins, rDefault45.json?.cowork?.localPlugins],
      [[
        { name: "custom-one", url: "http://localhost:20129/api/mcp/custom-one/sse", custom: true },
        { name: "custom-two", url: "https://example.invalid/mcp", transport: "http", custom: true },
        { name: "other", url: "http://localhost:20129/api/mcp/other/sse", transport: "sse", custom: true },
      ], ["browsermcp"]]);
    check("cowork-settings models filter(Boolean) mempertahankan nilai truthy",
      rDefault45.json?.cowork?.models,
      ["model-a", "model-b", 5, ["x"], { a: 1 }]);
    check("cowork-settings urutan kunci config integer + nested",
      [Object.keys(rDefault45.json?.config || {}),
       Object.keys(rDefault45.json?.config?.nested || {}),
       Object.keys(rDefault45.json?.config?.nested?.z?.[1] || {})],
      [["1", "2", "inferenceProvider", "inferenceGatewayBaseUrl",
        "inferenceModels", "managedMcpServers", "nested"],
       ["2", "10", "z"], ["1", "2"]]);
    check("cowork-settings body byte-identik JSON.stringify referensi",
      rDefault45.body, JSON.stringify(refDefault45.body));
    {
      const rQuery = await rawReq(cli45.port, `${h45}?x=1`, auth);
      check("cowork-settings query diabaikan",
        [rQuery.status, rQuery.json], [200, refCowork45(home45).body]);
    }
    check("cowork-settings CLI token",
      (await rawReq(cli45.port, h45, { "x-9r-cli-token": CLI_TOKEN })).json,
      refCowork45(home45).body);
    {
      const rAnon = await rawReq(cli45.port, h45);
      check("cowork-settings anon 403 lokal-only + vary",
        [rAnon.status, rAnon.json, rAnon.headers.vary],
        [403, { error: "Local only: CLI token required" }, "Origin"]);
    }
    {
      const remote = { ...auth, "x-forwarded-for": "203.0.113.9" };
      const rRemote = await rawReq(cli45.port, h45, remote);
      check("cowork-settings sesi valid non-lokal 403 lokal-only",
        [rRemote.status, rRemote.json, rRemote.headers.vary],
        [403, { error: "Local only: CLI token required" }, "Origin"]);
      const rCliRemote = await rawReq(cli45.port, h45,
        { "x-9r-cli-token": CLI_TOKEN, "x-forwarded-for": "203.0.113.9" });
      check("cowork-settings CLI token non-lokal diizinkan",
        [rCliRemote.status, rCliRemote.json],
        [200, refCowork45(home45).body]);
    }
    setSettings({ requireLogin: false });
    check("cowork-settings requireLogin=false lokal 200 + origin asing/non-lokal 403",
      [(await rawReq(cli45.port, h45, { host: `127.0.0.1:${cli45.port}` })).status,
       (await rawReq(cli45.port, h45, { origin: "https://evil.example" })).status,
       (await rawReq(cli45.port, h45, { "x-forwarded-for": "203.0.113.9" })).status],
      [200, 403, 403]);
    setSettings({ password: "$2a$hash" });

    // Variasi file: config hilang, JSON rusak, meta rusak / tanpa appliedId.
    fs.rmSync(cfg45);
    {
      const r = await rawReq(cli45.port, h45, auth);
      check("cowork-settings config hilang -> config null configPath tetap",
        [r.status, r.json], [200, refCowork45(home45).body]);
    }
    write45(cfg45, "{rusak");
    {
      const r = await rawReq(cli45.port, h45, auth);
      check("cowork-settings config JSON rusak -> config null",
        [r.status, r.json], [200, refCowork45(home45).body]);
    }
    write45(cfg45, COWORK45_CONFIG);
    write45(meta45, "{rusak");
    {
      const r = await rawReq(cli45.port, h45, auth);
      check("cowork-settings meta JSON rusak -> appliedId null",
        [r.status, r.json], [200, refCowork45(home45).body]);
    }
    write45(meta45, '{"appliedId": ""}');
    {
      const r = await rawReq(cli45.port, h45, auth);
      check("cowork-settings meta appliedId kosong -> null",
        [r.status, r.json], [200, refCowork45(home45).body]);
    }
    write45(meta45, '{"appliedId": "id-1",}');

    // Fallback Node utuh: numerik tidak aman, non-string appliedId,
    // > 1 MiB, non-UTF8, direktori.
    const hitsFallback45 = fallbackHits;
    for (const [label, prepare, cleanup] of [
      ["config angka 1.0", () => write45(cfg45, '{"inferenceProvider": "gateway", "n": 1.0}'),
        () => write45(cfg45, COWORK45_CONFIG)],
      ["config angka -0", () => write45(cfg45, '{"inferenceProvider": "gateway", "n": -0}'),
        () => write45(cfg45, COWORK45_CONFIG)],
      ["appliedId angka", () => write45(meta45, '{"appliedId": 123}'),
        () => write45(meta45, '{"appliedId": "id-1",}')],
      ["config >1MiB", () => write45(cfg45, '{"x": "' + "a".repeat(1024 * 1024) + '"}'),
        () => write45(cfg45, COWORK45_CONFIG)],
      ["config non-UTF8", () => write45(cfg45, Buffer.from([0xff, 0xfe])),
        () => write45(cfg45, COWORK45_CONFIG)],
      ["config direktori", () => {
        fs.rmSync(cfg45, { recursive: true, force: true });
        fs.mkdirSync(cfg45, { recursive: true });
      }, () => {
        fs.rmSync(cfg45, { recursive: true, force: true });
        write45(cfg45, COWORK45_CONFIG);
      }],
    ]) {
      prepare();
      const hits = fallbackHits;
      const r = await rawReq(cli45.port, h45, auth);
      cleanup();
      check(`cowork-settings ${label} fallback Node`,
        [r.status, r.json?.fallback, r.json?.url, fallbackHits],
        [200, true, h45, hits + 1]);
    }
    check("cowork-settings jumlah fallback tepat",
      fallbackHits, hitsFallback45 + 6);
    {
      const rRecover = await rawReq(cli45.port, h45, auth);
      check("cowork-settings pulih sesudah fallback",
        [rRecover.status, rRecover.json], [200, refCowork45(home45).body]);
    }

    // Varian method/path/HEAD/header ganda: fallback Node.
    const base45 = "cowork-settings";
    const encoded45 = "/api/cli-tools/%63owork-settings";
    for (const [desc, method, p] of [
      ["POST method", "POST", `/api/cli-tools/${base45}`],
      ["DELETE method", "DELETE", `/api/cli-tools/${base45}`],
      ["PUT method", "PUT", `/api/cli-tools/${base45}`],
      ["kapital", "GET", `/API/CLI-TOOLS/${base45.toUpperCase()}`],
      ["trailing slash", "GET", `/api/cli-tools/${base45}/`],
      ["subpath", "GET", `/api/cli-tools/${base45}/extra`],
      ["persen-encode", "GET", encoded45],
    ]) {
      const hits = fallbackHits;
      const r = await rawReq(cli45.port, p, auth, method);
      check(`cowork-settings varian ${desc} fallback Node`,
        [r.status, r.json?.fallback, r.json?.url, fallbackHits],
        [200, true, p, hits + 1]);
    }
    {
      const hits = fallbackHits;
      const r = await rawReq(cli45.port, h45, auth, "HEAD");
      check("cowork-settings HEAD fallback Node",
        [r.status, fallbackHits], [200, hits + 1]);
    }
    {
      const hits = fallbackHits;
      const buf = await new Promise((resolve, reject) => {
        const sock = net.connect(cli45.port, "127.0.0.1", () => {
          sock.write(`GET ${h45} HTTP/1.1\r\n` +
            "Host: 127.0.0.1\r\n" +
            `Cookie: ${auth.cookie}\r\nx-yur-public: 1\r\n` +
            "x-yur-public: 1\r\nConnection: close\r\n\r\n");
        });
        let data = "";
        const timer = setTimeout(() => { sock.destroy(); resolve(data); }, 5000);
        sock.on("data", (c) => data += c);
        sock.on("end", () => { clearTimeout(timer); resolve(data); });
        sock.on("error", (e) => { clearTimeout(timer); reject(e); });
      });
      check("cowork-settings header x-yur-public ganda fallback",
        [buf.includes('"fallback":true'), fallbackHits], [true, hits + 1]);
    }
  } finally { cli45.child.kill(); }

  // Root cadangan: Claude-3p ada tanpa configLibrary, Claude punya.
  const home45b = path.join(tmp, "home45b");
  fs.mkdirSync(path.join(home45b, ".config", "Claude-3p"), { recursive: true });
  const cfgDir45b = path.join(home45b, ".config", "Claude", "configLibrary");
  write45(path.join(cfgDir45b, "_meta.json"), '{"appliedId": "abc"}');
  write45(path.join(cfgDir45b, "abc.json"),
    '{"inferenceProvider": "other", "inferenceGatewayBaseUrl": "", "inferenceModels": []}');
  const cli45b = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4", HOME: home45b,
  });
  try {
    const r = await rawReq(cli45b.port, h45, auth);
    check("cowork-settings root cadangan Claude",
      [r.status, r.json?.configPath, r.json],
      [200, path.join(cfgDir45b, "abc.json"), refCowork45(home45b).body]);
  } finally { cli45b.child.kill(); }

  // Terpasang (Claude ada) tapi tanpa configLibrary di root mana pun.
  const home45c = path.join(tmp, "home45c");
  fs.mkdirSync(path.join(home45c, ".config", "Claude"), { recursive: true });
  // Root kandidat Claude berupa file: root[0] (Claude-3p) tetap dipakai
  // dan hasilnya sama dengan referensi.
  const home45file = path.join(tmp, "home45file");
  write45(path.join(home45file, ".config", "Claude"), "bukan dir");
  // Root kandidat pertama (Claude-3p) berupa file -> path <file>/configLibrary
  // ENOTDIR -> fallback aman.
  const home45file2 = path.join(tmp, "home45file2");
  write45(path.join(home45file2, ".config", "Claude-3p"), "bukan dir");

  // Tidak terpasang.
  const cli45c = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4", HOME: home45none,
  });
  try {
    const rNone = await rawReq(cli45c.port, h45, auth);
    check("cowork-settings tidak terpasang persis referensi + urutan kunci",
      [rNone.status, rNone.headers.vary, Object.keys(rNone.json || {}), rNone.json],
      [200, "Origin", ["installed", "config", "message"], refCowork45(home45none).body]);
  } finally { cli45c.child.kill(); }

  const cli45d = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4", HOME: home45c,
  });
  try {
    const r = await rawReq(cli45d.port, h45, auth);
    check("cowork-settings terpasang tanpa configLibrary",
      [r.status, r.json], [200, refCowork45(home45c).body]);
  } finally { cli45d.child.kill(); }

  const cli45e = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4", HOME: home45file,
  });
  try {
    const r = await rawReq(cli45e.port, h45, auth);
    check("cowork-settings root Claude file persis referensi",
      [r.status, r.json], [200, refCowork45(home45file).body]);
  } finally { cli45e.child.kill(); }

  const cli45f = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4", HOME: home45file2,
  });
  try {
    const hits = fallbackHits;
    const r = await rawReq(cli45f.port, h45, auth);
    check("cowork-settings root Claude-3p file ENOTDIR fallback Node",
      [r.status, r.json?.fallback, r.json?.url, fallbackHits],
      [200, true, h45, hits + 1]);
  } finally { cli45f.child.kill(); }

  // HOME relatif -> fallback Node.
  const cli45rel = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: "relative-home45",
  });
  try {
    const hits = fallbackHits;
    const r = await rawReq(cli45rel.port, h45, auth);
    check("cowork-settings HOME relatif fallback Node",
      [r.status, r.json?.fallback, r.json?.url, fallbackHits],
      [200, true, h45, hits + 1]);
  } finally { cli45rel.child.kill(); }

  // Mode publik: route 404 sebelum handler.
  const pub45 = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    YUR_PUBLIC_MODE: "1", HOME: home45,
  });
  try {
    const pubHeaders45 = { "x-yur-public": "1", ...auth };
    const r = await rawReq(pub45.port, h45, pubHeaders45);
    check("mode publik cowork-settings 45 404",
      [r.status, r.json, r.headers.vary],
      [404, { error: "Not found" }, "Origin"]);
  } finally { pub45.child.kill(); }
}

// ===== Batch API #46: cli-tools codewhale/forge/jcode-settings read-only =====
// GET /api/cli-tools/codewhale-settings (HOME/.codewhale/config.toml),
// GET /api/cli-tools/forge-settings (HOME/.forge/config.toml),
// GET /api/cli-tools/jcode-settings (HOME/.jcode/config.toml + hasYurRouter).
// Referensi memakai parseTOML confbox asli; route GET direplikasi persis.
{
  const net = await import("node:net");
  const repoRoot46 = path.resolve(here, "../../..");
  const cwSrc46 = fs.readFileSync(
    path.join(repoRoot46, "src/app/api/cli-tools/codewhale-settings/route.js"), "utf8");
  const forgeSrc46 = fs.readFileSync(
    path.join(repoRoot46, "src/app/api/cli-tools/forge-settings/route.js"), "utf8");
  const jcodeSrc46 = fs.readFileSync(
    path.join(repoRoot46, "src/app/api/cli-tools/jcode-settings/route.js"), "utf8");
  const guardSrc46 = fs.readFileSync(
    path.join(repoRoot46, "src/dashboardGuard.js"), "utf8");
  check("batch46 source assert codewhale settings", [
    cwSrc46.includes('const getCodewhaleDir = () => path.join(os.homedir(), ".codewhale");'),
    cwSrc46.includes('const getCodewhaleConfigPath = () => path.join(getCodewhaleDir(), "config.toml");'),
    cwSrc46.includes('const command = isWindows ? "where codewhale" : "which codewhale";'),
    cwSrc46.includes('if (content) config = parseTOML(content);'),
    cwSrc46.includes('return content.includes("managed by YurRouter") || content.includes("localhost:20129");'),
    cwSrc46.includes('message: "CodeWhale CLI is not installed",'),
    cwSrc46.includes('return NextResponse.json({ error: { message: err.message } }, { status: 500 });'),
  ], [true, true, true, true, true, true, true]);
  check("batch46 source assert forge settings", [
    forgeSrc46.includes('const getForgeDir = () => path.join(os.homedir(), ".forge");'),
    forgeSrc46.includes('const getForgeConfigPath = () => path.join(getForgeDir(), "config.toml");'),
    forgeSrc46.includes('const command = isWindows ? "where forge" : "which forge";'),
    forgeSrc46.includes('if (content) config = parseTOML(content);'),
    forgeSrc46.includes('return content.includes("managed by YurRouter") || content.includes("localhost:20129");'),
    forgeSrc46.includes('message: "ForgeCode CLI is not installed",'),
    forgeSrc46.includes('return NextResponse.json({ error: { message: err.message } }, { status: 500 });'),
  ], [true, true, true, true, true, true, true]);
  check("batch46 source assert jcode settings", [
    jcodeSrc46.includes('const getJcodeConfigDir = () => path.join(os.homedir(), ".jcode");'),
    jcodeSrc46.includes('const getConfigPath = () => path.join(getJcodeConfigDir(), "config.toml");'),
    jcodeSrc46.includes('const command = isWindows ? "where jcode" : "which jcode";'),
    jcodeSrc46.includes('return parseTOML(content);'),
    jcodeSrc46.includes('return { providers: {} };'),
    jcodeSrc46.includes('if (!config || !config.providers) return false;'),
    jcodeSrc46.includes('if (providers["yurrouter"]) return true;'),
    jcodeSrc46.includes('if (provider.base_url && provider.base_url.includes("localhost:20129")) {'),
    jcodeSrc46.includes('message: "jcode not installed. Install via: curl -fsSL https://raw.githubusercontent.com/1jehuang/jcode/master/scripts/install.sh | bash",'),
  ], [true, true, true, true, true, true, true, true, true]);
  // Ketiganya BUKAN LOCAL_ONLY_PATHS: guard umum (401 Unauthorized),
  // bukan 403 local-only seperti cowork-settings.
  check("batch46 bukan local-only di dashboardGuard", [
    guardSrc46.includes('const LOCAL_ONLY_PATHS = ['),
    guardSrc46.includes('"/api/cli-tools/cowork-settings"'),
    !guardSrc46.includes('"/api/cli-tools/codewhale-settings"'),
    !guardSrc46.includes('"/api/cli-tools/forge-settings"'),
    !guardSrc46.includes('"/api/cli-tools/jcode-settings"'),
  ], [true, true, true, true, true]);

  const { parseTOML: parseToml46 } = await import("confbox");
  const binFake46 = path.join(tmp, "bin46-fake");
  const binEmpty46 = path.join(tmp, "bin46-empty");
  fs.mkdirSync(binFake46, { recursive: true });
  fs.mkdirSync(binEmpty46, { recursive: true });
  for (const name of ["codewhale", "forge", "jcode"]) {
    fs.writeFileSync(path.join(binFake46, name),
      "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  }
  const PATH46_INSTALLED = `${binFake46}:/usr/bin:/bin`;
  const PATH46_NOT = `${binEmpty46}:/usr/bin:/bin`;
  const write46 = (file, content) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  };
  const h46Cw = "/api/cli-tools/codewhale-settings";
  const h46Forge = "/api/cli-tools/forge-settings";
  const h46Jcode = "/api/cli-tools/jcode-settings";
  const CW_MSG46 = "CodeWhale CLI is not installed";
  const FORGE_MSG46 = "ForgeCode CLI is not installed";
  const JCODE_MSG46 = "jcode not installed. Install via: curl -fsSL https://raw.githubusercontent.com/1jehuang/jcode/master/scripts/install.sh | bash";
  const refTomlTool46 = (home, tool, notInstalled, whichOk) => {
    const configPath = path.join(home, `.${tool}`, "config.toml");
    let installed = whichOk;
    if (!installed) {
      try { fs.accessSync(configPath); installed = true; } catch { installed = false; }
    }
    if (!installed) {
      return { installed: false, config: null, message: notInstalled };
    }
    let content = null;
    try { content = fs.readFileSync(configPath, "utf-8"); } catch { content = null; }
    let config = null;
    try { if (content) config = parseToml46(content); } catch {}
    const hasYurRouter = content
      ? (content.includes("managed by YurRouter")
        || content.includes("localhost:20129"))
      : false;
    return { installed: true, config, hasYurRouter, configPath };
  };
  const refJcode46 = (home, whichOk) => {
    const configDir = path.join(home, ".jcode");
    const configPath = path.join(configDir, "config.toml");
    let installed = whichOk;
    if (!installed) {
      try { fs.accessSync(configDir); installed = true; } catch { installed = false; }
    }
    if (!installed) {
      return { installed: false, message: JCODE_MSG46 };
    }
    let config;
    try {
      const content = fs.readFileSync(configPath, "utf-8");
      config = parseToml46(content);
    } catch {
      config = { providers: {} };
    }
    let hasYurRouter = false;
    if (config && config.providers) {
      const providers = config.providers;
      if (providers["yurrouter"]) {
        hasYurRouter = true;
      } else {
        for (const [name, provider] of Object.entries(providers)) {
          if (provider.base_url
            && provider.base_url.includes("localhost:20129")) {
            hasYurRouter = true;
            break;
          }
        }
      }
    }
    return { installed: true, config, hasYurRouter, configPath };
  };

  const CODEWHALE46_CONFIG = `# CodeWhale config - managed by YurRouter
"2" = "dua"
"10" = "sepuluh"
z = "akhir"
[tools]
enabled = true
[openai]
base_url = "http://localhost:20129/v1"
api_key = "rahasia-dummy"
model = "yurrouter/model"
[nested]
a.b = 1
nums = [1, 1.0, 1.5, 1e3, -0.0, 0x10, 0o7, 0b101, 1_000]
inline = { x = 1, y = { "2" = "b", "1" = "a" } }
esc = "tab\\there\\u00e9"
lit = 'raw\\path'
ml = """
line1
line2"""
[[servers]]
name = "satu"
[[servers]]
name = "dua"
`;
  const FORGE46_CONFIG = `# Forge config
model = "forge-model"
"10" = 10
"2" = 2
[models.default]
provider = "yurrouter"
base_url = "http://localhost:20129/v1"
[providers]
[providers.yurrouter]
type = "openai"
a.b.c = 3
a.b.d = 4
`;
  const JCODE46_CONFIG = `# Jcode config
"10" = "sepuluh"
"2" = "dua"
[providers.alpha]
type = "openai-compatible"
base_url = "https://api.example.invalid/v1"
[providers.beta]
base_url = "http://localhost:20129/v1"
[providers.gamma]
base_url = "http://127.0.0.1:20129/v1"
extra = { nested = [true, { k = "v" }], num = 1.0 }
`;
  const home46 = path.join(tmp, "home46");
  const cwPath46 = path.join(home46, ".codewhale", "config.toml");
  const forgePath46 = path.join(home46, ".forge", "config.toml");
  const jcodePath46 = path.join(home46, ".jcode", "config.toml");
  write46(cwPath46, CODEWHALE46_CONFIG);
  write46(forgePath46, FORGE46_CONFIG);
  write46(jcodePath46, JCODE46_CONFIG);

  const cli46 = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: home46, PATH: PATH46_NOT,
  });
  try {
    const rCw46 = await rawReq(cli46.port, h46Cw, auth);
    const refCw46 = refTomlTool46(home46, "codewhale", CW_MSG46, false);
    check("codewhale-settings terpasang persis referensi + urutan kunci",
      [rCw46.status, rCw46.headers.vary,
       Object.keys(rCw46.json || {}), rCw46.json],
      [200, "Origin",
       ["installed", "config", "hasYurRouter", "configPath"], refCw46]);
    const rForge46 = await rawReq(cli46.port, h46Forge, auth);
    const refForge46 = refTomlTool46(home46, "forge", FORGE_MSG46, false);
    check("forge-settings terpasang persis referensi + urutan kunci",
      [rForge46.status, rForge46.headers.vary,
       Object.keys(rForge46.json || {}), rForge46.json],
      [200, "Origin",
       ["installed", "config", "hasYurRouter", "configPath"], refForge46]);
    const rJcode46 = await rawReq(cli46.port, h46Jcode, auth);
    const refJcode46a = refJcode46(home46, false);
    check("jcode-settings terpasang persis referensi + urutan kunci",
      [rJcode46.status, rJcode46.headers.vary,
       Object.keys(rJcode46.json || {}), rJcode46.json],
      [200, "Origin",
       ["installed", "config", "hasYurRouter", "configPath"], refJcode46a]);
    check("codewhale-settings urutan kunci TOML integer + nested",
      [Object.keys(rCw46.json?.config || {}),
       Object.keys(rCw46.json?.config?.nested?.inline || {}),
       Object.keys(rCw46.json?.config?.nested?.inline?.y || {}),
       rCw46.json?.config?.servers],
      [["2", "10", "z", "tools", "openai", "nested", "servers"],
       ["x", "y"], ["1", "2"],
       [{ name: "satu" }, { name: "dua" }]]);
    check("codewhale-settings nilai angka, escape, literal, multiline",
      [rCw46.json?.config?.nested?.nums,
       rCw46.json?.config?.nested?.esc,
       rCw46.json?.config?.nested?.lit,
       rCw46.json?.config?.nested?.ml,
       rCw46.json?.config?.nested?.a],
      [[1, 1, 1.5, 1000, 0, 16, 7, 5, 1000],
       "tab\there\u00e9", "raw\\path", "line1\nline2", { b: 1 }]);
    check("forge-settings urutan kunci + dotted key",
      [Object.keys(rForge46.json?.config || {}),
       rForge46.json?.config?.providers?.yurrouter],
      [["2", "10", "model", "models", "providers"],
       { type: "openai", a: { b: { c: 3, d: 4 } } }]);
    check("jcode-settings urutan kunci + providers",
      [Object.keys(rJcode46.json?.config || {}),
       Object.keys(rJcode46.json?.config?.providers || {}),
       rJcode46.json?.config?.providers?.gamma],
      [["2", "10", "providers"], ["alpha", "beta", "gamma"],
       { base_url: "http://127.0.0.1:20129/v1",
         extra: { nested: [true, { k: "v" }], num: 1 } }]);
    check("codewhale-settings body byte-identik JSON.stringify referensi",
      rCw46.body, JSON.stringify(refCw46));
    check("forge-settings body byte-identik JSON.stringify referensi",
      rForge46.body, JSON.stringify(refForge46));
    check("jcode-settings body byte-identik JSON.stringify referensi",
      rJcode46.body, JSON.stringify(refJcode46a));
    for (const [label, p, ref] of [
      ["codewhale", h46Cw, refCw46],
      ["forge", h46Forge, refForge46],
      ["jcode", h46Jcode, refJcode46a],
    ]) {
      const rQ = await rawReq(cli46.port, `${p}?x=1`, auth);
      check(`${label}-settings query diabaikan`,
        [rQ.status, rQ.json], [200, ref]);
      const rCli = await rawReq(cli46.port, p,
        { "x-9r-cli-token": CLI_TOKEN });
      check(`${label}-settings CLI token`,
        [rCli.status, rCli.json], [200, ref]);
      const rAnon = await rawReq(cli46.port, p);
      check(`${label}-settings anon 401 + vary`,
        [rAnon.status, rAnon.json, rAnon.headers.vary],
        [401, { error: "Unauthorized" }, "Origin"]);
      const remote46 = { ...auth, "x-forwarded-for": "203.0.113.9" };
      const rRemote = await rawReq(cli46.port, p, remote46);
      check(`${label}-settings sesi valid non-lokal 200 (bukan local-only)`,
        [rRemote.status, rRemote.json], [200, ref]);
    }
    check("codewhale-settings CLI token non-lokal 200",
      [(await rawReq(cli46.port, h46Cw,
        { "x-9r-cli-token": CLI_TOKEN,
          "x-forwarded-for": "203.0.113.9" })).status], [200]);
    setSettings({ requireLogin: false });
    check("codewhale/forge/jcode requireLogin=false lokal 200 + origin asing 401",
      [(await rawReq(cli46.port, h46Cw,
         { host: `127.0.0.1:${cli46.port}` })).status,
       (await rawReq(cli46.port, h46Cw,
         { origin: "https://evil.example" })).status,
       (await rawReq(cli46.port, h46Forge,
         { host: `127.0.0.1:${cli46.port}` })).status,
       (await rawReq(cli46.port, h46Forge,
         { origin: "https://evil.example" })).status,
       (await rawReq(cli46.port, h46Jcode,
         { host: `127.0.0.1:${cli46.port}` })).status,
       (await rawReq(cli46.port, h46Jcode,
         { origin: "https://evil.example" })).status],
      [200, 401, 200, 401, 200, 401]);
    setSettings({ password: "$2a$hash" });

    // Varian isi config TOML untuk codewhale + forge (kode GET sama).
    for (const [tool, h46, file, msg] of [
      ["codewhale", h46Cw, cwPath46, CW_MSG46],
      ["forge", h46Forge, forgePath46, FORGE_MSG46],
    ]) {
      const original46 = tool === "codewhale"
        ? CODEWHALE46_CONFIG : FORGE46_CONFIG;
      for (const [label, content] of [
        ["file hilang", null],
        ["empty", ""],
        ["whitespace saja", "   \n\t\n"],
        ["komentar saja", "# hello\n"],
        ["komentar YurRouter", "# managed by YurRouter\n"],
        ["malformed dengan penanda", "a = 1\na = 2\n# localhost:20129\n"],
        ["malformed tanpa penanda", "a = \n"],
        ["BOM", "\uFEFFa = 1\n"],
        ["integer besar", "a = 9007199254740993\n"],
        ["max safe integer", "a = 9007199254740991\n"],
        ["float 1234567890123456.0", "a = 1234567890123456.0\n"],
        ["kunci integer", '"10" = 1\n"2" = 2\nz = 3\n'],
        ["inline dan array", 'a = { b = [1, { c = "x" }], d.e = true }\n'],
        ["inline dotted valid", "a = { b.c = 1, b.d = 2 }\n"],
        ["inline redefinition (confbox throw)",
          "a = { b = { c = 1 }, b.d = 2 }\n"],
      ]) {
        if (content === null) fs.rmSync(file, { force: true });
        else write46(file, content);
        const r = await rawReq(cli46.port, h46, auth);
        const ref = refTomlTool46(home46, tool, msg, false);
        check(`${tool}-settings ${label} sesuai referensi`,
          [r.status, r.json, r.body],
          [200, ref, JSON.stringify(ref)]);
      }
      write46(file, original46);
      check(`${tool}-settings pulih sesudah varian`,
        (await rawReq(cli46.port, h46, auth)).json,
        refTomlTool46(home46, tool, msg, false));

      // Fallback Node utuh: tanggal/waktu, non-finite, format float
      // beda JS, non-UTF8, > 1 MiB, direktori.
      const hitsFallback46 = fallbackHits;
      for (const [label, prepare, cleanup] of [
        ["tanggal", () => write46(file, "a = 1979-05-27\n"),
          () => write46(file, original46)],
        ["waktu", () => write46(file, "a = 07:32:00\n"),
          () => write46(file, original46)],
        ["waktu tanpa detik", () => write46(file, "a = 07:32\n"),
          () => write46(file, original46)],
        ["surrogate tunggal", () => write46(file, "a = \"\\uD800\"\n"),
          () => write46(file, original46)],
        ["inf", () => write46(file, "a = inf\n"),
          () => write46(file, original46)],
        ["nan", () => write46(file, "a = nan\n"),
          () => write46(file, original46)],
        ["float 1.0e20", () => write46(file, "a = 1.0e20\n"),
          () => write46(file, original46)],
        ["float 0.000001", () => write46(file, "a = 0.000001\n"),
          () => write46(file, original46)],
        ["non-UTF8", () => {
          fs.rmSync(file, { force: true });
          write46(file, Buffer.from([0xff, 0xfe, 0x00]));
        }, () => write46(file, original46)],
        ["file >1 MiB", () =>
          write46(file, " ".repeat(1024 * 1024 + 10)),
          () => write46(file, original46)],
        ["direktori", () => {
          fs.rmSync(file, { force: true });
          fs.mkdirSync(file, { recursive: true });
        }, () => {
          fs.rmSync(file, { recursive: true, force: true });
          write46(file, original46);
        }],
      ]) {
        prepare();
        const hits = fallbackHits;
        const r = await rawReq(cli46.port, h46, auth);
        cleanup();
        check(`${tool}-settings ${label} fallback Node`,
          [r.status, r.json?.fallback, r.json?.url, fallbackHits],
          [200, true, h46, hits + 1]);
      }
      check(`${tool}-settings jumlah fallback tepat`,
        fallbackHits, hitsFallback46 + 11);
      check(`${tool}-settings pulih sesudah fallback`,
        (await rawReq(cli46.port, h46, auth)).json,
        refTomlTool46(home46, tool, msg, false));
    }

    // Varian isi config jcode + hasYurRouter.
    for (const [label, content] of [
      ["file hilang", null],
      ["kosong", ""],
      ["komentar saja", "# c\n"],
      ["providers.yurrouter truthy",
        '[providers.yurrouter]\nbase_url = "https://example.invalid"\n'],
      ["yurrouter false + provider lokal",
        'providers.yurrouter = false\n[providers.other]\nbase_url = "http://localhost:20129/v1"\n'],
      ["yurrouter false tanpa match",
        'providers.yurrouter = false\n[providers.other]\nbase_url = "https://example.invalid"\n'],
      ["providers array match",
        'providers = [{ base_url = "http://localhost:20129/v1" }]\n'],
      ["providers array tanpa match",
        'providers = [{ base_url = "https://example.invalid" }, { base_url = "" }]\n'],
      ["providers string", 'providers = "yurrouter"\n'],
      ["providers angka", "providers = 5\n"],
      ["providers bool", "providers = true\n"],
      ["providers array angka", "providers = [1, 2]\n"],
      ["tanpa providers", "a = 1\n"],
      ["urutan integer: match lebih dulu bukan TypeError",
        '[providers."10"]\nbase_url = 5\n[providers."2"]\nbase_url = "http://localhost:20129/v1"\n'],
      ["malformed", "a = \n"],
      ["base_url kosong + alpha", '[providers.a]\nbase_url = ""\n'],
      ["float 1234567890123456.0", "a = 1234567890123456.0\n"],
    ]) {
      if (content === null) fs.rmSync(jcodePath46, { force: true });
      else write46(jcodePath46, content);
      const r = await rawReq(cli46.port, h46Jcode, auth);
      const ref = refJcode46(home46, false);
      check(`jcode-settings ${label} sesuai referensi`,
        [r.status, r.json, r.body],
        [200, ref, JSON.stringify(ref)]);
    }
    write46(jcodePath46, JCODE46_CONFIG);
    check("jcode-settings pulih sesudah varian",
      (await rawReq(cli46.port, h46Jcode, auth)).json,
      refJcode46(home46, false));

    // Fallback jcode: base_url truthy non-string (TypeError JS),
    // urutan integer yang menaruh non-string lebih dulu, tanggal.
    const hitsFallbackJ46 = fallbackHits;
    for (const [label, content] of [
      ["base_url angka TypeError", "[providers.a]\nbase_url = 5\n"],
      ["urutan integer: non-string lebih dulu TypeError",
        '[providers."2"]\nbase_url = 5\n[providers."10"]\nbase_url = "http://localhost:20129/v1"\n'],
      ["tanggal", "a = 1979-05-27\n"],
      ["surrogate tunggal", 'a = "\\uD800"\n'],
      ["inf", "a = inf\n"],
      ["non-UTF8", Buffer.from([0xff, 0xfe, 0x00])],
      [">1 MiB", " ".repeat(1024 * 1024 + 10)],
    ]) {
      write46(jcodePath46, content);
      const hits = fallbackHits;
      const r = await rawReq(cli46.port, h46Jcode, auth);
      check(`jcode-settings ${label} fallback Node`,
        [r.status, r.json?.fallback, r.json?.url, fallbackHits],
        [200, true, h46Jcode, hits + 1]);
    }
    write46(jcodePath46, JCODE46_CONFIG);
    check("jcode-settings jumlah fallback tepat",
      fallbackHits, hitsFallbackJ46 + 7);
    check("jcode-settings pulih sesudah fallback",
      (await rawReq(cli46.port, h46Jcode, auth)).json,
      refJcode46(home46, false));
  } finally { cli46.child.kill(); }

  // Deteksi `which` via PATH (home kosong): terpasang tanpa file config.
  const home46b = path.join(tmp, "home46b");
  fs.mkdirSync(home46b, { recursive: true });
  const cli46b = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: home46b, PATH: PATH46_INSTALLED,
  });
  try {
    check("which codewhale -> terpasang config null",
      [(await rawReq(cli46b.port, h46Cw, auth)).json],
      [refTomlTool46(home46b, "codewhale", CW_MSG46, true)]);
    check("which forge -> terpasang config null",
      [(await rawReq(cli46b.port, h46Forge, auth)).json],
      [refTomlTool46(home46b, "forge", FORGE_MSG46, true)]);
    check("which jcode -> terpasang config providers kosong",
      [(await rawReq(cli46b.port, h46Jcode, auth)).json],
      [refJcode46(home46b, true)]);
    write46(path.join(home46b, ".codewhale", "config.toml"), "a = 1\n");
    write46(path.join(home46b, ".forge", "config.toml"), "b = 2\n");
    write46(path.join(home46b, ".jcode", "config.toml"),
      "[providers.yurrouter]\nbase_url = \"http://localhost:20129/v1\"\n");
    check("which + file -> config diparse",
      [(await rawReq(cli46b.port, h46Cw, auth)).json,
       (await rawReq(cli46b.port, h46Forge, auth)).json,
       (await rawReq(cli46b.port, h46Jcode, auth)).json],
      [refTomlTool46(home46b, "codewhale", CW_MSG46, true),
       refTomlTool46(home46b, "forge", FORGE_MSG46, true),
       refJcode46(home46b, true)]);
  } finally { cli46b.child.kill(); }

  // Tanpa which dan tanpa file/dir -> belum terpasang.
  const home46c = path.join(tmp, "home46c");
  fs.mkdirSync(home46c, { recursive: true });
  const cli46c = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: home46c, PATH: PATH46_NOT,
  });
  try {
    const rCwNone = await rawReq(cli46c.port, h46Cw, auth);
    check("codewhale-settings tidak terpasang persis referensi + urutan kunci",
      [rCwNone.status, rCwNone.headers.vary,
       Object.keys(rCwNone.json || {}), rCwNone.json],
      [200, "Origin", ["installed", "config", "message"],
       refTomlTool46(home46c, "codewhale", CW_MSG46, false)]);
    const rForgeNone = await rawReq(cli46c.port, h46Forge, auth);
    check("forge-settings tidak terpasang persis referensi + urutan kunci",
      [rForgeNone.status, rForgeNone.headers.vary,
       Object.keys(rForgeNone.json || {}), rForgeNone.json],
      [200, "Origin", ["installed", "config", "message"],
       refTomlTool46(home46c, "forge", FORGE_MSG46, false)]);
    const rJcodeNone = await rawReq(cli46c.port, h46Jcode, auth);
    check("jcode-settings tidak terpasang persis referensi + urutan kunci",
      [rJcodeNone.status, rJcodeNone.headers.vary,
       Object.keys(rJcodeNone.json || {}), rJcodeNone.json],
      [200, "Origin", ["installed", "message"], refJcode46(home46c, false)]);
    write46(path.join(home46c, ".codewhale", "config.toml"), "a = 1\n");
    check("file codewhale saja -> terpasang, lainnya belum",
      [(await rawReq(cli46c.port, h46Cw, auth)).json,
       (await rawReq(cli46c.port, h46Forge, auth)).json,
       (await rawReq(cli46c.port, h46Jcode, auth)).json],
      [refTomlTool46(home46c, "codewhale", CW_MSG46, false),
       refTomlTool46(home46c, "forge", FORGE_MSG46, false),
       refJcode46(home46c, false)]);
    fs.mkdirSync(path.join(home46c, ".jcode"), { recursive: true });
    check("dir jcode saja -> terpasang config default",
      [(await rawReq(cli46c.port, h46Jcode, auth)).json],
      [refJcode46(home46c, false)]);
    fs.rmSync(path.join(home46c, ".codewhale", "config.toml"));
    check("file codewhale dihapus -> belum terpasang lagi",
      [(await rawReq(cli46c.port, h46Cw, auth)).json],
      [refTomlTool46(home46c, "codewhale", CW_MSG46, false)]);
  } finally { cli46c.child.kill(); }

  // HOME relatif -> fallback Node utuh untuk ketiganya.
  const cli46rel = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: "relative-home46", PATH: PATH46_INSTALLED,
  });
  try {
    const hits = fallbackHits;
    const rs = [];
    for (const p of [h46Cw, h46Forge, h46Jcode]) {
      const r = await rawReq(cli46rel.port, p, auth);
      rs.push([r.status, r.json?.fallback, r.json?.url]);
    }
    check("codewhale/forge/jcode HOME relatif fallback Node",
      [rs, fallbackHits],
      [[[200, true, h46Cw], [200, true, h46Forge],
        [200, true, h46Jcode]], hits + 3]);
  } finally { cli46rel.child.kill(); }

  // Varian method/path/HEAD/header ganda: fallback Node.
  const cli46d = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: home46, PATH: PATH46_INSTALLED,
  });
  try {
    for (const [base, label, encoded] of [
      ["codewhale-settings", "codewhale", "/api/cli-tools/%63odewhale-settings"],
      ["forge-settings", "forge", "/api/cli-tools/%66orge-settings"],
      ["jcode-settings", "jcode", "/api/cli-tools/%6acode-settings"],
    ]) {
      for (const [desc, method, p] of [
        ["POST method", "POST", `/api/cli-tools/${base}`],
        ["DELETE method", "DELETE", `/api/cli-tools/${base}`],
        ["PUT method", "PUT", `/api/cli-tools/${base}`],
        ["kapital", "GET", `/API/CLI-TOOLS/${base.toUpperCase()}`],
        ["trailing slash", "GET", `/api/cli-tools/${base}/`],
        ["subpath", "GET", `/api/cli-tools/${base}/extra`],
        ["persen-encode", "GET", encoded],
      ]) {
        const hits = fallbackHits;
        const r = await rawReq(cli46d.port, p, auth, method);
        check(`${label}-settings varian ${desc} fallback Node`,
          [r.status, r.json?.fallback, r.json?.url, fallbackHits],
          [200, true, p, hits + 1]);
      }
      {
        const hits = fallbackHits;
        const r = await rawReq(cli46d.port,
          `/api/cli-tools/${base}`, auth, "HEAD");
        check(`${label}-settings HEAD fallback Node`,
          [r.status, fallbackHits], [200, hits + 1]);
      }
      {
        const hits = fallbackHits;
        const buf = await new Promise((resolve, reject) => {
          const sock = net.connect(cli46d.port, "127.0.0.1", () => {
            sock.write(`GET /api/cli-tools/${base} HTTP/1.1\r\n` +
              "Host: 127.0.0.1\r\n" +
              `Cookie: ${auth.cookie}\r\nx-yur-public: 1\r\n` +
              "x-yur-public: 1\r\nConnection: close\r\n\r\n");
          });
          let data = "";
          const timer = setTimeout(() => {
            sock.destroy(); resolve(data);
          }, 5000);
          sock.on("data", (c) => data += c);
          sock.on("end", () => { clearTimeout(timer); resolve(data); });
          sock.on("error", (e) => { clearTimeout(timer); reject(e); });
        });
        check(`${label}-settings header x-yur-public ganda fallback`,
          [buf.includes('"fallback":true'), fallbackHits],
          [true, hits + 1]);
      }
    }
  } finally { cli46d.child.kill(); }

  // Mode publik: ketiga route 404 sebelum handler.
  const pub46 = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    YUR_PUBLIC_MODE: "1", HOME: home46, PATH: PATH46_INSTALLED,
  });
  try {
    const pubHeaders46 = { "x-yur-public": "1", ...auth };
    for (const p of [h46Cw, h46Forge, h46Jcode]) {
      const r = await rawReq(pub46.port, p, pubHeaders46);
      check(`mode publik ${p} 46 404`,
        [r.status, r.json, r.headers.vary],
        [404, { error: "Not found" }, "Origin"]);
    }
  } finally { pub46.child.kill(); }
}

// ===== Batch API #47: cli-tools all-statuses read-only =====
// GET /api/cli-tools/all-statuses: gabungan 19 status CLI tool dalam satu
// round-trip, urutan kunci persis STATUS_GETTERS. Referensi memakai route JS
// asli lewat jiti (alias @ + open-sse), dengan HOME/PATH/XDG_CONFIG_HOME
// diatur per panggilan sama seperti env sidecar.
{
  const net = await import("node:net");
  const repoRoot47 = path.resolve(here, "../../..");
  const allSrc47 = fs.readFileSync(
    path.join(repoRoot47, "src/app/api/cli-tools/all-statuses/route.js"), "utf8");
  const guardSrc47 = fs.readFileSync(
    path.join(repoRoot47, "src/dashboardGuard.js"), "utf8");
  const KEYS47 = ["claude", "codex", "opencode", "droid", "openclaw", "hermes",
    "cowork", "cline", "kilo", "deepseek-tui", "jcode", "grok-build",
    "devin", "pi", "omp", "crush", "forge", "smelt", "codewhale"];
  const statusBlock47 = allSrc47.match(/const STATUS_GETTERS = \{([\s\S]*?)\};/);
  const parsedKeys47 = statusBlock47
    ? [...statusBlock47[1].matchAll(/^\s*(?:"([^"]+)"|([a-z-]+))\s*:/gm)]
        .map((m) => m[1] || m[2])
    : [];
  check("batch47 source assert all-statuses route", [
    allSrc47.includes('import { NextResponse } from "next/server";'),
    allSrc47.includes('import { GET as claudeGet } from "../claude-settings/route";'),
    allSrc47.includes('import { GET as hermesGet } from "../hermes-settings/route";'),
    allSrc47.includes('import { GET as coworkGet } from "../cowork-settings/route";'),
    allSrc47.includes('import { GET as codewhaleGet } from "../codewhale-settings/route";'),
    allSrc47.includes("const entries = await Promise.all("),
    allSrc47.includes("Object.entries(STATUS_GETTERS).map(async ([toolId, getter]) => {"),
    allSrc47.includes("const res = await getter();"),
    allSrc47.includes("const data = await res.json();"),
    allSrc47.includes("return [toolId, data];"),
    allSrc47.includes("} catch {"),
    allSrc47.includes("return [toolId, null];"),
    allSrc47.includes("return NextResponse.json(Object.fromEntries(entries));"),
  ], [true, true, true, true, true, true, true, true, true, true, true, true, true]);
  check("batch47 urutan STATUS_GETTERS", parsedKeys47, KEYS47);
  check("batch47 bukan local-only di dashboardGuard", [
    guardSrc47.includes('const LOCAL_ONLY_PATHS = ['),
    guardSrc47.includes('"/api/cli-tools"'),
    guardSrc47.includes('"/api/cli-tools/cowork-settings"'),
    !guardSrc47.includes('"/api/cli-tools/all-statuses"'),
  ], [true, true, true, true]);

  const { createJiti } = await import("jiti");
  const jiti47 = createJiti(import.meta.url, {
    alias: {
      "@": path.join(repoRoot47, "src"),
      "open-sse": path.join(repoRoot47, "open-sse"),
    },
    interopDefault: true,
  });
  const allStatusMod47 = await jiti47.import(
    path.join(repoRoot47, "src/app/api/cli-tools/all-statuses/route.js"));
  const refAllStatuses47 = async (env) => {
    const envKeys = ["HOME", "PATH", "XDG_CONFIG_HOME"];
    const saved = Object.fromEntries(envKeys.map((k) => [k, process.env[k]]));
    process.env.HOME = env.HOME;
    process.env.PATH = env.PATH;
    if (env.XDG_CONFIG_HOME === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = env.XDG_CONFIG_HOME;
    try {
      const res = await allStatusMod47.GET();
      return await res.json();
    } finally {
      for (const k of envKeys) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    }
  };

  const binFake47 = path.join(tmp, "bin47-fake");
  const binEmpty47 = path.join(tmp, "bin47-empty");
  fs.mkdirSync(binFake47, { recursive: true });
  fs.mkdirSync(binEmpty47, { recursive: true });
  // `which` stub yang selalu gagal supaya skenario "tidak terpasang"
  // tidak bergantung isi /usr/bin atau /bin mesin/CI.
  fs.writeFileSync(path.join(binEmpty47, "which"),
    "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  for (const name of ["claude", "codex", "opencode", "droid", "openclaw",
    "hermes", "cline", "kilo", "deepseek", "jcode", "grok", "pi", "omp",
    "crush", "forge", "smelt", "codewhale"]) {
    fs.writeFileSync(path.join(binFake47, name),
      "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  }
  fs.writeFileSync(path.join(binFake47, "devin"),
    "#!/bin/sh\nprintf '  v1.2.3  \\nsecond line\\n'\n", { mode: 0o755 });
  const PATH47_INSTALLED = `${binFake47}:/usr/bin:/bin`;
  const PATH47_NOT = binEmpty47;
  const h47 = "/api/cli-tools/all-statuses";

  const HERMES47 = [
    "model:",
    '  default: "openai/gpt"',
    '  provider: "custom"',
    '  base_url: "http://localhost:20129/v1"',
    "  api_key: ${OPENAI_API_KEY}",
    "",
    "delegation:",
    '  model: "openai/mini"',
    '  provider: "custom"',
    '  base_url: "http://127.0.0.1:20129/v1"',
    "",
    "auxiliary:",
    "  10:",
    '    model: "openai/ten"',
    "    provider: custom",
    '    base_url: "http://0.0.0.0:20129/v1"',
    "  2:",
    '    model: "openai/two"',
    "    provider: other",
    '    base_url: "http://example.com/v1"',
    "  vision:",
    '    model: "openai/vision"',
    "    provider: custom",
    '    base_url: "http://localhost:20129/v1"',
    "",
    "stt:",
    '  enabled: "true"',
    '  provider: "openai"',
    "  openai:",
    '    model: "groq/whisper-large-v3"',
    '    base_url: "http://127.0.0.1:20129/v1"',
    "    api_key: ${OPENAI_API_KEY}",
    "",
  ].join("\n");
  const DEEPSEEK47 = [
    "# YurRouter config",
    'provider = "openai"',
    '10 = "ten"',
    '2 = "two"',
    "",
    "[providers.openai]",
    'base_url = "http://localhost:20129/v1"',
    'api_key = "sk-test-47"',
    'model = "deepseek-chat"',
    "",
  ].join("\n");
  const JCODE47 = [
    "# Jcode config",
    '"10" = "sepuluh"',
    '"2" = "dua"',
    "[providers.alpha]",
    'type = "openai-compatible"',
    'base_url = "https://api.example.invalid/v1"',
    "[providers.beta]",
    'base_url = "http://localhost:20129/v1"',
    "[providers.gamma]",
    'base_url = "http://127.0.0.1:20129/v1"',
    "extra = { nested = [true, { k = \"v\" }], num = 1.0 }",
    "",
  ].join("\n");
  const GROK47 = [
    "# YurRouter grok config",
    "[models]",
    'default = "yurrouter"',
    "",
    "[subagents.models]",
    'general-purpose = "yurrouter-general-purpose"',
    'explore = "lain"',
    'plan = "yurrouter-plan"',
    "",
    "[model.yurrouter]",
    'model = "openai/gpt"',
    'base_url = "http://localhost:20129/v1"',
    'name = "YurRouter"',
    'api_key = "sk-x"',
    'api_backend = "chat_completions"',
    "context_window = 128000",
    "",
    "[model.yurrouter-general-purpose]",
    'model = "openai/mini"',
    'base_url = "http://127.0.0.1:1/v1"',
    "context_window = 32000.5",
    "",
    "[model.yurrouter-plan]",
    'model = "openai/plan"',
    'base_url = ""',
    "",
  ].join("\n");
  const CODEWHALE47 = [
    "# CodeWhale config - managed by YurRouter",
    '"2" = "dua"',
    '"10" = "sepuluh"',
    "[tools]",
    "enabled = true",
    "[openai]",
    'base_url = "http://localhost:20129/v1"',
    'api_key = "rahasia-dummy"',
    'model = "yurrouter/model"',
    "[nested]",
    "a.b = 1",
    "nums = [1, 1.0, 1.5, 1e3, -0.0, 0x10, 0o7, 0b101, 1_000]",
    'inline = { x = 1, y = { "2" = "b", "1" = "a" } }',
    'esc = "tab\\there\\u00e9"',
    "lit = 'raw\\path'",
    'ml = """',
    "line1",
    'line2"""',
    "[[servers]]",
    'name = "satu"',
    "[[servers]]",
    'name = "dua"',
    "",
  ].join("\n");
  const FORGE47 = [
    "# Forge config",
    'model = "forge-model"',
    '"10" = 10',
    '"2" = 2',
    "[models.default]",
    'provider = "yurrouter"',
    'base_url = "http://localhost:20129/v1"',
    "[providers]",
    "[providers.yurrouter]",
    'type = "openai"',
    "a.b.c = 3",
    "a.b.d = 4",
    "",
  ].join("\n");

  const ALL47_FILES = {
    ".claude/settings.json": `{
  "env": { "ANTHROPIC_BASE_URL": "http://localhost:20129/v1", "ANTHROPIC_AUTH_TOKEN": "sk-test-47", },
  "permissions": { "allow": ["Bash", "Read",], },
  "number": 12.5,
}`,
    ".claude.json": `{
  "mcpServers": {
    "exa": { "type": "http", "url": "https://mcp.exa.ai/mcp", },
    "other": { "type": "stdio" },
  },
}`,
    ".codex/config.toml": "model = \"gpt-5\"\n"
      + "model_provider = \"yurrouter\"\n"
      + "[model_providers.yurrouter]\n"
      + "name = \"YurRouter\"\n"
      + "base_url = \"http://localhost:20129/v1\"\n",
    ".config/opencode/opencode.json": `{
  "provider": {
    "yurrouter": {
      "models": { "10": {}, "2": {}, "m1": {} },
      "options": { "baseURL": "http://localhost:20129/v1", },
    },
  },
  "model": "yurrouter/m1",
  "editor": { "b": 1, "2": 2, "a": 3 },
}`,
    ".factory/settings.json": `{
  "customModels": [
    { "id": "custom:YurRouter-0", "model": "m-47",
      "nested": { "b": 1, "2": 2, "a": 3 }, },
  ],
  "theme": "dark",
}`,
    ".openclaw/openclaw.json": JSON.stringify({
      "10": "ten",
      "2": "two",
      models: {
        providers: {
          yurrouter: { baseUrl: "http://localhost:20129/v1" },
          openai: { baseUrl: "https://api.example/v1" },
        },
      },
      agents: { list: [{ id: "a", model: "yurrouter/plain" }] },
    }),
    ".hermes/config.yaml": HERMES47,
    ".config/Claude-3p/configLibrary/_meta.json": '{"appliedId": "id-1",}',
    ".config/Claude-3p/configLibrary/id-1.json": `{
  "inferenceProvider": "gateway",
  "inferenceGatewayBaseUrl": "http://localhost:20129/v1",
  "inferenceModels": ["model-a", {"name": "model-b"}],
  "managedMcpServers": [
    {"name": "exa", "url": "https://mcp.exa.ai/mcp", "transport": "http", "oauth": 0},
  ],
  "nested": {"10": "a", "2": "b"},
}`,
    ".cline/data/globalState.json": `{
  "openAiModelId": "model-47",
  "actModeApiProvider": "openai",
  "planModeApiProvider": "anthropic",
  "openAiBaseUrl": "http://127.0.0.1:20129",
  "other": 1,
}`,
    ".local/share/kilo/auth.json": `{
  "10": "idx",
  "2": "idx2",
  "openai-compatible": {
    "baseUrl": "http://localhost:20129/v1",
    "apiKey": "sk-test-47",
  },
  "yurrouter": { "baseURL": "https://api.example/v1", },
}`,
    ".deepseek/config.toml": DEEPSEEK47,
    ".jcode/config.toml": JCODE47,
    ".grok/config.toml": GROK47,
    ".pi/agent/models.json": '{"10":"ten","2":"two","providers":{"yurrouter":{"baseUrl":"http://localhost:20129/v1"},"other":{"baseUrl":"https://api.example/v1"}},"nested":{"b":1,"2":2,"a":3}}',
    ".omp/agent/models.yml": "providers:\n  yurrouter:\n    baseUrl: http://localhost:20129/v1\n  other:\n    baseUrl: http://example.invalid/v1\n",
    ".config/crush/crush.json": '{"10":"ten","2":"two","providers":{"yurrouter":{"base_url":"http://localhost:20129/v1"},"openai":{"type":"openai-compat"}},"nested":{"b":1,"2":2,"a":3}}',
    ".forge/config.toml": FORGE47,
    ".smelt/config.json": '{"10":"ten","2":"two","_managedBy":"other","baseUrl":"http://localhost:20129/v1","nested":{"b":1,"2":2,"a":3}}',
    ".codewhale/config.toml": CODEWHALE47,
  };
  const home47 = path.join(tmp, "home47");
  const write47 = (home, rel, content) => {
    const file = path.join(home, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  };
  for (const [rel, content] of Object.entries(ALL47_FILES)) {
    write47(home47, rel, content);
  }
  const home47none = path.join(tmp, "home47none");
  fs.mkdirSync(home47none, { recursive: true });

  // (1) Home kosong + PATH tanpa CLI: semua belum terpasang.
  const cli47a = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: home47none, PATH: PATH47_NOT, XDG_CONFIG_HOME: "",
  });
  try {
    const env47a = {
      HOME: home47none, PATH: PATH47_NOT, XDG_CONFIG_HOME: "",
    };
    const ref47a = await refAllStatuses47(env47a);
    check("all-statuses kosong: 19 kunci urut + referensi JS",
      [ref47a.claude?.installed, Object.keys(ref47a), KEYS47],
      [false, KEYS47, KEYS47]);
    const hits47a = fallbackHits;
    const r47a = await rawReq(cli47a.port, h47, auth);
    check("all-statuses kosong 200 + vary + urutan kunci + body",
      [r47a.status, r47a.headers.vary, Object.keys(r47a.json || {}),
       r47a.body, fallbackHits],
      [200, "Origin", KEYS47, JSON.stringify(ref47a), hits47a]);
    check("all-statuses kosong semua installed false tanpa copilot",
      [Object.values(r47a.json || {}).map((v) => v?.installed),
       r47a.json?.copilot],
      [Array(19).fill(false), undefined]);
    const r47aQ = await rawReq(cli47a.port, `${h47}?x=1`, auth);
    check("all-statuses query diabaikan",
      [r47aQ.status, r47aQ.body], [200, JSON.stringify(ref47a)]);
    const r47aCli = await rawReq(cli47a.port, h47,
      { "x-9r-cli-token": CLI_TOKEN });
    check("all-statuses CLI token",
      [r47aCli.status, r47aCli.body], [200, JSON.stringify(ref47a)]);
    const r47aAnon = await rawReq(cli47a.port, h47);
    check("all-statuses anon 401 + vary",
      [r47aAnon.status, r47aAnon.json, r47aAnon.headers.vary],
      [401, { error: "Unauthorized" }, "Origin"]);
    const r47aRemote = await rawReq(cli47a.port, h47,
      { ...auth, "x-forwarded-for": "203.0.113.9" });
    check("all-statuses sesi valid non-lokal 200 (bukan local-only)",
      [r47aRemote.status, r47aRemote.body],
      [200, JSON.stringify(ref47a)]);
    const r47aCliRemote = await rawReq(cli47a.port, h47,
      { "x-9r-cli-token": CLI_TOKEN, "x-forwarded-for": "203.0.113.9" });
    check("all-statuses CLI token non-lokal 200",
      [r47aCliRemote.status, r47aCliRemote.body],
      [200, JSON.stringify(ref47a)]);
  } finally { cli47a.child.kill(); }

  // (2) Fixture terpasang lengkap: 19 tool installed true.
  const cli47b = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: home47, PATH: PATH47_INSTALLED, XDG_CONFIG_HOME: "",
  });
  try {
    const env47b = {
      HOME: home47, PATH: PATH47_INSTALLED, XDG_CONFIG_HOME: "",
    };
    const ref47b = await refAllStatuses47(env47b);
    const hits47b = fallbackHits;
    const r47b = await rawReq(cli47b.port, h47, auth);
    check("all-statuses fixture 200 + vary + urutan kunci + body",
      [r47b.status, r47b.headers.vary, Object.keys(r47b.json || {}),
       r47b.body, fallbackHits],
      [200, "Origin", KEYS47, JSON.stringify(ref47b), hits47b]);
    check("all-statuses fixture semua installed true",
      Object.values(r47b.json || {}).map((v) => v?.installed),
      Array(19).fill(true));
    check("all-statuses fixture hasYurRouter 18 tool + devin version",
      [KEYS47.filter((k) => k !== "devin")
        .map((k) => r47b.json?.[k]?.hasYurRouter),
       r47b.json?.devin?.version,
       r47b.json?.devin?.source],
      [Array(18).fill(true), "v1.2.3  ", "path"]);
    const r47bQ = await rawReq(cli47b.port, `${h47}?x=1`, auth);
    check("all-statuses fixture query diabaikan",
      [r47bQ.status, r47bQ.body], [200, JSON.stringify(ref47b)]);

    // Fallback bila satu sub-getter (jcode, tengah) tidak
    // bisa dicerminkan: Node melayani route penuh.
    write47(home47, ".jcode/config.toml", "a = 1979-05-27\n");
    {
      const hits = fallbackHits;
      const r = await rawReq(cli47b.port, h47, auth);
      check("all-statuses fallback jcode tanggal",
        [r.status, r.json?.fallback, r.json?.url, fallbackHits],
        [200, true, h47, hits + 1]);
    }
    write47(home47, ".jcode/config.toml", ALL47_FILES[".jcode/config.toml"]);
    check("all-statuses pulih sesudah fallback jcode",
      (await rawReq(cli47b.port, h47, auth)).body,
      JSON.stringify(ref47b));

    // Fallback bila getter terakhir (codewhale) tidak terdukung.
    const cw47 = path.join(home47, ".codewhale", "config.toml");
    fs.rmSync(cw47, { force: true });
    fs.mkdirSync(cw47, { recursive: true });
    {
      const hits = fallbackHits;
      const r = await rawReq(cli47b.port, h47, auth);
      check("all-statuses fallback codewhale direktori",
        [r.status, r.json?.fallback, r.json?.url, fallbackHits],
        [200, true, h47, hits + 1]);
    }
    fs.rmSync(cw47, { recursive: true, force: true });
    write47(home47, ".codewhale/config.toml", ALL47_FILES[".codewhale/config.toml"]);
    check("all-statuses pulih sesudah fallback codewhale",
      (await rawReq(cli47b.port, h47, auth)).body,
      JSON.stringify(ref47b));

    // Fallback bila getter pertama (claude) tidak terdukung.
    const claude47 = path.join(home47, ".claude", "settings.json");
    fs.rmSync(claude47, { force: true });
    fs.mkdirSync(claude47, { recursive: true });
    {
      const hits = fallbackHits;
      const r = await rawReq(cli47b.port, h47, auth);
      check("all-statuses fallback claude direktori",
        [r.status, r.json?.fallback, r.json?.url, fallbackHits],
        [200, true, h47, hits + 1]);
    }
    fs.rmSync(claude47, { recursive: true, force: true });
    write47(home47, ".claude/settings.json",
      ALL47_FILES[".claude/settings.json"]);
    check("all-statuses pulih sesudah fallback claude",
      (await rawReq(cli47b.port, h47, auth)).body,
      JSON.stringify(ref47b));

    // JSON rusak pada droid: bukan fallback, getter tetap
    // mengembalikan installed true + settings null seperti JS.
    write47(home47, ".factory/settings.json", "{not json");
    const rDroidBad = await rawReq(cli47b.port, h47, auth);
    const refDroidBad = await refAllStatuses47(env47b);
    check("all-statuses JSON rusak droid ikut referensi (bukan fallback)",
      [rDroidBad.status, rDroidBad.json?.droid?.installed,
       rDroidBad.json?.droid?.settings, rDroidBad.body,
       JSON.stringify(refDroidBad), fallbackHits],
      [200, true, null, JSON.stringify(refDroidBad),
       JSON.stringify(refDroidBad), hits47b + 3]);
    write47(home47, ".factory/settings.json",
      ALL47_FILES[".factory/settings.json"]);
    check("all-statuses pulih sesudah JSON rusak droid",
      (await rawReq(cli47b.port, h47, auth)).body,
      JSON.stringify(ref47b));
  } finally { cli47b.child.kill(); }

  // (3) which saja (home kosong + PATH berisi binary + devin):
  // semua terpasang kecuali cowork (butuh direktori config).
  const cli47w = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: home47none, PATH: PATH47_INSTALLED, XDG_CONFIG_HOME: "",
  });
  try {
    const env47w = {
      HOME: home47none, PATH: PATH47_INSTALLED, XDG_CONFIG_HOME: "",
    };
    const ref47w = await refAllStatuses47(env47w);
    const r47w = await rawReq(cli47w.port, h47, auth);
    check("all-statuses which-only 200 + body referensi",
      [r47w.status, r47w.body],
      [200, JSON.stringify(ref47w)]);
    check("all-statuses which-only installed true kecuali cowork",
      [KEYS47.map((k) => r47w.json?.[k]?.installed),
       r47w.json?.cowork?.installed],
      [KEYS47.map((k) => k !== "cowork"), false]);
  } finally { cli47w.child.kill(); }

  // (4) HOME relatif -> fallback Node utuh.
  const cli47rel = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: "relative-home47", PATH: PATH47_INSTALLED,
  });
  try {
    const hits = fallbackHits;
    const r = await rawReq(cli47rel.port, h47, auth);
    check("all-statuses HOME relatif fallback Node",
      [r.status, r.json?.fallback, r.json?.url, fallbackHits],
      [200, true, h47, hits + 1]);
  } finally { cli47rel.child.kill(); }

  // (5) XDG_CONFIG_HOME relatif -> crush None -> fallback Node utuh.
  const cli47xdg = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: home47, PATH: PATH47_INSTALLED,
    XDG_CONFIG_HOME: "relative-xdg47",
  });
  try {
    const hits = fallbackHits;
    const r = await rawReq(cli47xdg.port, h47, auth);
    check("all-statuses XDG relatif fallback Node",
      [r.status, r.json?.fallback, r.json?.url, fallbackHits],
      [200, true, h47, hits + 1]);
  } finally { cli47xdg.child.kill(); }

  // (6) Varian method/path/HEAD/header ganda: fallback Node.
  const cli47d = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    HOME: home47, PATH: PATH47_INSTALLED, XDG_CONFIG_HOME: "",
  });
  try {
    for (const [desc, method, p] of [
      ["POST method", "POST", h47],
      ["DELETE method", "DELETE", h47],
      ["PUT method", "PUT", h47],
      ["kapital", "GET", "/API/CLI-TOOLS/ALL-STATUSES"],
      ["trailing slash", "GET", "/api/cli-tools/all-statuses/"],
      ["subpath", "GET", "/api/cli-tools/all-statuses/extra"],
      ["persen-encode", "GET", "/api/cli-tools/%61ll-statuses"],
    ]) {
      const hits = fallbackHits;
      const r = await rawReq(cli47d.port, p, auth, method);
      check(`all-statuses varian ${desc} fallback Node`,
        [r.status, r.json?.fallback, r.json?.url, fallbackHits],
        [200, true, p, hits + 1]);
    }
    {
      const hits = fallbackHits;
      const r = await rawReq(cli47d.port, h47, auth, "HEAD");
      check("all-statuses HEAD fallback Node",
        [r.status, fallbackHits], [200, hits + 1]);
    }
    {
      const hits = fallbackHits;
      const buf = await new Promise((resolve, reject) => {
        const sock = net.connect(cli47d.port, "127.0.0.1", () => {
          sock.write(`GET ${h47} HTTP/1.1\r\n` +
            "Host: 127.0.0.1\r\n" +
            `Cookie: ${auth.cookie}\r\nx-yur-public: 1\r\n` +
            "x-yur-public: 1\r\nConnection: close\r\n\r\n");
        });
        let data = "";
        const timer = setTimeout(() => {
          sock.destroy(); resolve(data);
        }, 5000);
        sock.on("data", (c) => data += c);
        sock.on("end", () => { clearTimeout(timer); resolve(data); });
        sock.on("error", (e) => { clearTimeout(timer); reject(e); });
      });
      check("all-statuses header x-yur-public ganda fallback",
        [buf.includes('"fallback":true'), fallbackHits],
        [true, hits + 1]);
    }

    // (6b) requireLogin=false: request lokal murni 200 tanpa
    // kredensial, Origin asing 401 (guard umum, bukan local-only).
    const ref47d = await refAllStatuses47({
      HOME: home47, PATH: PATH47_INSTALLED, XDG_CONFIG_HOME: "",
    });
    const savedSettings47 = db.prepare(
      "SELECT data FROM settings WHERE id = 1").get()?.data;
    setSettings({ requireLogin: false });
    try {
      const rLocal = await rawReq(cli47d.port, h47,
        { host: `127.0.0.1:${cli47d.port}` });
      check("all-statuses requireLogin=false lokal 200",
        [rLocal.status, rLocal.body], [200, JSON.stringify(ref47d)]);
      const rForeign = await rawReq(cli47d.port, h47,
        { origin: "https://evil.example" });
      check("all-statuses requireLogin=false Origin asing 401",
        [rForeign.status, rForeign.json],
        [401, { error: "Unauthorized" }]);
    } finally {
      if (savedSettings47) setSettings(JSON.parse(savedSettings47));
    }
  } finally { cli47d.child.kill(); }

  // (7) Mode publik: route 404 sebelum handler.
  const pub47 = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    YUR_PUBLIC_MODE: "1", HOME: home47, PATH: PATH47_INSTALLED,
    XDG_CONFIG_HOME: "",
  });
  try {
    const rPub = await rawReq(pub47.port, h47,
      { "x-yur-public": "1", ...auth });
    check("all-statuses mode publik 404",
      [rPub.status, rPub.json, rPub.headers.vary],
      [404, { error: "Not found" }, "Origin"]);
  } finally { pub47.child.kill(); }
}

// ===== Batch API #48: translator/load read-only =====
// GET /api/translator/load membaca <cwd>/logs/translator/<file> dari
// allowlist 8 nama persis. Referensi memakai src/app/api/translator/load/
// route.js asli lewat jiti, dengan process.chdir ke cwd yang sama dengan
// child sidecar.
{
  const net = await import("node:net");
  const routePath48 = path.join(repoRoot, "src/app/api/translator/load/route.js");
  const src48 = fs.readFileSync(routePath48, "utf8");
  const guardSrc48 = fs.readFileSync(
    path.join(repoRoot, "src/dashboardGuard.js"), "utf8");
  const ALLOWED48 = [
    "1_req_client.json",
    "2_req_source.json",
    "3_req_openai.json",
    "4_req_target.json",
    "5_res_provider.txt",
    "6_res_openai.txt",
    "7_res_client.txt",
    "7_res_client.json",
  ];
  const allowedMatch48 = src48.match(/const allowedFiles = \[([\s\S]*?)\];/);
  const parsedAllowed48 = allowedMatch48
    ? (allowedMatch48[1].match(/"([^"]+)"/g) || []).map((s) => s.slice(1, -1))
    : [];
  check("batch48 source assert translator/load route", [
    src48.includes('import { NextResponse } from "next/server";'),
    src48.includes('import fs from "fs";'),
    src48.includes('import path from "path";'),
    src48.includes('error: "File parameter required"'),
    src48.includes('error: "Invalid file name"'),
    src48.includes('error: "File not found"'),
    src48.includes('path.join(process.cwd(), "logs", "translator")'),
    src48.includes("return NextResponse.json({ success: true, content });"),
    src48.includes('console.error("Error loading file:", error);'),
    guardSrc48.includes('"/api/translator"'),
    guardSrc48.includes('"/api/cli-tools/cowork-settings"'),
    !guardSrc48.includes('"/api/translator/load"'),
  ], Array(12).fill(true));
  check("batch48 allowlist urut persis route.js", parsedAllowed48, ALLOWED48);

  const { createJiti } = await import("jiti");
  const jiti48 = createJiti(import.meta.url, {
    alias: {
      "@": path.join(repoRoot, "src"),
      "open-sse": path.join(repoRoot, "open-sse"),
    },
    interopDefault: true,
  });
  const translatorMod48 = await jiti48.import(routePath48);
  const goldenCwd48 = process.cwd();
  const refLoad48 = async (cwd, query) => {
    process.chdir(cwd);
    try {
      const res = await translatorMod48.GET(
        new Request(`http://localhost/api/translator/load${query}`));
      return { status: res.status, body: await res.text() };
    } finally {
      process.chdir(goldenCwd48);
    }
  };

  const base48 = path.join(tmp, "cwd48");
  const logsDir48 = path.join(base48, "logs", "translator");
  fs.mkdirSync(logsDir48, { recursive: true });
  const FILES48 = {
    "1_req_client.json": '{"model":"gpt","messages":[{"role":"user","content":"halo 🆓"}]}',
    "2_req_source.json": '{"source":"claude"}\n',
    "3_req_openai.json": "",
    "4_req_target.json": 'baris1\r\nbaris2\t"kutip" \\backslash\u0001nul\u0000end\u2028\u2029\ufeff',
    "5_res_provider.txt": "provider stream\n",
    "6_res_openai.txt": "openai stream\n",
    "7_res_client.txt": "client text\n",
    "7_res_client.json": '{"to":"client","ok":true}',
  };
  for (const [name, content] of Object.entries(FILES48)) {
    fs.writeFileSync(path.join(logsDir48, name), content, "utf8");
  }
  // File di luar allowlist tidak boleh pernah terbaca.
  fs.writeFileSync(path.join(logsDir48, "8_lain.json"),
    '{"secret":"RAHASIA48"}', "utf8");
  const h48 = "/api/translator/load";
  const cli48 = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
  }, { cwd: base48 });
  try {
    const hits48 = fallbackHits;
    // Semua 8 file allowlist: 200 + vary + body sama referensi.
    for (const name of ALLOWED48) {
      const q = `?file=${encodeURIComponent(name)}`;
      const ref = await refLoad48(base48, q);
      const r = await rawReq(cli48.port, `${h48}${q}`, auth);
      check(`translator-load ${name} 200 + vary + body`, [
        r.status, r.headers.vary, r.body,
      ], [ref.status, "Origin", ref.body]);
      check(`translator-load ${name} isi content persis`, [
        r.json?.success, r.json?.content, Object.keys(r.json || {}),
      ], [true, FILES48[name], ["success", "content"]]);
    }
    check("translator-load 8 file jalur Rust tanpa fallback",
      fallbackHits, hits48);

    // Parameter kosong / tidak ada -> 400 sebelum menyentuh file.
    for (const [label, p] of [
      ["tanpa parameter", h48],
      ["file kosong", `${h48}?file=`],
      ["file tanpa equals", `${h48}?file`],
    ]) {
      const ref = await refLoad48(base48, p.slice(h48.length));
      const r = await rawReq(cli48.port, p, auth);
      check(`translator-load ${label} 400 + vary + referensi`, [
        r.status, r.headers.vary, r.body,
      ], [ref.status, "Origin", ref.body]);
      check(`translator-load ${label} body 400`,
        [r.status, r.json],
        [400, { success: false, error: "File parameter required" }]);
    }

    // Nama tidak diizinkan -> 400 tanpa membaca file.
    for (const [label, val] of [
      ["di luar allowlist", "8_lain.json"],
      ["traversal", "../1_req_client.json"],
      ["slash belakang", "1_req_client.json/"],
      ["path absolut", "/etc/passwd"],
      ["huruf besar", "1_REQ_CLIENT.JSON"],
      ["NUL", "1_req_client.json%00"],
      ["spasi plus", "1_req_client.json+"],
    ]) {
      const r = await rawReq(cli48.port, `${h48}?file=${val}`, auth);
      const ref = await refLoad48(base48, `?file=${val}`);
      check(`translator-load invalid ${label} 400 + referensi`, [
        r.status, r.headers.vary, r.body,
      ], [ref.status, "Origin", ref.body]);
      check(`translator-load invalid ${label} body 400`,
        [r.status, r.json],
        [400, { success: false, error: "Invalid file name" }]);
    }
    {
      const rSecret = await rawReq(cli48.port, `${h48}?file=8_lain.json`, auth);
      check("translator-load file terlarang tidak pernah dibaca",
        rSecret.body.includes("RAHASIA48"), false);
    }

    // Nama diizinkan tetapi file tidak ada -> 404.
    fs.rmSync(path.join(logsDir48, "7_res_client.json"));
    {
      const ref = await refLoad48(base48, "?file=7_res_client.json");
      const r = await rawReq(cli48.port,
        `${h48}?file=7_res_client.json`, auth);
      check("translator-load file tidak ada 404 + vary + referensi", [
        r.status, r.headers.vary, r.body,
      ], [ref.status, "Origin", ref.body]);
      check("translator-load file tidak ada body 404",
        [r.status, r.json],
        [404, { success: false, error: "File not found" }]);
    }
    fs.writeFileSync(path.join(logsDir48, "7_res_client.json"),
      FILES48["7_res_client.json"], "utf8");

    // Dekode query sama dengan URLSearchParams.
    {
      const rDot = await rawReq(cli48.port,
        `${h48}?file=1_req_client%2Ejson`, auth);
      check("translator-load persen-encode nilai", [rDot.status, rDot.json],
        [200, { success: true, content: FILES48["1_req_client.json"] }]);
    }
    {
      const rKey = await rawReq(cli48.port,
        `${h48}?%66ile=1_req_client.json`, auth);
      check("translator-load persen-encode kunci", [rKey.status, rKey.json],
        [200, { success: true, content: FILES48["1_req_client.json"] }]);
    }
    {
      const rOther = await rawReq(cli48.port,
        `${h48}?x=1&file=2_req_source.json`, auth);
      check("translator-load query lain diabaikan", [rOther.status, rOther.json],
        [200, { success: true, content: FILES48["2_req_source.json"] }]);
    }
    {
      const rDup = await rawReq(cli48.port,
        `${h48}?file=2_req_source.json&file=1_req_client.json`, auth);
      check("translator-load file duplikat = pertama", [rDup.status, rDup.json],
        [200, { success: true, content: FILES48["2_req_source.json"] }]);
    }
    {
      const rDupBad = await rawReq(cli48.port,
        `${h48}?file=bad&file=1_req_client.json`, auth);
      check("translator-load duplikat pertama invalid 400",
        [rDupBad.status, rDupBad.json],
        [400, { success: false, error: "Invalid file name" }]);
    }
    {
      const before = fallbackHits;
      const p = `${h48}?file=1_req_client.json#frag`;
      const ref = await refLoad48(base48, "?file=1_req_client.json#frag");
      const r = await rawReq(cli48.port, p, auth);
      check("translator-load fragmen # diabaikan seperti URL JS", [
        r.status, r.headers.vary, r.body, fallbackHits,
      ], [ref.status, "Origin", ref.body, before]);
    }

    // Guard/auth: protected /api/translator, bukan local-only.
    {
      const rAnon = await rawReq(cli48.port,
        `${h48}?file=1_req_client.json`);
      check("translator-load anon 401 + vary",
        [rAnon.status, rAnon.json, rAnon.headers.vary],
        [401, { error: "Unauthorized" }, "Origin"]);
    }
    {
      const rCli = await rawReq(cli48.port,
        `${h48}?file=1_req_client.json`, { "x-9r-cli-token": CLI_TOKEN });
      check("translator-load CLI token 200", [rCli.status, rCli.json],
        [200, { success: true, content: FILES48["1_req_client.json"] }]);
    }
    {
      const rRemote = await rawReq(cli48.port,
        `${h48}?file=1_req_client.json`,
        { ...auth, "x-forwarded-for": "203.0.113.9" });
      check("translator-load sesi non-lokal 200 (bukan local-only)",
        [rRemote.status, rRemote.json],
        [200, { success: true, content: FILES48["1_req_client.json"] }]);
    }
    {
      const savedSettings48 = db.prepare(
        "SELECT data FROM settings WHERE id = 1").get()?.data;
      setSettings({ requireLogin: false });
      try {
        const rLocal = await rawReq(cli48.port,
          `${h48}?file=1_req_client.json`,
          { host: `127.0.0.1:${cli48.port}` });
        check("translator-load requireLogin=false lokal 200",
          [rLocal.status, rLocal.json],
          [200, { success: true, content: FILES48["1_req_client.json"] }]);
        const rForeign = await rawReq(cli48.port,
          `${h48}?file=1_req_client.json`,
          { origin: "https://evil.example" });
        check("translator-load requireLogin=false Origin asing 401",
          [rForeign.status, rForeign.json],
          [401, { error: "Unauthorized" }]);
      } finally {
        if (savedSettings48) setSettings(JSON.parse(savedSettings48));
      }
    }

    // Kasus tak tercerminkan -> fallback Node utuh.
    fs.rmSync(path.join(logsDir48, "7_res_client.json"));
    fs.mkdirSync(path.join(logsDir48, "7_res_client.json"));
    {
      const before = fallbackHits;
      const p = `${h48}?file=7_res_client.json`;
      const r = await rawReq(cli48.port, p, auth);
      check("translator-load direktori fallback Node",
        [r.status, r.json?.fallback, r.json?.url, fallbackHits],
        [200, true, p, before + 1]);
    }
    fs.rmSync(path.join(logsDir48, "7_res_client.json"),
      { recursive: true, force: true });
    fs.writeFileSync(path.join(logsDir48, "7_res_client.json"),
      FILES48["7_res_client.json"], "utf8");
    check("translator-load pulih sesudah fallback direktori",
      (await rawReq(cli48.port,
        `${h48}?file=7_res_client.json`, auth)).json,
      { success: true, content: FILES48["7_res_client.json"] });

    fs.writeFileSync(path.join(logsDir48, "6_res_openai.txt"),
      Buffer.from([0xff, 0xfe, 0x80]));
    {
      const before = fallbackHits;
      const p = `${h48}?file=6_res_openai.txt`;
      const r = await rawReq(cli48.port, p, auth);
      check("translator-load non-UTF8 fallback Node",
        [r.status, r.json?.fallback, r.json?.url, fallbackHits],
        [200, true, p, before + 1]);
    }
    fs.writeFileSync(path.join(logsDir48, "6_res_openai.txt"),
      FILES48["6_res_openai.txt"], "utf8");
    check("translator-load pulih sesudah fallback non-UTF8",
      (await rawReq(cli48.port,
        `${h48}?file=6_res_openai.txt`, auth)).json,
      { success: true, content: FILES48["6_res_openai.txt"] });

    // Varian method/path/HEAD/header ganda -> fallback Node.
    for (const [desc, method, p] of [
      ["POST method", "POST", `${h48}?file=1_req_client.json`],
      ["PUT method", "PUT", `${h48}?file=1_req_client.json`],
      ["DELETE method", "DELETE", `${h48}?file=1_req_client.json`],
      ["kapital", "GET", `/API/TRANSLATOR/LOAD?file=1_req_client.json`],
      ["trailing slash", "GET", `/api/translator/load/?file=1_req_client.json`],
      ["subpath", "GET", `/api/translator/load/extra?file=1_req_client.json`],
      ["persen-encode", "GET", `/api/translator/%6coad?file=1_req_client.json`],
    ]) {
      const before = fallbackHits;
      const r = await rawReq(cli48.port, p, auth, method);
      check(`translator-load varian ${desc} fallback Node`,
        [r.status, r.json?.fallback, r.json?.url, fallbackHits],
        [200, true, p, before + 1]);
    }
    {
      const before = fallbackHits;
      const r = await rawReq(cli48.port,
        `${h48}?file=1_req_client.json`, auth, "HEAD");
      check("translator-load HEAD fallback Node",
        [r.status, fallbackHits], [200, before + 1]);
    }
    {
      const before = fallbackHits;
      const buf = await new Promise((resolve, reject) => {
        const sock = net.connect(cli48.port, "127.0.0.1", () => {
          sock.write(`GET ${h48}?file=1_req_client.json HTTP/1.1\r\n` +
            "Host: 127.0.0.1\r\n" +
            `Cookie: ${auth.cookie}\r\nx-yur-public: 1\r\n` +
            "x-yur-public: 1\r\nConnection: close\r\n\r\n");
        });
        let data = "";
        const timer = setTimeout(() => {
          sock.destroy(); resolve(data);
        }, 5000);
        sock.on("data", (c) => data += c);
        sock.on("end", () => { clearTimeout(timer); resolve(data); });
        sock.on("error", (e) => { clearTimeout(timer); reject(e); });
      });
      check("translator-load header x-yur-public ganda fallback",
        [buf.includes('"fallback":true'), fallbackHits],
        [true, before + 1]);
    }
  } finally { cli48.child.kill(); }

  // cwd tanpa logs/translator -> 404 (bukan fallback).
  const base48Empty = path.join(tmp, "cwd48-empty");
  fs.mkdirSync(base48Empty, { recursive: true });
  const cli48Empty = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
  }, { cwd: base48Empty });
  try {
    const rMissingDir = await rawReq(cli48Empty.port,
      `${h48}?file=1_req_client.json`, auth);
    check("translator-load tanpa direktori logs 404",
      [rMissingDir.status, rMissingDir.json, rMissingDir.headers.vary],
      [404, { success: false, error: "File not found" }, "Origin"]);
  } finally { cli48Empty.child.kill(); }

  // Mode publik: route 404 sebelum handler.
  const pub48 = await startSidecar({
    YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
    YUR_PUBLIC_MODE: "1",
  }, { cwd: base48 });
  try {
    const rPub = await rawReq(pub48.port,
      `${h48}?file=1_req_client.json`, { "x-yur-public": "1", ...auth });
    check("translator-load mode publik 404",
      [rPub.status, rPub.json, rPub.headers.vary],
      [404, { error: "Not found" }, "Origin"]);
  } finally { pub48.child.kill(); }
}

mock.close();
db.close();
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`golden-api: ${pass}/${pass + fail} pass`);
// Total korpus dikunci persis: batch baru wajib menaikkan angka ini
// bersama ledger paritas (docs/rust-parity-ledger.md), bukan diam-diam.
const EXPECTED_GOLDEN_TOTAL = 3074;
if (pass + fail !== EXPECTED_GOLDEN_TOTAL) {
  console.error(`golden-api: total ${pass + fail} != terkunci ${EXPECTED_GOLDEN_TOTAL}`);
  process.exit(1);
}
process.exit(fail ? 1 : 0);
