//! YurRouter tahap 5 (rewrite Rust): lapisan DB SQLite + auth di Rust.
//!
//! Kontrak transisi (docs/rust-rewrite-plan.md):
//! - **Node tetap penulis DB utama.** Jalur baca membuka DB
//!   `SQLITE_OPEN_READ_ONLY` + `PRAGMA query_only`. Satu-satunya
//!   pengecualian: writer batch mutasi API Rust
//!   (`combos_writer`, `settings_writer`,
//!   `nodes_pools_writer`, `keys_writer`, `providers_writer`,
//!   `models_kv_writer`, `templates_writer`;
//!   di belakang flag tulis terpisah
//!   default mati) menulis tabelnya dalam transaksi WAL
//!   IMMEDIATE.
//! - Schema/WAL-compatible dengan DB Node (`src/lib/db/schema.js`,
//!   SCHEMA_VERSION 9, `journal_mode=WAL`), bukan byte-compatible:
//!   kita membaca file yang sama, tidak menulis format sendiri.
//! - Auth meniru semantik JS persis:
//!   - API key `sk-yur-...` disimpan sebagai SHA-256 hex di
//!     `apiKeys.keyHash`, kolom `key` berisi `hash:<sha256>`
//!     (apiKeysRepo.js `hashApiKeyValue`/`createApiKey`).
//!   - Baris legacy plaintext: JS `getApiKeyByKey` dual-read lalu
//!     MENULIS migrasi hash. Rust tidak boleh menulis, jadi lookup
//!     mengembalikan `needs_migration=true` dan Node yang memigrasi.
//!   - Sesi dashboard: JWT HS256 klaim `authenticated=true` + `jti` +
//!     `sv` == kv `yur/sessionVersion`, `jti` tidak di
//!     `yur/revokedSessions` (dashboardSession.js). Token pending MFA
//!     (tanpa `authenticated`) ditolak.
//!   - Password dashboard: bcrypt hash di settings (bcryptjs $2a/$2b),
//!     fallback INITIAL_PASSWORD bila belum ada hash.
//!
//! Ditulis sendiri dari schema/semantik YurRouter; tidak menyalin
//! 9router-rs (lisensinya tidak jelas).

#![forbid(unsafe_code)]

pub mod combos_writer;
pub mod conn_crypto;
pub mod keys_writer;
pub mod models_kv_writer;
pub mod nodes_pools_writer;
pub mod pricing_writer;
pub mod providers_writer;
pub mod settings_writer;
pub mod templates_writer;

use hmac::{Hmac, Mac};
use rusqlite::{Connection, OpenFlags, OptionalExtension};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::path::Path;

pub const EXPECTED_SCHEMA_VERSION: i64 = 9;

/// Kolom minimum yang harus ada supaya lapisan ini aman membaca.
/// Subset dari TABLES di schema.js — tabel/kolom lain milik Node dan
/// tidak disentuh crate ini.
pub const EXPECTED_COLUMNS: &[(&str, &[&str])] = &[
    ("_meta", &["key", "value"]),
    ("settings", &["id", "data"]),
    (
        "apiKeys",
        &[
            "id",
            "key",
            "name",
            "machineId",
            "isActive",
            "createdAt",
            "accessRestricted",
            "accessAllow",
            "rpmLimit",
            "tpmLimit",
            "keyGroup",
            "keyTemplate",
            "routingRules",
            "quotaTokenDaily",
            "quotaTokenMonthly",
            "quotaUsdDailyMicro",
            "quotaUsdMonthlyMicro",
            "quotaIdrDaily",
            "quotaIdrMonthly",
            "keyHash",
            "keyPrefix",
            "mustRotate",
        ],
    ),
    (
        "apiKeyQuotaUsage",
        &[
            "apiKeyId",
            "periodType",
            "periodKey",
            "tokensUsed",
            "costMicroUsdUsed",
            "costIdrMicroUsed",
            "requests",
            "unknownCostRequests",
            "updatedAt",
        ],
    ),
    ("kv", &["scope", "key", "value"]),
];

#[derive(Debug)]
pub enum DbError {
    Sqlite(rusqlite::Error),
    Schema(String),
}

impl std::fmt::Display for DbError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            DbError::Sqlite(e) => write!(f, "sqlite: {e}"),
            DbError::Schema(m) => write!(f, "schema: {m}"),
        }
    }
}
impl std::error::Error for DbError {}
impl From<rusqlite::Error> for DbError {
    fn from(e: rusqlite::Error) -> Self {
        DbError::Sqlite(e)
    }
}

pub type Result<T> = std::result::Result<T, DbError>;

