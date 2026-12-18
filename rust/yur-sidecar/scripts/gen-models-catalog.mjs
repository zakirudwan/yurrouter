// Codegen katalog model batch API #22: ekstrak daftar statis
// GET /api/models (AI_MODELS + providerAlias + caps 8 field +
// thinking_levels) dari JS hidup ke src/models_catalog.json.
// Logika saring disabled + alias + custom di-port di Rust
// (src/models_list.rs); file ini hanya data statis. Caps di
// sini TANPA overlay catalog-sync: sidecar fallback Node bila
// DATA_DIR/model-catalog.json ada (spec).
// Jalankan ulang setiap katalog/caps/thinking berubah;
// golden-api.mjs membanding lawan JS hidup, jadi lupa
// codegen = golden merah.
// Pakai: node rust/yur-sidecar/scripts/gen-models-catalog.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PROVIDER_MODELS } from "../../../open-sse/config/providerModels.js";
import REGISTRY from "../../../open-sse/providers/registry/index.js";
import { getCapabilitiesForModel } from "../../../open-sse/providers/capabilities.js";
import { getThinkingLevels } from "../../../open-sse/providers/thinkingLevels.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(here, "../src/models_catalog.json");

// Cermin AI_PROVIDERS + getProviderAlias providers.js:
// kategori berurutan free/freeTier/oauth/apikey/webCookie,
// kunci id (kategori belakangan menimpa), alias =
// uiAlias || alias; getProviderAlias(p) =
// AI_PROVIDERS[p]?.alias || p.
const AI_PROVIDERS = {};
for (const cat of ["free", "freeTier", "oauth", "apikey", "webCookie"]) {
  for (const r of REGISTRY.filter((x) => x.category === cat)) {
    AI_PROVIDERS[r.id] = { id: r.id, alias: r.uiAlias || r.alias };
  }
}
const getProviderAlias = (p) => AI_PROVIDERS[p]?.alias || p;

// Cermin AI_MODELS models.js + map route GET /api/models
// (tanpa disabled/alias/custom yang dari DB).
const entries = Object.entries(PROVIDER_MODELS).flatMap(([alias, models]) =>
  models.map((m) => ({ provider: alias, model: m.id, name: m.name,
    ...((m.kind || m.type) ? { kind: m.kind || m.type } : {}) }))
).map((m) => {
  const providerAlias = getProviderAlias(m.provider) || m.provider;
  const c = getCapabilitiesForModel(m.provider, m.model);
  const thinkingLevels = getThinkingLevels(m.provider, m.model);
  return {
    provider: m.provider,
    model: m.model,
    name: m.name,
    ...(m.kind ? { kind: m.kind } : {}),
    providerAlias,
    fullModel: `${m.provider}/${m.model}`,
    routedModel: `${providerAlias}/${m.model}`,
    ...(Array.isArray(thinkingLevels) && thinkingLevels.length > 0
      ? { thinking_levels: thinkingLevels } : {}),
    caps: {
      vision: c.vision,
      pdf: c.pdf,
      audioInput: c.audioInput,
      videoInput: c.videoInput,
      search: c.search,
      reasoning: c.reasoning,
      contextWindow: c.contextWindow,
      maxOutput: c.maxOutput,
    },
  };
});

fs.writeFileSync(out, JSON.stringify(entries) + "\n");
console.log(`models_catalog.json: ${entries.length} entri, ${fs.statSync(out).size} byte`);
