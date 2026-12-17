//! Writer transaksional WAL untuk mutasi combos (batch mutasi API
//! Rust #1, docs/rust-api-mutation-batch1-spec.md).
//!
//! Satu-satunya jalur tulis Rust ke DB YurRouter. Kontraknya:
//! - DB dibuka READ_WRITE tanpa CREATE (Rust tidak membuat DB;
//!   migrasi tetap milik Node) dan `journal_mode` wajib sudah
//!   `wal` — Rust tidak mengubah mode jurnal, DB bukan WAL jatuh
//!   ke Node yang menyetelnya saat membuka.
//! - Satu mutasi = satu transaksi `BEGIN IMMEDIATE`: baris combos
//!   dibaca ulang di dalam transaksi, keputusan (validasi +
//!   respons) dibuat pemanggil atas keadaan terkunci itu, lalu
//!   paling banyak satu INSERT/UPDATE/DELETE dan COMMIT.
//! - Keputusan `Fallback`/`Respond` = rollback, tidak ada tulis.
//!   Error sebelum COMMIT yang rollback-nya pasti juga
//!   `Fallback`. Error COMMIT ambigu = `Ambiguous`: pemanggil
//!   TIDAK boleh fallback ke Node (bisa menggandakan mutasi).

use rusqlite::{Connection, OpenFlags, TransactionBehavior};
use serde_json::Value;
use std::path::Path;

