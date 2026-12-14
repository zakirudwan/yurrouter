import { describe, it, expect, beforeEach } from "vitest";

import { getRotatedModels, resetComboRotation } from "../../open-sse/services/combo.js";

describe("combo round-robin routing", () => {
  beforeEach(() => {
    resetComboRotation();
  });

  it("keeps existing one-request round-robin behavior by default", () => {
    const models = ["provider/model-a", "provider/model-b"];

    const firstChoices = Array.from({ length: 4 }, () => (
      getRotatedModels(models, "code-xhigh", "round-robin")[0]
    ));

    expect(firstChoices).toEqual([
      "provider/model-a",
      "provider/model-b",
      "provider/model-a",
      "provider/model-b",
    ]);
  });

  it("sticks to each combo model for the configured number of requests", () => {
    const models = ["provider/model-a", "provider/model-b"];

    const firstChoices = Array.from({ length: 6 }, () => (
      getRotatedModels(models, "code-xhigh", "round-robin", 2)[0]
    ));

    expect(firstChoices).toEqual([
      "provider/model-a",
      "provider/model-a",
      "provider/model-b",
      "provider/model-b",
      "provider/model-a",
      "provider/model-a",
    ]);
  });

  it("tracks sticky rotation independently per combo", () => {
    const models = ["provider/model-a", "provider/model-b"];

    expect(getRotatedModels(models, "code-high", "round-robin", 2)[0]).toBe("provider/model-a");
    expect(getRotatedModels(models, "code-xhigh", "round-robin", 2)[0]).toBe("provider/model-a");
    expect(getRotatedModels(models, "code-high", "round-robin", 2)[0]).toBe("provider/model-a");
    expect(getRotatedModels(models, "code-high", "round-robin", 2)[0]).toBe("provider/model-b");
    expect(getRotatedModels(models, "code-xhigh", "round-robin", 2)[0]).toBe("provider/model-a");
  });

  it("does not rotate fallback combos", () => {
    const models = ["provider/model-a", "provider/model-b"];

    expect(getRotatedModels(models, "code-xhigh", "fallback", 2)).toEqual(models);
    expect(getRotatedModels(models, "code-xhigh", "fallback", 2)).toEqual(models);
  });
});

describe("combo eligible-turn refund (#274 adaptasi)", () => {
  const log = { info() {}, warn() {}, error() {} };
  const ok = () => new Response(
    JSON.stringify({ choices: [{ message: { content: "hi" } }] }),
    { status: 200, headers: { "Content-Type": "application/json" } }
  );
  const fail = () => new Response(
    JSON.stringify({ error: { message: "upstream down" } }),
    { status: 503, headers: { "Content-Type": "application/json" } }
  );

  it("fallback menang: turn gagal tidak mengonsumsi jendela sticky", async () => {
    const { handleComboChat } = await import("../../open-sse/services/combo.js");
    const models = ["provider/model-a", "provider/model-b"];
    const args = {
      body: { messages: [{ role: "user", content: "x" }] },
      models, log, comboName: "eligible", comboStrategy: "round-robin",
      comboStickyLimit: 2, autoSwitch: false,
    };
    // A gagal, B melayani → hitungan sticky A dikembalikan.
    const res = await handleComboChat({
      ...args,
      handleSingleModel: async (_body, m) => (m.endsWith("model-a") ? fail() : ok()),
    });
    expect(res.status).toBe(200);
    // Seleksi berikutnya masih mulai dari A (belum terpakai 1 dari 2),
    // lalu A lagi, baru B — persis seperti turn gagal tidak pernah dihitung.
    expect(getRotatedModels(models, "eligible", "round-robin", 2)[0]).toBe("provider/model-a");
    expect(getRotatedModels(models, "eligible", "round-robin", 2)[0]).toBe("provider/model-a");
    expect(getRotatedModels(models, "eligible", "round-robin", 2)[0]).toBe("provider/model-b");
  });

  it("kandidat pertama sukses: hitungan sticky tetap terpakai", async () => {
    const { handleComboChat } = await import("../../open-sse/services/combo.js");
    const models = ["provider/model-a", "provider/model-b"];
    const res = await handleComboChat({
      body: { messages: [{ role: "user", content: "x" }] },
      models, log, comboName: "eligible-ok", comboStrategy: "round-robin",
      comboStickyLimit: 1, autoSwitch: false,
      handleSingleModel: async () => ok(),
    });
    expect(res.status).toBe(200);
    expect(getRotatedModels(models, "eligible-ok", "round-robin", 1)[0]).toBe("provider/model-b");
  });

  it("semua gagal: rotasi tidak maju", async () => {
    const { handleComboChat } = await import("../../open-sse/services/combo.js");
    const models = ["provider/model-a", "provider/model-b"];
    const res = await handleComboChat({
      body: { messages: [{ role: "user", content: "x" }] },
      models, log, comboName: "eligible-fail", comboStrategy: "round-robin",
      comboStickyLimit: 1, autoSwitch: false,
      handleSingleModel: async () => fail(),
    });
    expect(res.status).toBe(503);
    expect(getRotatedModels(models, "eligible-fail", "round-robin", 1)[0]).toBe("provider/model-a");
  });
});
