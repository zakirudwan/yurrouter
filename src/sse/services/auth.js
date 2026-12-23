import { getProviderConnections, getProviderConnectionById, validateApiKey, updateProviderConnection, getSettings, getProxyPools } from "@/lib/localDb";
import { resolveConnectionProxyConfig, pickProxyPoolId } from "@/lib/network/connectionProxy";
import { formatRetryAfter, checkFallbackError, classifyErrorScope, classifyPermanentModelError, isModelLockActive, buildModelLockUpdate, getEarliestModelLockUntil, MODEL_LOCK_PREFIX, MODEL_LOCK_ALL, MODEL_QUARANTINE_PREFIX, getModelQuarantine, buildModelQuarantineUpdate, connectionConfigFingerprint } from "open-sse/services/accountFallback.js";
import { pickRotationAccount, refundConsecutiveUse } from "open-sse/services/accountRotation.js";
import { MAX_RATE_LIMIT_COOLDOWN_MS } from "open-sse/config/errorConfig.js";
import { PROVIDER_ID_TO_ALIAS } from "open-sse/config/providerModels.js";
import { resolveProviderId, FREE_PROVIDERS } from "@/shared/constants/providers.js";
import { normalizeModelIdForAllowlist, isAllowlistEnforcedProvider } from "@/shared/utils/modelAllowlist.js";
import { getAntigravityQuotaCache, getAntigravityModelQuota } from "./antigravityQuota.js";
import {
  extractApiKey as extractFirstApiKey,
  extractApiKeyCandidates,
  resolveValidApiKey as resolveValidApiKeyWith,
} from "@/lib/yur/apiKeyAuth.js";
import * as log from "../utils/logger.js";

// Mutex to prevent race conditions during account selection
let selectionMutex = Promise.resolve();

const GITHUB_MONTHLY_USAGE_LIMIT = "you've reached your additional usage limit for your plan";

function githubMonthlyResetMs(status, errorText, provider) {
  if (resolveProviderId(provider) !== "github" || Number(status) !== 402) return null;
  if (!String(errorText || "").toLowerCase().includes(GITHUB_MONTHLY_USAGE_LIMIT)) return null;
  const now = new Date();
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
}

// Batch A allowlist backend: enabledModels per koneksi ditegakkan di
// routing (bukan cuma listing) untuk provider compatible/custom dan
// codex — perluasan dari perilaku asal 9Router yang hanya codex.
// Semantik asal dipertahankan persis: enabledModels absen atau []
// = passthrough semua model; hanya daftar non-kosong yang membatasi,
// dan batasnya PER KONEKSI (tidak digabung antar koneksi provider
// sama). Cek dilakukan di sini, sesudah resolusi alias model /
// prefix provider-node / anggota combo ke provider+model final oleh
// pemanggil, jadi alias tidak bisa mengelabui cek.
function isAllowlistProvider(providerId) {
  // Lowercase di helper (C3): "OpenAI-Compatible-ABC" tetap scope.
  return isAllowlistEnforcedProvider(providerId);
}

// Kunci semu handler non-model (search/fetch/ocr memakai
// `websearch:<provider>` dsb sebagai kunci lock, bukan model).
// Tanpa options.enforcementModel (Batch C1) itu bukan request
// model: allowlist/disabled tidak berlaku.
function isSyntheticLockKey(model) {
  return typeof model === "string"
    && /^(websearch|webfetch|ocr):/.test(model);
}

// Normalisasi id model: helper bersama modelAllowlist.js (loop
// [1m]/(level) + strip prefix dikenal) — sama persis untuk routing,
// listing, dan picker supaya tidak ada bentuk yang lolos di satu
// permukaan tapi ditolak di permukaan lain.

function connectionAllowsModel(connection, providerId, model, force = false) {
  if (!model || isSyntheticLockKey(model)) return true;
  // force (Batch C1 OCR): pemanggil opt-in eksplisit lewat
  // options.enforcementModel, jadi enabledModels ditegakkan walau
  // provider di luar cakupan Batch A. Tanpa force, provider luar
  // cakupan tetap persis asal (enabledModels diabaikan).
  if (!force && !isAllowlistProvider(providerId)) return true;
  const enabled = connection?.providerSpecificData?.enabledModels;
  if (!Array.isArray(enabled) || enabled.length === 0) return true;
  const prefixes = [
    providerId,
    PROVIDER_ID_TO_ALIAS[providerId] || null,
    connection?.providerSpecificData?.prefix,
  ].filter((p) => typeof p === "string" && p.trim());
  const allowed = new Set(
    enabled
      .map((entry) => normalizeModelIdForAllowlist(entry, prefixes))
      .filter(Boolean),
  );
  const target = normalizeModelIdForAllowlist(model, prefixes);
  return target !== null && allowed.has(target);
}

function modelNotEnabledDenied(providerId, model) {
  return {
    allRateLimited: true,
    permanentDenied: {
      status: 403,
      code: "modelNotEnabled",
      message: `Model ${model} is not enabled for provider ${providerId}`,
    },
    retryAfter: null,
    retryAfterHuman: "",
    lastError: `Model ${model} is not enabled for provider ${providerId}`,
    lastErrorCode: 403,
  };
}

/**
 * Get provider credentials from localDb
 * Filters out unavailable accounts and returns the selected account based on strategy
 * @param {string} provider - Provider name
 * @param {Set<string>|string|null} excludeConnectionIds - Connection ID(s) to exclude (for retry with next account)
 * @param {string|null} model - Model name for per-model rate limit filtering
 */
