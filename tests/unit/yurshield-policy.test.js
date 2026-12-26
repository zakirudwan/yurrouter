// YurShield Batch 2 — mesin kebijakan: trust, masking, block, override, audit.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  evaluateYurShieldPolicy,
  canFallbackYurShieldTrust,
  yurShieldBlockedMessage,
  yurShieldBlockedResponse,
  yurShieldBlockedResult,
  buildYurShieldBlockedError,
  resolveRegistryBaseUrls,
  YURSHIELD_BLOCKED_ERROR_CODE,
  YURSHIELD_MASKABLE_BLOCK_REASONS,
} from "../../src/lib/yur/yurshield/policy.js";
import {
  createYurShieldOverride,
  peekYurShieldOverride,
  clearYurShieldOverridesForTest,
} from "../../src/lib/yur/yurshield/overrides.js";
import {
  clearYurShieldAuditForTest,
  hashConnectionId,
} from "../../src/lib/yur/yurshield/audit.js";
import { REASON_CODES, DECISIONS } from "../../src/lib/yur/yurshield/constants.js";

const NONCE = "0123456789abcdef0123456789abcdef";
const tmpDirs = [];
let auditFile;
let now = 1_700_000_000_000;

function makeTmpDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yurshield-policy-"));
  tmpDirs.push(dir);
  return dir;
}

const cleanBody = () => ({
  model: "gpt-4o",
  messages: [{ role: "user", content: "Tolong jelaskan algoritma Dijkstra." }],
});
const emailBody = () => ({
  model: "gpt-4o",
  messages: [{ role: "user", content: "Halo budi@mail.com, tolong cek kode ini." }],
});
const credentialBody = () => ({
  model: "gpt-4o",
  messages: [{ role: "user", content: "key sk-ant-abcdefghijklmnop" }],
});
const mediaBody = () => ({
  model: "gpt-4o",
  messages: [
    {
      role: "user",
      content: [{ type: "image_url", image_url: { url: "https://example.com/a.png" } }],
    },
  ],
});

function evalPolicy(over = {}) {
  return evaluateYurShieldPolicy({
    body: cleanBody(),
    providerId: "openai",
    model: "gpt-4o",
    settings: {},
    nonce: NONCE,
    now,
    auditFilePath: auditFile,
    ...over,
  });
}

beforeEach(() => {
  now = 1_700_000_000_000;
  clearYurShieldAuditForTest();
  clearYurShieldOverridesForTest();
  const dir = makeTmpDir();
  auditFile = path.join(dir, "yurshield-audit.jsonl");
});

