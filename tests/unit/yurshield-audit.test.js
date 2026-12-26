// YurShield Batch 2 — audit metadata-only: skema tertutup, ring buffer 1000,
// JSONL berputar 5 MiB x 5, retensi 30 hari, API GET dashboard-auth.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

vi.mock("@/lib/auth/dashboardSession", () => ({
  getDashboardAuthSession: vi.fn(),
}));
vi.mock("@/lib/auth/mfaSession", () => ({
  isFullDashboardSession: vi.fn(),
}));

import { getDashboardAuthSession } from "@/lib/auth/dashboardSession";
import { isFullDashboardSession } from "@/lib/auth/mfaSession";
import {
  YURSHIELD_AUDIT_FIELDS,
  YURSHIELD_AUDIT_FILE_NAME,
  YURSHIELD_CONNECTION_HASH_PREFIX,
  TRUST_SOURCES,
  hashConnectionId,
  sanitizeYurShieldAuditEntry,
  recordYurShieldAudit,
  recordYurShieldAuditToRing,
  getYurShieldAuditRing,
  clearYurShieldAuditForTest,
  appendYurShieldAuditLine,
  readYurShieldAuditFile,
  listYurShieldAudit,
  pruneExpiredYurShieldAuditLines,
  defaultYurShieldAuditFilePath,
} from "../../src/lib/yur/yurshield/audit.js";
import {
  YURSHIELD_AUDIT_MAX_FILES,
  YURSHIELD_AUDIT_RING_MAX,
} from "../../src/lib/yur/yurshield/settings.js";

const auditRoute = await import("../../src/app/api/yurshield/audit/route.js");

const tmpDirs = [];
function makeTmpDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yurshield-audit-"));
  tmpDirs.push(dir);
  return dir;
}

function fullEntry(over = {}) {
  return {
    providerId: "openai",
    model: "gpt-4o",
    connectionIdHash: hashConnectionId("conn-1"),
    trust: "unknown",
    trustSource: "default",
    decision: "masked",
    reasonCode: "masked",
    detectedTypes: ["EMAIL"],
    maskedCount: 1,
    overrideUsed: false,
    ...over,
  };
}

beforeEach(() => {
  clearYurShieldAuditForTest();
  vi.clearAllMocks();
});

