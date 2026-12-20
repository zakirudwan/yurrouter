<p align="center">
  <img src="public/banner.svg" width="100%" alt="YurRouter — Free AI router & token saver">
</p>

<p align="center">
  <img src="https://img.shields.io/badge/version-1.13.0-2F6BFF" alt="version 1.13.0">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-green" alt="license MIT"></a>
  <a href="https://zakirudwan.github.io/yurrouter/"><img src="https://img.shields.io/badge/docs-yurrouter.github.io-2F6BFF" alt="docs"></a>
  <img src="https://img.shields.io/badge/providers-330-EC4899" alt="330 providers">
  <img src="https://img.shields.io/badge/models-1800%2B-8B5CF6" alt="1800+ models">
  <img src="https://img.shields.io/badge/bahasa-Indonesia%20%26%20English-2F6BFF" alt="Bahasa Indonesia and English">
</p>

<p align="center">
  <a href="#bahasa-indonesia">Bahasa Indonesia</a> &nbsp;|&nbsp; <a href="#english">English</a>
</p>

<p align="center"><b>Cara kerja • How it works</b></p>

```mermaid
flowchart LR
    A["Tool AI kamu<br/>Claude Code • OpenCode • Codex"] --> B["YurRouter<br/>:20129 /v1"]
    B --> C{"auto/smart"}
    C -->|"tugas ringan"| D["Model murah / gratis"]
    C -->|"tugas berat"| E["Model kuat"]
    C -->|"5xx / rate limit"| F["Pindah menyamping<br/>di tier yang sama"]
    B --> G{"auto/free"}
    G --> H["Hanya model<br/>100% gratis"]
```

---

## Bahasa Indonesia

<table>
<tr>
<td width="170"><img src="public/mascot.webp" width="150" alt="Maskot YurRouter"></td>
<td>
<b>Router AI gratis &amp; penghemat token. Self-hosted.</b><br><br>
Satu endpoint yang kompatibel dengan OpenAI untuk 300+ provider dan 1.800+ model — dengan smart routing, kumpulan model gratis, dan masking scan yang memberi tahu apakah sebuah model benar-benar sesuai klaimnya.
</td>
</tr>
</table>

### Kenapa YurRouter?

- **Jangan bayar untuk yang gratis.** Kumpulan model 100% gratis, kuota dilacak per key — router langsung melewati model begitu kuotanya habis.
- **Tugas ringan tidak pernah menyentuh model berat.** Smart routing memilih model termurah yang benar-benar bisa mengerjakan tugas itu, dan baru naik kelas kalau pekerjaannya memang butuh.
- **Tahu persis Anda sedang bicara dengan siapa.** Masking scan menguji sebuah model dan memberi tahu dengan jujur apakah model itu sesuai klaimnya — atau model yang lebih lemah dengan nama terkenal.
- **Satu server untuk semua AI code tool.** Claude Code, OpenCode, Codex, Gemini CLI, dan lainnya, semua lewat satu endpoint `/v1`.
- **Milik Anda, di mesin Anda.** Self-hosted, tanpa akun, tanpa langganan. Key Anda terenkripsi dan tidak pernah keluar dari server kecuali ke provider pemiliknya.

### Fitur

| Fitur | Penjelasan |
|---|---|
| **Smart routing** (`auto/smart`) | Tangga fleksibel, bukan tier yang kaku. Aturan diputuskan dulu; judge kecil hanya turun tangan di zona abu-abu; verifier memeriksa setiap eskalasi. Saat 5xx atau rate limit, router bergerak menyamping di dalam tier yang sama, bukan lompat ke model mahal. Setiap keputusan dicatat, dan threshold baru diuji dulu dalam shadow mode. |
| **Kumpulan gratis** (`auto/free`) | Hanya model 100% gratis. Kuota (request, token, per hari) dilacak per key, feed tidak pernah bisa mengubah endpoint, dan model baru tetap dikarantina sampai lolos verifikasi. |
| **Masking scan** | Scan ringan (~200 token) dan scan penuh (~2.000–2.500 token) dengan baterai 10 tes, sidik jari tokenizer, dan canary probe. Hasilnya: **ASLI**, **CURIGA**, atau **PALSU**. Scan ringan tidak pernah bisa menyatakan sebuah model asli sendirian. |
| **Chat & bandingkan** | Ngobrol dengan model apa pun dari dashboard, atau bandingkan 2–3 model sekaligus dengan batas anggaran masing-masing. |
| **Penghematan, dalam rupiah** | Di menu Usage: lihat berapa yang benar-benar dihemat smart routing dibanding dua baseline, dengan biaya asli termasuk kegagalan dan eskalasi. Harga yang tidak diketahui tampil sebagai "—" dan setiap angka diberi label "estimasi" kalau memang estimasi. |
| **Rotasi akun** | Round-robin, least-used, atau fill-first antar akun Anda, dengan sticky session dan cooldown yang menghormati `Retry-After`. |
| **Routing media** | Gambar dan TTS di-routing berdasarkan kemampuan, dengan jalan pintas satu model kalau satu model sudah mencakup semua yang dibutuhkan. |
| **Mode publik** | Di jalur publik, dashboard menjawab 404; panel admin hanya bisa dijangkau dari loopback atau SSH tunnel. API tetap butuh key. |
| **Keamanan** | Enkripsi per key (AES-256-GCM, satu key per koneksi), secret acak, rate limit di `/v1`, backup dan ekspor terenkripsi. |
| **330 provider, 1.800+ model** | Semua tersedia di `/v1/models`. |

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