export async function getProviderCredentials(provider, excludeConnectionIds = null, model = null, options = {}) {
  // Normalize to Set for consistent handling
  const excludeSet = excludeConnectionIds instanceof Set
    ? excludeConnectionIds
    : (excludeConnectionIds ? new Set([excludeConnectionIds]) : new Set());
  // Exclusion proxy-pool per turn (9RouterX): hanya jalur ROTASI
  // (no-auth + provider-level keyed) yang menghormatinya. Binding
  // per-koneksi / single proxyPoolId tidak pernah di-exclude.
  const excludeProxyPoolSet = options?.excludeProxyPoolIds instanceof Set
    ? options.excludeProxyPoolIds
    : (Array.isArray(options?.excludeProxyPoolIds)
      ? new Set(options.excludeProxyPoolIds) : new Set());
  // Rotasi habis karena exclusion + pool strict terlibat: jangan
  // diam-diam direct. Kembalikan id pool strict terakhir (urutan
  // daftar pool) sebagai intended + strictProxy, tanpa URL, supaya
  // gate proxyFetch menolak. Non-strict habis = direct seperti lama.
  const exhaustedStrictPoolId = (allPools, poolIds) => {
    if (poolIds.length === 0 || excludeProxyPoolSet.size === 0) return null;
    if (poolIds.some((id) => !excludeProxyPoolSet.has(id))) return null;
    const strict = (allPools || []).filter(
      (p) => p?.strictProxy === true && excludeProxyPoolSet.has(p.id));
    return strict.length > 0 ? strict[strict.length - 1].id : null;
  };
  const preferredConnectionId = options?.preferredConnectionId || null;
  // Scan2/4 pin keras: strict hanya dari jalur internal scan/probe.
  // Pin strict yang tidak eligible = 409 pinnedConnectionUnavailable,
  // TIDAK PERNAH rotasi ke akun lain. Non-strict (pin OmniRoute)
  // persis perilaku lama.
  const strictPreferredConnectionId = options?.strictPreferredConnectionId || null;
  // Batch C1 OCR: opt-in eksplisit — model asli yang ditegakkan
  // allowlist/disabled-nya sementara parameter `model` tetap kunci
  // semu lock/karantina/rotasi (ocr:<provider>, nol migrasi kunci).
  // Tanpa enforcementModel, kunci semu search/fetch/ocr tetap exempt.
  const enforcementModel = typeof options?.enforcementModel === "string"
    && options.enforcementModel.trim()
    ? options.enforcementModel.trim()
    : null;
  const gateModel = enforcementModel
    || (model && !isSyntheticLockKey(model) ? model : null);
  // Batch C3 dedicated search/fetch: disabledGateModel 'search'|'fetch'
  // hanya menggerbangi disabledModels (entri kanonik 'search'/'fetch'
  // di bawah kunci provider/alias/prefix). enabledModels tetap exempt:
  // gateModel null untuk kunci semu, jadi connectionAllowsModel tidak
  // pernah memaksa daftar kurasi jadi allowlist routing.
  const disabledGateModel = options?.disabledGateModel === "search"
    || options?.disabledGateModel === "fetch"
    ? options.disabledGateModel : null;
  const disabledTargetModel = disabledGateModel || gateModel;
  const pinnedUnavailable = () => ({
    allRateLimited: true,
    pinnedUnavailable: {
      status: 409,
      code: "pinnedConnectionUnavailable",
      message: `Akun terpin ${strictPreferredConnectionId} tidak tersedia untuk ${provider}/${model || ""}`,
    },
    retryAfter: null,
    retryAfterHuman: "",
    lastError: "pinnedConnectionUnavailable",
    lastErrorCode: 409,
  });
  // options.requestedModel (varian penanda konteks dari chat.js)
  // sengaja TIDAK dipakai untuk allowlist: cek memakai model final
  // hasil resolusi alias/combo, bukan nama yang diminta klien.
  // Acquire mutex to prevent race conditions
  const currentMutex = selectionMutex;
  let resolveMutex;
  selectionMutex = new Promise(resolve => { resolveMutex = resolve; });

  try {
    await currentMutex;

    // Resolve alias to provider ID (e.g., "kc" -> "kilocode")
    const providerId = resolveProviderId(provider);

    // disabledModels (per provider, kunci alias dan/atau providerId
    // seperti listing) ditegakkan di routing untuk semua provider,
    // bukan cuma disembunyikan dari /v1/models. Baca gagal =
    // fail-open persis listing (catch -> {}), bukan blokir semua.
    if (disabledTargetModel) {
      try {
        // Dynamic import: mock localDb lama di tes yang belum punya
        // getDisabledModels meledak saat export diakses — tertangkap
        // catch di bawah = fail-open, bukan crash routing.
        const { getDisabledModels } = await import("@/lib/localDb");
        const disabledByAlias = await getDisabledModels();
        const alias = PROVIDER_ID_TO_ALIAS[providerId] || null;
        const prefixes = [providerId, alias]
          .filter((p) => typeof p === "string" && p.trim());
        // Prefix node koneksi terpilih ikut jadi kunci dan prefix
        // yang distrip, persis pola sisi enabled: entri
        // "myprefix/model-b" di kunci provider dan kunci
        // "myprefix" sama-sama tertutup. Hanya prefix koneksi
        // provider ini — id sah ber-slash ("vendor/model") dan
        // prefix provider lain tidak ikut distrip/ditolak.
        // Koneksi hanya dibaca bila ada entri disabled; gagal
        // baca tidak menggugurkan penegakan kunci provider/alias.
        const hasDisabledEntries = disabledByAlias
          && typeof disabledByAlias === "object"
          && Object.values(disabledByAlias)
            .some((v) => Array.isArray(v) && v.length > 0);
        if (hasDisabledEntries) {
          try {
            const conns = await getProviderConnections(
              { provider: providerId, isActive: true });
            for (const c of conns || []) {
              const prefix = c?.providerSpecificData?.prefix;
              if (typeof prefix === "string" && prefix.trim()
                && !prefixes.includes(prefix.trim())) {
                prefixes.push(prefix.trim());
              }
            }
          } catch {
            // tetap tegakkan kunci provider/alias di bawah
          }
        }
        const target = normalizeModelIdForAllowlist(disabledTargetModel, prefixes);
        // Kunci disabled case-insensitive (C3), sama disabledSetFor.
        const knownLowerKeys = new Set(
          prefixes.map((key) => key.trim().toLowerCase()));
        const disabledIds = new Set(
          Object.entries(disabledByAlias || {})
            .filter(([key]) => knownLowerKeys.has(key.trim().toLowerCase()))
            .flatMap(([, entries]) => Array.isArray(entries) ? entries : []),
        );
        const disabledNormalized = new Set(
          [...disabledIds]
            .map((entry) => normalizeModelIdForAllowlist(entry, prefixes))
            .filter(Boolean),
        );
        if (target && disabledNormalized.has(target)) {
          if (strictPreferredConnectionId) {
            log.warn("AUTH", `${provider} | pin strict ${strictPreferredConnectionId} ditolak 409 pinnedConnectionUnavailable: model ${disabledTargetModel} disabled (disabledModels), pin tidak override disabled`);
            return pinnedUnavailable();
          }
          log.warn("AUTH", `${provider} | model ${disabledTargetModel} dinonaktifkan (disabledModels) [403 modelNotEnabled]`);
          return modelNotEnabledDenied(providerId, disabledTargetModel);
        }
      } catch {
        // fail-open: sama seperti listing saat DB tidak terbaca
      }
    }

    // Inject a virtual connection for no-auth free providers (with optional proxy pool from settings).
    // Deactivated dihormati: bila provider punya baris koneksi tersimpan
    // dan SEMUANYA nonaktif (isActive:false), koneksi virtual tidak
    // dikembalikan — jatuh ke jalur normal di bawah, yang tidak
    // menemukan koneksi aktif lalu mengembalikan null. Tanpa baris
    // koneksi sama sekali tetap virtual (itulah kasus normalnya), dan
    // baris aktif sebagian juga tetap virtual seperti sebelumnya.
    // Kecuali provider optionalAuth (mis. Kilo Gateway: API key opsional):
    // koneksi API key aktif milik user menang atas koneksi virtual; virtual
    // hanya fallback bila tidak ada koneksi aktif. Cek baris tersimpan hanya
    // untuk kasus no-auth ini.
    const noAuthEntry = FREE_PROVIDERS[providerId];
    let noAuthDeactivated = false;
    let noAuthUsesVirtual = false;
    if (noAuthEntry?.noAuth) {
      const stored = await getProviderConnections({ provider: providerId });
      noAuthDeactivated =
        stored.length > 0 && stored.every((c) => c?.isActive === false);
      if (noAuthDeactivated) {
        log.warn("AUTH", `${provider} | no-auth provider deactivated (all stored connections inactive), no virtual connection`);
      }
      const hasActiveStored = stored.some((c) => c?.isActive !== false);
      noAuthUsesVirtual = !noAuthDeactivated
        && (noAuthEntry.optionalAuth !== true || !hasActiveStored);
    }
    if (noAuthEntry?.noAuth && noAuthEntry.optionalAuth !== true && strictPreferredConnectionId) {
      // Provider noAuth murni tidak punya akun nyata untuk dipin.
      return pinnedUnavailable();
    }
    if (noAuthUsesVirtual) {
      if (strictPreferredConnectionId) {
        // optionalAuth tanpa koneksi user aktif: jangan diam-diam pakai koneksi virtual.
        return pinnedUnavailable();
      }
      const settings = await getSettings();
      const override = (settings.providerStrategies || {})[providerId] || {};
      const strategy = override.rotateStrategy || "none";
      let pickedId = override.proxyPoolId || null;
      let rotated = false;
      let exhaustedStrictId = null;
      if (strategy !== "none") {
        const allPools = await getProxyPools({ isActive: true });
        const poolIds = allPools.filter(p => p.proxyUrl).map(p => p.id);
        pickedId = pickProxyPoolId(poolIds, strategy, providerId, excludeProxyPoolSet);
        rotated = pickedId !== null;
        if (!pickedId) exhaustedStrictId = exhaustedStrictPoolId(allPools, poolIds);
      }
      const resolvedProxy = await resolveConnectionProxyConfig({ proxyPoolId: pickedId || "" });
      return {
        id: "noauth",
        connectionName: "Public",
        isActive: true,
        accessToken: "public",
        providerSpecificData: {
          connectionProxyEnabled: resolvedProxy.connectionProxyEnabled,
          connectionProxyUrl: resolvedProxy.connectionProxyUrl,
          connectionNoProxy: resolvedProxy.connectionNoProxy,
          connectionProxyPoolId: resolvedProxy.proxyPoolId || exhaustedStrictId || null,
          connectionProxyPoolRotated: rotated,
          vercelRelayUrl: resolvedProxy.vercelRelayUrl || "",
          strictProxy: resolvedProxy.strictProxy === true || !!exhaustedStrictId,
        },
      };
    }

    const connections = await getProviderConnections({ provider: providerId, isActive: true });
    log.debug("AUTH", `${provider} | total connections: ${connections.length}, excludeIds: ${excludeSet.size > 0 ? [...excludeSet].join(",") : "none"}, model: ${model || "any"}`);

    if (connections.length === 0) {
      if (strictPreferredConnectionId) return pinnedUnavailable();
      log.warn("AUTH", `No credentials for ${provider}`);
      return null;
    }

    // Antigravity quota cache is lazy: only populated after that account returns 409/429.
    const isAntigravity = providerId === "antigravity";
    const antigravityQuotaCache = isAntigravity && model ? getAntigravityQuotaCache() : null;

    // Allowlist per koneksi: koneksi yang tidak mengizinkan model
    // final ini tidak pernah dipilih, walau koneksi lain provider
    // sama mengizinkannya (merge longgar dilarang).
    const allowlistDeniedIds = new Set(
      connections
        .filter((c) => !connectionAllowsModel(
          c, providerId, gateModel, enforcementModel !== null))
        .map((c) => c.id),
    );

    // Filter out model-locked, excluded, and Antigravity quota-exhausted connections.
    const availableConnections = connections.filter(c => {
      if (excludeSet.has(c.id)) return false;
      if (allowlistDeniedIds.has(c.id)) return false;
      if (isModelLockActive(c, model)) return false;
      // Karantina permanen model+koneksi: jangan coba lagi sampai
      // config koneksi berubah (fingerprint tidak lagi cocok).
      if (getModelQuarantine(c, model)) return false;
      // Antigravity: skip if live quota exhausted for this model
      if (isAntigravity && model && antigravityQuotaCache) {
        const connQuotas = antigravityQuotaCache.get(c.id);
        const quota = getAntigravityModelQuota(connQuotas, model) || connQuotas?.[model];
        if (quota && quota.remainingPercentage <= 0 && quota.resetAt && new Date(quota.resetAt).getTime() > Date.now()) {
          const account = c.id?.slice(0, 8) || "unknown";
          log.info("AG_QUOTA", `${account} | CACHE_BLOCK ${model} — skip upstream until ${quota.resetAt}`);
          return false;
        }
      }
      return true;
    });

    log.debug("AUTH", `${provider} | available: ${availableConnections.length}/${connections.length}`);
    connections.forEach(c => {
      const excluded = excludeSet.has(c.id);
      const locked = isModelLockActive(c, model);
      if (excluded || locked) {
        const lockUntil = getEarliestModelLockUntil(c);
        log.debug("AUTH", `  → ${c.id?.slice(0, 8)} | ${excluded ? "excluded" : ""} ${locked ? `modelLocked(${model}) until ${lockUntil}` : ""}`);
      }
    });

    if (strictPreferredConnectionId
      && !availableConnections.some((c) => c.id === strictPreferredConnectionId)) {
      // Excluded / allowlist / lock / karantina / kuota AG: pin
      // strict tidak eligible — 409, nol rotasi. Alasan allowlist
      // dicatat eksplisit (C3), bukan senyap.
      const reason = allowlistDeniedIds.has(strictPreferredConnectionId)
        ? `allowlist enabledModels tidak mengizinkan model ${gateModel}, pin tidak override allowlist`
        : "koneksi tidak eligible (excluded/lock/karantina/kuota)";
      log.warn("AUTH", `${provider} | pin strict ${strictPreferredConnectionId} ditolak 409 pinnedConnectionUnavailable: ${reason}`);
      return pinnedUnavailable();
    }
    if (preferredConnectionId
      && allowlistDeniedIds.has(preferredConnectionId)
      && availableConnections.length > 0) {
      // Pin non-strict tidak override allowlist: fallback ke koneksi
      // lain yang mengizinkan, dicatat supaya tidak senyap (C3).
      log.warn("AUTH", `${provider} | pin non-strict ${preferredConnectionId} fallback karena allowlist enabledModels tidak mengizinkan model ${gateModel}; memakai koneksi lain`);
    }
    if (availableConnections.length === 0) {
      // Semua kandidat yang belum dicoba ditolak allowlist per
      // koneksi: penolakan permanen terstruktur modelNotEnabled,
      // bukan null (handler membungkus 404/503) dan tanpa lock.
      // Campuran allowlist-ditolak + lock sementara pada koneksi
      // yang MENGIZINKAN model bukan permanen: lock-nya yang
      // menjawab di bawah.
      const candidates = connections.filter((c) => !excludeSet.has(c.id));
      if (candidates.length > 0
        && candidates.every((c) => allowlistDeniedIds.has(c.id))) {
        log.warn("AUTH", `${provider} | model ${gateModel} tidak diizinkan allowlist koneksi mana pun [403 modelNotEnabled]`);
        return modelNotEnabledDenied(providerId, gateModel);
      }
      // Find earliest persistent lock or lazy Antigravity quota-cache reset for retry timing.
      const lockedConns = connections.filter(c => isModelLockActive(c, model));
      const expiries = lockedConns.map(c => getEarliestModelLockUntil(c)).filter(Boolean);
      if (isAntigravity && model && antigravityQuotaCache) {
        connections.forEach((c) => {
          const connQuotas = antigravityQuotaCache.get(c.id);
          const quota = getAntigravityModelQuota(connQuotas, model) || connQuotas?.[model];
          const resetAt = quota?.resetAt;
          if (resetAt && new Date(resetAt).getTime() > Date.now()) expiries.push(resetAt);
        });
      }
      const earliest = expiries.sort()[0] || null;
      // Semua koneksi terkarantina permanen untuk model ini (atau tidak
      // ada lock sementara yang memberi waktu retry): kembalikan
      // penolakan permanennya apa adanya — bukan 503 + retry-after.
      // Campuran karantina + lock sementara BUKAN permanen
      // provider-wide: koneksi yang terkunci sementara masih bisa
      // melayani model ini setelah lock habis, jadi cabang earliest
      // di bawah yang menjawab (allRateLimited + retryAfter lock).
      // Koneksi sehat di campuran sudah terpilih di atas.
      const quarantined = connections
        .map(c => getModelQuarantine(c, model))
        .filter(Boolean);
      if (quarantined.length > 0
        && (quarantined.length === connections.length || !earliest)) {
        const denied = quarantined[0];
        log.warn("AUTH", `${provider} | model ${model || "all"} terkarantina permanen [${denied.status} ${denied.code}] sampai config berubah`);
        return {
          allRateLimited: true,
          permanentDenied: {
            status: denied.status || 403,
            code: denied.code,
            message: denied.message || "Model not allowed for this connection",
          },
          retryAfter: null,
          retryAfterHuman: "",
          lastError: denied.message || null,
          lastErrorCode: denied.status || 403,
        };
      }
      if (earliest) {
        const earliestConn = lockedConns[0];
        log.warn("AUTH", `${provider} | all ${connections.length} accounts locked for ${model || "all"} (${formatRetryAfter(earliest)}) | lastError=${earliestConn?.lastError?.slice(0, 50)}`);
        return {
          allRateLimited: true,
          retryAfter: earliest,
          retryAfterHuman: formatRetryAfter(earliest),
          lastError: earliestConn?.lastError || null,
          lastErrorCode: earliestConn?.errorCode || null
        };
      }
      log.warn("AUTH", `${provider} | all ${connections.length} accounts unavailable`);
      return null;
    }

    const settings = await getSettings();
    // Per-provider strategy overrides global setting.
    // Valid strategies: "round-robin" (default since 9RouterX #270), "fill-first" (priority order),
    // "round-robin" (least-recently-used + sticky consecutive-use window),
    // "least-used" (Fase 2: fewest recorded uses first). Unknown values
    // fall back to fill-first inside pickRotationAccount.
    const providerOverride = (settings.providerStrategies || {})[providerId] || {};
    const strategy = providerOverride.fallbackStrategy || settings.fallbackStrategy || "round-robin";

    let connection;
    if (strictPreferredConnectionId) {
      connection = availableConnections.find((c) => c.id === strictPreferredConnectionId);
    }
    // Pin to preferred connection if specified and available
    if (!connection && preferredConnectionId) {
      connection = availableConnections.find((c) => c.id === preferredConnectionId);
      if (connection) {
        log.info("AUTH", `${provider} | pinned to ${connection.id?.slice(0, 8)} (${connection.name || connection.email || "unnamed"})`);
      }
    }
    if (!connection) {
      // Session stickiness (Fase 2): the same client session keeps the
      // account it already used while that account stays healthy; the pin
      // lives in pickRotationAccount and is dropped when the account is
      // no longer available, so a 429/cooldown still rotates away.
      const sessionId = options?.sessionId || null;
      const { connection: picked, persist } = pickRotationAccount(availableConnections, {
        strategy,
        stickyLimit: providerOverride.stickyRoundRobinLimit || settings.stickyRoundRobinLimit || 5,
        sessionId,
        provider: providerId,
        model,
      });
      connection = picked;
      // Persist rotation bookkeeping (lastUsedAt / consecutiveUseCount /
      // usageCount). fill-first tracks nothing and writes nothing, as before.
      if (connection && persist) {
        await updateProviderConnection(connection.id, persist);
      }
    }

    // Provider-level proxy (Omni-style Provider Proxy chip): applies
    // only when the account itself has no pool/legacy proxy. An
    // explicit "__none__" on the account always wins (direct).
    let proxySpecificData = connection.providerSpecificData || {};
    const hasOwnProxy =
      proxySpecificData.proxyPoolId ||
      (proxySpecificData.connectionProxyEnabled === true && proxySpecificData.connectionProxyUrl);
    let proxyPoolRotated = false;
    let exhaustedStrictId = null;
    if (!hasOwnProxy && (providerOverride.proxyPoolId || providerOverride.rotateStrategy)) {
      let pickedId = providerOverride.proxyPoolId || null;
      const rotateStrategy = providerOverride.rotateStrategy || "none";
      if (rotateStrategy !== "none") {
        const allPools = await getProxyPools({ isActive: true });
        const poolIds = allPools.filter((pool) => pool.proxyUrl).map((pool) => pool.id);
        pickedId = pickProxyPoolId(poolIds, rotateStrategy, providerId, excludeProxyPoolSet);
        proxyPoolRotated = pickedId !== null;
        if (!pickedId) exhaustedStrictId = exhaustedStrictPoolId(allPools, poolIds);
      }
      if (pickedId) proxySpecificData = { ...proxySpecificData, proxyPoolId: pickedId };
    }
    const resolvedProxy = await resolveConnectionProxyConfig(proxySpecificData);

    return {
      authType: connection.authType,
      apiKey: connection.apiKey,
      accessToken: connection.accessToken,
      refreshToken: connection.refreshToken,
      idToken: connection.idToken,
      expiresAt: connection.expiresAt,
      expiresIn: connection.expiresIn,
      lastRefreshAt: connection.lastRefreshAt,
      projectId: connection.projectId,
      connectionName: connection.displayName || connection.name || connection.email || connection.id,
      copilotToken: connection.providerSpecificData?.copilotToken,
      providerSpecificData: {
        ...(connection.providerSpecificData || {}),
        connectionProxyEnabled: resolvedProxy.connectionProxyEnabled,
        connectionProxyUrl: resolvedProxy.connectionProxyUrl,
        connectionNoProxy: resolvedProxy.connectionNoProxy,
        connectionProxyPoolId: resolvedProxy.proxyPoolId || exhaustedStrictId || null,
        connectionProxyPoolRotated: proxyPoolRotated,
        vercelRelayUrl: resolvedProxy.vercelRelayUrl || "",
        strictProxy: resolvedProxy.strictProxy === true || !!exhaustedStrictId,
      },
      connectionId: connection.id,
      // Include current status for optimization check
      testStatus: connection.testStatus,
      lastError: connection.lastError,
      // Pass full connection for clearAccountError to read modelLock_* keys
      _connection: connection
    };
  } finally {
    if (resolveMutex) resolveMutex();
  }
}

