//! Writer transaksional WAL untuk kv modelAliases /
//! disabledModels (batch API Rust #7,
//! docs/rust-models-alias-disabled-spec.md).
//!
//! Kontrak sama writer sebelumnya: DB READ_WRITE tanpa
//! CREATE, `journal_mode` wajib `wal` (hanya dibaca),
//! satu transaksi `BEGIN IMMEDIATE`, kolom `kv` persis
//! scope/key/value, paling banyak satu upsert/delete,
//! COMMIT. `Fallback`/`Respond` = rollback tanpa tulis.
//! Error COMMIT ambigu = `Ambiguous`: pemanggil TIDAK
//! boleh fallback ke Node; upsert/delete kv idempoten
//! sehingga retry permintaan sama aman (spec).
//!
//! Baris lama scope+key dibaca di dalam transaksi dan
//! diserahkan ke keputusan pemanggil supaya merge/filter
//! disabledModels atomik persis transaksi JS. Value
//! bukan TEXT = `Existing::Unmirrorable` (parseJson JS
//! atas Buffer/angka tidak dicerminkan -> fallback).

use crate::combos_writer::open_wal_writer;
use crate::nodes_pools_writer::columns_exact;
use rusqlite::{Connection, OptionalExtension, TransactionBehavior};
use serde_json::Value;
use std::path::Path;

/// Baris lama kv untuk scope+key yang dimutasi.
pub enum Existing {
    None,
    Text(String),
    Unmirrorable,
}

/// Keputusan pemanggil sesudah melihat baris lama.
/// `status`/`body` respons HTTP persis route JS.
pub enum ModelsKvDecision {
    /// Bentuk/keadaan tidak pasti: rollback, Node menjawab.
    Fallback,
    /// Jawaban deterministik tanpa tulis (400 route).
    Respond(u16, Value),
    /// INSERT ... ON CONFLICT(scope,key) DO UPDATE
    /// persis kvStore.set / disableModels JS.
    Upsert {
        scope: String,
        key: String,
        value_json: String,
        status: u16,
        body: Value,
    },
    /// DELETE kv scope+key persis kvStore.remove /
    /// enableModels JS (idempoten).
    Delete {
        scope: String,
        key: String,
        status: u16,
        body: Value,
    },
}

pub enum ModelsKvWriteOutcome {
    Done(u16, Value),
    Fallback,
    Ambiguous,
}

/// Kolom kv persis schema.js (nama + urutan).
const KV_COLUMNS: &[&str] = &["scope", "key", "value"];

pub struct ModelsKvWriter {
    conn: Connection,
}

impl ModelsKvWriter {
    /// Buka writer; None = fallback Node (lihat open_wal_writer).
    pub fn open(path: &Path) -> Option<Self> {
        Some(Self {
            conn: open_wal_writer(path)?,
        })
    }

    /// Satu mutasi kv dalam transaksi IMMEDIATE. `scope` +
    /// `key` untuk membaca baris lama persis query repo JS;
    /// untuk mutasi tanpa baris lama yang relevan (DELETE
    /// alias / DELETE disabled tanpa id) pemanggil tetap
    /// memberi scope+key-nya dan mengabaikan `Existing`.
    pub fn mutate(
        &mut self,
        scope: &str,
        key: &str,
        decide: impl FnOnce(Existing) -> ModelsKvDecision,
    ) -> ModelsKvWriteOutcome {
        let tx = match self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
        {
            Ok(tx) => tx,
            // Lock tidak didapat: belum ada tulis, fallback aman.
            Err(_) => return ModelsKvWriteOutcome::Fallback,
        };
        if !columns_exact(&tx, "kv", KV_COLUMNS) {
            return ModelsKvWriteOutcome::Fallback; // drop tx = rollback
        }
        let existing = match tx
            .query_row(
                "SELECT value FROM kv WHERE scope = ?1 AND key = ?2",
                rusqlite::params![scope, key],
                |row| row.get::<_, rusqlite::types::Value>(0),
            )
            .optional()
        {
            Ok(None) => Existing::None,
            Ok(Some(rusqlite::types::Value::Text(v))) => Existing::Text(v),
            Ok(Some(_)) => Existing::Unmirrorable,
            Err(_) => return ModelsKvWriteOutcome::Fallback,
        };
        apply_decision(tx, decide(existing))
    }

