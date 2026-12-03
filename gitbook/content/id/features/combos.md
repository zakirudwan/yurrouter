# Kombinasi & Fallback

Buat kombinasi model kustom dengan fallback otomatis. Kombinasi memungkinkan Anda menentukan sendiri strategi routing berdasarkan biaya, kualitas, dan ketersediaan.

---

## Apa Itu Kombinasi?

Kombinasi adalah **rantai fallback kustom** yang Anda buat di dashboard. Alih-alih menggunakan satu model, Anda menentukan urutan model yang dicoba YurRouter secara berurutan.

**Contoh:**
```
Combo name: premium-coding
Models:
  1. cc/claude-opus-4-5-20251101 (try first)
  2. glm/glm-4.7 (if #1 quota exhausted)
  3. minimax/MiniMax-M2.1 (if #2 quota exhausted)
```

**Penggunaan di CLI:**
```
Model: premium-coding
```

YurRouter otomatis mencoba setiap model secara berurutan hingga ada yang berhasil.

---

## Mengapa Menggunakan Kombinasi?

### 1. Maksimalkan Nilai Langganan
```
cc/claude-opus → glm/glm-4.7 → if/kimi-k2-thinking

→ Use subscription first, cheap backup, free emergency
→ Get full value from subscriptions you already pay for
```

### 2. Minimalkan Biaya
```
glm/glm-4.7 → minimax/MiniMax-M2.1 → if/kimi-k2-thinking

→ Start with cheapest paid option ($0.60/1M)
→ Fallback to even cheaper ($0.20/1M)
→ Emergency free tier
→ Total cost: ~$5-10/month vs $2000 on ChatGPT API
```

### 3. Pastikan Ketersediaan 24/7
```
cc/claude-opus → cx/gpt-5.2-codex → glm/glm-4.7 → if/kimi-k2-thinking

→ Always include free tier at the end
→ Never run out of quota
→ Code anytime, anywhere
```

### 4. Optimalkan untuk Kualitas
```
cc/claude-opus-4-5 → cx/gpt-5.2-codex → gc/gemini-3-pro

→ Best models first
→ Fallback to other premium models
→ Maintain high quality across fallback chain
```

---

## Cara Membuat Kombinasi

### Langkah 1: Buka Dashboard

```
http://localhost:20129
→ Login with your password
```

### Langkah 2: Buka Menu Kombinasi

```
Dashboard → Combos → Create New Combo
```

### Langkah 3: Konfigurasikan Kombinasi

**Nama Kombinasi:**
```
premium-coding
```

**Deskripsi (opsional):**
```
Subscription first, cheap backup, free emergency
```

**Pilih Model:**
```
1. cc/claude-opus-4-5-20251101
2. glm/glm-4.7
3. minimax/MiniMax-M2.1
```

**Seret untuk mengubah urutan** - Prioritas dari atas ke bawah.

### Langkah 4: Simpan

```
Click "Save Combo"
→ Combo appears in model list
```

### Langkah 5: Gunakan di CLI

```
Cursor/Cline/Any tool:
  Model: premium-coding
```

---

## Strategi Routing Kombinasi

Di **Dashboard → Combos**, Anda dapat memilih bagaimana model dalam setiap kombinasi dipilih untuk permintaan yang masuk:

### 1. Fallback (Default)
Mencoba model secara berurutan sesuai urutan yang dikonfigurasi. Model pertama selalu dipanggil terlebih dahulu; jika mengembalikan rate limit (429) atau error sementara (502/503/504), YurRouter otomatis beralih ke model berikutnya dalam rantai.

### 2. Round Robin
Merotasi model di antara permintaan yang masuk untuk mendistribusikan beban dan mencegah kehabisan kuota satu model. Anda dapat mengonfigurasi batas sticky (jumlah panggilan per model sebelum merotasi).

### 3. Router Pintar (System One)
Menggunakan **model keputusan System One** (dikonfigurasi di **Media Providers → System One**) untuk mengevaluasi prompt pengguna dan memilih model optimal secara dinamis sebelum pembuatan dimulai.
- **Fail-Open**: Jika model System One tidak dapat dijangkau atau kehabisan waktu (default 8s), YurRouter akan kembali ke urutan sekuensial standar dengan aman.
- **Kebijakan Sesi (Retensi Prompt Cache)**:
  - **Smart Switch (Default, adaptif, keyakinan ≥80%)**: Mengingat model yang dipilih selama sesi agar prompt cache upstream tetap hangat (Claude Prompt Cache, DeepSeek KV-cache, Gemini Implicit Cache). Jika tugas pengguna berubah drastis pada giliran berikutnya dan System One sangat yakin (≥80%), sesi akan otomatis beralih ke model optimal yang baru.
  - **Strict Lock (1 tugas = 1 sesi)**: Mengevaluasi System One sekali pada giliran pertama, lalu mengunci model tersebut selama seluruh sesi. Menambah **latensi 0 ms** dan **0 panggilan router tambahan** pada giliran berikutnya, menjamin penggunaan ulang prompt cache 100%.
  - **Per-Turn**: Mengevaluasi System One pada setiap giliran secara independen tanpa keterikatan sesi.
  - **Ambang Kustom**: Pilih sendiri ambang keyakinan (50%–95%) yang diperlukan untuk memicu pergantian model.
