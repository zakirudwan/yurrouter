// ⚠️ AGENT/DEV: Bump this by +1 EVERY TIME you change the schema below
// (add/remove/alter a table, column, or index in TABLES). It drives the
// pre-change safety backup in migrate.js: when the stored version is lower,
// one lightweight DB backup is taken before applying schema changes. Forgetting
// to bump only skips that backup — it does NOT break the additive auto-sync.
// 10: usageHistory.requestId+attemptSeq+idx_uh_request (kompresi
// shadow U1; bump tertunda dari batch U1, dilunasi REVISE).
export const SCHEMA_VERSION = 10;

export const PRAGMA_SQL = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA temp_store = MEMORY;
PRAGMA mmap_size = 30000000;
PRAGMA cache_size = -64000;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
`;

// Declarative current schema. Used by syncSchemaFromTables() to
// auto-add missing tables/columns/indexes after versioned migrations.
// For destructive changes (drop/rename/type-change), write a migration file.
export const TABLES = {
  _meta: {
    columns: {
      key: "TEXT PRIMARY KEY",
      value: "TEXT NOT NULL",
    },
  },
  settings: {
    columns: {
      id: "INTEGER PRIMARY KEY CHECK (id = 1)",
      data: "TEXT NOT NULL",
    },
  },
  providerConnections: {
    columns: {
      id: "TEXT PRIMARY KEY",
      provider: "TEXT NOT NULL",
      authType: "TEXT NOT NULL",
      name: "TEXT",
      email: "TEXT",
      priority: "INTEGER",
      isActive: "INTEGER DEFAULT 1",
      data: "TEXT NOT NULL",
      createdAt: "TEXT NOT NULL",
      updatedAt: "TEXT NOT NULL",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_pc_provider ON providerConnections(provider)",
      "CREATE INDEX IF NOT EXISTS idx_pc_provider_active ON providerConnections(provider, isActive)",
      "CREATE INDEX IF NOT EXISTS idx_pc_priority ON providerConnections(provider, priority)",
    ],
  },
  providerNodes: {
    columns: {
      id: "TEXT PRIMARY KEY",
      type: "TEXT",
      name: "TEXT",
      data: "TEXT NOT NULL",
      createdAt: "TEXT NOT NULL",
      updatedAt: "TEXT NOT NULL",
    },
    indexes: ["CREATE INDEX IF NOT EXISTS idx_pn_type ON providerNodes(type)"],
  },
  proxyPools: {
    columns: {
      id: "TEXT PRIMARY KEY",
      isActive: "INTEGER DEFAULT 1",
      testStatus: "TEXT",
      data: "TEXT NOT NULL",
      createdAt: "TEXT NOT NULL",
      updatedAt: "TEXT NOT NULL",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_pp_active ON proxyPools(isActive)",
      "CREATE INDEX IF NOT EXISTS idx_pp_status ON proxyPools(testStatus)",
    ],
  },
  apiKeys: {
    columns: {
      id: "TEXT PRIMARY KEY",
      key: "TEXT UNIQUE NOT NULL",
      name: "TEXT",
      machineId: "TEXT",
      isActive: "INTEGER DEFAULT 1",
      createdAt: "TEXT NOT NULL",
      // Per-key access control. Additive columns, picked up by
      // syncSchemaFromTables() on boot; existing rows read as unrestricted (0).
      accessRestricted: "INTEGER DEFAULT 0",
      accessAllow: "TEXT",
      // Fase 9 — batas rate per key (NULL = pakai default global di kv yur
      // `rateLimit:defaults`). rpm = request/menit, tpm = token/menit (estimasi).
      rpmLimit: "INTEGER",
      tpmLimit: "INTEGER",
      // Fase C (item 28+30) — grup + templat + aturan routing per key.
      // routingRules = JSON skema v1 (lihat keyRules.js): allowCombos,
      // allowModels, allowTiers, maxPower, defaultTier. keyTemplate =
      // nama templat (keyTemplates.name); aturan efektif = gabungan
      // templat + routingRules key ini (irisan untuk allow-list).
      // Kolom aditif (syncSchemaFromTables) — baris lama: null/"".
      keyGroup: "TEXT",
      keyTemplate: "TEXT",
      routingRules: "TEXT",
      // Kuota cap per key (NULL=tanpa batas) + hashed key storage.
      quotaTokenDaily: "INTEGER", quotaTokenMonthly: "INTEGER",
      quotaUsdDailyMicro: "INTEGER", quotaUsdMonthlyMicro: "INTEGER",
      quotaIdrDaily: "INTEGER", quotaIdrMonthly: "INTEGER",
      keyHash: "TEXT", keyPrefix: "TEXT", mustRotate: "INTEGER DEFAULT 0",
    },
    indexes: ["CREATE INDEX IF NOT EXISTS idx_ak_key ON apiKeys(key)","CREATE UNIQUE INDEX IF NOT EXISTS idx_ak_keyhash ON apiKeys(keyHash)"],
  },
  apiKeyQuotaUsage: {
    columns: {
      apiKeyId: "TEXT NOT NULL", periodType: "TEXT NOT NULL", periodKey: "TEXT NOT NULL",
      tokensUsed: "INTEGER NOT NULL DEFAULT 0", costMicroUsdUsed: "INTEGER NOT NULL DEFAULT 0",
      costIdrMicroUsed: "INTEGER NOT NULL DEFAULT 0", requests: "INTEGER NOT NULL DEFAULT 0",
      unknownCostRequests: "INTEGER NOT NULL DEFAULT 0", updatedAt: "TEXT NOT NULL",
    },
    primaryKey: "PRIMARY KEY (apiKeyId, periodType, periodKey)",
  },
  // Fase C (item 28+30) — templat kunci API: SATU skema aturan (sama
  // dengan routingRules key) yang diterapkan ke banyak key. Key yang
  // keyTemplate-nya menunjuk nama ini memakai aturan templat sebagai
  // dasar, lalu routingRules-nya sendiri mempersempit (irisan).
  keyTemplates: {
    columns: {
      id: "TEXT PRIMARY KEY",
      name: "TEXT UNIQUE NOT NULL",
      rules: "TEXT",
      createdAt: "TEXT NOT NULL",
      updatedAt: "TEXT NOT NULL",
    },
    indexes: ["CREATE INDEX IF NOT EXISTS idx_kt_name ON keyTemplates(name)"],
  },
  combos: {
    columns: {
      id: "TEXT PRIMARY KEY",
      name: "TEXT UNIQUE NOT NULL",
      kind: "TEXT",
      models: "TEXT NOT NULL",
      createdAt: "TEXT NOT NULL",
      updatedAt: "TEXT NOT NULL",
    },
    indexes: ["CREATE INDEX IF NOT EXISTS idx_combo_name ON combos(name)"],
  },
  kv: {
    columns: {
      scope: "TEXT NOT NULL",
      key: "TEXT NOT NULL",
      value: "TEXT NOT NULL",
    },
    primaryKey: "PRIMARY KEY (scope, key)",
    indexes: ["CREATE INDEX IF NOT EXISTS idx_kv_scope ON kv(scope)"],
  },
  usageHistory: {
    columns: {
      id: "INTEGER PRIMARY KEY AUTOINCREMENT",
      timestamp: "TEXT NOT NULL",
      provider: "TEXT",
      model: "TEXT",
      connectionId: "TEXT",
      apiKey: "TEXT",
      endpoint: "TEXT",
      promptTokens: "INTEGER DEFAULT 0",
      completionTokens: "INTEGER DEFAULT 0",
      cost: "REAL DEFAULT 0",
      status: "TEXT",
      tokens: "TEXT",
      meta: "TEXT",
      // U1 shadow: kunci join event kompresi <-> usage. Nullable:
      // baris lama + jalur tanpa requestId tetap NULL (migrasi aditif
      // via syncSchemaFromTables, tanpa backfill).
      requestId: "TEXT",
      attemptSeq: "INTEGER",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_uh_ts ON usageHistory(timestamp DESC)",
      "CREATE INDEX IF NOT EXISTS idx_uh_request ON usageHistory(requestId, attemptSeq)",
      "CREATE INDEX IF NOT EXISTS idx_uh_provider ON usageHistory(provider)",
      "CREATE INDEX IF NOT EXISTS idx_uh_model ON usageHistory(model)",
      "CREATE INDEX IF NOT EXISTS idx_uh_conn ON usageHistory(connectionId)",
    ],
  },
  usageDaily: {
    columns: {
      dateKey: "TEXT PRIMARY KEY",
      data: "TEXT NOT NULL",
    },
  },
  requestDetails: {
    columns: {
      id: "TEXT PRIMARY KEY",
      timestamp: "TEXT NOT NULL",
      provider: "TEXT",
      model: "TEXT",
      connectionId: "TEXT",
      status: "TEXT",
      data: "TEXT NOT NULL",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_rd_ts ON requestDetails(timestamp DESC)",
      "CREATE INDEX IF NOT EXISTS idx_rd_provider ON requestDetails(provider)",
      "CREATE INDEX IF NOT EXISTS idx_rd_model ON requestDetails(model)",
      "CREATE INDEX IF NOT EXISTS idx_rd_conn ON requestDetails(connectionId)",
    ],
  },
  // ─── Free pool (YurRouter Fase 4) ─────────────────────────────────────────
  // Catalog = DATA. Provider endpoints (base URL / auth host) are trusted
  // configuration and live nowhere in these tables — a feed update can
  // never carry one in (plan v3.4). Unknown values are NULL, never 0.
  freeCatalog: {
    columns: {
      provider: "TEXT NOT NULL",
      modelId: "TEXT NOT NULL",
      displayName: "TEXT",
      source: "TEXT NOT NULL",
      status: "TEXT NOT NULL DEFAULT 'active'",
      sizeLabel: "TEXT",
      intelligenceRank: "INTEGER",
      speedRank: "INTEGER",
      rpmLimit: "INTEGER",
      rpdLimit: "INTEGER",
      tpmLimit: "INTEGER",
      tpdLimit: "INTEGER",
      monthlyTokenBudget: "TEXT",
      contextWindow: "INTEGER",
      capabilities: "TEXT",
      power: "INTEGER",
      powerSource: "TEXT",
      routable: "INTEGER DEFAULT 0",
      fetchedAt: "TEXT",
      verifiedAt: "TEXT",
      observedModelId: "TEXT",
      observedAt: "TEXT",
      consecutiveFailures: "INTEGER DEFAULT 0",
      lastError: "TEXT",
      lastSeenAt: "TEXT",
      overrideJson: "TEXT",
      createdAt: "TEXT NOT NULL",
      updatedAt: "TEXT NOT NULL",
    },
    primaryKey: "PRIMARY KEY (provider, modelId)",
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_fc_status ON freeCatalog(status)",
      "CREATE INDEX IF NOT EXISTS idx_fc_provider ON freeCatalog(provider)",
      "CREATE INDEX IF NOT EXISTS idx_fc_source ON freeCatalog(source)",
    ],
  },
  // Owner-deleted catalog entries stay deleted across feed updates.
  freeCatalogTombstones: {
    columns: {
      provider: "TEXT NOT NULL",
      modelId: "TEXT NOT NULL",
      deletedAt: "TEXT NOT NULL",
    },
    primaryKey: "PRIMARY KEY (provider, modelId)",
  },
  // Per-KEY quota state: one row per (connection, provider, model).
  // A key that exhausts its free tier never parks another key.
  freeQuota: {
    columns: {
      connectionId: "TEXT NOT NULL",
      provider: "TEXT NOT NULL",
      modelId: "TEXT NOT NULL",
      rpmUsed: "INTEGER DEFAULT 0",
      rpmWindowStart: "INTEGER DEFAULT 0",
      rpdUsed: "INTEGER DEFAULT 0",
      rpdWindowStart: "INTEGER DEFAULT 0",
      tpmUsed: "INTEGER DEFAULT 0",
      tpmWindowStart: "INTEGER DEFAULT 0",
      tpdUsed: "INTEGER DEFAULT 0",
      tpdWindowStart: "INTEGER DEFAULT 0",
      learnedRpm: "INTEGER",
      learnedRpd: "INTEGER",
      learnedTpm: "INTEGER",
      learnedTpd: "INTEGER",
      exhaustedUntil: "INTEGER",
      last429At: "INTEGER",
      updatedAt: "TEXT NOT NULL",
    },
    primaryKey: "PRIMARY KEY (connectionId, provider, modelId)",
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_fq_provider ON freeQuota(provider, modelId)",
      "CREATE INDEX IF NOT EXISTS idx_fq_exhausted ON freeQuota(exhaustedUntil)",
    ],
  },
  // ─── YurRouter Fase 6 — Chat, Scan, health/notifikasi, ledger biaya ────
  // Riwayat chat dashboard (per sesi, lokal saja).
  yurChatSessions: {
    columns: {
      id: "TEXT PRIMARY KEY",
      title: "TEXT",
      provider: "TEXT",
      model: "TEXT",
      createdAt: "TEXT NOT NULL",
      updatedAt: "TEXT NOT NULL",
    },
    indexes: ["CREATE INDEX IF NOT EXISTS idx_ycs_updated ON yurChatSessions(updatedAt DESC)"],
  },
  yurChatMessages: {
    columns: {
      id: "INTEGER PRIMARY KEY AUTOINCREMENT",
      sessionId: "TEXT NOT NULL",
      role: "TEXT NOT NULL",
      content: "TEXT NOT NULL",
      model: "TEXT",
      latencyMs: "INTEGER",
      promptTokens: "INTEGER",
      completionTokens: "INTEGER",
      createdAt: "TEXT NOT NULL",
    },
    indexes: ["CREATE INDEX IF NOT EXISTS idx_ycm_session ON yurChatMessages(sessionId, id)"],
  },
  // Hasil scan liveness + masking (satu baris per kali scan).
  yurScanResults: {
    columns: {
      id: "INTEGER PRIMARY KEY AUTOINCREMENT",
      provider: "TEXT NOT NULL",
      model: "TEXT NOT NULL",
      claimedModel: "TEXT",
      kind: "TEXT NOT NULL",
      verdict: "TEXT NOT NULL",
      score: "INTEGER",
      tests: "TEXT",
      latencyMs: "INTEGER",
      error: "TEXT",
      createdAt: "TEXT NOT NULL",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_ysr_model ON yurScanResults(provider, model)",
      "CREATE INDEX IF NOT EXISTS idx_ysr_created ON yurScanResults(createdAt DESC)",
    ],
  },
  // Status kesehatan per model (diisi scan + traffic nyata). Satu-satunya
  // sumber yang dipakai routing untuk melewati model bermasalah.
  yurModelHealth: {
    columns: {
      provider: "TEXT NOT NULL",
      model: "TEXT NOT NULL",
      status: "TEXT NOT NULL DEFAULT 'healthy'",
      consecutiveFailures: "INTEGER DEFAULT 0",
      lastError: "TEXT",
      lastCheckedAt: "TEXT",
      quotaRemaining: "TEXT",
    },
    primaryKey: "PRIMARY KEY (provider, model)",
    indexes: ["CREATE INDEX IF NOT EXISTS idx_ymh_status ON yurModelHealth(status)"],
  },
  // Fase 0 (item 19) — rollup kesehatan per model per jam. Satu baris per
  // (provider, model, connectionId, bucketHour, source); latensi disimpan
  // sebagai histogram bucket supaya p95 bisa diestimasi tanpa menyimpan
  // tiap sampel. Sumber data health matrix, peringkat gratis (item 14),
  // auto-promote (21), route-explain (23), strategi routing (24/25).
  // source: 'traffic' (request nyata) | 'probe' (liveness/scan).
  yurHealthRollup: {
    columns: {
      provider: "TEXT NOT NULL",
      model: "TEXT NOT NULL",
      connectionId: "TEXT NOT NULL DEFAULT ''",
      bucketHour: "INTEGER NOT NULL",
      source: "TEXT NOT NULL DEFAULT 'traffic'",
      requests: "INTEGER NOT NULL DEFAULT 0",
      successes: "INTEGER NOT NULL DEFAULT 0",
      failures: "INTEGER NOT NULL DEFAULT 0",
      latencySumMs: "INTEGER NOT NULL DEFAULT 0",
      latencyCount: "INTEGER NOT NULL DEFAULT 0",
      latLt500: "INTEGER NOT NULL DEFAULT 0",
      latLt1000: "INTEGER NOT NULL DEFAULT 0",
      latLt2000: "INTEGER NOT NULL DEFAULT 0",
      latLt5000: "INTEGER NOT NULL DEFAULT 0",
      latLt15000: "INTEGER NOT NULL DEFAULT 0",
      latGte15000: "INTEGER NOT NULL DEFAULT 0",
      lastError: "TEXT",
      lastStatus: "TEXT",
      updatedAt: "TEXT NOT NULL",
    },
    primaryKey: "PRIMARY KEY (provider, model, connectionId, bucketHour, source)",
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_yhr_model ON yurHealthRollup(provider, model, bucketHour)",
      "CREATE INDEX IF NOT EXISTS idx_yhr_bucket ON yurHealthRollup(bucketHour)",
    ],
  },
  // Pemberitahuan dashboard (dedup + hysteresis di lapisan service).
  // Payload TIDAK PERNAH berisi token atau potongan prompt.
  yurNotifications: {
    columns: {
      id: "INTEGER PRIMARY KEY AUTOINCREMENT",
      kind: "TEXT NOT NULL",
      provider: "TEXT",
      model: "TEXT",
      title: "TEXT NOT NULL",
      message: "TEXT NOT NULL",
      status: "TEXT NOT NULL DEFAULT 'active'",
      dedupKey: "TEXT",
      createdAt: "TEXT NOT NULL",
      resolvedAt: "TEXT",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_yn_status ON yurNotifications(status)",
      "CREATE INDEX IF NOT EXISTS idx_yn_dedup ON yurNotifications(dedupKey)",
    ],
  },
  // Ledger biaya per transaksi (cermin usageHistory, ditulis bersamaan).
  // costMicroUsd = integer micro-USD; NULL = harga model tidak diketahui
  // (bukan Rp 0). fxRateMicro = micro-IDR per USD saat transaksi + tanggalnya.
  // Compare (source='compare') TIDAK dihitung ke penghematan.
  yurCostLedger: {
    columns: {
      id: "INTEGER PRIMARY KEY AUTOINCREMENT",
      timestamp: "TEXT NOT NULL",
      provider: "TEXT",
      model: "TEXT",
      source: "TEXT NOT NULL DEFAULT 'api'",
      promptTokens: "INTEGER DEFAULT 0",
      completionTokens: "INTEGER DEFAULT 0",
      costMicroUsd: "INTEGER",
      fxRateMicro: "INTEGER",
      fxDate: "TEXT",
      includeInSavings: "INTEGER DEFAULT 1",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_ycl_ts ON yurCostLedger(timestamp DESC)",
      "CREATE INDEX IF NOT EXISTS idx_ycl_model ON yurCostLedger(provider, model)",
    ],
  },
  // ─── YurRouter Fase C (item 20) — reservasi kuota pool ───────────────
  // Satu baris per reservasi token pool kuota bersama (strategi
  // quota-share). status: active (menahan kuota) / confirmed (dipakai —
  // pemakaian nyata dicatat terpisah oleh free-pool) / released
  // (percobaan gagal — kuota dikembalikan) / expired (TTL habis).
  // Reservasi dibuat dalam SATU transaksi (cek sisa + insert) supaya
  // request paralel tidak over-commit pool yang sama.
  yurQuotaReservations: {
    columns: {
      id: "INTEGER PRIMARY KEY AUTOINCREMENT",
      poolKey: "TEXT NOT NULL",
      tokens: "INTEGER NOT NULL",
      status: "TEXT NOT NULL DEFAULT 'active'",
      createdAt: "TEXT NOT NULL",
      expiresAt: "TEXT NOT NULL",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_qr_pool ON yurQuotaReservations(poolKey, status)",
    ],
  },
  // ─── YurRouter Fase 7 — Smart + Colorful Routing ───────────────────────
  // Log keputusan routing (live + shadow). Satu baris per request yang
  // lewat auto/smart ATAU yang dievaluasi shadow. TIDAK menyimpan isi prompt
  // — hanya panjang prompt, skor, dan alasan (supaya log aman diaudit).
  // mode: 'live' (keputusan yang benar-benar jalan) / 'shadow' (yang AKAN
  // dipilih smart routing vs yang benar-benar jalan) / 'combo' (Fase C
  // item 24: keputusan strategi combo — strategi + alasan di kolom
  // strategy/reasons, satu baris per request combo).
  yurRoutingLog: {
    columns: {
      id: "INTEGER PRIMARY KEY AUTOINCREMENT",
      createdAt: "TEXT NOT NULL",
      mode: "TEXT NOT NULL DEFAULT 'live'",
      sessionId: "TEXT",
      apiKeyHash: "TEXT",
      promptChars: "INTEGER",
      score: "INTEGER",
      tier: "TEXT",
      // Fase C (item 24): strategi yang mengambil keputusan — diisi
      // smart-ladder/combo-strategi/direct/dll. (Penjelasan lengkap +
      // snapshot alasan mengisi route-explain di item 23.)
      strategy: "TEXT",
      reasons: "TEXT",
      // Fase C (item 23): langkah-langkah keputusan (JSON array):
      // ekspansi combo-ref, tiap percobaan model + hasilnya, pilihan
      // akhir. Alasan eskalasi tingkat tetap di kolom escalations.
      steps: "TEXT",
      chosenModel: "TEXT",
      actualModel: "TEXT",
      candidates: "TEXT",
      escalations: "TEXT",
      outcome: "TEXT",
      latencyMs: "INTEGER",
      costMicroUsd: "INTEGER",
      shadowDiffers: "INTEGER DEFAULT 0",
      // Fase 8: hasil penilai zona abu-abu (JSON: {model, tier, cached,
      // costMicroUsd, raw}) — null bila request tidak masuk zona abu-abu
      // atau judge tidak jalan (fail-open ke skor aturan).
      judge: "TEXT",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_yrl_created ON yurRoutingLog(createdAt DESC)",
      "CREATE INDEX IF NOT EXISTS idx_yrl_mode ON yurRoutingLog(mode)",
    ],
  },
  // Label capability BERTINGKAT per model (bukan boolean): level 1-10 +
  // detail media (durasi maks, resolusi, bahasa/suara TTS). Sumber label
  // dicatat jujur: 'catalog' (provisional dari katalog/registry), 'scan'
  // (dikonfirmasi tes onboarding), 'owner' (dikoreksi pemilik dari dashboard).
  yurCapabilityLabels: {
    columns: {
      provider: "TEXT NOT NULL",
      model: "TEXT NOT NULL",
      capability: "TEXT NOT NULL",
      level: "INTEGER NOT NULL DEFAULT 5",
      details: "TEXT",
      source: "TEXT NOT NULL DEFAULT 'catalog'",
      updatedAt: "TEXT NOT NULL",
    },
    primaryKey: "PRIMARY KEY (provider, model, capability)",
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_ycl2_cap ON yurCapabilityLabels(capability, level)",
    ],
  },
  // Anggaran routing per API key per bulan (key di-hash, bukan key aslinya).
  // spentMicroUsd = estimasi biaya (harga katalog; NULL = tak diketahui).
  yurRoutingBudget: {
    columns: {
      apiKeyHash: "TEXT NOT NULL",
      month: "TEXT NOT NULL",
      spentMicroUsd: "INTEGER DEFAULT 0",
      requests: "INTEGER DEFAULT 0",
      updatedAt: "TEXT NOT NULL",
    },
    primaryKey: "PRIMARY KEY (apiKeyHash, month)",
  },
  // ─── YurRouter Fase 9 — Hardening: hit rate limit per API key ────────────
  // Satu baris per request yang DITOLAK 429 (bukan per request lolos — tabel
  // ini untuk audit, bukan penghitung). apiKeyHash = sha256(key) — TIDAK
  // PERNAH menyimpan key aslinya. apiKeyName sekadar label tampilan.
  yurRateLimitHits: {
    columns: {
      id: "INTEGER PRIMARY KEY AUTOINCREMENT",
      createdAt: "TEXT NOT NULL",
      apiKeyHash: "TEXT NOT NULL",
      apiKeyName: "TEXT",
      endpoint: "TEXT NOT NULL",
      kind: "TEXT NOT NULL",
      limitValue: "INTEGER",
      retryAfterSec: "INTEGER",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_yrlh_created ON yurRateLimitHits(createdAt DESC)",
      "CREATE INDEX IF NOT EXISTS idx_yrlh_key ON yurRateLimitHits(apiKeyHash)",
    ],
  },
  // ─── YurRouter Fase 8 — Penyempurnaan Scan & Routing ───────────────────
  // Status masking terakhir per model (satu baris per model, ditulis tiap
  // scan masking/sampling). Routing membaca ini secara sinkron untuk
  // melewati model PALSU — terpisah dari yurModelHealth (kesehatan teknis)
  // karena alasan pemblokirannya berbeda (masking vs mati/kuota).
  // quarantined=1 HANYA bila verdict terakhir "palsu".
  yurMaskingStatus: {
    columns: {
      provider: "TEXT NOT NULL",
      model: "TEXT NOT NULL",
      verdict: "TEXT NOT NULL",
      score: "INTEGER",
      lastScanAt: "TEXT NOT NULL",
      quarantined: "INTEGER DEFAULT 0",
    },
    primaryKey: "PRIMARY KEY (provider, model)",
    indexes: ["CREATE INDEX IF NOT EXISTS idx_yms_quarantine ON yurMaskingStatus(quarantined)"],
  },
  // Jadwal scan berkala: ringan tiap 7 hari, penuh tiap 30 hari (default,
  // bisa diubah di config). Satu baris per (provider, model, kind).
  yurScanSchedule: {
    columns: {
      provider: "TEXT NOT NULL",
      model: "TEXT NOT NULL",
      kind: "TEXT NOT NULL",
      claimedModel: "TEXT",
      intervalDays: "INTEGER NOT NULL DEFAULT 7",
      lastRunAt: "TEXT",
      nextRunAt: "TEXT NOT NULL",
      lastVerdict: "TEXT",
      lastScore: "INTEGER",
      lastError: "TEXT",
      enabled: "INTEGER DEFAULT 1",
      createdAt: "TEXT NOT NULL",
      updatedAt: "TEXT NOT NULL",
    },
    primaryKey: "PRIMARY KEY (provider, model, kind)",
    indexes: ["CREATE INDEX IF NOT EXISTS idx_yss_next ON yurScanSchedule(nextRunAt)"],
  },
  // Profil latensi per model (baseline TTFT + tokens/detik, rata-rata jalan).
  // Drift = sinyal curiga, bukan bukti palsu (lihat latency.js).
  yurLatencyProfile: {
    columns: {
      provider: "TEXT NOT NULL",
      model: "TEXT NOT NULL",
      ttftMs: "INTEGER",
      tokensPerSec: "REAL",
      samples: "INTEGER DEFAULT 0",
      lastMeasuredAt: "TEXT",
      driftFlag: "INTEGER DEFAULT 0",
      driftRatio: "REAL",
    },
    primaryKey: "PRIMARY KEY (provider, model)",
  },
  // Sidik jari referensi dari scan ASLI (satu per model). Hanya dibuat dari
  // verdict ASLI — bukan dari klaim vendor/katalog.
  yurReferenceFingerprints: {
    columns: {
      provider: "TEXT NOT NULL",
      model: "TEXT NOT NULL",
      claimedModel: "TEXT",
      family: "TEXT",
      tokenizerDelta: "INTEGER",
      identityAnswers: "TEXT",
      benchmarkScore: "INTEGER",
      latencyProfile: "TEXT",
      verifiedAt: "TEXT NOT NULL",
      source: "TEXT NOT NULL DEFAULT 'scan-asli'",
      createdAt: "TEXT NOT NULL",
    },
    primaryKey: "PRIMARY KEY (provider, model)",
  },
};

export function buildCreateTableSql(name, def) {
  const cols = Object.entries(def.columns).map(([k, v]) => `${k} ${v}`);
  if (def.primaryKey) cols.push(def.primaryKey);
  return `CREATE TABLE IF NOT EXISTS ${name} (${cols.join(", ")})`;
}
