// YurShield Batch 3 — minimisasi konteks (opt-in, default off) + budget trust.
import { describe, it, expect, beforeEach } from "vitest";
import {
  YURSHIELD_MINIMIZE_TRIM_HEAD_CHARS,
  YURSHIELD_MINIMIZE_TRIM_TAIL_CHARS,
  YURSHIELD_MINIMIZE_TRIM_MARKER,
  YURSHIELD_CONTEXT_BUDGET_MARKER,
  resolveYurShieldContextBudget,
  applyYurShieldContextBudget,
} from "../../src/lib/yur/yurshield/minimize.js";
import {
  YURSHIELD_CONTEXT_BUDGET_DEFAULTS,
} from "../../src/lib/yur/yurshield/settings.js";
import {
  createYurShieldChatSession,
  evaluateYurShieldAttempt,
} from "../../src/lib/yur/yurshield/integration.js";
import {
  clearYurShieldAuditForTest,
} from "../../src/lib/yur/yurshield/audit.js";

const NONCE = "11223344556677889900aabbccddeeff";
const NOW = 1_700_000_000_000;

function conversation(toolText) {
  return {
    model: "gpt-4o",
    messages: [
      { role: "system", content: "Sistem tetap." },
      { role: "user", content: "Pertanyaan lama" },
      { role: "assistant", content: "Jawaban lama" },
      { role: "tool", tool_call_id: "t1", content: toolText },
      { role: "user", content: "Pertanyaan terakhir" },
    ],
  };
}

beforeEach(() => {
  clearYurShieldAuditForTest();
});

describe("resolveYurShieldContextBudget", () => {
  it("default: trusted 0, unknown 24000, bansos 8000", () => {
    expect(YURSHIELD_CONTEXT_BUDGET_DEFAULTS).toEqual({
      trusted: 0,
      unknown: 24000,
      bansos: 8000,
    });
    expect(resolveYurShieldContextBudget({}, "trusted")).toBe(0);
    expect(resolveYurShieldContextBudget({}, "unknown")).toBe(24000);
    expect(resolveYurShieldContextBudget({}, "bansos")).toBe(8000);
  });

  it("override settings per trust + clamp 0..1.000.000", () => {
    const settings = {
      yurshieldContextBudget: { trusted: 100, unknown: 5000, bansos: 2_000_000 },
    };
    expect(resolveYurShieldContextBudget(settings, "trusted")).toBe(100);
    expect(resolveYurShieldContextBudget(settings, "unknown")).toBe(5000);
    expect(resolveYurShieldContextBudget(settings, "bansos")).toBe(1_000_000);
    expect(resolveYurShieldContextBudget(settings, "lain")).toBe(5000);
  });
});

