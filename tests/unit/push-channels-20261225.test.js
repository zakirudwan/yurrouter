// Push channel Pushover / DingTalk / ServerChan (9RouterX cd4f7a4) untuk
// target alert YurRouter. Menguji:
//  1. payload murni + batas byte UTF-8 per channel
//  2. transformasi kirim: Pushover form-urlencoded (token/user pindah dari
//     query ke body), DingTalk JSON + URL signature HMAC-SHA256 mode secret,
//     ServerChan query title/desp tanpa Content-Type
//  3. redaksi GET /api/settings & /api/yur/alerts + merge yang mewarisi URL
//     asli saat edit/toggle (URL teredaksi tidak pernah menimpa kredensial)
//  4. wiring nyata dispatchAlerts -> deliverWebhookOnce (DNS/fetch mock).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";
import { createServer } from "node:http";

const { lookupMock } = vi.hoisted(() => ({ lookupMock: vi.fn() }));
class FailingResolver {
  setServers() {}
  resolve4(_host, cb) { cb(new Error("ENOTFOUND mock")); }
}
vi.mock("node:dns", () => ({
  default: { promises: { lookup: lookupMock }, Resolver: FailingResolver },
  promises: { lookup: lookupMock },
  Resolver: FailingResolver,
}));
vi.mock("dns", () => ({
  default: { promises: { lookup: lookupMock }, Resolver: FailingResolver },
  promises: { lookup: lookupMock },
  Resolver: FailingResolver,
}));

const {
  ALERT_TARGET_TYPES,
  buildAlertPayload,
  clipAlertText,
  parsePushoverTargetUrl,
  dingTalkSignedUrl,
  normalizeAlertTarget,
  redactAlertTarget,
  mergeAlertTargets,
  alertDeliveryFor,
  dispatchAlerts,
  createAlertDeduper,
} = await import("../../src/lib/yur/alerts.js");
const { redactSettingsForResponse } = await import("../../src/lib/settingsSecrets.js");
const { redactAlertTargetUrl, restoreAlertTargetUrl, hasAlertRedactionMarker } =
  await import("../../src/lib/yur/alertTargetSecrets.js");
const { deliverWebhookOnce } = await import("../../src/lib/yur/webhookDispatch.js");

const EVENT = {
  type: "quota.exceeded",
  title: "Kuota habis",
  body: "Model x",
  severity: "warn",
};
const PUSHOVER_URL = "https://api.pushover.net/1/messages.json?token=tok-rahasia&user=usr-rahasia";
const DINGTALK_SECRET = "dt-secret-rahasia";
const DINGTALK_URL = `https://oapi.dingtalk.com/robot/send?access_token=acc-rahasia&secret=${DINGTALK_SECRET}`;
const SERVERCHAN_URL = "https://sctapi.ftqq.com/SCTrahasia.send";

const PROXY_VARS = [
  "HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy",
  "ALL_PROXY", "all_proxy", "NO_PROXY", "no_proxy",
];
const savedEnv = {};
for (const name of PROXY_VARS) savedEnv[name] = process.env[name];
beforeEach(() => {
  for (const name of PROXY_VARS) delete process.env[name];
  lookupMock.mockReset();
  lookupMock.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
});
afterEach(() => {
  for (const name of PROXY_VARS) {
    if (savedEnv[name] === undefined) delete process.env[name];
    else process.env[name] = savedEnv[name];
  }
  vi.restoreAllMocks();
});

