# Claude Code

Integrasikan YurRouter dengan Claude Code CLI untuk mengarahkan request Anthropic API Anda melalui sistem routing cerdas YurRouter.

## Prasyarat

- Claude Code CLI terinstal
- YurRouter berjalan secara lokal atau cloud endpoint sudah dikonfigurasi
- API key dari dashboard YurRouter

## Pengaturan

### 1. Konfigurasi Environment Variables

Atur environment variables berikut di file konfigurasi shell Anda (`~/.bashrc`, `~/.zshrc`, atau `~/.bash_profile`):

```bash
# Base URL for YurRouter
export ANTHROPIC_BASE_URL="http://localhost:20129/v1"

# API key YurRouter — set KEDUANYA dengan nilai yang sama.
# Claude Code 2.1.353+: ANTHROPIC_AUTH_TOKEN dikirim sebagai
# Authorization: Bearer, header x-api-key hanya diisi dari
# ANTHROPIC_API_KEY.
export ANTHROPIC_AUTH_TOKEN="<api-key-dari-dashboard>"
export ANTHROPIC_API_KEY="<api-key-dari-dashboard>"

# Optional: Set default models for aliases
export ANTHROPIC_DEFAULT_OPUS_MODEL="cc/claude-opus-4-5-20251101"
export ANTHROPIC_DEFAULT_SONNET_MODEL="cc/claude-sonnet-4-5-20250929"
export ANTHROPIC_DEFAULT_HAIKU_MODEL="cc/claude-haiku-4-5-20251001"
```

### 2. Muat Ulang Konfigurasi Shell

```bash
source ~/.zshrc  # or ~/.bashrc
```

### 3. Verifikasi Konfigurasi

Periksa apakah environment variables sudah diatur dengan benar:

```bash
echo $ANTHROPIC_BASE_URL
```

## Alias Model

Claude Code mendukung alias model berikut yang dipetakan ke model YurRouter:

| Alias | Model | Environment Variable |
|-------|-------|---------------------|
| `opus` | Claude Opus 4.5 | `ANTHROPIC_DEFAULT_OPUS_MODEL` |
| `sonnet` | Claude Sonnet 4.5 | `ANTHROPIC_DEFAULT_SONNET_MODEL` |
| `haiku` | Claude Haiku 4.5 | `ANTHROPIC_DEFAULT_HAIKU_MODEL` |

## Contoh Penggunaan

### Menggunakan Alias Model

```bash
# Use Opus model
claude --model opus "Explain quantum computing"

# Use Sonnet model
claude --model sonnet "Write a Python function"

# Use Haiku model
claude --model haiku "Quick code review"
```

### Menggunakan Nama Model Lengkap

```bash
claude --model cc/claude-opus-4-5-20251101 "Your prompt here"
```

## File Pengaturan

Claude Code menyimpan konfigurasinya di `~/.claude/settings.json`. Anda dapat mengedit file ini secara manual jika diperlukan:

```json
{
  "hasCompletedOnboarding": true,
  "env": {
    "ANTHROPIC_BASE_URL": "http://localhost:20129/v1",
    "ANTHROPIC_AUTH_TOKEN": "<api-key-dari-dashboard>",
    "ANTHROPIC_API_KEY": "<api-key-dari-dashboard>"
  }
}
```

Setup dari dashboard **CLI Tools** menulis file ini otomatis, termasuk kedua variabel key di atas. Reset di dashboard menghapus `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_API_KEY`, dan mapping model default (`ANTHROPIC_DEFAULT_*_MODEL`).

## Pemecahan Masalah

### Error 401 sesudah upgrade Claude Code (2.1.353)

Sejak Claude Code 2.1.353, dengan `ANTHROPIC_BASE_URL` kustom header `x-api-key` tidak lagi diisi dari `ANTHROPIC_AUTH_TOKEN` — token itu dikirim sebagai `Authorization: Bearer`, dan `x-api-key` hanya berasal dari `ANTHROPIC_API_KEY`. YurRouter menerima dua-duanya dan memvalidasi semua kandidat key, jadi satu token basi tidak memblokir key valid di variabel sebelahnya. Kalau tetap 401:

1. Pastikan `ANTHROPIC_AUTH_TOKEN` dan `ANTHROPIC_API_KEY` sama-sama terisi API key aktif dari dashboard (samakan nilainya).
2. Periksa tidak ada nilai lama tertinggal di `~/.claude/settings.json` bagian `env` yang menimpa environment shell.
3. Restart Claude Code sesudah mengubah variabel.

### Masalah Koneksi

Jika Anda mengalami error koneksi:

1. Pastikan YurRouter sedang berjalan: `curl http://localhost:20129/health`
2. Periksa apakah environment variables sudah diatur dengan benar
3. Pastikan tidak ada firewall yang memblokir port 20129

### Model Tidak Ditemukan

Jika Anda mendapatkan error "model not found":

1. Pastikan nama model sesuai dengan konfigurasi YurRouter Anda
2. Periksa apakah koneksi provider aktif di dashboard YurRouter
3. Pastikan model tersedia di provider yang terhubung

## Cloud Endpoint

Untuk menggunakan cloud endpoint YurRouter sebagai pengganti localhost:

```bash
export ANTHROPIC_BASE_URL="https://zakirudwan.github.io/yurrouter"
```

Pastikan Anda sudah mengonfigurasi API key di dashboard cloud YurRouter.
