//! Writer transaksional WAL untuk keyTemplates (batch API
//! Rust #15, docs/rust-key-templates-spec.md).
//!
//! Kontrak sama writer sebelumnya: DB READ_WRITE tanpa
//! CREATE, `journal_mode` wajib `wal` (hanya dibaca),
//! satu transaksi `BEGIN IMMEDIATE`, kolom keyTemplates
//! persis schema.js, nol trigger, indeks UNIQUE nama
//! terverifikasi (tanpa itu 409 duplikat JS tidak
//! tercerminkan), paling banyak satu INSERT/UPDATE/
//! DELETE, COMMIT. `Fallback`/`Respond` = rollback tanpa
//! tulis. Error COMMIT ambigu = `Ambiguous`: pemanggil
//! TIDAK boleh fallback ke Node.
//!
//! Baris yang namanya cocok lookup pemanggil dibaca di
//! dalam transaksi (target PUT/DELETE + cek duplikat
//! POST/rename) dan diserahkan ke keputusan pemanggil.
//! BLOB/integer raksasa/REAL non-finite di baris cocok =
//! fallback sebelum keputusan. Cek in-use DELETE hanya
//! menghitung `apiKeys.keyTemplate` (secret/kuota key
//! tidak di-SELECT).

use crate::combos_writer::open_wal_writer;
use crate::nodes_pools_writer::columns_exact;
use rusqlite::{Connection, TransactionBehavior};
use serde_json::Value;
use std::path::Path;

/// Keadaan terkunci untuk keputusan pemanggil.
pub struct TemplateState {
    /// Baris keyTemplates yang namanya ada di lookup
    /// (objek kolom->nilai JSON, urutan DB).
    pub matches: Vec<Value>,
    /// Jumlah apiKeys.keyTemplate = lookup pertama;
    /// hanya dihitung bila pemanggil meminta (DELETE),
    /// selain itu 0.
    pub in_use_count: i64,
}

/// Keputusan pemanggil atas keadaan terkunci.
/// `status`/`body` respons HTTP persis route JS.
pub enum TemplateDecision {
    /// Bentuk/keadaan tidak pasti: rollback, Node menjawab.
    Fallback,
    /// Jawaban deterministik tanpa tulis (400/404/409).
    Respond(u16, Value),
    Insert {
        id: String,
        name: String,
        rules_json: String,
        created_at: String,
        updated_at: String,
        status: u16,
        body: Value,
    },
    Update {
        id: String,
        name: String,
        rules_json: String,
        updated_at: String,
        status: u16,
        body: Value,
    },
    Delete {
        id: String,
        status: u16,
        body: Value,
    },
}

pub enum TemplateWriteOutcome {
    Done(u16, Value),
    Fallback,
    Ambiguous,
}

/// Kolom keyTemplates persis schema.js (nama + urutan).
const TEMPLATE_COLUMNS: &[&str] = &["id", "name", "rules", "createdAt", "updatedAt"];

pub struct TemplateWriter {
    conn: Connection,
}

impl TemplateWriter {
    /// Buka writer; None = fallback Node (lihat open_wal_writer).
    pub fn open(path: &Path) -> Option<Self> {
        Some(Self {
            conn: open_wal_writer(path)?,
        })
    }

