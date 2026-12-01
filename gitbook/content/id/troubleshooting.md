# Pemecahan Masalah

Masalah umum dan solusinya saat memakai YurRouter.

---

## "Language model did not provide messages"

**Masalah:** Permintaan gagal dengan respons kosong atau pesan error.

**Penyebab:**
- Kuota provider habis
- API key tidak valid atau kedaluwarsa
- Model tidak tersedia

**Solusi:**

1. **Periksa status kuota:**
   ```
   Dashboard → Providers → View quota tracker
   ```
   Jika kuota habis, tunggu reset atau ganti provider.

2. **Gunakan fallback combo:**
   ```
   Dashboard → Combos → Create fallback chain
   Example: cc/claude-opus → glm/glm-4.7 → if/kimi-k2
   ```

3. **Verifikasi koneksi provider:**
   ```
   Dashboard → Providers → Reconnect if needed
   ```

---

## Pembatasan Laju

**Masalah:** Error "Rate limit exceeded" atau "Too many requests".

**Penyebab:**
- Kuota langganan habis (batas 5 jam/harian/mingguan)
- Batas rate API tercapai
- Terlalu banyak permintaan bersamaan

**Solusi:**

1. **Periksa waktu reset:**
   ```
   Dashboard → Quota Tracking → View reset countdown
   ```

2. **Beralih ke tingkat murah:**
   ```
   Use: glm/glm-4.7 ($0.6/1M tokens)
        minimax/MiniMax-M2.1 ($0.20/1M tokens)
   ```

3. **Tambahkan combo fallback:**
   ```
   Dashboard → Combos → Add backup models
   Primary: cc/claude-opus (subscription)
   Backup: glm/glm-4.7 (cheap)
   Emergency: if/kimi-k2 (free)
   ```

---

## Token OAuth Kedaluwarsa

**Masalah:** Error "Unauthorized" atau "Token expired".

**Penyebab:**
- Token OAuth kedaluwarsa (auto-refresh gagal)
- Sesi provider tidak valid lagi
- Masalah jaringan saat refresh

**Solusi:**

1. **Auto-refresh (default):**
   YurRouter memperbarui token secara otomatis. Tunggu 30 detik lalu coba lagi.

2. **Reconnect manual:**
   ```
   Dashboard → Providers → [Provider Name] → Reconnect
   → Complete OAuth flow again
   ```

3. **Periksa status provider:**
   Pastikan layanan provider sedang online (Claude Code, Codex, dll.)

---

## Biaya Tinggi

**Masalah:** Penggunaan atau biaya tinggi yang tidak terduga.

**Penyebab:**
- Memakai model mahal tanpa perlu
- Tidak ada fallback ke tingkat yang lebih murah
- Context window yang besar

**Solusi:**

1. **Periksa statistik penggunaan:**
   ```
   Dashboard → Usage Stats → View token consumption
   → Identify high-cost models
   ```

2. **Beralih ke model yang lebih murah:**
   ```
   Replace: cc/claude-opus ($20-100/month subscription)
   With: glm/glm-4.7 ($0.6/1M tokens)
         minimax/MiniMax-M2.1 ($0.20/1M tokens)
   ```

3. **Gunakan tingkat gratis:**
   ```
   if/kimi-k2-thinking (FREE)
   qw/qwen3-coder-plus (FREE)
   kr/claude-sonnet-4.5 (FREE)
   gc/gemini-3-flash-preview (FREE 180K/month)
   ```

4. **Optimalkan prompt:**
   - Kurangi ukuran context
   - Gunakan streaming untuk respons panjang
   - Cache prompt yang umum

---

## Koneksi Ditolak

**Masalah:** "ECONNREFUSED" atau "Cannot connect to localhost:20129".

**Penyebab:**
- YurRouter tidak berjalan
- Port 20129 diblokir
- Firewall memblokir koneksi

**Solusi:**

1. **Jalankan YurRouter:**
   ```bash
   yurrouter
   ```
   Dashboard seharusnya terbuka di http://localhost:3000

2. **Verifikasi port 20129:**
   ```bash
   # Check if port is listening
   lsof -i :20129
   
   # Or on Windows
   netstat -ano | findstr :20129
   ```

3. **Periksa firewall:**
   - macOS: System Settings → Network → Firewall
   - Windows: Windows Defender Firewall → Allow app
   - Linux: `sudo ufw allow 20129`

