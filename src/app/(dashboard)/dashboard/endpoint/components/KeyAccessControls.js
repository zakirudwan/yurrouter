"use client";

// Per-API-key access control on the Endpoint page (bagian "Batas akses").
// Toggle "Batasi akses" per key; bila menyala, key hanya boleh memanggil
// combo/model di daftar izin, ditampilkan sebagai badge yang bisa dihapus.
// Entri dipilih lewat ModelSelectModal bersama yang sama dengan editor combo.
//
// Item 1 (2 Des 2026): batas menyala tapi daftar izin kosong = key tidak bisa
// dipakai sama sekali. Keadaan itu ditampilkan sebagai peringatan besar yang
// mustahil terlewat, dengan perbaikan satu ketukan: tombol "Perbaiki
// sekarang" membuka panel diff (sebelum → sesudah) dan perubahan HANYA
// disimpan setelah konfirmasi eksplisit — daftar izin tidak pernah diubah
// diam-diam. Penyimpanan memakai API yang sudah ada lewat onChange di
// EndpointPageClient (PUT /api/keys/:id { access }).
import { useState } from "react";
import PropTypes from "prop-types";
import { Toggle, ModelSelectModal } from "@/shared/components";

export default function KeyAccessControls({ apiKey, onChange, onRequestRestrict }) {
  const access = apiKey.access || { restricted: false, allow: [] };
  const allow = access.allow || [];
  const isBlocked = access.restricted && allow.length === 0;
  const [pickerOpen, setPickerOpen] = useState(false);
  const [activeProviders, setActiveProviders] = useState([]);
  const [modelAliases, setModelAliases] = useState({});
  // Panel perbaikan satu ketukan: null = tertutup.
  // { status: "loading"|"error"|"ready", mode, before, after, error, applying }
  const [fix, setFix] = useState(null);

  const openPicker = async () => {
    setPickerOpen(true);
    // Same sources the combo editor feeds the picker with.
    try {
      const [providersRes, aliasRes] = await Promise.all([fetch("/api/providers"), fetch("/api/models/alias")]);
      if (providersRes.ok) setActiveProviders((await providersRes.json()).connections || []);
      if (aliasRes.ok) setModelAliases((await aliasRes.json()).aliases || {});
    } catch (error) {
      console.log("Error loading picker data:", error);
    }
  };

  const setAllow = (nextAllow) => onChange({ restricted: true, allow: nextAllow });
  const add = (model) => {
    const value = model?.value;
    if (value && !allow.some((e) => e.toLowerCase() === value.toLowerCase())) setAllow([...allow, value]);
  };
  const remove = (value) => setAllow(allow.filter((e) => e !== value));

  // Satu ketukan "Perbaiki sekarang": susun usulan perubahan dan tampilkan
  // diff-nya. Belum ada yang disimpan di tahap ini.
  // Usulan: izinkan semua combo yang ada sekarang (batas tetap menyala).
  // Bila belum ada combo sama sekali, usulannya mematikan batas akses.
  const openFix = async () => {
    setFix({ status: "loading", before: [...allow], after: [], mode: null, applying: false });
    try {
      const res = await fetch("/api/combos");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const names = [];
      for (const combo of data.combos || []) {
        const name = String(combo?.name || "").trim();
        if (name && !names.some((n) => n.toLowerCase() === name.toLowerCase())) names.push(name);
      }
      if (names.length > 0) {
        setFix({ status: "ready", mode: "allow-combos", before: [...allow], after: names, applying: false });
      } else {
        setFix({ status: "ready", mode: "unrestrict", before: [...allow], after: [], applying: false });
      }
    } catch (error) {
      setFix({ status: "error", mode: null, before: [...allow], after: [], applying: false, error: error.message });
    }
  };

  // Konfirmasi eksplisit: baru di sini perubahan disimpan, lewat API simpan
  // yang sudah ada (onChange -> PUT /api/keys/:id { access }).
  const applyFix = async () => {
    if (!fix || fix.status !== "ready" || fix.applying) return;
    setFix({ ...fix, applying: true, error: null });
    const nextAccess =
      fix.mode === "allow-combos"
        ? { restricted: true, allow: fix.after }
        : { restricted: false, allow: fix.before };
    const result = await onChange(nextAccess);
    if (result === false) {
      setFix({ ...fix, applying: false, error: "Gagal menyimpan. Coba lagi." });
    } else {
      setFix(null);
    }
  };

  return (
    <section
      className="rounded-2xl border border-black/[0.06] bg-black/[0.02] p-3 motion-safe:transition-colors sm:p-4 dark:border-white/[0.08] dark:bg-white/[0.03]"
      data-testid="key-access"
      aria-label="Batas akses"
    >
      <div className="flex items-center gap-2">
        <span className="flex size-7 items-center justify-center rounded-lg bg-amber-500/10 text-amber-600 dark:text-amber-300">
          <span className="material-symbols-outlined text-[16px]">lock</span>
        </span>
        <h3 className="text-sm font-semibold text-text-main">Batas akses</h3>
        {access.restricted && !isBlocked && (
          <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-300">
            {allow.length} diizinkan
          </span>
        )}
      </div>

      <div className="mt-3">
        <Toggle
          size="sm"
          checked={access.restricted}
          label="Batasi akses"
          description="Hanya combo/model di daftar izin yang boleh dipanggil."
          onChange={(checked) => (checked ? onRequestRestrict() : onChange({ restricted: false, allow }))}
        />
      </div>

      {!access.restricted && (
        <p className="mt-2 text-xs text-text-muted">Key ini boleh memanggil semua combo/model.</p>
      )}

      {isBlocked && (
        <div
          role="alert"
          className="mt-3 rounded-xl border border-amber-300 bg-amber-50 p-3 dark:border-amber-500/40 dark:bg-amber-500/10"
        >
          <div className="flex items-start gap-2">
            <span className="material-symbols-outlined shrink-0 text-[20px] text-amber-600 dark:text-amber-300">warning</span>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-amber-800 dark:text-amber-200">Key ini tidak bisa dipakai</p>
              <p className="mt-0.5 text-xs text-amber-700 dark:text-amber-200/80">
                Batas akses menyala, tapi daftar izinnya kosong — semua permintaan dengan key ini akan ditolak.
              </p>
            </div>
          </div>
          {!fix && (
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={openFix}
                className="rounded-xl bg-amber-500 px-3 py-1.5 text-xs font-semibold text-white motion-safe:transition hover:bg-amber-600"
              >
                Perbaiki sekarang
              </button>
              <button
                type="button"
                onClick={openPicker}
                className="rounded-xl border border-amber-300 bg-white/60 px-3 py-1.5 text-xs font-medium text-amber-800 motion-safe:transition hover:border-amber-400 dark:border-amber-500/40 dark:bg-transparent dark:text-amber-200"
              >
                Pilih combo/model sendiri
              </button>
            </div>
          )}

          {fix && (
            <div className="mt-3 rounded-xl border border-amber-200 bg-white/70 p-3 dark:border-amber-500/30 dark:bg-black/20">
              {fix.status === "loading" && (
                <p className="flex items-center gap-2 text-xs text-text-muted">
                  <span className="material-symbols-outlined animate-spin text-[14px]">progress_activity</span>
                  Menyusun usulan perbaikan…
                </p>
              )}
              {fix.status === "error" && (
                <>
                  <p className="text-xs font-medium text-red-600 dark:text-red-300">
                    Gagal menyusun usulan perbaikan{fix.error ? `: ${fix.error}` : ""}. Belum ada yang berubah.
                  </p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={openFix}
                      className="rounded-xl bg-amber-500 px-3 py-1.5 text-xs font-semibold text-white motion-safe:transition hover:bg-amber-600"
                    >
                      Coba lagi
                    </button>
                    <button
                      type="button"
                      onClick={() => setFix(null)}
                      className="rounded-xl border border-black/10 px-3 py-1.5 text-xs font-medium text-text-muted motion-safe:transition hover:border-black/20 dark:border-white/10 dark:hover:border-white/20"
                    >
                      Batal
                    </button>
                  </div>
                </>
              )}
              {fix.status === "ready" && (
                <>
                  <p className="text-xs font-semibold text-text-main">
                    {fix.mode === "allow-combos"
                      ? "Usulan: izinkan semua combo yang ada sekarang"
                      : "Usulan: matikan batas akses (belum ada combo)"}
                  </p>
                  <dl className="mt-2 flex flex-col gap-1.5 text-xs">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <dt className="w-28 shrink-0 text-text-muted">Batas akses</dt>
                      <dd className="flex items-center gap-1.5 text-text-main">
                        <span className="rounded-md bg-black/[0.04] px-1.5 py-0.5 font-medium dark:bg-white/[0.06]">Nyala</span>
                        <span className="material-symbols-outlined text-[14px] text-text-muted">arrow_forward</span>
                        <span className="rounded-md bg-black/[0.04] px-1.5 py-0.5 font-medium dark:bg-white/[0.06]">
                          {fix.mode === "allow-combos" ? "Nyala (tetap)" : "Mati"}
                        </span>
                      </dd>
                    </div>
                    <div className="flex flex-wrap items-start gap-1.5">
                      <dt className="w-28 shrink-0 pt-0.5 text-text-muted">Daftar izin sebelum</dt>
                      <dd className="text-text-muted italic">(kosong — tidak ada yang diizinkan)</dd>
                    </div>
                    <div className="flex flex-wrap items-start gap-1.5">
                      <dt className="w-28 shrink-0 pt-0.5 text-text-muted">Daftar izin sesudah</dt>
                      <dd className="flex min-w-0 flex-1 flex-wrap gap-1">
                        {fix.mode === "allow-combos" ? (
                          fix.after.map((entry) => (
                            <span
                              key={entry}
                              className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[11px] text-emerald-700 dark:text-emerald-300"
                            >
                              + {entry}
                            </span>
                          ))
                        ) : (
                          <span className="text-text-muted italic">(tetap kosong, tapi batas akses dimatikan)</span>
                        )}
                      </dd>
                    </div>
                  </dl>
                  <p className="mt-2 text-[11px] text-text-muted">
                    Belum ada yang berubah. Perubahan baru disimpan setelah kamu menekan tombol konfirmasi di bawah.
                  </p>
                  {fix.error && <p className="mt-1 text-xs font-medium text-red-600 dark:text-red-300">{fix.error}</p>}
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={applyFix}
                      disabled={fix.applying}
                      className="rounded-xl bg-amber-500 px-3 py-1.5 text-xs font-semibold text-white motion-safe:transition hover:bg-amber-600 disabled:opacity-60"
                    >
                      {fix.applying ? "Menyimpan…" : "Ya, terapkan perubahan ini"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setFix(null)}
                      disabled={fix.applying}
                      className="rounded-xl border border-black/10 px-3 py-1.5 text-xs font-medium text-text-muted motion-safe:transition hover:border-black/20 disabled:opacity-60 dark:border-white/10 dark:hover:border-white/20"
                    >
                      Batal
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      )}

      {access.restricted && !isBlocked && (
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          {allow.map((entry) => (
            <span
              key={entry}
              className="flex items-center gap-1 rounded-xl border border-primary/30 bg-primary/10 px-2 py-0.5 font-mono text-xs text-text-main"
            >
              {entry}
              <button
                type="button"
                onClick={() => remove(entry)}
                className="rounded text-text-muted motion-safe:transition hover:text-red-500"
                title={`Hapus ${entry} dari daftar izin`}
                aria-label={`Hapus ${entry} dari daftar izin`}
              >
                <span className="material-symbols-outlined leading-none" style={{ fontSize: "12px" }}>close</span>
              </button>
            </span>
          ))}
          <button
            type="button"
            onClick={openPicker}
            className="flex items-center gap-0.5 rounded-xl border border-dashed border-black/10 px-2 py-0.5 text-xs font-medium text-primary motion-safe:transition hover:border-primary/50 dark:border-white/10"
          >
            <span className="material-symbols-outlined leading-none" style={{ fontSize: "14px" }}>add</span>
            Tambah combo atau model
          </button>
        </div>
      )}

      {pickerOpen && (
        <ModelSelectModal
          isOpen={pickerOpen}
          onClose={() => setPickerOpen(false)}
          onSelect={add}
          onDeselect={(model) => remove(allow.find((e) => e.toLowerCase() === String(model?.value).toLowerCase()))}
          activeProviders={activeProviders}
          modelAliases={modelAliases}
          title={`Diizinkan untuk "${apiKey.name}"`}
          addedModelValues={allow}
          closeOnSelect={false}
        />
      )}
    </section>
  );
}

KeyAccessControls.propTypes = {
  apiKey: PropTypes.shape({
    id: PropTypes.string.isRequired,
    name: PropTypes.string,
    access: PropTypes.shape({ restricted: PropTypes.bool, allow: PropTypes.arrayOf(PropTypes.string) }),
  }).isRequired,
  onChange: PropTypes.func.isRequired,
  onRequestRestrict: PropTypes.func.isRequired,
};
