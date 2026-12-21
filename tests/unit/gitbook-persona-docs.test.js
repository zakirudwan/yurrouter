/**
 * D1 Persona docs: paritas EN/ID, nav, heading, fakta kode, link.
 * File ID hilang jatuh ke EN diam-diam (gitbook/lib/content.js fallback)
 * dan slug static hanya dari EN, jadi paritas file wajib dites.
 */
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname, resolve, posix } from "node:path";
import { fileURLToPath } from "node:url";
import {
  PERSONA_DROPPED_REASONS,
  CHAT_SCRIPT_CAPS,
} from "../../src/lib/yur/persona.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (p) => readFileSync(join(ROOT, p), "utf-8");
const exists = (p) => existsSync(join(ROOT, p));

const EN_H2 = [
  "What Persona does",
  "Before you begin: turn on the Persona flag",
  "Create a preset",
  "Attach a preset to a scope",
  "How the winner is decided with stacking off",
  "Stack layers with stacking on",
  "Choose prepend or append",
  "Use chat-script mode",
  "Keywords, excludes, and global excludes",
  "Why a persona was not applied",
  "Troubleshooting and safety",
];
const ID_H2 = [
  "Fungsi Persona",
  "Sebelum mulai: nyalakan flag Persona",
  "Buat preset",
  "Tempelkan preset ke scope",
  "Cara pemenang dipilih saat stacking mati",
  "Tumpuk lapis saat stacking nyala",
  "Pilih posisi prepend atau append",
  "Pakai mode chat-script",
  "Keyword, exclude, dan exclude global",
  "Kenapa persona tidak terpasang",
  "Pemecahan masalah dan Hati-hati",
];

function slugs(lang) {
  const base = join(ROOT, "gitbook/content", lang);
  const out = [];
  const walk = (dir, rel = "") => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full, join(rel, name));
      else if (name.endsWith(".md")) out.push(join(rel, name));
    }
  };
  walk(base);
  return out.sort();
}
const headings = (md, level) =>
  [...md.matchAll(new RegExp(`^${"#".repeat(level)} (.+)$`, "gm"))].map((m) => m[1].trim());
const links = (md) => [...md.matchAll(/\]\(([^)]+)\)/g)].map((m) => m[1]);

describe("D1 persona docs parity + nav", () => {
  it("file persona EN dan ID ada", () => {
    expect(exists("gitbook/content/en/dashboard/persona.md")).toBe(true);
    expect(exists("gitbook/content/id/dashboard/persona.md")).toBe(true);
  });
  it("slug EN = ID rekursif", () => {
    expect(slugs("id")).toEqual(slugs("en"));
  });
  it("nav tepat satu dashboard/persona sesudah Settings; slug dashboard nav punya file EN+ID", () => {
    const cfg = read("gitbook/constants/docsConfig.js");
    const navSlugs = [...cfg.matchAll(/slug:\s*"([^"]*)"/g)].map((m) => m[1]);
    expect(navSlugs.filter((s) => s === "dashboard/persona")).toHaveLength(1);
    expect(cfg.indexOf('"dashboard/persona"')).toBeGreaterThan(cfg.indexOf('"dashboard/settings"'));
    expect(cfg).toContain('{ key: "Persona", slug: "dashboard/persona" }');
    for (const slug of navSlugs.filter((s) => s.startsWith("dashboard/"))) {
      expect(exists(`gitbook/content/en/${slug}.md`), `en ${slug}`).toBe(true);
      expect(exists(`gitbook/content/id/${slug}.md`), `id ${slug}`).toBe(true);
    }
  });
  it("H1 Persona + tepat 11 H2 persis daftar dua bahasa", () => {
    const en = read("gitbook/content/en/dashboard/persona.md");
    const id = read("gitbook/content/id/dashboard/persona.md");
    expect(headings(en, 1)).toEqual(["Persona"]);
    expect(headings(id, 1)).toEqual(["Persona"]);
    expect(headings(en, 2)).toEqual(EN_H2);
    expect(headings(id, 2)).toEqual(ID_H2);
  });
  it("tes terdaftar di allowlist ci.yml", () => {
    expect(read(".github/workflows/ci.yml")).toContain("unit/gitbook-persona-docs.test.js");
  });
});

