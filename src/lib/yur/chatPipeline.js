// YurRouter Fase 4 (worker A) — WIRING pipeline chat.
//
// Modul Fase 3 (circuitBreaker, guardrails, responseCache, fairshare,
// rtk, persona) di-wire ke jalur chat lewat SATU orchestrator ini.
// chat.js hanya: (1) beginChatPipeline() sesudah auth/keyAccess/
// masking/kompresi/bypass, (2) ctx.tryTarget() membungkus dispatch
// handleChatCore di handleSingleModelChat — fungsi coba-satu-target
// yang SAMA dipakai jalur single, combo, fusion, adapter, smart, dan
// nested combo, (3) ctx.finish() pada respons final non-chaos.
//
// Urutan runtime: auth (chat.js) → guardrails inbound → cache lookup
// (non-stream) → fairshare → pilih target (chat.js/combo) → circuit
// breaker → RTK lalu Persona → dispatch → guardrails outbound →
// cache store → metrics/fairshare-add.
//
// Gerbang berlapis, semua default OFF:
//   - Flag env (featureFlags.js): circuitBreaker, guardrails,
//     responseCache, fairshare, rtk, persona, gcf, webExecutors.
//     Flag OFF = fitur mati total; semuanya OFF = beginChatPipeline
//     mengembalikan null dan
//     chat.js menjalankan perilaku lama persis (tanpa clone body,
//     tanpa baca respons).
//   - Guardrails/cache/RTK/Persona JUGA butuh opt-in per combo di
//     settings.comboStrategies[<namaCombo>].pipeline (numpang field
//     comboStrategies yang sudah ada — pola yang sama dengan
//     chaosMode/contextCompression; TIDAK ada skema DB baru):
//       pipeline: {
//         guardrails: { mode: "shadow"|"enforce",   // default shadow
//                       inboundSchema, outboundSchema,
//                       outboundTarget: "body"|"content" },
//         cache: true | { enabled, maxTemperature },
//         rtk: true | { enabled, style, maxLines, filters, categories },
//         persona: { enabled, presets, bindings, globalExcludes },
//         gcf: true | { enabled },          // padatkan tool-output JSON tabular
//         webExecutors: true | { enabled, accountId }, // slot pool sesi web
//       }
//     GCF/WebExecutors di-wire 2 Des 2026 (Persona sudah sejak Fase 4).
//     Pool web default (defaultWebExecutorPool) digerbang flag env yang
//     sama; acquire "flag-off" dari pool = fail-open tanpa slot.
//     Untuk model langsung / auto/smart, <namaCombo> = model yang
//     diminta client, jadi config bisa dipasang di nama itu juga.
//   - Persona JUGA bisa scoped dari settings.persona (diatur di kartu
//     Persona Pengaturan): binding per combo (semua isi combo kena),
//     per provider (semua model provider kena), per model
//     ("provider/model", hanya model itu). Prioritas combo > provider
//     > model. Persona pipeline per combo lama tetap jalan sebagai
//     sumber combo di bawah binding combo scoped, di atas provider.
//   - Fairshare per API key: flag + settings.fairshare
//     { mode: "shadow"|"enforce", limitTokensPerWindow } (numpang
//     blob settings; fallback env YUR_FAIRSHARE_MODE /
//     YUR_FAIRSHARE_LIMIT_TOKENS). Default mode shadow: hitung/log
//     share tanpa pernah menolak. Enforce hanya menolak bila limit
//     terpasang dan terlampaui.
//   - Circuit breaker per target "provider/model": flag saja (tanpa
//     config combo), ambang default modul (5 kegagalan, reset 30 dtk,
//     half-open 1 probe).
//
// Cache key WAJIB memuat id API key (tenantId = id key record bila
// diketahui, selain itu hash SHA-256 key mentah, "local" untuk mode
// tanpa key) — respons satu key tidak pernah disajikan ke key lain.
// Hanya respons 2xx non-stream yang lolos guardrails outbound yang
// disimpan; request harus cacheable (temperature deterministik,
// tanpa tools — lihat isCacheableRequest).
//
// Semua hook fail-open kecuali keputusan eksplisit mode enforce
// (guardrails/fairshare) dan breaker yang sedang OPEN: error internal
// pipeline tidak boleh mematikan request.

