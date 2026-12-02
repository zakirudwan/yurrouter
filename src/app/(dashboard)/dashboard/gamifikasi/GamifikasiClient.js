// YurRouter Fase F (item 33) — halaman Gamifikasi.
//
// Badge + poin + leaderboard dari DATA LOKAL SAJA (satu panggilan ke
// GET /api/yur/gamification). Tahan data kosong — badge kosong + pesan
// ajakan, bukan error. Tanpa animasi berat, tanpa data luar.

"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Badge, Button, Card } from "@/shared/components";

function fmtNum(v) {
  if (v === null || v === undefined) return "—";
  return Number(v).toLocaleString("id-ID");
}

function fmtDate(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric" });
}

function EmptyState({ text, href, cta }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <p className="text-sm text-text-muted flex-1 min-w-[200px]">{text}</p>
      {href && (
        <Link href={href}>
          <Button variant="secondary">{cta}</Button>
        </Link>
      )}
    </div>
  );
}

export default function GamifikasiClient() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/yur/gamification", { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "gagal memuat gamifikasi");
      setData(json);
    } catch (err) {
      setError(err?.message || "gagal memuat gamifikasi");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const badges = data?.badges || [];
  const earned = badges.filter((b) => b.didapat);
  const notEarned = badges.filter((b) => !b.didapat);
  const leaderboard = data?.leaderboard || { combos: [], models: [] };
  const stats = data?.stats || {};

  return (
    <div className="space-y-6">
      <Card
        title="Gamifikasi"
        subtitle="Badge, poin, dan peringkat dari aktivitas lokal — tanpa target luar, tanpa misi harian"
        icon="emoji_events"
        action={<Button variant="secondary" onClick={load} disabled={loading}>Muat ulang</Button>}
      >
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div className="rounded-[10px] bg-bg p-3">
            <div className="text-2xl font-semibold">{fmtNum(data?.poin)}</div>
            <div className="text-xs text-text-muted">total poin</div>
            {data?.level && (
              <div className="text-xs text-text-muted">
                Level {data.level.level} · {data.level.title} ({data.level.tier}) · {fmtNum(data.level.xpToNextLevel)} XP ke level berikutnya
              </div>
            )}
          </div>
          <div className="rounded-[10px] bg-bg p-3">
            <div className="text-2xl font-semibold">{earned.length}/{badges.length}</div>
            <div className="text-xs text-text-muted">badge didapat</div>
          </div>
          <div className="rounded-[10px] bg-bg p-3">
            <div className="text-2xl font-semibold">{fmtNum(stats.routedRequests)}</div>
            <div className="text-xs text-text-muted">request ter-routing</div>
          </div>
          <div className="rounded-[10px] bg-bg p-3">
            <div className="text-2xl font-semibold">{fmtNum(stats.smartRequests)}</div>
            <div className="text-xs text-text-muted">request smart-routing</div>
          </div>
        </div>
        <p className="text-xs text-text-muted mt-4">
          Poin: +1 per request ter-routing · +10 per combo · +5 per provider terhubung · +20 bila scan liveness terakhir semua provider lolos.
        </p>
      </Card>

      {error && (
        <Card className="border-red-500/40">
          <p className="text-sm text-red-500">{error}</p>
        </Card>
      )}

      {/* Badge */}
      <Card
        title="Badge"
        subtitle="Didapat otomatis dari aktivitas — buka halaman ini lagi setelah memakai router untuk memperbarui"
        icon="emoji_events"
      >
        {loading && !data ? (
          <p className="text-sm text-text-muted">Memuat badge…</p>
        ) : badges.length === 0 ? (
          <EmptyState
            text="Belum ada badge. Hubungkan provider pertama, buat combo, lalu pakai router — badge pertama menanti."
            href="/dashboard/providers"
            cta="Hubungkan provider"
          />
        ) : (
          <div className="space-y-4">
            {earned.length > 0 && (
              <div>
                <p className="text-xs font-semibold text-text-muted mb-2">DIDAPAT ({earned.length})</p>
                <ul className="space-y-2">
                  {earned.map((b) => (
                    <li key={b.id} className="flex flex-wrap items-center gap-2 rounded-[10px] bg-bg px-3 py-2.5">
                      <span className="font-medium flex-1 min-w-[140px]">{b.nama}</span>
                      <span className="text-xs text-text-muted flex-1 min-w-[180px]">{b.deskripsi}</span>
                      <Badge variant="success">DIDAPAT</Badge>
                      {fmtDate(b.tanggalDidapat) && (
                        <span className="text-xs text-text-muted">{fmtDate(b.tanggalDidapat)}</span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {notEarned.length > 0 && (
              <div>
                <p className="text-xs font-semibold text-text-muted mb-2">BELUM DIDAPAT ({notEarned.length})</p>
                <ul className="space-y-2">
                  {notEarned.map((b) => (
                    <li key={b.id} className="flex flex-wrap items-center gap-2 rounded-[10px] bg-bg px-3 py-2.5 opacity-70">
                      <span className="font-medium flex-1 min-w-[140px]">{b.nama}</span>
                      <span className="text-xs text-text-muted flex-1 min-w-[180px]">{b.deskripsi}</span>
                      <span className="text-xs text-text-muted">Syarat: {b.syarat}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </Card>

      {/* Leaderboard combo */}
      <Card
        title="Peringkat Combo"
        subtitle="Combo dengan request terbanyak di log routing (top 5)"
        icon="leaderboard"
        action={
          <Link href="/dashboard/combos">
            <Button variant="secondary">Lihat Combo</Button>
          </Link>
        }
      >
        {loading && !data ? (
          <p className="text-sm text-text-muted">Memuat peringkat…</p>
        ) : (leaderboard.combos || []).length === 0 ? (
          <EmptyState
            text="Belum ada combo yang tercatat di log routing. Pakai combo lewat chat/API supaya muncul di peringkat."
            href="/dashboard/combos"
            cta="Buat combo"
          />
        ) : (
          <ol className="space-y-2">
            {(leaderboard.combos || []).map((c, i) => (
              <li key={c.name} className="flex flex-wrap items-center gap-2 rounded-[10px] bg-bg px-3 py-2.5">
                <span className="w-6 text-center font-bold">{i + 1}</span>
                <span className="font-medium break-all flex-1 min-w-[140px]">{c.name}</span>
                <span className="text-sm">{fmtNum(c.requests)} request</span>
              </li>
            ))}
          </ol>
        )}
      </Card>

      {/* Leaderboard model */}
      <Card
        title="Peringkat Model"
        subtitle="Model dengan request terbanyak di riwayat pemakaian (top 5)"
        icon="bar_chart"
        action={
          <Link href="/dashboard/usage">
            <Button variant="secondary">Lihat Usage</Button>
          </Link>
        }
      >
        {loading && !data ? (
          <p className="text-sm text-text-muted">Memuat peringkat…</p>
        ) : (leaderboard.models || []).length === 0 ? (
          <p className="text-sm text-text-muted">Belum ada pemakaian tercatat — pakai router dulu, model yang dipakai akan muncul di sini.</p>
        ) : (
          <ol className="space-y-2">
            {(leaderboard.models || []).map((m, i) => (
              <li key={`${m.provider}/${m.model}`} className="flex flex-wrap items-center gap-2 rounded-[10px] bg-bg px-3 py-2.5">
                <span className="w-6 text-center font-bold">{i + 1}</span>
                <span className="font-medium break-all flex-1 min-w-[140px]">{m.provider}/{m.model}</span>
                <span className="text-sm">{fmtNum(m.requests)} request</span>
              </li>
            ))}
          </ol>
        )}
      </Card>
    </div>
  );
}
