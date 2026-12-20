# Persona

## Fungsi Persona

Persona menyisipkan prompt preset buatanmu sendiri ke request yang
cocok, supaya gaya atau instruksi yang sama tidak perlu kamu ketik
ulang di tiap client. Preset ditempelkan lewat binding ke salah satu
dari lima scope — `global`, `apiKey`, `combo`, `provider`, `model` —
atau cocok lewat keyword. Tidak ada preset bawaan: kartu menampilkan
belum ada preset sampai kamu mengisi sendiri, dan YurRouter tidak
menyediakan teks persona siap pakai.

Kartunya bernama **Prompt Injection / Persona semua scope** di halaman
[Settings](../settings/) (Profil), tepat di bawah kartu Fitur tempat
flag-nya dinyalakan.

## Sebelum mulai: nyalakan flag Persona

Flag `persona` default **OFF** (mati). Persona tidak akan terpasang
sebelum flag itu kamu nyalakan di kartu Fitur di halaman
[Settings](../settings/), walaupun preset dan binding sudah tersimpan.
Menekan **Simpan persona** hanya menyimpan preset dan binding —
simpan **tidak** menyalakan flag. Urutan aman: buat preset, tempelkan
ke scope, tekan **Simpan persona**, lalu nyalakan flag **Persona**
di kartu Fitur di atasnya. Mematikan flag lagi menghentikan semua
persona tanpa menghapus preset atau binding kamu.

## Buat preset

1. Di kartu **Prompt Injection / Persona semua scope**, tekan
   **+ Tambah preset**.
2. Isi **Nama preset** (nama yang kamu baca, mis. Jawab ringkas) dan
   **Id preset** (kunci pendek unik, mis. `ringkas`). Id kosong dibuat
   otomatis dari nama; id yang dipakai dua kali ditolak saat simpan.
3. Isi **Prompt persona (system terdepan)** dengan teks persona.
   Prompt dibatasi 32000 karakter.
4. Pilih **Posisi** dan **Mode** (lihat bagian masing-masing di
   bawah). **Mode** bawaan adalah **System prompt**.
5. Tekan **Simpan persona**.

Maksimal 50 preset tersimpan. Preset tanpa prompt (dan bukan mode
chat-script) ditolak saat simpan, bukan dibuang diam-diam.

## Tempelkan preset ke scope

Binding menempelkan satu preset ke satu kunci di satu scope. Di tiap
bagian scope, tekan tombol tambah binding scope itu, isi kuncinya,
pilih **Preset**, lalu atur **Aktif** dan **Eksklusif**:

- **Global** (scope `global`): semua request kena. Kunci binding isi
  `*`.
- **Per API key** (scope `apiKey`): hanya key itu yang kena. Kunci
  binding adalah id key dari halaman Endpoint.
- **Per combo** (scope `combo`): semua isi combo itu kena. Kunci
  binding adalah nama combo.
- **Per provider** (scope `provider`): semua model provider itu kena.
  Kunci binding adalah id provider.
- **Per model** (scope `model`): hanya model itu yang kena. Kunci
  binding adalah `provider/model` persis.

Maksimal 200 binding per scope. Binding tanpa kunci, kunci duplikat
dalam satu scope, atau binding ke preset yang tidak ada ditolak saat
simpan. **Aktif** mati berarti binding itu menolak persona (lihat
dua bagian berikutnya — akibatnya beda antara stacking mati dan
nyala). **Eksklusif** hanya berlaku saat stacking nyala.

Tiap scope juga punya saklar **Scope aktif** (`scopeEnabled`).
Mematikannya melewati scope itu saja; itu **bukan** opt-out (bedanya
dijelaskan di bagian stacking).

## Cara pemenang dipilih saat stacking mati

Saklar **Tumpuk (stacking) semua scope aktif** mati adalah bawaan.
Hanya **satu** pemenang yang terpasang, dipilih menurut prioritas:

`combo > provider > model > apiKey > global > keyword`

Binding cocok dengan prioritas tertinggi yang memutuskan. Penting:
binding penentu itu tetap memblokir scope di bawahnya dan keyword
walaupun ia sendiri tidak eligible — misalnya binding combo yang
**Aktif**-nya mati, menunjuk preset yang hilang, atau presetnya
ter-exclude berarti **tidak ada persona sama sekali** untuk request
itu, bukan jatuh ke binding provider. Jadi binding mati di scope
tinggi adalah cara menolak persona dari scope bawah.

**Eksklusif** diabaikan saat stacking mati; nilai itu boleh disiapkan
dulu dan baru berlaku saat stacking dinyalakan. Scope yang
**Scope aktif**-nya mati dilewati, jadi scope di bawahnya masih bisa
memutuskan.

