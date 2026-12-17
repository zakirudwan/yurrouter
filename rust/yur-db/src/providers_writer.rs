//! Writer transaksional WAL untuk create
//! providerConnections apikey (batch mutasi API Rust #6,
//! docs/rust-providers-mutation-spec.md).
//!
//! Kontrak sama writer sebelumnya: DB READ_WRITE tanpa
//! CREATE, `journal_mode` wajib `wal` (hanya dibaca),
//! satu transaksi `BEGIN IMMEDIATE`, kolom
//! `providerConnections` persis skema 10 kolom, paling
//! banyak satu INSERT, COMMIT. `Fallback`/`Respond` =
//! rollback tanpa tulis. Error COMMIT ambigu =
//! `Ambiguous`: pemanggil TIDAK boleh fallback ke Node
//! (bisa menggandakan create; retry nama sama dijawab
//! 409 menunjuk baris yang mungkin ter-commit).
//!
//! Cek konflik nama (provider + authType apikey + name,
//! cermin createProviderConnection JS) berjalan di dalam
//! transaksi sebelum keputusan pemanggil, supaya
//! enkripsi (master secret) hanya disentuh sesudah lolos
//! konflik — urutan JS persis. INSERT polos: tabrakan
//! uuid error sebelum commit = fallback aman, bukan
//! menimpa baris yang sudah ada. apiKey tidak pernah
//! masuk writer ini: hanya `data_json` terenkripsi
//! envelope yang melewatinya.

use crate::combos_writer::open_wal_writer;
use crate::nodes_pools_writer::columns_exact;
use rusqlite::{Connection, OptionalExtension, TransactionBehavior};
use serde_json::Value;
use std::path::Path;

/// Baris existing yang konflik nama, bila ada. `id`
/// bukan teks di DB = `Existing::Unmirrorable` (JS
/// mengembalikan existingId apa adanya; bentuk itu
/// fallback Node).
pub enum Existing {
    None,
    Conflict { id: String },
    Unmirrorable,
}

/// Keputusan pemanggil sesudah cek konflik. `status`/
/// `body` respons HTTP persis; body tidak pernah membawa
/// apiKey/envelope.
pub enum ProvidersDecision {
    /// Bentuk/keadaan tidak pasti: rollback, Node menjawab.
    Fallback,
    /// Jawaban deterministik tanpa tulis (400/409 route).
    Respond(u16, Value),
    InsertConnection {
        id: String,
        provider: String,
        name: String,
        priority: i64,
        /// Kolom `data`: JSON terenkripsi envelope connCrypto.
        data_json: String,
        created_at: String,
        updated_at: String,
        status: u16,
        body: Value,
    },
}

pub enum ProvidersWriteOutcome {
    Done(u16, Value),
    Fallback,
    Ambiguous,
}

/// Kolom providerConnections persis schema.js
/// (nama + urutan).
const CONNECTION_COLUMNS: &[&str] = &[
    "id",
    "provider",
    "authType",
    "name",
    "email",
    "priority",
    "isActive",
    "data",
    "createdAt",
    "updatedAt",
];

pub struct ProvidersWriter {
    conn: Connection,
}

impl ProvidersWriter {
    /// Buka writer; None = fallback Node (lihat open_wal_writer).
    pub fn open(path: &Path) -> Option<Self> {
        Some(Self {
            conn: open_wal_writer(path)?,
        })
    }

