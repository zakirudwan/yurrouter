// YurShield Batch 3 — minimisasi konteks (opt-in, default "off").
//
// Mode:
//   off             — tidak mengubah apa pun.
//   trim-tools      — memendekkan isi hasil tool (role tool/function,
//                      tool_result) bila total konteks melewati budget
//                      trust; system/developer tidak pernah disentuh.
//   last-user-turn — menyisakan semua pesan system/developer + giliran
//                      user terakhir dan sesudahnya (riwayat lama dibuang).
//
// Budget per trust (default):
//   trusted: 0 (tanpa batas), unknown: 24000, bansos: 8000.
// Satuan budget = karakter JSON pesan (estimasi deterministik, sama dengan
// semangat contextCompression.js). Fungsi murni: tidak memutasi input.

import {
  YURSHIELD_CONTEXT_BUDGET_DEFAULTS,
  YURSHIELD_MINIMIZE_MODES,
  normalizeYurShieldSettings,
} from "./settings.js";

export const YURSHIELD_MINIMIZE_TRIM_HEAD_CHARS = 2000;
export const YURSHIELD_MINIMIZE_TRIM_TAIL_CHARS = 500;
export const YURSHIELD_MINIMIZE_TRIM_MARKER = "[... dipotong oleh YurShield context budget ...]";
export const YURSHIELD_CONTEXT_BUDGET_MARKER = "[YurShield: tool output dipotong karena context budget]";

function messagesChars(messages) {
  try {
    return JSON.stringify(messages)?.length || 0;
  } catch {
    return 0;
  }
}

function isSystemMessage(msg) {
  return !!msg && typeof msg === "object" && (msg.role === "system" || msg.role === "developer");
}

function trimTextToHeadTail(text, maxChars, marker = YURSHIELD_MINIMIZE_TRIM_MARKER) {
  if (typeof text !== "string" || text.length <= maxChars) return text;
  if (maxChars <= 0) return marker;
  if (maxChars < YURSHIELD_MINIMIZE_TRIM_HEAD_CHARS + YURSHIELD_MINIMIZE_TRIM_TAIL_CHARS) {
    return `${text.slice(0, maxChars)}${marker}`;
  }
  const head = text.slice(0, YURSHIELD_MINIMIZE_TRIM_HEAD_CHARS);
  const tail = text.slice(text.length - YURSHIELD_MINIMIZE_TRIM_TAIL_CHARS);
  return `${head}${marker}${tail}`;
}

function isToolMessage(msg) {
  if (!msg || typeof msg !== "object") return false;
  return msg.role === "tool" || msg.role === "function";
}

function hasToolResultParts(msg) {
  if (!msg || !Array.isArray(msg.content)) return false;
  return msg.content.some((p) => p && typeof p === "object" && p.type === "tool_result");
}

function trimToolMessage(msg, maxChars) {
  if (!msg || typeof msg !== "object") return msg;
  if (isToolMessage(msg)) {
    if (typeof msg.content === "string") {
      const next = trimTextToHeadTail(msg.content, maxChars, YURSHIELD_CONTEXT_BUDGET_MARKER);
      return next === msg.content ? msg : { ...msg, content: next };
    }
    if (Array.isArray(msg.content)) {
      let changed = false;
      const content = msg.content.map((part) => {
        if (part && typeof part === "object" && typeof part.text === "string") {
          const next = trimTextToHeadTail(part.text, maxChars, YURSHIELD_CONTEXT_BUDGET_MARKER);
          if (next !== part.text) {
            changed = true;
            return { ...part, text: next };
          }
        }
        return part;
      });
      return changed ? { ...msg, content } : msg;
    }
    return msg;
  }
  if (hasToolResultParts(msg)) {
    let changed = false;
    const content = msg.content.map((part) => {
      if (!part || typeof part !== "object" || part.type !== "tool_result") return part;
      if (typeof part.content === "string") {
        const next = trimTextToHeadTail(part.content, maxChars, YURSHIELD_CONTEXT_BUDGET_MARKER);
        if (next !== part.content) {
          changed = true;
          return { ...part, content: next };
        }
        return part;
      }
      if (Array.isArray(part.content)) {
        let partChanged = false;
        const inner = part.content.map((p) => {
          if (p && typeof p === "object" && typeof p.text === "string") {
            const next = trimTextToHeadTail(p.text, maxChars, YURSHIELD_CONTEXT_BUDGET_MARKER);
            if (next !== p.text) {
              partChanged = true;
              return { ...p, text: next };
            }
          }
          return p;
        });
        if (partChanged) {
          changed = true;
          return { ...part, content: inner };
        }
        return part;
      }
      return part;
    });
    return changed ? { ...msg, content } : msg;
  }
  return msg;
}

