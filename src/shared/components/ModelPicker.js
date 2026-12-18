// YurRouter Fase A (item 4) — komponen pemilih model bersama.
//
// SATU komponen untuk semua halaman yang butuh pilih model (Scan, Chat,
// combo, kartu CLI, dsb.). BUKAN daftar radio se-layar: satu tombol
// pemicu yang menampilkan pilihan saat ini, lalu ModelSelectModal yang
// sudah ada (pencarian + kelompok per provider + Combos dulu).
//
// Nilai = string yang sama dipakai ModelSelectModal + combo:
// "alias/model-id" (atau nama combo tanpa "/"). Alias ≠ id provider
// (83 entri registry punya uiAlias) — jangan samakan keduanya.
// onChange(value, model) menerima nilai + objek model modal
// {id, name, value}.
//
// Modal di-load malas (next/dynamic) + baru di-render saat dibuka,
// supaya katalog 1.808 model + capabilities open-sse (~380KB JS)
// TIDAK ikut ke bundle awal halaman — pola yang sama seperti barrel
// src/shared/components/index.js.
//
// activeProviders (opsional): koneksi yang diteruskan ke modal. Catatan:
// modal mengambil /api/providers sendiri saat dibuka dan memakai hasil
// itu bila berhasil, jadi prop ini hanya fallback/pembatas awal —
// penyempitan ke satu provider (item 3) dilakukan lewat providerFilter
// di Fase A berikutnya bila diperlukan, bukan di sini.

"use client";

import dynamic from "next/dynamic";
import { useEffect, useMemo, useState } from "react";
import PropTypes from "prop-types";
import ProviderIcon from "./ProviderIcon";
import useProviderStore from "@/store/providerStore";
import { cn } from "@/shared/utils/cn";
import { humanize, parseModelValue, resolveProviderFromCatalog } from "@/shared/utils/modelValue";

const ModelSelectModal = dynamic(() => import("./ModelSelectModal"));

export default function ModelPicker({
  value = "",
  onChange,
  label = "Model",
  placeholder = "Pilih model…",
  title = "Pilih Model",
  kindFilter = null,
  activeProviders,
  providerFilter = null,
  disabled = false,
  size = "md",
  className = "",
}) {
  const [isOpen, setIsOpen] = useState(false);
  const catalog = useProviderStore((s) => s.catalog);
  const fetchCatalog = useProviderStore((s) => s.fetchCatalog);

  // Katalog dipakai HANYA untuk nama/ikon provider di pemicu (data sudah
  // di-cache + dipakai bersama halaman Providers/Header — tanpa ini
  // pemicu jatuh ke teks humanize, tetap benar).
  useEffect(() => { fetchCatalog(); }, [fetchCatalog]);

  const parsed = useMemo(() => parseModelValue(value), [value]);
  const providerEntry = useMemo(
    () => (parsed.provider ? resolveProviderFromCatalog(catalog, parsed.provider) : null),
    [catalog, parsed.provider]
  );
  const providerName = providerEntry?.name || (parsed.provider ? humanize(parsed.provider) : null);

  const handleSelect = (model) => {
    const next = model?.value || model?.name || model || "";
    onChange?.(next, model);
  };

  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", className)}>
      {label && (
        <span className="text-sm font-medium text-text-main">{label}</span>
      )}
      <button
        type="button"
        disabled={disabled}
        onClick={() => setIsOpen(true)}
        title={value ? `Model: ${value}` : placeholder}
        className={cn(
          "w-full max-w-full min-w-0 flex items-center gap-2 text-left",
          "bg-surface-2 border border-transparent rounded-[10px]",
          "focus:outline-none focus:ring-2 focus:ring-brand-500/30 focus:border-brand-500/40",
          "transition-all duration-150 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer",
          size === "sm" ? "py-1.5 px-2.5 text-xs" : "py-2.5 px-3 text-sm",
          "text-[16px] sm:text-sm"
        )}
      >
        {value ? (
          <>
            <ProviderIcon
              providerId={providerEntry?.id || parsed.provider}
              size={size === "sm" ? 16 : 20}
              fallbackText={(providerName || "?").slice(0, 1).toUpperCase()}
              fallbackColor={providerEntry?.color || undefined}
              className="shrink-0 rounded-md"
            />
            <span className="min-w-0 flex-1 truncate text-text-main">{parsed.label}</span>
            {providerName && (
              <span className="shrink-0 max-w-[40%] truncate text-xs text-text-muted">{providerName}</span>
            )}
          </>
        ) : (
          <span className="min-w-0 flex-1 truncate text-text-muted">{placeholder}</span>
        )}
        <span className="material-symbols-outlined text-[20px] text-text-muted shrink-0">expand_more</span>
      </button>
      {/* Modal baru di-render saat dibuka — chunk-nya tidak ikut bundle awal. */}
      {isOpen && (
        <ModelSelectModal
          isOpen={isOpen}
          onClose={() => setIsOpen(false)}
          onSelect={handleSelect}
          selectedModel={value || undefined}
          title={title}
          kindFilter={kindFilter}
          activeProviders={activeProviders}
          providerFilter={providerFilter}
          closeOnSelect
        />
      )}
    </div>
  );
}

ModelPicker.propTypes = {
  value: PropTypes.string,
  onChange: PropTypes.func,
  label: PropTypes.string,
  placeholder: PropTypes.string,
  title: PropTypes.string,
  kindFilter: PropTypes.string,
  activeProviders: PropTypes.array,
  providerFilter: PropTypes.string,
  disabled: PropTypes.bool,
  size: PropTypes.oneOf(["sm", "md"]),
  className: PropTypes.string,
};
