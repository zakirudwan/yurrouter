// Provider free no-auth LLM (opencode, devin-cli, pollinations) di
// permukaan v2 yang membangun daftar sendiri (Chat/Evals/CLI Tools):
// muncul walau 0 koneksi, hilang bila dideaktifkan (semua baris
// koneksinya nonaktif) — pola modelPicker.js (noAuth+deactivated).
import assert from "node:assert/strict";
import test from "node:test";
import {
  freeNoAuthCatalogEntries,
  freeNoAuthModelKeys,
} from "../src/lib/freeNoAuth.js";

const entry = (id, extra = {}) => ({
  id,
  alias: id,
  name: id,
  category: "free",
  noAuth: true,
  hidden: false,
  serviceKinds: ["llm"],
  ...extra,
});

const catalog = [
  entry("opencode", { alias: "oc" }),
  entry("devin-cli", { alias: "dv" }),
  entry("pollinations", { alias: "pol" }),
  entry("mimo-free", { alias: "mmf", hidden: true }),
  entry("lm-studio", { alias: "lmstudio", category: "apikey" }),
  entry("edge-tts", { category: "freeTier", serviceKinds: ["tts"] }),
  entry("searxng", { category: "freeTier", serviceKinds: ["search"] }),
  entry("berbayar", { category: "apikey", noAuth: false }),
];

test("tanpa koneksi: tepat opencode, devin-cli, pollinations", () => {
  assert.deepEqual(
    freeNoAuthCatalogEntries(catalog, []).map((e) => e.id),
    ["opencode", "devin-cli", "pollinations"]
  );
  assert.deepEqual(
    [...freeNoAuthModelKeys(catalog, [])].sort(),
    ["devin-cli", "dv", "oc", "opencode", "pol", "pollinations"]
  );
});

test("deactivated (semua koneksi nonaktif) tersingkir; aktif sebagian tetap", () => {
  const connections = [
    { provider: "opencode", isActive: false },
    { provider: "pollinations", isActive: false },
    { provider: "pollinations", isActive: true },
    { provider: "antigravity", isActive: false },
  ];
  assert.deepEqual(
    freeNoAuthCatalogEntries(catalog, connections).map((e) => e.id),
    ["devin-cli", "pollinations"]
  );
});

test("koneksi tanpa isActive eksplisit bukan deactivated", () => {
  const connections = [{ provider: "opencode" }];
  assert.deepEqual(
    freeNoAuthCatalogEntries(catalog, connections).map((e) => e.id),
    ["opencode", "devin-cli", "pollinations"]
  );
});

test("serviceKinds tak dideklarasikan = llm; katalog kosong aman", () => {
  const bare = [{ id: "x", category: "free", noAuth: true }];
  assert.deepEqual(freeNoAuthCatalogEntries(bare, []).map((e) => e.id), ["x"]);
  assert.deepEqual(freeNoAuthCatalogEntries(null, null), []);
  assert.deepEqual([...freeNoAuthModelKeys(undefined, undefined)], []);
});
