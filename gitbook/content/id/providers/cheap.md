# Murah (Cadangan)

Saat kuota langganan habis, bayar recehan, bukan dolar. ~90% lebih murah dari ChatGPT API!

---

## Ringkasan

Provider tingkat murah adalah **cadangan** Anda saat kuota langganan habis:

- 💰 **GLM-4.7** - $0.6/$2.2 per 1M token (reset harian)
- 💰 **MiniMax M2.1** - $0.2/$1.0 per 1M token (reset 5 jam)
- 💰 **Kimi K2** - $9/bulan flat (10M token)

**Strategi:** Gunakan setelah kuota langganan habis, sebelum tingkat gratis. Penghematan biaya besar vs ChatGPT API ($20/1M).

---

## GLM-4.7 (Reset Harian)

### Harga

| Tingkat | Input | Output | Reset |
|------|-------|--------|-------|
| Standar | $0.60/1M | $2.20/1M | Harian 10:00 AM |
| Coding Plan | $0.60/1M | $2.20/1M | Harian 10:00 AM (kuota 3×) |

**Contoh Biaya (10M token):**
- Input: 10M × $0.60 = $6
- Output: 10M × $2.20 = $22
- **Total: $6-22** vs $200 di ChatGPT API!

### Penyiapan

**Langkah 1: Daftar**

