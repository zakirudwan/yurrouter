# FAQ

Pertanyaan umum seputar YurRouter.

---

## Apa itu YurRouter?

**YurRouter adalah router model AI yang memaksimalkan nilai langganan Anda dan meminimalkan biaya.**

YurRouter merutekan permintaan secara cerdas ke berbagai provider AI menggunakan sistem fallback 3 tingkat:
1. **Tingkat langganan** - Maksimalkan kuota Claude Code, Codex, Gemini yang sudah Anda bayar
2. **Tingkat murah** - Alternatif super murah ($0.20-$0.60 per 1M token)
3. **Tingkat gratis** - Cadangan darurat dengan model gratis tanpa batas

**Manfaat utama:**
- Tidak pernah membuang kuota langganan
- Fallback otomatis saat kuota habis
- Pelacakan kuota real-time
- Hemat biaya 90% dibanding penggunaan API langsung

---

## Bagaimana cara kerja harganya?

**YurRouter memakai strategi harga 3 tingkat:**

### Tingkat 1: Langganan (Maksimalkan Dulu)
- **Claude Code** (Pro/Max): $20-100/bulan - Kuota 5 jam + mingguan
- **OpenAI Codex** (Plus/Pro): $20-200/bulan - Kuota 5 jam + mingguan
- **Gemini CLI**: GRATIS - 180K completion/bulan + 1K/hari
- **GitHub Copilot**: $10-19/bulan - Reset bulanan
- **Antigravity**: GRATIS - Mirip Gemini

**Tujuan:** Gunakan setiap kuota sebelum direset!

### Tingkat 2: Murah (Cadangan)
- **GLM-4.7**: $0.60/$2.20 per 1M token - Reset harian 10.00
- **MiniMax M2.1**: $0.20/$1.00 per 1M token - Bergulir 5 jam
- **Kimi K2**: $9/bulan flat (10M token)

**Tujuan:** 90% lebih murah dari ChatGPT API ($20/1M)!

### Tingkat 3: Gratis (Darurat)
- **iFlow**: 8 model GRATIS (Kimi K2, Qwen3, GLM, MiniMax...)
- **Qwen**: 3 model GRATIS (Qwen3 Coder Plus/Flash, Vision)
- **Kiro**: 2 model GRATIS (Claude Sonnet 4.5, Haiku 4.5)

**Tujuan:** Fallback tanpa biaya saat semua yang lain dibatasi kuota!

---

## Apakah YurRouter gratis?

**Ya, YurRouter sendiri 100% gratis dan open source.**

**Provider tingkat gratis yang tersedia:**
- **Gemini CLI** - 180K completion/bulan (akun Google GRATIS)
- **iFlow** - 8 model tanpa batas (OAuth GRATIS)
- **Qwen** - 3 model tanpa batas (OAuth GRATIS)
- **Kiro** - Claude Sonnet/Haiku (AWS Builder ID GRATIS)

**Anda bisa coding GRATIS selamanya hanya dengan provider tingkat gratis!**

**Provider berbayar opsional:**
- Layanan langganan yang mungkin sudah Anda miliki (Claude Code, Codex, Copilot)
- Alternatif super murah ($0.20-$0.60 per 1M token)

---

## Provider apa saja yang didukung?

### Provider Langganan
- **Claude Code** (Pro/Max) - Claude 4.5 Opus/Sonnet/Haiku
- **OpenAI Codex** (Plus/Pro) - GPT 5.2 Codex, GPT 5.1 Codex Max
- **Gemini CLI** (GRATIS) - Gemini 3 Flash/Pro, 2.5 Pro/Flash
- **GitHub Copilot** - GPT-5, Claude 4.5, Gemini 3
- **Antigravity** (Google) - Gemini 3 Pro, Claude Sonnet 4.5

### Provider Murah
- **GLM** (Zhipu AI) - GLM 4.7, GLM 4.6V Vision
- **MiniMax** - MiniMax M2.1
- **Kimi** (Moonshot AI) - Kimi Latest
- **OpenRouter** - Passthrough ke model OpenRouter mana pun

### Provider Gratis
- **iFlow** - 8 model (Kimi K2, Qwen3, GLM, MiniMax, DeepSeek...)
- **Qwen** - 3 model (Qwen3 Coder Plus/Flash, Vision)
- **Kiro** - 2 model (Claude Sonnet 4.5, Haiku 4.5)

