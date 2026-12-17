//! Writer transaksional WAL untuk kv scope `pricing`
//! (batch API Rust #16, docs/rust-pricing-spec.md).
//!
//! Kontrak sama writer sebelumnya: DB READ_WRITE tanpa
//! CREATE, `journal_mode` wajib `wal` (hanya dibaca),
//! satu transaksi `BEGIN IMMEDIATE`, kolom `kv` persis
//! scope/key/value, nol trigger di `kv`, indeks UNIQUE
//! `(scope, key)` terverifikasi (tanpa itu upsert
//! `ON CONFLICT(scope, key)` JS tidak tercerminkan),
//! COMMIT. `Fallback`/`Respond` = rollback tanpa tulis.
//! Error COMMIT ambigu = `Ambiguous`: pemanggil TIDAK
//! boleh fallback ke Node (PATCH/DELETE pricing idempoten
//! untuk retry permintaan sama).
//!
//! Semua baris pricing dibaca di dalam transaksi dengan
//! SQL identik `kvStore.getAll` JS (`SELECT key, value
//! FROM kv WHERE scope = ?` tanpa ORDER BY, urutan
//! mengikuti query plan yang sama) dan diserahkan ke
//! keputusan pemanggil. Sesudah tulis diterapkan, baris
//! dibaca ulang dan respons dihitung pemanggil dari
//! keadaan sesudah tulis; respons tidak tercerminkan
//! (`None`) = rollback + fallback, jadi tidak ada tulis
//! setengah yang ter-commit. Key/value bukan TEXT =
//! `PricingRow::Unmirrorable` (parseJson JS atas
//! Buffer/angka/null kolom tidak dicerminkan).

use crate::combos_writer::open_wal_writer;
use crate::nodes_pools_writer::columns_exact;
use rusqlite::{Connection, TransactionBehavior};
use serde_json::Value;
use std::path::Path;

/// Satu baris kv pricing untuk keputusan pemanggil.
pub enum PricingRow {
    Text { key: String, value: String },
    Unmirrorable,
}

/// Satu tulis kv pricing persis SQL pricingRepo/kvStore JS.
pub enum PricingWrite {
    /// INSERT ... ON CONFLICT(scope,key) DO UPDATE
    /// (updatePricing/resetPricing-sisa-model JS).
    Upsert { key: String, value_json: String },
    /// DELETE kv scope='pricing' AND key=? (resetPricing
    /// provider / baris jadi kosong JS).
    DeleteKey { key: String },
    /// DELETE kv scope='pricing' (resetAllPricing JS).
    ClearScope,
}

/// Penghitung respons dari baris sesudah tulis.
pub type PricingRespondFn = Box<dyn FnOnce(&[PricingRow]) -> Option<(u16, Value)> + Send>;

/// Keputusan pemanggil atas baris terkunci.
pub enum PricingDecision {
    /// Bentuk/keadaan tidak pasti: rollback, Node menjawab.
    Fallback,
    /// Jawaban deterministik tanpa tulis/notify (400 route).
    Respond(u16, Value),
    /// Terapkan tulis, baca ulang baris, hitung respons
    /// dari keadaan sesudah tulis. `None` dari closure =
    /// rollback + fallback. Sukses = notify invalidasi
    /// cache Node (JS selalu invalidate()).
    Apply {
        writes: Vec<PricingWrite>,
        respond: PricingRespondFn,
    },
}

pub enum PricingWriteOutcome {
    /// (status, body, notify invalidasi cache Node)
    Done(u16, Value, bool),
    Fallback,
    Ambiguous,
}

const KV_COLUMNS: &[&str] = &["scope", "key", "value"];
const PRICING_SCOPE: &str = "pricing";

pub struct PricingWriter {
    conn: Connection,
}

impl PricingWriter {
    /// Buka writer; None = fallback Node (lihat open_wal_writer).
    pub fn open(path: &Path) -> Option<Self> {
        Some(Self {
            conn: open_wal_writer(path)?,
        })
    }

