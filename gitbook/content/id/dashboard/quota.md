# Quota Tracker

## Fungsi

Sisa kuota tiap koneksi provider dan kuota Free Pool per key, beserta waktu resetnya.

## Cara pakai langkah demi langkah

1. Klik menu **Quota Tracker**.
2. Saring per provider/akun/status bila daftarnya panjang.
3. Baca sisa kuota dan hitung mundur reset tiap koneksi.
4. Koneksi yang hampir habis ditandai — YurRouter melewatinya begitu habis, jadi tidak perlu panik, tapi siapkan cadangan.
5. Bagian **Free Pool — Kuota per Key** menunjukkan kuota gratis per API key YurRouter.
6. Atur auto-ping bila ingin jendela kuota provider tertentu mulai/reset pada jadwalmu.

## Contoh

Akun-1 sisa 18% reset besok, akun-2 sisa 72%. Request tetap jalan lewat akun-2; kamu tahu dari sekarang kapan akun-1 pulih.

## Hati-hati

Kuota yang ditampilkan mengikuti data provider; provider tanpa API kuota bisa tampil tidak lengkap.
