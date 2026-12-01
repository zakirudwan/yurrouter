// YurRouter Fase 6 — halaman Scan (Fitur 4 + notifikasi 7.2).
// Pilih provider + model, lalu: Cek Liveness (probe beneran, 1 token),
// Tes Ringan (~200 token, tidak pernah berlabel ASLI), Tes Komplek
// (identitas + bocoran prompt + mini-benchmark + tokenizer), atau Scan
// Onboarding untuk entri karantina. Di bawah: notifikasi kesehatan,
// tabel kesehatan model, daftar karantina, riwayat scan.
"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Badge, Button, Card, Input, Select } from "@/shared/components";
import { useProviderModels } from "@/shared/hooks/useProviderModels";

const VERDICT_STYLE = {
  asli: { variant: "success", label: "ASLI" },
  hidup: { variant: "success", label: "HIDUP" },
  "lolos-ringan": { variant: "info", label: "LOLOS RINGAN — BELUM TERVERIFIKASI" },
  curiga: { variant: "warning", label: "CURIGA" },
  palsu: { variant: "error", label: "PALSU" },
  dead: { variant: "error", label: "MATI" },
  mati: { variant: "error", label: "MATI" },
  rate_limited: { variant: "warning", label: "RATE LIMIT" },
  quota_exhausted: { variant: "warning", label: "KUOTA HABIS" },
  auth_failed: { variant: "error", label: "AUTH GAGAL" },
  error: { variant: "error", label: "ERROR" },
  healthy: { variant: "success", label: "SEHAT" },
  "belum-terverifikasi": { variant: "default", label: "BELUM TERVERIFIKASI" },
  "released-owner": { variant: "info", label: "DILEPAS MANUAL" },
};

function verdictBadge(v) {
  const s = VERDICT_STYLE[v] || { variant: "default", label: String(v || "—").toUpperCase() };
  return <Badge variant={s.variant}>{s.label}</Badge>;
}

function fmtTime(iso) {
  if (!iso) return "—";
  try { return new Date(iso).toLocaleString("id-ID"); } catch { return iso; }
}