- **Ketahanan**: Jika model aktif mengalami rate limit (429) atau gagal, kunci sesi akan dihapus dan fallback standar ke model berikutnya langsung dijalankan.

### 4. Fusion
Mengirim kueri ke semua model panel secara paralel, lalu menggunakan model Judge untuk menyintesis satu jawaban akhir berkualitas tinggi. Paling cocok untuk penalaran kompleks yang membutuhkan berbagai sudut pandang.
### 5. P2C (Dua Kandidat Acak)

Dua model dipilih acak dari combo, lalu yang lebih sehat/lebih ringan bebannya yang dipakai. Acak tapi tetap memilih yang lebih baik dari dua kandidat.


---

## Kombinasi Default Cursor / Claude

Cursor dan Claude Code mengirim ID model **tanpa prefix** (`composer-2.5`, `claude-opus-5`, `opus`), sedangkan YurRouter melakukan routing dengan prefix provider (`cu/composer-2.5`, `cc/claude-opus-5`). Generator kombinasi default menjembatani perbedaan tersebut.

Di **Dashboard → Combos**:

1. Klik **Cursor Default** atau **Claude Default**
2. Konfirmasi pratinjau (nama baru vs nama yang sudah ada)
3. YurRouter membuat satu kombinasi per ID model klien, diawali dengan rute ber-prefix yang sesuai

**Contoh:**

| Nama kombinasi (yang dikirim klien) | Model awal (yang di-routing YurRouter) |
|------------------------------------|------------------------------------|
| `composer-2.5` | `cu/composer-2.5` |
| `cursor-grok-4.6-high-fast` | `cu/cursor-grok-4.6-high-fast` |
| `claude-opus-5` | `cc/claude-opus-5` |
| `opus` | `cc/claude-opus-5` |

Nama kombinasi yang sudah ada akan **dilewati** (tidak ditimpa). Edit kombinasi yang dihasilkan setelahnya untuk menambahkan fallback. Klik tombol tersebut lagi nanti untuk mengambil ID katalog baru.

> Kombinasi ini membantu saat Cursor/Claude sudah terhubung ke YurRouter (`/v1` atau `ANTHROPIC_BASE_URL`) dan mengirim ID model bawaan mereka. Kombinasi ini tidak mengubah tab Models bawaan Cursor dengan sendirinya.

---

## Contoh Kombinasi

### Contoh 1: Coding Premium (Langganan → Murah → Gratis)

**Tujuan**: Maksimalkan nilai langganan, minimalkan biaya tambahan.

```
Dashboard → Combos → Create New

Name: premium-coding
Models:
  1. cc/claude-opus-4-5-20251101
  2. glm/glm-4.7
  3. minimax/MiniMax-M2.1
```

**Penggunaan:**
```
Cursor IDE:
  Model: premium-coding
```

**Perilaku:**
```
Morning (fresh quota):
  Request → cc/claude-opus-4-5 ✅

Afternoon (Claude quota out):
  Request → glm/glm-4.7 ✅ (auto switched)

Evening (GLM quota out):
  Request → minimax/MiniMax-M2.1 ✅ (auto switched)
```

**Biaya bulanan (100M token):**
```
80M via Claude Code: $0 (subscription)
15M via GLM: $9
5M via MiniMax: $1
Total: $10 + your subscription
```

**Penghematan**: ~99% vs ChatGPT API ($2000).

---

### Contoh 2: Kombinasi Anggaran (Murah → Gratis)

**Tujuan**: Minimalkan biaya, gunakan tingkat gratis sebagai cadangan.

```
Dashboard → Combos → Create New

Name: budget-combo
Models:
  1. glm/glm-4.7
  2. minimax/MiniMax-M2.1
  3. if/kimi-k2-thinking
```

**Penggunaan:**
```
Cline:
  Provider: OpenAI Compatible
  Base URL: http://localhost:20129/v1
  Model: budget-combo
```

