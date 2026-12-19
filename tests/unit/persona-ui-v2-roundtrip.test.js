/**
 * UI v2 Persona Batch A: panel Svelte harus paritas kartu legacy
 * (PersonaSettingsCard.js) — 5 scope (global/apiKey/combo/provider/
 * model), toggle chatScriptEnabled + scopeEnabled per scope, preset
 * posisi/mode/script, textarea script berstate teks lokal (anti
 * kursor lompat). Backend/form helper (pipelineSettings.js) sudah
 * 5 scope; tes ini menjaga roundtrip form 5 scope tanpa kehilangan
 * field DAN panel benar-benar mengekspos semua field itu (pola
 * source-assertion sama seperti svelte-dashboard/tests/
 * design-system.test.js, karena harness vitest di sini tidak
 * me-render komponen Svelte).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import {
  normalizePersonaSettings,
  personaFormFromSettings,
  personaSettingsFromForm,
} from "../../src/lib/yur/pipelineSettings.js";

const panel = readFileSync(
  new URL(
    "../../svelte-dashboard/src/lib/components/PersonaSettingsPanel.svelte",
    import.meta.url,
  ),
  "utf8",
);

const SETTINGS = {
  presets: [
    {
      id: "ringkas", name: "Jawab ringkas", prompt: "Jawab singkat.",
      position: "append", mode: "system", script: [],
    },
    {
      id: "skrip", name: "Skrip sapaan", prompt: "",
      position: "prepend", mode: "chat-script",
      script: [
        { role: "user", content: "Halo" },
        { role: "assistant", content: "Halo juga" },
      ],
    },
  ],
  bindings: {
    global: { "*": { enabled: true, presetId: "ringkas" } },
    apiKey: { "key-123": { enabled: false, presetId: "skrip" } },
    combo: { Hidrogen: { enabled: true, presetId: "ringkas", exclusive: true } },
    provider: { antigravity: { enabled: true, presetId: "ringkas" } },
    model: { "antigravity/gemini-x": { enabled: false, presetId: "skrip" } },
  },
  globalExcludes: [],
  stacking: true,
  chatScriptEnabled: true,
  scopeEnabled: { global: true, apiKey: false, combo: true, provider: true, model: false },
};

describe("roundtrip form persona 5 scope (jalur simpan/muat panel v2)", () => {
  it("settings -> form -> settings utuh: 5 scope + semua field", () => {
    const form = personaFormFromSettings(SETTINGS);
    // Form memuat kelima scope sebagai baris yang bisa diedit panel.
    expect(Object.keys(form.bindings).sort()).toEqual(
      ["apiKey", "combo", "global", "model", "provider"],
    );
    expect(form.bindings.global).toEqual([{ key: "*", presetId: "ringkas", enabled: true }]);
    expect(form.bindings.apiKey).toEqual([{ key: "key-123", presetId: "skrip", enabled: false }]);
    expect(form.chatScriptEnabled).toBe(true);
    expect(form.stacking).toBe(true);
    expect(form.scopeEnabled).toEqual(SETTINGS.scopeEnabled);
    const skrip = form.presets.find((p) => p.id === "skrip");
    expect(skrip.mode).toBe("chat-script");
    expect(skrip.script).toEqual(SETTINGS.presets[1].script);
    expect(form.presets.find((p) => p.id === "ringkas").position).toBe("append");

    const { value, error } = personaSettingsFromForm(form);
    expect(error).toBeNull();
    expect(value).toEqual(normalizePersonaSettings(SETTINGS).value);
    // Roundtrip kedua idempoten (muat ulang hasil simpan).
    const again = personaSettingsFromForm(personaFormFromSettings(value));
    expect(again.error).toBeNull();
    expect(again.value).toEqual(value);
  });

  it("script JSON rusak (string mentah dari textarea) ditolak eksplisit, bukan hilang diam-diam", () => {
    const form = personaFormFromSettings(SETTINGS);
    form.presets.find((p) => p.id === "skrip").script = "[{bukan json";
    const { value, error } = personaSettingsFromForm(form);
    expect(value).toBeNull();
    expect(error).toMatch(/script harus JSON array/);
  });
});

describe("panel v2 mengekspos paritas legacy", () => {
  it("SCOPES panel berisi kelima scope legacy", () => {
    for (const key of ["global", "apiKey", "combo", "provider", "model"]) {
      expect(panel, `scope ${key} hilang dari panel`).toContain(`key: "${key}"`);
    }
  });

  it("toggle chatScriptEnabled + scopeEnabled per scope ada", () => {
    expect(panel).toContain("form.chatScriptEnabled");
    expect(panel).toContain("Chat-script (riwayat sisipan)");
    expect(panel).toMatch(/form\.scopeEnabled(\?\.)?\[/);
    expect(panel).toContain("Scope aktif");
  });

  it("preset: posisi prepend/append + mode system/chat-script bisa diedit", () => {
    expect(panel).toMatch(/bind:value=\{preset\.position\}/);
    expect(panel).toContain('value="append"');
    expect(panel).toContain('value="prepend"');
    expect(panel).toMatch(/bind:value=\{preset\.mode\}/);
    expect(panel).toContain('value="chat-script"');
    expect(panel).toContain('value="system"');
  });

  it("textarea script berstate teks LOKAL, bukan di-overwrite dari preset.script tiap ketik", () => {
    // State teks lokal terpisah dari form/preset.
    expect(panel).toMatch(/let scriptTexts = \$state\(/);
    // Textarea membaca state lokal, bukan JSON.stringify(preset.script)
    // (pola legacy yang membuat kursor lompat saat parse berhasil).
    expect(panel).not.toMatch(/value=\{JSON\.stringify\(preset\.script/);
    expect(panel).toMatch(/value=\{scriptTexts\[index\]/);
    // Ketikan hanya menulis state lokal + parse ke preset.script;
    // sinkron dari data eksternal hanya lewat syncScriptTexts()
    // (dipanggil sesudah load/save), bukan tiap render/ketik.
    expect(panel).toMatch(/function syncScriptTexts\(\)/);
    expect(panel.match(/syncScriptTexts\(\)/g)?.length).toBeGreaterThanOrEqual(3);
    expect(panel).toMatch(/scriptTexts\[index\] = /);
  });
});
