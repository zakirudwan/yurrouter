"use client";

// YurRouter Fase 3 (kandidat 13) — halaman Log Keamanan + Audit Log.
// Data dari /api/yur/security-log (flag securityLog; mati -> pesan 503).

import { useCallback, useEffect, useState } from "react";

const SEVERITY_LABEL = { critical: "Kritis", warn: "Peringatan", info: "Info" };
const SEVERITY_CLASS = {
  critical: "bg-red-500/10 text-red-600 dark:text-red-400",
  warn: "bg-amber-500/10 text-amber-600 dark:text-amber-400",
  info: "bg-surface-2 text-text-muted",
};

export default function SecurityLogClient() {
  const [kind, setKind] = useState("security");
  const [events, setEvents] = useState([]);
  const [summary, setSummary] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch(`/api/yur/security-log?kind=${kind}&limit=100`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(
          res.status === 503
            ? "Log keamanan belum diaktifkan (flag securityLog masih mati)."
            : data.error || `Gagal memuat log (HTTP ${res.status})`
        );
        setEvents([]);
        setSummary(null);
        return;
      }
      setEvents(data.events || []);
      setSummary(data.summary || null);
    } catch (e) {
      setError(String(e?.message || e));
    } finally {
      setLoading(false);
    }
  }, [kind]);

  useEffect(() => {
    let alive = true;
    (async () => {
      if (alive) await load();
    })();
    return () => { alive = false; };
  }, [load]);

  const clear = async () => {
    await fetch("/api/yur/security-log", { method: "DELETE" }).catch(() => {});
    load();
  };

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold text-text-main">Log Keamanan &amp; Audit</h1>
        <div className="ml-auto flex items-center gap-2">
          {[
            ["security", "Keamanan"],
            ["audit", "Audit"],
          ].map(([value, label]) => (
            <button
              key={value}
              type="button"
              onClick={() => setKind(value)}
              aria-pressed={kind === value}
              className={`cursor-pointer rounded-lg px-3 py-1.5 text-[13px] font-medium transition-colors ${
                kind === value ? "bg-brand-500 text-white" : "bg-surface-2 text-text-muted hover:text-text-main"
              }`}
            >
              {label}
            </button>
          ))}
          <button
            type="button"
            onClick={load}
            className="cursor-pointer rounded-lg bg-surface-2 px-3 py-1.5 text-[13px] font-medium text-text-muted transition-colors hover:text-text-main"
          >
            Muat ulang
          </button>
          <button
            type="button"
            onClick={clear}
            className="cursor-pointer rounded-lg bg-surface-2 px-3 py-1.5 text-[13px] font-medium text-text-muted transition-colors hover:text-red-500"
          >
            Kosongkan
          </button>
        </div>
      </div>

      {summary && (
        <p className="mb-4 text-sm text-text-muted">
          Total {summary.total} event — kritis {summary.counts.critical}, peringatan {summary.counts.warn},
          info {summary.counts.info}. Log tersimpan di memori server dan hilang saat restart.
        </p>
      )}
      {error && (
        <p role="alert" className="mb-4 rounded-lg bg-amber-500/10 px-3 py-2 text-sm text-amber-700 dark:text-amber-300">
          {error}
        </p>
      )}
      {loading ? (
        <p className="text-sm text-text-muted">Memuat…</p>
      ) : events.length === 0 && !error ? (
        <p className="text-sm text-text-muted">Belum ada event {kind === "audit" ? "audit" : "keamanan"} tercatat.</p>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border-subtle">
          <table className="w-full text-left text-sm">
            <thead className="bg-surface-2 text-text-muted">
              <tr>
                <th className="px-3 py-2 font-medium">Waktu</th>
                <th className="px-3 py-2 font-medium">Tingkat</th>
                <th className="px-3 py-2 font-medium">Event</th>
                <th className="px-3 py-2 font-medium">Pelaku / IP</th>
                <th className="px-3 py-2 font-medium">Detail</th>
              </tr>
            </thead>
            <tbody>
              {events.map((e) => (
                <tr key={e.id} className="border-t border-border-subtle align-top">
                  <td className="whitespace-nowrap px-3 py-2 text-text-muted">
                    {new Date(e.at).toLocaleString("id-ID")}
                  </td>
                  <td className="px-3 py-2">
                    <span className={`rounded-md px-2 py-0.5 text-xs font-medium ${SEVERITY_CLASS[e.severity] || SEVERITY_CLASS.info}`}>
                      {SEVERITY_LABEL[e.severity] || e.severity}
                    </span>
                  </td>
                  <td className="px-3 py-2 font-mono text-[13px] text-text-main">{e.type}</td>
                  <td className="px-3 py-2 text-text-muted">{[e.actor, e.ip].filter(Boolean).join(" · ") || "—"}</td>
                  <td className="max-w-md break-words px-3 py-2 text-text-muted">
                    {e.detail == null ? "—" : typeof e.detail === "string" ? e.detail : JSON.stringify(e.detail)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
