// Shared system-prompt injector: appends an instruction into the system message of
// the final request body, dispatching by format so it works for translated and
// native-passthrough flows. Used by caveman.js and ponytail.js.

import { FORMATS } from "../translator/formats.js";
import { CLAUDE_SYSTEM_PROMPT } from "../config/appConstants.js";
import { OPENAI_BLOCK, CLAUDE_BLOCK, COMMANDCODE_BLOCK, RESPONSES_ITEM } from "../translator/schema/blocks.js";
import { ROLE } from "../translator/schema/roles.js";
import {
  chatScriptNativeEnabled,
  systemInjectNativeEnabled,
  tryNativeChatScript,
  tryNativeInject,
} from "./systemInjectNative.js";

const SEP = "\n\n";

// Pintu publik: DEFAULT injector JS asli di bawah; plan Rust hanya
// opt-in YUR_NATIVE_SYSTEM_INJECT=1 persis (systemInjectNative.js:
// proyeksi field -> rencana 0/1 op -> apply ke referensi asli,
// fallback JS asli sekali bila tidak layak, apply throw fail-open
// tanpa fallback ganda). Semantik asal tidak berubah.
export function injectSystemPrompt(body, format, prompt, {position="append",createInstructions=false}={}) {
  if (systemInjectNativeEnabled()) {
    tryNativeInject(body, format, prompt, position, createInstructions, () =>
      injectSystemPromptJs(body, format, prompt, position, createInstructions));
    return;
  }
  injectSystemPromptJs(body, format, prompt, position, createInstructions);
}

function injectSystemPromptJs(body, format, prompt, position, createInstructions) {
  try {
    if (!body || !prompt) return;
    if (typeof body !== "object") return;

    // Kiro wire shape is unique (conversationState) — handle directly.
    if (isKiroBody(body) || format === FORMATS.KIRO) {
      injectKiroSystem(body, prompt, position);
      return;
    }

    // Claude/Gemini own a dedicated system field, yet their bodies also carry
    // messages[]/contents[] — decide by format label before the shape sniff below.
    // Anthropic rejects a "system" role inside messages[] (no such input role).
    if (format === FORMATS.CLAUDE) {
      injectClaudeSystem(body, prompt, position);
      return;
    }
    if (format === FORMATS.GEMINI || format === FORMATS.GEMINI_CLI
      || format === FORMATS.VERTEX || format === FORMATS.ANTIGRAVITY) {
      // Antigravity wraps Gemini shape in body.request → injectGeminiSystem handles it
      injectGeminiSystem(body, prompt, position);
      return;
    }

    // Dispatch by actual wire shape for OpenAI-shaped formats.
    // instructions string takes precedence; messages[] means Chat; input[] means Responses.
    if (typeof body.instructions === "string") {
      injectInstructionsSystem(body, prompt, position);
      return;
    }
    if (Array.isArray(body.messages)) {
      injectChatSystem(body, prompt, position);
      return;
    }
    if (Array.isArray(body.input)) {
      // Responses input[]: empty array already normalized elsewhere; string stays untouched here
      injectResponsesInputSystem(body, prompt, position);
      return;
    }
    if (typeof body.input === "string") {
      if(createInstructions) try { body.instructions = prompt; } catch (_) {}
      return;
    }

    // OpenAI-shaped but no array (e.g. empty body) — no-op
  } catch (_) {
    // fail-open
  }
}

function isKiroBody(body) {
  if (!body || typeof body !== "object") return false;
  const cs = body.conversationState;
  if (!cs || typeof cs !== "object") return false;
  // A top-level `systemPrompt` used to be the marker, but the Kiro translator no
  // longer emits it (kiro.dev rejects the field), so gate on the turn shape.
  const historyTurn = Array.isArray(cs.history)
    && cs.history.some(it => it && (it.userInputMessage || it.assistantResponseMessage));
  return historyTurn || !!(cs.currentMessage && cs.currentMessage.userInputMessage);
}

// Exact idempotency: prompt present as its own SEP-delimited segment (or the
// whole string), not as a substring of unrelated text.
function hasPrompt(haystack, prompt) {
  if (!haystack || typeof haystack !== "string") return false;
  if (haystack === prompt) return true;
  return haystack.split(SEP).includes(prompt);
}

function dedupStringAppend(curr, prompt) {
  if (!curr) return prompt;
  if (hasPrompt(curr, prompt)) return curr;
  return `${curr}${SEP}${prompt}`;
}

