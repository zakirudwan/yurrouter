# Traffic Inspector

## Fungsi

Pemeriksa lalu lintas: keputusan routing terbaru dan rincian tiap request yang lewat YurRouter.

## Cara pakai langkah demi langkah

1. Klik menu **Traffic Inspector**.
2. Baca **Keputusan routing terbaru**: model mana dipilih dan kenapa.
3. Klik satu request untuk rincian: status, latensi, token, model penjawab.
4. Gunakan ini saat jawaban terasa dari model yang salah — buktinya ada di sini, bukan tebakan.

## Contoh

Request terasa lambat → Traffic menunjukkan fallback #1 gagal lalu #2 menjawab dalam 1,2 dtk. Masalahnya di model pertama, bukan jaringanmu.

## Hati-hati

Rincian request bisa memuat potongan prompt; jangan screenshot mentah-mentah ke publik.
