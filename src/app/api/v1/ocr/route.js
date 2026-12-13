import { handleOcr } from "@/sse/handlers/ocr.js";

export async function OPTIONS() {
  return new Response(null, {
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "*",
    },
  });
}

/** POST /v1/ocr - Mistral-style OCR (OmniRoute providers, BYOK) */
export async function POST(request) {
  return await handleOcr(request);
}
