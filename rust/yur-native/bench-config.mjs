// Bench unit CONFIG: configFallbackNative.js (fungsi yang ter-wire
// ke routingConfig.js + beberapa keputusan murni lain) — addon Rust
// vs fallback JS. Jalankan dua proses (default = fallback,
// opt-in = native):
//   node rust/yur-native/bench-config.mjs
//   YUR_NATIVE_CONFIG=1 node rust/yur-native/bench-config.mjs
// Angka VM bersama berisik — median 3 ronde, baca sebagai orde
// besaran. Baseline "JS murni" = perilaku lama routingConfig.js
// (structuredClone + spread) tanpa lapisan cf, untuk melihat biaya
// lapisan itu sendiri di jalur fallback.
import * as cf from "../../src/lib/yur/configFallbackNative.js";

function bench(name, fn) {
  fn(); // warmup
  const rates = [];
  for (let round = 0; round < 3; round++) {
    let iterations = 0;
    const start = performance.now();
    const deadline = start + 250;
    while (performance.now() < deadline) {
      fn();
      iterations++;
    }
    rates.push(iterations / ((performance.now() - start) / 1000));
  }
  rates.sort((a, b) => a - b);
  console.log(`${name}\t${Math.round(rates[1]).toLocaleString("en-US")} ops/s`);
}

console.log(`isNative=${cf.isNative()} loadError=${cf.nativeLoadError()}`);

const stored = { ...cf.defaultRoutingConfig(), lightMax: 10 };
const patch = { lightMax: 20, heavyMin: 80 };
const DEFAULT = cf.defaultRoutingConfig();

bench("defaultRoutingConfig", () => cf.defaultRoutingConfig());
bench("mergeRoutingConfig (stored penuh)", () => cf.mergeRoutingConfig(stored));
bench("mergeRoutingConfig (stored kosong)", () => cf.mergeRoutingConfig({}));
bench("applyRoutingConfigPatch", () => cf.applyRoutingConfigPatch(stored, patch));
bench("validateRoutingConfigPatch", () => cf.validateRoutingConfigPatch(patch, stored));
bench("checkFallbackError 429", () => cf.checkFallbackError(429, "rate limit", 1));
bench("scoreRequestCore", () => cf.scoreRequestCore({
  text: "tolong refactor aplikasi ini", promptChars: 30, totalChars: 9000,
  messageCount: 8, fileCount: 1, toolCallCount: 2, hasTools: true,
}, stored));

// Baseline perilaku lama routingConfig.js sebelum wiring.
bench("JS murni: structuredClone(DEFAULT)", () => structuredClone(DEFAULT));
bench("JS murni: {...clone, ...stored}", () => ({ ...structuredClone(DEFAULT), ...stored }));
bench("JS murni: {...current, ...patch}", () => ({ ...stored, ...patch }));