describe("applyYurShieldContextBudget", () => {
  it("default mode off: body identik, changed false, tidak ada pemotongan", () => {
    const body = conversation("x".repeat(50000));
    const res = applyYurShieldContextBudget(body, { settings: {}, trustLevel: "unknown" });
    expect(res.mode).toBe("off");
    expect(res.body).toBe(body);
    expect(res.changed).toBe(false);
    expect(res.trimmedChars).toBe(0);
    expect(res.droppedMessages).toBe(0);
  });

  it("mode tidak dikenal jatuh ke off", () => {
    const body = conversation("x".repeat(50000));
    const res = applyYurShieldContextBudget(body, {
      settings: { yurshieldMinimizeContext: "hapus-semua" },
      trustLevel: "unknown",
    });
    expect(res.mode).toBe("off");
    expect(res.body).toBe(body);
  });

  it("trim-tools: hanya pesan tool yang dipotong, system/developer & user utuh, input tidak dimutasi", () => {
    const body = conversation("y".repeat(30000));
    const snapshot = JSON.stringify(body);
    const res = applyYurShieldContextBudget(body, {
      settings: {
        yurshieldMinimizeContext: "trim-tools",
        yurshieldContextBudget: { unknown: 2000 },
      },
      trustLevel: "unknown",
    });
    expect(res.mode).toBe("trim-tools");
    expect(res.changed).toBe(true);
    expect(res.trimmedChars).toBeGreaterThan(0);
    expect(JSON.stringify(body)).toBe(snapshot);
    expect(res.body).not.toBe(body);
    expect(res.body.messages[0].content).toBe("Sistem tetap.");
    expect(res.body.messages[1].content).toBe("Pertanyaan lama");
    expect(res.body.messages[4].content).toBe("Pertanyaan terakhir");
    const toolContent = res.body.messages[3].content;
    expect(toolContent.length).toBeLessThan(30000);
    expect(toolContent).toContain(YURSHIELD_CONTEXT_BUDGET_MARKER);
  });

  it("trim-tools: tidak memotong bila total sudah di bawah budget", () => {
    const body = conversation("pendek");
    const res = applyYurShieldContextBudget(body, {
      settings: {
        yurshieldMinimizeContext: "trim-tools",
        yurshieldContextBudget: { unknown: 24000 },
      },
      trustLevel: "unknown",
    });
    expect(res.changed).toBe(false);
    expect(res.body).toBe(body);
  });

  it("trim-tools: budget 0 (default trusted) = tanpa batas, tidak memotong", () => {
    const body = conversation("z".repeat(100000));
    const res = applyYurShieldContextBudget(body, {
      settings: { yurshieldMinimizeContext: "trim-tools" },
      trustLevel: "trusted",
    });
    expect(res.changed).toBe(false);
    expect(res.body).toBe(body);
  });

  it("trim-tools: menangani content tool berupa array text part dan tool_result", () => {
    const body = {
      messages: [
        { role: "system", content: "Sistem tetap." },
        {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "t1", content: "a".repeat(30000) }],
        },
        { role: "user", content: "Terakhir" },
      ],
    };
    const res = applyYurShieldContextBudget(body, {
      settings: {
        yurshieldMinimizeContext: "trim-tools",
        yurshieldContextBudget: { unknown: 2000 },
      },
      trustLevel: "unknown",
    });
    expect(res.changed).toBe(true);
    expect(res.body.messages[1].content[0].content).toContain(YURSHIELD_CONTEXT_BUDGET_MARKER);
    expect(res.body.messages[0].content).toBe("Sistem tetap.");
    expect(res.body.messages[2].content).toBe("Terakhir");
  });

  it("last-user-turn: menyimpan system/developer + user terakhir dan sesudahnya", () => {
    const valid = {
      messages: [
        { role: "system", content: "Sistem 1" },
        { role: "user", content: "Lama" },
        { role: "assistant", content: "Balasan lama" },
        { role: "developer", content: "Developer" },
        { role: "user", content: "Terakhir" },
        { role: "assistant", content: "Tool call" },
      ],
    };
    const snapshot = JSON.stringify(valid);
    const res = applyYurShieldContextBudget(valid, {
      settings: { yurshieldMinimizeContext: "last-user-turn" },
      trustLevel: "unknown",
    });
    expect(res.mode).toBe("last-user-turn");
    expect(res.changed).toBe(true);
    expect(res.droppedMessages).toBe(2);
    expect(JSON.stringify(valid)).toBe(snapshot);
    expect(res.body.messages.map((m) => m.content)).toEqual([
      "Sistem 1",
      "Developer",
      "Terakhir",
      "Tool call",
    ]);
  });

  it("last-user-turn tanpa pesan user: hanya system/developer tersisa", () => {
    const body = {
      messages: [
        { role: "system", content: "Sistem" },
        { role: "assistant", content: "A" },
      ],
    };
    const res = applyYurShieldContextBudget(body, {
      settings: { yurshieldMinimizeContext: "last-user-turn" },
      trustLevel: "unknown",
    });
    expect(res.body.messages).toEqual([{ role: "system", content: "Sistem" }]);
    expect(res.droppedMessages).toBe(1);
  });

  it("mode last-user-turn pada body non-messages = no-op", () => {
    const body = { input: "halo" };
    const res = applyYurShieldContextBudget(body, {
      settings: { yurshieldMinimizeContext: "last-user-turn" },
      trustLevel: "unknown",
    });
    expect(res.changed).toBe(false);
    expect(res.body).toBe(body);
  });

  it("konstanta trim: head 2000, tail 500", () => {
    expect(YURSHIELD_MINIMIZE_TRIM_HEAD_CHARS).toBe(2000);
    expect(YURSHIELD_MINIMIZE_TRIM_TAIL_CHARS).toBe(500);
    expect(YURSHIELD_MINIMIZE_TRIM_MARKER).toContain("YurShield context budget");
  });
});

