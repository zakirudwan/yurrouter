// Golden differential batch API #1: sidecar Rust hidup lawan
// referensi JS route (health/version/require-login/auth-status).
// DB WAL dibuat node:sqlite dan TIDAK ditutup (penulis Node hidup),
// token HS256 node:crypto, mock Node = penanda fallback.
// Pakai: node golden-api.mjs [path-binary-sidecar]
import { DatabaseSync } from "node:sqlite";
import { createHmac } from "node:crypto";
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
`);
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
  const child = spawn(bin, [], {
    env: { ...process.env, YUR_SIDECAR: "1", YUR_SIDECAR_PORT: String(port),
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

const { child, port } = await startSidecar({
  YUR_API_RUST: "1", DATA_DIR: dataDir, YUR_VERSION: "1.13.4",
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
} finally { child.kill(); }

// Flag mati -> semua fallback.
const off = await startSidecar({ DATA_DIR: dataDir, YUR_VERSION: "1.13.4" });
try {
  const r = await (await fetch(`http://127.0.0.1:${off.port}/api/health`)).json();
  check("flag-off fallback", r.fallback, true);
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

mock.close();
db.close();
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`golden-api: ${pass}/${pass + fail} pass`);
process.exit(fail ? 1 : 0);