describe("payload push channel", () => {
  it("daftar tipe memuat pushover/dingtalk/serverchan", () => {
    expect(ALERT_TARGET_TYPES).toEqual([
      "telegram", "discord", "slack", "generic",
      "pushover", "dingtalk", "serverchan",
    ]);
  });

  it("bentuk payload masing-masing channel", () => {
    expect(buildAlertPayload("pushover", EVENT)).toEqual({
      title: "Kuota habis",
      message: "Kuota habis\nModel x",
    });
    expect(buildAlertPayload("dingtalk", EVENT)).toEqual({
      msgtype: "text",
      text: { content: "Kuota habis\nModel x" },
    });
    expect(buildAlertPayload("serverchan", EVENT)).toEqual({
      title: "Kuota habis",
      desp: "Kuota habis\nModel x",
    });
  });

  it("clipAlertText memotong per byte UTF-8 tanpa memutus karakter", () => {
    const emoji = "😀".repeat(100); // 4 byte/emoji
    const clipped = clipAlertText(emoji, 250);
    expect(Buffer.byteLength(clipped, "utf8")).toBeLessThanOrEqual(250);
    expect(Buffer.byteLength(clipped, "utf8")).toBe(248); // 62 emoji utuh
    expect(clipped).toBe("😀".repeat(62));
    expect(clipped).not.toContain("\uFFFD");
  });

  it("batas panjang per channel dalam byte", () => {
    const long = { type: "test", title: "é".repeat(1000), body: "中".repeat(40000), severity: "warn" };
    const po = buildAlertPayload("pushover", long);
    expect(Buffer.byteLength(po.title, "utf8")).toBeLessThanOrEqual(250);
    expect(Buffer.byteLength(po.message, "utf8")).toBeLessThanOrEqual(1024);
    const dt = buildAlertPayload("dingtalk", long);
    expect(Buffer.byteLength(dt.text.content, "utf8")).toBeLessThanOrEqual(4096);
    const sc = buildAlertPayload("serverchan", long);
    expect(Buffer.byteLength(sc.title, "utf8")).toBeLessThanOrEqual(32);
    expect(Buffer.byteLength(sc.desp, "utf8")).toBeLessThanOrEqual(32 * 1024);
  });
});

describe("transformasi kirim per channel", () => {
  it("Pushover: token/user diambil dari query, URL tujuan bersih, body form-urlencoded", () => {
    const parsed = parsePushoverTargetUrl(`${PUSHOVER_URL}&sound=siren`);
    expect(parsed).toEqual({
      token: "tok-rahasia",
      user: "usr-rahasia",
      destination: "https://api.pushover.net/1/messages.json?sound=siren",
    });
    const d = alertDeliveryFor({ type: "pushover", url: PUSHOVER_URL }, EVENT);
    expect(d.url).toBe("https://api.pushover.net/1/messages.json");
    expect(d.url).not.toContain("tok-rahasia");
    expect(d.options).toEqual({
      contentType: "application/x-www-form-urlencoded",
      crossOriginCredentialBody: "reject",
    });
    const form = new URLSearchParams(d.payload);
    expect(form.get("token")).toBe("tok-rahasia");
    expect(form.get("user")).toBe("usr-rahasia");
    expect(form.get("title")).toBe("Kuota habis");
    expect(form.get("message")).toBe("Kuota habis\nModel x");
    expect(parsePushoverTargetUrl("https://api.pushover.net/1/messages.json?user=x")).toBeNull();
    expect(parsePushoverTargetUrl("https://api.pushover.net/1/messages.json?token=x")).toBeNull();
  });

  it("Pushover tanpa token/user ditolak saat kirim tanpa membocorkan nilai", () => {
    expect(() => alertDeliveryFor({
      type: "pushover",
      url: "https://api.pushover.net/1/messages.json?user=usr-rahasia",
    }, EVENT)).toThrow(/token dan user/);
  });

  it("DingTalk: payload teks JSON; secret di URL dihapus lalu timestamp+sign HMAC-SHA256", () => {
    const now = 1700000000000;
    const signed = dingTalkSignedUrl(DINGTALK_URL, now);
    const u = new URL(signed);
    expect(u.searchParams.get("access_token")).toBe("acc-rahasia");
    expect(u.searchParams.get("secret")).toBeNull();
    expect(u.searchParams.get("timestamp")).toBe(String(now));
    const expected = createHmac("sha256", DINGTALK_SECRET)
      .update(`${now}\n${DINGTALK_SECRET}`)
      .digest("base64");
    expect(u.searchParams.get("sign")).toBe(expected);

    const d = alertDeliveryFor({ type: "dingtalk", url: DINGTALK_URL }, EVENT, now);
    expect(d.url).toBe(signed);
    expect(d.payload).toEqual({
      msgtype: "text",
      text: { content: "Kuota habis\nModel x" },
    });
    expect(d.payload.text.content.length).toBeLessThanOrEqual(4096);
  });

  it("DingTalk tanpa secret: URL apa adanya (timestamp/sign tidak ditambah)", () => {
    const url = "https://oapi.dingtalk.com/robot/send?access_token=acc-rahasia";
    expect(dingTalkSignedUrl(url, 1700000000000)).toBe(url);
  });

  it("ServerChan: SendKey di path, title/desp di query, body kosong tanpa Content-Type", () => {
    const d = alertDeliveryFor({ type: "serverchan", url: SERVERCHAN_URL }, EVENT);
    const u = new URL(d.url);
    expect(u.pathname).toBe("/SCTrahasia.send");
    expect(u.searchParams.get("title")).toBe("Kuota habis");
    expect(u.searchParams.get("desp")).toBe("Kuota habis\nModel x");
    expect(d.payload).toBe("");
    expect(d.options).toEqual({ contentType: null, crossOriginCredentialBody: "reject" });
  });

  it("normalisasi menerima tipe baru dan tetap menolak tipe/URL tak valid", () => {
    for (const type of ["pushover", "dingtalk", "serverchan"]) {
      const t = normalizeAlertTarget({ type, url: "https://example.com/hook" });
      expect(t?.type).toBe(type);
    }
    expect(normalizeAlertTarget({ type: "pushover", url: "ftp://example.com/x" })).toBeNull();
    expect(normalizeAlertTarget({ type: "pushover", url: "bukan url" })).toBeNull();
  });
});

