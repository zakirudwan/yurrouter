// BasicChat dashboard — POST /api/dashboard/chat/completions.
//
// BasicChatPageClient mengirim body chat OpenAI yang sama seperti klien /v1
// ({ model, messages, stream: true }) dan mengharapkan SSE
// (`data: {"choices":[{"delta":{"content": ...}}]}` ... `[DONE]`).
// Route ini mem-proxy request APA ADANYA ke handler chat produksi yang sama
// dengan /api/v1/chat/completions (handleChat) — termasuk routing/combo,
// smart routing, masking PII, dan SSE streaming — jadi BasicChat berperilaku
// persis seperti jalur chat biasa.
//
// Sengaja BUKAN /api/yur/chat (halaman Chat biasa): route itu non-streaming
// (JSON { ok, text }) dan memaksa content pesan jadi string saja, sehingga
// tidak cocok dengan parser SSE BasicChat dan lampiran gambarnya
// (content array [{ type: "text" }, { type: "image_url" }]).
//
// Auth: dijaga middleware dashboardGuard (deny-by-default untuk /api/* —
// sesi dashboard penuh incl. MFA, atau CLI token), sama seperti route
// /api/yur/* lain; tidak ada cek auth tambahan di route ini. Tanpa account
// picker, sesuai desain BasicChat (item 3): handleChat menyelesaikan
// kredensial provider dari model yang diminta.

import { handleChat } from "@/sse/handlers/chat.js";
import { initTranslators } from "open-sse/translator/index.js";

export const dynamic = "force-dynamic";

let initialized = false;

/**
 * Initialize translators once
 */
async function ensureInitialized() {
  if (!initialized) {
    await initTranslators();
    initialized = true;
  }
}

export async function POST(request) {
  await ensureInitialized();

  // Jangan baca body di sini: handleChat membaca request.json() sendiri.
  // Membaca/meng-clone dulu berisiko menghabiskan body sebelum handler.
  // skipApiKeyAuth SAJA: sesi dashboard sudah diautentikasi middleware,
  // tapi BasicChat bukan panggilan internal scan/probe — masking
  // karantina + strict pin tetap berlaku seperti klien eksternal.
  return await handleChat(request, null, { skipApiKeyAuth: true });
}
