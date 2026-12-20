"use client";

import { translate } from "@/i18n/runtime";
import { useEffect, useRef, useState } from "react";
import PropTypes from "prop-types";
import { Button } from "@/shared/components";
import { getProviderCustomModelRows } from "@/shared/utils/providerCustomModels";
import { MODEL_TEST_RESULT_TTL_MS, expireModelTestResults } from "./modelTestResults";
function CompatibleModelRow({ modelId, fullModel, copied, onCopy, onDeleteAlias, onTest, testStatus, isTesting, isDisabled = false, onToggleDisabled = null }) {
  const borderColor = testStatus === "ok"
    ? "border-green-500/40"
    : testStatus === "error"
    ? "border-red-500/40"
    : testStatus === "busy"
    ? "border-amber-500/40"
    : "border-border";

  const iconColor = testStatus === "ok"
    ? "#22c55e"
    : testStatus === "error"
    ? "#ef4444"
    : testStatus === "busy"
    ? "#f59e0b"
    : undefined;

  return (
    <div className={`flex items-center gap-3 p-3 rounded-lg border ${borderColor} hover:bg-sidebar/50 ${isDisabled ? "opacity-50" : ""}`}>
      <span
        className="material-symbols-outlined text-base text-text-muted"
        style={iconColor ? { color: iconColor } : undefined}
      >
        {testStatus === "ok" ? "check_circle" : testStatus === "error" ? "cancel" : testStatus === "busy" ? "hourglass_top" : "smart_toy"}
      </span>
      <div className="flex-1 min-w-0">
        <p className="text-sm font-medium truncate">{modelId}</p>
        <div className="flex items-center gap-1 mt-1">
          <code className="text-xs text-text-muted font-mono bg-sidebar px-1.5 py-0.5 rounded">{fullModel}</code>
          <div className="relative group/btn">
            <button
              onClick={() => onCopy(fullModel, `model-${modelId}`)}
              className="p-0.5 hover:bg-sidebar rounded text-text-muted hover:text-primary"
            >
              <span className="material-symbols-outlined text-sm">
                {copied === `model-${modelId}` ? "check" : "content_copy"}
              </span>
            </button>
            <span className="pointer-events-none absolute top-5 left-1/2 -translate-x-1/2 text-[10px] text-text-muted whitespace-nowrap opacity-0 group-hover/btn:opacity-100 transition-opacity">
              {copied === `model-${modelId}` ? "Copied!" : "Copy"}
            </span>
          </div>
          {onTest && (
            <div className="relative group/btn">
              <button
                onClick={onTest}
                disabled={isTesting}
                className="p-0.5 hover:bg-sidebar rounded text-text-muted hover:text-primary transition-colors"
              >
                <span className="material-symbols-outlined text-sm" style={isTesting ? { animation: "spin 1s linear infinite" } : undefined}>
                  {isTesting ? "progress_activity" : "science"}
                </span>
              </button>
              <span className="pointer-events-none absolute top-5 left-1/2 -translate-x-1/2 text-[10px] text-text-muted whitespace-nowrap opacity-0 group-hover/btn:opacity-100 transition-opacity">
                {isTesting ? "Testing..." : "Test"}
              </span>
            </div>
          )}
        </div>
      </div>
      {onToggleDisabled && (
        <button
          type="button"
          onClick={() => onToggleDisabled(!isDisabled)}
          className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-full text-text-muted hover:text-primary"
          title={isDisabled ? "Aktifkan model" : "Nonaktifkan model (blokir routing + listing)"}
          aria-label={isDisabled ? `Aktifkan ${modelId}` : `Nonaktifkan ${modelId} (blokir routing + listing)`}
        >
          <span className="material-symbols-outlined text-sm">{isDisabled ? "visibility_off" : "visibility"}</span>
        </button>
      )}
      <button
        onClick={onDeleteAlias}
        className="p-1 hover:bg-red-50 rounded text-red-500"
        title="Remove model"
      >
        <span className="material-symbols-outlined text-sm">delete</span>
      </button>
    </div>
  );
}

