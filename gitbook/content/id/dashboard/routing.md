# Routing

## Fungsi

Otak smart routing `auto/smart`: tangga model, ambang ringan/berat, shadow mode, dan alasan tiap keputusan. Tugas ringan tidak pernah menyentuh model berat.

## Cara pakai langkah demi langkah

1. Klik menu **Routing**.
2. Lihat **Konfigurasi aktif**: ambang ringan, ambang berat, budget per request dan bulanan per key.
3. Baca **Tangga model**: power, tingkat, capability, dan harga tiap model.
4. Aturan diputuskan dulu; judge kecil hanya untuk zona abu-abu di antara ringan dan berat.
5. Nyalakan **shadow mode** untuk menguji threshold baru tanpa mengubah routing sungguhan.
6. Saat 5xx/rate limit, router bergerak menyamping di tier yang sama, bukan lompat ke model mahal.
7. Bagian **Kenapa model ini dipilih** menjelaskan keputusan terakhir dan alternatifnya.

## Contoh

Prompt 'perbaiki typo ini' = ringan → model murah. Prompt 'rancang arsitektur migrasi' = berat → model kuat. Keduanya dipanggil sebagai `auto/smart`.

## Hati-hati

Ubah ambang sedikit-sedikit dan uji lewat shadow mode; ambang agresif bisa mengirim tugas berat ke model lemah.
