// YurRouter Fase 6 — Penghematan smart routing + rupiah (Fitur 7.1).
// Ditampilkan di halaman Usage yang sama (BUKAN dashboard baru); Usage
// bawaan tetap dipakai apa adanya. Angka penghematan warna pink #FFA8C5.
// Semua angka biaya adalah "estimasi" (bukan tagihan provider); harga yang
// tidak diketahui tampil "—", bukan Rp 0.
"use client";

import { useCallback, useEffect, useState } from "react";
import { Badge, Button, Card, Input, Select } from "@/shared/components";
import { useProviderModels } from "@/shared/hooks/useProviderModels";

function fmtUsd(micro) {
  if (micro === null || micro === undefined) return "—";
  const usd = micro / 1_000_000;
  if (Math.abs(usd) >= 1) return `$${usd.toFixed(2)}`;
  if (Math.abs(usd) >= 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(6)}`;
}

function fmtIdr(amount) {
  if (amount === null || amount === undefined) return "—";
  try {
    return new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 }).format(amount);
  } catch {
    return `Rp ${Math.round(amount).toLocaleString("id-ID")}`;
  }
}

export default function YurSavingsSection({ period = "30d" }) {
  const { groups } = useProviderModels();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [defaultModel, setDefaultModel] = useState("");
  const [budgetUsd, setBudgetUsd] = useState("0.50"); const [fxManual,setFxManual]=useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch(`/api/yur/savings?period=${encodeURIComponent(period)}`, { cache: "no-store" });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || "Gagal memuat penghematan");
      setData(d);
      setDefaultModel(d.settings?.defaultModel || "");
      setBudgetUsd(String(((d.settings?.compareBudgetMicroUsd || 500000) / 1_000_000).toFixed(2)));
    } catch (e) {
      setError(e?.message || "Gagal memuat penghematan");
    } finally {
      setLoading(false);
    }
  }, [period]);

  useEffect(() => { load(); }, [load]);

  const saveSettings = async () => {
    setSaving(true);
    setError("");
    try {
      const res = await fetch("/api/yur/savings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          defaultModel: defaultModel || null,
          compareBudgetMicroUsd: Math.round((Number(budgetUsd) || 0.5) * 1_000_000),
        }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || "Gagal menyimpan");
      load();
    } catch (e) {
      setError(e?.message || "Gagal menyimpan pengaturan");
    } finally {
      setSaving(false);
    }
  };

  const allModels = groups.flatMap((g) => g.models);

  return (
    <Card>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-base font-semibold text-text-main">Penghematan Smart Routing</h2>
        <Badge variant="default">estimasi</Badge>
        {data ? <span className="text-xs text-text-muted">{data.periodLabel} · {data.requests} request · {data.promptTokens.toLocaleString("id-ID")} in / {data.completionTokens.toLocaleString("id-ID")} out token</span> : null}
      </div>
      {loading ? (
        <p className="mt-3 text-sm text-text-muted">Memuat…</p>
      ) : error ? (
        <p className="mt-3 text-sm text-red-500">{error}</p>
      ) : data ? (
        <>
          <div className="mt-3 grid gap-3 sm:grid-cols-3">
            <div className="rounded-lg border border-border bg-bg p-3">
              <p className="text-xs text-text-muted">Biaya aktual (semua request tercatat)</p>
              <p className="mt-1 text-lg font-semibold text-text-main">{fmtUsd(data.actualMicroUsd)}</p>
              <p className="text-sm text-text-muted">{fmtIdr(data.actualIdr)}</p>
            </div>
            <div className="rounded-lg border border-[#FFA8C5]/40 bg-bg p-3">
              <p className="text-xs text-text-muted">Hemat vs semua-model-termahal</p>
              <p className="mt-1 text-lg font-semibold" style={{ color: "#FFA8C5" }}>
                {data.baselineExpensive ? fmtUsd(data.baselineExpensive.savingsMicroUsd) : "—"}
              </p>
              <p className="text-sm text-text-muted">
                {data.baselineExpensive ? `${fmtIdr(data.baselineExpensive.savingsIdr)} (baseline ${fmtUsd(data.baselineExpensive.microUsd)})` : "Harga termahal tidak diketahui"}
              </p>
            </div>
            <div className="rounded-lg border border-[#FFA8C5]/40 bg-bg p-3">
              <p className="text-xs text-text-muted">Hemat vs model default</p>
              <p className="mt-1 text-lg font-semibold" style={{ color: "#FFA8C5" }}>
                {data.baselineDefault?.savingsMicroUsd !== null && data.baselineDefault?.savingsMicroUsd !== undefined ? fmtUsd(data.baselineDefault.savingsMicroUsd) : "—"}
              </p>
              <p className="text-sm text-text-muted">
                {data.baselineDefault
                  ? data.baselineDefault.pricing
                    ? `${fmtIdr(data.baselineDefault.savingsIdr)} (baseline ${data.baselineDefault.model} ${fmtUsd(data.baselineDefault.microUsd)})`
                    : `Harga ${data.baselineDefault.model} tidak diketahui`
                  : "Model default belum diatur"}
              </p>
            </div>
          </div>
          {data.unknownRows > 0 ? (
            <p className="mt-2 text-xs text-text-muted">{data.unknownRows} request ({data.unknownPromptTokens.toLocaleString("id-ID")} in / {data.unknownCompletionTokens.toLocaleString("id-ID")} out token) harganya tidak diketahui — dikeluarkan dari penjumlahan, bukan dihitung Rp 0.</p>
          ) : null}
          <p className="mt-2 text-xs text-text-muted">
            Kurs {data.fxRate ? `Rp ${data.fxRate.toLocaleString("id-ID")} per USD (${data.fxDate || "tanggal tak diketahui"}, sumber ${data.fxSource})` : "tidak diketahui — rupiah tampil “—”"}.
            Biaya aktual memasukkan percobaan gagal yang tercatat, eskalasi, dan penilai. Hasil Compare tidak dihitung di sini.
          </p>
          <div className="mt-4 grid gap-3 border-t border-border pt-4 sm:grid-cols-3">
            <Select
              label="Model default (baseline kedua)"
              value={defaultModel}
              onChange={(e) => setDefaultModel(e.target.value)}
              options={allModels.map((m) => ({ value: m.id, label: `${m.providerId} / ${m.name}` }))}
              placeholder="Pilih model default…"
            />
            <Input
              label="Budget cap Compare (USD)"
              type="number" min={0.01} step={0.05}
              value={budgetUsd}
              onChange={(e) => setBudgetUsd(e.target.value)}
              hint="Satu Compare ditolak bila estimasinya melewati cap ini."
            />
            <Input label="Kurs manual Rp/USD (kosong=otomatis)" type="number" value={fxManual} onChange={(e)=>setFxManual(e.target.value)} hint="Dipakai cap Rupiah per-key. Kosongkan lalu simpan kurs untuk kembali otomatis." />
            <div className="flex items-end gap-2">
              <Button variant="primary" onClick={saveSettings} loading={saving} className="min-h-11 w-full sm:w-auto">Simpan pengaturan</Button>
              <Button variant="secondary" onClick={async()=>{await fetch("/api/yur/fx-rate",{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({rate:fxManual?Number(fxManual):null})});load();}}>Simpan kurs</Button>
            </div>
          </div>
        </>
      ) : null}
    </Card>
  );
}