// ---- OpenAI instructions string ----
function injectInstructionsSystem(body, prompt, position="append") {
  try {
    const curr = body.instructions;
    if (typeof curr !== "string") return;
    if (hasPrompt(curr, prompt)) return;
    const next = curr ? (position==="prepend" ? `${prompt}${SEP}${curr}` : `${curr}${SEP}${prompt}`) : prompt;
    try { body.instructions = next; } catch (_) { /* frozen/proxy fail-open */ }
  } catch (_) {}
}

// ---- Chat messages[] ----
function injectChatSystem(body, prompt, position="append") {
  try {
    const arr = body.messages;
    if (!Array.isArray(arr)) return;
    // Exact idempotency: scan existing system/developer content for full prompt
    if (containsPromptInMessages(arr, prompt)) return;
    let idx = -1;
    try { idx = arr.findIndex(m => m && (m.role === ROLE.SYSTEM || m.role === ROLE.DEVELOPER)); } catch (_) { return; }
    if (idx >= 0) {
      appendToChatMessage(arr[idx], prompt, position);
    } else {
      // create typed system message at index 0; fail-open on frozen/proxy
      try { arr.unshift({ role: ROLE.SYSTEM, content: prompt }); } catch (_) {}
    }
  } catch (_) {}
}

function containsPromptInMessages(arr, prompt) {
  try {
    for (const m of arr) {
      if (!m || (m.role !== ROLE.SYSTEM && m.role !== ROLE.DEVELOPER)) continue;
      const c = m.content;
      if (typeof c === "string" && hasPrompt(c, prompt)) return true;
      if (Array.isArray(c)) {
        for (const part of c) {
          if (part && typeof part.text === "string" && hasPrompt(part.text, prompt)) return true;
        }
      }
    }
  } catch (_) {}
  return false;
}

function appendToChatMessage(msg, prompt, position="append") {
  try {
    if (!msg || typeof msg !== "object") return;
    const c = msg.content;
    if (typeof c === "string") {
      const next = hasPrompt(c,prompt)?c:(position==="prepend"?(c?`${prompt}${SEP}${c}`:prompt):dedupStringAppend(c, prompt));
      if (next === c) return;
      // avoid partial mutation: try assignment, bail if setter throws
      try { msg.content = next; } catch (_) {}
      return;
    }
    if (Array.isArray(c)) {
      // already deduped at message level; but guard block-level too
      try {
        if (c.some(b => b && b.text === prompt)) return;
      } catch (_) {}
      try { position==="prepend"?c.unshift({ type: OPENAI_BLOCK.TEXT, text: prompt }):c.push({ type: OPENAI_BLOCK.TEXT, text: prompt }); } catch (_) {}
      return;
    }
    try { msg.content = prompt; } catch (_) {}
  } catch (_) {}
}

// ---- Responses input[] ----
function injectResponsesInputSystem(body, prompt, position="append") {
  try {
    const arr = body.input;
    if (!Array.isArray(arr)) return;
    // instructions already handled above
    if (containsPromptInResponsesInput(arr, prompt)) return;
    // find system/developer message items only (type === message)
    let idx = -1;
    try {
      idx = arr.findIndex(m => m && m.type === RESPONSES_ITEM.MESSAGE && (m.role === ROLE.SYSTEM || m.role === ROLE.DEVELOPER));
    } catch (_) { return; }
    if (idx >= 0) {
      appendToResponsesMessage(arr[idx], prompt, position);
    } else {
      const msg = { type: RESPONSES_ITEM.MESSAGE, role: ROLE.SYSTEM, content: [{ type: RESPONSES_ITEM.INPUT_TEXT, text: prompt }] };
      try { arr.unshift(msg); } catch (_) {}
    }
  } catch (_) {}
}

function containsPromptInResponsesInput(arr, prompt) {
  try {
    for (const item of arr) {
      if (!item || item.type !== RESPONSES_ITEM.MESSAGE) continue;
      if (item.role !== ROLE.SYSTEM && item.role !== ROLE.DEVELOPER) continue;
      const c = item.content;
      if (typeof c === "string" && hasPrompt(c, prompt)) return true;
      if (Array.isArray(c)) {
        for (const part of c) {
          if (part && typeof part.text === "string" && hasPrompt(part.text, prompt)) return true;
        }
      }
    }
  } catch (_) {}
  return false;
}

