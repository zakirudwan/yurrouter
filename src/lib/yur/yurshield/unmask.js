// YurShield Batch 1 — unmask respons non-streaming dan streaming.
//
// Kontrak:
// - `unmaskTextWithCtx(text, ctx)` menukar placeholder bernonce
//   `[YS:<nonce>:<TYPE>:<n>]` dengan nilai asli TANPA escape tambahan
//   (tidak double-escape untuk path Windows/backslash). Hanya placeholder
//   yang terdaftar di `ctx.map` yang ditukar; literal pengguna seperti
//   `[EMAIL_1]` atau `[YS:...]` dengan nonce lain dibiarkan apa adanya.
// - `createYurShieldUnmaskStream(ctx)` TransformStream SSE yang sadar event
//   dan sadar index: setiap channel (choice/index, Claude content block
//   index, Responses output/content index, reasoning summary, refusal,
//   function call arguments, custom tool call input) punya buffer tail-hold
//   sendiri agar placeholder yang terbelah antar-delta tidak hilang/tercampur.
//   Fragmen ditahan per channel, unmask hanya pada teks utuh, lalu
//   diserialisasi ulang sebagai JSON event (escape terjadi satu kali saja).

/** Escape JSON untuk nilai yang disisipkan ke string JSON mentah. */
function jsonEscape(s) {
  return JSON.stringify(s).slice(1, -1);
}

/**
 * Unmask teks biasa. Default TANPA escape JSON tambahan (aman untuk teks
 * biasa/backslash). `opts.jsonEscape: true` untuk teks yang isinya adalah
 * dokumen JSON-encoded (mis. arguments tool-call / input_json_delta).
 * @param {string} text
 * @param {{ map?: Map<string,string> }} ctx
 * @param {{ jsonEscape?: boolean }} [opts]
 */
export function unmaskTextWithCtx(text, ctx, opts = {}) {
  if (typeof text !== "string" || !text) return text;
  if (!ctx || !ctx.map || ctx.map.size === 0) return text;
  const escape = opts.jsonEscape === true;
  const entries = [...ctx.map.entries()].sort((a, b) => b[0].length - a[0].length);
  let out = text;
  for (const [ph, original] of entries) {
    if (out.includes(ph)) out = out.split(ph).join(escape ? jsonEscape(original) : original);
  }
  return out;
}

/**
 * Unmask string JSON mentah (mis. body respons non-streaming).
 * Parse → unmask semua string di dalamnya → serialisasi ulang.
 * String yang sendiri berupa dokumen JSON (arguments tool-call) di-parse
 * rekursif agar tetap JSON valid; string biasa tidak di-escape ganda.
 * Bila JSON rusak: fallback unmask tekstual dengan escape JSON.
 */
export function unmaskJsonTextWithCtx(rawJson, ctx) {
  if (typeof rawJson !== "string" || !rawJson) return rawJson;
  if (!ctx || !ctx.map || ctx.map.size === 0) return rawJson;
  let parsed;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    let out = rawJson;
    const entries = [...ctx.map.entries()].sort((a, b) => b[0].length - a[0].length);
    for (const [ph, original] of entries) {
      if (out.includes(ph)) out = out.split(ph).join(jsonEscape(original));
    }
    return out;
  }
  const walk = (v, keyName = "") => {
    if (typeof v === "string") {
      if (!v.includes("[YS:")) return v;
      // Field arguments/partial_json adalah dokumen JSON-encoded: escape replacement.
      const jsonEscapeValue = keyName === "arguments" || keyName === "partial_json";
      return unmaskTextWithCtx(v, ctx, { jsonEscape: jsonEscapeValue });
    }
    if (Array.isArray(v)) {
      for (let i = 0; i < v.length; i += 1) v[i] = walk(v[i], keyName);
      return v;
    }
    if (v && typeof v === "object") {
      for (const k of Object.keys(v)) v[k] = walk(v[k], k);
      return v;
    }
    return v;
  };
  const unmasked = walk(parsed);
  return JSON.stringify(unmasked);
}

function getByPath(obj, path) {
  let cur = obj;
  for (const key of path) {
    if (cur === null || cur === undefined) return undefined;
    cur = cur[key];
  }
  return cur;
}

function setByPath(obj, path, value) {
  if (!path || !path.length) return false;
  let cur = obj;
  for (let i = 0; i < path.length - 1; i += 1) {
    if (cur === null || cur === undefined) return false;
    cur = cur[path[i]];
  }
  if (cur === null || cur === undefined) return false;
  cur[path[path.length - 1]] = value;
  return true;
}

