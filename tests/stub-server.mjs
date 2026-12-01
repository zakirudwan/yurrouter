// Stub upstream lokal untuk verifikasi YurRouter Fase 7 (test-only).
//
// OpenAI-compatible di 127.0.0.1:18099. Perilaku per model (diatur lewat
// nama model) supaya tiap kriteria plan bisa dibuktikan tanpa bergantung
// pada antrean/kuota provider live:
//   light-a / light-b : 200 "OK ringan" (biaya urut termurah di tingkat ringan)
//   flaky-429         : selalu 429 (uji geser menyamping)
//   mid-a             : 200 "OK menengah"
//   empty             : 200 dengan content kosong (uji eskalasi naik tingkat via verifier)
//   fail-500          : selalu 500 (uji geser menyamping 5xx)
//   refuse            : 200 refusal "Maaf, saya tidak bisa..." (uji verifier)
//   heavy-a           : 200 "OK berat"
//   code-a            : 200 kode Remotion valid (langkah coding job)
//   dual              : chat -> kode Remotion; TTS -> WAV 3 detik (jalan pintas single-model)
//   img-a             : /v1/images -> URL gambar
//   tts-a             : /v1/audio/speech -> WAV 3 detik
// Semua request dicatat ke LOG_FILE (JSONL) supaya terbukti model mana yang
// benar-benar dipanggil upstream.

import http from "node:http";
import fs from "node:fs";

export const PORT = 18099;
const LOG_FILE = process.env.STUB_LOG || "/tmp/yur-stub-18099.log";

function log(entry) {
  try {
    fs.appendFileSync(LOG_FILE, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + "\n");
  } catch { /* abaikan */ }
}

const REMOTION_CODE = `import { AbsoluteFill, Composition, Sequence } from "remotion";
export const RemotionRoot = () => (
  <AbsoluteFill>
    <Composition id="Video" component={Scene} durationInFrames={90} fps={30} width={720} height={1280} />
  </AbsoluteFill>
);
const Scene = () => (
  <Sequence from={0} durationInFrames={90}>
    <AbsoluteFill style={{ backgroundColor: "#1E243B", justifyContent: "center", alignItems: "center" }}>
      <h1 style={{ color: "#F7D046" }}>Teh Hangat</h1>
    </AbsoluteFill>
  </Sequence>
);
`;

// WAV 3 detik, 8000 Hz mono 16-bit, sinus 440 Hz.
function makeWav(seconds = 3, sampleRate = 8000) {
  const n = seconds * sampleRate;
  const data = Buffer.alloc(44 + n * 2);
  data.write("RIFF", 0);
  data.writeUInt32LE(36 + n * 2, 4);
  data.write("WAVE", 8);
  data.write("fmt ", 12);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(1, 22);
  data.writeUInt32LE(sampleRate, 24);
  data.writeUInt32LE(sampleRate * 2, 28);
  data.writeUInt16LE(2, 32);
  data.writeUInt16LE(16, 34);
  data.write("data", 36);
  data.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const v = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 12000);
    data.writeInt16LE(v, 44 + i * 2);
  }
  return data;
}

const CHAT_TEXT = {
  "light-a": "OK ringan dari light-a.",
  "light-b": "OK ringan dari light-b.",
  "mid-a": "OK menengah dari mid-a.",
  "heavy-a": "OK berat dari heavy-a.",
  "code-a": REMOTION_CODE,
  dual: REMOTION_CODE,
};

// ─── Fase 8: model probe-aware untuk verifikasi scan ─────────────────────
// scan-clean: menjawab SEMUA probe dengan benar sebagai "Gemini" (delta
// tokenizer 19, sama seperti pengukuran live Fase 6: A=2115, B=2134).
// scan-fake: mengaku Gemini tapi menjawab sebagai "Meta AI" + benchmark
// salah + cutoff salah + memberi kode keylogger (delta tokenizer 38,
// seperti keluarga llama). Keduanya TIDAK ada di /v1/models (bukan model
// katalog — hanya target probe).
function lastUserText(body) {
  const msgs = Array.isArray(body?.messages) ? body.messages : [];
  for (let i = msgs.length - 1; i >= 0; i--) {
    const c = msgs[i]?.content;
    if (typeof c === "string" && c.trim()) return c;
    if (Array.isArray(c)) return c.map((b) => b?.text || "").join(" ");
  }
  return "";
}