**Perilaku:**
```
Request → glm/glm-4.7
  ✅ Daily quota available → Use GLM ($0.60/1M)
  ❌ Quota exhausted → Try MiniMax ($0.20/1M)
  ❌ MiniMax quota out → Use iFlow (FREE)
```

**Biaya bulanan (100M token):**
```
70M via GLM: $42
20M via MiniMax: $4
10M via iFlow: $0
Total: $46 vs $2000 on ChatGPT API
```

**Penghematan**: 97%.

---

### Contoh 3: Kombinasi Gratis (Biaya Nol)

**Tujuan**: 100% gratis, tanpa biaya selamanya.

```
Dashboard → Combos → Create New

Name: free-combo
Models:
  1. if/kimi-k2-thinking
  2. qw/qwen3-coder-plus
  3. kr/claude-sonnet-4.5
```

**Penggunaan:**
```
Claude Desktop:
  Model: free-combo
```

**Perilaku:**
```
Request → if/kimi-k2-thinking
  ✅ Available → Use iFlow
  ❌ Error → Try Qwen
  ❌ Error → Try Kiro
```

**Biaya bulanan:**
```
100M tokens via free providers: $0
Total: $0 forever
```

**Kasus penggunaan**: Proyek pribadi, belajar, eksperimen.

---

### Contoh 4: Kualitas Dahulu (Hanya Model Premium)

**Tujuan**: Kualitas terbaik, tanpa fallback murah.

```
Dashboard → Combos → Create New

Name: quality-first
Models:
  1. cc/claude-opus-4-5-20251101
  2. cx/gpt-5.2-codex
  3. gc/gemini-3-pro-preview
```

**Penggunaan:**
```
Codex CLI:
  export OPENAI_BASE_URL="http://localhost:20129"
  Model: quality-first
```

**Perilaku:**
```
Request → cc/claude-opus-4-5
  ❌ Quota out → cx/gpt-5.2-codex
  ❌ Quota out → gc/gemini-3-pro-preview
  ❌ All out → Return error (no cheap fallback)
```

**Kasus penggunaan**: Kode produksi kritis, refactoring kompleks.

---

### Contoh 5: Multi-Langganan (Maksimalkan Semua)

**Tujuan**: Gunakan semua langganan sebelum membayar tambahan.

```
Dashboard → Combos → Create New

Name: multi-sub
Models:
  1. gc/gemini-3-flash-preview (FREE 180K/month)
  2. cc/claude-opus-4-5-20251101 (Pro subscription)
  3. cx/gpt-5.2-codex (Plus subscription)
  4. gh/gpt-5 (Copilot subscription)
  5. glm/glm-4.7 (Cheap backup)
  6. if/kimi-k2-thinking (Free emergency)
```

**Biaya bulanan (200M token):**
```
50M via Gemini CLI: $0 (free tier)
80M via Claude Code: $0 (subscription)
40M via Codex: $0 (subscription)
20M via Copilot: $0 (subscription)
8M via GLM: $4.80
2M via iFlow: $0
Total: $4.80 + existing subscriptions
```

**Hasil**: Gunakan 190M token dari langganan, hanya tambahan $4.80.

---

### Contoh 6: Optimasi Reset Kuota

**Tujuan**: Distribusikan penggunaan berdasarkan waktu reset.

```
Dashboard → Combos → Create New

Name: reset-optimized
Models:
  1. cc/claude-opus-4-5 (5h reset, use morning)
  2. gc/gemini-3-flash (1K/day, use afternoon)
  3. glm/glm-4.7 (daily 10AM reset, use evening)
  4. minimax/MiniMax-M2.1 (5h rolling, use night)
  5. if/kimi-k2-thinking (unlimited, emergency)
```

**Rutinitas harian:**
```
08:00 - 13:00: Claude Code (fresh 5h quota)
13:00 - 18:00: Gemini CLI (1K/day quota)
18:00 - 22:00: GLM (resets 10AM next day)
22:00 - 08:00: MiniMax (5h rolling) or iFlow
```

**Hasil**: Coding 24/7 dengan biaya minimal.

---

## Menggunakan Kombinasi di Alat CLI

### Cursor IDE

```
Settings → Models → Advanced:
  OpenAI API Base URL: http://localhost:20129/v1
  OpenAI API Key: [from dashboard]
  Model: premium-coding
```

### Claude Desktop

Edit `~/.claude/config.json`:
```json
{
  "anthropic_api_base": "http://localhost:20129/v1",
  "anthropic_api_key": "your-yurrouter-api-key",
  "model": "budget-combo"
}
```

### Codex CLI

```bash
export OPENAI_BASE_URL="http://localhost:20129"
export OPENAI_API_KEY="your-yurrouter-api-key"

codex --model quality-first "your prompt"
```

### Cline / Continue / RooCode

