"use client";

import { useState, useEffect, useMemo } from "react";
import PropTypes from "prop-types";
import Card from "@/shared/components/Card";
import { CardSkeleton } from "@/shared/components/Loading";
import Badge from "@/shared/components/Badge";
import Button from "@/shared/components/Button";
import Toggle from "@/shared/components/Toggle";
import ProviderIcon from "@/shared/components/ProviderIcon";
import { getProviderIconSrc } from "@/shared/utils/providerIcon";
import useProviderStore from "@/store/providerStore";
import {
  OPENAI_COMPATIBLE_PREFIX,
  ANTHROPIC_COMPATIBLE_PREFIX,
  MEDIA_PROVIDER_KINDS,
} from "@/shared/constants/providerMeta";
import Link from "next/link";
import { getErrorCode, getRelativeTime } from "@/shared/utils";
import { useNotificationStore } from "@/store/notificationStore";
import { useHeaderSearchStore } from "@/store/headerSearchStore";
import ModelAvailabilityBadge from "./components/ModelAvailabilityBadge";
import AddCompatibleModal from "./components/AddCompatibleModal";
import { STATUS_FILTER_OPTIONS, matchesStatusFilter } from "./utils";

function getStatusDisplay(connected, error, errorCode) {
  const parts = [];
  if (connected > 0) {
    parts.push(
      <Badge key="connected" variant="success" size="sm" dot>
        {connected} Connected
      </Badge>,
    );
  }
  if (error > 0) {
    const errText = errorCode
      ? `${error} Error (${errorCode})`
      : `${error} Error`;
    parts.push(
      <Badge key="error" variant="error" size="sm" dot>
        {errText}
      </Badge>,
    );
  }
  if (parts.length === 0) {
    return <span className="text-text-muted">No connections</span>;
  }
  return parts;
}

function getConnectionErrorTag(connection) {
  if (!connection) return null;

  const explicitType = connection.lastErrorType;
  if (explicitType === "runtime_error") return "RUNTIME";
  if (
    explicitType === "upstream_auth_error" ||
    explicitType === "auth_missing" ||
    explicitType === "token_refresh_failed" ||
    explicitType === "token_expired"
  )
    return "AUTH";
  if (explicitType === "upstream_rate_limited") return "429";
  if (explicitType === "upstream_unavailable") return "5XX";
  if (explicitType === "network_error") return "NET";

  const numericCode = Number(connection.errorCode);
  if (Number.isFinite(numericCode) && numericCode >= 400)
    return String(numericCode);

  const fromMessage = getErrorCode(connection.lastError);
  if (fromMessage === "401" || fromMessage === "403") return "AUTH";
  if (fromMessage && fromMessage !== "ERR") return fromMessage;

  const msg = (connection.lastError || "").toLowerCase();
  if (
    msg.includes("runtime") ||
    msg.includes("not runnable") ||
    msg.includes("not installed")
  )
    return "RUNTIME";
  if (
    msg.includes("invalid api key") ||
    msg.includes("token invalid") ||
    msg.includes("revoked") ||
    msg.includes("unauthorized")
  )
    return "AUTH";

  return "ERR";
}

const APIKEY_INITIAL_VISIBLE = 20;

// Media kind order for the Media section (Fase B item 10): task order
// Image, Video, Music, TTS, STT, Embedding, then the rest.
const MEDIA_SECTION_KIND_ORDER = [
  "image", "video", "music", "tts", "stt", "embedding",
  "webSearch", "webFetch", "imageToText", "systemone",
];

const MEDIA_KIND_LABELS = Object.fromEntries(
  MEDIA_PROVIDER_KINDS.map((k) => [k.id, k.label]),
);

// Category chips (Fase B item 10): one source of truth for the filter bar.
// Each chip is a predicate over the slim catalog entry (+ connections).
// Counts are computed client-side from catalog + connections — no API change.
const CATEGORY_CHIP_DEFS = [
  { id: "all", label: "Semua" },
  { id: "oauth", label: "OAuth" },
  { id: "apikey", label: "Kunci API" },
  { id: "freeTier", label: "Tingkat Gratis" },
  { id: "free", label: "Gratis" },
  { id: "webCookie", label: "Kue Web" },
  { id: "noAuth", label: "Tanpa Autentikasi" },
  { id: "compatible", label: "Proxy Upstream" },
  { id: "local", label: "Lokal" },
  { id: "audio", label: "Audio" },
  { id: "media", label: "Media" },
  { id: "freeLLMAPI", label: "FreeLLMAPI" },
];

const AUDIO_KINDS = new Set(["tts", "stt", "music"]);

