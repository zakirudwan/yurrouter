import { describe, it, expect } from "vitest";
import { EventEmitter } from "node:events";
import {
  webCookieEnabled, parseCookiePaste, buildCookieHeader,
  missingRequiredCookies, parseSetCookie, WebCookieVault, executeWebCookie,
} from "../../src/lib/yur/webCookie.js";
import { personaEnabled, resolvePersona, applyPersona } from "../../src/lib/yur/persona.js";
import { WebExecutorPool, WebExecutorRateLimiter } from "../../src/lib/yur/webExecutors.js";
import {
  gcfEnabled, encodeGcf, decodeGcf, compactTabular, compressWithExternalHeadroom,
} from "../../src/lib/yur/gcf.js";
import { trayEnabled, resolveTrayState, trayTitle, notificationCommand } from "../../scripts/tray.mjs";

const ON = { enabled: true };
const OFF = { env: {}, storage: null };

describe("fase3 web-cookie", () => {
  it("default OFF; executor menolak tanpa request", async () => {
    expect(webCookieEnabled(OFF)).toBe(false);
    const r = await executeWebCookie({
      providerId: "gemini-web", buildRequest: () => { throw new Error("must not run"); }, ...OFF,
    });
    expect(r).toEqual({ ok: false, code: "flag-off" });
  });
  it("allowlist: cookie di luar daftar Google tidak dikirim, urutan kanonik", () => {
    const cookies = parseCookiePaste("NID=n; __Secure-1PSID=p; tracker=t; SID=s");
    expect(buildCookieHeader("gemini-web", cookies)).toBe("SID=s; __Secure-1PSID=p; NID=n");
    expect(missingRequiredCookies("gemini-web", parseCookiePaste("SID=s")))
      .toEqual(["__Secure-1PSID"]);
  });
  it("vault: summary ter-redaksi, TTL, serap Set-Cookie", () => {
    let now = 1000;
    const vault = new WebCookieVault({ ttlMs: 5000, now: () => now });
    vault.set("gemini-web", "a1", "__Secure-1PSID=secret-value; SID=s");
    const summary = vault.summary("gemini-web", "a1");
    expect(summary.cookieNames).toEqual(["SID", "__Secure-1PSID"]);
    expect(JSON.stringify(summary)).not.toContain("secret-value");
    vault.absorbSetCookies("gemini-web", "a1", ["SID=new; Path=/", "NID=x; Max-Age=0"]);
    expect(buildCookieHeader("gemini-web", vault.get("gemini-web", "a1").cookies))
      .toContain("SID=new");
    now += 6000;
    expect(vault.get("gemini-web", "a1")).toBeNull();
    expect(parseSetCookie("a=b; Max-Age=60", 0).expiresAt).toBe(60000);
  });
  it("executor generik menyuntik Cookie; claude-web butuh opt-in eksplisit", async () => {
    const vault = new WebCookieVault();
    vault.set("deepseek-web", "a1", "ds_session_id=d; aws-waf-token=w; lain=x");
    let seen;
    const r = await executeWebCookie({
      providerId: "deepseek-web", accountId: "a1", vault, ...ON,
      buildRequest: () => ({ url: "https://example.invalid/chat", init: { method: "POST" } }),
      fetchFn: async (url, init) => { seen = init.headers.Cookie; return { status: 200, headers: { get: () => null } }; },
    });
    expect(r.ok).toBe(true);
    expect(seen).toBe("aws-waf-token=w; ds_session_id=d");
    vault.set("claude-web", "a1", "sessionKey=k");
    const denied = await executeWebCookie({
      providerId: "claude-web", accountId: "a1", vault, ...ON,
      buildRequest: () => ({ url: "https://example.invalid/" }),
      fetchFn: async () => { throw new Error("must not run"); },
    });
    expect(denied.code).toBe("provider-opt-in-required");
  });
});