function trimToolsToBudget(messages, budgetChars) {
  const out = messages.slice();
  let total = messagesChars(out);
  let trimmedChars = 0;
  let changed = false;
  // Iterasi dari tool message tertua (indeks kecil) sampai total <= budget.
  for (let i = 0; i < out.length && total > budgetChars; i += 1) {
    const msg = out[i];
    if (!msg || typeof msg !== "object" || isSystemMessage(msg)) continue;
    if (!isToolMessage(msg) && !hasToolResultParts(msg)) continue;
    const before = messagesChars([msg]);
    // Pertama coba potong head/tail; bila masih di atas budget potong habis.
    let next = trimToolMessage(msg, YURSHIELD_MINIMIZE_TRIM_HEAD_CHARS);
    let after = messagesChars([next]);
    // Hanya terapkan bila ini benar-benar mengurangi ukuran.
    if (after >= before) continue;
    if (total - after > budgetChars) {
      next = trimToolMessage(msg, 0);
      after = messagesChars([next]);
    }
    out[i] = next;
    trimmedChars += Math.max(0, before - after);
    total = total - before + after;
    changed = true;
  }
  return { messages: out, changed, trimmedChars };
}

function keepSystemAndLastUserTurn(messages) {
  let lastUserIdx = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i] && typeof messages[i] === "object" && messages[i].role === "user") {
      lastUserIdx = i;
      break;
    }
  }
  if (lastUserIdx < 0) {
    // Tidak ada user message: sisakan hanya system/developer.
    const kept = messages.filter(isSystemMessage);
    const dropped = messages.length - kept.length;
    return { messages: kept, dropped, changed: dropped > 0 };
  }
  const systemBefore = messages.slice(0, lastUserIdx).filter(isSystemMessage);
  const tail = messages.slice(lastUserIdx);
  const kept = [...systemBefore, ...tail];
  const changed = kept.length !== messages.length;
  return {
    messages: changed ? kept : messages,
    dropped: messages.length - kept.length,
    changed,
  };
}

/** Budget karakter untuk trust level tertentu (0 = tanpa batas). */
export function resolveYurShieldContextBudget(settings, trustLevel = "unknown") {
  const normalized = normalizeYurShieldSettings(settings);
  const level =
    typeof trustLevel === "string" &&
    Object.prototype.hasOwnProperty.call(YURSHIELD_CONTEXT_BUDGET_DEFAULTS, trustLevel)
      ? trustLevel
      : "unknown";
  return normalized.yurshieldContextBudget[level];
}

/**
 * Terapkan minimisasi konteks pada body chat (tidak memutasi input).
 *
 * @param {object} body
 * @param {{ settings?: object, trustLevel?: string, mode?: string }} [opts]
 * @returns {{ body: object, mode: string, changed: boolean,
 *             budgetChars: number, trimmedChars: number,
 *             droppedMessages: number }}
 */
export function applyYurShieldContextBudget(body, opts = {}) {
  const settings = normalizeYurShieldSettings(opts.settings);
  const rawMode = opts.mode !== undefined ? opts.mode : settings.yurshieldMinimizeContext;
  const mode = YURSHIELD_MINIMIZE_MODES.includes(rawMode) ? rawMode : "off";
  const trustLevel =
    typeof opts.trustLevel === "string" &&
    Object.prototype.hasOwnProperty.call(YURSHIELD_CONTEXT_BUDGET_DEFAULTS, opts.trustLevel)
      ? opts.trustLevel
      : "unknown";
  const budgetChars = settings.yurshieldContextBudget[trustLevel];
  const baseMeta = {
    mode,
    changed: false,
    budgetChars,
    trimmedChars: 0,
    droppedMessages: 0,
  };
  if (mode === "off" || !body || typeof body !== "object") {
    return { body, ...baseMeta };
  }
  if (!Array.isArray(body.messages)) {
    return { body, ...baseMeta };
  }
  if (budgetChars <= 0) {
    // budget 0 (default trusted) = tanpa batas: tidak memotong apa pun.
    return { body, ...baseMeta };
  }

  if (mode === "last-user-turn") {
    const res = keepSystemAndLastUserTurn(body.messages);
    if (!res.changed) return { body, ...baseMeta };
    const nextBody = { ...body, messages: res.messages };
    return {
      body: nextBody,
      ...baseMeta,
      changed: true,
      droppedMessages: res.dropped,
    };
  }

  // trim-tools
  const res = trimToolsToBudget(body.messages, budgetChars);
  if (!res.changed) return { body, ...baseMeta };
  return {
    body: { ...body, messages: res.messages },
    ...baseMeta,
    changed: true,
    trimmedChars: res.trimmedChars,
  };
}