describe("integrasi minimisasi di sesi chat", () => {
  it("settings yurshShieldMinimizeContext trim-tools dipakai per trust aktual dan tercatat di audit", () => {
    const body = conversation("q".repeat(30000));
    const session = createYurShieldChatSession({
      body,
      settings: {
        yurshieldEnabled: true,
        yurshieldMinimizeContext: "trim-tools",
        yurshieldContextBudget: { unknown: 2000 },
      },
      nonce: NONCE,
      now: NOW,
      persistAudit: false,
    });
    const attempt = evaluateYurShieldAttempt(session, {
      providerId: "openai",
      model: "openai/gpt-4o",
      credentials: { apiKey: "sk-test-123", id: "conn-1" },
    });
    expect(attempt.minimization).toBe("trim-tools");
    expect(attempt.body.messages[3].content.length).toBeLessThan(30000);
    expect(attempt.body.messages[0].content).toBe("Sistem tetap.");
    expect(attempt.attempt.minimized).toBe(true);
    expect(attempt.pendingAudit).toMatchObject({ minimization: "trim-tools" });
    // Body asli tetap utuh.
    expect(body.messages[3].content.length).toBe(30000);
  });

  it("trusted memakai budget 0 sehingga minimisasi tidak memotong", () => {
    const body = conversation("q".repeat(30000));
    const session = createYurShieldChatSession({
      body,
      settings: {
        yurshieldEnabled: true,
        yurshieldMinimizeContext: "trim-tools",
      },
      nonce: NONCE,
      now: NOW,
      persistAudit: false,
    });
    const attempt = evaluateYurShieldAttempt(session, {
      providerId: "ollama-local",
      model: "ollama-local/llama3",
      credentials: { id: "conn-local" },
    });
    expect(attempt.trust.level).toBe("trusted");
    expect(attempt.minimization).toBe("trim-tools");
    expect(attempt.attempt.minimized).toBe(false);
    expect(attempt.body.messages[3].content.length).toBe(30000);
    expect(attempt.pendingAudit).toMatchObject({
      minimization: "trim-tools",
      trust: "trusted",
    });
  });

  it("bansos memakai budget 8000 default, lebih ketat dari unknown 24000", () => {
    const body = conversation("b".repeat(12000));
    const make = (settings) => {
      const s = createYurShieldChatSession({
        body: JSON.parse(JSON.stringify(body)),
        settings: {
          yurshieldEnabled: true,
          yurshieldMinimizeContext: "trim-tools",
          ...settings,
        },
        nonce: NONCE,
        now: NOW,
        persistAudit: false,
      });
      return evaluateYurShieldAttempt(s, {
        providerId: "openai",
        model: "openai/gpt-4o",
        credentials: { apiKey: "sk-test-123", id: "conn-1" },
      });
    };
    const unknown = make({ yurshieldProviderTrust: {} });
    const bansos = make({ yurshieldProviderTrust: { openai: "bansos" } });
    expect(unknown.trust.level).toBe("unknown");
    expect(bansos.trust.level).toBe("bansos");
    // 12rb char + overhead < 24000 → unknown tidak memotong.
    expect(unknown.attempt.minimized).toBe(false);
    // > 8000 → bansos memotong.
    expect(bansos.attempt.minimized).toBe(true);
    expect(bansos.body.messages[3].content.length).toBeLessThan(12000);
  });
});
