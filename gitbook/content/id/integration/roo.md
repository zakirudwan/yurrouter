# Roo

Integrasikan YurRouter dengan Roo AI Assistant untuk mengakses berbagai model AI melalui satu antarmuka terpadu.

## Prasyarat

- Roo AI Assistant terinstal
- API key YurRouter dari [dashboard](http://localhost:20129/dashboard)
- YurRouter berjalan (lokal atau cloud)

## Langkah Konfigurasi

### 1. Buka Pengaturan Roo

Jalankan Roo AI Assistant dan buka panel pengaturan.

### 2. Konfigurasi API Provider

1. Buka pengaturan **API Provider**
2. Pilih **Ollama** sebagai tipe provider
3. Konfigurasi pengaturan berikut:

**Untuk YurRouter Lokal:**
```
Base URL: http://localhost:20129/v1
API Key: your-api-key-from-dashboard
```

**Untuk YurRouter Cloud:**
```
Base URL: http://localhost:20129/v1
API Key: your-api-key-from-dashboard
```

### 3. Pilih Model

Pilih dari model YurRouter yang tersedia:

**Model Claude:**
- `cc/claude-opus-4-5-20251101` - Paling mumpuni
- `cc/claude-sonnet-4-20250514` - Seimbang
- `cc/claude-haiku-4-20250514` - Cepat

**Model DeepSeek:**
- `cx/deepseek-chat` - Serbaguna
- `cx/deepseek-reasoner` - Penalaran kompleks

**Model GLM:**
- `glm/glm-4-plus` - Canggih
- `glm/glm-4-flash` - Respons cepat

### 4. Uji Koneksi

Kirim pesan uji untuk memverifikasi integrasi:

```
Hello! Can you confirm you're connected through YurRouter?
```

## Contoh Penggunaan

### Obrolan Dasar
```
Ask Roo: "Explain quantum computing in simple terms"
Model: cc/claude-sonnet-4-20250514
```

### Pembuatan Kode
```
Ask Roo: "Write a Python function to calculate Fibonacci numbers"
Model: cx/deepseek-chat
```

### Penalaran Kompleks
```
Ask Roo: "Analyze the trade-offs between microservices and monolithic architecture"
Model: cx/deepseek-reasoner
```

## Tips Memilih Model

- **Tugas cepat**: Gunakan `cc/claude-haiku-4-20250514` atau `glm/glm-4-flash`
- **Performa seimbang**: Gunakan `cc/claude-sonnet-4-20250514` atau `cx/deepseek-chat`
- **Penalaran kompleks**: Gunakan `cc/claude-opus-4-5-20251101` atau `cx/deepseek-reasoner`
- **Optimasi biaya**: Gunakan model DeepSeek atau GLM

## Pemecahan Masalah

### Koneksi Gagal
- Pastikan YurRouter berjalan: `curl http://localhost:20129/health`
- Periksa apakah API key sudah benar
- Pastikan Base URL menyertakan akhiran `/v1`

### Model Tidak Tersedia
- Periksa nama model sama persis (case-sensitive)
- Pastikan model diaktifkan di plan YurRouter Anda
- Coba model lain dari daftar

### Respons Lambat
- Beralih ke model yang lebih cepat (haiku, flash)
- Periksa koneksi jaringan
- Pantau log YurRouter untuk mencari masalah

## Konfigurasi Lanjutan

### Alias Model Kustom

Anda dapat membuat pintasan untuk model yang sering digunakan di pengaturan Roo:

```
Alias: "fast" → cc/claude-haiku-4-20250514
Alias: "smart" → cc/claude-opus-4-5-20251101
Alias: "code" → cx/deepseek-chat
```

### Beberapa Profil

Siapkan profil berbeda untuk berbagai keperluan:
- **Development**: Model DeepSeek untuk kode
- **Writing**: Model Claude untuk konten
- **Research**: Model Reasoner untuk analisis

## Langkah Selanjutnya

- [Konfigurasi Cursor](cursor.md) untuk integrasi IDE
- [Siapkan Continue](continue.md) untuk VSCode
- [Jelajahi penggunaan CLI](../cli/basic-usage.md)
