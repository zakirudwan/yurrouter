# Gratis (Fallback)

Cadangan darurat saat semua yang lain kehabisan kuota. Coding 24/7 tanpa biaya!

---

## Ringkasan

Provider tingkat gratis adalah **fallback** Anda saat kuota langganan dan murah habis:

- 🆓 **iFlow** - 8 model GRATIS (Kimi K2, Qwen3, GLM 4.7, MiniMax M2...)
- 🆓 **Qwen** - 3 model GRATIS (Qwen3 Coder Plus/Flash, Vision)
- 🆓 **Kiro** - 2 model GRATIS (Claude Sonnet 4.5, Haiku 4.5)

**Strategi:** Gunakan sebagai cadangan darurat. Penggunaan tanpa batas, biaya nol selamanya!

---

## iFlow (8 Model GRATIS)

### Harga

| Paket | Biaya Bulanan | Model | Kuota |
|------|--------------|--------|-------|
| GRATIS | $0 | 8 model | Tanpa batas |

**Nilai Terbaik:** Model terbanyak di tingkat gratis! Kimi K2, Qwen3, GLM, MiniMax, DeepSeek.

### Penyiapan

**Langkah 1: Hubungkan via Dashboard**

```bash
yurrouter
# Dashboard → Providers → Connect iFlow
```

**Langkah 2: Login OAuth iFlow**

- Klik "Connect iFlow"
- Browser terbuka → halaman login iFlow
- Buat akun atau login
- Berikan izin
- Refresh token otomatis aktif

**Langkah 3: Gunakan di CLI**

```
Model: if/kimi-k2-thinking
       if/kimi-k2
       if/qwen3-coder-plus
       if/glm-4.7
       if/minimax-m2
       if/deepseek-r1
       if/deepseek-v3.2-chat
       if/deepseek-v3.2-reasoner
```

### Model yang Tersedia

| Model ID | Deskripsi | Cocok Untuk |
|----------|-------------|----------|
| `if/kimi-k2-thinking` | Kimi K2 Thinking | Penalaran kompleks |
| `if/kimi-k2` | Kimi K2 | Coding umum |
| `if/qwen3-coder-plus` | Qwen3 Coder Plus | Pembuatan kode |
| `if/glm-4.7` | GLM 4.7 | Mandarin + Inggris |
| `if/minimax-m2` | MiniMax M2 | Konteks panjang |
| `if/deepseek-r1` | DeepSeek R1 | Tugas penalaran |
| `if/deepseek-v3.2-chat` | DeepSeek V3.2 Chat | Percakapan |
| `if/deepseek-v3.2-reasoner` | DeepSeek V3.2 Reasoner | Logika kompleks |

### Tips Pro

- **8 model GRATIS** - Variasi terbanyak di tingkat gratis
- **Penggunaan tanpa batas** - Tanpa batas kuota
- **Kimi K2 Thinking** - Terbaik untuk penalaran kompleks
- **DeepSeek R1** - Kemampuan penalaran yang kuat

---

## Qwen (3 Model GRATIS)

### Harga

| Paket | Biaya Bulanan | Model | Kuota |
|------|--------------|--------|-------|
| GRATIS | $0 | 3 model | Tanpa batas |

### Penyiapan

**Langkah 1: Hubungkan via Dashboard**

```bash
yurrouter
# Dashboard → Providers → Connect Qwen
```

**Langkah 2: Otorisasi Kode Perangkat**

- Klik "Connect Qwen"
- Dashboard menampilkan kode perangkat
- Kunjungi URL otorisasi
- Masukkan kode perangkat
- Login ke akun Qwen
- Refresh token otomatis aktif

**Langkah 3: Gunakan di CLI**

```
Model: qw/qwen3-coder-plus
       qw/qwen3-coder-flash
       qw/vision-model
```

### Model yang Tersedia

| Model ID | Deskripsi | Cocok Untuk |
|----------|-------------|----------|
| `qw/qwen3-coder-plus` | Qwen3 Coder Plus | Coding tingkat lanjut |
| `qw/qwen3-coder-flash` | Qwen3 Coder Flash | Respons cepat |
| `qw/vision-model` | Qwen3 Vision | Analisis gambar |

### Tips Pro

- **Qwen3 Coder Plus** - Kemampuan coding yang kuat
- **Qwen3 Coder Flash** - Cepat untuk tugas singkat
- **Model vision** - Analisis gambar GRATIS
- **Penggunaan tanpa batas** - Tanpa batas kuota

