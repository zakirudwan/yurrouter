// YurRouter Fase S (item 27a) — kartu TOTP di Settings (Profile).
// Alur: Aktifkan → password → QR + kunci manual → verifikasi 1 kode →
// kode pemulihan ditampilkan SEKALI. Nonaktifkan: password + 1 kode
// (atau kode pemulihan). TIDAK PERNAH menampilkan secret setelah enroll.
"use client";

import { useCallback, useEffect, useState } from "react";
import { Button, Card } from "@/shared/components";

export default function YurTotpCard() {
  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState({ type: "", text: "" });
  const [step, setStep] = useState("idle"); // idle | setup | codes
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [setup, setSetup] = useState(null); // { secret, qrDataUrl }
  const [backupCodes, setBackupCodes] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/auth/mfa/status");
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Gagal memuat status TOTP");
      setStatus(data);
    } catch (e) {
      setMessage({ type: "error", text: e?.message || "Gagal memuat status TOTP" });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const startSetup = async () => {
    setBusy(true);
    setMessage({ type: "", text: "" });
    try {
      const res = await fetch("/api/auth/mfa/setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Setup gagal");
      setSetup(data);
      setStep("setup");
    } catch (e) {
      setMessage({ type: "error", text: e?.message || "Setup gagal" });
    } finally {
      setBusy(false);
    }
  };

  const confirmEnable = async () => {
    setBusy(true);
    setMessage({ type: "", text: "" });
    try {
      const res = await fetch("/api/auth/mfa/enable", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password, secret: setup?.secret, code }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Aktivasi gagal");
      setBackupCodes(data.backupCodes || []);
      setStep("codes");
      setPassword("");
      setCode("");
      setSetup(null);
      await load();
    } catch (e) {
      setMessage({ type: "error", text: e?.message || "Aktivasi gagal" });
    } finally {
      setBusy(false);
    }
  };

  const disable = async () => {
    setBusy(true);
    setMessage({ type: "", text: "" });
    try {
      const res = await fetch("/api/auth/mfa/disable", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password, code }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Nonaktifkan gagal");
      setMessage({ type: "success", text: "TOTP dinonaktifkan." });
      setPassword("");
      setCode("");
      await load();
    } catch (e) {
      setMessage({ type: "error", text: e?.message || "Nonaktifkan gagal" });
    } finally {
      setBusy(false);
    }
  };

  const cancelSetup = () => {
    setStep("idle");
    setSetup(null);
    setCode("");
    setMessage({ type: "", text: "" });
  };

  return (
    <Card>
      <div className="flex items-center gap-3 mb-4">
        <div className="size-10 rounded-lg bg-brand-500/10 text-brand-500 flex items-center justify-center shrink-0">
          <span className="material-symbols-outlined text-[20px]">phonelink_lock</span>
        </div>
        <div>
          <h3 className="text-base sm:text-lg font-semibold">Autentikasi Dua Faktor (TOTP)</h3>
          <p className="text-xs text-text-muted">Kode 6 digit dari aplikasi authenticator, setelah password.</p>
        </div>
      </div>

      {loading && <p className="text-sm text-text-muted">Memuat status TOTP…</p>}

      {!loading && status && (
        <div className="flex flex-col gap-3 text-sm">
          <div className="rounded-lg border border-border bg-bg p-3">
            <p className="font-semibold mb-1">Status: {status.enabled ? "Aktif" : "Nonaktif"}</p>
            {status.enabled ? (
              <p className="text-text-muted">
                Kode pemulihan tersisa: <b className="text-text-main">{status.backupCodesRemaining}</b> dari 10.
                {status.enabledAt && <> Diaktifkan {new Date(status.enabledAt).toLocaleDateString("id-ID")}.</>}
              </p>
            ) : (
              <p className="text-text-muted">
                Login password saja. Aktifkan TOTP supaya akun dashboard tidak bisa dibobol hanya dengan password.
              </p>
            )}
          </div>

          {message.text && (
            <p className={message.type === "error" ? "text-red-500" : "text-green-600 dark:text-green-400"}>{message.text}</p>
          )}

          {/* Langkah 1: password → minta QR */}
          {!status.enabled && step === "idle" && (
            <div className="flex flex-col gap-2">
              <label className="text-sm font-medium">Password saat ini</label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Password dashboard"
                autoComplete="current-password"
                className="rounded-lg border border-border bg-bg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-brand-500/30"
              />
              <div>
                <Button variant="primary" onClick={startSetup} loading={busy} disabled={!password}>
                  Aktifkan TOTP
                </Button>
              </div>
              <p className="text-xs text-text-muted">Butuh aplikasi authenticator (Google Authenticator, Authy, 1Password, dsb.).</p>
            </div>
          )}

          {/* Langkah 2: QR + kunci manual + verifikasi 1 kode */}
          {!status.enabled && step === "setup" && setup && (
            <div className="flex flex-col gap-3">
              <p className="text-text-muted">Pindai QR ini di aplikasi authenticator, lalu masukkan kode 6 digit yang muncul.</p>
              {setup.qrDataUrl && (
                <img src={setup.qrDataUrl} alt="QR enrollment TOTP" className="size-48 rounded-lg border border-border bg-white p-2" />
              )}
              <div>
                <p className="text-xs text-text-muted mb-1">Tidak bisa memindai? Masukkan kunci ini manual:</p>
                <code className="block break-all rounded-lg border border-border bg-bg p-2 font-mono text-xs select-all">{setup.secret}</code>
              </div>
              <label className="text-sm font-medium">Kode 6 digit dari aplikasi</label>
              <input
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="123456"
                maxLength={11}
                className="rounded-lg border border-border bg-bg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-brand-500/30"
              />
              <div className="flex gap-2">
                <Button variant="primary" onClick={confirmEnable} loading={busy} disabled={!code}>
                  Verifikasi &amp; aktifkan
                </Button>
                <Button variant="secondary" onClick={cancelSetup} disabled={busy}>
                  Batal
                </Button>
              </div>
            </div>
          )}

          {/* Kode pemulihan — hanya tampil sekali */}
          {!status.enabled && step === "codes" && backupCodes && (
            <div className="flex flex-col gap-3">
              <p className="font-semibold text-amber-600 dark:text-amber-400">
                Simpan 10 kode pemulihan ini di tempat aman — masing-masing hanya bisa dipakai sekali, dan tidak akan ditampilkan lagi.
              </p>
              <div className="grid grid-cols-2 gap-2 font-mono text-sm">
                {backupCodes.map((c) => (
                  <code key={c} className="rounded-lg border border-border bg-bg px-2 py-1.5 text-center select-all">{c}</code>
                ))}
              </div>
              <div>
                <Button
                  variant="primary"
                  onClick={() => { setBackupCodes(null); setStep("idle"); setMessage({ type: "success", text: "TOTP aktif. Pastikan kode pemulihan sudah tersimpan." }); }}
                >
                  Saya sudah menyimpan kodenya
                </Button>
              </div>
            </div>
          )}

          {/* Nonaktifkan */}
          {status.enabled && (
            <div className="flex flex-col gap-2">
              <label className="text-sm font-medium">Password saat ini</label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Password dashboard"
                autoComplete="current-password"
                className="rounded-lg border border-border bg-bg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-brand-500/30"
              />
              <label className="text-sm font-medium">Kode TOTP / pemulihan</label>
              <input
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="123456 atau XXXXX-XXXXX"
                maxLength={11}
                className="rounded-lg border border-border bg-bg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-brand-500/30"
              />
              <div>
                <Button variant="secondary" onClick={disable} loading={busy} disabled={!password}>
                  Nonaktifkan TOTP
                </Button>
              </div>
              <p className="text-xs text-text-muted">
                Kehilangan authenticator dan kode pemulihan? Di server: set <code>YUR_DISABLE_MFA=true</code>, restart, lalu nonaktifkan dari localhost tanpa kode — kemudian unset dan restart lagi.
              </p>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}
