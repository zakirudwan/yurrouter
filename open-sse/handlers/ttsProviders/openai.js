// OpenAI TTS — model format: "tts-model/voice"
import { Buffer } from "node:buffer";
import { ttsFetch } from "./_base.js";
import { PROVIDER_MEDIA } from "../../providers/index.js";

const DEFAULT_TTS_MODEL = PROVIDER_MEDIA["openai"]?.ttsConfig?.defaultModel;

export default {
  async synthesize(text, model, credentials) {
    if (!credentials?.apiKey) throw new Error("No OpenAI API key configured");

    let ttsModel = DEFAULT_TTS_MODEL;
    let voice = "alloy";
    if (model && model.includes("/")) {
      const parts = model.split("/");
      if (parts.length === 2) [ttsModel, voice] = parts;
    } else if (model) {
      voice = model;
    }

    // baseUrl node openai-compatible sudah mengandung "/v1" (konvensi yang
    // sama dipakai executor chat) — buang sufiks itu sebelum menambah
    // "/v1/audio/speech" supaya tidak jadi /v1/v1/...
    const rawBase = credentials.providerSpecificData?.baseUrl || credentials.baseUrl || "https://api.openai.com";
    const baseUrl = rawBase.replace(/\/+$/, "").replace(/\/v1$/, "");
    const res = await ttsFetch(`${baseUrl}/v1/audio/speech`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": `Bearer ${credentials.apiKey}` },
      body: JSON.stringify({ model: ttsModel, voice, input: text }),
    }, credentials);
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err?.error?.message || `OpenAI TTS failed: ${res.status}`);
    }
    const buf = await res.arrayBuffer();
    return { base64: Buffer.from(buf).toString("base64"), format: "mp3" };
  },
};
