# Audit i18n YurRouter

Tanggal audit: Minggu, 20 Desember 2026. Basis HEAD: 2920244f.
Dokumen ini mencatat keadaan dan gap; ia tidak memutuskan arsitektur.
Locale tetap en+id, dashboard v2 tetap ID-only, dan tidak ada key
kamus yang dihapus dalam batch audit ini.

## Angka audit

- Kamus literal ID `public/i18n/literals/id.json`: 2279 entri sebelum
  batch ini; 7 literal `translate("...")` di `src/` belum ada di kamus
  (Login failed, Browser profile, New profile, Connection saved,
  Connect Xiaomi MiMo, prompt nama profil browser baru, dan kalimat
  WebLoginButton) lalu ditambah, jadi 2286 entri sesudah batch ini.
  Tes paritas memeriksa literal double-quote, `translate('...')`
  single-quote (1 yang sudah ada di kamus), dan backtick tanpa ${;
  template dinamis `${...}` bukan literal statis.
- 83 value kamus identik dengan key-nya; itu bukan kegagalan (nama
  produk/istilah yang memang sama), jadi tidak diubah.
- 7 entri membuang satu placeholder `{}` plural di value Bahasa
  Indonesia (mis. `Delete {} connection{}?` menjadi
  `Hapus {} koneksi?`); sah dan dikunci daftar persisnya di tes.
- Label Bahasa Indonesia hardcoded di dashboard legacy masih banyak
  (mis. tombol dan picker halaman Scan); label itu tampil apa adanya
  di kedua bahasa dokumentasi, bukan lewat kamus literal.
- Dashboard v2 (Svelte) ID-only: sekitar 610 literal Bahasa Indonesia
  di `svelte-dashboard/src`, tanpa runtime i18n en/id.
- Gitbook: 48 file konten EN dan 48 file ID, slug sejajar rekursif;
  semua slug nav punya file EN+ID kecuali slug kosong (index) dan
  `preview`; file konten adalah subset nav plus `index`.
- Nav gitbook: 28 key item nav belum punya terjemahan di
  TRANSLATIONS dan tampil sebagai literal key di kedua bahasa
  (daftar persisnya dikunci di `tests/unit/i18n-parity.test.js`).
  Satu-satunya perbaikan batch ini: judul grup EN
  `dashboardUtilitas` sekarang "Dashboard — Utilities", ID tetap
  "Dashboard — Utilitas".
- Kandidat key basi kamus: 232 menurut hitung audit helper (key yang
  tidak lagi dirujuk literal mana pun); hitung verbatim kasar editor
  menemukan 333 key yang tidak muncul persis di `src/`, selisihnya
  soal metode (key dinamis/template). Tidak ada yang dihapus.
- README utama dwibahasa (anchor `#bahasa-indonesia` dan `#english`,
  10 heading H3 per bahasa). Sepuluh file `i18n/README.*` warisan
  upstream masih ada tetapi isinya basi terhadap README utama
  (branding, tautan, dan fitur lama).
- Upstream dulu membawa sekitar 35 locale; repo ini memangkasnya
  menjadi en+id saja (`src/i18n/config.js`: LOCALES [en, id],
  default en, locale lain dinormalisasi ke en).

## Gap

- Literal `translate()` baru bisa lolos tanpa entri kamus; tes paritas
  menutupnya untuk literal string statis di `src/` dalam tiga gaya
  kutip (double, `translate('...')` single, dan backtick tanpa ${),
  tetapi key dinamis/template `${...}` tidak tercakup.
- Dashboard legacy mencampur tiga sumber teks: kamus literal,
  hardcoded Indonesia, dan hardcoded Inggris; belum ada satu bahasa
  sumber yang dinyatakan.
- Dashboard v2 tidak bisa diganti bahasanya sama sekali (ID-only),
  berbeda dari legacy yang punya toggle en/id.
- 28 label nav gitbook tampil sama di EN dan ID, termasuk label
  Indonesia (Peringkat Gratis, Gamifikasi, Log Keamanan) di halaman EN.
- README `i18n/*` basi bisa menyesatkan pembaca bahasa lain dan
  menautkan situs/branding lama.
- Format tanggal/angka dan atribut `lang` HTML belum diaudit tuntas
  di semua permukaan (legacy, v2, gitbook).

## Keputusan terbuka untuk user

1. Locale: pulihkan sebagian locale upstream (35 dulu), atau tetap
   en+id selamanya?
2. Dashboard v2: beri runtime i18n en/id, atau v2 tetap ID-only?
3. Bahasa sumber: teks baru ditulis Indonesia dulu atau Inggris dulu,
   dan label hardcoded legacy dimigrasikan ke kamus atau dibiarkan?
4. README `i18n/*`: perbarui, arsipkan, atau hapus sepuluh file basi
   itu?
5. Nav gitbook: terjemahkan 28 key literal itu sekarang, atau biarkan
   tampil sebagai key di kedua bahasa?
6. Default bahasa dan `lang` HTML: default tetap en di semua
   permukaan, atau ikuti bahasa browser/pengguna?
7. Format tanggal dan angka: satu format per locale di semua
   permukaan, atau format Indonesia tetap di v2?

Sampai keputusan itu diambil, batch berikutnya hanya boleh aditif:
tambah entri kamus yang hilang, jaga paritas file/tes, dan jangan
menghapus key kandidat basi atau menerjemahkan 28 nav diam-diam.