**Total: 15+ provider, 50+ model**

Lihat [dokumentasi provider](providers/subscription.md) untuk detail.

---

## Bisakah saya memakai banyak provider?

**Ya! Ini adalah fitur utama YurRouter.**

**Combo memungkinkan Anda merangkai banyak provider dengan fallback otomatis:**

```
Example combo: "premium-coding"
1. cc/claude-opus-4-5 (Subscription primary)
2. glm/glm-4.7 (Cheap backup)
3. if/kimi-k2 (Free emergency)

→ Auto-switches when quota exhausted
→ Never stops coding
→ Minimal extra cost
```

**Cara membuat combo:**
```
Dashboard → Combos → Create New
→ Add models in priority order
→ Use combo name in CLI: "premium-coding"
```

**Manfaat:**
- Tanpa downtime saat kuota habis
- Optimasi biaya otomatis
- Satu nama model untuk semua tool

Lihat [dokumentasi combo](features/combos.md) untuk contoh.

---

## Bagaimana cara kerja pelacakan kuota?

**YurRouter melacak kuota secara real-time untuk semua provider:**

**Fitur:**
- **Konsumsi token** - Token input/output per permintaan
- **Hitung mundur reset** - Waktu hingga kuota diperbarui
- **Statistik penggunaan** - Laporan harian/mingguan/bulanan
- **Estimasi biaya** - Perkiraan pengeluaran (tingkat berbayar)
- **Peringatan kuota** - Notifikasi saat kuota menipis

**Jenis kuota:**
- **Bergulir 5 jam** - Claude Code, Codex, MiniMax
- **Reset harian** - Gemini CLI (1K/hari), GLM (10.00)
- **Reset mingguan** - Claude Code, Codex (kuota tambahan)
- **Reset bulanan** - Gemini CLI (180K), GitHub Copilot (tanggal 1)

**Melihat kuota:**
```
Dashboard → Providers → Quota Tracking
→ Real-time usage + reset countdown
```

Lihat [dokumentasi pelacakan kuota](features/quota-tracking.md) untuk detail.

---

## Apakah YurRouter bisa dipakai dengan Cursor?

**Ya, tapi Cursor membutuhkan endpoint cloud.**

**Masalah:** Cursor IDE tidak mendukung endpoint localhost.

**Solusi:** Gunakan deployment cloud YurRouter:

```
Cursor Settings → Models → Advanced:
  OpenAI API Base URL: http://localhost:20129/v1
  OpenAI API Key: [from dashboard]
  Model: cc/claude-opus-4-5-20251101
```

**Alternatif:** Self-host di VPS dengan domain publik:
```bash
# Deploy to VPS
git clone https://github.com/zakirudwan/yurrouter.git
cd yurrouter/app
npm install && npm run build
npm start

# Configure Nginx reverse proxy
# Point Cursor to: https://your-domain.com/v1
```

**Tool CLI lain bisa dipakai dengan localhost:**
- Cline ✅
- Claude Desktop ✅
- Codex CLI ✅
- Continue ✅
- RooCode ✅

Lihat [panduan integrasi Cursor](integration/cursor.md) untuk detail.

---

## Bisakah saya self-host YurRouter?

**Ya! YurRouter mendukung beberapa pilihan deployment:**

### Localhost (Default)
```bash
npm install -g yurrouter
yurrouter
→ Dashboard: http://localhost:3000
→ API: http://localhost:20129/v1
```

### VPS/Cloud
```bash
git clone https://github.com/zakirudwan/yurrouter.git
cd yurrouter/app
npm install && npm run build

export JWT_SECRET="your-secure-secret"
export INITIAL_PASSWORD="your-password"
export NODE_ENV="production"

npm start
```

### Docker
```bash
docker build -t yurrouter .
docker run -d \
  -p 3000:3000 \
  -e JWT_SECRET="your-secret" \
  -v yurrouter-data:/app/data \
  yurrouter
```

### Cloudflare Workers
```bash
cd yurrouter/app
npm run deploy:cloudflare
```

**Variabel lingkungan:**
- `JWT_SECRET` - **WAJIB diganti di production!**
- `DATA_DIR` - Path penyimpanan database (default: `~/.yurrouter`)
- `INITIAL_PASSWORD` - Login dashboard (default: `123456`)
- `NODE_ENV` - Atur ke `production` untuk deploy