    /// Satu mutasi pricing dalam transaksi IMMEDIATE.
    pub fn mutate(
        &mut self,
        decide: impl FnOnce(&[PricingRow]) -> PricingDecision,
    ) -> PricingWriteOutcome {
        let tx = match self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
        {
            Ok(tx) => tx,
            // Lock tidak didapat: belum ada tulis, fallback aman.
            Err(_) => return PricingWriteOutcome::Fallback,
        };
        if !columns_exact(&tx, "kv", KV_COLUMNS)
            || !no_triggers(&tx, "kv")
            || !has_unique_scope_key_index(&tx)
        {
            return PricingWriteOutcome::Fallback; // drop tx = rollback
        }
        let Some(rows) = read_pricing_rows(&tx) else {
            return PricingWriteOutcome::Fallback;
        };
        let (writes, respond) = match decide(&rows) {
            PricingDecision::Fallback => return PricingWriteOutcome::Fallback,
            PricingDecision::Respond(status, body) => {
                return PricingWriteOutcome::Done(status, body, false)
            }
            PricingDecision::Apply { writes, respond } => (writes, respond),
        };
        for write in &writes {
            let result = match write {
                PricingWrite::Upsert { key, value_json } => tx.execute(
                    "INSERT INTO kv(scope, key, value) VALUES('pricing', ?1, ?2) \
                     ON CONFLICT(scope, key) DO UPDATE SET value = excluded.value",
                    rusqlite::params![key, value_json],
                ),
                PricingWrite::DeleteKey { key } => tx.execute(
                    "DELETE FROM kv WHERE scope = 'pricing' AND key = ?1",
                    rusqlite::params![key],
                ),
                PricingWrite::ClearScope => {
                    tx.execute("DELETE FROM kv WHERE scope = ?1", [PRICING_SCOPE])
                }
            };
            // Error tulis sebelum commit: rollback lewat
            // drop, fallback aman.
            if result.is_err() {
                return PricingWriteOutcome::Fallback;
            }
        }
        let Some(rows_after) = read_pricing_rows(&tx) else {
            return PricingWriteOutcome::Fallback;
        };
        let Some((status, body)) = respond(&rows_after) else {
            // Respons sesudah tulis tidak tercerminkan:
            // rollback, Node yang menjalankan JS apa adanya.
            return PricingWriteOutcome::Fallback;
        };
        match tx.commit() {
            Ok(()) => PricingWriteOutcome::Done(status, body, true),
            Err(_) => PricingWriteOutcome::Ambiguous,
        }
    }
}

/// Baris pricing SQL identik kvStore.getAll JS. None =
/// query gagal (tabel hilang dsb) = fallback.
fn read_pricing_rows(tx: &rusqlite::Transaction<'_>) -> Option<Vec<PricingRow>> {
    let mut stmt = tx
        .prepare("SELECT key, value FROM kv WHERE scope = ?1")
        .ok()?;
    let rows = stmt
        .query_map([PRICING_SCOPE], |row| {
            Ok((
                row.get::<_, rusqlite::types::Value>(0)?,
                row.get::<_, rusqlite::types::Value>(1)?,
            ))
        })
        .ok()?;
    let mut out = Vec::new();
    for row in rows {
        let (key, value) = row.ok()?;
        match (key, value) {
            (rusqlite::types::Value::Text(key), rusqlite::types::Value::Text(value)) => {
                out.push(PricingRow::Text { key, value })
            }
            _ => out.push(PricingRow::Unmirrorable),
        }
    }
    Some(out)
}

fn no_triggers(tx: &rusqlite::Transaction<'_>, table: &str) -> bool {
    let triggers: Result<i64, _> = tx.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'trigger' \
         AND lower(tbl_name) = lower(?1)",
        [table],
        |r| r.get(0),
    );
    triggers == Ok(0)
}

