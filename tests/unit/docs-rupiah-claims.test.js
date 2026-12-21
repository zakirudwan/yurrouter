/**
 * D3 rupiah: penghematan rupiah milik Usage (kartu Penghematan Smart
 * Routing di Usage Overview legacy), BUKAN Token Saver. Token Saver
 * hanya memampatkan. Klaim cap IDR per-key bukan penghematan dan
 * wajib tetap ada.
 */
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (p) => readFileSync(join(ROOT, p), "utf-8");
const exists = (p) => existsSync(join(ROOT, p));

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
const links = (md) => [...md.matchAll(/\]\(([^)]+)\)/g)].map((m) => m[1]);

describe("D3 anti-klaim Token Saver-rupiah", () => {
  it("README: Token Saver bukan rupiah, Usage memuat penghematan rupiah dua bahasa", () => {
    const readme = read("README.md");
    expect(readme).not.toContain("| **Token Saver** | Penghematan dalam rupiah |");
    expect(readme).not.toContain("| **Token Saver** | Savings in rupiah |");
    // Baris tabel menu Usage (ID + EN) menyebut penghematan rupiah.
    const usageRows = readme.split("\n").filter((l) => l.startsWith("| **Usage** |"));
    expect(usageRows).toHaveLength(2);
    expect(usageRows.some((l) => /penghematan/i.test(l) && /rupiah/i.test(l))).toBe(true);
    expect(usageRows.some((l) => /savings/i.test(l) && /rupiah/i.test(l))).toBe(true);
    // Baris Token Saver = kompresi RTK.
    const tsRows = readme.split("\n").filter((l) => l.startsWith("| **Token Saver** |"));
    expect(tsRows).toHaveLength(2);
    for (const row of tsRows) {
      expect(row).toMatch(/RTK/);
      expect(row.toLowerCase()).not.toContain("rupiah");
    }
  });
  it("token-saver.md dua bahasa: langkah 6 arahkan Usage, Token Saver hanya memampatkan", () => {
    for (const lang of ["en", "id"]) {
      const md = read(`gitbook/content/${lang}/dashboard/token-saver.md`);
      expect(md, lang).not.toMatch(/penghematan rupiah|rupiah savings/i);
      expect(md, lang).toContain("../usage/");
      expect(md, lang).toMatch(/only compresses|hanya memampatkan/i);
    }
  });
  it("pricing.md dua bahasa: Usage cost and savings, bukan Token Saver cost estimates", () => {
    const en = read("gitbook/content/en/dashboard/pricing.md");
    const id = read("gitbook/content/id/dashboard/pricing.md");
    expect(en).not.toContain("Token Saver cost estimates");
    expect(id).not.toContain("estimasi biaya di Usage dan Token Saver");
    expect(en.toLowerCase()).toContain("usage cost and savings");
    expect(id.toLowerCase()).toContain("biaya dan penghematan");
    expect(id).toContain("Usage");
  });
  it("guard cap IDR per-key tetap ada (index/quick-start tidak disentuh)", () => {
    expect(read("gitbook/content/en/index.md")).toContain("per-key token/USD/IDR quota caps");
    expect(read("gitbook/content/en/getting-started/quick-start.md")).toContain("per-key token/USD/IDR caps");
    expect(read("gitbook/content/id/getting-started/quick-start.md")).toContain("cap per-key token/USD/Rp");
  });
  it("tes terdaftar di allowlist ci.yml", () => {
    expect(read(".github/workflows/ci.yml")).toContain("unit/docs-rupiah-claims.test.js");
  });
});