Lihat [panduan deployment](getting-started/installation.md#deployment) untuk detail.

---

## Apakah data saya aman?

**Ya, YurRouter mengutamakan keamanan dan privasi:**

**Penyimpanan lokal:**
- Semua data disimpan secara lokal di `~/.yurrouter` (atau `DATA_DIR` kustom)
- Tidak ada data yang dikirim ke server YurRouter
- Token OAuth dienkripsi dengan JWT

**Tanpa telemetri:**
- Tidak ada pelacakan penggunaan
- Tidak ada analitik
- Tidak ada pelaporan ke server

**Open source:**
- Kode sumber lengkap tersedia di GitHub
- Audit sendiri keamanannya
- Ditinjau komunitas

**Praktik terbaik:**
- Ubah `JWT_SECRET` di production
- Gunakan `INITIAL_PASSWORD` yang kuat
- Aktifkan HTTPS untuk deployment cloud
- Rotasi API key secara berkala

**Yang disimpan YurRouter:**
- Token OAuth provider (terenkripsi)
- API key (terenkripsi)
- Statistik penggunaan (lokal saja)
- Konfigurasi combo

**Yang TIDAK disimpan YurRouter:**
- Prompt atau respons Anda
- Kode yang Anda hasilkan
- Informasi pribadi

---

## Bagaimana cara memperbarui YurRouter?

**Cara update tergantung jenis instalasi:**

### Instalasi NPM Global
```bash
npm update -g yurrouter
```

### Instalasi Lokal
```bash
cd yurrouter/app
git pull origin main
npm install
npm run build
npm start
```

### Docker
```bash
docker pull yurrouter:latest
docker stop yurrouter
docker rm yurrouter
docker run -d \
  -p 3000:3000 \
  -v yurrouter-data:/app/data \
  yurrouter:latest
```

**Periksa versi:**
```bash
yurrouter --version
```

**Perubahan yang tidak kompatibel:**
- Periksa [CHANGELOG.md](https://github.com/zakirudwan/yurrouter/blob/master/CHANGELOG.md)
- Cadangkan `~/.yurrouter` sebelum update besar
- Baca panduan migrasi untuk versi besar

---

## Bagaimana cara berkontribusi?

**Kami menyambut kontribusi!**

### Cara berkontribusi:

1. **Laporkan bug:**
   - [GitHub Issues](https://github.com/zakirudwan/yurrouter/issues)
   - Sertakan log error, langkah untuk mereproduksi

2. **Minta fitur:**
   - [GitHub Discussions](https://github.com/zakirudwan/yurrouter/discussions)
   - Jelaskan kasus penggunaan dan manfaatnya

3. **Kirim kode:**
   ```bash
   # Fork repo
   git clone https://github.com/YOUR_USERNAME/yurrouter.git
   cd yurrouter
   
   # Create branch
   git checkout -b feature/your-feature
   
   # Make changes
   npm install
   npm run dev
   
   # Test
   npm test
   
   # Commit and push
   git add .
   git commit -m "Add your feature"
   git push origin feature/your-feature
   
   # Create Pull Request on GitHub
   ```

4. **Perbaiki docs:**
   - Perbaiki typo, tambahkan contoh
   - Terjemahkan ke bahasa lain
   - Tulis tutorial

5. **Tambah provider:**
   - Implementasikan adapter provider baru
   - Lihat `app/lib/providers/` untuk contoh

**Panduan kontribusi:**
- Ikuti gaya kode yang ada
- Tambahkan tes untuk fitur baru
- Perbarui dokumentasi
- Buat commit yang atomik dan deskriptif

Lihat [CONTRIBUTING.md](https://github.com/zakirudwan/yurrouter/blob/master/CONTRIBUTING.md) untuk detail.

---

## Butuh Bantuan Lebih Lanjut?

- **Dokumentasi:** [zakirudwan.github.io/yurrouter/docs](https://zakirudwan.github.io/yurrouter)
- **GitHub:** [github.com/zakirudwan/yurrouter](https://github.com/zakirudwan/yurrouter)
- **Issues:** [github.com/zakirudwan/yurrouter/issues](https://github.com/zakirudwan/yurrouter/issues)
- **Pemecahan Masalah:** [troubleshooting.md](troubleshooting.md)
