# OpenAI Codex

Integrasikan YurRouter dengan OpenAI Codex CLI untuk mengarahkan request OpenAI API Anda melalui sistem routing cerdas YurRouter.

## Prasyarat

- OpenAI Codex CLI terinstal
- YurRouter berjalan secara lokal atau cloud endpoint sudah dikonfigurasi
- API key dari dashboard YurRouter

## Pengaturan

### 1. Konfigurasi Environment Variables

Atur environment variables berikut di file konfigurasi shell Anda (`~/.bashrc`, `~/.zshrc`, atau `~/.bash_profile`):

```bash
# Base URL for YurRouter
export OPENAI_BASE_URL="http://localhost:20129/v1"

# API Key from YurRouter dashboard
export OPENAI_API_KEY="your-yurrouter-api-key"
```

### 2. Muat Ulang Konfigurasi Shell

```bash
source ~/.zshrc  # or ~/.bashrc
```

### 3. Verifikasi Konfigurasi

Periksa apakah environment variables sudah diatur dengan benar:

```bash
echo $OPENAI_BASE_URL
echo $OPENAI_API_KEY
```

## Model yang Tersedia

YurRouter menyediakan model Codex berikut:

| Model ID | Deskripsi |
|----------|-------------|
| `cx/gpt-5.2-codex` | GPT-5.2 Codex - Versi terbaru |
| `cx/gpt-5.1-codex-max` | GPT-5.1 Codex Max - Konteks yang diperluas |

## Contoh Penggunaan

### Penggunaan Dasar

```bash
# Use GPT-5.2 Codex
codex --model cx/gpt-5.2-codex "Write a function to sort an array"

# Use GPT-5.1 Codex Max
codex --model cx/gpt-5.1-codex-max "Explain this complex algorithm"
```

### Pembuatan Kode

```bash
codex --model cx/gpt-5.2-codex "Create a REST API endpoint for user authentication"
```

### Penjelasan Kode

```bash
codex --model cx/gpt-5.1-codex-max "Explain what this code does: $(cat myfile.js)"
```

## File Konfigurasi

Anda juga dapat mengonfigurasi Codex CLI menggunakan file konfigurasi. Buat atau edit `~/.codex/config.json`:

```json
{
  "baseUrl": "http://localhost:20129/v1",
  "apiKey": "your-yurrouter-api-key",
  "defaultModel": "cx/gpt-5.2-codex"
}
```

## Pemecahan Masalah

### Error Autentikasi

Jika Anda mengalami error autentikasi:

1. Pastikan API key Anda benar di dashboard YurRouter
2. Periksa apakah environment variable `OPENAI_API_KEY` sudah diatur
3. Pastikan API key belum kedaluwarsa

### Masalah Koneksi

Jika Anda mengalami error koneksi:

1. Pastikan YurRouter sedang berjalan: `curl http://localhost:20129/health`
2. Periksa apakah environment variables sudah diatur dengan benar
3. Pastikan tidak ada firewall yang memblokir port 20129

### Model Tidak Tersedia

Jika Anda mendapatkan error "model not available":

1. Pastikan nama model sesuai dengan konfigurasi YurRouter Anda
2. Periksa apakah koneksi provider OpenAI aktif di dashboard YurRouter
3. Pastikan model tersedia di provider yang terhubung

## Cloud Endpoint

Untuk menggunakan cloud endpoint YurRouter sebagai pengganti localhost:

```bash
export OPENAI_BASE_URL="https://zakirudwan.github.io/yurrouter"
```

Pastikan Anda sudah mengonfigurasi API key di dashboard cloud YurRouter.

## Konfigurasi Lanjutan

### Timeout Kustom

```bash
export OPENAI_TIMEOUT=60  # seconds
```

### Mode Debug

Aktifkan mode debug untuk melihat log request/response secara detail:

```bash
export CODEX_DEBUG=true
codex --model cx/gpt-5.2-codex "Your prompt"
```
