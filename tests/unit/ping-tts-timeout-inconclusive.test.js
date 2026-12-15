// Gemini test-all read "0 of 63 working" while the provider was alive:
// 1) TTS models were probed via chat completions (always 400),
// 2) a probe timeout threw instead of returning a verdict,
// 3) inconclusive (busy/timeout) results were tallied as failures.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/localDb", () => ({ getApiKeys: vi.fn(async () => [{ key: "test-key", isActive: true }]) }));
vi.mock("@/shared/constants/config", () => ({ UPDATER_CONFIG: { appPort: 20127 } }));
vi.mock("@/shared/utils/machineId", () => ({ getConsistentMachineId: vi.fn(async () => "cli-token") }));

const { pingModelByKind } = await import("../../src/app/api/models/test/ping.js");
const { testAllSummary } = await import("@/shared/utils/testAllSummary");

describe("pingModelByKind tts + timeout", () => {
  let fetchMock;
  beforeEach(() => { fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("probes a tts model on /audio/speech, not chat completions", async () => {
    fetchMock.mockResolvedValue({
      ok: true, status: 200,
      headers: { get: () => "audio/mpeg" },
      arrayBuffer: async () => new ArrayBuffer(128),
      text: async () => "",
    });
    const result = await pingModelByKind("gemini/gemini-3.1-flash-tts-preview", "tts", "http://127.0.0.1:20127");
    expect(result.ok).toBe(true);
    expect(fetchMock.mock.calls[0][0]).toContain("/api/v1/audio/speech");
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).input).toBe("hi");
  });

  it("infers tts kind from model metadata when caller omits kind", async () => {
    fetchMock.mockResolvedValue({
      ok: true, status: 200,
      headers: { get: () => "audio/mpeg" },
      arrayBuffer: async () => new ArrayBuffer(64),
      text: async () => "",
    });
    const result = await pingModelByKind("gemini/gemini-2.5-flash-preview-tts", "llm", "http://127.0.0.1:20127");
    expect(result.ok).toBe(true);
    expect(fetchMock.mock.calls[0][0]).toContain("/api/v1/audio/speech");
  });

  it("timeout returns inconclusive instead of throwing", async () => {
    const err = new Error("The operation was aborted due to timeout");
    err.name = "TimeoutError";
    fetchMock.mockRejectedValue(err);
    const result = await pingModelByKind("gemini/gemini-3.8-flash", "llm", "http://127.0.0.1:20127");
    expect(result.ok).toBeNull();
    expect(result.inconclusive).toBe(true);
    expect(result.reason).toBe("timeout");
  });

  it("429 stays inconclusive busy, not failure", async () => {
    fetchMock.mockResolvedValue({
      ok: false, status: 429,
      text: async () => JSON.stringify({ error: { message: "rate limit exceeded" } }),
    });
    const result = await pingModelByKind("gemini/gemini-3.5-flash-lite", "llm", "http://127.0.0.1:20127");
    expect(result.ok).toBeNull();
    expect(result.inconclusive).toBe(true);
  });
});

describe("testAllSummary inconclusive bucket", () => {
  it("does not read all-inconclusive as total failure", () => {
    const s = testAllSummary({ succeeded: 2, failed: 1, inconclusive: 60, total: 63 });
    expect(s.kind).toBe("warning");
    expect(s.message).toContain("60 belum dapat dinilai");
    expect(s.partial).toBe(false);
  });
  it("all inconclusive is warning, not error", () => {
    const s = testAllSummary({ succeeded: 0, failed: 0, inconclusive: 5, total: 5 });
    expect(s.kind).toBe("warning");
  });
});
