# Spec batch API Rust #24 — cli-tools profiles read-only aman: GET /api/cli-tools/hermes-profiles + GET /api/cli-tools/codex-profiles (18 Des 2026)

## Konteks + inventaris + pilihan batch
Di atas `5871950b` (usage stats/history, golden
1373/1373; 196 route-method asli sisa). Inventaris
cli-tools: 27 file route, 26 GET. Yang TIDAK aman
di-port sekarang: `all-statuses` (agregat 19 GET
termasuk exec/subprocess), `devin-settings` (exec
`which`/`devin --version`), `cowork-mcp-registry`
(fetch jaringan + cache in-memory), `antigravity-mitm`
(state/proses), semua `*-settings` GET (baca file
konfig berisi apiKey/token + sebagian exec deteksi
binary), `cowork-mcp-tools` (POST saja). Yang aman
murni filesystem read-only tanpa secret keluar:
dua route daftar profil:

- `GET /api/cli-tools/hermes-profiles` —
  `listProfiles()` (`hermesProfiles.js` +
  `hermesYaml.js`): profil default `~/.hermes` +
  direktori `~/.hermes/profiles/<nama>` yang punya
  file identitas. Baca hanya `config.yaml` +
  `profile.yaml`; file identitas lain (`.env`,
  `auth.json`, `state.db`, `SOUL.md`) hanya di-stat
  keberadaannya, tidak pernah dibaca. `api_key` di
  config tidak pernah diambil/dikeluarkan (parser
  Rust hanya mengambil default/provider/base_url).
- `GET /api/cli-tools/codex-profiles` — daftar
  `~/.codex/*.config.toml` (selain `config.toml`),
  model dari regex baris `model = "..."`. Mutasi
  POST/DELETE profil tetap Node utuh.

Dua route-method baru di sidecar belakang
`YUR_API_RUST=1` (di atas `YUR_SIDECAR=1`, default
mati). Bukan flag tulis: nol mutasi/invalidasi/
audit/notify; flag tulis nyala tidak mengubah
jalur (golden membuktikan nol notify). Konsumen:
kartu Hermes/Codex dashboard (Next + Svelte).

Home: JS `os.homedir()` membaca `$HOME` (POSIX).
Launcher selama ini TIDAK meneruskan HOME ke anak
sidecar — batch ini meneruskan `HOME`/`USERPROFILE`/
`APPDATA` hanya saat `YUR_API_RUST=1` (flag mati =
env anak persis sebelumnya; sekalian memperbaiki
fallback DATA_DIR Windows yang membaca APPDATA).
Rust subset: hanya POSIX dengan HOME absolut
ternormalisasi (tanpa trailing slash kecuali root,
tanpa `//`, `/./`, `/../`); HOME absen/kosong/
relatif/non-UTF8 atau platform Windows = fallback
Node (lookup passwd + normalisasi `path.join`
Windows tidak ditebak). `dir` keluar persis
`path.join(home, ".hermes")` untuk subset itu.

Keamanan: budget-per-key tidak disentuh, branding
tetap, Keybit/xiangchipi/Kei tetap mati,
pale-tide/hermes-orkut tidak disentuh, tidak
menyalin 9router-rs, tanpa push/CI/aktivasi
produksi. Kuota 15+15 tidak terpenuhi (satu agent,
review adversarial sendiri). Graphify relevan
untuk batch Rust API tidak ada (rencana + spec
batch di repo adalah memorinya); pelajaran batch
ini masuk plan + spec.

Skill: `rust-anything` (record = perilaku JS hidup
di bawah, port satu unit, diff = golden
differential lawan `listProfiles` JS hidup yang
diimpor apa adanya + replikasi route codex dengan
konstanta source dikunci, gate = cargo test +
clippy `-D warnings` + fmt; traps JS: regex `^`
multiline + `.` berhenti di CR/LS/PS, `\s`/`trim`
set whitespace JS termasuk FEFF, `localeCompare`
ICU, `Dirent.isDirectory` symlink bukan direktori,
UTF-8 rusak -> U+FFFD di JS, urutan kunci objek)
dan `api-contract-testing` (klasifikasi + matriks).

