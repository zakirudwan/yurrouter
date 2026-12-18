// Codegen batch API #27: data statis tags/search-by-model/presets
// dari JS hidup ke src/combos_search_catalog.json. Logika di Rust
// (combos_search.rs); lupa codegen = golden merah.
// Pakai: node rust/yur-sidecar/scripts/gen-combos-search-catalog.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PROVIDER_MODELS } from "../../../open-sse/config/providerModels.js";
import REGISTRY from "../../../open-sse/providers/registry/index.js";
import { ollamaModels } from "../../../open-sse/config/ollamaModels.js";
import { CLI_TOOLS } from "../../../src/shared/constants/cliTools.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(here, "../src/combos_search_catalog.json");

// AI_PROVIDERS urutan: free, freeTier, oauth, apikey, webCookie;
// dalam kategori urutan registry. name=display.name, alias=uiAlias||alias.
const CATS = ["free", "freeTier", "oauth", "apikey", "webCookie"];
const providers = [];
for (const cat of CATS) {
  for (const r of REGISTRY) {
    if (r.category !== cat) continue;
    providers.push({ id: r.id, name: r.display?.name ?? null, alias: r.uiAlias || r.alias || null });
  }
}

const data = {
  tags: ollamaModels,
  // Object.entries(PROVIDER_MODELS) urutan sisip dipertahankan array.
  providerModels: Object.entries(PROVIDER_MODELS).map(([alias, models]) => [
    alias,
    (Array.isArray(models) ? models : []).map((m) => ({
      id: m?.id ?? null,
      name: m?.name ?? null,
    })),
  ]),
  providers,
  claudeTool: {
    defaultModels: (CLI_TOOLS.claude?.defaultModels || []).map((e) => ({
      alias: e.alias ?? null,
      id: e.id ?? null,
      defaultValue: e.defaultValue ?? null,
    })),
    modelAliases: CLI_TOOLS.claude?.modelAliases || [],
  },
};

fs.writeFileSync(out, JSON.stringify(data) + "\n");
console.log(`combos_search_catalog.json: ${providers.length} provider, ${data.providerModels.length} alias model, ${fs.statSync(out).size} byte`);
