/**
 * Regresi ikon vs subset font Material Symbols.
 *
 * Dashboard memuat subset lokal (src/app/material-symbols-subset.woff2,
 * dibuat scripts/subset-material-symbols.py), bukan font penuh 3,87 MB.
 * Ikon dirender lewat ligature GSUB: teks "expand_more" jadi glyph ikon
 * hanya bila subset punya ligature yang mengeja nama itu. Nama ikon yang
 * terpakai di kode tapi tidak ada di subset tampil sebagai teks mentah
 * kecil di layout — persis bug subset lama yang kehilangan 62 ikon
 * terpakai (termasuk expand_more/expand_less) karena daftar nama validnya
 * diambil dari index.d.ts paket, yang tidak sama dengan font-nya.
 *
 * Tes ini mengulang semantik script subset dari sisi hasil akhir:
 *   nama valid  = ligature GSUB font penuh (node_modules/material-symbols)
 *   ikon terpakai = literal di src + registry provider yang cocok nama valid
 *   wajib: ikon terpakai ⊆ ligature subset
 * Gagal? Jalankan ulang: python3 scripts/subset-material-symbols.py
 * lalu commit font hasilnya.
 *
 * Parser woff2/GSUB/post di bawah sengaja minimal (hanya yang dibutuhkan
 * untuk mengeja ligature) supaya tes hermetik: tanpa fonttools/Python.
 * Terverifikasi lawan fontTools: font penuh 4.262 nama ligature, subset
 * lama kehilangan 62 ikon terpakai, subset hasil script baru kehilangan 0.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliDecompressSync } from "node:zlib";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

// --- Parser woff2 minimal -------------------------------------------------
// Indeks tag tabel woff2 yang dikenal (urutan baku spesifikasi WOFF2).
const WOFF2_TAGS = [
  "cmap", "head", "hhea", "hmtx", "maxp", "name", "OS/2", "post", "cvt ",
  "fpgm", "glyf", "loca", "prep", "CFF ", "VORG", "EBDT", "EBLC", "gasp",
  "hdmx", "kern", "LTSH", "PCLT", "VDMX", "vhea", "vmtx", "BASE", "GDEF",
  "GPOS", "GSUB", "EBSC", "JSTF", "MATH", "CBDT", "CBLC", "COLR", "CPAL",
  "SVG ", "sbix", "acnt", "avar", "bdat", "bloc", "bsln", "cvar", "fdsc",
  "feat", "fmtx", "fvar", "gvar", "hsty", "just", "lcar", "mort", "morx",
  "opbd", "prop", "trak", "Zapf", "Silf", "Glat", "Gloc", "Feat", "Sill",
];

function woff2Tables(buf) {
  if (buf.toString("ascii", 0, 4) !== "wOF2") throw new Error("bukan woff2");
  const numTables = buf.readUInt16BE(12);
  const compressedSize = buf.readUInt32BE(20);
  let off = 48; // ukuran header woff2
  const base128 = () => {
    let value = 0;
    for (let i = 0; i < 5; i++) {
      const byte = buf[off++];
      value = (value << 7) | (byte & 0x7f);
      if (!(byte & 0x80)) return value;
    }
    throw new Error("UIntBase128 rusak di direktori tabel woff2");
  };
  const directory = [];
  for (let i = 0; i < numTables; i++) {
    const flags = buf[off++];
    const tagIndex = flags & 0x3f;
    const transformVersion = (flags >> 6) & 3;
    const tag = tagIndex === 63
      ? buf.toString("ascii", off, (off += 4))
      : WOFF2_TAGS[tagIndex];
    const origLength = base128();
    // Hanya glyf/loca yang punya transformLength (versi 3 = tanpa transform).
    const transformLength =
      (tag === "glyf" || tag === "loca") && transformVersion !== 3
        ? base128()
        : null;
    directory.push({ tag, length: transformLength ?? origLength });
  }
  const raw = brotliDecompressSync(buf.subarray(off, off + compressedSize));
  const tables = {};
  let pos = 0;
  for (const { tag, length } of directory) {
    tables[tag] = raw.subarray(pos, pos + length);
    pos += length;
  }
  return tables;
}

// Nama glyph dari tabel post format 2.0. Indeks < 258 adalah nama standar
// Macintosh; yang relevan untuk mengeja ligature hanya huruf/angka/underscore.
const STANDARD_GLYPH_CHARS = { 66: "_", 19: "0", 20: "1", 21: "2", 22: "3", 23: "4", 24: "5", 25: "6", 26: "7", 27: "8", 28: "9" };
for (let i = 0; i < 26; i++) STANDARD_GLYPH_CHARS[68 + i] = String.fromCharCode(97 + i);

function glyphNames(post) {
  if (post.readUInt32BE(0) !== 0x00020000) {
    throw new Error("tabel post bukan format 2.0 — nama glyph tidak terbaca");
  }
  const count = post.readUInt16BE(32);
  const custom = [];
  let pos = 34 + count * 2;
  while (pos < post.length) {
    const length = post[pos++];
    custom.push(post.toString("ascii", pos, pos + length));
    pos += length;
  }
  const names = [];
  for (let i = 0; i < count; i++) {
    const index = post.readUInt16BE(34 + i * 2);
    names.push(index >= 258 ? custom[index - 258] : (STANDARD_GLYPH_CHARS[index] ?? null));
  }
  return names;
}

const DIGIT_GLYPHS = {
  zero: "0", one: "1", two: "2", three: "3", four: "4",
  five: "5", six: "6", seven: "7", eight: "8", nine: "9",
};

function componentChar(glyphName) {
  if (glyphName == null) return null;
  if (glyphName.length === 1) return glyphName;
  if (glyphName === "underscore") return "_";
  if (glyphName.startsWith("digit_")) return DIGIT_GLYPHS[glyphName.slice(6)] ?? null;
  return null;
}

// Semua nama ikon yang dieja ligature GSUB font ini (termasuk alias yang
// nama glyph tujuannya beda, mis. "assessment" -> glyph insert_chart).
function ligatureNames(tables) {
  const names = glyphNames(tables.post);
  const gsub = tables.GSUB;
  const u16 = (offset) => gsub.readUInt16BE(offset);
  const result = new Set();

  const coverageGlyphs = (offset) => {
    const format = u16(offset);
    const glyphs = [];
    if (format === 1) {
      const count = u16(offset + 2);
      for (let i = 0; i < count; i++) glyphs.push(u16(offset + 4 + i * 2));
    } else if (format === 2) {
      const count = u16(offset + 2);
      for (let i = 0; i < count; i++) {
        const start = u16(offset + 4 + i * 6);
        const end = u16(offset + 6 + i * 6);
        for (let glyph = start; glyph <= end; glyph++) glyphs.push(glyph);
      }
    } else {
      throw new Error(`format coverage GSUB tidak dikenal: ${format}`);
    }
    return glyphs;
  };

  const readLigatureSubtable = (offset) => {
    if (u16(offset) !== 1) throw new Error("ligature subst bukan format 1");
    const coverage = coverageGlyphs(offset + u16(offset + 2));
    const setCount = u16(offset + 4);
    for (let i = 0; i < setCount; i++) {
      const setOffset = offset + u16(offset + 6 + i * 2);
      const ligatureCount = u16(setOffset);
      for (let j = 0; j < ligatureCount; j++) {
        const ligatureOffset = setOffset + u16(setOffset + 2 + j * 2);
        const componentCount = u16(ligatureOffset + 2);
        let spelled = componentChar(names[coverage[i]]);
        for (let k = 0; k < componentCount - 1 && spelled != null; k++) {
          const char = componentChar(names[u16(ligatureOffset + 4 + k * 2)]);
          spelled = char == null ? null : spelled + char;
        }
        if (spelled) result.add(spelled);
      }
    }
  };

  const lookupListOffset = u16(8);
  const lookupCount = u16(lookupListOffset);
  for (let i = 0; i < lookupCount; i++) {
    const lookupOffset = lookupListOffset + u16(lookupListOffset + 2 + i * 2);
    const type = u16(lookupOffset);
    const subtableCount = u16(lookupOffset + 4);
    for (let j = 0; j < subtableCount; j++) {
      const subtableOffset = lookupOffset + u16(lookupOffset + 6 + j * 2);
      if (type === 4) {
        readLigatureSubtable(subtableOffset);
      } else if (type === 7 && u16(subtableOffset + 2) === 4) {
        // Extension substitution yang membungkus ligature subst.
        readLigatureSubtable(subtableOffset + gsub.readUInt32BE(subtableOffset + 4));
      }
    }
  }
  return result;
}

function fontLigatures(path) {
  return ligatureNames(woff2Tables(readFileSync(path)));
}

// --- Koleksi ikon terpakai (semantik sama dengan script subset) ------------
// Cap panjang nama 64: nama ikon terpanjang di font penuh 43 karakter
// (signal_cellular_connected_no_internet_4_bar), jadi cap 40 diam-diam
// melewatkan ikon sah 41-43 karakter di script DAN tes ini.
const ICON_PATTERNS = [/["'`]([a-z0-9_]{2,64})["'`]/g, />\s*([a-z0-9_]{2,64})\s*</g];

// Direktori server/non-UI yang dikecualikan dari scan ikon, dicerminkan
// persis di scripts/subset-material-symbols.py (pin paritas di bawah):
// src/app/api (route handler), src/lib, src/sse, src/mitm (logika
// server; literal di sana mis. "notes" di compressionShadowEvents
// bukan ikon dashboard dan tidak boleh memaksa ligature subset).
const EXCLUDED_DIRS = [
  join(ROOT, "src", "app", "api"),
  join(ROOT, "src", "lib"),
  join(ROOT, "src", "sse"),
  join(ROOT, "src", "mitm"),
];

function collectUsedIcons(validNames) {
  const used = new Set();
  const scan = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (EXCLUDED_DIRS.includes(path)) continue;
        scan(path);
      } else if (/\.jsx?$/.test(entry.name)) {
        const text = readFileSync(path, "utf8");
        for (const pattern of ICON_PATTERNS) {
          for (const match of text.matchAll(pattern)) {
            if (validNames.has(match[1])) used.add(match[1]);
          }
        }
      }
    }
  };
  scan(join(ROOT, "src"));
  // display.icon tiap provider di registry dirender dashboard.
  scan(join(ROOT, "open-sse", "providers", "registry"));
  return used;
}

describe("subset Material Symbols — ikon terpakai vs ligature subset", () => {
  const fullNames = fontLigatures(
    join(ROOT, "node_modules", "material-symbols", "material-symbols-outlined.woff2"),
  );
  const subsetNames = fontLigatures(
    join(ROOT, "src", "app", "material-symbols-subset.woff2"),
  );
  const usedIcons = collectUsedIcons(fullNames);

  it("parser membaca ligature font penuh dan subset (bukan himpunan kosong)", () => {
    // Jangkar hasil ukur fontTools: font penuh 4.262 nama, terpakai ~315.
    // Batas bawah longgar supaya bump paket font tidak memecah tes, tapi
    // parser/koleksi yang diam-diam kosong tetap tertangkap.
    expect(fullNames.size).toBeGreaterThan(4000);
    expect(subsetNames.size).toBeGreaterThan(200);
    expect(usedIcons.size).toBeGreaterThan(200);
  });

  it("ikon yang dulu hilang dari subset kini punya ligature, termasuk alias", () => {
    // expand_more/expand_less: tidak ada di index.d.ts paket, jadi subset
    // lama tidak pernah mengumpulkannya. restore/assessment: alias yang
    // nama glyph tujuannya beda (history/insert_chart).
    for (const name of ["expand_more", "expand_less", "restore", "assessment"]) {
      expect(subsetNames.has(name), `ligature ${name} hilang dari subset`).toBe(true);
    }
  });

  it("setiap ikon terpakai di src + registry punya ligature di subset", () => {
    const missing = [...usedIcons].filter((name) => !subsetNames.has(name)).sort();
    expect(
      missing,
      "ikon terpakai tanpa ligature di subset (tampil sebagai teks mentah); " +
        "jalankan ulang python3 scripts/subset-material-symbols.py lalu commit fontnya",
    ).toEqual([]);
  });

  it("regex koleksi script + tes menampung nama ikon terpanjang font penuh", () => {
    const longest = [...fullNames].sort((a, b) => b.length - a.length)[0];
    // Jangkar: cap lama 40 memang kurang dari nama sah terpanjang.
    expect(longest.length).toBeGreaterThan(40);
    expect(longest.length).toBeLessThanOrEqual(64);
    // Pola tes ini menangkap nama terpanjang sebagai literal & teks JSX.
    for (const sample of [`"${longest}"`, `>${longest}<`]) {
      const hits = ICON_PATTERNS.flatMap((pattern) =>
        [...sample.matchAll(new RegExp(pattern.source, "g"))].map((m) => m[1]),
      );
      expect(hits, `pola tes melewatkan ${longest}`).toContain(longest);
    }
    // Script subset memakai cap yang sama (64), bukan 40.
    const script = readFileSync(
      join(ROOT, "scripts", "subset-material-symbols.py"),
      "utf8",
    );
    expect(script).not.toContain("{2,40}");
    expect(script.match(/\{2,64\}/g)?.length).toBeGreaterThanOrEqual(2);
  });

  it("used memuat ikon UI/registry kunci; eksklusi server dicerminkan script", () => {
    // Jangkar koleksi: expand_less (UI dashboard), assessment
    // (navigasi), auto_awesome (display.icon registry) wajib tetap
    // terkumpul sesudah eksklusi direktori server -- eksklusi tidak
    // boleh menelan ikon sungguhan.
    for (const name of ["expand_less", "assessment", "auto_awesome"]) {
      expect(usedIcons.has(name), `ikon ${name} tidak terkumpul`).toBe(true);
      expect(subsetNames.has(name), `ligature ${name} hilang dari subset`).toBe(true);
    }
    // Paritas: script subset mengecualikan 3 direktori server yang
    // sama (+ src/app/api yang sudah ada), bukan hanya tes ini.
    const script = readFileSync(
      join(ROOT, "scripts", "subset-material-symbols.py"),
      "utf8",
    );
    for (const dir of ["lib", "sse", "mitm"]) {
      expect(script, `script subset belum mengecualikan src/${dir}`).toContain(
        `SRC / "${dir}"`,
      );
    }
    expect(script).toContain('SRC / "app" / "api"');
  });

  it("subset tidak mengarang nama di luar font penuh", () => {
    const phantom = [...subsetNames].filter((name) => !fullNames.has(name)).sort();
    expect(phantom).toEqual([]);
  });
});
