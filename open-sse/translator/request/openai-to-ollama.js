import { register } from "../index.js";
import { FORMATS } from "../formats.js";
import { parseDataUri } from "../concerns/image.js";
import { safeParseJSON } from "../concerns/json.js";
import { ROLE, OPENAI_BLOCK } from "../schema/index.js";

/**
 * Convert OpenAI request to Ollama format
 *
 * Ollama expects:
 * - model: string
 * - messages: Array<{role: string, content: string, images?: string[] }>
 * - stream: boolean
 * - options?: {temperature?: number, top_p?: number, top_k?: number,
 *   seed?: number, stop?: string[], num_predict?: number}
 *   (Ollama /api/chat options — every sampling param the client sends must
 *   reach `options`; dropping one silently leaves the model running on its
 *   own defaults while the client believes it set the value.)
 *
 * Key differences from OpenAI:
 * - Content must be string, not array
 * - Multimodal images should be mapped to `message.images[]` (raw base64, no data: prefix)
 * - tool role maps to tool (Ollama supports tool messages)
 */
export function openaiToOllamaRequest(model, body, stream) {
  const result = {
    model: model,
    messages: normalizeMessages(body.messages),
    stream: stream
  };

  // Sampling params — validated, never forwarded raw: Ollama answers 400
  // for a string seed, a float/negative top_k, a 0/negative num_predict,
  // or a non-string stop entry. Invalid values are dropped (model default
  // applies) rather than passed through.
  setOption(result, "temperature", toFiniteNumber(body.temperature));
  setOption(result, "top_p", toFiniteNumber(body.top_p));
  setOption(result, "top_k", toNonNegativeInt(body.top_k));
  setOption(result, "seed", toSeedInt(body.seed));

  // Max tokens (Ollama uses num_predict; must be a positive integer).
  const maxTokens = body.max_tokens !== undefined
    ? toPositiveInt(body.max_tokens)
    : toPositiveInt(body.max_completion_tokens);
  setOption(result, "num_predict", maxTokens);

  // Stop sequences (Ollama options.stop is an array of non-empty strings;
  // OpenAI accepts a string or an array).
  const stop = normalizeStop(body.stop);
  if (stop !== undefined) {
    result.options = result.options || {};
    result.options.stop = stop;
  }

  // Penalties — Ollama options support both (llama.cpp penalty params),
  // so they are forwarded when finite instead of silently dropped.
  setOption(result, "presence_penalty", toFiniteNumber(body.presence_penalty));
  setOption(result, "frequency_penalty", toFiniteNumber(body.frequency_penalty));

  // logit_bias has no Ollama equivalent — log the rejection, don't drop silently.
  if (body.logit_bias !== undefined) {
    console.warn("[ollama] logit_bias is not supported by Ollama and was dropped");
  }

  // response_format → Ollama top-level `format` ("json" or a JSON schema).
  const format = mapResponseFormat(body.response_format);
  if (format !== undefined) result.format = format;

  // Tools (Ollama supports tools in OpenAI format)
  if (body.tools && Array.isArray(body.tools)) {
    result.tools = body.tools;
  }

  // Tool choice
  if (body.tool_choice) {
    result.tool_choice = body.tool_choice;
  }

  return result;
}

/**
 * Sampling-param validation helpers. OpenAI clients occasionally send
 * these as strings, floats, or out-of-range values; Ollama rejects those
 * with 400. Numeric strings are coerced ("42" -> 42); anything that is
 * not a finite number after coercion yields undefined (dropped).
 */