/**
 * Mark account+model as unavailable — locks modelLock_${model} in DB.
 * All errors (429, 401, 5xx, etc.) lock per model, not per account.
 * @param {string} connectionId
 * @param {number} status - HTTP status code from upstream
 * @param {string} errorText
 * @param {string|null} provider
 * @param {string|null} model - The specific model that triggered the error
 * @returns {{ shouldFallback: boolean, cooldownMs: number }}
 */
export async function markAccountUnavailable(connectionId, status, errorText, provider = null, model = null, resetsAtMs = null, errorCode = null) {
  if (!connectionId || connectionId === "noauth") return { shouldFallback: false, cooldownMs: 0 };
  const connections = await getProviderConnections({ provider });
  const conn = connections.find(c => c.id === connectionId);
  const backoffLevel = conn?.backoffLevel || 0;

  // Penolakan permanen model (403 + kode terstruktur, mis.
  // model_not_allowed): NOL lock/cooldown, karantina model+koneksi
  // sampai config berubah. Model saudara di koneksi yang sama tetap
  // jalan; fallback ke akun/model lain boleh sekali jalan.
  const permanentCode = classifyPermanentModelError(status, errorCode);
  if (permanentCode) {
    const reason = typeof errorText === "string" ? errorText.slice(0, 200) : "Provider error";
    if (conn && model) {
      await updateProviderConnection(connectionId, {
        ...buildModelQuarantineUpdate(model, {
          status, code: permanentCode, message: reason,
          fingerprint: connectionConfigFingerprint(conn),
        }),
        lastError: reason,
        errorCode: status,
        lastErrorAt: new Date().toISOString(),
      });
    }
    log.warn("AUTH", `${conn?.displayName || conn?.name || connectionId.slice(0, 8)} model ${model} terkarantina permanen [${status} ${permanentCode}] sampai config berubah`);
    return {
      shouldFallback: true, cooldownMs: 0, permanent: true,
      errorCode: permanentCode, scope: "model",
    };
  }

  // GitHub premium-request exhaustion is account-wide until the next UTC month.
  const githubResetAtMs = githubMonthlyResetMs(status, errorText, provider);

  // Provider-specific precise cooldown (e.g. codex usage_limit_reached resets_at) overrides backoff
  let shouldFallback, cooldownMs, newBackoffLevel;
  if (githubResetAtMs) {
    shouldFallback = true;
    cooldownMs = githubResetAtMs - Date.now();
    newBackoffLevel = 0;
  } else if (resetsAtMs && resetsAtMs > Date.now()) {
    shouldFallback = true;
    // Precise provider-supplied reset (Fase 2: Retry-After header parsed in
    // parseUpstreamError, or a provider quota API such as Antigravity's).
    // Honoured as-is up to MAX_RATE_LIMIT_COOLDOWN_MS — the header value
    // itself is already capped at the same ceiling when parsed — instead of
    // the exponential-backoff guess. Antigravity quota resets are exempt
    // from the cap, as before.
    cooldownMs = resolveProviderId(provider) === "antigravity"
      ? resetsAtMs - Date.now()
      : Math.min(resetsAtMs - Date.now(), MAX_RATE_LIMIT_COOLDOWN_MS);
    newBackoffLevel = 0;
  } else {
    // Fase B item 17 — per-provider "jeda percobaan setelah rate limit"
    // (providerStrategies[providerId].retryDelayMs, detik→ms di UI detail
    // provider). Dipakai sebagai base exponential backoff; tanpa setelan
    // tetap BACKOFF_CONFIG.base (2 dtk). Dibatasi 1–3600 dtk.
    let retryDelayMs;
    try {
      const settings = await getSettings();
      const override = (settings.providerStrategies || {})[resolveProviderId(provider)] || {};
      const raw = Number(override.retryDelayMs);
      if (Number.isFinite(raw) && raw >= 1000 && raw <= 3600000) retryDelayMs = raw;
    } catch { /* settings read is best-effort on the error path */ }
    ({ shouldFallback, cooldownMs, newBackoffLevel } = checkFallbackError(status, errorText, backoffLevel, resolveProviderId(provider), retryDelayMs, errorCode));
  }
  if (!shouldFallback) return { shouldFallback: false, cooldownMs: 0 };

  // Omni-style rate-limit protection toggle (Tidak terlindungi /
  // Terlindungi on the provider detail row): a protected account rests
  // at least 60s after a 429 without a provider reset time, instead of
  // being retried on the short default backoff.
  if (
    status === 429 &&
    !(resetsAtMs && resetsAtMs > Date.now()) &&
    conn?.providerSpecificData?.rateLimitProtection === true
  ) {
    cooldownMs = Math.max(cooldownMs, 60000);
  }

  const reason = typeof errorText === "string" ? errorText.slice(0, 200) : "Provider error";
  // 9RouterX #269: account-wide refusals lock every model on the key;
  // model refusals lock only that model and must not mark the whole
  // connection unavailable for sibling models.
  const scope = githubResetAtMs ? "account" : classifyErrorScope(status, errorText, model);
  const lockUpdate = buildModelLockUpdate(scope === "account" ? null : model, cooldownMs);

  // Eligible turns (#274 adaptasi): turn gagal yang mengunci akun tidak
  // mengonsumsi jendela sticky round-robin — kembalikan hitungan seleksi.
  const refund = refundConsecutiveUse(conn);
  await updateProviderConnection(connectionId, {
    ...lockUpdate,
    ...(refund || {}),
    ...(scope === "account" ? { testStatus: "unavailable" } : {}),
    lastError: reason,
    errorCode: status,
    lastErrorAt: new Date().toISOString(),
    backoffLevel: newBackoffLevel ?? backoffLevel
  });

  const lockKey = Object.keys(lockUpdate)[0];
  const connName = conn?.displayName || conn?.name || conn?.email || connectionId.slice(0, 8);
  log.warn("AUTH", `${connName} locked ${lockKey} for ${Math.round(cooldownMs / 1000)}s [${status}]`);

  if (provider && status && reason) {
    console.error(`❌ ${provider} [${status}]: ${reason}`);
  }

  return { shouldFallback: true, cooldownMs, scope };
}

