# Routing Pintar

YurRouter secara otomatis mengarahkan permintaan Anda melalui provider terbaik yang tersedia menggunakan sistem fallback 3 tingkat. Jangan pernah berhenti coding karena batas kuota atau pembatasan laju.

---

## Cara Kerjanya

YurRouter menggunakan routing pintar untuk memaksimalkan langganan yang sudah Anda miliki, meminimalkan biaya, dan memastikan ketersediaan 24/7:

```
Request → YurRouter → Check Tier 1 (Subscription)
                     ↓ quota exhausted
                     Check Tier 2 (Cheap)
                     ↓ budget limit
                     Check Tier 3 (Free)
                     ↓
                     Response
```

### Sistem Fallback 3 Tingkat

**Tingkat 1: LANGGANAN (Utama)**
- Claude Code (Pro/Max)
- OpenAI Codex (Plus/Pro)
- Gemini CLI (GRATIS 180K/bulan)
- GitHub Copilot
- Antigravity (Google)

**Tujuan**: Maksimalkan nilai dari langganan yang sudah Anda bayar.

**Tingkat 2: MURAH (Cadangan)**
- GLM-4.7 ($0.60/1M input)
- MiniMax M2.1 ($0.20/1M input)
- Kimi K2 ($9/bulan flat)

**Tujuan**: Cadangan sangat murah saat kuota langganan habis (~90% lebih murah dari ChatGPT API).

**Tingkat 3: GRATIS (Darurat)**
- iFlow (8 model)
- Qwen (3 model)
- Kiro (Claude GRATIS)

**Tujuan**: Fallback tanpa biaya untuk coding tanpa batas.

---

## Peralihan Otomatis

YurRouter memantau kuota secara real-time dan beralih provider secara otomatis:

### Skenario 1: Kuota Langganan Habis

```
User request → cc/claude-opus-4-5
               ↓ quota exhausted (5-hour limit reached)
               Auto switch → glm/glm-4.7
               ↓ daily quota exhausted
               Auto switch → minimax/MiniMax-M2.1
               ↓ 5-hour quota exhausted
               Auto switch → if/kimi-k2-thinking (FREE)
               ↓
               Response delivered ✅
```

**Hasil**: Tanpa downtime, pengalaman yang mulus.

### Skenario 2: Pembatasan Laju

```
User request → cx/gpt-5.2-codex
               ↓ rate limited (too many requests)
               Auto switch → glm/glm-4.7
               ↓
               Response delivered ✅
```

### Skenario 3: Provider Tidak Tersedia

```
User request → cc/claude-opus-4-5
               ↓ provider error (503)
               Auto switch → next available model
               ↓
               Response delivered ✅
```

---

## Logika Pemilihan Model

YurRouter memilih model terbaik berdasarkan:

1. **Ketersediaan kuota** - Periksa apakah provider masih memiliki kuota
2. **Tingkat biaya** - Utamakan langganan → murah → gratis
3. **Waktu reset** - Pertimbangkan kapan kuota direset
4. **Kesehatan provider** - Lewati provider yang bermasalah

### Contoh Urutan Prioritas

Untuk permintaan ke `cc/claude-opus-4-5`:

```
1. Check Claude Code quota
   ✅ Available → Use cc/claude-opus-4-5
   ❌ Exhausted → Continue to step 2

2. Check fallback tier (if configured)
   ✅ GLM quota available → Use glm/glm-4.7
   ❌ Exhausted → Continue to step 3

3. Check free tier
   ✅ iFlow available → Use if/kimi-k2-thinking
   ❌ All exhausted → Return quota error
```

---

## Opsi Konfigurasi

### Pengaturan Dashboard

**1. Mengaktifkan/Menonaktifkan Fallback Otomatis**

```
Dashboard → Settings → Smart Routing
→ Toggle "Auto Fallback" ON/OFF
```

- **ON** (default): Peralihan tingkat otomatis
- **OFF**: Mode ketat, mengembalikan error jika model utama tidak tersedia

**2. Mengatur Batas Anggaran**

```
Dashboard → Settings → Budget Control
→ Daily limit: $5
→ Monthly limit: $50
```

Saat anggaran tercapai, YurRouter otomatis beralih ke tingkat gratis.

**3. Mengonfigurasi Urutan Fallback**

```
Dashboard → Settings → Fallback Priority
→ Drag to reorder providers within each tier
```

Contoh urutan kustom:
```
Tier 1: Gemini CLI → Claude Code → Codex
Tier 2: MiniMax → GLM → Kimi
Tier 3: iFlow → Kiro → Qwen
```

**4. Notifikasi Reset Kuota**

```
Dashboard → Settings → Notifications
→ Email when quota resets
→ Alert when 80% quota used
```

---

## Contoh

### Contoh 1: Fallback Otomatis Dasar

**Penyiapan:**
```
Model: cc/claude-opus-4-5-20251101
Fallback: Auto (default 3-tier)
```

**Perilaku:**
```
Morning (fresh quota):
  Request → cc/claude-opus-4-5 ✅

Afternoon (quota exhausted):
  Request → glm/glm-4.7 ✅ (auto switched)

Evening (GLM quota out):
  Request → minimax/MiniMax-M2.1 ✅ (auto switched)

Late night (all paid quota out):
  Request → if/kimi-k2-thinking ✅ (free tier)
```

**Biaya**: ~$5-10/bulan tambahan (sebagian besar ditanggung langganan).

### Contoh 2: Routing Hemat Anggaran

**Penyiapan:**
```
Dashboard → Settings:
  Daily budget: $2
  Monthly budget: $20
  Fallback: Enabled
```

