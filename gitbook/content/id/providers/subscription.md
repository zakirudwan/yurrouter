# Langganan (Maksimalkan)

Maksimalkan langganan AI yang sudah Anda miliki dengan pelacakan kuota pintar dan fallback otomatis. Manfaatkan setiap bagian langganan Anda sebelum direset!

---

## Ringkasan

Provider tingkat langganan adalah pilihan **utama** Anda — Anda sudah membayarnya, jadi manfaatkan sepenuhnya:

- ✅ **Claude Code** (Pro/Max) - Claude 4.5 Opus/Sonnet/Haiku
- ✅ **OpenAI Codex** (Plus/Pro) - GPT 5.2 Codex, GPT 5.1 Codex Max
- ✅ **Gemini CLI** (tingkat GRATIS!) - 180K completions/bulan
- ✅ **GitHub Copilot** - GPT-5, Claude 4.5, Gemini 3
- ✅ **Antigravity** (Google) - Gemini 3 Pro, Claude Sonnet 4.5

**Strategi:** Gunakan ini terlebih dahulu, lacak kuota secara real-time, beralih ke tingkat murah/gratis saat kuota habis.

---

## Claude Code (Pro/Max)

### Harga

| Paket | Biaya Bulanan | Reset Kuota | Model |
|------|--------------|-------------|--------|
| Pro | $20 | 5 jam + Mingguan | Opus, Sonnet, Haiku |
| Max | $100 | 5 jam + Mingguan | Opus, Sonnet, Haiku |

### Penyiapan

**Langkah 1: Hubungkan via Dashboard**

```bash
yurrouter
# Dashboard opens → Providers → Connect Claude Code
```

**Langkah 2: Login OAuth**

- Klik "Connect Claude Code"
- Browser terbuka → Login ke Claude.ai
- Refresh token otomatis aktif
- Pelacakan kuota dimulai

**Langkah 3: Gunakan di CLI**

```
Model: cc/claude-opus-4-5-20251101
       cc/claude-sonnet-4-5-20250929
       cc/claude-haiku-4-5-20251001
```

### Model yang Tersedia

| Model ID | Deskripsi | Cocok Untuk |
|----------|-------------|----------|
| `cc/claude-opus-4-5-20251101` | Claude 4.5 Opus | Tugas kompleks, arsitektur |
| `cc/claude-sonnet-4-5-20250929` | Claude 4.5 Sonnet | Keseimbangan kecepatan/kualitas |
| `cc/claude-haiku-4-5-20251001` | Claude 4.5 Haiku | Respons cepat |

### Tips Pro

- **Gunakan Opus untuk tugas kompleks** - Keputusan arsitektur, refactoring
- **Gunakan Sonnet untuk kecepatan** - Edit cepat, pembuatan kode
- **Lacak kuota per model** - Dashboard menampilkan penggunaan per model
- **Reset 5 jam** - Kuota baru setiap 5 jam + reset mingguan

---

## OpenAI Codex (Plus/Pro)

### Harga

| Paket | Biaya Bulanan | Reset Kuota | Model |
|------|--------------|-------------|--------|
| Plus | $20 | 5 jam + Mingguan | GPT 5.2, GPT 5.1 |
| Pro | $200 | 5 jam + Mingguan | GPT 5.2 Codex, GPT 5.1 Max |

### Penyiapan

**Langkah 1: Hubungkan via Dashboard**

```bash
yurrouter
# Dashboard → Providers → Connect Codex
```

**Langkah 2: Login OAuth**

- Klik "Connect Codex"
- Browser terbuka ke `http://localhost:1455`
- Login ke akun OpenAI
- Refresh token otomatis aktif

**Langkah 3: Gunakan di CLI**

```
Model: cx/gpt-5.2-codex
       cx/gpt-5.1-codex-max
       cx/gpt-5.2
       cx/gpt-5.1-codex
```

### Model yang Tersedia

| Model ID | Deskripsi | Cocok Untuk |
|----------|-------------|----------|
| `cx/gpt-5.2-codex` | GPT 5.2 Codex | Model coding terbaru |
| `cx/gpt-5.1-codex-max` | GPT 5.1 Codex Max | Konteks maksimum |
| `cx/gpt-5.2` | GPT 5.2 | Tugas umum |
| `cx/gpt-5.1-codex` | GPT 5.1 Codex | Coding stabil |

### Pembuatan Gambar

Katalog gambar Codex mencakup `cx/gpt-5.6-sol-image`,
`cx/gpt-5.6-terra-image`, dan `cx/gpt-5.6-luna-image`, beserta alias gambar
GPT 5.5, 5.4, dan 5.3 yang sudah ada. Pilih model tersebut di **Image → OpenAI Codex**
pada dashboard, atau temukan dengan `GET /v1/models/image` setelah menghubungkan
akun Codex.

```bash
curl http://localhost:20129/v1/images/generations \
  -H "Authorization: Bearer $YURROUTER_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"cx/gpt-5.6-sol-image","prompt":"A blue square","size":"1024x1024"}'
```

