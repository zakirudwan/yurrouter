// Provider import modals adapted from OmniRoute cc595e50
// (ImportProvidersFromFileModal.tsx and OAuthExportImportModal.tsx).
// Copyright (c) 2026 Cheaper Inference - Created by Diego Souza.
// Licensed under the MIT License; see LICENSE-OMNIROUTE.
//
// YurRouter mapping: file import creates API-key/cookie connections through
// POST /api/providers/import. OAuth export import uses YurRouter's existing
// encrypted OAuth-scope backup format and refuses full-scope backups here,
// so this button can never trigger a destructive full restore.

"use client";

import { useMemo, useRef, useState } from "react";
import PropTypes from "prop-types";
import Button from "@/shared/components/Button";
import Input from "@/shared/components/Input";
import Modal from "@/shared/components/Modal";
import { translate } from "@/i18n/runtime";
import {
  MAX_PROVIDER_IMPORT_ENTRIES,
  parseProviderImportFile,
} from "@/lib/yur/providerImport.js";

const PARSE_ERROR_LABELS = {
  missingProvider: "Missing provider",
  missingName: "Missing name",
  missingApiKey: "Missing API key",
  invalidPriority: "Invalid priority",
  invalidBaseUrl: "Invalid base URL",
  tooLong: "Value is too long",
  malformedRow: "Malformed row",
  notArray: "JSON must be an array",
};