---

## Kiro (Claude GRATIS)

### Harga

| Paket | Biaya Bulanan | Model | Kuota |
|------|--------------|--------|-------|
| GRATIS | $0 | Claude Sonnet 4.5, Haiku 4.5 | Tanpa batas |

**Nilai Terbaik:** Claude GRATIS! Kualitas sama dengan Claude Code berbayar.

### Penyiapan

**Langkah 1: Hubungkan via Dashboard**

```bash
yurrouter
# Dashboard → Providers → Connect Kiro
```

**Langkah 2: AWS Builder ID atau OAuth**

- Klik "Connect Kiro"
- Pilih metode login:
  - AWS Builder ID (disarankan)
  - Akun Google
  - Akun GitHub
- Berikan izin
- Refresh token otomatis aktif

**Langkah 3: Gunakan di CLI**

```
Model: kr/claude-sonnet-4.5
       kr/claude-haiku-4.5
```

### Model yang Tersedia

| Model ID | Deskripsi | Cocok Untuk |
|----------|-------------|----------|
| `kr/claude-sonnet-4.5` | Claude Sonnet 4.5 | Keseimbangan kualitas/kecepatan |
| `kr/claude-haiku-4.5` | Claude Haiku 4.5 | Respons cepat |

### Tips Pro

- **Claude GRATIS** - Kualitas sama dengan tingkat berbayar
- **AWS Builder ID** - Penyiapan mudah dengan akun AWS
- **Penggunaan tanpa batas** - Tanpa batas kuota
- **Kualitas terbaik** - Claude 4.5 gratis!

---

## Perbandingan Fitur

| Provider | Model | Model Terbaik | Penyiapan | Kuota |
|----------|--------|------------|-------|-------|
| **iFlow** | 8 | Kimi K2 Thinking | OAuth | Tanpa batas |
| **Qwen** | 3 | Qwen3 Coder Plus | Kode Perangkat | Tanpa batas |
| **Kiro** | 2 | Claude Sonnet 4.5 | AWS Builder ID | Tanpa batas |

**Pemenang:** iFlow untuk variasi, Kiro untuk kualitas!

---

## Contoh Penggunaan

### Penyiapan Cursor IDE

```
Settings → Models → Advanced:
  OpenAI API Base URL: http://localhost:20129/v1
  OpenAI API Key: [from yurrouter dashboard]
  Model: if/kimi-k2-thinking
```

### Membuat Kombinasi (Disarankan)

```
Dashboard → Combos → Create New

Name: free-combo
Models:
  1. if/kimi-k2-thinking (iFlow primary)
  2. qw/qwen3-coder-plus (Qwen backup)
  3. kr/claude-sonnet-4.5 (Kiro quality)

Use in CLI: free-combo
```

**Hasil:** Biaya nol, uptime maksimal!

---

## Strategi Fallback Lengkap

### Kombinasi 3 Tingkat Lengkap

```
Dashboard → Combos → Create New

Name: complete-fallback
Models:
  1. gc/gemini-3-flash-preview (FREE subscription)
  2. cc/claude-opus-4-5 (Paid subscription)
  3. glm/glm-4.7 (Cheap backup, $0.6/1M)
  4. minimax/MiniMax-M2.1 (Cheapest, $0.2/1M)
  5. if/kimi-k2-thinking (FREE fallback)
  6. kr/claude-sonnet-4.5 (FREE quality)

Use in CLI: complete-fallback
```

**Hasil:**
- Tingkat 1: Langganan GRATIS (Gemini CLI)
- Tingkat 2: Langganan berbayar (Claude Code)
- Tingkat 3: Cadangan murah (GLM, MiniMax)
- Tingkat 4: Fallback GRATIS (iFlow, Kiro)

**Jangan pernah berhenti coding!**

---

## Praktik Terbaik

### 1. Gunakan sebagai Cadangan Darurat

```
Priority:
1. Subscription tier (maximize paid quota)
2. Cheap tier (pennies per 1M tokens)
3. FREE tier (unlimited, zero cost)

Only use free tier when:
- Subscription quota exhausted
- Budget limit reached
- Testing/non-critical tasks
```

### 2. Pilih Model yang Tepat

```
Complex reasoning: if/kimi-k2-thinking
Fast coding: qw/qwen3-coder-flash
Best quality: kr/claude-sonnet-4.5
Long context: if/minimax-m2
Vision tasks: qw/vision-model
```

