// Registry-free provider metadata (lightweight statics).
//
// Perf (1 Des 2026): src/shared/constants/providers.js imports the full
// 1.4MB open-sse provider registry (313 files) and evaluates the category
// maps at module scope — so ANY import of providers.js (even just
// MEDIA_PROVIDER_KINDS for the sidebar) dragged the whole registry into
// the client bundle (~382KB chunk 1321 on EVERY page, including /login).
// The constants below are plain literals/helpers with no registry
// dependency, so they live here. providers.js re-exports them for
// backward compatibility; hot-path components (Sidebar, Header) import
// from this file directly. The full registry-derived maps (AI_PROVIDERS,
// FREE_PROVIDERS, ...) stay in providers.js and are only imported by
// pages that genuinely need them — or, preferably, fetched from the
// server via GET /api/providers?catalog=1 (see getProviderCatalog).

// Media provider kinds — each kind maps to a route and endpoint config
export const MEDIA_PROVIDER_KINDS = [
  { id: "embedding",   label: "Embedding",      icon: "data_array",        endpoint: { method: "POST", path: "/v1/embeddings" } },
  { id: "image",       label: "Text to Image",  icon: "brush",             endpoint: { method: "POST", path: "/v1/images/generations" } },
  { id: "imageToText", label: "Image to Text",  icon: "image_search",      endpoint: { method: "POST", path: "/v1/images/understanding" } },
  { id: "tts",         label: "Text To Speech", icon: "record_voice_over", endpoint: { method: "POST", path: "/v1/audio/speech" } },
  { id: "stt",         label: "Speech To Text", icon: "mic",               endpoint: { method: "POST", path: "/v1/audio/transcriptions" } },
  { id: "webSearch",   label: "Web Search",     icon: "travel_explore",    endpoint: { method: "POST", path: "/v1/search" } },
  { id: "webFetch",    label: "Web Fetch",      icon: "language",          endpoint: { method: "POST", path: "/v1/web/fetch" } },
  { id: "video",       label: "Video",          icon: "movie",             endpoint: { method: "POST", path: "/v1/videos/generations" } },
  { id: "music",       label: "Music",          icon: "music_note",        endpoint: { method: "POST", path: "/v1/audio/music" } },
  { id: "systemone",   label: "System One",     icon: "psychology",        endpoint: { method: "POST", path: "/v1/systemone" }, isNew: true },
  { id: "ocr",         label: "OCR / Dokumen",  icon: "document_scanner",  endpoint: { method: "POST", path: "/v1/ocr" }, isNew: true },
];

export const OPENAI_COMPATIBLE_PREFIX = "openai-compatible-";
export const ANTHROPIC_COMPATIBLE_PREFIX = "anthropic-compatible-";
export const CUSTOM_EMBEDDING_PREFIX = "custom-embedding-";

export function isOpenAICompatibleProvider(providerId) {
  return typeof providerId === "string" && providerId.startsWith(OPENAI_COMPATIBLE_PREFIX);
}

export function isAnthropicCompatibleProvider(providerId) {
  return typeof providerId === "string" && providerId.startsWith(ANTHROPIC_COMPATIBLE_PREFIX);
}

export function isCustomEmbeddingProvider(providerId) {
  return typeof providerId === "string" && providerId.startsWith(CUSTOM_EMBEDDING_PREFIX);
}

// Auth methods
export const AUTH_METHODS = {
  oauth: { id: "oauth" },
  apikey: { id: "apikey" },
  cookie: { id: "cookie" },
};

// Kategori provider (sesuai field `category` di registry).
// Satu-satunya definisi label/warna kategori — dipakai halaman Providers
// (Fase B) + skema metadata (src/lib/yur/providerMetadata.js).
export const PROVIDER_CATEGORIES = [
  { id: "apikey", label: "Kunci API", color: "#2F6BFF", description: "Tambah kunci API sekali; router merutekan, mencoba ulang, dan membatasi laju atas nama Anda." },
  { id: "oauth", label: "OAuth", color: "#7ED3A6", description: "Masuk dengan akun penyedia (Google, GitHub, dsb.) — tanpa kunci API manual." },
  { id: "freeTier", label: "Tingkat Gratis", color: "#FFA8C5", description: "Penyedia dengan paket gratis (kuota bulanan/harian)." },
  { id: "free", label: "Gratis / Tanpa Auth", color: "#FFD166", description: "Bisa dipakai tanpa kunci maupun login." },
  { id: "webCookie", label: "Kue Web", color: "#C4B5FD", description: "Memakai sesi browser (cookie) penyedia web." },
];

// Media kind yang diturunkan dari blok config registry (bukan deklarasi
// serviceKinds). Dipakai resolveProviderServiceKinds() — pola OmniRoute:
// registry adalah sumber kebenaran, jadi provider yang masuk registry
// media otomatis muncul di filter UI (dulu ~48 provider hilang karena
// serviceKinds ditulis manual).
export const MEDIA_KIND_FROM_CONFIG = {
  ttsConfig: "tts",
  sttConfig: "stt",
  embeddingConfig: "embedding",
  imageConfig: "image",
  imageToTextConfig: "imageToText",
  videoConfig: "video",
  musicConfig: "music",
  searchViaChat: "webSearch",
  fetchConfig: "webFetch",
  systemoneConfig: "systemone",
  ocrConfig: "ocr",
};

// Capacity metadata for UI badges — icon + label + color per capability.
// (Moved from models.js: it is a 2-entry static literal, but living in
// models.js meant every CapacityBadges import pulled the whole model
// catalog + registry into the bundle.)
export const CAPACITY_META = {
  vision: { icon: "visibility", label: "Vision", desc: "Supports image input", color: "text-blue-500" },
  // search: temporarily hidden (feature not wired yet)
  reasoning: { icon: "neurology", label: "Reasoning", desc: "Supports reasoning / thinking", color: "text-amber-500" },
};
