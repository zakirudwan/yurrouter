// Codegen batch API #30: katalog 55 filter RTK dari JS hidup
// (src/lib/yur/rtk.js + pipelineSettings.js) ke
// src/rtk_filters_catalog.json. Logika di Rust (rtk_filters.rs);
// lupa codegen = golden merah.
// Pakai: node rust/yur-sidecar/scripts/gen-rtk-filters-catalog.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { rtkFilterCatalog } from "../../../src/lib/yur/rtk.js";
import {
  RTK_FILTER_IDS,
  RTK_CATEGORIES,
  RTK_CATEGORY_ALIASES,
} from "../../../src/lib/yur/pipelineSettings.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(here, "../src/rtk_filters_catalog.json");

const fail = (msg) => {
  throw new Error(`gen-rtk-filters-catalog: ${msg}`);
};

const expectString = (v, what) => {
  if (typeof v !== "string" || v === "") fail(`${what} non-string/kosong: ${JSON.stringify(v)}`);
  return v;
};

// Validasi kanonis gagal keras: data tak dikenal tidak boleh diam-diam
// jadi katalog yang dijawab salah oleh Rust.
if (!Array.isArray(RTK_FILTER_IDS)) fail("RTK_FILTER_IDS bukan array");
if (!Array.isArray(RTK_CATEGORIES)) fail("RTK_CATEGORIES bukan array");
if (
  !RTK_CATEGORY_ALIASES ||
  typeof RTK_CATEGORY_ALIASES !== "object" ||
  Array.isArray(RTK_CATEGORY_ALIASES)
) {
  fail("RTK_CATEGORY_ALIASES bukan objek");
}

const filterIds = RTK_FILTER_IDS.map((id, i) => expectString(id, `RTK_FILTER_IDS[${i}]`));
if (new Set(filterIds).size !== filterIds.length) fail("RTK_FILTER_IDS duplikat");

const categories = RTK_CATEGORIES.map((cat, i) => expectString(cat, `RTK_CATEGORIES[${i}]`));
if (new Set(categories).size !== categories.length) fail("RTK_CATEGORIES duplikat");

const categoryAliases = {};
for (const [alias, target] of Object.entries(RTK_CATEGORY_ALIASES)) {
  expectString(alias, "RTK_CATEGORY_ALIASES key");
  expectString(target, `RTK_CATEGORY_ALIASES[${alias}]`);
  if (!categories.includes(target)) {
    fail(`alias kategori ${JSON.stringify(alias)} -> ${JSON.stringify(target)} tidak ada di RTK_CATEGORIES`);
  }
  categoryAliases[alias] = target;
}

const catalog = rtkFilterCatalog();
if (!Array.isArray(catalog)) fail("rtkFilterCatalog() bukan array");

const filters = catalog.map((f, i) => {
  if (!f || typeof f !== "object" || Array.isArray(f)) {
    fail(`filter[${i}] bukan objek: ${JSON.stringify(f)}`);
  }
  const id = expectString(f.id, `filter[${i}].id`);
  const label = expectString(f.label, `filter ${id}.label`);
  const category = expectString(f.category, `filter ${id}.category`);
  if (typeof f.description !== "string") {
    fail(`filter ${id}.description non-string: ${JSON.stringify(f.description)}`);
  }
  if (typeof f.priority !== "number" || !Number.isFinite(f.priority)) {
    fail(`filter ${id}.priority bukan angka finite: ${JSON.stringify(f.priority)}`);
  }
  if (!categories.includes(category)) {
    fail(`filter ${id} kategori ${JSON.stringify(category)} tidak ada di RTK_CATEGORIES`);
  }
  return {
    id,
    label,
    category,
    description: f.description,
    priority: f.priority,
  };
});

const catalogIds = filters.map((f) => f.id);
const catalogSet = new Set(catalogIds);
if (catalogSet.size !== catalogIds.length) fail("id filter katalog duplikat");
const knownSet = new Set(filterIds);
if (catalogSet.size !== knownSet.size) {
  fail(`jumlah id katalog (${catalogSet.size}) != RTK_FILTER_IDS (${knownSet.size})`);
}
for (const id of knownSet) {
  if (!catalogSet.has(id)) fail(`RTK_FILTER_IDS punya id yang tidak ada di katalog: ${id}`);
}
for (const id of catalogSet) {
  if (!knownSet.has(id)) fail(`katalog punya id yang tidak ada di RTK_FILTER_IDS: ${id}`);
}

const data = {
  filterIds,
  categories,
  categoryAliases,
  filters,
};

fs.writeFileSync(out, JSON.stringify(data) + "\n");
console.log(
  `rtk_filters_catalog.json: ${filters.length} filter, ${categories.length} kategori, ${fs.statSync(out).size} byte`,
);
