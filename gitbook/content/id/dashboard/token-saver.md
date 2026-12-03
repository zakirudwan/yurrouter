# Token Saver

## Fungsi

Penghemat token: prompt (terutama output git/grep/ls/tree/logs) dipampatkan sebelum dikirim ke model, jadi token input jauh lebih sedikit.

## Cara pakai langkah demi langkah

1. Klik menu **Token Saver**.
2. Nyalakan kompresi prompt; status proxy Headroom harus terjangkau (pasang dulu bila diminta, lalu Start).
3. Atur timeout bila perlu (bawaan 3000 ms).
4. System prompt kustom hanya bila kamu memang ingin prompt tambahan disisipkan.
5. Bagian PXPIPE di halaman ini menautkan ke menu PXPIPE untuk kompresi prompt sebagai gambar.
6. Pantau token terhemat dan estimasi hematnya di rupiah.

## Contoh

Output `git log` 500 baris dipampatkan sebelum ke model: jawaban tetap relevan, token input turun drastis.

## Hati-hati

Kompresi bisa membuang detail; untuk tugas yang butuh teks persis kata-per-kata, matikan sementara.
