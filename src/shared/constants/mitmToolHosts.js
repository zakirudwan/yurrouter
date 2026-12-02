/**
 * Per-tool DNS hosts — written to hosts file as 127.0.0.1 when MITM DNS is enabled.
 * Kept in sync with MITM routing; shared by Node (dnsConfig) and dashboard UI.
 */
const TOOL_HOSTS = {
  antigravity: ["daily-cloudcode-pa.googleapis.com", "cloudcode-pa.googleapis.com"],
  copilot: ["api.individual.githubcopilot.com"],
  kiro: ["runtime.us-east-1.kiro.dev", "q.us-east-1.amazonaws.com", "codewhisperer.us-east-1.amazonaws.com"],
  cursor: ["api2.cursor.sh"],
};

// Fase 3: host ekstra (Codex + alias Copilot/Cursor) SENGAJA tidak masuk
// TOOL_HOSTS — dnsConfig/manager/UI mengiterasi TOOL_HOSTS untuk menulis
// hosts-file, dan jalur itu tidak boleh menyala hanya karena kodenya ada.
// Routing SNI-nya ada di src/mitm/config.js di balik flag `mitm` (OFF).
// Pindahkan ke TOOL_HOSTS hanya bersama wiring UI + keputusan menyalakan.
const EXTRA_TOOL_HOSTS = {
  codex: ["chatgpt.com", "api.chatgpt.com"],
  copilot: ["api.githubcopilot.com"],
  cursor: ["api.cursor.com", "api2.cursor.com"],
};

module.exports = { TOOL_HOSTS, EXTRA_TOOL_HOSTS };
