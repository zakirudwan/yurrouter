//! Writer transaksional WAL untuk create apiKeys
//! (batch mutasi API Rust #5,
//! docs/rust-keys-mutation-spec.md) + PUT isActive /
//! DELETE per id (batch API Rust #11,
//! docs/rust-keys-put-delete-spec.md) + PUT subset
//! access/grup/templat/aturan (batch API Rust #18,
//! docs/rust-keys-access-group-template-rules-spec.md).
//!
//! Kontrak sama writer sebelumnya: DB READ_WRITE tanpa
//! CREATE, `journal_mode` wajib `wal` (hanya dibaca),
//! satu transaksi `BEGIN IMMEDIATE`, kolom `apiKeys`
//! persis skema 22 kolom, paling banyak satu INSERT,
//! COMMIT. `Fallback`/`Respond` = rollback tanpa tulis.
//! Error COMMIT ambigu = `Ambiguous`: pemanggil TIDAK
//! boleh fallback ke Node (bisa menggandakan create) dan
//! plaintext key tidak sampai ke pemanggil. INSERT polos:
//! tabrakan unik id/key/keyHash error sebelum commit =
//! fallback aman (Node membuat key baru), bukan menimpa
//! baris yang sudah ada. Hash hanya masuk DB lewat
//! parameter ini; tidak pernah masuk body respons.

use crate::combos_writer::open_wal_writer;
use crate::nodes_pools_writer::columns_exact;
use crate::SqlScalar;
use rusqlite::{Connection, TransactionBehavior};
use serde_json::Value;
use std::path::Path;