**Perilaku:**
```
Day 1-15 (within budget):
  Requests → glm/glm-4.7 (cheap tier)
  Cost: $1.50/day

Day 16 (budget reached):
  Requests → if/kimi-k2-thinking (free tier)
  Cost: $0

Next month (budget resets):
  Requests → glm/glm-4.7 again
```

**Hasil**: Jangan pernah melebihi $20/bulan, selalu tersedia.

### Contoh 3: Mode Hanya Langganan

**Penyiapan:**
```
Dashboard → Settings:
  Auto Fallback: OFF
  Strict mode: ON
```

**Perilaku:**
```
Request → cc/claude-opus-4-5
  ✅ Quota available → Success
  ❌ Quota exhausted → Return error (no fallback)
```

**Kasus penggunaan**: Saat Anda hanya ingin menggunakan langganan berbayar, tanpa biaya tambahan.

### Contoh 4: Mode Hanya Gratis

**Penyiapan:**
```
Model: if/kimi-k2-thinking
Fallback: qw/qwen3-coder-plus → kr/claude-sonnet-4.5
```

**Perilaku:**
```
All requests → Free tier only
Cost: $0 forever
```

**Kasus penggunaan**: Proyek pribadi, belajar, eksperimen.

---

## Praktik Terbaik

### 1. Maksimalkan Nilai Langganan

```
Strategy:
- Set subscription models as Tier 1
- Monitor quota usage in dashboard
- Use cheap tier only when subscription exhausted
```

**Contoh kombinasi:**
```
cc/claude-opus-4-5 → glm/glm-4.7 → if/kimi-k2-thinking
```

### 2. Optimalkan untuk Biaya

```
Strategy:
- Use Gemini CLI free tier first (180K/month)
- Fallback to GLM/MiniMax (ultra-cheap)
- Emergency: iFlow (free)
```

**Contoh kombinasi:**
```
gc/gemini-3-flash-preview → glm/glm-4.7 → if/kimi-k2-thinking
```

### 3. Optimalkan untuk Kualitas

```
Strategy:
- Use best models (Claude Opus, GPT-5.2)
- Fallback to good cheap models (GLM-4.7)
- Last resort: Free tier
```

**Contoh kombinasi:**
```
cc/claude-opus-4-5 → cx/gpt-5.2-codex → glm/glm-4.7
```

### 4. Ketersediaan 24/7

```
Strategy:
- Always include free tier in fallback
- Monitor quota reset times
- Distribute usage across providers
```

**Contoh kombinasi:**
```
cc/claude-opus-4-5 → glm/glm-4.7 → minimax/MiniMax-M2.1 → if/kimi-k2-thinking
```

**Hasil**: Jangan pernah kehabisan kuota, coding kapan saja.

---

## Strategi Reset Kuota

Rencanakan penggunaan Anda berdasarkan waktu reset kuota:

| Provider | Reset Kuota | Strategi |
|----------|-------------|----------|
| **Claude Code** | 5 jam + mingguan | Gunakan di pagi hari, kuota baru |
| **Codex** | 5 jam + mingguan | Gunakan setelah kuota Claude habis |
| **Gemini CLI** | Harian (1K) + Bulanan (180K) | Gunakan sepanjang hari |
| **GLM-4.7** | Harian 10:00 AM | Gunakan di malam hari, reset keesokan pagi |
| **MiniMax M2.1** | Bergulir 5 jam | Gunakan kapan saja, mengikuti jendela bergulir |
| **iFlow/Qwen/Kiro** | Tanpa batas | Cadangan darurat |

**Contoh rutinitas harian:**
```
08:00 - 13:00: Claude Code (fresh 5h quota)
13:00 - 18:00: Gemini CLI (1K/day quota)
18:00 - 22:00: GLM-4.7 (cheap, resets 10AM)
22:00 - 08:00: MiniMax or iFlow (5h rolling or free)
```

---

## Pemantauan & Peringatan

### Pelacak Kuota Dashboard

```
Dashboard → Quota Overview:
  Claude Code: 2.5h / 5h remaining (50%)
  Gemini CLI: 450 / 1000 requests today
  GLM-4.7: 5M / 10M tokens (resets in 8h)
  MiniMax: 3M / 5M tokens (rolling 5h)
```

### Notifikasi Real-Time

```
Dashboard → Notifications:
  ⚠️ Claude Code quota 80% used (1h remaining)
  ✅ GLM-4.7 quota reset (10M tokens available)
  💰 Daily budget 50% used ($2.50 / $5)
```

### Analitik Penggunaan

```
Dashboard → Analytics:
  Today: 50M tokens
    - 30M via Claude Code (subscription)
    - 15M via GLM-4.7 ($9)
    - 5M via iFlow (free)
  
  Cost: $9 (vs $1000 on ChatGPT API)
  Savings: 99%
```

---

## Pemecahan Masalah

**Masalah: "Semua kuota provider habis"**

**Solusi:**
1. Periksa pelacak kuota dashboard
2. Tunggu reset kuota (lihat hitung mundur)
3. Tambahkan tingkat gratis ke rantai fallback
4. Atau naikkan batas anggaran

**Masalah: "Terlalu banyak peralihan fallback"**

**Solusi:**
1. Periksa apakah provider utama sedang down
2. Naikkan batas kuota (upgrade langganan)
3. Gunakan model utama yang lebih murah (GLM, bukan Claude)

**Masalah: "Biaya tak terduga"**

**Solusi:**
1. Dashboard → Analytics → Tinjau penggunaan
2. Atur batas anggaran harian/bulanan
3. Beralih ke tingkat gratis untuk tugas yang tidak kritis
4. Gunakan kombinasi dengan fallback gratis

---

## Terkait

- [Kombinasi](./combos.md) - Buat rantai fallback kustom
- [Pelacakan Kuota](./quota-tracking.md) - Pantau penggunaan dan biaya