import { createHash } from "node:crypto";
import { isEnabled } from "./featureFlags.js";
import { breakerFor } from "./circuitBreaker.js";
import { createGuardrails } from "./guardrails.js";
import {
  defaultResponseCache,
  buildResponseCacheKey,
  isCacheableRequest,
  requestCacheDirectives,
  responseCacheStoreBlocked,
} from "./responseCache.js";
import { defaultFairShare } from "./fairshare.js";
import { compressToolMessages, injectStyleDirective } from "./rtk.js";
import { isTokenSaverBypassed } from "open-sse/config/runtimeConfig.js";
import { hasUpstreamSetCookie, hasCacheStoreBlocked } from "open-sse/utils/upstreamHeaders.js";
import { resolvePersona, resolvePersonaStack } from "./persona.js";
import { personaSettingsHasBindings } from "./pipelineSettings.js";
import { compactTabular } from "./gcf.js";
import { defaultWebExecutorPool } from "./webExecutors.js";
import {
  extractCacheControl,
  extractCachedTokens,
  planCacheAffinity,
  preserveCacheControl,
  promptCacheKey,
} from "./promptCache.js";

export const PIPELINE_FLAGS = Object.freeze([
  "circuitBreaker",
  "guardrails",
  "responseCache",
  "fairshare",
  "rtk",
  "persona",
  "gcf",
  "webExecutors",
  "promptCache",
]);

/** Ada flag pipeline yang menyala? (cek murah sebelum import berat) */
export function anyPipelineFlagEnabled(opts = {}) {
  return PIPELINE_FLAGS.some((name) => flagOn(name, opts));
}

function flagOn(name, opts = {}) {
  if (opts.flags && Object.prototype.hasOwnProperty.call(opts.flags, name)) {
    return Boolean(opts.flags[name]);
  }
  if (opts.flags) return false; // peta flag eksplisit (test): absen = mati
  return isEnabled(name, opts.env ? { env: opts.env, storage: null } : {});
}

/** Id API key untuk cache/fairshare — tidak pernah key mentah. */
export function apiKeyIdOf({ apiKey = null, keyId = null } = {}) {
  if (keyId) return String(keyId);
  if (apiKey) {
    return `key:${createHash("sha256").update(String(apiKey)).digest("hex").slice(0, 32)}`;
  }
  return null;
}

function asConfigObject(value) {
  if (value === true) return {};
  if (value && typeof value === "object" && !Array.isArray(value)) return value;
  return null;
}

function normalizeMode(value, fallback = "shadow") {
  return value === "enforce" || value === "shadow" ? value : fallback;
}

/**
 * Resolusi config pipeline efektif satu request. Murni (tanpa I/O):
 * config per combo dibaca dari comboStrategies[comboName].pipeline,
 * fairshare dari settings.fairshare / env.
 */
