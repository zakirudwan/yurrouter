import adapter from "@sveltejs/adapter-static";
import { sveltekit } from "@sveltejs/kit/vite";
import { defineConfig } from "vite";

// Dashboard v2: SPA statis murni (ssr=false di +layout.js), disajikan
// Next satu origin di /v2 oleh src/app/v2/[[...path]]/route.js.
// paths.base=/v2 membuat semua aset + rute klien berawalan /v2,
// jadi cookie sesi + fetch /api/... tetap satu origin dengan dashboard lama.
// (SvelteKit 3: konfigurasi lewat plugin Vite, bukan svelte.config.js.)
export default defineConfig({
  plugins: [
    sveltekit({
      adapter: adapter({
        pages: "build",
        assets: "build",
        fallback: undefined,
        precompress: false,
        strict: true,
      }),
      // relative:false WAJIB: default SvelteKit menulis aset relatif
      // (./_app/... di index, ../_app/... di sub-rute) yang dari URL
      // tanpa trailing slash (/v2, /v2/api-keys) ter-resolve ke /_app/...
      // → 404 → halaman putih kosong. Absolut /v2/_app/... selalu benar.
      paths: { base: "/v2", relative: false },
      prerender: {
        // Tautan ke dashboard lama (/dashboard/...) dan aset publik lama
        // (/logo-y.svg, /mascot.webp, /favicon.svg) memang di luar base
        // /v2 tapi satu origin — bukan halaman SvelteKit. Path di dalam
        // /v2 yang rusak tetap menggagalkan build.
        handleHttpError: ({ path, message }) => {
          if (path && !path.startsWith("/v2")) return;
          throw new Error(message);
        },
      },
    }),
  ],
  server: {
    // Dev saja: izinkan impor src/shared/navigation.js dari repo induk
    // (sumber nav tunggal). Build tidak butuh ini.
    fs: { allow: [".."] },
  },
});
