//! Writer transaksional WAL untuk PATCH settings allowlist
//! (batch mutasi API Rust #2, docs/rust-settings-patch-spec.md).
//!
//! Kontrak sama dengan combos_writer: DB READ_WRITE tanpa
//! CREATE, `journal_mode` wajib `wal`, satu transaksi
//! `BEGIN IMMEDIATE` per mutasi — baris settings id=1 dibaca
//! ulang di dalam transaksi (cermin transaksi
//! settingsRepo.updateSettings, dua PATCH kunci beda bersamaan
//! tidak saling menimpa), keputusan pemanggil atas raw itu,
//! paling banyak satu upsert, COMMIT. `Fallback` = rollback
//! tanpa tulis. Error COMMIT ambigu = `Ambiguous`: pemanggil
//! TIDAK boleh fallback ke Node (bisa menggandakan tulis).

use crate::combos_writer::open_wal_writer;
use rusqlite::{Connection, OptionalExtension, TransactionBehavior};
use serde_json::Value;
use std::path::Path;

/// Raw baris settings id=1 di dalam transaksi.
pub enum SettingsRaw {
    /// Baris hilang: JS current = {} lalu upsert membuat baris.
    Missing,
    /// data TEXT apa adanya (parse/merge keputusan pemanggil).
    Text(String),
    /// data bukan TEXT (BLOB/angka): semantik parseJson/spread
    /// JS tidak dicerminkan — pemanggil fallback Node.
    NonText,
}

/// Keputusan pemanggil atas raw di dalam transaksi.
pub enum SettingsDecision {
    Fallback,
    Write {
        /// JSON raw hasil merge yang disimpan (stringifyJson JS).
        next_json: String,
        status: u16,
        body: Value,
    },
}

pub enum SettingsWriteOutcome {
    Done(u16, Value),
    Fallback,
    Ambiguous,
}

const SETTINGS_COLUMNS: &[&str] = &["id", "data"];

pub struct SettingsWriter {
    conn: Connection,
}

impl SettingsWriter {
    /// Buka writer; None = fallback Node (lihat open_wal_writer).
    pub fn open(path: &Path) -> Option<Self> {
        Some(Self {
            conn: open_wal_writer(path)?,
        })
    }

    /// Satu PATCH dalam transaksi IMMEDIATE. Skema kolom tidak
    /// persis = Fallback sebelum `decide` dipanggil.
    pub fn mutate(
        &mut self,
        decide: impl FnOnce(SettingsRaw) -> SettingsDecision,
    ) -> SettingsWriteOutcome {
        let tx = match self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
        {
            Ok(tx) => tx,
            // Lock tidak didapat: belum ada tulis, fallback aman.
            Err(_) => return SettingsWriteOutcome::Fallback,
        };
        let Some(raw) = read_settings_raw(&tx) else {
            return SettingsWriteOutcome::Fallback; // drop tx = rollback
        };
        let (next_json, status, body) = match decide(raw) {
            SettingsDecision::Fallback => return SettingsWriteOutcome::Fallback,
            SettingsDecision::Write {
                next_json,
                status,
                body,
            } => (next_json, status, body),
        };
        // Upsert persis settingsRepo.updateSettings.
        let changed = tx.execute(
            "INSERT INTO settings(id, data) VALUES(1, ?1) \
             ON CONFLICT(id) DO UPDATE SET data = excluded.data",
            rusqlite::params![next_json],
        );
        match changed {
            Ok(1) => match tx.commit() {
                Ok(()) => SettingsWriteOutcome::Done(status, body),
                Err(_) => SettingsWriteOutcome::Ambiguous,
            },
            _ => SettingsWriteOutcome::Fallback,
        }
    }
}