export default function CompatibleModelsSection({ providerStorageAlias, providerDisplayAlias, modelAliases, customModels, copied, onCopy, onDeleteAlias, onAddCustomModel, onDeleteCustomModel, connections, isAnthropic, onDeleteAllModels = null, isModelDisabled = null, onToggleDisabled = null, orphanDisabled = [], onEnableModel = null, onEnableAll = null, canEnableAll = false, disabledError = "", disabledNotice = "" }) {
  const [newModel, setNewModel] = useState("");
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const [testingModelId, setTestingModelId] = useState(null);
  const [modelTestResults, setModelTestResults] = useState({});
  // Tanda hasil tes ber-TTL sama seperti kartu model utama.
  const modelTestTimersRef = useRef(new Map());
  useEffect(() => {
    const timers = modelTestTimersRef.current;
    return () => {
      timers.forEach((timer) => clearTimeout(timer));
      timers.clear();
    };
  }, []);
  const recordModelTestResult = (modelId, status) => {
    setModelTestResults((prev) => ({ ...prev, [modelId]: status }));
    const timers = modelTestTimersRef.current;
    if (timers.has(modelId)) clearTimeout(timers.get(modelId));
    timers.set(modelId, setTimeout(() => {
      timers.delete(modelId);
      setModelTestResults((prev) => expireModelTestResults(prev, modelId));
    }, MODEL_TEST_RESULT_TTL_MS));
  };

  const handleTestModel = async (modelId) => {
    if (testingModelId) return;
    setTestingModelId(modelId);
    try {
      const res = await fetch("/api/models/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: `${providerStorageAlias}/${modelId}` }),
      });
      const data = await res.json();
      recordModelTestResult(modelId, data.inconclusive ? "busy" : data.ok ? "ok" : "error");
    } catch {
      recordModelTestResult(modelId, "error");
    } finally {
      setTestingModelId(null);
    }
  };

  const allModels = getProviderCustomModelRows({
    customModels,
    modelAliases,
    providerAlias: providerStorageAlias,
    type: "llm",
  });

  const handleAdd = async () => {
    if (!newModel.trim() || adding) return;
    const modelId = newModel.trim();
    if (allModels.some((model) => model.id === modelId)) {
      alert(translate("Model already exists for this provider."));
      return;
    }

    setAdding(true);
    try {
      await onAddCustomModel(modelId);
      setNewModel("");
    } catch (error) {
      console.log("Error adding model:", error);
    } finally {
      setAdding(false);
    }
  };

  const handleImport = async () => {
    if (importing) return;
    const activeConnection = connections.find((conn) => conn.isActive !== false);
    if (!activeConnection) return;

    setImporting(true);
    try {
      const res = await fetch(`/api/providers/${activeConnection.id}/models`);
      const data = await res.json();
      if (!res.ok) {
        alert(data.error || translate("Failed to import models"));
        return;
      }
      const models = data.models || [];
      if (models.length === 0) {
        alert(translate("No models returned from /models."));
        return;
      }
      let importedCount = 0;
      for (const model of models) {
        const modelId = model.id || model.name || model.model;
        if (!modelId) continue;
        if (allModels.some((entry) => entry.id === modelId)) continue;
        await onAddCustomModel(modelId);
        importedCount += 1;
      }
      if (importedCount === 0) {
        alert(translate("No new models were added."));
      }
    } catch (error) {
      console.log("Error importing models:", error);
    } finally {
      setImporting(false);
    }
  };

  const canImport = connections.some((conn) => conn.isActive !== false);

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-text-muted">
        Add {isAnthropic ? "Anthropic" : "OpenAI"}-compatible models manually or import them from the /models endpoint.
      </p>

      <div className="flex items-end gap-2 flex-wrap">
        <div className="flex-1 min-w-[240px]">
          <label htmlFor="new-compatible-model-input" className="text-xs text-text-muted mb-1 block">Model ID</label>
          <input
            id="new-compatible-model-input"
            type="text"
            value={newModel}
            onChange={(e) => setNewModel(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && handleAdd()}
            placeholder={isAnthropic ? "claude-3-opus-20240229" : "gpt-4o"}
            className="w-full px-3 py-2 text-sm border border-border rounded-lg bg-background focus:outline-none focus:border-primary"
          />
        </div>
        <Button size="sm" icon="add" onClick={handleAdd} disabled={!newModel.trim() || adding}>
          {adding ? "Adding..." : "Add"}
        </Button>
        <Button size="sm" variant="secondary" icon="download" onClick={handleImport} disabled={!canImport || importing}>
          {importing ? "Importing..." : "Import from /models"}
        </Button>
        {onDeleteAllModels && (
          <button
            type="button"
            onClick={onDeleteAllModels}
            disabled={allModels.length === 0}
            className="inline-flex h-9 items-center gap-1.5 rounded-full bg-[#F49AC1] px-3 text-xs font-medium text-black transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <span className="material-symbols-outlined text-[16px]">delete_sweep</span>
            Delete All Models
          </button>
        )}
      </div>

      {!canImport && (
        <p className="text-xs text-text-muted">
          Add a connection to enable importing models.
        </p>
      )}
      <p className="text-xs text-text-muted">
        Nonaktifkan model memblokir routing + listing untuk semua koneksi provider ini.
        Entri kanonik <code>search</code>/<code>fetch</code> memblokir web search/fetch.
      </p>
      {disabledError && <p role="alert" className="text-xs text-red-500">{disabledError}</p>}
      {disabledNotice && <p role="status" className="text-xs text-emerald-600 dark:text-emerald-400">{disabledNotice}</p>}
      {onEnableAll && (
        <div>
          <button
            type="button"
            onClick={onEnableAll}
            disabled={!canEnableAll}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-border px-3 text-xs font-medium text-text-main transition-colors hover:bg-black/[0.04] disabled:cursor-not-allowed disabled:opacity-50 dark:hover:bg-white/[0.05]"
          >
            <span className="material-symbols-outlined text-[16px]">visibility</span>
            Aktifkan semua
          </button>
        </div>
      )}
      {orphanDisabled.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-text-muted">Nonaktif di luar katalog:</span>
          {orphanDisabled.map(({ id, searchFetch }) => (
            <span key={id} className="inline-flex items-center gap-1 rounded-full bg-red-500/10 pl-3 text-xs text-red-600 dark:text-red-400">
              <code>{id}</code>
              {searchFetch && <span>search/fetch</span>}
              {onEnableModel && (
                <button type="button" aria-label={`Aktifkan ${id}`}
                  onClick={() => onEnableModel(id)}
                  className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-full">
                  <span className="material-symbols-outlined text-[16px]">visibility</span>
                </button>
              )}
            </span>
          ))}
        </div>
      )}

      {allModels.length > 0 && (
        <div className="flex flex-col gap-3">
          {allModels.map(({ id, alias, source }) => (
            <CompatibleModelRow
              key={`${source}-${providerStorageAlias}/${id}`}
              modelId={id}
              fullModel={`${providerDisplayAlias}/${id}`}
              copied={copied}
              onCopy={onCopy}
              onDeleteAlias={() => source === "custom" ? onDeleteCustomModel(id) : onDeleteAlias(alias)}
              onTest={connections.length > 0 ? () => handleTestModel(id) : undefined}
              testStatus={modelTestResults[id]}
              isTesting={testingModelId === id}
              isDisabled={isModelDisabled ? isModelDisabled(id) : false}
              onToggleDisabled={onToggleDisabled ? (disabled) => onToggleDisabled(id, disabled) : null}
            />
          ))}
        </div>
      )}
    </div>
  );
}

CompatibleModelsSection.propTypes = {
  providerStorageAlias: PropTypes.string.isRequired,
  providerDisplayAlias: PropTypes.string.isRequired,
  modelAliases: PropTypes.object.isRequired,
  customModels: PropTypes.arrayOf(PropTypes.object),
  copied: PropTypes.string,
  onCopy: PropTypes.func.isRequired,
  onDeleteAlias: PropTypes.func.isRequired,
  onAddCustomModel: PropTypes.func.isRequired,
  onDeleteCustomModel: PropTypes.func.isRequired,
  connections: PropTypes.arrayOf(PropTypes.shape({
    id: PropTypes.string,
    isActive: PropTypes.bool,
  })).isRequired,
  isAnthropic: PropTypes.bool,
  onDeleteAllModels: PropTypes.func,
  isModelDisabled: PropTypes.func,
  onToggleDisabled: PropTypes.func,
  orphanDisabled: PropTypes.arrayOf(PropTypes.shape({
    id: PropTypes.string,
    searchFetch: PropTypes.bool,
  })),
  onEnableModel: PropTypes.func,
  onEnableAll: PropTypes.func,
  canEnableAll: PropTypes.bool,
  disabledError: PropTypes.string,
  disabledNotice: PropTypes.string,
};