function appendToResponsesMessage(msg, prompt, position="append") {
  try {
    if (!msg || typeof msg !== "object") return;
    const c = msg.content;
    if (typeof c === "string") {
      const next = hasPrompt(c,prompt)?c:(position==="prepend"?(c?`${prompt}${SEP}${c}`:prompt):dedupStringAppend(c, prompt));
      if (next === c) return;
      try { msg.content = next; } catch (_) {}
      return;
    }
    if (Array.isArray(c)) {
      try { if (c.some(b => b && b.text === prompt)) return; } catch (_) {}
      try { position==="prepend"?c.unshift({ type: RESPONSES_ITEM.INPUT_TEXT, text: prompt }):c.push({ type: RESPONSES_ITEM.INPUT_TEXT, text: prompt }); } catch (_) {}
      return;
    }
    try { msg.content = [{ type: RESPONSES_ITEM.INPUT_TEXT, text: prompt }]; } catch (_) {}
  } catch (_) {}
}

// ---- Claude ----
function injectClaudeSystem(body, prompt, position="append") {
  try {
    const sys = body.system;
    if (typeof sys === "string") {
      if (hasPrompt(sys, prompt)) return;
      const next = sys.length > 0 ? (position==="prepend"?`${prompt}${SEP}${sys}`:`${sys}${SEP}${prompt}`) : prompt;
      try { body.system = next; } catch (_) {}
      return;
    }
    if (Array.isArray(sys)) {
      try { if (sys.some(b => b && b.text === prompt)) return; } catch (_) {}
      const block = { type: CLAUDE_BLOCK.TEXT, text: prompt };
      let lastCacheIdx = -1;
      try {
        for (let i = sys.length - 1; i >= 0; i--) {
          if (sys[i]?.cache_control) { lastCacheIdx = i; break; }
        }
      } catch (_) {}
      // Adopted from 9Router 2328ec9 (MIT, decolua): OAuth-backed Anthropic
      // nodes reject Opus/Sonnet unless system[0] is the Claude Code identity
      // line. With a single cached block the splice index is 0, so inserting
      // there moves the identity to system[1] and yields a bare 429 lock.
      let insertAt = position==="prepend" ? 0 : (lastCacheIdx >= 0 ? lastCacheIdx : sys.length);
      try {
        if (typeof sys[insertAt]?.text === "string"
          && sys[insertAt].text.startsWith(CLAUDE_SYSTEM_PROMPT)) insertAt += 1;
      } catch (_) {}
      try { sys.splice(insertAt, 0, block); } catch (_) {}
      return;
    }
    // absent/null
    try { body.system = prompt; } catch (_) {}
  } catch (_) {}
}

// ---- Gemini ----
function injectGeminiSystem(body, prompt, position="append") {
  try {
    let target = body;
    try {
      if (body.request && typeof body.request === "object") target = body.request;
    } catch (_) {}
    let useSnake = false;
    try { useSnake = Object.prototype.hasOwnProperty.call(target, "system_instruction"); } catch (_) {}
    const key = useSnake ? "system_instruction" : "systemInstruction";
    let sys;
    try { sys = target[key]; } catch (_) { sys = undefined; }
    if (sys && Array.isArray(sys.parts)) {
      try { if (sys.parts.some(p => p && p.text === prompt)) return; } catch (_) {}
      try { position==="prepend"?sys.parts.unshift({ text: prompt }):sys.parts.push({ text: prompt }); } catch (_) {}
      return;
    }
    try { target[key] = { parts: [{ text: prompt }] }; } catch (_) {}
  } catch (_) {}
}

// ---- Kiro ----
// The prompt is appended to the first user turn's content — the same place the
// Kiro translator already mirrors the system text via its contentPrefix.
//
// A top-level `systemPrompt` is deliberately NOT written: the kiro.dev gateway
// answers any body carrying that field with
//   400 {"message":"Improperly formed request.","reason":"REQUEST_BODY_INVALID"}
// The translator stopped emitting it in v0.5.59, but this injector kept adding
// it back, so every kr/ model failed whenever an RTK prompt (caveman, ponytail)
// was active.
function injectKiroSystem(body, prompt, position="append") {
  try {
    const cs = body.conversationState;
    let targetMsg = null;
    const hist = Array.isArray(cs?.history) ? cs.history : null;
    if (hist) {
      for (const item of hist) {
        if (item && item.userInputMessage) { targetMsg = item.userInputMessage; break; }
      }
    }
    if (!targetMsg && cs?.currentMessage?.userInputMessage) {
      targetMsg = cs.currentMessage.userInputMessage;
    }
    if (!targetMsg) return;

    const content = typeof targetMsg.content === "string" ? targetMsg.content : "";
    const next = hasPrompt(content,prompt)?content:(position==="prepend"?(content?`${prompt}${SEP}${content}`:prompt):dedupStringAppend(content, prompt));
    if (next === content) return; // already injected — idempotent across retries
    try { targetMsg.content = next; } catch (_) { /* frozen/proxy fail-open */ }
  } catch (_) {}
}