describe("D1 persona docs fakta kode", () => {
  const docs = () => [
    read("gitbook/content/en/dashboard/persona.md"),
    read("gitbook/content/id/dashboard/persona.md"),
  ];
  it("13 dropped reasons dari kode muncul di dua bahasa", () => {
    expect(PERSONA_DROPPED_REASONS).toHaveLength(13);
    for (const md of docs())
      for (const r of PERSONA_DROPPED_REASONS) expect(md, r).toContain(r);
  });
  it("cap chat-script dari kode + cap prompt/total/preset/binding/globalExcludes muncul", () => {
    for (const md of docs()) {
      for (const v of Object.values(CHAT_SCRIPT_CAPS)) expect(md).toContain(String(v));
      for (const tok of ["32000", "64000", "50", "200", "100"])
        expect(md, tok).toMatch(new RegExp(`\\b${tok}\\b`));
      expect(md).toContain("**OFF**");
    }
  });
  it("token fakta scope/urutan/keyword/posisi muncul di dua bahasa", () => {
    const tokens = [
      "global", "apiKey", "combo", "provider", "model", "keyword",
      "combo > provider > model > apiKey > global > keyword",
      "global → apiKey → combo → provider → model → keyword",
      "prepend", "append", "contains", "exact", "prefix",
      "globalExcludes", "scopeEnabled", "exclusive",
      "[combo, model, provider]",
    ];
    for (const md of docs()) for (const t of tokens) expect(md, t).toContain(t);
  });
  it("label UI bold persis layar ID muncul di dua bahasa", () => {
    const labels = [
      "**Prompt Injection / Persona semua scope**",
      "**Tumpuk (stacking) semua scope aktif**",
      "**Chat-script (riwayat sisipan)**",
      "**Nama preset**", "**Id preset**",
      "**Prompt persona (system terdepan)**",
      "**Posisi**", "**Prepend (depan)**", "**Append (belakang)**",
      "**Mode**", "**System prompt**", "**Chat-script**",
      "**Global**", "**Per API key**", "**Per combo**",
      "**Per provider**", "**Per model**",
      "**Scope aktif**", "**Aktif**", "**Eksklusif**",
      "**Simpan persona**", "**+ Tambah preset**",
    ];
    for (const md of docs()) for (const l of labels) expect(md, l).toContain(l);
  });
  it("link internal target sama EN/ID, ada, tanpa /en/ atau /id/", () => {
    const [en, id] = docs();
    expect(links(en)).toEqual(links(id));
    expect(links(en)).toContain("../settings/");
    for (const target of links(en)) expect(target, target).not.toMatch(/\.md($|#)/);
    const cfg = read("gitbook/constants/docsConfig.js");
    const navSlugs = [...cfg.matchAll(/slug:\s*"([^"]*)"/g)].map((m) => m[1]);
    const navSet = new Set(navSlugs);
    expect(navSlugs.filter((slug) => slug === "dashboard/settings")).toHaveLength(1);
    for (const target of links(en)) {
      expect(target).not.toMatch(/^\/(en|id)\//);
      expect(target).not.toContain("/en/");
      expect(target).not.toContain("/id/");
      expect(target, target).toMatch(/^\.\.\/[a-z0-9-]+\/(#.*)?$/);
      const resolved = posix.normalize(
        posix.join("dashboard/persona", target.split("#")[0])).replace(/\/$/, "");
      expect(resolved, target).toBe("dashboard/settings");
      expect(navSet.has(resolved), `nav ${resolved}`).toBe(true);
      expect(exists(`gitbook/content/en/${resolved}.md`), `en ${resolved}`).toBe(true);
      expect(exists(`gitbook/content/id/${resolved}.md`), `id ${resolved}`).toBe(true);
    }
  });

  it("legacy per-combo Routing + gerbang keyword binding disebut dua bahasa", () => {
    const [en, id] = docs();
    for (const md of [en, id])
      for (const t of ["legacy", "Routing", "**Preset persona (array JSON)**"])
        expect(md, t).toContain(t);
    expect(en).toMatch(/at least one binding/i);
    expect(id).toMatch(/minimal satu binding/i);
    expect(en).toContain("below the combo binding");
    expect(en).toContain("above the provider");
    expect(en).toContain("combo layer position");
    expect(id).toContain("di bawah binding combo");
    expect(id).toContain("di atas provider");
    expect(id).toContain("posisi lapis combo");
  });
  it("opt-out total hanya selama scope-nya aktif; scope mati global tetap terpasang", () => {
    const [en, id] = docs();
    expect(en).toContain("while its scope is active");
    expect(en).toContain("global layer is still applied");
    expect(id).toContain("selama scope-nya aktif");
    expect(id).toContain("lapis global tetap terpasang");
  });
  it("EN label asli Fitur (feature flag), bukan Features card karangan", () => {
    const [en] = docs();
    expect(en).toContain("**Fitur (feature flag)**");
    expect(en).not.toContain("Features card");
  });
});