export function resolvePipelineConfig({
  comboName = null,
  comboStrategies = null,
  settings = null,
  env = null,
  flags = null,
  headers = null,
  tokenSaverBypassed = null,
} = {}) {
  // Header x-yurrouter-token-saver: off (alias x-9router-*) mematikan
  // token saver pipeline (RTK mesin B + GCF) per-request, sama
  // seperti mesin A/REA di chatCore dan kompresi konteks di chat.js.
  const saverBypassed = tokenSaverBypassed != null
    ? Boolean(tokenSaverBypassed)
    : isTokenSaverBypassed(headers);
  const flagOpts = { flags, env };
  const raw = (comboName && comboStrategies?.[comboName]?.pipeline) || {};

  const guardrailsCfg = asConfigObject(raw.guardrails);
  const guardrails = {
    active: Boolean(
      flagOn("guardrails", flagOpts) && guardrailsCfg
      && guardrailsCfg.enabled !== false
      && (guardrailsCfg.inboundSchema || guardrailsCfg.outboundSchema),
    ),
    mode: normalizeMode(guardrailsCfg?.mode),
    inboundSchema: guardrailsCfg?.inboundSchema ?? null,
    outboundSchema: guardrailsCfg?.outboundSchema ?? null,
    outboundTarget: guardrailsCfg?.outboundTarget === "content" ? "content" : "body",
  };

  const cacheCfg = asConfigObject(raw.cache);
  const cache = {
    active: Boolean(flagOn("responseCache", flagOpts) && cacheCfg && cacheCfg.enabled !== false),
    maxTemperature: Number.isFinite(cacheCfg?.maxTemperature) ? cacheCfg.maxTemperature : 0,
  };

  const rtkCfg = asConfigObject(raw.rtk);
  const rtk = {
    active: Boolean(flagOn("rtk", flagOpts) && rtkCfg && rtkCfg.enabled !== false && !saverBypassed),
    bypassed: saverBypassed,
    style: typeof rtkCfg?.style === "string" ? rtkCfg.style : null,
    maxLines: Number.isFinite(rtkCfg?.maxLines) ? rtkCfg.maxLines : 0,
    filters: rtkCfg?.filters || undefined,
    categories: rtkCfg?.categories || undefined,
  };

  const personaCfg = asConfigObject(raw.persona);
  // Persona scoped (settings.persona): provider/model target baru
  // diketahui per percobaan di tryTarget, jadi di sini cukup syarat
  // kasar — flag nyala + ada preset + ada binding scope apa pun.
  const scopedCfg = asConfigObject(settings?.persona);
  const scoped = {
    presets: Array.isArray(scopedCfg?.presets) ? scopedCfg.presets : [],
    bindings: asConfigObject(scopedCfg?.bindings) || {},
    globalExcludes: Array.isArray(scopedCfg?.globalExcludes) ? scopedCfg.globalExcludes : [],
    stacking: scopedCfg?.stacking === true,
    chatScriptEnabled: scopedCfg?.chatScriptEnabled === true, scopeEnabled: scopedCfg?.scopeEnabled || null,
  };
  const personaFlag = flagOn("persona", flagOpts);
  const legacyActive = Boolean(
    personaFlag && personaCfg && personaCfg.enabled !== false
    && Array.isArray(personaCfg.presets) && personaCfg.presets.length > 0,
  );
  const scopedActive = Boolean(
    personaFlag && scoped.presets.length > 0 && personaSettingsHasBindings(scoped),
  );
  const persona = {
    active: legacyActive || scopedActive,
    legacyActive,
    scopedActive,
    scoped,
    presets: personaCfg?.presets || [],
    bindings: personaCfg?.bindings || {},
    globalExcludes: personaCfg?.globalExcludes || [],
  };

  // GCF: flag + opt-in combo pipeline.gcf. Hanya memadatkan konten
  // tool-role yang JSON tabular (compactTabular fail-safe: bukan JSON /
  // tidak lebih kecil = teks asli). Headroom eksternal TIDAK di-wire di
  // sini (spawn proses per request bukan urusan pipeline). GCF adalah
  // token saver: header bypass "off" mematikannya juga.
  const gcfCfg = asConfigObject(raw.gcf);
  const gcf = {
    active: Boolean(flagOn("gcf", flagOpts) && gcfCfg && gcfCfg.enabled !== false && !saverBypassed),
    bypassed: saverBypassed,
  };

  // Web Executors: flag + opt-in combo pipeline.webExecutors
  // { enabled, accountId }. Pool sesi (webExecutors.js) diambil sebelum
  // dispatch, dilepas sesudahnya; pool penuh/cooldown/rate-limit =
  // target dilewati 503 seperti breaker (combo lanjut ke anggota lain).
  const webCfg = asConfigObject(raw.webExecutors);
  const webExecutors = {
    active: Boolean(flagOn("webExecutors", flagOpts) && webCfg && webCfg.enabled !== false),
    accountId: typeof webCfg?.accountId === "string" && webCfg.accountId ? webCfg.accountId : null,
  };

  // Prompt cache: flag + opt-in combo pipeline.promptCache.
  const promptCacheCfg = asConfigObject(raw.promptCache);
  const promptCache = {
    active: Boolean(flagOn("promptCache", flagOpts) && promptCacheCfg && promptCacheCfg.enabled !== false),
  };

  const fsSettings = asConfigObject(settings?.fairshare) || {};
  const envMode = env?.YUR_FAIRSHARE_MODE ?? process.env.YUR_FAIRSHARE_MODE;
  const envLimit = Number(env?.YUR_FAIRSHARE_LIMIT_TOKENS ?? process.env.YUR_FAIRSHARE_LIMIT_TOKENS);
  const fairshare = {
    active: flagOn("fairshare", flagOpts),
    mode: normalizeMode(fsSettings.mode ?? envMode),
    limitTokensPerWindow: Number.isFinite(fsSettings.limitTokensPerWindow)
      && fsSettings.limitTokensPerWindow > 0
      ? fsSettings.limitTokensPerWindow
      : (Number.isFinite(envLimit) && envLimit > 0 ? envLimit : null),
  };

  const circuitBreaker = { active: flagOn("circuitBreaker", flagOpts) };

  return {
    comboName,
    guardrails,
    cache,
    rtk,
    persona,
    fairshare,
    circuitBreaker,
    gcf,
    webExecutors,
    promptCache,
    anyActive: guardrails.active || cache.active || rtk.active || persona.active
      || fairshare.active || circuitBreaker.active
      || gcf.active || webExecutors.active || promptCache.active,
  };
}

