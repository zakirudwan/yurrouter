// OCR media core — adaptasi selektif OmniRoute HEAD 69746b0d (PR #22790,
// belum rilis; stable v3.8.55). License: MIT (lihat LICENSE-OMNIROUTE).
// Format klien gaya Mistral: POST /v1/ocr {model:"provider/model",
// document:{document_url|image_url}} -> {pages:[{index,markdown}],model,usage_info}.
// Keamanan: cap decode 10MB, allowlist mime, URL hanya ocr-space,
// poll/result URL wajib same-origin + redirect manual (poll bawa kredensial).

export const OCR_MAX_BYTES = 10 * 1024 * 1024;
export const OCR_POLL_MAX_MS = 120_000;
const MIME_EXT = {
  "application/pdf": "pdf", "image/png": "png", "image/jpeg": "jpg",
  "image/webp": "webp", "image/gif": "gif", "image/tiff": "tiff",
  "image/bmp": "bmp",
};

export function parseDataUrl(value) {
  const m = /^data:([^;,]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(String(value || ""));
  if (!m) return null;
  const mime = m[1].toLowerCase();
  if (!MIME_EXT[mime]) throw Object.assign(new Error(`Unsupported document mime: ${mime}`), { status: 400 });
  const buf = Buffer.from(m[2].replace(/\s/g, ""), "base64");
  if (!buf.length || buf.length > OCR_MAX_BYTES) {
    throw Object.assign(new Error(`Document too large (max ${OCR_MAX_BYTES} bytes)`), { status: 413 });
  }
  return { mime, ext: MIME_EXT[mime], buffer: buf };
}

export function assertSameOrigin(url, base) {
  let u, b;
  try { b = new URL(base); u = new URL(url, b); } catch {
    throw Object.assign(new Error("Invalid poll/result URL"), { status: 502 });
  }
  if (u.origin !== b.origin || u.protocol !== "https:") {
    throw Object.assign(new Error("Poll/result URL must be same-origin https"), { status: 502 });
  }
  return u.toString();
}

function authHeaders(cfg, apiKey) {
  switch (cfg.authHeader) {
    case "bearer": return { Authorization: `Bearer ${apiKey}` };
    case "apikey": return { apikey: apiKey };
    case "x-api-key": return { "x-api-key": apiKey };
    case "unstructured-api-key": return { "unstructured-api-key": apiKey };
    default: return {};
  }
}

// Bangun multipart per provider. doc: {buffer,mime,ext} | {url}
export function buildOcrForm(providerId, model, doc) {
  const form = new FormData();
  const file = () => new Blob([doc.buffer], { type: doc.mime });
  switch (providerId) {
    case "ocr-space":
      form.append("OCREngine", String(model || "2"));
      if (doc.url) form.append("url", doc.url);
      else form.append("file", file(), `document.${doc.ext}`);
      form.append("isOverlayRequired", "false");
      form.append("scale", "true");
      break;
    case "llamaparse":
      form.append("file", file(), `document.${doc.ext}`);
      form.append("configuration", JSON.stringify({ tier: model || "cost_effective", version: "latest" }));
      break;
    case "datalab":
      form.append("file", file(), `document.${doc.ext}`);
      form.append("mode", model || "balanced");
      form.append("output_format", "markdown");
      break;
    case "unstructured":
      form.append("input", file(), `document.${doc.ext}`);
      form.append("profile", model || "balanced");
      form.append("output", "markdown");
      break;
    case "nutrient":
      form.append("file", file(), `document.${doc.ext}`);
      form.append("instructions", JSON.stringify({ mode: model || "auto", output: { format: "markdown" } }));
      break;
    default:
      throw Object.assign(new Error(`Unknown OCR provider: ${providerId}`), { status: 400 });
  }
  return form;
}

export function parseOcrPages(providerId, payload) {
  const md = (v) => (typeof v === "string" ? v : "");
  let pages = [];
  if (Array.isArray(payload?.pages)) {
    pages = payload.pages.map((p, i) => ({ index: p.index ?? i, markdown: md(p.markdown ?? p.text ?? p.content) }));
  } else if (providerId === "ocr-space" && Array.isArray(payload?.ParsedResults)) {
    pages = payload.ParsedResults.map((p, i) => ({ index: i, markdown: md(p.ParsedText) }));
  } else {
    const text = md(payload?.markdown ?? payload?.text ?? payload?.content ?? payload?.result?.markdown);
    if (text) pages = [{ index: 0, markdown: text }];
  }
  return pages.filter((p) => p.markdown !== "");
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Respons upstream dibaca dengan cap 20MB sebelum parse JSON.
export async function readJsonCapped(res, cap = 20 * 1024 * 1024) {
  const text = await res.text().catch(() => "");
  if (text.length > cap) throw Object.assign(new Error("OCR upstream response too large"), { status: 502 });
  try { return text ? JSON.parse(text) : null; } catch { return null; }
}

// Jalankan OCR satu provider. fetchImpl bisa diinjeksi untuk tes.
export async function runOcr({ providerId, cfg, model, apiKey, document, fetchImpl = fetch, pollIntervalMs = 2000 }) {
  const docInput = document?.document_url || document?.image_url || document?.url || "";
  if (!docInput || typeof docInput !== "string") {
    throw Object.assign(new Error("Missing document.document_url / image_url"), { status: 400 });
  }
  let doc;
  if (docInput.startsWith("data:")) {
    doc = parseDataUrl(docInput);
    if (!doc) throw Object.assign(new Error("Invalid data URL document"), { status: 400 });
  } else {
    if (!cfg.documentInputs?.includes("url")) {
      throw Object.assign(new Error(`${providerId} only accepts data-URL documents`), { status: 400 });
    }
    const u = new URL(docInput);
    if (u.protocol !== "https:") throw Object.assign(new Error("Document URL must be https"), { status: 400 });
    doc = { url: u.toString() };
  }
  const headers = authHeaders(cfg, apiKey);
  const submit = await fetchImpl(cfg.baseUrl, {
    method: "POST", headers, body: buildOcrForm(providerId, model, doc),
    redirect: "manual", signal: AbortSignal.timeout(60_000),
  });
  let payload = await readJsonCapped(submit);
  if (!submit.ok && submit.status !== 202) {
    throw Object.assign(new Error(`OCR upstream HTTP ${submit.status}`), { status: submit.status >= 400 && submit.status < 500 ? submit.status : 502 });
  }
  // Async polling (llamaparse/datalab/unstructured)
  const deadline = Date.now() + OCR_POLL_MAX_MS;
  while (true) {
    const state = String(payload?.status || payload?.state || "").toLowerCase();
    const done = ["complete", "completed", "completed_with_warnings", "success", "done"].includes(state);
    const failed = ["failed", "error", "cancelled", "canceled"].includes(state);
    if (failed) throw Object.assign(new Error("OCR job failed upstream"), { status: 502 });
    let pollUrl = null;
    if (!done) {
      if (payload?.request_check_url) pollUrl = assertSameOrigin(payload.request_check_url, cfg.baseUrl);
      else if (payload?.id && providerId === "llamaparse") pollUrl = `${cfg.baseUrl.replace(/\/upload$/, "")}/${encodeURIComponent(payload.id)}?expand=markdown`;
      else if (submit.status === 202 && submit.headers?.get?.("location")) pollUrl = assertSameOrigin(submit.headers.get("location"), cfg.baseUrl);
    }
    if (!pollUrl) break;
    if (Date.now() > deadline) throw Object.assign(new Error("OCR polling timeout"), { status: 504 });
    await sleep(pollIntervalMs);
    const res = await fetchImpl(pollUrl, { headers, redirect: "manual", signal: AbortSignal.timeout(30_000) });
    if (res.status >= 300 && res.status < 400) {
      throw Object.assign(new Error("OCR poll redirect refused"), { status: 502 });
    }
    payload = await readJsonCapped(res);
    if (!res.ok) throw Object.assign(new Error(`OCR poll HTTP ${res.status}`), { status: 502 });
    // datalab: hasil besar cuma signed-URL ditolak (inline markdown saja)
    if (payload?.output_url && !payload?.markdown && !payload?.pages) {
      throw Object.assign(new Error("OCR result too large (signed-URL only)"), { status: 502 });
    }
  }
  const pages = parseOcrPages(providerId, payload);
  if (!pages.length) throw Object.assign(new Error("OCR upstream returned no text"), { status: 502 });
  return { pages, model: `${providerId}/${model}`, usage_info: { pages_processed: pages.length } };
}