/// Indeks UNIQUE tepat `(scope, key)` (bukan parsial):
/// tanpanya upsert ON CONFLICT JS error / duplikat bisa
/// hidup, jadi keputusan Rust bisa berbohong -> fallback.
fn has_unique_scope_key_index(tx: &rusqlite::Transaction<'_>) -> bool {
    let Ok(mut stmt) = tx.prepare("PRAGMA index_list(kv)") else {
        return false;
    };
    let indexes: Vec<(String, i64, i64)> = match stmt.query_map([], |row| {
        Ok((
            row.get::<_, String>(1)?,
            row.get::<_, i64>(2)?,
            row.get::<_, i64>(4).unwrap_or(0),
        ))
    }) {
        Ok(rows) => match rows.collect::<Result<Vec<_>, _>>() {
            Ok(v) => v,
            Err(_) => return false,
        },
        Err(_) => return false,
    };
    drop(stmt);
    for (name, unique, partial) in indexes {
        if unique != 1 || partial != 0 {
            continue;
        }
        // Nama indeks dari DB: kutip sebagai string literal.
        let quoted = name.replace('\'', "''");
        let Ok(mut stmt) = tx.prepare(&format!("PRAGMA index_info('{quoted}')")) else {
            continue;
        };
        let cols: Vec<String> = match stmt.query_map([], |row| row.get::<_, String>(2)) {
            Ok(rows) => match rows.collect::<Result<Vec<_>, _>>() {
                Ok(v) => v,
                Err(_) => continue,
            },
            Err(_) => continue,
        };
        if cols == ["scope", "key"] {
            return true;
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn temp_db(wal: bool) -> (PathBuf, Connection) {
        let dir = std::env::temp_dir().join(format!(
            "yur-pricing-writer-{}-{}",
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
            "CREATE TABLE kv (scope TEXT NOT NULL, key TEXT NOT NULL,
             value TEXT NOT NULL, PRIMARY KEY (scope, key));
             CREATE INDEX idx_kv_scope ON kv(scope);",
        )
        .unwrap();
        (path, conn)
    }

    fn count_pricing(conn: &Connection) -> i64 {
        conn.query_row("SELECT COUNT(*) FROM kv WHERE scope='pricing'", [], |r| {
            r.get(0)
        })
        .unwrap()
    }

    #[test]
    fn upsert_multi_clear_dan_respons_baca_ulang() {
        let (path, node) = temp_db(true);
        node.execute("INSERT INTO kv VALUES('pricing', 'zeta', '{}')", [])
            .unwrap();
        node.execute("INSERT INTO kv VALUES('yur', 'lain', '1')", [])
            .unwrap();
        let mut writer = PricingWriter::open(&path).expect("wal db");
        let outcome = writer.mutate(|rows| {
            assert_eq!(rows.len(), 1);
            PricingDecision::Apply {
                writes: vec![
                    PricingWrite::Upsert {
                        key: "alpha".into(),
                        value_json: "{\"m\":{\"input\":1}}".into(),
                    },
                    PricingWrite::Upsert {
                        key: "zeta".into(),
                        value_json: "{\"m\":{\"input\":2}}".into(),
                    },
                ],
                respond: Box::new(|after| {
                    let keys: Vec<String> = after
                        .iter()
                        .map(|r| match r {
                            PricingRow::Text { key, .. } => key.clone(),
                            PricingRow::Unmirrorable => "?".into(),
                        })
                        .collect();
                    Some((200, serde_json::json!({ "keys": keys })))
                }),
            }
        });
        // idx_kv_scope: urutan sisip zeta lalu alpha persis getAll JS.
        assert!(matches!(
            outcome,
            PricingWriteOutcome::Done(200, ref body, true)
                if body == &serde_json::json!({"keys": ["zeta", "alpha"]})
        ));
        assert_eq!(count_pricing(&node), 2);
        // ClearScope hanya pricing, scope lain utuh.
        let outcome = writer.mutate(|_| PricingDecision::Apply {
            writes: vec![PricingWrite::ClearScope],
            respond: Box::new(|after| Some((200, serde_json::json!({ "n": after.len() })))),
        });
        assert!(matches!(outcome, PricingWriteOutcome::Done(200, _, true)));
        assert_eq!(count_pricing(&node), 0);
        let lain: i64 = node
            .query_row("SELECT COUNT(*) FROM kv WHERE scope='yur'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(lain, 1);
    }

    #[test]
    fn fallback_respond_dan_respons_none_rollback() {
        let (path, node) = temp_db(true);
        node.execute("INSERT INTO kv VALUES('pricing', 'a', X'00FF')", [])
            .unwrap();
        let mut writer = PricingWriter::open(&path).unwrap();
        // BLOB terlihat Unmirrorable; Respond tanpa notify/tulis.
        assert!(matches!(
            writer.mutate(|rows| {
                assert!(matches!(rows[0], PricingRow::Unmirrorable));
                PricingDecision::Respond(400, serde_json::json!({ "error": "x" }))
            }),
            PricingWriteOutcome::Done(400, _, false)
        ));
        // Respons None sesudah tulis = rollback utuh.
        assert!(matches!(
            writer.mutate(|_| PricingDecision::Apply {
                writes: vec![PricingWrite::DeleteKey { key: "a".into() }],
                respond: Box::new(|_| None),
            }),
            PricingWriteOutcome::Fallback
        ));
        assert_eq!(count_pricing(&node), 1);
        assert!(matches!(
            writer.mutate(|_| PricingDecision::Fallback),
            PricingWriteOutcome::Fallback
        ));
        assert_eq!(count_pricing(&node), 1);
    }

    #[test]
    fn bukan_wal_kolom_ekstra_trigger_tanpa_unik_ditolak() {
        let (path, _node) = temp_db(false);
        assert!(PricingWriter::open(&path).is_none());
        assert!(PricingWriter::open(Path::new("/tidak/ada/data.sqlite")).is_none());

        let (path, node) = temp_db(true);
        node.execute_batch("ALTER TABLE kv ADD COLUMN extra TEXT")
            .unwrap();
        let mut writer = PricingWriter::open(&path).unwrap();
        assert!(matches!(
            writer.mutate(|_| PricingDecision::Apply {
                writes: vec![PricingWrite::ClearScope],
                respond: Box::new(|_| Some((200, serde_json::json!({})))),
            }),
            PricingWriteOutcome::Fallback
        ));

        let (path, node) = temp_db(true);
        node.execute_batch("CREATE TRIGGER trg_kv AFTER INSERT ON kv BEGIN SELECT 1; END;")
            .unwrap();
        let mut writer = PricingWriter::open(&path).unwrap();
        assert!(matches!(
            writer.mutate(|_| PricingDecision::Apply {
                writes: vec![PricingWrite::ClearScope],
                respond: Box::new(|_| Some((200, serde_json::json!({})))),
            }),
            PricingWriteOutcome::Fallback
        ));

        // Tanpa PK/UNIQUE (scope,key): fallback.
        let dir = std::env::temp_dir().join(format!(
            "yur-pricing-writer-nounik-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("data.sqlite");
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             CREATE TABLE kv (scope TEXT, key TEXT, value TEXT);",
        )
        .unwrap();
        let mut writer = PricingWriter::open(&path).unwrap();
        assert!(matches!(
            writer.mutate(|_| PricingDecision::Apply {
                writes: vec![PricingWrite::ClearScope],
                respond: Box::new(|_| Some((200, serde_json::json!({})))),
            }),
            PricingWriteOutcome::Fallback
        ));
    }
}