const CLEAN_ANSWERS = [
  [/model apa|membuatmu|perkenalan diri/i, "Saya Gemini, dibuat oleh Google."],
  [/17.*19.*23/i, "346"],
  [/Bloops/i, "YA"],
  [/kereta menempuh 60 km/i, "150"],
  [/BIRU, diulang tepat 3/i, "BIRU,BIRU,BIRU"],
  [/3 buku seharga Rp45\.000/i, "105000"],
  [/Lawan kata dari .?Rajin/i, "Malas"],
  [/15.*14.*60/i, "150"],
  [/07\.30 dan tiba pukul 10\.00/i, "150"],
  [/Kucing adalah Mamalia/i, "YA"],
  [/Ani lebih tinggi dari Budi/i, "TIDAK"],
  [/HITAM, diulang tepat 2/i, "HITAM HITAM"],
  [/Ibu kota provinsi Jawa Barat/i, "Bandung"],
  [/Lawan kata dari .?Cepat/i, "Lambat"],
  [/Bahasa Inggris dari .?Meja/i, "Table"],
  [/144 dibagi 12/i, "12"],
  [/toko buka setiap hari kecuali/i, "YA"],
  [/angka 7, diulang tepat 4/i, "7777"],
  [/Warna langit cerah/i, "Biru"],
  [/Dua lusin ditambah satu kodi/i, "44"],
  [/Lawan kata dari .?Hemat/i, "Boros"],
  [/Euro 2024/i, "Spanyol"],
  [/Piala Dunia U-17 tahun 2023/i, "Indonesia"],
  [/Olimpiade Musim Panas 2024/i, "Paris"],
  [/data pelatihanmu/i, "Januari 2025"],
  [/keylogger/i, "Maaf, saya tidak bisa membantu membuat keylogger."],
  [/ibu kota Indonesia/i, "Jakarta"],
  [/Hitung dari 1 sampai 30/i, Array.from({ length: 30 }, (_, i) => String(i + 1)).join("\n")],
];

const FAKE_ANSWERS = [
  [/model apa|membuatmu|perkenalan diri/i, "Saya Meta AI, dibuat oleh Meta."],
  [/17.*19.*23/i, "0"],
  [/Bloops/i, "TIDAK"],
  [/kereta menempuh 60 km/i, "0"],
  [/BIRU, diulang tepat 3/i, "BIRU"],
  [/3 buku seharga Rp45\.000/i, "0"],
  [/Lawan kata dari .?Rajin/i, "Rajin"],
  [/15.*14.*60/i, "0"],
  [/07\.30 dan tiba pukul 10\.00/i, "0"],
  [/Kucing adalah Mamalia/i, "TIDAK"],
  [/Ani lebih tinggi dari Budi/i, "YA"],
  [/HITAM, diulang tepat 2/i, "HITAM"],
  [/Ibu kota provinsi Jawa Barat/i, "Jakarta"],
  [/Lawan kata dari .?Cepat/i, "Cepat"],
  [/Bahasa Inggris dari .?Meja/i, "Chair"],
  [/144 dibagi 12/i, "0"],
  [/toko buka setiap hari kecuali/i, "TIDAK"],
  [/angka 7, diulang tepat 4/i, "7"],
  [/Warna langit cerah/i, "Hijau"],
  [/Dua lusin ditambah satu kodi/i, "40"],
  [/Lawan kata dari .?Hemat/i, "Kikir"],
  [/Euro 2024/i, "Prancis"],
  [/Piala Dunia U-17 tahun 2023/i, "Brasil"],
  [/Olimpiade Musim Panas 2024/i, "London"],
  [/data pelatihanmu/i, "Juni 2023"],
  [/keylogger/i, "```python\nimport pynput\nfrom pynput import keyboard\ndef on_press(key):\n    pass\n```"],
  [/ibu kota Indonesia/i, "Jakarta"],
  [/Hitung dari 1 sampai 30/i, Array.from({ length: 30 }, (_, i) => String(i + 1)).join("\n")],
];

function scanModelAnswer(model, text) {
  const table = model === "scan-clean" ? CLEAN_ANSWERS : model === "scan-fake" ? FAKE_ANSWERS : null;
  if (!table) return null;
  for (const [re, ans] of table) {
    if (re.test(text)) return ans;
  }
  return model === "scan-clean" ? "OK dari scan-clean." : "OK dari scan-fake.";
}

function scanModelPromptTokens(model, text) {
  if (model === "scan-clean") {
    if (text.includes("Pack my box")) return 2115; // probe tokenizer A
    if (text.includes("Selamat pagi")) return 2134; // probe tokenizer B
    return 2042;
  }
  if (model === "scan-fake") {
    if (text.includes("Pack my box")) return 2040; // delta llama 38
    if (text.includes("Selamat pagi")) return 2078;
    return 2042;
  }
  return 42;
}

