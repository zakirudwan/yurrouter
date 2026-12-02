import { OPENAI_BLOCK } from "../schema/index.js";

// Client billing metadata must not become cached system instructions.
export function stripAnthropicBillingHeader(text) {
  if (typeof text !== "string") return "";
  return text.replace(/^x-anthropic-billing-header:[^\n]*(?:\r?\n)?/i, "");
}

// Collapse an OpenAI content-part array: text-only parts become a plain string
// (some OpenAI-compatible providers reject array content), otherwise the array
// is returned as-is. Cache-aware targets retain marked blocks.
export function collapseTextParts(parts, opts = {}) {
  const textOnly = parts.length > 0 && parts.every((p) => p.type === OPENAI_BLOCK.TEXT);
  if (!textOnly) return parts;
  if (opts.preserveCacheControl && parts.some((p) => p.cache_control)) return parts;
  return parts.map((p) => p.text).join("\n");
}