Khusus Claude Code (terutama 2.1.353 ke atas): sejak versi itu, dengan `ANTHROPIC_BASE_URL` kustom, `ANTHROPIC_AUTH_TOKEN` dikirim sebagai header `Authorization: Bearer`, sedangkan header `x-api-key` hanya diisi dari `ANTHROPIC_API_KEY`. Set **keduanya** dengan nilai API key YurRouter yang sama (setup dari dashboard CLI Tools sudah menulis keduanya):

```bash
export ANTHROPIC_BASE_URL="http://localhost:20129/v1"
export ANTHROPIC_AUTH_TOKEN="<api-key-dari-dashboard>"
export ANTHROPIC_API_KEY="<api-key-dari-dashboard>"
```

Kalau sesudah upgrade Claude Code muncul `401`: periksa kedua variabel itu — token lama yang basi di salah satunya tidak lagi memblokir yang valid (router memvalidasi semua kandidat key), tapi kalau dua-duanya salah/kosong tetap 401. Samakan nilainya dengan API key aktif di dashboard, lalu restart Claude Code.

### Dashboard

| Menu | Fungsi |
|---|---|
| **Endpoint & Key** | Endpoint `/v1` dan API key Anda |
| **Providers** | Hubungkan dan kelola provider |
| **Chat** | Ngobrol dengan model apa pun |
| **Scan** | Masking scan untuk model apa pun |
| **Routing** | Aturan smart routing, log keputusan, shadow mode |
| **Free Pool** | Katalog gratis, kuota, karantina |
| **Usage** | Request, token, biaya, penghematan smart routing dalam rupiah |
| **Token Saver** | Kompresi token (RTK) |
| **Settings** | Bahasa, keamanan, backup |

### Deploy ke publik

Jalankan di server mana pun dengan perintah install di atas — dashboard jalan di `http://localhost:20129`. Untuk akses dari luar, pakai SSH tunnel, atau aktifkan mode publik (dashboard tidak terekspos ke publik tanpa header khusus).

### Catatan keamanan

- API key provider terenkripsi dan hanya pernah dikirim ke provider pemiliknya. Key tidak pernah ditampilkan penuh setelah disimpan, dan tidak pernah dicatat di log.
- Jalankan dashboard di belakang loopback atau SSH tunnel kecuali mode publik aktif.
- Jangan pernah commit `.env` atau direktori data Anda.

### Dokumentasi

Dokumentasi lengkap (Bahasa Indonesia & English): https://zakirudwan.github.io/yurrouter/

### Rilis & publish npm (maintainer)

Paket npm `yurrouter` (dari folder `cli/`) terpublish otomatis oleh workflow
[`.github/workflows/publish-npm.yml`](.github/workflows/publish-npm.yml) setiap
ada tag `v*` atau GitHub Release diterbitkan. Sekali saja, pilih **satu** jalur:

1. **Trusted publishing OIDC (utama, tanpa token).** Di npmjs.com buka paket
   `yurrouter` → **Settings → Trusted Publisher → GitHub Actions**, isi:
   Organization/user `zakirudwan`, Repository `yurrouter`, Workflow filename
   `publish-npm.yml`, Environment name dikosongkan. Publish berikutnya jalan
   sendiri dengan provenance. Catatan: trusted publisher hanya bisa diset
   setelah paketnya ada di npm — kalau `yurrouter` belum pernah terpublish,
   publish pertama pakai jalur token di bawah (atau manual), baru set OIDC.
2. **Fallback secret `NPM_TOKEN`.** Buat granular access token di npmjs.com
   (izin publish untuk paket `yurrouter`), lalu simpan sebagai secret repo:
   GitHub → repo `zakirudwan/yurrouter` → **Settings → Secrets and variables →
   Actions → New repository secret**, nama `NPM_TOKEN`. Selama secret ini ada,
   workflow publish memakai token; **hapus secret-nya setelah trusted
   publisher aktif** supaya jalur OIDC yang dipakai.

