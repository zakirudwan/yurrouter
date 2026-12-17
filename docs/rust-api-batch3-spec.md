# Spec batch API routes Rust #3 (18 Des 2026)

## Pilihan batch + alasan
Batch #2 menunda `GET /api/providers` karena `providerConnections.data`
bisa ber-envelope enkripsi connCrypto. Batch ini mem-port **dekripsi
envelope connCrypto read-only** (`src/lib/yur/connCrypto.js` jalur baca)
lalu `GET /api/providers` di atasnya, plus menutup fallback lama
`GET /api/proxy-pools?includeUsage=true` saat ada envelope (hitungan
sekarang dari koneksi terdekripsi seperti JS). Semua di
PROTECTED_API_PATHS dashboardGuard, bukan LOCAL_ONLY, tidak ada mutasi,
Node tetap satu-satunya penulis DB **dan satu-satunya pembuat master
secret**: Rust tidak pernah membuat/menulis `yur-master-secret`,
tidak mengenkripsi, tidak memigrasi.

Ditunda dengan alasan eksplisit:
- `GET /api/providers?catalog=1`: katalog registry provider ±70KB
  (`getProviderCatalog`) belum di-port -> fallback Node persis untuk
  nilai `catalog=1` saja; nilai lain dijawab Rust seperti JS.
- `GET /api/keys`: tetap ditunda (quotaUsage budget-per-key mati atas
  perintah user + fxRate jaringan; tidak dihidupkan lewat Rust).
- Enkripsi/migrasi/status enkripsi (`migrateConnectionSecrets`,
  security route): jalur tulis, batch tersendiri.
- Mutasi/LOCAL_ONLY: sama seperti batch #2.

## connCrypto dekripsi (cermin connCrypto.js jalur baca)
- Master secret: env `YUR_MASTER_SECRET` (>=32 byte, selain itu error
  persis JS "YUR_MASTER_SECRET minimal 32 byte") > file
  `DATA_DIR/yur-master-secret` (trim, kosong -> error persis JS).
  File hilang: JS membuat secret baru lalu dekripsi gagal
  "kunci master tidak cocok"; Rust read-only tidak membuat file dan
  mengembalikan state `error` dengan pesan yang sama — respons sama,
  tanpa efek samping tulis. Secret tidak pernah masuk log/Debug.
- KEK: scrypt N=2^17 r=8 p=1 dkLen 32, salt `yurrouter-conn-kek-v1`,
  dihitung sekali per proses lalu di-cache (kunci cache = hash secret,
  bukan secret mentah di struktur yang bisa ter-Debug).
- Kunci per koneksi: HKDF-SHA256(KEK, salt envelope,
  info `yurrouter-conn-v1:<connectionId>`), 32 byte.
- AEAD AES-256-GCM, IV 12, tag 16, envelope `{v:1,salt,iv,tag,data}`
  base64. Dekode base64 meniru `Buffer.from(s,"base64")` Node yang
  longgar (abaikan karakter di luar alfabet, terima base64url,
  padding opsional) supaya envelope rusak menghasilkan panjang/error
  yang sama. Field envelope bukan string (JS melempar TypeError yang
  pesannya tergantung versi Node) -> fallback Node.
- `decryptConnectionData` persis: `_yurEnc` objek (array ikut, v!=1 ->
  error "tidak dikenal"), selain objek dianggap tidak ada; `_yurEnc`
  selalu dibuang dari hasil; tanpa envelope state `plaintext`/`none`
  dari hitungan field rahasia (SECRET_FIELD_NAMES + regex
  token|secret|password|cookie|api[-_]?key|authorization|credential|
  privatekey|controlkey, case-insensitive ASCII); envelope gagal ->
  state `error`, rahasia kosong (fail-closed per koneksi), pesan error
  persis JS. Restore path segmen array/objek persis JS, kecuali segmen
  `__proto__`/`constructor`/`prototype` -> fallback Node (Rust tidak
  meniru prototype pollution JS; Node yang memutuskan).
