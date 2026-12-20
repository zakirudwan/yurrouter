# Usage

## Fungsi

Catatan pemakaian: request, token masuk/keluar, dan estimasi biaya upstream per periode. Di halaman ini juga ada kartu **Penghematan Smart Routing** yang menunjukkan penghematan smart routing dalam rupiah.

## Cara pakai langkah demi langkah

1. Klik menu **Usage**.
2. Pilih periode (hari ini, 24 jam, dst.).
3. Baca grafik token per jam/hari untuk melihat kapan pemakaian melonjak.
4. Lihat **Model teratas** dan **Provider teratas**: siapa yang paling banyak menjawab dan biayanya.
5. Cek **Request terakhir** untuk memastikan request barusan tercatat dan model mana yang menjawab.
6. **Request berjalan** menunjukkan request yang sedang diproses saat ini juga.

## Penghematan Smart Routing dalam rupiah

Kartu **Penghematan Smart Routing** hanya ada di Usage Overview dashboard lama (legacy). Dashboard v2 tidak menghitung kartu ini; halaman Usage v2 menautkan ke dashboard lama lewat **Detail di dashboard lama** — buka tautan itu untuk melihat kartunya. Token Saver tidak menghitung penghematan rupiah; Token Saver hanya memampatkan token.

Cara membaca kartu:

1. Buka **Usage** di dashboard lama (legacy), atau dari Usage v2 klik **Detail di dashboard lama**.
2. Pilih periode di pemilih periode halaman: kartu ini tidak punya pemilih periode sendiri dan mengikuti pemilih halaman itu, yang bawaannya **Today** (`today`) — `today` bukan periode kartu, jadi kartu jatuh ke `30d` sampai kamu memilih `7d` (7 hari terakhir), `30d` (30 hari terakhir), atau `all` (semua); nilai periode lain juga jatuh ke `30d`.
3. Baca **Biaya aktual (semua request tercatat)**: biaya aktual dalam USD dan rupiah.
4. Baca **Hemat vs semua-model-termahal** dan **Hemat vs model default**: selisih baseline dikurangi biaya aktual, dalam USD dan rupiah.
5. Bila perlu, atur **Model default (baseline kedua)** di kartu itu, lalu simpan.

Metodologi angkanya:

- **Biaya aktual** adalah jumlah (Σ) semua percobaan yang tercatat di periode itu, termasuk percobaan gagal yang tercatat, eskalasi, dan penilai (judge). Hasil **Compare** dikecualikan dari penghematan.
- **Baseline semua-model-termahal**: token yang sama dihargai ulang dengan tarif termahal yang dikenal — input termahal dan output termahal diambil terpisah, jadi keduanya bisa berasal dari model yang berbeda. Ini batas atas kasar, bukan harga satu model nyata.
- **Baseline model default**: token yang sama dihargai ulang dengan tarif model default pilihan pemilik. Bila model default belum diatur, baseline ini tidak menampilkan angka (tampil belum diatur), bukan nol.
- **Hemat = baseline − biaya aktual.** Hasilnya bisa negatif bila biaya aktual lebih besar dari baseline; angka negatif ditampilkan apa adanya, tanpa clamp ke nol.
- Harga yang tidak diketahui dikeluarkan dari penjumlahan dan dihitung terpisah sebagai `unknownRows` — bukan dihitung Rp0. Kartu menunjukkan berapa request yang harganya tidak diketahui.
- Tarif berasal dari Pricing, dalam USD per 1 juta token (input dan output terpisah). Semua angka biaya adalah estimasi (label **estimasi**), bukan tagihan provider sungguhan.
- Konversi rupiah memakai satu kurs USD→IDR untuk seluruh periode, dan rupiah dibulatkan penuh (tanpa sen). Urutan sumber kurs: override manual pemilik lebih dulu, lalu cache kurs berumur di bawah 6 jam, lalu kurs live dari `open.er-api.com/v6/latest/USD`, lalu cache lama (stale) bila fetch gagal. Bila tidak ada kurs sama sekali, rupiah tampil `—` — kurs tidak pernah ditebak.

## Contoh

Biaya naik minggu ini → Model teratas menunjukkan model-kuat menjawab 80% request. Itu sinyal untuk memeriksa Routing/combo, bukan langsung menyalahkan provider.

## Hati-hati

Angka biaya adalah estimasi dari tarif Pricing; harga tidak diketahui tampil `—`, bukan dikarang. Penghematan bisa negatif dan baseline termahal bisa mencampur tarif input/output dari model berbeda, jadi baca kartu ini sebagai estimasi pembanding, bukan tagihan dan bukan janji hemat.