/**
 * TransformStream unmask SSE YurShield.
 * @param {{ map?: Map<string,string>, maxPlaceholderLen?: number }} ctx
 */
export function createYurShieldUnmaskStream(ctx) {
  const placeholders = ctx?.map ? [...ctx.map.keys()] : [];
  const maxPlaceholderLen =
    ctx?.maxPlaceholderLen ||
    placeholders.reduce((m, p) => Math.max(m, p.length), 0);
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();

  if (!placeholders.length) {
    return new TransformStream({
      transform(chunk, controller) {
        controller.enqueue(chunk);
      },
    });
  }

  const pendingByChannel = new Map();
  const lastTemplateByChannel = new Map();
  let eventBuf = "";
  let sawDone = false;

  const holdLen = (text) => {
    const max = Math.min(text.length, maxPlaceholderLen - 1);
    for (let len = max; len > 0; len -= 1) {
      const suffix = text.slice(text.length - len);
      for (const p of placeholders) {
        if (p.startsWith(suffix)) return len;
      }
    }
    return 0;
  };

  // Reset buffer channel bila ada teks lengkap (done/completed).
  const resetChannel = (channel) => {
    pendingByChannel.delete(channel);
  };

  const needsJsonEscape = (channel) =>
    /arguments|input_json|custom_tool_call_input/.test(channel);

  const unmaskDelta = (channel, content) => {
    if (typeof content !== "string" || !content) return content;
    const pending = pendingByChannel.get(channel) || "";
    const combined = pending + content;
    const unmasked = unmaskTextWithCtx(combined, ctx, {
      jsonEscape: needsJsonEscape(channel),
    });
    const hold = holdLen(unmasked);
    if (hold > 0) {
      pendingByChannel.set(channel, unmasked.slice(unmasked.length - hold));
      return unmasked.slice(0, unmasked.length - hold);
    }
    pendingByChannel.delete(channel);
    return unmasked;
  };

  const unmaskComplete = (channel, text) => {
    if (typeof text !== "string" || !text) return text;
    resetChannel(channel);
    return unmaskTextWithCtx(text, ctx, { jsonEscape: needsJsonEscape(channel) });
  };

  const processEventText = (eventText) => {
    const lines = eventText.split("\n");
    let changed = false;
    const outLines = [];
    for (const line of lines) {
      if (!line.startsWith("data:")) {
        outLines.push(line);
        continue;
      }
      const payload = line.slice(5).replace(/^ /, "");
      if (payload === "[DONE]") {
        sawDone = true;
        // Keluarkan sisa pending sebelum [DONE] supaya fragmen mentah tidak hilang.
        for (const [channel, pending] of [...pendingByChannel.entries()]) {
          pendingByChannel.delete(channel);
          const tpl = lastTemplateByChannel.get(channel);
          if (!pending || !tpl) continue;
          try {
            const parsed = JSON.parse(tpl.payload);
            if (setByPath(parsed, tpl.path, pending)) {
              outLines.push(`data: ${JSON.stringify(parsed)}`);
              changed = true;
            }
          } catch { /* template rusak: lewati */ }
        }
        outLines.push(line);
        continue;
      }
      let parsed;
      try {
        parsed = JSON.parse(payload);
      } catch {
        outLines.push(line);
        continue;
      }
      const touched = unmaskEventJson(parsed);
      if (!touched) {
        outLines.push(line);
        continue;
      }
      changed = true;
      outLines.push(`data: ${JSON.stringify(parsed)}`);
    }
    return changed ? outLines.join("\n") : eventText;
  };

  const unmaskEventJson = (obj) => {
    let touched = false;
    const deltaTemplates = new Map(); // channel -> path

    const applyDelta = (channel, holder, key, path) => {
      if (!holder || typeof holder[key] !== "string") return;
      const before = holder[key];
      const out = unmaskDelta(channel, before);
      if (out !== before) {
        holder[key] = out;
        touched = true;
        deltaTemplates.set(channel, path);
      }
    };
    const applyComplete = (channel, holder, key) => {
      if (!holder || typeof holder[key] !== "string") return;
      const before = holder[key];
      const out = unmaskComplete(channel, before);
      if (out !== before) {
        holder[key] = out;
        touched = true;
      }
    };

    const applyParts = (parts, basePath) => {
      if (!Array.isArray(parts)) return;
      for (let i = 0; i < parts.length; i += 1) {
        const part = parts[i];
        if (!part || typeof part !== "object") continue;
        const channel =
          part.type === "summary_text"
            ? "reasoning_summary"
            : part.type === "reasoning_text"
              ? "reasoning_text"
              : part.type === "refusal"
                ? "refusal"
                : "output_text";
        const path = basePath ? [...basePath, i] : null;
        if (typeof part.text === "string") {
          if (path) applyComplete(channel, part, "text");
          else {
            const out = unmaskComplete(channel, part.text);
            if (out !== part.text) { part.text = out; touched = true; }
          }
        }
        if (typeof part.refusal === "string") {
          const out = unmaskComplete("refusal", part.refusal);
          if (out !== part.refusal) { part.refusal = out; touched = true; }
        }
      }
    };

    const applyItem = (item) => {
      if (!item || typeof item !== "object") return;
      if (Array.isArray(item.content)) applyParts(item.content);
      else if (typeof item.content === "string") {
        const channel = item.type === "reasoning" ? "reasoning_text" : "output_text";
        const out = unmaskComplete(channel, item.content);
        if (out !== item.content) { item.content = out; touched = true; }
      }
      if (Array.isArray(item.summary)) applyParts(item.summary);
      if (typeof item.refusal === "string") {
        const out = unmaskComplete("refusal", item.refusal);
        if (out !== item.refusal) { item.refusal = out; touched = true; }
      }
      const suffix = item.id || item.call_id || item.item_id || "0";
      if (item.type === "function_call" && typeof item.arguments === "string") {
        const out = unmaskComplete(`function_call_arguments:${suffix}`, item.arguments);
        if (out !== item.arguments) { item.arguments = out; touched = true; }
      }
      if (item.type === "custom_tool_call" && typeof item.input === "string") {
        const out = unmaskComplete(`custom_tool_call_input:${suffix}`, item.input);
        if (out !== item.input) { item.input = out; touched = true; }
      }
    };

    // ── OpenAI Chat Completions ───────────────────────────────────────────
    if (Array.isArray(obj.choices)) {
      for (let ci = 0; ci < obj.choices.length; ci += 1) {
        const ch = obj.choices[ci];
        if (!ch || typeof ch !== "object") continue;
        const idx = typeof ch.index === "number" ? ch.index : ci;
        if (ch.delta && typeof ch.delta === "object") {
          const d = ch.delta;
          applyDelta(`choice:${idx}:content`, d, "content", ["choices", ci, "delta", "content"]);
          applyDelta(`choice:${idx}:reasoning`, d, "reasoning_content", ["choices", ci, "delta", "reasoning_content"]);
          applyDelta(`choice:${idx}:reasoning`, d, "reasoning", ["choices", ci, "delta", "reasoning"]);
          applyDelta(`choice:${idx}:refusal`, d, "refusal", ["choices", ci, "delta", "refusal"]);
          if (d.function_call && typeof d.function_call.arguments === "string") {
            applyDelta(
              `choice:${idx}:function_call:arguments`,
              d.function_call,
              "arguments",
              ["choices", ci, "delta", "function_call", "arguments"]
            );
          }
          if (Array.isArray(d.tool_calls)) {
            for (let ti = 0; ti < d.tool_calls.length; ti += 1) {
              const tc = d.tool_calls[ti];
              if (!tc || typeof tc !== "object") continue;
              const tidx = typeof tc.index === "number" ? tc.index : ti;
              if (tc.function && typeof tc.function.arguments === "string") {
                applyDelta(
                  `choice:${idx}:tool:${tidx}:arguments`,
                  tc.function,
                  "arguments",
                  ["choices", ci, "delta", "tool_calls", ti, "function", "arguments"]
                );
              }
            }
          }
        }
        if (ch.message && typeof ch.message === "object") {
          applyComplete(`choice:${idx}:content`, ch.message, "content");
          applyComplete(`choice:${idx}:reasoning`, ch.message, "reasoning_content");
          applyComplete(`choice:${idx}:refusal`, ch.message, "refusal");
        }
      }
    }

    // ── Claude Messages streaming ────────────────────────────────────────
    if (obj.delta && typeof obj.delta === "object") {
      const idx = typeof obj.index === "number" ? obj.index : 0;
      if (obj.delta.type === "input_json_delta" || typeof obj.delta.partial_json === "string") {
        applyDelta(`claude:${idx}:input_json`, obj.delta, "partial_json", ["delta", "partial_json"]);
      }
      if (typeof obj.delta.text === "string") {
        applyDelta(`claude:${idx}:text`, obj.delta, "text", ["delta", "text"]);
      }
      if (typeof obj.delta.thinking === "string") {
        applyDelta(`claude:${idx}:thinking`, obj.delta, "thinking", ["delta", "thinking"]);
      }
    }
    if (obj.content_block && typeof obj.content_block === "object") {
      const idx = typeof obj.index === "number" ? obj.index : 0;
      if (typeof obj.content_block.text === "string") {
        applyComplete(`claude:${idx}:text`, obj.content_block, "text");
      }
      if (typeof obj.content_block.thinking === "string") {
        applyComplete(`claude:${idx}:thinking`, obj.content_block, "thinking");
      }
    }

    // ── OpenAI Responses API ─────────────────────────────────────────────
    const type = typeof obj.type === "string" ? obj.type : "";
    if (type.startsWith("response.")) {
      if (obj.response && typeof obj.response === "object") {
        if (Array.isArray(obj.response.output)) {
          for (const item of obj.response.output) applyItem(item);
        }
        if (typeof obj.response.output_text === "string") {
          const out = unmaskComplete("output_text", obj.response.output_text);
          if (out !== obj.response.output_text) {
            obj.response.output_text = out;
            touched = true;
          }
        }
        if (typeof obj.response.refusal === "string") {
          const out = unmaskComplete("refusal", obj.response.refusal);
          if (out !== obj.response.refusal) {
            obj.response.refusal = out;
            touched = true;
          }
        }
      }
      if (obj.item) applyItem(obj.item);
      if (obj.part) applyParts([obj.part]);

      const itemIdx = obj.item_id || obj.output_index || 0;
      const contentIdx = obj.content_index || 0;
      const outTextChannel = `output_text:${itemIdx}:${contentIdx}`;
      const reasoningSummaryChannel = `reasoning_summary:${itemIdx}:${contentIdx}`;
      const reasoningTextChannel = `reasoning_text:${itemIdx}:${contentIdx}`;
      const refusalChannel = `refusal:${itemIdx}:${contentIdx}`;
      const fnArgsChannel = `function_call_arguments:${obj.item_id || obj.call_id || itemIdx}`;
      const customInputChannel = `custom_tool_call_input:${obj.item_id || obj.call_id || itemIdx}`;

      switch (type) {
        case "response.output_text.delta":
          applyDelta(outTextChannel, obj, "delta", ["delta"]);
          break;
        case "response.output_text.done":
          applyComplete(outTextChannel, obj, "text");
          break;
        case "response.reasoning_summary_text.delta":
          applyDelta(reasoningSummaryChannel, obj, "delta", ["delta"]);
          break;
        case "response.reasoning_summary_text.done":
          applyComplete(reasoningSummaryChannel, obj, "text");
          break;
        case "response.reasoning_text.delta":
          applyDelta(reasoningTextChannel, obj, "delta", ["delta"]);
          break;
        case "response.reasoning_text.done":
          applyComplete(reasoningTextChannel, obj, "text");
          break;
        case "response.refusal.delta":
          applyDelta(refusalChannel, obj, "delta", ["delta"]);
          break;
        case "response.refusal.done":
          applyComplete(refusalChannel, obj, "refusal");
          applyComplete(refusalChannel, obj, "text");
          break;
        case "response.function_call_arguments.delta":
          applyDelta(fnArgsChannel, obj, "delta", ["delta"]);
          break;
        case "response.function_call_arguments.done":
          applyComplete(fnArgsChannel, obj, "arguments");
          break;
        case "response.custom_tool_call_input.delta":
          applyDelta(customInputChannel, obj, "delta", ["delta"]);
          break;
        case "response.custom_tool_call_input.done":
          applyComplete(customInputChannel, obj, "input");
          break;
        default:
          if (typeof obj.delta === "string" && type.endsWith(".delta")) {
            applyDelta(outTextChannel, obj, "delta", ["delta"]);
          }
      }
    } else if (typeof obj.type === "string" && typeof obj.delta === "string" && obj.type.endsWith(".delta")) {
      // Event delta generik di luar namespace response.*
      applyDelta("output_text", obj, "delta", ["delta"]);
    }

    if (deltaTemplates.size > 0) {
      const payload = JSON.stringify(obj);
      for (const [channel, path] of deltaTemplates.entries()) {
        lastTemplateByChannel.set(channel, { payload, path });
      }
    }
    return touched;
  };

  return new TransformStream({
    transform(chunk, controller) {
      eventBuf += decoder.decode(chunk, { stream: true });
      let idx;
      while ((idx = eventBuf.indexOf("\n\n")) !== -1) {
        const eventText = eventBuf.slice(0, idx);
        eventBuf = eventBuf.slice(idx + 2);
        if (!eventText) continue;
        controller.enqueue(encoder.encode(`${processEventText(eventText)}\n\n`));
      }
    },
    flush(controller) {
      if (eventBuf) {
        const out = eventBuf.includes("data:")
          ? processEventText(eventBuf)
          : unmaskTextWithCtx(eventBuf, ctx);
        if (out) controller.enqueue(encoder.encode(out));
        eventBuf = "";
      }
      if (!sawDone) {
        for (const [channel, pending] of [...pendingByChannel.entries()]) {
          pendingByChannel.delete(channel);
          const tpl = lastTemplateByChannel.get(channel);
          if (!pending || !tpl) continue;
          try {
            const parsed = JSON.parse(tpl.payload);
            if (!setByPath(parsed, tpl.path, pending)) continue;
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(parsed)}\n\n`));
          } catch { /* template rusak: lewati */ }
        }
      }
    },
  });
}

export { getByPath, setByPath };

// ─── Dispatcher YurShield vs legacy PII ──────────────────────────────────
// Batch 3: jalur chat/streaming/error tidak boleh tahu modul mana yang
// membuat konteks. Konteks YurShield ditandai `__yurshield: true` oleh
// createYurShieldMaskContext; sisanya dianggap konteks legacy (map biasa)
// dan tetap memakai perilaku legacy apa adanya.
import {
  unmaskText as unmaskLegacyText,
  createPiiUnmaskStream,
} from "@/lib/yur/piiMasking.js";

/** Unmask teks biasa untuk konteks YurShield maupun legacy. */
export function unmaskTextForCtx(text, ctx, opts = {}) {
  if (!ctx || typeof text !== "string" || !text) return text;
  if (ctx.__yurshield === true) return unmaskTextWithCtx(text, ctx, opts);
  return unmaskLegacyText(text, ctx);
}

/** Unmask dokumen JSON untuk konteks YurShield maupun legacy. */
export function unmaskJsonTextForCtx(rawJson, ctx) {
  if (!ctx || typeof rawJson !== "string" || !rawJson) return rawJson;
  if (ctx.__yurshield === true) return unmaskJsonTextWithCtx(rawJson, ctx);
  return unmaskLegacyText(rawJson, ctx);
}

/** Stream unmask SSE untuk konteks YurShield maupun legacy. */
export function createUnmaskStreamForCtx(ctx) {
  if (ctx && ctx.__yurshield === true) return createYurShieldUnmaskStream(ctx);
  return createPiiUnmaskStream(ctx);
}

/**
 * Gabungkan beberapa konteks mask menjadi satu konteks unmask.
 * Konteks YurShield digabung (map/reverse/counts, nonce pertama dipertahankan);
 * konteks legacy tidak memiliki metadata nonce sehingga dikembalikan apa adanya
 * bila hanya ada legacy.
 */
export function mergeYurShieldMaskContexts(...ctxs) {
  const list = ctxs.filter(Boolean);
  if (!list.length) return null;
  const yurshield = list.filter((c) => c.__yurshield === true);
  if (!yurshield.length) return list[0];
  if (yurshield.length === 1) return yurshield[0];
  const first = yurshield[0];
  const merged = {
    __yurshield: true,
    nonce: first.nonce,
    map: new Map(),
    reverse: new Map(),
    counters: {},
    maxPlaceholderLen: 0,
    detectedTypes: [],
    detectedCounts: {},
    maskedCount: 0,
  };
  for (const ctx of yurshield) {
    for (const [ph, original] of ctx.map?.entries?.() || []) {
      if (!merged.map.has(ph)) merged.map.set(ph, original);
      if (!merged.reverse.has(original)) merged.reverse.set(original, ph);
      if (ph.length > merged.maxPlaceholderLen) merged.maxPlaceholderLen = ph.length;
    }
    for (const [type, count] of Object.entries(ctx.detectedCounts || {})) {
      if (!merged.detectedCounts[type]) {
        merged.detectedCounts[type] = 0;
        merged.detectedTypes.push(type);
      }
      merged.detectedCounts[type] += count;
    }
    merged.maskedCount += ctx.maskedCount || 0;
    for (const [type, count] of Object.entries(ctx.counters || {})) {
      merged.counters[type] = Math.max(merged.counters[type] || 0, count);
    }
  }
  return merged;
}