function estimateTokens(body) {
  try {
    const src = body?.messages ?? body?.input ?? body?.prompt ?? "";
    const chars = typeof src === "string" ? src.length : JSON.stringify(src).length;
    const maxTokens = body?.max_tokens ?? body?.max_completion_tokens ?? 0;
    return Math.ceil(chars / 4)
      + (Number.isFinite(maxTokens) ? Math.max(0, Math.floor(maxTokens)) : 0);
  } catch {
    return 0;
  }
}

function cloneBody(body) {
  try {
    return structuredClone(body);
  } catch {
    return JSON.parse(JSON.stringify(body));
  }
}

function errorJsonResponse(status, message) {
  return new Response(
    JSON.stringify({ error: { message, type: "yur_pipeline", code: status } }),
    { status, headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" } },
  );
}

/**
 * Factory pipeline dengan store yang bisa di-inject (test memakai
 * instance segar + upstream palsu; produksi memakai singleton
 * default di bawah yang store-nya digerbang flag env).
 * opts: { flags, env, cache, fairshare, breakerForFn, breakerOpts,
 *         log, onMetric }
 */
export function createChatPipeline(opts = {}) {
  const cache = opts.cache || defaultResponseCache;
  const fairshare = opts.fairshare || defaultFairShare;
  const breakerForFn = opts.breakerForFn
    || ((key) => breakerFor(key, opts.breakerOpts || {}));
  const webExecutorPool = opts.webExecutorPool || defaultWebExecutorPool;
  const log = opts.log || null;
  const onMetric = typeof opts.onMetric === "function" ? opts.onMetric : null;

  /**
   * Mulai pipeline satu request (sesudah auth). Mengembalikan ctx,
   * atau null bila tidak ada fitur aktif (perilaku lama persis).
   * ctx.blocked / ctx.cacheHit harus diperiksa pemanggil sebelum
   * dispatch.
   */
  function begin({
    body,
    comboName = null,
    comboStrategies = null,
    settings = null,
    apiKey = null,
    keyId = null,
    stream = false,
    headers = null,
    tokenSaverBypassed = null,
    yurshieldBypassCache = false,
  } = {}) {
    const config = resolvePipelineConfig({
      comboName, comboStrategies, settings, env: opts.env, flags: opts.flags,
      headers, tokenSaverBypassed,
    });
    if (!config.anyActive) return null;

    const apiKeyId = apiKeyIdOf({ apiKey, keyId });
    const isStream = stream === true || body?.stream === true;
    const events = [];
    const emit = (event) => {
      events.push(event);
      try { onMetric?.(event); } catch { /* metrics tidak boleh mematikan request */ }
    };

    const ctx = {
      active: true,
      config,
      body,
      comboName,
      apiKeyId,
      keyId: keyId || null,
      stream: isStream,
      events,
      blocked: null, // { status, error, source }
      cacheHit: null, // entri cache
      cacheKey: "",
      // YurShield: request bermask/sensitif ke provider untrusted tidak boleh
      // membaca maupun menulis response cache (bypass sebelum lookup & store).
      yurshieldBypassCache: yurshieldBypassCache === true,
      estimatedTokens: estimateTokens(body),
      rtkActive: config.rtk.active,
      startedAt: Date.now(),
    };

    // Prompt cache: kunci prefix + jumlah penanda cache_control.
    // Kunci eksplisit client tidak pernah di-emit (bisa berisi teks
    // bebas); event hanya membawa ada/tidaknya + jumlah penanda.
    ctx.promptCacheKey = "";
    ctx.cacheControlCount = 0;
    if (config.promptCache.active) {
      try {
        ctx.promptCacheKey = promptCacheKey(body);
        ctx.cacheControlCount = extractCacheControl(body).length;
        emit({
          type: "promptcache.plan", comboName,
          hasKey: Boolean(ctx.promptCacheKey),
          cacheControlCount: ctx.cacheControlCount,
        });
      } catch { /* fail-open */ }
    }

    const guardrails = config.guardrails.active
      ? createGuardrails({
        enabled: true,
        inboundSchema: config.guardrails.inboundSchema,
        outboundSchema: config.guardrails.outboundSchema,
      })
      : null;
    ctx._guardrails = guardrails;

    // 1) Guardrails inbound (sebelum cache: request yang melanggar
    //    tidak boleh dilayani dari cache sekalipun).
    if (guardrails && config.guardrails.inboundSchema) {
      try {
        const verdict = guardrails.checkInbound(body);
        if (!verdict.valid) {
          emit({ type: "guardrails.inbound", mode: config.guardrails.mode, valid: false, errors: verdict.errors });
          if (config.guardrails.mode === "enforce") {
            ctx.blocked = {
              status: 400,
              source: "guardrails",
              error: `Guardrails: request tidak lolos schema inbound (${verdict.errors.map((e) => `${e.path}: ${e.message}`).join("; ")})`,
            };
            return attachMethods(ctx, emit);
          }
          log?.warn?.("PIPELINE", `guardrails inbound shadow: ${verdict.errors.length} pelanggaran (combo "${comboName}") — request tetap jalan`);
        }
      } catch { /* fail-open */ }
    }

    // Guardrails outbound tidak bisa divalidasi pada stream tanpa buffering:
    // enforce = fail-closed, shadow = event terlihat.
    if (config.guardrails.active && config.guardrails.outboundSchema && isStream) {
      if (config.guardrails.mode === "enforce") ctx.blocked = { status: 400, source: "guardrails", error: "Guardrails outbound enforce membutuhkan non-streaming (stream:true ditolak)" };
      else emit({ type: "guardrails.outbound.skipped-stream", mode: config.guardrails.mode });
    }
    // Direktif cache client (no-store/no-cache + alias x-yurrouter-*):
    // no-store = skip lookup+store, no-cache = skip lookup saja.
    // Flag/opt-in/tenant/TTL tidak berubah.
    ctx.cacheDirectives = config.cache.active
      ? requestCacheDirectives(headers)
      : { noStore: false, noCache: false };

    // 2) Cache lookup — hanya non-stream + request cacheable.
    if (config.cache.active && !config.persona.active && !isStream
      && !ctx.cacheDirectives.noStore && !ctx.yurshieldBypassCache) {
      try {
        const cacheable = isCacheableRequest(body, { maxTemperature: config.cache.maxTemperature });
        if (cacheable.cacheable) {
          ctx.cacheKey = buildResponseCacheKey({
            tenantId: apiKeyId || "local",
            model: comboName || body?.model || "",
            body,
          });
          if (ctx.cacheKey && !ctx.cacheDirectives.noCache) {
            const hit = cache.get(ctx.cacheKey);
            if (hit) {
              ctx.cacheHit = hit;
              emit({ type: "cache.hit", comboName });
              return attachMethods(ctx, emit);
            }
            emit({ type: "cache.miss", comboName });
          }
        }
      } catch { /* fail-open: cache rusak = dispatch normal */ }
    }

    // 3) Fairshare per API key — shadow default (hitung/log saja).
    if (config.fairshare.active && apiKeyId) {
      try {
        const verdict = fairshare.check(apiKeyId, {
          estimatedTokens: ctx.estimatedTokens,
          limit: config.fairshare.limitTokensPerWindow,
        });
        emit({
          type: "fairshare.check", mode: config.fairshare.mode,
          allowed: verdict.allowed, share: verdict.share, limit: verdict.limit,
        });
        if (!verdict.allowed && config.fairshare.mode === "enforce") {
          ctx.blocked = {
            status: 429,
            source: "fairshare",
            error: `Fairshare: jatah token API key ini habis untuk jendela berjalan (share ${verdict.share}/${verdict.limit})`,
          };
          return attachMethods(ctx, emit);
        }
        if (!verdict.allowed) {
          log?.warn?.("PIPELINE", `fairshare shadow: share ${verdict.share} melewati limit ${verdict.limit} — request tetap jalan`);
        }
      } catch { /* fail-open */ }
    }

    return attachMethods(ctx, emit);
  }

  function attachMethods(ctx, emit) {
    ctx.tryTarget = (target, dispatch) => tryTarget(ctx, emit, target, dispatch);
    // Afinitas prompt-cache: urutkan kandidat target (anggota combo)
    // rendezvous atas kunci prefix; nonaktif/tanpa prefix = apa adanya.
    ctx.orderTargets = (candidates) => {
      if (!ctx.config.promptCache.active) return [...(candidates || [])];
      try {
        const plan = planCacheAffinity(ctx.body, candidates, { enabled: true });
        if (plan.applied) emit({ type: "promptcache.affinity", comboName: ctx.comboName, candidates: plan.ordered.length });
        return plan.ordered;
      } catch {
        return [...(candidates || [])];
      }
    };
    ctx.finish = (response) => finish(ctx, emit, response);
    ctx.cachedResponse = () => (ctx.cacheHit
      ? new Response(ctx.cacheHit.body, {
        status: ctx.cacheHit.statusCode || 200,
        headers: {
          "Content-Type": ctx.cacheHit.contentType || "application/json",
          "Access-Control-Allow-Origin": "*",
          "X-Yur-Cache": "hit",
          // Hit cache bersama tidak boleh disimpan ulang cache hilir.
          "Cache-Control": "private, no-store",
        },
      })
      : null);
    return ctx;
  }

  /**
   * SATU fungsi coba-satu-target: breaker allow → RTK → Persona →
   * dispatch → record hasil breaker. Dipakai jalur single DAN combo
   * (handleSingleModelChat adalah satu-satunya pemanggil dispatch).
   * dispatch(bodyForTarget) mengembalikan hasil ala handleChatCore
   * { success, status, error, response } atau melempar (network/
   * timeout). Breaker OPEN = dispatch TIDAK dipanggil, hasil
   * { success:false, status:503, breakerBlocked:true } supaya combo
   * lanjut ke anggota berikutnya.
   */
  async function tryTarget(ctx, emit, { targetKey, modelIds = [], body = null } = {}, dispatch) {
    const { config } = ctx;
    let breaker = null;
    if (config.circuitBreaker.active && targetKey) {
      try {
        breaker = breakerForFn(targetKey);
        if (!breaker.allow()) {
          emit({ type: "breaker.blocked", targetKey, state: breaker.state });
          return {
            success: false,
            status: 503,
            error: `Circuit breaker terbuka untuk ${targetKey} — target dilewati sementara`,
            response: null,
            breakerBlocked: true,
            retryAfterMs: breaker.retryAfterMs(),
          };
        }
      } catch { breaker = null; /* fail-open */ }
    }

    // Transform body: hanya bila RTK/Persona aktif untuk combo ini,
    // selalu dari body percobaan ini (clone) supaya percobaan target
    // berikutnya tidak mengompres/menyisipkan dua kali. Body percobaan
    // bisa beda dari body awal (mis. smart routing / panel fusion).
    const attemptBody = body || ctx.body;
    let bodyForTarget = attemptBody;
    let promptInjection = null;
    if (config.rtk.active || config.persona.active || config.gcf.active || config.promptCache.active) {
      try {
        let next = cloneBody(attemptBody);
        if (config.rtk.active) {
          if (Array.isArray(next.messages)) {
            const r = compressToolMessages(next.messages, {
              enabled: true,
              maxLines: config.rtk.maxLines,
              filters: config.rtk.filters,
              categories: config.rtk.categories,
            });
            if (r.changedCount > 0) {
              next = { ...next, messages: r.messages };
              emit({ type: "rtk.applied", targetKey, changedCount: r.changedCount, savedChars: r.savedChars });
            }
          }
          if (config.rtk.style) {
            const styled = injectStyleDirective(next, config.rtk.style, { enabled: true });
            if (styled.applied) {
              next = styled.body;
              emit({ type: "rtk.style", targetKey, style: config.rtk.style });
            }
          }
        }
        if (config.gcf.active && Array.isArray(next.messages)) {
          // Sesudah RTK: JSON yang sudah terpotong RTK akan gagal parse
          // dan compactTabular mengembalikan teks asli (fail-safe).
          let gcfChanged = 0;
          let gcfSaved = 0;
          const messages = next.messages.map((msg) => {
            if (msg?.role !== "tool" || typeof msg.content !== "string") return msg;
            const r = compactTabular(msg.content, { enabled: true });
            if (!r.applied) return msg;
            gcfChanged += 1;
            gcfSaved += r.savedChars || 0;
            return { ...msg, content: r.text };
          });
          if (gcfChanged > 0) {
            next = { ...next, messages };
            emit({ type: "gcf.applied", targetKey, changedCount: gcfChanged, savedChars: gcfSaved });
          }
        }
        if (config.persona.active) {
          const providerId = targetKey ? String(targetKey).split("/")[0] || null : null;
          const legacyPreset = config.persona.legacyActive ? resolvePersona({presets:config.persona.presets,bindings:config.persona.bindings,globalExcludes:config.persona.globalExcludes,modelIds:[ctx.comboName,targetKey,...modelIds].filter(Boolean)}) : null;
          promptInjection = resolvePersonaStack({presets:config.persona.scoped.presets,bindings:config.persona.scoped.bindings,globalExcludes:config.persona.scoped.globalExcludes,comboName:ctx.comboName&&ctx.comboName!==targetKey?ctx.comboName:null,providerId,modelId:targetKey||null,keyId:ctx.keyId,stacking:config.persona.scoped.stacking,chatScriptEnabled:config.persona.scoped.chatScriptEnabled,scopeEnabled:config.persona.scoped.scopeEnabled,legacyPreset});
          if(promptInjection.scopes.length) emit({type:"persona.applied",targetKey,scopes:promptInjection.scopes,chars:[...promptInjection.prepend,...promptInjection.append].reduce((a,x)=>a+x.text.length,0),scriptTurns:promptInjection.script?.turns.length||0});
          // Observabilitas dropped: event terpisah, emit walau scopes
          // kosong, tidak emit bila dropped kosong, nol log per request.
          // Entri privacy-safe dari resolvePersonaStack (tanpa teks/key).
          if(promptInjection.dropped?.length) emit({type:"persona.dropped",targetKey,dropped:promptInjection.dropped,droppedTotal:promptInjection.droppedTotal,droppedTruncated:promptInjection.droppedTruncated});
        }
        if (config.promptCache.active) {
          // Transform di atas tidak boleh menghilangkan penanda
          // cache_control client (passthrough ke upstream).
          const preserved = preserveCacheControl(attemptBody, next);
          if (preserved.preserved > 0) {
            next = preserved.body;
            emit({ type: "promptcache.preserved", targetKey, count: preserved.preserved });
          }
        }
        bodyForTarget = next;
      } catch { bodyForTarget = attemptBody; /* fail-open: body asli */ }
    }

    // Web Executors: ambil slot sesi pool sebelum dispatch. Gagal ambil
    // (pool-full/cooldown/rate-limited) = target dilewati 503, dispatch
    // TIDAK dipanggil — sama seperti breaker OPEN. Error internal pool
    // = fail-open (dispatch tetap jalan tanpa slot).
    let webSlot = null;
    if (config.webExecutors.active) {
      try {
        const provider = String(targetKey || "").split("/")[0] || "unknown";
        const accountId = config.webExecutors.accountId || ctx.apiKeyId || "default";
        const acquired = webExecutorPool.acquire(provider, accountId);
        if (!acquired.ok && acquired.code !== "flag-off") {
          emit({ type: "webexec.blocked", targetKey, code: acquired.code });
          return {
            success: false,
            status: 503,
            error: `Web executor tidak tersedia untuk ${provider} (${acquired.code}) — target dilewati sementara`,
            response: null,
            webExecutorBlocked: true,
          };
        }
        if (acquired.ok) {
          webSlot = acquired.slot;
          emit({ type: "webexec.acquired", targetKey, provider, accountId });
        }
      } catch { webSlot = null; /* fail-open */ }
    }

    let result;
    try {
      result = await dispatch(bodyForTarget, promptInjection);
    } catch (err) {
      // Timeout/network = kegagalan provider; abort client (499) bukan.
      if (breaker && err?.name !== "AbortError") {
        try { breaker.recordFailure(); } catch { /* abaikan */ }
        emit({ type: "breaker.failure", targetKey, kind: "transport" });
      }
      throw err;
    } finally {
      if (webSlot) {
        try { webExecutorPool.release(webSlot); } catch { /* abaikan */ }
        emit({ type: "webexec.released", targetKey });
      }
    }

    if (breaker) {
      const status = Number(result?.status ?? result?.response?.status
        ?? (result?.success ? 200 : 0)) || 0;
      try {
        if (status >= 200 && status < 300) {
          breaker.recordSuccess();
        } else if (status === 408 || status >= 500) {
          // Hanya timeout/5xx yang dihitung — 4xx klien (termasuk 429
          // rate-limit) TIDAK pernah membuka breaker.
          breaker.recordFailure();
          emit({ type: "breaker.failure", targetKey, kind: "status", status });
        }
      } catch { /* abaikan */ }
    }
    return result;
  }

  /**
   * Selesaikan respons final: guardrails outbound → cache store →
   * fairshare-add + metrics. Streaming dan non-2xx tidak divalidasi/
   * disimpan. Mengembalikan respons yang harus dikirim ke client
   * (bisa diganti 502 bila guardrails enforce menolak).
   */
  async function finish(ctx, emit, response) {
    if (!response) return response;
    const { config } = ctx;
    const status = response.status;
    const contentType = response.headers?.get?.("content-type") || "";
    const isStreamResponse = ctx.stream || contentType.includes("text/event-stream");

    let usageTokens = 0;
    // Store dilarang direktif request no-store atau header respons
    // (no-store/private/Set-Cookie/Vary:*) — dan larangan itu tidak
    // boleh memaksa baca body hanya untuk cache.
    const cacheStoreAllowed = config.cache.active && ctx.cacheKey
      && !ctx.yurshieldBypassCache
      && !ctx.cacheDirectives?.noStore
      && !responseCacheStoreBlocked(response.headers)
      // Set-Cookie upstream tidak diteruskan sebagai header (bocor ke
      // client); kehadirannya ditandai chatCore di objek Response.
      && !hasUpstreamSetCookie(response)
      // Agregasi fusion: panel/judge store-block ditandai internal di
      // respons final walau header finalnya sendiri bersih.
      && !hasCacheStoreBlocked(response);
    const needBody = !isStreamResponse && status >= 200 && status < 300
      && ((config.guardrails.active && config.guardrails.outboundSchema)
        || cacheStoreAllowed
        || config.fairshare.active
        || config.promptCache.active);

    if (needBody) {
      let text = null;
      let parsed = null;
      try {
        text = await response.clone().text();
        try { parsed = JSON.parse(text); } catch { parsed = null; }
      } catch { text = null; }

      if (text != null) {
        // Guardrails outbound — sebelum cache store: respons yang
        // melanggar tidak pernah masuk cache.
        if (ctx._guardrails && config.guardrails.outboundSchema) {
          try {
            const verdict = ctx._guardrails.checkOutbound(parsed ?? text, {
              target: config.guardrails.outboundTarget,
            });
            if (!verdict.valid) {
              emit({ type: "guardrails.outbound", mode: config.guardrails.mode, valid: false, errors: verdict.errors });
              if (config.guardrails.mode === "enforce") {
                return errorJsonResponse(
                  502,
                  `Guardrails: respons upstream tidak lolos schema outbound (${verdict.errors.map((e) => `${e.path}: ${e.message}`).join("; ")})`,
                );
              }
              log?.warn?.("PIPELINE", `guardrails outbound shadow: ${verdict.errors.length} pelanggaran (combo "${ctx.comboName}") — respons tetap dikirim`);
            }
          } catch { /* fail-open */ }
        }

        if (cacheStoreAllowed) {
          try {
            const stored = cache.set(ctx.cacheKey, {
              body: text,
              contentType: contentType || "application/json",
              statusCode: status,
              model: ctx.comboName || "",
              usage: parsed?.usage,
            });
            emit({ type: stored ? "cache.store" : "cache.store-skipped", comboName: ctx.comboName });
          } catch { /* fail-open */ }
        }

        if (config.promptCache.active && parsed) {
          try {
            const cached = extractCachedTokens(parsed);
            ctx.cachedTokens = cached;
            if (cached.cachedTokens > 0 || cached.cacheCreationTokens > 0) {
              emit({ type: "promptcache.usage", comboName: ctx.comboName, ...cached });
            }
          } catch { /* fail-open */ }
        }

        const usage = parsed?.usage;
        if (usage) {
          usageTokens = (usage.total_tokens
            || (usage.prompt_tokens || usage.input_tokens || 0)
              + (usage.completion_tokens || usage.output_tokens || 0)) || 0;
        }
      }
    }

    if (config.fairshare.active && ctx.apiKeyId && status >= 200 && status < 300) {
      try {
        const tokens = usageTokens > 0 ? usageTokens : ctx.estimatedTokens;
        if (tokens > 0) {
          const share = fairshare.add(ctx.apiKeyId, tokens);
          emit({ type: "fairshare.add", tokens, share });
        }
      } catch { /* fail-open */ }
    }

    emit({
      type: "finish", status, stream: isStreamResponse,
      latencyMs: Date.now() - ctx.startedAt,
    });
    return response;
  }

  return { begin };
}

// Singleton produksi: store default digerbang flag env masing-masing.
const defaultPipeline = createChatPipeline();

export function beginChatPipeline(args) {
  return defaultPipeline.begin(args);
}
