<p align="center">
  <img src="public/logo-y.svg" width="80" alt="YurRouter logo">
</p>

<h1 align="center">YurRouter</h1>

<p align="center">
  <b>Free AI router &amp; token saver. Self-hosted.</b><br>
  One OpenAI-compatible endpoint for 300+ providers and 1,800+ models — with smart routing, a free-model pool, and a masking scan that tells you whether a model is really what it claims to be.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/version-0.5.123--yurrouter.1-blue" alt="version">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-green" alt="license"></a>
</p>

## Why YurRouter?

- **Never pay for what is free.** A free pool of 100% free models, with quota tracked per key — the router skips a model the moment its quota runs out.
- **Light tasks never touch heavy models.** Smart routing picks the cheapest model that can actually do the job, and only escalates when the work needs it.
- **Know what you are really talking to.** The masking scan probes a model and tells you, honestly, whether it is what it claims to be — or a weaker model wearing a famous name.
- **One server for every AI code tool.** Claude Code, OpenCode, Codex, Gemini CLI and more, all through the same `/v1` endpoint.
- **Yours, on your machine.** Self-hosted, no account, no subscription. Your keys are encrypted at rest and never leave your server except to the provider they belong to.

## Features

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

## Quick start

```bash
git clone https://github.com/zakirudwan/yurrouter.git
cd yurrouter
npm ci --ignore-scripts
npm run build
PORT=20129 npm run start
```

Open http://localhost:20129 and log in with the default password `123456` — change it after the first login.

## Use it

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

## Dashboard

- **Endpoint & Key** — your `/v1` endpoint and API keys
- **Providers** — connect and manage providers
- **Chat** — talk to any model
- **Scan** — masking scan for any model
- **Routing** — smart routing rules, decision log, shadow mode
- **Free Pool** — the free catalogue, quota, quarantine
- **Usage** — requests, tokens, cost
- **Token Saver** — savings in rupiah
- **Settings** — language, security, backup

## Deploy it publicly

See [docs/deploy-altare.md](docs/deploy-altare.md) for a full public deployment: Caddy with TLS, systemd, public mode, and how to verify the dashboard is not exposed.

## Security notes

- API keys for providers are encrypted at rest and only ever sent to the provider they belong to. They are never shown in full after saving, and never logged.
- Run the dashboard behind loopback or an SSH tunnel unless public mode is on.
- Never commit `.env` or your data directory.

## License

MIT. See [LICENSE](LICENSE).
