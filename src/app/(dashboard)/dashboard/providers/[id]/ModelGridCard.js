"use client";

// Model card adapted from OmniRoute's provider-detail ModelRow
// (MIT License, Copyright (c) 2026 Cheaper Inference - Diego Souza;
// see LICENSE-OMNIROUTE).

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
  testRecord = null,
  isCustom,
  isFree,
  isLive,
  isHidden = false,
  isCooldown = false,
  onDeleteAlias,
  onSetAlias,
  onTest,
  isTesting,
  onDisable,
  onRestore,
  onToggleHidden = null,
  onSettings = null,
  caps,
  thinkingSuffix,
}) {
  const [editingAlias, setEditingAlias] = useState(false);
  const [aliasInput, setAliasInput] = useState(alias || "");
  const displayModel = thinkingSuffix ? `${fullModel}(${thinkingSuffix})` : fullModel;
  const toggleHidden =
    onToggleHidden ||
    (isHidden ? (onRestore ? () => onRestore() : null) : onDisable ? () => onDisable() : null);

  const saveAlias = () => {
    const value = aliasInput.trim();
    if (value && value !== alias && onSetAlias) onSetAlias(value);
    if (!value && alias && onDeleteAlias && !isCustom) onDeleteAlias();
    setEditingAlias(false);
  };

  const iconButtonClass =
    "inline-flex size-7 items-center justify-center rounded-full text-text-muted transition-colors hover:bg-black/5 hover:text-primary dark:hover:bg-white/5 disabled:opacity-50";

  return (
    <div
      className={`relative flex h-full w-full min-w-0 flex-col gap-1.5 rounded-lg border border-border px-3 py-2 transition-opacity hover:bg-sidebar/50 ${
        isHidden ? "opacity-50" : ""
      }`}
    >
      <div className="flex min-w-0 items-start gap-2 pr-7">
        <span className="material-symbols-outlined mt-0.5 shrink-0 text-base text-text-main">
          smart_toy
        </span>
        <code className="min-w-0 break-all pt-px font-mono text-xs leading-5 text-text-main">
          {displayModel}
        </code>
      </div>
      <button
        type="button"
        onClick={() => onCopy(displayModel, `model-${model.id}`)}
        className="absolute right-2 top-2 inline-flex size-7 items-center justify-center rounded-full text-text-muted hover:bg-black/5 hover:text-primary dark:hover:bg-white/5"
        title={copied === `model-${model.id}` ? "Copied!" : "Copy model"}
        aria-label="Copy model"
      >
        <span className="material-symbols-outlined text-sm">
          {copied === `model-${model.id}` ? "check" : "content_copy"}
        </span>
      </button>

      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 pl-6">
        {isCustom && (
          <span className="shrink-0 rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-bold uppercase text-sky-600 dark:text-sky-400">
            Imported
          </span>
        )}
        <span className="min-w-0 flex-1 basis-16 truncate text-[11px] italic text-text-muted/80" title={alias ? `Alias: ${alias}` : model.name || model.id}>
          {alias || model.name || model.id}
        </span>
        <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-1">
          {testStatus === "error" && toggleHidden && !isHidden && (
            <button
              type="button"
              onClick={() => toggleHidden(true)}
              className="inline-flex min-h-11 items-center gap-1 rounded-full px-3 text-[11px] font-medium text-red-500 hover:bg-red-500/10"
              aria-label={`Nonaktifkan ${model.id} (blokir routing + listing)`}
              title={testRecord?.error || "Nonaktifkan model (blokir routing + listing)"}
            >
              <span className="material-symbols-outlined text-[13px]">block</span>
              Blocked
            </button>
          )}
          {onSetAlias && (
            <button
              type="button"
              onClick={() => {
                setAliasInput(alias || "");
                setEditingAlias((value) => !value);
              }}
              className={iconButtonClass}
              title="Edit alias"
              aria-label="Edit alias"
            >
              <span className="material-symbols-outlined text-sm">edit</span>
            </button>
          )}
          {onTest && (
            <button
              type="button"
              onClick={onTest}
              disabled={isTesting}
              className={`${iconButtonClass} ${
                testStatus === "ok"
                  ? "!text-emerald-500"
                  : testStatus === "error"
                    ? "!text-red-500"
                    : isCooldown
                      ? "!text-amber-500"
                      : ""
              }`}
              title={
                isTesting
                  ? "Testing..."
                  : testRecord?.error || (testStatus === "ok" ? "OK" : "Test model")
              }
              aria-label="Test model"
            >
              <span
                className="material-symbols-outlined text-sm"
                style={isTesting ? { animation: "spin 1s linear infinite" } : undefined}
              >
                {isTesting
                  ? "progress_activity"
                  : testStatus === "ok"
                    ? "check_circle"
                    : testStatus === "error"
                      ? "error"
                      : isCooldown
                        ? "warning"
                        : "play_circle"}
              </span>
            </button>
          )}
          {toggleHidden && (
            <button
              type="button"
              onClick={() => toggleHidden(!isHidden)}
              className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-full text-text-muted transition-colors hover:bg-black/5 hover:text-primary dark:hover:bg-white/5"
              title={isHidden ? "Aktifkan model" : "Nonaktifkan model (blokir routing + listing)"}
              aria-label={isHidden ? "Aktifkan model" : "Nonaktifkan model (blokir routing + listing)"}
            >
              <span className="material-symbols-outlined text-sm">
                {isHidden ? "visibility_off" : "visibility"}
              </span>
            </button>
          )}
          {onSettings && (
            <button
              type="button"
              onClick={onSettings}
              className={iconButtonClass}
              title="Model settings"
              aria-label="Model settings"
            >
              <span className="material-symbols-outlined text-sm">settings</span>
            </button>
          )}
          {isCustom && onDeleteAlias && (
            <button
              type="button"
              onClick={onDeleteAlias}
              className="inline-flex size-7 items-center justify-center rounded-full text-text-muted transition-colors hover:bg-red-500/10 hover:text-red-500"
              title="Delete imported model"
              aria-label="Delete imported model"
            >
              <span className="material-symbols-outlined text-sm">close</span>
            </button>
          )}
        </div>
      </div>

      <div className="flex min-w-0 flex-wrap items-center gap-1.5 pl-6">
        <span className="rounded bg-black/[0.04] px-1.5 py-0.5 text-[10px] font-medium text-text-muted dark:bg-white/[0.06]">
          chat
        </span>
        <span className="text-[11px] text-text-muted">{isLive ? "Live" : "Assumed"}</span>
        {onSettings && (
          <button
            type="button"
            onClick={onSettings}
            className="inline-flex items-center text-text-muted hover:text-primary"
            title="Edit endpoint capability"
            aria-label="Edit endpoint capability"
          >
            <span className="material-symbols-outlined text-[13px]">edit</span>
          </button>
        )}
        {isFree && (
          <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
            Free
          </span>
        )}
        {testStatus === "ok" && (
          <span className="inline-flex items-center gap-0.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
            <span className="material-symbols-outlined text-[13px]">check_circle</span>
            OK
            {typeof testRecord?.latencyMs === "number" ? ` · ${testRecord.latencyMs}ms` : ""}
          </span>
        )}
        {testStatus === "error" && isHidden && (
          <span className="inline-flex items-center gap-0.5 text-[11px] font-medium text-red-500" title={testRecord?.error || undefined}>
            <span className="material-symbols-outlined text-[13px]">block</span>
            Blocked
          </span>
        )}
        {isCooldown && testStatus !== "error" && (
          <span className="inline-flex items-center gap-0.5 text-[11px] font-medium text-amber-600 dark:text-amber-400">
            <span className="material-symbols-outlined text-[13px]">warning</span>
            Cooldown
          </span>
        )}
        <CapacityBadges caps={caps} colorOverride="text-text-muted/70" size={12} />
      </div>

      {editingAlias && (
        <div className="flex items-center gap-1.5 pl-6 pt-0.5">
          <input
            value={aliasInput}
            onChange={(event) => setAliasInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") saveAlias();
              if (event.key === "Escape") setEditingAlias(false);
            }}
            placeholder="alias name"
            aria-label="alias name"
            className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1 text-xs focus:border-primary focus:outline-none"
            autoFocus
          />
          <button
            type="button"
            onClick={saveAlias}
            className="shrink-0 rounded-md bg-primary px-2 py-1 text-xs font-medium text-white"
          >
            Save
          </button>
          {alias && !isCustom && (
            <button
              type="button"
              onClick={() => {
                onDeleteAlias?.();
                setEditingAlias(false);
              }}
              className="shrink-0 rounded-md border border-border px-2 py-1 text-xs text-red-500"
            >
              Delete alias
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
  testStatus: PropTypes.oneOf(["ok", "error", "busy"]),
  testRecord: PropTypes.object,
  isCustom: PropTypes.bool,
  isFree: PropTypes.bool,
  isLive: PropTypes.bool,
  isHidden: PropTypes.bool,
  isCooldown: PropTypes.bool,
  onDeleteAlias: PropTypes.func,
  onSetAlias: PropTypes.func,
  onTest: PropTypes.func,
  isTesting: PropTypes.bool,
  onDisable: PropTypes.func,
  onRestore: PropTypes.func,
  onToggleHidden: PropTypes.func,
  onSettings: PropTypes.func,
  caps: PropTypes.object,
  thinkingSuffix: PropTypes.string,
};
