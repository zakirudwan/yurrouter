const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { DATA_DIR } = require("./paths");
const { LOG_BLACKLIST_URL_PARTS } = require("./config");

function time() {
  return new Date().toLocaleTimeString("en-US", { hour12: false });
}

const log = (msg) => console.log(`[${time()}] [MITM] ${msg}`);
const err = (msg) => console.error(`[${time()}] ❌ [MITM] ${msg}`);

const DUMP_DIR = path.join(DATA_DIR, "logs", "mitm");
if (!fs.existsSync(DUMP_DIR)) fs.mkdirSync(DUMP_DIR, { recursive: true });

// Clear all files inside DUMP_DIR (called on MITM server start to avoid unbounded growth)
function clearDumpDir() {
  try {
    if (!fs.existsSync(DUMP_DIR)) return;
    for (const f of fs.readdirSync(DUMP_DIR)) {
      try { fs.rmSync(path.join(DUMP_DIR, f), { recursive: true, force: true }); } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
}

const EMPTY_BODY_RE = /^\s*(\{\s*\}|\[\s*\]|null)?\s*$/;

function slugify(s, max = 80) {
  return String(s).replace(/[^a-zA-Z0-9]/g, "_").substring(0, max);
}

function isBlacklisted(url) {
  if (!url) return false;
  return LOG_BLACKLIST_URL_PARTS.some(part => url.includes(part));
}

// Decode body buffer based on content-encoding header
const MAX_DECODED_BODY = 32 * 1024 * 1024;
const MAX_TEE_BYTES = 8 * 1024 * 1024;
function decodeBody(buf, encoding, maxOutputLength = MAX_DECODED_BODY) {
  if (!buf || buf.length === 0) return buf;
  try {
    const enc = (encoding || "").toLowerCase();
    const opts = maxOutputLength ? { maxOutputLength } : undefined;
    if (enc.includes("gzip")) return zlib.gunzipSync(buf, opts);
    if (enc.includes("br")) return zlib.brotliDecompressSync(buf, opts);
    if (enc.includes("deflate")) return zlib.inflateSync(buf, opts);
  } catch { /* return raw on failure */ }
  return buf;
}

// Save raw request: method + url + headers + body
function dumpRequest(req, bodyBuffer, tag = "raw") {
  if (isBlacklisted(req.url)) return null;
  try {
    const ts = new Date().toISOString().replace(/[:.]/g, "-");
    const slug = slugify((req.headers.host || "") + req.url);
    const file = path.join(DUMP_DIR, `${ts}_${tag}_${slug}.req.json`);
    let parsed = null;
    try { parsed = JSON.parse(bodyBuffer.toString()); } catch { /* not JSON */ }
    fs.writeFileSync(file, JSON.stringify({
      method: req.method,
      url: req.url,
      host: req.headers.host,
      headers: req.headers,
      body: parsed ?? bodyBuffer.toString("utf8")
    }, null, 2));
    return file;
  } catch { return null; }
}

// Buffer-based response dumper — collects chunks then decodes + writes once on end()
// Trade-off: holds response in RAM, but enables gzip/br decoding for readable output.
function createResponseDumper(req, tag = "raw") {
  if (isBlacklisted(req.url)) return null;
  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  const slug = slugify((req.headers.host || "") + req.url);
  const file = path.join(DUMP_DIR, `${ts}_${tag}_${slug}.res.txt`);
  let status = 0;
  let headers = {};
  const chunks = [];
  let teeBytes = 0;
  return {
    writeHeader: (s, h) => { status = s; headers = h || {}; },
    writeChunk: (chunk) => {
      if (chunk == null || teeBytes >= MAX_TEE_BYTES) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      teeBytes += buf.length;
      chunks.push(buf.subarray(0, Math.max(0, MAX_TEE_BYTES - (teeBytes - buf.length))));
    },
    end: () => {
      try {
        const raw = Buffer.concat(chunks);
        const enc = headers["content-encoding"] || headers["Content-Encoding"];
        const decoded = decodeBody(raw, enc);
        const text = decoded.toString("utf8");
        // Skip empty / trivially-empty bodies
        if (EMPTY_BODY_RE.test(text)) return;
        // Strip content-encoding since body is now decoded
        const cleanHeaders = { ...headers };
        delete cleanHeaders["content-encoding"];
        delete cleanHeaders["Content-Encoding"];
        const out = `STATUS: ${status}\nHEADERS: ${JSON.stringify(cleanHeaders, null, 2)}\n---BODY---\n${text}`;
        fs.writeFileSync(file, out);
      } catch { /* ignore */ }
    },
    file
  };
}

// n9router v0.4.70: decode compressed request body once (agy sends gzip) so
// model extraction / RTK / project rewrite see plain JSON. Fail-open: on any
// decode failure or oversized output, return original buffer+headers untouched.
function decodeRequestBody(headers, buf) {
  const enc = String(headers?.["content-encoding"] || "").toLowerCase();
  if (!buf?.length || !/(gzip|br|deflate)/.test(enc)) return { headers, bodyBuffer: buf };
  const decoded = decodeBody(buf, enc, MAX_DECODED_BODY);
  if (decoded === buf || decoded.length > MAX_DECODED_BODY) return { headers, bodyBuffer: buf };
  const next = { ...headers };
  delete next["content-encoding"];
  delete next["transfer-encoding"];
  next["content-length"] = String(decoded.length);
  return { headers: next, bodyBuffer: decoded };
}

module.exports = { log, err, dumpRequest, createResponseDumper, clearDumpDir, decodeRequestBody, MAX_DECODED_BODY, MAX_TEE_BYTES };
