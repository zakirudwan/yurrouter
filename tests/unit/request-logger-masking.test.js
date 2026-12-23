// YurRouter keamanan log: requestLogger opt-in tidak boleh menulis
// header sensitif / secret di query URL dalam bentuk plaintext, dan
// sanitizeHeaders requestDetailsRepo juga menghapus pola sensitif.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  maskSensitiveHeaders,
  maskSensitiveUrl,
} from "../../open-sse/utils/requestLogger.js";
import { __test__ as requestDetails } from "../../src/lib/db/repos/requestDetailsRepo.js";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("maskSensitiveHeaders", () => {
  it("meredaksi header sensitif, membiarkan header aman", () => {
    const input = {
      Authorization: "Bearer sk-rahasia-123",
      "x-api-key": "sk-ant-456",
      Cookie: "auth_token=abc",
      "set-cookie": "session=xyz",
      "x-goog-api-key": "AIza-789",
      "proxy-authorization": "Basic dXNlcjpwYXNz",
      "x-auth-token": "tok",
      "x-webhook-secret": "s",
      "x-password": "p",
      "Content-Type": "application/json",
      Accept: "text/event-stream",
      "User-Agent": "YurRouter/1.13.6",
      "x-9r-via-proxy": "1",
    };
    const out = maskSensitiveHeaders(input);
    for (const key of [
      "Authorization", "x-api-key", "Cookie", "set-cookie", "x-goog-api-key",
      "proxy-authorization", "x-auth-token", "x-webhook-secret", "x-password",
    ]) {
      expect(out[key]).toBe("[REDACTED]");
    }
    expect(out["Content-Type"]).toBe("application/json");
    expect(out.Accept).toBe("text/event-stream");
    expect(out["User-Agent"]).toBe("YurRouter/1.13.6");
    expect(out["x-9r-via-proxy"]).toBe("1");
    // Input asli tidak dimutasi.
    expect(input.Authorization).toBe("Bearer sk-rahasia-123");
  });

  it("menangani null / non-objek", () => {
    expect(maskSensitiveHeaders(null)).toEqual({});
    expect(maskSensitiveHeaders(undefined)).toEqual({});
    expect(maskSensitiveHeaders("x")).toEqual({});
  });
});

describe("maskSensitiveUrl", () => {
  it("meredaksi secret di query string, parameter lain utuh", () => {
    expect(maskSensitiveUrl(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini:generateContent?key=AIza-123&alt=sse",
    )).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini:generateContent?key=[REDACTED]&alt=sse",
    );
    expect(maskSensitiveUrl(
      "https://example.test/v1?api_key=abc&api-key=def&access_token=ghi&signature=jkl&secret=mno&query=keep#frag",
    )).toBe(
      "https://example.test/v1?api_key=[REDACTED]&api-key=[REDACTED]&access_token=[REDACTED]&signature=[REDACTED]&secret=[REDACTED]&query=keep#frag",
    );
  });

  it("kunci ter-encode dan tanpa query tetap ditangani", () => {
    expect(maskSensitiveUrl("https://example.test/v1?x-api-key=abc&model=m")).toBe(
      "https://example.test/v1?x-api-key=[REDACTED]&model=m",
    );
    expect(maskSensitiveUrl("https://example.test/v1/chat")).toBe("https://example.test/v1/chat");
    expect(maskSensitiveUrl(null)).toBe(null);
    expect(maskSensitiveUrl("")).toBe("");
  });

  it("tidak salah meredaksi parameter yang hanya mengandung kata 'key' di tengah", () => {
    expect(maskSensitiveUrl("https://example.test/v1?monkey=1&keyword=2")).toBe(
      "https://example.test/v1?monkey=1&keyword=2",
    );
  });

  it("meredaksi userinfo URL dan secret di fragment", () => {
    expect(maskSensitiveUrl("https://user:pass@example.test/v1?x=1")).toBe(
      "https://[REDACTED]@example.test/v1?x=1",
    );
    expect(maskSensitiveUrl("https://example.test/v1#access_token=abc&section=2")).toBe(
      "https://example.test/v1#access_token=[REDACTED]&section=2",
    );
  });
});

describe("requestDetailsRepo.sanitizeHeaders diperluas", () => {
  it("menghapus pola sensitif tambahan", () => {
    const out = requestDetails.sanitizeHeaders({
      authorization: "Bearer x",
      "x-goog-api-key": "x",
      "set-cookie": "a=b",
      "proxy-authorization": "Basic x",
      "x-webhook-secret": "x",
      "x-password": "x",
      "x-credential": "x",
      "x-session-id": "x",
      "content-type": "application/json",
      "x-9r-real-ip": "127.0.0.1",
    });
    expect(out).toEqual({
      "content-type": "application/json",
      "x-9r-real-ip": "127.0.0.1",
    });
  });
});

describe("createRequestLogger menulis file log tanpa secret", () => {
  it("header dan URL ter-mask di log file", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "yur-logger-"));
    const prevCwd = process.cwd();
    process.chdir(tmp);
    try {
      vi.stubEnv("ENABLE_REQUEST_LOGS", "true");
      vi.resetModules();
      const { createRequestLogger } = await import("../../open-sse/utils/requestLogger.js");
      const logger = await createRequestLogger("openai", "openai", "m");
      logger.logClientRawRequest(
        "/v1/chat/completions?api_key=rahasia-client",
        { messages: [] },
        { Authorization: "Bearer rahasia-client-header", "Content-Type": "application/json" },
      );
      logger.logTargetRequest(
        "https://generativelanguage.googleapis.com/v1beta/models/m:generateContent?key=rahasia-target&alt=sse",
        { "x-goog-api-key": "rahasia-target-header", Accept: "text/event-stream" },
        { contents: [] },
      );
      logger.logProviderResponse(200, "OK", { "set-cookie": "session=rahasia-cookie", "content-type": "application/json" }, {});
      const session = logger.sessionPath;
      expect(session).toBeTruthy();
      const read = (f) => fs.readFileSync(path.join(session, f), "utf8");
      const client = read("1_req_client.json");
      expect(client).not.toContain("rahasia-client");
      expect(client).toContain("[REDACTED]");
      expect(client).toContain('"Content-Type": "application/json"');
      const target = read("4_req_target.json");
      expect(target).not.toContain("rahasia-target");
      expect(target).toContain("key=[REDACTED]&alt=sse");
      expect(target).toContain("text/event-stream");
      const provider = read("5_res_provider.json");
      expect(provider).not.toContain("rahasia-cookie");
      expect(provider).toContain("[REDACTED]");
      expect(provider).toContain("application/json");
    } finally {
      process.chdir(prevCwd);
      vi.resetModules();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
