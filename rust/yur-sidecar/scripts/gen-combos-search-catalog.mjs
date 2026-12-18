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

// Validasi kanonis gagal keras: bentuk baru tak dikenal tidak
// boleh diam-diam jadi katalog yang dijawab salah oleh Rust.
const fail = (msg) => { throw new Error(`gen-combos-search-catalog: ${msg}`); };
const strOrNull = (v, what) => {
  if (v === null || v === undefined) return null;
  if (typeof v !== "string" || v === "") fail(`${what} non-kanonis: ${JSON.stringify(v)}`);
  return v;
};
{
  const ids = new Set();
  for (const p of providers) {
    if (typeof p.id !== "string" || p.id === "") fail(`provider id non-kanonis ${JSON.stringify(p.id)}`);
    if (/^(0|[1-9][0-9]*)$/.test(p.id)) fail(`provider id integer-like ${p.id}`);
    if (ids.has(p.id)) fail(`provider id duplikat ${p.id}`);
    ids.add(p.id);
    if (typeof p.name !== "string" || p.name === "") fail(`provider ${p.id} name kosong/non-string`);
    p.alias = strOrNull(p.alias, `provider ${p.id} alias`);
    if (p.alias === "undefined" || p.alias === "null" || p.alias === "__proto__") fail(`provider ${p.id} alias "undefined"`);
  }
  for (const [alias, models] of Object.entries(PROVIDER_MODELS)) {
    if (alias === "" || alias === "undefined" || alias === "null" || alias in {}) fail(`providerModels alias ${JSON.stringify(alias)}`);
    if (!Array.isArray(models)) fail(`providerModels ${alias} bukan array`);
    for (const m of models) {
      if (!m || typeof m !== "object" || Array.isArray(m)) fail(`model ${alias} bukan objek: ${JSON.stringify(m)}`);
      if (typeof m.id !== "string" || m.id === "") fail(`model ${alias} id non-string: ${JSON.stringify(m.id)}`);
      if (typeof m.name !== "string" || m.name === "") fail(`model ${alias}/${m.id} name non-string`);
    }
  }
  if (!Array.isArray(CLI_TOOLS.claude?.defaultModels)) fail("claude defaultModels bukan array");
  if (!Array.isArray(CLI_TOOLS.claude?.modelAliases)) fail("claude modelAliases bukan array");
  for (const e of CLI_TOOLS.claude?.defaultModels || []) {
    for (const k of ["alias", "id", "defaultValue"]) strOrNull(e[k], `claude defaultModels.${k}`);
  }
  for (const a of CLI_TOOLS.claude?.modelAliases || []) {
    if (typeof a !== "string" || a === "") fail(`claude modelAliases non-string: ${JSON.stringify(a)}`);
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
