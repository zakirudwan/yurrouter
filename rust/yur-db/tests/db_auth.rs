//! Tes yur-db: DB fixture dibuat seperti Node (WAL + schema subset
//! schema.js), Rust membaca read-only di samping penulis yang masih
//! terbuka — bukti WAL-compatible + anti dual-write.

use std::path::PathBuf;
use yur_db::{hash_api_key, verify_dashboard_password, ByIdRow, YurDb};

fn fixture(tag: &str) -> (PathBuf, rusqlite::Connection) {
    let dir = std::env::temp_dir().join(format!("yur-db-test-{}-{tag}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("data.sqlite");
    let conn = rusqlite::Connection::open(&path).unwrap();
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         CREATE TABLE _meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
         INSERT INTO _meta VALUES ('schemaVersion', '9');
         CREATE TABLE settings (id INTEGER PRIMARY KEY CHECK (id = 1), data TEXT NOT NULL);
         INSERT INTO settings VALUES (1, '{\"password\":\"$2b$10$zQVgqyXPVOochkmYLJQlkOXnX/muBuDgz0T5kzr3IujK7xqMWzq1.\"}');
         CREATE TABLE apiKeys (
           id TEXT PRIMARY KEY, key TEXT UNIQUE NOT NULL, name TEXT, machineId TEXT,
           isActive INTEGER DEFAULT 1, createdAt TEXT NOT NULL,
           accessRestricted INTEGER DEFAULT 0, accessAllow TEXT,
           rpmLimit INTEGER, tpmLimit INTEGER, keyGroup TEXT, keyTemplate TEXT,
           routingRules TEXT, quotaTokenDaily INTEGER, quotaTokenMonthly INTEGER,
           quotaUsdDailyMicro INTEGER, quotaUsdMonthlyMicro INTEGER,
           quotaIdrDaily INTEGER, quotaIdrMonthly INTEGER,
           keyHash TEXT, keyPrefix TEXT, mustRotate INTEGER DEFAULT 0);
         CREATE UNIQUE INDEX idx_ak_keyhash ON apiKeys(keyHash);
         CREATE TABLE apiKeyQuotaUsage (apiKeyId TEXT NOT NULL, periodType TEXT NOT NULL,
           periodKey TEXT NOT NULL, tokensUsed INTEGER NOT NULL DEFAULT 0,
           costMicroUsdUsed INTEGER NOT NULL DEFAULT 0,
           costIdrMicroUsed INTEGER NOT NULL DEFAULT 0,
           requests INTEGER NOT NULL DEFAULT 0,
           unknownCostRequests INTEGER NOT NULL DEFAULT 0,
           updatedAt TEXT NOT NULL, PRIMARY KEY (apiKeyId, periodType, periodKey));
         CREATE TABLE kv (scope TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL,
           PRIMARY KEY (scope, key));
         INSERT INTO kv VALUES ('yur', 'sessionVersion', '3');
         INSERT INTO kv VALUES ('yur', 'revokedSessions', '{\"jti-revoked\": 9999999999}');",
    )
    .unwrap();
    let hashed = "sk-yur-hashedkey0000000000000000000000000000000";
    conn.execute(
        "INSERT INTO apiKeys(id, key, name, machineId, isActive, createdAt, keyHash, keyPrefix)
         VALUES ('k1', ?1, 'hashed', 'm1', 1, '2026-12-17T00:00:00.000Z', ?2, ?3)",
        rusqlite::params![
            format!("hash:{}", hash_api_key(hashed)),
            hash_api_key(hashed),
            &hashed[..12]
        ],
    )
    .unwrap();
    // Legacy plaintext (belum dimigrasi Node) + key nonaktif.
    conn.execute_batch(
        "INSERT INTO apiKeys(id, key, name, machineId, isActive, createdAt)
         VALUES ('k2', 'sk-yur-legacyplaintext000000000000000000000', 'legacy', 'm1', 1, '2026-12-17T00:00:00.000Z');
         INSERT INTO apiKeys(id, key, name, machineId, isActive, createdAt, keyHash, keyPrefix)
         VALUES ('k3', 'hash:deadbeef', 'off', 'm1', 0, '2026-12-17T00:00:00.000Z', 'deadbeef', 'sk-yur-off00');",
    )
    .unwrap();
    (path, conn)
}

#[test]
fn wal_readonly_beside_open_writer_and_no_dual_write() {
    let (path, writer) = fixture("wal");
    let db = YurDb::open_readonly(&path).unwrap();
    let report = db.schema_report().unwrap();
    assert_eq!(report.journal_mode, "wal");
    assert_eq!(report.schema_version, Some(9));
    assert!(report.compatible(), "missing: {:?}", report.missing);

    // Penulis (Node) masih terbuka & menulis; pembaca Rust melihatnya.
    writer
        .execute("INSERT INTO kv VALUES ('yur', 'probe', '\"baru\"')", [])
        .unwrap();
    assert_eq!(
        db.kv_get_json("yur", "probe").unwrap(),
        Some(serde_json::json!("baru"))
    );
}

#[test]
fn api_key_hash_legacy_and_validate() {
    let (path, _writer) = fixture("keys");
    let db = YurDb::open_readonly(&path).unwrap();

    let hashed = "sk-yur-hashedkey0000000000000000000000000000000";
    let rec = db.lookup_api_key(hashed).unwrap().unwrap();
    assert_eq!(rec.id, "k1");
    assert!(!rec.needs_migration);
    assert!(db.validate_api_key(hashed).unwrap());

    let legacy = "sk-yur-legacyplaintext000000000000000000000";
    let rec = db.lookup_api_key(legacy).unwrap().unwrap();
    assert_eq!(rec.id, "k2");
    assert!(rec.needs_migration, "legacy harus ditandai, bukan ditulis");
    assert_eq!(rec.key_prefix.as_deref(), Some("sk-yur-legac"));
    assert!(db.validate_api_key(legacy).unwrap());

    assert!(!db.validate_api_key("sk-yur-tidakada").unwrap());
    assert!(!db.validate_api_key("").unwrap());
    assert!(db.lookup_api_key("hash:deadbeef").unwrap().is_none());
    assert!(!db.validate_api_key("hash:deadbeef").unwrap());

    // findApiKeyByHash 16-char: hashed via keyHash, legacy via sha256(key).
    let h16 = &hash_api_key(hashed)[..16];
    assert_eq!(db.find_api_key_by_hash16(h16).unwrap().unwrap().id, "k1");
    let l16 = &hash_api_key(legacy)[..16];
    assert_eq!(db.find_api_key_by_hash16(l16).unwrap().unwrap().id, "k2");
    assert!(db.find_api_key_by_hash16("local").unwrap().is_none());
    assert!(db.find_api_key_by_hash16("").unwrap().is_none());
}

#[test]
fn legacy_lookup_does_not_mutate_db() {
    let (path, writer) = fixture("nomutate");
    let db = YurDb::open_readonly(&path).unwrap();
    let _ = db
        .lookup_api_key("sk-yur-legacyplaintext000000000000000000000")
        .unwrap();
    // Baris legacy tetap plaintext: migrasi urusan Node.
    let key: String = writer
        .query_row("SELECT key FROM apiKeys WHERE id='k2'", [], |r| r.get(0))
        .unwrap();
    assert!(key.starts_with("sk-yur-legacy"));
    let key_hash: Option<String> = writer
        .query_row("SELECT keyHash FROM apiKeys WHERE id='k2'", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(key_hash, None);
}

#[test]
fn session_state_and_password() {
    let (path, _writer) = fixture("session");
    let db = YurDb::open_readonly(&path).unwrap();
    let (sv, revoked) = db.session_state().unwrap();
    assert_eq!(sv, 3);
    assert!(revoked.contains("jti-revoked"));

    let hash = db.dashboard_password_hash().unwrap().unwrap();
    // Hash $2b$ dibuat bcryptjs (Node) untuk 'yur-test-password'.
    assert!(verify_dashboard_password(
        "yur-test-password",
        Some(&hash),
        "x"
    ));
    assert!(!verify_dashboard_password("salah", Some(&hash), "x"));
    assert!(verify_dashboard_password("awal", None, "awal"));
    assert!(!verify_dashboard_password("", None, ""));
}

#[test]
fn by_id_rows_found_notfound_duplicate_checked() {
    let (path, writer) = fixture("byid");
    writer
        .execute_batch(
            "CREATE TABLE providerConnections (
               id TEXT PRIMARY KEY, provider TEXT, authType TEXT, name TEXT,
               email TEXT, priority INTEGER, isActive INTEGER DEFAULT 1,
               data TEXT NOT NULL, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL);
             INSERT INTO providerConnections VALUES
               ('c1','openai','apikey','Conn',NULL,1,1,'{}','t','t');
             CREATE TABLE proxyPools (
               id TEXT PRIMARY KEY, isActive INTEGER DEFAULT 1, testStatus TEXT,
               data TEXT NOT NULL, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL);
             INSERT INTO proxyPools VALUES ('p1',1,NULL,'{}','t','t');",
        )
        .unwrap();
    let db = YurDb::open_readonly(&path).unwrap();
    // Found: keyHash tidak pernah ikut baris keys by id.
    match db.api_key_row_by_id("k1").unwrap() {
        ByIdRow::Found(row) => {
            assert_eq!(row["id"], "k1");
            assert!(row.get("keyHash").is_none());
        }
        other => panic!("k1 harus Found, dapat {other:?}"),
    }
    assert_eq!(
        db.api_key_row_by_id("tidak-ada").unwrap(),
        ByIdRow::NotFound
    );
    assert!(matches!(
        db.provider_connection_row_by_id("c1").unwrap(),
        ByIdRow::Found(_)
    ));
    assert_eq!(
        db.provider_connection_row_by_id("tidak-ada").unwrap(),
        ByIdRow::NotFound
    );
    assert!(matches!(
        db.proxy_pool_row_by_id("p1").unwrap(),
        ByIdRow::Found(_)
    ));
    assert_eq!(
        db.proxy_pool_row_by_id("tidak-ada").unwrap(),
        ByIdRow::NotFound
    );
    // BLOB di kolom terpilih = Fallback, bukan null diam-diam.
    writer
        .execute("UPDATE proxyPools SET data = x'00ff' WHERE id = 'p1'", [])
        .unwrap();
    assert_eq!(db.proxy_pool_row_by_id("p1").unwrap(), ByIdRow::Fallback);
    // Integer raksasa = Fallback (presisi f64 JS).
    writer
        .execute(
            "UPDATE providerConnections SET priority = 9007199254740993 WHERE id = 'c1'",
            [],
        )
        .unwrap();
    assert_eq!(
        db.provider_connection_row_by_id("c1").unwrap(),
        ByIdRow::Fallback
    );
    // Duplikat id (skema tanpa PK) = Fallback.
    writer
        .execute_batch(
            "CREATE TABLE dupPools (id TEXT, isActive INTEGER, testStatus TEXT,
               data TEXT, createdAt TEXT, updatedAt TEXT);
             INSERT INTO dupPools VALUES ('d',1,NULL,'{}','t','t'),('d',0,NULL,'{}','t','t');
             DROP TABLE proxyPools;
             ALTER TABLE dupPools RENAME TO proxyPools;",
        )
        .unwrap();
    assert_eq!(db.proxy_pool_row_by_id("d").unwrap(), ByIdRow::Fallback);
    // Tabel hilang = Err (pemanggil fallback Node).
    writer.execute_batch("DROP TABLE proxyPools;").unwrap();
    assert!(db.proxy_pool_row_by_id("p1").is_err());
}
