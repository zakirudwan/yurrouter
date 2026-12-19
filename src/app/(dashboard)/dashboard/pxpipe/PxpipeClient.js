"use client";

import { useState, useEffect, useCallback } from "react";
import dynamic from "next/dynamic";

// Perf: recharts di-load malas, hanya saat chart benar-benar digambar.
// Placeholder 220px = tinggi chart hasil akhir, anti lonjakan layout (CLS).
const PxpipeChart = dynamic(() => import("./PxpipeChart"), {
  ssr: false,
  loading: () => (
    <div
      aria-hidden="true"
      className="animate-pulse rounded-lg border border-border bg-bg-subtle/50"
      style={{ height: 220 }}
    />
  ),
});
import { Card, Button, Input, Toggle } from "@/shared/components";

const fmtTokens = (n) => {
  if (n >= 1000000) return `${(n / 1000000).toFixed(2)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K`;
  return String(n || 0);
};

const fmtUptime = (ms) => {
  if (!ms || ms <= 0) return "—";
  const m = Math.floor(ms / 60000);
  const h = Math.floor(m / 60);
  return h > 0 ? `${h}h${String(m % 60).padStart(2, "0")}m` : `${m}m`;
};

const WINDOW_TABS = [
  { id: "today", label: "Today" },
  { id: "yesterday", label: "Yesterday" },
  { id: "last7d", label: "7 days" },
  { id: "last30d", label: "30 days" },
  { id: "all", label: "All time" },
];

const REASON_LABELS = {
  applied: "Prompt exceeded threshold",
  below_threshold: "Below size threshold",
  not_profitable: "Compression not profitable",
  below_min_chars: "Below minimum chars",
  below_min_tokens: "Below minimum tokens",
  unsupported_model: "Model not in allowlist",
  unsupported_format: "Non-Claude request format",
  timeout: "Compression timed out",
  transform_error: "Transform error",
  passthrough: "Passthrough",
  disabled: "Disabled",
  not_installed: "Not installed",
};

function SummaryCard({ label, value, sub, tone }) {
  return (
    <Card className="p-4">
      <p className="text-xs text-text-muted uppercase tracking-wide">{label}</p>
      <p className={`text-xl font-semibold mt-1 ${tone || ""}`}>{value}</p>
      {sub && <p className="text-xs text-text-muted mt-0.5">{sub}</p>}
    </Card>
  );
}

