// YurRouter Fase 9 — kartu Keamanan di Settings (Profile).
// Menampilkan: status enkripsi kredensial provider per koneksi + tombol
// migrasi, peringatan password default, rate limit /v1 + hit 429 terakhir,
// dan status instalasi manual Tailscale. TIDAK PERNAH menampilkan nilai
// kunci/token/secret apa pun — hanya hitungan dan status.
"use client";

import { useCallback, useEffect, useState } from "react";
import { Button, Card } from "@/shared/components";

export default function YurSecurityCard() {
  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState({ type: "", text: "" });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/yur/security");
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Gagal memuat status keamanan");
      setStatus(data);
    } catch (e) {
      setMessage({ type: "error", text: e?.message || "Gagal memuat status keamanan" });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const migrate = async () => {
    setBusy(true);
    setMessage({ type: "", text: "" });
    try {
      const res = await fetch("/api/yur/security", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "migrate" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Migrasi gagal");
      const r = data.result || {};
      setMessage({
        type: "success",
        text: `Migrasi selesai: ${r.migrated ?? 0} koneksi dienkripsi, ${r.alreadyEncrypted ?? 0} sudah terenkripsi, ${r.errors ?? 0} gagal.`,
      });
      await load();
    } catch (e) {
      setMessage({ type: "error", text: e?.message || "Migrasi gagal" });
    } finally {
      setBusy(false);
    }
  };

  const enc = status?.encryption;
  const hits = status?.rateLimit?.recentHits || [];

  return (
    <Card>
      <div className="flex items-center gap-3 mb-4">
        <div className="size-10 rounded-lg bg-emerald-500/10 text-emerald-500 flex items-center justify-center shrink-0">
          <span className="material-symbols-outlined text-[20px]">shield</span>
        </div>
        <div>
          <h3 className="text-base sm:text-lg font-semibold">Keamanan</h3>
          <p className="text-xs text-text-muted">Enkripsi kredensial, password, dan rate limit /v1.</p>
        </div>
      </div>

      {loading && <p className="text-sm text-text-muted">Memuat status keamanan…</p>}

      {!loading && status && (
        <div className="flex flex-col gap-3 text-sm">
          <div className="rounded-lg border border-border bg-bg p-3">
            <p className="font-semibold mb-1">Enkripsi kredensial provider</p>
            <p className="text-text-muted">
              {enc ? (
                <>
                  {enc.total} koneksi: <b className="text-text">{enc.encrypted} terenkripsi</b>
                  {enc.plaintext > 0 && <>, <b className="text-amber-500">{enc.plaintext} masih plaintext</b></>}
                  {enc.none > 0 && <>, {enc.none} tanpa rahasia</>}
                  {enc.error > 0 && <>, <b className="text-red-500">{enc.error} gagal dibuka</b></>}
                </>
              ) : "—"}
            </p>
            <p className="text-xs text-text-muted mt-1">
              Tiap koneksi dienkripsi dengan kunci sendiri (scrypt + HKDF dari master secret di data dir, AES-256-GCM).
              Dump database saja tidak bisa membuka kredensial.
            </p>
            {enc && enc.plaintext > 0 && (
              <div className="mt-2">
                <Button onClick={migrate} disabled={busy}>{busy ? "Memigrasikan…" : `Migrasikan ${enc.plaintext} koneksi sekarang`}</Button>
              </div>
            )}
            {enc && enc.error > 0 && (
              <p className="text-xs text-red-500 mt-2">
                Ada koneksi yang tidak bisa dibuka — master secret di data dir mungkin hilang/berbeda. Kredensial koneksi itu harus diisi ulang.
              </p>
            )}
          </div>

          {status.defaultPasswordInUse && (
            <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3">
              <p className="font-semibold text-amber-600 dark:text-amber-400">Password dashboard masih default (123456)</p>
              <p className="text-xs text-text-muted mt-1">Ganti di pengaturan Profile — akses jarak jauh ditolak selama password masih default.</p>
            </div>
          )}

          <div className="rounded-lg border border-border bg-bg p-3">
            <p className="font-semibold mb-1">Rate limit /v1 (per API key)</p>
            <p className="text-text-muted">
              Default: {status.rateLimit?.defaults?.rpm ?? "—"} request/menit,{" "}
              {(status.rateLimit?.defaults?.tpm ?? 0).toLocaleString("id-ID")} token/menit (estimasi)
              {status.rateLimit?.defaults?.enabled === false && " — saat ini NONAKTIF"}.
              Pelanggaran dijawab 429 + header Retry-After; dashboard/login tidak kena limit.
            </p>
            {hits.length > 0 ? (
              <ul className="mt-2 flex flex-col gap-1 text-xs text-text-muted">
                {hits.slice(0, 5).map((h) => (
                  <li key={h.id}>
                    {new Date(h.createdAt).toLocaleString("id-ID")} — {h.apiKeyName || "key"}: {h.kind} ({h.endpoint}), batas {h.limitValue}, tunggu {h.retryAfterSec} dtk
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-text-muted mt-1">Belum ada request yang kena limit.</p>
            )}
          </div>

          <div className="rounded-lg border border-border bg-bg p-3">
            <p className="font-semibold mb-1">Tailscale (Linux)</p>
            <p className="text-xs text-text-muted">
              Instalasi otomatis lewat install.sh dinonaktifkan — script itu tidak punya checksum resmi.
              Instal manual di terminal, lalu tekan Install lagi di halaman Endpoint.
            </p>
          </div>
        </div>
      )}

      {message.text && (
        <p className={`text-sm mt-3 ${message.type === "error" ? "text-red-500" : "text-green-600 dark:text-green-400"}`}>
          {message.text}
        </p>
      )}
    </Card>
  );
}
