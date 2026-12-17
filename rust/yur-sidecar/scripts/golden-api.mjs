// Golden differential batch API #1+#2+#3+#4+#5 + mutasi combos #1: sidecar Rust hidup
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
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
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
    const { apiKey, accessToken, refreshToken, idToken, ...safe } = c;
    let out = safe;
    if (c.providerSpecificData) {
      const { sessionToken, opendesignControlKey, ...psd } = c.providerSpecificData;
      if (AWS_FORM.includes(c.provider) || opendesignControlKey !== undefined)
        out = { ...safe, providerSpecificData: psd };
    }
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
let invalidateFail = false;
const mock = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => body += c);
  req.on("end", () => {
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
    fallbackHits++;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ fallback: true, url: req.url,
      cliToken: !!req.headers["x-9r-cli-token"],
      public: req.headers["x-yur-public"] || null }));
  });
});
await new Promise((r) => mock.listen(0, "127.0.0.1", r));
const mockPort = mock.address().port;

async function startSidecar(env) {
  const port = 21000 + Math.floor(Math.random() * 2000);
  const clean = { ...process.env };
  for (const k of Object.keys(clean)) {
    if (k.startsWith("YUR_FEATURE_") || k.startsWith("NEXT_PUBLIC_YUR_FEATURE_") ||
        ["YUR_PUBLIC_MODE", "ENABLE_REQUEST_LOGS", "ENABLE_TRANSLATOR", "HEADROOM_URL",
         "YUR_API_RUST", "YUR_API_RUST_WRITE", "DATA_DIR", "JWT_SECRET", "YUR_DB_PATH", "YUR_VERSION", "YUR_MASTER_SECRET", "YUR_INTERNAL_INVALIDATE_TOKEN"].includes(k)) {
      delete clean[k];
    }
  }
  const child = spawn(bin, [], {
    env: { ...clean, YUR_SIDECAR: "1", YUR_SIDECAR_PORT: String(port),
      YUR_NODE_UPSTREAM: `http://127.0.0.1:${mockPort}`, ...env },
    stdio: ["ignore", "inherit", "inherit"],
  });
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(`http://127.0.0.1:${port}/health`); if (r.ok) return { child, port }; }
    catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("sidecar tidak naik");
}

let pass = 0, fail = 0;
function check(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (ok) pass++; else { fail++; console.log(`FAIL ${name}\n got  ${JSON.stringify(got)}\n want ${JSON.stringify(want)}`); }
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
  const { password, oidcClientSecret, webhookSecret, alertTargets, ...safe } = merged;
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
      let body = "";
      res.on("data", (c) => body += c);
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers,
        json: body ? JSON.parse(body) : null }));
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
     ["p1", "http://relay.example/?relay_secret=<redacted>&y=1", true]]);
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
    JSON.stringify({ apiKey: "sk-plain-secret", providerSpecificData: { sessionToken: "sess-plain" } }), T, T);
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
    [cat.json.catalog.length, new Set(cat.json.catalog.map((e) => e.id)).size],
    [refCatalog.length, refCatalog.length]);
  // alias undefined di JS hilang di JSON (gitlab/mmf).
  check("providers catalog alias hilang gitlab/mmf",
    cat.json.catalog.filter((e) => !("alias" in e)).map((e) => e.id),
    refCatalog.filter((e) => e.alias === undefined).map((e) => e.id));
  check("providers catalog=1 anon 401 bukan fallback",
    (await rawReq(port, "/api/providers?catalog=1", {})).status, 401);
  for (const q of ["catalog=true", "catalog=", "catalog", "Catalog=1", "catalog=1;x=2"]) {
    const r = await rawReq(port, `/api/providers?${q}`, auth);
    check(`providers ${q} tanpa katalog`,
      [r.status, "catalog" in r.json], [200, false]);
  }
  check("providers catalog=%31 menyala",
    (await rawReq(port, "/api/providers?catalog=%31", auth)).json.catalog.length,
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
      let data = "";
      res.on("data", (c) => data += c);
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers,
        json: data ? JSON.parse(data) : null }));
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
     patched.json.webhookSecret, patched.json.alertTargets[0].botToken,
     patched.json.hasPassword, patched.json.enableTranslator],
    [undefined, undefined, undefined, undefined, undefined, undefined]);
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
} finally { mutNotifyFail.child.kill(); }

mock.close();
db.close();
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`golden-api: ${pass}/${pass + fail} pass`);
process.exit(fail ? 1 : 0);
