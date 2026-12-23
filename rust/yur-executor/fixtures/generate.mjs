// Golden fixture generator: runs the LIVE JS executors (open-sse) and records
// buildUrl + buildHeaders + transformRequest output per case into golden.json.
// The Rust executor_plan must reproduce `expected` exactly (key order included).
// Nondeterminism (randomUUID, Date.now, hostname/platform/app version) is
// captured into input.entropy so the Rust side is a pure function of the fixture.
// Regenerate: node rust/yur-executor/fixtures/generate.mjs   (from repo root)
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";
register("./loader.mjs", import.meta.url);
const { DefaultExecutor } = await import("../../../open-sse/executors/default.js");
const { AntigravityExecutor } = await import("../../../open-sse/executors/antigravity.js");
const { getCapabilitiesForModel } = await import("../../../open-sse/providers/capabilities.js");
const { PROVIDERS } = await import("../../../open-sse/config/providers.js");

const HERE = dirname(fileURLToPath(import.meta.url));
const UUIDS = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"];
const NOW_MS = 1766000000000;

const cases = [];
function add(format, name, spec) { cases.push({ format, name, ...spec }); }
const oaBody = (extra = {}) => ({ model: "m", messages: [{ role: "user", content: "hi" }], ...extra });
const agBody = (reqExtra = {}, extra = {}) => ({
  model: "gemini-3-pro",
  request: {
    contents: [{ role: "user", parts: [{ text: "hi" }] }],
    sessionId: "-123",
    ...reqExtra,
  },
  ...extra,
});
const AG_CRED = { accessToken: "ag-token", projectId: "proj-1" };
const AG_REQID = "agent/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/1766000000000/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/1";

