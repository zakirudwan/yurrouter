// Diagnostik target combo yang dilewati sebelum dispatch — adaptasi
// OmniRoute #10681/#12659/#14068/#22694 (decisionTrace + sanitized diagnostics).
import { beforeEach, describe, expect, it } from "vitest";

import {
  COMBO_SKIP_REASONS,
  isComboSkipReason,
  createComboInvocationId,
  startComboTrace,
  recordComboDecision,
  recordSkippedTargets,
  finishComboTrace,
  finalizeComboTrace,
  getComboTrace,
  deleteComboTrace,
  summarizeSkippedTargets,
  resetComboTraceStore,
} from "../../open-sse/services/comboDecisionTrace.js";
import {
  sanitizeComboDiagnostics,
  errorResponseWithComboDiagnostics,
  attachComboDiagnostics,
} from "../../open-sse/utils/error.js";
import { handleComboChat } from "../../open-sse/services/combo.js";

const silentLog = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };

function failure(status, message = "upstream failed") {
  return new Response(JSON.stringify({ error: { message } }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  resetComboTraceStore();
});

describe("comboSkipReasons", () => {
  it("memuat alasan OmniRoute yang dirujuk dan alasan khas YurRouter", () => {
    for (const reason of [
      "persisted_cooldown",
      "circuit_open",
      "availability",
      "model_not_in_catalog",
      "key_rule",
      "masking_quarantine",
    ]) {
      expect(COMBO_SKIP_REASONS).toContain(reason);
      expect(isComboSkipReason(reason)).toBe(true);
    }
    expect(isComboSkipReason("bukan-alasan")).toBe(false);
    expect(isComboSkipReason(null)).toBe(false);
  });
});

describe("comboDecisionTrace", () => {
  it("mengelompokkan skipped_before_dispatch per alasan", () => {
    const id = createComboInvocationId();
    startComboTrace(id, { strategy: "fallback", comboName: "my-combo" });
    recordComboDecision(id, { step: "s1", target: "zai/glm-5.3", decision: "skipped_before_dispatch", reason: "persisted_cooldown" });
    recordComboDecision(id, { step: "s2", target: "openai/gpt-x", decision: "skipped_before_dispatch", reason: "persisted_cooldown" });
    recordComboDecision(id, { step: "s3", target: "anthropic/claude-y", decision: "skipped_before_dispatch", reason: "circuit_open" });

    const groups = summarizeSkippedTargets(getComboTrace(id));
    expect(groups).toEqual([
      { reason: "persisted_cooldown", targets: ["zai/glm-5.3", "openai/gpt-x"] },
      { reason: "circuit_open", targets: ["anthropic/claude-y"] },
    ]);
  });

  it("mengabaikan dispatched dan not_reached, serta trace null/tidak ada", () => {
    const id = createComboInvocationId();
    startComboTrace(id, { strategy: "fallback", comboName: "my-combo" });
    recordComboDecision(id, { step: "s1", target: "zai/glm-5.3", decision: "dispatched" });
    recordComboDecision(id, { step: "s2", target: "openai/gpt-x", decision: "not_reached" });
    expect(summarizeSkippedTargets(getComboTrace(id))).toEqual([]);
    expect(summarizeSkippedTargets(null)).toEqual([]);
    expect(summarizeSkippedTargets(getComboTrace("tidak-ada"))).toEqual([]);
  });

  it("alasan di luar allowlist dibuang tanpa melempar", () => {
    const id = createComboInvocationId();
    startComboTrace(id, { strategy: "fallback", comboName: "my-combo" });
    expect(() => recordComboDecision(id, {
      step: "s1",
      target: "p/m",
      decision: "skipped_before_dispatch",
      reason: "raw stack at /secret/path.js:1:2 token=sk-rahasia",
    })).not.toThrow();
    const trace = getComboTrace(id);
    expect(trace.decisions).toHaveLength(1);
    expect(trace.decisions[0].reason).toBeUndefined();
    expect(JSON.stringify(trace)).not.toContain("sk-rahasia");
    expect(JSON.stringify(trace)).not.toContain("/secret/path.js");
    expect(summarizeSkippedTargets(trace)).toEqual([]);
  });

  it("recordSkippedTargets mencatat tiap target sebagai skipped_before_dispatch", () => {
    const id = createComboInvocationId();
    startComboTrace(id, { strategy: "fallback", comboName: "my-combo" });
    recordSkippedTargets(id, "availability", ["gemini/healthy-1", "gemini/healthy-2"]);
    expect(summarizeSkippedTargets(getComboTrace(id))).toEqual([
      { reason: "availability", targets: ["gemini/healthy-1", "gemini/healthy-2"] },
    ]);
  });

  it("mencatat terminal dan menandai target tak terjangkau sebagai not_reached", () => {
    const id = createComboInvocationId();
    startComboTrace(id, { strategy: "fallback", comboName: "my-combo" });
    recordComboDecision(id, { step: "dispatch:a", target: "a/x", decision: "dispatched" });
    finishComboTrace(id, { status: 503, errorClass: "all_failed" });
    const trace = finalizeComboTrace(id, [{ step: "dispatch:b", target: "b/y" }]);
    expect(trace.terminal).toEqual({ status: 503, errorClass: "all_failed" });
    expect(trace.decisions.find((d) => d.step === "dispatch:b").decision).toBe("not_reached");
  });

  it("deleteComboTrace menghapus jejak dan aman untuk id null/tidak ada", () => {
    const id = createComboInvocationId();
    startComboTrace(id, { strategy: "fallback", comboName: "my-combo" });
    expect(getComboTrace(id)).not.toBeNull();
    deleteComboTrace(id);
    expect(getComboTrace(id)).toBeNull();
    expect(() => deleteComboTrace(null)).not.toThrow();
    expect(() => deleteComboTrace("tidak-ada")).not.toThrow();
  });
});

describe("sanitizeComboDiagnostics + errorResponseWithComboDiagnostics", () => {
  it("hanya membawa reason allowlisted, menjepit array, dan menyertakan skippedTargets", async () => {
    const res = errorResponseWithComboDiagnostics(
      503,
      "Service temporarily unavailable: all targets were skipped by pre-dispatch filters",
      {
        comboName: "my-combo",
        strategy: "fallback",
        poolSize: 3,
        attempted: 0,
        attemptOrder: [{ target: "p/a", status: 503 }],
        terminalReason: "all_targets_skipped",
        skippedTargets: [
          { reason: "persisted_cooldown", targets: ["zai/glm-5.3", "openai/gpt-x"] },
          { reason: "token=sk-secret123", targets: ["provider/bocor"] },
        ],
      },
    );
    expect(res.status).toBe(503);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    const body = await res.json();
    expect(body.diagnostics.skippedTargets).toEqual([
      { reason: "persisted_cooldown", targets: ["zai/glm-5.3", "openai/gpt-x"] },
    ]);
    expect(body.diagnostics.terminalReason).toBe("all_targets_skipped");
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain("sk-secret123");
    expect(serialized).not.toMatch(/\bat\s+\/[\w./-]+:\d+:\d+/);
  });

  it("sanitizeComboDiagnostics membuang grup tanpa reason allowlist / target kosong", () => {
    const safe = sanitizeComboDiagnostics({
      skippedTargets: [
        { reason: "availability", targets: ["a/b"] },
        { reason: "availability", targets: [] },
        { reason: "bukan-alasan", targets: ["c/d"] },
      ],
    });
    expect(safe.skippedTargets).toEqual([{ reason: "availability", targets: ["a/b"] }]);
  });

  it("attachComboDiagnostics menempel ke error JSON tanpa mengubah status/header, tidak menyentuh 2xx", async () => {
    const upstream = new Response(JSON.stringify({ error: { message: "Request validation failed" } }), {
      status: 400,
      headers: { "Content-Type": "application/json", "X-Keep": "ya" },
    });
    const attached = await attachComboDiagnostics(upstream, {
      comboName: "c", strategy: "fallback", poolSize: 2, attempted: 1,
      attemptOrder: [{ target: "p/a", status: 400 }], terminalReason: "request_scoped",
      skippedTargets: [{ reason: "availability", targets: ["p/b"] }],
    });
    expect(attached.status).toBe(400);
    expect(attached.headers.get("x-keep")).toBe("ya");
    const body = await attached.json();
    expect(body.error.message).toBe("Request validation failed");
    expect(body.diagnostics.skippedTargets).toEqual([{ reason: "availability", targets: ["p/b"] }]);

    const ok = new Response(JSON.stringify({ choices: [] }), {
      status: 200, headers: { "Content-Type": "application/json" },
    });
    const untouched = await attachComboDiagnostics(ok, { terminalReason: "all_failed" });
    expect(await untouched.json()).toEqual({ choices: [] });
  });
});

describe("handleComboChat dengan comboTraceId", () => {
  it("diagnostik menyebut target yang dilewati sebelum dispatch walau terminal bukan all_targets_skipped", async () => {
    const id = createComboInvocationId();
    startComboTrace(id, { strategy: "fallback", comboName: "combo-test" });
    recordSkippedTargets(id, "availability", ["gemini/healthy-1", "gemini/healthy-2"]);
    const calls = [];
    const res = await handleComboChat({
      body: { messages: [{ role: "user", content: "hi" }] },
      models: ["openai/muse-400", "claude/b1"],
      comboStrategy: "fallback",
      comboName: "combo-test",
      comboTraceId: id,
      log: silentLog,
      handleSingleModel: async (_body, modelStr) => {
        calls.push(modelStr);
        if (modelStr === "openai/muse-400") {
          return failure(400, "This model does not accept the reasoning field");
        }
        return failure(503, "provider overloaded");
      },
    });
    expect(calls).toEqual(["openai/muse-400", "claude/b1"]);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.message).toBe("This model does not accept the reasoning field");
    expect(body.diagnostics.terminalReason).toBe("request_scoped");
    expect(body.diagnostics.attempted).toBe(2);
    expect(body.diagnostics.attemptOrder).toEqual([
      { target: "openai/muse-400", status: 400 },
      { target: "claude/b1", status: 503 },
    ]);
    expect(body.diagnostics.skippedTargets).toEqual([
      { reason: "availability", targets: ["gemini/healthy-1", "gemini/healthy-2"] },
    ]);
  });

  it("semua target dispatched gagal: body diagnostik bersih + tanpa bocor rahasia upstream", async () => {
    const id = createComboInvocationId();
    startComboTrace(id, { strategy: "fallback", comboName: "combo-test" });
    recordSkippedTargets(id, "key_rule", ["provider-d/model-d"]);
    const res = await handleComboChat({
      body: { messages: [{ role: "user", content: "hi" }] },
      models: ["provider-a/model-a", "provider-c/model-c"],
      comboStrategy: "fallback",
      comboName: "combo-test",
      comboTraceId: id,
      log: silentLog,
      handleSingleModel: async (_body, modelStr) => (
        failure(503, `provider down for ${modelStr} Bearer sk-rahasia123 account 0217fa47`)
      ),
    });
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.error.message).not.toContain("sk-rahasia123");
    expect(body.diagnostics).toEqual({
      comboName: "combo-test",
      strategy: "fallback",
      poolSize: 2,
      attempted: 2,
      attemptOrder: [
        { target: "provider-a/model-a", status: 503 },
        { target: "provider-c/model-c", status: 503 },
      ],
      terminalReason: "all_failed",
      skippedTargets: [{ reason: "key_rule", targets: ["provider-d/model-d"] }],
    });
    // Diagnostik hanya metadata routing: tidak pernah membawa pesan error upstream
    // mentah, id akun, atau token.
    const diagnosticsJson = JSON.stringify(body.diagnostics);
    expect(body.error.message).not.toContain("sk-rahasia123");
    expect(diagnosticsJson).not.toContain("sk-rahasia123");
    expect(diagnosticsJson).not.toContain("0217fa47");
  });

  it("comboDiagnostics: true tanpa trace (tanpa target skip) tetap membawa diagnostics terminal", async () => {
    const res = await handleComboChat({
      body: { messages: [{ role: "user", content: "hi" }] },
      models: ["provider-a/model-a", "provider-c/model-c"],
      comboStrategy: "fallback",
      comboName: "combo-plain",
      comboDiagnostics: true,
      log: silentLog,
      handleSingleModel: async (_body, modelStr) => (
        modelStr === "provider-a/model-a" ? failure(400, "bad request") : failure(503, "down")
      ),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.message).toBe("bad request");
    expect(body.diagnostics).toEqual({
      comboName: "combo-plain",
      strategy: "fallback",
      poolSize: 2,
      attempted: 2,
      attemptOrder: [
        { target: "provider-a/model-a", status: 400 },
        { target: "provider-c/model-c", status: 503 },
      ],
      terminalReason: "request_scoped",
    });
  });

  it("tanpa comboTraceId: respons error tetap seperti semula (tanpa field diagnostics)", async () => {
    const res = await handleComboChat({
      body: { messages: [{ role: "user", content: "hi" }] },
      models: ["provider-a/model-a"],
      comboStrategy: "fallback",
      comboName: "combo-test",
      log: silentLog,
      handleSingleModel: async () => failure(503, "provider down"),
    });
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.diagnostics).toBeUndefined();
    expect(body.error.message).toBe("provider down");
  });
});
