// POST /api/dashboard/chat/completions (BasicChat) — route ini hanya proxy
// tipis ke handler chat produksi (handleChat, sama seperti
// /api/v1/chat/completions). Tes memakai mock handleChat: membuktikan request
// diteruskan APA ADANYA (body utuh, belum dibaca route) dan respons SSE
// dikembalikan tanpa diubah. Auth TIDAK diuji di sini — itu ranah middleware
// dashboardGuard (deny-by-default /api/*), lihat dashboard-guard.test.js.
import { describe, it, expect, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  handleChat: vi.fn(),
  initTranslators: vi.fn(),
}));

vi.mock("@/sse/handlers/chat.js", () => ({
  handleChat: mocks.handleChat,
}));

vi.mock("open-sse/translator/index.js", () => ({
  initTranslators: mocks.initTranslators,
}));

const route = await import(
  "../../src/app/api/dashboard/chat/completions/route.js"
);

function chatRequest(body) {
  return new Request("http://localhost/api/dashboard/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
    },
    body: JSON.stringify(body),
  });
}

const BASIC_CHAT_BODY = {
  model: "openai/gpt-4o-mini",
  messages: [
    { role: "user", content: "Halo" },
    {
      role: "user",
      content: [
        { type: "text", text: "Apa ini?" },
        { type: "image_url", image_url: { url: "data:image/png;base64,AAA" } },
      ],
    },
  ],
  stream: true,
};

describe("POST /api/dashboard/chat/completions", () => {
  it("meneruskan request apa adanya ke handleChat dan mengembalikan SSE-nya", async () => {
    const sse = new Response(
      'data: {"choices":[{"delta":{"content":"Hai"}}]}\n\ndata: [DONE]\n\n',
      {
        status: 200,
        headers: {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
        },
      }
    );
    mocks.handleChat.mockResolvedValueOnce(sse);

    const request = chatRequest(BASIC_CHAT_BODY);
    const res = await route.POST(request);

    expect(mocks.initTranslators).toHaveBeenCalled();
    // Request yang sama (bukan salinan/clone) yang diterima handleChat.
    expect(mocks.handleChat).toHaveBeenCalledTimes(1);
    expect(mocks.handleChat).toHaveBeenCalledWith(request, null, { skipApiKeyAuth: true });
    // Respons SSE dikembalikan tanpa diubah.
    expect(res).toBe(sse);
    expect(res.headers.get("Content-Type")).toBe("text/event-stream");
    expect(await res.text()).toContain('"content":"Hai"');
  });

  it("tidak membaca body sebelum handleChat (body masih utuh)", async () => {
    mocks.handleChat.mockImplementationOnce(async (req) => {
      // Bila route sudah membaca body, pemanggilan kedua ini gagal.
      const body = await req.json();
      expect(body).toEqual(BASIC_CHAT_BODY);
      return new Response("data: [DONE]\n\n", {
        headers: { "Content-Type": "text/event-stream" },
      });
    });

    const res = await route.POST(chatRequest(BASIC_CHAT_BODY));
    expect(res.status).toBe(200);
  });

  it("meneruskan respons error handleChat apa adanya (mis. model kosong → 400)", async () => {
    mocks.handleChat.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "Missing model" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      })
    );

    const res = await route.POST(
      chatRequest({ model: "", messages: [{ role: "user", content: "x" }], stream: true })
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Missing model" });
  });

  it("hanya menginisialisasi translator sekali untuk banyak request", async () => {
    mocks.handleChat.mockResolvedValue(
      new Response("data: [DONE]\n\n", {
        headers: { "Content-Type": "text/event-stream" },
      })
    );

    // Translator sudah diinisialisasi oleh POST di tes sebelumnya (flag
    // `initialized` di level modul route); dua POST lagi tidak boleh
    // menambah panggilan initTranslators.
    const before = mocks.initTranslators.mock.calls.length;
    await route.POST(chatRequest(BASIC_CHAT_BODY));
    await route.POST(chatRequest(BASIC_CHAT_BODY));
    expect(mocks.initTranslators.mock.calls.length).toBe(before);
  });
});
