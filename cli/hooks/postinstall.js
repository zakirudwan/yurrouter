#!/usr/bin/env node

// Postinstall: warm-up SQLite deps into ~/.yurrouter/runtime so the first
// `yurrouter` start doesn't need network. Failure here is non-fatal —
// cli.js will retry at runtime if anything is missing.
// `npx yurrouter …` (npm_command=exec) is typically a one-shot `connect` — skip
// the runtime warm-up; cli.js self-heals it if the server is started later.
if (process.env.npm_command === "exec") process.exit(0);

const { ensureSqliteRuntime } = require("./sqliteRuntime");
const { ensureTrayRuntime } = require("./trayRuntime");
const { trayRuntimeWanted } = require("./trayGate");
const { ensureWreqRuntime } = require("./wreqRuntime");

try {
  ensureSqliteRuntime({ silent: false });
  console.log("[yurrouter] runtime SQLite deps ready");
} catch (e) {
  console.warn(`[yurrouter] runtime warm-up skipped: ${e.message}`);
}

try {
  const wreq = ensureWreqRuntime({ silent: false });
  if (wreq.ok) console.log("[yurrouter] OpenCode Free native runtime ready");
} catch (e) {
  console.warn(`[yurrouter] OpenCode Free native runtime skipped: ${e.message}`);
}

try {
  // Skip where no tray icon can ever appear (Windows PowerShell tray,
  // Android/Termux, headless Linux). cli.js self-heals on the first
  // graphical start, so installing from SSH/headless loses nothing.
  if (trayRuntimeWanted()) ensureTrayRuntime({ silent: false });
} catch (e) {
  console.warn(`[yurrouter] tray runtime skipped: ${e.message}`);
}

process.exit(0);
