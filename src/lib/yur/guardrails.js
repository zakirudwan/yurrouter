// YurRouter Fase 3 (kandidat 16) — guardrails validasi JSON-schema
// inbound/outbound, diadaptasi dari sistem guardrails 9RouterX
// (internal/guardrails/json_schema.go, MIT — atribusi di NOTICE).
//
// Validator subset JSON Schema ditulis sendiri, TANPA dependensi baru:
// type (tunggal / array), enum, const, properties, required,
// additionalProperties, items, min/maxItems, min/maxLength, pattern,
// minimum/maximum (+exclusive), multipleOf, allOf/anyOf/oneOf/not.
// $ref / format TIDAK didukung — schema yang memakainya ditolak saat
// parse supaya tidak jadi detector yang diam-diam dilewati.
//
// PII masking + SSRF guard sudah ada di YurRouter (piiMasking.js,
// webhook) dan tidak diduplikasi di sini. Gerbang: flag "guardrails"
// (default OFF) — checkInbound/checkOutbound lolos-skip selama flag
// mati. Ter-wire Fase 4 lewat chatPipeline.js (per combo,
// mode shadow/enforce).

import { isEnabled } from "./featureFlags.js";

export const GUARDRAILS_FLAG = "guardrails";

export function isGuardrailsEnabled(opts = {}) {
  return isEnabled(GUARDRAILS_FLAG, opts);
}

const KNOWN_TYPES = new Set(["object", "array", "string", "number", "integer", "boolean", "null"]);
const MAX_DEPTH = 32;
const MAX_ERRORS = 50;

function typeOf(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return typeof value;
}

function matchesType(expected, value) {
  if (expected === "number") return typeof value === "number" && Number.isFinite(value);
  if (expected === "integer") return typeof value === "number" && Number.isInteger(value);
  return typeOf(value) === expected;
}

/**
 * Periksa schema itu sendiri. Mengembalikan { ok, schema, errors } —
 * schema boleh object atau string JSON. Schema invalid harus gagal di
 * sini (saat disimpan), bukan diam-diam dilewati saat runtime.
 */
export function parseJsonSchema(schemaOrString) {
  let schema = schemaOrString;
  if (typeof schemaOrString === "string") {
    try {
      schema = JSON.parse(schemaOrString);
    } catch (err) {
      return { ok: false, schema: null, errors: [`schema bukan JSON valid: ${err.message}`] };
    }
  }
  const errors = [];
  checkSchemaNode(schema, "$", errors, 0);
  return errors.length
    ? { ok: false, schema: null, errors }
    : { ok: true, schema, errors: [] };
}

function checkSchemaNode(node, path, errors, depth) {
  if (errors.length >= MAX_ERRORS) return;
  if (depth > MAX_DEPTH) {
    errors.push(`${path}: schema terlalu dalam (>${MAX_DEPTH})`);
    return;
  }
  if (!node || typeof node !== "object" || Array.isArray(node)) {
    errors.push(`${path}: schema harus object`);
    return;
  }
  if ("$ref" in node) errors.push(`${path}: $ref tidak didukung`);
  if ("format" in node) errors.push(`${path}: format tidak didukung`);
  if (node.type !== undefined) {
    const types = Array.isArray(node.type) ? node.type : [node.type];
    for (const t of types) {
      if (!KNOWN_TYPES.has(t)) errors.push(`${path}: type tidak dikenal "${t}"`);
    }
  }
  if (node.required !== undefined
    && (!Array.isArray(node.required) || node.required.some((r) => typeof r !== "string"))) {
    errors.push(`${path}: required harus array string`);
  }
  if (node.properties !== undefined) {
    if (!node.properties || typeof node.properties !== "object" || Array.isArray(node.properties)) {
      errors.push(`${path}: properties harus object`);
    } else {
      for (const [name, child] of Object.entries(node.properties)) {
        checkSchemaNode(child, `${path}.properties.${name}`, errors, depth + 1);
      }
    }
  }
  if (node.items !== undefined) checkSchemaNode(node.items, `${path}.items`, errors, depth + 1);
  if (node.additionalProperties !== undefined
    && typeof node.additionalProperties !== "boolean") {
    checkSchemaNode(node.additionalProperties, `${path}.additionalProperties`, errors, depth + 1);
  }
  for (const key of ["allOf", "anyOf", "oneOf"]) {
    if (node[key] !== undefined) {
      if (!Array.isArray(node[key]) || node[key].length === 0) {
        errors.push(`${path}: ${key} harus array schema tidak kosong`);
      } else {
        node[key].forEach((child, i) => checkSchemaNode(child, `${path}.${key}[${i}]`, errors, depth + 1));
      }
    }
  }
  if (node.not !== undefined) checkSchemaNode(node.not, `${path}.not`, errors, depth + 1);
  if (node.pattern !== undefined) {
    try {
      // eslint-disable-next-line no-new
      new RegExp(node.pattern);
    } catch {
      errors.push(`${path}: pattern bukan regex valid`);
    }
  }
  if (node.enum !== undefined && (!Array.isArray(node.enum) || node.enum.length === 0)) {
    errors.push(`${path}: enum harus array tidak kosong`);
  }
}

