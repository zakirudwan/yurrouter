// Black Forest Labs (FLUX) — async submit + polling_url
import { sleep, nowSec, POLL_INTERVAL_MS, POLL_TIMEOUT_MS } from "./_base.js";
import { PROVIDER_MEDIA } from "../../providers/index.js";
import { fetchPublic, assertPublicUrl, CAP_JSON_BYTES } from "../../../src/shared/utils/ssrfGuard.js";
import { readBodyTextCapped } from "../../utils/proxyShared.js";

const BASE_URL = PROVIDER_MEDIA["black-forest-labs"]?.imageConfig?.baseUrl;

export default {
  async: true,
  buildUrl: (model) => `${BASE_URL}/${model}`,
  buildHeaders: (creds) => {
    const key = creds?.apiKey || creds?.accessToken;
    return { "Content-Type": "application/json", "x-key": key };
  },
  buildBody: (_model, body) => {
    const req = { prompt: body.prompt };
    if (body.size) {
      const [w, h] = body.size.split("x").map(Number);
      if (w) req.width = w;
      if (h) req.height = h;
    }
    if (body.image) req.image_prompt = body.image;
    return req;
  },
  async parseResponse(response, { headers, proxyOptions }) {
    const data = JSON.parse(await readBodyTextCapped(response, 2 * 1024 * 1024, "BFL submit body"));
    const pollingUrl = data.polling_url;
    if (!pollingUrl) throw new Error("BFL: no polling_url returned");
    assertPublicUrl(pollingUrl); // fail-fast literal sebelum sleep
    // x-key hanya ke host BFL yang sama dengan base terkonfigurasi:
    // polling_url dari upstream ke host lain tidak menerima kunci
    // (fetchPublic juga mencabutnya di redirect cross-origin).
    let sameHost = false;
    try {
      const polling = new URL(pollingUrl);
      const base = new URL(BASE_URL);
      // x-key hanya https + scheme sama base + host sama: polling
      // http host sama = downgrade, kunci tidak dikirim plaintext.
      sameHost = polling.host === base.host
        && polling.protocol === "https:" && polling.protocol === base.protocol;
    } catch { /* fetchPublic menolak */ }
    const deadline = Date.now() + POLL_TIMEOUT_MS;
    while (Date.now() < deadline) {
      await sleep(POLL_INTERVAL_MS);
      const r = await fetchPublic(pollingUrl, {
        headers: { ...(sameHost ? { "x-key": headers["x-key"] } : {}), "Accept": "application/json" },
      }, { proxyOptions, maxBytes: CAP_JSON_BYTES, timeoutMs: Math.max(1000, Math.min(30000, deadline - Date.now())) });
      if (!r.ok) { await r.body?.cancel?.().catch(() => {}); throw new Error(`BFL status ${r.status}`); }
      const s = JSON.parse(await readBodyTextCapped(r, 2 * 1024 * 1024, "BFL poll body"));
      if (s.status === "Ready") return s;
      if (s.status === "Error" || s.status === "Failed") throw new Error(s.error || "BFL generation failed");
    }
    throw new Error("BFL polling timeout");
  },
  normalize: (responseBody) => {
    const sample = responseBody.result?.sample;
    if (sample) return { created: nowSec(), data: [{ url: sample }] };
    return { created: nowSec(), data: [] };
  },
};
