// YurRouter Fase F (item 31) — halaman Radar.
//
// Katalog penemuan dari DATA LOKAL SAJA (satu panggilan ke agregator
// GET /api/yur/radar): combo yang ada, intel provider/model gratis,
// penawaran free pool, dan checklist penyiapan. Tiap seksi tahan data
// kosong — pesan kosong + tombol aksi, bukan error.

"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Badge, Button, Card } from "@/shared/components";

const STATUS_META = {
  healthy: { variant: "success", label: "SEHAT" },
  degraded: { variant: "warning", label: "TERGANGGU" },
  down: { variant: "error", label: "MATI" },
  idle: { variant: "default", label: "IDLE" },
};

function fmtPct(v) {
  return v === null || v === undefined ? "—" : `${Math.round(Number(v) * 100)}%`;
}

function fmtNum(v) {
  if (v === null || v === undefined) return "—";
  return Number(v).toLocaleString("id-ID");
}

function fmtLimit(v, unit) {
  if (v === null || v === undefined) return null;
  return `${fmtNum(v)} ${unit}`;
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

export default function RadarClient() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/yur/radar", { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "gagal memuat radar");
      setData(json);
    } catch (err) {
      setError(err?.message || "gagal memuat radar");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const combos = data?.combos || { items: [], total: 0, troubledCount: 0, presets: [] };
  const intel = data?.intel || { topFree: [], connectedProviders: [], connectedCount: 0, recentlyScanned: [], totalRankedFree: 0 };
  const offers = data?.offers || { items: [], total: 0, catalogTotal: 0 };
  const setup = data?.setup || { steps: [], doneCount: 0, totalCount: 0 };
  const availablePresets = (combos.presets || []).filter((p) => !p.exists);

  return (
    <div className="space-y-6">
      <Card
        title="Radar"
        subtitle="Katalog penemuan dari data lokal — combo, model gratis terbaik, penawaran free pool, dan langkah penyiapan"
        icon="radar"
        action={<Button variant="secondary" onClick={load} disabled={loading}>Muat ulang</Button>}
      >
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div className="rounded-[10px] bg-bg p-3">
            <div className="text-2xl font-semibold">{combos.total}</div>
            <div className="text-xs text-text-muted">combo</div>
          </div>
          <div className="rounded-[10px] bg-bg p-3">
            <div className="text-2xl font-semibold">{intel.connectedCount}</div>
            <div className="text-xs text-text-muted">provider terhubung</div>
          </div>
          <div className="rounded-[10px] bg-bg p-3">
            <div className="text-2xl font-semibold">{offers.total}</div>
            <div className="text-xs text-text-muted">penawaran gratis routable</div>
          </div>
          <div className="rounded-[10px] bg-bg p-3">
            <div className="text-2xl font-semibold">{setup.doneCount}/{setup.totalCount}</div>
            <div className="text-xs text-text-muted">langkah penyiapan selesai</div>
          </div>
        </div>
        {data?.checkedAt && (
          <p className="text-xs text-text-muted mt-4">
            Diperbarui {new Date(data.checkedAt).toLocaleString("id-ID")} · semua data dari database lokal, tanpa feed eksternal
          </p>
        )}
      </Card>

      {error && (
        <Card className="border-red-500/40">
          <p className="text-sm text-red-500">{error}</p>
        </Card>
      )}

      {/* 1. Combos */}
      <Card
        title="Combos"
        subtitle="Combo yang sudah dibuat + preset yang belum dipakai"
        icon="layers"
        action={
          <Link href="/dashboard/combos">
            <Button variant="secondary">Lihat Combo</Button>
          </Link>
        }
      >
        {loading && !data ? (
          <p className="text-sm text-text-muted">Memuat combo…</p>
        ) : combos.items.length === 0 ? (
          <EmptyState
            text="Belum ada combo. Buat combo pertama dari preset Cursor/Claude atau susun manual — combo menggabungkan beberapa model jadi satu nama."
            href="/dashboard/combos"
            cta="Buat combo"
          />
        ) : (
          <ul className="space-y-2">
            {combos.items.map((c) => {
              const meta = STATUS_META[c.status] || STATUS_META.idle;
              return (
                <li key={c.name} className="flex flex-wrap items-center gap-2 rounded-[10px] bg-bg px-3 py-2.5">
                  <span className="font-medium break-all flex-1 min-w-[140px]">{c.name}</span>
                  <span className="text-xs text-text-muted">{c.members} anggota · {fmtNum(c.requests24h)} req/24 jam · sukses {fmtPct(c.successRate)}</span>
                  <Badge variant={meta.variant}>{meta.label}</Badge>
                </li>
              );
            })}
          </ul>
        )}
        {combos.troubledCount > 0 && (
          <p className="text-sm text-amber-500 mt-3">{combos.troubledCount} combo bermasalah (terganggu/mati) — cek di halaman Combo.</p>
        )}
        {availablePresets.length > 0 && (
          <div className="mt-4">
            <p className="text-xs text-text-muted mb-2">Preset yang belum dibuat:</p>
            <div className="flex flex-wrap gap-2">
              {availablePresets.map((p) => (
                <span key={`${p.source}:${p.name}`} className="text-xs rounded-full border border-border-subtle px-2.5 py-1">
                  {p.name} <span className="text-text-muted">({p.source} · {p.models.length} model)</span>
                </span>
              ))}
            </div>
          </div>
        )}
      </Card>

      {/* 2. Intel */}
      <Card
        title="Intel"
        subtitle="Model gratis peringkat teratas, provider yang terhubung, dan model yang baru discan — dari health matrix & hasil scan lokal"
        icon="leaderboard"
        action={
          <Link href="/dashboard/free-rankings">
            <Button variant="secondary">Peringkat lengkap</Button>
          </Link>
        }
      >
        {loading && !data ? (
          <p className="text-sm text-text-muted">Memuat intel…</p>
        ) : (
          <div className="space-y-4">
            <div>
              <p className="text-xs font-semibold text-text-muted mb-2">MODEL GRATIS PERINGKAT TERATAS (24 JAM)</p>
              {intel.topFree.length === 0 ? (
                <p className="text-sm text-text-muted">Belum ada model gratis yang cukup data — pakai model gratis sampai tercatat di health matrix, atau tambah lewat Free Pool.</p>
              ) : (
                <ul className="space-y-2">
                  {intel.topFree.map((e) => (
                    <li key={`${e.provider}/${e.model}`} className="flex flex-wrap items-center gap-2 rounded-[10px] bg-bg px-3 py-2.5">
                      <span className="font-medium break-all flex-1 min-w-[140px]">{e.provider}/{e.model}</span>
                      {e.displayName && <span className="text-xs text-text-muted">{e.displayName}</span>}
                      <span className="text-sm">skor <b>{e.score === null ? "—" : Number(e.score).toFixed(1)}</b></span>
                      <span className="text-xs text-text-muted">sukses {fmtPct(e.successRate)}</span>
                      {!e.ranked && <Badge variant="warning">data belum cukup</Badge>}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <p className="text-xs font-semibold text-text-muted mb-2">PROVIDER TERHUBUNG</p>
              {intel.connectedProviders.length === 0 ? (
                <p className="text-sm text-text-muted">Belum ada provider terhubung — hubungkan satu dulu supaya ada yang bisa di-routing.</p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {intel.connectedProviders.map((p) => (
                    <span key={p} className="text-xs rounded-full border border-border-subtle px-2.5 py-1">{p}</span>
                  ))}
                </div>
              )}
            </div>
            <div>
              <p className="text-xs font-semibold text-text-muted mb-2">BARU LOLOS SCAN</p>
              {intel.recentlyScanned.length === 0 ? (
                <p className="text-sm text-text-muted">Belum ada hasil scan — jalankan scan liveness dari halaman Scan.</p>
              ) : (
                <ul className="space-y-2">
                  {intel.recentlyScanned.map((s) => (
                    <li key={`${s.provider}/${s.model}`} className="flex flex-wrap items-center gap-2 rounded-[10px] bg-bg px-3 py-2.5">
                      <span className="font-medium break-all flex-1 min-w-[140px]">{s.provider}/{s.model}</span>
                      {s.verdict && <Badge variant={s.verdict === "asli" || s.verdict === "hidup" ? "success" : "default"}>{String(s.verdict).toUpperCase()}</Badge>}
                      {s.scannedAt && <span className="text-xs text-text-muted">{new Date(s.scannedAt).toLocaleString("id-ID")}</span>}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </Card>

      {/* 3. Offers */}
      <Card
        title="Offers"
        subtitle="Penawaran free pool — model gratis yang routable beserta limitnya"
        icon="group"
        action={
          <Link href="/dashboard/free-pool">
            <Button variant="secondary">Lihat Free Pool</Button>
          </Link>
        }
      >
        {loading && !data ? (
          <p className="text-sm text-text-muted">Memuat penawaran…</p>
        ) : offers.items.length === 0 ? (
          <EmptyState
            text="Belum ada model gratis yang routable di katalog free pool. Tambah entri lewat halaman Free Pool atau tunggu sinkronisasi katalog."
            href="/dashboard/free-pool"
            cta="Buka Free Pool"
          />
        ) : (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {offers.items.map((o) => {
                const limits = [
                  fmtLimit(o.rpmLimit, "RPM"),
                  fmtLimit(o.tpmLimit, "TPM"),
                  fmtLimit(o.monthlyTokenBudget, "token/bulan"),
                  o.contextWindow ? `${fmtNum(o.contextWindow)} konteks` : null,
                ].filter(Boolean);
                return (
                  <div key={`${o.provider}/${o.modelId}`} className="rounded-[10px] bg-bg p-3">
                    <div className="font-medium break-all">{o.displayName || o.modelId}</div>
                    <div className="text-xs text-text-muted break-all">{o.provider}/{o.modelId}</div>
                    <div className="flex flex-wrap gap-1.5 mt-2">
                      {o.power !== null && o.power !== undefined && <Badge variant="info">power {o.power}</Badge>}
                      {o.sizeLabel && <Badge variant="default">{o.sizeLabel}</Badge>}
                      {o.source && <Badge variant="default">{o.source}</Badge>}
                    </div>
                    <p className="text-xs text-text-muted mt-2">{limits.length ? limits.join(" · ") : "Tanpa limit tercatat"}</p>
                  </div>
                );
              })}
            </div>
            {offers.total > offers.items.length && (
              <p className="text-xs text-text-muted mt-3">Menampilkan {offers.items.length} dari {offers.total} penawaran — selengkapnya di Free Pool.</p>
            )}
          </>
        )}
      </Card>

      {/* 4. Setup */}
      <Card
        title="Setup"
        subtitle="Penyiapan langkah demi langkah — centang terisi otomatis dari data yang sudah ada"
        icon="route"
      >
        {setup.steps.length === 0 ? (
          <p className="text-sm text-text-muted">Memuat checklist…</p>
        ) : (
          <ol className="space-y-2">
            {setup.steps.map((s, i) => (
              <li key={s.id} className="flex items-start gap-3 rounded-[10px] bg-bg px-3 py-2.5">
                <span className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold ${s.done ? "bg-green-500/15 text-green-500" : "bg-bg border border-border-subtle text-text-muted"}`}>
                  {s.done ? "✓" : i + 1}
                </span>
                <div className="flex-1 min-w-0">
                  <div className="font-medium text-sm">{s.label}</div>
                  <div className="text-xs text-text-muted">{s.detail}</div>
                </div>
                <Link href={s.href} className="shrink-0">
                  <Button variant="secondary">Buka</Button>
                </Link>
              </li>
            ))}
          </ol>
        )}
      </Card>
    </div>
  );
}
