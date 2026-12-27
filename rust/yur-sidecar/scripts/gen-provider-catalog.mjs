// Codegen katalog provider batch API #4: ekstrak field MENTAH yang
// dibaca getProviderMetadata (src/lib/yur/providerMetadata.js) dari
// REGISTRY hidup ke src/provider_catalog.json. Logika metadata-nya
// di-port di Rust (src/catalog.rs); file ini hanya data registry.
// Jalankan ulang setiap registry berubah; golden-api.mjs membanding
// katalog Rust lawan JS hidup, jadi lupa codegen = golden merah.
// Pakai: node rust/yur-sidecar/scripts/gen-provider-catalog.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import REGISTRY from "../../../open-sse/providers/registry/index.js";
import { MEDIA_KIND_FROM_CONFIG } from "../../../src/shared/constants/providerMeta.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(here, "../src/provider_catalog.json");
const CONFIG_KEYS = Object.keys(MEDIA_KIND_FROM_CONFIG);

// Cermin collectProviderBaseUrls: transport + blok config +
// transports[], hanya string non-kosong.
function baseUrls(r) {
  const urls = [];
  const push = (u) => { if (typeof u === "string" && u) urls.push(u); };
  push(r.transport?.baseUrl);
  for (const k of CONFIG_KEYS) push(r[k]?.baseUrl);
  if (Array.isArray(r.transports)) for (const t of r.transports) push(t?.baseUrl);
  return urls;
}

const raw = REGISTRY.map((r) => ({
  id: r.id,
  uiAlias: r.uiAlias,
  alias: r.alias,
  aliases: r.aliases,
  display: r.display && {
    name: r.display.name,
    icon: r.display.icon,
    color: r.display.color,
    textIcon: r.display.textIcon,
    deprecationNotice: r.display.deprecationNotice,
  },
  category: r.category,
  priority: r.priority,
  hidden: r.hidden,
  noAuth: r.noAuth,
  serviceKinds: r.serviceKinds,
  mediaServiceKinds: r.media?.serviceKinds,
  // Batch API #59 (GET /api/yur/free-rankings): daftar model statis
  // hanya untuk provider yang bisa masuk freeNoAuth.js
  // (`category === "free" && noAuth && !hidden`). Field yang dibaca
  // filter LLM + label tampil: id, name, kind, type, imageGen.
  models:
    r.category === "free" && r.noAuth && !r.hidden && Array.isArray(r.models)
      ? r.models.map((m) => {
          if (!m) return null;
          const out = { id: m.id, name: m.name };
          if (m.kind !== undefined) out.kind = m.kind;
          if (m.type !== undefined) out.type = m.type;
          if (m.imageGen !== undefined) out.imageGen = m.imageGen;
          return out;
        })
      : undefined,
  // Keberadaan kunci config (!== undefined) yang menurunkan
  // serviceKinds; urutan diturunkan Rust dari MEDIA_KIND_FROM_CONFIG.
  configKeys: CONFIG_KEYS.filter((k) => r[k] !== undefined),
  baseUrls: baseUrls(r),
  transportHeaders: r.transport ? r.transport.headers : undefined,
  authModes: r.authModes,
  authType: r.authType,
  hasFree: r.hasFree,
  // Batch API #58 (GET /api/providers/client): USAGE_SUPPORTED_PROVIDERS /
  // USAGE_APIKEY_PROVIDERS di src/shared/constants/providers.js adalah
  // filter feature flag registry. Disimpan apa adanya; Rust memfilter
  // dengan js_truthy.
  usage: r.features?.usage,
  usageApikey: r.features?.usageApikey,
  freeQuotas: r.freeQuotas,
  freeNote: r.freeNote,
  passthroughModels: r.passthroughModels,
  hasOAuth: r.hasOAuth,
  tosAvoid: r.tosAvoid,
  excludedFromAuto: r.excludedFromAuto,
  deprecationNotice: r.deprecationNotice,
}));

fs.writeFileSync(out, JSON.stringify(raw) + "\n");
console.log(`provider_catalog.json: ${raw.length} entri, ${fs.statSync(out).size} byte`);