function downloadCsvTemplate() {
  const template =
    "provider,name,apiKey,baseUrl,priority\n" +
    "openai,OpenAI main,sk-...,,\n";
  const url = URL.createObjectURL(new Blob([template], { type: "text/csv" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "yurrouter-provider-import-template.csv";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export function ImportProvidersFromFileModal({
  isOpen,
  onClose,
  onImported,
  catalog,
  providerNodes,
}) {
  const fileInputRef = useRef(null);
  const [fileName, setFileName] = useState("");
  const [entries, setEntries] = useState([]);
  const [errors, setErrors] = useState([]);
  const [selected, setSelected] = useState(new Set());
  const [importing, setImporting] = useState(false);
  const [result, setResult] = useState(null);

  const knownProviders = useMemo(() => {
    const known = new Set();
    for (const provider of catalog || []) {
      known.add(provider.id);
      if (provider.alias) known.add(provider.alias);
      if (provider.name) known.add(provider.name.toLowerCase());
    }
    for (const node of providerNodes || []) known.add(node.id);
    return known;
  }, [catalog, providerNodes]);

  const reset = () => {
    setFileName("");
    setEntries([]);
    setErrors([]);
    setSelected(new Set());
    setResult(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const handleClose = () => {
    if (importing) return;
    reset();
    onClose();
  };

  const handleFile = async (file) => {
    if (!file) return;
    setFileName(file.name);
    setEntries([]);
    setErrors([]);
    setSelected(new Set());
    setResult(null);

    if (file.size > 5 * 1024 * 1024) {
      setErrors([{ line: 1, reason: "tooLong" }]);
      return;
    }

    const format = file.name.toLowerCase().endsWith(".json") ? "json" : "csv";
    const parsed = parseProviderImportFile(await file.text(), format);
    const nextErrors = [...parsed.errors];
    if (parsed.entries.length > MAX_PROVIDER_IMPORT_ENTRIES) {
      nextErrors.push({ line: MAX_PROVIDER_IMPORT_ENTRIES + 1, reason: "tooLong" });
    }
    const nextEntries = parsed.entries.slice(0, MAX_PROVIDER_IMPORT_ENTRIES);
    setEntries(nextEntries);
    setErrors(nextErrors);
    setSelected(new Set(nextEntries.map((_, index) => index)));
  };

  const toggleRow = (index) => {
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };

  const handleImport = async () => {
    const toImport = entries.filter((_, index) => selected.has(index));
    if (toImport.length === 0 || importing) return;
    setImporting(true);
    setResult(null);
    try {
      const response = await fetch("/api/providers/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entries: toImport }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data) {
        setResult({
          success: 0,
          failed: toImport.length,
          errors: [{ message: data?.error || `HTTP ${response.status}` }],
        });
        return;
      }
      setResult(data);
      if (data.success > 0) await onImported();
    } catch (error) {
      setResult({
        success: 0,
        failed: toImport.length,
        errors: [{ message: error?.message || "Provider import failed" }],
      });
    } finally {
      setImporting(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title="Import providers from file"
      size="xl"
    >
      <div className="flex flex-col gap-4">
        <p className="text-sm text-text-muted">
          Upload a CSV or JSON file listing multiple providers. Review the parsed rows and choose which ones to import.
        </p>
        <p className="text-xs text-text-muted">
          CSV columns are provider, name, apiKey, baseUrl (optional), priority (optional). The provider must be an existing YurRouter provider id or compatible node id. OAuth-only providers use Import OAuth export.
        </p>

        <div className="flex flex-wrap items-center gap-3">
          <Button
            size="sm"
            variant="secondary"
            icon="upload_file"
            disabled={importing}
            onClick={() => fileInputRef.current?.click()}
          >
            Choose file
          </Button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,.json,text/csv,application/json"
            className="hidden"
            onChange={(event) => handleFile(event.target.files?.[0])}
          />
          {fileName && (
            <span className="min-w-0 truncate font-mono text-xs text-text-muted">
              {fileName}
            </span>
          )}
        </div>

        {errors.length > 0 && (
          <div className="max-h-28 overflow-y-auto rounded-lg border border-red-500/30 bg-red-500/10 p-2">
            {errors.map((error, index) => (
              <div key={`${error.line}-${index}`} className="text-xs text-red-500">
                <span>Row</span> {error.line}:{" "}
                <span>{PARSE_ERROR_LABELS[error.reason] || "Malformed row"}</span>
              </div>
            ))}
          </div>
        )}

        {entries.length > 0 && (
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-3 text-xs text-text-muted">
              <span>
                {selected.size} <span>of</span> {entries.length} <span>selected</span>
              </span>
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  className="size-4 accent-primary"
                  checked={selected.size === entries.length}
                  disabled={importing}
                  onChange={(event) =>
                    setSelected(
                      event.target.checked
                        ? new Set(entries.map((_, index) => index))
                        : new Set(),
                    )
                  }
                />
                <span>Select all</span>
              </label>
            </div>
            <div className="max-h-64 overflow-y-auto rounded-lg border border-border">
              {entries.map((entry, index) => {
                const known =
                  knownProviders.has(entry.provider) ||
                  knownProviders.has(entry.provider.toLowerCase());
                return (
                  <label
                    key={`${entry.provider}-${entry.name}-${index}`}
                    className="flex cursor-pointer items-start gap-3 border-b border-border px-3 py-2 last:border-b-0 hover:bg-surface-2/60"
                  >
                    <input
                      type="checkbox"
                      className="mt-0.5 size-4 shrink-0 accent-primary"
                      checked={selected.has(index)}
                      disabled={importing}
                      onChange={() => toggleRow(index)}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-text-main">
                        {entry.name}
                      </span>
                      <span className="block truncate font-mono text-xs text-text-muted">
                        {entry.provider}
                        {entry.baseUrl ? ` · ${entry.baseUrl}` : ""}
                      </span>
                      {!known && (
                        <span className="block text-xs text-amber-600 dark:text-amber-400">
                          Unknown provider
                        </span>
                      )}
                    </span>
                  </label>
                );
              })}
            </div>
          </div>
        )}

        {result && (
          <div
            className={`rounded-lg border px-3 py-2 text-sm ${
              result.failed > 0
                ? "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                : "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
            }`}
          >
            <span>Imported</span> {result.success} <span>providers</span> ({result.failed}{" "}
            <span>failed</span>)
            {result.errors?.length > 0 && (
              <ul className="mt-2 list-disc space-y-0.5 pl-5 text-xs font-normal text-text-muted">
                {result.errors.slice(0, 8).map((error, index) => (
                  <li key={index}>
                    {error.provider ? `${error.provider} · ${error.name}: ` : ""}
                    {error.message}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3">
          <Button size="sm" variant="ghost" onClick={downloadCsvTemplate}>
            Download CSV template
          </Button>
          <Button size="sm" variant="secondary" onClick={handleClose} disabled={importing}>
            Cancel
          </Button>
          <Button
            size="sm"
            icon="upload"
            loading={importing}
            disabled={selected.size === 0 || importing}
            onClick={handleImport}
          >
            {importing ? (
              "Importing..."
            ) : (
              <>
                <span>Import</span> {selected.size} <span>providers</span>
              </>
            )}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

ImportProvidersFromFileModal.propTypes = {
  isOpen: PropTypes.bool.isRequired,
  onClose: PropTypes.func.isRequired,
  onImported: PropTypes.func.isRequired,
  catalog: PropTypes.arrayOf(PropTypes.object),
  providerNodes: PropTypes.arrayOf(PropTypes.object),
};

export function OAuthExportImportModal({ isOpen, onClose, onImported }) {
  const fileInputRef = useRef(null);
  const [passphrase, setPassphrase] = useState("");
  const [fileName, setFileName] = useState("");
  const [envelope, setEnvelope] = useState(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState(null);

  const reset = () => {
    setPassphrase("");
    setFileName("");
    setEnvelope(null);
    setStatus(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const handleClose = () => {
    if (busy) return;
    reset();
    onClose();
  };

  const handleFile = async (file) => {
    if (!file) return;
    setFileName(file.name);
    setEnvelope(null);
    setStatus(null);
    try {
      if (file.size > 5 * 1024 * 1024) throw new Error("File is too large");
      const parsed = JSON.parse(await file.text());
      if (parsed?.magic !== "YURBACKUP") {
        throw new Error("This is not a YurRouter OAuth export file");
      }
      if (parsed.scope !== "oauth") {
        throw new Error("This is a full backup, not an OAuth export. Import it from Settings instead.");
      }
      setEnvelope(parsed);
    } catch (error) {
      setStatus({
        type: "error",
        message: error?.message || "This is not a YurRouter OAuth export file",
      });
    }
  };

  const handleExport = async () => {
    if (passphrase.length < 8 || busy) {
      setStatus({ type: "error", message: "Passphrase must be at least 8 characters" });
      return;
    }
    setBusy(true);
    setStatus(null);
    try {
      const response = await fetch("/api/yur/backup/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ passphrase, includeSecrets: true, scope: "oauth" }),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error || "Failed to create OAuth export");
      }
      const url = URL.createObjectURL(await response.blob());
      const anchor = document.createElement("a");
      const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
      anchor.href = url;
      anchor.download = `yurrouter-backup-oauth-${stamp}.json`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      setStatus({ type: "success", message: "Encrypted OAuth export downloaded" });
    } catch (error) {
      setStatus({ type: "error", message: error?.message || "Failed to create OAuth export" });
    } finally {
      setBusy(false);
    }
  };

  const handleImport = async () => {
    if (!envelope || busy) return;
    if (passphrase.length < 8) {
      setStatus({ type: "error", message: "Passphrase must be at least 8 characters" });
      return;
    }
    setBusy(true);
    setStatus(null);
    try {
      const response = await fetch("/api/yur/backup/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ passphrase, file: envelope }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Failed to import OAuth export");
      await onImported();
      setStatus({
        type: "success",
        message: "OAuth accounts imported",
      });
    } catch (error) {
      setStatus({ type: "error", message: error?.message || "Failed to import OAuth export" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={handleClose} title="Import OAuth export" size="lg">
      <div className="flex flex-col gap-4">
        <p className="text-sm text-text-muted">
          YurRouter OAuth exports are encrypted. Importing merges OAuth accounts only and does not change API keys, combos, or settings.
        </p>
        <Input
          label={translate("Export passphrase")}
          type="password"
          value={passphrase}
          onChange={(event) => setPassphrase(event.target.value)}
          placeholder={translate("At least 8 characters")}
          hint={translate("The passphrase is not stored on the server.")}
          disabled={busy}
        />
        <div className="flex flex-wrap items-center gap-3">
          <Button
            size="sm"
            variant="secondary"
            icon="upload_file"
            disabled={busy}
            onClick={() => fileInputRef.current?.click()}
          >
            Choose file
          </Button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            className="hidden"
            onChange={(event) => handleFile(event.target.files?.[0])}
          />
          {fileName && (
            <span className="min-w-0 truncate font-mono text-xs text-text-muted">
              {fileName}
            </span>
          )}
          {envelope && (
            <span className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
              OAuth export ready
            </span>
          )}
        </div>

        {status && (
          <p
            className={`text-sm ${
              status.type === "error"
                ? "text-red-500"
                : "text-emerald-600 dark:text-emerald-400"
            }`}
          >
            {translate(status.message)}
          </p>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3">
          <Button
            size="sm"
            variant="ghost"
            icon="download"
            disabled={busy}
            onClick={handleExport}
          >
            Download OAuth export
          </Button>
          <Button size="sm" variant="secondary" onClick={handleClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            size="sm"
            icon="upload"
            loading={busy}
            disabled={!envelope || busy}
            onClick={handleImport}
          >
            Import OAuth export
          </Button>
        </div>
      </div>
    </Modal>
  );
}

OAuthExportImportModal.propTypes = {
  isOpen: PropTypes.bool.isRequired,
  onClose: PropTypes.func.isRequired,
  onImported: PropTypes.func.isRequired,
};