export default function PxpipeClient() {
  const [status, setStatus] = useState(null);
  const [health, setHealth] = useState(null);
  const [stats, setStats] = useState(null);
  const [logs, setLogs] = useState(null);
  const [windowId, setWindowId] = useState("last7d");
  const [loading, setLoading] = useState(true);
  // Pengelolaan PXPIPE (toggle/install/start/stop/restart/minChars)
  // tinggal di halaman sidebar ini — dulu dobel di Token Saver.
  const [pxpipeEnabled, setPxpipeEnabled] = useState(true);
  const [pxpipeAutoInstall, setPxpipeAutoInstall] = useState(true);
  const [pxpipeMinChars, setPxpipeMinChars] = useState(25000);
  const [pxpipeTimeoutMs, setPxpipeTimeoutMs] = useState(15000);
  const [actionLoading, setActionLoading] = useState(false);
  const [actionError, setActionError] = useState("");

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [statusRes, statsRes, logsRes] = await Promise.all([
        fetch("/api/pxpipe/status", { headers: { "Cache-Control": "no-store" } }),
        fetch("/api/pxpipe/stats"),
        fetch("/api/pxpipe/logs?limit=50"),
      ]);
      const statusData = await statusRes.json();
      setStatus(statusData);
      setPxpipeEnabled(!!statusData.enabled);
      setPxpipeAutoInstall(statusData.autoInstall !== false);
      if (typeof statusData.minChars === "number") setPxpipeMinChars(statusData.minChars);
      if (typeof statusData.timeoutMs === "number") setPxpipeTimeoutMs(statusData.timeoutMs);
      setStats(await statsRes.json());
      setLogs(await logsRes.json());
      const healthRes = await fetch("/api/pxpipe/health", { method: "POST" });
      setHealth(await healthRes.json());
    } catch {
      /* sections render placeholders */
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const patchSetting = async (patch) => {
    await fetch("/api/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
  };

  const pxpipeAction = async (endpoint) => {
    setActionError("");
    setActionLoading(true);
    try {
      const res = await fetch(`/api/pxpipe/${endpoint}`, { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `PXPIPE ${endpoint} failed`);
      await refresh();
    } catch (e) {
      setActionError(e.message);
    } finally {
      setActionLoading(false);
    }
  };

  const handlePxpipeEnabled = async (value) => {
    setPxpipeEnabled(value);
    await patchSetting({ pxpipeEnabled: value });
    // Menyalakan toggle = aktifkan beneran: start memasang (bila
    // pxpipeAutoInstall) + memuat modul. Mematikan = stop + nonaktifkan
    // pipeline supaya request berikutnya tidak memuat ulang diam-diam.
    await pxpipeAction(value ? "start" : "stop");
  };

  const handlePxpipeAutoInstall = async (value) => {
    setPxpipeAutoInstall(value);
    await patchSetting({ pxpipeAutoInstall: value });
  };

  const handlePxpipeMinCharsBlur = () => {
    const next = Math.max(0, Number(pxpipeMinChars) || 25000);
    setPxpipeMinChars(next);
    patchSetting({ pxpipeMinChars: next });
  };

  const handlePxpipeTimeoutBlur = () => {
    const raw = Math.round(Number(pxpipeTimeoutMs));
    const next = Number.isFinite(raw) && raw > 0
      ? Math.min(120000, Math.max(1000, raw))
      : 15000;
    setPxpipeTimeoutMs(next);
    patchSetting({ pxpipeTimeoutMs: next });
  };

  const w = stats?.windows?.[windowId];
  const statusLabel = !status
    ? "—"
    : status.installing
      ? "Installing…"
      : !status.installed
        ? "Not installed"
        : health?.healthy
          ? "Healthy"
          : status.running
            ? "Running"
            : "Stopped";

  return (
    <div className="space-y-6 p-6">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <h2 className="text-lg font-semibold flex items-center gap-2">
          <span className="material-symbols-outlined text-primary">image</span>
          PXPIPE Dashboard
        </h2>
        <div className="flex items-center gap-2">
          <a href="/dashboard/token-saver" className="text-xs text-primary underline hover:opacity-80">
            Token Saver
          </a>
          <Button size="sm" variant="ghost" onClick={refresh} disabled={loading}>
            {loading ? "Refreshing…" : "Refresh"}
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
        <SummaryCard
          label="Status"
          value={statusLabel}
          tone={health?.healthy ? "text-success" : status?.installed ? "text-warning" : "text-text-muted"}
          sub={status?.enabled ? (status?.ready ? "Enabled · loaded" : "Enabled in pipeline") : "Disabled in pipeline"}
        />
        <SummaryCard label="Version" value={status?.version ? `v${status.version}` : "—"} sub="pxpipe-proxy" />
        <SummaryCard label="Uptime" value={fmtUptime(status?.uptimeMs)} sub="module loaded" />
        <SummaryCard label="Requests" value={w ? w.requests.toLocaleString() : "—"} />
        <SummaryCard label="Compressed" value={w ? w.compressed.toLocaleString() : "—"} tone="text-success" />
        <SummaryCard label="Bypassed" value={w ? w.bypassed.toLocaleString() : "—"} />
      </div>

      <Card className="p-4">
        <h3 className="font-medium mb-1">Kelola PXPIPE</h3>
        <p className="text-sm text-text-muted mb-4">
          Compress prompts using multimodal encoding. Runs in-process — no
          extra server or environment variables required. Transforms large
          textual context into optimized images before sending to the LLM.
          On by default — the pxpipe-proxy package auto-installs on boot and
          only large Claude-format prompts are compressed (fail-open
          otherwise).{" "}
          <a
            href="https://github.com/teamchong/pxpipe"
            target="_blank"
            rel="noreferrer"
            className="text-primary underline hover:opacity-80"
          >
            (PXPIPE)
          </a>
        </p>
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <div className="min-w-0 flex-1">
            <p className="font-medium">Compress prompts as images</p>
            <p className="text-sm text-text-muted mt-1">
              Status: {statusLabel}
              {status?.version ? ` · v${status.version}` : ""}
            </p>
          </div>
          <Toggle
            checked={pxpipeEnabled}
            disabled={actionLoading}
            onChange={() => handlePxpipeEnabled(!pxpipeEnabled)}
          />
        </div>
        <div className="flex items-center justify-between gap-4 flex-wrap mt-4">
          <div className="min-w-0 flex-1">
            <p className="font-medium">Pasang otomatis saat boot</p>
            <p className="text-sm text-text-muted mt-1">
              Bila PXPIPE belum terpasang, paketnya dipasang otomatis saat
              server menyala.
            </p>
          </div>
          <Toggle
            checked={pxpipeAutoInstall}
            disabled={actionLoading}
            onChange={() => handlePxpipeAutoInstall(!pxpipeAutoInstall)}
          />
        </div>
        {health?.checks?.length > 0 && (
          <div className="flex flex-col gap-1 rounded border border-border p-3 mt-4">
            <p className="text-sm font-medium mb-1">Health check</p>
            {health.checks.map((check) => (
              <div key={check.id} className="flex items-center justify-between text-xs">
                <span className={check.ok ? "text-success" : "text-warning"}>
                  {check.ok ? "●" : "○"} {check.label}
                </span>
                {check.detail && (
                  <span className="text-text-muted font-mono truncate max-w-[50%]">{check.detail}</span>
                )}
              </div>
            ))}
            {health.error && (
              <p className="text-xs text-warning mt-1">{health.error}</p>
            )}
          </div>
        )}
        {!status?.installed ? (
          <div className="flex flex-col gap-2 mt-4">
            <p className="text-sm text-warning">PXPIPE is not installed.</p>
            <Button
              onClick={() => pxpipeAction("install")}
              fullWidth
              disabled={actionLoading || status?.installing}
            >
              {actionLoading || status?.installing ? "Installing…" : "Install"}
            </Button>
            <p className="text-xs text-text-muted">
              Installs the npm package <code className="font-mono">pxpipe-proxy</code> into
              the YurRouter data directory. May take a few minutes.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-2 mt-4">
            {status?.running ? (
              <>
                <Button onClick={() => pxpipeAction("restart")} variant="ghost" disabled={actionLoading}>
                  Restart
                </Button>
                <Button onClick={() => pxpipeAction("stop")} variant="ghost" disabled={actionLoading}>
                  Stop
                </Button>
              </>
            ) : (
              <Button onClick={() => pxpipeAction("start")} disabled={actionLoading}>
                {actionLoading ? "Starting…" : "Start"}
              </Button>
            )}
            <Button onClick={() => pxpipeAction("install")} variant="ghost" disabled={actionLoading}>
              Repair
            </Button>
            <a
              href="#logs"
              className="col-span-2 rounded border border-border px-4 py-2 text-center text-sm hover:bg-surface-2"
            >
              Open Logs
            </a>
          </div>
        )}
        <div className="flex flex-col gap-1 mt-4">
          <p className="text-sm font-medium">Minimum prompt size (chars)</p>
          <Input
            value={String(pxpipeMinChars)}
            onChange={(e) => setPxpipeMinChars(e.target.value)}
            onBlur={handlePxpipeMinCharsBlur}
            placeholder="25000"
            className="font-mono text-sm"
          />
          <p className="text-xs text-text-muted">
            Requests smaller than this bypass PXPIPE and are sent as-is.
          </p>
        </div>
        <div className="flex flex-col gap-1 mt-4">
          <p className="text-sm font-medium">Timeout kompresi (ms)</p>
          <Input
            value={String(pxpipeTimeoutMs)}
            onChange={(e) => setPxpipeTimeoutMs(e.target.value)}
            onBlur={handlePxpipeTimeoutBlur}
            placeholder="15000"
            className="font-mono text-sm"
          />
          <p className="text-xs text-text-muted">
            Batas waktu kompresi PXPIPE per request, 1000–120000 ms (bawaan 15000).
            Lewat batas = request dikirim apa adanya (fail-open).
          </p>
        </div>
        {actionError && (
          <p className="text-sm text-warning mt-3">{actionError}</p>
        )}
      </Card>

      <Card className="p-4">
        <div className="flex items-center justify-between flex-wrap gap-3 mb-4">
          <h3 className="font-medium">Token savings (estimated)</h3>
          <div className="flex items-center gap-1 rounded-lg border border-border bg-bg-subtle p-1">
            {WINDOW_TABS.map((tab) => (
              <button
                key={tab.id}
                onClick={() => setWindowId(tab.id)}
                className={`px-3 py-1 rounded-md text-xs font-medium transition-colors ${
                  windowId === tab.id
                    ? "bg-primary text-white shadow-sm"
                    : "text-text-muted hover:text-text hover:bg-bg-hover"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-center">
          <div>
            <p className="text-xs text-text-muted">Original tokens</p>
            <p className="text-lg font-semibold">{w ? fmtTokens(w.tokensBeforeEst) : "—"}</p>
          </div>
          <div>
            <p className="text-xs text-text-muted">After PXPIPE</p>
            <p className="text-lg font-semibold">{w ? fmtTokens(w.tokensAfterEst) : "—"}</p>
          </div>
          <div>
            <p className="text-xs text-text-muted">Saved</p>
            <p className="text-lg font-semibold text-success">{w ? fmtTokens(w.tokensSavedEst) : "—"}</p>
          </div>
          <div>
            <p className="text-xs text-text-muted">Reduction</p>
            <p className="text-lg font-semibold text-success">{w ? `${w.savedPct}%` : "—"}</p>
          </div>
        </div>
        <p className="text-xs text-text-muted mt-3">
          Estimates from body size before/after imaging; billed usage per request
          (recorded on the Usage page) remains the ground truth. Images generated:{" "}
          {w ? w.imagesGenerated.toLocaleString() : "—"} · avg compression time:{" "}
          {w ? `${w.avgCompressionMs}ms` : "—"} · errors: {w ? w.errors : "—"}
        </p>
      </Card>

      <Card className="p-4">
        <h3 className="font-medium mb-3">Tokens saved — last 30 days</h3>
        {stats?.timeline?.some((d) => d.tokensSavedEst > 0) ? (
          <PxpipeChart timeline={stats.timeline} />
        ) : (
          <div className="h-32 flex items-center justify-center text-text-muted text-sm">
            No savings recorded yet — PXPIPE is on by default; route a large Claude-format request (or check the toggle above).
          </div>
        )}
      </Card>

      <Card className="p-4">
        <h3 className="font-medium mb-3">History</h3>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-text-muted border-b border-border">
                <th className="py-2 pr-3">Time</th>
                <th className="py-2 pr-3">Model</th>
                <th className="py-2 pr-3 text-right">Original</th>
                <th className="py-2 pr-3 text-right">Compressed</th>
                <th className="py-2 pr-3 text-right">Saved</th>
                <th className="py-2 pr-3 text-right">%</th>
                <th className="py-2 pr-3 text-right">Duration</th>
                <th className="py-2">Status</th>
              </tr>
            </thead>
            <tbody>
              {(stats?.recent || []).slice(0, 50).map((ev, i) => (
                <tr key={`${ev.ts}-${i}`} className="border-b border-border/50">
                  <td className="py-1.5 pr-3 whitespace-nowrap text-text-muted">
                    {new Date(ev.ts).toLocaleString()}
                  </td>
                  <td className="py-1.5 pr-3 font-mono text-xs">{ev.provider ? `${ev.provider}/${ev.model}` : ev.model || "—"}</td>
                  <td className="py-1.5 pr-3 text-right font-mono text-xs">
                    {ev.applied ? fmtTokens(ev.tokensBeforeEst) : "—"}
                  </td>
                  <td className="py-1.5 pr-3 text-right font-mono text-xs">
                    {ev.applied ? fmtTokens(ev.tokensAfterEst) : "—"}
                  </td>
                  <td className="py-1.5 pr-3 text-right font-mono text-xs text-success">
                    {ev.applied ? fmtTokens(ev.tokensSavedEst) : "—"}
                  </td>
                  <td className="py-1.5 pr-3 text-right font-mono text-xs">
                    {ev.applied ? `${ev.savedPct}%` : "—"}
                  </td>
                  <td className="py-1.5 pr-3 text-right font-mono text-xs">
                    {ev.durationMs != null ? `${ev.durationMs}ms` : "—"}
                  </td>
                  <td className="py-1.5">
                    <span
                      className={`text-xs px-2 py-0.5 rounded ${
                        ev.applied
                          ? "bg-success/15 text-success"
                          : ev.reason === "transform_error" || ev.reason === "timeout"
                            ? "bg-danger/15 text-danger"
                            : "bg-warning/15 text-warning"
                      }`}
                      title={ev.detail || ""}
                    >
                      {ev.applied ? "Compressed" : REASON_LABELS[ev.reason] || ev.reason}
                    </span>
                  </td>
                </tr>
              ))}
              {(!stats?.recent || stats.recent.length === 0) && (
                <tr>
                  <td colSpan={8} className="py-6 text-center text-text-muted text-sm">
                    No PXPIPE activity yet
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>

      <Card className="p-4" id="logs">
        <h3 className="font-medium mb-3">PXPIPE Logs</h3>
        {logs?.installLog ? (
          <pre className="rounded bg-black/5 dark:bg-white/5 p-3 text-xs font-mono overflow-x-auto max-h-64 overflow-y-auto whitespace-pre-wrap">
            {logs.installLog}
          </pre>
        ) : (
          <p className="text-sm text-text-muted">No install log yet.</p>
        )}
      </Card>
    </div>
  );
}