/**
 * Chat-script (fake history) operator opt-in; idempotent exact sequence.
 * Gerbang format EKSPLISIT (secure review P1-1): dispatch hanya dari
 * label `format`, tanpa sniffing bentuk body / fallthrough field liar
 * (body Kiro berlabel openai, input[] berlabel openai, messages[]
 * berlabel responses/gemini/commandcode, format asing = no-op).
 * Format sah: OpenAI/Ollama/Cursor messages[], Responses/Codex input[]
 * (termasuk shorthand role tanpa type, cermin responsesApi.js),
 * Claude messages[] blok teks, Gemini/Vertex contents[],
 * Antigravity request.contents[], Kiro conversationState.history,
 * CommandCode params.messages.
 * Script mulai user + berakhir assistant; sisipan hanya sah bila turn
 * asli berikutnya user biasa (bukan tool_result/functionResponse/
 * tool yatim) atau belum ada — selain itu fail-open tanpa mutasi.
 * Cap pertahanan di sini juga (P2-2): maks 20 turn, 8000 char/turn,
 * 64000 total; kelebihan = tolak, bukan trunkasi.
 */
const CHAT_SCRIPT_MAX_TURNS = 20;
const CHAT_SCRIPT_MAX_TURN_CHARS = 8000;
const CHAT_SCRIPT_MAX_TOTAL_CHARS = 64000;

function hasToolResultBlocks(content) {
  if (!Array.isArray(content)) return false;
  return content.some(b => b && typeof b === "object"
    && (b.type === CLAUDE_BLOCK.TOOL_RESULT || b.type === COMMANDCODE_BLOCK.TOOL_RESULT || b.functionResponse));
}

// Pintu publik chat-script: DEFAULT injector JS asli di bawah; plan
// Rust hanya opt-in YUR_NATIVE_CHAT_SCRIPT=1 persis per panggilan
// (systemInjectNative.js: proyeksi sadar-dispatch tanpa isi turns
// -> rencana 0/1 op -> apply satu operasi ke referensi asli,
// fallback JS asli sekali bila tidak layak, apply throw return
// false fail-open tanpa fallback ganda). Return boolean identik.
export function injectChatScript(body, format, turns) {
  if (chatScriptNativeEnabled()) {
    return tryNativeChatScript(body, format, turns, () =>
      injectChatScriptJs(body, format, turns));
  }
  return injectChatScriptJs(body, format, turns);
}

