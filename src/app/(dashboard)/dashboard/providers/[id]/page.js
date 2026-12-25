"use client";

import CompactSelect from "@/shared/components/CompactSelect";
// Provider detail page adapted from OmniRoute's provider-detail
// composition (MIT License, Copyright (c) 2026 Cheaper Inference -
// Diego Souza; see LICENSE-OMNIROUTE), wired to YurRouter systems.

import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import Image from "next/image";
import { getProviderIconSrc, markProviderIconMissing } from "@/shared/utils/providerIcon";
import { Card, Button, Badge, Input, Modal, CardSkeleton, OAuthModal, KiroOAuthWrapper, CursorAuthModal, ZedAuthModal, XiaomiMimoAuthModal, IFlowCookieModal, GitLabAuthModal, Toggle, Select, EditConnectionModal, NoAuthProxyCard, ConfirmModal } from "@/shared/components";
import { OAUTH_PROVIDERS, APIKEY_PROVIDERS, FREE_PROVIDERS, FREE_TIER_PROVIDERS, WEB_COOKIE_PROVIDERS, getProviderAlias, isOpenAICompatibleProvider, isAnthropicCompatibleProvider, AI_PROVIDERS } from "@/shared/constants/providers";
import { getModelsByProviderId, getModelKind } from "@/shared/constants/models";
import { getThinkingLevels } from "open-sse/providers/thinkingLevels.js";
import { useCopyToClipboard } from "@/shared/hooks/useCopyToClipboard";
import { useModelCaps } from "@/shared/hooks/useModelCaps";
import { translate } from "@/i18n/runtime";
import { fetchSuggestedModels } from "@/shared/utils/providerModelsFetcher";
import { applyQoderModelNames, getProviderCustomModelRows } from "@/shared/utils/providerCustomModels";
import ModelGridCard from "./ModelGridCard";
import { MODEL_TEST_RESULT_TTL_MS, expireModelTestResults } from "./modelTestResults";
import PersonaInlineControl from "@/shared/components/PersonaInlineControl";
import CompatibleModelsSection from "./CompatibleModelsSection";
import ConnectionRow from "./ConnectionRow";
import AddApiKeyModal from "./AddApiKeyModal";
import EditCompatibleNodeModal from "./EditCompatibleNodeModal";
import AddCustomModelModal from "./AddCustomModelModal";
import BulkImportCodexModal from "./BulkImportCodexModal";
import BulkImportGrokCliModal from "./BulkImportGrokCliModal";
import CustomConfigCard from "./CustomConfigCard";
import AutoPingScheduleModal from "./AutoPingScheduleModal";
import WebLoginButton, { WEB_LOGIN_PROVIDERS } from "../components/WebLoginButton.js";
import MinimaxLeaseButton from "../components/MinimaxLeaseButton.js";
import { getScheduleSlotLabels } from "@/shared/services/quotaPingSchedule";
import { RISK_NOTICE } from "@/shared/constants/providersDisplay";
import { useInboxNotificationStore, useNotificationStore } from "@/store/notificationStore";
import { testAllSummary } from "@/shared/utils/testAllSummary";
import { isAllowlistEnforcedProvider, enabledModelsCurationWarning, normalizeModelIdForAllowlist } from "@/shared/utils/modelAllowlist";
import {
  providerAllowlistSummary,
  isModelDisabledForUi,
  matchingDisabledEntries,
  disabledKeysWithEntries,
  disabledOrphanEntries,
  snapshotDisabledEntries,
  planDisableAll,
  knownDisabledKeys,
} from "@/shared/utils/enabledModelsEditor";

const ONE_BY_ONE_DELAY_MS = 1000;

// Fase B item 17 — sinyal "kredit habis" dari data koneksi tersimpan
// (bukan kuota live): status 402 atau galat terakhir yang menyebut
// kehabisan kuota/kredit. Dipakai filter Koneksi "Kredit habis" —
// tanpa panggilan upstream per koneksi (mahal) dan tanpa mengarang
// angka kuota. Kuota live per akun tersedia lewat tombol "Kuota"
// (GET /api/usage/[id], on-demand).
const QUOTA_EXHAUSTED_PATTERNS = [
  "quota exceeded",
  "insufficient_quota",
  "insufficient credit",
  "credit balance is too low",
  "credits exhausted",
  "out of credit",
  "you've reached your",
  "additional usage limit",
  "payment required",
  "exceeded your current quota",
];

function isQuotaExhaustedConnection(conn) {
  if (!conn) return false;
  if (Number(conn.errorCode) === 402) return true;
  const msg = String(conn.lastError || "").toLowerCase();
  if (!msg) return false;
  return QUOTA_EXHAUSTED_PATTERNS.some((p) => msg.includes(p));
}

// Ringkasan satu baris dari GET /api/usage/[id] (bentuk berbeda-beda per
// provider — yang umum: quotas: { label: { remainingPercentage, resetAt } }).
function summarizeQuotaUsage(data) {
  if (!data || typeof data !== "object") return null;
  if (typeof data.error === "string" && data.error) return { text: data.error, kind: "error" };
  if (typeof data.message === "string" && data.message) return { text: data.message, kind: "info" };
  const quotas = data.quotas && typeof data.quotas === "object" ? data.quotas : null;
  if (quotas) {
    const parts = [];
    for (const [label, q] of Object.entries(quotas)) {
      if (!q || typeof q !== "object") continue;
      if (typeof q.remainingPercentage === "number") {
        parts.push(`${label}: sisa ${Math.round(q.remainingPercentage)}%`);
      } else if (typeof q.used === "number") {
        parts.push(`${label}: terpakai ${Math.round(q.used)}%`);
      }
    }
    if (parts.length > 0) return { text: parts.join(" · "), kind: "ok" };
  }
  if (typeof data.remainingPercentage === "number") {
    return { text: `Sisa ${Math.round(data.remainingPercentage)}%`, kind: "ok" };
  }
  return { text: "Data kuota dimuat — lihat halaman Kuota untuk detail.", kind: "info" };
}

const MCODE_LEASE_PROVIDERS = new Set(["minimax-code", "minimax-code-global"]);

// Providers whose registry list is only an offline fallback: the dashboard
// renders the live per-connection catalog from GET /api/providers/[id]/models
// when one resolves, and falls back to the static rows otherwise.
const LIVE_MODEL_CATALOG_PROVIDERS = new Set(["cursor", "zed", "claude", "commandcode", "antigravity"]);

