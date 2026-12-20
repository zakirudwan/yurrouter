"use client";

import { useState, useEffect } from "react";
import PropTypes from "prop-types";
import Modal from "@/shared/components/Modal";
import Input from "@/shared/components/Input";
import Button from "@/shared/components/Button";
import Badge from "@/shared/components/Badge";
import { isOpenAICompatibleProvider, isAnthropicCompatibleProvider, AI_PROVIDERS, getProviderAlias } from "@/shared/constants/providers";
import Select from "@/shared/components/Select";
import {
  parseEnabledModelsText,
  formatEnabledModelsText,
  countInvalidEnabledEntries,
  buildEnabledModelsUpdate,
  mergeEnabledModelsIntoPsd,
  normalizedDuplicateGroups,
  defaultModelOutsideList,
  enabledWarningPrefixes,
} from "@/shared/utils/enabledModelsEditor";
import {
  isAllowlistEnforcedProvider,
  enabledModelsCurationWarning,
} from "@/shared/utils/modelAllowlist";

export default function EditConnectionModal({ isOpen, connection, proxyPools, onSave, onClose }) {
  const [formData, setFormData] = useState({
    name: "",
    priority: 1,
    apiKey: "",
  });
  const [azureData, setAzureData] = useState({
    azureEndpoint: "",
    apiVersion: "2024-10-01-preview",
    deployment: "",
    organization: "",
  });
  const [cloudflareData, setCloudflareData] = useState({ accountId: "" });
  const [awsData, setAwsData] = useState({ profile: "", region: "", accessKeyId: "", sessionToken: "" });
  const [clearAwsSessionToken, setClearAwsSessionToken] = useState(false);
  const [region, setRegion] = useState("");
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState(null);
  const [validating, setValidating] = useState(false);
  const [validationResult, setValidationResult] = useState(null);
  const [saving, setSaving] = useState(false);
  // Batch D: editor enabledModels per koneksi ini saja (anti-merge).
  const [enabledMode, setEnabledMode] = useState("all");
  const [enabledText, setEnabledText] = useState("");
  const [saveError, setSaveError] = useState("");
  const [saveWarnings, setSaveWarnings] = useState([]);
  const [savedWithWarnings, setSavedWithWarnings] = useState(false);

  useEffect(() => {
    if (connection) {
      setFormData({
        name: connection.name || "",
        priority: connection.priority || 1,
        apiKey: "",
      });
      // Load Azure-specific data if present
      if (connection.provider === "azure" && connection.providerSpecificData) {
        setAzureData({
          azureEndpoint: connection.providerSpecificData.azureEndpoint || "",
          apiVersion: connection.providerSpecificData.apiVersion || "2024-10-01-preview",
          deployment: connection.providerSpecificData.deployment || "",
          organization: connection.providerSpecificData.organization || "",
        });
      }
      if (connection.provider === "cloudflare-ai" && connection.providerSpecificData) {
        setCloudflareData({ accountId: connection.providerSpecificData.accountId || "" });
      }
      if (AI_PROVIDERS?.[connection.provider]?.credentialForm === "aws") {
        const psd = connection.providerSpecificData || {};
        setAwsData({
          profile: psd.profile || "",
          region: psd.region || "",
          accessKeyId: psd.accessKeyId || "",
          sessionToken: "",
        });
        setClearAwsSessionToken(false);
      }
      // Load region for providers that support it (e.g. xiaomi-tokenplan)
      const providerCfg = AI_PROVIDERS?.[connection.provider];
      if (providerCfg?.regions) {
        const savedRegion = connection.providerSpecificData?.region || providerCfg.defaultRegion || providerCfg.regions[0]?.id || "";
        setRegion(savedRegion);
      }
      setTestResult(null);
      setValidationResult(null);
      const storedEnabled = connection.providerSpecificData?.enabledModels;
      // Non-array warisan = passthrough backend: mode Semua, simpan
      // membersihkannya eksplisit (payload null).
      const explicitEnabled = Array.isArray(storedEnabled) && storedEnabled.length > 0;
      setEnabledMode(explicitEnabled ? "only" : "all");
      setEnabledText(formatEnabledModelsText(storedEnabled));
      setSaveError("");
      setSaveWarnings([]);
      setSavedWithWarnings(false);
    }
  }, [connection, isOpen]);

  const isOAuth = connection?.authType === "oauth";
  const isAzure = connection?.provider === "azure";
  const isCloudflareAi = connection?.provider === "cloudflare-ai";
  const usesAwsCredentialForm = AI_PROVIDERS?.[connection?.provider]?.credentialForm === "aws";
  const isCompatible = connection
    ? (isOpenAICompatibleProvider(connection.provider) || isAnthropicCompatibleProvider(connection.provider))
    : false;
  const providerRegions = connection ? (AI_PROVIDERS?.[connection.provider]?.regions || null) : null;

  // Build providerSpecificData for region-aware providers
  const buildRegionSpecificData = () => {
    if (providerRegions && region) return { ...((connection?.providerSpecificData) || {}), region };
    return undefined;
  };

  // The server keeps a saved session token when this password field is blank. Other empty
  // fields still clear their saved values so a profile can be switched to static keys.
  const buildAwsSpecificData = () => ({
    profile: awsData.profile.trim(),
    region: awsData.region.trim(),
    accessKeyId: awsData.accessKeyId.trim(),
    sessionToken: clearAwsSessionToken ? null : awsData.sessionToken.trim(),
  });

  const storedEnabledModels = connection?.providerSpecificData?.enabledModels;
  const invalidInheritedCount = countInvalidEnabledEntries(storedEnabledModels);
  const parsedEnabled = parseEnabledModelsText(enabledText);
  const enabledPrefixes = enabledWarningPrefixes({
    providerId: connection?.provider,
    alias: connection?.provider ? getProviderAlias(connection.provider) : null,
    connection,
  });
  const duplicateGroups = parsedEnabled.ok
    ? normalizedDuplicateGroups(parsedEnabled.value, enabledPrefixes) : [];
  const defaultOutside = enabledMode === "only" && parsedEnabled.ok
    && defaultModelOutsideList(connection?.defaultModel, parsedEnabled.value, enabledPrefixes);
  const curationWarning = enabledMode === "only" && parsedEnabled.ok
    ? enabledModelsCurationWarning(connection?.provider, parsedEnabled.value) : null;

  const handleTest = async () => {
    if (!connection?.provider) return;
    setTesting(true);
    setTestResult(null);
    try {
      const res = await fetch(`/api/providers/${connection.id}/test`, { method: "POST" });
      const data = await res.json();
      setTestResult(data.valid ? "success" : "failed");
    } catch {
      setTestResult("failed");
    } finally {
      setTesting(false);
    }
  };

  const handleValidate = async () => {
    if (!connection?.provider || !formData.apiKey) return;
    setValidating(true);
    setValidationResult(null);
    try {
      const res = await fetch("/api/providers/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: connection.provider,
          apiKey: formData.apiKey,
          ...(isAzure ? { providerSpecificData: azureData } : {}),
          ...(isCloudflareAi ? { providerSpecificData: cloudflareData } : {}),
          ...(usesAwsCredentialForm ? { providerSpecificData: buildAwsSpecificData() } : {}),
          ...(providerRegions ? { providerSpecificData: buildRegionSpecificData() } : {}),
        }),
      });
      const data = await res.json();
      setValidationResult(data.valid ? "success" : "failed");
    } catch {
      setValidationResult("failed");
    } finally {
      setValidating(false);
    }
  };

  const handleSubmit = async () => {
    if (!connection) return;
    if (savedWithWarnings) { onClose(); return; }
    const enabledUpdate = buildEnabledModelsUpdate({
      mode: enabledMode, text: enabledText, original: storedEnabledModels,
    });
    if (!enabledUpdate.ok) { setSaveError(enabledUpdate.error); return; }
    setSaveError("");
    setSaving(true);
    try {
      const updates = {
        name: formData.name,
        priority: formData.priority,
      };
      if (!isOAuth && formData.apiKey) {
        updates.apiKey = formData.apiKey;
        let isValid = validationResult === "success";
        if (!isValid) {
          try {
            setValidating(true);
            setValidationResult(null);
            const res = await fetch("/api/providers/validate", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                provider: connection.provider,
                apiKey: formData.apiKey,
                ...(isAzure ? { providerSpecificData: azureData } : {}),
                ...(isCloudflareAi ? { providerSpecificData: cloudflareData } : {}),
                ...(usesAwsCredentialForm ? { providerSpecificData: buildAwsSpecificData() } : {}),
                ...(providerRegions ? { providerSpecificData: buildRegionSpecificData() } : {}),
              }),
            });
            const data = await res.json();
            isValid = !!data.valid;
            setValidationResult(isValid ? "success" : "failed");
          } catch {
            setValidationResult("failed");
          } finally {
            setValidating(false);
          }
        }
        if (isValid) {
          updates.testStatus = "active";
          updates.lastError = null;
          updates.lastErrorAt = null;
        }
      }
      
      // Add Azure-specific data if this is an Azure connection
      if (isAzure) {
        updates.providerSpecificData = {
          azureEndpoint: azureData.azureEndpoint,
          apiVersion: azureData.apiVersion,
          deployment: azureData.deployment,
          organization: azureData.organization,
        };
      }
      if (isCloudflareAi) {
        updates.providerSpecificData = { accountId: cloudflareData.accountId };
      }
      if (usesAwsCredentialForm) {
        updates.providerSpecificData = buildAwsSpecificData();
      }
      // Persist updated region for region-aware providers
      if (providerRegions && region) {
        updates.providerSpecificData = buildRegionSpecificData();
      }
      // Batch D: enabledModels digabung ke PSD cabang mana pun
      // (Azure/Cloudflare/AWS/region) — omit mempertahankan PSD asal,
      // value/null hanya menimpa kunci enabledModels.
      const mergedPsd = mergeEnabledModelsIntoPsd(updates.providerSpecificData, enabledUpdate);
      if (mergedPsd !== undefined) updates.providerSpecificData = mergedPsd;

      const result = await onSave(updates);
      if (result && result.ok === false) {
        // Error 400 server: modal tetap terbuka, draft tidak hilang.
        setSaveError(result.error || "Gagal menyimpan koneksi");
        return;
      }
      if (result?.warnings?.length) {
        // Tersimpan + warnings: tampilkan, modal tetap terbuka sampai
        // user menutup (tombol berubah jadi Tutup, tidak simpan ulang).
        setSaveWarnings(result.warnings);
        setSavedWithWarnings(true);
      }
    } finally {
      setSaving(false);
    }
  };

  if (!connection) return null;

  return (
    <Modal isOpen={isOpen} title="Edit Connection" onClose={onClose}>
      <div className="flex flex-col gap-4">
        <Input
          label="Name"
          value={formData.name}
          onChange={(e) => setFormData({ ...formData, name: e.target.value })}
          placeholder={isOAuth ? "Account name" : "Production Key"}
        />
        {isOAuth && connection.email && (
          <div className="bg-sidebar/50 p-3 rounded-lg">
            <p className="text-sm text-text-muted mb-1">Email</p>
            <p className="font-medium">{connection.email}</p>
          </div>
        )}
        <Input
          label="Priority"
          type="number"
          value={formData.priority}
          onChange={(e) => setFormData({ ...formData, priority: Number.parseInt(e.target.value, 10) || 1 })}
        />

        {!isOAuth && (
          <>
            <div className="flex gap-2">
              <Input
                label="API Key"
                type="password"
                value={formData.apiKey}
                onChange={(e) => setFormData({ ...formData, apiKey: e.target.value })}
                placeholder="Enter new API key"
                hint="Leave blank to keep the current API key."
                className="flex-1"
              />
              <div className="pt-6">
                <Button onClick={handleValidate} disabled={!formData.apiKey || validating || saving} variant="secondary">
                  {validating ? "Checking..." : "Check"}
                </Button>
              </div>
            </div>
            {validationResult && (
              <Badge variant={validationResult === "success" ? "success" : "error"}>
                {validationResult === "success" ? "Valid" : "Invalid"}
              </Badge>
            )}
          </>
        )}

        {isAzure && (
          <div className="bg-sidebar/50 p-4 rounded-lg border border-accent/20">
            <h3 className="font-semibold mb-3 text-sm">Azure OpenAI Configuration</h3>
            <div className="flex flex-col gap-3">
              <Input
                label="Azure Endpoint"
                value={azureData.azureEndpoint}
                onChange={(e) => setAzureData({ ...azureData, azureEndpoint: e.target.value })}
                placeholder="https://your-resource.openai.azure.com"
                hint="Your Azure OpenAI resource endpoint URL"
              />
              <Input
                label="Deployment Name"
                value={azureData.deployment}
                onChange={(e) => setAzureData({ ...azureData, deployment: e.target.value })}
                placeholder="gpt-4"
                hint="The deployment name in your Azure resource"
              />
              <Input
                label="API Version"
                value={azureData.apiVersion}
                onChange={(e) => setAzureData({ ...azureData, apiVersion: e.target.value })}
                placeholder="2024-10-01-preview"
                hint="Azure OpenAI API version to use"
              />
              <Input
                label="Organization"
                value={azureData.organization}
                onChange={(e) => setAzureData({ ...azureData, organization: e.target.value })}
                placeholder="Organization ID"
                hint="Required for billing"
              />
            </div>
          </div>
        )}

        {usesAwsCredentialForm && (
          <div className="bg-sidebar/50 p-4 rounded-lg border border-accent/20">
            <h3 className="font-semibold mb-3 text-sm">AWS Bedrock Credentials</h3>
            <div className="flex flex-col gap-3">
              <Input
                label="AWS Profile (SSO — recommended)"
                value={awsData.profile}
                onChange={(e) => setAwsData({ ...awsData, profile: e.target.value })}
                placeholder="my-sso-profile"
                hint="Clear this to use static keys instead; a profile takes precedence."
              />
              <Input
                label="Region"
                value={awsData.region}
                onChange={(e) => setAwsData({ ...awsData, region: e.target.value })}
                placeholder="us-east-1"
              />
              <Input
                label="Access Key ID (only for static keys)"
                value={awsData.accessKeyId}
                onChange={(e) => setAwsData({ ...awsData, accessKeyId: e.target.value })}
                placeholder="AKIA..."
              />
              <Input
                label="Session Token (only for temporary ASIA… keys)"
                type="password"
                value={awsData.sessionToken}
                onChange={(e) => setAwsData({ ...awsData, sessionToken: e.target.value })}
                placeholder="FwoGZXIvYXdz..."
                hint="Leave blank to keep the saved token. Enter a new token to replace it."
                disabled={clearAwsSessionToken}
              />
              <label className="flex items-center gap-2 text-sm text-text-muted">
                <input
                  type="checkbox"
                  checked={clearAwsSessionToken}
                  onChange={(e) => {
                    setClearAwsSessionToken(e.target.checked);
                    if (e.target.checked) setAwsData({ ...awsData, sessionToken: "" });
                  }}
                />
                Remove saved session token
              </label>
            </div>
          </div>
        )}

        {providerRegions && (
          <Select
            label="Region"
            value={region}
            onChange={(e) => setRegion(e.target.value)}
            options={providerRegions.map((r) => ({ value: r.id, label: r.label }))}
          />
        )}

        <fieldset className="bg-sidebar/50 p-4 rounded-lg border border-accent/20">
          <legend className="font-semibold text-sm px-1">Model yang diizinkan (koneksi ini saja)</legend>
          <p className="text-xs text-text-muted mb-2">
            {isAllowlistEnforcedProvider(connection.provider)
              ? "Provider ini menegakkan daftar: model di luar daftar diblokir routing chat untuk koneksi ini."
              : "Untuk provider ini daftar adalah kurasi listing; searchViaChat/OCR tetap menegakkan modelnya. Gunakan Nonaktifkan model untuk memblokir."}
          </p>
          <label className="flex min-h-11 items-center gap-2 text-sm cursor-pointer">
            <input type="radio" name="enabled-mode" checked={enabledMode === "all"}
              onChange={() => setEnabledMode("all")} className="h-5 w-5" />
            Semua model (passthrough)
          </label>
          <label className="flex min-h-11 items-center gap-2 text-sm cursor-pointer">
            <input type="radio" name="enabled-mode" checked={enabledMode === "only"}
              onChange={() => setEnabledMode("only")} className="h-5 w-5" />
            Hanya model ini
          </label>
          {enabledMode === "only" && (
            <div className="flex flex-col gap-2">
              <label htmlFor="enabled-models-text" className="text-xs text-text-muted">
                Satu model per baris atau pisah koma ({parsedEnabled.count}/500)
              </label>
              <textarea
                id="enabled-models-text"
                value={enabledText}
                onChange={(e) => setEnabledText(e.target.value)}
                rows={5}
                spellCheck={false}
                placeholder={"gpt-5\no3"}
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-[16px] font-mono focus:border-primary focus:outline-none"
              />
              {!parsedEnabled.ok && (
                <p role="alert" className="text-xs text-red-500">{parsedEnabled.error}</p>
              )}
              {parsedEnabled.ok && parsedEnabled.value.length === 0 && (
                <p role="alert" className="text-xs text-red-500">
                  Daftar kosong tidak bisa disimpan sebagai Hanya model ini — isi minimal satu model atau pilih Semua model.
                </p>
              )}
              <div className="flex flex-wrap gap-1.5">
                {(parsedEnabled.ok ? parsedEnabled.value : []).map((entry) => (
                  <span key={entry} className="inline-flex items-center gap-1 rounded-full bg-black/[0.04] pl-3 text-xs dark:bg-white/[0.06]">
                    <code className="break-all">{entry}</code>
                    <button
                      type="button"
                      aria-label={`Hapus ${entry}`}
                      onClick={() => setEnabledText(
                        parsedEnabled.value.filter((e) => e !== entry).join("\n"))}
                      className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-full text-text-muted hover:text-red-500"
                    >
                      <span className="material-symbols-outlined text-[16px]">close</span>
                    </button>
                  </span>
                ))}
              </div>
              {duplicateGroups.length > 0 && (
                <p role="status" className="text-xs text-amber-600 dark:text-amber-400">
                  Peringatan: entri duplikat sesudah normalisasi: {duplicateGroups.map((g) => g.join(" = ")).join("; ")}
                </p>
              )}
              {defaultOutside && (
                <p role="status" className="text-xs text-amber-600 dark:text-amber-400">
                  Peringatan: model bawaan {connection.defaultModel} di luar daftar ini.
                </p>
              )}
              {curationWarning && (
                <p role="status" className="text-xs text-amber-600 dark:text-amber-400">{curationWarning}</p>
              )}
            </div>
          )}
          {invalidInheritedCount > 0 && (
            <p role="alert" className="mt-2 text-xs text-amber-600 dark:text-amber-400">
              {Array.isArray(storedEnabledModels)
                ? `Peringatan: daftar tersimpan punya ${invalidInheritedCount} entri tidak valid warisan. Simpan mode Hanya untuk memperbaikinya, atau Semua model untuk membersihkannya.`
                : "Peringatan: daftar tersimpan rusak (bukan array) sehingga koneksi ini passthrough semua model. Simpan Semua model untuk membersihkannya, atau Hanya model ini untuk membatasi."}
            </p>
          )}
        </fieldset>

        {saveError && <p role="alert" className="text-sm text-red-500 break-words">{saveError}</p>}
        {saveWarnings.map((warning) => (
          <p key={warning} role="status" className="text-sm text-amber-600 dark:text-amber-400 break-words">{warning}</p>
        ))}

        {!isCompatible && !isAzure && !isCloudflareAi && (
          <div className="flex items-center gap-3">
            <Button onClick={handleTest} variant="secondary" disabled={testing}>
              {testing ? "Testing..." : "Test Connection"}
            </Button>
            {testResult && (
              <Badge variant={testResult === "success" ? "success" : "error"}>
                {testResult === "success" ? "Valid" : "Failed"}
              </Badge>
            )}
          </div>
        )}

        <div className="flex gap-2">
          <Button onClick={handleSubmit} fullWidth size="lg" disabled={saving}>{saving ? "Saving..." : savedWithWarnings ? "Tutup" : "Save"}</Button>
          <Button onClick={onClose} variant="ghost" fullWidth size="lg">Cancel</Button>
        </div>
      </div>
    </Modal>
  );
}

EditConnectionModal.propTypes = {
  isOpen: PropTypes.bool.isRequired,
  connection: PropTypes.shape({
    id: PropTypes.string,
    name: PropTypes.string,
    email: PropTypes.string,
    priority: PropTypes.number,
    authType: PropTypes.string,
    provider: PropTypes.string,
    defaultModel: PropTypes.string,
    providerSpecificData: PropTypes.object,
  }),
  proxyPools: PropTypes.arrayOf(PropTypes.shape({
    id: PropTypes.string,
    name: PropTypes.string,
  })),
  onSave: PropTypes.func.isRequired,
  onClose: PropTypes.func.isRequired,
};