describe("redaksi kredensial URL + merge target", () => {
  it("redactAlertTarget menyembunyikan Pushover token/user, DingTalk access_token/secret, SendKey", () => {
    const po = redactAlertTarget({ type: "pushover", url: PUSHOVER_URL, secret: "hmac-po" });
    expect(JSON.stringify(po)).not.toContain("tok-rahasia");
    expect(JSON.stringify(po)).not.toContain("usr-rahasia");
    expect(JSON.stringify(po)).not.toContain("hmac-po");
    expect(po.secretConfigured).toBe(true);
    expect(po.url).toContain("***");

    const dt = redactAlertTarget({ type: "dingtalk", url: DINGTALK_URL });
    expect(JSON.stringify(dt)).not.toContain("acc-rahasia");
    expect(JSON.stringify(dt)).not.toContain(DINGTALK_SECRET);
    expect(dt.url).toContain("***");

    const sc = redactAlertTarget({ type: "serverchan", url: SERVERCHAN_URL });
    expect(JSON.stringify(sc)).not.toContain("SCTrahasia");
    expect(sc.url).toMatch(/\*\*\*[0-9a-f]{8}\.send$/);
  });

  it("redactSettingsForResponse juga meredaksi alertTargets push tanpa mengubah tipe lain", () => {
    const { safe } = redactSettingsForResponse({
      alertTargets: [
        { type: "pushover", url: PUSHOVER_URL, secret: "hmac-po" },
        { type: "dingtalk", url: DINGTALK_URL, secret: "hmac-dt" },
        { type: "serverchan", url: SERVERCHAN_URL },
        { type: "discord", url: "https://discord.com/api/webhooks/1/abc" },
        { id: "t1", botToken: "bot-sec", secret: "alert-sec", chatId: "9" },
      ],
    });
    const json = JSON.stringify(safe);
    expect(json).not.toContain("tok-rahasia");
    expect(json).not.toContain("acc-rahasia");
    expect(json).not.toContain(DINGTALK_SECRET);
    expect(json).not.toContain("SCTrahasia");
    expect(json).not.toContain("hmac-po");
    expect(safe.alertTargets[3].url).toBe("https://discord.com/api/webhooks/1/abc");
    expect(safe.alertTargets[4]).toMatchObject({ id: "t1", chatId: "9", botTokenConfigured: true, secretConfigured: true });
    expect(safe.alertTargets[0].botTokenConfigured).toBe(false);
  });

  it("mergeAlertTargets mewarisi URL + HMAC asli saat toggle/edit bentuk teredaksi", () => {
    const stored = [
      { type: "pushover", url: PUSHOVER_URL, secret: "hmac-po", events: [], enabled: true },
      { type: "dingtalk", url: DINGTALK_URL, secret: "hmac-dt", events: [], enabled: true },
      { type: "serverchan", url: SERVERCHAN_URL, secret: "", events: [], enabled: true },
    ];
    const incoming = stored.map((t) => ({
      ...redactAlertTarget(t),
      enabled: false,
      secretConfigured: Boolean(t.secret),
    }));
    const merged = mergeAlertTargets(incoming, stored);
    expect(merged.map((t) => t.url)).toEqual(stored.map((t) => t.url));
    expect(merged.map((t) => t.secret)).toEqual(["hmac-po", "hmac-dt", ""]);
    expect(merged.every((t) => t.enabled === false)).toBe(true);
  });

  it("dua target sejenis dengan token berbeda tetap teredaksi berbeda dan tidak tertukar", () => {
    const a = { type: "pushover", url: "https://api.pushover.net/1/messages.json?token=A&user=U", events: [], enabled: true };
    const b = { type: "pushover", url: "https://api.pushover.net/1/messages.json?token=B&user=U", events: [], enabled: true };
    const ra = redactAlertTarget(a);
    const rb = redactAlertTarget(b);
    expect(ra.url).not.toBe(rb.url);
    const merged = mergeAlertTargets([ra, rb], [a, b]);
    expect(merged[0].url).toBe(a.url);
    expect(merged[1].url).toBe(b.url);
  });

  it("URL baru eksplisit menggantikan yang tersimpan", () => {
    const stored = [{ type: "serverchan", url: SERVERCHAN_URL, events: [], enabled: true }];
    const next = "https://sctapi.ftqq.com/SCTbaru.send";
    const merged = mergeAlertTargets([{ type: "serverchan", url: next, events: [], enabled: true }], stored);
    expect(merged[0].url).toBe(next);
  });

  it("edit parsial URL teredaksi memulihkan kredensial asli (Pushover + ServerChan)", () => {
    const poStored = { type: "pushover", url: PUSHOVER_URL, events: [], enabled: true };
    const poRedacted = redactAlertTarget(poStored).url;
    const poEdited = `${poRedacted}&sound=siren`;
    const mergedPo = mergeAlertTargets([{ ...poStored, url: poEdited }], [poStored]);
    expect(mergedPo).toHaveLength(1);
    expect(mergedPo[0].url).toBe(`${PUSHOVER_URL}&sound=siren`);
    expect(mergedPo[0].url).not.toContain("***");

    const scStored = { type: "serverchan", url: SERVERCHAN_URL, events: [], enabled: true };
    const scRedacted = redactAlertTarget(scStored).url;
    const scEdited = `${scRedacted}?channel=9`;
    const mergedSc = mergeAlertTargets([{ ...scStored, url: scEdited }], [scStored]);
    expect(mergedSc).toHaveLength(1);
    expect(mergedSc[0].url).toBe(`${SERVERCHAN_URL}?channel=9`);
    expect(mergedSc[0].url).not.toContain("***");
    expect(restoreAlertTargetUrl("pushover", poEdited, PUSHOVER_URL)).toBe(`${PUSHOVER_URL}&sound=siren`);
  });

  it("URL ber-marker yang tidak cocok dengan target tersimpan tidak pernah disimpan", () => {
    const stored = [{ type: "pushover", url: PUSHOVER_URL, events: [], enabled: true }];
    const merged = mergeAlertTargets([
      { type: "pushover", url: "https://api.pushover.net/1/messages.json?token=***deadbeef&user=***deadbeef", events: [], enabled: true },
      { type: "serverchan", url: "https://sctapi.ftqq.com/***deadbeef.send", events: [], enabled: true },
    ], stored);
    expect(merged).toEqual([]);
    expect(normalizeAlertTarget({ type: "pushover", url: redactAlertTarget(stored[0]).url })).toBeNull();
  });

  it("redaksi fail-closed: URL malformed dan userinfo tidak pernah bocor mentah", () => {
    const malformed = "api.pushover.net/1/messages.json?token=TOKMENTAH&user=USRMENTAH";
    expect(redactAlertTargetUrl("pushover", malformed)).toBe("***");
    expect(redactAlertTargetUrl("generic", malformed)).toBe("***");
    expect(hasAlertRedactionMarker(redactAlertTargetUrl("pushover", malformed))).toBe(false);

    const withUserInfo = "https://alice:hunter2@api.pushover.net/1/messages.json?token=tok-rahasia&user=usr-rahasia";
    const redacted = redactAlertTargetUrl("pushover", withUserInfo);
    expect(redacted).not.toContain("alice");
    expect(redacted).not.toContain("hunter2");
    expect(redacted).not.toContain("tok-rahasia");
    expect(redacted).not.toContain("usr-rahasia");
    expect(redacted).toContain("api.pushover.net");

    // GET settings meredaksi userinfo walau data datang dari import DB.
    const { safe } = redactSettingsForResponse({
      alertTargets: [
        { type: "pushover", url: withUserInfo },
        { type: "dingtalk", url: "oapi.dingtalk.com/robot/send?access_token=ACCRAHASIA" },
      ],
    });
    const json = JSON.stringify(safe);
    expect(json).not.toContain("alice");
    expect(json).not.toContain("hunter2");
    expect(json).not.toContain("tok-rahasia");
    expect(json).not.toContain("usr-rahasia");
    expect(json).not.toContain("ACCRAHASIA");

    // Userinfo ditolak saat normalisasi/simpan.
    expect(normalizeAlertTarget({ type: "pushover", url: withUserInfo })).toBeNull();
    expect(normalizeAlertTarget({ type: "generic", url: "https://alice:hunter2@example.com/hook" })).toBeNull();
  });
});

