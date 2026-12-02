// YurRouter Fase D (item 29) — halaman Evals.
//
// Penilaian kualitas model berkala (assessment): jalankan soal mini-
// benchmark (pool 18 soal, rotasi 6) terhadap satu model, skor determin-
// istik tanpa model judge. Eval HANYA manual (tombol di bawah) — tidak
// ada jadwal otomatis — dan menolak berjalan bila dimatikan atau bila
// estimasi token melebihi anggaran. Hasil tersimpan sebagai scan
// kind='eval' (satu store dengan Scan). Tren per model = daftar skor
// dari waktu ke waktu (tanpa library chart baru).
"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Badge, Button, Card, Input, ModelPicker } from "@/shared/components";
import { parseModelValue } from "@/shared/utils/modelValue";

const VERDICT_STYLE = {
  baik: { variant: "success", label: "BAIK" },
  cukup: { variant: "warning", label: "CUKUP" },
  kurang: { variant: "error", label: "KURANG" },
  gagal: { variant: "error", label: "GAGAL" },
};

function fmtTime(iso) {
  if (!iso) return "—";
  try { return new Date(iso).toLocaleString("id-ID"); } catch { return iso; }
}

/** Benar/total dari baris hasil (tests[0].evidence/detil, fallback skor). */
function correctOf(row) {
  const test = row?.tests?.[0];
  const details = test?.details;
  if (Array.isArray(details)) {
    const answered = details.filter((d) => d.answer && !String(d.answer).startsWith("(probe gagal")).length;
    const correct = details.filter((d) => d.correct).length;
    return { correct, answered, total: details.length };
  }
  return null;
}