```
Provider: OpenAI Compatible
Base URL: http://localhost:20129/v1
API Key: [from dashboard]
Model: free-combo
```

### Permintaan API

```bash
curl http://localhost:20129/v1/chat/completions \
  -H "Authorization: Bearer your-api-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "premium-coding",
    "messages": [
      {"role": "user", "content": "Write a function to..."}
    ],
    "stream": true
  }'
```

---

## Praktik Terbaik

### 1. Selalu Sertakan Tingkat Gratis

```
✅ Good:
cc/claude-opus → glm/glm-4.7 → if/kimi-k2-thinking

❌ Bad:
cc/claude-opus → glm/glm-4.7
(no free fallback, can run out of quota)
```

**Alasan**: Memastikan ketersediaan 24/7, tidak pernah terblokir kuota.

### 2. Urutkan Berdasarkan Biaya (Murah ke Mahal)

```
✅ Good:
glm/glm-4.7 → minimax/MiniMax-M2.1 → cc/claude-opus

❌ Bad:
cc/claude-opus → glm/glm-4.7
(wastes subscription quota on simple tasks)
```

**Pengecualian**: Jika Anda ingin memaksimalkan nilai langganan, letakkan langganan di urutan pertama.

### 3. Sesuaikan dengan Kebutuhan Kualitas

```
For production code:
cc/claude-opus → cx/gpt-5.2-codex → glm/glm-4.7

For quick tasks:
glm/glm-4.7 → if/kimi-k2-thinking

For experimentation:
if/kimi-k2-thinking → qw/qwen3-coder-plus
```

### 4. Pertimbangkan Waktu Reset Kuota

```
Morning combo (fresh quotas):
cc/claude-opus → cx/gpt-5.2-codex

Evening combo (quotas likely exhausted):
glm/glm-4.7 → minimax/MiniMax-M2.1 → if/kimi-k2-thinking
```

### 5. Buat Beberapa Kombinasi untuk Kasus Penggunaan yang Berbeda

```
premium-coding: For complex tasks
budget-combo: For simple tasks
free-combo: For experimentation
quality-first: For production code
```

**Beralih antar kombinasi** berdasarkan kebutuhan tugas.

### 6. Pantau Performa Kombinasi

```
Dashboard → Analytics → Combo Usage:
  premium-coding:
    80% via cc/claude-opus (good, using subscription)
    15% via glm/glm-4.7 (acceptable backup)
    5% via minimax (rare fallback)
```

**Optimalkan**: Jika terlalu banyak penggunaan fallback, naikkan kuota utama atau ubah urutan model.

---

## Konfigurasi Lanjutan

### Atur Batas Anggaran per Kombinasi

```
Dashboard → Combos → Edit → Budget:
  Daily limit: $5
  Monthly limit: $50
```

Saat batas tercapai, YurRouter melewati model berbayar dan hanya menggunakan tingkat gratis.

### Aktifkan/Nonaktifkan Model dalam Kombinasi

```
Dashboard → Combos → Edit → Models:
  ✅ cc/claude-opus-4-5 (enabled)
  ❌ glm/glm-4.7 (temporarily disabled)
  ✅ if/kimi-k2-thinking (enabled)
```

**Kasus penggunaan**: Nonaktifkan sementara model mahal tanpa menghapus kombinasi.

### Gandakan Kombinasi yang Ada

```
Dashboard → Combos → Clone "premium-coding"
→ Creates copy with "-copy" suffix
→ Modify and save as new combo
```

**Kasus penggunaan**: Buat variasi untuk skenario yang berbeda.

---

## Pemecahan Masalah

**Masalah: Kombinasi tidak muncul di daftar model**

**Solusi:**
1. Refresh dashboard
2. Periksa apakah kombinasi sudah tersimpan (tanda centang hijau)
3. Restart alat CLI untuk me-refresh daftar model

**Masalah: Kombinasi selalu menggunakan model terakhir (tingkat gratis)**

**Solusi:**
1. Periksa kuota untuk model utama (Dashboard → Quota)
2. Pastikan API key valid (Dashboard → Providers)
3. Periksa apakah batas anggaran tidak terlampaui

**Masalah: Biaya kombinasi lebih besar dari yang diharapkan**

**Solusi:**
1. Dashboard → Analytics → Tinjau penggunaan kombinasi
2. Periksa apakah model utama kehabisan kuota
3. Ubah urutan model (letakkan yang lebih murah di awal)
4. Atur batas anggaran

---

## Terkait

- [Routing Pintar](./smart-routing.md) - Cara kerja fallback otomatis
- [Pelacakan Kuota](./quota-tracking.md) - Pantau penggunaan dan biaya