    /// Satu create dalam transaksi IMMEDIATE. `provider` +
    /// `name` untuk cek konflik persis query JS
    /// (`provider = ? AND authType = 'apikey' AND
    /// name = ?`, tanpa ORDER BY sama seperti JS);
    /// `decide` menerima hasil konflik dan memutuskan
    /// 409 / enkripsi+insert / fallback.
    pub fn mutate(
        &mut self,
        provider: &str,
        name: &str,
        decide: impl FnOnce(Existing) -> ProvidersDecision,
    ) -> ProvidersWriteOutcome {
        let tx = match self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
        {
            Ok(tx) => tx,
            // Lock tidak didapat: belum ada tulis, fallback aman.
            Err(_) => return ProvidersWriteOutcome::Fallback,
        };
        if !columns_exact(&tx, "providerConnections", CONNECTION_COLUMNS) {
            return ProvidersWriteOutcome::Fallback; // drop tx = rollback
        }
        let existing = match tx
            .query_row(
                "SELECT id FROM providerConnections \
                 WHERE provider = ?1 AND authType = 'apikey' AND name = ?2",
                rusqlite::params![provider, name],
                |row| row.get::<_, rusqlite::types::Value>(0),
            )
            .optional()
        {
            Ok(None) => Existing::None,
            Ok(Some(rusqlite::types::Value::Text(id))) => Existing::Conflict { id },
            // Id bukan teks (BLOB/angka/null): existingId JS
            // tidak dicerminkan -> fallback Node.
            Ok(Some(_)) => Existing::Unmirrorable,
            Err(_) => return ProvidersWriteOutcome::Fallback,
        };
        let (params, status, body): (Vec<rusqlite::types::Value>, u16, Value) =
            match decide(existing) {
                ProvidersDecision::Fallback => return ProvidersWriteOutcome::Fallback,
                ProvidersDecision::Respond(status, body) => {
                    return ProvidersWriteOutcome::Done(status, body)
                }
                ProvidersDecision::InsertConnection {
                    id,
                    provider,
                    name,
                    priority,
                    data_json,
                    created_at,
                    updated_at,
                    status,
                    body,
                } => (
                    vec![
                        id.into(),
                        provider.into(),
                        name.into(),
                        priority.into(),
                        data_json.into(),
                        created_at.into(),
                        updated_at.into(),
                    ],
                    status,
                    body,
                ),
            };
        // authType apikey + email null + isActive 1 persis
        // connToRow create JS subset ini.
        let inserted = tx.execute(
            "INSERT INTO providerConnections(id, provider, authType, name, email, \
             priority, isActive, data, createdAt, updatedAt) \
             VALUES(?1, ?2, 'apikey', ?3, NULL, ?4, 1, ?5, ?6, ?7)",
            rusqlite::params_from_iter(params.iter()),
        );
        match inserted {
            Ok(1) => match tx.commit() {
                Ok(()) => ProvidersWriteOutcome::Done(status, body),
                Err(_) => ProvidersWriteOutcome::Ambiguous,
            },
            // Error tulis (mis. tabrakan uuid): rollback
            // lewat drop, belum ter-commit, fallback aman.
            _ => ProvidersWriteOutcome::Fallback,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn temp_db(wal: bool) -> (PathBuf, Connection) {
        let dir = std::env::temp_dir().join(format!(
            "yur-providers-writer-{}-{}",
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
            "CREATE TABLE providerConnections (id TEXT PRIMARY KEY,
             provider TEXT NOT NULL, authType TEXT NOT NULL, name TEXT,
             email TEXT, priority INTEGER, isActive INTEGER DEFAULT 1,
             data TEXT NOT NULL, createdAt TEXT NOT NULL,
             updatedAt TEXT NOT NULL);",
        )
        .unwrap();
        (path, conn)
    }

    fn insert_decision(id: &str) -> ProvidersDecision {
        ProvidersDecision::InsertConnection {
            id: id.into(),
            provider: "anthropic".into(),
            name: "Kunci A".into(),
            priority: 1,
            data_json: "{\"_yurEnc\":{}}".into(),
            created_at: "2026-12-18T00:00:00.000Z".into(),
            updated_at: "2026-12-18T00:00:00.000Z".into(),
            status: 201,
            body: serde_json::json!({"id": id}),
        }
    }

    #[test]
    fn insert_commit_kolom_persis_create_js() {
        let (path, node) = temp_db(true);
        let mut writer = ProvidersWriter::open(&path).expect("wal db");
        assert!(matches!(
            writer.mutate("anthropic", "Kunci A", |existing| {
                assert!(matches!(existing, Existing::None));
                insert_decision("c1")
            }),
            ProvidersWriteOutcome::Done(201, _)
        ));
        let row: Vec<rusqlite::types::Value> = node
            .query_row(
                "SELECT * FROM providerConnections WHERE id = 'c1'",
                [],
                |r| (0..10).map(|i| r.get(i)).collect(),
            )
            .unwrap();
        use rusqlite::types::Value as V;
        assert_eq!(
            row,
            vec![
                V::Text("c1".into()),
                V::Text("anthropic".into()),
                V::Text("apikey".into()),
                V::Text("Kunci A".into()),
                V::Null,
                V::Integer(1),
                V::Integer(1),
                V::Text("{\"_yurEnc\":{}}".into()),
                V::Text("2026-12-18T00:00:00.000Z".into()),
                V::Text("2026-12-18T00:00:00.000Z".into()),
            ]
        );
    }

    #[test]
    fn konflik_nama_provider_auth_saja() {
        let (path, node) = temp_db(true);
        node.execute_batch(
            "INSERT INTO providerConnections VALUES
             ('lama','anthropic','apikey','Kunci A',NULL,1,1,'{}','t','t'),
             ('oauth1','anthropic','oauth','Kunci B',NULL,1,1,'{}','t','t'),
             ('blob1','openai','apikey','Kunci C',NULL,1,1,'{}','t','t');
             UPDATE providerConnections SET id = x'00ff' WHERE id = 'blob1';",
        )
        .unwrap();
        let mut writer = ProvidersWriter::open(&path).unwrap();
        // Nama+provider+apikey sama: konflik id existing.
        assert!(matches!(
            writer.mutate("anthropic", "Kunci A", |existing| match existing {
                Existing::Conflict { id } => {
                    assert_eq!(id, "lama");
                    ProvidersDecision::Respond(409, serde_json::json!({"error": "x"}))
                }
                _ => panic!("harus konflik"),
            }),
            ProvidersWriteOutcome::Done(409, _)
        ));
        // Nama sama authType oauth: bukan konflik apikey.
        assert!(matches!(
            writer.mutate("anthropic", "Kunci B", |existing| {
                assert!(matches!(existing, Existing::None));
                ProvidersDecision::Fallback
            }),
            ProvidersWriteOutcome::Fallback
        ));
        // Id existing BLOB: tidak dicerminkan.
        assert!(matches!(
            writer.mutate("openai", "Kunci C", |existing| {
                assert!(matches!(existing, Existing::Unmirrorable));
                ProvidersDecision::Fallback
            }),
            ProvidersWriteOutcome::Fallback
        ));
        let n: i64 = node
            .query_row("SELECT COUNT(*) FROM providerConnections", [], |r| r.get(0))
            .unwrap();
        assert_eq!(n, 3);
    }

    #[test]
    fn fallback_respond_tabrakan_uuid_tidak_menulis() {
        let (path, node) = temp_db(true);
        let mut writer = ProvidersWriter::open(&path).unwrap();
        assert!(matches!(
            writer.mutate("anthropic", "Kunci A", |_| ProvidersDecision::Fallback),
            ProvidersWriteOutcome::Fallback
        ));
        assert!(matches!(
            writer.mutate("anthropic", "Kunci A", |_| ProvidersDecision::Respond(
                400,
                serde_json::json!({"error": "x"})
            )),
            ProvidersWriteOutcome::Done(400, _)
        ));
        assert!(matches!(
            writer.mutate("anthropic", "Kunci A", |_| insert_decision("c1")),
            ProvidersWriteOutcome::Done(201, _)
        ));
        // Tabrakan uuid: fallback, baris lama utuh.
        assert!(matches!(
            writer.mutate("openai", "Lain", |_| insert_decision("c1")),
            ProvidersWriteOutcome::Fallback
        ));
        let n: i64 = node
            .query_row("SELECT COUNT(*) FROM providerConnections", [], |r| r.get(0))
            .unwrap();
        assert_eq!(n, 1);
    }

    #[test]
    fn bukan_wal_db_hilang_kolom_ekstra_ditolak() {
        let (path, _node) = temp_db(false);
        assert!(ProvidersWriter::open(&path).is_none());
        assert!(ProvidersWriter::open(Path::new("/tidak/ada/data.sqlite")).is_none());
        let (path, node) = temp_db(true);
        node.execute_batch("ALTER TABLE providerConnections ADD COLUMN extra TEXT")
            .unwrap();
        let mut writer = ProvidersWriter::open(&path).unwrap();
        assert!(matches!(
            writer.mutate("anthropic", "Kunci A", |_| insert_decision("c1")),
            ProvidersWriteOutcome::Fallback
        ));
        let n: i64 = node
            .query_row("SELECT COUNT(*) FROM providerConnections", [], |r| r.get(0))
            .unwrap();
        assert_eq!(n, 0);
    }
}