export default function EvalsPageClient() {
  const [modelValue, setModelValue] = useState("");
  const [results, setResults] = useState([]);
  const [config, setConfig] = useState({ evalEnabled: false, evalBudgetTokens: 2000, evalMaxQuestions: 6 });
  const [running, setRunning] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [expandedId, setExpandedId] = useState(null);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch("/api/yur/evals", { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setResults(data.results || []);
        if (data.config) setConfig((c) => ({ ...c, ...data.config }));
      }
    } catch { /* refresh gagal = non-fatal */ }
  }, []);

  useEffect(() => { refresh(); }, [refresh]);

  const { provider, model } = useMemo(() => parseModelValue(modelValue), [modelValue]);
  const estimatedTokens = (config.evalMaxQuestions || 6) * 120;

  // Tren sederhana per model: skor dari waktu ke waktu (terbaru dulu).
  const trends = useMemo(() => {
    const byModel = new Map();
    for (const r of results) {
      const key = `${r.provider}/${r.model}`;
      if (!byModel.has(key)) byModel.set(key, []);
      byModel.get(key).push(r);
    }
    return [...byModel.entries()].map(([key, rows]) => ({
      key,
      rows: [...rows].sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt)).slice(-8),
    }));
  }, [results]);

  async function saveConfig(patch) {
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch("/api/yur/routing/config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Gagal menyimpan config");
      setConfig((c) => ({ ...c, ...patch }));
      setNotice("Config eval disimpan.");
    } catch (e) {
      setError(e?.message || "Gagal menyimpan config");
    } finally {
      setSaving(false);
    }
  }

  async function runEval() {
    if (!provider || !model) { setError("Pilih model dulu."); return; }
    setRunning(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch("/api/yur/evals/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider, model, maxQuestions: config.evalMaxQuestions }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Gagal menjalankan eval");
      setNotice(`Eval selesai: ${provider}/${model} — skor ${data.result?.score ?? "—"} (benar ${data.result?.correct ?? "?"}/${data.result?.total ?? "?"} soal, terjawab ${data.result?.answered ?? "?"}/${data.result?.total ?? "?"}), ${data.result?.tokensUsed ?? "?"} token dipakai.`);
      await refresh();
    } catch (e) {
      setError(e?.message || "Gagal menjalankan eval");
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-xl font-semibold">Evals — Penilaian Kualitas Model</h1>
      <p className="text-sm text-text-muted">
        Satu eval menjalankan {config.evalMaxQuestions} soal mini-benchmark (rotasi dari pool 18 soal) terhadap satu model
        dan menilai jawabannya secara deterministik — tanpa model judge. Eval hanya manual; tidak ada jadwal otomatis.
        Hasil tersimpan bersama riwayat Scan (kind &apos;eval&apos;).
      </p>

      <Card title="Model & Anggaran">
        <div className="flex flex-col gap-3">
          <ModelPicker value={modelValue} onChange={(v) => setModelValue(v)} label="Model yang dievaluasi" />
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={!!config.evalEnabled}
              onChange={(e) => saveConfig({ evalEnabled: e.target.checked })}
              disabled={saving}
            />
            Eval diaktifkan (tanpa ini tombol Jalankan menolak — pengaman kuota)
          </label>
          <div className="flex flex-wrap gap-3">
            <label className="flex flex-col gap-1 text-sm">
              Anggaran token per run
              <Input
                type="number" min={120}
                value={config.evalBudgetTokens}
                onChange={(e) => setConfig((c) => ({ ...c, evalBudgetTokens: Number(e.target.value) || 2000 }))}
                onBlur={() => saveConfig({ evalBudgetTokens: config.evalBudgetTokens })}
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              Jumlah soal per eval (maks 18)
              <Input
                type="number" min={1} max={18}
                value={config.evalMaxQuestions}
                onChange={(e) => setConfig((c) => ({ ...c, evalMaxQuestions: Math.max(1, Math.min(18, Number(e.target.value) || 6)) }))}
                onBlur={() => saveConfig({ evalMaxQuestions: config.evalMaxQuestions })}
              />
            </label>
          </div>
          <p className="text-sm text-text-muted">
            Estimasi satu run: ±{estimatedTokens} token ({config.evalMaxQuestions} soal × ±120 token).
            {estimatedTokens > config.evalBudgetTokens
              ? ` Melebihi anggaran ${config.evalBudgetTokens} token — eval akan menolak berjalan sampai anggaran dinaikkan atau soal dikurangi.`
              : ` Dalam anggaran ${config.evalBudgetTokens} token.`}
          </p>
          <div>
            <Button onClick={runEval} disabled={running || !provider || !model || !config.evalEnabled}>
              {running ? "Eval berjalan…" : "Jalankan eval"}
            </Button>
            {!config.evalEnabled && (
              <p className="mt-2 text-sm text-text-muted">Nyalakan dulu centang &quot;Eval diaktifkan&quot; di atas — eval mati secara default supaya kuota tidak terbakar tanpa keputusan pemilik.</p>
            )}
          </div>
          {error && <p className="text-sm text-red-500">{error}</p>}
          {notice && <p className="text-sm text-green-600">{notice}</p>}
        </div>
      </Card>

      <Card title="Tren per model (skor dari waktu ke waktu)">
        {trends.length === 0 ? (
          <p className="text-sm text-text-muted">Belum ada hasil eval.</p>
        ) : (
          <div className="flex flex-col gap-4">
            {trends.map((t) => (
              <div key={t.key}>
                <p className="text-sm font-medium">{t.key}</p>
                <div className="flex flex-col gap-1">
                  {t.rows.map((r) => (
                    <div key={r.id} className="flex items-center gap-2 text-sm">
                      <span className="w-36 shrink-0 text-text-muted">{fmtTime(r.createdAt)}</span>
                      <span className="h-3 rounded bg-blue-500/70" style={{ width: `${Math.max(2, r.score ?? 0)}%`, maxWidth: 200 }} />
                      <span>{r.score ?? "—"}</span>
                      <span className="text-text-muted">({r.verdict})</span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card title="Riwayat eval">
        {results.length === 0 ? (
          <p className="text-sm text-text-muted">Belum ada hasil eval.</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-text-muted">
                <th className="py-1">Model</th>
                <th className="py-1">Skor</th>
                <th className="py-1">Benar/total</th>
                <th className="py-1">Latensi</th>
                <th className="py-1">Tanggal</th>
                <th className="py-1">Detail</th>
              </tr>
            </thead>
            <tbody>
              {results.map((r) => {
                const ct = correctOf(r);
                const v = VERDICT_STYLE[r.verdict] || { variant: "default", label: String(r.verdict || "—").toUpperCase() };
                const details = r?.tests?.[0]?.details || [];
                return (
                  <tr key={r.id} className="border-t border-border align-top">
                    <td className="py-2">{r.provider}/{r.model}</td>
                    <td className="py-2">{r.score ?? "—"} <Badge variant={v.variant}>{v.label}</Badge></td>
                    <td className="py-2">{ct ? `${ct.correct}/${ct.total} soal (terjawab ${ct.answered}/${ct.total})` : "—"}</td>
                    <td className="py-2">{r.latencyMs != null ? `${(r.latencyMs / 1000).toFixed(1)} dtk` : "—"}</td>
                    <td className="py-2">{fmtTime(r.createdAt)}</td>
                    <td className="py-2">
                      {details.length > 0 && (
                        <Button variant="ghost" size="sm" onClick={() => setExpandedId(expandedId === r.id ? null : r.id)}>
                          {expandedId === r.id ? "Tutup" : "Lihat soal"}
                        </Button>
                      )}
                      {expandedId === r.id && (
                        <ul className="mt-1 list-disc pl-4 text-xs">
                          {details.map((d, i) => (
                            <li key={i}>
                              {d.id}: {d.correct ? "benar" : "salah"} — jawab: &quot;{d.answer}&quot; (harap: {d.expected})
                            </li>
                          ))}
                        </ul>
                      )}
                      {r.error && <p className="mt-1 text-xs text-red-500">{r.error}</p>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Card>
    </div>
  );
}
