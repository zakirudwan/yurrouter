"use client";

import { useState } from "react";
import PropTypes from "prop-types";
import { Button, Badge, Input, Modal, Select } from "@/shared/components";
import { AI_PROVIDERS } from "@/shared/constants/providers";
import { planBulkAdd } from "@/shared/utils/bulkAdd";

const BULK_PLACEHOLDER = `name1|sk-key1\nname2|sk-key2\nsk-key-only-auto-named`;

export default function AddApiKeyModal({ isOpen, provider, providerName, isCompatible, isAnthropic, authType, authHint, website, proxyPools, error, warning, existingNames, onSave, onBulkDone, onClose }) {
  const NONE_PROXY_POOL_VALUE = "__none__";
  const isOllamaLocal = provider === "ollama-local";
  const isCookie = authType === "cookie";
  const isXaiApiKey = provider === "xai" && !isCookie;
  const credentialLabel = isCookie ? "Nilai Cookie" : provider === "qoder" || provider === "qoder-cn" ? "Personal Access Token (PAT)" : "Kunci API";
  const credentialPlaceholder = isCookie
    ? (provider === "grok-web" ? "sso=xxxxx... or just the raw value" : "eyJhbGciOi...")
    : (isXaiApiKey ? "xai-..." : provider === "qoder" || provider === "qoder-cn" ? "pt-..." : "");

  const isAzure = provider === "azure";
  const isCloudflareAi = provider === "cloudflare-ai";
  // Capability, not identity: gating this on `provider === "bedrock"` left bedrock-xai with no
  // way to enter a profile at all, which is the same mistake as hardcoding the API-key exemption.
  const usesAwsCredentialForm =
    AI_PROVIDERS?.[provider]?.credentialForm === "aws";
  // Registry-declared: names the providerSpecificData field that stands in for an API key, so
  // a provider whose credential lives outside the key field can be saved without one.
  const apiKeyOptionalWith = AI_PROVIDERS?.[provider]?.apiKeyOptionalWith || null;
  const providerRegions = AI_PROVIDERS?.[provider]?.regions || null;
  const defaultRegion = AI_PROVIDERS?.[provider]?.defaultRegion || providerRegions?.[0]?.id || "";

  const [formData, setFormData] = useState({
    name: "",
    apiKey: "",
    defaultModel: "",
    // Item 17 — model opsional untuk memverifikasi kunci (dikirim ke
    // /api/providers/validate sebagai validationModel; tidak disimpan).
    validationModel: "",
    priority: 1,
    proxyPoolId: NONE_PROXY_POOL_VALUE,
    ollamaHostUrl: "",
  });
  // Item 17 — Pengaturan Lanjutan bisa dilipat. Provider dengan field
  // khusus yang wajib diisi (Azure, Cloudflare, compatible, AWS) mulai
  // dalam keadaan terbuka supaya field wajibnya tidak tersembunyi.
  const [showAdvanced, setShowAdvanced] = useState(
    () => isAzure || isCloudflareAi || isCompatible || usesAwsCredentialForm
  );
  const [azureData, setAzureData] = useState({
    azureEndpoint: "",
    apiVersion: "2024-10-01-preview",
    deployment: "",
    organization: "",
  });
  const [cloudflareData, setCloudflareData] = useState({ accountId: "" });
  const [bedrockData, setBedrockData] = useState({
    profile: "",
    region: "",
    accessKeyId: "",
    sessionToken: "",
  });
  const [region, setRegion] = useState(defaultRegion);
  const [validating, setValidating] = useState(false);
  const [validationResult, setValidationResult] = useState(null);
  const [saving, setSaving] = useState(false);
  const [cliDetecting, setCliDetecting] = useState(false);
  const [cliDetectError, setCliDetectError] = useState(null);

  const handleCommandCodeAutoImport = async () => {
    setCliDetecting(true);
    setCliDetectError(null);
    try {
      const res = await fetch("/api/oauth/commandcode/auto-import");
      const data = await res.json();
      if (data.found && data.apiKey) {
        setFormData((prev) => ({
          ...prev,
          name: prev.name || data.userName || data.keyName || "CommandCode CLI",
          apiKey: data.apiKey,
        }));
      } else {
        setCliDetectError(data.error || "Kredensial Command Code tidak ditemukan");
      }
    } catch {
      setCliDetectError("Gagal mengimpor otomatis dari Command Code CLI");
    } finally {
      setCliDetecting(false);
    }
  };
  const bulkPlaceholder = isCloudflareAi
    ? `name1|sk-key1|acc123456\nname2|sk-key2|def789012\nsk-key-only-auto-named`
    : provider === "qoder" || provider === "qoder-cn"
      ? `name1|pt-xxxxx\nname2|pt-yyyyy\npt-only-auto-named`
      : BULK_PLACEHOLDER;

  const [mode, setMode] = useState("single"); // "single" | "bulk"
  const [bulkText, setBulkText] = useState("");
  const [bulkResult, setBulkResult] = useState(null); // { success, failed }
  // Item 17 — prioritas massal dipakai semua entri; validasi tiap kunci
  // opsional dan mati secara bawaan (lebih lambat bila dinyalakan).
  const [bulkPriority, setBulkPriority] = useState(1);
  const [bulkValidate, setBulkValidate] = useState(false);

  const buildProviderSpecificData = () => {
    if (isOllamaLocal && formData.ollamaHostUrl.trim()) {
      return { baseUrl: formData.ollamaHostUrl.trim() };
    }
    if (isAzure) {
      return {
        azureEndpoint: azureData.azureEndpoint,
        apiVersion: azureData.apiVersion,
        deployment: azureData.deployment,
        organization: azureData.organization,
      };
    }
    if (isCloudflareAi) {
      return { accountId: cloudflareData.accountId };
    }
    if (usesAwsCredentialForm) {
      // Only send what the user filled in: an empty `profile` would otherwise select profile
      // mode and shadow static keys, since detectCredentialMode prefers a profile.
      const data = {};
      if (bedrockData.profile.trim()) data.profile = bedrockData.profile.trim();
      if (bedrockData.region.trim()) data.region = bedrockData.region.trim();
      if (bedrockData.accessKeyId.trim()) data.accessKeyId = bedrockData.accessKeyId.trim();
      if (bedrockData.sessionToken.trim()) data.sessionToken = bedrockData.sessionToken.trim();
      return Object.keys(data).length ? data : undefined;
    }
    if (providerRegions && region) {
      return { region };
    }
    return undefined;
  };

  // One place decides whether the credential requirement is met. The button's disabled state and
  // handleSubmit's early return both read it; encoding the rule twice is what let Save look
  // clickable while silently doing nothing for profile-only Bedrock connections.
  const apiKeySatisfied = () => {
    const psd = buildProviderSpecificData();
    if (apiKeyOptionalWith && psd?.[apiKeyOptionalWith]) return true;
    // AWS static keys are a pair: a secret alone saves a connection that can never sign.
    if (usesAwsCredentialForm) return !!formData.apiKey && !!psd?.accessKeyId;
    return !!formData.apiKey;
  };

  // Payload validasi tunggal; validationModel hanya dikirim bila diisi.
  const buildValidatePayload = () => {
    const validationModel = formData.validationModel.trim();
    return {
      provider,
      apiKey: formData.apiKey,
      providerSpecificData: buildProviderSpecificData(),
      ...(validationModel ? { validationModel } : {}),
    };
  };

  const handleValidate = async () => {
    setValidating(true);
    try {
      const res = await fetch("/api/providers/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildValidatePayload()),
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
    if (!provider) return;
    if (!isOllamaLocal && !apiKeySatisfied()) return;
    if (!isOllamaLocal) {
      // Non-ollama providers require a name
      if (!formData.name) return;
    }
    if (isCompatible && !formData.defaultModel.trim()) return;

    setSaving(true);
    try {
      let isValid = false;
      try {
        setValidating(true);
        setValidationResult(null);
        const res = await fetch("/api/providers/validate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(buildValidatePayload()),
        });
        const data = await res.json();
        isValid = !!data.valid;
        setValidationResult(isValid ? "success" : "failed");
      } catch {
        setValidationResult("failed");
      } finally {
        setValidating(false);
      }

      await onSave({
        name: formData.name || (isOllamaLocal ? "Ollama Local" : ""),
        apiKey: formData.apiKey,
        defaultModel: isCompatible ? formData.defaultModel.trim() : undefined,
        priority: formData.priority,
        proxyPoolId: formData.proxyPoolId === NONE_PROXY_POOL_VALUE ? null : formData.proxyPoolId,
        testStatus: isValid ? "active" : "unknown",
        providerSpecificData: buildProviderSpecificData()
      });
    } finally {
      setSaving(false);
    }
  };

  const handleBulkSubmit = async () => {
    const lines = bulkText.split("\n");
    if (!lines.length) return;
    // Plan collision-free names against existing connections so a generated
    // "Key N" never matches a saved name (which the backend would upsert /
    // overwrite instead of inserting). See bulkAdd.js for the full rationale.
    const plan = planBulkAdd(lines, existingNames, { isCloudflareAi });
    if (!plan.length) return;
    setSaving(true);
    setBulkResult(null);
    let success = 0;
    let failed = 0;
    for (const entry of plan) {
      try {
        // Item 17 — validasi tiap kunci hanya bila checkbox dinyalakan.
        // Bila mati: jangan panggil validate sama sekali, status koneksi
        // "unknown" sampai diuji manual.
        let isValid = false;
        if (bulkValidate) {
          try {
            const vres = await fetch("/api/providers/validate", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                provider,
                apiKey: entry.apiKey,
                ...(entry.providerSpecificData
                  ? { providerSpecificData: entry.providerSpecificData }
                  : {}),
              }),
            });
            const vdata = await vres.json().catch(() => ({}));
            isValid = !!vdata.valid;
          } catch {
            isValid = false;
          }
        }
        const res = await fetch("/api/providers", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            provider,
            apiKey: entry.apiKey,
            name: entry.name,
            priority: bulkPriority,
            testStatus: isValid ? "active" : "unknown",
            ...(entry.providerSpecificData ? { providerSpecificData: entry.providerSpecificData } : {}),
          }),
        });
        if (res.ok) success++;
        else failed++;
      } catch {
        failed++;
      }
    }
    setSaving(false);
    setBulkResult({ success, failed });
    if (success > 0 && onBulkDone) onBulkDone();
  };

  if (!provider) return null;

  return (
    <Modal isOpen={isOpen} title={`Tambahkan ${credentialLabel} ${providerName || provider}`} onClose={onClose}>
      <div className="flex flex-col gap-4">
        {/* Tab Tunggal / Tambah Massal. Disembunyikan untuk kredensial AWS:
            baris massal hanya membawa kunci, jadi entri Bedrock akan tersimpan
            tanpa access key id / profil dan tidak akan pernah berfungsi. */}
        {!usesAwsCredentialForm && (
          <div className="flex rounded-full border border-border p-1" role="tablist" aria-label="Mode tambah kunci">
            <button
              type="button"
              role="tab"
              aria-selected={mode === "single"}
              onClick={() => { setMode("single"); setBulkResult(null); }}
              className={`h-9 flex-1 rounded-full text-sm font-medium transition-colors ${
                mode === "single"
                  ? "bg-[#FFB59E] text-black"
                  : "text-text-muted hover:text-text-main"
              }`}
            >
              Tunggal
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "bulk"}
              onClick={() => { setMode("bulk"); setBulkResult(null); }}
              className={`h-9 flex-1 rounded-full text-sm font-medium transition-colors ${
                mode === "bulk"
                  ? "bg-[#FFB59E] text-black"
                  : "text-text-muted hover:text-text-main"
              }`}
            >
              Tambah Massal
            </button>
          </div>
        )}

        {mode === "bulk" && (
          <div className="flex flex-col gap-3">
            <p className="text-xs text-text-muted">
              {isCloudflareAi
                ? <>Satu kunci per baris. Format: <code>nama|apiKey|accountId</code> atau hanya <code>apiKey</code> (dinamai otomatis berdasarkan indeks).</>
                : provider === "qoder" || provider === "qoder-cn"
                  ? <>Satu PAT per baris. Format: <code>nama|pt-...</code> atau hanya <code>pt-...</code> (dinamai otomatis berdasarkan indeks).</>
                  : <>Satu kunci per baris. Format: <code>nama|apiKey</code> atau hanya <code>apiKey</code> (dinamai otomatis berdasarkan indeks).</>
              }
            </p>
            <textarea
              className="w-full rounded border border-accent/30 bg-sidebar p-2 text-sm font-mono resize-y min-h-[140px] focus:outline-none focus:ring-1 focus:ring-primary"
              placeholder={bulkPlaceholder}
              value={bulkText}
              onChange={(e) => setBulkText(e.target.value)}
              aria-label="Daftar kunci API, satu per baris"
            />
            <Input
              label="Prioritas"
              type="number"
              min={1}
              value={bulkPriority}
              onChange={(e) => setBulkPriority(Math.max(1, Number.parseInt(e.target.value) || 1))}
              className="max-w-[160px]"
            />
            <label className="flex cursor-pointer items-start gap-2 text-sm text-text-main">
              <input
                type="checkbox"
                checked={bulkValidate}
                onChange={(e) => setBulkValidate(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-gray-300 text-primary focus:ring-primary"
              />
              <span>Validasi setiap kunci sebelum menyimpan (lebih lambat)</span>
            </label>
            {bulkResult && (
              <div className={`text-sm font-medium ${bulkResult.failed > 0 ? "text-yellow-400" : "text-green-400"}`}>
                ✓ {bulkResult.success} ditambahkan{bulkResult.failed > 0 ? `, ✗ ${bulkResult.failed} gagal` : ""}
              </div>
            )}
            <div className="flex gap-2">
              <Button onClick={handleBulkSubmit} fullWidth disabled={saving || !bulkText.trim()}>
                {saving ? "Menambahkan..." : "Tambahkan Semua Kunci"}
              </Button>
              <Button onClick={onClose} variant="ghost" fullWidth>Batalkan</Button>
            </div>
          </div>
        )}

        {mode === "single" && (<>
        <Input
          label="Nama"
          value={formData.name}
          onChange={(e) => setFormData({ ...formData, name: e.target.value })}
          placeholder={isOllamaLocal ? "Ollama Local" : "Kunci Produksi"}
        />
        {isOllamaLocal && (
          <div className="flex gap-2">
            <Input
              label="URL Host Ollama"
              value={formData.ollamaHostUrl}
              onChange={(e) => setFormData({ ...formData, ollamaHostUrl: e.target.value })}
              placeholder="http://localhost:11434"
              className="flex-1"
            />
            <div className="pt-6">
              <Button onClick={handleValidate} disabled={validating || saving} variant="secondary">
                {validating ? "Memeriksa..." : "Periksa"}
              </Button>
            </div>
          </div>
        )}
        {provider === "commandcode" && (
          <div className="flex items-center justify-between p-3 rounded bg-accent/10 border border-accent/20">
            <div>
              <div className="text-xs font-medium text-text">Command Code CLI terdeteksi?</div>
              <div className="text-xs text-text-muted">Impor kunci API langsung dari ~/.commandcode/auth.json</div>
              {cliDetectError && <div className="text-xs text-red-400 mt-1">{cliDetectError}</div>}
            </div>
            <Button
              size="sm"
              variant="secondary"
              onClick={handleCommandCodeAutoImport}
              disabled={cliDetecting || saving}
            >
              {cliDetecting ? "Mengimpor..." : "Impor dari CLI"}
            </Button>
          </div>
        )}
        {!isOllamaLocal && (
          <div className="flex gap-2">
            <Input
              label={credentialLabel}
              type={isCookie ? "text" : "password"}
              value={formData.apiKey}
              onChange={(e) => setFormData({ ...formData, apiKey: e.target.value })}
              placeholder={credentialPlaceholder}
              className="flex-1"
            />
            <div className="pt-6">
              <Button onClick={handleValidate} disabled={!apiKeySatisfied() || validating || saving} variant="secondary">
                {validating ? "Memeriksa..." : "Periksa"}
              </Button>
            </div>
          </div>
        )}
        {isXaiApiKey && (
          <p className="text-xs text-text-muted">
            Gunakan kunci API xAI langsung dari console.x.ai. Ini terpisah dari Grok Build OAuth.
          </p>
        )}
        {isCookie && authHint && (
          <p className="text-xs text-text-muted">
            {authHint}
            {website && (
              <>
                {" "}
                <a href={website} target="_blank" rel="noopener noreferrer" className="text-primary underline">
                  Buka {website.replace(/^https?:\/\//, "")}
                </a>
              </>
            )}
          </p>
        )}
        {validationResult && (
          <Badge variant={validationResult === "success" ? "success" : "error"}>
            {validationResult === "success" ? "Valid" : "Tidak valid"}
          </Badge>
        )}
        {error && (
          <p role="alert" className="text-xs text-red-500 break-words">{error}</p>
        )}
        {warning && (
          <p role="status" className="text-xs text-amber-600 dark:text-amber-400 break-words">
            Koneksi tersimpan. {warning} Tutup modal ini untuk lanjut.
          </p>
        )}

        {/* Pengaturan Lanjutan: pool proxy + field khusus provider. */}
        <div className="flex flex-col gap-3">
          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            aria-expanded={showAdvanced}
            className="flex items-center gap-1 self-start text-sm font-medium text-text-main"
          >
            <span
              className="material-symbols-outlined text-[20px] transition-transform"
              style={{ transform: showAdvanced ? "rotate(90deg)" : undefined }}
            >
              chevron_right
            </span>
            Pengaturan Lanjutan
          </button>
          {showAdvanced && (
            <div className="flex flex-col gap-4">
              {providerRegions && (
                <Select
                  label="Region"
                  value={region}
                  onChange={(e) => setRegion(e.target.value)}
                  options={providerRegions.map((r) => ({ value: r.id, label: r.label }))}
                />
              )}
              {isCompatible && (
                <>
                  <Input
                    label="Model Bawaan"
                    value={formData.defaultModel}
                    onChange={(e) => setFormData({ ...formData, defaultModel: e.target.value })}
                    placeholder={isAnthropic ? "claude-3-5-sonnet-latest" : "gpt-4o-mini"}
                  />
                  <p className="text-xs text-text-muted">
                    Masukkan ID model persis seperti yang diharapkan endpoint compatible Anda. Model ini akan disimpan sebagai bawaan koneksi.
                  </p>
                </>
              )}
              {isOllamaLocal && (
                <p className="text-xs text-text-muted">
                  Kosongkan untuk memakai <code>http://localhost:11434</code>. Untuk Ollama jarak jauh, masukkan URL host lengkap (mis. <code>http://192.168.1.10:11434</code>).
                </p>
              )}
              {isCloudflareAi && (
                <div className="bg-sidebar/50 p-4 rounded-lg border border-accent/20">
                  <h3 className="font-semibold mb-3 text-sm">Cloudflare Workers AI</h3>
                  <Input
                    label="ID Akun"
                    value={cloudflareData.accountId}
                    onChange={(e) => setCloudflareData({ ...cloudflareData, accountId: e.target.value })}
                    placeholder="abc123def456..."
                  />
                  <p className="text-xs text-text-muted mt-2">
                    ID Akun ada di sidebar kanan <a href="https://dash.cloudflare.com" target="_blank" rel="noopener noreferrer" className="text-primary underline">dash.cloudflare.com</a>
                  </p>
                </div>
              )}
              {usesAwsCredentialForm && (
                <div className="bg-sidebar/50 p-4 rounded-lg border border-accent/20">
                  <h3 className="font-semibold mb-3 text-sm">Kredensial AWS Bedrock</h3>
                  <div className="flex flex-col gap-3">
                    <Input
                      label="Profil AWS (SSO — direkomendasikan)"
                      value={bedrockData.profile}
                      onChange={(e) => setBedrockData({ ...bedrockData, profile: e.target.value })}
                      placeholder="my-sso-profile"
                    />
                    <Input
                      label="Region"
                      value={bedrockData.region}
                      onChange={(e) => setBedrockData({ ...bedrockData, region: e.target.value })}
                      placeholder="us-east-1"
                    />
                  </div>
                  <p className="text-xs text-text-muted mt-2">
                    Atur profil dari <code>~/.aws/config</code> dan kosongkan kunci API, lalu jalankan
                    {" "}<code>aws sso login --profile {bedrockData.profile || "my-sso-profile"}</code>.
                    Kredensial diperbarui otomatis.
                  </p>
                  <div className="flex flex-col gap-3 mt-4">
                    <Input
                      label="Access Key ID (hanya untuk kunci statis)"
                      value={bedrockData.accessKeyId}
                      onChange={(e) => setBedrockData({ ...bedrockData, accessKeyId: e.target.value })}
                      placeholder="AKIA..."
                    />
                    <Input
                      label="Session Token (hanya untuk kunci sementara ASIA…)"
                      type="password"
                      value={bedrockData.sessionToken}
                      onChange={(e) => setBedrockData({ ...bedrockData, sessionToken: e.target.value })}
                      placeholder="FwoGZXIvYXdz..."
                    />
                  </div>
                  <p className="text-xs text-text-muted mt-2">
                    Untuk kunci statis: masukkan <strong>secret</strong> access key AWS di field Kunci API
                    di atas dan access key id di sini. Profil, bila diatur, lebih diutamakan.
                  </p>
                </div>
              )}
              {isAzure && (
                <div className="bg-sidebar/50 p-4 rounded-lg border border-accent/20">
                  <h3 className="font-semibold mb-3 text-sm">Konfigurasi Azure OpenAI</h3>
                  <div className="flex flex-col gap-3">
                    <Input
                      label="Endpoint Azure"
                      value={azureData.azureEndpoint}
                      onChange={(e) => setAzureData({ ...azureData, azureEndpoint: e.target.value })}
                      placeholder="https://your-resource.openai.azure.com"
                    />
                    <Input
                      label="Nama Deployment"
                      value={azureData.deployment}
                      onChange={(e) => setAzureData({ ...azureData, deployment: e.target.value })}
                      placeholder="gpt-4"
                    />
                    <Input
                      label="Versi API"
                      value={azureData.apiVersion}
                      onChange={(e) => setAzureData({ ...azureData, apiVersion: e.target.value })}
                      placeholder="2024-10-01-preview"
                    />
                    <Input
                      label="Organisasi"
                      value={azureData.organization}
                      onChange={(e) => setAzureData({ ...azureData, organization: e.target.value })}
                      placeholder="ID Organisasi"
                    />
                  </div>
                </div>
              )}
              <Select
                label="Pool Proxy"
                value={formData.proxyPoolId}
                onChange={(e) => setFormData({ ...formData, proxyPoolId: e.target.value })}
                options={[
                  { value: NONE_PROXY_POOL_VALUE, label: "Tidak ada" },
                  ...(proxyPools || []).map((pool) => ({ value: pool.id, label: pool.name })),
                ]}
                placeholder="Tidak ada"
              />
              {(proxyPools || []).length === 0 && (
                <p className="text-xs text-text-muted">
                  Belum ada pool proxy aktif. Buat dulu di halaman Proxy Pools.
                </p>
              )}
              <p className="text-xs text-text-muted">
                Field proxy manual lama tetap diterima API untuk kompatibilitas.
              </p>
            </div>
          )}
        </div>

        {!isOllamaLocal && (
          <Input
            label="Model validasi"
            value={formData.validationModel}
            onChange={(e) => setFormData({ ...formData, validationModel: e.target.value })}
            placeholder="mis. meta-llama/llama-3.1-8b-instruct"
            hint="Model yang digunakan untuk memverifikasi kunci API. Biarkan kosong untuk menggunakan model pertama yang tersedia dari penyedia."
          />
        )}

        <Input
          label="Prioritas"
          type="number"
          min={1}
          value={formData.priority}
          onChange={(e) => setFormData({ ...formData, priority: Number.parseInt(e.target.value) || 1 })}
        />

        <div className="flex gap-2">
          <Button onClick={handleSubmit} fullWidth disabled={saving || !!warning || (!isOllamaLocal && (!formData.name || !apiKeySatisfied())) || (isCompatible && !formData.defaultModel.trim()) || (isAzure && (!azureData.azureEndpoint || !azureData.deployment || !azureData.organization)) || (isCloudflareAi && !cloudflareData.accountId)}>
            {saving ? "Menyimpan..." : "Simpan"}
          </Button>
          <Button onClick={onClose} variant="ghost" fullWidth>
            Batalkan
          </Button>
        </div>
        </>)}
      </div>
    </Modal>
  );
}

AddApiKeyModal.propTypes = {
  isOpen: PropTypes.bool.isRequired,
  provider: PropTypes.string,
  providerName: PropTypes.string,
  isCompatible: PropTypes.bool,
  isAnthropic: PropTypes.bool,
  authType: PropTypes.string,
  authHint: PropTypes.string,
  website: PropTypes.string,
  proxyPools: PropTypes.arrayOf(PropTypes.shape({
    id: PropTypes.string,
    name: PropTypes.string,
  })),
  error: PropTypes.string,
  warning: PropTypes.string,
  existingNames: PropTypes.arrayOf(PropTypes.string),
  onSave: PropTypes.func.isRequired,
  onBulkDone: PropTypes.func,
  onClose: PropTypes.func.isRequired,
};