    /// Mutasi kv dengan seluruh baris satu scope dibaca
    /// di dalam transaksi yang sama (batch #22 PUT
    /// /api/models: cek duplikat alias atomik, lebih
    /// kuat dari baca-lalu-tulis JS). SQL identik
    /// kvStore.getAll tanpa ORDER BY; key/value bukan
    /// TEXT atau baris melebihi cap = Fallback sebelum
    /// `decide` dipanggil.
    pub fn mutate_scope(
        &mut self,
        scope: &str,
        cap: usize,
        decide: impl FnOnce(&[(String, String)]) -> ModelsKvDecision,
    ) -> ModelsKvWriteOutcome {
        let tx = match self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
        {
            Ok(tx) => tx,
            Err(_) => return ModelsKvWriteOutcome::Fallback,
        };
        if !columns_exact(&tx, "kv", KV_COLUMNS) {
            return ModelsKvWriteOutcome::Fallback;
        }
        let rows = {
            let Ok(mut stmt) = tx.prepare("SELECT key, value FROM kv WHERE scope = ?1") else {
                return ModelsKvWriteOutcome::Fallback;
            };
            let Ok(mapped) = stmt.query_map([scope], |row| {
                Ok((
                    row.get::<_, rusqlite::types::Value>(0)?,
                    row.get::<_, rusqlite::types::Value>(1)?,
                ))
            }) else {
                return ModelsKvWriteOutcome::Fallback;
            };
            let mut out: Vec<(String, String)> = Vec::new();
            for row in mapped {
                if out.len() >= cap {
                    return ModelsKvWriteOutcome::Fallback;
                }
                match row {
                    Ok((
                        rusqlite::types::Value::Text(key),
                        rusqlite::types::Value::Text(value),
                    )) => out.push((key, value)),
                    _ => return ModelsKvWriteOutcome::Fallback,
                }
            }
            out
        };
        apply_decision(tx, decide(&rows))
    }
}