Contoh: binding combo menunjuk preset A dan binding provider menunjuk
preset B, keduanya cocok. Yang terpasang hanya A. Kalau binding combo
itu dimatikan (**Aktif** mati), tidak ada yang terpasang — B tidak
menggantikannya.

## Tumpuk lapis saat stacking nyala

Nyalakan **Tumpuk (stacking) semua scope aktif** supaya semua lapis
yang cocok disisipkan berurutan:

`global → apiKey → combo → provider → model → keyword`

Tiga aturan yang sering tertukar:

- **Binding mati yang cocok = opt-out total selama scope-nya aktif.**
  Satu saja binding cocok dengan **Aktif** mati membatalkan semua lapis
  stacking, termasuk keyword. Ini penolakan eksplisit, bukan sekadar
  melewati scope itu. Kalau **Scope aktif** binding itu yang mati, ia
  tidak meng-opt-out: lapis global tetap terpasang (bila global sendiri
  nyala) dan kandidat mati itu dibuang sebagai `scope-disabled`.
- **Eksklusif menang sendiri.** Bila ada binding **Eksklusif** yang
  eligible, yang pertama menurut prioritas scope
  (`combo > provider > model > apiKey > global`) terpasang sendirian
  dan lapis lain ditekan.
- **`scopeEnabled` mati = scope dilewati, bukan opt-out.** Mematikan
  **Scope aktif** pada satu scope hanya melewati scope itu; scope lain
  tetap menumpuk seperti biasa.

Contoh bedanya: binding global menunjuk preset A, binding combo
menunjuk preset B. Kalau **Scope aktif** combo dimatikan, A tetap
terpasang sendirian. Tapi kalau binding combo tetap ada dengan
**Aktif** mati, itu opt-out total — A pun tidak terpasang.

Total teks system dari semua lapis dibatasi 64000 karakter; lapis yang
membuat total melewati batas itu tidak terpasang. Preset yang sama
atau teks yang sama persis tidak disisipkan dua kali.

## Pilih posisi prepend atau append

**Posisi** tiap preset menentukan di mana teksnya ditaruh terhadap
system prompt yang sudah ada:

- **Prepend (depan)** (`prepend`, bawaan): teks persona ditaruh di
  depan system prompt.
- **Append (belakang)** (`append`): teks persona ditaruh di belakang
  system prompt.

Saat stacking nyala, lapis `prepend` dan lapis `append` masing-masing
mengikuti urutan tumpukan di atas. Preset yang tidak memilih posisi
diperlakukan sebagai `prepend`.

## Pakai mode chat-script

Mode chat-script menyisipkan riwayat percakapan contoh (user/assistant)
alih-alih satu teks system. Syaratnya:

1. Nyalakan saklar global **Chat-script (riwayat sisipan)** di kartu.
   Tanpa saklar ini, preset chat-script tidak pernah terpasang,
   walaupun binding-nya cocok.
2. Pada preset, set **Mode** ke **Chat-script** dan isi script JSON:
   array bergantian `user` lalu `assistant`, mulai dari `user`,
   berakhir di `assistant`, minimal 2 turn.
3. Tempelkan preset itu ke scope seperti biasa, lalu tekan
   **Simpan persona**.

Hanya ada **1 slot** chat-script per request: preset chat-script
pertama yang terpilih mengisi slot itu, sisanya tidak terpasang.
Batas script: maksimal 20 turn, 8000 karakter per turn, dan 64000
karakter total. Form menolak simpan bila script melewati batas itu
atau urutan role-nya salah — perbaiki script-nya, bukan berharap
dipotong diam-diam.

## Keyword, exclude, dan exclude global

Selain binding, preset bisa cocok lewat `keywords` dan ditolak lewat
`excludes`. Keduanya adalah daftar rule dengan mode `contains`
(mengandung), `exact` (sama persis), atau `prefix` (diawali), dan
pencocokannya tidak peka huruf besar/kecil (case-insensitive). Rule
dicek ke identitas request `[combo, model, provider]` — bukan ke
apiKey dan bukan ke global.

- Keyword adalah lapis terakhir: ia hanya menang bila tidak ada
  binding yang memutuskan (stacking mati) atau sebagai lapis penutup
  tumpukan (stacking nyala).
- `excludes` pada preset menolak preset itu sendiri bila cocok.
- `globalExcludes` menang atas semuanya: bila cocok, tidak ada
  persona apa pun yang terpasang, dari scope mana pun maupun keyword.
  Maksimal 100 rule `globalExcludes`.

