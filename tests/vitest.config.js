import { defineConfig } from "vitest/config";
import { resolve } from "path";
import { fileURLToPath } from "url";

const __dirname = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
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