afterEach(() => {
  for (const d of tmpDirs.splice(0)) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

describe("skema audit tertutup", () => {
  it("hanya field daftar tertutup; prompt/body/secret/placeholder map dibuang", () => {
    const entry = sanitizeYurShieldAuditEntry(
      {
        ...fullEntry(),
        prompt: "RAHASIA PROMPT",
        body: { messages: [{ content: "RAHASIA BODY" }] },
        secret: "sk-ant-abcdefghijklmnop",
        placeholderMap: { "[YS:x:EMAIL:1]": "budi@mail.com" },
        apiKey: "sk-1234567890",
        connectionId: "conn-mentah",
        extra: "abaikan",
      },
      { now: 1_700_000_000_000, id: 7 }
    );
    expect(Object.keys(entry).sort()).toEqual([...YURSHIELD_AUDIT_FIELDS].sort());
    expect(entry.id).toBe(7);
    expect(entry.at).toBe(new Date(1_700_000_000_000).toISOString());
    for (const forbidden of ["prompt", "body", "secret", "placeholderMap", "apiKey", "connectionId", "extra"]) {
      expect(entry).not.toHaveProperty(forbidden);
    }
    const serialized = JSON.stringify(entry);
    expect(serialized).not.toContain("RAHASIA");
    expect(serialized).not.toContain("sk-ant");
    expect(serialized).not.toContain("budi@mail.com");
    expect(serialized).not.toContain("conn-mentah");
  });

  it("field selalu lengkap dengan default konservatif", () => {
    const entry = sanitizeYurShieldAuditEntry({}, { now: 1_700_000_000_000 });
    expect(entry).toMatchObject({
      id: 0,
      at: "2023-11-14T22:13:20.000Z",
      mode: "strict",
      providerId: null,
      model: null,
      connectionIdHash: null,
      trust: "unknown",
      trustSource: "default",
      decision: "blocked",
      reasonCode: "blocked_scan_error",
      detectedTypes: [],
      maskedCount: 0,
      overrideUsed: false,
      canaryEcho: null,
      minimization: "off",
    });
    expect(TRUST_SOURCES).toEqual(["explicit", "local", "remote_base_url", "default"]);
  });

  it("detectedTypes difilter ke union YURSHIELD_TYPES, dedupe, maks 32", () => {
    const many = Array.from({ length: 50 }, () => "EMAIL");
    const entry = sanitizeYurShieldAuditEntry({
      ...fullEntry(),
      detectedTypes: ["EMAIL", "EMAIL", "BUKAN_TIPE", 123, null, "API_KEY"],
    });
    expect(entry.detectedTypes).toEqual(["EMAIL", "API_KEY"]);
    const capped = sanitizeYurShieldAuditEntry({ ...fullEntry(), detectedTypes: many });
    expect(capped.detectedTypes).toEqual(["EMAIL"]);
  });

  it("keputusan/reasonCode dinormalisasi fail-closed bila tidak konsisten", () => {
    expect(
      sanitizeYurShieldAuditEntry({ ...fullEntry(), decision: "masked", reasonCode: "blocked_media" })
    ).toMatchObject({ decision: "masked", reasonCode: "masked" });
    expect(
      sanitizeYurShieldAuditEntry({ ...fullEntry(), decision: "blocked", reasonCode: "masked" })
    ).toMatchObject({ decision: "blocked", reasonCode: "blocked_scan_error" });
    expect(
      sanitizeYurShieldAuditEntry({ ...fullEntry(), decision: "bebas", reasonCode: "apa" })
    ).toMatchObject({ decision: "blocked", reasonCode: "blocked_scan_error" });
  });

  it("maskedCount, trust, trustSource, minimization, canaryEcho divalidasi", () => {
    const entry = sanitizeYurShieldAuditEntry({
      ...fullEntry(),
      maskedCount: -3,
      trust: "admin",
      trustSource: "karangan",
      minimization: "semua",
      canaryEcho: "ya",
    });
    expect(entry.maskedCount).toBe(0);
    expect(entry.trust).toBe("unknown");
    expect(entry.trustSource).toBe("default");
    expect(entry.minimization).toBe("off");
    expect(entry.canaryEcho).toBeNull();
    const ok = sanitizeYurShieldAuditEntry({
      ...fullEntry(),
      trust: "bansos",
      trustSource: "explicit",
      minimization: "trim-tools",
      canaryEcho: true,
    });
    expect(ok).toMatchObject({
      trust: "bansos",
      trustSource: "explicit",
      minimization: "trim-tools",
      canaryEcho: true,
    });
  });

  it("hashConnectionId: sha256 hex 16 char, deterministik, beda id beda hash, ada prefix tetap", () => {
    const a = hashConnectionId("conn-1");
    const b = hashConnectionId("conn-1");
    const c = hashConnectionId("conn-2");
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(YURSHIELD_CONNECTION_HASH_PREFIX).toBe("yurshield-connection:");
    expect(hashConnectionId(null)).toBeNull();
    expect(hashConnectionId("")).toBeNull();
    expect(
      sanitizeYurShieldAuditEntry({ ...fullEntry(), connectionIdHash: "bukan-hex" }).connectionIdHash
    ).toBeNull();
  });
});

describe("ring buffer", () => {
  it("maks 1000 entri, id menaik, entri tertua terbuang", () => {
    expect(YURSHIELD_AUDIT_RING_MAX).toBe(1000);
    let last;
    for (let i = 0; i < 1005; i++) {
      last = recordYurShieldAuditToRing(fullEntry({ maskedCount: i }), { now: 1_700_000_000_000 + i });
    }
    const ring = getYurShieldAuditRing();
    expect(ring.length).toBe(1000);
    expect(ring[0].id).toBe(6);
    expect(ring[0].maskedCount).toBe(5);
    expect(ring[999].id).toBe(1005);
    expect(ring[999].maskedCount).toBe(1004);
    expect(last.id).toBe(1005);
  });

  it("entri beku (frozen) dan getYurShieldAuditRing mengembalikan salinan array", () => {
    recordYurShieldAuditToRing(fullEntry());
    const ring = getYurShieldAuditRing();
    expect(Object.isFrozen(ring[0])).toBe(true);
    ring.pop();
    expect(getYurShieldAuditRing().length).toBe(1);
  });
});

describe("JSONL: tulis, baca, rotasi, retensi", () => {
  it("default path mengikuti getDataDir()/yurshield-audit.jsonl", () => {
    const dir = makeTmpDir();
    const prev = process.env.DATA_DIR;
    process.env.DATA_DIR = dir;
    try {
      expect(defaultYurShieldAuditFilePath()).toBe(path.join(dir, YURSHIELD_AUDIT_FILE_NAME));
      expect(YURSHIELD_AUDIT_FILE_NAME).toBe("yurshield-audit.jsonl");
    } finally {
      if (prev === undefined) delete process.env.DATA_DIR;
      else process.env.DATA_DIR = prev;
    }
  });

  it("record menulis JSONL metadata-only dan ring", () => {
    const dir = makeTmpDir();
    const filePath = path.join(dir, "yurshield-audit.jsonl");
    const entry = recordYurShieldAudit(
      {
        ...fullEntry(),
        prompt: "RAHASIA PROMPT",
        secret: "sk-ant-abcdefghijklmnop",
        connectionId: "conn-1",
      },
      { filePath, now: 1_700_000_000_000 }
    );
    expect(entry.id).toBe(1);
    const raw = fs.readFileSync(filePath, "utf8");
    const lines = raw.trim().split("\n");
    expect(lines.length).toBe(1);
    const parsed = JSON.parse(lines[0]);
    expect(parsed.at).toBe("2023-11-14T22:13:20.000Z");
    expect(parsed.connectionIdHash).toBe(hashConnectionId("conn-1"));
    expect(raw).not.toContain("RAHASIA PROMPT");
    expect(raw).not.toContain("sk-ant");
    expect(raw).not.toContain("conn-1");
    expect(getYurShieldAuditRing().length).toBe(1);
  });

  it("rotasi pada batas ukuran: maks maxFiles file (aktif + .1..), tidak ada yang hilang sampai tertua terbuang", () => {
    const dir = makeTmpDir();
    const filePath = path.join(dir, "yurshield-audit.jsonl");
    const maxFileBytes = 600;
    const maxFiles = 3;
    for (let i = 0; i < 12; i++) {
      recordYurShieldAudit(fullEntry({ maskedCount: i }), {
        filePath,
        now: 1_700_000_000_000 + i,
        maxFileBytes,
        maxFiles,
      });
    }
    const files = fs
      .readdirSync(dir)
      .filter((f) => f.startsWith("yurshield-audit.jsonl"))
      .sort();
    expect(files).toEqual(["yurshield-audit.jsonl", "yurshield-audit.jsonl.1", "yurshield-audit.jsonl.2"]);
    expect(files.length).toBeLessThanOrEqual(maxFiles);
    for (const f of files) {
      const size = fs.statSync(path.join(dir, f)).size;
      const lines = fs.readFileSync(path.join(dir, f), "utf8").trim().split("\n");
      // file aktif boleh melewati batas jika satu baris > batas; dengan 600 byte tidak
      expect(size).toBeLessThanOrEqual(maxFileBytes + 400);
      for (const l of lines) expect(() => JSON.parse(l)).not.toThrow();
    }
    const disk = readYurShieldAuditFile({ filePath, now: 1_700_000_000_100, maxFiles });
    expect(disk.length).toBeGreaterThan(0);
    expect(disk.length).toBeLessThanOrEqual(12);
    expect(disk[0].maskedCount).toBe(11);
  });

  it("retensi 30 hari: entri lebih tua dibuang dari ring/list/file", () => {
    const dir = makeTmpDir();
    const filePath = path.join(dir, "yurshield-audit.jsonl");
    const base = Date.parse("2026-11-01T00:00:00.000Z");
    const old = base;
    const recent = base + 29 * 24 * 60 * 60 * 1000;
    const now = base + 31 * 24 * 60 * 60 * 1000;
    appendYurShieldAuditLine(sanitizeYurShieldAuditEntry({ ...fullEntry(), decision: "allow", reasonCode: "allowed_clean" }, { now: old, id: 1 }), { filePath });
    appendYurShieldAuditLine(sanitizeYurShieldAuditEntry({ ...fullEntry(), decision: "allow", reasonCode: "allowed_clean" }, { now: recent, id: 2 }), { filePath });
    const read = readYurShieldAuditFile({ filePath, now });
    expect(read.map((e) => e.id)).toEqual([2]);
    recordYurShieldAuditToRing(fullEntry(), { now: old });
    recordYurShieldAuditToRing(fullEntry(), { now: recent });
    const listed = listYurShieldAudit({ now });
    expect(listed.entries.map((e) => e.at)).toEqual([new Date(recent).toISOString()]);
    // prune membuang baris lama
    const removed = pruneExpiredYurShieldAuditLines({ filePath, now });
    expect(removed).toBe(1);
    expect(fs.readFileSync(filePath, "utf8").trim().split("\n").length).toBe(1);
  });

  it("list: terbaru dulu, filter decision/providerId/reasonCode/trust, limit & offset", () => {
    const dir = makeTmpDir();
    const now = 1_700_000_000_000;
    const rows = [
      fullEntry({ providerId: "openai", decision: "allow", reasonCode: "allowed_clean", trust: "unknown" }),
      fullEntry({ providerId: "anthropic", decision: "masked", reasonCode: "masked", trust: "bansos" }),
      fullEntry({ providerId: "openai", decision: "blocked", reasonCode: "blocked_credential", trust: "unknown" }),
      fullEntry({ providerId: "openai", decision: "allow", reasonCode: "allowed_trusted_local", trust: "trusted" }),
    ];
    rows.forEach((r, i) => recordYurShieldAudit(r, { filePath: path.join(dir, "a.jsonl"), now: now + i }));
    const all = listYurShieldAudit({ now: now + 10, limit: 2 });
    expect(all.total).toBe(4);
    expect(all.entries.length).toBe(2);
    expect(all.entries[0].providerId).toBe("openai");
    expect(all.entries[0].trust).toBe("trusted");
    const page2 = listYurShieldAudit({ now: now + 10, limit: 2, offset: 2 });
    expect(page2.entries.map((e) => e.reasonCode)).toEqual(["masked", "allowed_clean"]);
    const openai = listYurShieldAudit({ now: now + 10, providerId: "openai" });
    expect(openai.total).toBe(3);
    const blocked = listYurShieldAudit({ now: now + 10, decision: "blocked", reasonCode: "blocked_credential" });
    expect(blocked.total).toBe(1);
    const bansos = listYurShieldAudit({ now: now + 10, trust: "bansos" });
    expect(bansos.total).toBe(1);
  });

  it("source file membaca backup + aktif (mis. setelah restart)", () => {
    const dir = makeTmpDir();
    const filePath = path.join(dir, "yurshield-audit.jsonl");
    appendYurShieldAuditLine(sanitizeYurShieldAuditEntry(fullEntry(), { now: 1_700_000_000_000, id: 1 }), { filePath });
    fs.renameSync(filePath, `${filePath}.1`);
    appendYurShieldAuditLine(sanitizeYurShieldAuditEntry(fullEntry(), { now: 1_700_000_000_100, id: 2 }), { filePath });
    clearYurShieldAuditForTest();
    const listed = listYurShieldAudit({ filePath, source: "file", now: 1_700_000_000_200 });
    expect(listed.total).toBe(2);
    expect(listed.entries.map((e) => e.id)).toEqual([2, 1]);
    const auto = listYurShieldAudit({ filePath, now: 1_700_000_000_200 });
    expect(auto.total).toBe(2);
  });

  it("recordYurShieldAudit dengan persist:false hanya ke ring", () => {
    const dir = makeTmpDir();
    const filePath = path.join(dir, "a.jsonl");
    recordYurShieldAudit(fullEntry(), { filePath, persist: false });
    expect(fs.existsSync(filePath)).toBe(false);
    expect(getYurShieldAuditRing().length).toBe(1);
  });
});

describe("GET /api/yurshield/audit (dashboard-auth, read-only)", () => {
  it("tanpa sesi → 401", async () => {
    getDashboardAuthSession.mockResolvedValue(null);
    const res = await auditRoute.GET({
      cookies: { get: () => undefined },
      headers: new Headers(),
      url: "http://localhost/api/yurshield/audit",
    });
    expect(res.status).toBe(401);
  });

  it("sesi penuh → 200, entri metadata-only + readOnly, tidak ada handler mutasi", async () => {
    getDashboardAuthSession.mockResolvedValue({ authenticated: true });
    isFullDashboardSession.mockResolvedValue(true);
    const dir = makeTmpDir();
    recordYurShieldAudit(fullEntry(), { filePath: path.join(dir, "a.jsonl"), now: Date.now() });
    const res = await auditRoute.GET({
      cookies: { get: () => ({ value: "sesi" }) },
      headers: new Headers(),
      url: "http://localhost/api/yurshield/audit?limit=10",
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const json = await res.json();
    expect(json.readOnly).toBe(true);
    expect(json.entries.length).toBe(1);
    expect(Object.keys(json.entries[0]).sort()).toEqual([...YURSHIELD_AUDIT_FIELDS].sort());
    expect(auditRoute.POST).toBeUndefined();
    expect(auditRoute.PATCH).toBeUndefined();
    expect(auditRoute.DELETE).toBeUndefined();
  });

  it("query filter diteruskan (decision/providerId/reasonCode/trust)", async () => {
    getDashboardAuthSession.mockResolvedValue({ authenticated: true });
    isFullDashboardSession.mockResolvedValue(true);
    recordYurShieldAudit(fullEntry({ providerId: "openai", decision: "masked", reasonCode: "masked", trust: "unknown" }));
    recordYurShieldAudit(fullEntry({ providerId: "anthropic", decision: "blocked", reasonCode: "blocked_credential", trust: "bansos" }));
    const res = await auditRoute.GET({
      cookies: { get: () => ({ value: "sesi" }) },
      headers: new Headers(),
      url: "http://localhost/api/yurshield/audit?providerId=anthropic&decision=blocked&reasonCode=blocked_credential&trust=bansos",
    });
    const json = await res.json();
    expect(json.total).toBe(1);
    expect(json.entries[0].providerId).toBe("anthropic");
  });
});
