// Shared system-prompt injector: appends an instruction into the system message of
// the final request body, dispatching by format so it works for translated and
// native-passthrough flows. Used by caveman.js and ponytail.js.

import { FORMATS } from "../translator/formats.js";
import { CLAUDE_SYSTEM_PROMPT } from "../config/appConstants.js";
import { OPENAI_BLOCK, CLAUDE_BLOCK, RESPONSES_ITEM } from "../translator/schema/blocks.js";
import { ROLE } from "../translator/schema/roles.js";

const SEP = "\n\n";

export function injectSystemPrompt(body, format, prompt, {position="append",createInstructions=false}={}) {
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

/** Chat-script (fake history) operator opt-in; idempotent exact sequence. */
export function injectChatScript(body, format, turns) {
  try {
    if (!body || !Array.isArray(turns) || !turns.length) return false;
    const norm = turns.map(t=>({role:t.role==="assistant"?"assistant":"user",content:String(t.content||"")})).filter(t=>t.content);
    if (!norm.length) return false;
    if (format===FORMATS.CLAUDE && Array.isArray(body.messages)) {
      const seq=norm.map(t=>({role:t.role,content:[{type:CLAUDE_BLOCK.TEXT,text:t.content}]}));
      if (JSON.stringify(body.messages.slice(0,seq.length))===JSON.stringify(seq)) return false;
      body.messages.unshift(...seq); return true;
    }
    if ((format===FORMATS.GEMINI||format===FORMATS.GEMINI_CLI||format===FORMATS.VERTEX||format===FORMATS.ANTIGRAVITY)) {
      const target=body.request&&typeof body.request==="object"?body.request:body;
      if(!Array.isArray(target.contents)) return false;
      const seq=norm.map(t=>({role:t.role==="assistant"?"model":"user",parts:[{text:t.content}]}));
      if(JSON.stringify(target.contents.slice(0,seq.length))===JSON.stringify(seq)) return false;
      target.contents.unshift(...seq); return true;
    }
    if (Array.isArray(body.input)) {
      if (body.previous_response_id || body.conversation) return false;
      const seq=norm.map(t=>({type:RESPONSES_ITEM.MESSAGE,role:t.role,content:[{type:t.role==="assistant"?RESPONSES_ITEM.OUTPUT_TEXT||"output_text":RESPONSES_ITEM.INPUT_TEXT,text:t.content}]}));
      const key=x=>JSON.stringify(x);
      if(body.input.slice(0,seq.length).map(key).join()===seq.map(key).join()) return false;
      body.input.unshift(...seq); return true;
    }
    if (Array.isArray(body.messages)) {
      let idx=0; while(idx<body.messages.length && (body.messages[idx]?.role===ROLE.SYSTEM||body.messages[idx]?.role===ROLE.DEVELOPER)) idx++;
      if(body.messages[idx]?.role==="tool") return false;
      const seq=norm.map(t=>({role:t.role,content:t.content}));
      if(JSON.stringify(body.messages.slice(idx,idx+seq.length))===JSON.stringify(seq)) return false;
      body.messages.splice(idx,0,...seq); return true;
    }
    return false;
  } catch (_) { return false; }
}
