"use client";

// Pengaturan fairshare (settings.fairshare): mode + batas token.
// Batasnya berlaku PER API key — pemakaian tiap key dihitung sendiri
// dalam jendela bergulir 1 jam (fairshare.js) — sedangkan mode/batasnya
// dikonfigurasi global di sini. Dipakai halaman Routing (di dalam kartu
// pipeline) dan bagian API Keys halaman Endpoint.
//
// Flag env "fairshare" tetap gerbang utama dan default OFF: menyimpan
// pengaturan ini tidak menyalakan apa pun sampai operator menyalakan
// YUR_FEATURE_FAIRSHARE=1 di server.

import { useCallback, useEffect, useState } from "react";
import PropTypes from "prop-types";
import Button from "@/shared/components/Button";
import Input from "@/shared/components/Input";
import Select from "@/shared/components/Select";
import { isEnabled } from "@/lib/yur/featureFlags";
import { normalizeFairshare } from "@/lib/yur/pipelineSettings";

export default function FairshareSettingsSection({ showHeading = true }) {
  const [mode, setMode] = useState("shadow");
  const [limit, setLimit] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const flagOn = isEnabled("fairshare");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/settings", { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "gagal memuat pengaturan fairshare");
      const fs = data.fairshare || {};
      setMode(fs.mode === "enforce" ? "enforce" : "shadow");
      setLimit(fs.limitTokensPerWindow ? String(fs.limitTokensPerWindow) : "");
    } catch (err) {
      setError(err?.message || "gagal memuat pengaturan fairshare");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  async function save() {
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const { value, error: normError } = normalizeFairshare({
        mode,
        limitTokensPerWindow: limit.trim() === "" ? null : Number(limit),
      });
      if (normError) throw new Error(normError);
      // Baca ulang dulu supaya kunci fairshare lain tidak tertimpa.
      const freshRes = await fetch("/api/settings", { cache: "no-store" });
      const fresh = freshRes.ok ? await freshRes.json() : {};
      const res = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fairshare: { ...(fresh.fairshare || {}), ...value } }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || "gagal menyimpan fairshare");
      setNotice("Pengaturan fairshare tersimpan.");
    } catch (err) {
      setError(err?.message || "gagal menyimpan fairshare");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="min-w-0">
      {showHeading && (
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-semibold text-text-main">Fairshare per API key</h3>
          <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${flagOn ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400" : "bg-surface-2 text-text-muted"}`}>
            flag {flagOn ? "nyala" : "mati"}
          </span>
        </div>
      )}
      <p className="mt-1 text-[13px] leading-snug text-text-muted">
        Pemakaian tiap API key dihitung sendiri dalam jendela bergulir 1 jam.
        Mode shadow hanya mencatat; enforce menolak request (429) bila batas
        token per key terlampaui. Tanpa batas, fairshare hanya jadi petunjuk
        penjadwalan. Flag server <code className="break-all">YUR_FEATURE_FAIRSHARE</code> default
        mati — pengaturan ini baru berlaku setelah flag dinyalakan.
      </p>
      <div className="mt-3 flex flex-wrap items-end gap-3">
        <Select
          label="Mode"
          value={mode}
          onChange={(e) => setMode(e.target.value)}
          options={[
            { value: "shadow", label: "Shadow — catat saja" },
            { value: "enforce", label: "Enforce — tolak bila lewat batas" },
          ]}
          className="w-full min-w-0 max-w-[260px]"
          disabled={loading || saving}
        />
        <Input
          label="Batas token per key per jam"
          type="number"
          min="1"
          value={limit}
          onChange={(e) => setLimit(e.target.value)}
          placeholder="kosong = tanpa batas keras"
          className="w-full min-w-0 max-w-[240px]"
          disabled={loading || saving}
        />
        <Button onClick={save} disabled={loading || saving}>
          {saving ? "Menyimpan…" : "Simpan fairshare"}
        </Button>
      </div>
      {error && <p className="mt-2 text-sm text-red-500">{error}</p>}
      {notice && <p className="mt-2 text-sm text-text-muted">{notice}</p>}
    </div>
  );
}

FairshareSettingsSection.propTypes = {
  showHeading: PropTypes.bool,
};