/**
 * Clear account error status on successful request.
 * - Clears modelLock_${model} (the model that just succeeded)
 * - Lazy-cleans any other expired modelLock_* keys
 * - Resets error state only if no active locks remain
 * @param {string} connectionId
 * @param {object} currentConnection - credentials object (has _connection) or raw connection
 * @param {string|null} model - model that succeeded
 */
export async function clearAccountError(connectionId, currentConnection, model = null) {
  if (!connectionId || connectionId === "noauth") return;
  const conn = currentConnection._connection || currentConnection;
  const now = Date.now();
  const allLockKeys = Object.keys(conn).filter(k => k.startsWith("modelLock_"));
  const allQuarantineKeys = Object.keys(conn)
    .filter(k => k.startsWith(MODEL_QUARANTINE_PREFIX) && conn[k]);

  if (!conn.testStatus && !conn.lastError && allLockKeys.length === 0
    && allQuarantineKeys.length === 0) return;

  // Keys to clear: current model's lock + all expired locks
  const keysToClear = allLockKeys.filter(k => {
    if (model && k === `modelLock_${model}`) return true; // succeeded model
    if (model && k === "modelLock___all") return true;    // account-level lock
    const expiry = conn[k];
    return expiry && new Date(expiry).getTime() <= now;   // expired
  });
  // Model yang baru sukses jelas tidak lagi ditolak permanen.
  if (model && conn[`${MODEL_QUARANTINE_PREFIX}${model}`]) {
    keysToClear.push(`${MODEL_QUARANTINE_PREFIX}${model}`);
  }

  if (keysToClear.length === 0 && conn.testStatus !== "unavailable" && !conn.lastError) return;

  // Check if any active locks/quarantines remain after clearing
  const remainingActiveLocks = [
    ...allLockKeys.filter(k => {
      if (keysToClear.includes(k)) return false;
      const expiry = conn[k];
      return expiry && new Date(expiry).getTime() > now;
    }),
    ...allQuarantineKeys.filter(k => !keysToClear.includes(k)),
  ];

  const clearObj = Object.fromEntries(keysToClear.map(k => [k, null]));

  // Only reset error state if no active locks remain
  if (remainingActiveLocks.length === 0) {
    Object.assign(clearObj, {
      testStatus: "active",
      lastError: null,
      errorCode: null,
      lastErrorAt: null,
      backoffLevel: 0
    });
  }

  await updateProviderConnection(connectionId, clearObj);
}

