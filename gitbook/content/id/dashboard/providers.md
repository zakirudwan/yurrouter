# Providers

## Fungsi

Layanan AI yang terhubung ke YurRouter. Satu provider bisa punya banyak koneksi (akun/key), dan YurRouter merotasi antar koneksi itu.

## Cara pakai langkah demi langkah

1. Klik menu **Providers**.
2. Lihat ringkasan: provider terhubung, total koneksi, koneksi error, provider di katalog.
3. Untuk menghubungkan provider baru, pilih provider dari katalog lalu ikuti jalurnya: OAuth, API key, atau cookie — tergantung providernya.
4. Provider yang sama boleh ditambah lagi sebagai koneksi kedua (akun lain).
5. Gunakan tes model untuk memastikan koneksi benar-benar jalan, bukan cuma tersimpan.
6. Koneksi error ditandai di kartu provider; perbaiki atau nonaktifkan supaya tidak dicoba terus.

## Contoh

Provider A punya 2 koneksi (akun-1, akun-2). Kuota akun-1 habis → request pindah ke akun-2 tanpa kamu mengubah apa pun di tool.

## Hati-hati

OAuth & impor massal sebagian masih di dashboard lama; menu ini menautkan ke sana bila perlu.
