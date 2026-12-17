// Golden differential batch API #1+#2+#3+#4: sidecar Rust hidup lawan
// referensi JS route (health/version/require-login/auth-status +
// settings/combos/provider-nodes/proxy-pools berauth + guard +
// providers dekripsi connCrypto + katalog registry catalog=1).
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
  keyHash TEXT, keyPrefix TEXT, mustRotate INTEGER DEFAULT 0);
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
const mock = http.createServer((req, res) => {
  fallbackHits++;
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ fallback: true, url: req.url }));
});
await new Promise((r) => mock.listen(0, "127.0.0.1", r));
const mockPort = mock.address().port;

async function startSidecar(env) {
  const port = 21000 + Math.floor(Math.random() * 2000);
  const clean = { ...process.env };
  for (const k of Object.keys(clean)) {
    if (k.startsWith("YUR_FEATURE_") || k.startsWith("NEXT_PUBLIC_YUR_FEATURE_") ||
        ["YUR_PUBLIC_MODE", "ENABLE_REQUEST_LOGS", "ENABLE_TRANSLATOR", "HEADROOM_URL",
         "YUR_API_RUST", "DATA_DIR", "JWT_SECRET", "YUR_DB_PATH", "YUR_VERSION", "YUR_MASTER_SECRET"].includes(k)) {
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

mock.close();
db.close();
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`golden-api: ${pass}/${pass + fail} pass`);
process.exit(fail ? 1 : 0);