const AUTO_PING_SETTINGS_KEYS = {
  claude: "claudeAutoPing",
  codex: "codexAutoPing",
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export default function ProviderDetailPage() {
  const params = useParams();
  const router = useRouter();
  const providerId = params.id;
  const { getCaps } = useModelCaps();
  const [connections, setConnections] = useState([]);
  const [loading, setLoading] = useState(true);
  const [providerNode, setProviderNode] = useState(null);
  const [proxyPools, setProxyPools] = useState([]);
  const [showOAuthModal, setShowOAuthModal] = useState(false);
  const [showXiaomiMimoModal, setShowXiaomiMimoModal] = useState(false);
  const [showIFlowCookieModal, setShowIFlowCookieModal] = useState(false);
  const [showAddApiKeyModal, setShowAddApiKeyModal] = useState(false);
  const [addConnectionError, setAddConnectionError] = useState("");
  const [showBulkImportCodex, setShowBulkImportCodex] = useState(false);
  const [showBulkImportGrokCli, setShowBulkImportGrokCli] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [showEditNodeModal, setShowEditNodeModal] = useState(false);
  const [showBulkProxyModal, setShowBulkProxyModal] = useState(false);
  const [selectedConnection, setSelectedConnection] = useState(null);
  const [modelAliases, setModelAliases] = useState({});
  const [customModels, setCustomModels] = useState([]);
  const [headerImgError, setHeaderImgError] = useState(false);
  const [modelTestResults, setModelTestResults] = useState({});
  const [modelsTestError, setModelsTestError] = useState("");
  const [testingModelIds, setTestingModelIds] = useState(() => new Set());
  const [showAddCustomModel, setShowAddCustomModel] = useState(false);
  const [selectedConnectionIds, setSelectedConnectionIds] = useState([]);
  const [bulkProxyPoolId, setBulkProxyPoolId] = useState("__none__");
  const [bulkUpdatingProxy, setBulkUpdatingProxy] = useState(false);
  const [providerStrategy, setProviderStrategy] = useState(null);
  const [providerStickyLimit, setProviderStickyLimit] = useState("");
  const [thinkingMode, setThinkingMode] = useState("auto");
  const [autoPing, setAutoPing] = useState({ enabled: false, connections: {}, schedules: {} });
  const [scheduleConnection, setScheduleConnection] = useState(null);
  const [suggestedModels, setSuggestedModels] = useState([]);
  const [liveModels, setLiveModels] = useState([]);
  // Live-catalog fetch warning/error (surfaced for zed only; cursor behavior unchanged).
  const [liveModelsError, setLiveModelsError] = useState(null);
  const [kiloFreeModels, setKiloFreeModels] = useState([]);
  const [disabledByAlias, setDisabledByAlias] = useState({});
  const [disabledError, setDisabledError] = useState("");
  const [disabledNotice, setDisabledNotice] = useState("");
  const [addConnectionWarning, setAddConnectionWarning] = useState("");
  const [confirmState, setConfirmState] = useState(null);
  const [showAgRiskModal, setShowAgRiskModal] = useState(false);
  const [oneByOneRunning, setOneByOneRunning] = useState(false);
  const [oneByOneStopping, setOneByOneStopping] = useState(false);
  const [oneByOneCurrentConnectionId, setOneByOneCurrentConnectionId] = useState(null);
  const [oneByOneResults, setOneByOneResults] = useState({});
  const [oneByOneSummary, setOneByOneSummary] = useState(null);
  const stopOneByOneRef = useRef(false);
  const [importingQoderModels, setImportingQoderModels] = useState(false);
  const [importingClineModels, setImportingClineModels] = useState(false);
  // Fase B item 17 — filter Koneksi: all | active | error | blocked | quota.
  const [connectionFilter, setConnectionFilter] = useState("all");
  // Fase B item 17 — hasil uji/sinkronisasi/kuota per akun (on-demand).
  const [connectionTestResults, setConnectionTestResults] = useState({});
  const [connectionSyncResults, setConnectionSyncResults] = useState({});
  const [quotaById, setQuotaById] = useState({});
  // Fase B item 17 — jeda percobaan setelah rate limit (detik), disimpan
  // di providerStrategies[providerId].retryDelayMs. Default 2 (mengikuti
  // BACKOFF_CONFIG.base server-side).
  const [retryDelaySec, setRetryDelaySec] = useState("auto");
  // Fase B item 17 — filter grid model (teks + visibilitas).
  const [modelQuery, setModelQuery] = useState("");
  const [modelVisibility, setModelVisibility] = useState("all");
  const [accountSearch, setAccountSearch] = useState("");
  const [providerProxyPoolId, setProviderProxyPoolId] = useState("__none__");
  const [providerProxyRotate, setProviderProxyRotate] = useState("none");
  const [showProviderProxyModal, setShowProviderProxyModal] = useState(false);
  const [proxyAssignmentsBusy, setProxyAssignmentsBusy] = useState(false);
  const [modelSyncSettings, setModelSyncSettings] = useState({});
  const [modelSyncBusy, setModelSyncBusy] = useState(false);
  const [modelSyncMessage, setModelSyncMessage] = useState("");
  const [modelPriceFilter, setModelPriceFilter] = useState("all");
  const [modelFreeFirst, setModelFreeFirst] = useState(false);
  const [pricingByModelId, setPricingByModelId] = useState({});
  const [persistedModelTests, setPersistedModelTests] = useState({});
  const [modelAvailability, setModelAvailability] = useState([]);
  const [testingAllModels, setTestingAllModels] = useState(false);
  const [testAllProgress, setTestAllProgress] = useState(null);
  const [modelSettingsTarget, setModelSettingsTarget] = useState(null);
  const autoFetchDoneRef = useRef(false);
  const { copied, copy } = useCopyToClipboard();

  // Tanda hasil tes model (centang/error) bersifat sesaat: hilang
  // MODEL_TEST_RESULT_TTL_MS setelah hasil tunggal tiba atau scan
  // (Test all) selesai, dan langsung dibersihkan saat pindah provider.
  const modelTestTimersRef = useRef(new Map());
  const clearModelTestTimer = useCallback((modelId) => {
    const timer = modelTestTimersRef.current.get(modelId);
    if (timer) {
      clearTimeout(timer);
      modelTestTimersRef.current.delete(modelId);
    }
  }, []);
  const scheduleModelTestExpiry = useCallback((modelId) => {
    clearModelTestTimer(modelId);
    modelTestTimersRef.current.set(modelId, setTimeout(() => {
      modelTestTimersRef.current.delete(modelId);
      setModelTestResults((prev) => expireModelTestResults(prev, modelId));
    }, MODEL_TEST_RESULT_TTL_MS));
  }, [clearModelTestTimer]);
  // expire=false selama scan berjalan: tanda bertahan sampai scan
  // selesai, baru dijadwalkan hilang untuk semua target sekaligus.
  const recordModelTestResult = useCallback((modelId, status, expire = true) => {
    setModelTestResults((prev) => ({ ...prev, [modelId]: status }));
    if (expire) scheduleModelTestExpiry(modelId);
    else clearModelTestTimer(modelId);
  }, [clearModelTestTimer, scheduleModelTestExpiry]);
  useEffect(() => {
    // Pindah provider (komponen dipakai ulang) / keluar halaman:
    // tanda hasil tes provider sebelumnya tidak boleh ikut terbawa.
    setModelTestResults({});
    const timers = modelTestTimersRef.current;
    return () => {
      timers.forEach((timer) => clearTimeout(timer));
      timers.clear();
    };
  }, [providerId]);

  const AG_RISK_STORAGE_KEY = "ag_risk_confirmed";

  const openOAuthConnection = () => {
    setShowOAuthModal(true);
  };

  const triggerOAuthConnection = () => {
    if (providerId === "antigravity" && typeof window !== "undefined") {
      const confirmed = window.localStorage.getItem(AG_RISK_STORAGE_KEY) === "true";
      if (!confirmed) {
        setShowAgRiskModal(true);
        return;
      }
    }
    // Xiaomi Desktop: auto-import local credentials first, OAuth as fallback
    if (providerId === "xiaomi-mimo") {
      setShowXiaomiMimoModal(true);
      return;
    }
    if (isOAuth) {
      openOAuthConnection();
      return;
    }
    setAddConnectionError("");
    setShowAddApiKeyModal(true);
  };

  const triggerApiKeyConnection = () => {
    setAddConnectionError("");
    setShowAddApiKeyModal(true);
  };

  const triggerAddConnection = () => {
    if (isOAuth) {
      triggerOAuthConnection();
      return;
    }
    triggerApiKeyConnection();
  };

  const handleAgRiskConfirm = () => {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(AG_RISK_STORAGE_KEY, "true");
    }
    setShowAgRiskModal(false);
    if (isOAuth) {
      openOAuthConnection();
      return;
    }
    triggerApiKeyConnection();
  };

  const providerInfo = providerNode
    ? {
        id: providerNode.id,
        name: providerNode.name || (providerNode.type === "anthropic-compatible" ? "Anthropic Compatible" : "OpenAI Compatible"),
        color: providerNode.type === "anthropic-compatible" ? "#D97757" : "#10A37F",
        textIcon: providerNode.type === "anthropic-compatible" ? "AC" : "OC",
        apiType: providerNode.apiType,
        baseUrl: providerNode.baseUrl,
        type: providerNode.type,
      }
    : (OAUTH_PROVIDERS[providerId] || APIKEY_PROVIDERS[providerId] || FREE_PROVIDERS[providerId] || FREE_TIER_PROVIDERS[providerId] || WEB_COOKIE_PROVIDERS[providerId]);
  const authModes = providerInfo?.authModes || [];
  const isFreeNoAuth = !!FREE_PROVIDERS[providerId]?.noAuth;
  // optionalAuth (mis. Kilo Gateway): gratis tanpa key, tapi API key opsional
  // untuk tier berbayar tetap bisa ditambah. Klasifikasi OAuth tidak boleh
  // membajak tombol tambah koneksi provider yang hanya mendukung apiKey.
  const isOptionalAuth = isFreeNoAuth && FREE_PROVIDERS[providerId]?.optionalAuth === true;
  const isOAuth = (!!OAUTH_PROVIDERS[providerId] || !!FREE_PROVIDERS[providerId] || authModes.includes("oauth"))
    && !(isOptionalAuth && !authModes.includes("oauth"));
  const supportsApiKeyAuth = !!APIKEY_PROVIDERS[providerId] || authModes.includes("apikey");
  const staticModels = getModelsByProviderId(providerId);
  const models = LIVE_MODEL_CATALOG_PROVIDERS.has(providerId) && liveModels.length > 0
    ? liveModels
    : applyQoderModelNames(staticModels, customModels, getProviderAlias(providerId));
  const providerAlias = getProviderAlias(providerId);
  
  const isOpenAICompatible = isOpenAICompatibleProvider(providerId);
  const isAnthropicCompatible = isAnthropicCompatibleProvider(providerId);
  const isCompatible = isOpenAICompatible || isAnthropicCompatible;
  const hasDualAuthModes = !isCompatible && isOAuth && supportsApiKeyAuth;
  const oauthConnectionLabel =
    providerId === "xai" ? "Grok Build OAuth"
    : providerId === "grok-cli" ? "Grok CLI Device Login"
    : providerId === "kimi" ? "Kimi Coding OAuth"
    : "OAuth";
  const apiKeyConnectionLabel =
    providerId === "xai" ? "xAI API Key"
    : providerId === "kimi" ? "Kimi API Key"
    : (providerId === "qoder" || providerId === "qoder-cn") ? "PAT"
    : "API Key";
  // Resolve suffix "(level)" for a model when a thinking level is picked and the model supports it.
  const resolveThinkingSuffix = (modelId) => {
    if (!thinkingMode || thinkingMode === "auto") return null;
    const levels = getThinkingLevels(providerId, modelId);
    return levels && levels.includes(thinkingMode) ? thinkingMode : null;
  };
  const providerStorageAlias = isCompatible ? providerId : providerAlias;
  // Union of levels across this provider's reasoning models — drives the level picker options.
  // Include custom models too (e.g. manually added gpt-5.6-sol → max).
  const providerThinkingLevels = (() => {
    const set = new Set();
    const seen = new Set();
    const addLevels = (modelId) => {
      if (!modelId || seen.has(modelId)) return;
      seen.add(modelId);
      const lv = getThinkingLevels(providerId, modelId);
      if (lv) lv.forEach((l) => { if (l !== "none") set.add(l); });
    };
    for (const m of models) addLevels(m.id);
    for (const m of kiloFreeModels) addLevels(m.id);
    for (const entry of customModels) {
      if (entry.providerAlias !== providerStorageAlias) continue;
      if ((entry.kind || entry.type || "llm") !== "llm") continue;
      addLevels(entry.id);
    }
    return set.size ? ["auto", ...[...set]] : null;
  })();
  const providerDisplayAlias = isCompatible
    ? (providerNode?.prefix || providerId)
    : providerAlias;
  // Batch D: kunci disabled dikenal provider ini (baca ternormalisasi
  // semua kunci; tulis selalu providerStorageAlias).
  const disabledKnownKeys = knownDisabledKeys([
    providerId, providerAlias, providerDisplayAlias, providerNode?.prefix,
    ...connections.map((c) => c?.providerSpecificData?.prefix),
  ]);
  const isModelDisabled = (modelId) =>
    isModelDisabledForUi(modelId, disabledByAlias, disabledKnownKeys);
  const disabledStoredKeys = disabledKeysWithEntries(disabledByAlias, disabledKnownKeys);
  const allowlistProviderSummary = connections.length > 0
    ? providerAllowlistSummary(connections, providerId) : null;

  // Fase B item 17 — status ToS avoid + pengecualian dari auto (metadata
  // dari registry; banner risiko generik sudah tampil di atas via
  // providerInfo.deprecated, kartu ini menambah status auto-nya).
  // Batch C2 + P2: provider non-scope ber-enabledModels = kurasi
  // listing, tidak memblokir routing chat — tapi searchViaChat/OCR
  // menegakkan modelnya (teks persis dari helper bersama). Banner
  // supaya tidak disangka allowlist chat / tidak kaget search-OCR
  // terblokir. Logika sederhana dari koneksi termuat.
  const enabledCurationWarning = !isAllowlistEnforcedProvider(providerId)
    && connections.some((c) => Array.isArray(c?.providerSpecificData?.enabledModels)
      && c.providerSpecificData.enabledModels.length > 0)
    ? enabledModelsCurationWarning(providerId, ["x"])
    : null;
  const isTosAvoid = providerInfo?.tosAvoid === true || providerInfo?.deprecationNotice === RISK_NOTICE;
  const isExcludedFromAuto = providerInfo?.excludedFromAuto === true || isTosAvoid;

  // preserveError: refetch sesudah aksi parsial tidak boleh menghapus
  // error aksi yang baru ditampilkan; muat awal/sukses biasa
  // membersihkan disabledError lama.
  const fetchDisabledModels = useCallback(async ({ preserveError = false } = {}) => {
    try {
      // Tanpa alias: peta utuh supaya pencocokan ternormalisasi semua
      // kunci dikenal (providerId/alias/prefix/varian case) jujur.
      const res = await fetch("/api/models/disabled", { cache: "no-store" });
      const data = await res.json().catch(() => null);
      if (res.ok) {
        setDisabledByAlias(data?.disabled || {});
        if (!preserveError) setDisabledError("");
        return true;
      }
      setDisabledError(data?.error || "Gagal memuat model nonaktif");
      return false;
    } catch (error) {
      console.log("Error fetching disabled models:", error);
      setDisabledError("Gagal memuat model nonaktif");
      return false;
    }
  }, []);

  const disabledRequest = async (path, options) => {
    const res = await fetch(path, options);
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(data?.error || `Permintaan gagal (${res.status})`);
    return data;
  };

  // Nonaktifkan = blokir routing + listing (bukan sekadar sembunyi).
  const handleDisableModel = async (modelId) => {
    setDisabledError(""); setDisabledNotice("");
    try {
      await disabledRequest("/api/models/disabled", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerAlias: providerStorageAlias, ids: [modelId] }),
      });
    } catch (error) {
      setDisabledError(`Gagal menonaktifkan ${modelId}: ${error.message}`);
    } finally {
      await fetchDisabledModels({ preserveError: true });
    }
  };

  const handleEnableModel = async (modelId) => {
    setDisabledError(""); setDisabledNotice("");
    const entries = matchingDisabledEntries(disabledByAlias, disabledKnownKeys, modelId);
    const failures = [];
    for (const entry of entries) {
      try {
        await disabledRequest(
          `/api/models/disabled?providerAlias=${encodeURIComponent(entry.key)}&id=${encodeURIComponent(entry.id)}`,
          { method: "DELETE" },
        );
      } catch (error) {
        failures.push(`${entry.key}/${entry.id}: ${error.message}`);
      }
    }
    if (failures.length) {
      setDisabledError(`Gagal mengaktifkan sebagian ${modelId}: ${failures.join("; ")}`);
    }
    await fetchDisabledModels({ preserveError: true });
  };

  const handleDisableAll = async (ids) => {
    const plan = planDisableAll(ids, disabledByAlias, disabledKnownKeys);
    if (!plan.ids.length) return;
    setConfirmState({
      title: "Nonaktifkan semua model?",
      message: `Nonaktifkan ${plan.ids.length} model? Model yang dinonaktifkan diblokir dari routing dan listing untuk semua koneksi provider ini.`,
      onConfirm: async () => {
        setConfirmState(null);
        setDisabledError(""); setDisabledNotice("");
        let done = 0;
        const failures = [];
        for (const chunk of plan.chunks) {
          try {
            await disabledRequest("/api/models/disabled", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ providerAlias: providerStorageAlias, ids: chunk }),
            });
            done += chunk.length;
          } catch (error) {
            failures.push(error.message);
          }
        }
        if (failures.length) {
          setDisabledError(
            `Nonaktifkan semua parsial: ${done} dari ${plan.ids.length} berhasil, sisanya gagal (${failures.join("; ")}).`,
          );
        } else {
          setDisabledNotice(`${done} model dinonaktifkan (blokir routing + listing).`);
        }
        await fetchDisabledModels({ preserveError: true });
      }
    });
  };

  const handleEnableAll = async () => {
    // Snapshot per-entri saat confirm: hapus hanya entri ini satu per
    // satu, BUKAN clear-all kunci — entri provider lain yang
    // prefix-nya tabrakan / ditambah sesudah snapshot tetap utuh.
    const snapshot = snapshotDisabledEntries(disabledByAlias, disabledKnownKeys);
    if (!snapshot.length) return;
    const keys = [...new Set(snapshot.map((entry) => entry.key))];
    setConfirmState({
      title: "Aktifkan semua model?",
      message: `Aktifkan kembali ${snapshot.length} entri model nonaktif provider ini (${keys.length} kunci: ${keys.join(", ")})?`,
      onConfirm: async () => {
        setConfirmState(null);
        setDisabledError(""); setDisabledNotice("");
        const failures = [];
        for (const entry of snapshot) {
          try {
            await disabledRequest(
              `/api/models/disabled?providerAlias=${encodeURIComponent(entry.key)}&id=${encodeURIComponent(entry.id)}`,
              { method: "DELETE" },
            );
          } catch (error) {
            failures.push(`${entry.key}/${entry.id}: ${error.message}`);
          }
        }
        if (failures.length) {
          setDisabledError(`Aktifkan semua parsial, entri gagal: ${failures.join("; ")}`);
        } else {
          setDisabledNotice("Semua model provider ini diaktifkan kembali.");
        }
        await fetchDisabledModels({ preserveError: true });
      }
    });
  };

  // Define callbacks BEFORE the useEffect that uses them
  const fetchAliases = useCallback(async () => {
    try {
      const res = await fetch("/api/models/alias");
      const data = await res.json();
      if (res.ok) {
        setModelAliases(data.aliases || {});
      }
    } catch (error) {
      console.log("Error fetching aliases:", error);
    }
  }, []);

  const fetchCustomModels = useCallback(async () => {
    try {
      const res = await fetch("/api/models/custom", { cache: "no-store" });
      const data = await res.json();
      if (res.ok) {
        setCustomModels(data.models || []);
      }
    } catch (error) {
      console.log("Error fetching custom models:", error);
    }
  }, []);

  // Fetch free models from Kilo API for kilocode and keyless kilo-gateway
  useEffect(() => {
    if (providerId !== "kilocode" && providerId !== "kilo-gateway") return;
    fetch("/api/providers/kilo/free-models")
      .then((res) => res.json())
      .then((data) => { if (data.models?.length) setKiloFreeModels(data.models); })
      .catch(() => {});
  }, [providerId]);

  const fetchConnections = useCallback(async () => {
    try {
      const [connectionsRes, nodesRes, proxyPoolsRes, settingsRes] = await Promise.all([
        fetch("/api/providers", { cache: "no-store" }),
        fetch("/api/provider-nodes", { cache: "no-store" }),
        fetch("/api/proxy-pools", { cache: "no-store" }),
        fetch("/api/settings", { cache: "no-store" }),
      ]);
      const connectionsData = await connectionsRes.json();
      const nodesData = await nodesRes.json();
      const proxyPoolsData = await proxyPoolsRes.json();
      const settingsData = settingsRes.ok ? await settingsRes.json() : {};
      if (connectionsRes.ok) {
        const filtered = (connectionsData.connections || []).filter(c => c.provider === providerId);
        setConnections(filtered);
      }
      if (proxyPoolsRes.ok) {
        setProxyPools(proxyPoolsData.proxyPools || []);
      }
      // Load per-provider strategy override
      const override = (settingsData.providerStrategies || {})[providerId] || {};
      setProviderStrategy(override.fallbackStrategy || null);
      setProviderStickyLimit(override.stickyRoundRobinLimit != null ? String(override.stickyRoundRobinLimit) : "5");
      // Fase B item 17 — retry delay (ms → detik; default 2).
      setRetryDelaySec(override.retryDelayMs != null ? String(Math.round(Number(override.retryDelayMs) / 1000) || 2) : "auto");
      setProviderProxyPoolId(override.proxyPoolId || "__none__");
      setProviderProxyRotate(override.rotateStrategy || "none");
      setModelSyncSettings((settingsData.providerModelSync || {})[providerId] || {});
      // Load per-provider thinking config
      const thinkingCfg = (settingsData.providerThinking || {})[providerId] || {};
      setThinkingMode(thinkingCfg.mode || "auto");
      const autoPingSettingsKey = AUTO_PING_SETTINGS_KEYS[providerId];
      const apCfg = autoPingSettingsKey ? settingsData[autoPingSettingsKey] || {} : {};
      setAutoPing({ enabled: apCfg.enabled === true, connections: apCfg.connections || {}, schedules: apCfg.schedules || {} });
      if (nodesRes.ok) {
        let node = (nodesData.nodes || []).find((entry) => entry.id === providerId) || null;

        // Newly created compatible nodes can be briefly unavailable on one worker.
        // Retry a few times before showing "Provider not found".
        if (!node && isCompatible) {
          for (let attempt = 0; attempt < 3; attempt += 1) {
            await new Promise((resolve) => setTimeout(resolve, 150));
            const retryRes = await fetch("/api/provider-nodes", { cache: "no-store" });
            if (!retryRes.ok) continue;
            const retryData = await retryRes.json();
            node = (retryData.nodes || []).find((entry) => entry.id === providerId) || null;
            if (node) break;
          }
        }

        setProviderNode(node);
      }
      return connectionsRes.ok;
    } catch (error) {
      console.log("Error fetching connections:", error);
      return false;
    } finally {
      setLoading(false);
    }
  }, [providerId, isCompatible]);

  const handleUpdateNode = async (formData) => {
    try {
      const res = await fetch(`/api/provider-nodes/${providerId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(formData),
      });
      const data = await res.json();
      if (res.ok) {
        setProviderNode(data.node);
        await fetchConnections();
        setShowEditNodeModal(false);
      }
    } catch (error) {
      console.log("Error updating provider node:", error);
    }
  };

  const saveProviderStrategy = async (strategy, stickyLimit, retryDelayMs) => {
    try {
      const settingsRes = await fetch("/api/settings", { cache: "no-store" });
      const settingsData = settingsRes.ok ? await settingsRes.json() : {};
      const current = settingsData.providerStrategies || {};
      const existing = current[providerId] || {};

      // Preserve sibling keys (proxyPoolId, rotateStrategy, ...) that
      // other cards own. Null strategy means use the global strategy.
      const override = { ...existing };
      if (strategy) override.fallbackStrategy = strategy;
      else delete override.fallbackStrategy;
      if (strategy === "round-robin" && stickyLimit !== "") {
        override.stickyRoundRobinLimit = Number(stickyLimit) || 5;
      } else if (strategy !== "round-robin") {
        delete override.stickyRoundRobinLimit;
      }
      // Retry pause: undefined preserves, null means Automatic
      // (server default backoff; provider reset times still win).
      const delay = retryDelayMs !== undefined ? retryDelayMs : existing.retryDelayMs;
      if (delay != null) override.retryDelayMs = delay;
      else delete override.retryDelayMs;

      const updated = { ...current };
      if (Object.keys(override).length === 0) {
        delete updated[providerId];
      } else {
        updated[providerId] = override;
      }

      await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerStrategies: updated }),
      });
    } catch (error) {
      console.log("Error saving provider strategy:", error);
    }
  };

  // Fase B item 17 — jeda percobaan setelah rate limit (detik, 1–3600).
  // Disimpan sebagai ms di providerStrategies; dipakai server sebagai base
  // exponential backoff di markAccountUnavailable (src/sse/services/auth.js).
  const handleRetryDelayChange = (value) => {
    setRetryDelaySec(value);
    if (value === "auto") {
      saveProviderStrategy(providerStrategy, providerStickyLimit, null);
      return;
    }
    const sec = Number(value);
    if (!Number.isFinite(sec) || sec < 1 || sec > 3600) return;
    saveProviderStrategy(providerStrategy, providerStickyLimit, Math.round(sec) * 1000);
  };

  const handleRoundRobinToggle = (enabled) => {
    const strategy = enabled ? "round-robin" : null;
    const sticky = enabled ? (providerStickyLimit || "5") : providerStickyLimit;
    if (enabled && !providerStickyLimit) setProviderStickyLimit("5");
    setProviderStrategy(strategy);
    saveProviderStrategy(strategy, sticky);
  };

  const handleStickyLimitChange = (value) => {
    setProviderStickyLimit(value);
    saveProviderStrategy("round-robin", value);
  };

  const saveThinkingConfig = async (mode) => {
    try {
      const settingsRes = await fetch("/api/settings", { cache: "no-store" });
      const settingsData = settingsRes.ok ? await settingsRes.json() : {};
      const current = settingsData.providerThinking || {};
      const updated = { ...current };
      if (!mode || mode === "auto") {
        delete updated[providerId];
      } else {
        updated[providerId] = { mode };
      }
      await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerThinking: updated }),
      });
    } catch (error) {
      console.log("Error saving thinking config:", error);
    }
  };

  const handleThinkingModeChange = (mode) => {
    setThinkingMode(mode);
    saveThinkingConfig(mode);
  };

  const saveAutoPing = async (next) => {
    const autoPingSettingsKey = AUTO_PING_SETTINGS_KEYS[providerId];
    if (!autoPingSettingsKey) return;

    setAutoPing(next);
    try {
      await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [autoPingSettingsKey]: next }),
      });
    } catch (error) {
      console.log("Error saving auto-ping config:", error);
    }
  };

  const handleSaveAutoPing = (connectionId, { reactive, schedule }) => {
    saveAutoPing({
      ...autoPing,
      connections: { ...autoPing.connections, [connectionId]: reactive },
      schedules: { ...autoPing.schedules, [connectionId]: schedule },
    });
  };

  useEffect(() => {
    fetchConnections();
    fetchAliases();
    fetchCustomModels();
    fetchDisabledModels();
  }, [fetchConnections, fetchAliases, fetchCustomModels, fetchDisabledModels]);

  // Live per-connection catalogs (cursor, zed): the static registry carries
  // no usable list, so resolve from the active connection. Fires only when
  // the provider id or connection list changes — no polling, no loop.
  // Cursor path is statement-identical to before; zed adds error surfacing.
  useEffect(() => {
    const isLiveCatalog = LIVE_MODEL_CATALOG_PROVIDERS.has(providerId);
    if (!isLiveCatalog) {
      setLiveModels([]);
      return;
    }

    const connection = connections.find((item) => item.isActive !== false);
    if (!connection?.id) {
      setLiveModels([]);
      if (providerId === "zed") setLiveModelsError(null);
      return;
    }

    let cancelled = false;
    if (providerId === "zed") setLiveModelsError(null);
    fetch(`/api/providers/${connection.id}/models`, { cache: "no-store" })
      .then(async (res) => ({ ok: res.ok, data: await res.json().catch(() => null) }))
      .then(({ ok, data }) => {
        if (cancelled) return;
        if (ok && Array.isArray(data?.models) && data.models.length > 0) {
          setLiveModels(data.models);
          if (providerId === "zed" && data?.warning) setLiveModelsError(data.warning);
          return;
        }
        if (providerId === "zed") {
          setLiveModels([]);
          setLiveModelsError(data?.warning || data?.error || "Zed returned no live models.");
        }
      })
      .catch(() => {
        if (!cancelled && providerId === "zed") {
          setLiveModels([]);
          setLiveModelsError("Failed to reach the Zed model catalog.");
        }
      });

    return () => { cancelled = true; };
  }, [providerId, connections]);


  useEffect(() => {
    let cancelled = false;
    fetch(`/api/models/test?providerAlias=${encodeURIComponent(providerStorageAlias)}`, { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : { results: {} }))
      .then((data) => {
        if (!cancelled) setPersistedModelTests(data.results || {});
      })
      .catch(() => {});
    fetch("/api/models/availability", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : {}))
      .then((data) => {
        if (cancelled) return;
        const list = Array.isArray(data)
          ? data
          : data.availability || data.models || data.cooldowns || [];
        setModelAvailability(Array.isArray(list) ? list : []);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [providerStorageAlias]);


  const pricingModelIdsKey = [
    ...models.map((m) => m.id),
    ...customModels
      .filter((entry) => entry.providerAlias === providerStorageAlias)
      .map((entry) => entry.id),
  ].join("\u0001");
  useEffect(() => {
    const ids = pricingModelIdsKey ? pricingModelIdsKey.split("\u0001").filter(Boolean) : [];
    if (ids.length === 0) return;
    let cancelled = false;
    fetch("/api/models/pricing-summary", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ providerId, providerAlias: providerStorageAlias, models: ids }),
    })
      .then((res) => (res.ok ? res.json() : { pricing: {} }))
      .then((data) => {
        if (!cancelled) setPricingByModelId(data.pricing || {});
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [pricingModelIdsKey, providerId, providerStorageAlias]);

  // Fetch suggested models from provider's public API (if configured)
  useEffect(() => {
    const fetcher = (OAUTH_PROVIDERS[providerId] || APIKEY_PROVIDERS[providerId] || FREE_PROVIDERS[providerId] || FREE_TIER_PROVIDERS[providerId])?.modelsFetcher;
    if (!fetcher) return;
    fetchSuggestedModels(fetcher).then(setSuggestedModels);
  }, [providerId]);

  const handleSetAlias = async (modelId, alias, providerAliasOverride = providerAlias) => {
    const fullModel = `${providerAliasOverride}/${modelId}`;
    try {
      const res = await fetch("/api/models/alias", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: fullModel, alias }),
      });
      if (res.ok) {
        await fetchAliases();
      } else {
        const data = await res.json();
        alert(data.error || translate("Failed to set alias"));
      }
    } catch (error) {
      console.log("Error setting alias:", error);
    }
  };

  const handleDeleteAlias = async (alias) => {
    try {
      const res = await fetch(`/api/models/alias?alias=${encodeURIComponent(alias)}`, {
        method: "DELETE",
      });
      if (res.ok) {
        await fetchAliases();
      }
    } catch (error) {
      console.log("Error deleting alias:", error);
    }
  };

  // `transport` pins a realtime STT dispatch marker (shared whitelist
  // STT_TRANSPORT_META); the API only honours it on type "stt" records.
  const handleAddCustomModel = async (modelId, type = "llm", providerAliasOverride = providerStorageAlias, caps, transport) => {
    try {
      const res = await fetch("/api/models/custom", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerAlias: providerAliasOverride, id: modelId, type, ...(caps ? { caps } : {}), ...(transport ? { transport } : {}) }),
      });
      if (res.ok) {
        await fetchCustomModels();
        if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("customModelChanged"));
      } else {
        const data = await res.json();
        alert(data.error || translate("Failed to add custom model"));
      }
    } catch (error) {
      console.log("Error adding custom model:", error);
    }
  };

  const handleDeleteCustomModel = async (modelId, type = "llm", providerAliasOverride = providerStorageAlias) => {
    try {
      const params = new URLSearchParams({ providerAlias: providerAliasOverride, id: modelId, type });
      const res = await fetch(`/api/models/custom?${params}`, { method: "DELETE" });
      if (res.ok) {
        await fetchCustomModels();
        if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("customModelChanged"));
      }
    } catch (error) {
      console.log("Error deleting custom model:", error);
    }
  };

  // Fetch Qoder model list and automatically add to available models
  const handleImportQoderModels = async () => {
    if (importingQoderModels) return;
    const activeConnection = connections.find((conn) => conn.isActive !== false);
    if (!activeConnection) {
      alert(translate("Please add an active Qoder connection first"));
      return;
    }

    setImportingQoderModels(true);
    try {
      const res = await fetch(`/api/providers/${activeConnection.id}/models`);
      const data = await res.json();
      if (!res.ok) {
        alert(data.error || translate("Failed to fetch models"));
        return;
      }
      const models = data.models || [];
      if (models.length === 0) {
        alert(translate("No models returned"));
        return;
      }

      if (providerId === "qoder" || providerId === "qoder-cn") {
        for (const model of models) {
          const id = model.id?.replace(/^(qoder-cn|qoder)\//, "");
          if (!id) continue;
          const saved = await fetch("/api/models/custom", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ providerAlias: providerStorageAlias, id, type: "llm", name: model.name || id }),
          });
          if (!saved.ok) {
            const error = await saved.json();
            throw new Error(error.error || "Failed to save model");
          }
        }
        await fetchCustomModels();
        window.dispatchEvent(new CustomEvent("customModelChanged"));
        alert(translate("Successfully updated") + ` ${models.length} ` + translate("models"));
        return;
      }

      let importedCount = 0;
      for (const model of models) {
        const modelId = model.id || model.name;
        if (!modelId) continue;
        
        // Qoder model ID format may be "qoder/auto", "qoder-cn/auto" or "auto",
        // need to remove the provider prefix before storing.
        const cleanModelId = modelId.replace(/^(qoder-cn|qoder)\//, "");
        const alreadyExists = customModels.some(
          (entry) => entry.providerAlias === providerStorageAlias && entry.id === cleanModelId && (entry.kind || entry.type || "llm") === "llm"
        ) || Object.values(modelAliases).includes(`${providerStorageAlias}/${cleanModelId}`);
        if (alreadyExists) {
          continue;
        }

        await handleAddCustomModel(cleanModelId, "llm", providerStorageAlias);
        importedCount += 1;
      }
      
      if (importedCount === 0) {
        alert(translate("All models already exist, no new models added"));
      } else {
        alert(translate("Successfully added") + ` ${importedCount} ` + translate("models"));
      }
    } catch (error) {
      console.log("Error importing Qoder models:", error);
      alert(translate("Error fetching models") + ": " + error.message);
    } finally {
      setImportingQoderModels(false);
    }
  };
  // Fetch the live Cline /models catalog and add every model not yet present.
  // Cline and ClinePass share the same catalog endpoint (api.cline.bot/api/v1/models).
  const handleImportClineModels = async () => {
    if (importingClineModels) return;
    const activeConnection = connections.find((conn) => conn.isActive !== false);
    if (!activeConnection) {
      alert(translate("Please add an active Cline connection first"));
      return;
    }
    setImportingClineModels(true);
    try {
      const res = await fetch(`/api/providers/${activeConnection.id}/models`);
      const data = await res.json();
      if (!res.ok) {
        alert(data.error || translate("Failed to fetch models"));
        return;
      }
      const models = data.models || [];
      if (models.length === 0) {
        alert(translate("No models returned"));
        return;
      }
      let importedCount = 0;
      for (const model of models) {
        const modelId = model.id || model.name;
        if (!modelId) continue;
        const alreadyExists = customModels.some(
          (entry) => entry.providerAlias === providerStorageAlias && entry.id === modelId && (entry.kind || entry.type || "llm") === "llm"
        ) || Object.values(modelAliases).includes(`${providerStorageAlias}/${modelId}`);
        if (alreadyExists) {
          continue;
        }
        await handleAddCustomModel(modelId, "llm", providerStorageAlias);
        importedCount += 1;
      }
      if (importedCount === 0) {
        alert(translate("All models already exist, no new models added"));
      } else {
        alert(translate("Successfully added") + ` ${importedCount} ` + translate("models"));
      }
    } catch (error) {
      console.log("Error importing Cline models:", error);
      alert(translate("Error fetching models") + ": " + error.message);
    } finally {
      setImportingClineModels(false);
    }
  };

  const handleRunOneByOneTest = async () => {
    if (oneByOneRunning || connections.length === 0) return;

    const queuedState = Object.fromEntries(
      connections.map((connection) => [connection.id, { state: "queued", error: null }]),
    );

    stopOneByOneRef.current = false;
    setOneByOneRunning(true);
    setOneByOneStopping(false);
    setOneByOneCurrentConnectionId(null);
    setOneByOneResults(queuedState);
    setOneByOneSummary({ total: connections.length, completed: 0, passed: 0, failed: 0, stopped: false });

    let passed = 0;
    let failed = 0;

    try {
      for (let index = 0; index < connections.length; index += 1) {
        if (stopOneByOneRef.current) {
          setOneByOneSummary({
            total: connections.length,
            completed: index,
            passed,
            failed,
            stopped: true,
          });
          break;
        }

        const connection = connections[index];
        setOneByOneCurrentConnectionId(connection.id);
        setOneByOneResults((prev) => ({
          ...prev,
          [connection.id]: { state: "testing", error: null },
        }));

        try {
          const res = await fetch(`/api/providers/${connection.id}/test`, { method: "POST" });
          const data = await res.json();
          const valid = !!data.valid;

          if (valid) {
            passed += 1;
          } else {
            failed += 1;
          }

          setOneByOneResults((prev) => ({
            ...prev,
            [connection.id]: {
              state: valid ? "success" : "failed",
              error: valid ? null : (data.error || null),
            },
          }));
        } catch (error) {
          failed += 1;
          setOneByOneResults((prev) => ({
            ...prev,
            [connection.id]: {
              state: "failed",
              error: error.message || "Test failed",
            },
          }));
        }

        setOneByOneSummary({
          total: connections.length,
          completed: index + 1,
          passed,
          failed,
          stopped: false,
        });

        if (index < connections.length - 1) {
          await sleep(ONE_BY_ONE_DELAY_MS);
        }
      }
    } finally {
      setOneByOneCurrentConnectionId(null);
      setOneByOneRunning(false);
      setOneByOneStopping(false);
      stopOneByOneRef.current = false;
    }
  };

  const handleStopOneByOneTest = () => {
    if (!oneByOneRunning) return;
    stopOneByOneRef.current = true;
    setOneByOneStopping(true);
  };

  // Fase B item 17 — klasifikasi koneksi untuk filter Semua / Aktif /
  // Kesalahan / Diblokir / Kredit habis (dari data tersimpan saja).
  const getConnectionEffectiveStatus = (conn) => {
    const isCooldown = Object.entries(conn).some(
      ([k, v]) => k.startsWith("modelLock_") && v && new Date(v).getTime() > Date.now(),
    );
    return conn.testStatus === "unavailable" && !isCooldown ? "active" : conn.testStatus;
  };

  const getConnectionFilterBucket = (conn) => {
    if (conn.isActive === false) return "blocked";
    if (isQuotaExhaustedConnection(conn)) return "quota";
    const status = getConnectionEffectiveStatus(conn);
    if (status === "error" || status === "expired" || status === "unavailable") return "error";
    return "active";
  };

  const connectionFilterCounts = useMemo(() => {
    const counts = { all: connections.length, active: 0, error: 0, blocked: 0, quota: 0 };
    for (const c of connections) counts[getConnectionFilterBucket(c)] += 1;
    return counts;
  }, [connections]);

  const accountSearchText = accountSearch.trim().toLowerCase();
  const filteredConnections = connections
    .map((conn, index) => ({ conn, index }))
    .filter(({ conn }) => connectionFilter === "all" || getConnectionFilterBucket(conn) === connectionFilter)
    .filter(({ conn }) =>
      !accountSearchText ||
      [conn.name, conn.email, conn.displayName, conn.id]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(accountSearchText))
    );

  // Fase B item 17 — Pesan uji per akun (POST /api/providers/[id]/test,
  // mekanisme yang sama dengan uji satu-per-satu).
  const handleTestConnection = async (connectionId) => {
    setConnectionTestResults((prev) => ({ ...prev, [connectionId]: { state: "testing" } }));
    try {
      const res = await fetch(`/api/providers/${connectionId}/test`, { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.valid) {
        setConnectionTestResults((prev) => ({
          ...prev,
          [connectionId]: { state: "ok", label: "Lolos" },
        }));
      } else if (String(data.error || "").toLowerCase().includes("not supported")) {
        // Provider ini memang tidak punya mekanisme uji — bukan "blokir".
        setConnectionTestResults((prev) => ({
          ...prev,
          [connectionId]: { state: "unsupported", label: "Tidak didukung", error: data.error },
        }));
      } else {
        setConnectionTestResults((prev) => ({
          ...prev,
          [connectionId]: { state: "error", label: "Blokir", error: data.error || "Test gagal" },
        }));
      }
      await fetchConnections();
    } catch (error) {
      setConnectionTestResults((prev) => ({
        ...prev,
        [connectionId]: { state: "error", label: "Blokir", error: error.message || "Test gagal" },
      }));
    }
  };

  // Fase B item 17 — Sinkronkan per akun: tarik ulang daftar model live
  // dari koneksi itu (GET /api/providers/[id]/models, endpoint yang sama
  // dengan impor model Qoder/Cline) lalu muat ulang koneksi. Provider
  // tanpa katalog live memakai daftar statis registry — sync tetap
  // memuat ulang data koneksi dan melaporkan jumlah model statis.
  const handleSyncConnection = async (connectionId) => {
    setConnectionSyncResults((prev) => ({ ...prev, [connectionId]: { state: "syncing" } }));
    try {
      const res = await fetch("/api/providers/model-sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerId, connectionId, action: "sync" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (/does not support models listing|No models returned/i.test(String(data.error || ""))) {
          const at = new Date().toISOString();
          await fetch(`/api/providers/${connectionId}`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ providerSpecificData: { syncedModelsAt: at } }),
          }).catch(() => {});
          setConnectionSyncResults((prev) => ({
            ...prev,
            [connectionId]: { state: "ok", label: `Static list · ${staticModels.length} models`, at },
          }));
          await fetchConnections();
          return;
        }
        throw new Error(data.error || "Sync failed");
      }
      const at = data.syncedAt || new Date().toISOString();
      await fetch(`/api/providers/${connectionId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerSpecificData: { syncedModelsAt: at } }),
      }).catch(() => {});
      setConnectionSyncResults((prev) => ({
        ...prev,
        [connectionId]: {
          state: "ok",
          label: `Synced · ${(data.imported || 0) + (data.updated || 0)} models`,
          at,
        },
      }));
      await Promise.all([fetchConnections(), fetchCustomModels()]);
    } catch (error) {
      setConnectionSyncResults((prev) => ({
        ...prev,
        [connectionId]: { state: "error", label: "Sync failed", error: error.message || "Sync failed" },
      }));
    }
  };

  // Fase B item 17 — Kuota per akun, on-demand (GET /api/usage/[id]).
  // Tidak dipanggil saat halaman dimuat: tiap panggilan menembak upstream.
  const handleCheckQuota = async (connectionId) => {
    setQuotaById((prev) => ({ ...prev, [connectionId]: { state: "loading" } }));
    try {
      const res = await fetch(`/api/usage/${connectionId}`, { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Kuota tidak tersedia");
      setQuotaById((prev) => ({
        ...prev,
        [connectionId]: {
          state: "ok",
          summary: summarizeQuotaUsage(data),
          data,
          fetchedAt: new Date().toISOString(),
        },
      }));
    } catch (error) {
      setQuotaById((prev) => ({
        ...prev,
        [connectionId]: { state: "error", error: error.message || "Kuota tidak tersedia" },
      }));
    }
  };

  const handleProxyAssignments = async (mode) => {
    if (proxyAssignmentsBusy || connections.length === 0) return;
    const targets = selectedConnectionIds.length > 0 ? selectedConnectionIds : connections.map((c) => c.id);
    if (mode === "distribute" && proxyPools.filter((pool) => pool.isActive === true).length === 0) {
      alert(translate("No active proxy pools available."));
      return;
    }
    setProxyAssignmentsBusy(true);
    try {
      const res = await fetch("/api/providers/proxy-assignments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerId, connectionIds: targets, mode }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Proxy update failed");
      await fetchConnections();
      alert(
        mode === "distribute"
          ? `${translate("Proxies distributed to")} ${data.success} ${translate("account(s)")}`
          : `${translate("Account proxies removed from")} ${data.success} ${translate("account(s)")}`
      );
    } catch (error) {
      alert(error.message || translate("Proxy update failed"));
    } finally {
      setProxyAssignmentsBusy(false);
    }
  };

  const handleSaveProviderProxy = async () => {
    try {
      const settingsRes = await fetch("/api/settings", { cache: "no-store" });
      const settingsData = settingsRes.ok ? await settingsRes.json() : {};
      const current = settingsData.providerStrategies || {};
      const override = { ...(current[providerId] || {}) };
      if (providerProxyPoolId === "__none__") delete override.proxyPoolId;
      else override.proxyPoolId = providerProxyPoolId;
      if (providerProxyRotate === "none") delete override.rotateStrategy;
      else override.rotateStrategy = providerProxyRotate;
      const updated = { ...current };
      if (Object.keys(override).length === 0) delete updated[providerId];
      else updated[providerId] = override;
      const res = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerStrategies: updated }),
      });
      if (!res.ok) throw new Error("Failed to save provider proxy");
      setShowProviderProxyModal(false);
    } catch (error) {
      alert(error.message || translate("Failed to save provider proxy"));
    }
  };

  const handleToggleProtection = async (connection, enabled) => {
    try {
      const res = await fetch(`/api/providers/${connection.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerSpecificData: { rateLimitProtection: enabled } }),
      });
      if (res.ok) {
        setConnections((prev) =>
          prev.map((c) =>
            c.id === connection.id
              ? { ...c, providerSpecificData: { ...c.providerSpecificData, rateLimitProtection: enabled } }
              : c
          )
        );
      }
    } catch (error) {
      console.log("Error toggling rate-limit protection:", error);
    }
  };

  const runModelSync = useCallback(async ({ silent = false } = {}) => {
    setModelSyncBusy(true);
    try {
      const res = await fetch("/api/providers/model-sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerId, action: "import" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Model import failed");
      await fetchCustomModels();
      const message = `${translate("Models imported")} ${data.imported || 0} · ${translate("Updated")} ${data.updated || 0} · ${translate("Skipped")} ${data.skipped || 0}`;
      setModelSyncMessage(message);
      if (!silent) alert(message);
      return data;
    } catch (error) {
      setModelSyncMessage(error.message || "Model import failed");
      if (!silent) alert(error.message || translate("Model import failed"));
      return null;
    } finally {
      setModelSyncBusy(false);
    }
  }, [providerId, fetchCustomModels]);

  // Auto-fetch model upstream sekali saat halaman dibuka (bila diaktifkan).
  // Effect ini HARUS di bawah definisi runModelSync: dependency array
  // dievaluasi saat render, referensi sebelum deklarasi const = TDZ
  // ReferenceError yang meng-crash seluruh halaman detail.
  useEffect(() => {
    if (autoFetchDoneRef.current) return;
    if (modelSyncSettings.autoFetch !== true) return;
    if (!connections.some((conn) => conn.isActive !== false)) return;
    autoFetchDoneRef.current = true;
    runModelSync({ silent: true });
  }, [modelSyncSettings.autoFetch, connections, runModelSync]);

  const updateModelSyncSetting = async (patch) => {
    const previous = modelSyncSettings;
    setModelSyncSettings((prev) => ({ ...prev, ...patch }));
    try {
      const res = await fetch("/api/providers/model-sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerId, action: "settings", ...patch }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Failed to save model sync settings");
      setModelSyncSettings(data.settings || {});
      if (patch.autoFetch === true || patch.autoSync === true) {
        await runModelSync({ silent: true });
      }
    } catch (error) {
      setModelSyncSettings(previous);
      alert(error.message || translate("Failed to save model sync settings"));
    }
  };

  const handleDeleteAllModels = () => {
    setConfirmState({
      title: "Delete All Models",
      message:
        "Delete all imported/custom models and aliases for this provider? Registry models remain.",
      onConfirm: async () => {
        setConfirmState(null);
        try {
          const params = new URLSearchParams({
            providerAlias: providerStorageAlias,
            providerId,
            all: "1",
            type: "llm",
          });
          const res = await fetch(`/api/models/custom?${params}`, { method: "DELETE" });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error || "Failed to delete models");
          await Promise.all([fetchCustomModels(), fetchAliases(), fetchDisabledModels()]);
          if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("customModelChanged"));
          alert(`${translate("Models deleted")} ${data.deleted || 0} ${translate("model(s)")}`);
        } catch (error) {
          alert(error.message || translate("Failed to delete models"));
        }
      },
    });
  };

  const handleDelete = async (id) => {
    setConfirmState({
      title: "Delete Connection",
      message: "Delete this connection?",
      onConfirm: async () => {
        setConfirmState(null);
        try {
          const res = await fetch(`/api/providers/${id}`, { method: "DELETE" });
          if (res.ok) {
            setConnections(prev => prev.filter(c => c.id !== id));
          }
        } catch (error) {
          console.log("Error deleting connection:", error);
        }
      }
    });
  };

  const handleBulkDelete = () => {
    const count = selectedConnectionIds.length;
    if (count === 0) return;
    setConfirmState({
      title: `Delete ${count} Connection${count > 1 ? "s" : ""}`,
      message: `Delete ${count} connection${count > 1 ? "s" : ""}? This cannot be undone.`,
      onConfirm: async () => {
        setConfirmState(null);
        let failed = 0;
        const idsToDelete = [...selectedConnectionIds];
        for (const id of idsToDelete) {
          try {
            const res = await fetch(`/api/providers/${id}`, { method: "DELETE" });
            if (!res.ok) failed += 1;
          } catch (error) {
            console.log("Error deleting connection:", error);
            failed += 1;
          }
        }
        setConnections(prev => prev.filter(c => !idsToDelete.includes(c.id)));
        setSelectedConnectionIds([]);
        if (failed > 0) alert(translate("Deleted {} connection(s), {} failed.", idsToDelete.length - failed, failed));
      }
    });
  };

  const handleOAuthSuccess = () => {
    fetchConnections();
    setShowOAuthModal(false);
  };

  const handleIFlowCookieSuccess = () => {
    fetchConnections();
    setShowIFlowCookieModal(false);
  };

  const handleSaveApiKey = async (formData) => {
    setAddConnectionError("");
    setAddConnectionWarning("");
    try {
      const res = await fetch("/api/providers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider: providerId, ...formData }),
      });

      let data = null;
      try {
        data = await res.json();
      } catch {
        data = null;
      }

      if (res.ok) {
        const refreshed = await fetchConnections();
        if (!refreshed) {
          // Tersimpan, refresh gagal: pisah dari error simpan.
          setAddConnectionWarning(
            "Koneksi tersimpan, tapi gagal memuat ulang daftar koneksi — muat ulang halaman untuk melihat keadaan terbaru.");
          return;
        }
        if (data?.warnings?.length) {
          // Tersimpan + warnings: modal tetap terbuka menampilkan
          // warnings; submit dinonaktifkan di modal supaya tidak
          // membuat koneksi duplikat.
          setAddConnectionWarning(data.warnings.join(" "));
          return;
        }
        setShowAddApiKeyModal(false);
        return;
      }

      setAddConnectionError(data?.error || "Failed to save connection");
    } catch (error) {
      console.log("Error saving connection:", error);
      setAddConnectionError("Failed to save connection");
    }
  };

  const handleUpdateConnection = async (formData) => {
    try {
      const res = await fetch(`/api/providers/${selectedConnection.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(formData),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        // Error 400 diteruskan ke modal; modal tetap terbuka.
        return { ok: false, error: data?.error || "Failed to update connection" };
      }
      const refreshed = await fetchConnections();
      if (!refreshed) {
        // Tersimpan, refresh gagal: warning terpisah, bukan error simpan.
        return {
          ok: true,
          warnings: [
            ...(data?.warnings || []),
            "Koneksi tersimpan, tapi gagal memuat ulang daftar koneksi — muat ulang halaman untuk melihat keadaan terbaru.",
          ],
        };
      }
      if (data?.warnings?.length) return { ok: true, warnings: data.warnings };
      setShowEditModal(false);
      return { ok: true };
    } catch (error) {
      console.log("Error updating connection:", error);
      return { ok: false, error: "Failed to update connection" };
    }
  };

  const handleUpdateConnectionStatus = async (id, isActive) => {
    try {
      const res = await fetch(`/api/providers/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isActive }),
      });
      if (res.ok) {
        setConnections(prev => prev.map(c => c.id === id ? { ...c, isActive } : c));
      }
    } catch (error) {
      console.log("Error updating connection status:", error);
    }
  };

  const handleSwapPriority = async (index1, index2) => {
    // Optimistic update state
    const newConnections = [...connections];
    [newConnections[index1], newConnections[index2]] = [newConnections[index2], newConnections[index1]];
    setConnections(newConnections);

    try {
      await Promise.all([
        fetch(`/api/providers/${newConnections[index1].id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ priority: index1 }),
        }),
        fetch(`/api/providers/${newConnections[index2].id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ priority: index2 }),
        }),
      ]);
    } catch (error) {
      console.log("Error swapping priority:", error);
      await fetchConnections();
    }
  };

  const selectedConnections = connections.filter((conn) => selectedConnectionIds.includes(conn.id));
  const allSelected = connections.length > 0 && selectedConnectionIds.length === connections.length;

  const toggleSelectConnection = (connectionId) => {
    setSelectedConnectionIds((prev) => (
      prev.includes(connectionId)
        ? prev.filter((id) => id !== connectionId)
        : [...prev, connectionId]
    ));
  };

  const toggleSelectAllConnections = () => {
    if (allSelected) {
      setSelectedConnectionIds([]);
      return;
    }
    setSelectedConnectionIds(connections.map((conn) => conn.id));
  };

  const clearSelection = () => {
    setSelectedConnectionIds([]);
    setBulkProxyPoolId("__none__");
  };

  useEffect(() => {
    setSelectedConnectionIds((prev) => prev.filter((id) => connections.some((conn) => conn.id === id)));
  }, [connections]);

  const selectedProxySummary = (() => {
    if (selectedConnections.length === 0) return "";
    const poolIds = new Set(selectedConnections.map((conn) => conn.providerSpecificData?.proxyPoolId || "__none__"));
    if (poolIds.size === 1) {
      const onlyId = [...poolIds][0];
      if (onlyId === "__none__") return "All selected currently unbound";
      const pool = proxyPools.find((p) => p.id === onlyId);
      return `All selected currently bound to ${pool?.name || onlyId}`;
    }
    return "Selected connections have mixed proxy bindings";
  })();

  const openBulkProxyModal = () => {
    if (selectedConnections.length === 0) return;
    const uniquePoolIds = [...new Set(selectedConnections.map((conn) => conn.providerSpecificData?.proxyPoolId || "__none__"))];
    setBulkProxyPoolId(uniquePoolIds.length === 1 ? uniquePoolIds[0] : "__none__");
    setShowBulkProxyModal(true);
  };

  const closeBulkProxyModal = () => {
    if (bulkUpdatingProxy) return;
    setShowBulkProxyModal(false);
  };

  const applyProxyAssignments = async (assignments) => {
    setBulkUpdatingProxy(true);
    try {
      let failed = 0;
      for (const { connectionId, proxyPoolId } of assignments) {
        try {
          const res = await fetch(`/api/providers/${connectionId}`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ proxyPoolId }),
          });
          if (!res.ok) failed += 1;
        } catch (e) {
          console.log("Error applying proxy for", connectionId, e);
          failed += 1;
        }
      }
      if (failed > 0) alert(translate("Updated with {} failed request(s).", failed));
      await fetchConnections();
      setShowBulkProxyModal(false);
    } finally {
      setBulkUpdatingProxy(false);
    }
  };

  const handleApplySinglePool = (proxyPoolId) => {
    const targets = connections.map((c) => ({ connectionId: c.id, proxyPoolId }));
    return applyProxyAssignments(targets);
  };

  const handleApplyOneToOne = () => {
    const activePools = proxyPools.filter((p) => p.isActive === true);
    if (activePools.length === 0) {
      alert(translate("No active proxy pools available."));
      return;
    }
    const targets = connections.map((c, i) => ({
      connectionId: c.id,
      proxyPoolId: activePools[i % activePools.length].id,
    }));
    return applyProxyAssignments(targets);
  };


  const isSelected = (connectionId) => selectedConnectionIds.includes(connectionId);

  const connectionsList = (
    <div className="flex min-w-0 flex-col divide-y divide-border overflow-hidden rounded-b-lg border border-t-0 border-border">
      {filteredConnections.length === 0 && connections.length > 0 && (
        <p className="py-6 text-center text-sm text-text-muted">
          No connections match the current filter.
        </p>
      )}
      {filteredConnections
        .map(({ conn, index }) => (
          <div key={conn.id} className="flex min-w-0 items-stretch">
            <div className="flex shrink-0 items-center pl-1 sm:pl-2">
              <input
                type="checkbox"
                checked={isSelected(conn.id)}
                onChange={() => toggleSelectConnection(conn.id)}
                className="h-4 w-4 rounded border-gray-300 text-primary focus:ring-primary"
              />
            </div>
            <div className="flex-1 min-w-0">
              <ConnectionRow
                connection={conn}
                proxyPools={proxyPools}
                isOAuth={isOAuth}
                isFirst={index === 0}
                isLast={index === connections.length - 1}
                onMoveUp={() => handleSwapPriority(index, index - 1)}
                onMoveDown={() => handleSwapPriority(index, index + 1)}
                onToggleActive={(isActive) => handleUpdateConnectionStatus(conn.id, isActive)}
                onTest={() => handleTestConnection(conn.id)}
                onSync={() => handleSyncConnection(conn.id)}
                onCheckQuota={() => handleCheckQuota(conn.id)}
                onToggleProtection={(enabled) => handleToggleProtection(conn, enabled)}
                copied={copied}
                onCopy={copy}
                testResult={connectionTestResults[conn.id] || null}
                syncResult={connectionSyncResults[conn.id] || null}
                quota={quotaById[conn.id] || null}
                autoPing={AUTO_PING_SETTINGS_KEYS[providerId] && conn.authType === "oauth" ? {
                  isActive: autoPing.connections[conn.id] === true || autoPing.schedules?.[conn.id]?.enabled === true,
                  reactiveOn: autoPing.connections[conn.id] === true,
                  provider: providerId,
                  scheduleOn: autoPing.schedules?.[conn.id]?.enabled === true,
                  scheduleSummary: getScheduleSlotLabels(autoPing.schedules?.[conn.id]).join(" / "),
                  onConfigure: () => setScheduleConnection(conn),
                } : null}
                onUpdateProxy={async (proxyPoolId) => {
                  try {
                    const res = await fetch(`/api/providers/${conn.id}`, {
                      method: "PUT",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ proxyPoolId: proxyPoolId || null }),
                    });
                    if (res.ok) {
                      setConnections(prev => prev.map(c =>
                        c.id === conn.id
                          ? { ...c, providerSpecificData: { ...c.providerSpecificData, proxyPoolId: proxyPoolId || null } }
                          : c
                      ));
                    }
                  } catch (error) {
                    console.log("Error updating proxy:", error);
                  }
                }}
                onEdit={() => {
                  setSelectedConnection(conn);
                  setShowEditModal(true);
                }}
                onDelete={() => handleDelete(conn.id)}
                oneByOneStatus={oneByOneResults[conn.id] || null}
              />
            </div>
          </div>
        ))}
    </div>
  );

  const activePools = proxyPools.filter((p) => p.isActive === true);

  const bulkActionModal = (
    <Modal
      isOpen={showBulkProxyModal}
      onClose={closeBulkProxyModal}
      title={`Apply Proxy (${connections.length} connections)`}
    >
      <div className="flex flex-col gap-3">
        <div className="flex flex-col">
          <button
            onClick={handleApplyOneToOne}
            disabled={bulkUpdatingProxy || activePools.length === 0}
            className="flex items-center gap-2 rounded-lg px-3 py-2 text-left transition-colors hover:bg-black/[0.04] dark:hover:bg-white/[0.04] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <span className="material-symbols-outlined text-text-muted text-[18px]">sync_alt</span>
            <span className="text-sm text-text-main">One-to-one (rotate)</span>
          </button>
          <button
            onClick={() => handleApplySinglePool(null)}
            disabled={bulkUpdatingProxy}
            className="flex items-center gap-2 rounded-lg px-3 py-2 text-left transition-colors hover:bg-black/[0.04] dark:hover:bg-white/[0.04] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <span className="material-symbols-outlined text-text-muted text-[18px]">link_off</span>
            <span className="text-sm text-text-main">None (unbind all)</span>
          </button>
          {proxyPools.map((pool) => (
            <button
              key={pool.id}
              onClick={() => handleApplySinglePool(pool.id)}
              disabled={bulkUpdatingProxy || pool.isActive !== true}
              className="flex items-center gap-2 rounded-lg px-3 py-2 text-left transition-colors hover:bg-black/[0.04] dark:hover:bg-white/[0.04] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <span className="material-symbols-outlined text-text-muted text-[18px]">lan</span>
              <span className="truncate text-sm text-text-main">{pool.name}</span>
              {pool.isActive !== true && (
                <span className="text-[10px] text-text-muted">(inactive)</span>
              )}
            </button>
          ))}
        </div>

        {bulkUpdatingProxy && <p className="text-xs text-text-muted">Applying...</p>}

        <Button onClick={closeBulkProxyModal} variant="ghost" fullWidth disabled={bulkUpdatingProxy}>
          Cancel
        </Button>
      </div>
    </Modal>
  );

  const handleTestModel = async (modelId) => {
    if (testingModelIds.has(modelId)) return;
    setTestingModelIds((prev) => new Set(prev).add(modelId));
    try {
      const activeConnection = connections.find((conn) => conn.isActive !== false);
      const res = await fetch("/api/models/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: `${providerStorageAlias}/${modelId}`,
          ...(activeConnection ? { connectionId: activeConnection.id } : {}),
        }),
      });
      const data = await res.json();
      recordModelTestResult(modelId, data.inconclusive ? "busy" : data.ok ? "ok" : "error");
      if (!data.inconclusive) setPersistedModelTests((prev) => ({
        ...prev,
        [`${providerStorageAlias}/${modelId}`]: {
          ok: data.ok === true,
          status: data.status ?? null,
          latencyMs: data.latencyMs ?? null,
          error: data.error || null,
          testedAt: data.testedAt || new Date().toISOString(),
        },
      }));
      setModelsTestError(data.ok ? "" : (data.error || "Model not reachable"));
    } catch {
      recordModelTestResult(modelId, "error");
      setModelsTestError("Network error");
    } finally {
      setTestingModelIds((prev) => { const n = new Set(prev); n.delete(modelId); return n; });
    }
  };

  const handleTestAllModels = async (targets) => {
    if (testingAllModels || !targets?.length) return;
    setTestingAllModels(true);
    setTestAllProgress({ done: 0, total: targets.length });
    const transientStatuses = new Set([408, 409, 425, 429, 500, 502, 503, 504]);
    let done = 0;
    let index = 0;
    // Item 16 — hitung hasil untuk notifikasi ringkasan. Error jaringan
    // (fetch melempar) ikut terhitung gagal, sama seperti data.ok=false.
    let succeeded = 0;
    let failed = 0;
    let inconclusive = 0;
    const worker = async () => {
      while (index < targets.length) {
        const modelId = targets[index];
        index += 1;
        const activeConnection = connections.find((conn) => conn.isActive !== false);
        try {
          const res = await fetch("/api/models/test", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              model: `${providerStorageAlias}/${modelId}`,
              ...(activeConnection ? { connectionId: activeConnection.id } : {}),
            }),
          });
          const data = await res.json().catch(() => ({}));
          if (data.ok === true) succeeded += 1;
          else if (data.inconclusive) inconclusive += 1;
          else failed += 1;
          recordModelTestResult(modelId, data.inconclusive ? "busy" : data.ok ? "ok" : "error", false);
          // Inconclusive (sibuk/timeout) tidak menimpa vonis tersimpan:
          // model sehat yang lambat tidak boleh tercatat gagal.
          if (!data.inconclusive) setPersistedModelTests((prev) => ({
            ...prev,
            [`${providerStorageAlias}/${modelId}`]: {
              ok: data.ok === true,
              status: data.status ?? null,
              latencyMs: data.latencyMs ?? null,
              error: data.error || null,
              testedAt: data.testedAt || new Date().toISOString(),
            },
          }));
          if (
            modelSyncSettings.autoHideFailed === true &&
            !data.ok &&
            !data.inconclusive &&
            !transientStatuses.has(Number(data.status))
          ) {
            // Gagal menyembunyikan model tidak mengubah hasil ujinya.
            try {
              await handleDisableModel(modelId);
            } catch { /* abaikan: hasil uji sudah tercatat */ }
          }
        } catch {
          failed += 1;
          recordModelTestResult(modelId, "error", false);
        } finally {
          done += 1;
          setTestAllProgress({ done, total: targets.length });
        }
      }
    };
    let completed = false;
    try {
      await Promise.all(Array.from({ length: Math.min(3, targets.length) }, () => worker()));
      completed = true;
    } catch {
      // Kegagalan di luar per-model (worker sudah menangkap error tiap
      // model): ringkasan parsial tetap dilaporkan di finally di bawah.
    } finally {
      setTestingAllModels(false);
      // Scan selesai: tanda hasil semua target mulai hitung mundur TTL,
      // lalu hilang sendiri (tidak menempel di kartu).
      targets.forEach((modelId) => scheduleModelTestExpiry(modelId));
      // Fase A — ringkasan eksplisit berhasil/gagal (tally ala OmniRoute,
      // lihat testAllSummary): toast popup langsung + notifikasi server
      // persisten (badge lonceng, lintas origin/perangkat). Di finally
      // supaya batch yang gagal/terputus tetap dapat ringkasan parsial,
      // bukan hilang tanpa kabar.
      if (targets.length > 0) {
        const summary = testAllSummary({
          succeeded,
          failed,
          inconclusive,
          total: targets.length,
          partial: !completed,
        });
        const title = `Uji semua model ${providerInfo?.name || providerId}`;
        useNotificationStore.getState().addNotification({
          type: summary.kind,
          title,
          message: summary.message,
          duration: 8000,
        });
        void useInboxNotificationStore.getState().pushServer({
          title,
          message: summary.message,
          kind: summary.kind,
          href: `/dashboard/providers/${encodeURIComponent(providerId)}`,
          provider: providerId,
        });
      }
    }
  };

  const renderModelsSection = () => {
    if (isCompatible) {
      return (
        <CompatibleModelsSection
          providerStorageAlias={providerStorageAlias}
          providerDisplayAlias={providerDisplayAlias}
          modelAliases={modelAliases}
          customModels={customModels}
          copied={copied}
          onCopy={copy}
          onSetAlias={handleSetAlias}
          onDeleteAlias={handleDeleteAlias}
          onAddCustomModel={(modelId) => handleAddCustomModel(modelId, "llm", providerStorageAlias)}
          onDeleteCustomModel={(modelId) => handleDeleteCustomModel(modelId, "llm", providerStorageAlias)}
          connections={connections}
          isAnthropic={isAnthropicCompatible}
          onDeleteAllModels={handleDeleteAllModels}
          isModelDisabled={isModelDisabled}
          onToggleDisabled={(modelId, disabled) =>
            disabled ? handleDisableModel(modelId) : handleEnableModel(modelId)}
          orphanDisabled={disabledOrphanEntries(
            disabledByAlias,
            disabledKnownKeys,
            customModels
              .filter((entry) => entry.providerAlias === providerStorageAlias
                && (entry.kind || entry.type || "llm") === "llm")
              .map((entry) => entry.id),
          )}
          onEnableModel={handleEnableModel}
          onEnableAll={handleEnableAll}
          canEnableAll={disabledStoredKeys.length > 0}
          disabledError={disabledError}
          disabledNotice={disabledNotice}
        />
      );
    }
    // Combine hardcoded models with Kilo free models (deduplicated).
    // Exclude non-llm models (embedding, tts, etc.) — dedicated media pages.
    const allModels = [
      ...models,
      ...kiloFreeModels.filter((fm) => !models.some((m) => m.id === fm.id)),
    ].filter((m) => { const k = getModelKind(m); return !k || k === "llm"; });
    const disabledSet = { has: (id) => isModelDisabled(id) };
    const customModelRows = getProviderCustomModelRows({
      customModels,
      modelAliases,
      providerAlias: providerStorageAlias,
      builtInModels: models,
      type: "llm",
    });
    const customById = new Map(
      customModels
        .filter((entry) => entry.providerAlias === providerStorageAlias && (entry.kind || entry.type || "llm") === "llm")
        .map((entry) => [entry.id, entry])
    );
    const isLiveCatalog = LIVE_MODEL_CATALOG_PROVIDERS.has(providerId) && liveModels.length > 0;
    const modelQueryText = modelQuery.trim().toLowerCase();
    const matchModelQuery = (m) =>
      !modelQueryText ||
      String(m.id || "").toLowerCase().includes(modelQueryText) ||
      String(m.name || "").toLowerCase().includes(modelQueryText);
    const isModelFree = (m) =>
      m.isFree === true || pricingByModelId[m.id]?.isFree === true;
    const matchPrice = (m) =>
      modelPriceFilter === "all" ? true : modelPriceFilter === "free" ? isModelFree(m) : !isModelFree(m);
    const matchVisibility = (m) =>
      modelVisibility === "all"
        ? true
        : modelVisibility === "visible"
          ? !disabledSet.has(m.id)
          : disabledSet.has(m.id);
    const sortFree = (list) =>
      modelFreeFirst
        ? [...list].sort((a, b) => Number(isModelFree(b)) - Number(isModelFree(a)))
        : list;

    const unified = [
      ...customModelRows.map((row) => ({
        id: row.id,
        name: row.name,
        alias: row.alias,
        source: row.source,
        isCustom: true,
        isFree: isModelFree(row),
      })),
      ...allModels
        .filter((m) => !customModelRows.some((row) => row.id === m.id))
        .map((m) => ({
          ...m,
          alias: Object.entries(modelAliases).find(
            ([, full]) => full === `${providerStorageAlias}/${m.id}` || full === `${providerId}/${m.id}`
          )?.[0],
          isCustom: false,
          isFree: isModelFree(m),
        })),
    ];
    const filteredUnified = sortFree(
      unified.filter((m) => matchModelQuery(m) && matchVisibility(m) && matchPrice(m))
    );
    const activeCount = unified.filter((m) => !disabledSet.has(m.id)).length;
    const testTargets = filteredUnified.filter((m) => !disabledSet.has(m.id)).map((m) => m.id);
    const cooldownModelIds = new Set(
      modelAvailability
        .map((entry) => entry?.model || entry?.modelId || entry?.id)
        .filter(Boolean)
        .map((value) => String(value).split("/").slice(1).join("/") || String(value))
    );
    const canImport = connections.some((conn) => conn.isActive !== false);
    const pillClass = (active) =>
      `inline-flex min-h-11 items-center rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
        active
          ? "border-[#FFB59E] bg-[#FFB59E] text-black"
          : "border-border bg-black/[0.02] text-text-main hover:border-primary/40 dark:bg-white/[0.03]"
      }`;

    return (
      <div className="flex flex-col gap-3">
        <button
          type="button"
          onClick={() => runModelSync()}
          disabled={!canImport || modelSyncBusy}
          className="flex h-10 w-full items-center justify-center gap-2 rounded-full border border-border bg-black/[0.02] px-4 text-sm font-medium text-text-main transition-colors hover:bg-black/[0.05] disabled:cursor-not-allowed disabled:opacity-50 dark:bg-white/[0.03] dark:hover:bg-white/[0.06]"
        >
          <span
            className="material-symbols-outlined text-[18px]"
            style={modelSyncBusy ? { animation: "spin 1s linear infinite" } : undefined}
          >
            {modelSyncBusy ? "progress_activity" : "download"}
          </span>
          {modelSyncBusy ? "Importing..." : "Import from /models"}
        </button>
        {!canImport && (
          <p className="text-xs text-text-muted">Add an active connection to import models.</p>
        )}
        <button
          type="button"
          onClick={() => updateModelSyncSetting({ autoFetch: modelSyncSettings.autoFetch !== true })}
          disabled={!canImport}
          aria-pressed={modelSyncSettings.autoFetch === true}
          title="Fetch and import upstream models when this page opens"
          className="flex h-10 w-full items-center justify-center gap-2 rounded-full border border-border bg-black/[0.02] px-4 text-sm font-medium text-text-main transition-colors hover:bg-black/[0.05] disabled:cursor-not-allowed disabled:opacity-50 dark:bg-white/[0.03] dark:hover:bg-white/[0.06]"
        >
          <span className={`material-symbols-outlined text-[20px] ${modelSyncSettings.autoFetch === true ? "text-emerald-500" : "text-text-muted"}`}>
            {modelSyncSettings.autoFetch === true ? "toggle_on" : "toggle_off"}
          </span>
          Auto-fetch upstream models
        </button>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <button
            type="button"
            onClick={() => updateModelSyncSetting({ autoSync: modelSyncSettings.autoSync !== true })}
            disabled={!canImport}
            aria-pressed={modelSyncSettings.autoSync === true}
            title="Automatically refresh the model list every 6 hours using an available account"
            className="flex h-10 items-center justify-center gap-2 rounded-full border border-border bg-black/[0.02] px-3 text-sm font-medium text-text-main transition-colors hover:bg-black/[0.05] disabled:cursor-not-allowed disabled:opacity-50 dark:bg-white/[0.03] dark:hover:bg-white/[0.06]"
          >
            <span className={`material-symbols-outlined text-[20px] ${modelSyncSettings.autoSync === true ? "text-emerald-500" : "text-text-muted"}`}>
              {modelSyncSettings.autoSync === true ? "toggle_on" : "toggle_off"}
            </span>
            Auto Sync
          </button>
          <button
            type="button"
            onClick={handleDeleteAllModels}
            disabled={customModelRows.length === 0}
            className="flex h-10 items-center justify-center gap-2 rounded-full bg-[#F49AC1] px-3 text-sm font-medium text-black transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <span className="material-symbols-outlined text-[18px]">delete_sweep</span>
            Delete All Models
          </button>
        </div>
        {modelSyncMessage && <p className="text-xs text-text-muted">{modelSyncMessage}</p>}

        <div className="relative">
          <span className="material-symbols-outlined pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[18px] text-text-muted">
            search
          </span>
          <input
            value={modelQuery}
            onChange={(e) => setModelQuery(e.target.value)}
            placeholder={translate("Filter models...")}
            aria-label={translate("Filter models...")}
            className="h-10 w-full rounded-full border border-border bg-background pl-10 pr-3 text-sm focus:border-primary focus:outline-none"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {[
            { id: "all", label: "All" },
            { id: "visible", label: "Aktif saja" },
            { id: "hidden", label: "Nonaktif saja" },
          ].map((option) => (
            <button
              key={option.id}
              type="button"
              onClick={() => setModelVisibility(option.id)}
              aria-pressed={modelVisibility === option.id}
              className={pillClass(modelVisibility === option.id)}
            >
              {option.label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {[
            { id: "all", label: "All" },
            { id: "free", label: "Free only" },
            { id: "paid", label: "Paid only" },
          ].map((option) => (
            <button
              key={option.id}
              type="button"
              onClick={() => setModelPriceFilter(option.id)}
              aria-pressed={modelPriceFilter === option.id}
              className={pillClass(modelPriceFilter === option.id)}
            >
              {option.label}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setModelFreeFirst((value) => !value)}
            aria-pressed={modelFreeFirst}
            className={pillClass(modelFreeFirst)}
          >
            <span className="material-symbols-outlined mr-1 align-[-3px] text-[15px]">sort</span>
            Free first
          </button>
        </div>

        <label
          className="flex cursor-pointer items-center gap-2 text-xs text-text-muted"
          title="When enabled, Test all hides non-transient failures from public catalogs such as /v1/models. Single-model tests never auto-hide."
        >
          <input
            type="checkbox"
            checked={modelSyncSettings.autoHideFailed === true}
            onChange={(e) => updateModelSyncSetting({ autoHideFailed: e.target.checked })}
            className="h-4 w-4 rounded border-gray-300 text-primary focus:ring-primary"
          />
          Nonaktifkan otomatis model gagal (blokir routing + listing)
        </label>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => handleTestAllModels(testTargets)}
            disabled={testingAllModels || testTargets.length === 0 || (connections.length === 0 && !isFreeNoAuth)}
            className="inline-flex h-9 items-center gap-1.5 rounded-full border border-border px-3 text-xs font-medium text-text-main transition-colors hover:bg-black/[0.04] disabled:cursor-not-allowed disabled:opacity-50 dark:hover:bg-white/[0.05]"
          >
            <span
              className="material-symbols-outlined text-[16px]"
              style={testingAllModels ? { animation: "spin 1s linear infinite" } : undefined}
            >
              {testingAllModels ? "progress_activity" : "science"}
            </span>
            {testingAllModels && testAllProgress
              ? `Testing ${testAllProgress.done}/${testAllProgress.total}`
              : "Test all models"}
          </button>
          <button
            type="button"
            onClick={() => handleEnableAll()}
            disabled={disabledStoredKeys.length === 0}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-border px-3 text-xs font-medium text-text-main transition-colors hover:bg-black/[0.04] disabled:cursor-not-allowed disabled:opacity-50 dark:hover:bg-white/[0.05]"
          >
            <span className="material-symbols-outlined text-[16px]">visibility</span>
            Aktifkan semua
          </button>
          <button
            type="button"
            onClick={() => handleDisableAll(filteredUnified.filter((m) => !disabledSet.has(m.id)).map((m) => m.id))}
            disabled={filteredUnified.every((m) => disabledSet.has(m.id))}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-border px-3 text-xs font-medium text-text-main transition-colors hover:bg-black/[0.04] disabled:cursor-not-allowed disabled:opacity-50 dark:hover:bg-white/[0.05]"
          >
            <span className="material-symbols-outlined text-[16px]">visibility_off</span>
            Nonaktifkan semua
          </button>
          <span className="ml-auto whitespace-nowrap text-xs text-text-muted">
            {activeCount}/{unified.length} active
          </span>
        </div>

        <p className="text-xs text-text-muted">
          Nonaktifkan model memblokir routing + listing untuk semua koneksi provider ini.
          Untuk memblokir web search/fetch provider ini, nonaktifkan entri kanonik
          <code> search</code> / <code>fetch</code> (tampil sebagai chip di bawah bila sudah nonaktif).
        </p>
        {disabledError && <p role="alert" className="text-xs text-red-500">{disabledError}</p>}
        {disabledNotice && <p role="status" className="text-xs text-emerald-600 dark:text-emerald-400">{disabledNotice}</p>}
        {(() => {
          const orphans = disabledOrphanEntries(
            disabledByAlias, disabledKnownKeys, unified.map((m) => m.id));
          if (!orphans.length) return null;
          return (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs text-text-muted">Nonaktif di luar katalog:</span>
              {orphans.map(({ id, searchFetch }) => (
                <span key={id} className="inline-flex items-center gap-1 rounded-full bg-red-500/10 pl-3 text-xs text-red-600 dark:text-red-400">
                  <code>{id}</code>
                  {searchFetch && <span>search/fetch</span>}
                  <button type="button" aria-label={`Aktifkan ${id}`}
                    onClick={() => handleEnableModel(id)}
                    className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-full">
                    <span className="material-symbols-outlined text-[16px]">visibility</span>
                  </button>
                </span>
              ))}
            </div>
          );
        })()}
        <div className="flex flex-col gap-2">
          {filteredUnified.map((model) => {
            const record =
              persistedModelTests[`${providerStorageAlias}/${model.id}`] ||
              persistedModelTests[`${providerId}/${model.id}`] ||
              null;
            // Hanya hasil tes sesi ini (ber-TTL). Record persisten tidak
            // lagi menurunkan tanda centang/error di kartu — itu yang
            // membuatnya menempel setelah keluar provider/server mati;
            // record tetap tampil sebagai "Last test" di menu gear.
            const status = modelTestResults[model.id];
            const customEntry = customById.get(model.id);
            return (
              <ModelGridCard
                key={`${model.isCustom ? "custom" : "catalog"}-${model.id}`}
                model={model}
                fullModel={`${providerDisplayAlias}/${model.id}`}
                alias={model.alias}
                copied={copied}
                onCopy={copy}
                onSetAlias={(alias) => handleSetAlias(model.id, alias, providerStorageAlias)}
                onDeleteAlias={() => {
                  if (model.isCustom) handleDeleteCustomModel(model.id, "llm", providerStorageAlias);
                  else if (model.alias) handleDeleteAlias(model.alias);
                }}
                testStatus={status}
                testRecord={status ? record : null}
                onTest={connections.length > 0 || isFreeNoAuth ? () => handleTestModel(model.id) : undefined}
                isTesting={testingModelIds.has(model.id)}
                isCustom={model.isCustom}
                isFree={model.isFree}
                isLive={isLiveCatalog || customEntry?.source === "upstream"}
                isHidden={disabledSet.has(model.id)}
                isCooldown={cooldownModelIds.has(model.id)}
                onToggleHidden={(hidden) =>
                  hidden ? handleDisableModel(model.id) : handleEnableModel(model.id)
                }
                onSettings={() =>
                  setModelSettingsTarget({
                    id: model.id,
                    name: model.name || model.id,
                    alias: model.alias || "",
                    isCustom: model.isCustom,
                    isFree: model.isFree,
                    source: customEntry?.source || (model.isCustom ? "manual" : "catalog"),
                    lastSeenAt: customEntry?.lastSeenAt || null,
                    pricing: pricingByModelId[model.id]?.pricing || null,
                    testRecord: record,
                  })
                }
                caps={getCaps(`${providerId}/${model.id}`)}
                thinkingSuffix={resolveThinkingSuffix(model.id)}
              />
            );
          })}
          {filteredUnified.length === 0 && (
            <p className="py-6 text-center text-sm text-text-muted">No models match the current filter.</p>
          )}
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setShowAddCustomModel(true)}
            className="flex items-center justify-center gap-1.5 rounded-lg border border-dashed border-primary/40 px-3 py-2 text-xs text-primary transition-colors hover:border-primary hover:bg-primary/5"
          >
            <span className="material-symbols-outlined text-sm">add</span>
            Add Model
          </button>
          {(providerId === "qoder" || providerId === "qoder-cn") && connections.some((conn) => conn.isActive !== false) && (
            <button
              type="button"
              onClick={handleImportQoderModels}
              disabled={importingQoderModels}
              className="flex items-center justify-center gap-1.5 rounded-lg border border-dashed border-blue-500/40 px-3 py-2 text-xs text-blue-600 transition-colors hover:border-blue-500 hover:bg-blue-500/5 disabled:cursor-not-allowed disabled:opacity-50 dark:text-blue-400"
            >
              <span
                className="material-symbols-outlined text-sm"
                style={importingQoderModels ? { animation: "spin 1s linear infinite" } : undefined}
              >
                {importingQoderModels ? "progress_activity" : "download"}
              </span>
              {importingQoderModels ? translate("Fetching...") : translate("Fetch Qoder Models")}
            </button>
          )}
          {(providerId === "cline" || providerId === "clinepass") && connections.some((conn) => conn.isActive !== false) && (
            <button
              type="button"
              onClick={handleImportClineModels}
              disabled={importingClineModels}
              className="flex items-center justify-center gap-1.5 rounded-lg border border-dashed border-blue-500/40 px-3 py-2 text-xs text-blue-600 transition-colors hover:border-blue-500 hover:bg-blue-500/5 disabled:cursor-not-allowed disabled:opacity-50 dark:text-blue-400"
            >
              <span
                className="material-symbols-outlined text-sm"
                style={importingClineModels ? { animation: "spin 1s linear infinite" } : undefined}
              >
                {importingClineModels ? "progress_activity" : "download"}
              </span>
              {importingClineModels ? translate("Fetching...") : translate("Import from /models")}
            </button>
          )}
        </div>

        {suggestedModels.length > 0 && (() => {
          const addedFullModels = new Set([
            ...Object.values(modelAliases),
            ...customModelRows.map((model) => model.fullModel),
          ]);
          const hardcodedIds = new Set(models.map((m) => m.id));
          const notAdded = suggestedModels.filter(
            (m) => !addedFullModels.has(`${providerStorageAlias}/${m.id}`) && !hardcodedIds.has(m.id)
          );
          if (notAdded.length === 0) return null;
          return (
            <div className="mt-2 w-full">
              <p className="mb-2 text-xs text-text-muted">Suggested free models (≥200k context):</p>
              <div className="flex flex-wrap gap-2">
                {notAdded.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => handleAddCustomModel(m.id, "llm", providerStorageAlias)}
                    className="flex items-center gap-1 rounded-lg border border-black/10 px-2.5 py-1.5 text-xs text-text-muted transition-colors hover:border-primary/40 hover:bg-primary/5 hover:text-primary dark:border-white/10"
                    title={`${m.name} · ${(m.contextLength / 1000).toFixed(0)}k ctx`}
                  >
                    <span className="material-symbols-outlined text-[13px]">add</span>
                    {m.id.split("/").pop()}
                  </button>
                ))}
              </div>
            </div>
          );
        })()}
      </div>
    );
  };

  if (loading) {
    return (
      <div className="flex flex-col gap-8">
        <CardSkeleton />
        <CardSkeleton />
      </div>
    );
}

  if (!providerInfo) {
    return (
      <div className="text-center py-20">
        <p className="text-text-muted">Provider not found</p>
        <Link href="/dashboard/providers" className="text-primary mt-4 inline-block">
          Back to Providers
        </Link>
      </div>
    );
  }

  // Determine icon path: OpenAI Compatible providers use specialized icons
  const getHeaderIconPath = () => {
    if (isOpenAICompatible && providerInfo.apiType) {
      return providerInfo.apiType === "responses" ? "/providers/oai-r.png" : "/providers/oai-cc.png";
    }
    if (isAnthropicCompatible) {
      return "/providers/anthropic-m.png";
    }
    return getProviderIconSrc(providerInfo.id);
  };

  return (
    <div className="flex min-w-0 flex-col gap-4 px-1 sm:px-0">
      {/* Header */}
      <div className="min-w-0">
        <nav aria-label="Breadcrumb" className="mb-2 flex flex-wrap items-center gap-1 text-xs text-text-muted">
          <Link href="/dashboard" className="hover:text-primary">Dashboard</Link>
          <span className="material-symbols-outlined text-[14px]">chevron_right</span>
          <Link href="/dashboard/providers" className="hover:text-primary">Providers</Link>
          <span className="material-symbols-outlined text-[14px]">chevron_right</span>
          <span className="text-text-main">{providerInfo.name}</span>
        </nav>
        <Link
          href="/dashboard/providers"
          className="mb-4 inline-flex items-center gap-1 text-sm text-text-muted transition-colors hover:text-primary"
        >
          <span className="material-symbols-outlined text-lg">arrow_back</span>
          Back to Providers
        </Link>
        <div className="flex min-w-0 items-center gap-3 sm:gap-4">
          <div
            className="flex size-12 shrink-0 items-center justify-center rounded-lg"
            style={{ backgroundColor: `${providerInfo.color}15` }}
          >
            {headerImgError || !getHeaderIconPath() ? (
              <span className="text-sm font-bold" style={{ color: providerInfo.color }}>
                {providerInfo.textIcon || providerInfo.id.slice(0, 2).toUpperCase()}
              </span>
            ) : (
              <Image
                src={getHeaderIconPath()}
                alt={providerInfo.name}
                width={48}
                height={48}
                className="max-h-12 max-w-12 rounded-lg object-contain"
                sizes="48px"
                onError={() => {
                  markProviderIconMissing(providerInfo.id);
                  setHeaderImgError(true);
                }}
              loading="lazy"
              decoding="async"
              />
            )}
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-3 flex-wrap">
              <h1 className="truncate text-2xl font-semibold tracking-tight sm:text-3xl">{providerInfo.name}</h1>
              {(providerInfo.notice?.apiKeyUrl || providerInfo.notice?.signupUrl || providerInfo.website) && (
                <a
                  href={providerInfo.notice?.apiKeyUrl || providerInfo.notice?.signupUrl || providerInfo.website}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs text-primary hover:underline inline-flex items-center gap-1"
                >
                  <span className="material-symbols-outlined text-sm">open_in_new</span>
                  {providerInfo.notice?.apiKeyUrl ? "Get API Key" : "Sign up / Learn more"}
                </a>
              )}
            </div>
            <p className="text-text-muted">
              {connections.length} {connections.length === 1 ? "connection" : "connections"}
            </p>
            {/* Persona inline per provider (semua model provider ini) */}
            <div className="mt-1.5">
              <PersonaInlineControl scope="provider" bindingKey={providerId} />
            </div>
          </div>
        </div>
      </div>

      {allowlistProviderSummary && allowlistProviderSummary.explicit > 0 && (
        <p role="status" className="text-xs text-text-muted">{allowlistProviderSummary.label}</p>
      )}
      {enabledCurationWarning && (
        <div className="flex items-start gap-2 rounded-lg border border-amber-700/40 bg-amber-950/40 px-3 py-2.5 dark:bg-[#2b1d0e]">
          <span className="material-symbols-outlined mt-0.5 shrink-0 text-[16px] text-amber-500">warning</span>
          <p className="text-xs leading-relaxed text-amber-800 dark:text-amber-200">{enabledCurationWarning}</p>
        </div>
      )}

      {providerInfo.deprecated && !isTosAvoid && (
        <div className="flex items-start gap-2 rounded-lg border border-amber-700/40 bg-amber-950/40 px-3 py-2.5 dark:bg-[#2b1d0e]">
          <span className="material-symbols-outlined mt-0.5 shrink-0 text-[16px] text-amber-500">warning</span>
          <p className="text-xs leading-relaxed text-amber-800 dark:text-amber-200">{providerInfo.deprecationNotice}</p>
        </div>
      )}

      {isTosAvoid && isExcludedFromAuto && (
        <div className="rounded-lg border border-amber-700/40 bg-amber-50 px-4 py-3 dark:bg-[#2b1d0e]">
          <div className="flex items-start gap-2">
            <span className="material-symbols-outlined mt-0.5 shrink-0 text-[18px] text-amber-500">gavel</span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-amber-900 dark:text-amber-100">
                This provider is excluded from auto by default
              </p>
              <p className="mt-1 text-xs leading-relaxed text-amber-800 dark:text-amber-200/90">
                Its ToS status is avoid. Connecting an account does not change that policy.
                Review the provider terms before enabling global approval for auto combos.
              </p>
              {providerInfo.deprecationNotice && providerInfo.deprecationNotice !== RISK_NOTICE && (
                <p className="mt-1 text-xs leading-relaxed text-amber-800 dark:text-amber-200/90">
                  {providerInfo.deprecationNotice}
                </p>
              )}
              <Link
                href="/dashboard/combos"
                className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-amber-700 underline hover:no-underline dark:text-amber-300"
              >
                Review auto policy
                <span className="material-symbols-outlined text-[14px]">open_in_new</span>
              </Link>
            </div>
          </div>
        </div>
      )}

      {/* Retry pause */}
      <Card padding="sm">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <div className="flex min-w-0 items-start gap-3 sm:flex-1 sm:items-center">
            <div className="flex size-10 shrink-0 items-center justify-center rounded-full bg-amber-500/15 text-amber-500">
              <span className="material-symbols-outlined text-[20px]">timer</span>
            </div>
            <div className="min-w-0 flex-1">
              <h2 className="text-sm font-medium">Retry delay</h2>
              <p className="text-sm text-text-muted">
                How long a connection rests after a rate-limit error when the provider does not say
                when to retry. Automatic uses the built-in backoff; a reset time sent by the
                provider always wins.
              </p>
            </div>
          </div>
          <CompactSelect
            aria-label="Retry delay"
            value={retryDelaySec}
            onChange={(e) => handleRetryDelayChange(e.target.value)}
            className="w-full shrink-0 rounded-lg border border-border bg-background px-2 py-2 text-sm focus:border-primary focus:outline-none sm:w-auto"
          >
            <option value="auto">Automatic</option>
            {[...new Set([15, 30, 60, 120, 300, 600, 1800, 3600, ...(retryDelaySec !== "auto" ? [Number(retryDelaySec)] : [])])]
              .filter((value) => Number.isFinite(value) && value > 0)
              .sort((a, b) => a - b)
              .map((seconds) => (
                <option key={seconds} value={String(seconds)}>
                  {seconds % 3600 === 0 ? `${seconds / 3600}h` : seconds % 60 === 0 ? `${seconds / 60}m` : `${seconds}s`}
                </option>
              ))}
          </CompactSelect>
        </div>
      </Card>

      {providerInfo.notice?.text && !providerInfo.deprecated && (
        <div className="flex flex-col gap-2 rounded-lg border border-blue-500/30 bg-blue-500/10 px-3 py-2 sm:flex-row sm:items-center">
          <span className="material-symbols-outlined text-[16px] text-blue-500 shrink-0">info</span>
          <p className="min-w-0 flex-1 text-xs leading-relaxed text-blue-600 dark:text-blue-400">{providerInfo.notice.text}</p>
          {providerInfo.notice.apiKeyUrl && (
            <a
              href={providerInfo.notice.apiKeyUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex justify-center rounded bg-blue-500 px-2 py-1 text-xs font-medium text-white transition-colors hover:bg-blue-600 sm:py-0.5"
            >
              Get API Key →
            </a>
          )}
        </div>
      )}

      {isCompatible && providerNode && (
        <Card>
          <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0">
              <h2 className="text-lg font-semibold">{isAnthropicCompatible ? "Anthropic Compatible Details" : "OpenAI Compatible Details"}</h2>
              <p className="break-all text-sm text-text-muted">
                {isAnthropicCompatible ? "Messages API" : (providerNode.apiType === "responses" ? "Responses API" : "Chat Completions")} · {(providerNode.baseUrl || "").replace(/\/$/, "")}/
                {isAnthropicCompatible ? "messages" : (providerNode.apiType === "responses" ? "responses" : "chat/completions")}
              </p>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:flex sm:items-center">
              <Button
                size="sm"
                icon="add"
                onClick={() => {
                  setAddConnectionError("");
                  setShowAddApiKeyModal(true);
                }}
                className="w-full sm:w-auto"
              >
                Add API Key
              </Button>
              <Button
                size="sm"
                variant="secondary"
                icon="edit"
                onClick={() => setShowEditNodeModal(true)}
                className="w-full sm:w-auto"
              >
                Edit
              </Button>
              <Button
                size="sm"
                variant="secondary"
                icon="delete"
                onClick={async () => {
                  setConfirmState({
                    title: "Delete Compatible Node",
                    message: `Delete this ${isAnthropicCompatible ? "Anthropic" : "OpenAI"} Compatible node?`,
                    onConfirm: async () => {
                      setConfirmState(null);
                      try {
                        const res = await fetch(`/api/provider-nodes/${providerId}`, { method: "DELETE" });
                        if (res.ok) {
                          router.push("/dashboard/providers");
                        }
                      } catch (error) {
                        console.log("Error deleting provider node:", error);
                      }
                    }
                  });
                }}
                className="w-full sm:w-auto"
              >
                Delete
              </Button>
            </div>
          </div>
        </Card>
      )}

      {/* Connections */}
      {isFreeNoAuth && <NoAuthProxyCard providerId={providerId} />}
      {(!isFreeNoAuth || isOptionalAuth) && (
        <Card>
          <div className="mb-4 flex flex-col gap-3">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <h2 className="text-lg font-semibold">Connections</h2>
              <button
                type="button"
                onClick={() => setShowProviderProxyModal(true)}
                title="Configure the provider-level proxy pool"
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium transition-colors ${
                  providerProxyPoolId !== "__none__" || providerProxyRotate !== "none"
                    ? "bg-amber-500/15 text-amber-600 hover:bg-amber-500/25 dark:text-amber-400"
                    : "bg-black/[0.04] text-text-muted hover:text-text-main dark:bg-white/[0.05]"
                }`}
              >
                <span className="material-symbols-outlined text-[14px]">vpn_lock</span>
                {providerProxyRotate !== "none"
                  ? `Provider Proxy · ${providerProxyRotate}`
                  : providerProxyPoolId !== "__none__"
                    ? proxyPools.find((pool) => pool.id === providerProxyPoolId)?.name || "Provider Proxy"
                    : "Provider Proxy"}
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => handleProxyAssignments("distribute")}
                disabled={connections.length === 0 || proxyAssignmentsBusy}
                className="inline-flex h-9 items-center gap-1.5 rounded-full border border-border px-3 text-xs font-medium text-text-main transition-colors hover:bg-black/[0.04] disabled:cursor-not-allowed disabled:opacity-50 dark:hover:bg-white/[0.05]"
              >
                <span className="material-symbols-outlined text-[16px]">lan</span>
                Distribute Proxies
              </button>
              <button
                type="button"
                onClick={() => handleProxyAssignments("remove")}
                disabled={connections.length === 0 || proxyAssignmentsBusy}
                className="inline-flex h-9 items-center gap-1.5 rounded-full border border-border px-3 text-xs font-medium text-text-main transition-colors hover:bg-black/[0.04] disabled:cursor-not-allowed disabled:opacity-50 dark:hover:bg-white/[0.05]"
              >
                <span className="material-symbols-outlined text-[16px]">link_off</span>
                Remove account proxies
              </button>
              {connections.length > 0 && proxyPools.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowBulkProxyModal(true)}
                  className="inline-flex h-9 items-center gap-1.5 rounded-full border border-border px-3 text-xs font-medium text-text-main transition-colors hover:bg-black/[0.04] dark:hover:bg-white/[0.05]"
                >
                  <span className="material-symbols-outlined text-[16px]">sync_alt</span>
                  Apply Proxy
                </button>
              )}
              {connections.length > 0 && (
                <button
                  type="button"
                  onClick={handleRunOneByOneTest}
                  disabled={oneByOneRunning}
                  className="inline-flex h-9 items-center gap-1.5 rounded-full border border-border px-3 text-xs font-medium text-text-main transition-colors hover:bg-black/[0.04] disabled:opacity-50 dark:hover:bg-white/[0.05]"
                >
                  <span className="material-symbols-outlined text-[16px]">science</span>
                  {oneByOneRunning ? "Testing Connection One-by-One..." : "Test Connection One-by-One"}
                </button>
              )}
              {oneByOneRunning && (
                <button
                  type="button"
                  onClick={handleStopOneByOneTest}
                  disabled={oneByOneStopping}
                  className="inline-flex h-9 items-center gap-1.5 rounded-full border border-border px-3 text-xs font-medium text-text-main disabled:opacity-50"
                >
                  <span className="material-symbols-outlined text-[16px]">stop</span>
                  {oneByOneStopping ? "Stopping..." : "Stop"}
                </button>
              )}
              {selectedConnectionIds.length > 0 && (
                <button
                  type="button"
                  onClick={handleBulkDelete}
                  className="inline-flex h-9 items-center gap-1.5 rounded-full bg-red-500/15 px-3 text-xs font-medium text-red-600 transition-colors hover:bg-red-500/25 dark:text-red-400"
                >
                  <span className="material-symbols-outlined text-[16px]">delete</span>
                  Delete Selected ({selectedConnectionIds.length})
                </button>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-medium text-text-muted">Round Robin</span>
                <Toggle checked={providerStrategy === "round-robin"} onChange={handleRoundRobinToggle} />
                {providerStrategy === "round-robin" && (
                  <label className="flex items-center gap-1.5 text-xs text-text-muted">
                    Sticky:
                    <input
                      type="number"
                      min={1}
                      value={providerStickyLimit}
                      onChange={(e) => handleStickyLimitChange(e.target.value)}
                      placeholder="1"
                      className="w-14 rounded-md border border-border bg-background px-2 py-1 text-xs focus:border-primary focus:outline-none"
                    />
                  </label>
                )}
              </div>
            </div>

            <button
              type="button"
              onClick={triggerAddConnection}
              className="flex h-11 w-full items-center justify-center gap-2 rounded-full bg-[#FFB59E] px-4 text-sm font-semibold text-black transition-opacity hover:opacity-90"
            >
              <span className="material-symbols-outlined text-[20px]">add</span>
              Add
            </button>

            {!isCompatible && (
              <div className="flex flex-wrap gap-2">
                {hasDualAuthModes && (
                  <>
                    <Button size="sm" icon="lock" variant="secondary" onClick={triggerOAuthConnection}>
                      {oauthConnectionLabel}
                    </Button>
                    <Button size="sm" icon="key" variant="secondary" onClick={triggerApiKeyConnection}>
                      {apiKeyConnectionLabel}
                    </Button>
                  </>
                )}
                {WEB_LOGIN_PROVIDERS.has(providerId) && (
                  <WebLoginButton providerId={providerId} onConnected={fetchConnections} />
                )}
                {MCODE_LEASE_PROVIDERS.has(providerId) && (
                  <MinimaxLeaseButton providerId={providerId} onConnected={fetchConnections} />
                )}
                {providerId === "iflow" && (
                  <Button
                    size="sm"
                    icon="cookie"
                    variant="secondary"
                    onClick={() => setShowIFlowCookieModal(true)}
                    title="Add connection using browser cookie"
                  >
                    Cookie
                  </Button>
                )}
                {providerId === "codex" && (
                  <Button size="sm" icon="playlist_add" variant="secondary" onClick={() => setShowBulkImportCodex(true)}>
                    {translate("Bulk Add")}
                  </Button>
                )}
                {providerId === "grok-cli" && (
                  <Button size="sm" icon="playlist_add" variant="secondary" onClick={() => setShowBulkImportGrokCli(true)}>
                    {translate("Bulk Add")}
                  </Button>
                )}
              </div>
            )}

            <p className="rounded-lg bg-black/[0.03] px-3 py-2 text-xs leading-relaxed text-text-muted dark:bg-white/[0.04]">
              Tip: pin an account by sending its connection ID in the{" "}
              <code className="rounded bg-black/10 px-1 py-0.5 font-mono text-[11px] text-text-main dark:bg-white/10">
                x-yurrouter-connection
              </code>{" "}
              request header. Click a connection ID chip to copy it. The pinned account is used
              exclusively while it is available; on cooldown or quota exhaustion the request
              falls back to another account.
            </p>
          </div>

          {oneByOneSummary && (
            <div className="mb-4 rounded-lg border border-black/10 bg-black/[0.02] px-3 py-2 text-xs text-text-muted dark:border-white/10 dark:bg-white/[0.03]">
              <div className="flex flex-wrap items-center gap-3">
                <span>Total: {oneByOneSummary.total}</span>
                <span>Completed: {oneByOneSummary.completed}</span>
                <span>Passed: {oneByOneSummary.passed}</span>
                <span>Failed: {oneByOneSummary.failed}</span>
                {oneByOneSummary.stopped && (
                  <span className="text-amber-600 dark:text-amber-400">Stopped</span>
                )}
                {oneByOneRunning && oneByOneCurrentConnectionId && (
                  <span>
                    Running:{" "}
                    {connections.find((conn) => conn.id === oneByOneCurrentConnectionId)?.name ||
                      oneByOneCurrentConnectionId}
                  </span>
                )}
              </div>
            </div>
          )}

          <div className="flex flex-col gap-2 rounded-t-lg border border-b-0 border-border bg-black/[0.02] px-3 py-2 dark:bg-white/[0.03]">
            <div className="flex w-full flex-wrap items-center gap-2">
              <label className="flex cursor-pointer items-center gap-2 text-sm font-medium text-text-muted">
                <input
                  type="checkbox"
                  checked={allSelected}
                  onChange={toggleSelectAllConnections}
                  className="h-4 w-4 rounded border-gray-300 text-primary focus:ring-primary"
                />
                {selectedConnectionIds.length > 0
                  ? `${selectedConnectionIds.length} selected`
                  : `${filteredConnections.length} ${filteredConnections.length === 1 ? "account" : "accounts"}`}
              </label>
              <div className="relative min-w-[160px] flex-1 sm:max-w-[220px]">
                <span className="material-symbols-outlined pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[16px] text-text-muted">
                  search
                </span>
                <input
                  type="text"
                  value={accountSearch}
                  onChange={(e) => setAccountSearch(e.target.value)}
                  placeholder={translate("Search accounts...")}
                  aria-label={translate("Search accounts...")}
                  className="h-9 w-full rounded-full border border-border bg-background pl-9 pr-3 text-xs focus:border-primary focus:outline-none"
                />
              </div>
            </div>
            <div className="flex flex-wrap gap-2" role="tablist" aria-label="Filter connections">
              {[
                { id: "all", label: "All" },
                { id: "active", label: "Active" },
                { id: "error", label: "Error" },
                { id: "blocked", label: "Blocked" },
                { id: "quota", label: "Credits Exhausted" },
              ].map((filter) => (
                <button
                  key={filter.id}
                  type="button"
                  role="tab"
                  aria-selected={connectionFilter === filter.id}
                  onClick={() => setConnectionFilter(filter.id)}
                  title={
                    filter.id === "quota"
                      ? "Accounts whose last error indicates exhausted quota/credit (402 or quota message). Not live quota — use the Quota button per account."
                      : filter.id === "blocked"
                        ? "Disabled accounts."
                        : undefined
                  }
                  className={`rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
                    connectionFilter === filter.id
                      ? "border-[#FFB59E] bg-[#FFB59E] text-black"
                      : "border-border bg-black/[0.02] text-text-main hover:border-primary/40 dark:bg-white/[0.03]"
                  }`}
                >
                  {filter.label}{" "}
                  <span className={connectionFilter === filter.id ? "text-black/70" : "text-text-muted"}>
                    {connectionFilterCounts[filter.id]}
                  </span>
                </button>
              ))}
            </div>
          </div>
          {connections.length === 0 ? (
            // Item 17 — keadaan kosong: kartu ajakan koneksi pertama.
            // "Hubungkan" mengikuti alur connect bawaan sesuai jenis
            // provider (OAuth bila tersedia, selain itu tambah koneksi
            // biasa); "Kunci API manual" membuka AddApiKeyModal.
            <div className="rounded-b-lg border border-t-0 border-border px-3 py-4">
              <div className="flex flex-col items-center rounded-xl border border-border bg-black/[0.02] px-4 py-8 text-center dark:bg-white/[0.03]">
                <span className="flex h-12 w-12 items-center justify-center rounded-xl border border-border bg-background">
                  <span className="material-symbols-outlined text-[24px] text-text-muted">
                    lock
                  </span>
                </span>
                <p className="mt-4 text-xl font-semibold text-text-main">
                  Belum ada koneksi
                </p>
                <p className="mt-1 text-sm text-text-muted">
                  Tambahkan koneksi pertama Anda untuk memulai
                </p>
                <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={isOAuth ? triggerOAuthConnection : triggerAddConnection}
                    className="inline-flex h-11 items-center justify-center gap-2 rounded-full bg-[#FFB59E] px-5 text-sm font-semibold text-black transition-opacity hover:opacity-90"
                  >
                    <span className="material-symbols-outlined text-[18px]">open_in_new</span>
                    Hubungkan
                  </button>
                  <button
                    type="button"
                    onClick={triggerApiKeyConnection}
                    className="inline-flex h-11 items-center justify-center gap-2 rounded-full border border-border px-5 text-sm font-medium text-text-main transition-colors hover:bg-black/[0.04] dark:hover:bg-white/[0.05]"
                  >
                    <span className="material-symbols-outlined text-[18px]">add</span>
                    Kunci API manual
                  </button>
                </div>
                {hasDualAuthModes && (
                  <p className="mt-3 text-xs text-text-muted">
                    Hubungkan lewat {oauthConnectionLabel}, atau masukkan {apiKeyConnectionLabel} secara manual.
                  </p>
                )}
              </div>
            </div>
          ) : (
            connectionsList
          )}
        </Card>
      )}

      {/* Per-provider user overrides (custom headers / connect timeout) */}
      <CustomConfigCard providerId={providerId} />

      {/* Models */}
      <Card>
        <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex w-full flex-col items-start gap-2 sm:w-auto sm:flex-row sm:items-center sm:gap-3">
            <h2 className="text-lg font-semibold">
              {"Available Models"}
            </h2>
            {providerThinkingLevels && (
              <CompactSelect
                value={thinkingMode}
                onChange={(e) => handleThinkingModeChange(e.target.value)}
                title="Appends (level) suffix to copied model names"
                className="w-full rounded-md border border-border bg-background px-2 py-1 text-xs focus:border-primary focus:outline-none sm:w-auto"
              >
                {providerThinkingLevels.map((opt) => (
                  <option key={opt} value={opt}>{`Thinking: ${opt.charAt(0).toUpperCase() + opt.slice(1)}`}</option>
                ))}
              </CompactSelect>
            )}
          </div>
        </div>
        {!!modelsTestError && (
          <div className="mb-3">
            <p className="text-xs text-red-500 break-words">{modelsTestError}</p>
            {/RegionError|hosted in China|regionNotAllowed/i.test(modelsTestError) && (() => {
              const str = typeof modelsTestError === "string" ? modelsTestError : JSON.stringify(modelsTestError);
              const linkMatch = str.match(/https:\/\/opencode\.ai\/workspace\/[^\s"')]+/);
              const wrkMatch = str.match(/wrk_[0-9A-Za-z]+/);
              const targetUrl = linkMatch
                ? (linkMatch[0].endsWith("/go") ? linkMatch[0] : `${linkMatch[0]}/go`)
                : wrkMatch
                  ? `https://opencode.ai/workspace/${wrkMatch[0]}/go`
                  : "https://opencode.ai";

              return (
                <div className="mt-1.5">
                  <a
                    href={targetUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 rounded-md bg-amber-500/10 px-2 py-0.5 text-xs font-medium text-amber-600 hover:bg-amber-500/20 dark:text-amber-400 transition-colors"
                  >
                    <span>Allow China-hosted models</span>
                    <span className="material-symbols-outlined text-[13px]">open_in_new</span>
                  </a>
                </div>
              );
            })()}
          </div>
        )}
        {providerId === "zed" && !!liveModelsError && (
          <p className="text-xs text-red-500 mb-3 break-words">{liveModelsError}</p>
        )}
        {renderModelsSection()}
      </Card>

      <Modal
        isOpen={showProviderProxyModal}
        onClose={() => setShowProviderProxyModal(false)}
        title="Provider Proxy"
      >
        <div className="flex flex-col gap-4">
          <p className="text-sm text-text-muted">
            Applies to accounts without their own proxy pool. An account set to None (direct)
            always stays direct.
          </p>
          <Select
            label="Proxy Pool"
            value={providerProxyPoolId}
            onChange={(e) => setProviderProxyPoolId(e.target.value)}
            disabled={providerProxyRotate !== "none"}
            options={[
              { value: "__none__", label: "None (direct)" },
              ...proxyPools.map((pool) => ({
                value: pool.id,
                label: `${pool.name}${pool.isActive === false ? " (inactive)" : ""}`,
              })),
            ]}
            hint={
              providerProxyRotate !== "none"
                ? "Pool selector is ignored while rotation is active — all active pools are used."
                : undefined
            }
          />
          <Select
            label="Rotation Strategy"
            value={providerProxyRotate}
            onChange={(e) => setProviderProxyRotate(e.target.value)}
            options={[
              { value: "none", label: "None (single pool)" },
              { value: "round-robin", label: "Round-robin" },
              { value: "random", label: "Random" },
            ]}
          />
          <div className="flex gap-2">
            <Button onClick={handleSaveProviderProxy} fullWidth>
              Save
            </Button>
            <Button variant="ghost" onClick={() => setShowProviderProxyModal(false)} fullWidth>
              Cancel
            </Button>
          </div>
        </div>
      </Modal>

      <Modal
        isOpen={!!modelSettingsTarget}
        onClose={() => setModelSettingsTarget(null)}
        title="Model settings"
      >
        {modelSettingsTarget && (
          <div className="flex flex-col gap-3 text-sm">
            <code className="break-all rounded-lg bg-black/[0.04] px-3 py-2 font-mono text-xs dark:bg-white/[0.05]">
              {providerDisplayAlias}/{modelSettingsTarget.id}
            </code>
            <div className="grid grid-cols-[110px_1fr] gap-x-3 gap-y-2 text-xs">
              <span className="text-text-muted">Name</span>
              <span>{modelSettingsTarget.name}</span>
              <span className="text-text-muted">Endpoint</span>
              <span>chat · Assumed</span>
              <span className="text-text-muted">Source</span>
              <span>{modelSettingsTarget.source}</span>
              <span className="text-text-muted">Price</span>
              <span>
                {modelSettingsTarget.isFree
                  ? "Free"
                  : modelSettingsTarget.pricing
                    ? `input $${modelSettingsTarget.pricing.input ?? 0} / output $${modelSettingsTarget.pricing.output ?? 0} per 1M`
                    : "Unknown"}
              </span>
              {modelSettingsTarget.lastSeenAt && (
                <>
                  <span className="text-text-muted">Last seen</span>
                  <span>{new Date(modelSettingsTarget.lastSeenAt).toLocaleString()}</span>
                </>
              )}
              {modelSettingsTarget.testRecord && (
                <>
                  <span className="text-text-muted">Last test</span>
                  <span>
                    {modelSettingsTarget.testRecord.ok ? "OK" : modelSettingsTarget.testRecord.error || "Error"}
                    {typeof modelSettingsTarget.testRecord.latencyMs === "number"
                      ? ` · ${modelSettingsTarget.testRecord.latencyMs}ms`
                      : ""}
                  </span>
                </>
              )}
            </div>
            <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
              Alias
              <input
                value={modelSettingsTarget.alias}
                onChange={(e) =>
                  setModelSettingsTarget((prev) => ({ ...prev, alias: e.target.value }))
                }
                placeholder="alias name"
                className="rounded-lg border border-border bg-background px-3 py-2 text-sm text-text-main focus:border-primary focus:outline-none"
              />
            </label>
            {/* Persona inline per model (lewat menu gear kartu model) */}
            <PersonaInlineControl
              scope="model"
              bindingKey={`${providerId}/${modelSettingsTarget.id}`}
              variant="row"
            />
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                onClick={async () => {
                  const alias = modelSettingsTarget.alias.trim();
                  if (alias) await handleSetAlias(modelSettingsTarget.id, alias, providerStorageAlias);
                  else if (!modelSettingsTarget.isCustom) {
                    const existing = Object.entries(modelAliases).find(
                      ([, full]) => full === `${providerStorageAlias}/${modelSettingsTarget.id}`
                    )?.[0];
                    if (existing) await handleDeleteAlias(existing);
                  }
                  setModelSettingsTarget(null);
                }}
              >
                Save alias
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  const hidden = isModelDisabled(modelSettingsTarget.id);
                  if (hidden) handleEnableModel(modelSettingsTarget.id);
                  else handleDisableModel(modelSettingsTarget.id);
                  setModelSettingsTarget(null);
                }}
              >
                {isModelDisabled(modelSettingsTarget.id) ? "Aktifkan model" : "Nonaktifkan model (blokir routing + listing)"}
              </Button>
              {modelSettingsTarget.isCustom && (
                <Button
                  size="sm"
                  variant="danger"
                  onClick={() => {
                    handleDeleteCustomModel(modelSettingsTarget.id, "llm", providerStorageAlias);
                    setModelSettingsTarget(null);
                  }}
                >
                  Delete imported model
                </Button>
              )}
            </div>
          </div>
        )}
      </Modal>

      {bulkActionModal}

      {/* Modals */}
      {providerId === "kiro" ? (
        <KiroOAuthWrapper
          isOpen={showOAuthModal}
          providerInfo={providerInfo}
          onSuccess={handleOAuthSuccess}
          onClose={() => setShowOAuthModal(false)}
        />
      ) : providerId === "cursor" ? (
        <CursorAuthModal
          isOpen={showOAuthModal}
          onSuccess={handleOAuthSuccess}
          onClose={() => setShowOAuthModal(false)}
        />
      ) : providerId === "zed" ? (
        <ZedAuthModal
          isOpen={showOAuthModal}
          providerInfo={providerInfo}
          onSuccess={handleOAuthSuccess}
          onClose={() => setShowOAuthModal(false)}
        />
      ) : providerId === "gitlab" ? (
        <GitLabAuthModal
          isOpen={showOAuthModal}
          providerInfo={providerInfo}
          onSuccess={handleOAuthSuccess}
          onClose={() => setShowOAuthModal(false)}
        />
      ) : (
        <OAuthModal
          isOpen={showOAuthModal}
          provider={providerId}
          providerInfo={providerInfo}
          onSuccess={handleOAuthSuccess}
          onClose={() => setShowOAuthModal(false)}
        />
      )}

      {/* Xiaomi Desktop: auto-import local credentials modal */}
      <XiaomiMimoAuthModal
        isOpen={showXiaomiMimoModal}
        onSuccess={handleOAuthSuccess}
        onClose={() => setShowXiaomiMimoModal(false)}
      />
      {providerId === "iflow" && (
        <IFlowCookieModal
          isOpen={showIFlowCookieModal}
          onSuccess={handleIFlowCookieSuccess}
          onClose={() => setShowIFlowCookieModal(false)}
        />
      )}
      <AddApiKeyModal
        isOpen={showAddApiKeyModal}
        provider={providerId}
        providerName={providerInfo.name}
        isCompatible={isCompatible}
        isAnthropic={isAnthropicCompatible}
        authType={providerInfo?.authType}
        authHint={providerInfo?.authHint}
        website={providerInfo?.website}
        proxyPools={proxyPools}
        error={addConnectionError}
        warning={addConnectionWarning}
        existingNames={connections.map((c) => c.name).filter(Boolean)}
        onSave={handleSaveApiKey}
        onBulkDone={fetchConnections}
        onClose={() => {
          setAddConnectionError("");
          setAddConnectionWarning("");
          setShowAddApiKeyModal(false);
        }}
      />
      <EditConnectionModal
        isOpen={showEditModal}
        connection={selectedConnection}
        proxyPools={proxyPools}
        onSave={handleUpdateConnection}
        onClose={() => setShowEditModal(false)}
      />
      {isCompatible && (
        <EditCompatibleNodeModal
          isOpen={showEditNodeModal}
          node={providerNode}
          onSave={handleUpdateNode}
          onClose={() => setShowEditNodeModal(false)}
          isAnthropic={isAnthropicCompatible}
        />
      )}
      {!isCompatible && (
        <AddCustomModelModal
          isOpen={showAddCustomModel}
          providerAlias={providerStorageAlias}
          providerDisplayAlias={providerDisplayAlias}
          onSave={async (modelId, type, caps, transport) => {
            await handleAddCustomModel(modelId, type, providerStorageAlias, caps, transport);
            setShowAddCustomModel(false);
          }}
          onClose={() => setShowAddCustomModel(false)}
        />
      )}

      {providerId === "codex" && (
        <BulkImportCodexModal
          isOpen={showBulkImportCodex}
          onClose={() => setShowBulkImportCodex(false)}
          onSuccess={fetchConnections}
        />
      )}

      {providerId === "grok-cli" && (
        <BulkImportGrokCliModal
          isOpen={showBulkImportGrokCli}
          onClose={() => setShowBulkImportGrokCli(false)}
          onSuccess={fetchConnections}
        />
      )}

      {scheduleConnection && (
        <AutoPingScheduleModal
          isOpen={!!scheduleConnection}
          onClose={() => setScheduleConnection(null)}
          connection={scheduleConnection}
          reactive={autoPing.connections[scheduleConnection.id] === true}
          schedule={autoPing.schedules?.[scheduleConnection.id] || null}
          onSave={(result) => handleSaveAutoPing(scheduleConnection.id, result)}
        />
      )}

      {/* AG Risk Confirmation Modal */}
      <ConfirmModal
        isOpen={showAgRiskModal}
        onClose={() => setShowAgRiskModal(false)}
        onConfirm={handleAgRiskConfirm}
        title="Risk Notice"
        message={providerInfo?.deprecationNotice}
        confirmText="I Understand, Continue"
        cancelText="Cancel"
        variant="danger"
      />

      {/* Confirm Modal */}
      <ConfirmModal
        isOpen={!!confirmState}
        onClose={() => setConfirmState(null)}
        onConfirm={confirmState?.onConfirm}
        title={confirmState?.title || "Confirm"}
        message={confirmState?.message}
        variant="danger"
      />
    </div>
  );
}
