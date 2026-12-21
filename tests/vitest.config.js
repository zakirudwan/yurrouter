import { defineConfig } from "vitest/config";
import { transformWithOxc } from "vite";
import { resolve } from "path";
import { fileURLToPath } from "url";

const __dirname = fileURLToPath(new URL(".", import.meta.url));

// Komponen dashboard ditulis JSX di file .js (Next yang mentransform
// di produksi). Tes render (oauth-modal-remote-callback) mengimpor
// komponen asli, jadi transform JSX sempit hanya untuk
// src/shared/components/*.js — file lain tidak disentuh plugin ini.
// Ter-anchor ke path repo ini: regex path longgar ikut menangkap
// src/shared/components milik checkout/worktree lain yang kebetulan
// terimpor; prefix absolut dari __dirname membatasinya persis ke
// <repo>/src/shared/components/*.js (satu level, bukan subdir).
const sharedComponentsPrefix =
  resolve(__dirname, "../src/shared/components") + "/";
const sharedComponentsJsx = {
  name: "yurrouter-shared-components-jsx",
  enforce: "pre",
  async transform(code, id) {
    const filepath = id.split("?")[0];
    if (!filepath.startsWith(sharedComponentsPrefix)) return null;
    const rest = filepath.slice(sharedComponentsPrefix.length);
    if (rest.includes("/") || !rest.endsWith(".js")) return null;
    return transformWithOxc(code, filepath.replace(/\.js$/, ".jsx"), {
      jsx: { runtime: "automatic" },
    });
  },
};

export default defineConfig({
  plugins: [sharedComponentsJsx],
  test: {
    environment: "node",
    globals: true,
    include: ["**/*.test.js"],
    setupFiles: ["./setup.js"],
    // Don't scan into git worktrees nested under .claude/ — they carry their
    // own copies of the test files but lack an installed node_modules (open-sse,
    // etc.), which makes provider imports fail during collection.
    // Opt-in suites, excluded from the default (offline) run:
    //  - *.live.test.js  hits real provider endpoints (RUN_LIVE=1)
    //  - *.cloud.test.js imports ../../cloud/, which is not in this repo (RUN_CLOUD=1)
    //  - db-benchmark    needs the uninstalled lowdb package (RUN_BENCH=1)
    exclude: [
      "**/node_modules/**", "**/.claude/**", "**/dist/**",
      ...(process.env.RUN_LIVE ? [] : ["**/*.live.test.js"]),
      ...(process.env.RUN_CLOUD ? [] : ["**/*.cloud.test.js"]),
      ...(process.env.RUN_BENCH ? [] : ["**/db-benchmark.test.js"]),
    ],
    // Allow many it.concurrent cases (real provider smoke runs ~50 providers in parallel)
    maxConcurrency: 60,
    // Suppress noisy console output from handlers under test
    silent: false,
  },
  resolve: {
    // Use array form so subpath aliases (e.g. "@/lib/db/index.js") resolve correctly.
    alias: [
      { find: /^open-sse\//, replacement: resolve(__dirname, "../open-sse") + "/" },
      { find: "open-sse", replacement: resolve(__dirname, "../open-sse") },
      { find: /^@\//, replacement: resolve(__dirname, "../src") + "/" },
    ],
  },
});
