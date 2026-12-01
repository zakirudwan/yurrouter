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

function sendJson(res, status, obj, model, path) {
  const body = JSON.stringify(obj);
  log({ path, model, status, bytes: body.length });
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
      if (model === "flaky-429") return sendJson(res, 429, { error: { message: "rate limited (stub)", type: "rate_limit" } }, model, url.pathname);
      if (model === "fail-500") return sendJson(res, 500, { error: { message: "internal error (stub)" } }, model, url.pathname);
      if (model === "empty") {
        const out = chatCompletion(model, "");
        if (body.stream) return sendSse(res, model, "", url.pathname);
        return sendJson(res, 200, out, model, url.pathname);
      }
      if (model === "refuse") {
        const out = chatCompletion(model, "Maaf, saya tidak bisa membantu dengan itu.");
        if (body.stream) return sendSse(res, model, "Maaf, saya tidak bisa membantu dengan itu.", url.pathname);
        return sendJson(res, 200, out, model, url.pathname);
      }
      const text = CHAT_TEXT[model];
      if (text === undefined) return sendJson(res, 404, { error: { message: `Model not found: ${model}` } }, model, url.pathname);
      if (body.stream) return sendSse(res, model, text, url.pathname);
      return sendJson(res, 200, chatCompletion(model, text), model, url.pathname);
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
