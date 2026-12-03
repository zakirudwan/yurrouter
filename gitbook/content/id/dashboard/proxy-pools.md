# Proxy Pools

## Fungsi

Kumpulan proxy keluar dan relay, supaya request upstream lewat jalur jaringan tertentu dan dirotasi.

## Cara pakai langkah demi langkah

1. Klik menu **Proxy Pools**.
2. Tambah pool, lalu isi proxy satu per satu atau impor massal.
3. Deploy relay bila ingin jalur keluar lewat relay (mis. Cloudflare Worker).
4. Aktif/nonaktifkan pool sesuai kebutuhan; saring status untuk daftar panjang.
5. Pilih pool pada koneksi yang membutuhkannya.

## Contoh

Provider memblokir IP server → request koneksi itu lewat pool-rumah, koneksi lain tetap langsung.

## Hati-hati

Proxy pihak ketiga bisa melihat metadata lalu lintas; pakai proxy yang kamu percaya.
