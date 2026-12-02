// YurRouter Fase D (item 14) — halaman Peringkat Gratis.
//
// Tampilan di atas health matrix (item 19): model gratis diurutkan
// berdasarkan skor (S sukses Wilson 95% · L latensi · A probe liveness ·
// Q keaslian · C sisa kuota), dengan penyusutan ke prior 50 untuk data
// tipis. n < 20 → label "data belum cukup", dirankingkan di bawah yang
// cukup data. Model berverdict 'palsu' tidak diranking (daftar terpisah).
// JANGAN ELO dulu. Bobot/konstanta belum dikalibrasi — lihat catatan kaki.

"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Badge, Button, Card, Input, Select } from "@/shared/components";

const RANGE_OPTIONS = [
  { value: "1h", label: "1 jam terakhir" },
  { value: "24h", label: "24 jam terakhir" },
  { value: "7d", label: "7 hari terakhir" },
  { value: "30d", label: "30 hari terakhir" },
];

const VERDICT_META = {
  asli: { variant: "success", label: "ASLI" },
  "lolos-ringan": { variant: "info", label: "LOLOS RINGAN" },
  curiga: { variant: "warning", label: "CURIGA" },
  "belum-terverifikasi": { variant: "default", label: "BELUM TERVERIFIKASI" },
  palsu: { variant: "error", label: "PALSU" },
};

function fmtScore(v) {
  return v === null || v === undefined ? "—" : Number(v).toFixed(1);
}

function fmtPct(v) {
  return v === null || v === undefined ? "—" : `${Math.round(Number(v) * 100)}%`;
}

function fmtLatency(ms) {
  if (ms === null || ms === undefined) return "—";
  return ms >= 15000 ? "≥15 dtk" : `${Math.round(ms)} ms`;
}

function fmtQuota(v) {
  if (v === null || v === undefined) return "—";
  return `${Math.round(Number(v) * 100)}%`;
}

function BreakdownCell({ breakdown }) {
  const parts = [
    { k: "s", label: "S sukses" },
    { k: "l", label: "L latensi" },
    { k: "a", label: "A probe" },
    { k: "q", label: "Q keaslian" },
    { k: "c", label: "C kuota" },
  ];
  return (
    <div className="flex flex-col gap-1 min-w-[110px]">
      {parts.map(({ k, label }) => {
        const v = breakdown?.[k];
        return (
          <div key={k} className="flex items-center gap-1.5" title={label}>
            <span className="text-[11px] font-semibold text-text-muted w-3">{k.toUpperCase()}</span>
            <span className="flex-1 h-1.5 rounded bg-bg overflow-hidden">
              <span
                className="block h-full rounded bg-brand-500"
                style={{ width: `${v === null || v === undefined ? 0 : Math.round(v * 100)}%` }}
              />
            </span>
            <span className="text-[11px] text-text-muted w-8 text-right">
              {v === null || v === undefined ? "—" : v.toFixed(2)}
            </span>
          </div>
        );
      })}
    </div>
  );
}