export default function ScanPageClient() {
  const { groups, loading, error: loadError } = useProviderModels();
  const [providerId, setProviderId] = useState("");
  const [modelId, setModelId] = useState("");
  const [claimedModel, setClaimedModel] = useState("");
  const [manualModel, setManualModel] = useState("");
  const [running, setRunning] = useState("");
  const [error, setError] = useState("");
  const [lastResult, setLastResult] = useState(null);
  const [results, setResults] = useState([]);
  const [health, setHealth] = useState([]);
  const [quarantine, setQuarantine] = useState([]);
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [onboardingNote, setOnboardingNote] = useState("");

  const refresh = useCallback(async () => {
    try {
      const [scanRes, notifRes] = await Promise.all([
        fetch("/api/yur/scan", { cache: "no-store" }),
        fetch("/api/yur/notifications", { cache: "no-store" }),
      ]);
      const scanData = await scanRes.json().catch(() => ({}));
      if (scanRes.ok) {
        setResults(scanData.results || []);
        setHealth(scanData.health || []);
        setQuarantine(scanData.quarantine || []);
      }
      const notifData = await notifRes.json().catch(() => ({}));
      if (notifRes.ok) {
        setNotifications(notifData.notifications || []);
        setUnreadCount(notifData.unreadCount || 0);
      }
    } catch { /* refresh gagal = non-fatal */ }
  }, []);

  useEffect(() => { refresh(); }, [refresh]);

  const providerGroup = useMemo(
    () => groups.find((g) => g.providerId === providerId) || groups[0] || null,
    [groups, providerId]
  );
  const modelOptions = useMemo(() => providerGroup?.models || [], [providerGroup]);
  const activeModel = useMemo(
    () => modelOptions.find((m) => m.id === modelId) || modelOptions[0] || null,
    [modelOptions, modelId]
  );

  useEffect(() => { if (!providerId && groups.length > 0) setProviderId(groups[0].providerId); }, [groups, providerId]);
  useEffect(() => { if (activeModel && !modelId) setModelId(activeModel.id); }, [activeModel, modelId]);
  useEffect(() => { if (activeModel) setClaimedModel(activeModel.id); }, [activeModel]);

  const target = useMemo(() => {
    if (manualModel.trim()) {
      const raw = manualModel.trim();
      const i = raw.indexOf("/");
      return i > 0 ? { provider: raw.slice(0, i), model: raw.slice(i + 1) } : { provider: providerId, model: raw };
    }
    if (!activeModel) return null;
    const req = activeModel.requestModel || activeModel.id;
    const i = req.indexOf("/");
    return i > 0 ? { provider: req.slice(0, i), model: req.slice(i + 1) } : { provider: providerId, model: req };
  }, [manualModel, activeModel, providerId]);

  const runScan = async (action) => {
    if (!target) { setError("Pilih model dulu."); return; }
    setRunning(action);
    setError("");
    setOnboardingNote("");
    try {
      const res = await fetch("/api/yur/scan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, provider: target.provider, model: target.model, claimedModel: claimedModel.trim() || undefined }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Scan gagal (${res.status})`);
      if (action === "onboarding") {
        setLastResult(data.scan || null);
        setOnboardingNote(`${data.releaseNote || ""} ${data.released ? "" : ""}`);
      } else if (action === "masking") {
        setLastResult(data.final || data.light || null);
        if (data.escalated) setOnboardingNote("Tes Ringan CURIGA — otomatis lanjut ke Tes Komplek.");
      } else {
        setLastResult(data.result || null);
      }
      refresh();
    } catch (e) {
      setError(e?.message || "Scan gagal.");
    } finally {
      setRunning("");
    }
  };

  const releaseQuarantine = async (entry) => {
    setRunning(`release-${entry.provider}/${entry.modelId}`);
    try {
      const res = await fetch("/api/yur/scan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "release-quarantine", provider: entry.provider, model: entry.modelId, reason: "owner-manual-scan-page" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Gagal melepas karantina");
      setOnboardingNote(data.note || "");
      refresh();
    } catch (e) {
      setError(e?.message || "Gagal melepas karantina.");
    } finally {
      setRunning("");
    }
  };

  const dismissNotif = async (id) => {
    await fetch("/api/yur/notifications", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "dismiss", id }) }).catch(() => {});
    refresh();
  };

  const scanQuarantine = async (entry) => {
    setProviderId(entry.provider);
    setManualModel(`${entry.provider}/${entry.modelId}`);
    setClaimedModel(`${entry.provider}/${entry.modelId}`);
    await runScan("onboarding");
  };

  return (
    <div className="flex min-w-0 flex-col gap-4 px-1 sm:px-0">
      <div>
        <h1 className="text-xl font-semibold text-text-main">Scan</h1>
        <p className="text-sm text-text-muted">Pilih provider dan model, lalu scan. Liveness memakai probe beneran (1 token). Masking memakai Tes Ringan lalu Tes Komplek bila curiga. Skor + bukti ditampilkan — tidak pernah ada klaim 100%.</p>
      </div>

      {loadError ? <Card><p className="text-sm text-red-500">{loadError}</p></Card> : null}
      {error ? <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-500">{error}</div> : null}

      <Card>
        <div className="grid gap-3 sm:grid-cols-2">
          <Select
            label="Provider"
            value={providerGroup?.providerId || ""}
            onChange={(e) => { setProviderId(e.target.value); setModelId(""); setManualModel(""); }}
            options={groups.map((g) => ({ value: g.providerId, label: `${g.providerName} (${g.models.length})` }))}
            placeholder={loading ? "Memuat…" : "Pilih provider"}
            disabled={loading || groups.length === 0}
          />
          <Select
            label="Model"
            value={activeModel?.id || ""}
            onChange={(e) => { setModelId(e.target.value); setManualModel(""); }}
            options={modelOptions.map((m) => ({ value: m.id, label: m.name }))}
            placeholder={loading ? "Memuat…" : "Pilih model"}
            disabled={loading || modelOptions.length === 0}
          />
        </div>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <Input
            label="Model ID manual (opsional — bila tidak ada di daftar)"
            value={manualModel}
            onChange={(e) => setManualModel(e.target.value)}
            placeholder="mis. stub/fake-opus"
          />
          <Input
            label="Model yang diklaim (untuk tes masking)"
            value={claimedModel}
            onChange={(e) => setClaimedModel(e.target.value)}
            placeholder="mis. claude-opus-4"
            hint="Isi nama model sesuai klaim provider. Bila model kecil dilabeli model besar, isi klaim besarnya di sini."
          />
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          <Button variant="primary" icon="radar" onClick={() => runScan("liveness")} disabled={!!running || !target} loading={running === "liveness"} className="min-h-11">Cek Liveness</Button>
          <Button variant="secondary" icon="fact_check" onClick={() => runScan("masking")} disabled={!!running || !target} loading={running === "masking"} className="min-h-11">Tes Masking (ringan → komplek bila curiga)</Button>
          <Button variant="outline" icon="shield" onClick={() => runScan("onboarding")} disabled={!!running || !target} loading={running === "onboarding"} className="min-h-11">Scan Onboarding</Button>
        </div>
        {onboardingNote ? <p className="mt-3 text-sm text-text-muted">{onboardingNote}</p> : null}
      </Card>

      {lastResult ? (
        <Card>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold text-text-main">Hasil scan terakhir</h2>
            {verdictBadge(lastResult.verdict)}
            {typeof lastResult.score === "number" ? <Badge variant="default">Skor {lastResult.score}/100</Badge> : null}
            <span className="text-xs text-text-muted">{lastResult.provider}/{lastResult.model} · {lastResult.kind} · {fmtTime(lastResult.createdAt)}{lastResult.latencyMs ? ` · ${lastResult.latencyMs} mdtk` : ""}</span>
          </div>
          {lastResult.error ? <p className="mt-2 text-sm text-red-500">{lastResult.error}</p> : null}
          {Array.isArray(lastResult.tests) && lastResult.tests.length > 0 ? (
            <div className="mt-3 flex flex-col gap-2">
              {lastResult.tests.map((t, i) => (
                <div key={i} className="rounded-lg border border-border bg-bg p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-text-main">{t.name}</span>
                    {t.result === "pass" ? <Badge variant="success">Lolos</Badge>
                      : t.result === "fail" ? <Badge variant="error">Gagal</Badge>
                      : <Badge variant="default">Tidak dapat disimpulkan</Badge>}
                    {typeof t.score === "number" ? <span className="text-xs text-text-muted">skor {t.score}</span> : null}
                    <span className="text-xs text-text-muted">bobot {t.weight}%{t.strong ? " · tes kuat" : ""}</span>
                  </div>
                  <p className="mt-1 text-sm text-text-muted">{t.evidence || ""}</p>
                </div>
              ))}
            </div>
          ) : null}
          <p className="mt-3 text-xs text-text-muted">Tes Ringan tidak pernah berlabel ASLI — hanya “lolos ringan, belum terverifikasi”. Verdict PALSU mensyaratkan minimal 2 tes kuat gagal.</p>
        </Card>
      ) : null}

      <Card>
        <div className="flex items-center gap-2">
          <h2 className="text-base font-semibold text-text-main">Notifikasi</h2>
          {unreadCount > 0 ? <Badge variant="error">{unreadCount} aktif</Badge> : <Badge variant="success">Tidak ada yang aktif</Badge>}
        </div>
        {notifications.length === 0 ? (
          <p className="mt-2 text-sm text-text-muted">Belum ada notifikasi. Bila model mati, kena rate limit, kuota habis, atau auth gagal 3x berturut-turut, pemberitahuannya muncul di sini dan model itu dilewati routing.</p>
        ) : (
          <div className="mt-3 flex flex-col gap-2">
            {notifications.slice(0, 20).map((n) => (
              <div key={n.id} className="flex items-start justify-between gap-3 rounded-lg border border-border bg-bg p-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-text-main">{n.title}</span>
                    {n.status === "active" ? <Badge variant="error">Aktif</Badge> : n.status === "recovered" ? <Badge variant="success">Pulih</Badge> : <Badge variant="default">Ditutup</Badge>}
                  </div>
                  <p className="mt-1 text-sm text-text-muted">{n.message}</p>
                  <p className="mt-1 text-xs text-text-muted">{fmtTime(n.createdAt)}{n.resolvedAt ? ` · selesai ${fmtTime(n.resolvedAt)}` : ""}</p>
                </div>
                {n.status === "active" ? (
                  <Button variant="outline" size="sm" onClick={() => dismissNotif(n.id)} className="min-h-11">Tutup</Button>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card>
        <h2 className="text-base font-semibold text-text-main">Kesehatan model</h2>
        {health.length === 0 ? (
          <p className="mt-2 text-sm text-text-muted">Belum ada data kesehatan. Jalankan Cek Liveness atau kirim chat — status tiap model tercatat di sini.</p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-96 text-left text-sm">
              <thead><tr className="text-text-muted"><th className="py-2 pr-3">Model</th><th className="py-2 pr-3">Status</th><th className="py-2 pr-3">Gagal beruntun</th><th className="py-2 pr-3">Error terakhir</th><th className="py-2">Dicek</th></tr></thead>
              <tbody>
                {health.slice(0, 30).map((h) => (
                  <tr key={`${h.provider}/${h.model}`} className="border-t border-border">
                    <td className="py-2 pr-3 font-mono text-xs text-text-main">{h.provider}/{h.model}</td>
                    <td className="py-2 pr-3">{verdictBadge(h.status)}</td>
                    <td className="py-2 pr-3 text-text-main">{h.consecutiveFailures || 0}</td>
                    <td className="py-2 pr-3 text-text-muted">{h.lastError || "—"}</td>
                    <td className="py-2 text-text-muted">{fmtTime(h.lastCheckedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="mt-2 text-xs text-text-muted">Sisa kuota hanya tampil bila provider mengeksposnya — selain itu “tidak diketahui”. (Kolom kuota menyusul dari data free-pool.)</p>
      </Card>

      <Card>
        <h2 className="text-base font-semibold text-text-main">Karantina — entri baru menunggu scan onboarding</h2>
        {quarantine.length === 0 ? (
          <p className="mt-2 text-sm text-text-muted">Tidak ada entri karantina. Model baru dari feed katalog masuk sini sampai lolos scan onboarding.</p>
        ) : (
          <div className="mt-3 flex flex-col gap-2">
            {quarantine.map((q) => (
              <div key={`${q.provider}/${q.modelId}`} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-bg p-3">
                <div className="min-w-0">
                  <p className="font-mono text-xs text-text-main">{q.provider}/{q.modelId}</p>
                  <p className="text-xs text-text-muted">sumber {q.source} · ditemukan {fmtTime(q.fetchedAt)}</p>
                </div>
                <div className="flex gap-2">
                  <Button variant="primary" size="sm" onClick={() => scanQuarantine(q)} disabled={!!running} loading={running === "onboarding"} className="min-h-11">Scan onboarding</Button>
                  <Button variant="outline" size="sm" onClick={() => releaseQuarantine(q)} disabled={!!running} className="min-h-11">Lepas manual</Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card>
        <h2 className="text-base font-semibold text-text-main">Riwayat scan</h2>
        {results.length === 0 ? (
          <p className="mt-2 text-sm text-text-muted">Belum ada scan.</p>
        ) : (
          <div className="mt-3 flex flex-col gap-2">
            {results.slice(0, 20).map((r) => (
              <div key={r.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-bg p-3 text-sm">
                {verdictBadge(r.verdict)}
                <span className="font-mono text-xs text-text-main">{r.provider}/{r.model}</span>
                <span className="text-xs text-text-muted">{r.kind}{typeof r.score === "number" ? ` · skor ${r.score}` : ""}{r.latencyMs ? ` · ${r.latencyMs} mdtk` : ""} · {fmtTime(r.createdAt)}</span>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