// Adopted from 9Router d70dace (MIT, decolua): a 429 lock keeps the upstream
// reset deadline, so a limit reset / quota bought outside the router stays
// locked until the old deadline. A fresh dashboard usage read that proves
// capacity releases the lock. 401/403, soft failures, and a 429 landing
// during the read keep the lock. (Upstream background Claude/Codex probes
// need quota-recovery modules YurRouter does not have yet — not ported here.)
const RATE_LIMIT_STATUS = 429;

function getWindowRemainingPercent(window) {
  if (!window || typeof window !== "object" || window.unlimited) return null;
  if (typeof window.remainingPercentage === "number") return window.remainingPercentage;
  const total = Number(window.total);
  const used = Number(window.used);
  if (total > 0 && Number.isFinite(used)) return ((total - used) / total) * 100;
  return null;
}

/** Measured windows as [key, remainingPercent] pairs (unlimited/unmeasured dropped). */
function measuredWindows(quotas) {
  return Object.entries(quotas || {})
    .map(([k, w]) => [k, getWindowRemainingPercent(w)])
    .filter(([, v]) => v !== null);
}

/**
 * Whether a usage read proves the limit behind one lock key is free again.
 * Per-lock: a multi-model provider's exhausted unrelated model must not block
 * release, and Codex needs a measured window — limitReached defaults false
 * when rate_limit is absent, which alone proves nothing.
 */
