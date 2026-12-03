## YurRouter 1.6.1

Versi sekarang **1.6.1**: preview docs kini clone dashboard legacy (dark, Material Symbols asli) dan tampilan docs dirapikan. Sebelumnya **1.6.0**: PXPIPE aktif dan terpasang otomatis saat boot, tombol **Restart router** di Settings, dan prompt update CLI otomatis (pilihan skip tetap menyala). Dashboard v2 (Svelte) sudah setara untuk semua menu utama.

Docs ini punya dua lapis:

- **[Preview Dashboard](preview/)** — clone tampilan dashboard asli yang bisa diklik/scroll dengan data contoh aman; klik menu/fitur/pilihan, pengertiannya muncul di bawah preview.
- **Penjelasan per menu** — halaman terpisah untuk tiap menu sidebar/pengaturan (fungsi + cara pakai langkah demi langkah + contoh), mulai dari [Endpoint & Key](dashboard/endpoint/), [API Keys](dashboard/api-keys/), dan [Combo & Vision Adapter](dashboard/combos/).

---


## Apa itu YurRouter?

YurRouter adalah proxy cerdas yang berada di antara tool coding Anda (Cursor, Cline, Claude Desktop) dan provider AI. YurRouter otomatis merutekan permintaan ke model terbaik yang tersedia berdasarkan kuota, biaya, dan ketersediaan.

**Berhenti membuang-buang uang:**
- ❌ Kuota langganan hangus tak terpakai setiap bulan
- ❌ Rate limit menghentikan Anda di tengah coding
- ❌ API mahal ($20-50/bulan per provider)
- ❌ Perpindahan manual antar provider

**Mulai maksimalkan nilai:**
- ✅ **Maksimalkan Langganan** - Lacak dan gunakan setiap kuota Claude Code, Codex, Gemini
- ✅ **GRATIS Tersedia** - Akses model iFlow, Qwen, Kiro lewat CLI
- ✅ **Cadangan Super Murah** - GLM ($0.6/1M), MiniMax M2.1 ($0.20/1M)
- ✅ **Fallback Cerdas** - Langganan → Murah → Gratis, perpindahan otomatis

---

## Fitur Utama

### 🔄 Fallback Cerdas 3 Tingkat

```
Setup once, never stop coding:

Tier 1 (SUBSCRIPTION): Claude Code → Codex → Gemini
  ↓ quota exhausted
Tier 2 (CHEAP): GLM-4.7 → MiniMax M2.1 → Kimi
  ↓ budget limit
Tier 3 (FREE): iFlow → Qwen → Kiro

→ Automatic switching, zero downtime!
```

### 📊 Pelacakan Kuota

- Konsumsi token real-time per provider
- Hitung mundur reset (5 jam, harian, mingguan, bulanan)
- Estimasi biaya untuk tingkat berbayar
- Laporan pengeluaran bulanan

### 🎯 Dukungan CLI Universal

Bisa dipakai dengan tool apa pun yang mendukung endpoint OpenAI kustom:

✅ **Cursor** • **Cline** • **Claude Desktop** • **Codex** • **RooCode** • **Continue** • **Tool apa pun yang kompatibel dengan OpenAI**

### 💰 Optimasi Biaya

**Contoh nyata (100M token/bulan):**
```
60M via Gemini CLI: $0 (free tier)
30M via Claude Code: $0 (subscription you already have)
8M via GLM: $4.80
2M via MiniMax: $0.40
Total: $5.20/month vs $2000 on ChatGPT API!
```

---

## Mengapa Memilih YurRouter?

### Maksimalkan Langganan

Sudah membayar Claude Code ($20-100/bulan) atau Codex ($20-200/bulan)? Dapatkan nilai penuhnya:

- Lacak penggunaan kuota secara real-time
- Otomatis beralih saat kuota direset (5 jam, mingguan)
- Gunakan setiap token sebelum kedaluwarsa
- Gemini CLI: 180K completion/bulan **GRATIS**

### Cadangan Super Murah

Saat kuota langganan habis, bayar recehan:

| Provider | Biaya per 1M token | Reset |
|----------|-------------------|-------|
| **GLM-4.7** | $0.60 input / $2.20 output | Harian 10.00 |
| **MiniMax M2.1** | $0.20 input / $1.00 output | Bergulir 5 jam |
| **Kimi K2** | $9/bulan (10M token) | Bulanan |

**~90% lebih murah dari ChatGPT API ($20/1M)!**

### Fallback Gratis Selamanya

Cadangan darurat saat semua yang lain dibatasi kuota:

- **iFlow**: 8 model (Kimi K2, Qwen3 Coder Plus, GLM 4.7, MiniMax M2)
- **Qwen**: 3 model (Qwen3 Coder Plus/Flash, Vision)
- **Kiro**: Claude Sonnet 4.5, Haiku 4.5 (AWS Builder ID)

---

## Mulai Cepat

Mulai dalam beberapa menit:

```bash
git clone https://github.com/zakirudwan/yurrouter.git
cd yurrouter
npm ci --ignore-scripts
npm run build
PORT=20129 npm run start
```

🎉 **Buka http://localhost:20129** → Hubungkan provider → Mulai coding!

**Gunakan di tool CLI Anda:**

```
Endpoint: http://localhost:20129/v1
API Key: [from dashboard]
Model: cc/claude-opus-4-5-20251101
```

[→ Panduan Lengkap Memulai](getting-started.md)

---

## Kasus Penggunaan

### Untuk Developer Individu

- Maksimalkan langganan Claude Code/Codex Anda
- Gunakan tingkat gratis Gemini CLI (180K/bulan)
- Fallback ke model super murah ($0.20/1M)
- Coding 24/7 tanpa rate limit

### Untuk Tim

- Deploy di VPS/Cloud untuk akses bersama
- Lacak pengeluaran tim secara real-time
- Atur batas anggaran per tingkat
- Manajemen provider terpusat

### Untuk Coding Mobile/Jarak Jauh

- Gunakan deployment cloud (https://zakirudwan.github.io/yurrouter)
- Akses dari iPad, ponsel, di mana saja
- Tanpa batasan localhost
- Jaringan edge Cloudflare (300+ lokasi)

---

## Apa Selanjutnya?

- [Memulai](getting-started.md) - Instal dan konfigurasi dalam 5 menit
- [Panduan Instalasi](getting-started/installation.md) - Instruksi setup yang mendetail
- [Fitur](features/) - Jelajahi semua kemampuan
- [FAQ](faq.md) - Pertanyaan umum

---

<div align="center">
  <sub>Dibuat dengan ❤️ untuk para developer yang memaksimalkan nilai AI</sub>
</div>
