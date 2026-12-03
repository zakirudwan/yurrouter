# Combo & Vision Adapter

## Fungsi

Satu nama model buatanmu yang isinya beberapa model asli. Tool AI cukup memanggil nama combo; YurRouter memilih model di dalamnya sesuai strategi combo itu. Vision Adapter adalah bagian combo untuk request bergambar.

## Cara pakai langkah demi langkah

1. Klik menu **Combo & Vision Adapter**.
2. Klik buat combo, beri nama yang akan dipanggil tool, mis. `kerja-harian`.
3. Tambahkan model satu per satu lewat pemilih model. Urutan daftar = urutan coba pada strategi Fallback.
4. Susun urutan dari yang paling kamu inginkan duluan (mis. kuat → murah → gratis).
5. Pilih **strategi** combo: Fallback, Putaran Bulat, Smart Router, Fusi, atau P2C (pengertian tiap strategi ada di preview dashboard — klik pilihannya di sana).
6. Simpan. Nama combo sekarang muncul sebagai model yang bisa dipanggil.
7. Di tool AI, isi model dengan `kerja-harian`. Selesai — tool tidak perlu tahu isi combo-nya.
8. Untuk gambar: atur Vision Adapter supaya request bergambar dialihkan ke model yang bisa melihat.

## Contoh

Combo `kerja-harian` isi: 1) model-kuat, 2) model-murah, 3) model-gratis, strategi Fallback. Pagi kuota model-kuat penuh → dijawab model-kuat. Sore habis → otomatis model-murah, lalu model-gratis. Tool tetap memanggil `kerja-harian`.

## Hati-hati

Selalu akhiri combo dengan model gratis/murah sebagai jaring pengaman, dan jangan buat combo yang isinya cuma satu model tanpa cadangan kalau tujuannya anti-mentok.
