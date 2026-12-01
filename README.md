<p align="center">
  <img src="public/logo-y.svg" width="80" alt="YurRouter logo">
</p>

<h1 align="center">YurRouter</h1>

<p align="center">
  <a href="#bahasa-indonesia">Bahasa Indonesia</a> &nbsp;|&nbsp; <a href="#english">English</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/version-1.0.0-blue" alt="version">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-green" alt="license"></a>
  <a href="https://zakirudwan.github.io/yurrouter/"><img src="https://img.shields.io/badge/docs-yurrouter.github.io-blue" alt="docs"></a>
</p>

---

## Bahasa Indonesia

<p>
  <b>Router AI gratis &amp; penghemat token. Self-hosted.</b><br>
  Satu endpoint yang kompatibel dengan OpenAI untuk 300+ provider dan 1.800+ model — dengan smart routing, kumpulan model gratis, dan masking scan yang memberi tahu apakah sebuah model benar-benar sesuai klaimnya.
</p>

### Kenapa YurRouter?

- **Jangan bayar untuk yang gratis.** Kumpulan model 100% gratis, kuota dilacak per key — router langsung melewati model begitu kuotanya habis.
- **Tugas ringan tidak pernah menyentuh model berat.** Smart routing memilih model termurah yang benar-benar bisa mengerjakan tugas itu, dan baru naik kelas kalau pekerjaannya memang butuh.
- **Tahu persis Anda sedang bicara dengan siapa.** Masking scan menguji sebuah model dan memberi tahu dengan jujur apakah model itu sesuai klaimnya — atau model yang lebih lemah dengan nama terkenal.
- **Satu server untuk semua AI code tool.** Claude Code, OpenCode, Codex, Gemini CLI, dan lainnya, semua lewat satu endpoint `/v1`.
- **Milik Anda, di mesin Anda.** Self-hosted, tanpa akun, tanpa langganan. Key Anda terenkripsi dan tidak pernah keluar dari server kecuali ke provider pemiliknya.

### Fitur

- **Smart routing (`auto/smart`)** — tangga fleksibel, bukan tier yang kaku. Aturan diputuskan dulu; judge kecil hanya turun tangan di zona abu-abu; verifier memeriksa setiap eskalasi. Saat 5xx atau rate limit, router bergerak menyamping di dalam tier yang sama, bukan lompat ke model mahal. Setiap keputusan dicatat, dan threshold baru diuji dulu dalam shadow mode.
- **Kumpulan gratis (`auto/free`)** — hanya model 100% gratis. Kuota (request, token, per hari) dilacak per key, feed tidak pernah bisa mengubah endpoint, dan model baru tetap dikarantina sampai lolos verifikasi.
- **Masking scan** — scan ringan (~200 token) dan scan penuh (~2.000–2.500 token) dengan baterai 10 tes, sidik jari tokenizer, dan canary probe. Hasilnya: **ASLI**, **CURIGA**, atau **PALSU**. Scan ringan tidak pernah bisa menyatakan sebuah model asli sendirian.
- **Chat per model, dan bandingkan** — ngobrol dengan model apa pun dari dashboard, atau bandingkan 2–3 model sekaligus dengan batas anggaran masing-masing.
- **Penghematan, dalam rupiah** — lihat berapa yang benar-benar dihemat smart routing dibanding dua baseline, dengan biaya asli termasuk kegagalan dan eskalasi. Harga yang tidak diketahui tampil sebagai "—" dan setiap angka diberi label "estimasi" kalau memang estimasi.
- **Rotasi akun** — round-robin, least-used, atau fill-first antar akun Anda, dengan sticky session dan cooldown yang menghormati `Retry-After`.
- **Routing media** — gambar dan TTS di-routing berdasarkan kemampuan, dengan jalan pintas satu model kalau satu model sudah mencakup semua yang dibutuhkan.
- **Mode publik** — di jalur publik, dashboard menjawab 404; panel admin hanya bisa dijangkau dari loopback atau SSH tunnel. API tetap butuh key.
- **Keamanan** — enkripsi per key (AES-256-GCM, satu key per koneksi), secret acak, rate limit di `/v1`, backup dan ekspor terenkripsi.
- **309 provider, 1.800+ model** di `/v1/models`.

