# MITM

## Fungsi

Server MITM lokal untuk tool yang tidak bisa diarahkan lewat base URL biasa; lalu lintasnya dibelokkan ke YurRouter dengan sertifikat lokal.

## Cara pakai langkah demi langkah

1. Klik menu **MITM**.
2. Nyalakan server MITM.
3. Pasang/trust sertifikat lokalnya (di Termux jalurnya khusus `$PREFIX`, tanpa sudo).
4. Arahkan tool yang didukung ke jalur MITM; status health menunjukkan server jalan.
5. Kalau port 443 sudah dipakai, hentikan proses lain itu dulu atau ikuti petunjuk di halaman.

## Contoh

Tool desktop tanpa pengaturan base URL tetap bisa lewat YurRouter lewat MITM, tercatat di Usage.

## Hati-hati

Hanya pasang sertifikat MITM di perangkatmu sendiri dan matikan servernya bila tidak dipakai.
