# Cursor

Integrasikan YurRouter dengan Cursor IDE untuk mengarahkan request AI Anda melalui sistem routing cerdas YurRouter.

## Prasyarat

- Cursor IDE terinstal
- Akun Cursor Pro (diperlukan untuk custom API endpoint)
- Cloud endpoint YurRouter sudah dikonfigurasi
- API key dari dashboard YurRouter

## ⚠️ Catatan Penting

> **Cloud Endpoint Wajib**: Cursor mengarahkan request melalui servernya sendiri dan tidak mendukung localhost endpoint. Anda harus menggunakan cloud endpoint YurRouter: `https://zakirudwan.github.io/yurrouter`

> **Cursor Pro Wajib**: Fitur ini memerlukan akun Cursor Pro untuk menggunakan custom API endpoint.

## Pengaturan

### 1. Buka Pengaturan Cursor

1. Buka Cursor IDE
2. Buka **Settings** (Cmd/Ctrl + ,)
3. Buka bagian **Models**

### 2. Aktifkan OpenAI API

1. Cari opsi **OpenAI API key**
2. Aktifkan toggle untuk mengaktifkan konfigurasi custom API

### 3. Konfigurasi Base URL

Atur base URL ke cloud endpoint YurRouter:

```
https://zakirudwan.github.io/yurrouter
```

**Langkah-langkah:**
1. Di pengaturan Models, cari kolom **Base URL**
2. Masukkan: `https://zakirudwan.github.io/yurrouter`
3. Klik **Save**

### 4. Tambahkan API Key

1. Di kolom **API Key**, masukkan API key YurRouter Anda
2. Anda dapat menemukan API key di dashboard YurRouter pada **Settings → API Keys**
3. Klik **Save**

### 5. Tambahkan Custom Model

1. Klik tombol **View All Models**
2. Klik **Add Custom Model**
3. Masukkan nama model dari konfigurasi YurRouter Anda (mis., `gpt-4`, `claude-opus-4-5`, dll.)
4. Klik **Add**

### 6. Pilih Model

1. Di antarmuka chat Cursor, klik dropdown pemilih model
2. Pilih custom model Anda dari daftar
3. Mulai gunakan YurRouter dengan Cursor!

## Contoh Konfigurasi

Pengaturan Cursor Anda seharusnya terlihat seperti ini:

```
OpenAI API: ✓ Enabled
Base URL: https://zakirudwan.github.io/yurrouter
API Key: sk-yurrouter-xxxxxxxxxxxxx
Custom Models: gpt-4, claude-opus-4-5, gemini-2.0-flash
```

## Model yang Tersedia

Anda dapat menggunakan model apa pun yang dikonfigurasi di dashboard YurRouter Anda. Contoh umum:

| Nama Model | Provider | Deskripsi |
|------------|----------|-------------|
| `gpt-4` | OpenAI | GPT-4 Turbo |
| `gpt-4o` | OpenAI | GPT-4 Optimized |
| `claude-opus-4-5` | Anthropic | Claude Opus 4.5 |
| `claude-sonnet-4-5` | Anthropic | Claude Sonnet 4.5 |
| `gemini-2.0-flash` | Google | Gemini 2.0 Flash |

## Penggunaan

### Antarmuka Chat

1. Buka chat Cursor (Cmd/Ctrl + L)
2. Pilih model Anda dari dropdown
3. Mulai chat dengan AI melalui YurRouter

### Pembuatan Kode Inline

1. Pilih kode di editor Anda
2. Tekan Cmd/Ctrl + K
3. Masukkan prompt Anda
4. Cursor akan menggunakan YurRouter untuk membuat kode

### Penjelasan Kode

1. Pilih kode di editor Anda
2. Tekan Cmd/Ctrl + L
3. Tanyakan "Explain this code"
4. Dapatkan penjelasan berbasis AI melalui YurRouter

## Pemecahan Masalah

### Error "Invalid API Key"

1. Periksa API key Anda di dashboard YurRouter
2. Pastikan Anda menyalin seluruh key termasuk awalan `sk-yurrouter-`
3. Periksa apakah API key belum kedaluwarsa
4. Coba buat ulang API key baru

### Error "Model Not Found"

1. Pastikan nama model sama persis dengan konfigurasi YurRouter Anda
2. Periksa apakah koneksi provider aktif di dashboard YurRouter
3. Pastikan model tersedia di provider yang terhubung
4. Coba gunakan nama model lengkap (mis., `openai/gpt-4` sebagai pengganti `gpt-4`)

### Masalah Koneksi

1. Pastikan Anda menggunakan cloud endpoint: `https://zakirudwan.github.io/yurrouter`
2. Periksa koneksi internet Anda
3. Pastikan layanan cloud YurRouter beroperasi
4. Coba nonaktifkan VPN atau proxy jika aktif

### Localhost Tidak Berfungsi

> **Ingat**: Cursor tidak mendukung localhost endpoint. Anda harus menggunakan cloud endpoint `https://zakirudwan.github.io/yurrouter`. Jika Anda perlu menggunakan instance YurRouter lokal, pertimbangkan layanan tunneling seperti ngrok untuk mengekspos endpoint lokal Anda.

## Pengaturan Cloud Endpoint

Jika Anda menjalankan YurRouter secara lokal dan ingin menggunakannya dengan Cursor:

1. Aktifkan cloud endpoint di pengaturan YurRouter
2. Konfigurasi URL cloud endpoint Anda di dashboard YurRouter
3. Gunakan URL cloud di pengaturan Cursor
4. Pastikan instance YurRouter lokal Anda dapat diakses dari internet

## Praktik Terbaik

1. **Gunakan Alias Model**: Buat alias pendek untuk model yang sering digunakan di YurRouter
2. **Pantau Penggunaan**: Periksa dashboard YurRouter untuk statistik penggunaan dan biaya
3. **Rotasi API Key**: Rotasi API key Anda secara berkala demi keamanan
4. **Uji Model**: Coba berbagai model untuk menemukan yang terbaik untuk kasus penggunaan Anda
