// YurRouter Fase 6 — halaman Scan (Fitur 4 + notifikasi 7.2).
// Pilih provider + model, lalu: Cek Liveness (probe beneran, 1 token),
// Tes Ringan (~200 token, tidak pernah berlabel ASLI), Tes Komplek
// (identitas + bocoran prompt + mini-benchmark + tokenizer), atau Scan
// Onboarding untuk entri karantina. Di bawah: notifikasi kesehatan,
// tabel kesehatan model, daftar karantina, riwayat scan.
"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Badge, Button, Card, Input, ModelPicker, AccountPicker, Select } from "@/shared/components";
import { useProviderModels } from "@/shared/hooks/useProviderModels";
import useProviderStore from "@/store/providerStore";
import { ALIAS_TO_ID } from "@/shared/constants/providers";
import { filterModelsByConnection, parseModelValue, resolveProviderFromCatalog } from "@/shared/utils/modelValue";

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
  no_credentials: { variant: "default", label: "TIDAK DITES — TANPA API KEY" },
  stale: { variant: "default", label: "STALE" },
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
  // Item 3: akun terpilih (langkah ke-2). Kosong = belum dipilih / 1 akun.
  const [connectionId, setConnectionId] = useState("");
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
  // Fase 8: jadwal berkala, profil latensi, sampling, referensi, masking.
  const [schedules, setSchedules] = useState([]);
  const [latency, setLatency] = useState([]);
  const [references, setReferences] = useState([]);
  const [sampling, setSampling] = useState(null);
  const [masking, setMasking] = useState([]);
  const [referenceModel, setReferenceModel] = useState("");
  const [crossResult, setCrossResult] = useState(null);
  const [probe, setProbe] = useState({ baseUrl: "", apiKey: "", model: "", mode: "light" });
  const [probeManual, setProbeManual] = useState(false);
  const [probeResult, setProbeResult] = useState(null);
  const [probeRunning, setProbeRunning] = useState(false);
  // Jalur utama: scan provider/akun/model yang sudah dipilih di atas —
  // base URL + key tersimpan dipakai server, user tidak ketik ulang.
  const runProbeSaved = async () => {
    setProbeRunning(true); setError("");
    try {
      const res = await fetch("/api/yur/probe", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ connectionId, model: target?.model, mode: probe.mode, optionalTool: true, optionalErrorShape: true }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Probe gagal");
      setProbeResult(data.result);
    } catch (e) { setError(e.message); } finally { setProbeRunning(false); }
  };
  const runProbe = async () => {
    setProbeRunning(true); setError("");
    try {
      const res = await fetch("/api/yur/probe", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...probe, optionalTool: true, optionalErrorShape: true }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Probe gagal");
      setProbeResult(data.result);
    } catch (e) { setError(e.message); } finally { setProbeRunning(false); setProbe((s) => ({ ...s, apiKey: "" })); }
  };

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
        setSchedules(scanData.schedules || []);
        setLatency(scanData.latency || []);
        setReferences(scanData.references || []);
        setMasking(scanData.masking || []);
        setSampling(scanData.sampling || null);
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
  // Item 3: daftar model disaring ke akun terpilih (model live hanya
  // berlaku untuk akun sumbernya; model statis berlaku untuk semua akun).
  const modelOptions = useMemo(
    () => filterModelsByConnection(providerGroup?.models || [], connectionId),
    [providerGroup, connectionId]
  );
  // Akun default = koneksi pertama provider aktif; ikut berubah saat
  // provider berganti (bila akun lama tak ada di provider baru).
  useEffect(() => {
    const conns = providerGroup?.connections || [];
    if (conns.length === 0) { if (connectionId) setConnectionId(""); return; }
    if (!conns.some((c) => c.id === connectionId)) setConnectionId(conns[0].id);
  }, [providerGroup, connectionId]);
  // Fase A (item 4): ModelPicker mengembalikan nilai "alias/model".
  // Bila nilai itu tidak ada di opsi provider aktif (alias ≠ id, atau
  // model live per akun), jangan jatuh ke model pertama — hormati
  // pilihan pemetik sebagai entri sintetis; target di bawah memakai
  // requestModel-nya dan API scan mengkanonikalkan alias -> id.
  const activeModel = useMemo(() => {
    const found = modelOptions.find((m) => m.id === modelId);
    if (found || !modelId) return found || modelOptions[0] || null;
    // Model live akun lain tidak dihidupkan sebagai sintetis untuk akun ini.
    const inGroup = (providerGroup?.models || []).find((m) => m.id === modelId);
    if (inGroup?.connectionIds?.length && connectionId && !inGroup.connectionIds.includes(connectionId)) return modelOptions[0] || null;
    const parsed = parseModelValue(modelId);
    return { id: modelId, requestModel: modelId, name: parsed.label || modelId, providerId: providerId || parsed.provider };
  }, [modelOptions, modelId, providerId, providerGroup, connectionId]);

  // Katalog (id + alias) untuk memetakan alias pilihan pemetik ke id
  // provider pada Select provider di atas.
  const catalog = useProviderStore((s) => s.catalog);
  const handleModelPick = useCallback((nextValue) => {
    setModelId(nextValue);
    setManualModel("");
    // Grup pemilik model menang (custom node: prefix model != id grup,
    // mis. inferway/... milik node openai-compatible-*) supaya akun
    // ikut terpilih dan tombol Scan tidak disabled.
    const norm=(v)=>{const i=String(v).indexOf("/");return i<0?v:`${ALIAS_TO_ID[String(v).slice(0,i)]||String(v).slice(0,i)}/${String(v).slice(i+1)}`;}; const has = (g) => g.models.some((m) => norm(m.id) === norm(nextValue) || norm(m.requestModel||m.id) === norm(nextValue));
    const owner = groups.find((g) => g.providerId === providerId && has(g)) || groups.find(has);
    if (owner) {
      setProviderId(owner.providerId);
      const m = owner.models.find((x) => norm(x.id) === norm(nextValue) || norm(x.requestModel||x.id) === norm(nextValue));
      if (m?.connectionIds?.length && !m.connectionIds.includes(connectionId)) setConnectionId(m.connectionIds[0]);
      else if (!owner.connections?.some((c) => c.id === connectionId)) setConnectionId(owner.connections?.[0]?.id || "");
      return;
    }
    const parsed = parseModelValue(nextValue);
    if (parsed.provider) {
      const resolved = resolveProviderFromCatalog(catalog, parsed.provider)?.id
        || ALIAS_TO_ID[parsed.provider]
        || parsed.provider;
      if (groups.some((g) => g.providerId === resolved)) setProviderId(resolved);
    }
  }, [catalog, groups, providerId, connectionId]);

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

  const runScan = async (action, override = null) => {
    const scanTarget = override || target;
    if (!scanTarget) { setError("Pilih model dulu."); return; }
    setRunning(action);
    setError("");
    setOnboardingNote("");
    try {
      const res = await fetch("/api/yur/scan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, provider: scanTarget.provider, model: scanTarget.model, claimedModel: (override?.claimedModel || claimedModel).trim() || undefined, connectionId: override ? (override.connectionId || undefined) : (connectionId || undefined) }),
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

  // Fase 8: aksi jadwal / referensi / lintas provider.
  const postScanAction = async (payload, label) => {
    setRunning(label);
    setError("");
    try {
      const res = await fetch("/api/yur/scan", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Aksi gagal (${res.status})`);
      setOnboardingNote(data.note || data.message || "");
      if (data.test) setLastResult({ ...data.test, provider: target?.provider, model: target?.model, kind: "latensi", verdict: data.test.result === "pass" ? "hidup" : "belum-terverifikasi" });
      if (data.verdict || data.similarity !== undefined) setCrossResult(data);
      refresh();
      return data;
    } catch (e) {
      setError(e?.message || "Aksi gagal.");
      return null;
    } finally {
      setRunning("");
    }
  };

  const runCrossProvider = async () => {
    if (!target || !referenceModel.trim()) { setError("Isi model referensi (format provider/model)."); return; }
    setCrossResult(null);
    await postScanAction({ action: "cross-provider", provider: target.provider, model: target.model, claimedModel: claimedModel.trim() || undefined, referenceModel: referenceModel.trim() }, "cross-provider");
  };

  const scanQuarantine = async (entry) => {
    setProviderId(entry.provider);
    setManualModel(`${entry.provider}/${entry.modelId}`);
    setClaimedModel(`${entry.provider}/${entry.modelId}`);
    // Payload eksplisit dari entry — bukan closure target render lama.
    await runScan("onboarding", { provider: entry.provider, model: entry.modelId, claimedModel: `${entry.provider}/${entry.modelId}` });
  };

  return (
    <div className="flex min-w-0 flex-col gap-4 px-1 sm:px-0">
      <div>
        <h1 className="text-xl font-semibold text-text-main">Scan</h1>
        <p className="text-sm text-text-muted">Pilih provider, akun, model — lalu tekan satu tombol. Hasilnya skor + bukti, tidak pernah klaim 100%.</p>
      </div>

      {loadError ? <Card><p className="text-sm text-red-500">{loadError}</p></Card> : null}
      {error ? <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-500">{error}</div> : null}

      <Card padding="sm">
        <p className="mb-3 text-sm text-text-muted" aria-live="polite">1 Provider {providerGroup ? "✓" : "— pilih"} · 2 Akun {connectionId ? "✓" : "— pilih"} · 3 Model {target ? "✓" : "— pilih"}</p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Select
            label="Provider"
            value={providerGroup?.providerId || ""}
            onChange={(e) => { setProviderId(e.target.value); setModelId(""); setManualModel(""); setConnectionId(""); }}
            options={groups.map((g) => ({ value: g.providerId, label: `${g.providerName} (${g.models.length})` }))}
            placeholder={loading ? "Memuat…" : "Pilih provider"}
            disabled={loading || groups.length === 0}
          />
          <AccountPicker
            label="Akun"
            connections={providerGroup?.connections || []}
            value={connectionId}
            onChange={setConnectionId}
            disabled={loading}
          />
          <ModelPicker
            label="Model"
            value={modelId}
            onChange={handleModelPick}
            placeholder={loading ? "Memuat…" : "Pilih model"}
            disabled={loading || modelOptions.length === 0}
            providerFilter={providerGroup?.providerId || null}
            className="sm:col-span-2"
          />
        </div>
        <details className="mt-3"><summary className="flex min-h-11 cursor-pointer items-center text-sm text-text-muted">Lanjutan (opsional)</summary>
        <div className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-2">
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
        </div></details>
        <div className="mt-4 grid grid-cols-1 gap-2 sm:flex sm:flex-wrap">
          <Button variant="primary" icon="radar" onClick={() => runScan("liveness")} disabled={!!running || !target} loading={running === "liveness"} className="min-h-11 w-full sm:w-auto">Cek Liveness (1 token)</Button>
          <Button variant="secondary" icon="fact_check" onClick={() => runScan("masking")} disabled={!!running || !target} loading={running === "masking"} className="min-h-11 w-full sm:w-auto">Tes Masking</Button>
          <Button variant="outline" icon="shield" onClick={() => runScan("onboarding")} disabled={!!running || !target} loading={running === "onboarding"} className="min-h-11 w-full sm:w-auto">Scan Onboarding</Button>
          <p className="text-xs text-text-muted sm:basis-full">Tes Masking: ringan dulu, lanjut komplek bila curiga.{!target ? " Pilih model dulu untuk mengaktifkan tombol." : ""}</p>
        </div>
        <details className="mt-3"><summary className="flex min-h-11 cursor-pointer items-center text-sm text-text-muted">Banding lintas provider (opsional)</summary>
        <div className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Input
            label="Model referensi terpercaya"
            value={referenceModel}
            onChange={(e) => setReferenceModel(e.target.value)}
            placeholder="mis. ag/gemini-2.5-flash"
            hint="Prompt yang sama dikirim ke model ini dan ke model yang diuji, lalu jawabannya dibandingkan."
          />
          <div className="flex items-end">
            <Button variant="outline" onClick={runCrossProvider} disabled={!!running || !target || !referenceModel.trim()} loading={running === "cross-provider"} className="min-h-11 w-full sm:w-auto">Bandingkan</Button>
          </div>
        </div></details>
        {crossResult ? (
          <div className="mt-3 rounded-lg border border-border bg-bg p-3 text-sm">
            <p className="text-text-main"><b>Perbandingan lintas provider:</b> {verdictBadge(crossResult.verdict)} kemiripan {crossResult.similarity ?? "—"}</p>
            {(crossResult.details || []).map((d, i) => (
              <p key={i} className="mt-1 text-text-muted">Soal: {String(d.question || "").slice(0, 60)}… — kemiripan {d.similarity ?? "—"}</p>
            ))}
            <p className="mt-1 text-xs text-text-muted">Selisih besar = sinyal curiga, bukan bukti palsu. {crossResult.note || ""}</p>
          </div>
        ) : null}
        {onboardingNote ? <p className="mt-3 text-sm text-text-muted">{onboardingNote}</p> : null}
      </Card>

      <Card padding="sm">
        <h2 className="text-base font-semibold text-text-main">Relay Probe</h2>
        <p className="mt-1 text-sm text-text-muted">Uji provider/akun/model terpilih di atas. URL + key tersimpan dipakai server, tidak perlu ketik ulang.</p><details className="mt-2"><summary className="flex min-h-11 cursor-pointer items-center text-sm text-text-muted">Detail pemeriksaan</summary><p className="text-sm text-text-muted">84 pemeriksaan + 2 opsional: identitas, token, prompt injection, rantai pasok, streaming. Satu sinyal lemah bukan bukti.</p></details>{probe.mode === "full" ? <p className="mt-2 text-sm text-amber-500">Mode Komplek membakar kuota ±84 request.</p> : null}
        <div className="mt-3 grid grid-cols-1 gap-3 sm:flex sm:flex-wrap sm:items-end">
          <Select label="Mode" value={probe.mode} onChange={(e) => setProbe({ ...probe, mode: e.target.value })} options={[{ value: "light", label: "Ringan (screening)" }, { value: "full", label: "Komplek (84 + 2 opsional)" }]} />
          <Button variant="primary" icon="radar" onClick={runProbeSaved} disabled={probeRunning || !connectionId || !target} loading={probeRunning} className="min-h-11 w-full sm:w-auto">Scan provider ini</Button>
        </div>
        {!connectionId || !target ? <p className="mt-2 text-sm text-text-muted">Pilih provider, akun, dan model di atas dulu.</p> : null}
        <button type="button" onClick={() => setProbeManual((v) => !v)} className="mt-2 flex min-h-11 items-center text-sm text-text-muted underline">
          {probeManual ? "Sembunyikan mode manual" : "Relay belum tersimpan? Mode manual (lanjutan)"}
        </button>
        {probeManual ? (
          <div className="mt-3">
            <p className="text-sm text-text-muted">Untuk relay yang belum ada di Providers. Kunci hanya dipakai selama probe, tidak disimpan — pakai kunci uji yang bisa dicabut.</p>
            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Input label="Base URL relay" value={probe.baseUrl} onChange={(e) => setProbe({ ...probe, baseUrl: e.target.value })} placeholder="https://relay.example/v1" />
              <Input label="Model yang diklaim" value={probe.model} onChange={(e) => setProbe({ ...probe, model: e.target.value })} placeholder="mis. claude-opus-4" />
              <Input label="Kunci API uji" type="password" value={probe.apiKey} onChange={(e) => setProbe({ ...probe, apiKey: e.target.value })} placeholder="sk-…" />
            </div>
            <div className="mt-3">
              <Button variant="outline" icon="radar" onClick={runProbe} disabled={probeRunning || !probe.baseUrl || !probe.apiKey || !probe.model} loading={probeRunning} className="min-h-11">Jalankan Probe Manual</Button>
            </div>
          </div>
        ) : null}
        {probeResult ? (
          <div className="mt-3 rounded-lg border border-border bg-bg p-3 text-sm">
            <p className="text-text-main"><b>{probeResult.verdict}</b> · skor {probeResult.score ?? "—"}/100 · {probeResult.counts.pass} lolos, {probeResult.counts.fail} gagal, {probeResult.counts.inconclusive} tak dapat dinilai dari {probeResult.counts.total} pemeriksaan ({probeResult.requests} request)</p>
            <p className="mt-1 text-xs text-text-muted">{probeResult.note}</p>
            <div className="mt-2 max-h-72 overflow-y-auto">
              {probeResult.checks.filter((c) => c.result !== "inconclusive").map((c) => (
                <p key={c.id} className="mt-1 text-text-muted">[{c.category}] {c.name}: <b>{c.result}</b> — {c.evidence}</p>
              ))}
            </div>
          </div>
        ) : null}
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

      {/* Fase 8 — jadwal scan berkala */}
      <Card>
        <h2 className="text-base font-semibold text-text-main">Jadwal scan berkala</h2>
        <p className="mt-1 text-sm text-text-muted">Scan ringan tiap 7 hari, scan penuh tiap 30 hari per model aktif. Scheduler server mengecek tiap jam (maks 5 scan per tick).</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button variant="secondary" size="sm" onClick={() => postScanAction({ action: "schedule-run" }, "schedule-run")} disabled={!!running} loading={running === "schedule-run"} className="min-h-11">Jalankan yang jatuh tempo</Button>
          <Button variant="outline" size="sm" onClick={() => postScanAction({ action: "schedule-seed" }, "schedule-seed")} disabled={!!running} loading={running === "schedule-seed"} className="min-h-11">Seed jadwal model aktif</Button>
        </div>
        {schedules.length === 0 ? (
          <p className="mt-2 text-sm text-text-muted">Belum ada jadwal — tekan “Seed jadwal model aktif”.</p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-96 text-left text-sm">
              <thead><tr className="text-text-muted"><th className="py-2 pr-3">Model</th><th className="py-2 pr-3">Jenis</th><th className="py-2 pr-3">Terakhir</th><th className="py-2 pr-3">Berikutnya</th><th className="py-2 pr-3">Hasil</th><th className="py-2">Aksi</th></tr></thead>
              <tbody>
                {schedules.slice(0, 30).map((s) => (
                  <tr key={`${s.provider}/${s.model}/${s.kind}`} className="border-t border-border">
                    <td className="py-2 pr-3 font-mono text-xs text-text-main">{s.provider}/{s.model}</td>
                    <td className="py-2 pr-3 text-text-main">{s.kind === "full" ? "Penuh (30 hari)" : "Ringan (7 hari)"}</td>
                    <td className="py-2 pr-3 text-text-muted">{fmtTime(s.lastRunAt)}</td>
                    <td className="py-2 pr-3 text-text-muted">{fmtTime(s.nextRunAt)}</td>
                    <td className="py-2 pr-3">{s.lastVerdict ? verdictBadge(s.lastVerdict) : "—"}</td>
                    <td className="py-2">
                      <Button variant="outline" size="sm" onClick={() => postScanAction({ action: "schedule-run-now", provider: s.provider, model: s.model, claimedModel: s.claimedModel, kind: s.kind }, `run-now-${s.provider}/${s.model}/${s.kind}`)} disabled={!!running} className="min-h-11">Scan sekarang</Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* Fase 8 — profil latensi + sampling */}
      <Card>
        <h2 className="text-base font-semibold text-text-main">Profil latensi + sampling traffic nyata</h2>
        {sampling ? (
          <p className="mt-2 text-sm text-text-muted">
            Sampling {sampling.enabled ? "NYALA" : "MATI"} — {Math.round((sampling.rate || 0) * 100)} dari 100 request chat nyata diprobe ringan diam-diam.
            {` ${sampling.total} probe tercatat 30 hari terakhir`}
            {Object.entries(sampling.byVerdict || {}).map(([v, c]) => ` · ${v}: ${c}`).join("")}.
            Matikan dari konfigurasi routing (samplingEnabled) bila tidak diinginkan.
          </p>
        ) : null}
        {latency.length === 0 ? (
          <p className="mt-2 text-sm text-text-muted">Belum ada profil latensi — profil dibuat otomatis saat Tes Komplek jalan.</p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-96 text-left text-sm">
              <thead><tr className="text-text-muted"><th className="py-2 pr-3">Model</th><th className="py-2 pr-3">TTFT</th><th className="py-2 pr-3">Token/detik</th><th className="py-2 pr-3">Sampel</th><th className="py-2 pr-3">Drift</th><th className="py-2">Diukur</th></tr></thead>
              <tbody>
                {latency.slice(0, 20).map((l) => (
                  <tr key={`${l.provider}/${l.model}`} className="border-t border-border">
                    <td className="py-2 pr-3 font-mono text-xs text-text-main">{l.provider}/{l.model}</td>
                    <td className="py-2 pr-3 text-text-main">{l.ttftMs ?? "—"} mdtk</td>
                    <td className="py-2 pr-3 text-text-main">{l.tokensPerSec ?? "—"}</td>
                    <td className="py-2 pr-3 text-text-main">{l.samples || 0}</td>
                    <td className="py-2 pr-3">{l.driftFlag ? <Badge variant="warning">DRIFT — sinyal curiga</Badge> : <Badge variant="success">Stabil</Badge>}</td>
                    <td className="py-2 text-text-muted">{fmtTime(l.lastMeasuredAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="mt-2 text-xs text-text-muted">Drift latensi = sinyal curiga, bukan bukti palsu (region/beban ikut memengaruhi).</p>
      </Card>

      {/* Fase 8 — sidik jari referensi */}
      <Card>
        <h2 className="text-base font-semibold text-text-main">Sidik jari referensi (model terverifikasi ASLI)</h2>
        {lastResult?.verdict === "asli" ? (
          <div className="mt-3">
            <Button variant="secondary" size="sm" onClick={() => postScanAction({ action: "save-reference", provider: lastResult.provider, model: lastResult.model }, "save-reference")} disabled={!!running} loading={running === "save-reference"} className="min-h-11">Simpan hasil ASLI ini sebagai referensi</Button>
          </div>
        ) : null}
        {references.length === 0 ? (
          <p className="mt-2 text-sm text-text-muted">Belum ada referensi. Referensi hanya dibuat dari scan ASLI — dipakai untuk perbandingan cepat model baru yang mengklaim identitas sama.</p>
        ) : (
          <div className="mt-3 flex flex-col gap-2">
            {references.slice(0, 20).map((r) => (
              <div key={`${r.provider}/${r.model}`} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-bg p-3">
                <div className="min-w-0">
                  <p className="font-mono text-xs text-text-main">{r.provider}/{r.model} <span className="text-text-muted">({r.claimedModel || "—"})</span></p>
                  <p className="text-xs text-text-muted">keluarga {r.family || "—"} · tokenizer Δ {r.tokenizerDelta ?? "—"} · benchmark {r.benchmarkScore ?? "—"}/100 · diverifikasi {fmtTime(r.verifiedAt)}</p>
                </div>
                <Button variant="outline" size="sm" onClick={() => postScanAction({ action: "compare-reference", provider: r.provider, model: r.model, claimedModel: r.claimedModel }, `compare-ref-${r.provider}/${r.model}`)} disabled={!!running} className="min-h-11">Bandingkan cepat</Button>
              </div>
            ))}
          </div>
        )}
        {masking.length > 0 ? (
          <div className="mt-3">
            <b className="text-sm text-text-main">Status masking (dipakai routing — PALSU dilewati otomatis)</b>
            {masking.slice(0, 20).map((m) => (
              <p key={`${m.provider}/${m.model}`} className="mt-1 text-sm text-text-muted">
                <span className="font-mono text-xs text-text-main">{m.provider}/{m.model}</span> — {verdictBadge(m.verdict)}{m.quarantined ? " · dikarantina" : ""} · {fmtTime(m.lastScanAt)}
              </p>
            ))}
          </div>
        ) : null}
      </Card>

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
                  <tr key={`${h.provider}/${h.model}`} className={`border-t border-border${h.stale ? " opacity-60" : ""}`}>
                    <td className="py-2 pr-3 font-mono text-xs text-text-main">{h.provider}/{h.model}</td>
                    <td className="py-2 pr-3">{h.displayStatus === "stale"
                      ? <Badge variant="default">STALE · {(VERDICT_STYLE[h.status]?.label || String(h.status || "—").toUpperCase())}</Badge>
                      : verdictBadge(h.displayStatus || h.status)}</td>
                    <td className="py-2 pr-3 text-text-main">{h.consecutiveFailures || 0}</td>
                    <td className="py-2 pr-3 text-text-muted">{h.lastError || "—"}</td>
                    <td className="py-2 text-text-muted">{fmtTime(h.lastCheckedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="mt-2 text-xs text-text-muted">STALE = hasil cek lama / provider sudah tidak terhubung — bukan merah aktif; waktu cek terakhir ada di kolom Dicek. TIDAK DITES = probe tanpa API key, bukan model mati. Sisa kuota hanya tampil bila provider mengeksposnya — selain itu “tidak diketahui”.</p>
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
