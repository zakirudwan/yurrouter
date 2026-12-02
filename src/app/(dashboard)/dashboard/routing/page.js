// Dashboard Routing (YurRouter Fase 7 — Smart + Colorful Routing).
//
// Satu halaman, pola YurRouter: daftar tangga dengan angka power + threshold
// yang bisa diubah user — bukan form berlapis. Seksi: konfigurasi (ambang,
// keyword, shadow mode, budget), tangga model, log keputusan ("kenapa model
// ini dipilih"), label capability, resep job + riwayat job.

"use client";

import { useState, useEffect, useCallback } from "react";
import { Card, Button, Input, Select, Badge } from "@/shared/components";

const TIER_META = {
  light: { label: "Ringan", variant: "success" },
  medium: { label: "Menengah", variant: "warning" },
  heavy: { label: "Berat", variant: "error" },
};

// Cerminan metadata preset (src/lib/yur/routingPresets.js) untuk
// client component — label/deskripsi saja, logika tetap di server.
const PRESET_META = [
  { id: "smart", label: "Smart — seimbang", description: "Ambang bawaan, tangga smart-ladder, judge aktif." },
  { id: "lkgp", label: "LKGP — riwayat & performa", description: "Model dipilih dari rekam jejak (successRate + p95), langganan didahulukan." },
  { id: "coding", label: "Coding — tugas kode", description: "Ambang diturunkan, keyword kode ditambahkan, capability min. 7." },
  { id: "fast", label: "Fast — kecepatan", description: "Bertahan di ringan, p95 terendah dulu, tanpa judge." },
  { id: "cheap", label: "Cheap — hemat", description: "Termurah dulu, budget per request $0,10." },
  { id: "offline", label: "Offline — hanya model lokal", description: "Hanya model lokal/node; tanpa provider lokal → auto/smart 503." },
];

// Cerminan metadata registry strategi (src/lib/yur/strategies.js) untuk
// client component — label/deskripsi saja, logika tetap di server.
const STRATEGY_META = [
  { flag: "p2c", label: "P2C — power of two choices", description: "Ambil 2 kandidat acak, pakai yang lebih sehat.", appliesTo: "combo" },
  { flag: "least-used", label: "Least-used", description: "Yang paling jarang dipakai 24 jam dicoba dulu.", appliesTo: "combo + smart" },
  { flag: "cost-optimized", label: "Cost-optimized", description: "Yang paling murah dicoba dulu.", appliesTo: "combo + smart" },
  { flag: "reset-aware", label: "Reset-aware", description: "Kuota free-pool: sisa fraksi terbanyak dulu.", appliesTo: "combo" },
  { flag: "expiry-first", label: "Expiry-first", description: "Kuota free-pool: jendela segera berakhir dipakai dulu.", appliesTo: "combo" },
  { flag: "headroom", label: "Headroom", description: "p95 latensi terendah dulu.", appliesTo: "combo + smart" },
  { flag: "quota-weighted", label: "Quota-weighted", description: "Kuota free-pool: sisa token absolut terbanyak dulu.", appliesTo: "combo" },
  { flag: "quota-share", label: "Quota-share", description: "Kuota bersama: sisa terbanyak dulu + reservasi atomik per percobaan (combo quotaShared-*).", appliesTo: "combo" },
];

function fmtUsd(micro) {
  if (micro === null || micro === undefined) return "—";
  return `$${(micro / 1_000_000).toFixed(4)}`;
}

