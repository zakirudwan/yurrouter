// Fase D (item 37) — unit test export log: escaping CSV, filter diteruskan
// (via parseExportParams), redaksi dipertahankan, batas baris ditegakkan.
import { describe, it, expect } from "vitest";
import {
  LOG_EXPORT_MAX_ROWS,
  REDACTED_PAYLOAD_KEYS,
  csvEscape,
  toCsvLine,
  redactRequestDetail,
  exportRowToValues,
  exportRowToObject,
  parseExportParams,
  exportFilename,
  LOG_EXPORT_COLUMNS,
} from "../../src/lib/yur/logExport.js";

describe("csvEscape", () => {
  it("membiarkan field polos apa adanya", () => {
    expect(csvEscape("gemini-2.5-flash")).toBe("gemini-2.5-flash");
    expect(csvEscape(42)).toBe("42");
    expect(csvEscape(null)).toBe("");
    expect(csvEscape(undefined)).toBe("");
  });
  it("membungkus koma dalam kutip", () => {
    expect(csvEscape("a,b")).toBe('"a,b"');
  });
  it("menggandakan kutip di dalam field", () => {
    expect(csvEscape('dia bilang "halo"')).toBe('"dia bilang ""halo"""');
  });
  it("membungkus newline dan carriage return", () => {
    expect(csvEscape("baris1\nbaris2")).toBe('"baris1\nbaris2"');
    expect(csvEscape("a\rb")).toBe('"a\rb"');
  });
  it("toCsvLine menggabungkan + meng-escape tiap field", () => {
    expect(toCsvLine(["a", "b,c", 'd"e', "f\ng"])).toBe('a,"b,c","d""e","f\ng"');
  });
});

describe("redactRequestDetail", () => {
  it("meredaksi keempat kunci payload menjadi {redacted:true}", () => {
    const d = redactRequestDetail({
      id: "x", provider: "ag", model: "m",
      request: { messages: [{ role: "user", content: "RAHASIA" }] },
      providerRequest: { body: "RAHASIA" },
      providerResponse: { text: "RAHASIA" },
      response: { content: "RAHASIA" },
      tokens: { prompt_tokens: 5 },
    });
    for (const k of REDACTED_PAYLOAD_KEYS) {
      expect(d[k]).toEqual({ redacted: true });
    }
    expect(JSON.stringify(d)).not.toContain("RAHASIA");
    expect(d.tokens).toEqual({ prompt_tokens: 5 });
  });
  it("tidak mengubah detail tanpa payload", () => {
    expect(redactRequestDetail({ id: "x", status: "ok" })).toEqual({ id: "x", status: "ok" });
  });
  it("tidak memutasi objek asli", () => {
    const d = { request: { a: 1 } };
    redactRequestDetail(d);
    expect(d.request).toEqual({ a: 1 });
  });
});

