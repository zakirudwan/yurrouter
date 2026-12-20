// OAuth refresh satu pintu: semua jalur refresh koneksi (proaktif,
// background, retry 401 chatCore) wajib lewat refreshConnectionCredentials.
// Break yang dijaga: tiga lock lama tidak saling kenal (singleFlight
// accountRotation, refreshLocks oauthCredentialManager, dedupRefresh
// tokenRefresh/dedup) + bypass 401 chatCore tanpa lock -> dua refresh
// bersamaan memakai refresh-token berotasi yang sama -> invalid_grant /
// sesi dicabut, atau RT baru tertimpa RT lama saat persist.
import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Tes repo CAS nyata di bawah butuh DB throwaway: set DATA_DIR sebelum
// modul DB mana pun diimpor (impor repo dilakukan dinamis di dalam tes).
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "oauth-cas-repo-"));

const load = () => import("../../open-sse/services/refreshConnectionCredentials.js");

const baseCreds = (over = {}) => ({
  connectionId: "conn-1",
  accessToken: "at-old",
  refreshToken: "rt-old",
  expiresAt: new Date(Date.now() - 1000).toISOString(),
  lastRefreshAt: "2026-12-20T00:00:00.000Z",
  providerSpecificData: { keep: 1 },
  ...over,
});

function deps(over = {}) {
  return {
    provider: "codex",
    credentials: baseCreds(),
    loadConnection: async () => null,
    persist: async () => ({ applied: true }),
    retryDelayMs: 0,
    ...over,
  };
}