### 3. Buat Kombinasi Khusus Gratis

```
For zero-cost coding:

Name: zero-cost
Models:
  1. kr/claude-sonnet-4.5 (Best quality)
  2. if/kimi-k2-thinking (Complex tasks)
  3. qw/qwen3-coder-plus (Fast coding)

Cost: $0 forever!
```

### 4. Uji Sebelum Produksi

```
Use free tier to:
- Test prompts
- Prototype features
- Learn new frameworks
- Non-critical tasks

Save paid quota for:
- Production code
- Complex refactoring
- Critical features
```

---

## Contoh di Dunia Nyata

### Contoh 1: Pelajar (Anggaran Nol)

```
Setup:
1. kr/claude-sonnet-4.5 (Best quality)
2. if/kimi-k2-thinking (Complex reasoning)
3. qw/qwen3-coder-plus (Fast coding)

Monthly cost: $0
Usage: Unlimited

Perfect for:
- Learning to code
- Personal projects
- Homework/assignments
```

### Contoh 2: Freelancer (Hemat Anggaran)

```
Setup:
1. gc/gemini-3-flash-preview (FREE 180K/month)
2. glm/glm-4.7 (Cheap backup, $0.6/1M)
3. if/kimi-k2-thinking (FREE fallback)

Monthly cost: $5-10
Usage: 100M+ tokens

Perfect for:
- Client projects (paid tier)
- Testing (free tier)
- Emergency backup
```

### Contoh 3: Pengguna Berat (Maksimalkan Semuanya)

```
Setup:
1. gc/gemini-3-flash-preview (FREE 180K/month)
2. cc/claude-opus-4-5 (Subscription $20-100)
3. cx/gpt-5.2-codex (Subscription $20-200)
4. glm/glm-4.7 (Cheap $0.6/1M)
5. minimax/MiniMax-M2.1 (Cheapest $0.2/1M)
6. if/kimi-k2-thinking (FREE unlimited)
7. kr/claude-sonnet-4.5 (FREE quality)

Monthly cost: $40-320 (subscriptions) + $10-20 (cheap tier)
Usage: 500M+ tokens

Perfect for:
- Professional development
- Team projects
- 24/7 coding
```

---

## Perbandingan Biaya

### Skenario: 100M token/bulan

**Opsi 1: Hanya ChatGPT API**
```
100M × $20/1M = $2,000/month
```

**Opsi 2: Hanya Tingkat Gratis YurRouter**
```
100M via free tier = $0/month
Savings: $2,000/month (100%)
```

**Opsi 3: Strategi Lengkap YurRouter**
```
60M via Gemini CLI (FREE): $0
30M via Claude Code (subscription): $0 extra
8M via GLM (cheap): $4.80
2M via iFlow (FREE): $0
Total: $4.80/month + subscriptions you already have
Savings: $1,995/month (99.76%)
```

---

## Pemecahan Masalah

### "OAuth gagal"

**Solusi:**
- Periksa koneksi internet
- Coba browser lain
- Hapus cache browser
- Hubungkan ulang di dashboard

### "Model tidak tersedia"

**Solusi:**
- Periksa apakah provider sudah terhubung di dashboard
- Pastikan token OAuth valid
- Hubungkan ulang provider jika diperlukan

### "Respons lambat"

**Solusi:**
- Tingkat gratis mungkin memiliki prioritas lebih rendah
- Gunakan di luar jam sibuk
- Beralih ke provider gratis lain
- Naik ke tingkat murah untuk kecepatan

---

## Keterbatasan

### Hal yang Perlu Dipertimbangkan di Tingkat Gratis

- **Kecepatan** - Mungkin lebih lambat dari tingkat berbayar
- **Prioritas** - Prioritas lebih rendah pada jam sibuk
- **Batas laju** - Kemungkinan ada pembatasan laju (tetapi kuota tanpa batas)
- **Ketersediaan** - Mungkin sesekali tidak tersedia

**Solusi:** Gunakan strategi fallback 3 tingkat untuk keandalan!

---

## Langkah Berikutnya

- **Siapkan langganan:** [Provider Langganan](./subscription.md)
- **Tambahkan cadangan murah:** [Provider Murah](./cheap.md)
- **Buat kombinasi:** Dashboard → Combos → Create New
- **Mulai coding:** Gunakan kombinasi `complete-fallback` untuk keandalan maksimal
