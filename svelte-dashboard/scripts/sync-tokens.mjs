// Sinkron token desain dari src/app/globals.css (sumber tunggal Fase 0)
// ke src/lib/tokens.css untuk dashboard Svelte. Jangan edit tokens.css
// manual — ubah globals.css, lalu build/dev menjalankan skrip ini.
//
// Yang diambil: deklarasi --color-*, --yr-*, --radius-*, --shadow-* dari
// blok :root dan .dark tingkat atas (bukan @theme Tailwind), urutan
// dipertahankan supaya override .dark tetap menang, plus blok
// prefers-reduced-motion yang mengosongkan durasi --yr-anim-*.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const globalsPath = resolve(here, "../../src/app/globals.css");
const outPath = resolve(here, "../src/lib/tokens.css");

const css = readFileSync(globalsPath, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

const WANTED = /^--(color|yr|radius|shadow)-/;

// Ambil isi blok untuk selektor persis di tingkat atas (brace matching).
function topLevelBlocks(source, selector) {
  const blocks = [];
  let depth = 0;
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "{") {
      // Selektor = teks sejak penutup blok sebelumnya di kedalaman 0.
      if (depth === 0) {
        const start = Math.max(source.lastIndexOf("}", i), source.lastIndexOf(";", i)) + 1;
        const sel = source.slice(start, i).trim();
        let d = 1;
        let j = i + 1;
        while (j < source.length && d > 0) {
          if (source[j] === "{") d += 1;
          else if (source[j] === "}") d -= 1;
          j += 1;
        }
        if (sel === selector) blocks.push(source.slice(i + 1, j - 1));
        i = j;
        continue;
      }
      depth += 1;
    } else if (ch === "}") {
      depth = Math.max(0, depth - 1);
    }
    i += 1;
  }
  return blocks;
}

function declarations(block) {
  return block
    .split(";")
    .map((d) => d.trim())
    .filter((d) => WANTED.test(d))
    .map((d) => `  ${d};`);
}

const parts = [
  "/* Dihasilkan scripts/sync-tokens.mjs dari src/app/globals.css — jangan edit manual. */",
];
for (const selector of [":root", ".dark"]) {
  const decls = topLevelBlocks(css, selector).flatMap(declarations);
  if (!decls.length) throw new Error(`sync-tokens: tidak ada token untuk ${selector} di globals.css`);
  parts.push(`${selector} {\n${decls.join("\n")}\n}`);
}
// Hormati preferensi gerak: sama seperti globals.css.
parts.push(
  "@media (prefers-reduced-motion: reduce) {\n  :root {\n    --yr-anim-fast: 0ms;\n    --yr-anim-base: 0ms;\n    --yr-anim-slow: 0ms;\n  }\n}"
);

writeFileSync(outPath, `${parts.join("\n\n")}\n`);
console.log(`[sync-tokens] ${outPath} ditulis dari globals.css`);