- Kunci objek non-ASCII di data koneksi -> fallback Node (folding
  regex /i JS tanpa flag u atas huruf non-ASCII, mis. Kelvin sign,
  tidak dicerminkan). Urutan kunci keluaran meniru JSON.stringify JS
  (kunci integer-like naik duluan, rekursif) untuk respons providers.

## Kontrak GET /api/providers (cermin route.js + repo + response)
Guard sama persis batch #2 (CLI token / sesi penuh TOTP /
requireLogin=false lokal murni / mode publik x-yur-public -> 404 /
401 {error:"Unauthorized"} / Vary: Origin). Method selain GET,
path kapital/trailing-slash, `catalog=1` -> fallback Node.
- Koneksi: `SELECT *` lalu sort stabil `(priority||999)` naik;
  priority bukan number/null -> fallback. `rowToConn`:
  `{...dataTerdekripsi, id, provider, authType, name, email, priority,
  isActive (===1), createdAt, updatedAt, encryptionState
  [, encryptionError]}`. Data kolom bukan teks: parseJson JS
  (null -> {}, bukan string -> apa adanya, string rusak -> {}),
  spread array/string per indeks; BLOB -> fallback.
- Nama kompatibel: provider awalan `openai-compatible-`/
  `anthropic-compatible-` -> `name || nodeNameMap[provider] ||
  providerSpecificData?.nodeName || provider` (truthiness JS);
  nodeNameMap dari providerNodes (id/name truthy; id bukan string
  -> fallback). Selain itu nama kolom apa adanya.
- `toProviderConnectionResponse` persis, termasuk perilakunya yang
  sempit: hanya `apiKey/accessToken/refreshToken/idToken` dibuang di
  top-level; `sessionToken/opendesignControlKey` di
  providerSpecificData hanya dibuang bila provider credentialForm
  aws (`bedrock`, `bedrock-xai` — diverifikasi golden dari registry)
  atau opendesignControlKey ada. Field rahasia lain yang JS tidak
  strip tetap keluar persis JS — mengubahnya perubahan kontrak
  terpisah, bukan diam-diam di port (sama seperti catatan settings
  batch #2). Envelope `_yurEnc` sendiri tidak pernah keluar.
- Respons `{connections:[...]}` tanpa catalog, tanpa Cache-Control.

## proxy-pools includeUsage
Hitungan `providerSpecificData.proxyPoolId` dari koneksi
**terdekripsi** (state error pun tetap menghitung bagian plaintext,
persis JS). Envelope tidak lagi memicu fallback. Bentuk data yang
tidak bisa dicerminkan (di atas) tetap fallback.

## Flag + fallback + env launcher
Tetap hanya `YUR_API_RUST=1` di atas `YUR_SIDECAR=1`. Launcher
meneruskan tambahan hanya bila flag nyala: `YUR_MASTER_SECRET`
(secret hanya ke env anak, tidak ke log). Flag mati = env anak
persis lama, `/api/providers` proxy Node seperti sebelumnya.

## Golden differential
Perluas `rust/yur-sidecar/scripts/golden-api.mjs`: envelope dibuat
JS hidup (node:crypto scrypt+HKDF+AES-GCM persis connCrypto, master
secret file di DATA_DIR golden), referensi respons ditulis ulang dari
route/repo/response JS; matriks: plaintext/none/encrypted/error
(tag rusak, v=2, master hilang, env secret pendek), rahasia bersarang
+ array, strip top-level vs psd aws/non-aws, nama kompatibel dari
node/psd/provider, urutan priority (0/null -> 999), catalog=1
fallback, POST/kapital fallback, guard 401/404 publik, includeUsage
dengan envelope terdekripsi, secret plaintext tidak keluar untuk
field yang JS strip dan `_yurEnc` tidak keluar. Mock Node = penanda
fallback; yang harus dijawab Rust tidak boleh menyentuh mock.

## Di luar batch
Catalog, keys, enkripsi/migrasi, mutasi, LOCAL_ONLY,
executor/translator, switch penulis DB, single binary final, tes HP,
aktivasi produksi, push/CI (proxy). Budget-per-key tetap mati;
Keybit/xiangchipi/Kei tidak disentuh; branding tetap; tidak menyalin
9router-rs. Kuota 15+15 tidak terpenuhi (satu agent).
