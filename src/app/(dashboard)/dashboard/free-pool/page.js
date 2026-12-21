// Free Pool dashboard (YurRouter Fase 4).
//
// One page for the whole pool: feed status + sync buttons, quota (shared
// section, also shown on Quota Tracker), and the catalog itself —
// add / edit / delete entries. The pool is served to clients as the combo
// `auto/free`: members resolve dynamically from this catalog, filtered by
// live connection + quota, best-first with fallback.

"use client";

import { useState, useEffect, useCallback, useMemo } from "react";
import Link from "next/link";
import { Card, Button, Modal, Input, Select, ConfirmModal, Badge } from "@/shared/components";
import FreePoolQuotaSection from "./FreePoolQuotaSection";
// fmtLimit/fmtUsed lokal dulu memakai Number() mentah — string deskriptif
// jadi NaN (pola yang sama dengan bug Radar "NaN token/bulan"). Pakai
// fmtNum dari radarFormat.js: angka diformat id-ID, string deskriptif
// tampil apa adanya, null/undefined → "—".
import { fmtNum } from "@/lib/yur/radarFormat.js";

function fmtDate(iso) {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("id-ID", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

const STATUS_META = {
  active: { label: "Aktif", variant: "success" },
  quarantine: { label: "Karantina", variant: "warning" },
  disabled: { label: "Nonaktif", variant: "default" },
  dead: { label: "Mati", variant: "error" },
};

const EMPTY_FORM = {
  provider: "", modelId: "", displayName: "",
  rpmLimit: "", rpdLimit: "", tpmLimit: "", tpdLimit: "",
  contextWindow: "", power: "", status: "active", routable: true,
};

export default function FreePoolPage() {
  const [entries, setEntries] = useState([]);
  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(null);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [providerFilter, setProviderFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [confirmDelete, setConfirmDelete] = useState(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [catRes, syncRes] = await Promise.all([fetch("/api/free-pool/catalog"), fetch("/api/free-pool/sync")]);
      const cat = await catRes.json();
      const sync = await syncRes.json();
      if (!catRes.ok) throw new Error(cat?.error || "gagal memuat katalog");
      setEntries(Array.isArray(cat.entries) ? cat.entries : []);
      if (syncRes.ok) setStatus(sync);
    } catch (err) {
      setError(err?.message || "gagal memuat katalog");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const providers = useMemo(() => [...new Set(entries.map((e) => e.provider))].sort(), [entries]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return entries.filter((e) => {
      if (providerFilter !== "all" && e.provider !== providerFilter) return false;
      if (statusFilter !== "all" && e.status !== statusFilter) return false;
      if (q && !(e.modelId.toLowerCase().includes(q) || (e.displayName || "").toLowerCase().includes(q))) return false;
      return true;
    });
  }, [entries, providerFilter, statusFilter, query]);

  const counts = useMemo(() => {
    const c = { total: entries.length, active: 0, quarantine: 0, disabled: 0, dead: 0 };
    for (const e of entries) if (c[e.status] !== undefined) c[e.status]++;
    return c;
  }, [entries]);

  const runSync = async (type) => {
    setSyncing(type);
    setNotice(null);
    try {
      const res = await fetch("/api/free-pool/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "sync gagal");
      setNotice(type === "snapshot"
        ? `Snapshot ${json.version || ""} diterapkan: +${json.inserted || 0} baru, ${json.updated || 0} diperbarui.`
        : `${json.ok || 0}/${json.providers || 0} provider dicek, ${json.quarantined || 0} masuk karantina, ${json.died || 0} mati.`);
      load();
    } catch (err) {
      setError(err?.message || "sync gagal");
    } finally {
      setSyncing(null);
    }
  };

  const openAdd = () => { setEditing("new"); setForm(EMPTY_FORM); };
  const openEdit = (entry) => {
    setEditing(entry);
    setForm({
      provider: entry.provider, modelId: entry.modelId,
      displayName: entry.displayName || entry.modelId,
      rpmLimit: entry.rpmLimit ?? "", rpdLimit: entry.rpdLimit ?? "",
      tpmLimit: entry.tpmLimit ?? "", tpdLimit: entry.tpdLimit ?? "",
      contextWindow: entry.contextWindow ?? "", power: entry.power ?? "",
      status: entry.status || "active", routable: entry.routable === 1,
    });
  };

  const saveForm = async () => {
    if (!form.provider.trim() || !form.modelId.trim()) { setError("Provider dan model wajib diisi."); return; }
    setSaving(true);
    setError(null);
    try {
      const num = (v) => (v === "" || v === null ? null : Number(v));
      const res = await fetch("/api/free-pool/catalog", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: form.provider.trim(), modelId: form.modelId.trim(),
          displayName: form.displayName.trim() || form.modelId.trim(),
          rpmLimit: num(form.rpmLimit), rpdLimit: num(form.rpdLimit),
          tpmLimit: num(form.tpmLimit), tpdLimit: num(form.tpdLimit),
          contextWindow: num(form.contextWindow), power: num(form.power),
          status: form.status, routable: !!form.routable,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "gagal menyimpan");
      setEditing(null);
      setNotice(editing === "new" ? "Entri ditambahkan." : "Entri diperbarui (nilai pemilik tidak akan ditimpa feed).");
      load();
    } catch (err) {
      setError(err?.message || "gagal menyimpan");
    } finally {
      setSaving(false);
    }
  };

  const doDelete = async () => {
    if (!confirmDelete) return;
    try {
      const res = await fetch(`/api/free-pool/catalog?provider=${encodeURIComponent(confirmDelete.provider)}&modelId=${encodeURIComponent(confirmDelete.modelId)}`, { method: "DELETE" });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "gagal menghapus");
      setNotice("Entri dihapus — feed tidak akan menghidupkannya lagi.");
      setConfirmDelete(null);
      load();
    } catch (err) {
      setError(err?.message || "gagal menghapus");
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold">Free Pool</h1>
        <p className="text-sm text-[var(--color-text-muted)] mt-1">
          Kumpulan provider gratis sebagai satu pool — combo <code>auto/free</code>. Seed dari snapshot FreeLLMAPI (gratis, terverifikasi),
          diperbarui dari <code>/v1/models</code> tiap provider. Entri baru masuk karantina sampai lolos scan onboarding.
        </p>
      </div>

      {/* Apa itu Free Pool & cara pakai (Fase A item 7) */}
      <Card title="Apa itu Free Pool & cara pakai" subtitle="Model gratis dari banyak provider, dipakai sebagai satu combo">
        <div className="space-y-3 text-sm text-text-main">
          <p>
            Free Pool mengumpulkan model-model gratis dari banyak provider dan menyajikannya sebagai <strong>satu combo</strong>{" "}
            <code className="rounded bg-surface-2 px-1 py-0.5 font-mono text-[13px]">auto/free</code>. Saat dipakai, router memilih model gratis yang
            sehat dan kuotanya masih ada — terbaik dulu, dan otomatis pindah ke model lain bila satu model mati atau limitnya habis.
          </p>
          <ol className="list-decimal space-y-1.5 pl-5">
            <li>
              <strong>Lewat API:</strong> kirim request ke <code className="rounded bg-surface-2 px-1 py-0.5 font-mono text-[13px]">/v1/chat/completions</code> dengan{" "}
              <code className="rounded bg-surface-2 px-1 py-0.5 font-mono text-[13px]">&quot;model&quot;: &quot;auto/free&quot;</code> — tidak perlu menyebut nama model gratis satu per satu.
            </li>
            <li>
              <strong>Lewat dashboard Chat:</strong> pilih model <code className="rounded bg-surface-2 px-1 py-0.5 font-mono text-[13px]">auto/free</code> di pemilih model (ada di bagian Combos).
            </li>
            <li>
              <strong>Tambah model sendiri:</strong> tombol &quot;Tambah model&quot; di tabel bawah. Entri baru masuk <strong>Karantina</strong> dan baru dipakai
              router setelah lolos scan onboarding (halaman Scan).
            </li>
          </ol>
          <p className="text-[var(--color-text-muted)]">
            Tiap model punya batas gratisnya sendiri (kolom RPM/RPD/TPM/TPD di tabel) dan kuota dihitung per akun provider — lihat bagian{" "}
            &quot;Free Pool — Kuota per Key&quot; di bawah. Katalog diperbarui dari snapshot FreeLLMAPI (harian) + cek live tiap provider (6 jam sekali,
            tombol di kartu Feed katalog).
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Link href="/dashboard/basic-chat" className="inline-flex min-h-11 items-center gap-2 rounded-[10px] bg-primary px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-primary-hover">
              Coba auto/free di Chat
            </Link>
            <Link href="/dashboard/scan" className="inline-flex min-h-11 items-center gap-2 rounded-[10px] border border-border bg-surface-2 px-4 py-2 text-sm font-medium text-text-main transition-colors hover:bg-surface">
              Buka halaman Scan
            </Link>
          </div>
          <pre className="overflow-x-auto rounded-xl bg-black/85 p-3 font-mono text-xs leading-relaxed text-green-200 dark:bg-white/5 dark:text-green-300">
{`POST /v1/chat/completions
{
  "model": "auto/free",
  "messages": [{ "role": "user", "content": "Halo" }]
}`}
          </pre>
        </div>
      </Card>

      {error && <Card className="border-red-500/40"><p className="text-sm text-red-500">{error}</p></Card>}
      {notice && <Card className="border-green-500/40"><p className="text-sm text-green-600 dark:text-green-400">{notice}</p></Card>}

      <Card title="Feed katalog" subtitle="Snapshot bulanan FreeLLMAPI (gratis) + daftar model live per provider">
        <div className="flex flex-wrap gap-2 items-center">
          <Button onClick={() => runSync("snapshot")} disabled={!!syncing}>
            {syncing === "snapshot" ? "Memperbarui…" : "Perbarui snapshot"}
          </Button>
          <Button variant="secondary" onClick={() => runSync("live")} disabled={!!syncing}>
            {syncing === "live" ? "Mengecek…" : "Cek /v1/models provider"}
          </Button>
          <Button variant="secondary" onClick={load}>Muat ulang</Button>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 mt-4 text-sm">
          <div><div className="text-2xl font-semibold">{counts.total}</div><div className="text-[var(--color-text-muted)]">entri katalog</div></div>
          <div><div className="text-2xl font-semibold text-green-600">{counts.active}</div><div className="text-[var(--color-text-muted)]">aktif</div></div>
          <div><div className="text-2xl font-semibold text-yellow-600">{counts.quarantine}</div><div className="text-[var(--color-text-muted)]">karantina</div></div>
          <div><div className="text-2xl font-semibold text-gray-500">{counts.disabled}</div><div className="text-[var(--color-text-muted)]">nonaktif</div></div>
          <div><div className="text-2xl font-semibold text-red-500">{counts.dead}</div><div className="text-[var(--color-text-muted)]">mati</div></div>
        </div>
        <p className="text-xs text-[var(--color-text-muted)] mt-3">
          Snapshot: {status?.snapshot?.version ? `${status.snapshot.version} (${fmtDate(status.snapshot.generatedAt || status.snapshot.appliedAt)})` : status?.seed ? `seed ${status.seed.snapshotVersion || "?"} (${fmtDate(status.seed.appliedAt)})` : "belum pernah"}
          {status?.snapshot?.lastError ? ` · galat terakhir: ${status.snapshot.lastError}` : ""}
          {status?.live ? ` · cek live terakhir ${fmtDate(status.live.at)} (${status.live.ok}/${status.live.providers} provider)` : ""}
        </p>
      </Card>

      <FreePoolQuotaSection />

      <Card
        title="Katalog model gratis"
        subtitle="Tambah, ubah, hapus entri. Nilai yang diubah di sini tersimpan sebagai override pemilik dan tidak ditimpa update otomatis."
        action={<Button onClick={openAdd}>Tambah model</Button>}
      >
        <div className="flex flex-wrap gap-2 mb-4">
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Cari model…" className="max-w-xs" />
          <Select
            value={providerFilter}
            onChange={(e) => setProviderFilter(e.target.value)}
            options={[{ value: "all", label: "Semua provider" }, ...providers.map((p) => ({ value: p, label: p }))]}
          />
          <Select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            options={[
              { value: "all", label: "Semua status" },
              { value: "active", label: "Aktif" },
              { value: "quarantine", label: "Karantina" },
              { value: "disabled", label: "Nonaktif" },
              { value: "dead", label: "Mati" },
            ]}
          />
        </div>
        {loading ? (
          <p className="text-sm text-[var(--color-text-muted)]">Memuat katalog…</p>
        ) : filtered.length === 0 ? (
          <p className="text-sm text-[var(--color-text-muted)]">Tidak ada entri yang cocok. {entries.length === 0 ? "Katalog kosong — jalankan \"Perbarui snapshot\"." : ""}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-[var(--color-text-muted)] border-b border-[var(--color-border)]">
                  <th className="py-2 pr-3 font-medium">Model</th>
                  <th className="py-2 pr-3 font-medium">Status</th>
                  <th className="py-2 pr-3 font-medium">RPM / RPD</th>
                  <th className="py-2 pr-3 font-medium">TPM / TPD</th>
                  <th className="py-2 pr-3 font-medium">Konteks</th>
                  <th className="py-2 pr-3 font-medium">Sumber</th>
                  <th className="py-2 font-medium">Aksi</th>
                </tr>
              </thead>
              <tbody>
                {filtered.slice(0, 200).map((e) => {
                  const meta = STATUS_META[e.status] || STATUS_META.active;
                  return (
                    <tr key={`${e.provider}/${e.modelId}`} className="border-b border-[var(--color-border)] last:border-0">
                      <td className="py-2 pr-3">
                        <div className="font-medium">{e.provider}/{e.modelId}</div>
                        <div className="text-xs text-[var(--color-text-muted)]">{e.displayName}{e.observedModelId && e.observedModelId !== e.modelId ? ` · teramati: ${e.observedModelId}` : ""}</div>
                      </td>
                      <td className="py-2 pr-3"><Badge variant={meta.variant}>{meta.label}</Badge></td>
                      <td className="py-2 pr-3 whitespace-nowrap">{fmtNum(e.rpmLimit)} / {fmtNum(e.rpdLimit)}</td>
                      <td className="py-2 pr-3 whitespace-nowrap">{fmtNum(e.tpmLimit)} / {fmtNum(e.tpdLimit)}</td>
                      <td className="py-2 pr-3 whitespace-nowrap">{fmtNum(e.contextWindow)}</td>
                      <td className="py-2 pr-3 whitespace-nowrap text-xs">{e.source}<br /><span className="text-[var(--color-text-muted)]">{fmtDate(e.fetchedAt)}</span></td>
                      <td className="py-2 whitespace-nowrap">
                        <button className="text-brand-600 dark:text-brand-300 underline mr-3" onClick={() => openEdit(e)}>Ubah</button>
                        <button className="text-red-500 underline" onClick={() => setConfirmDelete(e)}>Hapus</button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {filtered.length > 200 && <p className="text-xs text-[var(--color-text-muted)] mt-2">Menampilkan 200 dari {filtered.length} entri — persempit dengan filter.</p>}
          </div>
        )}
      </Card>

      {editing && (
        <Modal isOpen onClose={() => setEditing(null)} title={editing === "new" ? "Tambah model gratis" : `Ubah ${editing.provider}/${editing.modelId}`}>
          <div className="space-y-3">
            <Input label="Provider" value={form.provider} disabled={editing !== "new"} onChange={(e) => setForm({ ...form, provider: e.target.value })} placeholder="mis. aihorde" />
            <Input label="Model ID" value={form.modelId} disabled={editing !== "new"} onChange={(e) => setForm({ ...form, modelId: e.target.value })} placeholder="mis. koboldcpp/Apertus-v1.5-8B" />
            <Input label="Nama tampilan" value={form.displayName} onChange={(e) => setForm({ ...form, displayName: e.target.value })} />
            <div className="grid grid-cols-2 gap-3">
              <Input label="RPM (kosong = tidak diketahui)" type="number" value={form.rpmLimit} onChange={(e) => setForm({ ...form, rpmLimit: e.target.value })} />
              <Input label="RPD" type="number" value={form.rpdLimit} onChange={(e) => setForm({ ...form, rpdLimit: e.target.value })} />
              <Input label="TPM" type="number" value={form.tpmLimit} onChange={(e) => setForm({ ...form, tpmLimit: e.target.value })} />
              <Input label="TPD" type="number" value={form.tpdLimit} onChange={(e) => setForm({ ...form, tpdLimit: e.target.value })} />
              <Input label="Context window" type="number" value={form.contextWindow} onChange={(e) => setForm({ ...form, contextWindow: e.target.value })} />
              <Input label="Power 1–10" type="number" value={form.power} onChange={(e) => setForm({ ...form, power: e.target.value })} />
            </div>
            <Select
              label="Status"
              value={form.status}
              onChange={(e) => setForm({ ...form, status: e.target.value })}
              options={[
                { value: "active", label: "Aktif" },
                { value: "quarantine", label: "Karantina" },
                { value: "disabled", label: "Nonaktif" },
              ]}
            />
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={form.routable} onChange={(e) => setForm({ ...form, routable: e.target.checked })} />
              Bisa di-route oleh pool (routable)
            </label>
            <div className="flex gap-2 justify-end">
              <Button variant="secondary" onClick={() => setEditing(null)}>Batal</Button>
              <Button onClick={saveForm} disabled={saving}>{saving ? "Menyimpan…" : "Simpan"}</Button>
            </div>
          </div>
        </Modal>
      )}

      <ConfirmModal
        isOpen={!!confirmDelete}
        onClose={() => setConfirmDelete(null)}
        onConfirm={doDelete}
        title="Hapus entri katalog?"
        message={confirmDelete ? `${confirmDelete.provider}/${confirmDelete.modelId} akan dihapus. Feed tidak akan menghidupkannya lagi.` : ""}
      />
    </div>
  );
}