Ini adalah alias YurRouter: adapter gambar menghapus `-image` dan mengirimkan
model dasar sebuah tool `image_generation` melalui Codex Responses API.
Endpoint yang sama menerima referensi `image` untuk pengeditan. Pembuatan gambar
membutuhkan akun ChatGPT Plus atau yang lebih tinggi; ketersediaan setiap
model dasar dan tool gambarnya bergantung pada akun yang terhubung.

### Tips Pro

- **Kuota bergulir 5 jam** - Kuota baru setiap 5 jam
- **Reset mingguan** - Reset kuota penuh setiap minggu
- **Tingkat Pro** - Kuota 10× lebih banyak dari Plus

---

## Gemini CLI (GRATIS 180K/bulan!)

### Harga

| Paket | Biaya Bulanan | Kuota | Reset |
|------|--------------|-------|-------|
| GRATIS | $0 | 180K completions/bulan + 1K/hari | Harian + Bulanan |

**Nilai Terbaik:** Tingkat gratis yang sangat besar! Gunakan ini sebelum tingkat berbayar.

### Penyiapan

**Langkah 1: Hubungkan via Dashboard**

```bash
yurrouter
# Dashboard → Providers → Connect Gemini CLI
```

**Langkah 2: OAuth Google**

- Klik "Connect Gemini CLI"
- Browser terbuka → Login ke akun Google
- Berikan izin
- Refresh token otomatis aktif

**Langkah 3: Gunakan di CLI**

```
Model: gc/gemini-3-flash-preview
       gc/gemini-3-pro-preview
       gc/gemini-2.5-pro
       gc/gemini-2.5-flash
```

### Model yang Tersedia

| Model ID | Deskripsi | Cocok Untuk |
|----------|-------------|----------|
| `gc/gemini-3-flash-preview` | Gemini 3 Flash Preview | Respons cepat |
| `gc/gemini-3-pro-preview` | Gemini 3 Pro Preview | Tugas kompleks |
| `gc/gemini-2.5-pro` | Gemini 2.5 Pro | Produksi stabil |
| `gc/gemini-2.5-flash` | Gemini 2.5 Flash | Tugas cepat |

### Tips Pro

- **180K completions/bulan** - Tingkat gratis yang sangat besar
- **Batas 1K/hari** - Kuota harian direset pada tengah malam
- **Gunakan dahulu** - Tingkat gratis, gunakan sebelum langganan berbayar
- **Tanpa kartu kredit** - Sepenuhnya gratis dengan akun Google

---

## GitHub Copilot

### Harga

| Paket | Biaya Bulanan | Reset Kuota | Model |
|------|--------------|-------------|--------|
| Individual | $10 | Bulanan (tanggal 1) | GPT-5, Claude 4.5, Gemini 3 |
| Business | $19 | Bulanan (tanggal 1) | GPT-5, Claude 4.5, Gemini 3 |

### Penyiapan

**Langkah 1: Hubungkan via Dashboard**

```bash
yurrouter
# Dashboard → Providers → Connect GitHub
```

**Langkah 2: OAuth via GitHub**

- Klik "Connect GitHub"
- Browser terbuka → Login ke GitHub
- Otorisasi GitHub Copilot
- Refresh token otomatis aktif

**Langkah 3: Gunakan di CLI**

```
Model: gh/gpt-5
       gh/gpt-5.1-codex-max
       gh/claude-4.5-sonnet
       gh/gemini-3-pro
```

### Model yang Tersedia

| Model ID | Deskripsi | Cocok Untuk |
|----------|-------------|----------|
| `gh/gpt-5` | GPT-5 | Model OpenAI terbaru |
| `gh/gpt-5.1-codex-max` | GPT-5.1 Codex Max | Konteks maksimum |
| `gh/claude-4.5-sonnet` | Claude 4.5 Sonnet | Kualitas Anthropic |
| `gh/gemini-3-pro` | Gemini 3 Pro | Kualitas Google |

### Tips Pro

- **Reset bulanan** - Reset kuota penuh pada tanggal 1 setiap bulan
- **Beberapa model** - Akses GPT, Claude, Gemini dalam satu langganan
- **Tingkat Business** - Kuota lebih tinggi untuk tim

---

## Antigravity (Akun Google)

### Harga

| Paket | Biaya Bulanan | Kuota | Model |
|------|--------------|-------|-------|
| GRATIS | $0 | Mirip dengan Gemini CLI | Gemini 3 Pro, Claude Sonnet 4.5 |

### Penyiapan

**Langkah 1: Hubungkan via Dashboard**

```bash
yurrouter
# Dashboard → Providers → Connect Antigravity
```

**Langkah 2: OAuth Google**

- Klik "Connect Antigravity"
- Browser terbuka → Login ke akun Google
- Berikan izin
- Refresh token otomatis aktif

**Langkah 3: Gunakan di CLI**

```
Model: ag/gemini-3-pro-high
       ag/claude-sonnet-4-5
       ag/claude-opus-4-5-thinking
```

### Model yang Tersedia

