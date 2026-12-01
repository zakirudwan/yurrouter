// Fase B item 17 — kartu model bentuk kotak (grid) ala OmniRoute.
//
// Menggantikan chip flex-wrap ModelRow: tiap model jadi kotak berisi nama
// model, nama tampilan, label IMPORTED (model impor/kustom), tag Chat,
// status Diasumsikan (daftar statis registry — belum terverifikasi live)
// atau Live (katalog live dari koneksi), ikon edit alias / uji /
// sembunyikan / salin, dan status hasil uji Lolos / Blokir.

"use client";

import { useState } from "react";
import PropTypes from "prop-types";
import { CapacityBadges } from "@/shared/components";

export default function ModelGridCard({
  model,
  fullModel,
  alias,
  copied,
  onCopy,
  testStatus,
  isCustom,
  isFree,
  isLive,
  onDeleteAlias,
  onSetAlias,
  onTest,
  isTesting,
  onDisable,
  onRestore,
  caps,
  thinkingSuffix,
}) {
  const [editingAlias, setEditingAlias] = useState(false);
  const [aliasInput, setAliasInput] = useState(alias || "");
  const displayModel = thinkingSuffix ? `${fullModel}(${thinkingSuffix})` : fullModel;
  const borderColor =
    testStatus === "ok"
      ? "border-green-500/40"
      : testStatus === "error"
        ? "border-red-500/40"
        : "border-border";
  const iconColor =
    testStatus === "ok" ? "#22c55e" : testStatus === "error" ? "#ef4444" : undefined;

  const saveAlias = () => {
    const value = aliasInput.trim();
    if (value && value !== alias && onSetAlias) onSetAlias(value);
    setEditingAlias(false);
  };

  return (
    <div className={`group min-w-0 rounded-lg border px-3 py-2.5 ${borderColor} hover:bg-sidebar/50 flex flex-col gap-1.5`}>
      <div className="flex min-w-0 items-start gap-2">
        <span
          className="material-symbols-outlined shrink-0 text-base mt-0.5"
          style={iconColor ? { color: iconColor } : undefined}
        >
          {testStatus === "ok" ? "check_circle" : testStatus === "error" ? "cancel" : "smart_toy"}
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <code className="w-fit max-w-full break-all rounded bg-sidebar px-1.5 py-0.5 font-mono text-xs text-text-muted">{displayModel}</code>
          {model.name && model.name !== model.id && (
            <span className="break-all text-[11px] italic text-text-muted/70">{model.name}</span>
          )}
          {alias && (
            <span className="break-all text-[11px] text-primary/80">alias: {alias}</span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {onTest && (
            <button
              onClick={onTest}
              disabled={isTesting}
              className="rounded p-0.5 text-text-muted transition-colors hover:bg-sidebar hover:text-primary disabled:opacity-50"
              title={isTesting ? "Testing..." : "Uji model"}
            >
              <span className="material-symbols-outlined text-sm" style={isTesting ? { animation: "spin 1s linear infinite" } : undefined}>
                {isTesting ? "progress_activity" : "science"}
              </span>
            </button>
          )}
          {onSetAlias && (
            <button
              onClick={() => {
                setAliasInput(alias || "");
                setEditingAlias((v) => !v);
              }}
              className="rounded p-0.5 text-text-muted transition-colors hover:bg-sidebar hover:text-primary"
              title="Edit alias / pengaturan model"
            >
              <span className="material-symbols-outlined text-sm">edit</span>
            </button>
          )}
          {isCustom ? (
            <button
              onClick={onDeleteAlias}
              className="rounded p-0.5 text-text-muted transition-colors hover:bg-red-500/10 hover:text-red-500"
              title="Hapus model impor ini"
            >
              <span className="material-symbols-outlined text-sm">close</span>
            </button>
          ) : onRestore ? (
            <button
              onClick={onRestore}
              className="rounded p-0.5 text-text-muted transition-colors hover:bg-sidebar hover:text-primary"
              title="Tampilkan lagi model ini"
            >
              <span className="material-symbols-outlined text-sm">visibility</span>
            </button>
          ) : onDisable ? (
            <button
              onClick={onDisable}
              className="rounded p-0.5 text-text-muted transition-colors hover:bg-red-500/10 hover:text-red-500"
              title="Sembunyikan model ini"
            >
              <span className="material-symbols-outlined text-sm">visibility_off</span>
            </button>
          ) : null}
          <button
            onClick={() => onCopy(displayModel, `model-${model.id}`)}
            className="rounded p-0.5 text-text-muted hover:bg-sidebar hover:text-primary"
            title={copied === `model-${model.id}` ? "Copied!" : "Salin nama model"}
          >
            <span className="material-symbols-outlined text-sm">
              {copied === `model-${model.id}` ? "check" : "content_copy"}
            </span>
          </button>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1 pl-1">
        {isCustom && (
          <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-bold uppercase text-amber-600 dark:text-amber-400">
            Imported
          </span>
        )}
        <span className="rounded bg-black/[0.04] px-1.5 py-0.5 text-[10px] font-medium text-text-muted dark:bg-white/[0.06]">
          Chat
        </span>
        {isLive ? (
          <span className="rounded bg-blue-500/15 px-1.5 py-0.5 text-[10px] font-medium text-blue-600 dark:text-blue-400">
            Live
          </span>
        ) : !isCustom ? (
          <span className="rounded bg-black/[0.04] px-1.5 py-0.5 text-[10px] font-medium text-text-muted dark:bg-white/[0.06]" title="Dari daftar statis registry — belum terverifikasi terhadap upstream.">
            Diasumsikan
          </span>
        ) : null}
        {isFree && (
          <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
            Gratis
          </span>
        )}
        {testStatus === "ok" && (
          <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-bold text-emerald-600 dark:text-emerald-400">
            Lolos
          </span>
        )}
        {testStatus === "error" && (
          <span className="rounded bg-red-500/15 px-1.5 py-0.5 text-[10px] font-bold text-red-600 dark:text-red-400">
            Blokir
          </span>
        )}
        <CapacityBadges caps={caps} colorOverride="text-text-muted/70" size={12} />
      </div>
      {editingAlias && (
        <div className="flex items-center gap-1.5 pl-1 pt-0.5">
          <input
            value={aliasInput}
            onChange={(e) => setAliasInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") saveAlias();
              if (e.key === "Escape") setEditingAlias(false);
            }}
            placeholder="alias model (mis. sonnet)"
            className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1 text-xs focus:border-primary focus:outline-none"
            autoFocus
          />
          <button
            onClick={saveAlias}
            className="shrink-0 rounded-md bg-primary px-2 py-1 text-xs font-medium text-white"
          >
            Simpan
          </button>
          {alias && (
            <button
              onClick={() => {
                onDeleteAlias?.();
                setEditingAlias(false);
              }}
              className="shrink-0 rounded-md border border-border px-2 py-1 text-xs text-red-500"
              title="Hapus alias"
            >
              Hapus alias
            </button>
          )}
        </div>
      )}
    </div>
  );
}

ModelGridCard.propTypes = {
  model: PropTypes.shape({
    id: PropTypes.string.isRequired,
    name: PropTypes.string,
  }).isRequired,
  fullModel: PropTypes.string.isRequired,
  alias: PropTypes.string,
  copied: PropTypes.string,
  onCopy: PropTypes.func.isRequired,
  testStatus: PropTypes.oneOf(["ok", "error"]),
  isCustom: PropTypes.bool,
  isFree: PropTypes.bool,
  isLive: PropTypes.bool,
  onDeleteAlias: PropTypes.func,
  onSetAlias: PropTypes.func,
  onTest: PropTypes.func,
  isTesting: PropTypes.bool,
  onDisable: PropTypes.func,
  onRestore: PropTypes.func,
  caps: PropTypes.object,
  thinkingSuffix: PropTypes.string,
};