Cara rilis: naikkan `version` di `cli/package.json` **dan** `package.json`
root ke angka yang sama, commit, lalu push tag-nya (mis. `git tag v1.2.3 &&
git push origin v1.2.3`) atau buat GitHub Release dari tag itu. Workflow
menolak jalan kalau tag tidak sama dengan kedua versi tersebut, membangun
bundle CLI dari source tag itu, lalu publish tarball-nya. Tag prerelease
(mis. `v1.2.3-rc.1`) masuk dist-tag `next`, bukan `latest`. Push tag +
Release untuk versi yang sama aman: run kedua skip karena versinya sudah ada
di npm. Retry tag lama tanpa tag baru: **Actions → Publish to npm → Run
workflow**, isi tag yang sudah ada.

**Binary Rust tidak ikut rilis (fail-open, disengaja).** Pipeline publish
tidak membangun binary Rust, jadi paket hasil rilis bisa terbit tanpa binary
`yur-sidecar` dan tanpa addon `yur-native` (`.node`). Itu bukan rilis rusak:
tanpa binary sidecar, `YUR_SIDECAR=1` hanya log lalu Node melayani semua
jalur sendiri (boot tidak pernah gagal gara-gara sidecar); tanpa addon,
loader jatuh ke fallback JS identik. Perilaku rilis resmi saat ini = Node/JS
murni. Kontrak + syarat mengaktifkan Rust di rilis ada di
[`docs/rust-rewrite-plan.md`](docs/rust-rewrite-plan.md) bagian "Packaging
rilis: fail-open eksplisit".

### Lisensi

MIT. Lihat [LICENSE](LICENSE).

---

## English

<table>
<tr>
<td width="170"><img src="public/mascot.webp" width="150" alt="YurRouter mascot"></td>
<td>
<b>Free AI router &amp; token saver. Self-hosted.</b><br><br>
One OpenAI-compatible endpoint for 300+ providers and 1,800+ models — with smart routing, a free-model pool, and a masking scan that tells you whether a model is really what it claims to be.
</td>
</tr>
</table>

### Why YurRouter?

- **Never pay for what is free.** A free pool of 100% free models, with quota tracked per key — the router skips a model the moment its quota runs out.
- **Light tasks never touch heavy models.** Smart routing picks the cheapest model that can actually do the job, and only escalates when the work needs it.
- **Know what you are really talking to.** The masking scan probes a model and tells you, honestly, whether it is what it claims to be — or a weaker model wearing a famous name.
- **One server for every AI code tool.** Claude Code, OpenCode, Codex, Gemini CLI and more, all through the same `/v1` endpoint.
- **Yours, on your machine.** Self-hosted, no account, no subscription. Your keys are encrypted at rest and never leave your server except to the provider they belong to.

### Features

| Feature | What it does |
|---|---|
| **Smart routing** (`auto/smart`) | A flexible ladder, not fixed tiers. Rules decide first; a small judge only steps in for the gray zone; a verifier checks escalations. On 5xx or rate limits the router moves sideways inside the same tier instead of jumping to an expensive model. Every decision is logged, and new thresholds are tested in shadow mode first. |
| **Free pool** (`auto/free`) | Only 100% free models. Quota (requests, tokens, per day) is tracked per key, the feed can never change an endpoint, and new models stay quarantined until they pass verification. |
| **Masking scan** | A light scan (~200 tokens) and a full scan (~2,000–2,500 tokens) with a 10-test battery, tokenizer fingerprint and canary probes. Verdicts: **ASLI** (genuine), **CURIGA** (suspicious), **PALSU** (fake). A light scan can never label a model genuine on its own. |
| **Chat & compare** | Talk to any model from the dashboard, or compare 2–3 models side by side with their own budget cap. |
| **Savings, in rupiah** | In the Usage menu: see what smart routing actually saved you against two baselines, with real costs including failures and escalations. Prices that are unknown show as "—" and every figure is labeled "estimasi" when it is one. |
| **Account rotation** | Round-robin, least-used, or fill-first across your accounts, with sticky sessions and cooldowns that respect `Retry-After`. |
| **Media routing** | Image and TTS routed by capability, with a single-model shortcut when one model covers everything the task needs. |
| **Public mode** | On the public path the dashboard answers 404; the admin panel is only reachable from loopback or an SSH tunnel. The API still needs a key. |
| **Security** | Per-key encryption (AES-256-GCM, one key per connection), random secrets, rate limits on `/v1`, encrypted backup and export. |
| **330 providers, 1,800+ models** | All available on `/v1/models`. |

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