describe("D3 metodologi penghematan di usage.md", () => {
  it("bagian Penghematan Smart Routing dalam rupiah ada dua bahasa + Careful EN", () => {
    const en = read("gitbook/content/en/dashboard/usage.md");
    const id = read("gitbook/content/id/dashboard/usage.md");
    expect(id).toContain("Penghematan Smart Routing");
    expect(id.toLowerCase()).toContain("dalam rupiah");
    expect(en).toContain("Penghematan Smart Routing");
    expect(en.toLowerCase()).toContain("savings in rupiah");
    expect(en).toMatch(/^## Careful$/m);
    expect(id).toMatch(/^## Hati-hati$/m);
  });
  it("token kunci metodologi dua bahasa", () => {
    const en = read("gitbook/content/en/dashboard/usage.md");
    const id = read("gitbook/content/id/dashboard/usage.md");
    for (const md of [en, id]) {
      for (const tok of [
        "open.er-api.com", "Compare", "manual", "legacy", "—",
        "7d", "30d", "all", "unknownRows", "USD",
      ]) expect(md, tok).toContain(tok);
    }
    expect(id).toContain("6 jam");
    expect(en).toContain("6 hours");
    expect(id.toLowerCase()).toContain("termahal");
    expect(en.toLowerCase()).toContain("most-expensive");
    expect(id.toLowerCase()).toContain("model default");
    expect(en.toLowerCase()).toContain("default model");
    expect(id.toLowerCase()).toContain("negatif");
    expect(en.toLowerCase()).toContain("negative");
    expect(id.toLowerCase()).toContain("stale");
    expect(en.toLowerCase()).toContain("stale");
  });
  it("paritas slug EN=ID; slug nav punya file (pengecualian preview + index)", () => {
    expect(slugs("id")).toEqual(slugs("en"));
    const cfg = read("gitbook/constants/docsConfig.js");
    const navSlugs = [...cfg.matchAll(/slug:\s*"([^"]*)"/g)].map((m) => m[1]);
    expect(navSlugs.filter((slug) => slug === "dashboard/usage")).toHaveLength(1);
    for (const slug of navSlugs) {
      if (slug === "" || slug === "preview") continue; // index + preview clickable, tanpa file md
      expect(exists(`gitbook/content/en/${slug}.md`), `en ${slug}`).toBe(true);
      expect(exists(`gitbook/content/id/${slug}.md`), `id ${slug}`).toBe(true);
    }
  });
  it("link di usage/token-saver resolve ke file ada dua bahasa", () => {
    for (const lang of ["en", "id"]) {
      for (const page of ["usage", "token-saver"]) {
        const md = read(`gitbook/content/${lang}/dashboard/${page}.md`);
        for (const target of links(md)) {
          if (/^https?:\/\//.test(target)) continue;
          const clean = target.split("#")[0].replace(/\/$/, "");
          if (!clean) continue;
          const rel = clean.endsWith(".md") ? clean : `${clean}.md`;
          const resolved = join(`gitbook/content/${lang}/dashboard`, page, rel); // link relatif dari URL halaman (../usage/ = dashboard/usage)
          expect(exists(resolved), `${lang}/${page} -> ${target}`).toBe(true);
        }
      }
    }
  });

  it("periode kartu ikut selector halaman Today/today default jatuh 30d, tanpa picker sendiri", () => {
    const en = read("gitbook/content/en/dashboard/usage.md");
    const id = read("gitbook/content/id/dashboard/usage.md");
    expect(en).toContain("Today");
    expect(en).toContain("`today`");
    expect(id).toContain("Today");
    expect(id).toContain("`today`");
    expect(en).toMatch(/no period picker of its own/i);
    expect(id).toMatch(/tidak punya pemilih periode sendiri/i);
  });
  it("urutan kurs manual < cache < open.er-api.com < stale dua bahasa", () => {
    for (const lang of ["en", "id"]) {
      const md = read(`gitbook/content/${lang}/dashboard/usage.md`).toLowerCase();
      const idx = ["manual", "cache", "open.er-api.com", "stale"].map((k) => md.indexOf(k));
      for (const i of idx) expect(i, lang).toBeGreaterThanOrEqual(0);
      expect(idx, lang).toEqual([...idx].sort((a, b) => a - b));
      expect(new Set(idx).size).toBe(4);
    }
  });
});