describe("exportRowToValues / exportRowToObject", () => {
  it("usage: memakai apiKeyMasked, bukan API key mentah", () => {
    const row = {
      timestamp: "2026-12-02T00:00:00.000Z", provider: "ag", model: "m",
      connectionId: "c1", apiKeyMasked: "sk-****1234", endpoint: "/v1/chat",
      status: "ok", cost: 0.001, tokens: { prompt_tokens: 10, completion_tokens: 3 },
    };
    const values = exportRowToValues("usage", row);
    expect(values).toHaveLength(LOG_EXPORT_COLUMNS.usage.length);
    expect(values).toContain("sk-****1234");
    expect(JSON.stringify(values)).not.toContain("sk-live");
    expect(exportRowToObject("usage", row).promptTokens).toBe(10);
    expect(exportRowToObject("usage", row).completionTokens).toBe(3);
  });
  it("usage: token input/output alias dikenali", () => {
    const obj = exportRowToObject("usage", { tokens: { input_tokens: 7, output_tokens: 2 } });
    expect(obj.promptTokens).toBe(7);
    expect(obj.completionTokens).toBe(2);
  });
  it("routing: kolom JSON di-stringify, apiKeyHash ikut, bukan API key", () => {
    const row = {
      id: 1, createdAt: "2026-12-02T00:00:00.000Z", mode: "live", sessionId: "s",
      apiKeyHash: "abc123", promptChars: 50, score: 0.9, tier: "light",
      strategy: "ladder", chosenModel: "m1", actualModel: "m1", outcome: "ok",
      latencyMs: 120, costMicroUsd: 5, shadowDiffers: 0,
      reasons: ["murah"], steps: [], candidates: [], escalations: [], judge: null,
    };
    const obj = exportRowToObject("routing", row);
    expect(obj.apiKeyHash).toBe("abc123");
    expect(obj.reasons).toBe('["murah"]');
    expect(Object.keys(obj)).toEqual(LOG_EXPORT_COLUMNS.routing);
  });
  it("request-details: ekspor CSV/JSON TIDAK PERNAH berisi isi prompt/response", () => {
    const row = {
      id: "2026-12-02-abc-m", timestamp: "2026-12-02T00:00:00.000Z",
      provider: "ag", model: "m", connectionId: "c1", status: "ok",
      tokens: { prompt_tokens: 4, completion_tokens: 1 },
      latency: { totalMs: 100 },
      request: { messages: [{ content: "ISI PROMPT RAHASIA" }] },
      response: { content: "ISI JAWABAN RAHASIA" },
    };
    const csv = toCsvLine(exportRowToValues("request-details", row));
    expect(csv).toContain('"{""redacted"":true}"');
    expect(csv).not.toContain("RAHASIA");
    const obj = exportRowToObject("request-details", row);
    expect(obj.request).toBe('{"redacted":true}');
    expect(obj.response).toBe('{"redacted":true}');
    expect(obj.promptTokens).toBe(4);
  });
});

describe("parseExportParams", () => {
  const q = (s) => new URLSearchParams(s);
  it("default: source=usage, format=csv, limit=10000", () => {
    const p = parseExportParams(q(""));
    expect(p).toMatchObject({ source: "usage", format: "csv", limit: LOG_EXPORT_MAX_ROWS });
  });
  it("meneruskan filter ke reader yang benar", () => {
    const p = parseExportParams(q("source=routing&format=json&mode=shadow&startDate=2026-12-01&endDate=2026-12-02&provider=ag&model=m&connectionId=c1&status=ok&limit=100"));
    expect(p).toMatchObject({
      source: "routing", format: "json", limit: 100,
      filters: { mode: "shadow", startDate: "2026-12-01", endDate: "2026-12-02", provider: "ag", model: "m", connectionId: "c1", status: "ok" },
    });
  });
  it("menolak source/format tidak dikenal", () => {
    expect(parseExportParams(q("source=backup")).status).toBe(400);
    expect(parseExportParams(q("format=xml")).status).toBe(400);
  });
  it("menjepit limit ke maks 10.000 (batas ditegakkan, bukan error)", () => {
    expect(parseExportParams(q("limit=999999")).limit).toBe(LOG_EXPORT_MAX_ROWS);
    expect(parseExportParams(q("limit=50")).limit).toBe(50);
  });
  it("menolak limit bukan bilangan bulat >= 1 dan tanggal invalid", () => {
    expect(parseExportParams(q("limit=0")).status).toBe(400);
    expect(parseExportParams(q("limit=abc")).status).toBe(400);
    expect(parseExportParams(q("startDate=kemarin")).status).toBe(400);
  });
  it("exportFilename memakai pola yurrouter-logs-<source>-<tanggal>.<ext>", () => {
    expect(exportFilename("usage", "csv")).toMatch(/^yurrouter-logs-usage-\d{8}\.csv$/);
    expect(exportFilename("request-details", "json")).toMatch(/^yurrouter-logs-request-details-\d{8}\.json$/);
  });
});