function toFiniteNumber(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

function toPositiveInt(v) {
  const n = toFiniteNumber(v);
  if (n === undefined) return undefined;
  const i = Math.trunc(n);
  return i >= 1 ? i : undefined;
}

function toNonNegativeInt(v) {
  const n = toFiniteNumber(v);
  if (n === undefined) return undefined;
  const i = Math.trunc(n);
  return i >= 0 ? i : undefined;
}

function toSeedInt(v) {
  const n = toFiniteNumber(v);
  return n === undefined ? undefined : Math.trunc(n);
}

function setOption(result, key, value) {
  if (value === undefined) return;
  result.options = result.options || {};
  result.options[key] = value;
}

// Stop: keep only non-empty strings; undefined when nothing usable remains.
function normalizeStop(stop) {
  if (stop === undefined) return undefined;
  const list = Array.isArray(stop) ? stop : [stop];
  const kept = list.filter((s) => typeof s === "string" && s.length > 0);
  return kept.length > 0 ? kept : undefined;
}

// OpenAI response_format -> Ollama top-level `format`.
// - { type: "json_object" } -> "json"
// - { type: "json_schema", json_schema: { schema } } -> the schema object
// - { type: "text" } -> default, nothing to send
// - anything else -> warn + drop (no Ollama equivalent).
function mapResponseFormat(rf) {
  if (rf === undefined || rf === null) return undefined;
  const type = typeof rf === "string" ? rf : rf.type;
  if (type === "text") return undefined;
  if (type === "json_object") return "json";
  if (type === "json_schema") {
    const js = rf.json_schema;
    if (!js) {
      console.warn("[ollama] response_format json_schema without a schema was dropped");
      return undefined;
    }
    return js.schema || js;
  }
  console.warn(`[ollama] response_format type "${type}" is not supported by Ollama and was dropped`);
  return undefined;
}

/**
 * Normalize messages to Ollama format
 * - Content must be string
 * - tool messages: convert tool_call_id to tool_name
 * - assistant messages: keep tool_calls as-is
 */
function normalizeMessages(messages) {
  if (!Array.isArray(messages)) return messages;

  const result = [];
  const toolCallMap = new Map(); // Map tool_call_id -> tool_name

  // First pass: build tool_call_id -> tool_name map from assistant messages
  for (const msg of messages) {
    if (msg.role === ROLE.ASSISTANT && msg.tool_calls) {
      for (const tc of msg.tool_calls) {
        if (tc.id && tc.function?.name) {
          toolCallMap.set(tc.id, tc.function.name);
        }
      }
    }
  }

  // Second pass: convert messages
  for (const msg of messages) {
    // Handle tool result messages (OpenAI format -> Ollama format)
    if (msg.role === ROLE.TOOL) {
      const toolResult = normalizeContent(msg.content);
      if (!toolResult) continue;

      // Get tool_name from map or use msg.name as fallback
      const toolName = toolCallMap.get(msg.tool_call_id) || msg.name || "unknown_tool";

      result.push({
        role: ROLE.TOOL,
        tool_name: toolName,
        content: toolResult
      });
      continue;
    }

    // Handle assistant messages with tool_calls
    if (msg.role === ROLE.ASSISTANT && msg.tool_calls) {
      const content = normalizeContent(msg.content) || "";
      
      // Convert OpenAI tool_calls format to Ollama format
      const ollamaToolCalls = msg.tool_calls.map(tc => ({
        type: OPENAI_BLOCK.FUNCTION,
        function: {
          index: tc.index || 0,
          name: tc.function?.name || "",
          arguments: typeof tc.function?.arguments === "string" 
            ? safeParseJSON(tc.function.arguments || "{}", {})
            : tc.function?.arguments || {}
        }
      }));

      result.push({
        role: ROLE.ASSISTANT,
        content: content,
        tool_calls: ollamaToolCalls
      });
      continue;
    }

    // Normal messages
    const role = msg.role;
    const content = normalizeContent(msg.content);
    const images = extractImagesFromContent(msg.content);

    // Skip empty messages (except assistant)
    if (!content && role !== ROLE.ASSISTANT) continue;

    const out = {
      role: role,
      content: content
    };

    if (images.length > 0) {
      out.images = images;
    }

    result.push(out);
  }

  return result;
}

/**
 * Normalize content to string
 * Ollama only accepts string content
 */
function normalizeContent(content) {
  if (typeof content === "string") {
    return content;
  }

  if (Array.isArray(content)) {
    // Extract text from content array
    const textParts = content
      .filter(block => block && block.type === OPENAI_BLOCK.TEXT && block.text)
      .map(block => block.text);

    return textParts.join("\n") || "";
  }

  return "";
}

/**
 * Extract base64 images from OpenAI multimodal content blocks.
 * OpenAI image block format:
 *   { type: "image_url", image_url: { url: "data:image/png;base64,..." } }
 * Ollama expects raw base64 strings in message.images[].
 */
function extractImagesFromContent(content) {
  if (!Array.isArray(content)) return [];

  const images = [];

  for (const block of content) {
    if (!block || block.type !== OPENAI_BLOCK.IMAGE_URL) continue;

    const url = typeof block.image_url === "string" ? block.image_url : block.image_url?.url;
    if (typeof url !== "string" || !url) continue;

    const parsed = parseDataUri(url);
    if (!parsed) continue;

    images.push(parsed.base64);
  }

  return images;
}

// Register translator
register(FORMATS.OPENAI, FORMATS.OLLAMA, openaiToOllamaRequest, null);