describe("wiring dispatchAlerts -> deliverWebhookOnce", () => {
  function resp(status = 200) {
    return { status, headers: new Headers(), body: { cancel: vi.fn(async () => {}) } };
  }

  it("tiga channel terkirim dengan URL/header/body produksi yang benar", async () => {
    const calls = [];
    const fetchImpl = vi.fn(async (url, init) => {
      calls.push({ url, init });
      return resp(200);
    });
    const now = 1700000000000;
    const result = await dispatchAlerts(EVENT, [
      { type: "pushover", url: PUSHOVER_URL, enabled: true, events: [], secret: "" },
      { type: "dingtalk", url: DINGTALK_URL, enabled: true, events: [], secret: "" },
      { type: "serverchan", url: SERVERCHAN_URL, enabled: true, events: [], secret: "" },
    ], {
      enabled: true,
      deduper: createAlertDeduper(0),
      now,
      fetchImpl,
    });
    expect(result.sent).toBe(3);
    expect(fetchImpl).toHaveBeenCalledTimes(3);

    const po = calls.find((c) => c.url.includes("api.pushover.net"));
    expect(po.url).toBe("https://api.pushover.net/1/messages.json");
    expect(po.init.headers.get("content-type")).toBe("application/x-www-form-urlencoded");
    const form = new URLSearchParams(po.init.body);
    expect(form.get("token")).toBe("tok-rahasia");
    expect(form.get("user")).toBe("usr-rahasia");
    expect(form.get("title")).toBe("Kuota habis");

    const dt = calls.find((c) => c.url.includes("oapi.dingtalk.com"));
    const dtUrl = new URL(dt.url);
    expect(dtUrl.searchParams.get("access_token")).toBe("acc-rahasia");
    expect(dtUrl.searchParams.get("secret")).toBeNull();
    expect(dtUrl.searchParams.get("timestamp")).toBe(String(now));
    expect(dtUrl.searchParams.get("sign")).toBe(
      createHmac("sha256", DINGTALK_SECRET).update(`${now}\n${DINGTALK_SECRET}`).digest("base64")
    );
    expect(dt.init.headers.get("content-type")).toBe("application/json");
    expect(JSON.parse(dt.init.body)).toEqual({
      msgtype: "text",
      text: { content: "Kuota habis\nModel x" },
    });

    const sc = calls.find((c) => c.url.includes("sctapi.ftqq.com"));
    const scUrl = new URL(sc.url);
    expect(scUrl.pathname).toBe("/SCTrahasia.send");
    expect(scUrl.searchParams.get("title")).toBe("Kuota habis");
    expect(scUrl.searchParams.get("desp")).toBe("Kuota habis\nModel x");
    expect(sc.init.headers.get("content-type")).toBeNull();
    expect("body" in sc.init).toBe(false);
    expect(sc.init.body).toBeUndefined();
  });

  it("ServerChan wire-level: request tanpa Content-Type (undici tidak menambah text/plain)", async () => {
    const received = [];
    const server = createServer((req, res) => {
      received.push({ method: req.method, headers: req.headers, url: req.url });
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;
    try {
      // fetchImpl meneruskan request ke server lokal (test-only, dispatcher pin dilepas).
      const fetchImpl = async (_url, init) => {
        const { dispatcher, ...rest } = init;
        return globalThis.fetch(`http://127.0.0.1:${port}/hook`, rest);
      };
      const res = await deliverWebhookOnce(SERVERCHAN_URL, "", {
        contentType: null,
        crossOriginCredentialBody: "reject",
        fetchImpl,
      });
      expect(res.ok).toBe(true);
      expect(received).toHaveLength(1);
      expect(received[0].method).toBe("POST");
      expect(received[0].headers["content-type"]).toBeUndefined();
      expect(received[0].headers["content-length"]).toBe("0");
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it.each([301, 302, 307, 308])("redirect cross-origin (%i) pada Pushover ditolak sebelum token/user dikirim ke host lain", async (status) => {
    const fetchImpl = vi.fn(async (url) => {
      if (url.startsWith("https://api.pushover.net/")) {
        return { status, headers: new Headers({ location: "https://other.example.test/final" }), body: { cancel: vi.fn(async () => {}) } };
      }
      return resp(200);
    });
    const result = await dispatchAlerts(EVENT, [
      { type: "pushover", url: PUSHOVER_URL, enabled: true, events: [], secret: "" },
    ], {
      enabled: true,
      deduper: createAlertDeduper(0),
      now: 1700000000000,
      fetchImpl,
    });
    expect(result.sent).toBe(0);
    expect(result.results[0]).toMatchObject({ type: "pushover", ok: false });
    expect(result.results[0].error).toMatch(/kredensial|credential/);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls.some(([u]) => String(u).includes("other.example.test"))).toBe(false);
    expect(JSON.stringify(result)).not.toContain("tok-rahasia");
    expect(JSON.stringify(result)).not.toContain("usr-rahasia");
  });

  it("redirect cross-origin pada DingTalk tidak membawa access_token/secret ke host lain; same-origin tetap jalan", async () => {
    const seen = [];
    const cross = vi.fn(async (url) => {
      seen.push(String(url));
      return url.startsWith("https://oapi.dingtalk.com/")
        ? { status: 307, headers: new Headers({ location: "https://other.example.test/final" }), body: { cancel: vi.fn(async () => {}) } }
        : resp(200);
    });
    const followed = await dispatchAlerts(EVENT, [
      { type: "dingtalk", url: DINGTALK_URL, enabled: true, events: [], secret: "" },
    ], { enabled: true, deduper: createAlertDeduper(0), now: 1700000000000, fetchImpl: cross });
    expect(followed.sent).toBe(1);
    expect(cross).toHaveBeenCalledTimes(2);
    const secondUrl = new URL(seen[1]);
    expect(secondUrl.hostname).toBe("other.example.test");
    expect(secondUrl.searchParams.get("access_token")).toBeNull();
    expect(secondUrl.searchParams.get("secret")).toBeNull();
    expect(cross.mock.calls[1][1].headers.get("x-yurrouter-signature")).toBeNull();

    const same = vi.fn(async (url) => (new URL(url).pathname === "/robot/send"
      ? { status: 307, headers: new Headers({ location: "/robot/final" }), body: { cancel: vi.fn(async () => {}) } }
      : resp(200)));
    const ok = await dispatchAlerts(EVENT, [
      { type: "dingtalk", url: DINGTALK_URL, enabled: true, events: [], secret: "" },
    ], { enabled: true, deduper: createAlertDeduper(0), now: 1700000000000, fetchImpl: same });
    expect(ok.sent).toBe(1);
    expect(same).toHaveBeenCalledTimes(2);
  });

  it("hasil gagal per channel dilaporkan tanpa membocorkan kredensial URL", async () => {
    const fetchImpl = vi.fn(async () => resp(500));
    const result = await dispatchAlerts(EVENT, [
      { type: "pushover", url: PUSHOVER_URL, enabled: true, events: [], secret: "" },
    ], {
      enabled: true,
      deduper: createAlertDeduper(0),
      now: 1700000000000,
      fetchImpl,
    });
    expect(result.sent).toBe(0);
    expect(result.results[0]).toMatchObject({ type: "pushover", ok: false, status: 500 });
    expect(JSON.stringify(result)).not.toContain("tok-rahasia");
    expect(JSON.stringify(result)).not.toContain("usr-rahasia");
  });

  it("Pushover tanpa token/user gagal per target dan tidak memblokir target lain", async () => {
    const fetchImpl = vi.fn(async () => resp(200));
    const result = await dispatchAlerts(EVENT, [
      { type: "pushover", url: "https://api.pushover.net/1/messages.json?user=usr-rahasia", enabled: true, events: [] },
      { type: "serverchan", url: SERVERCHAN_URL, enabled: true, events: [] },
    ], {
      enabled: true,
      deduper: createAlertDeduper(0),
      now: 1700000000000,
      fetchImpl,
    });
    expect(result.sent).toBe(1);
    expect(result.results.find((r) => r.type === "pushover")).toMatchObject({
      ok: false,
      error: expect.stringMatching(/token dan user/),
    });
    expect(JSON.stringify(result)).not.toContain("usr-rahasia");
  });
});
