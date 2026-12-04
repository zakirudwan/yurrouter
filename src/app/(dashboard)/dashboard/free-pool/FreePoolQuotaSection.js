// Free-pool quota section (YurRouter Fase 4).
//
// Shared by the Free Pool page and the Quota Tracker page: one table of
// pool members with their per-key quota (used vs limit). Unknown limits
// render as "—", never 0 — a free tier the provider never published is
// unknown, not unlimited and not exhausted.

"use client";

import { useState, useEffect, useCallback } from "react";
import Card from "@/shared/components/Card";
import Badge from "@/shared/components/Badge";
// fmtLimit/fmtUsed lokal dulu memakai Number() mentah — string deskriptif
// jadi NaN (pola yang sama dengan bug Radar "NaN token/bulan"). Pakai
// fmtNum dari radarFormat.js: angka diformat id-ID, string deskriptif
// tampil apa adanya, null/undefined → "—".
import { fmtNum } from "@/lib/yur/radarFormat.js";

function fmtReset(resetAtMs) {
  if (!resetAtMs) return "—";
  const d = new Date(resetAtMs);
  const now = Date.now();
  const diffMin = Math.max(0, Math.round((resetAtMs - now) / 60000));
  if (diffMin < 60) return `${diffMin} mnt lagi`;
  if (diffMin < 60 * 24) return `${Math.floor(diffMin / 60)} jam ${diffMin % 60} mnt lagi`;
  return d.toLocaleString("id-ID", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

const STATUS_BADGE = {
  active: { label: "Aktif", variant: "success" },
  quarantine: { label: "Karantina", variant: "warning" },
  disabled: { label: "Nonaktif", variant: "default" },
  dead: { label: "Mati", variant: "error" },
};

export default function FreePoolQuotaSection({ compact = false }) {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/free-pool/quota");
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "gagal memuat kuota");
      setRows(Array.isArray(json.rows) ? json.rows : []);
    } catch (err) {
      setError(err?.message || "gagal memuat kuota");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  // Only routable, connected members consume quota — but show quarantined
  // rows too when they already have usage (e.g. after a scan promotes them).
  const visible = rows.filter((r) => r.connected && (r.routable || r.used.rpm > 0 || r.used.tpm > 0));
  const exhausted = visible.filter((r) => r.exhausted);

  return (
    <Card title="Free Pool — Kuota per Key" subtitle="Combo auto/free · kuota dihitung per akun provider, bukan per model">
      {loading ? (
        <p className="text-sm text-[var(--color-text-muted)]">Memuat kuota…</p>
      ) : error ? (
        <p className="text-sm text-red-500">{error} <button className="underline" onClick={load}>Coba lagi</button></p>
      ) : visible.length === 0 ? (
        <p className="text-sm text-[var(--color-text-muted)]">
          Belum ada provider free-pool yang terhubung. Hubungkan salah satu provider gratis (mis. AI Horde) di menu Providers, lalu katalog akan terisi otomatis.
        </p>
      ) : (
        <>
          <p className="text-sm text-[var(--color-text-muted)] mb-3">
            {visible.length} model terhubung{exhausted.length > 0 ? ` · ${exhausted.length} kuota habis (otomatis dilewati routing)` : " · semua bisa di-route"}.
            {" "}Batas yang tidak diketahui tampil "—", bukan 0.
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-[var(--color-text-muted)] border-b border-[var(--color-border)]">
                  <th className="py-2 pr-3 font-medium">Model</th>
                  <th className="py-2 pr-3 font-medium">RPM</th>
                  <th className="py-2 pr-3 font-medium">RPD</th>
                  <th className="py-2 pr-3 font-medium">TPM</th>
                  <th className="py-2 pr-3 font-medium">TPD</th>
                  <th className="py-2 pr-3 font-medium">Reset</th>
                  <th className="py-2 font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((r) => {
                  const badge = STATUS_BADGE[r.status] || STATUS_BADGE.active;
                  return (
                    <tr key={`${r.provider}/${r.modelId}`} className="border-b border-[var(--color-border)] last:border-0">
                      <td className="py-2 pr-3">
                        <div className="font-medium">{r.provider}/{r.modelId}</div>
                        {r.observedModelId && r.observedModelId !== r.modelId && (
                          <div className="text-xs text-[var(--color-text-muted)]">teramati sebagai {r.observedModelId}</div>
                        )}
                      </td>
                      <td className="py-2 pr-3 whitespace-nowrap">{fmtNum(r.used.rpm)} / {fmtNum(r.limits.rpm)}</td>
                      <td className="py-2 pr-3 whitespace-nowrap">{fmtNum(r.used.rpd)} / {fmtNum(r.limits.rpd)}</td>
                      <td className="py-2 pr-3 whitespace-nowrap">{fmtNum(r.used.tpm)} / {fmtNum(r.limits.tpm)}</td>
                      <td className="py-2 pr-3 whitespace-nowrap">{fmtNum(r.used.tpd)} / {fmtNum(r.limits.tpd)}</td>
                      <td className="py-2 pr-3 whitespace-nowrap">{r.exhausted ? fmtReset(r.resetAtMs) : "—"}</td>
                      <td className="py-2">
                        {r.exhausted ? (
                          <Badge variant="error">Habis{r.exhaustedReason && r.exhaustedReason !== "cooldown" ? ` (${r.exhaustedReason.toUpperCase()})` : ""}</Badge>
                        ) : (
                          <Badge variant={badge.variant}>{badge.label}</Badge>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {!compact && (
            <p className="text-xs text-[var(--color-text-muted)] mt-3">
              Kuota dicatat dari pemakaian nyata + batas yang dilaporkan provider saat kena 429. Model yang kuotanya habis dilewati otomatis dan dipakai lagi setelah jendela reset.
            </p>
          )}
        </>
      )}
    </Card>
  );
}