export default function ProvidersPage() {
  const [connections, setConnections] = useState([]);
  const [providerNodes, setProviderNodes] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showAllApikey, setShowAllApikey] = useState(false);
  const [showAddCompatibleModal, setShowAddCompatibleModal] = useState(false);
  const [showAddAnthropicCompatibleModal, setShowAddAnthropicCompatibleModal] =
    useState(false);
  const [testingMode, setTestingMode] = useState(null);
  const [testResults, setTestResults] = useState(null);
  const [statusFilter, setStatusFilter] = useState("all");
  // Fase B item 10: active category chip ("all" = grouped sections view).
  const [categoryFilter, setCategoryFilter] = useState("all");
  // Fase B item 10: FreeLLMAPI provider rollup (distinct providers +
  // model counts) from GET /api/free-pool/catalog?summary=1 — the full
  // catalog (~220KB) is too heavy for a chip count.
  const [freePoolSummary, setFreePoolSummary] = useState(null);
  // Fase B item 13: provider ids whose MODEL list matches the search
  // query (server-side, GET /api/providers/search-by-model). null = no
  // model search in effect (query too short / cleared).
  const [modelMatchIds, setModelMatchIds] = useState(null);
  // Fase B item 15: All / Configured / Compact tabs. Persisted in
  // localStorage (same pattern as other dashboard prefs in this repo).
  const [viewTab, setViewTab] = useState(() => {
    if (typeof window === "undefined") return "all";
    const saved = window.localStorage.getItem("yurrouter.providers.viewTab");
    return saved === "configured" || saved === "compact" ? saved : "all";
  });

  const handleViewTabChange = (tab) => {
    setViewTab(tab);
    if (typeof window !== "undefined") {
      window.localStorage.setItem("yurrouter.providers.viewTab", tab);
    }
  };
  const notify = useNotificationStore();
  const searchQuery = useHeaderSearchStore((s) => s.query);
  const registerSearch = useHeaderSearchStore((s) => s.register);
  const unregisterSearch = useHeaderSearchStore((s) => s.unregister);
  const catalog = useProviderStore((state) => state.catalog);
  const fetchCatalog = useProviderStore((state) => state.fetchCatalog);

  // Category maps built from the fetched slim catalog (GET
  // /api/providers?catalog=1). Perf (1 Des 2026): these used to come from
  // the bundled registry constants (FREE_PROVIDERS, OAUTH_PROVIDERS, ...),
  // which dragged the whole 1.4MB open-sse registry into the client
  // bundle. Same shape ({ [id]: entry }) so the derivations below are
  // unchanged; empty until the catalog loads (covered by `loading`).
  const { OAUTH_PROVIDERS, FREE_PROVIDERS, FREE_TIER_PROVIDERS, APIKEY_PROVIDERS, WEB_COOKIE_PROVIDERS } = useMemo(() => {
    const maps = { oauth: {}, free: {}, freeTier: {}, apikey: {}, webCookie: {} };
    for (const p of catalog) {
      if (maps[p.category]) maps[p.category][p.id] = p;
    }
    return {
      OAUTH_PROVIDERS: maps.oauth,
      FREE_PROVIDERS: maps.free,
      FREE_TIER_PROVIDERS: maps.freeTier,
      APIKEY_PROVIDERS: maps.apikey,
      WEB_COOKIE_PROVIDERS: maps.webCookie,
    };
  }, [catalog]);

  useEffect(() => {
    registerSearch("Search providers...");
    return () => unregisterSearch();
  }, [registerSearch, unregisterSearch]);

  // Fase B item 10 — category chips with configured/total counts.
  // "Configured" = provider has >= 1 stored connection (any authType).
  // Media-only providers live in their own section (grouped view) and are
  // matched by capability in the flat filtered view.
  const configuredProviderIds = useMemo(() => {
    const set = new Set();
    for (const c of connections) if (c.provider) set.add(c.provider);
    return set;
  }, [connections]);

  const visibleCatalog = useMemo(
    () => catalog.filter((p) => !p.hidden),
    [catalog],
  );

  const categoryChips = useMemo(() => {
    const countSet = (pred) => {
      let total = 0;
      let configured = 0;
      for (const p of visibleCatalog) {
        if (!pred(p)) continue;
        total += 1;
        if (configuredProviderIds.has(p.id)) configured += 1;
      }
      return { total, configured };
    };
    const compatibleConfigured = providerNodes.filter((n) =>
      configuredProviderIds.has(n.id),
    ).length;
    const freePoolConfigured = (freePoolSummary || []).filter(
      (p) => p.active > 0,
    ).length;
    return CATEGORY_CHIP_DEFS.map((def) => {
      switch (def.id) {
        case "all":
          return {
            ...def,
            total: visibleCatalog.length + providerNodes.length,
            configured:
              [...configuredProviderIds].filter((id) =>
                visibleCatalog.some((p) => p.id === id),
              ).length + compatibleConfigured,
          };
        case "oauth":
        case "apikey":
        case "freeTier":
        case "free":
        case "webCookie":
          return { ...def, ...countSet((p) => p.category === def.id) };
        case "noAuth":
          return { ...def, ...countSet((p) => p.noAuth === true) };
        case "local":
          return { ...def, ...countSet((p) => p.isLocal === true) };
        case "audio":
          return {
            ...def,
            ...countSet((p) =>
              (p.serviceKinds || []).some((k) => AUDIO_KINDS.has(k)),
            ),
          };
        case "media":
          return {
            ...def,
            ...countSet((p) =>
              (p.serviceKinds || []).some((k) => k !== "llm"),
            ),
          };
        case "compatible":
          return {
            ...def,
            total: providerNodes.length,
            configured: compatibleConfigured,
          };
        case "freeLLMAPI":
          return {
            ...def,
            total: (freePoolSummary || []).length,
            configured: freePoolConfigured,
          };
        default:
          return { ...def, total: 0, configured: 0 };
      }
    });
  }, [visibleCatalog, configuredProviderIds, providerNodes, freePoolSummary]);

  // Does a catalog entry belong to the active category chip?
  const matchesCategory = (info, kind = "registry") => {
    if (categoryFilter === "all") return true;
    if (kind === "compatible") return categoryFilter === "compatible";
    if (kind === "freellmapi") return categoryFilter === "freeLLMAPI";
    const kinds = info.serviceKinds || ["llm"];
    switch (categoryFilter) {
      case "oauth":
      case "apikey":
      case "freeTier":
      case "free":
      case "webCookie":
        return info.category === categoryFilter;
      case "noAuth":
        return info.noAuth === true;
      case "local":
        return info.isLocal === true;
      case "audio":
        return kinds.some((k) => AUDIO_KINDS.has(k));
      case "media":
        return kinds.some((k) => k !== "llm");
      default:
        return true;
    }
  };

  // Media-only providers (no llm kind) for the Media section, grouped by
  // primary kind. LLM providers with a media kind stay in their LLM
  // section — they are reachable via the Media/Audio chips in flat view.
  const mediaGroups = useMemo(() => {
    const groups = new Map();
    for (const p of visibleCatalog) {
      const kinds = (p.serviceKinds || []).filter((k) => k !== "llm");
      if (kinds.length === 0) continue;
      if ((p.serviceKinds || []).includes("llm")) continue;
      const primary =
        MEDIA_SECTION_KIND_ORDER.find((k) => kinds.includes(k)) || kinds[0];
      if (!groups.has(primary)) groups.set(primary, []);
      groups.get(primary).push({ ...p, mediaKinds: kinds });
    }
    return MEDIA_SECTION_KIND_ORDER.filter((k) => groups.has(k)).map(
      (kind) => ({ kind, label: MEDIA_KIND_LABELS[kind] || kind, providers: groups.get(kind) }),
    );
  }, [visibleCatalog]);

  // FreeLLMAPI providers (from the free-pool snapshot feed, NOT registry
  // providers) for the FreeLLMAPI section / chip.
  const freeLLMAPIEntries = useMemo(
    () => freePoolSummary || [],
    [freePoolSummary],
  );

  const matchSearch = (name, providerId) => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.trim().toLowerCase();
    if (name && name.toLowerCase().includes(q)) return true;
    // Fase B item 13: also match when the query hits a model name.
    if (providerId && modelMatchIds && modelMatchIds.has(providerId)) return true;
    return false;
  };

  // Fase B item 13 — debounced server-side model search. The static
  // model lists live server-side only (never bundled to the client).
  useEffect(() => {
    const q = searchQuery.trim();
    if (q.length < 2) {
      setModelMatchIds(null);
      return undefined;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/providers/search-by-model?q=${encodeURIComponent(q)}`);
        const data = await res.json();
        if (cancelled || !res.ok) return;
        const ids = new Set((data.providers || []).map((p) => p.id));
        setModelMatchIds(ids);
      } catch {
        if (!cancelled) setModelMatchIds(new Set());
      }
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [searchQuery]);

  const sortByPriority = (entries, authType) =>
    [...entries].sort(([ka, a], [kb, b]) => {
      const pa = a.priority ?? 999;
      const pb = b.priority ?? 999;
      if (pa !== pb) return pa - pb;
      const sa = getProviderStats(ka, authType);
      const sb = getProviderStats(kb, authType);
      const ca = sa.connected > 0 ? 1 : 0;
      const cb = sb.connected > 0 ? 1 : 0;
      if (ca !== cb) return cb - ca;
      return (a.name || "").localeCompare(b.name || "");
    });

  const sortItemsByPriority = (items, authType) =>
    [...items].sort((a, b) => {
      const pa = a.priority ?? 999;
      const pb = b.priority ?? 999;
      if (pa !== pb) return pa - pb;
      const sa = getProviderStats(a.id, authType);
      const sb = getProviderStats(b.id, authType);
      const ca = sa.connected > 0 ? 1 : 0;
      const cb = sb.connected > 0 ? 1 : 0;
      if (ca !== cb) return cb - ca;
      return (a.name || "").localeCompare(b.name || "");
    });

  useEffect(() => {
    const fetchData = async () => {
      try {
        const [connectionsRes, nodesRes, freePoolRes] = await Promise.all([
          fetch("/api/providers"),
          fetch("/api/provider-nodes"),
          fetch("/api/free-pool/catalog?summary=1"),
          fetchCatalog(),
        ]);
        const connectionsData = await connectionsRes.json();
        const nodesData = await nodesRes.json();
        if (connectionsRes.ok)
          setConnections(connectionsData.connections || []);
        if (nodesRes.ok) setProviderNodes(nodesData.nodes || []);
        if (freePoolRes.ok) {
          const fp = await freePoolRes.json();
          if (Array.isArray(fp.providers)) setFreePoolSummary(fp.providers);
        }
      } catch (error) {
        console.log("Error fetching data:", error);
      } finally {
        setLoading(false);
      }
    };
    fetchData();
  }, [fetchCatalog]);

  const getProviderStats = (providerId, authType) => {
    const authTypes = Array.isArray(authType) ? authType : [authType];
    const providerConnections = connections.filter(
      (c) => c.provider === providerId && authTypes.includes(c.authType),
    );

    const getEffectiveStatus = (conn) => {
      const isCooldown = Object.entries(conn).some(
        ([k, v]) =>
          k.startsWith("modelLock_") && v && new Date(v).getTime() > Date.now(),
      );
      return conn.testStatus === "unavailable" && !isCooldown
        ? "active"
        : conn.testStatus;
    };

    const connected = providerConnections.filter((c) => {
      const status = getEffectiveStatus(c);
      return status === "active" || status === "success";
    }).length;

    const errorConns = providerConnections.filter((c) => {
      const status = getEffectiveStatus(c);
      return (
        status === "error" || status === "expired" || status === "unavailable"
      );
    });

    const error = errorConns.length;
    const total = providerConnections.length;
    const allDisabled =
      total > 0 && providerConnections.every((c) => c.isActive === false);

    const latestError = errorConns.sort(
      (a, b) => new Date(b.lastErrorAt || 0) - new Date(a.lastErrorAt || 0),
    )[0];
    const errorCode = latestError ? getConnectionErrorTag(latestError) : null;
    const errorTime = latestError?.lastErrorAt
      ? getRelativeTime(latestError.lastErrorAt)
      : null;

    return { connected, error, total, errorCode, errorTime, allDisabled };
  };

  const matchStatus = (stats, isNoAuth) =>
    matchesStatusFilter(statusFilter, stats, isNoAuth);

  // Fase B item 15 — Configured tab: only providers with >= 1 stored
  // connection (noAuth providers are usable without one, so they count).
  const matchTab = (stats, isNoAuth = false) => {
    if (viewTab !== "configured") return true;
    if (isNoAuth) return true;
    return (stats?.total || 0) > 0;
  };

  // Toggle all connections for a provider on/off. authType may be a single
  // string or an array (kiro counts oauth + api_key/apikey together).
  const handleToggleProvider = async (providerId, authType, newActive) => {
    const authTypes = Array.isArray(authType) ? authType : [authType];
    const matches = (c) =>
      c.provider === providerId && authTypes.includes(c.authType);
    const providerConns = connections.filter(matches);
    setConnections((prev) =>
      prev.map((c) => (matches(c) ? { ...c, isActive: newActive } : c)),
    );
    await Promise.allSettled(
      providerConns.map((c) =>
        fetch(`/api/providers/${c.id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ isActive: newActive }),
        }),
      ),
    );
  };

  const handleBatchTest = async (mode, providerId = null) => {
    if (testingMode) return;
    setTestingMode(mode === "provider" ? providerId : mode);
    setTestResults(null);
    try {
      const res = await fetch("/api/providers/test-batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode, providerId }),
      });
      const data = await res.json();
      setTestResults(data);
      if (data.summary) {
        const { passed, failed, total } = data.summary;
        if (failed === 0) notify.success(`All ${total} tests passed`);
        else notify.warning(`${passed}/${total} passed, ${failed} failed`);
      }
    } catch (error) {
      setTestResults({ error: "Test request failed" });
      notify.error("Provider test failed");
    } finally {
      setTestingMode(null);
    }
  };

  const compatibleProviders = providerNodes
    .filter((node) => node.type === "openai-compatible")
    .map((node) => ({
      id: node.id,
      name: node.name || "OpenAI Compatible",
      color: "#10A37F",
      textIcon: "OC",
      apiType: node.apiType,
    }))
    .filter(
      (p) => matchesCategory(null, "compatible") && matchSearch(p.name, p.id) && matchStatus(getProviderStats(p.id, "apikey")) && matchTab(getProviderStats(p.id, "apikey")),
    );

  const anthropicCompatibleProviders = providerNodes
    .filter((node) => node.type === "anthropic-compatible")
    .map((node) => ({
      id: node.id,
      name: node.name || "Anthropic Compatible",
      color: "#D97757",
      textIcon: "AC",
    }))
    .filter(
      (p) => matchesCategory(null, "compatible") && matchSearch(p.name, p.id) && matchStatus(getProviderStats(p.id, "apikey")) && matchTab(getProviderStats(p.id, "apikey")),
    );

  // Dual-auth providers (oauth + apikey) store API keys as authType "apikey"
  // (and sometimes "api_key"). Card stats must count both so totals match detail.
  // kiro has no authModes in registry but accepts both (headless uses "api_key").
  const dualAuthTypes = (info, key) => {
    if (key === "kiro") return ["oauth", "apikey", "api_key"];
    const modes = info?.authModes;
    // Free-tier and API-key providers default to supporting apikey even when the
    // registry entry omits authModes (e.g. cloudflare-ai, byteplus, ollama,
    // vertex) — otherwise their apikey connections are invisible on the grid card.
    if (!Array.isArray(modes)) {
      return key in FREE_TIER_PROVIDERS || key in APIKEY_PROVIDERS
        ? ["oauth", "apikey", "api_key"]
        : "oauth";
    }
    if (!modes.includes("apikey")) return "oauth";
    return ["oauth", "apikey", "api_key"];
  };

  const oauthEntries = sortByPriority(
    Object.entries(OAUTH_PROVIDERS).filter(
      ([key, info]) =>
        !info.hidden &&
        matchesCategory(info) &&
        matchSearch(info.name, key) &&
        matchStatus(getProviderStats(key, dualAuthTypes(info, key)), info.noAuth) &&
        matchTab(getProviderStats(key, dualAuthTypes(info, key)), info.noAuth),
    ),
    "oauth",
  );
  const freeEntries = Object.entries(FREE_PROVIDERS)
    .filter(
      ([key, info]) =>
        !info.hidden &&
        matchesCategory(info) &&
        matchSearch(info.name, key) &&
        matchStatus(getProviderStats(key, dualAuthTypes(info, key)), info.noAuth) &&
        matchTab(getProviderStats(key, dualAuthTypes(info, key)), info.noAuth),
    )
    .sort(([, a], [, b]) => (b.noAuth ? 1 : 0) - (a.noAuth ? 1 : 0));
  // Free Tier cards may be oauth-only (e.g. kimchi) or dual-auth, so count via
  // dualAuthTypes per provider instead of a fixed "apikey" — otherwise oauth
  // connections are invisible here (mismatch with the detail page).
  const freeTierEntries = Object.entries(FREE_TIER_PROVIDERS)
    .filter(
      ([key, info]) =>
        !info.hidden &&
        matchesCategory(info) &&
        matchSearch(info.name, key) &&
        (info.serviceKinds ?? ["llm"]).includes("llm") &&
        matchStatus(getProviderStats(key, dualAuthTypes(info, key)), info.noAuth) &&
        matchTab(getProviderStats(key, dualAuthTypes(info, key)), info.noAuth),
    )
    .sort(([ka, a], [kb, b]) => {
      const pa = a.priority ?? 999;
      const pb = b.priority ?? 999;
      if (pa !== pb) return pa - pb;
      const noAuthDiff = (b.noAuth ? 1 : 0) - (a.noAuth ? 1 : 0);
      if (noAuthDiff !== 0) return noAuthDiff;
      const ca = getProviderStats(ka, dualAuthTypes(a, ka)).connected > 0 ? 0 : 1;
      const cb = getProviderStats(kb, dualAuthTypes(b, kb)).connected > 0 ? 0 : 1;
      if (ca !== cb) return ca - cb;
      return (a.name || "").localeCompare(b.name || "");
    });
  // API Key: connected providers first, then alphabetical by name
  const apikeyEntries = Object.entries(APIKEY_PROVIDERS)
    .filter(
      ([key, info]) =>
        !info.hidden &&
        matchesCategory(info) &&
        (info.serviceKinds ?? ["llm"]).includes("llm") &&
        matchSearch(info.name, key) &&
        matchStatus(getProviderStats(key, "apikey"), info.noAuth) &&
        matchTab(getProviderStats(key, "apikey"), info.noAuth),
    )
    .sort(([ka, a], [kb, b]) => {
      const ca = getProviderStats(ka, "apikey").total > 0 ? 0 : 1;
      const cb = getProviderStats(kb, "apikey").total > 0 ? 0 : 1;
      if (ca !== cb) return ca - cb;
      return (a.name || "").localeCompare(b.name || "");
    });
  const isApikeySearching = !!searchQuery.trim() || statusFilter !== "all" || viewTab !== "all" || categoryFilter !== "all";
  const visibleApikeyEntries =
    isApikeySearching || showAllApikey
      ? apikeyEntries
      : apikeyEntries.slice(0, APIKEY_INITIAL_VISIBLE);
  const hiddenApikeyCount = apikeyEntries.length - APIKEY_INITIAL_VISIBLE;

  // Web Cookie: providers authenticated by a pasted browser/session cookie
  // (connections are stored with authType "cookie" — see POST /api/providers).
  const webCookieEntries = Object.entries(WEB_COOKIE_PROVIDERS)
    .filter(
      ([key, info]) =>
        !info.hidden &&
        matchesCategory(info) &&
        (info.serviceKinds ?? ["llm"]).includes("llm") &&
        matchSearch(info.name, key) &&
        matchStatus(getProviderStats(key, "cookie"), info.noAuth) &&
        matchTab(getProviderStats(key, "cookie"), info.noAuth),
    )
    .sort(([ka, a], [kb, b]) => {
      const ca = getProviderStats(ka, "cookie").total > 0 ? 0 : 1;
      const cb = getProviderStats(kb, "cookie").total > 0 ? 0 : 1;
      if (ca !== cb) return ca - cb;
      return (a.name || "").localeCompare(b.name || "");
    });

  // Flat-view media entries: every catalog entry with a non-llm kind
  // (incl. LLM providers with a media kind, e.g. gemini image/tts).
  // Media connections may use any authType, so count across all of them.
  const mediaFlatEntries = sortItemsByPriority(
    visibleCatalog
      .filter(
        (p) =>
          matchesCategory(p) &&
          (p.serviceKinds || []).some((k) => k !== "llm") &&
          matchSearch(p.name, p.id) &&
          matchStatus(
            getProviderStats(p.id, ["oauth", "apikey", "api_key", "cookie"]),
            p.noAuth,
          ) &&
          matchTab(
            getProviderStats(p.id, ["oauth", "apikey", "api_key", "cookie"]),
            p.noAuth,
          ),
      )
      .map((p) => ({ ...p, mediaKinds: (p.serviceKinds || []).filter((k) => k !== "llm") })),
    "apikey",
  );

  // Flat-view FreeLLMAPI entries: snapshot-feed providers, matched by name.
  // They have no stored connections — they count as "active" while the
  // feed reports active models, so the status filter only hides them on
  // "inactive" / "no connection". The Configured tab hides them entirely
  // (Fase B item 15: no stored connection to configure).
  const freeLLMAPIEntriesFiltered = matchesCategory(null, "freellmapi") && viewTab !== "configured"
    ? freeLLMAPIEntries.filter(
        (p) =>
          matchSearch(p.provider, p.provider) &&
          (statusFilter === "all" || statusFilter === "active"),
      )
    : [];

  if (loading) {
    return (
      <div className="flex flex-col gap-8">
        <CardSkeleton />
        <CardSkeleton />
      </div>
    );
  }

  const hasAnyResult =
    oauthEntries.length > 0 ||
    freeEntries.length > 0 ||
    freeTierEntries.length > 0 ||
    apikeyEntries.length > 0 ||
    webCookieEntries.length > 0 ||
    compatibleProviders.length > 0 ||
    anthropicCompatibleProviders.length > 0 ||
    mediaFlatEntries.length > 0 ||
    freeLLMAPIEntriesFiltered.length > 0;

  // Grouped sections only when no chip filter and no search text; otherwise
  // a single flat filtered grid (chips + search work together).
  const isFiltering = categoryFilter !== "all" || !!searchQuery.trim();
  const isCompact = viewTab === "compact";
  const gridClass = isCompact
    ? "flex flex-col gap-1"
    : "grid grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-4 lg:grid-cols-3 xl:grid-cols-4";
  const activeChip = categoryChips.find((c) => c.id === categoryFilter);
  const flatTotal =
    oauthEntries.length +
    freeEntries.length +
    freeTierEntries.length +
    apikeyEntries.length +
    webCookieEntries.length +
    compatibleProviders.length +
    anthropicCompatibleProviders.length +
    mediaFlatEntries.length +
    freeLLMAPIEntriesFiltered.length;

  // Fase B item 15 — Media groups pruned for the Configured tab (only
  // providers with a stored connection); empty groups drop out so the
  // whole Media section can hide.
  const visibleMediaGroups = mediaGroups
    .map((group) => ({
      ...group,
      providers: group.providers.filter((info) =>
        matchTab(
          getProviderStats(info.id, ["oauth", "apikey", "api_key", "cookie"]),
          info.noAuth,
        ),
      ),
    }))
    .filter((group) => group.providers.length > 0);

  return (
    <div className="flex min-w-0 flex-col gap-6 px-1 sm:px-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {/* Fase B item 15 — All / Configured / Compact tabs. */}
        <div
          className="flex rounded-lg border border-border bg-black/[0.02] p-0.5 dark:bg-white/[0.03]"
          role="tablist"
          aria-label="Provider list view"
        >
          {[
            { id: "all", label: "All" },
            { id: "configured", label: "Configured" },
            { id: "compact", label: "Compact" },
          ].map((tab) => (
            <button
              key={tab.id}
              role="tab"
              aria-selected={viewTab === tab.id}
              onClick={() => handleViewTabChange(tab.id)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                viewTab === tab.id
                  ? "bg-primary text-white shadow-sm"
                  : "text-text-muted hover:text-text-main"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="h-8 rounded-lg border border-black/10 bg-black/[0.02] px-2 text-xs text-text-primary outline-none transition-colors hover:bg-black/5 dark:border-white/10 dark:bg-white/[0.03] dark:hover:bg-white/10"
          aria-label="Filter providers by connection status"
        >
          {STATUS_FILTER_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </div>

      {/* Fase B item 10 — category chips with configured/total counts.
          Tap a chip to filter the list; search text narrows it further. */}
      <div
        className="flex gap-2 overflow-x-auto pb-1 -mx-1 px-1"
        role="tablist"
        aria-label="Filter providers by category"
      >
        {categoryChips.map((chip) => {
          const active = categoryFilter === chip.id;
          return (
            <button
              key={chip.id}
              role="tab"
              aria-selected={active}
              onClick={() => setCategoryFilter(chip.id)}
              className={`shrink-0 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
                active
                  ? "border-primary bg-primary text-white"
                  : "border-border bg-black/[0.02] text-text-main hover:border-primary/40 hover:bg-primary/5 dark:bg-white/[0.03]"
              }`}
            >
              {chip.label}{" "}
              <span className={active ? "text-white/80" : "text-text-muted"}>
                {chip.configured}/{chip.total}
              </span>
            </button>
          );
        })}
      </div>

      {!hasAnyResult && (
        <div className="text-center py-8 border border-dashed border-border rounded-xl">
          <span className="material-symbols-outlined text-[32px] text-text-muted mb-2">
            search_off
          </span>
          <p className="text-text-muted text-sm">
            No providers match your search or filters
          </p>
        </div>
      )}

      {/* Flat filtered view (chip and/or search active) */}
      {isFiltering && hasAnyResult && (
        <div className="flex flex-col gap-4">
          <div className="flex items-baseline gap-2">
            <h2 className="text-lg sm:text-xl font-semibold leading-tight">
              {searchQuery.trim()
                ? `Hasil pencarian "${searchQuery.trim()}"`
                : `${activeChip?.label || "Filter"}`}
            </h2>
            <span className="text-xs text-text-muted">
              {flatTotal} provider
            </span>
          </div>
          {searchQuery.trim() && modelMatchIds && modelMatchIds.size > 0 && (
            <p className="text-xs text-text-muted -mt-2">
              Termasuk {modelMatchIds.size} provider yang cocok lewat nama model (pencarian server-side).
            </p>
          )}
          <div className={gridClass}>
            {[...compatibleProviders, ...anthropicCompatibleProviders].map(
              (info) => (
                <ApiKeyProviderCard compact={isCompact}
                  key={info.id}
                  providerId={info.id}
                  provider={info}
                  stats={getProviderStats(info.id, "apikey")}
                  authType="compatible"
                  onToggle={(active) =>
                    handleToggleProvider(info.id, "apikey", active)
                  }
                />
              ),
            )}
            {oauthEntries.map(([key, info]) => {
              const authTypes = dualAuthTypes(info, key);
              return (
                <ProviderCard compact={isCompact}
                  key={key}
                  providerId={key}
                  provider={info}
                  stats={getProviderStats(key, authTypes)}
                  authType="oauth"
                  onToggle={(active) => handleToggleProvider(key, authTypes, active)}
                />
              );
            })}
            {freeEntries.map(([key, info]) => {
              const freeAuthTypes = dualAuthTypes(info, key);
              return (
                <ProviderCard compact={isCompact}
                  key={key}
                  providerId={key}
                  provider={info}
                  stats={getProviderStats(key, freeAuthTypes)}
                  authType="free"
                  onToggle={(active) =>
                    handleToggleProvider(key, freeAuthTypes, active)
                  }
                />
              );
            })}
            {freeTierEntries.map(([key, info]) => {
              const freeAuthTypes = dualAuthTypes(info, key);
              return (
                <ApiKeyProviderCard compact={isCompact}
                  key={key}
                  providerId={key}
                  provider={info}
                  stats={getProviderStats(key, freeAuthTypes)}
                  authType={Array.isArray(freeAuthTypes) ? (freeAuthTypes[0] ?? "apikey") : freeAuthTypes}
                  onToggle={(active) => handleToggleProvider(key, freeAuthTypes, active)}
                />
              );
            })}
            {apikeyEntries.map(([key, info]) => (
              <ApiKeyProviderCard compact={isCompact}
                key={key}
                providerId={key}
                provider={info}
                stats={getProviderStats(key, "apikey")}
                authType="apikey"
                onToggle={(active) => handleToggleProvider(key, "apikey", active)}
              />
            ))}
            {webCookieEntries.map(([key, info]) => (
              <ApiKeyProviderCard compact={isCompact}
                key={key}
                providerId={key}
                provider={info}
                stats={getProviderStats(key, "cookie")}
                authType="cookie"
                onToggle={(active) => handleToggleProvider(key, "cookie", active)}
              />
            ))}
            {mediaFlatEntries.map((info) => (
              <MediaProviderCard compact={isCompact}
                key={`media-${info.id}`}
                provider={info}
                stats={getProviderStats(info.id, ["oauth", "apikey", "api_key", "cookie"])}
              />
            ))}
          </div>
          {freeLLMAPIEntriesFiltered.length > 0 && (
            <div className="flex flex-col gap-2">
              <h3 className="text-sm font-semibold text-text-muted">
                FreeLLMAPI — {freeLLMAPIEntriesFiltered.length} provider
              </h3>
              <div className={gridClass}>
                {freeLLMAPIEntriesFiltered.map((p) => (
                  <FreeLLMAPIProviderCard compact={isCompact} key={`fp-${p.provider}`} entry={p} />
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Grouped sections (no chip filter, no search) */}
      {!isFiltering && (
      <>
      {/* Custom Providers (OpenAI/Anthropic Compatible) — dynamic */}
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <h2 className="text-lg sm:text-xl font-semibold flex items-center gap-2 leading-tight">
              Custom Providers (OpenAI/Anthropic Compatible){" "}
              <span className="text-xs font-normal text-text-muted">
                {categoryChips.find((c) => c.id === "compatible")?.configured ?? 0}/
                {categoryChips.find((c) => c.id === "compatible")?.total ?? 0} terkonfigurasi
              </span>
            </h2>
            <p className="text-xs text-text-muted mt-0.5">Endpoint upstream sendiri (OpenAI/Anthropic Compatible) — proxy upstream yang Anda tambahkan manual.</p>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:flex sm:w-auto">
            <Button
              size="sm"
              icon="add"
              onClick={() => setShowAddAnthropicCompatibleModal(true)}
              className="w-full sm:w-auto"
            >
              Add Anthropic Compatible
            </Button>
            <Button
              size="sm"
              variant="secondary"
              icon="add"
              onClick={() => setShowAddCompatibleModal(true)}
              className="w-full !bg-white !text-black hover:!bg-gray-100 sm:w-auto"
            >
              Add OpenAI Compatible
            </Button>
          </div>
        </div>
        {compatibleProviders.length === 0 &&
        anthropicCompatibleProviders.length === 0 ? (
          <div className="flex items-center justify-center gap-2 py-2 border border-dashed border-border rounded-xl text-text-muted text-sm">
            <span className="material-symbols-outlined text-[18px]">extension</span>
            <span>No custom providers — use buttons above to add OpenAI/Anthropic compatible endpoints</span>
          </div>
        ) : (
          <div className={gridClass}>
            {[...compatibleProviders, ...anthropicCompatibleProviders].map(
              (info) => (
                <ApiKeyProviderCard compact={isCompact}
                  key={info.id}
                  providerId={info.id}
                  provider={info}
                  stats={getProviderStats(info.id, "apikey")}
                  authType="compatible"
                  onToggle={(active) =>
                    handleToggleProvider(info.id, "apikey", active)
                  }
                />
              ),
            )}
          </div>
        )}
      </div>

      {/* OAuth Providers */}
      {oauthEntries.length > 0 && (
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <h2 className="text-lg sm:text-xl font-semibold flex items-center gap-2 leading-tight">
              OAuth Providers{" "}
              <span className="text-xs font-normal text-text-muted">
                {categoryChips.find((c) => c.id === "oauth")?.configured ?? 0}/
                {categoryChips.find((c) => c.id === "oauth")?.total ?? 0} terkonfigurasi
              </span>
            </h2>
            <p className="text-xs text-text-muted mt-0.5">Masuk dengan akun penyedia (Google, GitHub, dsb.) — tanpa kunci API manual.</p>
          </div>
          <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center">
            <ModelAvailabilityBadge />
            <button
              onClick={() => handleBatchTest("oauth")}
              disabled={!!testingMode}
              className={`flex w-full items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition-colors sm:w-auto sm:py-1.5 ${
                testingMode === "oauth"
                  ? "bg-primary/20 border-primary/40 text-primary animate-pulse"
                  : "bg-bg border-border text-text-muted hover:text-text-main hover:border-primary/40"
              }`}
              title="Test all OAuth connections"
              aria-label="Test all OAuth connections"
            >
              <span
                className={`material-symbols-outlined text-[14px]${testingMode === "oauth" ? " animate-spin" : ""}`}
              >
                play_arrow
              </span>
              {testingMode === "oauth" ? "Testing..." : "Test All"}
            </button>
          </div>
        </div>
        <div className={gridClass}>
          {oauthEntries.map(([key, info]) => {
            const authTypes = dualAuthTypes(info, key);
            return (
              <ProviderCard compact={isCompact}
                key={key}
                providerId={key}
                provider={info}
                stats={getProviderStats(key, authTypes)}
                authType="oauth"
                onToggle={(active) => handleToggleProvider(key, authTypes, active)}
              />
            );
          })}
        </div>
      </div>
      )}

      {/* Free Tier Providers */}
      {(freeEntries.length > 0 || freeTierEntries.length > 0) && (
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <h2 className="text-lg sm:text-xl font-semibold flex items-center gap-2 leading-tight">
              Free Tier Providers{" "}
              <span className="text-xs font-normal text-text-muted">
                {(categoryChips.find((c) => c.id === "freeTier")?.configured ?? 0) +
                  (categoryChips.find((c) => c.id === "free")?.configured ?? 0)}/
                {(categoryChips.find((c) => c.id === "freeTier")?.total ?? 0) +
                  (categoryChips.find((c) => c.id === "free")?.total ?? 0)} terkonfigurasi
              </span>
            </h2>
            <p className="text-xs text-text-muted mt-0.5">Penyedia dengan paket gratis (kuota bulanan/harian) — termasuk yang bisa dipakai tanpa kunci maupun login.</p>
          </div>
          <button
            onClick={() => handleBatchTest("free")}
            disabled={!!testingMode}
            className={`flex w-full items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition-colors sm:w-auto sm:py-1.5 ${
              testingMode === "free"
                ? "bg-primary/20 border-primary/40 text-primary animate-pulse"
                : "bg-bg border-border text-text-muted hover:text-text-main hover:border-primary/40"
            }`}
            title="Test all Free connections"
            aria-label="Test all Free provider connections"
          >
            <span
              className={`material-symbols-outlined text-[14px]${testingMode === "free" ? " animate-spin" : ""}`}
            >
              play_arrow
            </span>
            {testingMode === "free" ? "Testing..." : "Test All"}
          </button>
        </div>
        <div className={gridClass}>
          {freeEntries.map(([key, info]) => {
            // Dual-auth (e.g. kiro): count/toggle oauth + apikey/api_key so the
            // card total matches the provider detail page.
            const freeAuthTypes = dualAuthTypes(info, key);
            return (
              <ProviderCard compact={isCompact}
                key={key}
                providerId={key}
                provider={info}
                stats={getProviderStats(key, freeAuthTypes)}
                authType="free"
                onToggle={(active) =>
                  handleToggleProvider(key, freeAuthTypes, active)
                }
              />
            );
          })}
          {freeTierEntries.map(([key, info]) => {
            const freeAuthTypes = dualAuthTypes(info, key);
            return (
              <ApiKeyProviderCard compact={isCompact}
                key={key}
                providerId={key}
                provider={info}
                stats={getProviderStats(key, freeAuthTypes)}
                authType={Array.isArray(freeAuthTypes) ? (freeAuthTypes[0] ?? "apikey") : freeAuthTypes}
                onToggle={(active) => handleToggleProvider(key, freeAuthTypes, active)}
              />
            );
          })}
        </div>
      </div>
      )}

      {/* API Key Providers — fixed list */}
      {apikeyEntries.length > 0 && (
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <h2 className="text-lg sm:text-xl font-semibold flex items-center gap-2 leading-tight">
              API Key Providers{" "}
              <span className="text-xs font-normal text-text-muted">
                {categoryChips.find((c) => c.id === "apikey")?.configured ?? 0}/
                {categoryChips.find((c) => c.id === "apikey")?.total ?? 0} terkonfigurasi
              </span>
            </h2>
            <p className="text-xs text-text-muted mt-0.5">Tambah kunci API sekali; router merutekan, mencoba ulang, dan membatasi laju atas nama Anda.</p>
          </div>
          <button
            onClick={() => handleBatchTest("apikey")}
            disabled={!!testingMode}
            className={`flex w-full items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition-colors sm:w-auto sm:py-1.5 ${
              testingMode === "apikey"
                ? "bg-primary/20 border-primary/40 text-primary animate-pulse"
                : "bg-bg border-border text-text-muted hover:text-text-main hover:border-primary/40"
            }`}
            title="Test all API Key connections"
            aria-label="Test all API Key connections"
          >
            <span
              className={`material-symbols-outlined text-[14px]${testingMode === "apikey" ? " animate-spin" : ""}`}
            >
              play_arrow
            </span>
            {testingMode === "apikey" ? "Testing..." : "Test All"}
          </button>
        </div>
        <div className={gridClass}>
          {visibleApikeyEntries.map(([key, info]) => (
            <ApiKeyProviderCard compact={isCompact}
              key={key}
              providerId={key}
              provider={info}
              stats={getProviderStats(key, "apikey")}
              authType="apikey"
              onToggle={(active) => handleToggleProvider(key, "apikey", active)}
            />
          ))}
          {webCookieEntries.map(([key, info]) => (
            <ApiKeyProviderCard compact={isCompact}
              key={key}
              providerId={key}
              provider={info}
              stats={getProviderStats(key, "cookie")}
              authType="cookie"
              onToggle={(active) => handleToggleProvider(key, "cookie", active)}
            />
          ))}
        </div>
        {!isApikeySearching && !showAllApikey && hiddenApikeyCount > 0 && (
          <button
            onClick={() => setShowAllApikey(true)}
            className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-primary/40 px-3 py-2.5 text-sm font-medium text-primary transition-colors hover:border-primary hover:bg-primary/5"
          >
            <span className="material-symbols-outlined text-[16px]">expand_more</span>
            Show all {apikeyEntries.length} providers
          </button>
        )}
      </div>
      )}

      {/* Media — providers without an LLM kind (image/video/audio/...).
          They live on their own media pages; cards link there. LLM
          providers with a media kind are reachable via the Media/Audio
          chips in the filtered view. */}
      {visibleMediaGroups.length > 0 && (
      <div className="flex flex-col gap-4">
        <div className="min-w-0">
          <h2 className="text-lg sm:text-xl font-semibold flex items-center gap-2 leading-tight">
            Media{" "}
            <span className="text-xs font-normal text-text-muted">
              {categoryChips.find((c) => c.id === "media")?.configured ?? 0}/
              {categoryChips.find((c) => c.id === "media")?.total ?? 0} terkonfigurasi
            </span>
          </h2>
          <p className="text-xs text-text-muted mt-0.5">Provider gambar, video, audio, dan pencarian — tanpa model chat. Ketuk kartu untuk membuka halaman medianya.</p>
        </div>
        {visibleMediaGroups.map((group) => (
          <div key={group.kind} className="flex flex-col gap-2">
            <h3 className="text-sm font-semibold text-text-muted">
              {group.label} ({group.providers.length})
            </h3>
            <div className={gridClass}>
              {group.providers.map((info) => (
                <MediaProviderCard compact={isCompact}
                  key={`${group.kind}-${info.id}`}
                  provider={info}
                  stats={getProviderStats(info.id, ["oauth", "apikey", "api_key", "cookie"])}
                />
              ))}
            </div>
          </div>
        ))}
      </div>
      )}

      {/* FreeLLMAPI — snapshot-feed providers from the Free Pool (NOT
          registry providers). Rows link to the Free Pool page. Hidden on
          the Configured tab (Fase B item 15: no stored connection). */}
      {viewTab !== "configured" && freeLLMAPIEntries.length > 0 && (
      <div className="flex flex-col gap-4">
        <div className="min-w-0">
          <h2 className="text-lg sm:text-xl font-semibold flex items-center gap-2 leading-tight">
            FreeLLMAPI{" "}
            <span className="text-xs font-normal text-text-muted">
              {categoryChips.find((c) => c.id === "freeLLMAPI")?.configured ?? 0}/
              {categoryChips.find((c) => c.id === "freeLLMAPI")?.total ?? 0} provider aktif
            </span>
          </h2>
          <p className="text-xs text-text-muted mt-0.5">Model gratis dari feed snapshot FreeLLMAPI — dipakai sebagai satu pool (combo auto/free). Bukan provider registry; kelola di halaman Free Pool.</p>
        </div>
        <div className={gridClass}>
          {freeLLMAPIEntries.map((p) => (
            <FreeLLMAPIProviderCard compact={isCompact} key={`fp-${p.provider}`} entry={p} />
          ))}
        </div>
      </div>
      )}
      </>
      )}

      <AddCompatibleModal
        variant="openai"
        isOpen={showAddCompatibleModal}
        onClose={() => setShowAddCompatibleModal(false)}
        onCreated={(node) => {
          setProviderNodes((prev) => [...prev, node]);
          setShowAddCompatibleModal(false);
        }}
      />
      <AddCompatibleModal
        variant="anthropic"
        isOpen={showAddAnthropicCompatibleModal}
        onClose={() => setShowAddAnthropicCompatibleModal(false)}
        onCreated={(node) => {
          setProviderNodes((prev) => [...prev, node]);
          setShowAddAnthropicCompatibleModal(false);
        }}
      />

      {/* Test Results Modal */}
      {testResults && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center px-3 pt-[6vh] sm:pt-[10vh]"
          onClick={() => setTestResults(null)}
        >
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" />
          <div
            className="relative bg-surface border border-border rounded-xl w-full max-w-[600px] max-h-[86vh] sm:max-h-[80vh] overflow-y-auto shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="sticky top-0 z-10 flex items-center justify-between px-5 py-3 border-b border-border bg-surface/95 backdrop-blur-sm rounded-t-xl">
              <h3 className="font-semibold">Test Results</h3>
              <button
                onClick={() => setTestResults(null)}
                className="p-1 rounded-lg hover:bg-bg text-text-muted hover:text-text-main transition-colors"
                aria-label="Close test results"
              >
                <span className="material-symbols-outlined text-lg">close</span>
              </button>
            </div>
            <div className="p-5">
              <ProviderTestResultsView results={testResults} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function ProviderCard({ providerId, provider, stats, authType, onToggle, compact }) {
  const { connected, error, errorCode, errorTime, allDisabled } = stats;
  const isNoAuth = !!provider.noAuth;

  // Fase B item 15 — compact row: logo + name + status, no toggle.
  if (compact) {
    return (
      <Link href={`/dashboard/providers/${providerId}`} className="group min-w-0 block">
        <div className={`flex min-w-0 items-center gap-2 rounded-lg border border-border px-2 py-1.5 hover:bg-black/[0.02] dark:hover:bg-white/[0.02] ${allDisabled ? "opacity-50" : ""}`}>
          <div
            className="size-6 shrink-0 rounded-md flex items-center justify-center"
            style={{
              backgroundColor: `${provider.color?.length > 7 ? provider.color : provider.color + "15"}`,
            }}
          >
            <ProviderIcon
              src={`/providers/${provider.id}.png`}
              alt={provider.name}
              size={20}
              className="object-contain rounded-md max-w-[20px] max-h-[20px]"
              fallbackText={
                provider.textIcon || provider.id.slice(0, 2).toUpperCase()
              }
              fallbackColor={provider.color}
            />
          </div>
          <span className="min-w-0 flex-1 truncate text-sm font-medium">{provider.name}</span>
          <span className="flex shrink-0 items-center gap-1 text-xs">
            {allDisabled ? (
              <Badge variant="default" size="sm">Disabled</Badge>
            ) : isNoAuth ? (
              <Badge variant="success" size="sm" dot>Ready</Badge>
            ) : (
              getStatusDisplay(connected, error, errorCode)
            )}
          </span>
        </div>
      </Link>
    );
  }

  const dotColors = {
    free: "bg-green-500",
    oauth: "bg-blue-500",
    apikey: "bg-amber-500",
    compatible: "bg-orange-500",
  };
  const dotLabels = {
    free: "Free",
    oauth: "OAuth",
    apikey: "API Key",
    compatible: "Compatible",
  };

  return (
    <Link href={`/dashboard/providers/${providerId}`} className="group min-w-0">
      <Card
        padding="xs"
        className={`h-full hover:bg-black/[0.01] dark:hover:bg-white/[0.01] transition-colors cursor-pointer ${allDisabled ? "opacity-50" : ""}`}
      >
        <div className="flex min-w-0 items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <div
              className="size-8 shrink-0 rounded-lg flex items-center justify-center"
              style={{
                backgroundColor: `${provider.color?.length > 7 ? provider.color : provider.color + "15"}`,
              }}
            >
              <ProviderIcon
                src={`/providers/${provider.id}.png`}
                alt={provider.name}
                size={30}
                className="object-contain rounded-lg max-w-[32px] max-h-[32px]"
                fallbackText={
                  provider.textIcon || provider.id.slice(0, 2).toUpperCase()
                }
                fallbackColor={provider.color}
              />
            </div>
            <div className="min-w-0">
              <h3 className="truncate font-semibold">{provider.name}</h3>
              <div className="flex min-w-0 items-center gap-1.5 text-xs flex-wrap">
                {allDisabled ? (
                  <Badge variant="default" size="sm">
                    <span className="flex items-center gap-1">
                      <span className="material-symbols-outlined text-[12px]">
                        pause_circle
                      </span>
                      Disabled
                    </span>
                  </Badge>
                ) : isNoAuth ? (
                  <Badge variant="success" size="sm" dot>Ready</Badge>
                ) : (
                  <>
                    {getStatusDisplay(connected, error, errorCode)}
                    {errorTime && (
                      <span className="text-text-muted">{errorTime}</span>
                    )}
                  </>
                )}
                {/* Fase B item 17 — lencana ToS avoid (dari metadata katalog). */}
                {provider.tosAvoid && (
                  <Badge variant="error" size="sm" title="ToS avoid — dikecualikan dari auto secara bawaan">
                    ToS
                  </Badge>
                )}
              </div>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {stats.total > 0 && (
              <div
                className="opacity-100 transition-opacity sm:opacity-0 sm:group-hover:opacity-100"
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  onToggle(!allDisabled ? false : true);
                }}
              >
                <Toggle
                  size="sm"
                  checked={!allDisabled}
                  onChange={() => {}}
                  title={allDisabled ? "Enable provider" : "Disable provider"}
                />
              </div>
            )}
          </div>
        </div>
      </Card>
    </Link>
  );
}

ProviderCard.propTypes = {
  providerId: PropTypes.string.isRequired,
  provider: PropTypes.shape({
    id: PropTypes.string.isRequired,
    name: PropTypes.string.isRequired,
    color: PropTypes.string,
    textIcon: PropTypes.string,
  }).isRequired,
  stats: PropTypes.shape({
    connected: PropTypes.number,
    error: PropTypes.number,
    errorCode: PropTypes.string,
    errorTime: PropTypes.string,
  }).isRequired,
  authType: PropTypes.string,
  onToggle: PropTypes.func,
  compact: PropTypes.bool,
};

function ApiKeyProviderCard({
  providerId,
  provider,
  stats,
  authType,
  onToggle,
  compact,
}) {
  const { connected, error, errorCode, errorTime, allDisabled } = stats;
  const isCompatible = providerId.startsWith(OPENAI_COMPATIBLE_PREFIX);
  const isAnthropicCompatible = providerId.startsWith(
    ANTHROPIC_COMPATIBLE_PREFIX,
  );

  const dotColors = {
    free: "bg-green-500",
    oauth: "bg-blue-500",
    apikey: "bg-amber-500",
    compatible: "bg-orange-500",
  };
  const dotLabels = {
    free: "Free",
    oauth: "OAuth",
    apikey: "API Key",
    compatible: "Compatible",
  };

  const getIconPath = () => {
    if (isCompatible && provider.apiType)
      return provider.apiType === "responses"
        ? "/providers/oai-r.png"
        : "/providers/oai-cc.png";
    if (isAnthropicCompatible) return "/providers/anthropic-m.png";
    return getProviderIconSrc(provider.id);
  };

  // Fase B item 15 — compact row: logo + name + status, no toggle.
  if (compact) {
    return (
      <Link href={`/dashboard/providers/${providerId}`} className="group min-w-0 block">
        <div className={`flex min-w-0 items-center gap-2 rounded-lg border border-border px-2 py-1.5 hover:bg-black/[0.02] dark:hover:bg-white/[0.02] ${allDisabled ? "opacity-50" : ""}`}>
          <div
            className="size-6 shrink-0 rounded-md flex items-center justify-center"
            style={{
              backgroundColor: `${provider.color?.length > 7 ? provider.color : provider.color + "15"}`,
            }}
          >
            <ProviderIcon
              src={getIconPath()}
              alt={provider.name}
              size={20}
              className="object-contain rounded-md max-w-[20px] max-h-[20px]"
              fallbackText={
                provider.textIcon || provider.id.slice(0, 2).toUpperCase()
              }
              fallbackColor={provider.color}
            />
          </div>
          <span className="min-w-0 flex-1 truncate text-sm font-medium">{provider.name}</span>
          <span className="flex shrink-0 items-center gap-1 text-xs">
            {allDisabled ? (
              <Badge variant="default" size="sm">Disabled</Badge>
            ) : (
              getStatusDisplay(connected, error, errorCode)
            )}
          </span>
        </div>
      </Link>
    );
  }

  return (
    <Link href={`/dashboard/providers/${providerId}`} className="group min-w-0">
      <Card
        padding="xs"
        className={`h-full hover:bg-black/[0.01] dark:hover:bg-white/[0.01] transition-colors cursor-pointer ${allDisabled ? "opacity-50" : ""}`}
      >
        <div className="flex min-w-0 items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <div
              className="size-8 shrink-0 rounded-lg flex items-center justify-center"
              style={{
                backgroundColor: `${provider.color?.length > 7 ? provider.color : provider.color + "15"}`,
              }}
            >
              <ProviderIcon
                src={getIconPath()}
                alt={provider.name}
                size={30}
                className="object-contain rounded-lg max-w-[30px] max-h-[30px]"
                fallbackText={
                  provider.textIcon || provider.id.slice(0, 2).toUpperCase()
                }
                fallbackColor={provider.color}
              />
            </div>
            <div className="min-w-0">
              <h3 className="truncate font-semibold">{provider.name}</h3>
              <div className="flex min-w-0 items-center gap-1.5 text-xs flex-wrap">
                {allDisabled ? (
                  <Badge variant="default" size="sm">
                    <span className="flex items-center gap-1">
                      <span className="material-symbols-outlined text-[12px]">
                        pause_circle
                      </span>
                      Disabled
                    </span>
                  </Badge>
                ) : (
                  <>
                    {getStatusDisplay(connected, error, errorCode)}
                    {isCompatible && (
                      <Badge variant="default" size="sm">
                        {provider.apiType === "responses"
                          ? "Responses"
                          : "Chat"}
                      </Badge>
                    )}
                    {isAnthropicCompatible && (
                      <Badge variant="default" size="sm">
                        Messages
                      </Badge>
                    )}
                    {errorTime && (
                      <span className="text-text-muted">{errorTime}</span>
                    )}
                  </>
                )}
                {/* Fase B item 17 — lencana ToS avoid (dari metadata katalog). */}
                {provider.tosAvoid && (
                  <Badge variant="error" size="sm" title="ToS avoid — dikecualikan dari auto secara bawaan">
                    ToS
                  </Badge>
                )}
              </div>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {stats.total > 0 && (
              <div
                className="opacity-100 transition-opacity sm:opacity-0 sm:group-hover:opacity-100"
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  onToggle(!allDisabled ? false : true);
                }}
              >
                <Toggle
                  size="sm"
                  checked={!allDisabled}
                  onChange={() => {}}
                  title={allDisabled ? "Enable provider" : "Disable provider"}
                />
              </div>
            )}
          </div>
        </div>
      </Card>
    </Link>
  );
}

ApiKeyProviderCard.propTypes = {
  providerId: PropTypes.string.isRequired,
  provider: PropTypes.shape({
    id: PropTypes.string.isRequired,
    name: PropTypes.string.isRequired,
    color: PropTypes.string,
    textIcon: PropTypes.string,
    apiType: PropTypes.string,
  }).isRequired,
  stats: PropTypes.shape({
    connected: PropTypes.number,
    error: PropTypes.number,
    errorCode: PropTypes.string,
    errorTime: PropTypes.string,
  }).isRequired,
  authType: PropTypes.string,
  onToggle: PropTypes.func,
  compact: PropTypes.bool,
};

// Fase B item 10 — media provider card. Links to the provider's media
// page (/dashboard/media-providers/{kind}/{id}) instead of the LLM detail
// page. Shows every non-llm kind as a badge.
function MediaProviderCard({ provider, stats, compact }) {
  const { connected, error, errorCode, errorTime, allDisabled } = stats;
  const kinds = provider.mediaKinds || (provider.serviceKinds || []).filter((k) => k !== "llm");
  const primaryKind = kinds[0] || "image";

  // Fase B item 15 — compact row: logo + name + status.
  if (compact) {
    return (
      <Link href={`/dashboard/media-providers/${primaryKind}/${provider.id}`} className="group min-w-0 block">
        <div className={`flex min-w-0 items-center gap-2 rounded-lg border border-border px-2 py-1.5 hover:bg-black/[0.02] dark:hover:bg-white/[0.02] ${allDisabled ? "opacity-50" : ""}`}>
          <div
            className="size-6 shrink-0 rounded-md flex items-center justify-center"
            style={{
              backgroundColor: `${provider.color?.length > 7 ? provider.color : provider.color + "15"}`,
            }}
          >
            <ProviderIcon
              src={`/providers/${provider.id}.png`}
              alt={provider.name}
              size={20}
              className="object-contain rounded-md max-w-[20px] max-h-[20px]"
              fallbackText={
                provider.textIcon || provider.id.slice(0, 2).toUpperCase()
              }
              fallbackColor={provider.color}
            />
          </div>
          <span className="min-w-0 flex-1 truncate text-sm font-medium">{provider.name}</span>
          <span className="flex shrink-0 items-center gap-1 text-xs">
            {getStatusDisplay(connected, error, errorCode)}
            {kinds.map((k) => (
              <Badge key={k} variant="default" size="sm">
                {MEDIA_KIND_LABELS[k] || k}
              </Badge>
            ))}
          </span>
        </div>
      </Link>
    );
  }
  return (
    <Link href={`/dashboard/media-providers/${primaryKind}/${provider.id}`} className="group min-w-0">
      <Card
        padding="xs"
        className={`h-full hover:bg-black/[0.01] dark:hover:bg-white/[0.01] transition-colors cursor-pointer ${allDisabled ? "opacity-50" : ""}`}
      >
        <div className="flex min-w-0 items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <div
              className="size-8 shrink-0 rounded-lg flex items-center justify-center"
              style={{
                backgroundColor: `${provider.color?.length > 7 ? provider.color : provider.color + "15"}`,
              }}
            >
              <ProviderIcon
                src={`/providers/${provider.id}.png`}
                alt={provider.name}
                size={30}
                className="object-contain rounded-lg max-w-[32px] max-h-[32px]"
                fallbackText={
                  provider.textIcon || provider.id.slice(0, 2).toUpperCase()
                }
                fallbackColor={provider.color}
              />
            </div>
            <div className="min-w-0">
              <h3 className="truncate font-semibold">{provider.name}</h3>
              <div className="flex min-w-0 items-center gap-1.5 text-xs flex-wrap">
                {allDisabled ? (
                  <Badge variant="default" size="sm">Disabled</Badge>
                ) : (
                  <>
                    {getStatusDisplay(connected, error, errorCode)}
                    {errorTime && (
                      <span className="text-text-muted">{errorTime}</span>
                    )}
                  </>
                )}
                {kinds.map((k) => (
                  <Badge key={k} variant="default" size="sm">
                    {MEDIA_KIND_LABELS[k] || k}
                  </Badge>
                ))}
              </div>
            </div>
          </div>
        </div>
      </Card>
    </Link>
  );
}

MediaProviderCard.propTypes = {
  provider: PropTypes.shape({
    id: PropTypes.string.isRequired,
    name: PropTypes.string.isRequired,
    color: PropTypes.string,
    textIcon: PropTypes.string,
    serviceKinds: PropTypes.arrayOf(PropTypes.string),
    mediaKinds: PropTypes.arrayOf(PropTypes.string),
  }).isRequired,
  stats: PropTypes.shape({
    connected: PropTypes.number,
    error: PropTypes.number,
    errorCode: PropTypes.string,
    errorTime: PropTypes.string,
  }).isRequired,
  compact: PropTypes.bool,
};

// Fase B item 10 — FreeLLMAPI provider row. NOT a registry provider:
// no detail page, no stored connection — it is a snapshot-feed source
// for the Free Pool (combo auto/free). Links to the Free Pool page.
function FreeLLMAPIProviderCard({ entry, compact }) {
  // Fase B item 15 — compact row.
  if (compact) {
    return (
      <Link href="/dashboard/free-pool" className="group min-w-0 block">
        <div className="flex min-w-0 items-center gap-2 rounded-lg border border-border px-2 py-1.5 hover:bg-black/[0.02] dark:hover:bg-white/[0.02]">
          <div className="size-6 shrink-0 rounded-md flex items-center justify-center bg-[#FFD166]/15">
            <span className="text-[10px] font-bold text-[#B7791F] dark:text-[#FFD166]">
              {entry.provider.slice(0, 2).toUpperCase()}
            </span>
          </div>
          <span className="min-w-0 flex-1 truncate text-sm font-medium">{entry.provider}</span>
          <span className="shrink-0 text-xs text-text-muted">
            {entry.active} model aktif
          </span>
        </div>
      </Link>
    );
  }
  return (
    <Link href="/dashboard/free-pool" className="group min-w-0">
      <Card
        padding="xs"
        className="h-full hover:bg-black/[0.01] dark:hover:bg-white/[0.01] transition-colors cursor-pointer"
      >
        <div className="flex min-w-0 items-center gap-3">
          <div className="size-8 shrink-0 rounded-lg flex items-center justify-center bg-[#FFD166]/15">
            <span className="text-xs font-bold text-[#B7791F] dark:text-[#FFD166]">
              {entry.provider.slice(0, 2).toUpperCase()}
            </span>
          </div>
          <div className="min-w-0">
            <h3 className="truncate font-semibold">{entry.provider}</h3>
            <div className="flex min-w-0 items-center gap-1.5 text-xs flex-wrap">
              <Badge variant="success" size="sm" dot>
                {entry.active} model aktif
              </Badge>
              <span className="text-text-muted">
                {entry.routable} routable / {entry.total} total
              </span>
            </div>
          </div>
        </div>
      </Card>
    </Link>
  );
}

FreeLLMAPIProviderCard.propTypes = {
  entry: PropTypes.shape({
    provider: PropTypes.string.isRequired,
    total: PropTypes.number,
    active: PropTypes.number,
    routable: PropTypes.number,
  }).isRequired,
  compact: PropTypes.bool,
};

function ProviderTestResultsView({ results }) {
  if (results.error && !results.results) {
    return (
      <div className="text-center py-6">
        <span className="material-symbols-outlined text-red-500 text-[32px] mb-2 block">
          error
        </span>
        <p className="text-sm text-red-400">{results.error}</p>
      </div>
    );
  }

  const { summary, mode } = results;
  const items = results.results || [];
  const modeLabel =
    {
      oauth: "OAuth",
      free: "Free",
      apikey: "API Key",
      provider: "Provider",
      all: "All",
    }[mode] || mode;

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {summary && (
        <div className="flex flex-wrap items-center gap-2 text-xs mb-1 sm:gap-3">
          <span className="text-text-muted">{modeLabel} Test</span>
          <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-400 font-medium">
            {summary.passed} passed
          </span>
          {summary.failed > 0 && (
            <span className="px-2 py-0.5 rounded bg-red-500/15 text-red-400 font-medium">
              {summary.failed} failed
            </span>
          )}
          <span className="text-text-muted sm:ml-auto">
            {summary.total} tested
          </span>
        </div>
      )}
      {items.map((r, i) => (
        <div
          key={r.connectionId || i}
          className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg bg-black/[0.03] px-3 py-2 text-xs dark:bg-white/[0.03] sm:flex-nowrap"
        >
          <span
            className={`material-symbols-outlined text-[16px] ${r.valid ? "text-emerald-500" : "text-red-500"}`}
          >
            {r.valid ? "check_circle" : "error"}
          </span>
          <div className="min-w-0 flex-[1_1_160px]">
            <span className="block truncate font-medium sm:inline">
              {r.connectionName}
            </span>
            <span className="block truncate text-text-muted sm:ml-1.5 sm:inline">
              ({r.provider})
            </span>
          </div>
          {r.latencyMs !== undefined && (
            <span className="shrink-0 text-text-muted font-mono tabular-nums">
              {r.latencyMs}ms
            </span>
          )}
          <span
            className={`shrink-0 text-[10px] uppercase font-bold px-1.5 py-0.5 rounded ${
              r.valid
                ? "bg-emerald-500/15 text-emerald-400"
                : "bg-red-500/15 text-red-400"
            }`}
          >
            {r.valid ? "OK" : r.diagnosis?.type || "ERROR"}
          </span>
        </div>
      ))}
      {items.length === 0 && (
        <div className="text-center py-4 text-text-muted text-sm">
          No active connections found for this group.
        </div>
      )}
    </div>
  );
}

ProviderTestResultsView.propTypes = {
  results: PropTypes.shape({
    mode: PropTypes.string,
    results: PropTypes.array,
    summary: PropTypes.shape({
      total: PropTypes.number,
      passed: PropTypes.number,
      failed: PropTypes.number,
    }),
    error: PropTypes.string,
  }).isRequired,
};