/// Keputusan pemanggil (murni, tanpa baca DB: create
/// tidak butuh baris lama). `status`/`body` respons HTTP
/// persis; body 201 membawa plaintext key ke pemanggil
/// terauth saja (persis route JS).
pub enum KeysDecision {
    /// Bentuk/keadaan tidak pasti: rollback, Node menjawab.
    Fallback,
    /// Jawaban deterministik tanpa tulis (400 route).
    Respond(u16, Value),
    InsertKey {
        id: String,
        /// Kolom `key`: `hash:<sha256hex>`, bukan plaintext.
        key_column: String,
        name: String,
        machine_id: String,
        created_at: String,
        key_hash: String,
        key_prefix: String,
        status: u16,
        body: Value,
    },
    /// PUT subset batch #11/#18: UPDATE hanya kolom patch
    /// allowlist (isActive/accessRestricted/accessAllow/
    /// keyGroup/keyTemplate/routingRules, divalidasi
    /// writer sebelum tulis); kolom lain (termasuk
    /// kuota/rpm/tpm) tidak ditulis.
    UpdatePatch {
        id: String,
        set: Vec<(&'static str, SqlScalar)>,
        status: u16,
        body: Value,
    },
    /// DELETE batch #11 baris ada: writer hanya
    /// mengeksekusi bila nol baris apiKeyQuotaUsage untuk
    /// id itu (usage ada = fallback Node yang menghapus
    /// counter; Rust tidak menyentuh budget-per-key).
    DeleteKey {
        id: String,
        status: u16,
        body: Value,
    },
    /// DELETE batch #11 baris tidak ada: 404 hanya bila
    /// usage juga nol; usage yatim = fallback Node (JS
    /// menghapus usage yatim sebelum menjawab 404).
    DeleteMissing { status: u16, body: Value },
}

/// Baris apiKeys untuk keputusan PUT/DELETE batch #11,
/// dibaca di dalam transaksi TANPA kolom `key`/`keyHash`:
/// secret tidak pernah masuk jalur ini.
pub struct KeyRow {
    cols: Vec<(&'static str, SqlScalar)>,
}

impl KeyRow {
    /// Konstruktor untuk tes keputusan murni pemanggil;
    /// jalur produksi selalu membaca baris terkunci di
    /// mutate_id.
    pub fn from_pairs(cols: Vec<(&'static str, SqlScalar)>) -> Self {
        Self { cols }
    }

    pub fn get(&self, name: &str) -> &SqlScalar {
        self.cols
            .iter()
            .find(|(n, _)| *n == name)
            .map(|(_, v)| v)
            .unwrap_or(&SqlScalar::Null)
    }
}

/// Kolom yang di-SELECT untuk PUT/DELETE (urutan rowToKey
/// JS minus key/keyHash yang sengaja tidak dibaca).
const ROW_COLUMNS: &[&str] = &[
    "id",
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
    "keyPrefix",
    "mustRotate",
];

/// Kolom keyTemplates persis schema.js (cek keberadaan
/// templat PUT batch #18 di transaksi yang sama).
const TEMPLATE_COLUMNS: &[&str] = &["id", "name", "rules", "createdAt", "updatedAt"];

/// Kolom apiKeyQuotaUsage persis schema.js (cek DELETE).
const USAGE_COLUMNS: &[&str] = &[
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

pub enum KeysWriteOutcome {
    Done(u16, Value),
    Fallback,
    Ambiguous,
}

/// Kolom apiKeys persis schema.js (nama + urutan).
const KEY_COLUMNS: &[&str] = &[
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
];

pub struct KeysWriter {
    conn: Connection,
}

impl KeysWriter {
    /// Buka writer; None = fallback Node (lihat open_wal_writer).
    pub fn open(path: &Path) -> Option<Self> {
        Some(Self {
            conn: open_wal_writer(path)?,
        })
    }

    /// Satu create dalam transaksi IMMEDIATE. Kolom yang
    /// ditulis persis createApiKey JS; kolom lain (grup/
    /// templat/aturan/kuota) NULL, mustRotate default 0 —
    /// budget-per-key tidak dihidupkan batch ini.
    pub fn mutate(&mut self, decide: impl FnOnce() -> KeysDecision) -> KeysWriteOutcome {
        let tx = match self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
        {
            Ok(tx) => tx,
            // Lock tidak didapat: belum ada tulis, fallback aman.
            Err(_) => return KeysWriteOutcome::Fallback,
        };
        let (params, status, body): (Vec<rusqlite::types::Value>, u16, Value) = match decide() {
            KeysDecision::Fallback => return KeysWriteOutcome::Fallback,
            KeysDecision::Respond(status, body) => return KeysWriteOutcome::Done(status, body),
            KeysDecision::InsertKey {
                id,
                key_column,
                name,
                machine_id,
                created_at,
                key_hash,
                key_prefix,
                status,
                body,
            } => (
                vec![
                    id.into(),
                    key_column.into(),
                    name.into(),
                    machine_id.into(),
                    created_at.into(),
                    key_hash.into(),
                    key_prefix.into(),
                ],
                status,
                body,
            ),
            // Keputusan PUT/DELETE bukan untuk jalur create.
            _ => return KeysWriteOutcome::Fallback,
        };
        if !columns_exact(&tx, "apiKeys", KEY_COLUMNS) {
            return KeysWriteOutcome::Fallback; // drop tx = rollback
        }
        // isActive/access persis keyAccessToColumns
        // (KEY_ACCESS_UNRESTRICTED): 1 / 0 / "[]";
        // rpmLimit/tpmLimit NULL (default global).
        let inserted = tx.execute(
            "INSERT INTO apiKeys(id, key, name, machineId, isActive, createdAt, \
             accessRestricted, accessAllow, rpmLimit, tpmLimit, keyHash, keyPrefix) \
             VALUES(?1, ?2, ?3, ?4, 1, ?5, 0, '[]', NULL, NULL, ?6, ?7)",
            rusqlite::params_from_iter(params.iter()),
        );
        match inserted {
            Ok(1) => match tx.commit() {
                Ok(()) => KeysWriteOutcome::Done(status, body),
                Err(_) => KeysWriteOutcome::Ambiguous,
            },
            // Error tulis (mis. tabrakan unik): rollback
            // lewat drop, belum ter-commit, fallback aman.
            _ => KeysWriteOutcome::Fallback,
        }
    }

    /// Satu PUT subset / DELETE per id dalam transaksi
    /// IMMEDIATE (batch #11/#18). Baris dibaca ulang
    /// terkunci tanpa kolom `key`/`keyHash`; keputusan
    /// pemanggil atas baris itu; paling banyak satu
    /// UPDATE kolom patch atau satu DELETE.
    /// `template_name` (PUT keyTemplate string tak kosong)
    /// dicek keberadaannya di transaksi yang sama dan
    /// diteruskan ke keputusan sebagai Some(ada); tabel
    /// keyTemplates hilang/kolom beda/error = None (tidak
    /// pasti, pemanggil fallback bila butuh). Skema kolom
    /// tidak persis, trigger di apiKeys/apiKeyQuotaUsage
    /// (UPDATE penuh JS vs kolom patch Rust bisa memicu
    /// berbeda), id duplikat, atau — khusus DELETE —
    /// tabel usage hilang/kolom beda/baris usage masih
    /// ada = Fallback sebelum tulis.
    pub fn mutate_id(
        &mut self,
        id: &str,
        template_name: Option<&str>,
        decide: impl FnOnce(Option<&KeyRow>, Option<bool>) -> KeysDecision,
    ) -> KeysWriteOutcome {
        let tx = match self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
        {
            Ok(tx) => tx,
            Err(_) => return KeysWriteOutcome::Fallback,
        };
        if !columns_exact(&tx, "apiKeys", KEY_COLUMNS) {
            return KeysWriteOutcome::Fallback;
        }
        // lower(): trigger ON APIKEYS kapital tetap
        // memicu UPDATE apiKeys di SQLite.
        let triggers: Result<i64, _> = tx.query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'trigger' \
             AND lower(tbl_name) IN ('apikeys', 'apikeyquotausage')",
            [],
            |r| r.get(0),
        );
        if triggers != Ok(0) {
            return KeysWriteOutcome::Fallback;
        }
        let select = format!(
            "SELECT {} FROM apiKeys WHERE id = ?1",
            ROW_COLUMNS.join(", ")
        );
        let rows: Option<Vec<KeyRow>> = tx.prepare(&select).ok().and_then(|mut stmt| {
            stmt.query_map([id], |row| {
                let mut cols = Vec::with_capacity(ROW_COLUMNS.len());
                for (i, name) in ROW_COLUMNS.iter().enumerate() {
                    let v: rusqlite::types::Value = row.get(i)?;
                    cols.push((*name, SqlScalar::from_sql(v)));
                }
                Ok(KeyRow { cols })
            })
            .ok()
            .and_then(|rows| rows.collect::<Result<Vec<_>, _>>().ok())
        });
        let Some(rows) = rows else {
            return KeysWriteOutcome::Fallback;
        };
        if rows.len() > 1 {
            // Skema tanpa PK + id duplikat: JS update/delete
            // menyentuh semua duplikat, Rust tidak meniru.
            return KeysWriteOutcome::Fallback;
        }
        // Keberadaan templat di transaksi yang sama
        // (batch #18): kolom persis + COUNT nama persis;
        // selain itu None = tidak pasti.
        let template_exists: Option<bool> = template_name.and_then(|name| {
            if !columns_exact(&tx, "keyTemplates", TEMPLATE_COLUMNS) {
                return None;
            }
            tx.query_row(
                "SELECT COUNT(*) FROM keyTemplates WHERE name = ?1",
                [name],
                |r| r.get::<_, i64>(0),
            )
            .ok()
            .map(|n| n > 0)
        });
        // DELETE hanya bila usage nol (diperiksa terkunci
        // di transaksi yang sama; penulis lain terblokir).
        let usage_zero = |tx: &rusqlite::Transaction<'_>| -> bool {
            columns_exact(tx, "apiKeyQuotaUsage", USAGE_COLUMNS)
                && tx
                    .query_row(
                        "SELECT COUNT(*) FROM apiKeyQuotaUsage WHERE apiKeyId = ?1",
                        [id],
                        |r| r.get::<_, i64>(0),
                    )
                    .is_ok_and(|n| n == 0)
        };
        let commit = |tx: rusqlite::Transaction<'_>, status: u16, body: Value| match tx.commit() {
            Ok(()) => KeysWriteOutcome::Done(status, body),
            Err(_) => KeysWriteOutcome::Ambiguous,
        };
        match decide(rows.first(), template_exists) {
            KeysDecision::Fallback => KeysWriteOutcome::Fallback,
            KeysDecision::Respond(status, body) => KeysWriteOutcome::Done(status, body),
            KeysDecision::UpdatePatch {
                id: decision_id,
                set,
                status,
                body,
            } => {
                if decision_id != id || rows.is_empty() || set.is_empty() {
                    return KeysWriteOutcome::Fallback;
                }
                // Validasi patch sebelum menulis apa pun:
                // kolom allowlist statis saja (kuota/rpm/
                // tpm/secret tidak pernah bisa masuk), tanpa
                // duplikat, tipe persis per kolom.
                let mut seen: Vec<&str> = Vec::new();
                let mut params: Vec<rusqlite::types::Value> = Vec::new();
                for (column, value) in &set {
                    let valid = matches!(
                        (*column, value),
                        ("isActive" | "accessRestricted", SqlScalar::Integer(0 | 1))
                            | ("accessAllow", SqlScalar::Text(_))
                            | (
                                "keyGroup" | "keyTemplate" | "routingRules",
                                SqlScalar::Text(_) | SqlScalar::Null,
                            )
                    );
                    if !valid || seen.contains(column) {
                        return KeysWriteOutcome::Fallback;
                    }
                    seen.push(column);
                    params.push(match value {
                        SqlScalar::Null => rusqlite::types::Value::Null,
                        SqlScalar::Integer(n) => rusqlite::types::Value::Integer(*n),
                        SqlScalar::Text(s) => rusqlite::types::Value::Text(s.clone()),
                        _ => return KeysWriteOutcome::Fallback,
                    });
                }
                let assignments = set
                    .iter()
                    .enumerate()
                    .map(|(i, (column, _))| format!("{column} = ?{}", i + 1))
                    .collect::<Vec<_>>()
                    .join(", ");
                params.push(rusqlite::types::Value::Text(id.to_string()));
                let updated = tx.execute(
                    &format!(
                        "UPDATE apiKeys SET {assignments} WHERE id = ?{}",
                        set.len() + 1
                    ),
                    rusqlite::params_from_iter(params.iter()),
                );
                match updated {
                    Ok(1) => commit(tx, status, body),
                    _ => KeysWriteOutcome::Fallback,
                }
            }
            KeysDecision::DeleteKey {
                id: decision_id,
                status,
                body,
            } => {
                if decision_id != id || !usage_zero(&tx) {
                    return KeysWriteOutcome::Fallback;
                }
                match tx.execute("DELETE FROM apiKeys WHERE id = ?1", [id]) {
                    Ok(1) => commit(tx, status, body),
                    _ => KeysWriteOutcome::Fallback,
                }
            }
            KeysDecision::DeleteMissing { status, body } => {
                if rows.is_empty() && usage_zero(&tx) {
                    KeysWriteOutcome::Done(status, body)
                } else {
                    KeysWriteOutcome::Fallback
                }
            }
            // Keputusan create bukan untuk jalur per id.
            KeysDecision::InsertKey { .. } => KeysWriteOutcome::Fallback,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn temp_db(wal: bool) -> (PathBuf, Connection) {
        let dir = std::env::temp_dir().join(format!(
            "yur-keys-writer-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("data.sqlite");
        let conn = Connection::open(&path).unwrap();
        if wal {
            conn.execute_batch("PRAGMA journal_mode = WAL;").unwrap();
        }
        conn.execute_batch(
            "CREATE TABLE apiKeys (id TEXT PRIMARY KEY, key TEXT UNIQUE NOT NULL,
             name TEXT, machineId TEXT, isActive INTEGER DEFAULT 1,
             createdAt TEXT NOT NULL, accessRestricted INTEGER DEFAULT 0,
             accessAllow TEXT, rpmLimit INTEGER, tpmLimit INTEGER,
             keyGroup TEXT, keyTemplate TEXT, routingRules TEXT,
             quotaTokenDaily INTEGER, quotaTokenMonthly INTEGER,
             quotaUsdDailyMicro INTEGER, quotaUsdMonthlyMicro INTEGER,
             quotaIdrDaily INTEGER, quotaIdrMonthly INTEGER,
             keyHash TEXT, keyPrefix TEXT, mustRotate INTEGER DEFAULT 0);
             CREATE UNIQUE INDEX idx_ak_keyhash ON apiKeys(keyHash);
             CREATE TABLE apiKeyQuotaUsage (apiKeyId TEXT NOT NULL,
             periodType TEXT NOT NULL, periodKey TEXT NOT NULL,
             tokensUsed INTEGER NOT NULL DEFAULT 0,
             costMicroUsdUsed INTEGER NOT NULL DEFAULT 0,
             costIdrMicroUsed INTEGER NOT NULL DEFAULT 0,
             requests INTEGER NOT NULL DEFAULT 0,
             unknownCostRequests INTEGER NOT NULL DEFAULT 0,
             updatedAt TEXT NOT NULL,
             PRIMARY KEY (apiKeyId, periodType, periodKey));
             CREATE TABLE keyTemplates (id TEXT PRIMARY KEY,
             name TEXT UNIQUE NOT NULL, rules TEXT,
             createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL);",
        )
        .unwrap();
        (path, conn)
    }

    fn key_decision(id: &str, hash: &str) -> KeysDecision {
        KeysDecision::InsertKey {
            id: id.into(),
            key_column: format!("hash:{hash}"),
            name: "  Spasi  ".into(),
            machine_id: "m123".into(),
            created_at: "2026-12-18T00:00:00.000Z".into(),
            key_hash: hash.into(),
            key_prefix: "sk-yur-abcde".into(),
            status: 201,
            body: serde_json::json!({"id": id}),
        }
    }

    #[test]
    fn insert_commit_kolom_persis_create_js() {
        let (path, node) = temp_db(true);
        let mut writer = KeysWriter::open(&path).expect("wal db");
        assert!(matches!(
            writer.mutate(|| key_decision("k1", "aa11")),
            KeysWriteOutcome::Done(201, _)
        ));
        let row: Vec<rusqlite::types::Value> = node
            .query_row("SELECT * FROM apiKeys WHERE id = 'k1'", [], |r| {
                (0..22).map(|i| r.get(i)).collect()
            })
            .unwrap();
        use rusqlite::types::Value as V;
        assert_eq!(
            row,
            vec![
                V::Text("k1".into()),
                V::Text("hash:aa11".into()),
                V::Text("  Spasi  ".into()),
                V::Text("m123".into()),
                V::Integer(1),
                V::Text("2026-12-18T00:00:00.000Z".into()),
                V::Integer(0),
                V::Text("[]".into()),
                V::Null,
                V::Null,
                V::Null,
                V::Null,
                V::Null,
                V::Null,
                V::Null,
                V::Null,
                V::Null,
                V::Null,
                V::Null,
                V::Text("aa11".into()),
                V::Text("sk-yur-abcde".into()),
                V::Integer(0),
            ]
        );
    }

    #[test]
    fn fallback_respond_tabrakan_unik_tidak_menulis() {
        let (path, node) = temp_db(true);
        let mut writer = KeysWriter::open(&path).unwrap();
        assert!(matches!(
            writer.mutate(|| KeysDecision::Fallback),
            KeysWriteOutcome::Fallback
        ));
        assert!(matches!(
            writer.mutate(|| KeysDecision::Respond(400, serde_json::json!({"error": "x"}))),
            KeysWriteOutcome::Done(400, _)
        ));
        assert!(matches!(
            writer.mutate(|| key_decision("k1", "aa11")),
            KeysWriteOutcome::Done(201, _)
        ));
        // Tabrakan id maupun keyHash: fallback, baris lama utuh.
        assert!(matches!(
            writer.mutate(|| key_decision("k1", "bb22")),
            KeysWriteOutcome::Fallback
        ));
        assert!(matches!(
            writer.mutate(|| key_decision("k2", "aa11")),
            KeysWriteOutcome::Fallback
        ));
        let n: i64 = node
            .query_row("SELECT COUNT(*) FROM apiKeys", [], |r| r.get(0))
            .unwrap();
        assert_eq!(n, 1);
    }

    #[test]
    fn bukan_wal_db_hilang_kolom_ekstra_ditolak() {
        let (path, _node) = temp_db(false);
        assert!(KeysWriter::open(&path).is_none());
        assert!(KeysWriter::open(Path::new("/tidak/ada/data.sqlite")).is_none());
        let (path, node) = temp_db(true);
        node.execute_batch("ALTER TABLE apiKeys ADD COLUMN extra TEXT")
            .unwrap();
        let mut writer = KeysWriter::open(&path).unwrap();
        assert!(matches!(
            writer.mutate(|| key_decision("k1", "aa11")),
            KeysWriteOutcome::Fallback
        ));
        let n: i64 = node
            .query_row("SELECT COUNT(*) FROM apiKeys", [], |r| r.get(0))
            .unwrap();
        assert_eq!(n, 0);
    }

    fn seed_key(node: &Connection, id: &str) {
        node.execute(
            "INSERT INTO apiKeys(id, key, name, machineId, isActive, createdAt, \
             accessRestricted, accessAllow, quotaTokenDaily, keyHash, keyPrefix) \
             VALUES(?1, ?2, 'Nama', 'm1', 1, '2026-12-18T00:00:00.000Z', \
             0, '[]', 1000, ?3, 'sk-yur-abcde')",
            rusqlite::params![id, format!("hash:{id}"), id],
        )
        .unwrap();
    }

    #[test]
    fn update_active_satu_kolom_kuota_utuh_tanpa_secret_di_baris() {
        // Kolom secret tidak pernah di-SELECT jalur per id.
        assert!(!ROW_COLUMNS.contains(&"key"));
        assert!(!ROW_COLUMNS.contains(&"keyHash"));
        let (path, node) = temp_db(true);
        seed_key(&node, "k1");
        let mut writer = KeysWriter::open(&path).unwrap();
        let outcome = writer.mutate_id("k1", None, |row, _| {
            let row = row.expect("baris ada");
            assert_eq!(row.get("name"), &SqlScalar::Text("Nama".into()));
            assert_eq!(row.get("quotaTokenDaily"), &SqlScalar::Integer(1000));
            KeysDecision::UpdatePatch {
                id: "k1".into(),
                set: vec![("isActive", SqlScalar::Integer(0))],
                status: 200,
                body: serde_json::json!({"key": {"isActive": false}}),
            }
        });
        assert!(matches!(outcome, KeysWriteOutcome::Done(200, _)));
        let (active, quota): (i64, i64) = node
            .query_row(
                "SELECT isActive, quotaTokenDaily FROM apiKeys WHERE id = 'k1'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!((active, quota), (0, 1000));
        // Id keputusan beda dari path: fallback, tidak menulis.
        assert!(matches!(
            writer.mutate_id("k1", None, |_, _| KeysDecision::UpdatePatch {
                id: "lain".into(),
                set: vec![("isActive", SqlScalar::Integer(1))],
                status: 200,
                body: serde_json::json!({}),
            }),
            KeysWriteOutcome::Fallback
        ));
    }

    #[test]
    fn delete_usage_nol_saja_yatim_dan_trigger_fallback() {
        let (path, node) = temp_db(true);
        seed_key(&node, "k1");
        seed_key(&node, "k2");
        node.execute(
            "INSERT INTO apiKeyQuotaUsage VALUES \
             ('k2', 'day', '2026-12-18', 1, 0, 0, 1, 0, '2026-12-18T00:00:00.000Z'), \
             ('yatim', 'day', '2026-12-18', 1, 0, 0, 1, 0, '2026-12-18T00:00:00.000Z')",
            [],
        )
        .unwrap();
        let mut writer = KeysWriter::open(&path).unwrap();
        let delete = |writer: &mut KeysWriter, id: &str| {
            writer.mutate_id(id, None, |row, _| {
                if row.is_some() {
                    KeysDecision::DeleteKey {
                        id: id.into(),
                        status: 200,
                        body: serde_json::json!({"message": "Key deleted successfully"}),
                    }
                } else {
                    KeysDecision::DeleteMissing {
                        status: 404,
                        body: serde_json::json!({"error": "Key not found"}),
                    }
                }
            })
        };
        // Usage masih ada: fallback, baris + usage utuh.
        assert!(matches!(
            delete(&mut writer, "k2"),
            KeysWriteOutcome::Fallback
        ));
        // Usage yatim id tidak ada: fallback (JS menghapus yatim).
        assert!(matches!(
            delete(&mut writer, "yatim"),
            KeysWriteOutcome::Fallback
        ));
        // Tidak ada + usage nol: 404 deterministik.
        assert!(matches!(
            delete(&mut writer, "tidak-ada"),
            KeysWriteOutcome::Done(404, _)
        ));
        // Ada + usage nol: terhapus.
        assert!(matches!(
            delete(&mut writer, "k1"),
            KeysWriteOutcome::Done(200, _)
        ));
        let n: i64 = node
            .query_row("SELECT COUNT(*) FROM apiKeys", [], |r| r.get(0))
            .unwrap();
        let usage: i64 = node
            .query_row("SELECT COUNT(*) FROM apiKeyQuotaUsage", [], |r| r.get(0))
            .unwrap();
        assert_eq!((n, usage), (1, 2));
        // Trigger di apiKeys: fallback sebelum tulis.
        node.execute_batch("CREATE TRIGGER trg AFTER UPDATE ON apiKeys BEGIN SELECT 1; END;")
            .unwrap();
        assert!(matches!(
            writer.mutate_id("k2", None, |_, _| KeysDecision::UpdatePatch {
                id: "k2".into(),
                set: vec![("isActive", SqlScalar::Integer(0))],
                status: 200,
                body: serde_json::json!({}),
            }),
            KeysWriteOutcome::Fallback
        ));
    }

    #[test]
    fn update_patch_allowlist_templat_dalam_transaksi() {
        let (path, node) = temp_db(true);
        seed_key(&node, "k1");
        node.execute(
            "INSERT INTO keyTemplates VALUES \
             ('t1', 'alpha', '{}', '2026-12-18T00:00:00.000Z', \
              '2026-12-18T00:00:00.000Z')",
            [],
        )
        .unwrap();
        let mut writer = KeysWriter::open(&path).unwrap();
        // Templat ada/tidak ada dibaca terkunci.
        for (name, expected) in [("alpha", Some(true)), ("beta", Some(false))] {
            let outcome = writer.mutate_id("k1", Some(name), |_, exists| {
                assert_eq!(exists, expected);
                KeysDecision::Respond(200, serde_json::json!({}))
            });
            assert!(matches!(outcome, KeysWriteOutcome::Done(200, _)));
        }
        // Patch multi-kolom: hanya kolom patch berubah,
        // kuota utuh.
        let outcome = writer.mutate_id("k1", Some("alpha"), |_, _| KeysDecision::UpdatePatch {
            id: "k1".into(),
            set: vec![
                ("accessRestricted", SqlScalar::Integer(1)),
                ("accessAllow", SqlScalar::Text("[\"gpt-5\"]".into())),
                ("keyGroup", SqlScalar::Text("grup-a".into())),
                ("keyTemplate", SqlScalar::Text("alpha".into())),
                ("routingRules", SqlScalar::Null),
            ],
            status: 200,
            body: serde_json::json!({}),
        });
        assert!(matches!(outcome, KeysWriteOutcome::Done(200, _)));
        let row: (i64, String, String, String, i64) = node
            .query_row(
                "SELECT accessRestricted, accessAllow, keyGroup, \
                 keyTemplate, quotaTokenDaily FROM apiKeys WHERE id = 'k1'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .unwrap();
        assert_eq!(
            row,
            (
                1,
                "[\"gpt-5\"]".into(),
                "grup-a".into(),
                "alpha".into(),
                1000
            )
        );
        // Patch tidak sah: kolom kuota/secret, duplikat,
        // tipe salah, kosong — semua fallback tanpa tulis.
        for set in [
            vec![("quotaTokenDaily", SqlScalar::Integer(5))],
            vec![("keyHash", SqlScalar::Text("x".into()))],
            vec![
                ("keyGroup", SqlScalar::Text("a".into())),
                ("keyGroup", SqlScalar::Text("b".into())),
            ],
            vec![("isActive", SqlScalar::Integer(2))],
            vec![("accessAllow", SqlScalar::Null)],
            vec![("routingRules", SqlScalar::Integer(1))],
            vec![],
        ] {
            assert!(matches!(
                writer.mutate_id("k1", None, |_, _| KeysDecision::UpdatePatch {
                    id: "k1".into(),
                    set,
                    status: 200,
                    body: serde_json::json!({}),
                }),
                KeysWriteOutcome::Fallback
            ));
        }
        let group: String = node
            .query_row("SELECT keyGroup FROM apiKeys WHERE id = 'k1'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(group, "grup-a");
        // Trigger kapital ON APIKEYS: fallback juga.
        node.execute_batch(
            "CREATE TRIGGER trg_kapital AFTER UPDATE ON APIKEYS \
             BEGIN SELECT 1; END;",
        )
        .unwrap();
        assert!(matches!(
            writer.mutate_id("k1", None, |_, _| KeysDecision::UpdatePatch {
                id: "k1".into(),
                set: vec![("keyGroup", SqlScalar::Text("x".into()))],
                status: 200,
                body: serde_json::json!({}),
            }),
            KeysWriteOutcome::Fallback
        ));
        node.execute_batch("DROP TRIGGER trg_kapital").unwrap();
        // Tabel templat hilang: keberadaan tidak pasti.
        node.execute_batch("DROP TABLE keyTemplates").unwrap();
        let outcome = writer.mutate_id("k1", Some("alpha"), |_, exists| {
            assert_eq!(exists, None);
            KeysDecision::Fallback
        });
        assert!(matches!(outcome, KeysWriteOutcome::Fallback));
    }
}
