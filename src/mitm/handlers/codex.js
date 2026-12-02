const { err } = require("../logger");
const { fetchRouter, pipeSSE } = require("./base");

// Fase 3: handler Codex (chatgpt.com / api.chatgpt.com), pola dari
// 9RouterX internal/mitm/handlers/codex.go (MIT). TIDAK menyala sendiri:
// getToolForHost hanya mengembalikan "codex" bila YUR_FEATURE_MITM=1
// (flag `mitm` default OFF), dan host Codex sengaja TIDAK dimasukkan ke
// TOOL_HOSTS (DNS) — lihat src/shared/constants/mitmToolHosts.js.

const MAX_BODY_BYTES = 10 * 1024 * 1024; // batas body 10 MiB ala 9RouterX

function resolveRouterPath(reqUrl) {
  const url = String(reqUrl || "");
  if (url.includes("/responses")) return "/v1/responses";
  if (url.includes("/chat/completions")) return "/v1/chat/completions";
  return "/v1/responses"; // Codex bicara Responses API
}

/** Body forward: model diganti mappedModel bila ada alias, selain itu utuh. */
function buildForwardBody(bodyBuffer, mappedModel) {
  const body = JSON.parse(bodyBuffer.toString());
  if (mappedModel) body.model = mappedModel;
  return body;
}

async function intercept(req, res, bodyBuffer, mappedModel) {
  try {
    if (bodyBuffer && bodyBuffer.length > MAX_BODY_BYTES) {
      res.writeHead(413, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "MITM body exceeds 10 MiB", type: "mitm_error" } }));
      return;
    }
    const body = buildForwardBody(bodyBuffer, mappedModel);
    const routerRes = await fetchRouter(body, resolveRouterPath(req.url), req.headers);
    await pipeSSE(routerRes, res);
  } catch (error) {
    err(`[codex] ${error.message}`);
    if (!res.headersSent) res.writeHead(500, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { message: error.message, type: "mitm_error" } }));
  }
}

module.exports = { intercept, resolveRouterPath, buildForwardBody, MAX_BODY_BYTES };