function fmtDate(iso) {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("id-ID", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

export default function RoutingPage() {
  const [config, setConfig] = useState(null);
  const [ladder, setLadder] = useState([]);
  const [decisions, setDecisions] = useState([]);
  const [decMode, setDecMode] = useState("live");
  const [jobs, setJobs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [saving, setSaving] = useState(false);
  const [powerEdit, setPowerEdit] = useState({});
  const [extraForm, setExtraForm] = useState({ provider: "", model: "", power: "3", capabilities: "chat,coding", contextWindow: "", costIn: "", costOut: "" });
  const [labelQuery, setLabelQuery] = useState({ provider: "", model: "" });
  const [labels, setLabels] = useState([]);
  const [labelEdit, setLabelEdit] = useState({});
  const [jobForm, setJobForm] = useState({ recipeId: "remotion-tts", prompt: "", durationSec: "30" });
  const [jobRunning, setJobRunning] = useState(false);
  const [jobResult, setJobResult] = useState(null);
  // Fase 8: auto-tune.
  const [autoTune, setAutoTune] = useState(null);
  const [autoTuneLoading, setAutoTuneLoading] = useState(false);
  // Fase C (item 21): auto-promote pemenang combo.
  const [autoPromote, setAutoPromote] = useState(null);
  const [autoPromoteLoading, setAutoPromoteLoading] = useState(false);
  // Fase C (item 23): penjelasan lengkap route-explain per baris log
  // (dimuat saat baris dibuka; berisi complete + health model terpilih).
  const [explainById, setExplainById] = useState({});
  const loadExplain = useCallback(async (id) => {
    if (explainById[id]) return;
    try {
      const res = await fetch(`/api/yur/route-explain?id=${id}`);
      if (res.ok) {
        const data = await res.json();
        setExplainById((prev) => ({ ...prev, [id]: data }));
      }
    } catch { /* gagal = detail baris tetap tampil tanpa penjelasan lengkap */ }
  }, [explainById]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [cfgRes, ladRes, decRes, jobsRes, atRes, apRes] = await Promise.all([
        fetch("/api/yur/routing/config"),
        fetch("/api/yur/routing/ladder"),
        fetch(`/api/yur/routing/decisions?mode=${decMode}&limit=50`),
        fetch("/api/yur/routing/jobs"),
        fetch("/api/yur/routing/autotune"),
        fetch("/api/yur/routing/autopromote"),
      ]);
      const cfg = await cfgRes.json();
      const lad = await ladRes.json();
      const dec = await decRes.json();
      const jb = await jobsRes.json();
      const at = await atRes.json().catch(() => null);
      const ap = await apRes.json().catch(() => null);
      if (!cfgRes.ok) throw new Error(cfg?.error || "gagal memuat konfigurasi");
      setConfig(cfg.config);
      setLadder(Array.isArray(lad.ladder) ? lad.ladder : []);
      setDecisions(Array.isArray(dec.decisions) ? dec.decisions : []);
      setJobs(Array.isArray(jb.jobs) ? jb.jobs : []);
      if (at && !at.error) setAutoTune(at);
      if (ap && !ap.error) setAutoPromote(ap);
    } catch (e) {
      setError(e?.message || String(e));
    } finally {
      setLoading(false);
    }
  }, [decMode]);

  async function runAutoPromote() {
    setAutoPromoteLoading(true);
    setNotice(null);
    try {
      const res = await fetch("/api/yur/routing/autopromote", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "gagal menjalankan auto-promote");
      const done = (data.evaluated || []).filter((e) => e.action === "promoted").length;
      setNotice(data.enabled ? `Auto-promote: ${done} promosi dari ${(data.evaluated || []).length} combo dievaluasi.` : "Auto-promote masih mati — nyalakan dulu di konfigurasi.");
      load();
    } catch (e) {
      setError(e?.message || String(e));
    } finally {
      setAutoPromoteLoading(false);
    }
  }

  // Fase C (item 25): terapkan preset auto-routing.
  async function applyPreset(name) {
    setSaving(true);
    setNotice(null);
    try {
      const res = await fetch("/api/yur/routing/preset", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ preset: name }) });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "gagal menerapkan preset");
      setConfig(data.config);
      setNotice(`Preset ${name} diterapkan — ambang, strategi, judge, dan budget ikut berubah.`);
    } catch (e) {
      setError(e?.message || String(e));
    } finally {
      setSaving(false);
    }
  }

  async function applyAutoTune() {    setAutoTuneLoading(true);
    setNotice(null);
    try {
      const res = await fetch("/api/yur/routing/autotune", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ apply: true }) });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "gagal menerapkan auto-tune");
      setNotice(data.note || "Auto-tune diterapkan.");
      load();
    } catch (e) {
      setError(e?.message || String(e));
    } finally {
      setAutoTuneLoading(false);
    }
  }

  useEffect(() => { load(); }, [load]);

  async function saveConfig(patch) {
    setSaving(true);
    setNotice(null);
    try {
      const res = await fetch("/api/yur/routing/config", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "gagal menyimpan");
      setConfig(data.config);
      setNotice("Konfigurasi routing tersimpan.");
    } catch (e) {
      setError(e?.message || String(e));
    } finally {
      setSaving(false);
    }
  }

  async function setPower(modelStr) {
    const power = Number(powerEdit[modelStr]);
    if (!Number.isFinite(power) || power < 1 || power > 10) { setError("Power harus 1-10."); return; }
    setSaving(true);
    try {
      const res = await fetch("/api/yur/routing/ladder", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "set-power", model: modelStr, power }) });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "gagal menyimpan power");
      setNotice(`Power ${modelStr} → ${power}.`);
      load();
    } catch (e) {
      setError(e?.message || String(e));
    } finally {
      setSaving(false);
    }
  }

  async function addExtra(e) {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await fetch("/api/yur/routing/ladder", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "add-extra",
          provider: extraForm.provider.trim(),
          model: extraForm.model.trim(),
          power: Number(extraForm.power),
          capabilities: extraForm.capabilities.split(",").map((s) => s.trim()).filter(Boolean),
          contextWindow: extraForm.contextWindow ? Number(extraForm.contextWindow) : null,
          costIn: extraForm.costIn !== "" ? Number(extraForm.costIn) : undefined,
          costOut: extraForm.costOut !== "" ? Number(extraForm.costOut) : undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "gagal menambah model");
      setNotice("Model ditambahkan ke tangga.");
      setExtraForm({ provider: "", model: "", power: "3", capabilities: "chat,coding", contextWindow: "", costIn: "", costOut: "" });
      load();
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setSaving(false);
    }
  }

  async function loadLabels(e) {
    e?.preventDefault();
    if (!labelQuery.provider.trim() || !labelQuery.model.trim()) return;
    try {
      const res = await fetch(`/api/yur/routing/labels?provider=${encodeURIComponent(labelQuery.provider.trim())}&model=${encodeURIComponent(labelQuery.model.trim())}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "gagal memuat label");
      setLabels(Array.isArray(data.labels) ? data.labels : []);
    } catch (err) {
      setError(err?.message || String(err));
    }
  }

  async function saveLabel(label) {
    const level = Number(labelEdit[`${label.provider}/${label.model}/${label.capability}`] ?? label.level);
    if (!Number.isFinite(level) || level < 1 || level > 10) { setError("Level harus 1-10."); return; }
    try {
      const res = await fetch("/api/yur/routing/labels", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider: label.provider, model: label.model, capability: label.capability, level }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "gagal menyimpan label");
      setNotice(`Label ${label.capability} ${label.provider}/${label.model} → level ${level}.`);
      loadLabels();
    } catch (err) {
      setError(err?.message || String(err));
    }
  }

  async function runJob(e) {
    e.preventDefault();
    setJobRunning(true);
    setJobResult(null);
    setError(null);
    try {
      const res = await fetch("/api/yur/routing/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          recipeId: jobForm.recipeId,
          prompt: jobForm.prompt,
          durationSec: jobForm.durationSec ? Number(jobForm.durationSec) : null,
        }),
      });
      const data = await res.json();
      if (!res.ok && !data?.job) throw new Error(data?.error || "job gagal");
      setJobResult(data.job);
      load();
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setJobRunning(false);
    }
  }

  if (loading && !config) return <div style={{ padding: 16 }}>Memuat routing…</div>;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16, paddingBottom: 32 }}>
      <h1 style={{ fontSize: 20, fontWeight: 700, margin: 0 }}>Routing</h1>
      <p style={{ margin: 0, color: "var(--text-secondary)" }}>
        Smart routing menimbang tugas lalu memilih model termurah yang sehat di tingkatnya.
        Colorful routing memilih model per capability — satu model bila cukup, kolaborasi via resep bila tidak.
        Router tidak me-render video.
      </p>
      <p style={{ margin: 0, fontSize: 13, color: "var(--text-secondary)" }}>
        Cara kerjanya sederhana: tiap prompt dinilai 0–100 dari isinya (panjang, kata kunci, lampiran). Skor rendah → model ringan (paling murah),
        skor sedang → model menengah, skor tinggi → model berat. Bila model yang dipilih gagal atau kuotanya habis, router naik satu tingkat di tangga.
        Semua pengaturan di bawah ini hanya mengubah cara penilaian itu — bukan logika tangganya.
      </p>
      {error && <Card><p style={{ color: "red", margin: 0 }}>{error}</p></Card>}
      {notice && <Card><p style={{ margin: 0 }}>{notice}</p></Card>}

      <Card title="Konfigurasi — ambang, keyword, shadow mode, budget">
        {config && (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              <label>Ambang ringan &lt;
                <Input type="number" value={config.lightMax} onChange={(e) => setConfig({ ...config, lightMax: Number(e.target.value) })} style={{ width: 80 }} />
              </label>
              <label>Ambang berat ≥
                <Input type="number" value={config.heavyMin} onChange={(e) => setConfig({ ...config, heavyMin: Number(e.target.value) })} style={{ width: 80 }} />
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <input type="checkbox" checked={!!config.shadowMode} onChange={(e) => setConfig({ ...config, shadowMode: e.target.checked })} />
                Shadow mode (rekam pilihan smart vs yang jalan)
              </label>
            </div>
            <p style={{ margin: 0, fontSize: 13, color: "var(--text-secondary)" }}>
              Skor di bawah ambang ringan → tingkat ringan; di antara keduanya → menengah; di atas ambang berat → berat. Default 40 dan 70.
              Shadow mode: router tetap menjawab seperti biasa, tapi mencatat model apa yang <i>akan</i> dipilih smart routing — untuk membandingkan sebelum beralih.
            </p>
            <label>Keyword berat (pisah koma)
              <Input value={(config.heavyKeywords || []).join(", ")} onChange={(e) => setConfig({ ...config, heavyKeywords: e.target.value.split(",").map((s) => s.trim()).filter(Boolean) })} />
            </label>
            <label>Keyword ringan (pisah koma)
              <Input value={(config.lightKeywords || []).join(", ")} onChange={(e) => setConfig({ ...config, lightKeywords: e.target.value.split(",").map((s) => s.trim()).filter(Boolean) })} />
            </label>
            <p style={{ margin: 0, fontSize: 13, color: "var(--text-secondary)" }}>
              Kata-kata ini menaikkan (berat) atau menurunkan (ringan) skor prompt. Mis. &quot;analisis mendalam&quot; di keyword berat membuat prompt seperti itu naik tingkat.
            </p>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              <label>Budget per request (USD)
                <Input type="number" step="0.01" value={(config.perRequestBudgetMicroUsd / 1_000_000).toFixed(2)} onChange={(e) => setConfig({ ...config, perRequestBudgetMicroUsd: Math.round(Number(e.target.value) * 1_000_000) })} style={{ width: 110 }} />
              </label>
              <label>Budget bulanan per key (USD)
                <Input type="number" step="0.5" value={(config.monthlyBudgetMicroUsd / 1_000_000).toFixed(2)} onChange={(e) => setConfig({ ...config, monthlyBudgetMicroUsd: Math.round(Number(e.target.value) * 1_000_000) })} style={{ width: 110 }} />
              </label>
              <label>Level capability minimum
                <Input type="number" value={config.capabilityMinLevel} onChange={(e) => setConfig({ ...config, capabilityMinLevel: Number(e.target.value) })} style={{ width: 80 }} />
              </label>
            </div>
            <p style={{ margin: 0, fontSize: 13, color: "var(--text-secondary)" }}>
              Budget per request: request ditolak bila biayanya melewati angka ini. Budget bulanan per key: key berhenti dipakai bila total bulan ini melewatinya.
              Level capability minimum (1–10): model yang levelnya di bawah ini tidak dipakai untuk tugas itu.
            </p>
            <div>
              <Button disabled={saving} onClick={() => saveConfig(config)}>Simpan konfigurasi</Button>
            </div>
            <p style={{ margin: 0, fontSize: 13, color: "var(--text-secondary)" }}>
              Ambang adalah cold start — lihat log keputusan + shadow di bawah sebelum menyetelnya.
            </p>
            <div style={{ borderTop: "1px solid var(--border)", paddingTop: 12 }}>
              <b style={{ fontSize: 14 }}>Penilai zona abu-abu (Fase 8)</b>
              <div style={{ display: "flex", gap: 12, flexWrap: "wrap", marginTop: 8 }}>
                <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <input type="checkbox" checked={config.judgeEnabled !== false} onChange={(e) => setConfig({ ...config, judgeEnabled: e.target.checked })} />
                  Judge aktif (1 panggilan model kecil bila skor ± lebar zona dari ambang)
                </label>
                <label>Lebar zona ±
                  <Input type="number" value={config.judgeGrayHalfWidth ?? 7} onChange={(e) => setConfig({ ...config, judgeGrayHalfWidth: Number(e.target.value) })} style={{ width: 70 }} />
                </label>
                <label>TTL cache judge (menit)
                  <Input type="number" value={Math.round((config.judgeCacheTtlMs ?? 1800000) / 60000)} onChange={(e) => setConfig({ ...config, judgeCacheTtlMs: Number(e.target.value) * 60000 })} style={{ width: 80 }} />
                </label>
                <label>Model judge (kosong = termurah tingkat ringan)
                  <Input value={config.judgeModel || ""} onChange={(e) => setConfig({ ...config, judgeModel: e.target.value.trim() || null })} placeholder="mis. stub/light-a" style={{ width: 200 }} />
                </label>
              </div>
              <p style={{ margin: "8px 0 0", fontSize: 13, color: "var(--text-secondary)" }}>
                Bila skor jatuh di zona abu-abu (dekat ambang), router meminta model kecil menilai ulang sebelum memutuskan tingkat — jadi prompt yang
                hampir naik/turun tingkat tidak salah arah. Model judge (kosong = model termurah tingkat ringan) hanya menerima ringkasan fitur +
                potongan prompt ≤300 karakter, bukan prompt penuh. Hasil penilaian di-cache per hash fitur prompt + TTL (bukan per sesi).
              </p>
            </div>
            <div style={{ borderTop: "1px solid var(--border)", paddingTop: 12 }}>
              <b style={{ fontSize: 14 }}>Sampling + eskalasi tengah sesi (Fase 8)</b>
              <div style={{ display: "flex", gap: 12, flexWrap: "wrap", marginTop: 8 }}>
                <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <input type="checkbox" checked={config.samplingEnabled !== false} onChange={(e) => setConfig({ ...config, samplingEnabled: e.target.checked })} />
                  Sampling acak traffic nyata (kill-switch)
                </label>
                <label>Rate sampling (0-1)
                  <Input type="number" step="0.01" min={0} max={1} value={config.samplingRate ?? 0.01} onChange={(e) => setConfig({ ...config, samplingRate: Number(e.target.value) })} style={{ width: 80 }} />
                </label>
                <label>Ambang konteks ringan → menengah (karakter)
                  <Input type="number" value={config.midSessionLightChars ?? 12000} onChange={(e) => setConfig({ ...config, midSessionLightChars: Number(e.target.value) })} style={{ width: 110 }} />
                </label>
                <label>Ambang konteks menengah → berat (karakter)
                  <Input type="number" value={config.midSessionMediumChars ?? 30000} onChange={(e) => setConfig({ ...config, midSessionMediumChars: Number(e.target.value) })} style={{ width: 110 }} />
                </label>
              </div>
              <p style={{ margin: "8px 0 0", fontSize: 13, color: "var(--text-secondary)" }}>
                Sampling mengambil sebagian kecil traffic nyata (rate 0,01 = 1 dari 100 request) sebagai bahan auto-tune — matikan lewat kill-switch bila tidak mau ada sampling.
                Ambang konteks: percakapan yang makin panjang naik tingkat otomatis saat total karakternya melewati ambang, supaya model ringan tidak dipaksa menangani konteks besar.
              </p>
            </div>
            <div style={{ borderTop: "1px solid var(--border)", paddingTop: 12 }}>
              <b style={{ fontSize: 14 }}>Auto-tune ambang</b>
              <div style={{ display: "flex", gap: 12, flexWrap: "wrap", marginTop: 8, alignItems: "center" }}>
                <label>Mode
                  <Select value={config.autoTuneMode || "suggest"} onChange={(e) => setConfig({ ...config, autoTuneMode: e.target.value })}>
                    <option value="suggest">Suggest (hanya usulkan)</option>
                    <option value="apply">Apply (terapkan otomatis, maks 1 aturan/run)</option>
                  </Select>
                </label>
                <label>Sampel minimum
                  <Input type="number" value={config.autoTuneMinSamples ?? 50} onChange={(e) => setConfig({ ...config, autoTuneMinSamples: Number(e.target.value) })} style={{ width: 80 }} />
                </label>
                <label>Langkah maks
                  <Input type="number" value={config.autoTuneMaxStep ?? 5} onChange={(e) => setConfig({ ...config, autoTuneMaxStep: Number(e.target.value) })} style={{ width: 70 }} />
                </label>
              </div>
              <p style={{ margin: "8px 0 0", fontSize: 13, color: "var(--text-secondary)" }}>
                Auto-tune membaca log keputusan lalu mengusulkan — atau menerapkan sendiri bila mode Apply — perubahan ambang. Hanya jalan bila sampelnya cukup
                (sampel minimum) dan perubahannya kecil (langkah maks), jadi ambang tidak lompat-lompat.
              </p>
            </div>
            <div style={{ borderTop: "1px solid var(--border)", paddingTop: 12 }}>
              <b style={{ fontSize: 14 }}>Auto-promote pemenang combo (Fase C item 21)</b>
              <div style={{ display: "flex", gap: 12, flexWrap: "wrap", marginTop: 8, alignItems: "center" }}>
                <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <input type="checkbox" checked={!!config.autoPromoteEnabled} onChange={(e) => setConfig({ ...config, autoPromoteEnabled: e.target.checked })} />
                  Auto-promote aktif (pemenang combo naik ke posisi #1)
                </label>
                <label>Margin sukses min.
                  <Input type="number" value={config.autoPromoteMinWins ?? 3} onChange={(e) => setConfig({ ...config, autoPromoteMinWins: Number(e.target.value) })} style={{ width: 70 }} />
                </label>
                <label>Sampel min. (24 jam)
                  <Input type="number" value={config.autoPromoteMinRequests ?? 5} onChange={(e) => setConfig({ ...config, autoPromoteMinRequests: Number(e.target.value) })} style={{ width: 70 }} />
                </label>
                <label>Rasio sukses min.
                  <Input type="number" step="0.05" min={0} max={1} value={config.autoPromoteMinSuccessRate ?? 0.9} onChange={(e) => setConfig({ ...config, autoPromoteMinSuccessRate: Number(e.target.value) })} style={{ width: 70 }} />
                </label>
                <label>Cooldown (jam)
                  <Input type="number" step="0.5" value={((config.autoPromoteCooldownMs ?? 3600000) / 3600000)} onChange={(e) => setConfig({ ...config, autoPromoteCooldownMs: Number(e.target.value) * 3600000 })} style={{ width: 70 }} />
                </label>
                <label>Umur boost (jam)
                  <Input type="number" step="1" value={((config.autoPromoteTtlMs ?? 86400000) / 3600000)} onChange={(e) => setConfig({ ...config, autoPromoteTtlMs: Number(e.target.value) * 3600000 })} style={{ width: 70 }} />
                </label>
              </div>
              <p style={{ margin: "8px 0 0", fontSize: 13, color: "var(--text-secondary)" }}>
                Pemenang = anggota combo dengan sukses terbanyak 24 jam (health matrix). Promosi butuh margin sukses atas #1 saat ini + rasio sukses
                cukup + jeda cooldown — jadi urutan tidak flapping. Efeknya dua: power pemenang naik ke puncak tingkatnya (namespace terpisah, override
                manual tetap menang) dan langkahnya dipindah ke posisi #1 di definisi combo. Boost kedaluwarsa setelah umur boost.
              </p>
              <div style={{ display: "flex", gap: 8, marginTop: 8, alignItems: "center", flexWrap: "wrap" }}>
                <Button disabled={autoPromoteLoading} onClick={runAutoPromote}>{autoPromoteLoading ? "Menjalankan…" : "Jalankan evaluasi sekarang"}</Button>
                {autoPromote && Object.keys(autoPromote.promotions || {}).length > 0 ? (
                  <span style={{ fontSize: 13 }}>
                    Promosi aktif: {Object.entries(autoPromote.promotions).map(([m, v]) => `${m} (power ${v.power}, ${v.combo}, ${fmtDate(v.promotedAt)})`).join(" · ")}
                  </span>
                ) : (
                  <span style={{ fontSize: 13, color: "var(--text-secondary)" }}>Belum ada promosi aktif.</span>
                )}
              </div>
            </div>
            <div style={{ borderTop: "1px solid var(--border)", paddingTop: 12 }}>
              <b style={{ fontSize: 14 }}>Strategi routing (Fase C item 24)</b>
              <p style={{ margin: "8px 0", fontSize: 13, color: "var(--text-secondary)" }}>
                Strategi combo aktif secara bawaan dan bisa langsung dipilih di halaman Combo. Sakelar di sini hanya kill-switch jalur auto/smart.
                Strategi lama (Fallback, Round Robin, Smart, Fusion, Smart ladder) selalu aktif. Tiap strategi yang dipakai mencatat alasan ke log keputusan.
              </p>
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {STRATEGY_META.map((s) => (
                  <label key={s.flag} style={{ display: "flex", alignItems: "flex-start", gap: 6, fontSize: 13 }}>
                    <input type="checkbox" checked={(config.strategiesEnabled || {})[s.flag] !== false} onChange={(e) => setConfig({ ...config, strategiesEnabled: { ...(config.strategiesEnabled || {}), [s.flag]: e.target.checked } })} style={{ marginTop: 2 }} />
                    <span><b>{s.label}</b> — {s.description} <span style={{ color: "var(--text-secondary)" }}>({s.appliesTo})</span></span>
                  </label>
                ))}
              </div>
              <div style={{ display: "flex", gap: 12, flexWrap: "wrap", marginTop: 10, alignItems: "center" }}>
                <label>Strategi jalur auto/smart (dalam tiap tingkat)
                  <Select value={config.smartStrategy || "smart-ladder"} onChange={(e) => setConfig({ ...config, smartStrategy: e.target.value })}>
                    <option value="smart-ladder">Smart ladder — termurah dulu (default)</option>
                    <option value="cost-optimized">Cost-optimized — paling murah (harga tak diketahui terakhir)</option>
                    <option value="least-used">Least-used — paling jarang dipakai 24 jam</option>
                    <option value="headroom">Headroom — p95 latensi terendah</option>
                  </Select>
                </label>
                <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <input type="checkbox" checked={!!config.allowExcludedFromAuto} onChange={(e) => setConfig({ ...config, allowExcludedFromAuto: e.target.checked })} />
                  Izinkan pemilihan otomatis memakai provider excludedFromAuto (mis. Antigravity)
                </label>
              </div>
              <p style={{ margin: "8px 0 0", fontSize: 13, color: "var(--text-secondary)" }}>
                Provider bertanda excludedFromAuto (ToS berisiko) tidak pernah dipilih otomatis kecuali kotak di atas dicentang — anggota combo yang
                pemilik pilih sendiri tidak terpengaruh. Strategi kuota (reset-aware, expiry-first, quota-weighted) + p2c hanya berlaku untuk combo;
                di jalur smart hanya cost-optimized, least-used, dan headroom yang dipakai.
              </p>
              <div style={{ marginTop: 8 }}>
                <Button disabled={saving} onClick={() => saveConfig(config)}>Simpan konfigurasi</Button>
              </div>
            </div>
            <div style={{ borderTop: "1px solid var(--border)", paddingTop: 12 }}>
              <b style={{ fontSize: 14 }}>Aturan routing per kunci API (Fase C item 28+30)</b>
              <p style={{ margin: "8px 0", fontSize: 13, color: "var(--text-secondary)" }}>
                Mati secara default — bila menyala, aturan per key (templat + aturan key sendiri, diatur di halaman Endpoint) ditegakkan: batas
                combo/model/tier/power + default tier. Templat membatasi banyak key sekaligus; aturan key MEMPERSempit templat (irisan). Bila
                mati, hanya allow-list lama + keyMaxPower/keyDefaultTier yang berlaku.
              </p>
              <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13 }}>
                <input type="checkbox" checked={!!config.keyRoutingRulesEnabled} onChange={(e) => setConfig({ ...config, keyRoutingRulesEnabled: e.target.checked })} />
                Tegakkan aturan routing per key (grup/templat/aturan)
              </label>
              <div style={{ marginTop: 8 }}>
                <Button disabled={saving} onClick={() => saveConfig(config)}>Simpan konfigurasi</Button>
              </div>
            </div>
            <div style={{ borderTop: "1px solid var(--border)", paddingTop: 12 }}>
              <b style={{ fontSize: 14 }}>Kompresi konteks minimal (Fase F item 34)</b>
              <p style={{ margin: "8px 0", fontSize: 13, color: "var(--text-secondary)" }}>
                Default MATI. Hanya merapikan konteks LAMA (Lite: whitespace; Dedup: blok identik besar diganti referensi; Trim: tengah hasil tool
                panjang dipotong dengan penanda). System prompt + 4 pesan terakhir, blok kode, dan argumen tool call tidak pernah disentuh — jadi
                prefix cache provider untuk konteks terbaru aman. Per combo bisa di-override di halaman Combo; per key lewat aturan key.
              </p>
              <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
                <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <input type="checkbox" checked={!!config.contextCompressionEnabled} onChange={(e) => setConfig({ ...config, contextCompressionEnabled: e.target.checked })} />
                  Kompresi konteks aktif
                </label>
                <label>Mode
                  <Select value={config.contextCompressionMode || "lite"} onChange={(e) => setConfig({ ...config, contextCompressionMode: e.target.value })}>
                    <option value="lite">Lite — rapikan whitespace</option>
                    <option value="dedup">Dedup — Lite + ganti blok identik berulang</option>
                    <option value="trim">Trim — Dedup + potong tengah hasil tool panjang</option>
                  </Select>
                </label>
              </div>
              <div style={{ marginTop: 8 }}>
                <Button disabled={saving} onClick={() => saveConfig(config)}>Simpan konfigurasi</Button>
              </div>
            </div>
            <div style={{ borderTop: "1px solid var(--border)", paddingTop: 12 }}>
              <b style={{ fontSize: 14 }}>Chaos mode — tes rusak sengaja (Fase F item 32)</b>
              <p style={{ margin: "8px 0", fontSize: 13, color: "var(--text-secondary)" }}>
                ⚠ Mode tes: request ke combo/key yang mengaktifkan chaos mendapat respons RUSAK sintetis (timeout 504, error 500, lambat
                lalu gagal, atau JSON malformed) TANPA memanggil upstream — kuota tidak terbakar. Chaos TIDAK PERNAH mengubah skor kesehatan
                atau peringkat gratis (dicatat terpisah dengan source=&apos;chaos&apos;). Master switch ini default MATI; menyala saja TIDAK
                mengaktifkan apa pun — skenario harus dipilih per combo (halaman Combo) dan/atau per key (aturan key). Jangan nyalakan di
                traffic produksi.
              </p>
              <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13 }}>
                <input type="checkbox" checked={!!config.chaosEnabled} onChange={(e) => setConfig({ ...config, chaosEnabled: e.target.checked })} />
                Chaos mode aktif (master switch — skenario tetap dipilih per combo/key)
              </label>
              <div style={{ marginTop: 8 }}>
                <Button disabled={saving} onClick={() => saveConfig(config)}>Simpan konfigurasi</Button>
              </div>
            </div>
            <div style={{ borderTop: "1px solid var(--border)", paddingTop: 12 }}>
              <b style={{ fontSize: 14 }}>Preset auto-routing (Fase C item 25)</b>
              <p style={{ margin: "8px 0", fontSize: 13, color: "var(--text-secondary)" }}>
                Satu preset = satu bundel nilai konfigurasi yang sama (ambang, strategi smart, judge, budget) — bukan sistem kedua. Menerapkan
                preset menimpa nilai-nilai itu; pemilik tetap bisa mengubah tiap nilai manual sesudahnya. Preset aktif: <b>{config.routingPreset || "smart"}</b>.
              </p>
              <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
                <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <input type="checkbox" checked={!!config.routingVariantsEnabled} onChange={(e) => setConfig({ ...config, routingVariantsEnabled: e.target.checked })} />
                  Varian auto-routing aktif (master — mati = preset, intent, dan subscription-first tidak jalan)
                </label>
                <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <input type="checkbox" checked={!!config.intentClassifierEnabled} onChange={(e) => setConfig({ ...config, intentClassifierEnabled: e.target.checked })} />
                  Intent classifier (tebak maksud request sebelum memilih tingkat)
                </label>
                <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <input type="checkbox" checked={!!config.subscriptionFirstEnabled} onChange={(e) => setConfig({ ...config, subscriptionFirstEnabled: e.target.checked })} />
                  Subscription-first (model langganan/OAuth didahulukan di tiap tingkat)
                </label>
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 }}>
                {PRESET_META.map((p) => (
                  <Button key={p.id} disabled={saving || !config.routingVariantsEnabled} onClick={() => applyPreset(p.id)}>
                    {p.label}{config.routingPreset === p.id ? " ✓" : ""}
                  </Button>
                ))}
              </div>
              <p style={{ margin: "8px 0 0", fontSize: 13, color: "var(--text-secondary)" }}>
                {PRESET_META.find((p) => p.id === (config.routingPreset || "smart"))?.description || ""}
                {config.offlineOnly ? " Perhatian: mode offline aktif — hanya model lokal/node yang dipakai; tanpa provider lokal yang terhubung, auto/smart mengembalikan 503." : ""}
                {" "}Nyalakan dulu master di atas sebelum memilih preset; perubahan toggle di atas disimpan lewat tombol di bawah.
              </p>
              <div style={{ marginTop: 8 }}>
                <Button disabled={saving} onClick={() => saveConfig(config)}>Simpan konfigurasi</Button>
              </div>
            </div>
          </div>
        )}
      </Card>

      <Card title="Auto-tune — usulan dari log keputusan" subtitle="Usulan perubahan ambang berdasarkan pola di log keputusan — bukan tebakan.">
        {!autoTune && <p style={{ margin: 0 }}>Memuat analisis…</p>}
        {autoTune && (
          <div style={{ fontSize: 14 }}>
            <p style={{ margin: "4px 0" }}>Sampel: {autoTune.samples} keputusan live ({autoTune.days} hari) · mode: {autoTune.mode} · ambang sekarang: ringan &lt;{autoTune.current?.lightMax}, berat ≥{autoTune.current?.heavyMin}</p>
            {Object.entries(autoTune.perTier || {}).map(([t, s]) => (
              <p key={t} style={{ margin: "4px 0" }}>{TIER_META[t]?.label || t}: {s.n} request · naik tingkat {s.escalationRate === null ? "—" : `${Math.round(s.escalationRate * 100)}%`} · gagal {s.failureRate === null ? "—" : `${Math.round(s.failureRate * 100)}%`}</p>
            ))}
            <p style={{ margin: "4px 0", color: "var(--text-secondary)" }}>{autoTune.note}</p>
            {(autoTune.proposals || []).map((p, i) => (
              <p key={i} style={{ margin: "4px 0" }}><b>Usulan:</b> {p.field} {p.from} → {p.to} — {p.reason}</p>
            ))}
            {(autoTune.proposals || []).length > 0 && (
              <Button disabled={autoTuneLoading} onClick={applyAutoTune}>{autoTuneLoading ? "Menerapkan…" : "Terapkan usulan teratas"}</Button>
            )}
            {(autoTune.history || []).length > 0 && (
              <div style={{ marginTop: 8 }}>
                <b>Riwayat penerapan</b>
                {autoTune.history.slice(0, 5).map((h, i) => (
                  <p key={i} style={{ margin: "4px 0", fontSize: 13 }}>{fmtDate(h.at)} · {h.field} {h.from} → {h.to} · {h.reason}</p>
                ))}
              </div>
            )}
          </div>
        )}
      </Card>

      <Card title={`Tangga model (${ladder.length} model)`} subtitle="Urutan model dari ringan ke berat. Router memakai model termurah yang sehat di tingkatnya, lalu naik bila gagal atau kuota habis. Power 1–10: 1–4 ringan, 5–7 menengah, 8–10 berat.">
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}>
            <thead>
              <tr><th style={{ textAlign: "left" }}>Model</th><th style={{ textAlign: "left" }}>Power</th><th style={{ textAlign: "left" }}>Tingkat</th><th style={{ textAlign: "left" }}>Capability</th><th style={{ textAlign: "left" }}>Harga/1jt</th><th style={{ textAlign: "left" }}>Sehat</th><th /></tr>
            </thead>
            <tbody>
              {ladder.map((e) => (
                <tr key={e.modelStr} style={{ borderTop: "1px solid var(--border)" }}>
                  <td>{e.modelStr}<div style={{ fontSize: 12, color: "var(--text-secondary)" }}>{e.source}</div></td>
                  <td>
                    <Input type="number" min={1} max={10} value={powerEdit[e.modelStr] ?? e.power} onChange={(ev) => setPowerEdit({ ...powerEdit, [e.modelStr]: ev.target.value })} style={{ width: 64 }} />
                  </td>
                  <td><Badge variant={TIER_META[e.tier]?.variant || "default"}>{TIER_META[e.tier]?.label || e.tier}</Badge></td>
                  <td>{(e.capabilities || []).join(", ")}</td>
                  <td>{e.priceKnown ? `$${e.costIn ?? "?"}/$${e.costOut ?? "?"}` : "—"}</td>
                  <td>{e.health === "healthy" ? "Sehat" : e.health === "unknown" ? "—" : e.health}</td>
                  <td><Button disabled={saving} onClick={() => setPower(e.modelStr)}>Simpan</Button></td>
                </tr>
              ))}
              {ladder.length === 0 && <tr><td colSpan={7}>Belum ada model di tangga — sambungkan provider dulu, atau tambahkan model di bawah.</td></tr>}
            </tbody>
          </table>
        </div>
        <form onSubmit={addExtra} style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 12 }}>
          <Input placeholder="provider (mis. ag)" value={extraForm.provider} onChange={(e) => setExtraForm({ ...extraForm, provider: e.target.value })} style={{ width: 130 }} />
          <Input placeholder="model (mis. gemini-2.5-flash)" value={extraForm.model} onChange={(e) => setExtraForm({ ...extraForm, model: e.target.value })} style={{ width: 220 }} />
          <Input type="number" min={1} max={10} placeholder="power" value={extraForm.power} onChange={(e) => setExtraForm({ ...extraForm, power: e.target.value })} style={{ width: 80 }} />
          <Input placeholder="capability (chat,coding)" value={extraForm.capabilities} onChange={(e) => setExtraForm({ ...extraForm, capabilities: e.target.value })} style={{ width: 170 }} />
          <Input placeholder="context window" value={extraForm.contextWindow} onChange={(e) => setExtraForm({ ...extraForm, contextWindow: e.target.value })} style={{ width: 130 }} />
          <Button type="submit" disabled={saving}>Tambah model</Button>
        </form>
      </Card>

      <Card title="Kenapa model ini dipilih — log keputusan" subtitle="Tiap baris = satu keputusan routing: skor, tingkat, model yang dipilih, dan alasannya. Buka barisnya untuk melihat detail.">
        <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
          <Select value={decMode} onChange={(e) => setDecMode(e.target.value)}>
            <option value="live">Live (yang benar-benar jalan)</option>
            <option value="shadow">Shadow (yang AKAN dipilih smart routing)</option>
            <option value="combo">Combo (keputusan strategi combo)</option>
          </Select>
          <Button onClick={load}>Muat ulang</Button>
          {/* YurRouter Fase D (item 37): export log routing (maks 10.000 baris). */}
          <Button onClick={() => { window.location.href = `/api/usage/export?source=routing&format=csv&mode=${decMode}`; }} title="Unduh log keputusan routing (mode aktif) sebagai CSV — maks 10.000 baris">Unduh log (CSV)</Button>
          <Button onClick={() => { window.location.href = `/api/usage/export?source=routing&format=json&mode=${decMode}`; }} title="Unduh log keputusan routing (mode aktif) sebagai JSON — maks 10.000 baris">JSON</Button>
        </div>
        {decisions.length === 0 && <p style={{ margin: 0 }}>Belum ada keputusan {decMode === "shadow" ? "shadow" : decMode === "combo" ? "combo" : "live"}.</p>}
        {decisions.map((d) => (
          <details key={d.id} style={{ borderTop: "1px solid var(--border)", padding: "8px 0" }} onToggle={(e) => { if (e.currentTarget.open) loadExplain(d.id); }}>
            <summary style={{ cursor: "pointer" }}>
              #{d.id} · {fmtDate(d.createdAt)} · skor {d.score ?? "—"} · {TIER_META[d.tier]?.label || d.tier || "—"} · {d.chosenModel || "—"}
              {d.strategy ? ` · strategi ${d.strategy}` : ""}
              {d.mode === "shadow" && d.actualModel ? ` (jalan: ${d.actualModel}${d.shadowDiffers ? " — BERBEDA" : " — sama"})` : ""}
              {d.mode === "combo" && d.actualModel ? ` (menang: ${d.actualModel})` : ""}
              {" · "}{d.outcome || ""}
            </summary>
            {explainById[d.id] && (
              <p style={{ fontSize: 13, margin: "8px 0 0" }}>
                Penjelasan lengkap: {explainById[d.id].complete ? "lengkap ✓" : "rekonstruksi (belum lengkap)"}
                {explainById[d.id].health ? ` · health model terpilih: ${explainById[d.id].health.status} (${explainById[d.id].health.successRate ?? "—"}% sukses, p95 ${explainById[d.id].health.p95LatencyMs ?? "—"} ms, ${explainById[d.id].health.requests ?? 0} req 24 jam)` : ""}
                {explainById[d.id].note ? ` — ${explainById[d.id].note}` : ""}
              </p>
            )}
            <ul style={{ margin: "8px 0 0", paddingLeft: 20, fontSize: 13 }}>
              {(d.reasons || []).map((r, i) => <li key={i}>{r}</li>)}
            </ul>
            {(d.steps || []).length > 0 && (
              <div style={{ fontSize: 13, margin: "8px 0 0" }}>
                <b>Langkah:</b>
                <ul style={{ margin: "4px 0 0", paddingLeft: 20 }}>
                  {d.steps.map((s, i) => (
                    <li key={i}>
                      {s.type === "expand" ? `ekspansi: ${s.via ? `${s.via} → ` : ""}${s.combo}`
                        : s.type === "attempt" ? `percobaan ${s.model}: ${s.outcome === "success" ? "berhasil" : `gagal${s.status ? ` (HTTP ${s.status})` : ""}`}${s.reason ? ` — ${s.reason}` : ""}`
                        : s.type === "direct" ? `model langsung: ${s.model}`
                        : s.type === "escalation" ? `eskalasi: ${s.from} → ${s.to} (${s.reason})`
                        : s.type === "chosen" ? `dipilih: ${s.model || "—"} (${s.outcome || ""})`
                        : JSON.stringify(s)}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {(d.candidates || []).length > 0 && (
              <div style={{ fontSize: 13, margin: "8px 0 0" }}>
                <b>Alternatif (kenapa tidak dipilih):</b>
                <ul style={{ margin: "4px 0 0", paddingLeft: 20 }}>
                  {d.candidates.filter((c) => c.model !== d.chosenModel).map((c, i) => (
                    <li key={i}>{c.model}{c.tier ? ` (${c.tier})` : ""} — {c.reason || c.whyNot || "tanpa alasan tercatat"}</li>
                  ))}
                </ul>
              </div>
            )}
            {(d.escalations || []).length > 0 && (
              <p style={{ fontSize: 13, margin: "8px 0 0" }}>Eskalasi: {(d.escalations || []).map((e) => `${e.from} → ${e.to} (${e.reason})`).join("; ")}</p>
            )}
            {d.judge && (
              <p style={{ fontSize: 13, margin: "8px 0 0" }}>
                Penilai zona abu-abu: {d.judge.model || "—"} → {TIER_META[d.judge.tier]?.label || d.judge.tier}
                {d.judge.cached ? " (dari cache — tidak ada panggilan baru)" : " (panggilan baru)"}
                {d.judge.costMicroUsd ? ` · biaya ${fmtUsd(d.judge.costMicroUsd)}` : ""}
              </p>
            )}
            {d.costMicroUsd !== null && d.costMicroUsd !== undefined && (
              <p style={{ fontSize: 13, margin: "4px 0 0" }}>
                {d.mode === "shadow" ? "Perkiraan selisih biaya (smart vs jalan): " : "Biaya (estimasi): "}{fmtUsd(d.costMicroUsd)}
              </p>
            )}
          </details>
        ))}
      </Card>

      <Card title="Label capability — bertingkat 1-10 + detail media" subtitle="Seberapa bagus tiap model untuk tiap kemampuan (chat, coding, gambar, dsb.). Dipakai router untuk memilih model yang cocok dengan tugasnya.">
        <form onSubmit={loadLabels} style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
          <Input placeholder="provider" value={labelQuery.provider} onChange={(e) => setLabelQuery({ ...labelQuery, provider: e.target.value })} style={{ width: 130 }} />
          <Input placeholder="model" value={labelQuery.model} onChange={(e) => setLabelQuery({ ...labelQuery, model: e.target.value })} style={{ width: 220 }} />
          <Button type="submit">Lihat label</Button>
        </form>
        {labels.length > 0 && (
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}>
            <thead><tr><th style={{ textAlign: "left" }}>Capability</th><th style={{ textAlign: "left" }}>Level</th><th style={{ textAlign: "left" }}>Sumber</th><th style={{ textAlign: "left" }}>Detail</th><th /></tr></thead>
            <tbody>
              {labels.map((l) => (
                <tr key={l.capability} style={{ borderTop: "1px solid var(--border)" }}>
                  <td>{l.capability}</td>
                  <td><Input type="number" min={1} max={10} value={labelEdit[`${l.provider}/${l.model}/${l.capability}`] ?? l.level} onChange={(e) => setLabelEdit({ ...labelEdit, [`${l.provider}/${l.model}/${l.capability}`]: e.target.value })} style={{ width: 64 }} /></td>
                  <td>{l.source === "catalog" ? "katalog (provisional)" : l.source === "scan" ? "tes onboarding" : "pemilik"}</td>
                  <td style={{ fontSize: 12 }}>{l.details ? JSON.stringify(l.details) : "—"}</td>
                  <td><Button onClick={() => saveLabel(l)}>Simpan</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p style={{ fontSize: 13, color: "var(--text-secondary)", margin: "8px 0 0" }}>
          Level dari katalog bersifat provisional sampai dikoreksi pemilik atau dikonfirmasi tes onboarding.
        </p>
      </Card>

      <Card title="Resep job — Remotion + TTS" subtitle="Resep siap pakai untuk job video: urutan model yang dipakai tiap langkah.">
        <form onSubmit={runJob} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <label>Resep
            <Select value={jobForm.recipeId} onChange={(e) => setJobForm({ ...jobForm, recipeId: e.target.value })}>
              {config && Object.entries(config.recipes || {}).map(([id, r]) => <option key={id} value={id}>{r.label || id}</option>)}
            </Select>
          </label>
          <label>Narasi / prompt
            <Input value={jobForm.prompt} onChange={(e) => setJobForm({ ...jobForm, prompt: e.target.value })} placeholder="Tulis narasi videonya di sini…" />
          </label>
          <label>Durasi target (detik)
            <Input type="number" value={jobForm.durationSec} onChange={(e) => setJobForm({ ...jobForm, durationSec: e.target.value })} style={{ width: 110 }} />
          </label>
          <div><Button type="submit" disabled={jobRunning || !jobForm.prompt.trim()}>{jobRunning ? "Menjalankan…" : "Jalankan job"}</Button></div>
        </form>
        {jobResult && (
          <div style={{ marginTop: 12, fontSize: 14 }}>
            <p style={{ margin: "4px 0" }}><b>Job {jobResult.jobId}</b> — {jobResult.ok ? "selesai" : `gagal: ${jobResult.error}`}</p>
            <p style={{ margin: "4px 0" }}>Model tunggal: {jobResult.singleModel || "tidak — kolaborasi 2 model"} · Durasi audio: {jobResult.audioDurationSec !== null && jobResult.audioDurationSec !== undefined ? `${Number(jobResult.audioDurationSec).toFixed(1)} dtk` : "—"}</p>
            {(jobResult.steps || []).map((s, i) => (
              <p key={i} style={{ margin: "4px 0" }}>{s.id} ({s.capability}) → {s.model || "—"} · {s.status} · {s.attempts} percobaan{s.error ? ` · ${s.error}` : ""}</p>
            ))}
            {jobResult.code && <details><summary>Kode Remotion</summary><pre style={{ whiteSpace: "pre-wrap", fontSize: 12, maxHeight: 300, overflow: "auto" }}>{jobResult.code.slice(0, 4000)}</pre></details>}
            <p style={{ fontSize: 13, color: "var(--text-secondary)" }}>Router tidak me-render video — render kode + audio ini di pipeline video yang sudah ada.</p>
          </div>
        )}
        {jobs.length > 0 && (
          <div style={{ marginTop: 12 }}>
            <b>Job sebelumnya</b>
            {jobs.slice(0, 10).map((j) => (
              <p key={j.jobId} style={{ margin: "4px 0", fontSize: 13 }}>{j.jobId} · {fmtDate(j.createdAt)} · {j.ok ? "selesai" : "gagal"} · {j.singleModel ? `satu model (${j.singleModel})` : "kolaborasi"}</p>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