describe("refreshConnectionCredentials (satu pintu)", () => {
  it("single-flight: dua caller koneksi sama berbagi satu refresh, salinan terpisah", async () => {
    const { refreshConnectionCredentials } = await load();
    let calls = 0;
    const refreshFn = async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 20));
      return { accessToken: "at-new", refreshToken: "rt-new", expiresIn: 3600 };
    };
    const [a, b] = await Promise.all([
      refreshConnectionCredentials(deps({ refreshFn, force: true })),
      refreshConnectionCredentials(deps({ refreshFn, force: true })),
    ]);
    expect(calls).toBe(1);
    expect(a.refreshed).toBe(true);
    expect(a.credentials.accessToken).toBe("at-new");
    expect(b.credentials.accessToken).toBe("at-new");
    expect(b.credentials.refreshToken).toBe("rt-new");
    a.credentials.accessToken = "mutated";
    expect(b.credentials.accessToken).toBe("at-new");
  });

  it("koneksi berbeda refresh paralel, tidak saling menahan", async () => {
    const { refreshConnectionCredentials } = await load();
    const seen = [];
    const refreshFn = async (creds) => {
      seen.push(creds.connectionId);
      await new Promise((r) => setTimeout(r, 10));
      return { accessToken: `at-${creds.connectionId}`, refreshToken: "rt-x" };
    };
    const [a, b] = await Promise.all([
      refreshConnectionCredentials(deps({ refreshFn, force: true })),
      refreshConnectionCredentials(deps({
        refreshFn, force: true,
        credentials: baseCreds({ connectionId: "conn-2" }),
      })),
    ]);
    expect(seen.sort()).toEqual(["conn-1", "conn-2"]);
    expect(a.credentials.accessToken).toBe("at-conn-1");
    expect(b.credentials.accessToken).toBe("at-conn-2");
  });

  it("adopsi RT terbaru dari DB bila berubah dan tidak lebih lama", async () => {
    const { refreshConnectionCredentials } = await load();
    let usedRt = null;
    const out = await refreshConnectionCredentials(deps({
      force: true,
      loadConnection: async () => ({
        id: "conn-1", accessToken: "at-db", refreshToken: "rt-db",
        expiresAt: new Date(Date.now() - 500).toISOString(),
        lastRefreshAt: "2026-12-20T01:00:00.000Z",
      }),
      refreshFn: async (creds) => {
        usedRt = creds.refreshToken;
        return { accessToken: "at-new", refreshToken: "rt-newer" };
      },
    }));
    expect(usedRt).toBe("rt-db");
    expect(out.adoptedFromDb).toBe(true);
    expect(out.credentials.refreshToken).toBe("rt-newer");
  });

  it("caller strictly lebih baru dari DB: RT caller tidak ditimpa DB lama", async () => {
    const { refreshConnectionCredentials } = await load();
    let usedRt = null;
    await refreshConnectionCredentials(deps({
      force: true,
      credentials: baseCreds({ lastRefreshAt: "2026-12-20T02:00:00.000Z" }),
      loadConnection: async () => ({
        id: "conn-1", accessToken: "at-db", refreshToken: "rt-db-lama",
        lastRefreshAt: "2026-12-20T01:00:00.000Z",
      }),
      refreshFn: async (creds) => {
        usedRt = creds.refreshToken;
        return { accessToken: "at-new", refreshToken: "rt-new" };
      },
    }));
    expect(usedRt).toBe("rt-old");
  });

  it("CAS persist memakai RT yang dipakai refresh sebagai expected", async () => {
    const { refreshConnectionCredentials } = await load();
    let persistArg = null;
    const out = await refreshConnectionCredentials(deps({
      force: true,
      persist: async (arg) => { persistArg = arg; return { applied: true }; },
      refreshFn: async () => ({ accessToken: "at-new", refreshToken: "rt-new", expiresIn: 60 }),
    }));
    expect(persistArg.connectionId).toBe("conn-1");
    expect(persistArg.expectedRefreshToken).toBe("rt-old");
    expect(persistArg.updates.refreshToken).toBe("rt-new");
    expect(persistArg.updates.accessToken).toBe("at-new");
    expect(out.casApplied).toBe(true);
  });

  it("CAS kalah: RT lebih baru di DB tidak tertimpa, hasil adopsi DB", async () => {
    const { refreshConnectionCredentials } = await load();
    const out = await refreshConnectionCredentials(deps({
      force: true,
      persist: async () => ({
        applied: false,
        current: {
          id: "conn-1", accessToken: "at-pemenang", refreshToken: "rt-pemenang",
          lastRefreshAt: "2026-12-20T03:00:00.000Z",
        },
      }),
      refreshFn: async () => ({ accessToken: "at-kalah", refreshToken: "rt-kalah" }),
    }));
    expect(out.casApplied).toBe(false);
    expect(out.credentials.accessToken).toBe("at-pemenang");
    expect(out.credentials.refreshToken).toBe("rt-pemenang");
  });

  it("retry di dalam flight: gagal sekali lalu sukses, waiter berbagi hasil", async () => {
    const { refreshConnectionCredentials } = await load();
    let calls = 0;
    const refreshFn = async () => {
      calls++;
      if (calls === 1) return null;
      return { accessToken: "at-new", refreshToken: "rt-new" };
    };
    const [a, b] = await Promise.all([
      refreshConnectionCredentials(deps({ refreshFn, force: true, maxRetries: 3 })),
      refreshConnectionCredentials(deps({ refreshFn, force: true, maxRetries: 3 })),
    ]);
    expect(calls).toBe(2);
    expect(a.credentials.accessToken).toBe("at-new");
    expect(b.credentials.accessToken).toBe("at-new");
  });

  it("retry memakai RT berotasi dari attempt gagal, bukan RT yang sudah terpakai", async () => {
    const { refreshConnectionCredentials } = await load();
    const used = [];
    const out = await refreshConnectionCredentials(deps({
      force: true, maxRetries: 3,
      refreshFn: async (creds) => {
        used.push(creds.refreshToken);
        if (used.length === 1) return { refreshToken: "rt-rotasi" };
        return { accessToken: "at-new", refreshToken: "rt-final" };
      },
    }));
    expect(used).toEqual(["rt-old", "rt-rotasi"]);
    expect(out.credentials.refreshToken).toBe("rt-final");
  });

  it("error unrecoverable tidak di-retry dan diteruskan apa adanya", async () => {
    const { refreshConnectionCredentials } = await load();
    let calls = 0;
    const out = await refreshConnectionCredentials(deps({
      force: true, maxRetries: 3,
      refreshFn: async () => { calls++; return { error: "invalid_grant" }; },
    }));
    expect(calls).toBe(1);
    expect(out.refreshed).toBe(false);
    expect(out.error).toBe("invalid_grant");
    expect(out.credentials.refreshToken).toBe("rt-old");
  });

  it("shouldRefresh false: tidak refresh, kredensial adopsi DB dikembalikan", async () => {
    const { refreshConnectionCredentials } = await load();
    let calls = 0;
    const out = await refreshConnectionCredentials(deps({
      shouldRefresh: () => false,
      loadConnection: async () => ({
        id: "conn-1", accessToken: "at-db", refreshToken: "rt-db",
        lastRefreshAt: "2026-12-20T01:00:00.000Z",
      }),
      refreshFn: async () => { calls++; return { accessToken: "x" }; },
    }));
    expect(calls).toBe(0);
    expect(out.refreshed).toBe(false);
    expect(out.credentials.accessToken).toBe("at-db");
    expect(out.credentials.refreshToken).toBe("rt-db");
  });

  it("waiter force yang gabung flight non-force tanpa refresh memicu flight baru", async () => {
    const { refreshConnectionCredentials } = await load();
    let calls = 0;
    const refreshFn = async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 15));
      return { accessToken: "at-new", refreshToken: "rt-new" };
    };
    const proactive = refreshConnectionCredentials(deps({
      refreshFn, shouldRefresh: () => false,
    }));
    const reactive401 = refreshConnectionCredentials(deps({ refreshFn, force: true }));
    const [a, b] = await Promise.all([proactive, reactive401]);
    expect(a.refreshed).toBe(false);
    expect(b.refreshed).toBe(true);
    expect(b.credentials.accessToken).toBe("at-new");
    expect(calls).toBe(1);
  });

  it("refreshFn throw terus: refreshed false, flight dibersihkan untuk call berikutnya", async () => {
    const { refreshConnectionCredentials } = await load();
    let calls = 0;
    const failing = async () => { calls++; throw new Error("upstream down"); };
    const out = await refreshConnectionCredentials(deps({
      refreshFn: failing, force: true, maxRetries: 2,
    }));
    expect(calls).toBe(2);
    expect(out.refreshed).toBe(false);
    expect(out.error).toContain("upstream down");
    const retry = await refreshConnectionCredentials(deps({
      force: true,
      refreshFn: async () => ({ accessToken: "at-new", refreshToken: "rt-new" }),
    }));
    expect(retry.refreshed).toBe(true);
  });

  it("tanpa connectionId: single-flight per provider+refreshToken", async () => {
    const { refreshConnectionCredentials } = await load();
    let calls = 0;
    const refreshFn = async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 15));
      return { accessToken: "at-new", refreshToken: "rt-new" };
    };
    const noId = () => baseCreds({ connectionId: undefined, id: undefined });
    const [a, b] = await Promise.all([
      refreshConnectionCredentials(deps({ refreshFn, force: true, credentials: noId() })),
      refreshConnectionCredentials(deps({ refreshFn, force: true, credentials: noId() })),
    ]);
    expect(calls).toBe(1);
    expect(a.credentials.accessToken).toBe("at-new");
    expect(b.credentials.accessToken).toBe("at-new");
  });

  // P1 reviewer ea6e9563: loadConnection bound nyata mengembalikan baris
  // RT lama di antara attempt; adopsi DB lama tidak boleh menimpa RT
  // rotasi attempt-1 (RT lama sudah terpakai -> invalid_grant), dan CAS
  // final harus memakai RT DB terakhir yang diketahui (RT rotasi yang
  // dipersist antara), bukan RT rotasi yang belum ada di DB.
  it("retry + loadConnection RT lama: RT rotasi tidak ditimpa adopsi DB, persist antara + CAS final", async () => {
    const { refreshConnectionCredentials } = await load();
    const used = [];
    const persists = [];
    const out = await refreshConnectionCredentials(deps({
      force: true, maxRetries: 3,
      loadConnection: async () => ({
        id: "conn-1", accessToken: "at-old", refreshToken: "rt-old",
        lastRefreshAt: "2026-12-20T00:00:00.000Z",
      }),
      persist: async (arg) => { persists.push(arg); return { applied: true }; },
      refreshFn: async (creds) => {
        used.push(creds.refreshToken);
        if (used.length === 1) return { refreshToken: "rt-rotasi", error: "upstream 500" };
        return { accessToken: "at-new", refreshToken: "rt-final" };
      },
    }));
    expect(used).toEqual(["rt-old", "rt-rotasi"]);
    expect(out.refreshed).toBe(true);
    expect(out.casApplied).toBe(true);
    expect(out.credentials.refreshToken).toBe("rt-final");
    // Persist antara: RT rotasi disimpan dengan expected RT DB lama,
    // lalu CAS final expected = RT rotasi (DB terakhir yang diketahui).
    expect(persists.map((p) => [p.expectedRefreshToken, p.updates.refreshToken])).toEqual([
      ["rt-old", "rt-rotasi"],
      ["rt-rotasi", "rt-final"],
    ]);
  });

  it("retry + persist antara throw: RT rotasi tetap dipakai, CAS final expected RT DB terakhir", async () => {
    const { refreshConnectionCredentials } = await load();
    const used = [];
    const persists = [];
    const out = await refreshConnectionCredentials(deps({
      force: true, maxRetries: 3,
      loadConnection: async () => ({
        id: "conn-1", accessToken: "at-old", refreshToken: "rt-old",
        lastRefreshAt: "2026-12-20T00:00:00.000Z",
      }),
      persist: async (arg) => {
        persists.push(arg);
        if (persists.length === 1) throw new Error("db locked");
        return { applied: true };
      },
      refreshFn: async (creds) => {
        used.push(creds.refreshToken);
        if (used.length === 1) return { refreshToken: "rt-rotasi", error: "upstream 500" };
        return { accessToken: "at-new", refreshToken: "rt-final" };
      },
    }));
    expect(used).toEqual(["rt-old", "rt-rotasi"]);
    expect(out.casApplied).toBe(true);
    expect(persists.map((p) => [p.expectedRefreshToken, p.updates.refreshToken])).toEqual([
      ["rt-old", "rt-rotasi"],
      ["rt-old", "rt-final"],
    ]);
  });

  it("caller strictly lebih baru: CAS expected RT DB lama, bukan RT caller yang belum di DB", async () => {
    const { refreshConnectionCredentials } = await load();
    let persistArg = null;
    await refreshConnectionCredentials(deps({
      force: true,
      credentials: baseCreds({ lastRefreshAt: "2026-12-20T02:00:00.000Z" }),
      loadConnection: async () => ({
        id: "conn-1", accessToken: "at-db", refreshToken: "rt-db-lama",
        lastRefreshAt: "2026-12-20T01:00:00.000Z",
      }),
      persist: async (arg) => { persistArg = arg; return { applied: true }; },
      refreshFn: async () => ({ accessToken: "at-new", refreshToken: "rt-new" }),
    }));
    expect(persistArg.expectedRefreshToken).toBe("rt-db-lama");
  });

  // P2 reviewer: waiter force beda tujuan (copilot) yang gabung flight
  // access-token proaktif tidak boleh pulang refreshed tanpa refresh-nya.
  it("waiter force beda purpose memicu flight berikutnya dengan refreshFn-nya sendiri", async () => {
    const { refreshConnectionCredentials } = await load();
    let accessCalls = 0;
    let copilotCalls = 0;
    const accessFlight = refreshConnectionCredentials(deps({
      force: true,
      refreshFn: async () => {
        accessCalls++;
        await new Promise((r) => setTimeout(r, 20));
        return { accessToken: "at-new", refreshToken: "rt-new" };
      },
    }));
    const copilotWaiter = refreshConnectionCredentials(deps({
      force: true,
      purpose: "copilot",
      credentials: baseCreds({
        providerSpecificData: { copilotToken: "cp-old" },
      }),
      refreshFn: async (creds) => {
        copilotCalls++;
        // Flight copilot harus melihat access token hasil flight pertama.
        expect(creds.accessToken).toBe("at-new");
        return {
          copilotToken: "cp-new",
          providerSpecificData: { copilotToken: "cp-new" },
        };
      },
    }));
    const [a, b] = await Promise.all([accessFlight, copilotWaiter]);
    expect(accessCalls).toBe(1);
    expect(copilotCalls).toBe(1);
    expect(a.credentials.accessToken).toBe("at-new");
    expect(b.refreshed).toBe(true);
    expect(b.credentials.copilotToken).toBe("cp-new");
    expect(b.credentials.providerSpecificData.copilotToken).toBe("cp-new");
  });

  // P3 reviewer: CAS kalah dengan lastRefreshAt pemenang di masa lampau
  // (adoptFromDb menolak) — fallback wajib adopsi expiresAt/psd/idToken
  // pemenang juga, bukan cuma access/RT/lastRefreshAt.
  it("CAS kalah timestamp lampau: expiresAt/psd/idToken pemenang ikut diadopsi", async () => {
    const { refreshConnectionCredentials } = await load();
    const out = await refreshConnectionCredentials(deps({
      force: true,
      persist: async () => ({
        applied: false,
        current: {
          id: "conn-1", accessToken: "at-pemenang", refreshToken: "rt-pemenang",
          expiresAt: "2026-12-20T05:00:00.000Z",
          lastRefreshAt: "2026-12-19T00:00:00.000Z",
          idToken: "id-pemenang",
          providerSpecificData: { keep: 1, copilotToken: "cp-pemenang" },
        },
      }),
      refreshFn: async () => ({
        accessToken: "at-kalah", refreshToken: "rt-kalah",
        expiresAt: "2026-12-20T04:00:00.000Z", idToken: "id-kalah",
        providerSpecificData: { copilotToken: "cp-kalah" },
      }),
    }));
    expect(out.casApplied).toBe(false);
    expect(out.credentials.accessToken).toBe("at-pemenang");
    expect(out.credentials.refreshToken).toBe("rt-pemenang");
    expect(out.credentials.expiresAt).toBe("2026-12-20T05:00:00.000Z");
    expect(out.credentials.lastRefreshAt).toBe("2026-12-19T00:00:00.000Z");
    expect(out.credentials.idToken).toBe("id-pemenang");
    expect(out.credentials.providerSpecificData.copilotToken).toBe("cp-pemenang");
  });

  it("persist throw tidak menggagalkan refresh, tapi ditandai casApplied false", async () => {
    const { refreshConnectionCredentials } = await load();
    const out = await refreshConnectionCredentials(deps({
      force: true,
      persist: async () => { throw new Error("db locked"); },
      refreshFn: async () => ({ accessToken: "at-new", refreshToken: "rt-new" }),
    }));
    expect(out.refreshed).toBe(true);
    expect(out.casApplied).toBe(false);
    expect(out.credentials.accessToken).toBe("at-new");
  });
});