/// SHA-256 hex — identik `hashApiKeyValue` di apiKeysRepo.js
/// (`createHash("sha256").update(String(k)).digest("hex")`).
pub fn hash_api_key(key: &str) -> String {
    let digest = Sha256::digest(key.as_bytes());
    let mut out = String::with_capacity(64);
    for b in digest {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

/// Prefix tampilan key: 12 karakter pertama (apiKeysRepo `slice(0,12)`).
pub fn key_prefix(key: &str) -> &str {
    let end = key
        .char_indices()
        .nth(12)
        .map(|(i, _)| i)
        .unwrap_or(key.len());
    &key[..end]
}

#[derive(Debug, Clone, PartialEq)]
pub struct ApiKeyRecord {
    pub id: String,
    pub name: Option<String>,
    pub machine_id: Option<String>,
    pub is_active: bool,
    pub created_at: String,
    pub key_prefix: Option<String>,
    pub must_rotate: bool,
    /// Baris legacy plaintext ditemukan; Node yang harus memigrasi ke
    /// hash (Rust read-only, tidak dual-write).
    pub needs_migration: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct SchemaReport {
    pub schema_version: Option<i64>,
    pub journal_mode: String,
    pub tables: Vec<String>,
    /// "tabel.kolom" yang diharapkan tapi tidak ada.
    pub missing: Vec<String>,
}

impl SchemaReport {
    pub fn compatible(&self) -> bool {
        self.missing.is_empty()
            && self
                .schema_version
                .map(|v| v <= EXPECTED_SCHEMA_VERSION)
                .unwrap_or(false)
    }
}

/// Nilai SQL mentah berjenis (batch API #8 usage): pemanggil
/// memutuskan bentuk mana yang dicerminkan persis JS dan mana
/// yang fallback Node (BLOB = Buffer di driver JS).
#[derive(Debug, Clone, PartialEq)]
pub enum SqlScalar {
    Null,
    Integer(i64),
    Real(f64),
    Text(String),
    Blob,
}

impl SqlScalar {
    pub(crate) fn from_sql(v: rusqlite::types::Value) -> Self {
        match v {
            rusqlite::types::Value::Null => SqlScalar::Null,
            rusqlite::types::Value::Integer(n) => SqlScalar::Integer(n),
            rusqlite::types::Value::Real(f) => SqlScalar::Real(f),
            rusqlite::types::Value::Text(s) => SqlScalar::Text(s),
            rusqlite::types::Value::Blob(_) => SqlScalar::Blob,
        }
    }
}

/// Kolom yurRoutingLog yang memengaruhi GET /api/yur/routing/autotune
/// (batch API #34). Kolom lain tetap divalidasi tipenya saat scan, tapi
/// tidak dialokasikan/diparse supaya query 5000 baris tetap ringan.
#[derive(Debug, Clone, PartialEq)]
pub struct AutoTuneRow {
    pub tier: SqlScalar,
    pub escalations: SqlScalar,
    pub outcome: SqlScalar,
}

/// Satu baris usageHistory untuk log usage (tanpa apiKey).
#[derive(Debug, Clone, PartialEq)]
pub struct UsageLogRow {
    pub id: SqlScalar,
    pub timestamp: SqlScalar,
    pub provider: SqlScalar,
    pub model: SqlScalar,
    pub connection_id: SqlScalar,
    pub prompt_tokens: SqlScalar,
    pub completion_tokens: SqlScalar,
    pub status: SqlScalar,
    pub tokens: SqlScalar,
}

/// Satu baris yurHealthRollup untuk GET /api/yur/health
/// (batch API #29, healthCollector.js). Kolom disimpan sebagai
/// SqlScalar supaya pemanggil bisa menolak koersi JS yang tidak
/// pasti -> fallback Node.
#[derive(Debug, Clone, PartialEq)]
pub struct HealthRollupRow {
    pub provider: SqlScalar,
    pub model: SqlScalar,
    pub source: SqlScalar,
    pub bucket_hour: SqlScalar,
    pub requests: SqlScalar,
    pub successes: SqlScalar,
    pub failures: SqlScalar,
    pub latency_sum_ms: SqlScalar,
    pub latency_count: SqlScalar,
    pub lat_lt_500: SqlScalar,
    pub lat_lt_1000: SqlScalar,
    pub lat_lt_2000: SqlScalar,
    pub lat_lt_5000: SqlScalar,
    pub lat_lt_15000: SqlScalar,
    pub lat_gte_15000: SqlScalar,
    pub last_error: SqlScalar,
    pub last_status: SqlScalar,
}

/// Baris id/name(/email) untuk pemetaan nama usage.
#[derive(Debug, Clone, PartialEq)]
pub struct NameRow {
    pub id: SqlScalar,
    pub name: SqlScalar,
    pub email: Option<SqlScalar>,
}

/// Satu baris usageHistory untuk chart today/24h (batch
/// API #19, getChartData). Kolom apiKey/provider/model/
/// connectionId/endpoint/status/tokens/meta SENGAJA tidak
/// di-SELECT.
#[derive(Debug, Clone, PartialEq)]
pub struct ChartHistoryRow {
    pub timestamp: SqlScalar,
    pub prompt_tokens: SqlScalar,
    pub completion_tokens: SqlScalar,
    pub cost: SqlScalar,
}

/// Satu baris usageDaily untuk chart 7d/30d/60d/all.
#[derive(Debug, Clone, PartialEq)]
pub struct ChartDailyRow {
    pub date_key: SqlScalar,
    pub data: SqlScalar,
}

/// Baris koneksi untuk usage stats/history (batch API
/// #23): id/name/email/priority saja. Kolom `data`
/// (envelope secret) tidak di-SELECT; di rowToConn JS
/// kolom name/email menimpa hasil dekripsi.
#[derive(Debug, Clone, PartialEq)]
pub struct StatsConnectionRow {
    pub id: SqlScalar,
    pub name: SqlScalar,
    pub email: SqlScalar,
    pub priority: SqlScalar,
}

/// Satu baris usageHistory untuk usage stats/history
/// (batch API #23, getUsageStats). Kolom apiKey adalah
/// hash slice-16 yang memang dibaca JS untuk bucket/mask
/// (tidak pernah keluar mentah); kolom meta tidak
/// di-SELECT. Field yang tidak dibaca query tertentu
/// diisi Null oleh pemanggil query-nya.
#[derive(Debug, Clone, PartialEq)]
pub struct StatsHistoryRow {
    pub timestamp: SqlScalar,
    pub provider: SqlScalar,
    pub model: SqlScalar,
    pub connection_id: SqlScalar,
    pub api_key: SqlScalar,
    pub endpoint: SqlScalar,
    pub prompt_tokens: SqlScalar,
    pub completion_tokens: SqlScalar,
    pub cost: SqlScalar,
    pub status: SqlScalar,
    pub tokens: SqlScalar,
}

/// Hasil lookup by id read-only (batch API #14): baris
/// tunggal terpilih, tidak ada, atau bentuk tak
/// tercerminkan (duplikat id / BLOB / integer raksasa /
/// REAL non-finite) yang wajib fallback Node. Err query
/// (tabel/kolom hilang) juga fallback di pemanggil.
#[derive(Debug, Clone, PartialEq)]
pub enum ByIdRow {
    Found(serde_json::Value),
    NotFound,
    Fallback,
}

/// Koneksi read-only ke DB YurRouter yang ditulis Node.
pub struct YurDb {
    conn: Connection,
}

impl YurDb {
    /// Buka read-only. Tidak pernah menjalankan PRAGMA journal_mode
    /// (itu menulis header DB); WAL yang sudah diset Node dibaca apa
    /// adanya — pembaca WAL butuh akses -wal/-shm di direktori yang
    /// sama, sama seperti pembaca SQLite mana pun.
    pub fn open_readonly(path: &Path) -> Result<Self> {
        let conn = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        conn.execute_batch(
            "PRAGMA query_only = ON;
             PRAGMA busy_timeout = 5000;
             PRAGMA foreign_keys = ON;",
        )?;
        Ok(Self { conn })
    }

    pub fn schema_report(&self) -> Result<SchemaReport> {
        let journal_mode: String = self
            .conn
            .query_row("PRAGMA journal_mode", [], |r| r.get(0))?;
        let mut stmt = self.conn.prepare(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
        )?;
        let tables: Vec<String> = stmt
            .query_map([], |r| r.get(0))?
            .collect::<std::result::Result<_, _>>()?;
        let schema_version: Option<i64> = if tables.iter().any(|t| t == "_meta") {
            self.conn
                .query_row(
                    "SELECT value FROM _meta WHERE key = 'schemaVersion'",
                    [],
                    |r| r.get::<_, String>(0),
                )
                .optional()?
                .and_then(|v| v.trim().parse::<i64>().ok())
        } else {
            None
        };
        let mut missing = Vec::new();
        for (table, columns) in EXPECTED_COLUMNS {
            if !tables.iter().any(|t| t == table) {
                missing.push(format!("{table}.*"));
                continue;
            }
            let mut stmt = self.conn.prepare(&format!("PRAGMA table_info({table})"))?;
            let present: HashSet<String> = stmt
                .query_map([], |r| r.get::<_, String>(1))?
                .collect::<std::result::Result<_, _>>()?;
            for col in *columns {
                if !present.contains(*col) {
                    missing.push(format!("{table}.{col}"));
                }
            }
        }
        Ok(SchemaReport {
            schema_version,
            journal_mode,
            tables,
            missing,
        })
    }

    fn row_to_record(
        row: &rusqlite::Row<'_>,
        needs_migration: bool,
    ) -> rusqlite::Result<ApiKeyRecord> {
        let key_col: Option<String> = row.get("key")?;
        let stored_prefix: Option<String> = row.get("keyPrefix")?;
        let key_prefix = stored_prefix.or_else(|| {
            key_col
                .as_deref()
                .filter(|k| !k.starts_with("hash:"))
                .map(|k| key_prefix(k).to_string())
        });
        Ok(ApiKeyRecord {
            id: row.get("id")?,
            name: row.get("name")?,
            machine_id: row.get("machineId")?,
            is_active: row.get::<_, Option<i64>>("isActive")? == Some(1),
            created_at: row.get("createdAt")?,
            key_prefix,
            must_rotate: row.get::<_, Option<i64>>("mustRotate")? == Some(1),
            needs_migration,
        })
    }

    /// Cermin `getApiKeyByKey` TANPA tulis migrasi: hash dulu, lalu
    /// plaintext legacy (ditandai `needs_migration`).
    pub fn lookup_api_key(&self, key: &str) -> Result<Option<ApiKeyRecord>> {
        if key.is_empty() || key.starts_with("hash:") {
            return Ok(None);
        }
        let hash = hash_api_key(key);
        let by_hash = self
            .conn
            .query_row("SELECT * FROM apiKeys WHERE keyHash = ?1", [&hash], |r| {
                Self::row_to_record(r, false)
            })
            .optional()?;
        if by_hash.is_some() {
            return Ok(by_hash);
        }
        let legacy = self
            .conn
            .query_row("SELECT * FROM apiKeys WHERE key = ?1", [key], |r| {
                Self::row_to_record(r, true)
            })
            .optional()?;
        Ok(legacy)
    }

    /// Cermin `validateApiKey`: key dikenal DAN isActive.
    pub fn validate_api_key(&self, key: &str) -> Result<bool> {
        if key.is_empty() || key.starts_with("hash:") {
            return Ok(false);
        }
        let hash = hash_api_key(key);
        let active: Option<Option<i64>> = self
            .conn
            .query_row(
                "SELECT isActive FROM apiKeys WHERE keyHash = ?1 OR key = ?2",
                rusqlite::params![hash, key],
                |r| r.get(0),
            )
            .optional()?;
        Ok(active == Some(Some(1)))
    }

    /// Cermin `findApiKeyByHash` (hash 16 karakter pertama SHA-256).
    pub fn find_api_key_by_hash16(&self, hash16: &str) -> Result<Option<ApiKeyRecord>> {
        if hash16.is_empty() || hash16 == "local" {
            return Ok(None);
        }
        let mut stmt = self.conn.prepare("SELECT * FROM apiKeys")?;
        let rows = stmt.query_map([], |r| {
            let key_col: Option<String> = r.get("key")?;
            let key_hash: Option<String> = r.get("keyHash")?;
            Ok((key_col, key_hash, Self::row_to_record(r, false)?))
        })?;
        for row in rows {
            let (key_col, key_hash, record) = row?;
            let Some(key_col) = key_col else { continue };
            let h = match &key_hash {
                Some(kh) => kh.chars().take(16).collect::<String>(),
                None => hash_api_key(&key_col).chars().take(16).collect(),
            };
            if h == hash16 {
                return Ok(Some(record));
            }
        }
        Ok(None)
    }

    /// Baca kv JSON (kvStore.js: value = JSON.stringify, parseJson
    /// fallback null bila rusak).
    pub fn kv_get_json(&self, scope: &str, key: &str) -> Result<Option<serde_json::Value>> {
        let raw: Option<String> = self
            .conn
            .query_row(
                "SELECT value FROM kv WHERE scope = ?1 AND key = ?2",
                rusqlite::params![scope, key],
                |r| r.get(0),
            )
            .optional()?;
        Ok(raw.and_then(|v| serde_json::from_str(&v).ok()))
    }

    /// Nilai kv mentah apa adanya (batch API #31 routing config):
    /// None = baris tidak ada; Some(SqlScalar) = tipe/nilai SQLite
    /// asli supaya pemanggil bisa membedakan TEXT JSON rusak,
    /// NULL, angka, dan BLOB tanpa menebak. SQL identik kvStore.get.
    pub fn kv_get_scalar(&self, scope: &str, key: &str) -> Result<Option<SqlScalar>> {
        let raw: Option<rusqlite::types::Value> = self
            .conn
            .query_row(
                "SELECT value FROM kv WHERE scope = ?1 AND key = ?2",
                rusqlite::params![scope, key],
                |r| r.get(0),
            )
            .optional()?;
        Ok(raw.map(SqlScalar::from_sql))
    }

    /// Semua baris kv satu scope urut key (batch API #7:
    /// aliasKv.getAll / getDisabledModels JS tanpa ORDER BY;
    /// indeks PK (scope,key) memberi urutan key BINARY yang
    /// sama, dibuat eksplisit supaya deterministik).
    /// Key/value bukan TEXT = Err -> fallback Node.
    pub fn kv_scope_rows(&self, scope: &str) -> Result<Vec<(String, String)>> {
        let mut stmt = self
            .conn
            .prepare("SELECT key, value FROM kv WHERE scope = ?1 ORDER BY key")?;
        let rows = stmt.query_map([scope], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    /// Semua baris kv satu scope SQL identik kvStore.getAll
    /// JS tanpa ORDER BY (batch API #16 pricing: urutan
    /// provider respons mengikuti query plan yang sama —
    /// idx_kv_scope = urutan sisip, tanpa indeks = urutan
    /// key autoindex PK). Key/value bukan TEXT = Ok(None)
    /// -> fallback Node; Err = DB/skema gagal -> fallback.
    pub fn kv_scope_rows_js_order(&self, scope: &str) -> Result<Option<Vec<(String, String)>>> {
        self.kv_scope_rows_js_order_capped(scope, usize::MAX)
    }

    /// Sama seperti `kv_scope_rows_js_order`, tapi berhenti
    /// (Ok(None) = fallback Node) begitu baris ke-(cap+1)
    /// terlihat — iterasi malas, scope raksasa tidak dimuat
    /// utuh (batch API #20 models/test).
    pub fn kv_scope_rows_js_order_capped(
        &self,
        scope: &str,
        cap: usize,
    ) -> Result<Option<Vec<(String, String)>>> {
        let mut stmt = self
            .conn
            .prepare("SELECT key, value FROM kv WHERE scope = ?1")?;
        let rows = stmt.query_map([scope], |row| {
            Ok((
                row.get::<_, rusqlite::types::Value>(0)?,
                row.get::<_, rusqlite::types::Value>(1)?,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            if out.len() >= cap {
                return Ok(None);
            }
            match row? {
                (rusqlite::types::Value::Text(key), rusqlite::types::Value::Text(value)) => {
                    out.push((key, value))
                }
                _ => return Ok(None),
            }
        }
        Ok(Some(out))
    }

    /// State sesi dari kv `yur` — cermin `sessionState()` JS:
    /// sv default 1 (termasuk bila tersimpan 0), revoked default {}.
    pub fn session_state(&self) -> Result<(i64, HashSet<String>)> {
        let sv = self
            .kv_get_json("yur", "sessionVersion")?
            .and_then(|v| v.as_i64())
            .filter(|v| *v != 0)
            .unwrap_or(1);
        let revoked = self
            .kv_get_json("yur", "revokedSessions")?
            .and_then(|v| {
                v.as_object()
                    .map(|o| o.keys().cloned().collect::<HashSet<String>>())
            })
            .unwrap_or_default();
        Ok((sv, revoked))
    }

    pub fn verify_dashboard_session(
        &self,
        token: &str,
        secret: &[u8],
        now_unix: i64,
    ) -> Result<bool> {
        Ok(self.session_claims(token, secret, now_unix)?.is_some())
    }

    /// Klaim sesi terverifikasi — cermin `getDashboardAuthSession`
    /// (payload utuh bila lolos, None bila tidak). Dipakai route
    /// /api/auth/status untuk nama tampilan OIDC/SAML.
    pub fn session_claims(
        &self,
        token: &str,
        secret: &[u8],
        now_unix: i64,
    ) -> Result<Option<serde_json::Value>> {
        let (sv, revoked) = self.session_state()?;
        Ok(session_token_claims(token, secret, now_unix, sv, &revoked))
    }

    /// Teks mentah settings.data (None bila baris tidak ada).
    /// Dipakai sidecar untuk membedakan JSON rusak di kedua sisi
    /// dengan JSON yang sah di JS tetapi ditolak serde.
    pub fn settings_raw_text(&self) -> Result<Option<String>> {
        Ok(self
            .conn
            .query_row("SELECT data FROM settings WHERE id = 1", [], |r| r.get(0))
            .optional()?)
    }

    /// Settings mentah (settings.data JSON) — cermin readRaw()
    /// settingsRepo: baris hilang / JSON rusak -> objek kosong,
    /// pemanggil yang merge default. Read-only, tidak menulis.
    ///
    /// PERINGATAN untuk route sidecar: helper ini menyamakan JSON
    /// JS-valid/serde-invalid (surrogate tunggal, nesting dalam,
    /// overflow exponent) dengan objek kosong. Route wajib memakai
    /// `settings_raw_text()` + `pricing::settings_json_for_route`
    /// agar kasus tersebut fallback Node, bukan menjawab default.
    pub fn settings_json(&self) -> Result<serde_json::Value> {
        Ok(self
            .settings_raw_text()?
            .and_then(|v| serde_json::from_str::<serde_json::Value>(&v).ok())
            .filter(|v| v.is_object())
            .unwrap_or_else(|| serde_json::json!({})))
    }

    /// Settings mentah apa adanya (batch API #2): baris hilang /
    /// JSON rusak -> objek kosong (parseJson fallback JS); JSON
    /// valid bukan objek dikembalikan apa adanya supaya pemanggil
    /// bisa fallback Node (semantik spread JS atas array/string
    /// tidak dicerminkan diam-diam).
    ///
    /// PERINGATAN untuk route sidecar: lihat [`Self::settings_json`] —
    /// JSON JS-valid/serde-invalid disamakan dengan `{}`; route wajib
    /// memakai `settings_raw_text()` + `pricing::settings_json_for_route`.
    pub fn settings_raw(&self) -> Result<serde_json::Value> {
        Ok(self
            .settings_raw_text()?
            .and_then(|v| serde_json::from_str::<serde_json::Value>(&v).ok())
            .unwrap_or_else(|| serde_json::json!({})))
    }

    /// TOTP aktif? Cermin isMfaEnabled: kv dashboardMfa/state,
    /// `!!state?.enabled` (state rusak/bukan objek -> false).
    pub fn mfa_enabled(&self) -> Result<bool> {
        Ok(self
            .kv_get_json("dashboardMfa", "state")?
            .and_then(|v| v.get("enabled").cloned())
            .is_some_and(|e| match e {
                serde_json::Value::Bool(b) => b,
                serde_json::Value::Null => false,
                serde_json::Value::String(s) => !s.is_empty(),
                serde_json::Value::Number(n) => n.as_f64() != Some(0.0),
                _ => true,
            }))
    }

    fn rows_as_json(
        &self,
        sql: &str,
        params: &[&dyn rusqlite::ToSql],
    ) -> Result<Vec<serde_json::Value>> {
        let mut stmt = self.conn.prepare_cached(sql)?;
        let cols: Vec<String> = stmt.column_names().iter().map(|s| s.to_string()).collect();
        let rows = stmt.query_map(params, |row| {
            let mut obj = serde_json::Map::new();
            for (i, col) in cols.iter().enumerate() {
                let v: rusqlite::types::Value = row.get(i)?;
                obj.insert(col.clone(), sql_value_to_json(v));
            }
            Ok(serde_json::Value::Object(obj))
        })?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    /// Baris combos mentah urut createdAt ASC (combosRepo.getCombos;
    /// pemetaan rowToCombo di pemanggil).
    pub fn list_combos(&self) -> Result<Vec<serde_json::Value>> {
        self.rows_as_json(
            "SELECT id, name, kind, models, createdAt, updatedAt FROM combos ORDER BY createdAt ASC",
            &[],
        )
    }

    /// Baris combos untuk GET /api/combos/health (batch API #60).
    /// Sama seperti `list_combos` tetapi checked: None bila ada BLOB,
    /// INTEGER di luar safe JS, REAL non-finite, atau TEXT non-UTF8 ->
    /// pemanggil fallback Node.
    pub fn list_combos_checked(&self) -> Result<Option<Vec<serde_json::Value>>> {
        self.rows_as_json_checked(
            "SELECT id, name, kind, models, createdAt, updatedAt FROM combos ORDER BY createdAt ASC",
            &[],
        )
    }

    /// Baris combo by id untuk GET /api/combos/:id (batch API #57;
    /// combosRepo.getComboById: `SELECT * FROM combos WHERE id = ?`,
    /// kolom yang dibaca rowToCombo). Duplikat / nilai tak tercerminkan
    /// = Fallback, tidak ada = NotFound.
    pub fn combo_row_by_id(&self, id: &str) -> Result<ByIdRow> {
        self.row_by_id_checked(
            "SELECT id, name, kind, models, createdAt, updatedAt \
             FROM combos WHERE id = ?1 LIMIT 2",
            id,
        )
    }

    /// Baris yurCostLedger dalam rentang untuk GET /api/yur/savings
    /// (batch API #57; listCostLedger({startIso,endIso,
    /// includeInSavings:1})). None = BLOB/teks non-UTF8/integer
    /// raksasa/REAL non-finite -> fallback Node.
    pub fn list_cost_ledger_savings(
        &self,
        start_iso: &str,
        end_iso: &str,
    ) -> Result<Option<Vec<serde_json::Value>>> {
        self.rows_as_json_checked(
            "SELECT * FROM yurCostLedger WHERE timestamp >= ?1 \
             AND timestamp <= ?2 AND includeInSavings = 1 ORDER BY id ASC",
            &[&start_iso, &end_iso],
        )
    }

    /// Nama combo saja (presets exists; query sempit batch27 fix,
    /// jangan tarik models/kind). None = bentuk tak pasti (nama
    /// bukan TEXT) -> fallback Node.
    pub fn combo_names(&self) -> Result<Option<Vec<String>>> {
        let mut stmt = self.conn.prepare("SELECT name FROM combos")?;
        let rows = stmt.query_map([], |row| {
            let v: rusqlite::types::Value = row.get(0)?;
            Ok(match v {
                rusqlite::types::Value::Text(s) => Some(s),
                _ => None,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            match row? {
                Some(s) => out.push(s),
                None => return Ok(None),
            }
        }
        Ok(Some(out))
    }

    /// Ada koneksi Cursor aktif? Query sempit provider+isActive
    /// saja (batch27 fix; data/email/name tidak ditarik, token
    /// tidak menyeberang). Persis JS: rowToConn mengonversi
    /// isActive hanya 1/true, route mengecek provider==="cursor"
    /// && isActive!==false. Jadi aktif hanya Integer(1)/Real(1.0)
    /// pada provider TEXT persis "cursor"; nilai lain nonaktif.
    pub fn cursor_connection_active(&self) -> Result<Option<bool>> {
        let mut stmt = self.conn.prepare(
            "SELECT provider, isActive FROM providerConnections \
             WHERE provider = 'cursor'",
        )?;
        let rows = stmt.query_map([], |row| {
            let p: rusqlite::types::Value = row.get(0)?;
            let a: rusqlite::types::Value = row.get(1)?;
            Ok((p, a))
        })?;
        for row in rows {
            let (p, a) = row?;
            // WHERE bisa kena collation NOCASE legacy; cek persis.
            if !matches!(&p, rusqlite::types::Value::Text(s) if s == "cursor") {
                continue;
            }
            if matches!(a, rusqlite::types::Value::Integer(1))
                || matches!(a, rusqlite::types::Value::Real(f) if f == 1.0)
            {
                return Ok(Some(true));
            }
        }
        Ok(Some(false))
    }

    /// Baris providerNodes mentah (nodesRepo.getProviderNodes tanpa filter).
    pub fn list_provider_nodes(&self) -> Result<Vec<serde_json::Value>> {
        self.rows_as_json(
            "SELECT id, type, name, data, createdAt, updatedAt FROM providerNodes",
            &[],
        )
    }

    /// Baris proxyPools mentah (proxyPoolsRepo.getProxyPools;
    /// urutan updatedAt desc JS di pemanggil).
    pub fn list_proxy_pools(&self, is_active: Option<bool>) -> Result<Vec<serde_json::Value>> {
        match is_active {
            Some(active) => self.rows_as_json(
                "SELECT id, isActive, testStatus, data, createdAt, updatedAt \
                 FROM proxyPools WHERE isActive = ?1",
                &[&(active as i64)],
            ),
            None => self.rows_as_json(
                "SELECT id, isActive, testStatus, data, createdAt, updatedAt FROM proxyPools",
                &[],
            ),
        }
    }

    /// Baris providerConnections mentah untuk GET /api/providers
    /// (batch #3). None bila ada BLOB di kolom mana pun (driver JS
    /// mengembalikan Buffer, semantiknya tidak dicerminkan ->
    /// fallback Node) atau TEXT non-UTF8 (driver JS memberi string
    /// pengganti, Rust tidak bisa mencerminkan persis -> fallback
    /// tanpa panic).
    pub fn list_provider_connections(&self) -> Result<Option<Vec<serde_json::Value>>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, provider, authType, name, email, priority, isActive, \
             data, createdAt, updatedAt FROM providerConnections",
        )?;
        let cols: Vec<String> = stmt.column_names().iter().map(|s| s.to_string()).collect();
        let rows = stmt.query_map([], |row| {
            let mut obj = serde_json::Map::new();
            let mut fallback = false;
            for (i, col) in cols.iter().enumerate() {
                let v: rusqlite::types::Value = match row.get_ref(i)? {
                    rusqlite::types::ValueRef::Null => rusqlite::types::Value::Null,
                    rusqlite::types::ValueRef::Integer(n) => rusqlite::types::Value::Integer(n),
                    rusqlite::types::ValueRef::Real(f) => rusqlite::types::Value::Real(f),
                    rusqlite::types::ValueRef::Text(bytes) => match std::str::from_utf8(bytes) {
                        Ok(s) => rusqlite::types::Value::Text(s.to_string()),
                        Err(_) => {
                            fallback = true;
                            rusqlite::types::Value::Null
                        }
                    },
                    rusqlite::types::ValueRef::Blob(_) => {
                        fallback = true;
                        rusqlite::types::Value::Null
                    }
                };
                // priority Infinity JS: sort paling akhir tapi JSON
                // null; rows_as_json mengaburkannya -> fallback.
                if col == "priority" {
                    if let rusqlite::types::Value::Real(f) = v {
                        if !f.is_finite() {
                            fallback = true;
                        }
                    }
                }
                obj.insert(col.clone(), sql_value_to_json(v));
            }
            Ok((fallback, serde_json::Value::Object(obj)))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (fallback, value) = row?;
            if fallback {
                return Ok(None);
            }
            out.push(value);
        }
        Ok(Some(out))
    }

    /// Hitungan koneksi per proxyPoolId (includeUsage proxy-pools,
    /// batch #3): dari koneksi TERDEKRIPSI seperti
    /// getProviderConnections JS (state error pun menghitung bagian
    /// plaintext). None = bentuk tidak dicerminkan -> fallback Node.
    pub fn proxy_pool_usage_counts(
        &self,
        source: &conn_crypto::MasterSecretSource,
    ) -> Result<Option<std::collections::HashMap<String, u64>>> {
        let Some(rows) = self.list_provider_connections()? else {
            return Ok(None);
        };
        let mut counts = std::collections::HashMap::new();
        for row in &rows {
            let id = js_id_string(row.get("id"));
            let parsed = match row.get("data") {
                None | Some(serde_json::Value::Null) => serde_json::json!({}),
                Some(serde_json::Value::String(s)) => {
                    serde_json::from_str(s).unwrap_or_else(|_| serde_json::json!({}))
                }
                Some(other) => other.clone(),
            };
            let data = match conn_crypto::decrypt_connection_data(&parsed, &id, source) {
                conn_crypto::DecryptOutcome::Done { data, .. } => data,
                conn_crypto::DecryptOutcome::Fallback => return Ok(None),
            };
            // buildUsageMap JS: hanya proxyPoolId truthy; kunci Map
            // non-string tidak pernah cocok dengan pool.id string.
            if let Some(pool_id) = data
                .get("providerSpecificData")
                .and_then(|p| p.get("proxyPoolId"))
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
            {
                *counts.entry(pool_id.to_string()).or_insert(0) += 1;
            }
        }
        Ok(Some(counts))
    }

    /// Seperti rows_as_json, tapi None bila ada BLOB (driver JS
    /// mengembalikan Buffer), integer |x| > 2^53-1 (number JS
    /// kehilangan presisi), atau REAL non-finite (Infinity JS
    /// tidak bisa diwakili JSON; sql_value_to_json akan
    /// mengaburkannya jadi null) — bentuk tidak dicerminkan,
    /// pemanggil fallback Node.
    fn rows_as_json_checked(
        &self,
        sql: &str,
        params: &[&dyn rusqlite::ToSql],
    ) -> Result<Option<Vec<serde_json::Value>>> {
        let mut stmt = self.conn.prepare_cached(sql)?;
        let cols: Vec<String> = stmt.column_names().iter().map(|s| s.to_string()).collect();
        let rows = stmt.query_map(params, |row| {
            let mut obj = serde_json::Map::new();
            let mut bad = false;
            for (i, col) in cols.iter().enumerate() {
                let json_v = match row.get_ref(i)? {
                    rusqlite::types::ValueRef::Null => serde_json::Value::Null,
                    rusqlite::types::ValueRef::Integer(n) => {
                        if n.unsigned_abs() > 9_007_199_254_740_991 {
                            bad = true;
                        }
                        serde_json::json!(n)
                    }
                    rusqlite::types::ValueRef::Real(f) => {
                        if !f.is_finite() {
                            bad = true;
                        }
                        serde_json::Number::from_f64(f)
                            .map(serde_json::Value::Number)
                            .unwrap_or(serde_json::Value::Null)
                    }
                    // Teks non-UTF8: driver JS punya perilaku sendiri
                    // (UTF-8 lossy / error); tidak dicerminkan -> fallback.
                    rusqlite::types::ValueRef::Text(bytes) => match std::str::from_utf8(bytes) {
                        Ok(s) => serde_json::Value::String(s.to_string()),
                        Err(_) => {
                            bad = true;
                            serde_json::Value::Null
                        }
                    },
                    rusqlite::types::ValueRef::Blob(_) => {
                        bad = true;
                        serde_json::Value::Null
                    }
                };
                obj.insert(col.clone(), json_v);
            }
            Ok((bad, serde_json::Value::Object(obj)))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (bad, value) = row?;
            if bad {
                return Ok(None);
            }
            out.push(value);
        }
        Ok(Some(out))
    }

    /// Baris apiKeys mentah urut createdAt ASC untuk GET /api/keys
    /// (batch #5; pemetaan rowToKey di pemanggil). Kolom `keyHash`
    /// SENGAJA tidak di-SELECT: hash secret tidak pernah masuk
    /// memori jalur ini, apalagi keluar respons. Kolom `key` hanya
    /// untuk derivasi keyPrefix persis JS.
    pub fn list_api_key_rows(&self) -> Result<Option<Vec<serde_json::Value>>> {
        self.rows_as_json_checked(
            "SELECT id, key, name, machineId, isActive, createdAt, \
             accessRestricted, accessAllow, rpmLimit, tpmLimit, \
             keyGroup, keyTemplate, routingRules, quotaTokenDaily, \
             quotaTokenMonthly, quotaUsdDailyMicro, \
             quotaUsdMonthlyMicro, quotaIdrDaily, quotaIdrMonthly, \
             keyPrefix, mustRotate FROM apiKeys ORDER BY createdAt ASC",
            &[],
        )
    }

    /// Baris yurRateLimitHits terbaru untuk GET rate-limit/security
    /// (batch API #53). Cermin `listRateLimitHits(limit)`:
    /// `SELECT * FROM yurRateLimitHits ORDER BY id DESC LIMIT ?`.
    /// None bila BLOB/integer di luar safe JS/REAL non-finite.
    pub fn list_rate_limit_hits(&self, limit: i64) -> Result<Option<Vec<serde_json::Value>>> {
        let limit = limit.clamp(1, 100);
        self.rows_as_json_checked(
            "SELECT * FROM yurRateLimitHits ORDER BY id DESC LIMIT ?",
            &[&limit],
        )
    }

    /// Baris mentah minimum providerConnections untuk
    /// getConnectionEncryptionStatus (batch API #53): hanya id,
    /// provider, data yang di-SELECT route JS. None bila
    /// BLOB/integer di luar safe JS/REAL non-finite.
    pub fn list_connection_encryption_rows(&self) -> Result<Option<Vec<serde_json::Value>>> {
        self.rows_as_json_checked("SELECT id, provider, data FROM providerConnections", &[])
    }

    /// Baris apiKeyQuotaUsage untuk periodKey harian+bulanan WIB
    /// (batch #5, baca saja — tidak ada enforcement/reset di Rust).
    /// None bila tabel hilang, urutan kolom beda dari schema.js
    /// (JS SELECT * mengeluarkan urutan kolom aktual), ada baris
    /// duplikat (apiKeyId, periodType), BLOB, atau integer raksasa
    /// -> pemanggil fallback Node.
    pub fn quota_usage_rows(
        &self,
        day_key: &str,
        month_key: &str,
    ) -> Result<Option<Vec<serde_json::Value>>> {
        const EXPECTED: &[&str] = &[
            "apiKeyId",
            "periodType",
            "periodKey",
            "tokensUsed",
            "costMicroUsdUsed",
            "costIdrMicroUsed",
            "requests",
            "unknownCostRequests",
            "updatedAt",
        ];
        let mut stmt = self.conn.prepare("PRAGMA table_info(apiKeyQuotaUsage)")?;
        let present: Vec<String> = stmt
            .query_map([], |r| r.get::<_, String>(1))?
            .collect::<std::result::Result<_, _>>()?;
        if present.iter().map(String::as_str).collect::<Vec<_>>() != EXPECTED {
            return Ok(None);
        }
        let Some(rows) = self.rows_as_json_checked(
            "SELECT apiKeyId, periodType, periodKey, tokensUsed, \
             costMicroUsdUsed, costIdrMicroUsed, requests, \
             unknownCostRequests, updatedAt FROM apiKeyQuotaUsage \
             WHERE (periodType = 'day' AND periodKey = ?1) \
                OR (periodType = 'month' AND periodKey = ?2)",
            &[&day_key, &month_key],
        )?
        else {
            return Ok(None);
        };
        let mut seen = HashSet::new();
        for row in &rows {
            let key = (
                row.get("apiKeyId")
                    .map(|v| v.to_string())
                    .unwrap_or_default(),
                row.get("periodType")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
            );
            if !seen.insert(key) {
                return Ok(None);
            }
        }
        Ok(Some(rows))
    }

    /// Baris usageHistory teratas untuk GET /api/usage/logs +
    /// request-logs (batch API #8, getRecentLogs(200)).
    /// Kolom `apiKey`/`endpoint`/`cost`/`meta` SENGAJA tidak
    /// di-SELECT: apiKey mentah tidak pernah masuk jalur ini.
    /// None bila id bukan integer (urutan JS tidak
    /// dicerminkan) -> pemanggil fallback Node.
    pub fn usage_log_rows(&self) -> Result<Option<Vec<UsageLogRow>>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, timestamp, provider, model, connectionId, \
             promptTokens, completionTokens, status, tokens \
             FROM usageHistory ORDER BY id DESC LIMIT 200",
        )?;
        let rows = stmt.query_map([], |row| {
            let get = |i: usize| -> rusqlite::Result<SqlScalar> {
                Ok(SqlScalar::from_sql(
                    row.get::<_, rusqlite::types::Value>(i)?,
                ))
            };
            Ok(UsageLogRow {
                id: get(0)?,
                timestamp: get(1)?,
                provider: get(2)?,
                model: get(3)?,
                connection_id: get(4)?,
                prompt_tokens: get(5)?,
                completion_tokens: get(6)?,
                status: get(7)?,
                tokens: get(8)?,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            let row = row?;
            if !matches!(row.id, SqlScalar::Integer(_)) {
                return Ok(None);
            }
            out.push(row);
        }
        Ok(Some(out))
    }

    /// Nama akun untuk log usage: hanya kolom id/name/email
    /// providerConnections. Kolom `data` (envelope secret)
    /// tidak di-SELECT dan tidak didekripsi — di rowToConn JS
    /// kolom name/email menimpa hasil dekripsi, jadi wire
    /// identik tanpa menyentuh secret/master.
    pub fn connection_names(&self) -> Result<Vec<NameRow>> {
        self.name_rows("SELECT id, name, email FROM providerConnections", true)
    }

    /// Nama node untuk GET /api/usage/providers: id/name saja
    /// (rowToNode JS: kolom name menimpa data).
    pub fn provider_node_names(&self) -> Result<Vec<NameRow>> {
        self.name_rows("SELECT id, name FROM providerNodes", false)
    }

    fn name_rows(&self, sql: &str, with_email: bool) -> Result<Vec<NameRow>> {
        let mut stmt = self.conn.prepare(sql)?;
        let rows = stmt.query_map([], |row| {
            let get = |i: usize| -> rusqlite::Result<SqlScalar> {
                Ok(SqlScalar::from_sql(
                    row.get::<_, rusqlite::types::Value>(i)?,
                ))
            };
            Ok(NameRow {
                id: get(0)?,
                name: get(1)?,
                email: if with_email { Some(get(2)?) } else { None },
            })
        })?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    /// DISTINCT provider requestDetails urut SQLite persis
    /// getDistinctProviders JS (ORDER BY provider ASC).
    pub fn distinct_usage_providers(&self) -> Result<Vec<SqlScalar>> {
        let mut stmt = self.conn.prepare(
            "SELECT DISTINCT provider FROM requestDetails \
             WHERE provider IS NOT NULL ORDER BY provider ASC",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(SqlScalar::from_sql(
                row.get::<_, rusqlite::types::Value>(0)?,
            ))
        })?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    /// Satu halaman requestDetails untuk GET
    /// /api/usage/request-details (batch API #21): SQL
    /// identik getRequestDetails JS — COUNT(*) lalu
    /// SELECT data saja (kolom lain hanya filter, tidak
    /// pernah keluar), kondisi urutan repo (provider,
    /// model, connectionId, status, timestamp >=,
    /// timestamp <=), ORDER BY timestamp DESC LIMIT ?
    /// OFFSET ?. Param tanggal sudah ISO kanonis dari
    /// pemanggil. None = fallback Node: `data` non-TEXT
    /// (parseJson JS mengembalikan nilai mentah driver)
    /// atau COUNT bukan integer aman. Err (tabel/kolom
    /// hilang) juga fallback di pemanggil (500 JS milik
    /// Node).
    #[allow(clippy::too_many_arguments)]
    pub fn request_details_page(
        &self,
        provider: Option<&str>,
        model: Option<&str>,
        connection_id: Option<&str>,
        status: Option<&str>,
        start_iso: Option<&str>,
        end_iso: Option<&str>,
        limit: i64,
        offset: i64,
    ) -> Result<Option<(i64, Vec<String>)>> {
        let mut conds: Vec<&str> = Vec::new();
        let mut params: Vec<&str> = Vec::new();
        for (cond, value) in [
            ("provider = ?", provider),
            ("model = ?", model),
            ("connectionId = ?", connection_id),
            ("status = ?", status),
            ("timestamp >= ?", start_iso),
            ("timestamp <= ?", end_iso),
        ] {
            if let Some(v) = value {
                conds.push(cond);
                params.push(v);
            }
        }
        let where_clause = if conds.is_empty() {
            String::new()
        } else {
            format!("WHERE {}", conds.join(" AND "))
        };
        let count_sql = format!("SELECT COUNT(*) as c FROM requestDetails {where_clause}");
        let total: rusqlite::types::Value = self.conn.query_row(
            &count_sql,
            rusqlite::params_from_iter(params.iter()),
            |row| row.get(0),
        )?;
        let total = match total {
            rusqlite::types::Value::Integer(n) if (0..=9_007_199_254_740_991).contains(&n) => n,
            _ => return Ok(None),
        };
        let page_sql = format!(
            "SELECT data FROM requestDetails {where_clause} \
             ORDER BY timestamp DESC LIMIT ? OFFSET ?"
        );
        let mut stmt = self.conn.prepare(&page_sql)?;
        let mut bound: Vec<rusqlite::types::Value> = params
            .iter()
            .map(|p| rusqlite::types::Value::Text((*p).to_string()))
            .collect();
        bound.push(rusqlite::types::Value::Integer(limit));
        bound.push(rusqlite::types::Value::Integer(offset));
        let rows = stmt.query_map(rusqlite::params_from_iter(bound.iter()), |row| {
            row.get::<_, rusqlite::types::Value>(0)
        })?;
        let mut out = Vec::new();
        for row in rows {
            match row? {
                rusqlite::types::Value::Text(data) => out.push(data),
                _ => return Ok(None),
            }
        }
        Ok(Some((total, out)))
    }

    /// Baris usageHistory untuk GET /api/usage/chart
    /// period today/24h (batch API #19): SQL identik
    /// getChartData JS (tanpa ORDER BY, urutan akumulasi
    /// f64 sama). None bila > 1.000.000 baris (JS memuat
    /// semua; fallback Node yang menanggung) -> pemanggil
    /// fallback Node.
    pub fn usage_chart_history_rows(
        &self,
        since_iso: &str,
    ) -> Result<Option<Vec<ChartHistoryRow>>> {
        let mut stmt = self.conn.prepare(
            "SELECT timestamp, promptTokens, completionTokens, cost \
             FROM usageHistory WHERE timestamp >= ?1",
        )?;
        let rows = stmt.query_map([since_iso], |row| {
            let get = |i: usize| -> rusqlite::Result<SqlScalar> {
                Ok(SqlScalar::from_sql(
                    row.get::<_, rusqlite::types::Value>(i)?,
                ))
            };
            Ok(ChartHistoryRow {
                timestamp: get(0)?,
                prompt_tokens: get(1)?,
                completion_tokens: get(2)?,
                cost: get(3)?,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
            if out.len() > 1_000_000 {
                return Ok(None);
            }
        }
        Ok(Some(out))
    }

    /// Baris usageDaily untuk GET /api/usage/chart period
    /// 7d/30d/60d (cutoff Some) / all (None): SQL identik
    /// loadDaysInRange JS. None bila > 20.000 baris ->
    /// pemanggil fallback Node.
    pub fn usage_daily_rows(&self, cutoff: Option<&str>) -> Result<Option<Vec<ChartDailyRow>>> {
        let sql = if cutoff.is_some() {
            "SELECT dateKey, data FROM usageDaily \
             WHERE dateKey >= ?1 ORDER BY dateKey ASC"
        } else {
            "SELECT dateKey, data FROM usageDaily ORDER BY dateKey ASC"
        };
        let mut stmt = self.conn.prepare(sql)?;
        let map_row = |row: &rusqlite::Row<'_>| -> rusqlite::Result<ChartDailyRow> {
            let get = |i: usize| -> rusqlite::Result<SqlScalar> {
                Ok(SqlScalar::from_sql(
                    row.get::<_, rusqlite::types::Value>(i)?,
                ))
            };
            Ok(ChartDailyRow {
                date_key: get(0)?,
                data: get(1)?,
            })
        };
        // Iterasi malas: cap berhenti sebelum baris
        // berikutnya dibaca, bukan sesudah collect semua.
        let mut out = Vec::new();
        match cutoff {
            Some(c) => {
                for row in stmt.query_map([c], map_row)? {
                    out.push(row?);
                    if out.len() > 20_000 {
                        return Ok(None);
                    }
                }
            }
            None => {
                for row in stmt.query_map([], map_row)? {
                    out.push(row?);
                    if out.len() > 20_000 {
                        return Ok(None);
                    }
                }
            }
        }
        Ok(Some(out))
    }

    /// Baris koneksi untuk usage stats/history (batch
    /// API #23): SELECT tanpa ORDER BY persis
    /// getProviderConnections JS (sort priority di
    /// pemanggil). None bila > 20.000 baris -> fallback.
    pub fn stats_connection_rows(&self) -> Result<Option<Vec<StatsConnectionRow>>> {
        let mut stmt = self
            .conn
            .prepare("SELECT id, name, email, priority FROM providerConnections")?;
        let rows = stmt.query_map([], |row| {
            let get = |i: usize| -> rusqlite::Result<SqlScalar> {
                Ok(SqlScalar::from_sql(
                    row.get::<_, rusqlite::types::Value>(i)?,
                ))
            };
            Ok(StatsConnectionRow {
                id: get(0)?,
                name: get(1)?,
                email: get(2)?,
                priority: get(3)?,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
            if out.len() > 20_000 {
                return Ok(None);
            }
        }
        Ok(Some(out))
    }

    /// Baris node untuk usage stats/history (batch API
    /// #23): id/name saja (rowToNode JS: kolom name
    /// menimpa data). None bila > 20.000 baris.
    pub fn stats_node_rows(&self) -> Result<Option<Vec<NameRow>>> {
        let mut stmt = self.conn.prepare("SELECT id, name FROM providerNodes")?;
        let rows = stmt.query_map([], |row| {
            let get = |i: usize| -> rusqlite::Result<SqlScalar> {
                Ok(SqlScalar::from_sql(
                    row.get::<_, rusqlite::types::Value>(i)?,
                ))
            };
            Ok(NameRow {
                id: get(0)?,
                name: get(1)?,
                email: None,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
            if out.len() > 20_000 {
                return Ok(None);
            }
        }
        Ok(Some(out))
    }

    /// Query usageHistory stats/history bersama: SQL +
    /// kolom persis getUsageStats JS per keperluan,
    /// cap baris (None = fallback Node yang menanggung).
    fn stats_history_rows(
        &self,
        sql: &str,
        params: &[&str],
        cap: usize,
        cols: &[&str],
    ) -> Result<Option<Vec<StatsHistoryRow>>> {
        let mut stmt = self.conn.prepare(sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(params.iter()), |row| {
            let mut vals: Vec<SqlScalar> = Vec::with_capacity(cols.len());
            for i in 0..cols.len() {
                vals.push(SqlScalar::from_sql(
                    row.get::<_, rusqlite::types::Value>(i)?,
                ));
            }
            let take = |vals: &mut Vec<SqlScalar>, name: &str| -> SqlScalar {
                match cols.iter().position(|c| *c == name) {
                    Some(i) => std::mem::replace(&mut vals[i], SqlScalar::Null),
                    None => SqlScalar::Null,
                }
            };
            Ok(StatsHistoryRow {
                timestamp: take(&mut vals, "timestamp"),
                provider: take(&mut vals, "provider"),
                model: take(&mut vals, "model"),
                connection_id: take(&mut vals, "connectionId"),
                api_key: take(&mut vals, "apiKey"),
                endpoint: take(&mut vals, "endpoint"),
                prompt_tokens: take(&mut vals, "promptTokens"),
                completion_tokens: take(&mut vals, "completionTokens"),
                cost: take(&mut vals, "cost"),
                status: take(&mut vals, "status"),
                tokens: take(&mut vals, "tokens"),
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
            if out.len() > cap {
                return Ok(None);
            }
        }
        Ok(Some(out))
    }

    /// 100 baris terbaru untuk recentRequests stats.
    pub fn usage_stats_recent_rows(&self) -> Result<Option<Vec<StatsHistoryRow>>> {
        self.stats_history_rows(
            "SELECT timestamp, provider, model, tokens, status \
             FROM usageHistory ORDER BY id DESC LIMIT 100",
            &[],
            100,
            &["timestamp", "provider", "model", "tokens", "status"],
        )
    }

    /// Baris jendela last10Minutes stats (kedua batas
    /// string ISO persis JS).
    pub fn usage_stats_last10_rows(
        &self,
        since_iso: &str,
        until_iso: &str,
    ) -> Result<Option<Vec<StatsHistoryRow>>> {
        self.stats_history_rows(
            "SELECT timestamp, promptTokens, completionTokens, cost \
             FROM usageHistory WHERE timestamp >= ?1 AND timestamp <= ?2",
            &[since_iso, until_iso],
            1_000_000,
            &["timestamp", "promptTokens", "completionTokens", "cost"],
        )
    }

    /// Baris overlay lastUsed cabang harian stats.
    pub fn usage_stats_overlay_rows(
        &self,
        since_iso: &str,
    ) -> Result<Option<Vec<StatsHistoryRow>>> {
        self.stats_history_rows(
            "SELECT timestamp, provider, model, connectionId, apiKey, endpoint \
             FROM usageHistory WHERE timestamp >= ?1",
            &[since_iso],
            1_000_000,
            &[
                "timestamp",
                "provider",
                "model",
                "connectionId",
                "apiKey",
                "endpoint",
            ],
        )
    }

    /// Baris cabang live today/24h stats (tanpa batas
    /// atas persis JS).
    pub fn usage_stats_live_rows(&self, since_iso: &str) -> Result<Option<Vec<StatsHistoryRow>>> {
        self.stats_history_rows(
            "SELECT timestamp, provider, model, connectionId, apiKey, endpoint, \
             promptTokens, completionTokens, cost, tokens \
             FROM usageHistory WHERE timestamp >= ?1",
            &[since_iso],
            1_000_000,
            &[
                "timestamp",
                "provider",
                "model",
                "connectionId",
                "apiKey",
                "endpoint",
                "promptTokens",
                "completionTokens",
                "cost",
                "tokens",
            ],
        )
    }

    /// Baris providerConnections untuk GET
    /// /api/models/availability (batch API #9): hanya kolom
    /// yang dibaca route (id/provider/name/email/priority +
    /// data tempat modelLock_*/testStatus/lastError hidup).
    /// authType/isActive/createdAt/updatedAt sengaja tidak
    /// di-SELECT. None bila BLOB/integer raksasa/REAL
    /// non-finite -> pemanggil fallback Node.
    pub fn availability_connection_rows(&self) -> Result<Option<Vec<serde_json::Value>>> {
        self.rows_as_json_checked(
            "SELECT id, provider, name, email, priority, data \
             FROM providerConnections",
            &[],
        )
    }

    /// Lookup by id bersama batch #14: SQL `WHERE id = ?1
    /// LIMIT 2` persis repo JS (kolasi/affinity kolom apa
    /// adanya), checked seperti rows_as_json_checked.
    /// Duplikat = Fallback (urutan db.get JS tak
    /// dispesifikasikan; PK kanonis membuatnya mustahil).
    fn row_by_id_checked(&self, sql: &str, id: &str) -> Result<ByIdRow> {
        let Some(mut rows) = self.rows_as_json_checked(sql, &[&id])? else {
            return Ok(ByIdRow::Fallback);
        };
        Ok(match rows.len() {
            0 => ByIdRow::NotFound,
            1 => ByIdRow::Found(rows.remove(0)),
            _ => ByIdRow::Fallback,
        })
    }

    /// Baris apiKeys by id untuk GET /api/keys/:id (batch
    /// #14). Kolom sama seperti list_api_key_rows:
    /// `keyHash` SENGAJA tidak di-SELECT.
    pub fn api_key_row_by_id(&self, id: &str) -> Result<ByIdRow> {
        self.row_by_id_checked(
            "SELECT id, key, name, machineId, isActive, createdAt, \
             accessRestricted, accessAllow, rpmLimit, tpmLimit, \
             keyGroup, keyTemplate, routingRules, quotaTokenDaily, \
             quotaTokenMonthly, quotaUsdDailyMicro, \
             quotaUsdMonthlyMicro, quotaIdrDaily, quotaIdrMonthly, \
             keyPrefix, mustRotate FROM apiKeys WHERE id = ?1 LIMIT 2",
            id,
        )
    }

    /// Baris providerConnections by id untuk GET
    /// /api/providers/:id (batch #14). Kolom sama seperti
    /// list_provider_connections, checked lebih ketat
    /// (integer raksasa/REAL non-finite ikut fallback).
    pub fn provider_connection_row_by_id(&self, id: &str) -> Result<ByIdRow> {
        self.row_by_id_checked(
            "SELECT id, provider, authType, name, email, priority, \
             isActive, data, createdAt, updatedAt \
             FROM providerConnections WHERE id = ?1 LIMIT 2",
            id,
        )
    }

    /// Baris proxyPools by id untuk GET
    /// /api/proxy-pools/:id (batch #14). Kolom sama
    /// seperti list_proxy_pools, checked.
    pub fn proxy_pool_row_by_id(&self, id: &str) -> Result<ByIdRow> {
        self.row_by_id_checked(
            "SELECT id, isActive, testStatus, data, createdAt, \
             updatedAt FROM proxyPools WHERE id = ?1 LIMIT 2",
            id,
        )
    }

    /// Baris keyTemplates urut name ASC untuk GET
    /// /api/key-templates (batch #15; rowToTemplate di
    /// pemanggil). None = bentuk tak tercerminkan
    /// (BLOB/integer raksasa/REAL non-finite) -> fallback.
    pub fn list_key_template_rows(&self) -> Result<Option<Vec<serde_json::Value>>> {
        self.rows_as_json_checked(
            "SELECT id, name, rules, createdAt, updatedAt \
             FROM keyTemplates ORDER BY name ASC",
            &[],
        )
    }

    /// Baris keyTemplates by name untuk GET
    /// /api/key-templates/:name (batch #15). Duplikat
    /// nama = Fallback (urutan db.get JS tak dispesifikasikan).
    pub fn key_template_row_by_name(&self, name: &str) -> Result<ByIdRow> {
        self.row_by_id_checked(
            "SELECT id, name, rules, createdAt, updatedAt \
             FROM keyTemplates WHERE name = ?1 LIMIT 2",
            name,
        )
    }

    /// Baris yurHealthRollup untuk GET /api/yur/health
    /// (batch API #29): SQL identik listHealthRollup JS
    /// (provider/model opsional, bucketHour >= ?, ORDER BY
    /// bucketHour ASC). None bila > 1.000.000 baris; Err
    /// (tabel/kolom hilang) juga fallback di pemanggil.
    pub fn health_rollup_rows(
        &self,
        provider: Option<&str>,
        model: Option<&str>,
        since_bucket_hour: i64,
    ) -> Result<Option<Vec<HealthRollupRow>>> {
        let mut conds: Vec<&str> = Vec::new();
        let mut params: Vec<rusqlite::types::Value> = Vec::new();
        if let Some(p) = provider {
            conds.push("provider = ?");
            params.push(rusqlite::types::Value::Text(p.to_string()));
        }
        if let Some(m) = model {
            conds.push("model = ?");
            params.push(rusqlite::types::Value::Text(m.to_string()));
        }
        conds.push("bucketHour >= ?");
        params.push(rusqlite::types::Value::Integer(since_bucket_hour));
        let sql = format!(
            "SELECT provider, model, source, bucketHour, requests, successes, failures, \
             latencySumMs, latencyCount, latLt500, latLt1000, latLt2000, latLt5000, \
             latLt15000, latGte15000, lastError, lastStatus \
             FROM yurHealthRollup WHERE {} ORDER BY bucketHour ASC",
            conds.join(" AND ")
        );
        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(params.iter()), |row| {
            let get = |i: usize| -> rusqlite::Result<SqlScalar> {
                Ok(SqlScalar::from_sql(
                    row.get::<_, rusqlite::types::Value>(i)?,
                ))
            };
            Ok(HealthRollupRow {
                provider: get(0)?,
                model: get(1)?,
                source: get(2)?,
                bucket_hour: get(3)?,
                requests: get(4)?,
                successes: get(5)?,
                failures: get(6)?,
                latency_sum_ms: get(7)?,
                latency_count: get(8)?,
                lat_lt_500: get(9)?,
                lat_lt_1000: get(10)?,
                lat_lt_2000: get(11)?,
                lat_lt_5000: get(12)?,
                lat_lt_15000: get(13)?,
                lat_gte_15000: get(14)?,
                last_error: get(15)?,
                last_status: get(16)?,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
            if out.len() > 1_000_000 {
                return Ok(None);
            }
        }
        Ok(Some(out))
    }

    /// Baris yurScanResults kind='eval' untuk GET /api/yur/evals
    /// (batch API #31): SQL identik listEvalResults JS —
    /// `SELECT * FROM yurScanResults WHERE kind = 'eval'` + filter
    /// provider/model opsional `AND provider = ?` / `AND model = ?`,
    /// lalu `ORDER BY id DESC LIMIT ?`. None bila ada BLOB, integer di
    /// luar safe JS, atau REAL non-finite (pemanggil fallback Node).
    pub fn list_eval_result_rows(
        &self,
        provider: Option<&str>,
        model: Option<&str>,
        limit: i64,
    ) -> Result<Option<Vec<serde_json::Value>>> {
        let mut sql = String::from("SELECT * FROM yurScanResults WHERE kind = 'eval'");
        let mut params: Vec<rusqlite::types::Value> = Vec::new();
        if let Some(provider) = provider {
            sql.push_str(" AND provider = ?");
            params.push(rusqlite::types::Value::Text(provider.to_string()));
        }
        if let Some(model) = model {
            sql.push_str(" AND model = ?");
            params.push(rusqlite::types::Value::Text(model.to_string()));
        }
        sql.push_str(" ORDER BY id DESC LIMIT ?");
        params.push(rusqlite::types::Value::Integer(limit));
        let bound: Vec<&dyn rusqlite::ToSql> =
            params.iter().map(|v| v as &dyn rusqlite::ToSql).collect();
        self.rows_as_json_checked(&sql, &bound)
    }

    /// Baris yurRoutingLog untuk GET /api/yur/routing/decisions
    /// (batch API #32): SQL identik `listRoutingDecisions({
    /// mode, limit })` JS — `SELECT * FROM yurRoutingLog` +
    /// `WHERE mode = ?` bila mode truthy + `ORDER BY id DESC
    /// LIMIT ?`. SELECT * supaya urutan kolom sama dengan driver
    /// JS. None bila ada BLOB, integer di luar safe JS, atau
    /// REAL non-finite -> pemanggil fallback Node.
    pub fn list_routing_decisions(
        &self,
        mode: Option<&str>,
        limit: i64,
    ) -> Result<Option<Vec<serde_json::Value>>> {
        let mut sql = String::from("SELECT * FROM yurRoutingLog");
        let mut params: Vec<rusqlite::types::Value> = Vec::new();
        if let Some(mode) = mode {
            sql.push_str(" WHERE mode = ?");
            params.push(rusqlite::types::Value::Text(mode.to_string()));
        }
        sql.push_str(" ORDER BY id DESC LIMIT ?");
        params.push(rusqlite::types::Value::Integer(limit));
        let bound: Vec<&dyn rusqlite::ToSql> =
            params.iter().map(|v| v as &dyn rusqlite::ToSql).collect();
        self.rows_as_json_checked(&sql, &bound)
    }

    /// Baris usageHistory untuk GET /api/usage/export (batch #54) —
    /// cermin `getUsageHistory({...filters, limit, offset})` di
    /// `src/lib/db/repos/usageRepo.js`: SELECT kolom yang sama +
    /// WHERE urutan provider, model, connectionId, status,
    /// timestamp >= ?, timestamp <= ? + ORDER BY id ASC LIMIT ?
    /// (+ OFFSET ? bila offset truthy). None bila ada BLOB,
    /// integer di luar safe JS, REAL non-finite, atau teks non-UTF8
    /// -> pemanggil fallback Node.
    #[allow(clippy::too_many_arguments)]
    pub fn usage_history_export_page(
        &self,
        provider: Option<&str>,
        model: Option<&str>,
        connection_id: Option<&str>,
        status: Option<&str>,
        start_iso: Option<&str>,
        end_iso: Option<&str>,
        limit: i64,
        offset: i64,
    ) -> Result<Option<Vec<serde_json::Value>>> {
        let mut conds: Vec<&str> = Vec::new();
        let mut params: Vec<rusqlite::types::Value> = Vec::new();
        for (cond, value) in [
            ("provider = ?", provider),
            ("model = ?", model),
            ("connectionId = ?", connection_id),
            ("status = ?", status),
            ("timestamp >= ?", start_iso),
            ("timestamp <= ?", end_iso),
        ] {
            if let Some(v) = value {
                conds.push(cond);
                params.push(rusqlite::types::Value::Text(v.to_string()));
            }
        }
        let mut sql = String::from(
            "SELECT timestamp, provider, model, connectionId, apiKey, endpoint, \
             cost, status, tokens, requestId, attemptSeq FROM usageHistory",
        );
        if !conds.is_empty() {
            sql.push_str(&format!(" WHERE {}", conds.join(" AND ")));
        }
        sql.push_str(" ORDER BY id ASC LIMIT ?");
        params.push(rusqlite::types::Value::Integer(limit));
        if offset != 0 {
            sql.push_str(" OFFSET ?");
            params.push(rusqlite::types::Value::Integer(offset));
        }
        let bound: Vec<&dyn rusqlite::ToSql> =
            params.iter().map(|v| v as &dyn rusqlite::ToSql).collect();
        self.rows_as_json_checked(&sql, &bound)
    }

    /// Baris yurRoutingLog untuk GET /api/usage/export sumber
    /// `routing` (batch #54) — cermin `listRoutingDecisions({
    /// mode, limit, offset, since, until, provider, model,
    /// status })` di `src/lib/db/repos/yurRepo.js`: SELECT * +
    /// WHERE urutan mode, createdAt >= ?, createdAt <= ?,
    /// (chosenModel LIKE ? OR actualModel LIKE ?),
    /// (chosenModel = ? OR actualModel = ?), outcome = ? +
    /// ORDER BY id DESC LIMIT ? (+ OFFSET ? bila offset truthy).
    /// None bila ada BLOB, integer di luar safe JS, REAL
    /// non-finite, atau teks non-UTF8 -> fallback Node.
    #[allow(clippy::too_many_arguments)]
    pub fn routing_log_export_page(
        &self,
        mode: Option<&str>,
        since: Option<&str>,
        until: Option<&str>,
        provider: Option<&str>,
        model: Option<&str>,
        status: Option<&str>,
        limit: i64,
        offset: i64,
    ) -> Result<Option<Vec<serde_json::Value>>> {
        let mut conds: Vec<&str> = Vec::new();
        let mut params: Vec<rusqlite::types::Value> = Vec::new();
        if let Some(v) = mode {
            conds.push("mode = ?");
            params.push(rusqlite::types::Value::Text(v.to_string()));
        }
        if let Some(v) = since {
            conds.push("createdAt >= ?");
            params.push(rusqlite::types::Value::Text(v.to_string()));
        }
        if let Some(v) = until {
            conds.push("createdAt <= ?");
            params.push(rusqlite::types::Value::Text(v.to_string()));
        }
        if let Some(v) = provider {
            conds.push("(chosenModel LIKE ? OR actualModel LIKE ?)");
            let pattern = format!("{v}/%");
            params.push(rusqlite::types::Value::Text(pattern.clone()));
            params.push(rusqlite::types::Value::Text(pattern));
        }
        if let Some(v) = model {
            conds.push("(chosenModel = ? OR actualModel = ?)");
            params.push(rusqlite::types::Value::Text(v.to_string()));
            params.push(rusqlite::types::Value::Text(v.to_string()));
        }
        if let Some(v) = status {
            conds.push("outcome = ?");
            params.push(rusqlite::types::Value::Text(v.to_string()));
        }
        let mut sql = String::from("SELECT * FROM yurRoutingLog");
        if !conds.is_empty() {
            sql.push_str(&format!(" WHERE {}", conds.join(" AND ")));
        }
        sql.push_str(" ORDER BY id DESC LIMIT ?");
        params.push(rusqlite::types::Value::Integer(limit));
        if offset != 0 {
            sql.push_str(" OFFSET ?");
            params.push(rusqlite::types::Value::Integer(offset));
        }
        let bound: Vec<&dyn rusqlite::ToSql> =
            params.iter().map(|v| v as &dyn rusqlite::ToSql).collect();
        self.rows_as_json_checked(&sql, &bound)
    }

    /// Baris yurRoutingLog untuk GET /api/yur/routing/autotune (batch API
    /// #34): SQL identik `listRoutingDecisions({ mode: "live", limit: 5000,
    /// since })` JS — `SELECT * FROM yurRoutingLog WHERE mode = ? AND
    /// createdAt >= ? ORDER BY id DESC LIMIT ?`, tapi hanya kolom yang
    /// memengaruhi analisis (`tier`, `escalations`, `outcome`) yang
    /// dialokasikan. Semua kolom tetap divalidasi: BLOB, integer di luar
    /// safe JS, REAL apa pun (format JSON.stringify bisa beda), teks non-UTF8
    /// -> None = pemanggil fallback Node utuh.
    pub fn autotune_rows_since(
        &self,
        mode: &str,
        since: &str,
        limit: i64,
    ) -> Result<Option<Vec<AutoTuneRow>>> {
        let mut stmt = self.conn.prepare(
            "SELECT * FROM yurRoutingLog WHERE mode = ? AND createdAt >= ? ORDER BY id DESC LIMIT ?",
        )?;
        let cols: Vec<String> = stmt.column_names().iter().map(|s| s.to_string()).collect();
        let (Some(tier_i), Some(esc_i), Some(out_i)) = (
            cols.iter().position(|c| c == "tier"),
            cols.iter().position(|c| c == "escalations"),
            cols.iter().position(|c| c == "outcome"),
        ) else {
            return Ok(None);
        };
        let mut rows = stmt.query(rusqlite::params![mode, since, limit])?;
        let mut out = Vec::new();
        while let Some(row) = rows.next()? {
            let mut unsafe_value = false;
            for i in 0..cols.len() {
                match row.get_ref(i)? {
                    rusqlite::types::ValueRef::Blob(_) => unsafe_value = true,
                    rusqlite::types::ValueRef::Integer(n)
                        if n.unsigned_abs() > 9_007_199_254_740_991 =>
                    {
                        unsafe_value = true
                    }
                    // REAL tidak dipakai kolom autotune yang sah; menolak
                    // semuanya menghindari beda format angka JSON.stringify.
                    rusqlite::types::ValueRef::Real(_) => unsafe_value = true,
                    rusqlite::types::ValueRef::Text(bytes)
                        if std::str::from_utf8(bytes).is_err() =>
                    {
                        unsafe_value = true
                    }
                    _ => {}
                }
            }
            if unsafe_value {
                return Ok(None);
            }
            let scalar = |idx: usize| -> Option<SqlScalar> {
                match row.get_ref(idx).ok()? {
                    rusqlite::types::ValueRef::Null => Some(SqlScalar::Null),
                    rusqlite::types::ValueRef::Integer(n) => Some(SqlScalar::Integer(n)),
                    rusqlite::types::ValueRef::Text(bytes) => std::str::from_utf8(bytes)
                        .ok()
                        .map(|s| SqlScalar::Text(s.to_string())),
                    _ => None,
                }
            };
            let (Some(tier), Some(escalations), Some(outcome)) =
                (scalar(tier_i), scalar(esc_i), scalar(out_i))
            else {
                return Ok(None);
            };
            out.push(AutoTuneRow {
                tier,
                escalations,
                outcome,
            });
        }
        Ok(Some(out))
    }

    /// Satu baris yurRoutingLog by id untuk GET
    /// /api/yur/routing/decisions?id= (batch API #32). SQL
    /// `SELECT * FROM yurRoutingLog WHERE id = ?` dengan ikatan
    /// angka JS (REAL/INTEGER affinity SQLite sama dengan driver
    /// Node).
    pub fn routing_decision_row(&self, id: f64) -> Result<ByIdRow> {
        let Some(mut rows) =
            self.rows_as_json_checked("SELECT * FROM yurRoutingLog WHERE id = ?", &[&id])?
        else {
            return Ok(ByIdRow::Fallback);
        };
        Ok(match rows.len() {
            0 => ByIdRow::NotFound,
            1 => ByIdRow::Found(rows.remove(0)),
            _ => ByIdRow::Fallback,
        })
    }

    /// Halaman usageHistory untuk GET /api/yur/traffic (batch API #55) —
    /// cermin `getUsageHistoryPage` di `src/lib/db/repos/usageRepo.js`:
    /// `SELECT COUNT(*) AS c FROM usageHistory WHERE ...` lalu `SELECT id,
    /// timestamp, provider, model, connectionId, apiKey, endpoint, cost,
    /// status, tokens, requestId, attemptSeq FROM usageHistory WHERE ...
    /// ORDER BY id DESC LIMIT ? OFFSET ?` dengan urutan kondisi provider,
    /// model, connectionId, status, timestamp >= ?, timestamp <= ?.
    /// None bila COUNT bukan integer aman atau ada BLOB / integer di luar
    /// safe JS / REAL non-finite / teks non-UTF8 -> pemanggil fallback Node.
    #[allow(clippy::too_many_arguments)]
    pub fn usage_history_page(
        &self,
        provider: Option<&str>,
        model: Option<&str>,
        connection_id: Option<&str>,
        status: Option<&str>,
        start_iso: Option<&str>,
        end_iso: Option<&str>,
        limit: i64,
        offset: i64,
    ) -> Result<Option<(i64, Vec<serde_json::Value>)>> {
        let mut conds: Vec<&str> = Vec::new();
        let mut params: Vec<rusqlite::types::Value> = Vec::new();
        for (cond, value) in [
            ("provider = ?", provider),
            ("model = ?", model),
            ("connectionId = ?", connection_id),
            ("status = ?", status),
            ("timestamp >= ?", start_iso),
            ("timestamp <= ?", end_iso),
        ] {
            if let Some(v) = value {
                conds.push(cond);
                params.push(rusqlite::types::Value::Text(v.to_string()));
            }
        }
        let where_clause = if conds.is_empty() {
            String::new()
        } else {
            format!("WHERE {}", conds.join(" AND "))
        };
        let count_sql = format!("SELECT COUNT(*) AS c FROM usageHistory {where_clause}");
        let total: rusqlite::types::Value = self.conn.query_row(
            &count_sql,
            rusqlite::params_from_iter(params.iter()),
            |row| row.get(0),
        )?;
        let total = match total {
            rusqlite::types::Value::Integer(n) if (0..=9_007_199_254_740_991).contains(&n) => n,
            _ => return Ok(None),
        };
        let page_sql = format!(
            "SELECT id, timestamp, provider, model, connectionId, apiKey, \
             endpoint, cost, status, tokens, requestId, attemptSeq \
             FROM usageHistory {where_clause} ORDER BY id DESC LIMIT ? OFFSET ?"
        );
        let mut bound = params;
        bound.push(rusqlite::types::Value::Integer(limit));
        bound.push(rusqlite::types::Value::Integer(offset));
        let bound_ref: Vec<&dyn rusqlite::ToSql> =
            bound.iter().map(|v| v as &dyn rusqlite::ToSql).collect();
        let Some(rows) = self.rows_as_json_checked(&page_sql, &bound_ref)? else {
            return Ok(None);
        };
        Ok(Some((total, rows)))
    }

    /// Satu baris usageHistory by id untuk GET /api/yur/traffic/[id]
    /// `usage-<n>` (batch API #55) — cermin `getUsageHistoryById`:
    /// `SELECT id, timestamp, provider, model, connectionId, apiKey,
    /// endpoint, cost, status, tokens FROM usageHistory WHERE id = ?`
    /// dengan ikatan angka JS. None / Fallback untuk bentuk tak tercerminkan.
    pub fn usage_history_by_id(&self, id: f64) -> Result<ByIdRow> {
        let Some(mut rows) = self.rows_as_json_checked(
            "SELECT id, timestamp, provider, model, connectionId, apiKey, \
             endpoint, cost, status, tokens FROM usageHistory WHERE id = ?",
            &[&id],
        )?
        else {
            return Ok(ByIdRow::Fallback);
        };
        Ok(match rows.len() {
            0 => ByIdRow::NotFound,
            1 => ByIdRow::Found(rows.remove(0)),
            _ => ByIdRow::Fallback,
        })
    }

    /// Satu baris requestDetails (kolom `data`) by id untuk GET
    /// /api/yur/traffic/[id] `details-<id>` (batch API #55) — cermin
    /// `getRequestDetailById`: `SELECT data FROM requestDetails WHERE id = ?`.
    /// Baris ditemukan dikembalikan sebagai objek `{"data": ...}`; nilai
    /// BLOB / integer raksasa / REAL non-finite / teks non-UTF8 -> Fallback.
    pub fn request_detail_data_by_id(&self, id: &str) -> Result<ByIdRow> {
        let Some(mut rows) =
            self.rows_as_json_checked("SELECT data FROM requestDetails WHERE id = ?", &[&id])?
        else {
            return Ok(ByIdRow::Fallback);
        };
        Ok(match rows.len() {
            0 => ByIdRow::NotFound,
            1 => ByIdRow::Found(rows.remove(0)),
            _ => ByIdRow::Fallback,
        })
    }

    /// `countRoutingDecisions({ mode })` JS untuk GET
    /// /api/yur/routing/decisions (batch API #32): `SELECT
    /// COUNT(*) AS c FROM yurRoutingLog` (+ `WHERE mode = ?`).
    /// None bila hasil bukan integer >= 0 yang aman di JS.
    pub fn count_routing_decisions(&self, mode: Option<&str>) -> Result<Option<i64>> {
        let count: rusqlite::types::Value = match mode {
            Some(mode) => self.conn.query_row(
                "SELECT COUNT(*) AS c FROM yurRoutingLog WHERE mode = ?",
                [mode],
                |row| row.get(0),
            )?,
            None => self
                .conn
                .query_row("SELECT COUNT(*) AS c FROM yurRoutingLog", [], |row| {
                    row.get(0)
                })?,
        };
        match count {
            rusqlite::types::Value::Integer(n) if (0..=9_007_199_254_740_991).contains(&n) => {
                Ok(Some(n))
            }
            _ => Ok(None),
        }
    }

    /// Tiga hitungan GET /api/yur/routing/decisions sekaligus
    /// (total, live, shadow) — hasil identik dengan tiga panggilan
    /// `count_routing_decisions` tetapi satu scan tabel (Batch #32
    /// perf). None bila ada nilai bukan integer >= 0 yang aman di JS.
    pub fn routing_decision_counts(&self) -> Result<Option<(i64, i64, i64)>> {
        let mut stmt = self.conn.prepare_cached(
            "SELECT COUNT(*) AS c, \
             COALESCE(SUM(CASE WHEN mode = 'live' THEN 1 ELSE 0 END), 0), \
             COALESCE(SUM(CASE WHEN mode = 'shadow' THEN 1 ELSE 0 END), 0) \
             FROM yurRoutingLog",
        )?;
        let (total, live, shadow): (
            rusqlite::types::Value,
            rusqlite::types::Value,
            rusqlite::types::Value,
        ) = stmt.query_row([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?;
        let safe = |v: rusqlite::types::Value| match v {
            rusqlite::types::Value::Integer(n) if (0..=9_007_199_254_740_991).contains(&n) => {
                Some(n)
            }
            _ => None,
        };
        match (safe(total), safe(live), safe(shadow)) {
            (Some(total), Some(live), Some(shadow)) => Ok(Some((total, live, shadow))),
            _ => Ok(None),
        }
    }

    /// Daftar sesi chat untuk GET /api/yur/chat (batch API #32):
    /// SQL identik `listChatSessions(50)` JS — `SELECT s.*,
    /// (SELECT COUNT(*) FROM yurChatMessages m WHERE m.sessionId
    /// = s.id) AS messageCount FROM yurChatSessions s ORDER BY
    /// s.updatedAt DESC LIMIT ?`. None bila ada nilai tak
    /// tercerminkan -> pemanggil fallback Node.
    pub fn list_chat_sessions(&self, limit: i64) -> Result<Option<Vec<serde_json::Value>>> {
        self.rows_as_json_checked(
            "SELECT s.*, (SELECT COUNT(*) FROM yurChatMessages m \
             WHERE m.sessionId = s.id) AS messageCount \
             FROM yurChatSessions s ORDER BY s.updatedAt DESC LIMIT ?",
            &[&limit],
        )
    }

    /// Satu sesi chat by id untuk GET /api/yur/chat?sessionId=
    /// (batch API #32): SQL `SELECT * FROM yurChatSessions WHERE
    /// id = ?`.
    pub fn chat_session_row(&self, id: &str) -> Result<ByIdRow> {
        let Some(mut rows) =
            self.rows_as_json_checked("SELECT * FROM yurChatSessions WHERE id = ?", &[&id])?
        else {
            return Ok(ByIdRow::Fallback);
        };
        Ok(match rows.len() {
            0 => ByIdRow::NotFound,
            1 => ByIdRow::Found(rows.remove(0)),
            _ => ByIdRow::Fallback,
        })
    }

    /// Pesan-pesan satu sesi chat untuk GET
    /// /api/yur/chat?sessionId= (batch API #32): SQL `SELECT *
    /// FROM yurChatMessages WHERE sessionId = ? ORDER BY id ASC`.
    pub fn chat_messages(&self, session_id: &str) -> Result<Option<Vec<serde_json::Value>>> {
        self.rows_as_json_checked(
            "SELECT * FROM yurChatMessages WHERE sessionId = ? ORDER BY id ASC",
            &[&session_id],
        )
    }

    /// Baris yurNotifications urut id DESC untuk GET
    /// /api/yur/notifications (batch API #30): SQL identik
    /// listNotifications({limit}) JS, SELECT * supaya urutan kolom
    /// sama dengan driver JS. None bila ada BLOB/integer di luar
    /// safe JS/REAL non-finite -> pemanggil fallback Node.
    pub fn list_notifications(&self, limit: i64) -> Result<Option<Vec<serde_json::Value>>> {
        self.rows_as_json_checked(
            "SELECT * FROM yurNotifications ORDER BY id DESC LIMIT ?",
            &[&limit],
        )
    }

    /// countActiveNotifications JS: `SELECT COUNT(*) AS c FROM
    /// yurNotifications WHERE status = 'active'` lalu `?.c ?? 0`.
    /// None bila hasil bukan integer >= 0 yang aman di JS;
    /// tabel/kolom hilang (Err) juga fallback di pemanggil.
    pub fn count_active_notifications(&self) -> Result<Option<i64>> {
        let count: rusqlite::types::Value = self.conn.query_row(
            "SELECT COUNT(*) AS c FROM yurNotifications WHERE status = 'active'",
            [],
            |row| row.get(0),
        )?;
        match count {
            rusqlite::types::Value::Integer(n) if (0..=9_007_199_254_740_991).contains(&n) => {
                Ok(Some(n))
            }
            _ => Ok(None),
        }
    }

    /// Kolom yang dibaca `rowToEntry` freePoolRepo.js untuk
    /// GET /api/free-pool/catalog (batch API #50). Urutan SELECT
    /// mengikuti schema.js; pemetaan ke bentuk respons berurutan
    /// tetap dilakukan di sidecar.
    const FREE_CATALOG_COLUMNS: &'static str = "provider, modelId, displayName, source, status, sizeLabel, intelligenceRank, speedRank, rpmLimit, rpdLimit, tpmLimit, tpdLimit, monthlyTokenBudget, contextWindow, capabilities, power, powerSource, routable, fetchedAt, verifiedAt, observedModelId, observedAt, consecutiveFailures, lastError, lastSeenAt, overrideJson, createdAt, updatedAt";

    /// Baris freeCatalog untuk GET /api/free-pool/catalog:
    /// `SELECT * FROM freeCatalog [WHERE provider = ?] [AND status = ?]
    /// ORDER BY provider ASC, modelId ASC` (listFreeCatalogEntries).
    /// None bila ada BLOB / integer di luar safe JS / REAL non-finite
    /// (driver JS tidak bisa dicerminkan) -> pemanggil fallback Node.
    /// Tabel/kolom hilang (Err) juga fallback di pemanggil.
    pub fn list_free_catalog_entries(
        &self,
        provider: Option<&str>,
        status: Option<&str>,
    ) -> Result<Option<Vec<serde_json::Value>>> {
        let cols = Self::FREE_CATALOG_COLUMNS;
        let tail = " ORDER BY provider ASC, modelId ASC";
        match (provider, status) {
            (None, None) => {
                self.rows_as_json_checked(&format!("SELECT {cols} FROM freeCatalog{tail}"), &[])
            }
            (Some(p), None) => self.rows_as_json_checked(
                &format!("SELECT {cols} FROM freeCatalog WHERE provider = ?{tail}"),
                &[&p],
            ),
            (None, Some(s)) => self.rows_as_json_checked(
                &format!("SELECT {cols} FROM freeCatalog WHERE status = ?{tail}"),
                &[&s],
            ),
            (Some(p), Some(s)) => self.rows_as_json_checked(
                &format!("SELECT {cols} FROM freeCatalog WHERE provider = ? AND status = ?{tail}"),
                &[&p, &s],
            ),
        }
    }

    /// Kolom minimum mode summary `?summary=1`: hanya provider,
    /// status, routable yang memengaruhi agregasi. SQL tetap urut
    /// `provider ASC, modelId ASC` seperti listFreeCatalogEntries.
    pub fn list_free_catalog_summary_rows(&self) -> Result<Option<Vec<serde_json::Value>>> {
        self.rows_as_json_checked(
            "SELECT provider, status, routable FROM freeCatalog              ORDER BY provider ASC, modelId ASC",
            &[],
        )
    }

    /// Kolom `status` freeCatalog urut `provider ASC, modelId ASC`
    /// untuk byStatus GET /api/free-pool/sync (kolom lain tidak
    /// pernah memengaruhi output). None bila ada nilai non-TEXT /
    /// BLOB / integer raksasa / REAL non-finite -> fallback Node.
    pub fn list_free_catalog_statuses(&self) -> Result<Option<Vec<String>>> {
        let mut stmt = self
            .conn
            .prepare("SELECT status FROM freeCatalog ORDER BY provider ASC, modelId ASC")?;
        let rows = stmt.query_map([], |row| row.get::<_, rusqlite::types::Value>(0))?;
        let mut out = Vec::new();
        for row in rows {
            match row? {
                rusqlite::types::Value::Text(s) => out.push(s),
                _ => return Ok(None),
            }
        }
        Ok(Some(out))
    }

    /// countFreeCatalogEntries: `SELECT COUNT(*) AS c FROM
    /// freeCatalog` lalu `?.c ?? 0`. None bila hasil bukan integer
    /// >= 0 yang aman di JS.
    pub fn count_free_catalog(&self) -> Result<Option<i64>> {
        let count: rusqlite::types::Value =
            self.conn
                .query_row("SELECT COUNT(*) AS c FROM freeCatalog", [], |row| {
                    row.get(0)
                })?;
        match count {
            rusqlite::types::Value::Integer(n) if (0..=9_007_199_254_740_991).contains(&n) => {
                Ok(Some(n))
            }
            _ => Ok(None),
        }
    }

    /// Baris `freeQuota` untuk GET /api/free-pool/quota (batch API
    /// #52). Mirror `listFreeQuotaStates` di
    /// `src/lib/db/repos/freePoolRepo.js`:
    /// `SELECT * FROM freeQuota ORDER BY provider ASC, modelId ASC`.
    /// `SELECT *` menjaga urutan kolom/rencana query sama dengan
    /// driver JS. None bila ada BLOB / integer di luar safe JS /
    /// REAL non-finite -> pemanggil fallback Node.
    pub fn list_free_quota_rows(&self) -> Result<Option<Vec<serde_json::Value>>> {
        self.rows_as_json_checked(
            "SELECT * FROM freeQuota ORDER BY provider ASC, modelId ASC",
            &[],
        )
    }

    /// Baris `providerConnections` aktif untuk
    /// `getProviderConnections({ isActive: true })` (batch API #52
    /// free-pool quota). SQL identik:
    /// `SELECT * FROM providerConnections WHERE isActive = ?` dengan
    /// parameter 1. `SELECT *` menjaga rencana query/urutan baris
    /// sama dengan driver JS. None bila ada BLOB / integer di luar
    /// safe JS / REAL non-finite -> pemanggil fallback Node.
    pub fn list_active_provider_connections(&self) -> Result<Option<Vec<serde_json::Value>>> {
        self.rows_as_json_checked(
            "SELECT * FROM providerConnections WHERE isActive = ?",
            &[&1i64],
        )
    }

    /// Baris `yurHealthRollup` untuk GET /api/yur/free-rankings
    /// (batch API #59). Mirror `listHealthRollup({ sinceBucketHour })`
    /// di `src/lib/db/repos/yurRepo.js`:
    /// `SELECT * FROM yurHealthRollup WHERE bucketHour >= ?
    /// ORDER BY bucketHour ASC`. `SELECT *` menjaga urutan kolom tabel
    /// apa adanya. None bila ada BLOB / integer di luar safe JS / REAL
    /// non-finite / TEXT non-UTF8 -> pemanggil fallback Node.
    pub fn list_health_rollup_rows(
        &self,
        since_bucket_hour: i64,
    ) -> Result<Option<Vec<serde_json::Value>>> {
        self.rows_as_json_checked(
            "SELECT * FROM yurHealthRollup WHERE bucketHour >= ? ORDER BY bucketHour ASC",
            &[&since_bucket_hour],
        )
    }

    /// Baris `yurMaskingStatus` untuk GET /api/yur/free-rankings
    /// (batch API #59). Mirror `listMaskingStatus()` di
    /// `src/lib/db/repos/yurRepo.js`:
    /// `SELECT * FROM yurMaskingStatus ORDER BY lastScanAt DESC`.
    /// None bila ada BLOB / integer di luar safe JS / REAL non-finite /
    /// TEXT non-UTF8 -> pemanggil fallback Node.
    pub fn list_masking_status_rows(&self) -> Result<Option<Vec<serde_json::Value>>> {
        self.rows_as_json_checked(
            "SELECT * FROM yurMaskingStatus ORDER BY lastScanAt DESC",
            &[],
        )
    }

    /// Baris reservasi kuota aktif per pool untuk GET
    /// /api/yur/free-rankings (batch API #59). Mirror
    /// `getPoolReservedMap()` di `src/lib/yur/quotaPool.js`:
    /// `SELECT poolKey, COALESCE(SUM(tokens), 0) AS reserved
    /// FROM yurQuotaReservations WHERE status = 'active'
    /// AND expiresAt > ? GROUP BY poolKey` (parameter `nowIso`).
    /// None bila ada BLOB / integer di luar safe JS / REAL non-finite /
    /// TEXT non-UTF8 -> pemanggil fallback Node.
    pub fn pool_reserved_rows(&self, now_iso: &str) -> Result<Option<Vec<serde_json::Value>>> {
        self.rows_as_json_checked(
            "SELECT poolKey, COALESCE(SUM(tokens), 0) AS reserved FROM yurQuotaReservations WHERE status = 'active' AND expiresAt > ? GROUP BY poolKey",
            &[&now_iso],
        )
    }

    /// Baris `yurCapabilityLabels` untuk GET /api/yur/routing/labels
    /// (batch API #51). Mirror `listCapabilityLabels` di
    /// `src/lib/db/repos/yurRepo.js`:
    /// `SELECT * FROM yurCapabilityLabels [WHERE provider = ?]
    /// [AND model = ?] ORDER BY provider, model, capability`.
    /// `SELECT *` menjaga urutan kolom tabel apa adanya (spread JS).
    /// None bila ada BLOB / integer di luar safe JS / REAL non-finite
    /// -> pemanggil fallback Node. Tabel/kolom hilang (Err) juga
    /// fallback di pemanggil.
    pub fn list_capability_labels(
        &self,
        provider: Option<&str>,
        model: Option<&str>,
    ) -> Result<Option<Vec<serde_json::Value>>> {
        let tail = " ORDER BY provider, model, capability";
        match (provider, model) {
            (None, None) => {
                self.rows_as_json_checked(&format!("SELECT * FROM yurCapabilityLabels{tail}"), &[])
            }
            (Some(p), None) => self.rows_as_json_checked(
                &format!("SELECT * FROM yurCapabilityLabels WHERE provider = ?{tail}"),
                &[&p],
            ),
            (None, Some(m)) => self.rows_as_json_checked(
                &format!("SELECT * FROM yurCapabilityLabels WHERE model = ?{tail}"),
                &[&m],
            ),
            (Some(p), Some(m)) => self.rows_as_json_checked(
                &format!(
                    "SELECT * FROM yurCapabilityLabels WHERE provider = ? AND model = ?{tail}"
                ),
                &[&p, &m],
            ),
        }
    }

    /// Hash password dashboard dari settings.data JSON (localDb
    /// getSettings().password), None bila belum diset.
    pub fn dashboard_password_hash(&self) -> Result<Option<String>> {
        let raw: Option<String> = self
            .conn
            .query_row("SELECT data FROM settings WHERE id = 1", [], |r| r.get(0))
            .optional()?;
        Ok(raw
            .and_then(|v| serde_json::from_str::<serde_json::Value>(&v).ok())
            .and_then(|v| {
                v.get("password")
                    .and_then(|p| p.as_str())
                    .map(str::to_string)
            })
            .filter(|p| !p.is_empty()))
    }
}

/// Cermin `verifyDashboardPassword`: bcrypt bila hash tersimpan,
/// selain itu banding persis dengan INITIAL_PASSWORD/default.
pub fn verify_dashboard_password(
    password: &str,
    stored_hash: Option<&str>,
    initial_password: &str,
) -> bool {
    if password.is_empty() {
        return false;
    }
    match stored_hash {
        Some(hash) if !hash.is_empty() => bcrypt::verify(password, hash).unwrap_or(false),
        _ => constant_time_eq(password.as_bytes(), initial_password.as_bytes()),
    }
}

/// Nilai kolom SQLite -> JSON seperti driver JS (INTEGER/REAL ->
/// number, TEXT -> string, NULL -> null; BLOB tidak punya padanan
/// JSON di route batch ini -> null, pemanggil yang butuh persis
/// memeriksa tipe sebelum memakai).
pub(crate) fn sql_value_to_json(v: rusqlite::types::Value) -> serde_json::Value {
    use rusqlite::types::Value as Sql;
    match v {
        Sql::Null | Sql::Blob(_) => serde_json::Value::Null,
        Sql::Integer(i) => serde_json::json!(i),
        Sql::Real(f) => serde_json::Number::from_f64(f)
            .map(serde_json::Value::Number)
            .unwrap_or(serde_json::Value::Null),
        Sql::Text(s) => serde_json::Value::String(s),
    }
}

/// Koersi id koneksi seperti template string JS
/// `yurrouter-conn-v1:${connectionId}` (null -> "null", dst).
pub fn js_id_string(v: Option<&serde_json::Value>) -> String {
    match v {
        Some(serde_json::Value::String(s)) => s.clone(),
        Some(serde_json::Value::Null) | None => "null".into(),
        Some(serde_json::Value::Bool(b)) => b.to_string(),
        Some(serde_json::Value::Number(n)) => n.to_string(),
        Some(_) => String::new(),
    }
}

/// Banding constant-time (token CLI dashboardGuard + HMAC sesi).
pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

/// Decode base64url mengikuti `forgiving-base64` WHATWG yang dipakai
/// `atob` di jose: abaikan whitespace ASCII, padding `=` hanya sah di
/// ekor saat panjang kelipatan 4, panjang sisa 1 ditolak.
fn b64url_decode(input: &str) -> Option<Vec<u8>> {
    let mut clean: Vec<u8> = input
        .bytes()
        .filter(|b| !matches!(b, b'\t' | b'\n' | 0x0c | b'\r' | b' '))
        .collect();
    if clean.len().is_multiple_of(4) {
        if clean.ends_with(b"==") {
            clean.truncate(clean.len() - 2);
        } else if clean.ends_with(b"=") {
            clean.truncate(clean.len() - 1);
        }
    }
    if clean.len() % 4 == 1 {
        return None;
    }
    let mut vals = Vec::with_capacity(clean.len());
    for c in clean {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'-' => 62,
            b'_' => 63,
            _ => return None,
        };
        vals.push(v);
    }
    let mut out = Vec::with_capacity(vals.len() * 3 / 4);
    for chunk in vals.chunks(4) {
        if chunk.len() == 1 {
            return None;
        }
        let mut acc: u32 = 0;
        for (i, v) in chunk.iter().enumerate() {
            acc |= (*v as u32) << (18 - 6 * i);
        }
        out.push((acc >> 16) as u8);
        if chunk.len() > 2 {
            out.push((acc >> 8) as u8);
        }
        if chunk.len() > 3 {
            out.push(acc as u8);
        }
    }
    Some(out)
}

/// Verifikasi JWT sesi dashboard HS256 — cermin
/// `verifyDashboardAuthToken`: alg HS256 saja, tanda tangan HMAC,
/// exp/nbf dihormati (jose), klaim authenticated=true, jti ada,
/// sv cocok, jti tidak direvoke. Murni (tanpa DB) supaya bisa
/// golden-test lawan JS.
pub fn verify_session_token(
    token: &str,
    secret: &[u8],
    now_unix: i64,
    session_version: i64,
    revoked_jtis: &HashSet<String>,
) -> bool {
    session_token_claims(token, secret, now_unix, session_version, revoked_jtis).is_some()
}

/// Sama seperti verify_session_token, tapi mengembalikan payload
/// klaim bila lolos (getDashboardAuthSession JS).
pub fn session_token_claims(
    token: &str,
    secret: &[u8],
    now_unix: i64,
    session_version: i64,
    revoked_jtis: &HashSet<String>,
) -> Option<serde_json::Value> {
    let mut parts = token.split('.');
    let (Some(header_b64), Some(payload_b64), Some(sig_b64), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return None;
    };
    let header_raw = b64url_decode(header_b64)?;
    let Ok(header) = serde_json::from_slice::<serde_json::Value>(&header_raw) else {
        return None;
    };
    if header.get("alg").and_then(|a| a.as_str()) != Some("HS256") {
        return None;
    }
    let sig = b64url_decode(sig_b64)?;
    let mut mac = match Hmac::<Sha256>::new_from_slice(secret) {
        Ok(m) => m,
        Err(_) => return None,
    };
    mac.update(header_b64.as_bytes());
    mac.update(b".");
    mac.update(payload_b64.as_bytes());
    if !constant_time_eq(&mac.finalize().into_bytes(), &sig) {
        return None;
    }
    let payload_raw = b64url_decode(payload_b64)?;
    let Ok(payload) = serde_json::from_slice::<serde_json::Value>(&payload_raw) else {
        return None;
    };
    // NumericDate bisa float di JWT; banding sebagai f64 seperti jose.
    if let Some(exp) = payload.get("exp").and_then(|v| v.as_f64()) {
        if (now_unix as f64) >= exp {
            return None;
        }
    }
    if let Some(nbf) = payload.get("nbf").and_then(|v| v.as_f64()) {
        if (now_unix as f64) < nbf {
            return None;
        }
    }
    if payload.get("sv").and_then(|v| v.as_i64()).unwrap_or(0) == 0 {
        return None;
    }
    if payload.get("authenticated").and_then(|v| v.as_bool()) != Some(true) {
        return None;
    }
    let jti = payload.get("jti").and_then(|v| v.as_str())?;
    if jti.is_empty() || revoked_jtis.contains(jti) {
        return None;
    }
    if payload.get("sv").and_then(|v| v.as_i64()) != Some(session_version) {
        return None;
    }
    Some(payload)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kv_db() -> YurDb {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE kv (scope TEXT, key TEXT, value TEXT);
             INSERT INTO kv VALUES
               ('modelTestResults', 'ag/a', '{\"ok\":true}'),
               ('modelTestResults', 'ag/b', '{\"ok\":false}'),
               ('lain', 'ag/c', '{}');",
        )
        .unwrap();
        YurDb { conn }
    }

    #[test]
    fn b64url_decode_setara_atob() {
        assert_eq!(b64url_decode("QQ").as_deref(), Some(&b"A"[..]));
        assert_eq!(b64url_decode("QQ==").as_deref(), Some(&b"A"[..]));
        assert_eq!(b64url_decode("QUJD").as_deref(), Some(&b"ABC"[..]));
        assert_eq!(b64url_decode("QUJ").as_deref(), Some(&b"AB"[..]));
        assert_eq!(b64url_decode("Q Q\t\n\r\x0c").as_deref(), Some(&b"A"[..]));
        assert_eq!(b64url_decode("QQ= =").as_deref(), Some(&b"A"[..]));
        assert_eq!(b64url_decode("QQ="), None);
        assert_eq!(b64url_decode("QQ==="), None);
        assert_eq!(b64url_decode("QUJD="), None);
        assert_eq!(b64url_decode("="), None);
        assert_eq!(b64url_decode("Q"), None);
        assert_eq!(b64url_decode("Q\x0bQ"), None);
        assert_eq!(b64url_decode("Q$Q"), None);
    }

    #[test]
    fn kv_scope_rows_js_order_capped_batas_dan_tipe() {
        let db = kv_db();
        // Cap pas = Some, cap kurang = None (fallback),
        // scope lain tidak ikut terhitung.
        assert_eq!(
            db.kv_scope_rows_js_order_capped("modelTestResults", 2)
                .unwrap()
                .map(|rows| rows.len()),
            Some(2)
        );
        assert_eq!(
            db.kv_scope_rows_js_order_capped("modelTestResults", 1)
                .unwrap(),
            None
        );
        assert_eq!(
            db.kv_scope_rows_js_order_capped("kosong", 0).unwrap(),
            Some(vec![])
        );
        // NULL/BLOB di key/value = None, bukan koersi.
        db.conn
            .execute_batch("INSERT INTO kv VALUES ('modelTestResults', 'ag/null', NULL);")
            .unwrap();
        assert_eq!(
            db.kv_scope_rows_js_order_capped("modelTestResults", 100)
                .unwrap(),
            None
        );
        db.conn
            .execute_batch(
                "DELETE FROM kv WHERE key = 'ag/null';
                 INSERT INTO kv VALUES ('modelTestResults', x'61672f62', '{}');",
            )
            .unwrap();
        assert_eq!(
            db.kv_scope_rows_js_order_capped("modelTestResults", 100)
                .unwrap(),
            None
        );
    }

    #[test]
    fn notifications_list_dan_count_active() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE yurNotifications (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               kind TEXT NOT NULL,
               provider TEXT,
               model TEXT,
               title TEXT NOT NULL,
               message TEXT NOT NULL,
               status TEXT NOT NULL DEFAULT 'active',
               dedupKey TEXT,
               createdAt TEXT NOT NULL,
               resolvedAt TEXT
             );
             INSERT INTO yurNotifications
               (kind, provider, model, title, message, status, dedupKey, createdAt, resolvedAt)
               VALUES ('info', 'p', 'm', 'satu', 'm1', 'active', NULL, 't1', NULL);
             INSERT INTO yurNotifications
               (kind, provider, model, title, message, status, dedupKey, createdAt, resolvedAt)
               VALUES ('error', NULL, NULL, 'dua', 'm2', 'recovered', NULL, 't2', 't3');
             INSERT INTO yurNotifications
               (kind, provider, model, title, message, status, dedupKey, createdAt, resolvedAt)
               VALUES ('warning', 'q', NULL, 'tiga', 'm3', 'active', 'd', 't4', NULL);",
        )
        .unwrap();
        let db = YurDb { conn };

        let rows = db.list_notifications(100).unwrap().unwrap();
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0]["id"], 3);
        assert_eq!(rows[1]["id"], 2);
        assert_eq!(rows[2]["id"], 1);
        // Urutan kolom SELECT * = urutan schema.
        let keys: Vec<&str> = rows[0]
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        assert_eq!(
            keys,
            [
                "id",
                "kind",
                "provider",
                "model",
                "title",
                "message",
                "status",
                "dedupKey",
                "createdAt",
                "resolvedAt",
            ]
        );
        assert_eq!(db.list_notifications(1).unwrap().unwrap().len(), 1);
        assert_eq!(db.list_notifications(0).unwrap().unwrap().len(), 0);
        assert_eq!(db.count_active_notifications().unwrap(), Some(2));

        // BLOB -> None (fallback Node), bukan dikoersi.
        db.conn
            .execute_batch(
                "INSERT INTO yurNotifications
                   (kind, provider, model, title, message, status, dedupKey, createdAt, resolvedAt)
                   VALUES ('info', NULL, NULL, x'00', 'm', 'active', NULL, 't5', NULL);",
            )
            .unwrap();
        assert_eq!(db.list_notifications(100).unwrap(), None);
        assert_eq!(db.count_active_notifications().unwrap(), Some(3));

        // Integer di luar safe JS -> None.
        db.conn
            .execute_batch(
                "DELETE FROM yurNotifications WHERE id = 4;
                 INSERT INTO yurNotifications
                   (id, kind, provider, model, title, message, status, dedupKey, createdAt, resolvedAt)
                   VALUES (9223372036854775807, 'info', NULL, NULL, 'x', 'm', 'active', NULL, 't6', NULL);",
            )
            .unwrap();
        assert_eq!(db.list_notifications(100).unwrap(), None);

        // Tabel hilang -> Err (pemanggil fallback Node).
        let missing = YurDb {
            conn: Connection::open_in_memory().unwrap(),
        };
        assert!(missing.list_notifications(100).is_err());
        assert!(missing.count_active_notifications().is_err());
    }

    #[test]
    fn kv_get_scalar_mentah_dan_eval_result_rows() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE kv (scope TEXT, key TEXT, value TEXT);
             INSERT INTO kv VALUES ('yur', 'routing:config', '{\"lightMax\":11}');
             INSERT INTO kv VALUES ('yur', 'nul', NULL);
             INSERT INTO kv VALUES ('yur', 'blob', x'00');
             INSERT INTO kv VALUES ('yur', 'angka', 123);
             CREATE TABLE yurScanResults (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               provider TEXT NOT NULL,
               model TEXT NOT NULL,
               claimedModel TEXT,
               kind TEXT NOT NULL,
               verdict TEXT NOT NULL,
               score INTEGER,
               tests TEXT,
               latencyMs INTEGER,
               error TEXT,
               createdAt TEXT NOT NULL
             );
             INSERT INTO yurScanResults
               (provider, model, claimedModel, kind, verdict, score, tests, latencyMs, error, createdAt)
               VALUES
               ('prov-a', 'model-1', NULL, 'eval', 'pass', 80, '[{\"q\":1}]', 100, NULL, 't1'),
               ('prov-a', 'model-1', NULL, 'liveness', 'fail', 10, '{}', 50, 'x', 't2'),
               ('prov-b', 'model-1', NULL, 'eval', 'fail', 20, '{rusak', 70, 'e', 't3'),
               ('prov-a', 'model-2', NULL, 'eval', 'pass', 90, NULL, 30, NULL, 't4');",
        )
        .unwrap();
        let db = YurDb { conn };

        assert_eq!(
            db.kv_get_scalar("yur", "routing:config").unwrap(),
            Some(SqlScalar::Text("{\"lightMax\":11}".into()))
        );
        assert_eq!(
            db.kv_get_scalar("yur", "nul").unwrap(),
            Some(SqlScalar::Null)
        );
        assert_eq!(
            db.kv_get_scalar("yur", "blob").unwrap(),
            Some(SqlScalar::Blob)
        );
        assert_eq!(
            db.kv_get_scalar("yur", "angka").unwrap(),
            Some(SqlScalar::Text("123".into()))
        );
        assert_eq!(db.kv_get_scalar("yur", "hilang").unwrap(), None);

        let all = db.list_eval_result_rows(None, None, 50).unwrap().unwrap();
        assert_eq!(all.len(), 3);
        assert_eq!(all[0]["id"], 4);
        assert_eq!(all[1]["id"], 3);
        assert_eq!(all[2]["id"], 1);
        // SELECT * urutan kolom schema.
        let keys: Vec<&str> = all[0]
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        assert_eq!(
            keys,
            [
                "id",
                "provider",
                "model",
                "claimedModel",
                "kind",
                "verdict",
                "score",
                "tests",
                "latencyMs",
                "error",
                "createdAt",
            ]
        );
        let filtered = db
            .list_eval_result_rows(Some("prov-a"), Some("model-1"), 50)
            .unwrap()
            .unwrap();
        assert_eq!(filtered.len(), 1);
        assert_eq!(filtered[0]["id"], 1);
        assert!(db
            .list_eval_result_rows(None, None, 1)
            .unwrap()
            .unwrap()
            .first()
            .is_some_and(|r| r["id"] == 4));
        assert_eq!(
            db.list_eval_result_rows(Some("tidak-ada"), None, 50)
                .unwrap()
                .unwrap()
                .len(),
            0
        );

        // BLOB di kolom mana pun -> None (fallback Node).
        db.conn
            .execute_batch(
                "INSERT INTO yurScanResults
                   (provider, model, claimedModel, kind, verdict, score, tests, latencyMs, error, createdAt)
                   VALUES ('p', 'm', NULL, 'eval', 'x', 1, x'00', 1, NULL, 't5');",
            )
            .unwrap();
        assert_eq!(db.list_eval_result_rows(None, None, 50).unwrap(), None);

        // Integer di luar safe JS -> None.
        db.conn
            .execute_batch(
                "DELETE FROM yurScanResults WHERE typeof(tests) = 'blob';
                 UPDATE yurScanResults SET id = 9223372036854775807 WHERE id = 4;",
            )
            .unwrap();
        assert_eq!(db.list_eval_result_rows(None, None, 50).unwrap(), None);

        // Tabel hilang -> Err.
        let missing = YurDb {
            conn: Connection::open_in_memory().unwrap(),
        };
        assert!(missing.kv_get_scalar("yur", "x").is_err());
        assert!(missing.list_eval_result_rows(None, None, 50).is_err());
    }

    #[test]
    fn routing_decisions_dan_chat_rows() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE yurRoutingLog (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               createdAt TEXT NOT NULL,
               mode TEXT NOT NULL DEFAULT 'live',
               sessionId TEXT,
               apiKeyHash TEXT,
               promptChars INTEGER,
               score INTEGER,
               tier TEXT,
               strategy TEXT,
               reasons TEXT,
               steps TEXT,
               chosenModel TEXT,
               actualModel TEXT,
               candidates TEXT,
               escalations TEXT,
               outcome TEXT,
               latencyMs INTEGER,
               costMicroUsd INTEGER,
               shadowDiffers INTEGER DEFAULT 0,
               judge TEXT
             );
             INSERT INTO yurRoutingLog
               (createdAt, mode, reasons, steps, candidates, escalations, judge, outcome)
               VALUES
               ('t1', 'live', '[\"a\"]', NULL, '{rusak', '123', NULL, 'ok'),
               ('t2', 'shadow', NULL, '{\"2\":2,\"b\":1}', '[1]', NULL, '{\"x\":true}', 'fail'),
               ('t3', 'live', '\"teks\"', 'true', 'null', '[]', 'null', 'ok');
             CREATE TABLE yurChatSessions (
               id TEXT PRIMARY KEY,
               title TEXT,
               provider TEXT,
               model TEXT,
               createdAt TEXT NOT NULL,
               updatedAt TEXT NOT NULL
             );
             CREATE TABLE yurChatMessages (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               sessionId TEXT NOT NULL,
               role TEXT NOT NULL,
               content TEXT NOT NULL,
               model TEXT,
               latencyMs INTEGER,
               promptTokens INTEGER,
               completionTokens INTEGER,
               createdAt TEXT NOT NULL
             );
             INSERT INTO yurChatSessions VALUES
               ('s1', 'Satu', 'p', 'm', 't1', 't3'),
               ('s2', NULL, NULL, NULL, 't1', 't2');
             INSERT INTO yurChatMessages
               (sessionId, role, content, createdAt)
               VALUES ('s1', 'user', 'hi', 't1'),
                      ('s1', 'assistant', 'hello', 't2'),
                      ('s2', 'user', 'x', 't3');",
        )
        .unwrap();
        let db = YurDb { conn };

        let live = db
            .list_routing_decisions(Some("live"), 100)
            .unwrap()
            .unwrap();
        assert_eq!(live.len(), 2);
        assert_eq!(live[0]["id"], 3);
        assert_eq!(live[1]["id"], 1);
        assert_eq!(live[0]["reasons"], "\"teks\"");
        let all = db.list_routing_decisions(None, 2).unwrap().unwrap();
        assert_eq!(all.len(), 2);
        assert_eq!(all[0]["id"], 3);
        assert_eq!(all[1]["id"], 2);
        assert_eq!(all[1]["steps"], "{\"2\":2,\"b\":1}");

        // Batch #34: filter mode + createdAt >= since + LIMIT, hanya kolom
        // yang memengaruhi auto-tune yang dialokasikan.
        let since_live = db.autotune_rows_since("live", "t2", 5000).unwrap().unwrap();
        assert_eq!(
            since_live,
            vec![AutoTuneRow {
                tier: SqlScalar::Null,
                escalations: SqlScalar::Text("[]".into()),
                outcome: SqlScalar::Text("ok".into()),
            }]
        );
        let since_all = db.autotune_rows_since("live", "t0", 1).unwrap().unwrap();
        assert_eq!(since_all, since_live);

        assert_eq!(db.count_routing_decisions(None).unwrap(), Some(3));
        assert_eq!(db.count_routing_decisions(Some("live")).unwrap(), Some(2));
        assert_eq!(db.count_routing_decisions(Some("shadow")).unwrap(), Some(1));
        assert_eq!(db.count_routing_decisions(Some("x")).unwrap(), Some(0));
        assert_eq!(db.routing_decision_counts().unwrap(), Some((3, 2, 1)));

        assert_eq!(
            db.routing_decision_row(2.0).unwrap(),
            ByIdRow::Found(serde_json::json!({
                "id": 2,
                "createdAt": "t2",
                "mode": "shadow",
                "sessionId": null,
                "apiKeyHash": null,
                "promptChars": null,
                "score": null,
                "tier": null,
                "strategy": null,
                "reasons": null,
                "steps": "{\"2\":2,\"b\":1}",
                "chosenModel": null,
                "actualModel": null,
                "candidates": "[1]",
                "escalations": null,
                "outcome": "fail",
                "latencyMs": null,
                "costMicroUsd": null,
                "shadowDiffers": 0,
                "judge": "{\"x\":true}",
            }))
        );
        assert_eq!(db.routing_decision_row(99.0).unwrap(), ByIdRow::NotFound);

        let chats = db.list_chat_sessions(50).unwrap().unwrap();
        assert_eq!(chats.len(), 2);
        assert_eq!(chats[0]["id"], "s1");
        assert_eq!(chats[0]["messageCount"], 2);
        assert_eq!(chats[1]["id"], "s2");
        assert_eq!(chats[1]["messageCount"], 1);
        let keys: Vec<&str> = chats[0]
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        assert_eq!(
            keys,
            [
                "id",
                "title",
                "provider",
                "model",
                "createdAt",
                "updatedAt",
                "messageCount"
            ]
        );
        assert_eq!(
            db.chat_session_row("s1").unwrap(),
            ByIdRow::Found(serde_json::json!({
                "id": "s1", "title": "Satu", "provider": "p",
                "model": "m", "createdAt": "t1", "updatedAt": "t3",
            }))
        );
        assert_eq!(db.chat_session_row("x").unwrap(), ByIdRow::NotFound);
        let msgs = db.chat_messages("s1").unwrap().unwrap();
        assert_eq!(msgs.len(), 2);
        assert_eq!(msgs[0]["role"], "user");
        assert_eq!(msgs[1]["content"], "hello");

        // BLOB -> fallback.
        db.conn
            .execute_batch("UPDATE yurChatMessages SET content = x'00' WHERE id = 1;")
            .unwrap();
        assert_eq!(db.chat_messages("s1").unwrap(), None);
        db.conn
            .execute_batch("UPDATE yurRoutingLog SET reasons = x'00' WHERE id = 1;")
            .unwrap();
        assert_eq!(db.list_routing_decisions(None, 10).unwrap(), None);
        assert_eq!(db.autotune_rows_since("live", "t0", 10).unwrap(), None);
        assert_eq!(db.routing_decision_row(1.0).unwrap(), ByIdRow::Fallback);

        // REAL di kolom mana pun -> fallback (format angka JS bisa beda).
        db.conn
            .execute_batch("UPDATE yurRoutingLog SET reasons = '[]', latencyMs = 1.5 WHERE id = 1;")
            .unwrap();
        assert_eq!(db.autotune_rows_since("live", "t0", 10).unwrap(), None);

        // Tabel hilang -> Err.
        let missing = YurDb {
            conn: Connection::open_in_memory().unwrap(),
        };
        assert!(missing.list_routing_decisions(None, 10).is_err());
        assert!(missing.autotune_rows_since("live", "t0", 10).is_err());
        assert!(missing.count_routing_decisions(None).is_err());
        assert!(missing.routing_decision_counts().is_err());
        assert!(missing.routing_decision_row(1.0).is_err());
        assert!(missing.list_chat_sessions(50).is_err());
        assert!(missing.chat_session_row("s1").is_err());
        assert!(missing.chat_messages("s1").is_err());

        // Tabel kosong: hitungan gabungan tetap 0, bukan NULL.
        let empty = YurDb {
            conn: Connection::open_in_memory().unwrap(),
        };
        empty
            .conn
            .execute_batch("CREATE TABLE yurRoutingLog (id INTEGER PRIMARY KEY, mode TEXT);")
            .unwrap();
        assert_eq!(empty.routing_decision_counts().unwrap(), Some((0, 0, 0)));
    }

    #[test]
    fn export_usage_dan_routing_page() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE usageHistory (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               timestamp TEXT, provider TEXT, model TEXT, connectionId TEXT,
               apiKey TEXT, endpoint TEXT, cost REAL, status TEXT,
               tokens TEXT, requestId TEXT, attemptSeq INTEGER
             );
             INSERT INTO usageHistory
               (timestamp, provider, model, connectionId, apiKey, endpoint, cost, status, tokens, requestId, attemptSeq)
               VALUES
               ('2026-01-01T00:00:00.000Z', 'openai', 'gpt', 'c1', 'sk-raw', '/v1/chat', 0.5, 'ok', '{\"prompt_tokens\":2}', 'r1', 1),
               ('2026-01-02T00:00:00.000Z', 'anthropic', 'claude', 'c2', NULL, '/v1/chat', 0, 'error', NULL, NULL, NULL),
               ('2026-01-03T00:00:00.000Z', 'openai', 'gpt', 'c1', 'sk-raw2', '/v1/chat', 0.25, 'ok', '{}', 'r3', 2);
             CREATE TABLE yurRoutingLog (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               createdAt TEXT, mode TEXT, chosenModel TEXT, actualModel TEXT,
               outcome TEXT, shadowDiffers INTEGER, reasons TEXT, judge TEXT
             );
             INSERT INTO yurRoutingLog
               (createdAt, mode, chosenModel, actualModel, outcome, shadowDiffers, reasons, judge)
               VALUES
               ('2026-01-01T00:00:00.000Z', 'live', 'openai/gpt', 'anthropic/claude', 'ok', 0, '[]', NULL),
               ('2026-01-02T00:00:00.000Z', 'shadow', 'anthropic/claude', 'anthropic/claude', 'error', 1, '[1]', '{\"a\":1}'),
               ('2026-01-03T00:00:00.000Z', 'live', 'openai/gpt-4', 'openai/gpt', 'ok', 1, '[]', NULL);",
        )
        .unwrap();
        let db = YurDb { conn };

        let all = db
            .usage_history_export_page(None, None, None, None, None, None, 10, 0)
            .unwrap()
            .unwrap();
        assert_eq!(all.len(), 3);
        assert_eq!(all[0]["apiKey"], "sk-raw");
        assert_eq!(all[1]["apiKey"], serde_json::Value::Null);
        // Urutan kolom SELECT = urutan getUsageHistory JS.
        let keys: Vec<&str> = all[0]
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        assert_eq!(
            keys,
            [
                "timestamp",
                "provider",
                "model",
                "connectionId",
                "apiKey",
                "endpoint",
                "cost",
                "status",
                "tokens",
                "requestId",
                "attemptSeq"
            ]
        );
        // Filter + urutan WHERE + LIMIT/OFFSET.
        let filtered = db
            .usage_history_export_page(
                Some("openai"),
                Some("gpt"),
                Some("c1"),
                Some("ok"),
                Some("2026-01-01T00:00:00.000Z"),
                Some("2026-01-02T00:00:00.000Z"),
                10,
                0,
            )
            .unwrap()
            .unwrap();
        assert_eq!(filtered.len(), 1);
        assert_eq!(filtered[0]["timestamp"], "2026-01-01T00:00:00.000Z");
        let page = db
            .usage_history_export_page(None, None, None, None, None, None, 1, 1)
            .unwrap()
            .unwrap();
        assert_eq!(page.len(), 1);
        assert_eq!(page[0]["provider"], "anthropic");
        let page2 = db
            .usage_history_export_page(None, None, None, None, None, None, 1, 2)
            .unwrap()
            .unwrap();
        assert_eq!(page2[0]["requestId"], "r3");

        // Routing: id DESC + semua filter.
        let routing = db
            .routing_log_export_page(None, None, None, None, None, None, 10, 0)
            .unwrap()
            .unwrap();
        assert_eq!(routing.len(), 3);
        assert_eq!(routing[0]["id"], 3);
        let rfiltered = db
            .routing_log_export_page(
                Some("live"),
                Some("2026-01-01T00:00:00.000Z"),
                Some("2026-01-03T00:00:00.000Z"),
                Some("openai"),
                Some("openai/gpt"),
                Some("ok"),
                10,
                0,
            )
            .unwrap()
            .unwrap();
        // id=3 (openai/gpt-4 vs openai/gpt) dan id=1 cocok keduanya.
        assert_eq!(rfiltered.len(), 2);
        assert_eq!(rfiltered[0]["id"], 3);
        assert_eq!(rfiltered[1]["id"], 1);
        let rpage = db
            .routing_log_export_page(None, None, None, None, None, None, 1, 1)
            .unwrap()
            .unwrap();
        assert_eq!(rpage[0]["id"], 2);

        // Tipe tidak aman -> None.
        db.conn
            .execute_batch("UPDATE usageHistory SET tokens = x'00' WHERE id = 1;")
            .unwrap();
        assert_eq!(
            db.usage_history_export_page(None, None, None, None, None, None, 10, 0)
                .unwrap(),
            None
        );
        db.conn
            .execute_batch("UPDATE usageHistory SET tokens = CAST(x'FF' AS TEXT) WHERE id = 1;")
            .unwrap();
        assert_eq!(
            db.usage_history_export_page(None, None, None, None, None, None, 10, 0)
                .unwrap(),
            None
        );
        db.conn
            .execute_batch(
                "UPDATE yurRoutingLog SET shadowDiffers = 9007199254740992 WHERE id = 1;",
            )
            .unwrap();
        assert_eq!(
            db.routing_log_export_page(None, None, None, None, None, None, 10, 0)
                .unwrap(),
            None
        );
    }

    #[test]
    fn combo_row_by_id_dan_cost_ledger_savings() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE combos (id TEXT PRIMARY KEY, name TEXT UNIQUE NOT NULL,
               kind TEXT, models TEXT NOT NULL, createdAt TEXT NOT NULL,
               updatedAt TEXT NOT NULL);
             INSERT INTO combos VALUES
               ('c1','pertama','fallback','[\"m1\"]','2026-01-01T00:00:00.000Z','2026-01-02T00:00:00.000Z'),
               ('c2','kedua',NULL,'bukan-json','2026-01-01T00:00:00.000Z','2026-01-02T00:00:00.000Z');
             CREATE TABLE yurCostLedger (
               id INTEGER PRIMARY KEY AUTOINCREMENT, timestamp TEXT NOT NULL,
               provider TEXT, model TEXT, source TEXT NOT NULL DEFAULT 'api',
               promptTokens INTEGER DEFAULT 0, completionTokens INTEGER DEFAULT 0,
               costMicroUsd INTEGER, fxRateMicro INTEGER, fxDate TEXT,
               includeInSavings INTEGER DEFAULT 1);
             INSERT INTO yurCostLedger
               (timestamp, provider, model, source, promptTokens, completionTokens,
                costMicroUsd, fxRateMicro, fxDate, includeInSavings)
               VALUES
                 ('2026-01-01T00:00:00.000Z','openai','gpt','api',10,20,100,16000000000,'2026-01-01',1),
                 ('2026-01-02T00:00:00.000Z','openai','gpt','compare',1,2,5,NULL,NULL,0),
                 ('2026-01-03T00:00:00.000Z','openai','gpt','api',3,4,NULL,NULL,NULL,1),
                 ('2026-01-05T00:00:00.000Z','openai','gpt','api',5,6,7,NULL,NULL,1);",
        )
        .unwrap();
        let db = YurDb { conn };

        match db.combo_row_by_id("c1").unwrap() {
            ByIdRow::Found(row) => {
                assert_eq!(row["name"], serde_json::json!("pertama"));
                assert_eq!(row["kind"], serde_json::json!("fallback"));
                assert_eq!(row["models"], serde_json::json!("[\"m1\"]"));
            }
            other => panic!("{other:?}"),
        }
        assert_eq!(db.combo_row_by_id("hilang").unwrap(), ByIdRow::NotFound);

        let rows = db
            .list_cost_ledger_savings("2026-01-01T00:00:00.000Z", "2026-01-04T00:00:00.000Z")
            .unwrap()
            .unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["id"], serde_json::json!(1));
        assert_eq!(rows[1]["costMicroUsd"], serde_json::Value::Null);
        let all = db
            .list_cost_ledger_savings("2026-01-01T00:00:00.000Z", "2026-12-31T00:00:00.000Z")
            .unwrap()
            .unwrap();
        // Baris compare (includeInSavings=0) tidak ikut; urut id ASC.
        assert_eq!(all.len(), 3);
        assert_eq!(all[2]["id"], serde_json::json!(4));

        // BLOB di kolom mana pun -> None (fallback Node).
        db.conn
            .execute_batch("UPDATE yurCostLedger SET provider = x'00' WHERE id = 1;")
            .unwrap();
        assert_eq!(
            db.list_cost_ledger_savings("2026-01-01T00:00:00.000Z", "2026-12-31T00:00:00.000Z")
                .unwrap(),
            None
        );

        // Duplikat id combo -> Fallback (PK kanonis membuatnya mustahil).
        db.conn
            .execute_batch(
                "CREATE TABLE combos_dup (id TEXT, name TEXT, kind TEXT,
                   models TEXT, createdAt TEXT, updatedAt TEXT);
                 INSERT INTO combos_dup VALUES ('x','a',NULL,'[]','t','t'),
                   ('x','b',NULL,'[]','t','t');",
            )
            .unwrap();
        assert_eq!(
            db.row_by_id_checked(
                "SELECT id, name, kind, models, createdAt, updatedAt \
                 FROM combos_dup WHERE id = ?1 LIMIT 2",
                "x"
            )
            .unwrap(),
            ByIdRow::Fallback
        );
    }
}