    /// Satu mutasi keyTemplates dalam transaksi IMMEDIATE.
    /// `lookup_names` = nama target (+ nama baru rename
    /// PUT bila ada); `need_in_use` hanya DELETE.
    pub fn mutate(
        &mut self,
        lookup_names: &[String],
        need_in_use: bool,
        decide: impl FnOnce(&TemplateState) -> TemplateDecision,
    ) -> TemplateWriteOutcome {
        let tx = match self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
        {
            Ok(tx) => tx,
            Err(_) => return TemplateWriteOutcome::Fallback,
        };
        if !columns_exact(&tx, "keyTemplates", TEMPLATE_COLUMNS)
            || !no_triggers(&tx, "keyTemplates")
            || !has_unique_name_index(&tx)
        {
            return TemplateWriteOutcome::Fallback;
        }
        let Some(matches) = read_matches(&tx, lookup_names) else {
            return TemplateWriteOutcome::Fallback;
        };
        let in_use_count = if need_in_use {
            match count_in_use(&tx, lookup_names.first().map(String::as_str).unwrap_or("")) {
                Some(n) => n,
                None => return TemplateWriteOutcome::Fallback,
            }
        } else {
            0
        };
        let state = TemplateState {
            matches,
            in_use_count,
        };
        let (sql, params, status, body): (&str, Vec<rusqlite::types::Value>, u16, Value) =
            match decide(&state) {
                TemplateDecision::Fallback => return TemplateWriteOutcome::Fallback,
                TemplateDecision::Respond(status, body) => {
                    return TemplateWriteOutcome::Done(status, body)
                }
                TemplateDecision::Insert {
                    id,
                    name,
                    rules_json,
                    created_at,
                    updated_at,
                    status,
                    body,
                } => (
                    "INSERT INTO keyTemplates(id, name, rules, createdAt, updatedAt) \
                     VALUES(?1, ?2, ?3, ?4, ?5)",
                    vec![
                        id.into(),
                        name.into(),
                        rules_json.into(),
                        created_at.into(),
                        updated_at.into(),
                    ],
                    status,
                    body,
                ),
                TemplateDecision::Update {
                    id,
                    name,
                    rules_json,
                    updated_at,
                    status,
                    body,
                } => (
                    "UPDATE keyTemplates SET name = ?1, rules = ?2, \
                     updatedAt = ?3 WHERE id = ?4",
                    vec![name.into(), rules_json.into(), updated_at.into(), id.into()],
                    status,
                    body,
                ),
                TemplateDecision::Delete { id, status, body } => (
                    "DELETE FROM keyTemplates WHERE id = ?1",
                    vec![id.into()],
                    status,
                    body,
                ),
            };
        match tx.execute(sql, rusqlite::params_from_iter(params.iter())) {
            Ok(1) => match tx.commit() {
                Ok(()) => TemplateWriteOutcome::Done(status, body),
                Err(_) => TemplateWriteOutcome::Ambiguous,
            },
            // 0/>1 baris atau error tulis sebelum commit:
            // rollback lewat drop, fallback aman.
            _ => TemplateWriteOutcome::Fallback,
        }
    }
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

/// Indeks UNIQUE satu kolom `name` (bukan parsial):
/// tanpanya insert duplikat JS bisa sukses, jadi 409
/// deterministik Rust akan berbohong -> fallback.
fn has_unique_name_index(tx: &rusqlite::Transaction<'_>) -> bool {
    let Ok(mut stmt) = tx.prepare("PRAGMA index_list(keyTemplates)") else {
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
        if cols == ["name"] {
            return true;
        }
    }
    false
}

/// Baris cocok lookup, checked: BLOB/integer raksasa/
/// REAL non-finite = None (fallback).
fn read_matches(tx: &rusqlite::Transaction<'_>, names: &[String]) -> Option<Vec<Value>> {
    if names.is_empty() {
        return Some(Vec::new());
    }
    let placeholders = vec!["?"; names.len()].join(", ");
    let sql = format!(
        "SELECT id, name, rules, createdAt, updatedAt FROM keyTemplates \
         WHERE name IN ({placeholders})"
    );
    let mut stmt = tx.prepare(&sql).ok()?;
    let rows = stmt
        .query_map(rusqlite::params_from_iter(names.iter()), |row| {
            let mut obj = serde_json::Map::new();
            let mut bad = false;
            for (i, col) in TEMPLATE_COLUMNS.iter().enumerate() {
                let v: rusqlite::types::Value = row.get(i)?;
                match &v {
                    rusqlite::types::Value::Blob(_) => bad = true,
                    rusqlite::types::Value::Integer(n)
                        if n.unsigned_abs() > 9_007_199_254_740_991 =>
                    {
                        bad = true;
                    }
                    rusqlite::types::Value::Real(f) if !f.is_finite() => bad = true,
                    _ => {}
                }
                obj.insert((*col).to_string(), crate::sql_value_to_json(v));
            }
            Ok((bad, Value::Object(obj)))
        })
        .ok()?;
    let mut out = Vec::new();
    for row in rows {
        let (bad, value) = row.ok()?;
        if bad {
            return None;
        }
        out.push(value);
    }
    Some(out)
}

/// Hitung key yang memakai templat; hanya kolom
/// keyTemplate yang disentuh. Tabel/kolom hilang = None.
fn count_in_use(tx: &rusqlite::Transaction<'_>, name: &str) -> Option<i64> {
    tx.query_row(
        "SELECT COUNT(*) FROM apiKeys WHERE keyTemplate = ?1",
        [name],
        |r| r.get(0),
    )
    .ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn temp_db(wal: bool) -> (PathBuf, Connection) {
        let dir = std::env::temp_dir().join(format!(
            "yur-templates-writer-{}-{}",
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
            "CREATE TABLE keyTemplates (id TEXT PRIMARY KEY, name TEXT UNIQUE NOT NULL,
             rules TEXT, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL);
             CREATE TABLE apiKeys (id TEXT PRIMARY KEY, keyTemplate TEXT);
             INSERT INTO keyTemplates VALUES ('t1','alpha','{}','c','u');",
        )
        .unwrap();
        (path, conn)
    }

    fn insert(name: &str) -> TemplateDecision {
        TemplateDecision::Insert {
            id: format!("id-{name}"),
            name: name.into(),
            rules_json: "{}".into(),
            created_at: "c".into(),
            updated_at: "u".into(),
            status: 201,
            body: serde_json::json!({"template": {"name": name}}),
        }
    }

    #[test]
    fn insert_update_delete_dan_state_terkunci() {
        let (path, node) = temp_db(true);
        node.execute("INSERT INTO apiKeys VALUES ('k1', 'alpha')", [])
            .unwrap();
        let mut writer = TemplateWriter::open(&path).expect("wal db");
        // State: match alpha + in-use terhitung.
        let seen = std::cell::RefCell::new((0usize, 0i64));
        let outcome = writer.mutate(&["alpha".into()], true, |state| {
            *seen.borrow_mut() = (state.matches.len(), state.in_use_count);
            TemplateDecision::Respond(409, serde_json::json!({"error": "x"}))
        });
        assert!(matches!(outcome, TemplateWriteOutcome::Done(409, _)));
        assert_eq!(*seen.borrow(), (1, 1));
        // Insert terlihat koneksi Node yang tetap hidup.
        assert!(matches!(
            writer.mutate(&["beta".into()], false, |state| {
                assert!(state.matches.is_empty());
                insert("beta")
            }),
            TemplateWriteOutcome::Done(201, _)
        ));
        let n: i64 = node
            .query_row("SELECT COUNT(*) FROM keyTemplates", [], |r| r.get(0))
            .unwrap();
        assert_eq!(n, 2);
        // Update + delete by id.
        assert!(matches!(
            writer.mutate(&["beta".into()], false, |_| TemplateDecision::Update {
                id: "id-beta".into(),
                name: "gamma".into(),
                rules_json: "{\"maxPower\":3}".into(),
                updated_at: "u2".into(),
                status: 200,
                body: serde_json::json!({}),
            }),
            TemplateWriteOutcome::Done(200, _)
        ));
        assert!(matches!(
            writer.mutate(&["gamma".into()], false, |_| TemplateDecision::Delete {
                id: "id-beta".into(),
                status: 200,
                body: serde_json::json!({"message": "Templat dihapus"}),
            }),
            TemplateWriteOutcome::Done(200, _)
        ));
        let n: i64 = node
            .query_row("SELECT COUNT(*) FROM keyTemplates", [], |r| r.get(0))
            .unwrap();
        assert_eq!(n, 1);
    }

    #[test]
    fn fallback_respond_blob_tidak_menulis() {
        let (path, node) = temp_db(true);
        node.execute(
            "INSERT INTO keyTemplates VALUES ('t2','blob',X'00ff','c','u')",
            [],
        )
        .unwrap();
        let mut writer = TemplateWriter::open(&path).unwrap();
        // Baris cocok BLOB: keputusan tidak dipanggil.
        assert!(matches!(
            writer.mutate(&["blob".into()], false, |_| insert("blob")),
            TemplateWriteOutcome::Fallback
        ));
        assert!(matches!(
            writer.mutate(&["alpha".into()], false, |_| TemplateDecision::Fallback),
            TemplateWriteOutcome::Fallback
        ));
        let n: i64 = node
            .query_row("SELECT COUNT(*) FROM keyTemplates", [], |r| r.get(0))
            .unwrap();
        assert_eq!(n, 2);
    }

    #[test]
    fn bukan_wal_trigger_kolom_ekstra_tanpa_unique_ditolak() {
        let (path, _node) = temp_db(false);
        assert!(TemplateWriter::open(&path).is_none());
        assert!(TemplateWriter::open(Path::new("/tidak/ada/data.sqlite")).is_none());

        let (path, node) = temp_db(true);
        node.execute_batch("CREATE TRIGGER trg AFTER INSERT ON keyTemplates BEGIN SELECT 1; END;")
            .unwrap();
        let mut writer = TemplateWriter::open(&path).unwrap();
        assert!(matches!(
            writer.mutate(&["beta".into()], false, |_| insert("beta")),
            TemplateWriteOutcome::Fallback
        ));
        node.execute_batch("DROP TRIGGER trg; ALTER TABLE keyTemplates ADD COLUMN extra TEXT;")
            .unwrap();
        assert!(matches!(
            writer.mutate(&["beta".into()], false, |_| insert("beta")),
            TemplateWriteOutcome::Fallback
        ));

        // Tanpa UNIQUE nama: 409 tidak tercerminkan.
        let (path, node) = temp_db(true);
        node.execute_batch(
            "ALTER TABLE keyTemplates RENAME TO kt_bak;
             CREATE TABLE keyTemplates (id TEXT PRIMARY KEY, name TEXT NOT NULL,
             rules TEXT, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL);",
        )
        .unwrap();
        let mut writer = TemplateWriter::open(&path).unwrap();
        assert!(matches!(
            writer.mutate(&["beta".into()], false, |_| insert("beta")),
            TemplateWriteOutcome::Fallback
        ));
    }
}