describe("grep-gate jalur refresh langsung", () => {
  const gate = join(process.cwd(), "..", "scripts", "check-oauth-refresh-gate.mjs");

  it("repo saat ini lolos gate", () => {
    const out = execFileSync("node", [gate], { encoding: "utf8" });
    expect(out).toContain("oauth-refresh-gate OK");
  });

  it("fixture dengan executor.refreshCredentials di luar pintu ditolak", () => {
    const root = mkdtempSync(join(tmpdir(), "oauth-gate-"));
    mkdirSync(join(root, "open-sse", "handlers"), { recursive: true });
    writeFileSync(
      join(root, "open-sse", "handlers", "jahat.js"),
      "export const f = (executor, credentials, log) => executor.refreshCredentials(credentials, log);\n",
    );
    let failed = false;
    try {
      execFileSync("node", [gate, root], { encoding: "utf8" });
    } catch (e) {
      failed = true;
      expect(String(e.stdout || "") + String(e.stderr || "")).toContain("jahat.js");
    }
    expect(failed).toBe(true);
  });

  // P3 reviewer: bypass sintaks yang dulu lolos gate.
  it.each([
    ["bracket.js", "export const f = (e, c, log) => e[\"refreshCredentials\"](c, log);\n"],
    ["alias.js", "export const f = (e) => { const g = e.refreshCredentials; return g; };\n"],
    ["destruktur.js", "export const f = (e) => { const { refreshCredentials: g } = e; return g; };\n"],
    ["kedua.js", "export const o = { refreshFn: (c) => e.refreshCredentials(c), x: e.refreshCredentials(c) };\n"],
    ["langsung.ts", "export const f = (e: any, c: any) => e.refreshCredentials(c);\n"],
    ["grant.js", "export const f = (rt) => fetch(\"https://oauth2.googleapis.com/token\", { method: \"POST\", body: new URLSearchParams({ grant_type: \"refresh_token\", refresh_token: rt }) });\n"],
  ])("fixture bypass %s ditolak gate", (name, source) => {
    const root = mkdtempSync(join(tmpdir(), "oauth-gate-"));
    mkdirSync(join(root, "src", "app"), { recursive: true });
    writeFileSync(join(root, "src", "app", name), source);
    let failed = false;
    try {
      execFileSync("node", [gate, root], { encoding: "utf8" });
    } catch (e) {
      failed = true;
      expect(String(e.stdout || "") + String(e.stderr || "")).toContain(name);
    }
    expect(failed).toBe(true);
  });
});

