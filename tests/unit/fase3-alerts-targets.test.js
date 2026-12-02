// Fase 3 kandidat 2 — alert multi-target: payload, dedupe, scanner.
import { describe, it, expect, vi } from "vitest";
import {
  buildAlertPayload, parseTelegramTargetUrl, normalizeAlertTarget,
  alertTargetsFromSettings, redactAlertTarget, createAlertDeduper,
  dispatchAlerts, scanAlertConditions, runAlertScan, isValidBotToken,
  escapeTelegramMarkdown,
} from "../../src/lib/yur/alerts.js";

const TOKEN = "123456789:" + "A".repeat(35);
const EVENT = { type: "quota.exceeded", title: "Kuota habis", body: "Model x", severity: "warn" };

describe("payload per target", () => {
  it("discord/slack/generic/telegram bentuknya benar", () => {
    expect(buildAlertPayload("discord", EVENT)).toEqual({ content: "**Kuota habis**\nModel x" });
    expect(buildAlertPayload("slack", EVENT)).toEqual({ text: "*Kuota habis*\nModel x" });
    const generic = buildAlertPayload("generic", EVENT);
    expect(generic.event).toBe("quota.exceeded");
    expect(generic.severity).toBe("warn");
    const tg = buildAlertPayload("telegram", EVENT);
    expect(tg.parse_mode).toBe("Markdown");
    expect(tg.text).toContain("*Kuota habis*");
  });
  it("discord dipotong 2000 char", () => {
    const p = buildAlertPayload("discord", { ...EVENT, body: "x".repeat(5000) });
    expect(p.content.length).toBe(2000);
  });
  it("escape markdown telegram", () => {
    expect(escapeTelegramMarkdown("a_b*c[d]")).toBe("a\\_b\\*c\\[d\\]");
  });
});

describe("target telegram", () => {
  it("validasi bentuk token", () => {
    expect(isValidBotToken(TOKEN)).toBe(true);
    expect(isValidBotToken("bukan-token")).toBe(false);
  });
  it("parse URL bot + chat_id", () => {
    expect(parseTelegramTargetUrl(`https://api.telegram.org/bot${TOKEN}/sendMessage?chat_id=42`))
      .toEqual({ botToken: TOKEN, chatId: "42" });
    expect(parseTelegramTargetUrl("https://example.com/hook")).toBeNull();
  });
  it("normalize menolak token rusak / tipe asing / url non-http", () => {
    expect(normalizeAlertTarget({ type: "telegram", botToken: "x", chatId: "1" })).toBeNull();
    expect(normalizeAlertTarget({ type: "email", url: "https://x.example" })).toBeNull();
    expect(normalizeAlertTarget({ type: "discord", url: "ftp://x.example" })).toBeNull();
    expect(normalizeAlertTarget({ type: "discord", url: "https://discord.example/hook" })?.type).toBe("discord");
  });
  it("redact tidak membocorkan token/secret", () => {
    const r = redactAlertTarget({ type: "telegram", botToken: TOKEN, chatId: "42", secret: "s3cret" });
    expect(JSON.stringify(r)).not.toContain(TOKEN);
    expect(JSON.stringify(r)).not.toContain("s3cret");
    expect(r.botTokenConfigured).toBe(true);
  });
  it("targets dari settings: alertTargets + legacy webhook", () => {
    const targets = alertTargetsFromSettings({
      alertTargets: [{ type: "slack", url: "https://hooks.slack.example/x" }, { type: "rusak" }],
      webhookEnabled: true, webhookUrl: "https://example.com/hook", webhookSecret: "abc",
    });
    expect(targets.map((t) => t.type)).toEqual(["slack", "generic"]);
  });
});

describe("dedupe + dispatch", () => {
  it("1 per tipe per menit", () => {
    const d = createAlertDeduper(60_000);
    expect(d.allow("quota.exceeded", 0)).toBe(true);
    expect(d.allow("quota.exceeded", 30_000)).toBe(false);
    expect(d.allow("key.expired", 30_000)).toBe(true);
    expect(d.allow("quota.exceeded", 60_001)).toBe(true);
  });
  it("flag mati tidak mengirim", async () => {
    const deliver = vi.fn(async () => ({ ok: true, status: 200 }));
    const res = await dispatchAlerts(EVENT, [{ type: "generic", url: "https://example.com/h" }],
      { enabled: false, deliver });
    expect(res.reason).toBe("flag-off");
    expect(deliver).not.toHaveBeenCalled();
  });
  it("fan-out ke target berlangganan saja + dedupe antar panggilan", async () => {
    const deliver = vi.fn(async () => ({ ok: true, status: 200 }));
    const deduper = createAlertDeduper(60_000);
    const targets = [
      { type: "discord", url: "https://discord.example/h" },
      { type: "slack", url: "https://slack.example/h", events: ["key.expired"] },
      { type: "telegram", botToken: TOKEN, chatId: "42" },
    ];
    const first = await dispatchAlerts(EVENT, targets, { enabled: true, deliver, deduper, now: 1000 });
    expect(first.sent).toBe(2);
    expect(deliver).toHaveBeenCalledTimes(2);
    const tgCall = deliver.mock.calls.find(([url]) => url.includes("api.telegram.org"));
    expect(tgCall[1].chat_id).toBe("42");
    const second = await dispatchAlerts(EVENT, targets, { enabled: true, deliver, deduper, now: 2000 });
    expect(second.deduped).toBe(true);
    expect(deliver).toHaveBeenCalledTimes(2);
  });
  it("target mati semua tidak mengonsumsi slot dedupe", async () => {
    const deliver = vi.fn(async () => ({ ok: true, status: 200 }));
    const deduper = createAlertDeduper(60_000);
    const off = await dispatchAlerts(EVENT, [{ type: "generic", url: "https://example.com/h", enabled: false }],
      { enabled: true, deliver, deduper, now: 1000 });
    expect(off.reason).toBe("no-target");
    const on = await dispatchAlerts(EVENT, [{ type: "generic", url: "https://example.com/h" }],
      { enabled: true, deliver, deduper, now: 2000 });
    expect(on.sent).toBe(1);
  });
});

describe("scanner", () => {
  it("deteksi kunci kedaluwarsa, lonjakan error, update", () => {
    const now = Date.parse("2026-12-02T00:00:00Z");
    const findings = scanAlertConditions({
      now,
      keys: [
        { id: "k1", name: "lama", isActive: true, expiresAt: "2026-12-01T00:00:00Z" },
        { id: "k2", name: "baru", isActive: true, expiresAt: "2027-01-01T00:00:00Z" },
        { id: "k3", name: "tanpa-exp", isActive: true },
      ],
      errorRates: [
        { provider: "openai", errors: 25, total: 100, hour: "2026-12-02 00" },
        { provider: "gemini", errors: 3, total: 100 },
      ],
      update: { hasUpdate: true, latestVersion: "9.9.9" },
    });
    expect(findings.map((f) => f.type)).toEqual(["key.expired", "request.failed", "update.available"]);
  });
  it("runAlertScan flag mati = tidak scan", async () => {
    const res = await runAlertScan({ enabled: false, loadSnapshot: async () => ({}) });
    expect(res.scanned).toBe(false);
  });
});
