const { err } = require("../logger");
const { fetchRouter, pipeSSE } = require("./base");

/**
 * Cursor MITM handler.
 *
 * JUJUR: Cursor asli bicara protobuf biner (BidiAppend/RunSSE) — itu BELUM
 * bisa diterjemahkan di sini dan tetap dijawab 501 seperti sebelumnya.
 * Yang ditambah Fase 3 (pola 9RouterX handlers/cursor.go): body JSON
 * berbentuk OpenAI (punya `model`) diteruskan ke /v1/chat/completions
 * dengan model hasil mapping. Host ekstra api.cursor.com/api2.cursor.com
 * hanya dirutekan bila flag `mitm` menyala (config.js); host lama
 * api2.cursor.sh perilakunya sama kecuali body JSON sekarang diteruskan
 * alih-alih 501.
 */
function parseJsonBody(bodyBuffer) {
  try {
    const body = JSON.parse(bodyBuffer.toString());
    return body && typeof body === "object" && typeof body.model === "string" ? body : null;
  } catch {
    return null; // protobuf biner / bukan JSON
  }
}

async function intercept(req, res, bodyBuffer, mappedModel) {
  const body = bodyBuffer ? parseJsonBody(bodyBuffer) : null;
  if (!body) {
    res.writeHead(501, { "Content-Type": "application/json" });
    res.end(JSON.stringify({
      error: {
        message: "Cursor MITM: binary protobuf protocol is not supported yet (JSON bodies only).",
        type: "not_implemented",
      },
    }));
    return;
  }
  try {
    if (mappedModel) body.model = mappedModel;
    const routerRes = await fetchRouter(body, "/v1/chat/completions", req.headers);
    await pipeSSE(routerRes, res);
  } catch (error) {
    err(`[cursor] ${error.message}`);
    if (!res.headersSent) res.writeHead(500, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { message: error.message, type: "mitm_error" } }));
  }
}

module.exports = { intercept, parseJsonBody };
