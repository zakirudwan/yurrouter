/**
 * D4 i18n parity audit (aditif, tanpa memutuskan arsitektur):
 * kamus literal ID, literal translate() di src, config locale,
 * nav gitbook, README. Locale tetap en+id; v2 ID-only tetap.
 */
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname, resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { LOCALES, DEFAULT_LOCALE, normalizeLocale } from "../../src/i18n/config.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (p) => readFileSync(join(ROOT, p), "utf-8");
const exists = (p) => existsSync(join(ROOT, p));
const dict = () => JSON.parse(read("public/i18n/literals/id.json"));

function walkFiles(base, exts) {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (exts.some((e) => name.endsWith(e))) out.push(full);
    }
  };
  walk(join(ROOT, base));
  return out;
}

// Literal statis translate() tiga gaya kutip: double, single, dan
// backtick tanpa ${ (template dinamis ${...} dilewati, bukan literal).
function translateLiterals(text) {
  const out = [];
  const unescape = (s) =>
    s.replace(/\\(.)/g, (_, c) => ({ n: "\n", t: "\t", r: "\r" })[c] ?? c);
  for (const m of text.matchAll(
    /translate\(\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|`((?:[^`\\]|\\.)*)`)/g,
  )) {
    if (m[1] !== undefined) {
      let lit;
      try { lit = JSON.parse(`"${m[1]}"`); } catch { lit = m[1]; }
      out.push(lit);
    } else if (m[2] !== undefined) {
      out.push(unescape(m[2]));
    } else if (!m[3].includes("${")) {
      out.push(unescape(m[3]));
    }
  }
  return out;
}

describe("D4 i18n kamus literal ID", () => {
  it("id.json valid: value string non-kosong, nol tabrakan trim", () => {
    const d = dict();
    expect(Object.keys(d).length).toBeGreaterThan(2000);
    for (const [k, v] of Object.entries(d)) {
      expect(typeof v, k).toBe("string");
      expect(v.trim().length, k).toBeGreaterThan(0);
    }
    const byTrim = new Map();
    for (const k of Object.keys(d)) {
      const t = k.trim();
      expect(byTrim.has(t), `tabrakan trim: ${JSON.stringify(k)}`).toBe(false);
      byTrim.set(t, k);
    }
  });
  it("{} di value tidak melebihi key; yang membuang {} persis 7 plural", () => {
    const d = dict();
    const dropped = [];
    for (const [k, v] of Object.entries(d)) {
      const kc = k.split("{}").length - 1;
      const vc = v.split("{}").length - 1;
      expect(vc, k).toBeLessThanOrEqual(kc);
      if (vc < kc) dropped.push(k);
    }
    expect(dropped.sort()).toEqual([
      "Combos rotate after {} call{} per model.",
      "Create {} combo{} named like {} model IDs (seeded with cu/… or cc/…). {} already exist and will be skipped. You can edit any combo afterward to add fallbacks.",
      "Delete {} Connection{}",
      "Delete {} connection{}? This cannot be undone.",
      "Delete {} selected combo{}? This cannot be undone.",
      "Deleted with {} failure{}.",
      "{} model{} with issues",
    ].sort());
  });
  it("semua literal translate double/single/backtick-tanpa-${ di src/ ada di kamus", () => {
    const d = dict();
    const missing = new Set();
    for (const file of walkFiles("src", [".js"])) {
      const text = readFileSync(file, "utf-8");
      for (const lit of translateLiterals(text))
        if (!(lit in d)) missing.add(lit);
    }
    expect([...missing].sort()).toEqual([]);
  });
  it("P3-3 extractor translate mencakup double, single, backtick tanpa ${; template ${ dilewati", () => {
    const src = [
      'translate("Double quoted")',
      "translate('Single quoted')",
      "translate('It\\'s single')",
      "translate(`Backtick plain`)",
      "translate(`Template ${name} dynamic`)",
      "translate(dynamicKey)",
    ].join("\n");
    expect(translateLiterals(src)).toEqual([
      "Double quoted", "Single quoted", "It's single", "Backtick plain",
    ]);
    const audit = read("docs/I18N-AUDIT.md");
    expect(audit).toContain("translate('...')");
    expect(audit).toContain("backtick tanpa ${");
  });
  it("config LOCALES [en,id], default en, normalizeLocale lain -> en", () => {
    expect(LOCALES).toEqual(["en", "id"]);
    expect(DEFAULT_LOCALE).toBe("en");
    expect(normalizeLocale("id")).toBe("id");
    expect(normalizeLocale("en")).toBe("en");
    expect(normalizeLocale("fr")).toBe("en");
    expect(normalizeLocale(undefined)).toBe("en");
    expect(normalizeLocale("")).toBe("en");
  });
  it("tes terdaftar di allowlist ci.yml", () => {
    expect(read(".github/workflows/ci.yml")).toContain("unit/i18n-parity.test.js");
  });
});

const NAV_UNTRANSLATED_28 = [
  "Endpoint & Key", "API Keys", "Providers", "Combo & Vision Adapter",
  "Usage", "Quota Tracker", "Token Saver", "CLI Tools",
  "Traffic Inspector", "Free Pool", "Peringkat Gratis", "Chat", "Scan",
  "Radar", "Evals", "Gamifikasi", "Routing", "Media Providers",
  "Proxy Pools", "Skills", "MITM", "PXPIPE", "Pricing", "Log Keamanan",
  "Console Log", "Translator", "Settings", "Persona",
];

describe("D4 i18n nav gitbook + README", () => {
  it("semua slug nav punya file EN+ID kecuali \"\"/preview; file subset nav+index", () => {
    const cfg = read("gitbook/constants/docsConfig.js");
    const navSlugs = [...cfg.matchAll(/slug:\s*"([^"]*)"/g)].map((m) => m[1]);
    for (const slug of navSlugs) {
      if (slug === "" || slug === "preview") continue;
      expect(exists(`gitbook/content/en/${slug}.md`), `en ${slug}`).toBe(true);
      expect(exists(`gitbook/content/id/${slug}.md`), `id ${slug}`).toBe(true);
    }
    for (const lang of ["en", "id"]) {
      const files = walkFiles(`gitbook/content/${lang}`, [".md"]).map((f) =>
        relative(join(ROOT, "gitbook/content", lang), f).replace(/\.md$/, ""));
      expect(files).toHaveLength(48);
      for (const f of files)
        expect(navSlugs.includes(f) || f === "index", `${lang} ${f}`).toBe(true);
    }
  });
  it("TRANSLATIONS EN=ID key set; key nav tanpa terjemahan persis 28 saat ini", () => {
    const cfg = read("gitbook/constants/docsConfig.js");
    const [navPart, transPart] = cfg.split("const TRANSLATIONS");
    const navKeys = [...navPart.matchAll(/key:\s*"([^"]+)"/g)].map((m) => m[1]);
    const enBlock = transPart.split(/\n  id: \{/)[0];
    const idBlock = transPart.split(/\n  id: \{/)[1].split("\n};")[0];
    const keysOf = (block) => [...block.matchAll(/^\s{4}(\w+):/gm)].map((m) => m[1]).sort();
    const enKeys = keysOf(enBlock);
    expect(keysOf(idBlock)).toEqual(enKeys);
    const untranslated = navKeys.filter((k) => !enKeys.includes(k));
    expect(untranslated).toEqual(NAV_UNTRANSLATED_28);
    expect(untranslated).toHaveLength(28);
  });
  it("t(en, dashboardUtilitas) tidak mengandung Utilitas; ID tetap Utilitas", async () => {
    const { t } = await import("../../gitbook/constants/docsConfig.js");
    expect(t("en", "dashboardUtilitas")).not.toContain("Utilitas");
    expect(t("en", "dashboardUtilitas")).toBe("Dashboard — Utilities");
    expect(t("id", "dashboardUtilitas")).toBe("Dashboard — Utilitas");
  });
  it("README anchor bahasa + H3 ID=EN jumlah; 10 file i18n/README.* ada", () => {
    const readme = read("README.md");
    expect(readme).toContain('href="#bahasa-indonesia"');
    expect(readme).toContain('href="#english"');
    const h3 = [...readme.matchAll(/^### .+$/gm)].map((m) => m[0]);
    expect(h3.length % 2).toBe(0);
    expect(h3.length / 2).toBe(10);
    const localized = readdirSync(join(ROOT, "i18n")).filter((n) => n.startsWith("README."));
    expect(localized.sort()).toEqual([
      "README.es.md", "README.fa_IR.md", "README.fr.md", "README.id-ID.md",
      "README.ja-JP.md", "README.pt-BR.md", "README.ru.md", "README.th.md",
      "README.vi.md", "README.zh-CN.md",
    ]);
  });
  it("artefak docs/I18N-AUDIT.md ada dengan heading gap + keputusan terbuka", () => {
    expect(exists("docs/I18N-AUDIT.md")).toBe(true);
    const audit = read("docs/I18N-AUDIT.md");
    expect(audit).toMatch(/^## .*gap/im);
    expect(audit).toMatch(/^## .*keputusan/im);
    expect(audit).toContain("2920244f");
    expect(audit).not.toMatch(/semua[^.]*diterjemahkan|all[^.]*translated/i);
  });
});
