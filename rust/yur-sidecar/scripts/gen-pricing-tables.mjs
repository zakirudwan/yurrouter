// Codegen tabel harga batch API #10: ekstrak konstanta MENTAH
// open-sse/providers/pricing.js ke src/pricing_tables.json.
// Logika resolusi (getPricingForModel/isFreeModel/matchPattern)
// di-port di Rust (src/pricing.rs); file ini hanya data tabel.
// Jalankan ulang setiap pricing.js berubah; golden-api.mjs
// meminta semua kunci lawan fungsi JS asli, jadi lupa codegen
// = golden merah. Pakai: node rust/yur-sidecar/scripts/gen-pricing-tables.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  FREE_MODEL_NAMESPACES,
  ZERO_PRICING,
  MODEL_PRICING,
  PROVIDER_PRICING,
  PATTERN_PRICING,
} from "../../../open-sse/providers/pricing.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(here, "../src/pricing_tables.json");

const raw = {
  freeNamespaces: FREE_MODEL_NAMESPACES,
  zero: ZERO_PRICING,
  model: MODEL_PRICING,
  provider: PROVIDER_PRICING,
  pattern: PATTERN_PRICING,
};

fs.writeFileSync(out, JSON.stringify(raw) + "\n");
console.log(
  `pricing_tables.json: ${Object.keys(MODEL_PRICING).length} model, ` +
    `${Object.values(PROVIDER_PRICING).reduce((n, m) => n + Object.keys(m).length, 0)} provider-model, ` +
    `${PATTERN_PRICING.length} pola, ${fs.statSync(out).size} byte`,
);