/// Kolom persis skema + raw baris id=1, atau None (fallback).
fn read_settings_raw(tx: &rusqlite::Transaction<'_>) -> Option<SettingsRaw> {
    let mut stmt = tx.prepare("PRAGMA table_info(settings)").ok()?;
    let cols: Vec<String> = stmt
        .query_map([], |r| r.get::<_, String>(1))
        .ok()?
        .collect::<std::result::Result<_, _>>()
        .ok()?;
    if cols != SETTINGS_COLUMNS {
        return None;
    }
    drop(stmt);
    let row: Option<(String, Option<String>)> = tx
        .query_row(
            "SELECT typeof(data), CASE WHEN typeof(data) = 'text' THEN data END \
             FROM settings WHERE id = 1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .ok()?;
    Some(match row {
        None => SettingsRaw::Missing,
        Some((kind, Some(text))) if kind == "text" => SettingsRaw::Text(text),
        // NULL/BLOB/angka: data TEXT NOT NULL di skema, tapi DB
        // lama/asing bisa longgar — Node yang memutuskan.
        Some(_) => SettingsRaw::NonText,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn temp_db(wal: bool, seed: Option<&str>) -> (PathBuf, Connection) {
        let dir = std::env::temp_dir().join(format!(
            "yur-settings-writer-{}-{}",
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
            "CREATE TABLE settings (id INTEGER PRIMARY KEY CHECK (id = 1), data TEXT NOT NULL);",
        )
        .unwrap();
        if let Some(data) = seed {
            conn.execute("INSERT INTO settings VALUES (1, ?1)", [data])
                .unwrap();
        }
        (path, conn)
    }

    fn write_decision(next: &str) -> impl FnOnce(SettingsRaw) -> SettingsDecision {
        let next = next.to_string();
        move |_raw| SettingsDecision::Write {
            next_json: next,
            status: 200,
            body: serde_json::json!({"ok": true}),
        }
    }

    #[test]
    fn upsert_baris_hilang_dan_commit_terlihat_penulis_lain() {
        let (path, node) = temp_db(true, None);
        let mut writer = SettingsWriter::open(&path).expect("wal db");
        let seen_missing = std::cell::Cell::new(false);
        let outcome = writer.mutate(|raw| {
            seen_missing.set(matches!(raw, SettingsRaw::Missing));
            SettingsDecision::Write {
                next_json: "{\"rtkEnabled\":false}".into(),
                status: 200,
                body: serde_json::json!({}),
            }
        });
        assert!(matches!(outcome, SettingsWriteOutcome::Done(200, _)));
        assert!(seen_missing.get());
        let data: String = node
            .query_row("SELECT data FROM settings WHERE id = 1", [], |r| r.get(0))
            .unwrap();
        assert_eq!(data, "{\"rtkEnabled\":false}");
        // Upsert kedua menimpa baris yang sama, bukan baris baru.
        assert!(matches!(
            writer.mutate(write_decision("{\"a\":1}")),
            SettingsWriteOutcome::Done(200, _)
        ));
        let n: i64 = node
            .query_row("SELECT COUNT(*) FROM settings", [], |r| r.get(0))
            .unwrap();
        assert_eq!(n, 1);
    }

    #[test]
    fn fallback_tidak_menulis_dan_nontext_terlihat() {
        let (path, node) = temp_db(true, Some("{\"a\":1}"));
        let mut writer = SettingsWriter::open(&path).unwrap();
        assert!(matches!(
            writer.mutate(|_| SettingsDecision::Fallback),
            SettingsWriteOutcome::Fallback
        ));
        let data: String = node
            .query_row("SELECT data FROM settings WHERE id = 1", [], |r| r.get(0))
            .unwrap();
        assert_eq!(data, "{\"a\":1}");
        // BLOB di kolom data -> NonText (pemanggil fallback).
        node.execute("UPDATE settings SET data = X'00ff' WHERE id = 1", [])
            .unwrap();
        let seen = std::cell::Cell::new(false);
        let _ = writer.mutate(|raw| {
            seen.set(matches!(raw, SettingsRaw::NonText));
            SettingsDecision::Fallback
        });
        assert!(seen.get());
    }

    #[test]
    fn bukan_wal_db_hilang_kolom_ekstra_ditolak() {
        let (path, _node) = temp_db(false, None);
        assert!(SettingsWriter::open(&path).is_none());
        assert!(SettingsWriter::open(Path::new("/tidak/ada/data.sqlite")).is_none());
        let (path, node) = temp_db(true, Some("{}"));
        node.execute_batch("ALTER TABLE settings ADD COLUMN extra TEXT")
            .unwrap();
        let mut writer = SettingsWriter::open(&path).unwrap();
        assert!(matches!(
            writer.mutate(write_decision("{}")),
            SettingsWriteOutcome::Fallback
        ));
    }
}
