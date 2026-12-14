# Mulai Cepat


> **1.13.0:** Prompt injection semua scope, cap per-key token/USD/Rp, hashed key, sesi bisa dicabut, fix performa parser Rust.
> **1.7.0:** Relay Probe cek masking/integritas di Scan, pengerasan keamanan.
> **1.6.5:** fix runtime native OpenCode Free Android, Combo / Free Pool di pemilih Chat.
> **1.6.3:** Svelte 5.60.2, pengerasan secret JWT, fix ikon/layout mobile.
> **1.6.2:** fix restart, provider free di semua tempat, persona inline, Rust lewat 5%.
> **1.5.0:** PXPIPE aktif & terpasang otomatis saat boot, tombol Restart router ada di Settings, prompt update CLI otomatis (skip tetap nyala). Lihat [Preview Dashboard](../preview/) untuk mencoba tampilan dashboard dengan data contoh.

Jalankan YurRouter dalam 5 menit dan mulai merutekan permintaan AI secara cerdas.

---

## Langkah Cepat

### 1. Instal

```bash
npm install -g yurrouter
```

**Persyaratan:** Node.js 20+ ([Detail instalasi](getting-started/installation.md))

### 2. Jalankan

```bash
yurrouter
```

🎉 **Dashboard terbuka otomatis** di `http://localhost:20129`

- Kata sandi default: `123456` (ubah di dashboard)
- API key dibuat otomatis
- Siap menghubungkan provider

### 3. Hubungkan Provider

Ada 3 cara untuk menghubungkan provider:

#### Opsi A: OAuth (Provider Langganan)

**Paling cocok untuk:** Claude Code, Codex, Gemini CLI, GitHub Copilot

```
Dashboard → Providers → Connect [Provider]
→ OAuth login → Auto token refresh
→ Quota tracking enabled
```

**Contoh: Claude Code**
1. Klik "Connect Claude Code"
2. Masuk dengan akun Claude Anda
3. Beri izin YurRouter
4. ✅ Selesai! Gunakan model: `cc/claude-opus-4-5-20251101`

#### Opsi B: API Key (Provider Murah)

**Paling cocok untuk:** GLM, MiniMax, Kimi, OpenRouter

```
Dashboard → Providers → Add API Key
→ Select provider
→ Paste API key
→ Save
```