## Perilaku JS yang dicerminkan (record)
Guard bersama (dashboardGuard, deny-by-default):
mode publik `x-yur-public: 1` -> 404 -> auth (CLI
token / sesi penuh TOTP / `requireLogin=false`
lokal murni) -> route. GET tanpa CSRF. Kapital/
trailing-slash/ter-encode path, subpath, method
selain GET (termasuk POST/DELETE codex-profiles)
= fallback Node. Header ganda/non-UTF8 (cookie/
cli-token/x-yur-public/host/origin) = fallback
Node sebelum mode publik (pola batch #19-#23).
Query diabaikan (handler GET tanpa argumen).
Respons `Vary: Origin`, tanpa `Cache-Control`.
Error route (500 `Failed to list hermes profiles`
/ `Failed to read profiles`) tetap milik Node:
Rust fallback, tidak meniru 500.

### hermes-profiles
`listProfiles`: entri default selalu ada (walau
`~/.hermes` tidak ada). `buildEntry(name, dir,
isDefault)` membaca `config.yaml` + `profile.yaml`
(ENOENT -> `""`, error lain -> throw -> 500):
`{name, dir, isDefault, displayName, command,
alias, model, baseUrl, hasYurRouter}` urutan kunci
itu. `command` = `hermes` / `hermes -p <name>`;
`alias` null / name; `model` = model.default ||
null; `baseUrl` = model.base_url || null;
`displayName` dari regex
`/^display_name:[ \t]*["']?([^"'\r\n]+)["']?/m`
lalu trim JS, absen -> null. `hasYurRouter` =
model/delegation/auxiliary mana pun provider
`custom` + base_url mengandung `localhost` /
`127.0.0.1` / `0.0.0.0` (case-sensitive).

Parser YAML teks (bukan YAML penuh):
- Blok `model:`/`delegation:`/`auxiliary:` =
  header kolom-0 `key:[ \t]*\r?\n` + baris badan
  ter-indentasi (`[ \t]+.*`) atau kosong, rakus
  sampai baris non-indentasi non-kosong pertama.
  Sentinel skalar `model: ""` bukan blok -> null.
- `parseKeyValues`: baris pertama
  `^[ \t]+key:[ \t]*["']?([^"'\r\n]+)["']?`,
  nilai di-trim JS; kutip kosong `""` tidak match
  (capture wajib non-kosong), nilai berhenti di
  kutip pertama.
- Auxiliary: peran `^  ([A-Za-z0-9_]+):[ \t]*\r?\n`
  + badan indentasi >=4/kosong; peran duplikat
  ditimpa; hanya provider/base_url yang dipakai.
- Scan profil: `readdir(profiles, withFileTypes)`
  ENOENT -> [default] saja, error lain throw;
  filter `isDirectory()` (symlink ke direktori
  BUKAN direktori) + nama
  `/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/` dan bukan
  `default` (case-insensitive); sort
  `localeCompare`; profil hanya bila salah satu
  file identitas (`config.yaml`, `.env`, `SOUL.md`,
  `profile.yaml`, `auth.json`, `state.db`) lolos
  `stat` (mengikuti symlink, tipe apa pun).

### codex-profiles
`readdir(~/.codex)` ENOENT -> `{profiles: []}`,
error lain throw -> 500. File `*.config.toml`
selain `config.toml` persis (case-sensitive;
`.config.toml` sendiri ikut, nama `""`). Per file
baca UTF-8, error baca apa pun -> model `""`;
regex `/^\s*model\s*=\s*(["'])([^"\n]+)\1/m`:
`\s` set JS (bisa menyeberang baris), capture
tidak boleh mengandung `"`/newline, kutip tunggal
rakus sampai `'` terakhir sebelum `"`/newline.
Entri `{name, model, command: "codex -p <name>"}`,
sort `localeCompare` nama.

### Sort localeCompare (subset pasti)
ICU Node (locale proses) tidak bisa ditiru Rust
persis. Rust mengurutkan dengan kunci huruf-kecil
ASCII lalu memeriksa tiap pasangan bersebelahan:
beda pertama harus pasti di semua locale —
satu nama awalan nama lain (pendek dulu), dua
huruf ASCII beda (urutan alfabet huruf-kecil),
dua digit beda, atau digit vs huruf (digit dulu).
Beda pertama yang melibatkan huruf sama beda
kapital, tanda baca (`-`/`_`/spasi/dll), atau
non-ASCII = fallback Node. Nama khas
(`coder`, `research-bot` vs `research`) tetap
Rust; pasangan ambigu (`a-b` vs `ab`, `A` vs `a`)
fallback.

### Subset Rust (selain itu fallback Node sebelum jawab)
- Cap: entri direktori <= 20rb per scan; file yang
  dibaca <= 1 MiB (config/profile/codex). Lebih =
  fallback (JS membaca utuh; cap pola batch lain).
- File dibaca wajib UTF-8 valid; byte rusak
  (JS -> U+FFFD bisa mengubah nilai) = fallback.
  Teks mengandung lone CR (CR bukan pasangan
  CRLF) atau U+2028/U+2029 = fallback (regex JS
  `.`/`^` berhenti di sana). CRLF normal dicerminkan.
- Error baca hermes selain ENOENT (EISDIR,
  EACCES, ENOTDIR root berupa file) = fallback
  (500 JS milik Node). Readdir selain ENOENT
  (`.codex`/`profiles` berupa file) = fallback.
  Codex per-file error baca = model `""` persis JS
  (direktori/symlink rusak), kecuali cap/UTF-8 di
  atas yang fallback utuh.
- Nama file codex non-UTF8 yang berakhiran
  `.config.toml` = fallback (JS nama U+FFFD +
  baca gagal). Nama direktori hermes non-UTF8
  pasti gugur regex nama, dilewati persis JS.
- Tipe dirent tidak diketahui/error = fallback.
  Symlink profil hermes dilewati; symlink file
  identitas/config/codex diikuti persis JS.
- Trim/`\s` set whitespace JS persis (termasuk
  NBSP, FEFF, LS/PS di nilai — LS/PS di file
  sudah fallback di atas, NBSP/FEFF dicerminkan).

## Klasifikasi kontrak (api-contract-testing)
Provider: dua GET di belakang dashboardGuard;
konsumen kartu Hermes/Codex. Klasifikasi: **bukan
perubahan wire**. Subset Rust di belakang flag
yang sama; bentuk di luar subset tetap dijawab
Node persis sebelumnya (termasuk 500 route dan
mutasi codex). Tidak ada field baru/hilang,
status/header sama, urutan array/kunci sama.
Satu-satunya perubahan di luar route: launcher
meneruskan HOME/USERPROFILE/APPDATA ke anak
sidecar hanya saat flag API nyala (tanpa itu Rust
tidak tahu home Node; flag mati tidak berubah).
Rollback = matikan `YUR_API_RUST` (atau
`YUR_SIDECAR`). Tanpa migrasi (nol tulis; Rust
tidak membuat direktori/file apa pun).

Matriks tes (golden differential lawan JS hidup +
unit Rust + unit launcher):

| Kasus | Harapan |
|---|---|
| home kosong (tanpa .hermes/.codex) | hermes [default null], codex [] persis JS hidup |
| seed kaya: default+profil bernama, bare/invalid/default-dir, symlink dir, identitas .env saja, display_name kutip, delegation/aux yurrouter, sentinel model:"", CRLF | persis `listProfiles` JS hidup |
| codex seed: model kutip ganda/tunggal rakus, tanpa model, config.toml dikecualikan, .config.toml nama kosong, direktori .config.toml, symlink rusak, model menyeberang baris, komentar | persis replikasi route + konstanta source |
| anon, publik, requireLogin=false lokal vs Origin asing, CLI token | guard sama batch berauth |
| flag mati, flag tulis nyala, POST/DELETE/HEAD, kapital, slash, ter-encode, subpath, header ganda, query | fallback/404; Rust read-only nol notify |
| bentuk aneh: config berupa direktori, profiles/.codex berupa file, UTF-8 rusak, lone CR, file >1MiB, sort ambigu a-b/ab + A/a, HOME relatif/absen | fallback yang ditandai satu per satu, lalu pulih Rust |
| launcher: API mati/API nyala | HOME/USERPROFILE/APPDATA hanya saat API nyala (unit JS) |

## Rencana implementasi
1. `rust/yur-sidecar/src/cli_profiles.rs`: scan +
   parser murni (Option = fallback), sort pasti,
   trim/`\s` JS, unit test parser/sort.
2. `main.rs`: dua route + path batch + handler
   batch2 (guard sama), header ganda sebelum
   publik, home subset. Launcher HOME dkk + unit.
3. Golden: HOME tmp seed, referensi
   `listProfiles` diimpor hidup dari repo +
   replikasi codex, konstanta source dikunci,
   matriks di atas, hitung fallback persis, nol
   notify.
4. Gate: cargo test yur-sidecar, fmt, clippy
   `-D warnings`, unit JS launcher/hermes/codex,
   eslint file JS yang disentuh, golden penuh.
   Review adversarial sesudah hijau, fix, commit
   lokal. Update plan.

Sisa sesudah batch ini (jujur): 194 route-method
asli belum tersentuh (196-2), termasuk cli-tools
lain 25 GET + mutasi, usage stream/export/
[connectionId], catalog-sync + models/test POST,
PUT providers/keys sisa, OAuth/auth mutasi,
tunnel/headroom/pxpipe, executor/translator
penuh, switch penulis DB, single binary final,
tes HP, aktivasi produksi (pale-tide/hermes-orkut
tidak disentuh), push/CI.
