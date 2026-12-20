// Fal.ai — async submit + queue polling
import { sleep, nowSec, sizeToAspectRatio, POLL_INTERVAL_MS, POLL_TIMEOUT_MS } from "./_base.js";
import { PROVIDER_MEDIA } from "../../providers/index.js";
import { fetchPublic, CAP_JSON_BYTES } from "../../../src/shared/utils/ssrfGuard.js";

const BASE_URL = PROVIDER_MEDIA["fal-ai"]?.imageConfig?.baseUrl;

export default {
  async: true,
  buildUrl: (model) => `${BASE_URL}/${model}`,
  buildHeaders: (creds) => {
    const key = creds?.apiKey || creds?.accessToken;
    return { "Content-Type": "application/json", "Authorization": `Key ${key}` };
  },
  buildBody: (_model, body) => {
    const req = { prompt: body.prompt, num_images: body.n || 1 };
    if (body.size) req.image_size = sizeToAspectRatio(body.size);
    if (body.image) req.image_url = body.image;
    return req;
  },
  async parseResponse(response, { headers, proxyOptions }) {
    // Authorization hanya ke https queue.fal.run/*.fal.run:
    // status/response_url dari upstream di luar itu tanpa key.
    const falHeaders = (raw) => {
      try {
        const u = new URL(raw);
        if (u.protocol === "https:" && (u.hostname === "queue.fal.run" || u.hostname.endsWith(".fal.run"))) return headers;
      } catch { /* fetchPublic menolak */ }
      const { Authorization, authorization, ...rest } = headers || {};
      return rest;
    };
    const { status_url, response_url } = await response.json();
    const deadline = Date.now() + POLL_TIMEOUT_MS;
    while (Date.now() < deadline) {
      await sleep(POLL_INTERVAL_MS);
      // status/response_url dari upstream + Authorization: manual+guard,
      // kredensial dicabut bila hop beda origin.
      const r = await fetchPublic(status_url, { headers: falHeaders(status_url) }, { proxyOptions, maxBytes: CAP_JSON_BYTES, timeoutMs: Math.max(1000, deadline - Date.now()) });
      if (!r.ok) throw new Error(`Fal status ${r.status}`);
      const s = await r.json();
      if (s.status === "COMPLETED") {
        const fr = await fetchPublic(response_url, { headers: falHeaders(response_url) }, { proxyOptions, maxBytes: CAP_JSON_BYTES, timeoutMs: Math.max(1000, deadline - Date.now()) });
        return await fr.json();
      }
      if (s.status === "FAILED") throw new Error(s.error || "Fal generation failed");
    }
    throw new Error("Fal polling timeout");
  },
  normalize: (responseBody) => {
    const images = Array.isArray(responseBody.images)
      ? responseBody.images
      : (responseBody.image ? [responseBody.image] : []);
    return { created: nowSec(), data: images.map((img) => ({ url: img.url || img })) };
  },
};
