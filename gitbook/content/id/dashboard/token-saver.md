# Token Saver

## Fungsi

Penghemat token. Bagian utamanya, **RTK**, menyala secara bawaan
(default ON) dan hanya memampatkan isi **tool_result** (output
git/grep/ls/tree/log dan sejenisnya) sebelum dikirim ke model.
Pesan user, system prompt, dan hasil tool yang error tidak
diutak-atik RTK. Semua saver bersifat **fail-open**: bila kompresi
gagal atau hasilnya tidak lebih kecil, teks asli dikirim apa adanya.

**Headroom** adalah proxy kompresi eksternal yang **opsional** —
RTK tetap jalan tanpa Headroom. Pasang/start Headroom hanya bila
kamu memang ingin kompresi tambahan lewat proxy itu.

## Cara pakai langkah demi langkah

1. Klik menu **Token Saver**.
2. RTK sudah menyala bawaan; matikan hanya bila kamu butuh output
   tool persis kata-per-kata.
3. (Opsional) Pasang lalu Start proxy Headroom, atur timeout bila
   perlu (bawaan 3000 ms).
4. Caveman/Ponytail/custom prompt hanya bila kamu memang ingin
   prompt gaya tambahan disisipkan.
5. Bagian PXPIPE di halaman ini menautkan ke menu PXPIPE untuk
   kompresi prompt sebagai gambar.
6. Pantau token terhemat dan estimasi hematnya di rupiah.

Per-request, client bisa mematikan semua token saver (RTK, Headroom,
Caveman, Ponytail, custom prompt, PXPIPE) dengan header
`x-yurrouter-token-saver: off` (alias lama `X-9Router-Token-Saver`
juga diterima).

## Contoh

Output `git log` 500 baris di tool_result dipampatkan sebelum ke
model: jawaban tetap relevan, token input turun drastis.

## Hati-hati

- Kompresi bisa membuang detail; untuk tugas yang butuh teks persis
  kata-per-kata, matikan sementara atau pakai header bypass di atas.
- **REA allow**: menghapus paragraf security-policy bawaan dari
  system prompt dan menyuntik panduan REA di tiap request, semua
  client. Ini melonggarkan pagar keamanan model — nyalakan hanya
  bila kamu paham dan memang menginginkannya.