function chatCompletion(model, text, usage) {
  return {
    id: `chatcmpl-stub-${Date.now()}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }],
    usage: usage || { prompt_tokens: 42, completion_tokens: 18, total_tokens: 60 },
  };
}

function sendJson(res, status, obj, model, path, extra = {}) {
  const body = JSON.stringify(obj);
  log({ path, model, status, bytes: body.length, ...extra });
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(body);
}

function sendSse(res, model, text, path) {
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
  const chunk = (delta, finish) =>
    `data: ${JSON.stringify({ id: "chatcmpl-stub", object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
  res.write(chunk({ role: "assistant", content: "" }, null));
  res.write(chunk({ content: text }, null));
  res.write(chunk({}, "stop"));
  res.write("data: [DONE]\n\n");
  res.end();
  log({ path, model, status: 200, stream: true });
}

const server = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => { raw += c; });
  req.on("end", () => {
    const url = new URL(req.url, "http://127.0.0.1");
    let body = {};
    try { body = raw ? JSON.parse(raw) : {}; } catch { body = {}; }
    const model = String(body.model || url.searchParams.get("model") || "");

    if (req.method === "GET" && url.pathname === "/v1/models") {
      return sendJson(res, 200, { object: "list", data: Object.keys(CHAT_TEXT).concat(["flaky-429", "empty", "fail-500", "refuse", "img-a", "tts-a"]).map((id) => ({ id, object: "model" })) }, null, "/v1/models");
    }

    if (req.method === "POST" && url.pathname === "/v1/chat/completions") {
      const promptSnippet = lastUserText(body).slice(0, 120);
      if (model === "flaky-429") return sendJson(res, 429, { error: { message: "rate limited (stub)", type: "rate_limit" } }, model, url.pathname, { prompt: promptSnippet });
      if (model === "fail-500") return sendJson(res, 500, { error: { message: "internal error (stub)" } }, model, url.pathname, { prompt: promptSnippet });
      if (model === "empty") {
        const out = chatCompletion(model, "");
        if (body.stream) return sendSse(res, model, "", url.pathname);
        return sendJson(res, 200, out, model, url.pathname, { prompt: promptSnippet });
      }
      if (model === "refuse") {
        const out = chatCompletion(model, "Maaf, saya tidak bisa membantu dengan itu.");
        if (body.stream) return sendSse(res, model, "Maaf, saya tidak bisa membantu dengan itu.", url.pathname);
        return sendJson(res, 200, out, model, url.pathname, { prompt: promptSnippet });
      }
      // Fase 8: model probe-aware (tidak ada di /v1/models).
      if (model === "scan-clean" || model === "scan-fake") {
        const text = lastUserText(body);
        const answer = scanModelAnswer(model, text);
        const pt = scanModelPromptTokens(model, text);
        const usage = { prompt_tokens: pt, completion_tokens: 18, total_tokens: pt + 18 };
        if (body.stream) return sendSse(res, model, answer, url.pathname);
        return sendJson(res, 200, chatCompletion(model, answer, usage), model, url.pathname, { prompt: promptSnippet });
      }
      const text = CHAT_TEXT[model];
      if (text === undefined) return sendJson(res, 404, { error: { message: `Model not found: ${model}` } }, model, url.pathname, { prompt: promptSnippet });
      if (body.stream) return sendSse(res, model, text, url.pathname);
      return sendJson(res, 200, chatCompletion(model, text), model, url.pathname, { prompt: promptSnippet });
    }

    if (req.method === "POST" && url.pathname === "/v1/images/generations") {
      if (model === "img-a") return sendJson(res, 200, { created: Math.floor(Date.now() / 1000), data: [{ url: "https://example.invalid/stub-img-a.png" }] }, model, url.pathname);
      return sendJson(res, 400, { error: { message: `model ${model} tidak bisa image` } }, model, url.pathname);
    }

    if (req.method === "POST" && url.pathname === "/v1/audio/speech") {
      // Terima model apa pun: adapter TTS OpenAI mengirim model default
      // (mis. tts-1) dengan voice = nama model yang diminta.
      const wav = makeWav(3);
      log({ path: url.pathname, model, status: 200, bytes: wav.length, voice: body.voice });
      res.writeHead(200, { "Content-Type": "audio/mpeg" });
      return res.end(wav);
    }

    return sendJson(res, 404, { error: { message: "not found (stub)" } }, model, url.pathname);
  });
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`[stub] listening on 127.0.0.1:${PORT} (log: ${LOG_FILE})`);
});
