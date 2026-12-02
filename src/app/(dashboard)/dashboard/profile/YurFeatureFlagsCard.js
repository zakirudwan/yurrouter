// YurRouter Fase B — kartu aktivasi feature flag di Settings (Profile).
// Toggle per fitur disimpan ke settings.featureFlags lewat
// PATCH /api/settings; server membacanya tanpa restart (cache
// featureFlags.js disegarkan settingsRepo). Flag yang env-nya
// (YUR_FEATURE_*) terpasang eksplisit terkunci: env menang atas
// settings, toggle-nya dinonaktifkan dan ditandai chip "env".
// Desain standar mengikuti kartu lain; penyempurnaan visual menunggu
// konsultasi desain (parent).
"use client";

import { useCallback, useEffect, useState } from "react";
import { Card, Toggle } from "@/shared/components";
import {
  FEATURE_FLAGS,
  FEATURE_FLAG_META,
  flagEnvSuffix,
  setSettingsFlags,
} from "@/lib/yur/featureFlags";

export default function YurFeatureFlagsCard() {
  const [stored, setStored] = useState({});
  const [envLocked, setEnvLocked] = useState({});
  const [effective, setEffective] = useState({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState("");
  const [message, setMessage] = useState({ type: "", text: "" });

  const apply = useCallback((data) => {
    setStored(data.featureFlags || {});
    setEnvLocked(data.featureFlagEnv || {});
    setEffective(data.featureFlagsEffective || {});
    // Lapis settings sisi client (sidebar/dsb. membaca isEnabled).
    setSettingsFlags(data.featureFlags || {});
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/settings", { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Gagal memuat feature flag");
      apply(data);
    } catch (e) {
      setMessage({ type: "error", text: e?.message || "Gagal memuat feature flag" });
    } finally {
      setLoading(false);
    }
  }, [apply]);

  useEffect(() => { load(); }, [load]);

  const toggle = async (name, value) => {
    const next = { ...stored, [name]: value };
    setSaving(name);
    setMessage({ type: "", text: "" });
    // Optimistis: keadaan efektif mengikuti toggle kecuali terkunci env.
    setStored(next);
    setEffective((prev) => ({ ...prev, [name]: value }));
    try {
      const res = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ featureFlags: next }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Gagal menyimpan feature flag");
      apply(data);
      setMessage({
        type: "success",
        text: `${FEATURE_FLAG_META[name]?.label || name} ${value ? "dinyalakan" : "dimatikan"}.`,
      });
    } catch (e) {
      setMessage({ type: "error", text: e?.message || "Gagal menyimpan feature flag" });
      await load();
    } finally {
      setSaving("");
    }
  };

  const onCount = FEATURE_FLAGS.filter((n) => effective[n]).length;

  return (
    <Card>
      <div className="flex items-center gap-3 mb-4">
        <div className="p-2 rounded-lg bg-emerald-500/10 text-emerald-500 shrink-0">
          <span className="material-symbols-outlined text-[20px]">toggle_on</span>
        </div>
        <h3 className="text-base sm:text-lg font-semibold">Fitur (feature flag)</h3>
        <span className="ml-auto text-xs sm:text-sm text-text-muted">
          {loading ? "memuat…" : `${onCount}/${FEATURE_FLAGS.length} nyala`}
        </span>
      </div>

      <p className="text-xs sm:text-sm text-text-muted mb-4">
        Semua fitur besar default mati. Nyalakan di sini — berlaku tanpa restart.
        Flag bertanda <span className="font-medium">env</span> dikunci variabel
        lingkungan server (<code>YUR_FEATURE_*</code>) dan tidak bisa diubah dari sini.
        Sebagian fitur juga butuh opt-in per combo di halaman Routing.
      </p>

      <div className="flex flex-col divide-y divide-border/50">
        {FEATURE_FLAGS.map((name) => {
          const meta = FEATURE_FLAG_META[name] || { label: name, desc: "" };
          const locked = Object.prototype.hasOwnProperty.call(envLocked, name);
          const on = locked ? envLocked[name] : Boolean(effective[name]);
          return (
            <div key={name} className="flex items-start justify-between gap-4 py-3">
              <div className="flex-1 min-w-0">
                <p className="font-medium text-sm sm:text-base flex flex-wrap items-center gap-2">
                  {meta.label}
                  {locked && (
                    <span className="rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-400 px-2 py-0.5 text-[11px] font-medium">
                      env: {envLocked[name] ? "nyala" : "mati"}
                    </span>
                  )}
                </p>
                <p className="text-xs sm:text-sm text-text-muted">{meta.desc}</p>
                <p className="text-[11px] text-text-muted/70 mt-0.5">
                  <code>{name}</code> · <code>YUR_FEATURE_{flagEnvSuffix(name)}</code>
                </p>
              </div>
              <Toggle
                checked={on}
                onChange={(v) => toggle(name, v)}
                disabled={loading || locked || saving === name}
              />
            </div>
          );
        })}
      </div>

      {message.text && (
        <p className={`text-xs sm:text-sm ${message.type === "error" ? "text-red-500" : "text-green-500"} pt-3 border-t border-border/50`}>
          {message.text}
        </p>
      )}
    </Card>
  );
}