4. **Gunakan endpoint cloud:**
   Jika localhost tidak berfungsi (mis. Cursor IDE):
   ```
   Endpoint: http://localhost:20129/v1
   ```

---

## Dashboard Tidak Terbuka

**Masalah:** Dashboard tidak termuat di http://localhost:3000.

**Penyebab:**
- Port 3000 sudah digunakan
- YurRouter crash
- Masalah cache browser

**Solusi:**

1. **Periksa apakah YurRouter berjalan:**
   ```bash
   # Check process
   ps aux | grep yurrouter
   
   # Check port 3000
   lsof -i :3000
   ```

2. **Matikan proses yang bentrok:**
   ```bash
   # macOS/Linux
   lsof -ti:3000 | xargs kill -9
   
   # Windows
   netstat -ano | findstr :3000
   taskkill /PID <PID> /F
   ```

3. **Restart YurRouter:**
   ```bash
   # Stop
   pkill -f yurrouter
   
   # Start
   yurrouter
   ```

4. **Bersihkan cache browser:**
   - Chrome: Ctrl+Shift+Delete → Clear cache
   - Coba mode incognito

5. **Periksa pengaturan firewall:**
   Pastikan port 3000 tidak diblokir.

---

## Model Tidak Ditemukan

**Masalah:** Error "Model not found" atau "Invalid model".

**Penyebab:**
- Provider tidak terhubung
- Typo pada ID model
- Provider tidak aktif

**Solusi:**

1. **Verifikasi koneksi provider:**
   ```
   Dashboard → Providers → Check status (green = active)
   ```

2. **Periksa format ID model:**
   ```
   Correct: cc/claude-opus-4-5-20251101
   Wrong: claude-opus-4-5-20251101
   
   Format: [provider-prefix]/[model-name]
   ```

3. **Daftar model yang tersedia:**
   ```bash
   curl http://localhost:20129/v1/models \
     -H "Authorization: Bearer your-api-key"
   ```

4. **Reconnect provider:**
   ```
   Dashboard → Providers → [Provider] → Reconnect
   ```

---

## Respons Lambat

**Masalah:** Permintaan terlalu lama atau timeout.

**Penyebab:**
- Latensi provider
- Masalah jaringan
- Context/respons yang besar
- Rate limiting provider

**Solusi:**

1. **Periksa status provider:**
   ```
   Dashboard → Providers → View latency stats
   ```

2. **Beralih ke model yang lebih cepat:**
   ```
   Fast: cc/claude-haiku-4-5 (Haiku is faster than Opus)
         gc/gemini-3-flash-preview
         qw/qwen3-coder-flash
   ```

3. **Gunakan streaming:**
   ```json
   {
     "model": "cc/claude-opus-4-5",
     "messages": [...],
     "stream": true
   }
   ```

4. **Periksa jaringan:**
   ```bash
   # Test latency
   ping api.anthropic.com
   ping api.openai.com
   ```

5. **Kurangi ukuran context:**
   - Pangkas riwayat pesan
   - Gunakan prompt yang lebih kecil
   - Aktifkan context pruning di tool CLI

---

## API Key Tidak Valid

**Masalah:** Error "Invalid API key" atau "Authentication failed".

**Penyebab:**
- API key yang disalin salah
- API key kedaluwarsa
- API key belum dibuat

**Solusi:**

1. **Buat ulang API key:**
   ```
   Dashboard → Settings → API Keys → Generate New Key
   → Copy and use new key
   ```

2. **Verifikasi format key:**
   ```
   Correct: 9r_xxxxxxxxxxxxxxxxxxxxxxxx
   Wrong: Missing 9r_ prefix
   ```

3. **Periksa key di konfigurasi CLI:**
   ```bash
   # Cursor
   Settings → Models → OpenAI API Key
   
   # Cline
   Settings → API Key
   
   # Environment variable
   export OPENAI_API_KEY="9r_your_key"
   ```

4. **Uji API key:**
   ```bash
   curl http://localhost:20129/v1/models \
     -H "Authorization: Bearer 9r_your_key"
   ```

---

## Butuh Bantuan Lebih Lanjut?

- **GitHub Issues:** [github.com/zakirudwan/yurrouter/issues](https://github.com/zakirudwan/yurrouter/issues)
- **Dokumentasi:** [zakirudwan.github.io/yurrouter/docs](https://zakirudwan.github.io/yurrouter)
- **FAQ:** [faq.md](faq.md)