/// Eksekusi keputusan pemanggil dalam transaksi:
/// Fallback/Respond rollback tanpa tulis, Upsert/Delete
/// satu SQL persis kvStore lalu COMMIT.
fn apply_decision(
    tx: rusqlite::Transaction<'_>,
    decision: ModelsKvDecision,
) -> ModelsKvWriteOutcome {
    {
        let (sql, params, status, body): (&str, Vec<rusqlite::types::Value>, u16, Value) =
            match decision {
                ModelsKvDecision::Fallback => return ModelsKvWriteOutcome::Fallback,
                ModelsKvDecision::Respond(status, body) => {
                    return ModelsKvWriteOutcome::Done(status, body)
                }
                ModelsKvDecision::Upsert {
                    scope,
                    key,
                    value_json,
                    status,
                    body,
                } => (
                    "INSERT INTO kv(scope, key, value) VALUES(?1, ?2, ?3) \
                     ON CONFLICT(scope, key) DO UPDATE SET value = excluded.value",
                    vec![scope.into(), key.into(), value_json.into()],
                    status,
                    body,
                ),
                ModelsKvDecision::Delete {
                    scope,
                    key,
                    status,
                    body,
                } => (
                    "DELETE FROM kv WHERE scope = ?1 AND key = ?2",
                    vec![scope.into(), key.into()],
                    status,
                    body,
                ),
            };
        match tx.execute(sql, rusqlite::params_from_iter(params.iter())) {
            Ok(_) => match tx.commit() {
                Ok(()) => ModelsKvWriteOutcome::Done(status, body),
                Err(_) => ModelsKvWriteOutcome::Ambiguous,
            },
            // Error tulis sebelum commit: rollback lewat
            // drop, fallback aman.
            Err(_) => ModelsKvWriteOutcome::Fallback,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn temp_db(wal: bool) -> (PathBuf, Connection) {
        let dir = std::env::temp_dir().join(format!(
            "yur-models-kv-writer-{}-{}",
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
             value TEXT NOT NULL, PRIMARY KEY (scope, key));",
        )
        .unwrap();
        (path, conn)
    }

    fn upsert(scope: &str, key: &str, value: &str) -> ModelsKvDecision {
        ModelsKvDecision::Upsert {
            scope: scope.into(),
            key: key.into(),
            value_json: value.into(),
            status: 200,
            body: serde_json::json!({"success": true}),
        }
    }

    #[test]
    fn upsert_timpa_delete_dan_existing() {
        let (path, node) = temp_db(true);
        node.execute("INSERT INTO kv VALUES('modelAliases', 'a', '\"m1\"')", [])
            .unwrap();
        let mut writer = ModelsKvWriter::open(&path).expect("wal db");
        // Existing teks terlihat pemanggil di dalam transaksi.
        let seen = std::cell::RefCell::new(String::new());
        let outcome = writer.mutate("modelAliases", "a", |existing| {
            if let Existing::Text(v) = existing {
                *seen.borrow_mut() = v;
            }
            upsert("modelAliases", "a", "\"m2\"")
        });
        assert!(matches!(outcome, ModelsKvWriteOutcome::Done(200, _)));
        assert_eq!(*seen.borrow(), "\"m1\"");
        let v: String = node
            .query_row(
                "SELECT value FROM kv WHERE scope='modelAliases' AND key='a'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(v, "\"m2\"");
        // Delete idempoten: dua kali tetap Done.
        for _ in 0..2 {
            let outcome = writer.mutate("modelAliases", "a", |_| ModelsKvDecision::Delete {
                scope: "modelAliases".into(),
                key: "a".into(),
                status: 200,
                body: serde_json::json!({"success": true}),
            });
            assert!(matches!(outcome, ModelsKvWriteOutcome::Done(200, _)));
        }
        let n: i64 = node
            .query_row("SELECT COUNT(*) FROM kv", [], |r| r.get(0))
            .unwrap();
        assert_eq!(n, 0);
    }

    #[test]
    fn fallback_respond_blob_tidak_menulis() {
        let (path, node) = temp_db(true);
        node.execute("INSERT INTO kv VALUES('disabledModels', 'p', X'00FF')", [])
            .unwrap();
        let mut writer = ModelsKvWriter::open(&path).unwrap();
        assert!(matches!(
            writer.mutate("disabledModels", "p", |_| ModelsKvDecision::Fallback),
            ModelsKvWriteOutcome::Fallback
        ));
        assert!(matches!(
            writer.mutate("disabledModels", "p", |existing| {
                assert!(matches!(existing, Existing::Unmirrorable));
                ModelsKvDecision::Respond(400, serde_json::json!({"error": "x"}))
            }),
            ModelsKvWriteOutcome::Done(400, _)
        ));
        let n: i64 = node
            .query_row("SELECT COUNT(*) FROM kv", [], |r| r.get(0))
            .unwrap();
        assert_eq!(n, 1);
    }

    #[test]
    fn bukan_wal_db_hilang_kolom_ekstra_ditolak() {
        let (path, _node) = temp_db(false);
        assert!(ModelsKvWriter::open(&path).is_none());
        assert!(ModelsKvWriter::open(Path::new("/tidak/ada/data.sqlite")).is_none());
        let (path, node) = temp_db(true);
        node.execute_batch("ALTER TABLE kv ADD COLUMN extra TEXT")
            .unwrap();
        let mut writer = ModelsKvWriter::open(&path).unwrap();
        assert!(matches!(
            writer.mutate("modelAliases", "a", |_| upsert(
                "modelAliases",
                "a",
                "\"m\""
            )),
            ModelsKvWriteOutcome::Fallback
        ));
        let n: i64 = node
            .query_row("SELECT COUNT(*) FROM kv", [], |r| r.get(0))
            .unwrap();
        assert_eq!(n, 0);
    }

    #[test]
    fn mutate_scope_baca_semua_cap_blob() {
        let (path, node) = temp_db(true);
        node.execute_batch(
            "INSERT INTO kv VALUES('modelAliases', 'p/a', '\"x\"');
             INSERT INTO kv VALUES('modelAliases', 'p/b', '\"y\"');
             INSERT INTO kv VALUES('disabledModels', 'p', '[]');",
        )
        .unwrap();
        let mut writer = ModelsKvWriter::open(&path).unwrap();
        // Seluruh scope terlihat, scope lain tidak.
        let seen = std::cell::RefCell::new(Vec::new());
        let outcome = writer.mutate_scope("modelAliases", 10, |rows| {
            *seen.borrow_mut() = rows.to_vec();
            upsert("modelAliases", "p/c", "\"z\"")
        });
        assert!(matches!(outcome, ModelsKvWriteOutcome::Done(200, _)));
        assert_eq!(seen.borrow().len(), 2);
        // Cap kurang dari jumlah baris = fallback, tanpa tulis.
        assert!(matches!(
            writer.mutate_scope("modelAliases", 2, |_| upsert(
                "modelAliases",
                "p/d",
                "\"w\""
            )),
            ModelsKvWriteOutcome::Fallback
        ));
        // Value BLOB di scope = fallback sebelum decide.
        node.execute(
            "INSERT INTO kv VALUES('modelAliases', 'p/blob', X'00FF')",
            [],
        )
        .unwrap();
        assert!(matches!(
            writer.mutate_scope("modelAliases", 10, |_| panic!("decide tidak dipanggil")),
            ModelsKvWriteOutcome::Fallback
        ));
        let n: i64 = node
            .query_row(
                "SELECT COUNT(*) FROM kv WHERE scope='modelAliases'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(n, 4);
    }
}