describe("fase3 persona", () => {
  const presets = [
    { id: "p1", prompt: "Persona satu.", keywords: ["deepseek"], excludes: ["deepseek-r1"] },
    { id: "p2", prompt: "Persona dua.", keywords: [{ keyword: "gpt-", mode: "prefix" }] },
  ];
  it("default OFF: body utuh", () => {
    expect(personaEnabled(OFF)).toBe(false);
    const body = { messages: [{ role: "user", content: "hi" }] };
    expect(applyPersona(body, { presets, modelIds: ["deepseek-v3"], ...OFF }).body).toBe(body);
  });
  it("keyword cocok, exclude mengalahkan, global exclude mengalahkan semua", () => {
    expect(resolvePersona({ presets, modelIds: ["x/deepseek-v3"] })?.id).toBe("p1");
    expect(resolvePersona({ presets, modelIds: ["deepseek-r1"] })).toBeNull();
    expect(resolvePersona({ presets, modelIds: ["gpt-5"], globalExcludes: ["gpt"] })).toBeNull();
  });
  it("binding exact menang atas keyword; binding mati = passthrough", () => {
    const bindings = { "deepseek-v3": { enabled: true, presetId: "p2" } };
    expect(resolvePersona({ presets, bindings, modelIds: ["deepseek-v3"] })?.id).toBe("p2");
    const off = { "deepseek-v3": { enabled: false, presetId: "p1" } };
    expect(resolvePersona({ presets, bindings: off, modelIds: ["deepseek-v3"] })).toBeNull();
  });
  it("injeksi system OpenAI + Anthropic, idempoten, tanpa preset bawaan", () => {
    const body = { messages: [{ role: "user", content: "hi" }] };
    const r = applyPersona(body, { presets, modelIds: ["gpt-5"], ...ON });
    expect(r.applied).toBe(true);
    expect(r.body.messages[0]).toEqual({ role: "system", content: "Persona dua." });
    expect(applyPersona(r.body, { presets, modelIds: ["gpt-5"], ...ON }).applied).toBe(false);
    const a = applyPersona({ system: [{ type: "text", text: "orig" }] },
      { presets, modelIds: ["gpt-5"], ...ON });
    expect(a.body.system[0].text).toBe("Persona dua.");
    expect(applyPersona(body, { presets: [], modelIds: ["gpt-5"], ...ON }).reason).toBe("no-preset");
  });
});

describe("fase3 web executors pool", () => {
  it("default OFF menolak acquire", () => {
    expect(new WebExecutorPool().acquire("gemini-web", "a1").code).toBe("flag-off");
  });
  it("acquire/release, pool-full, rate limit, cooldown setelah validasi gagal", async () => {
    let now = 0;
    const pool = new WebExecutorPool({ enabled: true, maxSessions: 1, now: () => now, maxReqPerMin: 2 });
    const a = pool.acquire("gemini-web", "a1");
    expect(a.ok).toBe(true);
    expect(pool.acquire("grok-web", "a2").code).toBe("pool-full");
    pool.release(a.slot);
    expect(pool.acquire("gemini-web", "a1").ok).toBe(true);
    pool.release(a.slot);
    expect(pool.acquire("gemini-web", "a1").code).toBe("rate-limited");
    const bad = await pool.healthCheck("gemini-web", "a1", async () => { throw new Error("expired"); });
    expect(bad.code).toBe("validation-failed");
    expect(pool.cooldownActive("gemini-web")).toBe(true);
    expect(pool.acquire("gemini-web", "a1").code).toBe("cooldown");
    now += 16 * 60 * 1000;
    expect(pool.cooldownActive("gemini-web")).toBe(false);
    expect(pool.snapshot().maxSessions).toBe(1);
  });
  it("rate limiter jendela geser", () => {
    const rl = new WebExecutorRateLimiter(2, 60000);
    expect(rl.allow("a", 0)).toBe(true);
    expect(rl.allow("a", 1000)).toBe(true);
    expect(rl.allow("a", 2000)).toBe(false);
    expect(rl.allow("a", 61000)).toBe(true);
  });
});

