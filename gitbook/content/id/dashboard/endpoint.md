# Endpoint & Key

## Fungsi

Alamat API YurRouter (`/v1`) dan keamanan endpoint-nya. Semua tool AI mengarah ke alamat ini; API key-nya dibahas terpisah di halaman API Keys supaya tidak campur.

## Cara pakai langkah demi langkah

1. Buka dashboard YurRouter (bawaan `http://localhost:20129`), login.
2. Klik menu **Endpoint & Key** di sidebar.
3. Lihat bagian **Alamat API**: Lokal untuk mesin yang sama, Tunnel untuk akses dari jaringan mana pun, Tailscale khusus perangkat di tailnet kamu.
4. Salin alamat yang sesuai kebutuhanmu.
5. Tempel alamat itu sebagai base URL di tool AI kamu (mis. `http://localhost:20129/v1`).
6. Di bagian **Keamanan endpoint**, pastikan **Wajib API key** menyala sebelum endpoint bisa dijangkau jaringan lain.

## Contoh

Tool di laptop yang sama: base URL `http://localhost:20129/v1`. Tool di HP lewat Tailscale: pakai alamat Tailscale yang tampil di halaman ini, bukan localhost.

## Hati-hati

Jangan buka Tunnel dengan Wajib API key mati — siapa pun yang tahu alamatnya bisa memakai provider kamu.
