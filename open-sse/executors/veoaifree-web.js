// veoaifree.com free media generator — WordPress AJAX API, no auth needed.
// Rate limited (~6 requests/hour per IP). Video: full-video-generate →
// final-video-results polling → mp4 artifact download. Image: nano-banana
// generator returning URLs or raw base64 parts. Ported from OmniRoute.
//
// Divergensi keamanan dari upstream (batch SSRF 1b): guard sendiri lama
// (cek DNS lalu fetch terpisah = TOCTOU rebinding; classifier privat bolong
// untuk ::ffff:7f00:1/NAT64/CGNAT/[::]) diganti transport terpin bersama
// untuk SEMUA fetch (nonce/ajax/artifact): resolve sekali per hop,
// validasi semua IP, connect ke IP terpin. Wrapper transport menegakkan
// https di tiap hop dan cookie per-origin (cookie veoaifree tidak bocor
// ke host artifact/redirect, Set-Cookie host lain tidak meracuni bucket
// veoaifree). Deadline 30 dtk + signal pemanggil mencakup DNS sampai
// body selesai dibaca; body dibaca streaming dengan cap per jenis.
import { BaseExecutor } from "./base.js";
import {
  assertPublicUrl,
  fetchConfiguredTransport,
} from "../../src/shared/utils/ssrfGuard.js";

const BASE_URL = "https://veoaifree.com";
const AJAX_URL = `${BASE_URL}/wp-admin/admin-ajax.php`;
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36";
const POLL_INTERVAL_MS = 20000;
const MAX_POLLS = 30; // 10 minutes
const FETCH_TIMEOUT_MS = 30000;
const HTML_MAX_BYTES = 4 * 1024 * 1024;
const AJAX_MAX_BYTES = 32 * 1024 * 1024;
const ARTIFACT_MAX_BYTES = 100 * 1024 * 1024;
const ARTIFACT_MAX_REDIRECTS = 3;
const ARTIFACT_READY_MAX_ATTEMPTS = 12;
const ARTIFACT_READY_RETRY_INTERVAL_MS = 5000;
const RETRYABLE_ARTIFACT_STATUSES = new Set([202, 404, 409, 425]);
const COOKIE_MAX_ENTRIES_PER_ORIGIN = 64;
const COOKIE_MAX_BYTES_PER_ORIGIN = 16 * 1024;
const IMAGE_MAX_PARTS = 16;
const IMAGE_PART_MAX_CHARS = 16 * 1024 * 1024;

function buildContext(signal) {
  // cookies: Map<origin, Map<name, value>> — bucket per origin, tidak
  // pernah dicampur antar host.
  return { cookies: new Map(), signal };
}

function mergeSetCookies(context, origin, response) {
  const setCookies = typeof response.headers.getSetCookie === "function"
    ? response.headers.getSetCookie()
    : (response.headers.get("set-cookie") ? [response.headers.get("set-cookie")] : []);
  if (!setCookies.length) return;
  let jar = context.cookies.get(origin);
  if (!jar) {
    jar = new Map();
    context.cookies.set(origin, jar);
  }
  for (const setCookie of setCookies) {
    const pair = setCookie.split(";")[0]?.trim();
    const eq = pair?.indexOf("=");
    if (!(eq > 0) || !pair.slice(eq + 1)) continue;
    const name = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1);
    if (!jar.has(name) && jar.size >= COOKIE_MAX_ENTRIES_PER_ORIGIN) continue;
    const next = new Map(jar);
    next.set(name, value);
    const serialized = [...next.entries()].map(([n, v]) => `${n}=${v}`).join("; ");
    if (Buffer.byteLength(serialized, "utf8") > COOKIE_MAX_BYTES_PER_ORIGIN) continue;
    jar.set(name, value);
  }
}

// Baca body streaming dengan cap: content-length di atas cap ditolak
// sebelum dibaca; chunk terdekompresi dihitung satu-satu, lewat cap
// reader di-cancel. Abort (deadline/signal pemanggil) memotong bacaan
// walau stream tidak pernah error sendiri (trickle).
async function readBodyCapped(response, maxBytes, label, signal) {
  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await response.body?.cancel?.().catch(() => {});
    throw new Error(label);
  }
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  let onAbort;
  const aborted = new Promise((_, reject) => {
    if (signal?.aborted) reject(signal.reason);
    else if (signal) {
      onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });
  try {
    for (;;) {
      const { done, value } = await Promise.race([reader.read(), aborted]);
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error(label);
      }
      chunks.push(Buffer.from(value));
    }
  } catch (err) {
    await reader.cancel().catch(() => {});
    throw err;
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
    reader.releaseLock?.();
  }
  return Buffer.concat(chunks);
}