function isLockReleasedByUsage(provider, usage, lockKey) {
  const model = lockKey === MODEL_LOCK_ALL ? null : lockKey.slice(MODEL_LOCK_PREFIX.length);
  const windows = measuredWindows(usage.quotas);
  if (resolveProviderId(provider) === "codex") {
    const pick = (prefix) => windows.filter(([k]) => prefix ? k.startsWith(`${prefix}_`) : !k.includes("_"));
    if (model && model.toLowerCase().includes("spark")) {
      const w = pick("spark");
      return usage.sparkLimitReached === false && w.length > 0 && w.every(([, v]) => v > 0);
    }
    if (model && model.toLowerCase().includes("review")) {
      const w = pick("review");
      return usage.reviewLimitReached === false && w.length > 0 && w.every(([, v]) => v > 0);
    }
    const w = pick(null);
    return usage.limitReached === false && w.length > 0 && w.every(([, v]) => v > 0);
  }
  if (model) {
    const m = model.toLowerCase();
    const matching = windows.filter(([k]) => {
      const key = k.toLowerCase();
      return key === m || key.includes(m);
    });
    if (matching.length) {
      const account = windows.filter(([k]) => /^(session|weekly) \(/.test(k.toLowerCase()));
      return matching.every(([, v]) => v > 0) && account.every(([, v]) => v > 0);
    }
  }
  return windows.length > 0 && windows.every(([, v]) => v > 0);
}

/**
 * Unlock a 429-limited account when a usage read shows quota available again.
 * @returns {Promise<boolean>} true when the account was unlocked
 */
export async function releaseRateLimitFromUsage(connectionId, usage, readStartedAt) {
  if (!usage?.quotas || usage.message) return false;
  // Re-read: a fresh 429 may have landed while usage was in flight.
  const conn = await getProviderConnectionById(connectionId);
  if (!conn || Number(conn.errorCode) !== RATE_LIMIT_STATUS) return false;
  if (new Date(conn.lastErrorAt).getTime() > readStartedAt) return false;

  const now = Date.now();
  const lockKeys = Object.keys(conn).filter((k) => k.startsWith(MODEL_LOCK_PREFIX) && conn[k]);
  const activeLocks = lockKeys.filter((k) => new Date(conn[k]).getTime() > now);
  let released;
  if (activeLocks.length) {
    released = activeLocks.filter((k) => isLockReleasedByUsage(conn.provider, usage, k));
    if (released.length === 0) return false;
  } else {
    if (!isLockReleasedByUsage(conn.provider, usage, MODEL_LOCK_ALL)) return false;
    released = [];
  }

  const update = Object.fromEntries(lockKeys
    .filter((k) => released.includes(k) || !activeLocks.includes(k))
    .map((k) => [k, null]));
  if (released.length === activeLocks.length) {
    Object.assign(update, { testStatus: "active", lastError: null, errorCode: null, lastErrorAt: null, backoffLevel: 0 });
  }
  await updateProviderConnection(conn.id, update);
  log.info("AUTH", `${conn.provider} | usage shows quota available, released ${released.length || "stale"} 429 lock(s) for ${conn.id?.slice(0, 8)}`);
  return true;
}

/**
 * Kandidat pertama saja (sinkron): Bearer > x-api-key > x-goog-api-key
 * > ?key=. Hanya untuk log/kompatibilitas — keputusan auth wajib
 * resolveValidApiKey() supaya Bearer basi tidak memblokir x-api-key
 * valid (Claude Code 2.1.353, lihat lib/yur/apiKeyAuth.js).
 */
export function extractApiKey(request) {
  return extractFirstApiKey(request);
}

export { extractApiKeyCandidates };

/**
 * Key valid pertama dari semua kandidat header/query, atau null.
 * Cache per request dibagi dengan keyAccess/rateLimit/quota.
 */
export async function resolveValidApiKey(request) {
  return resolveValidApiKeyWith(request, { validate: validateApiKey });
}

/**
 * Validate API key (optional - for local use can skip)
 */
export async function isValidApiKey(apiKey) {
  if (!apiKey) return false;
  return await validateApiKey(apiKey);
}
