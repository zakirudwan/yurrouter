# Cline

Integrasikan YurRouter dengan ekstensi Cline untuk VSCode untuk mengarahkan request AI Anda melalui sistem routing cerdas YurRouter.

## Prasyarat

- Visual Studio Code terinstal
- Ekstensi Cline terinstal dari VSCode marketplace
- YurRouter berjalan secara lokal atau cloud endpoint sudah dikonfigurasi
- API key dari dashboard YurRouter

## Pengaturan

### 1. Buka Pengaturan Cline

1. Buka Visual Studio Code
2. Buka panel ekstensi Cline (klik ikon Cline di sidebar)
3. Klik ikon **Settings** (ikon roda gigi) di panel Cline

### 2. Pilih API Provider

1. Di pengaturan Cline, cari dropdown **API Provider**
2. Pilih **Ollama** dari daftar
   - Catatan: Kami menggunakan tipe provider Ollama karena kompatibel dengan API bergaya OpenAI

### 3. Konfigurasi Base URL

Atur base URL ke endpoint YurRouter Anda:

**Untuk YurRouter Lokal:**
```
http://localhost:20129/v1
```

**Untuk YurRouter Cloud:**
```
https://zakirudwan.github.io/yurrouter
```

**Langkah-langkah:**
1. Di kolom **Base URL**, masukkan endpoint YurRouter Anda
2. Pastikan menyertakan `/v1` di akhir

### 4. Tambahkan API Key

1. Di kolom **API Key**, masukkan API key YurRouter Anda
2. Anda dapat menemukan API key di dashboard YurRouter pada **Settings → API Keys**
3. Key harus diawali dengan `sk-yurrouter-`

### 5. Pilih Model

1. Di dropdown **Model**, Anda dapat:
   - Memilih dari model yang tersedia (jika Cline mendeteksinya secara otomatis)
   - Memasukkan nama model secara manual dari konfigurasi YurRouter Anda

2. Nama model umum:
   - `gpt-4`
   - `gpt-4o`
   - `claude-opus-4-5`
   - `claude-sonnet-4-5`
   - `gemini-2.0-flash`

### 6. Simpan Konfigurasi

Klik **Save** atau tutup panel pengaturan. Cline akan menyimpan konfigurasi Anda secara otomatis.

## Contoh Konfigurasi

Pengaturan Cline Anda seharusnya terlihat seperti ini:

```
API Provider: Ollama
Base URL: http://localhost:20129/v1
API Key: sk-yurrouter-xxxxxxxxxxxxx
Model: gpt-4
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

### Chat dengan AI

1. Buka panel Cline di VSCode
2. Ketik pesan Anda di kolom input chat
3. Tekan Enter untuk mengirim
4. Cline akan menggunakan YurRouter untuk memproses request Anda

### Pembuatan Kode

1. Minta Cline untuk membuat kode: "Create a React component for a login form"
2. Cline akan membuat kode menggunakan YurRouter
3. Tinjau dan terima kode yang dibuat

### Penjelasan Kode

1. Pilih kode di editor Anda
2. Tanyakan ke Cline: "Explain this code"
3. Dapatkan penjelasan berbasis AI melalui YurRouter

### Operasi File

1. Minta Cline untuk membuat, mengubah, atau menghapus file
2. Cline akan menggunakan YurRouter untuk memahami konteks dan membuat perubahan
3. Tinjau perubahan sebelum menerima

## Pemecahan Masalah

### Error "Connection Failed"

1. Pastikan YurRouter sedang berjalan: `curl http://localhost:20129/health`
2. Periksa apakah base URL sudah benar dan menyertakan `/v1`
3. Pastikan tidak ada firewall yang memblokir port 20129
4. Coba mulai ulang VSCode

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

### Cline Tidak Merespons

1. Periksa panel output Cline untuk pesan error
2. Pastikan instance YurRouter Anda berjalan dan sehat
3. Coba muat ulang jendela VSCode (Cmd/Ctrl + Shift + P → "Reload Window")
4. Periksa log YurRouter untuk error apa pun

## Konfigurasi Lanjutan

### Menggunakan Cloud Endpoint

Untuk menggunakan cloud endpoint YurRouter sebagai pengganti localhost:

1. Di pengaturan Cline, atur Base URL ke: `https://zakirudwan.github.io/yurrouter`
2. Pastikan Anda sudah mengonfigurasi API key di dashboard cloud YurRouter
3. Pastikan cloud endpoint Anda aktif dan dapat diakses

### Beberapa Model

Anda dapat berpindah antar model dengan cepat:

1. Buka pengaturan Cline
2. Ubah kolom **Model** ke model lain
3. Simpan dan lanjutkan chat dengan model baru

### Timeout Kustom

Jika Anda mengalami masalah timeout pada request besar:

1. Buka pengaturan VSCode (Cmd/Ctrl + ,)
2. Cari "Cline timeout"
3. Naikkan nilai timeout (default biasanya 30 detik)

## Praktik Terbaik

1. **Gunakan Model yang Tepat**: Pilih model yang lebih cepat (seperti Haiku atau Flash) untuk tugas sederhana, dan model yang lebih kuat (seperti Opus atau GPT-4) untuk tugas kompleks
2. **Pantau Penggunaan**: Periksa dashboard YurRouter untuk statistik penggunaan dan biaya
3. **Manajemen Konteks**: Jaga percakapan Anda tetap fokus untuk mengurangi penggunaan token
4. **Perpindahan Model**: Ganti model berdasarkan kompleksitas tugas untuk mengoptimalkan biaya dan performa
5. **Keamanan API Key**: Jangan pernah memasukkan API key Anda ke version control

## Integrasi dengan Fitur YurRouter

### Routing Model

YurRouter secara otomatis mengarahkan request Anda ke provider terbaik yang tersedia berdasarkan:
- Ketersediaan model
- Status kesehatan provider
- Optimasi biaya
- Load balancing

### Dukungan Fallback

Jika sebuah provider gagal, YurRouter secara otomatis beralih ke provider alternatif yang dikonfigurasi di dashboard Anda.

### Pelacakan Penggunaan

Pantau penggunaan Cline Anda melalui dashboard YurRouter:
- Total request
- Penggunaan token
- Biaya per model
- Distribusi provider