1. Kunjungi [Zhipu AI](https://open.bigmodel.cn/)
2. Buat akun (verifikasi nomor telepon)
3. Pilih **Coding Plan** untuk kuota 3× dengan harga yang sama

**Langkah 2: Dapatkan API Key**

```bash
Dashboard → API Keys → Create New
→ Copy API key (starts with "zhipu-")
```

**Langkah 3: Tambahkan ke YurRouter**

```bash
yurrouter
# Dashboard → Providers → Add API Key

Provider: glm
API Key: zhipu-your-api-key-here
```

**Langkah 4: Gunakan di CLI**

```
Model: glm/glm-4.7
       glm/glm-4.6v (vision)
```

### Model yang Tersedia

| Model ID | Deskripsi | Konteks | Cocok Untuk |
|----------|-------------|---------|----------|
| `glm/glm-4.7` | GLM 4.7 | 128K | Coding, tugas umum |
| `glm/glm-4.6v` | GLM 4.6V Vision | 128K | Analisis gambar |

### Tips Pro

- **Coding Plan** - Kuota 3× dengan harga yang sama ($0.6/$2.2)
- **Reset harian** - Kuota baru pukul 10:00 waktu Beijing
- **Terbaik untuk coding** - Dioptimalkan untuk pembuatan kode
- **Konteks 128K** - Menangani file besar

### Reset Kuota

```
Daily reset: 10:00 AM Beijing Time (UTC+8)
→ 2:00 AM UTC
→ 6:00 PM PST (previous day)
→ 9:00 PM EST (previous day)

Plan your heavy tasks around reset time!
```

---

## MiniMax M2.1 (Reset 5 Jam)

### Harga

| Tingkat | Input | Output | Reset |
|------|-------|--------|-------|
| Standar | $0.20/1M | $1.00/1M | Bergulir 5 jam |

**Contoh Biaya (10M token):**
- Input: 10M × $0.20 = $2
- Output: 10M × $1.00 = $10
- **Total: $2-10** - Opsi termurah!

### Penyiapan

**Langkah 1: Daftar**

1. Kunjungi [MiniMax](https://www.minimax.io/)
2. Buat akun
3. Verifikasi email/nomor telepon

**Langkah 2: Dapatkan API Key**

```bash
Dashboard → API Management → Create Key
→ Copy API key
```

**Langkah 3: Tambahkan ke YurRouter**

```bash
yurrouter
# Dashboard → Providers → Add API Key

Provider: minimax
API Key: your-minimax-api-key
```

**Langkah 4: Gunakan di CLI**

```
Model: minimax/MiniMax-M2.1
```

### Model yang Tersedia

| Model ID | Deskripsi | Konteks | Cocok Untuk |
|----------|-------------|---------|----------|
| `minimax/MiniMax-M2.1` | MiniMax M2.1 | 1M token | Konteks panjang, coding |

### Tips Pro

- **Opsi termurah** - $0.20/1M input (90% lebih murah dari ChatGPT)
- **Bergulir 5 jam** - Kuota direset setiap 5 jam
- **Konteks 1M** - Jendela konteks yang sangat besar
- **Terbaik untuk file panjang** - Menangani seluruh codebase

### Reset Kuota

```
5-hour rolling window:
→ Use quota → Wait 5 hours → Fresh quota

Example:
10:00 AM - Use 5M tokens
3:00 PM - Fresh quota available
8:00 PM - Fresh quota available

Code 24/7 with minimal cost!
```

---

## Kimi K2 (Flat $9/bulan)

### Harga

| Paket | Biaya Bulanan | Token yang Termasuk | Biaya Efektif |
|------|--------------|-----------------|----------------|
| Langganan | $9 | 10M token | $0.90/1M |

**Contoh Biaya:**
- $9/bulan flat
- 10M token termasuk
- **Efektif: $0.90/1M** - Nilai terbaik untuk penggunaan konsisten!

### Penyiapan

**Langkah 1: Berlangganan**

1. Kunjungi [Moonshot AI](https://platform.moonshot.ai/)
2. Buat akun
3. Berlangganan paket $9/bulan

**Langkah 2: Dapatkan API Key**

```bash
Dashboard → API Keys → Create New
→ Copy API key
```

**Langkah 3: Tambahkan ke YurRouter**

```bash
yurrouter
# Dashboard → Providers → Add API Key

Provider: kimi
API Key: your-kimi-api-key
```

**Langkah 4: Gunakan di CLI**

```
Model: kimi/kimi-latest
```

### Model yang Tersedia

| Model ID | Deskripsi | Konteks | Cocok Untuk |
|----------|-------------|---------|----------|
| `kimi/kimi-latest` | Kimi Latest | 200K | Coding umum |

### Tips Pro

- **Biaya tetap** - $9/bulan berapa pun penggunaannya (hingga 10M)
- **Terbaik untuk penggunaan konsisten** - Jika Anda menggunakan 10M/bulan, hanya $0.90/1M
- **Reset bulanan** - 10M token direset setiap bulan
- **Penagihan yang dapat diprediksi** - Tanpa biaya kejutan

### Reset Kuota

```
Monthly reset: 1st of each month
→ 10M tokens refresh

Example monthly usage:
Week 1: 3M tokens
Week 2: 2M tokens
Week 3: 3M tokens
Week 4: 2M tokens
Total: 10M tokens = $9 flat
```

---

## Perbandingan Harga

| Provider | Input/1M | Output/1M | Reset | Biaya 10M | Cocok Untuk |
|----------|----------|-----------|-------|----------|----------|
| **GLM-4.7** | $0.60 | $2.20 | Harian 10AM | $6-22 | Pengguna kuota harian |
| **MiniMax M2.1** | $0.20 | $1.00 | 5 jam | $2-10 | **Termurah!** |
| **Kimi K2** | $0.90 | $0.90 | Bulanan | **$9 flat** | Penggunaan konsisten |
| ChatGPT API | $20.00 | $20.00 | Tidak ada | $200 | ❌ Mahal |

**Penghematan:** 90-95% lebih murah dari ChatGPT API!

---

## Contoh Penggunaan

### Penyiapan Cursor IDE

```
Settings → Models → Advanced:
  OpenAI API Base URL: http://localhost:20129/v1
  OpenAI API Key: [from yurrouter dashboard]
  Model: glm/glm-4.7
```

### Membuat Kombinasi (Disarankan)

```
Dashboard → Combos → Create New

Name: cheap-backup
Models:
  1. cc/claude-opus-4-5 (Subscription primary)
  2. glm/glm-4.7 (Cheap backup, daily reset)
  3. minimax/MiniMax-M2.1 (Cheapest fallback)
  4. if/kimi-k2-thinking (FREE emergency)

Use in CLI: cheap-backup
```

**Hasil:** Langganan → Murah → Termurah → Gratis

---

## Optimasi Biaya

### Strategi 1: Rutinitas Reset Harian

```
Morning (10AM): Fresh GLM quota
→ Use GLM for heavy tasks
→ Save subscription quota

Afternoon: Subscription quota
→ Use Claude/Codex for complex tasks

Evening: MiniMax (5h reset)
→ Cheap fallback for late work

Night: Free tier (iFlow)
→ Zero cost emergency backup
```

### Strategi 2: Anggaran Dahulu

```
Set monthly budget: $20

Allocation:
- $9 Kimi K2 (10M tokens flat)
- $6 GLM daily quota (10M tokens)
- $5 MiniMax overflow (25M tokens)

Total: 45M tokens for $20
vs 1M tokens for $20 on ChatGPT API!
```

### Strategi 3: Maksimalkan Langganan Dahulu

```
Priority:
1. Gemini CLI (180K/month FREE)
2. Claude Code (subscription you already pay)
3. GLM-4.7 (cheap backup, $0.6/1M)
4. MiniMax M2.1 (cheapest, $0.2/1M)
5. iFlow (FREE emergency)

Monthly cost example (100M tokens):
- 60M via Gemini CLI: $0 (free)
- 30M via Claude Code: $0 (subscription)
- 8M via GLM: $4.80
- 2M via MiniMax: $0.40
Total: $5.20/month!
```

---

## Contoh di Dunia Nyata

### Contoh 1: Bulan Coding Berat (100M token)

```
Breakdown:
- 60M via subscription (Claude/Codex): $0 extra
- 30M via GLM-4.7: $18
- 10M via MiniMax M2.1: $2

Total: $20/month
vs $2000 on ChatGPT API!

Savings: 99% cheaper!
```

### Contoh 2: Coder Beranggaran ($10/bulan)

```
Strategy:
- $9 Kimi K2 (10M tokens)
- $1 MiniMax overflow (5M tokens)

Total: 15M tokens for $10
vs 0.5M tokens for $10 on ChatGPT API!

30× more tokens!
```

### Contoh 3: Freelancer (Penggunaan Variabel)

```
Light month (20M tokens):
- 15M via subscription: $0
- 5M via GLM: $3
Total: $3

Heavy month (150M tokens):
- 60M via subscription: $0
- 60M via GLM: $36
- 30M via MiniMax: $6
Total: $42

Average: $22.50/month
vs $3400 on ChatGPT API!
```

---

## Praktik Terbaik

### 1. Lacak Kuota Harian

```
Dashboard shows:
- GLM quota: 75% used (reset in 6h)
- MiniMax quota: 50% used (reset in 2h)
- Kimi quota: 8M/10M used (reset in 15 days)

Plan heavy tasks around reset times!
```

### 2. Gunakan Coding Plan (GLM)

```
Standard: 1× quota
Coding Plan: 3× quota (same price!)

→ Always choose Coding Plan
```

### 3. Gabungkan dengan Tingkat Gratis

```
Combo:
1. gc/gemini-3-flash (FREE primary)
2. glm/glm-4.7 (cheap backup)
3. minimax/MiniMax-M2.1 (cheapest)
4. if/kimi-k2-thinking (FREE emergency)

Result: Minimize costs, maximize uptime
```

### 4. Atur Peringatan Anggaran

```
Dashboard → Settings → Budget Alerts

Daily: $2 limit
Weekly: $10 limit
Monthly: $30 limit

→ Auto switch to free tier when limit reached
```

---

## Pemecahan Masalah

### "Kuota habis"

**Solusi:**
- GLM: Tunggu hingga pukul 10:00 waktu Beijing
- MiniMax: Tunggu 5 jam sejak pertama kali digunakan
- Kimi: Tunggu hingga tanggal 1 bulan berikutnya
- Gunakan fallback kombinasi ke tingkat gratis

### "API key tidak valid"

**Solusi:**
- Periksa apakah API key disalin dengan benar
- Pastikan akun memiliki kredit
- Buat ulang API key jika diperlukan

### "Biaya tinggi"

**Solusi:**
- Periksa statistik penggunaan di Dashboard
- Atur peringatan anggaran
- Beralih ke MiniMax ($0.2/1M termurah)
- Gunakan tingkat gratis untuk tugas yang tidak kritis

---

## Langkah Berikutnya

- **Tambahkan fallback gratis:** [Provider Gratis](./free.md)
- **Siapkan langganan:** [Provider Langganan](./subscription.md)
- **Buat kombinasi:** Dashboard → Combos → Create New