Claude Code specifically (2.1.353 and later): with a custom `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN` is sent as the `Authorization: Bearer` header, while the `x-api-key` header is only filled from `ANTHROPIC_API_KEY`. Set **both** to the same YurRouter API key (the dashboard CLI Tools setup already writes both):

```bash
export ANTHROPIC_BASE_URL="http://localhost:20129/v1"
export ANTHROPIC_AUTH_TOKEN="<api-key-from-dashboard>"
export ANTHROPIC_API_KEY="<api-key-from-dashboard>"
```

If Claude Code returns `401` after upgrading, check both variables — a stale token in one of them no longer blocks the valid one (the router validates every key candidate), but if both are wrong or empty it stays 401. Set both to an active dashboard API key and restart Claude Code.

### Dashboard

| Menu | What it does |
|---|---|
| **Endpoint & Key** | Your `/v1` endpoint and API keys |
| **Providers** | Connect and manage providers |
| **Chat** | Talk to any model |
| **Scan** | Masking scan for any model |
| **Routing** | Smart routing rules, decision log, shadow mode |
| **Free Pool** | The free catalogue, quota, quarantine |
| **Usage** | Requests, tokens, cost, smart-routing savings in rupiah |
| **Token Saver** | Token compression (RTK) |
| **Settings** | Language, security, backup |

### Deploy it publicly

Run it on any server with the install command above — the dashboard runs on `http://localhost:20129`. For outside access, use an SSH tunnel, or enable public mode (the dashboard is not exposed to the public without a special header).

### Security notes

- API keys for providers are encrypted at rest and only ever sent to the provider they belong to. They are never shown in full after saving, and never logged.
- Run the dashboard behind loopback or an SSH tunnel unless public mode is on.
- Never commit `.env` or your data directory.

### Documentation

Full documentation (Bahasa Indonesia & English): https://zakirudwan.github.io/yurrouter/

### Release & npm publishing (maintainer)

The `yurrouter` npm package (from `cli/`) is published automatically by
[`.github/workflows/publish-npm.yml`](.github/workflows/publish-npm.yml) on
every `v*` tag or published GitHub Release. One-time setup, pick **one** path:

1. **Trusted publishing OIDC (primary, no token).** On npmjs.com open the
   `yurrouter` package → **Settings → Trusted Publisher → GitHub Actions** and
   enter: Organization/user `zakirudwan`, Repository `yurrouter`, Workflow
   filename `publish-npm.yml`, Environment name left empty. Later publishes
   run on their own with provenance. Note: a trusted publisher can only be
   configured once the package exists on npm — if `yurrouter` has never been
   published, do the first publish via the token path below (or manually),
   then set up OIDC.
2. **Fallback `NPM_TOKEN` secret.** Create a granular access token on
   npmjs.com (publish permission for the `yurrouter` package) and store it as
   a repository secret: GitHub → `zakirudwan/yurrouter` → **Settings →
   Secrets and variables → Actions → New repository secret**, named
   `NPM_TOKEN`. While this secret exists the workflow publishes with the
   token; **delete it once the trusted publisher is active** so the OIDC path
   is used.

To release: bump `version` in both `cli/package.json` **and** the root
`package.json` to the same number, commit, then push the tag (e.g.
`git tag v1.2.3 && git push origin v1.2.3`) or create a GitHub Release from
that tag. The workflow refuses to run if the tag differs from either version,
builds the CLI bundle from that tag's source, and publishes the tarball.
Prerelease tags (e.g. `v1.2.3-rc.1`) go to the `next` dist-tag, not
`latest`. Pushing a tag plus a Release for the same version is safe: the
second run skips because the version is already on npm. To retry an existing
tag without a new one: **Actions → Publish to npm → Run workflow** and enter
the existing tag.

**Rust binaries are not shipped in releases (fail-open, deliberate).** The
publish pipeline does not build any Rust binary, so a released package may
ship without the `yur-sidecar` binary and without the `yur-native` addon
(`.node`). That is not a broken release: without the sidecar binary,
`YUR_SIDECAR=1` only logs and Node serves every route itself (Node boot never
fails because of the sidecar); without the addon, the loader falls back to
the identical JS implementation. Current official releases therefore behave
as pure Node/JS. The contract and what enabling Rust in releases would take
are documented in [`docs/rust-rewrite-plan.md`](docs/rust-rewrite-plan.md)
("Packaging rilis: fail-open eksplisit").

### License

MIT. See [LICENSE](LICENSE).