function injectChatScriptJs(body, format, turns) {
  try {
    if (!body || typeof body !== "object" || !Array.isArray(turns)) return false;
    if (turns.length < 2 || turns.length > CHAT_SCRIPT_MAX_TURNS) return false;
    const norm = [];
    let total = 0;
    for (const t of turns) {
      if (!t || (t.role !== "user" && t.role !== "assistant") || typeof t.content !== "string" || !t.content) return false;
      if (t.content.length > CHAT_SCRIPT_MAX_TURN_CHARS) return false;
      total += t.content.length;
      if (total > CHAT_SCRIPT_MAX_TOTAL_CHARS) return false;
      norm.push({ role: t.role, content: t.content });
    }
    if (norm[0].role !== "user" || norm[norm.length - 1].role !== "assistant") return false;
    for (let i = 1; i < norm.length; i++) if (norm[i].role === norm[i - 1].role) return false;
    const sameSeq = (arr, seq, idx = 0) =>
      JSON.stringify(arr.slice(idx, idx + seq.length)) === JSON.stringify(seq);

    switch (format) {
      case FORMATS.KIRO: {
        const cs = body.conversationState;
        if (!cs || typeof cs !== "object") return false;
        // P2-1: history non-array jangan ditimpa; absent baru dibuat.
        if (cs.history !== undefined && !Array.isArray(cs.history)) return false;
        const history = Array.isArray(cs.history) ? cs.history : [];
        const modelId = cs.currentMessage?.userInputMessage?.modelId
          || history.find(it => it?.userInputMessage?.modelId)?.userInputMessage?.modelId;
        const seq = norm.map(t => t.role === "user"
          ? { userInputMessage: { content: t.content, ...(modelId ? { modelId } : {}) } }
          : { assistantResponseMessage: { content: t.content } });
        // Idempotensi toleran suffix/prefix SEP: injectSystemPrompt Kiro
        // menempel prompt ke user turn pertama (script) pada retry,
        // jadi content script bisa jadi "script\n\nPROMPT"/"PROMPT\n\nscript".
        const kiroSame = history.length >= seq.length && seq.every((item, i) => {
          const got = history[i];
          if (item.userInputMessage) {
            const c = got?.userInputMessage?.content;
            return typeof c === "string"
              && (c === item.userInputMessage.content
                || c.startsWith(item.userInputMessage.content + SEP)
                || c.endsWith(SEP + item.userInputMessage.content));
          }
          return got?.assistantResponseMessage?.content === item.assistantResponseMessage.content;
        });
        if (kiroSame) return false;
        const first = history[0];
        if (first && !first.userInputMessage) return false;
        if (first?.userInputMessage?.userInputMessageContext?.toolResults?.length) return false;
        if (!Array.isArray(cs.history)) cs.history = history;
        cs.history.unshift(...seq);
        return true;
      }
      case FORMATS.CLAUDE: {
        if (!Array.isArray(body.messages)) return false;
        const first = body.messages[0];
        if (first && (first.role !== "user" || hasToolResultBlocks(first.content))) return false;
        const seq = norm.map(t => ({ role: t.role, content: [{ type: CLAUDE_BLOCK.TEXT, text: t.content }] }));
        if (sameSeq(body.messages, seq)) return false;
        body.messages.unshift(...seq); return true;
      }
      case FORMATS.GEMINI:
      case FORMATS.GEMINI_CLI:
      case FORMATS.VERTEX:
      case FORMATS.ANTIGRAVITY: {
        const target = format === FORMATS.ANTIGRAVITY ? body.request : body;
        if (!target || typeof target !== "object" || !Array.isArray(target.contents)) return false;
        const first = target.contents[0];
        if (first && (first.role !== "user" || hasToolResultBlocks(first.parts))) return false;
        const seq = norm.map(t => ({ role: t.role === "assistant" ? "model" : "user", parts: [{ text: t.content }] }));
        if (sameSeq(target.contents, seq)) return false;
        target.contents.unshift(...seq); return true;
      }
      case FORMATS.COMMANDCODE: {
        if (!Array.isArray(body.params?.messages)) return false;
        const msgs = body.params.messages;
        const first = msgs[0];
        if (first && (first.role !== "user" || hasToolResultBlocks(first.content))) return false;
        const seq = norm.map(t => ({ role: t.role, content: [{ type: OPENAI_BLOCK.TEXT, text: t.content }] }));
        if (sameSeq(msgs, seq)) return false;
        msgs.unshift(...seq); return true;
      }
      case FORMATS.OPENAI_RESPONSES:
      case FORMATS.OPENAI_RESPONSE:
      case FORMATS.CODEX: {
        if (!Array.isArray(body.input)) return false;
        if (body.previous_response_id || body.conversation) return false;
        // Shorthand Droid CLI: item role tanpa type = message
        // (cermin responsesApi.js convertResponsesApiFormat).
        const isMsg = it => it && typeof it === "object"
          && (it.type === RESPONSES_ITEM.MESSAGE || (it.type === undefined && typeof it.role === "string"));
        let idx = 0;
        while (idx < body.input.length && isMsg(body.input[idx])
          && (body.input[idx].role === ROLE.SYSTEM || body.input[idx].role === ROLE.DEVELOPER)) idx++;
        const next = body.input[idx];
        if (next && !(isMsg(next) && next.role === "user" && !hasToolResultBlocks(next.content))) return false;
        const seq = norm.map(t => ({ type: RESPONSES_ITEM.MESSAGE, role: t.role, content: [{ type: t.role === "assistant" ? RESPONSES_ITEM.OUTPUT_TEXT : RESPONSES_ITEM.INPUT_TEXT, text: t.content }] }));
        if (sameSeq(body.input, seq, idx)) return false;
        body.input.splice(idx, 0, ...seq); return true;
      }
      case FORMATS.OPENAI:
      case FORMATS.OLLAMA:
      case FORMATS.CURSOR: {
        if (!Array.isArray(body.messages)) return false;
        let idx = 0;
        while (idx < body.messages.length && (body.messages[idx]?.role === ROLE.SYSTEM || body.messages[idx]?.role === ROLE.DEVELOPER)) idx++;
        const next = body.messages[idx];
        if (next && (next.role !== "user" || hasToolResultBlocks(next.content))) return false;
        const seq = norm.map(t => ({ role: t.role, content: t.content }));
        if (sameSeq(body.messages, seq, idx)) return false;
        body.messages.splice(idx, 0, ...seq); return true;
      }
      default:
        return false;
    }
  } catch (_) { return false; }
}
