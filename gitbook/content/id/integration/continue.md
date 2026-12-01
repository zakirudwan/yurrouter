# Continue

Integrasikan YurRouter dengan ekstensi Continue untuk menghadirkan bantuan AI langsung di dalam Visual Studio Code.

## Prasyarat

- Visual Studio Code terinstal
- Ekstensi Continue terinstal dari VSCode marketplace
- API key YurRouter dari [dashboard](http://localhost:20129/dashboard)
- YurRouter berjalan (lokal atau cloud)

## Langkah Konfigurasi

### 1. Buka Konfigurasi Continue

1. Buka VSCode
2. Tekan `Cmd+Shift+P` (Mac) atau `Ctrl+Shift+P` (Windows/Linux)
3. Ketik "Continue: Open Config" lalu pilih
4. Ini akan membuka `~/.continue/config.json`

### 2. Tambahkan Konfigurasi Model YurRouter

Tambahkan konfigurasi berikut ke `config.json` Anda:

**Pengaturan Satu Model:**
```json
{
  "models": [
    {
      "title": "YurRouter - Claude Opus",
      "provider": "openai",
      "model": "cc/claude-opus-4-5-20251101",
      "apiKey": "your-api-key-from-dashboard",
      "apiBase": "http://localhost:20129/v1"
    }
  ]
}
```

**Pengaturan Beberapa Model:**
```json
{
  "models": [
    {
      "title": "YurRouter - Claude Opus (Best)",
      "provider": "openai",
      "model": "cc/claude-opus-4-5-20251101",
      "apiKey": "your-api-key-from-dashboard",
      "apiBase": "http://localhost:20129/v1"
    },
    {
      "title": "YurRouter - Claude Sonnet (Balanced)",
      "provider": "openai",
      "model": "cc/claude-sonnet-4-20250514",
      "apiKey": "your-api-key-from-dashboard",
      "apiBase": "http://localhost:20129/v1"
    },
    {
      "title": "YurRouter - DeepSeek Chat (Code)",
      "provider": "openai",
      "model": "cx/deepseek-chat",
      "apiKey": "your-api-key-from-dashboard",
      "apiBase": "http://localhost:20129/v1"
    },
    {
      "title": "YurRouter - Claude Haiku (Fast)",
      "provider": "openai",
      "model": "cc/claude-haiku-4-20250514",
      "apiKey": "your-api-key-from-dashboard",
      "apiBase": "http://localhost:20129/v1"
    }
  ]
}
```

**Untuk YurRouter Cloud:**
Ganti `apiBase` dengan:
```json
"apiBase": "http://localhost:20129/v1"
```

### 3. Simpan dan Muat Ulang

1. Simpan file konfigurasi
2. Muat ulang jendela VSCode: `Cmd+Shift+P` → "Developer: Reload Window"
3. Ekstensi Continue akan memuat konfigurasi baru

### 4. Pilih Model

1. Buka sidebar Continue (klik ikon Continue di panel kiri)
2. Klik dropdown pemilih model di bagian atas
3. Pilih model YurRouter yang Anda inginkan

## Model yang Tersedia

### Model Claude (Anthropic)
- `cc/claude-opus-4-5-20251101` - Paling mumpuni, terbaik untuk tugas kompleks
- `cc/claude-sonnet-4-20250514` - Performa dan kecepatan seimbang
- `cc/claude-haiku-4-20250514` - Paling cepat, cocok untuk tugas sederhana

### Model DeepSeek
- `cx/deepseek-chat` - Sangat baik untuk pembuatan kode
- `cx/deepseek-reasoner` - Terbaik untuk pemecahan masalah kompleks

### Model GLM (Zhipu AI)
- `glm/glm-4-plus` - Bahasa Mandarin dan Inggris tingkat lanjut
- `glm/glm-4-flash` - Respons cepat

## Contoh Penggunaan

### Penjelasan Kode
1. Pilih kode di editor
2. Buka sidebar Continue
3. Ketik: "Explain this code"
4. Model: `cc/claude-sonnet-4-20250514`

### Pembuatan Kode
1. Buka sidebar Continue
2. Ketik: "Create a React component for user profile card"
3. Model: `cx/deepseek-chat`

### Refactoring
1. Pilih kode yang akan di-refactor
2. Ketik: "Refactor this to use async/await"
3. Model: `cc/claude-sonnet-4-20250514`

### Perbaikan Bug
1. Pilih kode bermasalah
2. Ketik: "Find and fix the bug in this code"
3. Model: `cx/deepseek-reasoner`

## Konfigurasi Lanjutan

### Prompt Sistem Kustom

Tambahkan prompt sistem kustom untuk perilaku tertentu:

```json
{
  "models": [
    {
      "title": "YurRouter - Code Expert",
      "provider": "openai",
      "model": "cx/deepseek-chat",
      "apiKey": "your-api-key",
      "apiBase": "http://localhost:20129/v1",
      "systemMessage": "You are an expert programmer. Always provide clean, well-documented code with best practices."
    }
  ]
}
```

### Temperature dan Parameter

Sesuaikan perilaku model dengan parameter:

```json
{
  "models": [
    {
      "title": "YurRouter - Creative Writer",
      "provider": "openai",
      "model": "cc/claude-opus-4-5-20251101",
      "apiKey": "your-api-key",
      "apiBase": "http://localhost:20129/v1",
      "temperature": 0.9,
      "topP": 0.95
    }
  ]
}
```

### Penyedia Konteks (Context Providers)

Konfigurasi konteks apa yang dikirim Continue ke model:

```json
{
  "contextProviders": [
    {
      "name": "code",
      "params": {
        "maxLines": 100
      }
    },
    {
      "name": "diff",
      "params": {}
    },
    {
      "name": "terminal",
      "params": {}
    }
  ]
}
```

## Pintasan Keyboard

- `Cmd+L` (Mac) / `Ctrl+L` (Windows/Linux) - Buka obrolan Continue
- `Cmd+I` (Mac) / `Ctrl+I` (Windows/Linux) - Edit inline
- `Cmd+Shift+R` (Mac) / `Ctrl+Shift+R` (Windows/Linux) - Buat ulang respons

## Pemecahan Masalah

### Model Tidak Merespons
- Periksa YurRouter berjalan: `curl http://localhost:20129/health`
- Verifikasi API key di config.json
- Periksa VSCode Developer Console untuk error: `Help` → `Toggle Developer Tools`

### Model yang Dipilih Salah
- Klik dropdown model di sidebar Continue
- Pilih model YurRouter yang benar
- Nama model harus sama persis (case-sensitive)

### Konfigurasi Tidak Termuat
- Verifikasi sintaks JSON valid (gunakan validator JSON)
- Periksa lokasi file: `~/.continue/config.json`
- Muat ulang jendela VSCode setelah perubahan

### Performa Lambat
- Beralih ke model yang lebih cepat (haiku, flash)
- Kurangi ukuran konteks di contextProviders
- Periksa latensi jaringan ke YurRouter

## Praktik Terbaik

### Strategi Pemilihan Model
- **Edit cepat**: Gunakan `cc/claude-haiku-4-20250514`
- **Pembuatan kode**: Gunakan `cx/deepseek-chat`
- **Refactoring kompleks**: Gunakan `cc/claude-opus-4-5-20251101`
- **Pemecahan masalah**: Gunakan `cx/deepseek-reasoner`

### Manajemen Konteks
- Pilih hanya kode yang relevan sebelum bertanya
- Gunakan prompt yang spesifik dan jelas
- Pecah tugas kompleks menjadi langkah-langkah yang lebih kecil

### Optimasi Biaya
- Gunakan model yang lebih cepat/murah untuk tugas sederhana
- Batasi ukuran konteks jika memungkinkan
- Simpan respons yang sering digunakan ke cache

## Langkah Selanjutnya

- [Konfigurasi Cursor](cursor.md) untuk integrasi IDE yang lebih baik
- [Siapkan Roo](roo.md) untuk asisten AI
- [Jelajahi penggunaan CLI](../cli/basic-usage.md)
- [Pelajari pemilihan model](../models/overview.md)
