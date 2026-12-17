# yur-db — DB SQLite + auth Rust (tahap 5, read-only)

Lapisan baca DB YurRouter di Rust. **Node tetap satu-satunya penulis**
sampai switch terbukti: koneksi dibuka `SQLITE_OPEN_READ_ONLY` +
`PRAGMA query_only`, jadi dual-write mustahil secara konstruksi.

- Schema/WAL-compatible dengan `src/lib/db/schema.js`
  (SCHEMA_VERSION 9, `journal_mode=WAL`), bukan byte-compatible.
  `schema_report()` memeriksa versi, journal mode, dan kolom minimum
  `_meta`/`settings`/`apiKeys`/`kv`.
- API key `sk-yur-...`: SHA-256 hex sama persis `hashApiKeyValue`
  (apiKeysRepo.js). `lookup_api_key` = `getApiKeyByKey` tanpa tulis
  migrasi — baris legacy plaintext ditandai `needs_migration`, Node
  yang memigrasi. `validate_api_key`, `find_api_key_by_hash16` cermin
  fungsi JS-nya.
- Sesi dashboard: JWT HS256 (`authenticated`+`jti`+`sv` vs kv
  `yur/sessionVersion`/`revokedSessions`), token pending MFA ditolak.
- Password dashboard: bcrypt ($2a/$2b bcryptjs) dari settings,
  fallback INITIAL_PASSWORD.

Tes: `cargo test` (fixture WAL di samping penulis terbuka, legacy
tidak termutasi) + golden differential lawan JS hidup:

```sh
node scripts/golden-diff.mjs   # DB dibuat node:sqlite, JWT node:crypto
```

Belum: wiring ke sidecar/produksi, tulis apa pun, switch penulis.
Ditulis sendiri; tidak menyalin 9router-rs (lisensi tidak jelas).
