//! Writer transaksional WAL untuk create
//! providerConnections apikey (batch mutasi API Rust #6,
//! docs/rust-providers-mutation-spec.md) + PUT
//! isActive/priority/name / DELETE per id (batch API
//! Rust #12 + #17, docs/rust-providers-put-delete-spec.md
//! + docs/rust-providers-priority-name-spec.md).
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
use crate::SqlScalar;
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
    /// PUT subset {isActive?, priority?, name?} batch
    /// #12+#17: UPDATE hanya kolom patch yang ada +
    /// `updatedAt`, lalu UPDATE `priority` entri reorder
    /// (boleh memuat target + sibling; kosong bila tanpa
    /// priority/provider NULL/sudah urut). Kolom `data`
    /// (envelope) tidak disentuh. `name`: None = absen,
    /// Some(None) = null, Some(Some(s)) = teks verbatim.
    /// `priority` = nilai diminta (respons); nilai DB
    /// akhir target ditentukan reorder bila ada entri
    /// untuk target, selain itu nilai diminta verbatim.
    UpdatePatch {
        id: String,
        name: Option<Option<String>>,
        priority: Option<i64>,
        active: Option<bool>,
        reorder: Vec<(String, i64)>,
        updated_at: String,
        status: u16,
        body: Value,
    },
    /// DELETE batch #12: satu DELETE + UPDATE priority
    /// sibling hasil reorderInTx JS (id, priority baru).
    /// Writer memvalidasi id sibling dikenal + target
    /// 1..N unik sebelum menulis apa pun.
    DeleteConnection {
        id: String,
        reorder: Vec<(String, i64)>,
        status: u16,
        body: Value,
    },
}

/// Baris providerConnections untuk keputusan PUT/DELETE
/// batch #12, dibaca di dalam transaksi. Untuk DELETE
/// kolom `data` tidak di-SELECT (placeholder Null di
/// sini); untuk PUT `data` ciphertext dibaca pemanggil
/// untuk dekripsi respons/state kanonis.
pub struct ConnectionRow {
    cols: Vec<(&'static str, SqlScalar)>,
}

impl ConnectionRow {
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

/// Sibling se-provider untuk reorder DELETE batch #12:
/// hanya id/priority/updatedAt, kolom `data` sibling
/// tidak pernah di-SELECT.
pub struct SiblingRow {
    pub id: SqlScalar,
    pub priority: SqlScalar,
    pub updated_at: SqlScalar,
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
                // Keputusan PUT/DELETE bukan untuk jalur create.
                _ => return ProvidersWriteOutcome::Fallback,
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

