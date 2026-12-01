// YurRouter Fase 6 — kartu Backup Terenkripsi di Settings (Fitur 7.4).
// Satu berkas berisi provider, API key, combo, label power/capability,
// aturan routing, dan katalog self-host — dienkripsi AES-256-GCM dengan
// kunci dari passphrase (scrypt). Tanpa passphrase yang sama, berkas tidak
// bisa dibuka. BUKAN pengganti backup database plaintext bawaan.
"use client";

import { useRef, useState } from "react";
import { Button, Card, Input, Toggle } from "@/shared/components";

export default function YurBackupCard() {
  const [passphrase, setPassphrase] = useState("");
  const [includeSecrets, setIncludeSecrets] = useState(true);
  const [oauthOnly, setOauthOnly] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState({ type: "", message: "" });
  const [importSummary, setImportSummary] = useState(null);
  const importFileRef = useRef(null);

  const download = async () => {
    if (passphrase.length < 8) {
      setStatus({ type: "error", message: "Passphrase minimal 8 karakter — ini yang membuka backup nanti." });
      return;
    }
    setBusy(true);
    setStatus({ type: "", message: "" });
    setImportSummary(null);
    try {
      const res = await fetch("/api/yur/backup/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ passphrase, includeSecrets, scope: oauthOnly ? "oauth" : "full" }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Gagal membuat backup");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
      anchor.href = url;
      anchor.download = oauthOnly ? `yurrouter-backup-oauth-${stamp}.json` : `yurrouter-backup-${stamp}.json`;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      URL.revokeObjectURL(url);
      setStatus({ type: "success", message: oauthOnly
        ? "Backup OAuth terenkripsi terunduh (hanya akun OAuth — impornya digabung, data lain tidak diubah). Simpan passphrase-nya — tanpa itu berkas tidak bisa dibuka."
        : `Backup terenkripsi terunduh (${includeSecrets ? "konfigurasi + rahasia" : "konfigurasi saja"}). Simpan passphrase-nya — tanpa itu berkas tidak bisa dibuka.` });
    } catch (e) {
      setStatus({ type: "error", message: e?.message || "Gagal membuat backup" });
    } finally {
      setBusy(false);
    }
  };

  const runImport = async (event) => {
    const file = event.target.files?.[0];
    if (importFileRef.current) importFileRef.current.value = "";
    if (!file) return;
    if (passphrase.length < 8) {
      setStatus({ type: "error", message: "Isi passphrase backup dulu (minimal 8 karakter)." });
      return;
    }
    setBusy(true);
    setStatus({ type: "", message: "" });
    setImportSummary(null);
    try {
      const raw = await file.text();
      const envelope = JSON.parse(raw);
      const res = await fetch("/api/yur/backup/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ passphrase, file: envelope }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Gagal memulihkan backup");
      setImportSummary(data.summary || null);
      setStatus({ type: "success", message: "Backup berhasil dipulihkan. Muat ulang halaman bila tampilan belum berubah." });
    } catch (e) {
      setStatus({ type: "error", message: e?.message || "Berkas backup tidak valid" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <div className="mb-4 flex items-center gap-3">
        <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-[#FFA8C5]/15 text-[#FFA8C5]">
          <span className="material-symbols-outlined text-[20px]">encrypted</span>
        </div>
        <div>
          <h2 className="text-lg font-semibold text-text-main">Backup Terenkripsi</h2>
          <p className="text-sm text-text-muted">Satu berkas untuk pindah VPS / pulih dari kerusakan</p>
        </div>
      </div>

      <p className="mb-3 text-sm text-text-muted">
        Berisi provider, API key, combo, label power/capability, aturan routing, dan katalog self-host.
        Dienkripsi AES-256-GCM (kunci dari passphrase via scrypt) — rahasia tidak pernah keluar sebagai teks polos.
      </p>

      <div className="flex flex-col gap-3">
        <Input
          label="Passphrase backup"
          type="password"
          value={passphrase}
          onChange={(e) => setPassphrase(e.target.value)}
          placeholder="Minimal 8 karakter — simpan baik-baik"
          hint="Passphrase ini TIDAK disimpan di server. Lupa passphrase = backup tidak bisa dibuka."
        />
        <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-bg p-3">
          <div>
            <p className="text-sm font-medium text-text-main">Sertakan rahasia (API key / token)</p>
            <p className="text-xs text-text-muted">Matikan untuk “konfigurasi saja” — key yang tersimpan akan terhapus saat restore dan wajib diisi ulang.</p>
          </div>
          <Toggle checked={includeSecrets} onChange={setIncludeSecrets} />
        </div>
        <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-bg p-3">
          <div>
            <p className="text-sm font-medium text-text-main">Hanya akun OAuth</p>
            <p className="text-xs text-text-muted">Ekspor hanya akun OAuth (login Google/dll) — buat pindah perangkat tanpa login ulang satu-satu. API key, combo, dan pengaturan tidak ikut; impornya digabung, bukan menimpa.</p>
          </div>
          <Toggle checked={oauthOnly} onChange={setOauthOnly} />
        </div>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button variant="primary" icon="download" onClick={download} loading={busy} className="min-h-11 w-full sm:w-auto">
            Unduh Backup Terenkripsi
          </Button>
          <Button variant="outline" icon="upload" onClick={() => importFileRef.current?.click()} disabled={busy} className="min-h-11 w-full sm:w-auto">
            Import Backup Terenkripsi
          </Button>
          <input ref={importFileRef} type="file" accept="application/json,.json" className="hidden" onChange={runImport} />
        </div>
        {status.message ? (
          <p className={`text-sm ${status.type === "error" ? "text-red-500" : "text-green-600 dark:text-green-400"}`}>{status.message}</p>
        ) : null}
        {importSummary ? (
          <div className="rounded-lg border border-border bg-bg p-3 text-sm text-text-muted">
            {importSummary.scope === "oauth" ? (
              <p>Digabungkan {importSummary.providerConnections} akun OAuth dari backup {importSummary.createdAt ? new Date(importSummary.createdAt).toLocaleString("id-ID") : ""} ({importSummary.includeSecrets ? "dengan token" : "tanpa token"}). Data lain tidak diubah.</p>
            ) : (
              <p>Dipulihkan dari backup {importSummary.createdAt ? new Date(importSummary.createdAt).toLocaleString("id-ID") : ""} ({importSummary.includeSecrets ? "dengan rahasia" : "konfigurasi saja"}): {importSummary.providerConnections} provider, {importSummary.apiKeys} API key, {importSummary.combos} combo, {importSummary.freeCatalog} entri katalog.</p>
            )}
            <p className="mt-1">{importSummary.oauthNote}</p>
            {importSummary.secretsWarning ? <p className="mt-1 font-medium text-amber-600 dark:text-amber-400">{importSummary.secretsWarning}</p> : null}
          </div>
        ) : null}
        <p className="text-xs text-text-muted">Catatan: refresh token OAuth di backup bisa sudah tidak valid saat dipulihkan — bila login OAuth gagal setelah restore, sambungkan ulang akunnya dari menu Providers.</p>
      </div>
    </Card>
  );
}
