/**
 * Normalisasi config pipeline per combo + fairshare (pipelineSettings.js)
 * yang dipakai PATCH /api/settings dan UI Routing/API Keys.
 * Kunci: whitelist, idempoten (halaman Combo mengirim ulang seluruh
 * comboStrategies), field strategi lain tidak disentuh, schema rusak
 * ditolak, dan bentuk simpan cocok dengan yang dibaca chatPipeline.
 */
import { describe, it, expect } from "vitest";
import {
  normalizePipeline,
  normalizeComboStrategies,
  normalizeFairshare,
  applyPipelineToComboStrategies,
  pipelineFormFromPipeline,
  pipelineFromForm,
} from "../../src/lib/yur/pipelineSettings.js";
import { resolvePipelineConfig } from "../../src/lib/yur/chatPipeline.js";

describe("normalizePipeline", () => {
  it("kosong / semua mati -> null (kunci pipeline dibuang)", () => {
    expect(normalizePipeline(null)).toEqual({ value: null, error: null });
    expect(normalizePipeline({})).toEqual({ value: null, error: null });
    expect(normalizePipeline({ cache: { enabled: false }, rtk: false })).toEqual({
      value: null,
      error: null,
    });
  });

  it("bukan object -> error", () => {
    expect(normalizePipeline("nyala").error).toMatch(/object/);
    expect(normalizePipeline([]).error).toMatch(/object/);
  });

  it("cache: true polos + clamp temperature", () => {
    expect(normalizePipeline({ cache: true }).value).toEqual({
      cache: { enabled: true, maxTemperature: 0 },
    });
    expect(normalizePipeline({ cache: { maxTemperature: 99 } }).value.cache.maxTemperature).toBe(2);
    expect(normalizePipeline({ cache: { maxTemperature: "panas" } }).value.cache.maxTemperature).toBe(0);
  });

  it("guardrails: mode/target dinormalisasi, schema string JSON jadi object", () => {
    const { value, error } = normalizePipeline({
      guardrails: {
        mode: "galak",
        outboundTarget: "isi",
        inboundSchema: '{"type":"object","required":["messages"]}',
      },
    });
    expect(error).toBeNull();
    expect(value.guardrails).toEqual({
      enabled: true,
      mode: "shadow",
      inboundSchema: { type: "object", required: ["messages"] },
      outboundSchema: null,
      outboundTarget: "body",
    });
  });

  it("guardrails: schema rusak ditolak dengan pesan jelas", () => {
    expect(normalizePipeline({ guardrails: { inboundSchema: "{rusak" } }).error)
      .toMatch(/Schema inbound/);
    expect(normalizePipeline({ guardrails: { outboundSchema: { type: "ngawur" } } }).error)
      .toMatch(/Schema outbound/);
  });

  it("rtk: style tak dikenal dibuang, maxLines di-clamp", () => {
    const { value } = normalizePipeline({ rtk: { style: "puisi", maxLines: -5 } });
    expect(value.rtk).toEqual({ enabled: true, style: null, maxLines: 0 });
    expect(normalizePipeline({ rtk: { style: "terse", maxLines: 40.9 } }).value.rtk)
      .toEqual({ enabled: true, style: "terse", maxLines: 40 });
  });

  it("persona: preset tanpa prompt dibuang, bindings dipertahankan", () => {
    const { value } = normalizePipeline({
      persona: {
        presets: [
          { id: "a", prompt: "Jawab singkat.", keywords: ["Main"] },
          { id: "b", prompt: "  " },
        ],
        bindings: { Main: { enabled: true, presetId: "a" } },
      },
    });
    expect(value.persona.presets).toHaveLength(1);
    expect(value.persona.presets[0].id).toBe("a");
    expect(value.persona.bindings).toEqual({ Main: { enabled: true, presetId: "a" } });
  });

  it("kunci tak dikenal dibuang (whitelist)", () => {
    const { value } = normalizePipeline({ cache: true, backdoor: { enabled: true } });
    expect(Object.keys(value)).toEqual(["cache"]);
  });

  it("idempoten: normalisasi dua kali = sekali", () => {
    const raw = {
      cache: { maxTemperature: 0.5 },
      guardrails: { mode: "enforce", inboundSchema: { type: "object" } },
      rtk: { style: "caveman", maxLines: 10, filters: ["git-log"], categories: ["git"] },
      persona: { presets: [{ id: "a", prompt: "Halo.", keywords: ["Main"] }] },
    };
    const once = normalizePipeline(raw).value;
    expect(normalizePipeline(once).value).toEqual(once);
  });
});

describe("normalizeComboStrategies", () => {
  it("field strategi lain + combo lain tidak disentuh", () => {
    const raw = {
      Main: { fallbackStrategy: "round-robin", pipeline: { cache: true } },
      Cadangan: { fallbackStrategy: "fallback", contextCompression: { enabled: true } },
    };
    const { value, error } = normalizeComboStrategies(raw);
    expect(error).toBeNull();
    expect(value.Main.fallbackStrategy).toBe("round-robin");
    expect(value.Main.pipeline).toEqual({ cache: { enabled: true, maxTemperature: 0 } });
    expect(value.Cadangan).toEqual(raw.Cadangan);
  });

  it("pipeline semua mati -> kunci pipeline hilang, entri tetap", () => {
    const { value } = normalizeComboStrategies({
      Main: { fallbackStrategy: "round-robin", pipeline: { cache: { enabled: false } } },
    });
    expect(value.Main).toEqual({ fallbackStrategy: "round-robin" });
  });

  it("schema rusak menyebut nama combo", () => {
    const { error } = normalizeComboStrategies({
      Main: { pipeline: { guardrails: { inboundSchema: "{rusak" } } },
    });
    expect(error).toMatch(/Combo "Main"/);
  });

  it("bukan object -> error", () => {
    expect(normalizeComboStrategies([1, 2]).error).toMatch(/object/);
  });
});