// Satu request veoaifree lewat transport terpin. `consume(response)`
// wajib membaca/men-cancel body dan jalan DI DALAM deadline (timer baru
// dibersihkan sesudah consume selesai), jadi body trickle ikut terpotong.
async function sessionFetch(context, url, init, { maxRedirects = 0, consume }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("veoaifree request timed out")), FETCH_TIMEOUT_MS);
  const abort = () => controller.abort(context.signal?.reason || new Error("aborted"));
  if (context.signal?.aborted) abort();
  else context.signal?.addEventListener("abort", abort, { once: true });
  try {
    const headers = {
      "User-Agent": USER_AGENT,
      Referer: `${BASE_URL}/`,
      ...(init.headers || {}),
    };
    // Wrapper per hop: https wajib tiap hop, cookie hanya dari bucket
    // origin tujuan hop ini, Set-Cookie hanya masuk bucket origin itu.
    // Dispatcher terpin diteruskan apa adanya.
    const transport = async (hopUrl, hopInit) => {
      const parsed = new URL(hopUrl);
      if (parsed.protocol !== "https:") {
        throw new Error("veoaifree request URL must use HTTPS");
      }
      if (parsed.username || parsed.password) {
        throw new Error("veoaifree request URL must not contain userinfo");
      }
      if (controller.signal.aborted) throw controller.signal.reason;
      const hopHeaders = new Headers(hopInit.headers);
      const jar = context.cookies.get(parsed.origin);
      if (jar && jar.size) {
        hopHeaders.set("cookie", [...jar.entries()].map(([n, v]) => `${n}=${v}`).join("; "));
      } else {
        hopHeaders.delete("cookie");
      }
      const response = await fetch(hopUrl, { ...hopInit, headers: hopHeaders });
      mergeSetCookies(context, parsed.origin, response);
      return response;
    };
    const attempt = fetchConfiguredTransport(
      url,
      { ...init, headers, signal: controller.signal },
      {
        transport,
        maxRedirects,
        requirePublicInitial: true,
        pinPublicHops: true,
      },
    );
    // Deadline mencakup fase DNS guard juga; wrapper di atas menolak
    // fetch bila deadline lewat saat DNS baru selesai.
    const response = await Promise.race([
      attempt,
      new Promise((_, reject) => {
        if (controller.signal.aborted) reject(controller.signal.reason);
        else controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true });
      }),
    ]).catch((err) => {
      attempt.then(
        (late) => late?.body?.cancel?.().catch(() => {}),
        () => {},
      );
      throw err;
    });
    return await consume(response, controller.signal);
  } finally {
    clearTimeout(timer);
    context.signal?.removeEventListener("abort", abort);
  }
}

async function fetchNonce(context) {
  const html = await sessionFetch(context, BASE_URL, { method: "GET" }, {
    maxRedirects: 0,
    consume: async (res, signal) => (await readBodyCapped(
      res, HTML_MAX_BYTES, "veoaifree page exceeds 4MB limit", signal,
    )).toString("utf8"),
  });
  const match = html.match(/nonce":"([a-f0-9]+)"/);
  if (!match) throw new Error("failed to extract CSRF nonce from veoaifree.com (site layout changed or rate limited)");
  return match[1];
}

async function postAjax(context, nonce, params) {
  const body = new URLSearchParams({ action: "veo_video_generator", nonce, ...params });
  return sessionFetch(context, AJAX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: BASE_URL },
    body: body.toString(),
  }, {
    maxRedirects: 0,
    consume: async (res, signal) => (await readBodyCapped(
      res, AJAX_MAX_BYTES, "veoaifree response exceeds 32MB limit", signal,
    )).toString("utf8"),
  });
}

function mapAspectRatio(size, prefix) {
  const value = String(size || "").toLowerCase();
  if (/9:16|portrait/.test(value)) return `${prefix}_PORTRAIT`;
  if (/1:1|square/.test(value)) return `${prefix}_SQUARE`;
  return `${prefix}_LANDSCAPE`; // default 16:9
}

async function downloadArtifact(context, artifactUrl) {
  const url = new URL(artifactUrl);
  if (url.protocol !== "https:") throw new Error("artifact URL must use HTTPS");
  return sessionFetch(context, url.toString(), { method: "GET" }, {
    maxRedirects: ARTIFACT_MAX_REDIRECTS,
    consume: async (response, signal) => {
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel?.().catch(() => {});
        throw new Error("artifact redirect is missing a destination");
      }
      if (RETRYABLE_ARTIFACT_STATUSES.has(response.status)) {
        await response.body?.cancel?.().catch(() => {});
        throw Object.assign(new Error("artifact not available yet"), { retryable: true });
      }
      if (!response.ok) {
        await response.body?.cancel?.().catch(() => {});
        throw new Error(`artifact download failed (HTTP ${response.status})`);
      }
      const contentType = (response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
      if (!["video/mp4", "application/octet-stream"].includes(contentType)) {
        await response.body?.cancel?.().catch(() => {});
        throw new Error(`artifact returned unsupported content type (${contentType})`);
      }
      const buffer = await readBodyCapped(response, ARTIFACT_MAX_BYTES, "artifact exceeds 100MB limit", signal);
      if (buffer.length < 12 || buffer.toString("ascii", 4, 8) !== "ftyp") throw new Error("artifact is not a valid MP4 file");
      return buffer;
    },
  }).catch((err) => {
    if (String(err?.message || "").includes("too many redirects")) {
      throw new Error("artifact exceeded the redirect limit");
    }
    throw err;
  });
}

