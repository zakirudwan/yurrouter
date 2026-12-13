# Settings

## Fungsi

Pengaturan akun dan sistem (halaman Profil): keamanan, webhook, feature flag, bahasa, backup, sesi & server — termasuk tombol restart router sejak 1.5.0.

## Cara pakai langkah demi langkah

1. Klik menu **Settings** (grup System).
2. **Ringkasan**: versi YurRouter dan tombol **Restart router** (1.5.0) — halaman dimuat ulang otomatis begitu server menjawab lagi.
3. **Keamanan akun**: password, wajib login, dan Autentikasi Dua Faktor (TOTP).
4. **Webhook**: target Telegram/Discord/Slack/generic untuk kabar kejadian penting.
5. **Fitur (feature flag)**: 21 flag pipeline, default mati, berlaku tanpa restart.
6. **Keamanan sistem** & **Backup Terenkripsi**: cadangan terenkripsi untuk dipindah/dipulihkan.
7. **Language**: bahasa dashboard Indonesia/English.
8. **Sesi & server**, **Strategi akun & combo**, **Proxy keluar**: sesi aktif, strategi bawaan, dan proxy semua request keluar.

## Contoh

Habis mengubah konfigurasi besar → klik Restart router, tunggu halaman kembali, cek versi tetap 1.10.0 di Ringkasan.

## Hati-hati

Restart memutus request yang sedang berjalan; lakukan saat tidak ada tugas penting. Feature flag default mati memang disengaja — nyalakan satu-satu.