describe("normalizeFairshare", () => {
  it("default shadow + tanpa batas", () => {
    expect(normalizeFairshare({}).value).toEqual({
      mode: "shadow",
      limitTokensPerWindow: null,
    });
    expect(normalizeFairshare(null)).toEqual({ value: null, error: null });
  });

  it("enforce + limit dibulatkan; kunci lain dipertahankan", () => {
    expect(normalizeFairshare({ mode: "enforce", limitTokensPerWindow: 1000.7, catatan: "x" }).value)
      .toEqual({ mode: "enforce", limitTokensPerWindow: 1000, catatan: "x" });
  });

  it("limit negatif / bukan angka ditolak", () => {
    expect(normalizeFairshare({ limitTokensPerWindow: -1 }).error).toMatch(/positif/);
    expect(normalizeFairshare({ limitTokensPerWindow: "banyak" }).error).toMatch(/positif/);
  });
});

describe("applyPipelineToComboStrategies", () => {
  it("pasang pipeline tanpa menimpa field lain", () => {
    const out = applyPipelineToComboStrategies(
      { Main: { fallbackStrategy: "round-robin" } },
      "Main",
      { cache: { enabled: true, maxTemperature: 0 } },
    );
    expect(out.Main).toEqual({
      fallbackStrategy: "round-robin",
      pipeline: { cache: { enabled: true, maxTemperature: 0 } },
    });
  });

  it("pipeline null membuang kunci; entri kosong ikut dibuang", () => {
    expect(applyPipelineToComboStrategies({ Main: { pipeline: { cache: true } } }, "Main", null))
      .toEqual({});
    expect(applyPipelineToComboStrategies(
      { Main: { fallbackStrategy: "round-robin", pipeline: { cache: true } } },
      "Main",
      null,
    )).toEqual({ Main: { fallbackStrategy: "round-robin" } });
  });
});

describe("form UI <-> bentuk simpan", () => {
  it("round-trip pipeline lengkap", () => {
    const pipeline = normalizePipeline({
      cache: { maxTemperature: 0.2 },
      guardrails: { mode: "enforce", outboundSchema: { type: "object" } },
      rtk: { style: "terse-ultra", maxLines: 25 },
      persona: { presets: [{ id: "a", prompt: "Halo.", keywords: ["Main"] }] },
    }).value;
    const { value, error } = pipelineFromForm(pipelineFormFromPipeline(pipeline));
    expect(error).toBeNull();
    expect(value).toEqual(pipeline);
  });

  it("form kosong -> null; JSON rusak -> error berlabel", () => {
    expect(pipelineFromForm(pipelineFormFromPipeline(null)).value).toBeNull();
    const form = pipelineFormFromPipeline(null);
    form.guardrailsEnabled = true;
    form.guardrailsInboundSchema = "{rusak";
    expect(pipelineFromForm(form).error).toMatch(/Schema inbound.*JSON/);
    const form2 = pipelineFormFromPipeline(null);
    form2.personaEnabled = true;
    form2.personaPresets = '{"id":"a"}';
    expect(pipelineFromForm(form2).error).toMatch(/array/);
  });
});

describe("bentuk simpan dibaca chatPipeline", () => {
  it("flag mati = tidak ada yang aktif walau config tersimpan", () => {
    const comboStrategies = {
      Main: {
        pipeline: normalizePipeline({
          cache: true,
          guardrails: { inboundSchema: { type: "object" } },
          rtk: true,
          persona: { presets: [{ id: "a", prompt: "Halo.", keywords: ["Main"] }] },
        }).value,
      },
    };
    const off = resolvePipelineConfig({
      comboName: "Main",
      comboStrategies,
      settings: { fairshare: normalizeFairshare({ mode: "enforce", limitTokensPerWindow: 500 }).value },
      flags: {},
    });
    expect(off.anyActive).toBe(false);

    const on = resolvePipelineConfig({
      comboName: "Main",
      comboStrategies,
      settings: { fairshare: normalizeFairshare({ mode: "enforce", limitTokensPerWindow: 500 }).value },
      flags: { responseCache: true, guardrails: true, rtk: true, persona: true, fairshare: true },
    });
    expect(on.cache.active).toBe(true);
    expect(on.guardrails.active).toBe(true);
    expect(on.rtk.active).toBe(true);
    expect(on.persona.active).toBe(true);
    expect(on.fairshare).toEqual({ active: true, mode: "enforce", limitTokensPerWindow: 500 });
  });
});

describe("RTK picker tri-state + preservasi toggle", () => {
  it("enabled:false mempertahankan filters/categories", () => {
    const { value, error } = normalizePipeline({
      rtk: { enabled: false, filters: ["git-log"], categories: ["git"] },
    });
    expect(error).toBeNull();
    expect(value.rtk).toMatchObject({ enabled: false, filters: ["git-log"], categories: ["git"] });
  });

  it("form toggle off tetap menyimpan pilihan, [] beda dari undefined", () => {
    const form = pipelineFormFromPipeline({ rtk: { enabled: true, filters: [] } });
    expect(form.rtkFilters).toEqual([]);
    form.rtkEnabled = false;
    const { value } = pipelineFromForm(form);
    expect(value.rtk).toMatchObject({ enabled: false, filters: [] });
    const all = pipelineFormFromPipeline({ rtk: { enabled: true } });
    expect(all.rtkFilters).toBeUndefined();
    expect(pipelineFromForm(all).value.rtk.filters).toBeUndefined();
  });
});
