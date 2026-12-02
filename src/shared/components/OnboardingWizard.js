"use client";

// YurRouter Fase 3 (kandidat 14) — wizard onboarding pertama kali.
// Port perilaku 9RouterX OnboardingWizard.svelte (MIT): kartu langkah
// setup (provider -> API key -> combo -> login) dari status asli
// /api/yur/onboarding, bisa ditutup (localStorage). Hanya tampil saat
// flag sidebarPresets nyala dan setup belum lengkap.

import { useEffect, useState } from "react";
import Link from "next/link";
import { isEnabled } from "@/lib/yur/featureFlags";

const DISMISSED_KEY = "yur-onboarding-dismissed";

const STEPS = [
  {
    key: "hasConnection",
    label: "Hubungkan provider",
    hint: "Tambah koneksi provider — dari situlah traffic dirutekan.",
    href: "/dashboard/providers",
    count: (s) => `${s.activeConns} aktif`,
  },
  {
    key: "hasKey",
    label: "Buat API key",
    hint: "Kunci yang dipakai client Anda untuk memanggil gateway.",
    href: "/dashboard/endpoint",
    count: (s) => `${s.activeKeys} aktif`,
  },
  {
    key: "hasCombo",
    label: "Buat combo (opsional)",
    hint: "Gabungan model dengan fallback otomatis.",
    href: "/dashboard/combos",
    count: (s) => `${s.combos} combo`,
  },
  {
    key: "loginRequired",
    label: "Login dashboard aktif",
    hint: "Aktifkan di Settings bila gateway bisa dijangkau dari luar loopback.",
    href: "/dashboard/profile",
    count: () => "aktif",
  },
];

export default function OnboardingWizard() {
  const [status, setStatus] = useState(null);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    if (!isEnabled("sidebarPresets")) return;
    try {
      if (globalThis.localStorage.getItem(DISMISSED_KEY) === "1") return;
    } catch { /* abaikan */ }
    fetch("/api/yur/onboarding")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => setStatus(data))
      .catch(() => setStatus(null));
  }, []);

  if (dismissed || !status || status.complete) return null;

  const finish = () => {
    try {
      globalThis.localStorage.setItem(DISMISSED_KEY, "1");
    } catch { /* abaikan */ }
    setDismissed(true);
  };

  return (
    <section className="mb-6 rounded-xl border border-brand-500/30 bg-brand-500/5 p-4" aria-label="Panduan setup YurRouter">
      <div className="flex items-center gap-2">
        <span className="material-symbols-outlined text-[18px] text-brand-500">shield_lock</span>
        <h2 className="text-sm font-bold text-text-main">Siapkan gateway Anda</h2>
        <button
          type="button"
          onClick={finish}
          aria-label="Tutup panduan setup"
          className="ml-auto cursor-pointer rounded p-1 text-text-muted transition-colors hover:text-text-main"
        >
          <span className="material-symbols-outlined text-[18px]">close</span>
        </button>
      </div>
      <ul className="mt-3 space-y-1.5">
        {STEPS.map((step) => {
          const done = status[step.key] === true;
          return (
            <li key={step.key} className="flex items-center gap-2 text-sm">
              <span className={`material-symbols-outlined text-[18px] ${done ? "text-emerald-500" : "text-text-muted"}`}>
                {done ? "check_circle" : "radio_button_unchecked"}
              </span>
              {done ? (
                <span className="text-text-main">
                  {step.label} ({step.count(status)})
                </span>
              ) : (
                <span className="text-text-muted">
                  <Link href={step.href} className="font-semibold text-text-main underline-offset-2 hover:underline">
                    {step.label}
                  </Link>{" "}
                  — {step.hint}
                </span>
              )}
            </li>
          );
        })}
      </ul>
      <button
        type="button"
        onClick={finish}
        className="mt-3 cursor-pointer rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-text-main transition-colors hover:bg-surface-2"
      >
        Selesai
      </button>
    </section>
  );
}
