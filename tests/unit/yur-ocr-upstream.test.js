import { describe, it, expect, vi } from "vitest";
vi.mock("@/lib/localDb", () => ({ getApiKeys: async () => [] }));
import fs from "fs";
import os from "os";
import path from "path";
import { parseDataUrl, assertSameOrigin, buildOcrForm, parseOcrPages, runOcr } from "../../open-sse/handlers/ocrCore.js";
import { classifyBusyVerdict } from "../../src/app/api/models/test/ping.js";
import { verifyCloudflaredAsset, CLOUDFLARED_SHA256 } from "../../src/lib/tunnel/cloudflare/cloudflared.js";

const pdfDataUrl = "data:application/pdf;base64," + Buffer.from("%PDF-fake").toString("base64");

describe("OCR core (OmniRoute selektif)", () => {
  it("parseDataUrl valid + mime ditolak", () => {
    expect(parseDataUrl(pdfDataUrl).ext).toBe("pdf");
    expect(() => parseDataUrl("data:text/html;base64,PGI+")).toThrow(/mime/);
  });
  it("poll same-origin wajib", () => {
    expect(assertSameOrigin("https://www.datalab.to/check/1", "https://www.datalab.to/api/v1/convert")).toContain("datalab.to");
    expect(() => assertSameOrigin("https://evil.example/check", "https://www.datalab.to/api")).toThrow(/same-origin/);
  });
  it("form ocr-space URL + llamaparse file", () => {
    expect(buildOcrForm("ocr-space", "2", { url: "https://x/y.pdf" }).get("url")).toBe("https://x/y.pdf");
    const f = buildOcrForm("llamaparse", "fast", parseDataUrl(pdfDataUrl));
    expect(JSON.parse(f.get("configuration")).tier).toBe("fast");
  });
  it("parse pages ocr-space", () => {
    expect(parseOcrPages("ocr-space", { ParsedResults: [{ ParsedText: "halo" }] }))
      .toEqual([{ index: 0, markdown: "halo" }]);
  });
  it("runOcr async polling datalab same-origin", async () => {
    let n = 0;
    const fetchImpl = async (url) => {
      n++;
      if (n === 1) return { ok: true, status: 200, headers: { get: () => null },
        text: async () => JSON.stringify({ status: "processing", request_check_url: "https://www.datalab.to/api/v1/convert/check/1" }) };
      expect(url).toContain("datalab.to");
      return { ok: true, status: 200, headers: { get: () => null },
        text: async () => JSON.stringify({ status: "complete", markdown: "# Hasil" }) };
    };
    const r = await runOcr({ providerId: "datalab",
      cfg: { baseUrl: "https://www.datalab.to/api/v1/convert", authHeader: "x-api-key", documentInputs: ["data"] },
      model: "balanced", apiKey: "k", document: { document_url: pdfDataUrl }, fetchImpl, pollIntervalMs: 1 });
    expect(r.pages[0].markdown).toBe("# Hasil");
  });
  it("URL ditolak untuk provider data-only", async () => {
    await expect(runOcr({ providerId: "llamaparse",
      cfg: { baseUrl: "https://api.cloud.llamaindex.ai/api/v2/parse/upload", authHeader: "bearer", documentInputs: ["data"] },
      model: "fast", apiKey: "k", document: { document_url: "https://x/y.pdf" },
      fetchImpl: async () => { throw new Error("must not fetch"); } })).rejects.toThrow(/data-URL/);
  });
});

describe("#266 busy verdict", () => {
  it("429 inconclusive, 503 generik tetap error, 503 breaker inconclusive", () => {
    expect(classifyBusyVerdict({ ok: false, status: 429, error: "rate" }).inconclusive).toBe(true);
    expect(classifyBusyVerdict({ ok: false, status: 503, error: "upstream down" }).ok).toBe(false);
    expect(classifyBusyVerdict({ ok: false, status: 503, error: "breakerBlocked" }).ok).toBeNull();
    expect(classifyBusyVerdict({ ok: true, status: 200 }).ok).toBe(true);
  });
});

describe("#263 cloudflared pin", () => {
  it("aset tak dikenal ditolak, hash salah ditolak", () => {
    const tmp = path.join(os.tmpdir(), "cf-test-bin");
    fs.writeFileSync(tmp, "fake");
    expect(() => verifyCloudflaredAsset("cloudflared-linux-riscv", tmp)).toThrow(/Unknown/);
    expect(() => verifyCloudflaredAsset("cloudflared-linux-amd64", tmp)).toThrow(/mismatch/);
    expect(Object.keys(CLOUDFLARED_SHA256)).toHaveLength(6);
    fs.unlinkSync(tmp);
  });
});