// P3 reviewer: repo CAS sendiri belum punya tes DB nyata (baru mock
// persist). Karakterisasi kontraknya terhadap DB throwaway sungguhan.
describe("connectionsRepo CAS nyata (updateProviderConnectionIfRefreshTokenMatches)", () => {
  it("expected cocok menulis, expected basi kalah tanpa menyentuh baris, expected null tanpa syarat", async () => {
    const repo = await import("../../src/lib/db/repos/connectionsRepo.js");
    const conn = await repo.createProviderConnection({
      provider: "cas-test-provider",
      authType: "oauth",
      name: "CAS Tes",
      accessToken: "at-awal",
      refreshToken: "rt-awal",
      providerSpecificData: { keep: 1 },
    });

    const kalah = await repo.updateProviderConnectionIfRefreshTokenMatches(
      conn.id, "rt-basi", { accessToken: "at-jahat", refreshToken: "rt-jahat" },
    );
    expect(kalah.applied).toBe(false);
    expect(kalah.current.refreshToken).toBe("rt-awal");
    const sesudahKalah = await repo.getProviderConnectionById(conn.id);
    expect(sesudahKalah.accessToken).toBe("at-awal");
    expect(sesudahKalah.refreshToken).toBe("rt-awal");

    const menang = await repo.updateProviderConnectionIfRefreshTokenMatches(
      conn.id, "rt-awal",
      { accessToken: "at-baru", refreshToken: "rt-baru", idToken: "id-baru" },
    );
    expect(menang.applied).toBe(true);
    const sesudahMenang = await repo.getProviderConnectionById(conn.id);
    expect(sesudahMenang.accessToken).toBe("at-baru");
    expect(sesudahMenang.refreshToken).toBe("rt-baru");
    expect(sesudahMenang.idToken).toBe("id-baru");

    const tanpaSyarat = await repo.updateProviderConnectionIfRefreshTokenMatches(
      conn.id, null, { accessToken: "at-null" },
    );
    expect(tanpaSyarat.applied).toBe(true);
    expect((await repo.getProviderConnectionById(conn.id)).accessToken).toBe("at-null");

    const hilang = await repo.updateProviderConnectionIfRefreshTokenMatches(
      "id-tidak-ada", "rt-awal", { accessToken: "at-x" },
    );
    expect(hilang).toEqual({ applied: false, current: null });
  });
});