/**
 * Validasi nilai terhadap schema (murni, tanpa gerbang flag).
 * Mengembalikan { valid, errors: [{ path, message }] }.
 */
export function validateJsonSchema(schema, value) {
  const parsed = parseJsonSchema(schema);
  if (!parsed.ok) {
    return {
      valid: false,
      errors: parsed.errors.map((message) => ({ path: "$", message })),
    };
  }
  const errors = [];
  validateNode(parsed.schema, value, "$", errors, 0);
  return { valid: errors.length === 0, errors };
}

function pushError(errors, path, message) {
  if (errors.length < MAX_ERRORS) errors.push({ path, message });
}

function validateNode(node, value, path, errors, depth) {
  if (errors.length >= MAX_ERRORS) return;
  if (depth > MAX_DEPTH) {
    pushError(errors, path, "nilai terlalu dalam untuk divalidasi");
    return;
  }
  if (node.const !== undefined && JSON.stringify(value) !== JSON.stringify(node.const)) {
    pushError(errors, path, `harus sama dengan ${JSON.stringify(node.const)}`);
    return;
  }
  if (Array.isArray(node.enum)
    && !node.enum.some((e) => JSON.stringify(e) === JSON.stringify(value))) {
    pushError(errors, path, `harus salah satu dari ${JSON.stringify(node.enum)}`);
    return;
  }
  if (node.type !== undefined) {
    const types = Array.isArray(node.type) ? node.type : [node.type];
    if (!types.some((t) => matchesType(t, value))) {
      pushError(errors, path, `expected ${types.join("|")}, dapat ${typeOf(value)}`);
      return; // tipe salah: pemeriksaan lanjutan tidak bermakna
    }
  }

  if (typeof value === "string") {
    if (Number.isFinite(node.minLength) && value.length < node.minLength) {
      pushError(errors, path, `panjang < minLength ${node.minLength}`);
    }
    if (Number.isFinite(node.maxLength) && value.length > node.maxLength) {
      pushError(errors, path, `panjang > maxLength ${node.maxLength}`);
    }
    if (node.pattern !== undefined && !new RegExp(node.pattern).test(value)) {
      pushError(errors, path, `tidak cocok pattern ${node.pattern}`);
    }
  }

  if (typeof value === "number") {
    if (Number.isFinite(node.minimum) && value < node.minimum) {
      pushError(errors, path, `< minimum ${node.minimum}`);
    }
    if (Number.isFinite(node.maximum) && value > node.maximum) {
      pushError(errors, path, `> maximum ${node.maximum}`);
    }
    if (Number.isFinite(node.exclusiveMinimum) && value <= node.exclusiveMinimum) {
      pushError(errors, path, `<= exclusiveMinimum ${node.exclusiveMinimum}`);
    }
    if (Number.isFinite(node.exclusiveMaximum) && value >= node.exclusiveMaximum) {
      pushError(errors, path, `>= exclusiveMaximum ${node.exclusiveMaximum}`);
    }
    if (Number.isFinite(node.multipleOf) && node.multipleOf !== 0) {
      const q = value / node.multipleOf;
      if (Math.abs(q - Math.round(q)) > 1e-9) {
        pushError(errors, path, `bukan kelipatan ${node.multipleOf}`);
      }
    }
  }

  if (Array.isArray(value)) {
    if (Number.isFinite(node.minItems) && value.length < node.minItems) {
      pushError(errors, path, `item < minItems ${node.minItems}`);
    }
    if (Number.isFinite(node.maxItems) && value.length > node.maxItems) {
      pushError(errors, path, `item > maxItems ${node.maxItems}`);
    }
    if (node.items) {
      value.forEach((item, i) => validateNode(node.items, item, `${path}[${i}]`, errors, depth + 1));
    }
  }

  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const req of node.required || []) {
      if (!(req in value)) pushError(errors, path, `missing required property "${req}"`);
    }
    const props = node.properties || {};
    for (const [name, child] of Object.entries(props)) {
      if (name in value) validateNode(child, value[name], `${path}.${name}`, errors, depth + 1);
    }
    if (node.additionalProperties !== undefined) {
      for (const name of Object.keys(value)) {
        if (name in props) continue;
        if (node.additionalProperties === false) {
          pushError(errors, `${path}.${name}`, "additional property tidak diizinkan");
        } else if (typeof node.additionalProperties === "object") {
          validateNode(node.additionalProperties, value[name], `${path}.${name}`, errors, depth + 1);
        }
      }
    }
  }

  if (Array.isArray(node.allOf)) {
    for (const child of node.allOf) validateNode(child, value, path, errors, depth + 1);
  }
  if (Array.isArray(node.anyOf)) {
    const ok = node.anyOf.some((child) => {
      const sub = [];
      validateNode(child, value, path, sub, depth + 1);
      return sub.length === 0;
    });
    if (!ok) pushError(errors, path, "tidak cocok anyOf mana pun");
  }
  if (Array.isArray(node.oneOf)) {
    const matches = node.oneOf.filter((child) => {
      const sub = [];
      validateNode(child, value, path, sub, depth + 1);
      return sub.length === 0;
    }).length;
    if (matches !== 1) pushError(errors, path, `oneOf cocok ${matches}, harus tepat 1`);
  }
  if (node.not) {
    const sub = [];
    validateNode(node.not, value, path, sub, depth + 1);
    if (sub.length === 0) pushError(errors, path, "cocok schema not");
  }
}

