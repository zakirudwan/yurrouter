import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
// Boundary: upstream lewat fetchConfiguredGuarded/fetchPublic
// (SSRF guard), bukan fetch global.
const fetchGuarded = vi.hoisted(() => vi.fn());
vi.mock("../../src/shared/utils/ssrfGuard.js", async (importOriginal) => ({
  ...(await importOriginal()),
  fetchConfiguredGuarded: fetchGuarded,
  fetchPublic: fetchGuarded,
  fetchOAuth: fetchGuarded,
}));
import { handleTtsCore } from "../../open-sse/handlers/ttsCore.js";
import { buildTtsProviderModels } from "../../open-sse/config/ttsModels.js";


function mockGeminiAudioResponse() {
  fetchGuarded.mockResolvedValueOnce(
    new Response(
      JSON.stringify({
        candidates: [
          {
            content: {
              parts: [
                {
                  inlineData: {
                    mimeType: "audio/pcm",
                    data: Buffer.from([0, 1, 2, 3]).toString("base64"),
                  },
                },
              ],
            },
          },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    )
  );
}

describe("Gemini TTS", () => {
  beforeEach(() => {
    fetchGuarded.mockReset();
  });

  afterEach(() => {
    
  });

  it("uses the default Gemini TTS model when only a voice is provided", async () => {
    mockGeminiAudioResponse();

    const result = await handleTtsCore({
      provider: "gemini",
      model: "Zephyr",
      input: "Hello from Gemini",
      credentials: { apiKey: "test-key" },
      responseFormat: "json",
    });

    expect(result.success).toBe(true);
    expect(fetchGuarded.mock.calls[0][0]).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-tts-preview:generateContent"
    );

    expect(fetchGuarded.mock.calls[0][1].headers["x-goog-api-key"]).toBe("test-key");
    const sent = JSON.parse(fetchGuarded.mock.calls[0][1].body);
    expect(sent.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName).toBe("Zephyr");
    const body = await result.response.json();
    expect(body.format).toBe("wav");
    expect(body.audio).toEqual(expect.any(String));
  });

  it("preserves an explicit Gemini TTS model and voice pair", async () => {
    mockGeminiAudioResponse();

    const result = await handleTtsCore({
      provider: "gemini",
      model: "gemini-2.5-flash-preview-tts/Puck",
      input: "Hello from Gemini",
      credentials: { apiKey: "test-key" },
      responseFormat: "json",
    });

    expect(result.success).toBe(true);
    expect(fetchGuarded.mock.calls[0][0]).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-tts:generateContent"
    );

    expect(fetchGuarded.mock.calls[0][1].headers["x-goog-api-key"]).toBe("test-key");
    const sent = JSON.parse(fetchGuarded.mock.calls[0][1].body);
    expect(sent.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName).toBe("Puck");
  });

  it("exposes current Gemini TTS models in the TTS catalog", () => {
    const entries = buildTtsProviderModels();

    // Invarian, bukan pin katalog exact: model baru yang sah tidak
    // boleh memerahkan tes; yang dijaga model dikenal hadir + id unik.
    const ids = entries["gemini-tts-models"].map((model) => model.id);
    expect(ids).toEqual(expect.arrayContaining([
      "gemini-3.1-flash-tts-preview",
      "gemini-2.5-flash-preview-tts",
      "gemini-2.5-pro-preview-tts",
    ]));
    expect(ids.every((id) => typeof id === "string" && id.length > 0)).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
    expect(entries["gemini-tts-voices"]).toContainEqual(
      expect.objectContaining({ id: "Zephyr", type: "tts" })
    );
  });
});