describe("fase3 gcf + headroom eksternal", () => {
  it("default OFF: compact passthrough", () => {
    expect(gcfEnabled(OFF)).toBe(false);
    const rows = JSON.stringify([{ a: 1 }, { a: 2 }]);
    expect(compactTabular(rows, OFF).reason).toBe("flag-off");
  });
  it("encode/decode roundtrip lossless: null, absen, nested, array, string ambigu", () => {
    const rows = [
      { id: 1, name: "alpha", score: 2.5, ok: true, note: null, tags: ["x", "y"], meta: { src: "web" } },
      { id: 2, name: "123", score: 3, ok: false, tags: [], meta: { src: "api", extra: [1, { z: 1 }] } },
      { id: 3, name: "a|b,c", score: 4.0, ok: true, note: "-dash", tags: ["~t"] },
    ];
    const encoded = encodeGcf(rows);
    expect(encoded.startsWith("GCF profile=generic\n## [3]{")).toBe(true);
    expect(decodeGcf(encoded)).toEqual(rows);
  });
  it("compactTabular mengecilkan JSON tabular berulang", () => {
    const rows = Array.from({ length: 20 }, (_, i) => ({
      id: i, status: "active", region: "jakarta", plan: "free",
    }));
    const r = compactTabular(JSON.stringify(rows, null, 2), ON);
    expect(r.applied).toBe(true);
    expect(decodeGcf(r.text)).toEqual(rows);
    expect(compactTabular("bukan json", ON).reason).toBe("not-json");
  });
  it("headroom eksternal: tanpa binary/flag = fallback, tidak spawn", async () => {
    let spawned = false;
    const spawnFn = () => { spawned = true; throw new Error("must not spawn"); };
    expect((await compressWithExternalHeadroom("teks", { ...OFF, spawnFn })).reason).toBe("flag-off");
    expect((await compressWithExternalHeadroom("teks", { ...ON, env: {}, spawnFn })).reason)
      .toBe("no-binary-configured");
    expect((await compressWithExternalHeadroom("teks", {
      ...ON, command: ["/tidak/ada/python"], spawnFn,
    })).reason).toBe("binary-not-found");
    expect(spawned).toBe(false);
  });
  it("headroom eksternal: binary ada + hasil lebih kecil dipakai; gagal = fallback", async () => {
    const fakeChild = (out, code = 0) => {
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stdin = { end: () => {
        queueMicrotask(() => { child.stdout.emit("data", out); child.emit("close", code); });
      } };
      child.kill = () => {};
      return child;
    };
    const ok = await compressWithExternalHeadroom("teks yang panjang sekali", {
      ...ON, command: ["/bin/fake-python"], accessFn: () => {},
      spawnFn: () => fakeChild("pendek"),
    });
    expect(ok).toMatchObject({ applied: true, text: "pendek" });
    const bad = await compressWithExternalHeadroom("teks asli", {
      ...ON, command: ["/bin/fake-python"], accessFn: () => {},
      spawnFn: () => fakeChild("", 1),
    });
    expect(bad).toMatchObject({ applied: false, text: "teks asli", reason: "external-failed" });
  });
});

describe("fase3 tray script", () => {
  it("flag default OFF", () => {
    expect(trayEnabled({})).toBe(false);
    expect(trayEnabled({ YUR_FEATURE_TRAY: "1" })).toBe(true);
  });
  it("state machine running/stopped/unknown/port-conflict", () => {
    expect(resolveTrayState({ probeOk: true })).toBe("running");
    expect(resolveTrayState({ daemonPid: 42 })).toBe("running");
    expect(resolveTrayState({})).toBe("stopped");
    expect(resolveTrayState({ probeFailed: true })).toBe("unknown");
    expect(resolveTrayState({ portBusy: true, foreignPid: 99 })).toBe("port-conflict");
    expect(trayTitle("running", 20129)).toContain("20129");
  });
  it("notifikasi per platform tanpa dependensi", () => {
    expect(notificationCommand("linux", "t", "b").cmd).toBe("notify-send");
    expect(notificationCommand("darwin", "t", "b").cmd).toBe("osascript");
    expect(notificationCommand("win32", "t", "b").cmd).toBe("powershell");
    expect(notificationCommand("aix", "t", "b")).toBeNull();
  });
});
