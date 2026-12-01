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
  "baseUrl": "http://localhost:20129/v1",
  "defaultModel": "sonnet"
}
```

## Pemecahan Masalah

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