Catatan penting: `keywords`, `excludes`, dan `globalExcludes` scoped
**tidak diedit dari kartu** Persona. Kartu mempertahankan nilai yang
sudah ada apa adanya supaya tidak hilang; mengubahnya dilakukan lewat
API atau config, bukan dari kartu ini.

Persona legacy per-combo itu terpisah: di halaman Routing legacy, tiap
combo bisa membawa preset JSON — termasuk `keywords`-nya — yang diedit
di **Preset persona (array JSON)** di sana, bukan di kartu Persona.
Saat stacking mati, preset legacy itu duduk
di bawah binding combo dan di atas provider dalam prioritas; saat
stacking nyala, ia mengambil posisi lapis combo. Gerbang keyword:
preset keyword scoped hanya hidup bila minimal satu binding ada di
scope mana pun, atau bila persona
legacy per-combo aktif — config scoped yang isinya keyword saja tanpa
binding sama sekali tidak akan jalan.

## Kenapa persona tidak terpasang

Cek berurutan: flag **Persona** sudah nyala? Preset dan binding sudah
ditekan **Simpan persona**? Kunci binding persis cocok (nama combo,
id provider, `provider/model`, id key, atau `*` untuk global)?
**Scope aktif** scope itu nyala? Binding **Aktif** nyala?

Alasan internal kenapa satu kandidat persona tidak terpasang memakai
nama-nama berikut. Kelompokkan menurut tindakannya:

- Ditolak aturan global/scope: `global-exclude` (cocok
  `globalExcludes` — ubah rule-nya lewat API/config),
  `scope-disabled` (**Scope aktif** mati — nyalakan lagi bila memang
  mau dipakai), `binding-disabled` (**Aktif** mati — ini opt-out
  yang disengaja; nyalakan binding atau hapus binding itu).
- Preset bermasalah: `preset-missing` (binding menunjuk preset yang
  tidak ada — buat presetnya atau arahkan binding ke preset lain),
  `preset-invalid` (preset tidak sah, mis. tanpa prompt atau script
  rusak — perbaiki presetnya), `preset-excluded` (cocok `excludes`
  preset itu sendiri).
- Kalah seleksi: `superseded` (scope lain yang memutuskan saat
  stacking mati, atau opt-out total saat stacking nyala),
  `exclusive-suppressed` (ada binding **Eksklusif** yang menang
  sendiri saat stacking nyala).
- Duplikat atau penuh saat perakitan: `duplicate-preset` (preset sama
  sudah terpasang dari lapis lain), `duplicate-text` (teks sama
  persis sudah terpasang), `total-cap-exceeded` (total system akan
  melewati 64000 karakter — pendekkan prompt atau kurangi lapis).
- Chat-script: `chat-script-disabled` (saklar **Chat-script
  (riwayat sisipan)** mati), `chat-script-slot-taken` (slot tunggal
  sudah diisi preset chat-script lain).

Nama-nama itu adalah kosakata alasan internal untuk membantu kamu
mendiagnosis dari aturan di halaman ini; halaman ini tidak menjanjikan
tampilan daftar alasan tersebut di UI atau API.

## Pemecahan masalah dan Hati-hati

- Persona tidak jalan sama sekali: hampir selalu flag **Persona**
  belum dinyalakan di kartu Fitur. **Simpan persona** tidak
  menyalakannya.
- Persona scope bawah tidak pernah muncul: periksa binding scope atas
  yang cocok tapi mati/hilang/ter-exclude — saat stacking mati ia
  memblokir, saat stacking nyala binding mati adalah opt-out total.
  Beda dengan **Scope aktif** mati yang hanya melewati scope itu.
- **Eksklusif** tidak berpengaruh: stacking harus nyala dulu.
- Chat-script tidak muncul: saklar **Chat-script (riwayat sisipan)**
  harus nyala, script harus bergantian user/assistant mulai user
  berakhir assistant, dan hanya satu slot yang tersedia.
- Batas yang perlu diingat: prompt 32000 karakter, total system 64000
  karakter, 50 preset, 200 binding per scope, 100 `globalExcludes`,
  script 20 turn / 8000 per turn / 64000 total.

Hati-hati: persona mengubah instruksi yang dilihat model di tiap
request yang cocok, termasuk request dari client lain yang memakai
key, combo, provider, atau model yang sama. Tulis preset seperlunya,
uji di scope sempit dulu (mis. **Per model** atau **Per API key**)
sebelum **Global**, dan matikan flag **Persona** bila hasilnya tidak
sesuai — preset dan binding kamu tetap tersimpan untuk diperbaiki.