// ─── Titik masuk digerbang flag ──────────────────────────────────────────

function resolveEnabled(opts) {
  if (typeof opts.enabled === "function") return opts.enabled;
  if (opts.enabled !== undefined) return () => Boolean(opts.enabled);
  return () => isGuardrailsEnabled(opts.flagOpts || {});
}

// Teks jawaban yang divalidasi untuk target "content":
// Chat Completions `choices[0].message.content`, lalu Responses API
// `output[]` (content string atau part output_text/text) dan
// `output_text` top-level (bila ada). Mengembalikan { text, path }.
function extractOutboundContent(responseBody) {
  const chat = responseBody?.choices?.[0]?.message?.content;
  if (typeof chat === "string") return { text: chat, path: "$.choices[0].message.content" };
  if (responseBody && typeof responseBody === "object" && Array.isArray(responseBody.output)) {
    for (let i = 0; i < responseBody.output.length; i += 1) {
      const item = responseBody.output[i];
      if (!item || typeof item !== "object") continue;
      if (typeof item.content === "string") return { text: item.content, path: `$.output[${i}].content` };
      if (Array.isArray(item.content)) {
        for (let j = 0; j < item.content.length; j += 1) {
          const part = item.content[j];
          if (!part || typeof part !== "object") continue;
          if ((part.type === "output_text" || part.type === "text") && typeof part.text === "string") {
            return { text: part.text, path: `$.output[${i}].content[${j}].text` };
          }
        }
      }
    }
  }
  if (typeof responseBody?.output_text === "string") return { text: responseBody.output_text, path: "$.output_text" };
  return null;
}

/**
 * Guardrails per kebijakan: schema inbound (request) + outbound
 * (response). Flag mati → semua lolos dengan skipped:true.
 * checkOutbound dengan target "content" memvalidasi JSON di dalam teks
 * jawaban: choices[0].message.content (Chat Completions) atau
 * output[].content[].text / output_text (Responses API); default "body"
 * memvalidasi body respons apa adanya. Streaming tidak divalidasi di
 * sini — byte sudah terlanjur terkirim sebelum jawaban utuh ada.
 */
export function createGuardrails(opts = {}) {
  const enabled = resolveEnabled(opts);
  const inboundSchema = opts.inboundSchema ?? null;
  const outboundSchema = opts.outboundSchema ?? null;

  function checkInbound(body, schema = inboundSchema) {
    if (!enabled() || !schema) return { valid: true, skipped: true, errors: [] };
    const result = validateJsonSchema(schema, body);
    return { ...result, skipped: false, direction: "inbound" };
  }

  function checkOutbound(responseBody, { schema = outboundSchema, target = "body" } = {}) {
    if (!enabled() || !schema) return { valid: true, skipped: true, errors: [] };
    let value = responseBody;
    if (target === "content") {
      const extracted = extractOutboundContent(responseBody);
      if (!extracted) {
        const path = Array.isArray(responseBody?.output)
          ? "$.output[0].content[0].text"
          : "$.choices[0].message.content";
        return {
          valid: false, skipped: false, direction: "outbound",
          errors: [{ path, message: "content tidak ada / bukan string" }],
        };
      }
      try {
        value = JSON.parse(extracted.text);
      } catch {
        return {
          valid: false, skipped: false, direction: "outbound",
          errors: [{ path: extracted.path, message: "content bukan JSON valid" }],
        };
      }
    }
    const result = validateJsonSchema(schema, value);
    return { ...result, skipped: false, direction: "outbound" };
  }

  return { checkInbound, checkOutbound };
}

/** Validasi inbound sekali pakai, digerbang flag guardrails. */
export function validateInbound(body, schema, opts = {}) {
  return createGuardrails({ ...opts, inboundSchema: schema }).checkInbound(body);
}

/** Validasi outbound sekali pakai, digerbang flag guardrails. */
export function validateOutbound(responseBody, schema, opts = {}) {
  return createGuardrails({ ...opts, outboundSchema: schema })
    .checkOutbound(responseBody, opts);
}