export default function FreeRankingsClient() {
  const [data, setData] = useState(null);
  const [range, setRange] = useState("24h");
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const load = useCallback(async (r) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/yur/free-rankings?range=${encodeURIComponent(r)}`, { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "gagal memuat peringkat");
      setData(json);
    } catch (err) {
      setError(err?.message || "gagal memuat peringkat");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(range); }, [load, range]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = data?.rankings || [];
    if (!q) return list;
    return list.filter((e) =>
      `${e.provider}/${e.model}`.toLowerCase().includes(q) ||
      (e.displayName || "").toLowerCase().includes(q)
    );
  }, [data, query]);

  const summary = data?.summary || { total: 0, rankedCount: 0, insufficientCount: 0, excludedCount: 0 };

  return (
    <div className="min-w-0 max-w-full space-y-6">
      <Card
        padding="sm"
        className="min-w-0 overflow-hidden"
        title="Peringkat Gratis"
        subtitle="Model gratis terbaik menurut skor kesehatan — biar gampang milih yang paling bisa diandalkan"
        icon="leaderboard"
        action={<Button variant="secondary" onClick={() => load(range)} disabled={loading}>Muat ulang</Button>}
      >
        <div className="flex flex-wrap gap-3 items-end">
          <Select
            label="Rentang"
            options={RANGE_OPTIONS}
            value={range}
            onChange={(e) => setRange(e.target.value)}
            className="w-44 max-w-full"
          />
          <Input
            label="Cari model"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="mis. antigravity/gemini…"
            className="w-full min-w-0 max-w-xs"
          />
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-5">
          <div className="rounded-[10px] bg-bg p-3">
            <div className="text-2xl font-semibold">{summary.total}</div>
            <div className="text-xs text-text-muted">model gratis</div>
          </div>
          <div className="rounded-[10px] bg-bg p-3">
            <div className="text-2xl font-semibold">{summary.rankedCount}</div>
            <div className="text-xs text-text-muted">cukup data (diranking)</div>
          </div>
          <div className="rounded-[10px] bg-bg p-3">
            <div className="text-2xl font-semibold">{summary.insufficientCount}</div>
            <div className="text-xs text-text-muted">data belum cukup</div>
          </div>
          <div className="rounded-[10px] bg-bg p-3">
            <div className="text-2xl font-semibold">{summary.excludedCount}</div>
            <div className="text-xs text-text-muted">dikeluarkan (palsu)</div>
          </div>
        </div>
      </Card>

      {error && (
        <Card className="border-red-500/40">
          <p className="text-sm text-red-500">{error}</p>
        </Card>
      )}

      <Card padding="sm" className="min-w-0 overflow-hidden" title="Peringkat" subtitle={data ? `Diperbarui ${new Date(data.checkedAt).toLocaleString("id-ID")} · rentang ${data.range}` : "Memuat…"}>
        {loading && !data ? (
          <p className="text-sm text-text-muted">Memuat peringkat…</p>
        ) : filtered.length === 0 ? (
          <p className="text-sm text-text-muted">
            {query ? "Tidak ada model yang cocok dengan pencarian." : "Belum ada model gratis — tambah lewat halaman Free Pool atau pakai model gratis sampai tercatat di health matrix."}
          </p>
        ) : (
          <>
          <p className="mb-2 text-xs text-text-muted sm:hidden">Geser tabel ke samping untuk melihat kolom Breakdown dan seterusnya.</p>
          <div className="-mx-4 max-w-[calc(100%+2rem)] overflow-x-auto overscroll-x-contain px-4 pb-1">
            <table className="w-full min-w-[640px] text-sm">
              <thead>
                <tr className="text-left text-text-muted border-b border-border-subtle">
                  <th className="whitespace-nowrap py-2 pr-3 font-medium">#</th>
                  <th className="whitespace-nowrap py-2 pr-3 font-medium">Model</th>
                  <th className="whitespace-nowrap py-2 pr-3 font-medium">Skor</th>
                  <th className="whitespace-nowrap py-2 pr-3 font-medium">Breakdown</th>
                  <th className="whitespace-nowrap py-2 pr-3 font-medium">n</th>
                  <th className="whitespace-nowrap py-2 pr-3 font-medium">Sukses</th>
                  <th className="whitespace-nowrap py-2 pr-3 font-medium">p95</th>
                  <th className="whitespace-nowrap py-2 pr-3 font-medium">Keaslian</th>
                  <th className="whitespace-nowrap py-2 font-medium">Kuota</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((e) => {
                  const vMeta = VERDICT_META[e.authenticityVerdict] || VERDICT_META["belum-terverifikasi"];
                  return (
                    <tr key={`${e.provider}/${e.model}`} className="border-b border-border-subtle last:border-0 align-top">
                      <td className="py-3 pr-3 font-semibold">{e.rank ?? "—"}</td>
                      <td className="max-w-[200px] py-3 pr-3">
                        <div className="font-medium break-all">{e.provider}/{e.model}</div>
                        {e.displayName && <div className="text-xs text-text-muted">{e.displayName}</div>}
                        {!e.ranked && <div className="mt-1"><Badge variant="warning">data belum cukup</Badge></div>}
                      </td>
                      <td className="py-3 pr-3">
                        <span className="text-lg font-semibold">{fmtScore(e.score)}</span>
                        <span className="text-xs text-text-muted"> / 100</span>
                      </td>
                      <td className="py-3 pr-3"><BreakdownCell breakdown={e.breakdown} /></td>
                      <td className="py-3 pr-3">{e.n ?? "—"}</td>
                      <td className="py-3 pr-3">{fmtPct(e.successRate)}</td>
                      <td className="py-3 pr-3">{fmtLatency(e.p95LatencyMs)}</td>
                      <td className="whitespace-nowrap py-3 pr-3"><Badge variant={vMeta.variant}>{vMeta.label}</Badge></td>
                      <td className="whitespace-nowrap py-3">{fmtQuota(e.quotaHeadroom)}{e.quotaExhausted ? " (habis)" : ""}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          </>
        )}
        <p className="text-xs text-text-muted mt-4">
          Skor = 100 × (confidence × mentah + (1 − confidence) × 0,5); confidence = n/(n+10); mentah = rata-rata
          komponen S (Wilson 95% sukses, bobot 0,35), L (latensi, 0,2), A (Wilson probe liveness, 0,2),
          Q (keaslian, 0,15), C (sisa kuota, 0,1). Komponen yang tidak diketahui dibuang dan bobot
          dinormalisasi ulang. p95 adalah estimasi batas-atas bucket (bukan p95 eksak). Bobot belum
          dikalibrasi — tuning setelah ada data nyata.
        </p>
      </Card>

      {data && data.excluded && data.excluded.length > 0 && (
        <Card title="Dikeluarkan dari peringkat" subtitle="Model berverdict palsu — skor tidak dihitung">
          <ul className="space-y-2 text-sm">
            {data.excluded.map((e) => (
              <li key={`${e.provider}/${e.model}`} className="flex items-center gap-2">
                <Badge variant="error">PALSU</Badge>
                <span className="break-all">{e.provider}/{e.model}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