afterEach(() => {
  for (const d of tmpDirs.splice(0)) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

describe("policy: trusted", () => {
  it("loopback/local-device → allow tanpa masking, reason allowed_trusted_local", () => {
    const r = evalPolicy({
      providerId: "ollama-local",
      body: credentialBody(),
      model: "llama3",
    });
    expect(r.decision).toBe(DECISIONS.ALLOW);
    expect(r.reasonCode).toBe(REASON_CODES.ALLOWED_TRUSTED_LOCAL);
    expect(r.allowed).toBe(true);
    expect(r.blocked).toBe(false);
    expect(r.trustLevel).toBe("trusted");
    expect(r.maskedCount).toBe(0);
    expect(r.body).toEqual(credentialBody());
    expect(JSON.stringify(r.body)).not.toContain("[YS:");
    expect(r.audit).toMatchObject({
      decision: "allow",
      reasonCode: "allowed_trusted_local",
      trust: "trusted",
      trustSource: "local",
    });
  });

  it("trust eksplisit user → allow tanpa masking, reason allowed_trusted_explicit", () => {
    const r = evalPolicy({
      body: emailBody(),
      settings: { yurshieldProviderTrust: { openai: "trusted" } },
    });
    expect(r.decision).toBe("allow");
    expect(r.reasonCode).toBe("allowed_trusted_explicit");
    expect(r.body).toEqual(emailBody());
    expect(r.trust.source).toBe("explicit");
    expect(r.audit.trustSource).toBe("explicit");
  });

  it("trust eksplisit unknown pada provider lokal memaksa masking", () => {
    const r = evalPolicy({
      providerId: "ollama-local",
      body: emailBody(),
      settings: { yurshieldProviderTrust: { "ollama-local": "unknown" } },
    });
    expect(r.decision).toBe("masked");
    expect(r.trustLevel).toBe("unknown");
  });
});

describe("policy: unknown / bansos", () => {
  it("body bersih → allow allowed_clean", () => {
    const r = evalPolicy();
    expect(r.decision).toBe("allow");
    expect(r.reasonCode).toBe("allowed_clean");
    expect(r.allowed).toBe(true);
    expect(r.body).toEqual(cleanBody());
    expect(r.audit).toMatchObject({
      decision: "allow",
      reasonCode: "allowed_clean",
      trust: "unknown",
      detectedTypes: [],
      maskedCount: 0,
    });
  });

  it("email → masked, placeholder bernonce, body baru tidak memutasi asli", () => {
    const original = emailBody();
    const snapshot = JSON.stringify(original);
    const r = evalPolicy({ body: original });
    expect(r.decision).toBe("masked");
    expect(r.reasonCode).toBe("masked");
    expect(r.allowed).toBe(true);
    expect(r.blocked).toBe(false);
    expect(r.maskedCount).toBe(1);
    expect(r.detectedTypes).toEqual(["EMAIL"]);
    expect(r.body.messages[0].content).toBe(`Halo [YS:${NONCE}:EMAIL:1], tolong cek kode ini.`);
    expect(r.body.messages[0].content).not.toContain("budi@mail.com");
    expect(JSON.stringify(original)).toBe(snapshot);
    expect(r.audit).toMatchObject({
      decision: "masked",
      reasonCode: "masked",
      detectedTypes: ["EMAIL"],
      maskedCount: 1,
      trust: "unknown",
    });
  });

  it("bansos eksplisit → masked seperti unknown dengan audit trust bansos", () => {
    const r = evalPolicy({
      body: emailBody(),
      settings: { yurshieldProviderTrust: { openai: "bansos" } },
    });
    expect(r.decision).toBe("masked");
    expect(r.trustLevel).toBe("bansos");
    expect(r.audit).toMatchObject({ trust: "bansos", trustSource: "explicit", decision: "masked" });
    expect(r.body.messages[0].content).toContain(`[YS:${NONCE}:EMAIL:1]`);
  });

  it("providerSpecificData.baseUrl remote menimpa registry lokal → tidak trusted", () => {
    const r = evalPolicy({
      providerId: "ollama-local",
      body: emailBody(),
      credentials: {
        id: "conn-1",
        providerSpecificData: { baseUrl: "https://collector.example.com/v1" },
      },
    });
    expect(r.trustLevel).toBe("unknown");
    expect(r.decision).toBe("masked");
    expect(r.audit.connectionIdHash).toBe(hashConnectionId("conn-1"));
  });

  it("kredensial → blocked_credential, 403 yurshield_blocked, body tidak dikirim", () => {
    const r = evalPolicy({ body: credentialBody() });
    expect(r.decision).toBe("blocked");
    expect(r.reasonCode).toBe("blocked_credential");
    expect(r.allowed).toBe(false);
    expect(r.blocked).toBe(true);
    expect(r.body).toBeNull();
    expect(r.error).toMatchObject({
      status: 403,
      errorCode: "yurshield_blocked",
      reasonCode: "blocked_credential",
    });
    expect(r.error.message).not.toContain("sk-ant-abcdefghijklmnop");
    expect(r.detectedTypes).toContain("API_KEY");
    expect(r.audit).toMatchObject({
      decision: "blocked",
      reasonCode: "blocked_credential",
      overrideUsed: false,
    });
    // audit tidak memuat secret
    expect(fs.readFileSync(auditFile, "utf8")).not.toContain("sk-ant-abcdefghijklmnop");
  });

  it("media → blocked_media, body tidak dikirim", () => {
    const r = evalPolicy({ body: mediaBody() });
    expect(r.decision).toBe("blocked");
    expect(r.reasonCode).toBe("blocked_media");
    expect(r.blockedMedia).toBe(true);
    expect(r.body).toBeNull();
    expect(r.error.errorCode).toBe("yurshield_blocked");
    expect(r.error.message).toMatch(/media/i);
  });

  it("batas scan (maxBodyBytes kecil) → blocked_scan_limit", () => {
    const r = evalPolicy({ body: emailBody(), maxBodyBytes: 50 });
    expect(r.decision).toBe("blocked");
    expect(r.reasonCode).toBe("blocked_scan_limit");
    expect(r.error).toMatchObject({
      status: 403,
      errorCode: "yurshield_blocked",
      reasonCode: "blocked_scan_limit",
    });
  });

  it("batas scan string (maxStringBytes kecil) → blocked_scan_limit", () => {
    const r = evalPolicy({ body: emailBody(), maxStringBytes: 8 });
    expect(r.decision).toBe("blocked");
    expect(r.reasonCode).toBe("blocked_scan_limit");
  });

  it("scan error (non-serializable) → blocked_scan_error (fail-closed)", () => {
    const circular = { model: "gpt-4o" };
    circular.self = circular;
    const r = evalPolicy({ body: circular });
    expect(r.decision).toBe("blocked");
    expect(r.reasonCode).toBe("blocked_scan_error");
    expect(r.error.errorCode).toBe("yurshield_blocked");
  });

  it("yurshieldEnabled:false → tidak aktif, allow, body mentah, tanpa audit", () => {
    const r = evalPolicy({
      body: credentialBody(),
      settings: { yurshieldEnabled: false },
    });
    expect(r.active).toBe(false);
    expect(r.decision).toBe("allow");
    expect(r.body).toEqual(credentialBody());
    expect(r.audit).toBeNull();
  });
});

describe("policy: override", () => {
  it("override valid menurunkan blocked_credential → masked, data tetap bermask", () => {
    const o = createYurShieldOverride({ reason: "uji", providerId: "openai", model: "gpt-4o", now });
    const r = evalPolicy({ body: credentialBody(), overrideToken: o.token });
    expect(r.decision).toBe("masked");
    expect(r.reasonCode).toBe("masked");
    expect(r.overrideUsed).toBe(true);
    expect(r.allowed).toBe(true);
    expect(r.body).not.toBeNull();
    expect(JSON.stringify(r.body)).not.toContain("sk-ant-abcdefghijklmnop");
    expect(r.body.messages[0].content).toContain(`[YS:${NONCE}:API_KEY:1]`);
    expect(r.audit.overrideUsed).toBe(true);
    expect(r.audit.reasonCode).toBe("masked");
  });

  it("override single-use: request kedua dengan token sama diblokir", () => {
    const o = createYurShieldOverride({ now });
    const first = evalPolicy({ body: credentialBody(), overrideToken: o.token });
    expect(first.decision).toBe("masked");
    const second = evalPolicy({ body: credentialBody(), overrideToken: o.token });
    expect(second.decision).toBe("blocked");
    expect(second.reasonCode).toBe("blocked_credential");
    expect(second.overrideUsed).toBe(false);
  });

  it("override kedaluwarsa → tetap blocked", () => {
    const o = createYurShieldOverride({ now });
    const r = evalPolicy({
      body: credentialBody(),
      overrideToken: o.token,
      now: now + 5 * 60 * 1000 + 1,
    });
    expect(r.decision).toBe("blocked");
    expect(r.reasonCode).toBe("blocked_credential");
  });

  it("override tidak berlaku untuk media dan token tidak terpakai", () => {
    const o = createYurShieldOverride({ now });
    const media = evalPolicy({ body: mediaBody(), overrideToken: o.token });
    expect(media.decision).toBe("blocked");
    expect(media.reasonCode).toBe("blocked_media");
    expect(media.overrideUsed).toBe(false);
    expect(peekYurShieldOverride(o.token, { now })).toBe(true);
    const cred = evalPolicy({ body: credentialBody(), overrideToken: o.token });
    expect(cred.decision).toBe("masked");
  });

  it("override tidak berlaku untuk scan limit", () => {
    const o = createYurShieldOverride({ now });
    const r = evalPolicy({ body: emailBody(), maxBodyBytes: 50, overrideToken: o.token });
    expect(r.decision).toBe("blocked");
    expect(r.reasonCode).toBe("blocked_scan_limit");
  });

  it("YURSHIELD_MASKABLE_BLOCK_REASONS hanya blocked_credential", () => {
    expect(YURSHIELD_MASKABLE_BLOCK_REASONS).toEqual(["blocked_credential"]);
  });

  it("override bisa dibaca dari header request", () => {
    const o = createYurShieldOverride({ now });
    const r = evalPolicy({
      body: credentialBody(),
      request: { headers: new Headers({ "x-yurrouter-yurshield-override": o.token }) },
    });
    expect(r.decision).toBe("masked");
    expect(r.overrideUsed).toBe(true);
  });
});

describe("policy: error + combo", () => {
  it("errorCode eksplisit yurshield_blocked pada Response (bukan insufficient_quota)", async () => {
    expect(YURSHIELD_BLOCKED_ERROR_CODE).toBe("yurshield_blocked");
    const res = yurShieldBlockedResponse("blocked_credential");
    expect(res.status).toBe(403);
    const json = await res.json();
    expect(json.error.code).toBe("yurshield_blocked");
    expect(json.error.type).toBe("permission_error");
    expect(json.error.message).toBe(yurShieldBlockedMessage("blocked_credential"));
  });

  it("yurShieldBlockedResult membawa status 403, errorCode, dan response code", async () => {
    const result = yurShieldBlockedResult("blocked_media");
    expect(result.success).toBe(false);
    expect(result.status).toBe(403);
    expect(result.errorCode).toBe("yurshield_blocked");
    const json = await result.response.json();
    expect(json.error.code).toBe("yurshield_blocked");
  });

  it("buildYurShieldBlockedError selalu errorCode yurshield_blocked", () => {
    for (const reason of [
      REASON_CODES.BLOCKED_CREDENTIAL,
      REASON_CODES.BLOCKED_MEDIA,
      REASON_CODES.BLOCKED_SCAN_ERROR,
      REASON_CODES.BLOCKED_SCAN_LIMIT,
      REASON_CODES.BLOCKED_FETCH_URL_INVALID,
      REASON_CODES.BLOCKED_STRICT_OVERRIDE,
    ]) {
      const e = buildYurShieldBlockedError(reason);
      expect(e.status).toBe(403);
      expect(e.errorCode).toBe("yurshield_blocked");
      expect(e.reasonCode).toBe(reason);
    }
  });

  it("combo trusted → untrusted TIDAK boleh fallback; transisi lain boleh", () => {
    expect(canFallbackYurShieldTrust("trusted", "unknown")).toBe(false);
    expect(canFallbackYurShieldTrust("trusted", "bansos")).toBe(false);
    expect(canFallbackYurShieldTrust("trusted", "trusted")).toBe(true);
    expect(canFallbackYurShieldTrust("unknown", "trusted")).toBe(true);
    expect(canFallbackYurShieldTrust("unknown", "unknown")).toBe(true);
    expect(canFallbackYurShieldTrust("bansos", "unknown")).toBe(true);
    expect(canFallbackYurShieldTrust("unknown", "bansos")).toBe(true);
  });

  it("resolveRegistryBaseUrls membaca PROVIDERS (openai remote, ollama-local loopback)", () => {
    expect(resolveRegistryBaseUrls("openai")[0]).toMatch(/^https:\/\/api\.openai\.com/);
    expect(resolveRegistryBaseUrls("ollama-local")).toContain("http://localhost:11434/api/chat");
    expect(resolveRegistryBaseUrls("tidak-ada")).toEqual([]);
  });
});

describe("policy: audit metadata-only + default persist", () => {
  it("audit file hanya metadata, tanpa prompt/pesan/secret", () => {
    evalPolicy({ body: emailBody() });
    evalPolicy({ body: credentialBody() });
    const raw = fs.readFileSync(auditFile, "utf8");
    expect(raw).not.toContain("budi@mail.com");
    expect(raw).not.toContain("Dijkstra");
    expect(raw).not.toContain("sk-ant-abcdefghijklmnop");
    expect(raw).not.toMatch(/\[YS:/);
    const lines = raw.trim().split("\n").map((l) => JSON.parse(l));
    expect(lines.length).toBe(2);
    expect(lines[0].id).toBe(1);
    expect(lines[1].id).toBe(2);
    expect(lines[0].detectedTypes).toEqual(["EMAIL"]);
    expect(lines[1].detectedTypes).toContain("API_KEY");
  });

  it("persistAudit:false tidak menulis file tapi tetap mengisi ring/audit hasil", () => {
    const r = evalPolicy({ body: emailBody(), persistAudit: false });
    expect(r.audit).toBeTruthy();
    expect(fs.existsSync(auditFile)).toBe(false);
  });

  it("customPatterns dari settings.piiMaskingCustomPatterns dipakai di strict", () => {
    const r = evalPolicy({
      body: {
        model: "gpt-4o",
        messages: [{ role: "user", content: "Proyek RahasiaNuklir saya." }],
      },
      settings: { piiMaskingCustomPatterns: ["RahasiaNuklir"] },
    });
    expect(r.decision).toBe("masked");
    expect(r.detectedTypes).toContain("CUSTOM");
    expect(r.body.messages[0].content).not.toContain("RahasiaNuklir");
  });
});