async function downloadArtifactWithRetry(context, artifactUrl) {
  let lastError = null;
  for (let attempt = 0; attempt < ARTIFACT_READY_MAX_ATTEMPTS; attempt++) {
    try {
      return await downloadArtifact(context, artifactUrl);
    } catch (error) {
      if (!error.retryable) throw error;
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, ARTIFACT_READY_RETRY_INTERVAL_MS));
    }
  }
  throw lastError || new Error("artifact did not become available in time");
}

// Hasil image dari upstream tidak dipercaya: URL wajib https publik
// (literal; DNS/pin urusan fetcher hilir yang mengunduhnya), jumlah part
// dan ukuran base64 dibatasi wajar.
function parseImageResult(trimmed) {
  const parts = trimmed.split(",").map((part) => part.trim()).filter(Boolean);
  if (parts.length > IMAGE_MAX_PARTS) {
    throw new Error(`veoaifree image result has too many parts (${parts.length})`);
  }
  return parts.map((part) => {
    if (part.length > IMAGE_PART_MAX_CHARS) {
      throw new Error("veoaifree image result part exceeds size limit");
    }
    if (/^https?:\/\//i.test(part)) {
      let parsed;
      try {
        parsed = new URL(part);
        if (parsed.protocol !== "https:" || parsed.username || parsed.password) throw new Error("not https");
        assertPublicUrl(part);
      } catch {
        throw new Error("veoaifree image result URL must be a public HTTPS URL");
      }
      return { url: part };
    }
    return { b64: part, mime: "image/png" };
  });
}

export class VeoAiFreeWebExecutor extends BaseExecutor {
  constructor() {
    super("veoaifree-web", { id: "veoaifree-web", baseUrl: BASE_URL });
  }

  async execute() {
    return {
      response: new Response(JSON.stringify({
        error: { message: "veoaifree-web is a media provider — use /v1/images/generations or /v1/videos/generations", type: "invalid_request" },
      }), { status: 400, headers: { "Content-Type": "application/json" } }),
      url: AJAX_URL, headers: {}, transformedBody: {},
    };
  }

  async generateMedia({ prompt, kind = "video", size, credentials, signal, log }) {
    if (kind !== "video" && kind !== "image") throw new Error("veoaifree-web supports image and video generation only");
    if (!prompt?.trim()) throw new Error("prompt is required");
    const context = buildContext(signal);
    const nonce = await fetchNonce(context);

    if (kind === "image") {
      const result = await postAjax(context, nonce, {
        promptIMG: prompt,
        totalVariationsIMG: "1",
        aspectRatioIMG: mapAspectRatio(size, "IMAGE_ASPECT_RATIO"),
        actionType: "banan-image-generator",
      });
      const trimmed = result.trim();
      if (!trimmed || trimmed === "0" || trimmed.toLowerCase().includes("error")) {
        throw new Error(`veoaifree image generation failed: ${trimmed.slice(0, 120)}`);
      }
      return parseImageResult(trimmed);
    }

    const genResult = await postAjax(context, nonce, {
      prompt,
      totalVariations: "1",
      aspectRatio: mapAspectRatio(size, "VIDEO_ASPECT_RATIO"),
      actionType: "full-video-generate",
    });
    const sceneData = genResult.trim();
    if (!sceneData || sceneData === "0" || sceneData.toLowerCase().includes("error")) {
      throw new Error(`veoaifree video submit failed: ${sceneData.slice(0, 120)}`);
    }

    for (let poll = 0; poll < MAX_POLLS; poll++) {
      if (signal?.aborted) throw new Error("aborted");
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
      const pollResult = (await postAjax(context, nonce, { sceneData, actionType: "final-video-results" })).trim();
      if (!pollResult || pollResult === "0" || pollResult.toLowerCase().includes("error")) continue;
      const url = pollResult.split(/[,\n]/).map((part) => part.trim()).find((part) => /^https?:\/\//i.test(part));
      if (!url) continue;
      const buffer = await downloadArtifactWithRetry(context, url);
      log?.info?.("VEOAI-FREE", `video ready after ${poll + 1} poll(s)`);
      return [{ b64: buffer.toString("base64"), mime: "video/mp4" }];
    }
    throw new Error("veoaifree video generation timed out after 10 minutes");
  }
}

export default VeoAiFreeWebExecutor;