### Mulai cepat

```bash
git clone https://github.com/zakirudwan/yurrouter.git
cd yurrouter
npm ci --ignore-scripts
npm run build
PORT=20129 npm run start
```

Buka http://localhost:20129 lalu masuk dengan password default `123456` — ganti setelah login pertama.

### Cara pakai

Buat API key di dashboard (**Endpoint & Key**), lalu arahkan client apa pun yang kompatibel dengan OpenAI ke server Anda:

```bash
curl http://localhost:20129/v1/models \
  -H "Authorization: Bearer <your-key>"

curl http://localhost:20129/v1/chat/completions \
  -H "Authorization: Bearer <your-key>" \
  -H "Content-Type: application/json" \
  -d '{"model": "auto/smart", "messages": [{"role": "user", "content": "Hello!"}]}'
```

Endpoint yang tersedia: `/v1/chat/completions`, `/v1/responses`, `/v1/messages`, `/v1/models`, plus `/codex` dan `/responses` untuk tool yang sesuai. Model khusus: `auto/smart` (smart routing), `auto/free` (hanya kumpulan gratis), `auto/image` dan `auto/tts` (media).

Untuk Claude Code, OpenCode, Codex, Gemini CLI, dan tool lainnya, atur base URL ke `http://localhost:20129/v1` dan pakai API key dari dashboard.

### Dashboard

- **Endpoint & Key** — endpoint `/v1` dan API key Anda
- **Providers** — hubungkan dan kelola provider
- **Chat** — ngobrol dengan model apa pun
- **Scan** — masking scan untuk model apa pun
- **Routing** — aturan smart routing, log keputusan, shadow mode
- **Free Pool** — katalog gratis, kuota, karantina
- **Usage** — request, token, biaya
- **Token Saver** — penghematan dalam rupiah
- **Settings** — bahasa, keamanan, backup

### Deploy ke publik

Lihat [docs/deploy-altare.md](docs/deploy-altare.md) untuk panduan deploy publik lengkap: Caddy dengan TLS, systemd, mode publik, dan cara memastikan dashboard tidak terekspos.

### Catatan keamanan

- API key provider terenkripsi dan hanya pernah dikirim ke provider pemiliknya. Key tidak pernah ditampilkan penuh setelah disimpan, dan tidak pernah dicatat di log.
- Jalankan dashboard di belakang loopback atau SSH tunnel kecuali mode publik aktif.
- Jangan pernah commit `.env` atau direktori data Anda.

### Dokumentasi

Dokumentasi lengkap (Bahasa Indonesia & English): https://zakirudwan.github.io/yurrouter/

### Lisensi

MIT. Lihat [LICENSE](LICENSE).

---

## English

<p>
  <b>Free AI router &amp; token saver. Self-hosted.</b><br>
  One OpenAI-compatible endpoint for 300+ providers and 1,800+ models — with smart routing, a free-model pool, and a masking scan that tells you whether a model is really what it claims to be.
</p>

### Why YurRouter?

- **Never pay for what is free.** A free pool of 100% free models, with quota tracked per key — the router skips a model the moment its quota runs out.
- **Light tasks never touch heavy models.** Smart routing picks the cheapest model that can actually do the job, and only escalates when the work needs it.
- **Know what you are really talking to.** The masking scan probes a model and tells you, honestly, whether it is what it claims to be — or a weaker model wearing a famous name.
- **One server for every AI code tool.** Claude Code, OpenCode, Codex, Gemini CLI and more, all through the same `/v1` endpoint.
- **Yours, on your machine.** Self-hosted, no account, no subscription. Your keys are encrypted at rest and never leave your server except to the provider they belong to.

