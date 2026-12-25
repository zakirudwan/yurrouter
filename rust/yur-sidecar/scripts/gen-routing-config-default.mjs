// Codegen batch API #31: DEFAULT_CONFIG routing dari JS hidup
// (src/lib/yur/configFallbackNative.js defaultRoutingConfig) ke
// src/routing_config_default.json. Logika di Rust (routing_config.rs);
// lupa codegen = golden merah.
// Pakai: node rust/yur-sidecar/scripts/gen-routing-config-default.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defaultRoutingConfig } from "../../../src/lib/yur/configFallbackNative.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(here, "../src/routing_config_default.json");

const fail = (msg) => {
  throw new Error(`gen-routing-config-default: ${msg}`);
};

const value = defaultRoutingConfig();
if (!value || typeof value !== "object" || Array.isArray(value)) {
  fail("defaultRoutingConfig() bukan objek");
}
if (
  Object.keys(value).length !== 53 ||
  value.lightMax !== 40 ||
  value.heavyMin !== 70 ||
  value.evalEnabled !== false ||
  value.evalBudgetTokens !== 2000 ||
  value.evalMaxQuestions !== 6
) {
  fail("bentuk DEFAULT_CONFIG tak dikenal — periksa ulang sebelum menimpa");
}

fs.writeFileSync(out, `${JSON.stringify(value)}\n`);
console.log(`gen-routing-config-default: wrote ${out}`);