    /// Satu PUT patch / DELETE per id dalam transaksi
    /// IMMEDIATE (batch #12+#17). Baris target dibaca
    /// ulang terkunci (`want_data` hanya untuk PUT:
    /// DELETE tidak men-SELECT kolom `data` target maupun
    /// sibling); sibling se-provider (id beda, urutan
    /// rowid persis urutan SELECT JS) dibaca hanya
    /// id/priority/updatedAt. Keputusan pemanggil atas
    /// baris+sibling itu; paling banyak satu UPDATE kolom
    /// patch lalu UPDATE priority reorder, atau satu
    /// DELETE lalu UPDATE priority reorder.
    /// Skema kolom tidak persis, trigger di
    /// providerConnections (tulis Rust vs JS bisa memicu
    /// berbeda), atau id duplikat = Fallback sebelum
    /// tulis.
    pub fn mutate_id(
        &mut self,
        id: &str,
        want_data: bool,
        decide: impl FnOnce(Option<&ConnectionRow>, &[SiblingRow]) -> ProvidersDecision,
    ) -> ProvidersWriteOutcome {
        let tx = match self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
        {
            Ok(tx) => tx,
            Err(_) => return ProvidersWriteOutcome::Fallback,
        };
        if !columns_exact(&tx, "providerConnections", CONNECTION_COLUMNS) {
            return ProvidersWriteOutcome::Fallback;
        }
        let triggers: Result<i64, _> = tx.query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'trigger' \
             AND tbl_name = 'providerConnections'",
            [],
            |r| r.get(0),
        );
        if triggers != Ok(0) {
            return ProvidersWriteOutcome::Fallback;
        }
        let select_cols: &[&str] = if want_data {
            CONNECTION_COLUMNS
        } else {
            // Tanpa `data`: placeholder Null disisipkan di
            // posisi kolomnya supaya get("data") jujur Null.
            &[
                "id",
                "provider",
                "authType",
                "name",
                "email",
                "priority",
                "isActive",
                "createdAt",
                "updatedAt",
            ]
        };
        let select = format!(
            "SELECT {} FROM providerConnections WHERE id = ?1",
            select_cols.join(", ")
        );
        let rows: Option<Vec<ConnectionRow>> = tx.prepare(&select).ok().and_then(|mut stmt| {
            stmt.query_map([id], |row| {
                let mut cols = Vec::with_capacity(CONNECTION_COLUMNS.len());
                for (i, name) in select_cols.iter().enumerate() {
                    if !want_data && *name == "createdAt" {
                        cols.push(("data", SqlScalar::Null));
                    }
                    let v: rusqlite::types::Value = row.get(i)?;
                    cols.push((*name, SqlScalar::from_sql(v)));
                }
                Ok(ConnectionRow { cols })
            })
            .ok()
            .and_then(|rows| rows.collect::<Result<Vec<_>, _>>().ok())
        });
        let Some(rows) = rows else {
            return ProvidersWriteOutcome::Fallback;
        };
        if rows.len() > 1 {
            // Skema tanpa PK + id duplikat: JS update/delete
            // menyentuh semua duplikat, Rust tidak meniru.
            return ProvidersWriteOutcome::Fallback;
        }
        // Sibling hanya bila target ada + provider teks
        // (provider NULL: reorder JS WHERE provider = NULL
        // tidak menyentuh siapa pun; provider bukan teks
        // diputuskan fallback oleh pemanggil).
        let siblings: Vec<SiblingRow> = match rows.first().map(|r| r.get("provider")) {
            Some(SqlScalar::Text(provider)) => {
                let provider = provider.clone();
                let found: Option<Vec<SiblingRow>> = tx
                    .prepare(
                        "SELECT id, priority, updatedAt FROM providerConnections \
                         WHERE provider = ?1 AND id <> ?2 ORDER BY rowid",
                    )
                    .ok()
                    .and_then(|mut stmt| {
                        stmt.query_map(rusqlite::params![provider, id], |row| {
                            Ok(SiblingRow {
                                id: SqlScalar::from_sql(row.get::<_, rusqlite::types::Value>(0)?),
                                priority: SqlScalar::from_sql(
                                    row.get::<_, rusqlite::types::Value>(1)?,
                                ),
                                updated_at: SqlScalar::from_sql(
                                    row.get::<_, rusqlite::types::Value>(2)?,
                                ),
                            })
                        })
                        .ok()
                        .and_then(|rows| rows.collect::<Result<Vec<_>, _>>().ok())
                    });
                match found {
                    Some(siblings) => siblings,
                    None => return ProvidersWriteOutcome::Fallback,
                }
            }
            _ => Vec::new(),
        };
        let commit = |tx: rusqlite::Transaction<'_>, status: u16, body: Value| match tx.commit() {
            Ok(()) => ProvidersWriteOutcome::Done(status, body),
            Err(_) => ProvidersWriteOutcome::Ambiguous,
        };
        match decide(rows.first(), &siblings) {
            ProvidersDecision::Fallback => ProvidersWriteOutcome::Fallback,
            ProvidersDecision::Respond(status, body) => ProvidersWriteOutcome::Done(status, body),
            ProvidersDecision::UpdatePatch {
                id: decision_id,
                name,
                priority,
                active,
                reorder,
                updated_at,
                status,
                body,
            } => {
                if decision_id != id || rows.is_empty() {
                    return ProvidersWriteOutcome::Fallback;
                }
                // Validasi reorder sebelum menulis apa pun:
                // id dikenal (target atau sibling teks) +
                // unik, target 1..=ukuran pool (sibling+1)
                // unik (reorderInTx JS menomori 1..N pool
                // termasuk target).
                let pool = siblings.len() as i64 + 1;
                let mut seen_ids: Vec<&str> = Vec::new();
                let mut seen_targets: Vec<i64> = Vec::new();
                for (reorder_id, target) in &reorder {
                    let known = reorder_id == id
                        || siblings
                            .iter()
                            .any(|s| matches!(&s.id, SqlScalar::Text(t) if t == reorder_id));
                    if !known
                        || seen_ids.contains(&reorder_id.as_str())
                        || *target < 1
                        || *target > pool
                        || seen_targets.contains(target)
                    {
                        return ProvidersWriteOutcome::Fallback;
                    }
                    seen_ids.push(reorder_id.as_str());
                    seen_targets.push(*target);
                }
                // Satu UPDATE target: hanya kolom patch yang
                // ada + updatedAt; `data` tidak disentuh.
                // Nama kolom dari daftar tetap di sini,
                // nilai selalu parameter terikat.
                let mut sets: Vec<&str> = Vec::new();
                let mut params: Vec<rusqlite::types::Value> = Vec::new();
                if let Some(name) = name {
                    sets.push("name = ?");
                    params.push(match name {
                        Some(text) => text.into(),
                        None => rusqlite::types::Value::Null,
                    });
                }
                if let Some(priority) = priority {
                    sets.push("priority = ?");
                    params.push(priority.into());
                }
                if let Some(active) = active {
                    sets.push("isActive = ?");
                    params.push((if active { 1 } else { 0 }).into());
                }
                sets.push("updatedAt = ?");
                params.push(updated_at.into());
                params.push(id.to_string().into());
                let sql = format!(
                    "UPDATE providerConnections SET {} WHERE id = ?",
                    sets.join(", ")
                );
                if tx.execute(&sql, rusqlite::params_from_iter(params.iter())) != Ok(1) {
                    return ProvidersWriteOutcome::Fallback;
                }
                for (reorder_id, target) in &reorder {
                    let updated = tx.execute(
                        "UPDATE providerConnections SET priority = ?1 WHERE id = ?2",
                        rusqlite::params![target, reorder_id],
                    );
                    if updated != Ok(1) {
                        return ProvidersWriteOutcome::Fallback;
                    }
                }
                commit(tx, status, body)
            }
            ProvidersDecision::DeleteConnection {
                id: decision_id,
                reorder,
                status,
                body,
            } => {
                if decision_id != id || rows.is_empty() {
                    return ProvidersWriteOutcome::Fallback;
                }
                // Validasi reorder sebelum menulis: id sibling
                // dikenal + unik, target 1..=jumlah sibling
                // unik (reorderInTx JS menomori 1..N).
                let sibling_ids: Vec<&str> = siblings
                    .iter()
                    .filter_map(|s| match &s.id {
                        SqlScalar::Text(t) => Some(t.as_str()),
                        _ => None,
                    })
                    .collect();
                let mut seen_ids: Vec<&str> = Vec::new();
                let mut seen_targets: Vec<i64> = Vec::new();
                for (sibling_id, target) in &reorder {
                    if !sibling_ids.contains(&sibling_id.as_str())
                        || seen_ids.contains(&sibling_id.as_str())
                        || *target < 1
                        || *target > siblings.len() as i64
                        || seen_targets.contains(target)
                    {
                        return ProvidersWriteOutcome::Fallback;
                    }
                    seen_ids.push(sibling_id.as_str());
                    seen_targets.push(*target);
                }
                if tx.execute("DELETE FROM providerConnections WHERE id = ?1", [id]) != Ok(1) {
                    return ProvidersWriteOutcome::Fallback;
                }
                for (sibling_id, target) in &reorder {
                    let updated = tx.execute(
                        "UPDATE providerConnections SET priority = ?1 WHERE id = ?2",
                        rusqlite::params![target, sibling_id],
                    );
                    if updated != Ok(1) {
                        return ProvidersWriteOutcome::Fallback;
                    }
                }
                commit(tx, status, body)
            }
            // Keputusan create bukan untuk jalur per id.
            ProvidersDecision::InsertConnection { .. } => ProvidersWriteOutcome::Fallback,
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

    fn seed_pool(node: &Connection) {
        node.execute_batch(
            "INSERT INTO providerConnections VALUES
             ('c1','anthropic','apikey','A',NULL,1,1,'{\"_yurEnc\":{}}','t0','t1'),
             ('c2','anthropic','apikey','B',NULL,2,1,'{\"_yurEnc\":{}}','t0','t2'),
             ('c3','anthropic','apikey','C',NULL,3,0,'{\"_yurEnc\":{}}','t0','t3'),
             ('x1','openai','apikey','X',NULL,9,1,'{}','t0','t9');",
        )
        .unwrap();
    }

    #[test]
    fn update_patch_isactive_saja_data_utuh() {
        let (path, node) = temp_db(true);
        seed_pool(&node);
        let mut writer = ProvidersWriter::open(&path).unwrap();
        assert!(matches!(
            writer.mutate_id("c1", true, |row, siblings| {
                let row = row.expect("baris ada");
                assert_eq!(row.get("data"), &SqlScalar::Text("{\"_yurEnc\":{}}".into()));
                assert_eq!(siblings.len(), 2);
                ProvidersDecision::UpdatePatch {
                    id: "c1".into(),
                    name: None,
                    priority: None,
                    active: Some(false),
                    reorder: vec![],
                    updated_at: "2026-12-18T00:00:00.000Z".into(),
                    status: 200,
                    body: serde_json::json!({"ok": true}),
                }
            }),
            ProvidersWriteOutcome::Done(200, _)
        ));
        let row: (i64, String, String) = node
            .query_row(
                "SELECT isActive, updatedAt, data FROM providerConnections WHERE id = 'c1'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!(
            row,
            (
                0,
                "2026-12-18T00:00:00.000Z".into(),
                "{\"_yurEnc\":{}}".into()
            )
        );
        // Keputusan id beda / baris tidak ada: fallback.
        assert!(matches!(
            writer.mutate_id("c1", true, |_, _| ProvidersDecision::UpdatePatch {
                id: "c2".into(),
                name: None,
                priority: None,
                active: Some(true),
                reorder: vec![],
                updated_at: "t".into(),
                status: 200,
                body: serde_json::json!({}),
            }),
            ProvidersWriteOutcome::Fallback
        ));
        assert!(matches!(
            writer.mutate_id("tidak-ada", true, |row, siblings| {
                assert!(row.is_none() && siblings.is_empty());
                ProvidersDecision::Respond(404, serde_json::json!({"error": "x"}))
            }),
            ProvidersWriteOutcome::Done(404, _)
        ));
    }

    #[test]
    fn update_patch_name_priority_reorder_pool_data_utuh() {
        let (path, node) = temp_db(true);
        seed_pool(&node);
        let mut writer = ProvidersWriter::open(&path).unwrap();
        // Patch c2: name null + priority diminta 99 +
        // reorder pool (c1=1, c3=2, c2=3 ternormalisasi).
        assert!(matches!(
            writer.mutate_id("c2", true, |_, siblings| {
                assert_eq!(siblings.len(), 2);
                ProvidersDecision::UpdatePatch {
                    id: "c2".into(),
                    name: Some(None),
                    priority: Some(99),
                    active: None,
                    reorder: vec![("c3".into(), 2), ("c2".into(), 3)],
                    updated_at: "2026-12-18T00:00:00.000Z".into(),
                    status: 200,
                    body: serde_json::json!({"ok": true}),
                }
            }),
            ProvidersWriteOutcome::Done(200, _)
        ));
        let rows: Vec<(String, Option<String>, i64, i64, String)> = node
            .prepare(
                "SELECT id, name, priority, isActive, data \
                 FROM providerConnections ORDER BY rowid",
            )
            .unwrap()
            .query_map([], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
            })
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(
            rows,
            [
                (
                    "c1".into(),
                    Some("A".into()),
                    1,
                    1,
                    "{\"_yurEnc\":{}}".into()
                ),
                ("c2".into(), None, 3, 1, "{\"_yurEnc\":{}}".into()),
                (
                    "c3".into(),
                    Some("C".into()),
                    2,
                    0,
                    "{\"_yurEnc\":{}}".into()
                ),
                ("x1".into(), Some("X".into()), 9, 1, "{}".into()),
            ]
        );
        // Reorder tidak valid (id asing / target di luar
        // 1..=pool / dobel): fallback sebelum tulis apa
        // pun, termasuk kolom patch target.
        for reorder in [
            vec![("asing".into(), 1)],
            vec![("c1".into(), 4)],
            vec![("c1".into(), 1), ("c1".into(), 2)],
            vec![("c1".into(), 1), ("c2".into(), 1)],
            vec![("c2".into(), 0)],
        ] {
            assert!(matches!(
                writer.mutate_id("c2", true, |_, _| {
                    ProvidersDecision::UpdatePatch {
                        id: "c2".into(),
                        name: Some(Some("Tidak Boleh".into())),
                        priority: Some(1),
                        active: Some(false),
                        reorder,
                        updated_at: "t-baru".into(),
                        status: 200,
                        body: serde_json::json!({}),
                    }
                }),
                ProvidersWriteOutcome::Fallback
            ));
        }
        let row: (Option<String>, i64, String) = node
            .query_row(
                "SELECT name, isActive, updatedAt FROM providerConnections \
                 WHERE id = 'c2'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!(row, (None, 1, "2026-12-18T00:00:00.000Z".into()));
    }

    #[test]
    fn delete_reorder_sibling_tanpa_data() {
        let (path, node) = temp_db(true);
        seed_pool(&node);
        let mut writer = ProvidersWriter::open(&path).unwrap();
        assert!(matches!(
            writer.mutate_id("c2", false, |row, siblings| {
                let row = row.expect("baris ada");
                // DELETE tidak men-SELECT data target.
                assert_eq!(row.get("data"), &SqlScalar::Null);
                let ids: Vec<&SqlScalar> = siblings.iter().map(|s| &s.id).collect();
                assert_eq!(
                    ids,
                    [&SqlScalar::Text("c1".into()), &SqlScalar::Text("c3".into())]
                );
                ProvidersDecision::DeleteConnection {
                    id: "c2".into(),
                    reorder: vec![("c3".into(), 2)],
                    status: 200,
                    body: serde_json::json!({"ok": true}),
                }
            }),
            ProvidersWriteOutcome::Done(200, _)
        ));
        let rows: Vec<(String, i64)> = node
            .prepare("SELECT id, priority FROM providerConnections ORDER BY rowid")
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        // c3 ternomori 2, provider lain (x1) tidak disentuh.
        assert_eq!(rows, [("c1".into(), 1), ("c3".into(), 2), ("x1".into(), 9)]);
        // Reorder tidak valid (id asing/target di luar
        // 1..N/dobel): fallback, tidak ada yang terhapus.
        for reorder in [
            vec![("asing".into(), 1)],
            vec![("c3".into(), 3)],
            vec![("c3".into(), 1), ("c3".into(), 2)],
            vec![("c1".into(), 1), ("c3".into(), 1)],
        ] {
            assert!(matches!(
                writer.mutate_id("c1", false, |_, _| {
                    ProvidersDecision::DeleteConnection {
                        id: "c1".into(),
                        reorder,
                        status: 200,
                        body: serde_json::json!({}),
                    }
                }),
                ProvidersWriteOutcome::Fallback
            ));
        }
        let n: i64 = node
            .query_row("SELECT COUNT(*) FROM providerConnections", [], |r| r.get(0))
            .unwrap();
        assert_eq!(n, 3);
    }

    #[test]
    fn trigger_kolom_ekstra_id_duplikat_fallback_id() {
        let (path, node) = temp_db(true);
        seed_pool(&node);
        node.execute_batch(
            "CREATE TRIGGER trg AFTER UPDATE ON providerConnections
             BEGIN SELECT 1; END;",
        )
        .unwrap();
        let mut writer = ProvidersWriter::open(&path).unwrap();
        assert!(matches!(
            writer.mutate_id("c1", true, |_, _| ProvidersDecision::Respond(
                200,
                serde_json::json!({})
            )),
            ProvidersWriteOutcome::Fallback
        ));
        node.execute_batch("DROP TRIGGER trg;").unwrap();
        // Keputusan create di jalur per id: fallback.
        assert!(matches!(
            writer.mutate_id("c1", true, |_, _| insert_decision("c9")),
            ProvidersWriteOutcome::Fallback
        ));
        // Kolom ekstra: skema tidak persis.
        node.execute_batch("ALTER TABLE providerConnections ADD COLUMN extra TEXT")
            .unwrap();
        assert!(matches!(
            writer.mutate_id("c1", false, |_, _| ProvidersDecision::Fallback),
            ProvidersWriteOutcome::Fallback
        ));
    }
}