**Contoh: GLM-4.7**
1. Daftar di [Zhipu AI](https://open.bigmodel.cn/)
2. Dapatkan API key dari Coding Plan
3. Dashboard → Add API Key → Provider: `glm` → Tempel key
4. ✅ Selesai! Gunakan model: `glm/glm-4.7`

#### Opsi C: Provider Gratis (Tanpa Biaya)

**Paling cocok untuk:** iFlow, Qwen, Kiro

```
Dashboard → Providers → Connect [Free Provider]
→ Device code or OAuth
→ Unlimited usage
```

**Contoh: iFlow**
1. Klik "Connect iFlow"
2. Masuk dengan akun iFlow
3. Beri izin
4. ✅ Selesai! Gunakan 8 model: `if/kimi-k2-thinking`, `if/qwen3-coder-plus`, dll.

---

## 4. Gunakan di Tool CLI

Arahkan tool coding Anda ke YurRouter:

### Cursor IDE

```
Settings → Models → Advanced:
  OpenAI API Base URL: http://localhost:20129/v1
  OpenAI API Key: [from yurrouter dashboard]
  Model: cc/claude-opus-4-5-20251101
```

### Claude Desktop

Edit `~/.claude/config.json`:

```json
{
  "anthropic_api_base": "http://localhost:20129/v1",
  "anthropic_api_key": "your-yurrouter-api-key"
}
```

### Cline / Continue / RooCode

```
Provider: OpenAI Compatible
Base URL: http://localhost:20129/v1
API Key: [from dashboard]
Model: cc/claude-opus-4-5-20251101
```

### Codex CLI

```bash
export OPENAI_BASE_URL="http://localhost:20129"
export OPENAI_API_KEY="your-yurrouter-api-key"

codex "your prompt"
```

---

## 5. Buat Combo Cerdas (Opsional)

Combo memungkinkan fallback otomatis antar model:

```
Dashboard → Combos → Create New

Name: premium-coding
Models:
  1. cc/claude-opus-4-5-20251101 (Subscription primary)
  2. glm/glm-4.7 (Cheap backup, $0.6/1M)
  3. if/kimi-k2-thinking (Free fallback)

Use in CLI: premium-coding
```

**Cara kerjanya:**
1. Mencoba Claude Opus dulu (langganan Anda)
2. Jika kuota habis → GLM-4.7 (super murah)
3. Jika batas anggaran tercapai → iFlow (gratis)
4. Tanpa downtime, perpindahan otomatis!

---

## Model yang Tersedia

### Model Langganan (Maksimalkan Dulu)

**Claude Code (`cc/`)** - Langganan Pro/Max:
- `cc/claude-opus-4-5-20251101` - Claude 4.5 Opus
- `cc/claude-sonnet-4-5-20250929` - Claude 4.5 Sonnet
- `cc/claude-haiku-4-5-20251001` - Claude 4.5 Haiku

**Codex (`cx/`)** - Langganan Plus/Pro:
- `cx/gpt-5.2-codex` - GPT 5.2 Codex
- `cx/gpt-5.1-codex-max` - GPT 5.1 Codex Max

**Gemini CLI (`gc/`)** - GRATIS 180K/bulan:
- `gc/gemini-3-flash-preview` - Gemini 3 Flash Preview
- `gc/gemini-2.5-pro` - Gemini 2.5 Pro

**GitHub Copilot (`gh/`)** - Langganan:
- `gh/gpt-5` - GPT-5
- `gh/claude-4.5-sonnet` - Claude 4.5 Sonnet

### Model Murah (Cadangan)

**GLM (`glm/`)** - $0.6/$2.2 per 1M:
- `glm/glm-4.7` - GLM 4.7 (reset harian 10.00)

**MiniMax (`minimax/`)** - $0.20/$1.00 per 1M:
- `minimax/MiniMax-M2.1` - MiniMax M2.1 (reset 5 jam)

**Kimi (`kimi/`)** - $9/bulan (10M token):
- `kimi/kimi-latest` - Kimi Latest

### Model GRATIS (Darurat)

**iFlow (`if/`)** - 8 model GRATIS:
- `if/kimi-k2-thinking` - Kimi K2 Thinking
- `if/qwen3-coder-plus` - Qwen3 Coder Plus
- `if/glm-4.7` - GLM 4.7
- `if/deepseek-r1` - DeepSeek R1

**Qwen (`qw/`)** - 3 model GRATIS:
- `qw/qwen3-coder-plus` - Qwen3 Coder Plus
- `qw/qwen3-coder-flash` - Qwen3 Coder Flash

**Kiro (`kr/`)** - 2 model GRATIS:
- `kr/claude-sonnet-4.5` - Claude Sonnet 4.5
- `kr/claude-haiku-4.5` - Claude Haiku 4.5

---

## Strategi Optimasi Biaya

### Anggaran Bulanan: $10-20/bulan

```
1. Use Gemini CLI free tier (180K/month) for quick tasks
2. Use Claude Code subscription quota fully (you already pay)
3. Fallback to GLM ($0.6/1M) when quota out
4. Emergency: MiniMax M2.1 ($0.20/1M) or iFlow (free)

Real example (100M tokens/month):
  60M via Gemini CLI: $0 (free tier)
  30M via Claude Code: $0 (subscription you already have)
  8M via GLM: $4.80
  2M via MiniMax: $0.40
  Total: $5.20/month + existing subscriptions
```

### Strategi Reset Kuota

```
Daily routine:
1. Morning: Fresh Claude Code quota (5h reset)
2. Afternoon: Switch to Gemini CLI (1K/day)
3. Evening: GLM daily quota (reset 10AM next day)
4. Late night: MiniMax (5h rolling) or iFlow (free)

→ Code 24/7 with minimal extra cost!
```

---

## Langkah Selanjutnya

- [Detail Instalasi](getting-started/installation.md) - Persyaratan, pemecahan masalah
- [Fitur](features/) - Jelajahi pelacakan kuota, combo, deployment
- [FAQ](faq.md) - Pertanyaan dan jawaban umum
- [Pemecahan Masalah](troubleshooting.md) - Perbaiki masalah umum

---

## Butuh Bantuan?

- **Situs Web**: [zakirudwan.github.io/yurrouter](https://zakirudwan.github.io/yurrouter)
- **GitHub**: [github.com/zakirudwan/yurrouter](https://github.com/zakirudwan/yurrouter)
- **Issues**: [github.com/zakirudwan/yurrouter/issues](https://github.com/zakirudwan/yurrouter/issues)