/// Keputusan pemanggil atas baris combos di dalam transaksi.
/// `status`/`body` adalah respons HTTP persis yang akan dikirim.
pub enum ComboDecision {
    /// Bentuk/keadaan tidak pasti: rollback, Node yang menjawab.
    Fallback,
    /// Jawaban deterministik tanpa tulis (400/404/409/500 route).
    Respond(u16, Value),
    Insert {
        id: String,
        name: String,
        kind: Option<String>,
        models_json: String,
        created_at: String,
        updated_at: String,
        status: u16,
        body: Value,
    },
    Update {
        id: String,
        name: String,
        kind: Option<String>,
        models_json: String,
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

pub enum ComboWriteOutcome {
    /// Respons final (sudah commit bila ada tulis).
    Done(u16, Value),
    /// Belum ada tulis yang ter-commit: aman fallback Node.
    Fallback,
    /// COMMIT gagal ambigu: mungkin sudah ter-commit. Jangan
    /// fallback; pemanggil menjawab 500 generik route.
    Ambiguous,
}

const COMBO_COLUMNS: &[&str] = &["id", "name", "kind", "models", "createdAt", "updatedAt"];

pub struct ComboWriter {
    conn: Connection,
}

/// Buka koneksi writer WAL bersama (combos + settings): None =
/// fallback Node (DB hilang, bukan WAL, PRAGMA gagal). Tidak
/// pernah membuat file DB baru; journal_mode hanya DIBACA.
pub(crate) fn open_wal_writer(path: &Path) -> Option<Connection> {
    let conn = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .ok()?;
    // PRAGMA per-koneksi cermin schema.js PRAGMA_SQL, kecuali
    // journal_mode yang hanya DIBACA di bawah.
    conn.execute_batch(
        "PRAGMA synchronous = NORMAL;
         PRAGMA temp_store = MEMORY;
         PRAGMA mmap_size = 30000000;
         PRAGMA cache_size = -64000;
         PRAGMA foreign_keys = ON;
         PRAGMA busy_timeout = 5000;",
    )
    .ok()?;
    let journal: String = conn
        .query_row("PRAGMA journal_mode", [], |r| r.get(0))
        .ok()?;
    if journal != "wal" {
        return None;
    }
    Some(conn)
}

impl ComboWriter {
    /// Buka writer; None = fallback Node (lihat open_wal_writer).
    pub fn open(path: &Path) -> Option<Self> {
        Some(Self {
            conn: open_wal_writer(path)?,
        })
    }

    /// Jalankan satu mutasi combos dalam transaksi IMMEDIATE.
    /// `decide` menerima baris mentah urut createdAt ASC (cermin
    /// getCombos) sebagai objek JSON kolom->nilai; baris dengan
    /// tipe tak tercerminkan (BLOB, id/name/models/timestamp
    /// bukan TEXT, kind bukan TEXT/NULL) atau skema kolom tidak
    /// persis membuat outcome Fallback sebelum `decide` dipanggil.
    pub fn mutate(&mut self, decide: impl FnOnce(&[Value]) -> ComboDecision) -> ComboWriteOutcome {
        let tx = match self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
        {
            Ok(tx) => tx,
            // Lock tidak didapat (busy_timeout habis) / DB sibuk:
            // belum ada tulis, fallback Node aman.
            Err(_) => return ComboWriteOutcome::Fallback,
        };
        let rows = match read_combo_rows(&tx) {
            Some(rows) => rows,
            None => return ComboWriteOutcome::Fallback, // drop tx = rollback
        };
        let (sql, params, status, body): (&str, Vec<rusqlite::types::Value>, u16, Value) =
            match decide(&rows) {
                ComboDecision::Fallback => return ComboWriteOutcome::Fallback,
                ComboDecision::Respond(status, body) => {
                    return ComboWriteOutcome::Done(status, body)
                }
                ComboDecision::Insert {
                    id,
                    name,
                    kind,
                    models_json,
                    created_at,
                    updated_at,
                    status,
                    body,
                } => (
                    "INSERT INTO combos(id, name, kind, models, createdAt, updatedAt) \
                     VALUES(?1, ?2, ?3, ?4, ?5, ?6)",
                    vec![
                        id.into(),
                        name.into(),
                        kind.into(),
                        models_json.into(),
                        created_at.into(),
                        updated_at.into(),
                    ],
                    status,
                    body,
                ),
                ComboDecision::Update {
                    id,
                    name,
                    kind,
                    models_json,
                    updated_at,
                    status,
                    body,
                } => (
                    "UPDATE combos SET name = ?1, kind = ?2, models = ?3, \
                     updatedAt = ?4 WHERE id = ?5",
                    vec![
                        name.into(),
                        kind.into(),
                        models_json.into(),
                        updated_at.into(),
                        id.into(),
                    ],
                    status,
                    body,
                ),
                ComboDecision::Delete { id, status, body } => (
                    "DELETE FROM combos WHERE id = ?1",
                    vec![id.into()],
                    status,
                    body,
                ),
            };
        let changed = tx.execute(sql, rusqlite::params_from_iter(params.iter()));
        match changed {
            Ok(1) => match tx.commit() {
                Ok(()) => ComboWriteOutcome::Done(status, body),
                Err(_) => ComboWriteOutcome::Ambiguous,
            },
            // 0 baris (keadaan berubah di luar dugaan) atau error
            // tulis (mis. UNIQUE dari penulis lain yang lolos di
            // celah yang tidak ada di bawah IMMEDIATE): rollback
            // lewat drop, belum ter-commit, fallback aman.
            _ => ComboWriteOutcome::Fallback,
        }
    }
}

/// Kolom persis skema + baris bertipe tercerminkan, atau None.
fn read_combo_rows(tx: &rusqlite::Transaction<'_>) -> Option<Vec<Value>> {
    let mut stmt = tx.prepare("PRAGMA table_info(combos)").ok()?;
    let cols: Vec<String> = stmt
        .query_map([], |r| r.get::<_, String>(1))
        .ok()?
        .collect::<std::result::Result<_, _>>()
        .ok()?;
    if cols != COMBO_COLUMNS {
        return None;
    }
    drop(stmt);
    let mut stmt = tx
        .prepare(
            "SELECT id, name, kind, models, createdAt, updatedAt \
             FROM combos ORDER BY createdAt ASC",
        )
        .ok()?;
    let rows = stmt
        .query_map([], |row| {
            let mut obj = serde_json::Map::new();
            for (i, col) in COMBO_COLUMNS.iter().enumerate() {
                let v: rusqlite::types::Value = row.get(i)?;
                obj.insert((*col).to_string(), crate::sql_value_to_json(v));
            }
            Ok(Value::Object(obj))
        })
        .ok()?;
    let rows: Vec<Value> = rows.collect::<std::result::Result<_, _>>().ok()?;
    // Tipe yang tidak dicerminkan sql_value_to_json apa adanya
    // (BLOB -> null, INTEGER/REAL di kolom teks) = fallback.
    // kind boleh NULL; kolom lain wajib TEXT (skema NOT NULL,
    // tapi DB lama/asing bisa saja longgar).
    for row in &rows {
        for col in ["id", "name", "models", "createdAt", "updatedAt"] {
            if !row.get(col).is_some_and(|v| v.is_string()) {
                return None;
            }
        }
        if !matches!(row.get("kind"), Some(Value::Null) | Some(Value::String(_))) {
            return None;
        }
    }
    Some(rows)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn temp_db(wal: bool) -> (PathBuf, Connection) {
        let dir = std::env::temp_dir().join(format!(
            "yur-combos-writer-{}-{}",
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
            "CREATE TABLE combos (id TEXT PRIMARY KEY, name TEXT UNIQUE NOT NULL,
             kind TEXT, models TEXT NOT NULL, createdAt TEXT NOT NULL,
             updatedAt TEXT NOT NULL);
             INSERT INTO combos VALUES ('c1','satu',NULL,'[\"m1\"]','2026-12-17T01:00:00.000Z','2026-12-17T01:00:00.000Z');",
        )
        .unwrap();
        (path, conn)
    }

    fn insert_decision(rows: &[Value]) -> ComboDecision {
        assert_eq!(rows.len(), 1);
        ComboDecision::Insert {
            id: "c2".into(),
            name: "dua".into(),
            kind: None,
            models_json: "[\"m2\"]".into(),
            created_at: "2026-12-18T00:00:00.000Z".into(),
            updated_at: "2026-12-18T00:00:00.000Z".into(),
            status: 201,
            body: serde_json::json!({"id": "c2"}),
        }
    }

    #[test]
    fn insert_commit_terlihat_penulis_lain() {
        let (path, node) = temp_db(true);
        let mut writer = ComboWriter::open(&path).expect("wal db");
        match writer.mutate(insert_decision) {
            ComboWriteOutcome::Done(201, _) => {}
            _ => panic!("harus Done 201"),
        }
        // Koneksi "Node" yang tetap hidup melihat commit lewat WAL.
        let n: i64 = node
            .query_row("SELECT COUNT(*) FROM combos", [], |r| r.get(0))
            .unwrap();
        assert_eq!(n, 2);
    }

    #[test]
    fn fallback_dan_respond_tidak_menulis() {
        let (path, node) = temp_db(true);
        let mut writer = ComboWriter::open(&path).unwrap();
        assert!(matches!(
            writer.mutate(|_| ComboDecision::Fallback),
            ComboWriteOutcome::Fallback
        ));
        assert!(matches!(
            writer.mutate(|_| ComboDecision::Respond(400, serde_json::json!({"error": "x"}))),
            ComboWriteOutcome::Done(400, _)
        ));
        let n: i64 = node
            .query_row("SELECT COUNT(*) FROM combos", [], |r| r.get(0))
            .unwrap();
        assert_eq!(n, 1);
    }

    #[test]
    fn bukan_wal_dan_db_hilang_ditolak() {
        let (path, _node) = temp_db(false);
        assert!(ComboWriter::open(&path).is_none());
        assert!(ComboWriter::open(Path::new("/tidak/ada/data.sqlite")).is_none());
    }

    #[test]
    fn blob_dan_kolom_ekstra_fallback() {
        let (path, node) = temp_db(true);
        node.execute(
            "INSERT INTO combos VALUES ('c9','blob',NULL,X'00ff','2026-12-17T02:00:00.000Z','2026-12-17T02:00:00.000Z')",
            [],
        )
        .unwrap();
        let mut writer = ComboWriter::open(&path).unwrap();
        assert!(matches!(
            writer.mutate(insert_decision),
            ComboWriteOutcome::Fallback
        ));
        node.execute("DELETE FROM combos WHERE id='c9'", [])
            .unwrap();
        node.execute_batch("ALTER TABLE combos ADD COLUMN extra TEXT")
            .unwrap();
        assert!(matches!(
            writer.mutate(insert_decision),
            ComboWriteOutcome::Fallback
        ));
    }
}