### Features

- **Smart routing (`auto/smart`)** — a flexible ladder, not fixed tiers. Rules decide first; a small judge only steps in for the gray zone; a verifier checks escalations. On 5xx or rate limits the router moves sideways inside the same tier instead of jumping to an expensive model. Every decision is logged, and new thresholds are tested in shadow mode first.
- **Free pool (`auto/free`)** — only 100% free models. Quota (requests, tokens, per day) is tracked per key, the feed can never change an endpoint, and new models stay quarantined until they pass verification.
- **Masking scan** — a light scan (~200 tokens) and a full scan (~2,000–2,500 tokens) with a 10-test battery, tokenizer fingerprint and canary probes. Verdicts: **ASLI** (genuine), **CURIGA** (suspicious), **PALSU** (fake). A light scan can never label a model genuine on its own.
- **Chat per model, and compare** — talk to any model from the dashboard, or compare 2–3 models side by side with their own budget cap.
- **Savings, in rupiah** — see what smart routing actually saved you against two baselines, with real costs including failures and escalations. Prices that are unknown show as "—" and every figure is labeled "estimasi" when it is one.
- **Account rotation** — round-robin, least-used, or fill-first across your accounts, with sticky sessions and cooldowns that respect `Retry-After`.
- **Media routing** — image and TTS routed by capability, with a single-model shortcut when one model covers everything the task needs.
- **Public mode** — on the public path the dashboard answers 404; the admin panel is only reachable from loopback or an SSH tunnel. The API still needs a key.
- **Security** — per-key encryption (AES-256-GCM, one key per connection), random secrets, rate limits on `/v1`, encrypted backup and export.
- **309 providers, 1,800+ models** on `/v1/models`.

### Quick start

```bash
git clone https://github.com/zakirudwan/yurrouter.git
cd yurrouter
npm ci --ignore-scripts
npm run build
PORT=20129 npm run start
```

Open http://localhost:20129 and log in with the default password `123456` — change it after the first login.

### Use it

Create an API key in the dashboard (**Endpoint & Key**), then point any OpenAI-compatible client at your server:

```bash
curl http://localhost:20129/v1/models \
  -H "Authorization: Bearer <your-key>"

curl http://localhost:20129/v1/chat/completions \
  -H "Authorization: Bearer <your-key>" \
  -H "Content-Type: application/json" \
  -d '{"model": "auto/smart", "messages": [{"role": "user", "content": "Hello!"}]}'
```

Available endpoints: `/v1/chat/completions`, `/v1/responses`, `/v1/messages`, `/v1/models`, plus `/codex` and `/responses` for the matching tools. Special models: `auto/smart` (smart routing), `auto/free` (free pool only), `auto/image` and `auto/tts` (media).

For Claude Code, OpenCode, Codex, Gemini CLI and other tools, set the base URL to `http://localhost:20129/v1` and use a dashboard API key.

### Dashboard

- **Endpoint & Key** — your `/v1` endpoint and API keys
- **Providers** — connect and manage providers
- **Chat** — talk to any model
- **Scan** — masking scan for any model
- **Routing** — smart routing rules, decision log, shadow mode
- **Free Pool** — the free catalogue, quota, quarantine
- **Usage** — requests, tokens, cost
- **Token Saver** — savings in rupiah
- **Settings** — language, security, backup

### Deploy it publicly

See [docs/deploy-altare.md](docs/deploy-altare.md) for a full public deployment: Caddy with TLS, systemd, public mode, and how to verify the dashboard is not exposed.

### Security notes

- API keys for providers are encrypted at rest and only ever sent to the provider they belong to. They are never shown in full after saving, and never logged.
- Run the dashboard behind loopback or an SSH tunnel unless public mode is on.
- Never commit `.env` or your data directory.

### Documentation

Full documentation (Bahasa Indonesia & English): https://zakirudwan.github.io/yurrouter/

### License

MIT. See [LICENSE](LICENSE).