// ---------- OpenAI format (DefaultExecutor) ----------
add("openai", "openai-stream-apikey", { provider: "openai", model: "gpt-5", stream: true, credentials: { apiKey: "sk-1" }, body: oaBody() });
add("openai", "openai-nonstream-max-tokens-rename", { provider: "openai", model: "gpt-5", stream: false, credentials: { apiKey: "sk-1" }, body: oaBody({ max_tokens: 100, temperature: 0.5 }) });
add("openai", "openai-max-completion-kept", { provider: "openai", model: "gpt-5", stream: false, credentials: { apiKey: "sk-1" }, body: oaBody({ max_tokens: 100, max_completion_tokens: 50 }) });
add("openai", "openai-no-creds-bearer-undefined", { provider: "openai", model: "gpt-5", stream: true, credentials: {}, body: oaBody() });
add("openai", "openai-access-token-only", { provider: "openai", model: "gpt-5", stream: false, credentials: { accessToken: "at-1" }, body: oaBody() });
add("openai", "openai-apikey-wins-over-access", { provider: "openai", model: "gpt-5", stream: false, credentials: { apiKey: "sk-1", accessToken: "at-1" }, body: oaBody() });
add("openai", "deepseek-reasoning-inject-all", { provider: "deepseek", model: "deepseek-chat", stream: false, credentials: { apiKey: "sk-d" }, body: { messages: [{ role: "user", content: "q" }, { role: "assistant", content: "a" }, { role: "assistant", content: "b", reasoning_content: "kept" }, { role: "assistant", content: "c", reasoning_content: "" }] } });
add("openai", "deepseek-stream-options-dropped-nonstream", { provider: "deepseek", model: "deepseek-chat", stream: false, credentials: { apiKey: "sk-d" }, body: oaBody({ stream_options: { include_usage: true } }) });
add("openai", "stream-options-kept-stream", { provider: "openai", model: "gpt-5", stream: true, credentials: { apiKey: "sk-1" }, body: oaBody({ stream: true, stream_options: { include_usage: true } }) });
add("openai", "stream-options-kept-body-stream-true", { provider: "openai", model: "gpt-5", stream: false, credentials: { apiKey: "sk-1" }, body: oaBody({ stream: true, stream_options: { include_usage: true } }) });
add("openai", "deepseek-v4-pro-max-alias", { provider: "deepseek", model: "deepseek-v4-pro-max", stream: true, credentials: { apiKey: "sk-d" }, body: { model: "deepseek-v4-pro-max", messages: [{ role: "assistant", content: "a" }] } });
add("openai", "deepseek-v4-pro-none-alias", { provider: "deepseek", model: "deepseek-v4-pro-none", stream: false, credentials: { apiKey: "sk-d" }, body: { model: "deepseek-v4-pro-none", reasoning_effort: "high", extra_body: { thinking: { budget: 10 }, other: 1 }, messages: [{ role: "user", content: "q" }] } });
add("openai", "groq-drop-reasoning-fields", { provider: "groq", model: "llama-3", stream: true, credentials: { apiKey: "sk-g" }, body: { messages: [{ role: "assistant", content: "a", reasoning_content: "r", reasoning: "r2", reasoning_details: [1] }, { role: "user", content: "q", reasoning_content: "keep-user" }] } });
add("openai", "groq-deepseek-model-strip-then-inject", { provider: "groq", model: "deepseek-r1", stream: false, credentials: { apiKey: "sk-g" }, body: { messages: [{ role: "assistant", content: "a", reasoning_content: "orig" }] } });
add("openai", "mistral-drop-client-metadata", { provider: "mistral", model: "mistral-large", stream: false, credentials: { apiKey: "sk-m" }, body: oaBody({ client_metadata: { x: 1 } }) });
add("openai", "cerebras-drop-fields", { provider: "cerebras", model: "llama-3", stream: false, credentials: { apiKey: "sk-c" }, body: { client_metadata: {}, messages: [{ role: "assistant", content: "a", reasoning: "r" }] } });
add("openai", "nvidia-drops-and-rename", { provider: "nvidia", model: "meta/llama", stream: true, credentials: { apiKey: "sk-n" }, body: { client_metadata: {}, prompt_cache_key: "p", service_tier: "auto", anthropic_beta: "b", thinking_budget: 5, user_id: "u", custom_field: 1, messages: [{ role: "assistant", content: "a", reasoning: "think" }, { role: "assistant", content: "b", reasoning: "t2", reasoning_content: "existing" }, { role: "assistant", content: "c", reasoning: "t3", reasoning_content: "  " }] } });
add("openai", "cloudflare-flatten-content", { provider: "cloudflare-ai", model: "@cf/meta/llama", stream: false, credentials: { apiKey: "sk-cf", providerSpecificData: { accountId: "acc123" } }, body: { messages: [{ role: "user", content: [{ type: "text", text: "hello " }, { type: "image_url", image_url: { url: "x" } }, { type: "text", text: "world" }] }, { role: "assistant", content: "plain" }] } });
add("openai", "cloudflare-missing-account-id-error", { provider: "cloudflare-ai", model: "@cf/meta/llama", stream: false, credentials: { apiKey: "sk-cf" }, body: oaBody() });
add("openai", "volcengine-glm-clamp", { provider: "volcengine-ark", model: "glm-5", stream: false, credentials: { apiKey: "sk-v" }, body: oaBody({ max_tokens: 200000, max_output_tokens: 999999 }) });
add("openai", "volcengine-kimi-cap-32768", { provider: "volcengine-ark", model: "kimi-k2", stream: false, credentials: { apiKey: "sk-v" }, body: oaBody({ max_tokens: 100000 }) });
add("openai", "volcengine-kimi-under-cap", { provider: "volcengine-ark", model: "kimi-k2", stream: false, credentials: { apiKey: "sk-v" }, body: oaBody({ max_tokens: 1000 }) });
add("openai", "kimi-model-toolcalls-inject", { provider: "openai", model: "kimi-k2", stream: false, credentials: { apiKey: "sk-1" }, body: { messages: [{ role: "assistant", content: "a" }, { role: "assistant", content: null, tool_calls: [{ id: "1" }] }, { role: "assistant", content: null, tool_calls: [{ id: "2" }], reasoning_content: "kept" }] } });
add("openai", "claude-model-temperature-drop-generic", { provider: "openai", model: "claude-sonnet-4.5", stream: false, credentials: { apiKey: "sk-1" }, body: oaBody({ temperature: 1 }) });
add("openai", "compat-default-base", { provider: "openai-compatible-abc", model: "m1", stream: true, credentials: { apiKey: "sk-x" }, body: oaBody() });
add("openai", "compat-baseurl-trailing-slashes", { provider: "openai-compatible-abc", model: "m1", stream: false, credentials: { apiKey: "sk-x", providerSpecificData: { baseUrl: "https://gw.example.com/v1//" } }, body: oaBody() });
add("openai", "compat-apitype-responses", { provider: "openai-compatible-abc", model: "m1", stream: false, credentials: { apiKey: "sk-x", providerSpecificData: { baseUrl: "https://gw.example.com/v1", apiType: "responses" } }, body: oaBody() });
add("openai", "compat-name-responses", { provider: "openai-compatible-responses-xyz", model: "m1", stream: false, credentials: { apiKey: "sk-x", providerSpecificData: { baseUrl: "https://gw.example.com/v1" } }, body: oaBody() });
add("openai", "compat-apitype-invalid-chat", { provider: "openai-compatible-abc", model: "m1", stream: false, credentials: { apiKey: "sk-x", providerSpecificData: { baseUrl: "https://gw.example.com/v1", apiType: "bogus" } }, body: oaBody() });
add("openai", "compat-json-schema-fallback-no-system", { provider: "openai-compatible-abc", model: "m1", stream: false, credentials: { apiKey: "sk-x" }, body: { messages: [{ role: "user", content: "q" }], response_format: { type: "json_schema", json_schema: { name: "s", schema: { type: "object", properties: { a: { type: "string" } }, required: ["a"] } } } } });
add("openai", "compat-json-schema-fallback-system-string", { provider: "openai-compatible-abc", model: "m1", stream: false, credentials: { apiKey: "sk-x" }, body: { messages: [{ role: "system", content: "You are helpful." }, { role: "user", content: "q" }], response_format: { type: "json_schema", json_schema: { schema: { type: "object" } } } } });
add("openai", "compat-json-schema-fallback-system-array", { provider: "openai-compatible-abc", model: "m1", stream: false, credentials: { apiKey: "sk-x" }, body: { messages: [{ role: "system", content: [{ type: "text", text: "sys" }] }], response_format: { type: "json_schema", json_schema: { schema: { type: "array", items: { type: "number" } } } } } });
add("openai", "json-schema-noncompat-untouched", { provider: "openai", model: "gpt-5", stream: false, credentials: { apiKey: "sk-1" }, body: { messages: [{ role: "user", content: "q" }], response_format: { type: "json_schema", json_schema: { schema: { type: "object" } } } } });
add("openai", "nous-attribution-no-tags", { provider: "openai-compatible-nous", model: "hermes", stream: false, credentials: { apiKey: "sk-nous", providerSpecificData: { baseUrl: "https://inference-api.nousresearch.com/v1" } }, body: oaBody() });
add("openai", "nous-attribution-existing-tags", { provider: "openai-compatible-nous", model: "hermes", stream: false, credentials: { apiKey: "sk-nous", providerSpecificData: { baseUrl: "https://inference-api.nousresearch.com/v1" } }, body: oaBody({ tags: ["product=custom", "client=", "other=1", "other=1", 42] }) });
add("openai", "nous-attribution-wrong-host", { provider: "openai-compatible-nous", model: "hermes", stream: false, credentials: { apiKey: "sk-nous", providerSpecificData: { baseUrl: "https://example.com/v1" } }, body: oaBody() });
add("openai", "nous-attribution-http-no", { provider: "openai-compatible-nous", model: "hermes", stream: false, credentials: { apiKey: "sk-nous", providerSpecificData: { baseUrl: "http://inference-api.nousresearch.com/v1" } }, body: oaBody() });
add("openai", "runtime-transport-override", { provider: "openai", model: "gpt-5", stream: true, credentials: { apiKey: "sk-1", runtimeTransport: { baseUrl: "https://rt.example.com/v1/chat/completions", urlSuffix: "?x=1", headers: { "X-RT": "1" }, auth: { combined: true, header: "x-rt-key", scheme: "raw" } } }, body: oaBody() });
add("openai", "runtime-transport-no-suffix-split-auth", { provider: "openai", model: "gpt-5", stream: false, credentials: { accessToken: "at-9", runtimeTransport: { baseUrl: "https://rt.example.com/chat", headers: {}, auth: { apiKey: { header: "x-api-key", scheme: "raw" }, oauth: { header: "Authorization", scheme: "bearer" }, anthropicVersion: true } } }, body: oaBody() });
for (const [label, url] of [["chat", "https://api.kimi.com/coding/v1/chat/completions"], ["messages", "https://api.kimi.com/coding/v1/messages"], ["responses", "https://api.kimi.com/coding/v1/responses"]]) {
  add("openai", `kimi-runtime-repoint-${label}`, { provider: "kimi", model: "kimi-k2", stream: false, credentials: { apiKey: "sk-moon", runtimeTransport: { baseUrl: url, headers: {}, auth: { combined: true, header: "Authorization", scheme: "bearer" } } }, body: oaBody() });
}
add("openai", "kimi-runtime-oauth-not-repointed", { provider: "kimi", model: "kimi-k2", stream: false, credentials: { apiKey: "sk-moon", accessToken: "at-k", runtimeTransport: { baseUrl: "https://api.kimi.com/coding/v1/chat/completions", headers: {}, auth: { combined: true, header: "Authorization", scheme: "bearer" } } }, body: oaBody() });
add("openai", "codebuddy-hooks-via-runtime-transport", { provider: "openai", model: "glm-5", stream: true, credentials: { accessToken: "cb-token", runtimeTransport: { baseUrl: "https://copilot.tencent.com/v2/chat/completions", headers: { "X-Product": "SaaS" }, auth: { combined: true, header: "Authorization", scheme: "bearer", hooks: ["codebuddyHeaders"] } } }, body: oaBody(), normalizeUuids: true });
add("openai", "kilocode-org", { provider: "kilocode", model: "m1", stream: false, credentials: { apiKey: "sk-k", providerSpecificData: { orgId: "org-7" } }, body: oaBody() });
add("openai", "kilocode-no-org", { provider: "kilocode", model: "m1", stream: false, credentials: { apiKey: "sk-k" }, body: oaBody() });
// Kilo Gateway: transport.auth.optional — virtual "public" tidak mengirim Authorization, API key asli tetap dikirim.
add("openai", "kilo-gateway-keyless-no-auth", { provider: "kilo-gateway", model: "kilo-auto/free", stream: true, credentials: { accessToken: "public" }, body: oaBody() });
add("openai", "kilo-gateway-api-key-optional", { provider: "kilo-gateway", model: "kilo-auto/free", stream: true, credentials: { apiKey: "sk-kilo" }, body: oaBody() });
add("openai", "muse-oauth-version-header", { provider: "muse", model: "muse-1", stream: false, credentials: { accessToken: "at-muse" }, body: oaBody() });
add("openai", "muse-apikey-no-version-header", { provider: "muse", model: "muse-1", stream: false, credentials: { apiKey: "sk-muse", accessToken: "at-muse" }, body: oaBody() });
add("openai", "cline-hook-jwt", { provider: "cline", model: "m1", stream: true, credentials: { accessToken: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig" }, body: oaBody(), captureHost: true });
add("openai", "cline-hook-plain-key", { provider: "cline", model: "m1", stream: false, credentials: { apiKey: "clp_plain" }, body: oaBody(), captureHost: true });
add("openai", "unknown-provider-fallback-openai-config", { provider: "nope-xyz", model: "claude-x", stream: false, credentials: { apiKey: "sk-u" }, body: oaBody({ temperature: 0.2 }) });
add("openai", "body-null", { provider: "openai", model: "gpt-5", stream: false, credentials: { apiKey: "sk-1" }, body: null });

// ---------- Claude format ----------
const clBody = (extra = {}) => ({ model: "claude-sonnet-4.5", max_tokens: 1024, messages: [{ role: "user", content: "hi" }], ...extra });
add("claude", "claude-apikey-haiku-beta", { provider: "claude", model: "claude-haiku-4.5", stream: true, credentials: { apiKey: "sk-ant-api" }, body: clBody() });
add("claude", "claude-oauth-opus-heavy-beta-client-merge", { provider: "claude", model: "claude-opus-4.6", stream: true, credentials: { accessToken: "sk-ant-oat01-xyz", rawHeaders: { "anthropic-beta": "custom-beta-1, interleaved-thinking-2025-05-14 ,custom-beta-2" } }, body: clBody() });
add("claude", "claude-summarized-thinking-no-redact", { provider: "claude", model: "claude-sonnet-4.5", stream: false, credentials: { apiKey: "sk-ant-api" }, body: clBody({ thinking: { type: "enabled", display: "summarized" } }) });
add("claude", "claude-no-creds", { provider: "claude", model: "claude-sonnet-4.5", stream: false, credentials: {}, body: clBody() });
add("claude", "claude-oauth-session-align-json", { provider: "claude", model: "claude-sonnet-4.5", stream: true, credentials: { accessToken: "sk-ant-oat01-xyz" }, body: clBody({ metadata: { user_id: JSON.stringify({ session_id: "sess-123", account: "a" }) } }) });
add("claude", "claude-oauth-session-align-plain", { provider: "claude", model: "claude-sonnet-4.5", stream: true, credentials: { accessToken: "sk-ant-oat01-xyz" }, body: clBody({ metadata: { user_id: "claude:sess-456" } }) });
add("claude", "claude-non-oat-no-session-align", { provider: "claude", model: "claude-sonnet-4.5", stream: true, credentials: { accessToken: "plain-token" }, body: clBody({ metadata: { user_id: "sess-789" } }) });
add("claude", "claude-temperature-drop", { provider: "claude", model: "claude-sonnet-4.5", stream: false, credentials: { apiKey: "sk-ant-api" }, body: clBody({ temperature: 0.9, stream_options: { include_usage: true } }) });
add("claude", "anthropic-apikey-client-beta", { provider: "anthropic", model: "claude-sonnet-4.5", stream: true, credentials: { apiKey: "sk-ant-api", rawHeaders: { "anthropic-beta": "extra-beta" } }, body: clBody() });
add("claude", "anthropic-access-token-as-xapikey", { provider: "anthropic", model: "claude-sonnet-4.5", stream: false, credentials: { accessToken: "at-ant" }, body: clBody() });
add("claude", "anthropic-no-creds-xapikey-undefined", { provider: "anthropic", model: "claude-sonnet-4.5", stream: false, credentials: {}, body: clBody() });
add("claude", "glm-combined-xapikey-urlsuffix", { provider: "glm", model: "glm-5", stream: true, credentials: { accessToken: "at-glm" }, body: clBody() });
add("claude", "kimi-hook-device-id", { provider: "kimi", model: "kimi-k2", stream: true, credentials: { apiKey: "sk-kimi", providerSpecificData: { deviceId: " dev-42 " } }, body: clBody(), captureHost: true });
add("claude", "kimi-hook-no-device-id", { provider: "kimi", model: "kimi-k2", stream: false, credentials: { apiKey: "sk-kimi" }, body: clBody(), captureHost: true, normalizeNow: true });
add("claude", "minimax-hooks-via-runtime-transport", { provider: "claude", model: "minimax-m2", stream: true, credentials: { accessToken: "at-mm", runtimeTransport: { baseUrl: "https://agent.minimax.cn/mavis/api/v1/llm/v1/messages", headers: { "User-Agent": "MiniMaxAgent", "X-Mavis-Agent-Id": "main" }, auth: { combined: true, header: "Authorization", scheme: "bearer", anthropicVersion: true, hooks: ["minimaxHeaders"] } } }, body: clBody(), normalizeUuids: true, captureTz: true });
add("claude", "zai-fallback-xapikey-version-added", { provider: "zai", model: "glm-5", stream: false, credentials: { apiKey: "sk-zai" }, body: clBody() });
add("claude", "anthropic-compat-default-official", { provider: "anthropic-compatible-abc", model: "glm-5", stream: true, credentials: { apiKey: "sk-ac" }, body: clBody() });
add("claude", "anthropic-compat-thirdparty-dual-auth", { provider: "anthropic-compatible-abc", model: "glm-5", stream: false, credentials: { apiKey: "sk-ac", providerSpecificData: { baseUrl: "https://gw.example.com/v1/" } }, body: clBody() });
add("claude", "anthropic-compat-thirdparty-claude-model-beta-strip", { provider: "anthropic-compatible-abc", model: "claude-sonnet-4.5", stream: true, credentials: { apiKey: "sk-ac", providerSpecificData: { baseUrl: "https://gw.example.com/v1" }, rawHeaders: { "anthropic-beta": "client-beta" } }, body: clBody() });
add("claude", "anthropic-compat-thirdparty-oauth-only", { provider: "anthropic-compatible-abc", model: "glm-5", stream: false, credentials: { accessToken: "at-ac", providerSpecificData: { baseUrl: "https://gw.example.com/v1" } }, body: clBody() });
add("claude", "anthropic-compat-no-creds", { provider: "anthropic-compatible-abc", model: "glm-5", stream: false, credentials: { providerSpecificData: { baseUrl: "https://gw.example.com/v1" } }, body: clBody() });
add("claude", "anthropic-compat-official-baseurl-claude-model", { provider: "anthropic-compatible-abc", model: "claude-opus-4.6", stream: true, credentials: { apiKey: "sk-ac", providerSpecificData: { baseUrl: "https://api.anthropic.com/v1" } }, body: clBody() });

// ---------- Gemini format ----------
const gmBody = (extra = {}) => ({ contents: [{ role: "user", parts: [{ text: "hi" }] }], ...extra });
add("gemini", "gemini-apikey-stream", { provider: "gemini", model: "gemini-3-pro", stream: true, credentials: { apiKey: "AIza-key" }, body: gmBody() });
add("gemini", "gemini-oauth-nonstream", { provider: "gemini", model: "gemini-3-pro", stream: false, credentials: { accessToken: "ya29.token" }, body: gmBody() });
add("gemini", "gemini-both-keys-apikey-branch", { provider: "gemini", model: "gemini-3-pro", stream: false, credentials: { apiKey: "AIza-key", accessToken: "ya29.token" }, body: gmBody() });
add("gemini", "gemini-no-creds", { provider: "gemini", model: "gemini-3-pro", stream: true, credentials: {}, body: gmBody() });
add("gemini", "gemini-stream-options-and-claude-temperature", { provider: "gemini", model: "claude-x", stream: false, credentials: { apiKey: "AIza-key" }, body: gmBody({ stream_options: { include_usage: true }, temperature: 0.3 }) });
add("gemini", "gemini-generation-config-passthrough", { provider: "gemini", model: "gemini-3-flash", stream: true, credentials: { apiKey: "AIza-key" }, body: gmBody({ generationConfig: { temperature: 0.2, maxOutputTokens: 100 }, systemInstruction: { parts: [{ text: "sys" }] } }) });
add("gemini", "gemini-runtime-transport", { provider: "gemini", model: "gemini-3-pro", stream: true, credentials: { apiKey: "AIza-key", runtimeTransport: { baseUrl: "https://rt.example.com/gemini", headers: { "X-RT": "2" }, auth: { combined: true, header: "Authorization", scheme: "bearer" } } }, body: gmBody() });

// ---------- Antigravity format ----------
add("antigravity", "ag-basic-stream-identity-prepend", { ag: true, model: "gemini-3-pro", stream: true, credentials: AG_CRED, body: agBody({ systemInstruction: { role: "user", parts: [{ text: "Be terse." }] } }, { requestId: AG_REQID }) });
add("antigravity", "ag-no-system-generated-requestid-cap", { ag: true, model: "gemini-3-pro", stream: false, credentials: { ...AG_CRED, connectionId: "conn-1" }, body: { model: "gemini-3-pro", request: { contents: [{ role: "user", parts: [{ text: "hi" }] }], sessionId: "my-session", generationConfig: { maxOutputTokens: 100000, temperature: 0.5 } } }, normalizeNow: true });
add("antigravity", "ag-longdecode-hydrogen-cap", { ag: true, model: "gemini-4-hydrogen", stream: true, credentials: AG_CRED, body: agBody({ generationConfig: { maxOutputTokens: 2000000 } }, { model: "gemini-4-hydrogen", requestId: AG_REQID }) });
add("antigravity", "ag-longdecode-under-cap-kept", { ag: true, model: "gemini-4-hydrogen", stream: false, credentials: AG_CRED, body: agBody({ generationConfig: { maxOutputTokens: 500000 } }, { model: "gemini-4-hydrogen", requestId: AG_REQID }) });
add("antigravity", "ag-contents-normalize-merge-continue", { ag: true, model: "gemini-3-pro", stream: false, credentials: AG_CRED, body: agBody({ contents: [
  { role: "model", parts: [{ text: "first" }] },
  { role: "user", parts: [{ text: "a" }, {}] },
  { role: "user", parts: [{ text: "b" }] },
  { role: "model", parts: [{ text: "last" }] },
] }, { requestId: AG_REQID }) });
add("antigravity", "ag-last-model-functioncall-continue", { ag: true, model: "gemini-3-pro", stream: false, credentials: AG_CRED, body: agBody({ contents: [
  { role: "user", parts: [{ text: "go" }] },
  { role: "model", parts: [{ functionCall: { name: "read_file", id: "call-9", args: { path: "x" } }, thoughtSignature: "sig-9" }] },
] }, { requestId: AG_REQID }) });
add("antigravity", "ag-thought-strip-and-signature-backfill", { ag: true, model: "gemini-3-pro", stream: true, credentials: AG_CRED, body: agBody({ contents: [
  { role: "user", parts: [{ text: "go" }] },
  { role: "model", parts: [
    { text: "thinking", thought: true },
    { thoughtSignature: "orphan" },
    { functionCall: { name: "a_tool", args: {} } },
    { functionCall: { name: "b_tool", args: {} } },
    { functionCall: { name: "c_tool", args: {} }, thoughtSignature: "sig-c" },
  ] },
  { role: "model", parts: [{ functionResponse: { name: "a_tool", response: { result: "ok", $ref: "#/$defs/x", nested: [{ $ref: "y" }] } } }] },
  { role: "user", parts: [{ text: "next" }] },
] }, { requestId: AG_REQID }) });
add("antigravity", "ag-tools-merge-sanitize-schema-clean", { ag: true, model: "gemini-3-pro", stream: false, credentials: AG_CRED, body: agBody({ tools: [
  { functionDeclarations: [
    { name: "read file!", description: "r", parameters: { type: "object", additionalProperties: false, title: "T", properties: { path: { type: "string", minLength: 1 }, mode: { const: "fast" }, level: { enum: [1, 2, true] }, tags: { type: "array" }, pair: { type: ["string", "null"] }, choice: { anyOf: [{ type: "null" }, { type: "object", properties: { a: { type: "string" } } }] }, merged: { allOf: [{ properties: { x: { type: "string" } }, required: ["x"] }, { properties: { y: { type: "number" } }, required: ["y", "x"] }] } }, required: ["path", "missing"] } },
    { name: "9lives", parameters: { type: "object", properties: {} } },
  ] },
  { functionDeclarations: [
    { name: "read_file_", description: "dupe after sanitize" },
    { name: "no_params" },
    { name: "empty_schema", parameters: {} },
  ] },
] }, { requestId: AG_REQID }) });
add("antigravity", "ag-tools-empty-declarations", { ag: true, model: "gemini-3-pro", stream: false, credentials: AG_CRED, body: agBody({ tools: [{ functionDeclarations: [] }] }, { requestId: AG_REQID }) });
add("antigravity", "ag-blacklist-and-requesttype-strip", { ag: true, model: "gemini-3-pro", stream: false, credentials: AG_CRED, body: agBody({ thinking: { budget: 1 }, reasoning_effort: "high", output_config: {}, safetySettings: [{ category: "X", threshold: "OFF" }], toolConfig: { functionCallingConfig: { mode: "AUTO" } } }, { requestId: AG_REQID, requestType: "agent", thinking: {}, reasoning: {}, stream_options: { include_usage: true } }) });
add("antigravity", "ag-prompt-rewrites", { ag: true, model: "gemini-3-pro", stream: false, credentials: AG_CRED, body: agBody({ systemInstruction: { role: "user", parts: [{ text: "x-anthropic-billing-header: cc_version=1;\nYou are a Claude agent, built on Anthropic's Claude Agent SDK.\nYou are Hermes Agent, built by Nous Research. Be direct: blah\n<!-- End Hermes runtime environment -->\nYou are Hermes, an AI assistant, built by Nous Research.\nUse OpenCode or opencode or OPENCODE here.\nYou are a personal assistant running inside OpenClaw." }] } }, { requestId: AG_REQID }) });
add("antigravity", "ag-identity-already-present", { ag: true, model: "gemini-3-pro", stream: false, credentials: AG_CRED, body: agBody({ systemInstruction: { parts: [{ text: "You are Antigravity Agent, custom." }] } }, { requestId: AG_REQID }) });
add("antigravity", "ag-image-16x9-stream-forced-nonstream", { ag: true, model: "gemini-3.1-flash-image-16x9", stream: true, credentials: { ...AG_CRED, rawHeaders: { "x-session-id": "img-sess" } }, body: { request: { contents: [
  { role: "user", parts: [{ text: "draw a cat" }, { inlineData: { mimeType: "image/png", data: "AAA" } }, { functionCall: { name: "x" } }] },
  { role: "model", parts: [{ thought: true, text: "hmm" }] },
] }, requestId: AG_REQID } });
add("antigravity", "ag-image-resolution-suffix", { ag: true, model: "imagen-4-1024x768", stream: false, credentials: { ...AG_CRED, email: "u@example.com" }, body: { contents: [{ parts: [{ text: "draw" }] }], requestId: AG_REQID } });
add("antigravity", "ag-image-no-suffix", { ag: true, model: "gemini-image", stream: false, credentials: { ...AG_CRED, connectionId: "conn-2" }, body: { request: { contents: [{ role: "user", parts: [{ text: "draw" }] }] }, requestId: AG_REQID } });
add("antigravity", "ag-headers-no-token", { ag: true, model: "gemini-3-pro", stream: true, credentials: { projectId: "proj-1" }, body: agBody({}, { requestId: AG_REQID }) });
add("antigravity", "ag-headers-config-no-ua-fallback", { ag: true, model: "gemini-3-pro", stream: false, credentials: AG_CRED, body: agBody({}, { requestId: AG_REQID }), configOverride: { format: "antigravity", baseUrls: ["https://daily-cloudcode-pa.googleapis.com"] } });
add("antigravity", "ag-urlindex-fallback-and-second", { ag: true, model: "gemini-3-pro", stream: true, urlIndex: 1, credentials: AG_CRED, body: agBody({}, { requestId: AG_REQID }), configOverride: { format: "antigravity", baseUrls: ["https://one.example.com", "https://two.example.com"], headers: { "User-Agent": "ua-x" } } });
add("antigravity", "ag-urlindex-out-of-range", { ag: true, model: "gemini-3-pro", stream: false, urlIndex: 9, credentials: AG_CRED, body: agBody({}, { requestId: AG_REQID }) });
add("antigravity", "ag-gemini4-functionresponse-last", { ag: true, model: "gemini-4-flash", stream: false, credentials: AG_CRED, body: agBody({ contents: [
  { role: "user", parts: [{ functionResponse: { name: "t", response: { result: "ok" } } }] },
  { role: "user", parts: [{ text: "and then" }] },
] }, { model: "gemini-4-flash", requestId: AG_REQID }) });
add("antigravity", "ag-session-from-raw-headers", { ag: true, model: "gemini-3-pro", stream: false, credentials: { ...AG_CRED, rawHeaders: { "x-claude-code-session-id": "hdr-sess" } }, body: { model: "gemini-3-pro", request: { contents: [{ role: "user", parts: [{ text: "hi" }] }] }, requestId: AG_REQID } });
add("antigravity", "ag-session-from-metadata-userid", { ag: true, model: "gemini-3-pro", stream: false, credentials: AG_CRED, body: { model: "gemini-3-pro", metadata: { user_id: "user_x_session_abcdef01-2345-4678-89ab-cdef01234567" }, request: { contents: [{ role: "user", parts: [{ text: "hi" }] }] }, requestId: AG_REQID } });
add("antigravity", "ag-session-from-requestid-conv", { ag: true, model: "gemini-3-pro", stream: false, credentials: AG_CRED, body: { model: "gemini-3-pro", request: { contents: [{ role: "user", parts: [{ text: "hi" }] }] }, requestId: "agent/12345678-1234-4234-8234-123456789abc/1766000000000/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/3" } });
add("antigravity", "ag-body-model-wins-and-stream-options-kept-stream", { ag: true, model: "gemini-3-flash", stream: true, credentials: AG_CRED, body: agBody({}, { model: "gemini-3-pro", requestId: AG_REQID, stream_options: { include_usage: true }, customTop: 1 }) });
add("antigravity", "ag-numeric-session-passthrough", { ag: true, model: "gemini-3-pro", stream: false, credentials: AG_CRED, body: { model: "gemini-3-pro", request: { contents: [{ role: "user", parts: [{ text: "hi" }] }], sessionId: 12345 }, requestId: AG_REQID } });

// ---------- Batch executor #1: adversarial per format ----------
// Spesialis di dalam DefaultExecutor (strip/injector) + bentuk aneh.
// Provider github/opencode-go di sini = DefaultExecutor langsung
// (plan murni); wrapper produksi tetap fallback ke executor spesialisnya.
add("openai", "github-gpt54-temperature-drop", { provider: "github", model: "gpt-5.4", stream: false, credentials: { apiKey: "sk-gh" }, body: oaBody({ temperature: 0.7, thinking: { type: "enabled" } }) });
add("openai", "github-claude-haiku-thinking-drop", { provider: "github", model: "claude-haiku-4.5", stream: false, credentials: { apiKey: "sk-gh" }, body: oaBody({ temperature: 0.7, thinking: { type: "enabled" }, reasoning_effort: "high" }) });
add("openai", "github-claude-opus46-thinking-kept", { provider: "github", model: "claude-opus-4.6", stream: false, credentials: { apiKey: "sk-gh" }, body: oaBody({ temperature: 0.7, thinking: { type: "enabled" }, reasoning_effort: "high" }) });
add("openai", "github-claude-sonnet46-thinking-kept", { provider: "github", model: "x-claude-sonnet-4.6-y", stream: true, credentials: { accessToken: "at-gh" }, body: oaBody({ thinking: {}, reasoning_effort: "low" }) });
add("openai", "opencode-go-deepseek-response-format-drop", { provider: "opencode-go", model: "deepseek-v4-flash", stream: false, credentials: { apiKey: "sk-oc" }, body: oaBody({ response_format: { type: "json_object" }, stop: ["x"] }) });
add("openai", "opencode-go-ember-stop-suffix", { provider: "opencode-go", model: "muse-ember-1.1-free(high)", stream: false, credentials: { apiKey: "sk-oc" }, body: oaBody({ stop: ["x"], response_format: { type: "json_object" } }) });
add("openai", "opencode-go-ember-stop-near-miss", { provider: "opencode-go", model: "muse-ember-1.1-free()", stream: false, credentials: { apiKey: "sk-oc" }, body: oaBody({ stop: ["x"] }) });
add("openai", "minimax-reasoning-inject-registry", { provider: "minimax", model: "minimax-m2", stream: false, credentials: { apiKey: "sk-mm" }, body: { messages: [{ role: "assistant", content: "a" }, { role: "assistant", content: "b", reasoning_content: "kept" }, { role: "user", content: "q" }] } });
add("openai", "body-array-deepseek", { provider: "deepseek", model: "deepseek-chat", stream: false, credentials: { apiKey: "sk-d" }, body: ["x", 1] });
add("openai", "body-string-deepseek-alias", { provider: "deepseek", model: "deepseek-v4-pro-max", stream: false, credentials: { apiKey: "sk-d" }, body: "abc", normalizeNow: true });
add("openai", "body-number-and-bool", { provider: "openai", model: "gpt-5", stream: true, credentials: { apiKey: "sk-1" }, body: 42 });
add("openai", "messages-object-reasoning-throw", { provider: "deepseek", model: "deepseek-chat", stream: false, credentials: { apiKey: "sk-d" }, body: { messages: {} } });
add("openai", "messages-string-kimi-throw", { provider: "openai", model: "kimi-k2", stream: false, credentials: { apiKey: "sk-1" }, body: { messages: "hi" } });
add("openai", "deepseek-alias-extra-body-string", { provider: "deepseek", model: "deepseek-v4-pro-max", stream: false, credentials: { apiKey: "sk-d" }, body: { extra_body: "ab", messages: [{ role: "user", content: "q" }] } });
add("openai", "deepseek-alias-extra-body-array-thinking-string", { provider: "deepseek", model: "deepseek-v4-pro-none", stream: false, credentials: { apiKey: "sk-d" }, body: { extra_body: [9, 8], reasoning_effort: "high", messages: [] } });
add("openai", "nous-tags-duplicate-objects", { provider: "openai-compatible-nous", model: "hermes", stream: false, credentials: { apiKey: "sk-nous", providerSpecificData: { baseUrl: "https://inference-api.nousresearch.com/v1" } }, body: oaBody({ tags: [{ a: 1 }, { a: 1 }, ["x"], ["x"], "dup", "dup", 1, 1] }) });
add("openai", "nous-dotsegment-url", { provider: "openai-compatible-nous", model: "hermes", stream: false, credentials: { apiKey: "sk-nous", providerSpecificData: { baseUrl: "https://inference-api.nousresearch.com/v1/../v1" } }, body: oaBody() });
add("openai", "nous-uppercase-host-port", { provider: "openai-compatible-nous", model: "hermes", stream: false, credentials: { apiKey: "sk-nous", providerSpecificData: { baseUrl: "https://INFERENCE-API.NOUSRESEARCH.COM:443/v1" } }, body: oaBody() });
add("openai", "nous-tags-null-and-string", { provider: "openai-compatible-nous", model: "hermes", stream: false, credentials: { apiKey: "sk-nous", providerSpecificData: { baseUrl: "https://inference-api.nousresearch.com/v1" } }, body: oaBody({ tags: null }) });
add("openai", "compat-json-schema-falsy-schema", { provider: "openai-compatible-abc", model: "m1", stream: false, credentials: { apiKey: "sk-x" }, body: { messages: [{ role: "user", content: "q" }], response_format: { type: "json_schema", json_schema: { schema: 0 } } } });
add("openai", "compat-json-schema-messages-weird", { provider: "openai-compatible-abc", model: "m1", stream: false, credentials: { apiKey: "sk-x" }, body: { messages: [null, "sys", 123, { role: "system", content: 123 }], response_format: { type: "json_schema", json_schema: { schema: { type: "object" } } } } });
add("openai", "compat-baseurl-number-throw", { provider: "openai-compatible-abc", model: "m1", stream: false, credentials: { apiKey: "sk-x", providerSpecificData: { baseUrl: 123 } }, body: oaBody() });
add("openai", "compat-baseurl-object-throw", { provider: "openai-compatible-abc", model: "m1", stream: false, credentials: { apiKey: "sk-x", providerSpecificData: { baseUrl: { href: "https://x" } } }, body: oaBody() });
add("openai", "cloudflare-accountid-dollar-pattern", { provider: "cloudflare-ai", model: "@cf/meta/llama", stream: false, credentials: { apiKey: "sk-cf", providerSpecificData: { accountId: "a$&b$$c" } }, body: oaBody() });
add("openai", "cloudflare-accountid-number", { provider: "cloudflare-ai", model: "@cf/meta/llama", stream: false, credentials: { apiKey: "sk-cf", providerSpecificData: { accountId: 12345 } }, body: oaBody() });
add("openai", "credentials-number-token", { provider: "openai", model: "gpt-5", stream: false, credentials: { apiKey: 123, accessToken: 456 }, body: oaBody() });
add("openai", "credentials-object-array-token", { provider: "openai", model: "gpt-5", stream: false, credentials: { apiKey: ["a", null, "b"] }, body: oaBody() });
add("openai", "credentials-falsy-apikey-access-wins", { provider: "openai", model: "gpt-5", stream: false, credentials: { apiKey: 0, accessToken: "at-1" }, body: oaBody() });
add("openai", "credentials-huge-number-token", { provider: "openai", model: "gpt-5", stream: false, credentials: { apiKey: 1e21 }, body: oaBody() });
add("openai", "credentials-tiny-number-token", { provider: "openai", model: "gpt-5", stream: false, credentials: { apiKey: 1e-7 }, body: oaBody() });
add("openai", "credentials-1e20-token", { provider: "openai", model: "gpt-5", stream: false, credentials: { apiKey: 1e20 }, body: oaBody() });
add("openai", "runtime-auth-combined-truthy-nonbool", { provider: "openai", model: "gpt-5", stream: false, credentials: { apiKey: "sk-1", runtimeTransport: { baseUrl: "https://rt.example.com/chat", headers: {}, auth: { combined: 1, header: "x-key", scheme: "raw", anthropicVersion: "yes" } } }, body: oaBody() });
add("openai", "runtime-auth-split-missing-branch-throw", { provider: "openai", model: "gpt-5", stream: false, credentials: { accessToken: "at-1", runtimeTransport: { baseUrl: "https://rt.example.com/chat", headers: {}, auth: { apiKey: { header: "x-api-key", scheme: "raw" } } } }, body: oaBody() });
add("openai", "runtime-auth-no-header-field", { provider: "openai", model: "gpt-5", stream: false, credentials: { apiKey: "sk-1", runtimeTransport: { baseUrl: "https://rt.example.com/chat", headers: {}, auth: { combined: true, scheme: "bearer" } } }, body: oaBody() });
add("openai", "runtime-headers-string-spread", { provider: "openai", model: "gpt-5", stream: false, credentials: { apiKey: "sk-1", runtimeTransport: { baseUrl: "https://rt.example.com/chat", headers: "ab", auth: { combined: true, header: "Authorization", scheme: "bearer" } } }, body: oaBody() });
add("openai", "runtime-headers-nonstring-values", { provider: "openai", model: "gpt-5", stream: true, credentials: { apiKey: "sk-1", runtimeTransport: { baseUrl: "https://rt.example.com/chat", headers: { "X-N": 123, "X-O": { a: 1 }, "X-A": [1, 2], "X-B": true, "X-Z": null }, auth: { combined: true, header: "Authorization", scheme: "bearer" } } }, body: oaBody() });
add("openai", "runtime-hooks-object-throw", { provider: "openai", model: "gpt-5", stream: false, credentials: { apiKey: "sk-1", runtimeTransport: { baseUrl: "https://rt.example.com/chat", headers: {}, auth: { combined: true, header: "Authorization", scheme: "bearer", hooks: {} } } }, body: oaBody() });
add("openai", "model-nonascii-prefix", { provider: "openai", model: "ééééé-kimi", stream: false, credentials: { apiKey: "sk-1" }, body: { messages: [{ role: "assistant", content: "a", tool_calls: [{ id: "1" }] }] } });
add("openai", "volcengine-clamp-nonnumber", { provider: "volcengine-ark", model: "glm-5", stream: false, credentials: { apiKey: "sk-v" }, body: oaBody({ max_tokens: "999999", max_output_tokens: null, max_completion_tokens: true }) });
add("openai", "groq-messages-weird", { provider: "groq", model: "llama-3", stream: false, credentials: { apiKey: "sk-g" }, body: { messages: [null, "x", 123, { role: "assistant", reasoning: 1, reasoning_content: "r" }] } });
add("openai", "cloudflare-flatten-weird", { provider: "cloudflare-ai", model: "@cf/meta/llama", stream: false, credentials: { apiKey: "sk-cf", providerSpecificData: { accountId: "acc123" } }, body: { messages: [null, "x", { role: "user", content: [null, "s", { type: "text", text: 123 }, { type: "text", text: "ok" }] }] } });
add("openai", "nvidia-rename-existing-falsy-nonstring", { provider: "nvidia", model: "meta/llama", stream: false, credentials: { apiKey: "sk-n" }, body: { messages: [{ role: "assistant", reasoning: "t1", reasoning_content: 0 }, { role: "assistant", reasoning: "t2", reasoning_content: false }, { role: "assistant", reasoning: "t3", reasoning_content: { x: 1 } }] } });
add("openai", "openai-rename-max-tokens-null", { provider: "openai", model: "gpt-5", stream: false, credentials: { apiKey: "sk-1" }, body: oaBody({ max_tokens: null }) });
add("openai", "kimi-runtime-baseurl-number-throw", { provider: "kimi", model: "kimi-k2", stream: false, credentials: { apiKey: "sk-moon", runtimeTransport: { baseUrl: 123, headers: {}, auth: { combined: true, header: "Authorization", scheme: "bearer" } } }, body: clBody() });
add("openai", "kilocode-org-number", { provider: "kilocode", model: "m1", stream: false, credentials: { apiKey: "sk-k", providerSpecificData: { orgId: 777 } }, body: oaBody() });
add("openai", "cline-token-number", { provider: "cline", model: "m1", stream: false, credentials: { apiKey: 123 }, body: oaBody(), captureHost: true });
add("openai", "config-quirks-drop-metadata-override", { provider: "openai", model: "gpt-5", stream: false, credentials: { apiKey: "sk-1" }, body: oaBody({ client_metadata: { x: 1 } }), configOverride: { format: "openai", baseUrl: "https://api.openai.com/v1/chat/completions", quirks: { dropClientMetadata: true } } });
add("openai", "config-headers-nonstring-override", { provider: "openai", model: "gpt-5", stream: false, credentials: { apiKey: "sk-1" }, body: oaBody(), configOverride: { format: "openai", baseUrl: "https://api.openai.com/v1/chat/completions", headers: { "X-N": 5, "X-O": { a: 1 } } } });

// Claude adversarial
add("claude", "anthropic-beta-client-nonstring", { provider: "anthropic", model: "claude-sonnet-4.5", stream: false, credentials: { apiKey: "sk-ant-api", rawHeaders: { "anthropic-beta": 123 } }, body: clBody() });
add("claude", "anthropic-beta-client-array", { provider: "anthropic", model: "claude-sonnet-4.5", stream: false, credentials: { apiKey: "sk-ant-api", rawHeaders: { "anthropic-beta": ["a", "b"] } }, body: clBody() });
add("claude", "claude-session-token-number-throw", { provider: "claude", model: "claude-sonnet-4.5", stream: true, credentials: { accessToken: 123 }, body: clBody({ metadata: { user_id: "sess-1" } }) });
add("claude", "claude-session-userid-nonascii", { provider: "claude", model: "claude-sonnet-4.5", stream: true, credentials: { accessToken: "sk-ant-oat-x" }, body: clBody({ metadata: { user_id: "ééééééé-session" } }) });
add("claude", "claude-session-userid-json-number", { provider: "claude", model: "claude-sonnet-4.5", stream: true, credentials: { accessToken: "sk-ant-oat-x" }, body: clBody({ metadata: { user_id: JSON.stringify({ session_id: 123 }) } }) });
add("claude", "claude-beta-model-case-variants", { provider: "claude", model: "Claude-Sonnet-4.5", stream: false, credentials: { apiKey: "sk-ant-api" }, body: clBody() });
add("claude", "anthropic-compat-beta-strip-to-empty", { provider: "anthropic-compatible-abc", model: "glm-5", stream: false, credentials: { apiKey: "sk-ac", providerSpecificData: { baseUrl: "https://gw.example.com/v1" } }, body: clBody(), configOverride: { format: "claude", headers: { "Anthropic-Beta": "claude-code-20250219", "anthropic-beta": "claude-code-20250219, other-beta", "x-app": "cli", "X-App": "cli2" } } });
add("claude", "anthropic-compat-official-substring-evil", { provider: "anthropic-compatible-abc", model: "glm-5", stream: false, credentials: { apiKey: "sk-ac", providerSpecificData: { baseUrl: "https://evil.example.com/api.anthropic.com/v1" } }, body: clBody() });
add("claude", "anthropic-compat-baseurl-number-throw", { provider: "anthropic-compatible-abc", model: "glm-5", stream: false, credentials: { apiKey: "sk-ac", providerSpecificData: { baseUrl: 123 } }, body: clBody() });
add("claude", "anthropic-compat-rt-baseurl-number-headers-throw", { provider: "anthropic-compatible-abc", model: "glm-5", stream: false, credentials: { apiKey: "sk-ac", providerSpecificData: { baseUrl: 123 }, runtimeTransport: { baseUrl: "https://rt.example.com/messages", headers: {}, auth: { combined: true, header: "x-api-key", scheme: "raw" } } }, body: clBody() });
add("claude", "kimi-device-id-number", { provider: "kimi", model: "kimi-k2", stream: false, credentials: { apiKey: "sk-kimi", providerSpecificData: { deviceId: 123 } }, body: clBody(), captureHost: true, normalizeNow: true });
add("claude", "kimi-device-id-unicode-trim", { provider: "kimi", model: "kimi-k2", stream: false, credentials: { apiKey: "sk-kimi", providerSpecificData: { deviceId: "\uFEFF\u00A0dev-9\u00A0\uFEFF" } }, body: clBody(), captureHost: true });
add("claude", "claude-body-array", { provider: "claude", model: "claude-sonnet-4.5", stream: false, credentials: { apiKey: "sk-ant-api" }, body: [1, 2] });

// Gemini adversarial
add("gemini", "gemini-model-slash-unicode-space", { provider: "gemini", model: "models/gemini é x", stream: true, credentials: { apiKey: "AIza-key" }, body: gmBody() });
add("gemini", "gemini-model-empty", { provider: "gemini", model: "", stream: false, credentials: { apiKey: "AIza-key" }, body: gmBody() });
add("gemini", "gemini-config-no-baseurl", { provider: "gemini", model: "gemini-3-pro", stream: false, credentials: { apiKey: "AIza-key" }, body: gmBody(), configOverride: { format: "gemini" } });
add("gemini", "gemini-config-urlsuffix-ignored", { provider: "gemini", model: "gemini-3-pro", stream: true, credentials: { apiKey: "AIza-key" }, body: gmBody(), configOverride: { format: "gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/models", urlSuffix: "?beta=true" } });
add("gemini", "gemini-credentials-number", { provider: "gemini", model: "gemini-3-pro", stream: false, credentials: { apiKey: 999 }, body: gmBody() });
add("gemini", "gemini-body-string-stream-options", { provider: "gemini", model: "gemini-3-pro", stream: false, credentials: { apiKey: "AIza-key" }, body: "hi" });
add("gemini", "gemini-claude-model-thinking-temperature", { provider: "gemini", model: "claude-x", stream: false, credentials: { apiKey: "AIza-key" }, body: gmBody({ temperature: 0.3, thinking: { type: "enabled" } }) });

// Antigravity adversarial
add("antigravity", "ag-no-project-id-generated", { ag: true, model: "gemini-3-pro", stream: false, credentials: { accessToken: "ag-token" }, body: agBody({}, { requestId: AG_REQID }), captureProject: true });
add("antigravity", "ag-project-id-number", { ag: true, model: "gemini-3-pro", stream: false, credentials: { accessToken: "ag-token", projectId: 4242 }, body: agBody({}, { requestId: AG_REQID }) });
add("antigravity", "ag-body-null-stream", { ag: true, model: "gemini-3-pro", stream: true, credentials: AG_CRED, body: null });
add("antigravity", "ag-body-null-nonstream", { ag: true, model: "gemini-3-pro", stream: false, credentials: AG_CRED, body: null });
add("antigravity", "ag-body-string", { ag: true, model: "gemini-3-pro", stream: false, credentials: { ...AG_CRED, rawHeaders: { "x-session-id": "s1" } }, body: "abc", normalizeNow: true });
add("antigravity", "ag-body-array", { ag: true, model: "gemini-3-pro", stream: false, credentials: { ...AG_CRED, rawHeaders: { "x-session-id": "s1" } }, body: [9, 8], normalizeNow: true });
add("antigravity", "ag-request-string", { ag: true, model: "gemini-3-pro", stream: false, credentials: { ...AG_CRED, rawHeaders: { "x-session-id": "s1" } }, body: { model: "gemini-3-pro", request: "xy", requestId: AG_REQID } });
add("antigravity", "ag-request-array", { ag: true, model: "gemini-3-pro", stream: false, credentials: { ...AG_CRED, rawHeaders: { "x-session-id": "s1" } }, body: { model: "gemini-3-pro", request: [9, 8], requestId: AG_REQID } });
add("antigravity", "ag-contents-object-throw", { ag: true, model: "gemini-3-pro", stream: false, credentials: AG_CRED, body: agBody({ contents: {} }, { requestId: AG_REQID }) });
add("antigravity", "ag-contents-weird-entries", { ag: true, model: "gemini-3-pro", stream: false, credentials: AG_CRED, body: agBody({ contents: [{ role: 123, parts: [{ text: "hi" }] }, { parts: "no" }] }, { requestId: AG_REQID }) });
add("antigravity", "ag-contents-null-entry-throw", { ag: true, model: "gemini-3-pro", stream: false, credentials: AG_CRED, body: agBody({ contents: [null] }, { requestId: AG_REQID }) });
add("antigravity", "ag-contents-null-part-throw", { ag: true, model: "gemini-3-pro", stream: false, credentials: AG_CRED, body: agBody({ contents: [{ role: "user", parts: [null] }] }, { requestId: AG_REQID }) });
add("antigravity", "ag-tools-string", { ag: true, model: "gemini-3-pro", stream: false, credentials: AG_CRED, body: agBody({ tools: "ab" }, { requestId: AG_REQID }) });
add("antigravity", "ag-tools-object-kept", { ag: true, model: "gemini-3-pro", stream: false, credentials: AG_CRED, body: agBody({ tools: { functionDeclarations: [] } }, { requestId: AG_REQID }) });
add("antigravity", "ag-tools-group-weird", { ag: true, model: "gemini-3-pro", stream: false, credentials: AG_CRED, body: agBody({ tools: [null, "g", { functionDeclarations: "no" }, { functionDeclarations: [{ name: "ok_tool" }] }] }, { requestId: AG_REQID }) });
add("antigravity", "ag-tools-fn-null-throw", { ag: true, model: "gemini-3-pro", stream: false, credentials: AG_CRED, body: agBody({ tools: [{ functionDeclarations: [null] }] }, { requestId: AG_REQID }) });
add("antigravity", "ag-tools-fn-name-number-throw", { ag: true, model: "gemini-3-pro", stream: false, credentials: AG_CRED, body: agBody({ tools: [{ functionDeclarations: [{ name: 123 }] }] }, { requestId: AG_REQID }) });
add("antigravity", "ag-tools-name-unicode-long-params-falsy", { ag: true, model: "gemini-3-pro", stream: false, credentials: AG_CRED, body: agBody({ tools: [{ functionDeclarations: [
  { name: "é".repeat(80), parameters: 0 },
  { name: "a".repeat(100), parameters: "" },
  { name: "b_tool", parameters: false },
  { name: "c_tool", parameters: "str" },
  { name: "d_tool", parameters: [1, 2] },
] }] }, { requestId: AG_REQID }) });
add("antigravity", "ag-generation-config-string", { ag: true, model: "gemini-3-pro", stream: false, credentials: AG_CRED, body: agBody({ generationConfig: "ab" }, { requestId: AG_REQID }) });
add("antigravity", "ag-generation-maxoutput-string", { ag: true, model: "gemini-3-pro", stream: false, credentials: AG_CRED, body: agBody({ generationConfig: { maxOutputTokens: "999999" } }, { requestId: AG_REQID }) });
add("antigravity", "ag-generation-maxoutput-array", { ag: true, model: "gemini-3-pro", stream: false, credentials: AG_CRED, body: agBody({ generationConfig: { maxOutputTokens: [999999] } }, { requestId: AG_REQID }) });
add("antigravity", "ag-system-instruction-string", { ag: true, model: "gemini-3-pro", stream: false, credentials: AG_CRED, body: agBody({ systemInstruction: "sys" }, { requestId: AG_REQID }) });
add("antigravity", "ag-system-parts-string-throw", { ag: true, model: "gemini-3-pro", stream: false, credentials: AG_CRED, body: agBody({ systemInstruction: { parts: "hi" } }, { requestId: AG_REQID }) });
add("antigravity", "ag-system-parts-object-throw", { ag: true, model: "gemini-3-pro", stream: false, credentials: AG_CRED, body: agBody({ systemInstruction: { parts: {} } }, { requestId: AG_REQID }) });
add("antigravity", "ag-system-parts-null-entry-throw", { ag: true, model: "gemini-3-pro", stream: false, credentials: AG_CRED, body: agBody({ systemInstruction: { parts: [null] } }, { requestId: AG_REQID }) });
add("antigravity", "ag-image-0x0", { ag: true, model: "gemini-image-0x0", stream: false, credentials: { ...AG_CRED, rawHeaders: { "x-session-id": "img0" } }, body: { request: { contents: [{ role: "user", parts: [{ text: "draw" }] }] }, requestId: AG_REQID } });
add("antigravity", "ag-image-huge-resolution", { ag: true, model: "gemini-image-999999999x3", stream: false, credentials: { ...AG_CRED, rawHeaders: { "x-session-id": "img1" } }, body: { request: { contents: [{ role: "user", parts: [{ text: "draw" }] }] }, requestId: AG_REQID } });
add("antigravity", "ag-image-contents-object-throw", { ag: true, model: "gemini-image", stream: false, credentials: { ...AG_CRED, rawHeaders: { "x-session-id": "img2" } }, body: { request: { contents: {} }, requestId: AG_REQID } });
add("antigravity", "ag-image-contents-null-entry-throw", { ag: true, model: "gemini-image", stream: false, credentials: { ...AG_CRED, rawHeaders: { "x-session-id": "img3" } }, body: { request: { contents: [null] }, requestId: AG_REQID } });
add("antigravity", "ag-image-null-part-throw", { ag: true, model: "gemini-image", stream: false, credentials: { ...AG_CRED, rawHeaders: { "x-session-id": "img4" } }, body: { request: { contents: [{ role: "user", parts: [null] }] }, requestId: AG_REQID } });
add("antigravity", "ag-session-unicode-trim-header", { ag: true, model: "gemini-3-pro", stream: false, credentials: { ...AG_CRED, rawHeaders: { "x-session-id": "\uFEFF\u00A0sess-9\u00A0\uFEFF" } }, body: { model: "gemini-3-pro", request: { contents: [{ role: "user", parts: [{ text: "hi" }] }] }, requestId: AG_REQID } });
add("antigravity", "ag-session-too-long-header", { ag: true, model: "gemini-3-pro", stream: false, credentials: { ...AG_CRED, rawHeaders: { "x-session-id": "x".repeat(300), "x-client-request-id": "fallback-req" } }, body: { model: "gemini-3-pro", request: { contents: [{ role: "user", parts: [{ text: "hi" }] }] }, requestId: AG_REQID } });
add("antigravity", "ag-requestid-invalid-types", { ag: true, model: "gemini-3-pro", stream: false, credentials: AG_CRED, body: agBody({}, { requestId: 123 }), normalizeNow: true });
add("antigravity", "ag-requestid-malformed-agent", { ag: true, model: "gemini-3-pro", stream: false, credentials: AG_CRED, body: agBody({}, { requestId: "agent//12x/b/1/" }), normalizeNow: true });
add("antigravity", "ag-urlindex-negative", { ag: true, model: "gemini-3-pro", stream: false, urlIndex: -1, credentials: AG_CRED, body: agBody({}, { requestId: AG_REQID }) });
add("antigravity", "ag-urlindex-fraction", { ag: true, model: "gemini-3-pro", stream: false, urlIndex: 1.5, credentials: AG_CRED, body: agBody({}, { requestId: AG_REQID }) });
add("antigravity", "ag-access-token-object", { ag: true, model: "gemini-3-pro", stream: true, credentials: { accessToken: { t: 1 }, projectId: "proj-1" }, body: agBody({}, { requestId: AG_REQID }) });
add("antigravity", "ag-config-baseurls-nonstring", { ag: true, model: "gemini-3-pro", stream: false, urlIndex: 1, credentials: AG_CRED, body: agBody({}, { requestId: AG_REQID }), configOverride: { format: "antigravity", baseUrls: ["https://one.example.com", 123], headers: { "User-Agent": "ua-x" } } });
add("antigravity", "ag-body-model-number", { ag: true, model: "gemini-3-pro", stream: false, credentials: AG_CRED, body: agBody({}, { model: 123, requestId: AG_REQID }) });
add("antigravity", "ag-nonstream-stream-options-deleted-blacklist-all", { ag: true, model: "gemini-3-pro", stream: false, credentials: AG_CRED, body: agBody({ enable_thinking: true, thinking_budget: 5, thinkingConfig: {} }, { requestId: AG_REQID, stream_options: { include_usage: true }, enable_thinking: true, thinkingConfig: {} }) });

add("openai", "compat-json-schema-integer-keys-escapes", { provider: "openai-compatible-abc", model: "m1", stream: false, credentials: { apiKey: "sk-x" }, body: { messages: [{ role: "user", content: "q" }], response_format: { type: "json_schema", json_schema: { schema: { "2": "b", "10": "j", "1": "a", type: "object", description: "x\by\fz\u0001é", big: 1e21, small: 1e-7 } } } } });
add("openai", "config-baseurl-missing-fallback", { provider: "openai", model: "gpt-5", stream: false, credentials: { apiKey: "sk-1" }, body: oaBody(), configOverride: { format: "openai" }, fallback: true });
add("openai", "config-baseurl-number-throw", { provider: "openai", model: "gpt-5", stream: false, credentials: { apiKey: "sk-1" }, body: oaBody(), configOverride: { format: "openai", baseUrl: 123 } });
add("openai", "config-baseurl-array-accountid-throw", { provider: "openai", model: "gpt-5", stream: false, credentials: { apiKey: "sk-1" }, body: oaBody(), configOverride: { format: "openai", baseUrl: ["{accountId}"] } });
add("openai", "nous-double-slash-no-attribution", { provider: "openai-compatible-nous", model: "hermes", stream: false, credentials: { apiKey: "sk-nous", providerSpecificData: { baseUrl: "https://inference-api.nousresearch.com/v1//" } }, body: oaBody() });
add("openai", "config-headers-integer-keys", { provider: "openai", model: "gpt-5", stream: false, credentials: { apiKey: "sk-1" }, body: oaBody(), configOverride: { format: "openai", baseUrl: "https://api.openai.com/v1/chat/completions", headers: { "2": "b", "10": "j", "1": "a", "X-A": "z" } } });
add("antigravity", "ag-config-baseurls-empty", { ag: true, model: "gemini-3-pro", stream: false, credentials: AG_CRED, body: agBody({}, { requestId: AG_REQID }), configOverride: { format: "antigravity", baseUrls: [], baseUrl: "https://one.example.com" } });
add("antigravity", "ag-config-baseurls-string", { ag: true, model: "gemini-3-pro", stream: true, urlIndex: 1, credentials: AG_CRED, body: agBody({}, { requestId: AG_REQID }), configOverride: { format: "antigravity", baseUrls: "ab" } });
add("antigravity", "ag-image-body-null-stream", { ag: true, model: "gemini-image", stream: true, credentials: AG_CRED, body: null });
add("antigravity", "ag-body-model-array-fallback", { ag: true, model: "gemini-3-pro", stream: false, credentials: AG_CRED, body: agBody({}, { model: ["gemini-3-pro"], requestId: AG_REQID }), fallback: true });

// ---------- runner ----------
const CONFIG_KEYS = ["format", "baseUrl", "baseUrls", "urlSuffix", "headers", "auth", "quirks", "reasoningInject"];
function extractConfig(config) {
  const out = {};
  for (const k of CONFIG_KEYS) if (config?.[k] !== undefined) out[k] = structuredClone(config[k]);
  return out;
}
function caps(provider, model) {
  try {
    const c = getCapabilitiesForModel(provider, model);
    return { maxOutput: c?.maxOutput ?? null, longDecode: c?.longDecode === true };
  } catch { return { maxOutput: null, longDecode: false }; }
}

const out = [];
for (const spec of cases) {
  const provider = spec.ag ? "antigravity" : spec.provider;
  const executor = spec.ag ? new AntigravityExecutor() : new DefaultExecutor(provider);
  if (spec.configOverride) executor.config = structuredClone(spec.configOverride);
  const config = extractConfig(executor.config);
  // AUTH_DESCRIPTORS + reasoningInject JS membaca registry, bukan
  // config override: cerminkan sumbernya ke input Rust.
  if (config.auth === undefined && PROVIDERS[provider]?.auth) {
    config.auth = structuredClone(PROVIDERS[provider].auth);
  }
  if (PROVIDERS[provider]?.reasoningInject) {
    config.reasoningInject = structuredClone(PROVIDERS[provider].reasoningInject);
  }
  const credentials = structuredClone(spec.credentials || {});
  const body = spec.body === undefined ? null : structuredClone(spec.body);
  const entropy = {
    uuids: [...UUIDS],
    nowMs: NOW_MS,
    timezoneOffsetMinutes: 0,
    host: { platform: "linux", arch: "x64", hostname: "golden-host", appVersion: "0.0.0", nodeVersion: "v0.0.0" },
  };
  let expected;
  try {
    // Mirror BaseExecutor.execute order: buildUrl -> transformRequest -> buildHeaders.
    const url = executor.buildUrl(spec.model, spec.stream, spec.urlIndex || 0, structuredClone(credentials));
    const transformed = executor.transformRequest(spec.model, structuredClone(body), spec.stream, structuredClone(credentials));
    const headers = executor.buildHeaders(structuredClone(credentials), spec.stream, url, spec.model, structuredClone(transformed));
    expected = { url, headers, body: transformed === undefined ? null : transformed };
  } catch (e) {
    expected = { error: String(e?.message || e) };
  }
  // Capture host-derived values into entropy; normalize uuid/time into entropy.
  let expJson = JSON.stringify(expected);
  if (spec.captureHost && expected.headers) {
    const h = expected.headers;
    if (h["X-Msh-Device-Name"]) entropy.host.hostname = h["X-Msh-Device-Name"];
    if (h["X-Msh-Version"]) entropy.host.appVersion = h["X-Msh-Version"];
    if (h["X-Msh-Device-Model"]) {
      const m = h["X-Msh-Device-Model"];
      entropy.host.platform = m.startsWith("macOS") ? "darwin" : m.startsWith("Windows") ? "win32" : "linux";
      entropy.host.arch = m.split(" ").pop();
    }
    if (h["X-PLATFORM"]) entropy.host.platform = h["X-PLATFORM"];
    if (h["X-PLATFORM-VERSION"]) entropy.host.nodeVersion = h["X-PLATFORM-VERSION"];
    if (h["X-CLIENT-VERSION"]) entropy.host.appVersion = h["X-CLIENT-VERSION"];
  }
  if (spec.captureTz && expected.headers?.["X-Mavis-Timezone-Offset"] !== undefined) {
    entropy.timezoneOffsetMinutes = -Number(expected.headers["X-Mavis-Timezone-Offset"]) / 60;
  }
  if (spec.captureProject && expected.body?.project) {
    // generateProjectId JS acak (adj-noun-uuid5): kunci bentuknya,
    // lalu normalisasi ke entropy tetap supaya regenerasi fixture
    // deterministik (tidak churn tiap run).
    if (!/^(useful|bright|swift|calm|bold)-(fuze|wave|spark|flow|core)-[0-9a-f]{5}$/.test(expected.body.project)) {
      throw new Error(`captureProject: bentuk projectId JS berubah: ${expected.body.project}`);
    }
    entropy.projectId = "bright-wave-abc12";
    expected.body.project = entropy.projectId;
  }
  if (spec.normalizeUuids) {
    const seen = [...new Set(expJson.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g) || [])];
    seen.forEach((u, i) => { expJson = expJson.split(u).join(UUIDS[i]); });
    expected = JSON.parse(expJson);
  }
  if (spec.normalizeNow) {
    expJson = JSON.stringify(expected)
      .replace(/kimi-\d+/g, `kimi-${NOW_MS}`)
      .replace(/(agent\/[^/"]+\/)\d+(\/)/g, `$1${NOW_MS}$2`);
    expected = JSON.parse(expJson);
  }
  out.push({
    name: spec.name,
    format: spec.format,
    ...(spec.fallback ? { fallback: true } : {}),
    input: {
      provider,
      model: spec.model,
      stream: spec.stream,
      urlIndex: spec.urlIndex || 0,
      config,
      credentials,
      body,
      capabilities: caps(provider, spec.model),
      bodyModelCapabilities: caps(provider, body?.model || spec.model),
      entropy,
    },
    expected,
  });
}

const counts = {};
for (const c of out) counts[c.format] = (counts[c.format] || 0) + 1;
// Escape karakter trim ECMAScript tak terlihat di fixture supaya
// hidden-content CI tetap bersih; JSON.parse mengembalikannya persis.
const goldenJson = JSON.stringify({ generatedFrom: "open-sse live JS executors", counts, cases: out }, null, 2)
  .replaceAll("\uFEFF", "\\uFEFF")
  .replaceAll("\u00A0", "\\u00A0");
writeFileSync(join(HERE, "golden.json"), goldenJson + "\n");
console.log("golden cases:", out.length, counts);