| Model ID | Deskripsi | Cocok Untuk |
|----------|-------------|----------|
| `ag/gemini-3-pro-high` | Gemini 3 Pro High | Respons berkualitas tinggi |
| `ag/claude-sonnet-4-5` | Claude Sonnet 4.5 | Kualitas Anthropic |
| `ag/claude-opus-4-5-thinking` | Claude Opus 4.5 Thinking | Penalaran kompleks |

### Tips Pro

- **Tingkat gratis** - Tanpa biaya dengan akun Google
- **Akses Claude** - Claude Sonnet/Opus gratis
- **Kuota mirip Gemini CLI** - Batas harian/bulanan

---

## Perbandingan Harga

| Provider | Biaya Bulanan | Reset Kuota | Nilai |
|----------|--------------|-------------|-------|
| **Claude Code Pro** | $20 | 5 jam + Mingguan | ⭐⭐⭐⭐⭐ Kualitas terbaik |
| **Claude Code Max** | $100 | 5 jam + Mingguan | ⭐⭐⭐⭐⭐ Kuota tertinggi |
| **Codex Plus** | $20 | 5 jam + Mingguan | ⭐⭐⭐⭐ Nilai bagus |
| **Codex Pro** | $200 | 5 jam + Mingguan | ⭐⭐⭐⭐⭐ Kuota 10× |
| **Gemini CLI** | **$0** | Harian + Bulanan | ⭐⭐⭐⭐⭐ GRATIS 180K/bulan! |
| **GitHub Copilot** | $10-19 | Bulanan (tanggal 1) | ⭐⭐⭐⭐ Multi-model |
| **Antigravity** | **$0** | Harian + Bulanan | ⭐⭐⭐⭐ Claude GRATIS! |

---

## Contoh Penggunaan

### Penyiapan Cursor IDE

```
Settings → Models → Advanced:
  OpenAI API Base URL: http://localhost:20129/v1
  OpenAI API Key: [from yurrouter dashboard]
  Model: cc/claude-opus-4-5-20251101
```

### Membuat Kombinasi (Disarankan)

```
Dashboard → Combos → Create New

Name: premium-coding
Models:
  1. gc/gemini-3-flash-preview (FREE, use first)
  2. cc/claude-opus-4-5-20251101 (Subscription)
  3. cx/gpt-5.2-codex (Subscription backup)

Use in CLI: premium-coding
```

**Hasil:** Maksimalkan tingkat gratis → Gunakan langganan → Fallback otomatis

---

## Pelacakan Kuota

YurRouter melacak kuota secara real-time:

- **Konsumsi token** - Token input/output per permintaan
- **Hitung mundur reset** - Waktu hingga reset kuota berikutnya
- **Persentase penggunaan** - Seberapa banyak kuota yang digunakan
- **Fallback otomatis** - Beralih ke tingkat berikutnya saat kuota habis

**Tampilan dashboard:**

```
Claude Code Pro
├─ Quota: 75% used
├─ Reset: 2h 15m (5-hour)
├─ Weekly reset: 3 days
└─ Fallback: glm/glm-4.7 (cheap tier)
```

---

## Praktik Terbaik

### 1. Gunakan Tingkat Gratis Dahulu

```
Priority:
1. Gemini CLI (180K/month FREE)
2. Antigravity (FREE Claude)
3. Claude Code/Codex (paid subscriptions)
```

### 2. Lacak Kuota Setiap Hari

- Periksa dashboard setiap pagi
- Rencanakan tugas berat di sekitar waktu reset kuota
- Gunakan tingkat murah/gratis untuk tugas yang tidak kritis

### 3. Buat Kombinasi Pintar

```
Example combo:
1. gc/gemini-3-flash-preview (FREE primary)
2. cc/claude-opus-4-5 (Complex tasks)
3. glm/glm-4.7 (Cheap backup)
4. if/kimi-k2-thinking (FREE fallback)
```

### 4. Optimalkan Berdasarkan Waktu

```
Morning: Fresh 5-hour quota (Claude/Codex)
Afternoon: Gemini CLI (1K/day)
Evening: Subscription quota
Night: Cheap/free tier
```

---

## Pemecahan Masalah

### "Kuota habis"

**Solusi:**
- Periksa pelacak kuota dashboard
- Tunggu reset (5 jam atau harian)
- Gunakan fallback kombinasi ke tingkat murah/gratis

### "Token OAuth kedaluwarsa"

**Solusi:**
- Di-refresh otomatis oleh YurRouter
- Jika bermasalah: Dashboard → Provider → Reconnect

### "Pembatasan laju"

**Solusi:**
- Kuota langganan habis
- Tambahkan fallback: `cc/claude-opus → glm/glm-4.7`
- Gunakan tingkat gratis: `if/kimi-k2-thinking`

---

## Langkah Berikutnya

- **Siapkan cadangan murah:** [Provider Murah](./cheap.md)
- **Tambahkan fallback gratis:** [Provider Gratis](./free.md)
- **Buat kombinasi:** Dashboard → Combos → Create New
