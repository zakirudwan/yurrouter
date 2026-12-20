// YurRouter — jalur native injectSystemPrompt: plan Rust 0/1 op dari
// proyeksi field, apply JS ke referensi asli (batch system-inject).
//
// Opt-in: DEFAULT injector JS asli; native hanya bila
// YUR_NATIVE_SYSTEM_INJECT=1 persis (dibaca per panggilan, pola
// nativePlan.js). Addon dimuat malas hanya saat flag nyala.
//
// Kontrak fallback (fail-open, semantik asal tidak berubah):
// - Proyeksi hanya membaca field yang dibaca injector asli, lewat
//   descriptor data milik sendiri: getter, proxy, objek non-polos,
//   properti warisan, lone surrogate, atau proyeksi melewati cap
//   1 MiB / 10000 item -> tidak layak -> injector JS asli dijalankan
//   SEKALI persis seperti tanpa flag.
// - Addon hilang/throw, envelope rusak/tidak dikenal -> fallback JS
//   asli sekali.
// - Rencana sah diterapkan sebagai SATU operasi ke referensi asli
//   (identitas objek/array utuh). Apply yang throw (frozen, setter,
//   sealed) = fail-open TANPA fallback ganda, cerminan try/catch
//   injector asli yang juga berhenti di operasi itu.
// CLAUDE_SYSTEM_PROMPT dipasok dari JS di proyeksi; Rust tidak
// meng-hardcode-nya.

import { createRequire } from "module";
import { types } from "node:util";
import { CLAUDE_SYSTEM_PROMPT } from "../config/appConstants.js";

const HELLO = "hello from yur-native";
export const MAX_PROJECTION_BYTES = 1024 * 1024;
export const MAX_PROJECTION_ITEMS = 10000;

function platformTriple() {
  const { platform, arch } = process;
  if (platform === "linux") {
    let libc = "gnu";
    try {
      const header = process.report?.getReport?.()?.header;
      if (header && !header.glibcVersionRuntime) libc = "musl";
    } catch {
      // Kandidat yang salah hanya gagal muat -> fallback.
    }
    return `linux-${arch}-${libc}`;
  }
  if (platform === "android") return `android-${arch}`;
  if (platform === "darwin") return `darwin-${arch}`;
  if (platform === "win32") return `win32-${arch}-msvc`;
  return `${platform}-${arch}`;
}

function candidates() {
  const override = process.env.YUR_NATIVE_PATH;
  if (override) return [override];
  const triple = platformTriple();
  return [
    `@yurrouter/yur-native-${triple}`,
    `../../rust/yur-native/yur-native.${triple}.node`,
    "../../rust/yur-native/yur-native.node",
  ];
}

let addon = null;
let loadError = null;
let loadAttempted = false;

function ensureAddon() {
  if (loadAttempted) return addon;
  loadAttempted = true;
  try {
    const require = createRequire(import.meta.url);
    const errors = [];
    for (const candidate of candidates()) {
      try {
        const loaded = require(candidate);
        if (typeof loaded?.hello !== "function" || loaded.hello() !== HELLO) {
          throw new Error(`addon ${candidate} tidak menjawab hello() yang diharapkan`);
        }
        addon = loaded;
        break;
      } catch (error) {
        errors.push(`${candidate}: ${error?.message || error}`);
      }
    }
    if (!addon) loadError = errors.join("; ");
  } catch (error) {
    loadError = String(error?.message || error);
  }
  return addon;
}

export function systemInjectNativeEnabled() {
  return process.env.YUR_NATIVE_SYSTEM_INJECT === "1";
}

/** true bila opt-in aktif, addon termuat, dan membawa systemInjectPlan. */
export function isSystemInjectNative() {
  return systemInjectNativeEnabled()
    && typeof ensureAddon()?.systemInjectPlan === "function";
}

/** Alasan native tidak dipakai (null bila native aktif). */
export function systemInjectNativeLoadError() {
  if (!systemInjectNativeEnabled()) {
    return "native opt-in mati (default fallback); set YUR_NATIVE_SYSTEM_INJECT=1 untuk native";
  }
  if (typeof ensureAddon()?.systemInjectPlan !== "function") {
    return loadError || "addon termuat tanpa systemInjectPlan (binary lama)";
  }
  return null;
}

const stats = { native: 0, fallback: 0 };

/** Saksi jalur: berapa panggilan dijawab plan Rust vs fallback JS. */
export function systemInjectNativeStats() {
  return { ...stats };
}

// ─── Proyeksi ────────────────────────────────────────────────────────

class Ineligible extends Error {}

function stringSafe(value, state) {
  state.bytes += value.length;
  if (state.bytes > MAX_PROJECTION_BYTES) throw new Ineligible("cap bytes");
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) throw new Ineligible("lone surrogate");
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      throw new Ineligible("lone surrogate");
    }
  }
  return value;
}

function countItem(state) {
  state.items += 1;
  if (state.items > MAX_PROJECTION_ITEMS) throw new Ineligible("cap items");
}

/** Objek yang boleh ditraversal: polos atau array, bukan proxy. */
function traversable(value) {
  if (value === null || typeof value !== "object") return false;
  if (types.isProxy(value)) throw new Ineligible("proxy");
  if (Array.isArray(value)) {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Array.prototype && proto !== null) throw new Ineligible("array subclass");
    return true;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) throw new Ineligible("non-plain");
  return true;
}

/**
 * Baca properti data milik sendiri tanpa memicu getter. Absent hanya
 * sah bila tidak ada di rantai prototipe (warisan = fallback, karena
 * injector asli akan membacanya). Return {present, value}.
 */
function readOwn(obj, key) {
  const desc = Object.getOwnPropertyDescriptor(obj, key);
  if (!desc) {
    let proto = Object.getPrototypeOf(obj);
    while (proto) {
      if (Object.getOwnPropertyDescriptor(proto, key)) {
        throw new Ineligible("inherited");
      }
      proto = Object.getPrototypeOf(proto);
    }
    return { present: false, value: undefined };
  }
  if (!("value" in desc)) throw new Ineligible("getter");
  return { present: true, value: desc.value };
}

function tagString(read, state) {
  if (!read.present) return { t: "absent" };
  if (typeof read.value === "string") return { t: "string", v: stringSafe(read.value, state) };
  return { t: "other" };
}

function elementAt(arr, i) {
  const desc = Object.getOwnPropertyDescriptor(arr, String(i));
  if (!desc) return { present: false, value: undefined };
  if (!("value" in desc)) throw new Ineligible("getter element");
  return { present: true, value: desc.value };
}

function projectParts(arr, state) {
  const items = [];
  for (let i = 0; i < arr.length; i++) {
    countItem(state);
    const el = elementAt(arr, i);
    const part = el.present ? el.value : undefined;
    if (part !== null && typeof part === "object") {
      traversable(part);
      items.push({ text: tagString(readOwn(part, "text"), state) });
    } else if (typeof part === "function") {
      throw new Ineligible("function part");
    } else {
      items.push({ text: { t: "absent" } });
    }
  }
  return items;
}

function projectContent(read, state) {
  if (!read.present) return { t: "other" };
  const value = read.value;
  if (typeof value === "string") return { t: "string", v: stringSafe(value, state) };
  if (Array.isArray(value)) {
    if (types.isProxy(value)) throw new Ineligible("proxy");
    traversable(value);
    return { t: "array", items: projectParts(value, state) };
  }
  return { t: "other" };
}

function projectMessages(read, state, responses) {
  if (!read.present) return { t: "absent" };
  const arr = read.value;
  if (!Array.isArray(arr)) return { t: "other" };
  if (types.isProxy(arr)) throw new Ineligible("proxy");
  traversable(arr);
  const items = [];
  for (let i = 0; i < arr.length; i++) {
    countItem(state);
    const el = elementAt(arr, i);
    const msg = el.present ? el.value : undefined;
    if (msg !== null && typeof msg === "object") {
      traversable(msg);
      const role = tagString(readOwn(msg, "role"), state);
      const type = responses ? tagString(readOwn(msg, "type"), state) : undefined;
      // Proyeksi minimal: content hanya dibaca injector untuk
      // system/developer (responses: hanya type message). Content
      // user/assistant/tool tidak menyeberang sama sekali.
      const relevant = (role.t === "string" && (role.v === "system" || role.v === "developer"))
        && (!responses || (type.t === "string" && type.v === "message"));
      const item = {
        t: "object",
        role,
        content: relevant ? projectContent(readOwn(msg, "content"), state) : { t: "other" },
      };
      if (responses) item.type = type;
      items.push(item);
    } else if (typeof msg === "function") {
      throw new Ineligible("function message");
    } else {
      items.push({ t: "other" });
    }
  }
  return { t: "array", items };
}

function projectClaudeSystem(read, state) {
  if (!read.present) return { t: "absent" };
  const value = read.value;
  if (typeof value === "string") return { t: "string", v: stringSafe(value, state) };
  if (!Array.isArray(value)) return { t: "other" };
  if (types.isProxy(value)) throw new Ineligible("proxy");
  traversable(value);
  const items = [];
  for (let i = 0; i < value.length; i++) {
    countItem(state);
    const el = elementAt(value, i);
    const block = el.present ? el.value : undefined;
    if (block !== null && typeof block === "object") {
      traversable(block);
      items.push({
        text: tagString(readOwn(block, "text"), state),
        cache: !!readOwn(block, "cache_control").value,
      });
    } else if (typeof block === "function") {
      throw new Ineligible("function block");
    } else {
      items.push({ text: { t: "absent" }, cache: false });
    }
  }
  return { t: "array", items };
}

function projectGeminiSys(read, state) {
  if (!read.present) return { t: "absent" };
  const value = read.value;
  if (value === null || typeof value !== "object") {
    if (typeof value === "function") throw new Ineligible("function system");
    return { t: "other" };
  }
  traversable(value);
  const parts = readOwn(value, "parts");
  if (!parts.present || !Array.isArray(parts.value)) {
    return { t: "object", parts: { t: "other" } };
  }
  if (types.isProxy(parts.value)) throw new Ineligible("proxy");
  traversable(parts.value);
  return { t: "object", parts: { t: "array", items: projectParts(parts.value, state) } };
}

function projectGeminiHolder(obj, state) {
  const snake = readOwn(obj, "system_instruction");
  const camel = readOwn(obj, "systemInstruction");
  return {
    hasSnake: snake.present,
    snake: projectGeminiSys(snake, state),
    camel: projectGeminiSys(camel, state),
  };
}

function projectKiroUser(read, state) {
  if (!read.present || !read.value) return { t: "absent" };
  const value = read.value;
  if (typeof value !== "object") {
    if (typeof value === "function") throw new Ineligible("function kiro user");
    return { t: "truthy" };
  }
  traversable(value);
  return { t: "object", content: tagString(readOwn(value, "content"), state) };
}

function projectKiro(read, state) {
  if (!read.present) return { t: "absent" };
  const cs = read.value;
  if (cs === null || typeof cs !== "object") {
    if (typeof cs === "function") throw new Ineligible("function conversationState");
    return { t: "other" };
  }
  traversable(cs);
  const historyRead = readOwn(cs, "history");
  let history;
  if (!historyRead.present) {
    history = { t: "absent" };
  } else if (!Array.isArray(historyRead.value)) {
    history = { t: "other" };
  } else {
    const arr = historyRead.value;
    if (types.isProxy(arr)) throw new Ineligible("proxy");
    traversable(arr);
    const items = [];
    for (let i = 0; i < arr.length; i++) {
      countItem(state);
      const el = elementAt(arr, i);
      const item = el.present ? el.value : undefined;
      if (item !== null && typeof item === "object") {
        traversable(item);
        items.push({
          user: projectKiroUser(readOwn(item, "userInputMessage"), state),
          assistant: !!readOwn(item, "assistantResponseMessage").value,
        });
      } else if (typeof item === "function") {
        throw new Ineligible("function kiro item");
      } else {
        items.push({ user: { t: "absent" }, assistant: false });
      }
    }
    history = { t: "array", items };
  }
  const currentRead = readOwn(cs, "currentMessage");
  let current;
  if (!currentRead.present || currentRead.value === null
    || typeof currentRead.value !== "object") {
    if (typeof currentRead.value === "function") {
      throw new Ineligible("function currentMessage");
    }
    current = { t: currentRead.present ? "other" : "absent" };
  } else {
    traversable(currentRead.value);
    current = {
      t: "object",
      user: projectKiroUser(readOwn(currentRead.value, "userInputMessage"), state),
    };
  }
  return { t: "object", history, current };
}

/**
 * Proyeksi field yang dibaca injector; null bila tidak layak
 * (getter/proxy/non-polos/lone-surrogate/cap). Diekspor untuk
 * generator golden + bench; jalur produksi lewat tryNativeInject.
 */
export function projectSystemInject(body, format, prompt, position, createInstructions) {
  try {
    if (!body || typeof body !== "object" || typeof prompt !== "string") return null;
    traversable(body);
    const state = { items: 0, bytes: 0 };
    stringSafe(prompt, state);
    if (typeof format === "string") stringSafe(format, state);
    if (typeof position === "string") stringSafe(position, state);
    stringSafe(CLAUDE_SYSTEM_PROMPT, state);
    const requestRead = readOwn(body, "request");
    let request;
    if (!requestRead.present) {
      request = { t: "absent" };
    } else if (requestRead.value === null || typeof requestRead.value !== "object") {
      // typeof function !== "object": injector asli memakai body.
      request = { t: "other" };
    } else {
      traversable(requestRead.value);
      request = { t: "object", ...projectGeminiHolder(requestRead.value, state) };
    }
    const holder = projectGeminiHolder(body, state);
    return {
      v: 1,
      format: typeof format === "string" ? format : null,
      prompt,
      position: typeof position === "string" ? position : null,
      createInstructions: !!createInstructions,
      claudeSystemPrompt: CLAUDE_SYSTEM_PROMPT,
      body: {
        instructions: tagString(readOwn(body, "instructions"), state),
        messages: projectMessages(readOwn(body, "messages"), state, false),
        input: (() => {
          const read = readOwn(body, "input");
          if (read.present && typeof read.value === "string") {
            return { t: "string", v: stringSafe(read.value, state) };
          }
          return projectMessages(read, state, true);
        })(),
        system: projectClaudeSystem(readOwn(body, "system"), state),
        request,
        hasSnake: holder.hasSnake,
        snake: holder.snake,
        camel: holder.camel,
        conversationState: projectKiro(readOwn(body, "conversationState"), state),
      },
    };
  } catch {
    return null;
  }
}

// ─── Apply ───────────────────────────────────────────────────────────

function isIndex(v, len) {
  return Number.isInteger(v) && v >= 0 && v <= len;
}

function validBlockValue(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/**
 * Validasi rencana sebelum mutasi apa pun. false = envelope tidak
 * layak -> fallback JS asli sekali (belum ada mutasi).
 */
function validatePlan(body, op) {
  if (!validBlockValue(op) || typeof op.op !== "string") return false;
  switch (op.op) {
    case "none":
      return true;
    case "setBody":
      return (op.field === "instructions" || op.field === "system")
        && typeof op.value === "string";
    case "setMessageContent": {
      const arr = op.collection === "messages" ? body.messages
        : op.collection === "input" ? body.input : null;
      return Array.isArray(arr) && isIndex(op.index, arr.length - 1)
        && (typeof op.value === "string" || Array.isArray(op.value));
    }
    case "insertMessage": {
      const arr = op.collection === "messages" ? body.messages
        : op.collection === "input" ? body.input : null;
      return Array.isArray(arr) && validBlockValue(op.value);
    }
    case "insertPart": {
      const arr = op.collection === "messages" ? body.messages
        : op.collection === "input" ? body.input : null;
      if (!Array.isArray(arr) || !isIndex(op.index, arr.length - 1)) return false;
      const msg = arr[op.index];
      return msg !== null && typeof msg === "object" && Array.isArray(msg.content)
        && (op.at === "push" || op.at === "unshift") && validBlockValue(op.value);
    }
    case "spliceSystem":
      return Array.isArray(body.system) && isIndex(op.index, body.system.length)
        && validBlockValue(op.value);
    case "setGemini":
    case "insertGeminiPart": {
      const target = op.target === "request" ? body.request
        : op.target === "body" ? body : null;
      if (!target || typeof target !== "object") return false;
      if (op.key !== "system_instruction" && op.key !== "systemInstruction") return false;
      if (op.op === "setGemini") return validBlockValue(op.value);
      const sys = target[op.key];
      return !!sys && Array.isArray(sys.parts)
        && (op.at === "push" || op.at === "unshift") && validBlockValue(op.value);
    }
    case "setKiro": {
      const cs = body.conversationState;
      if (!cs || typeof cs !== "object" || typeof op.value !== "string") return false;
      if (op.source === "current") return !!cs.currentMessage?.userInputMessage;
      return Array.isArray(cs.history) && isIndex(op.index, cs.history.length - 1)
        && !!cs.history[op.index]?.userInputMessage;
    }
    default:
      return false;
  }
}

function applyPlan(body, op) {
  switch (op.op) {
    case "none":
      return;
    case "setBody":
      body[op.field] = op.value;
      return;
    case "setMessageContent":
      body[op.collection][op.index].content = op.value;
      return;
    case "insertMessage":
      body[op.collection].unshift(op.value);
      return;
    case "insertPart": {
      const content = body[op.collection][op.index].content;
      if (op.at === "unshift") content.unshift(op.value);
      else content.push(op.value);
      return;
    }
    case "spliceSystem":
      body.system.splice(op.index, 0, op.value);
      return;
    case "setGemini": {
      const target = op.target === "request" ? body.request : body;
      target[op.key] = op.value;
      return;
    }
    case "insertGeminiPart": {
      const target = op.target === "request" ? body.request : body;
      const parts = target[op.key].parts;
      if (op.at === "unshift") parts.unshift(op.value);
      else parts.push(op.value);
      return;
    }
    case "setKiro": {
      const cs = body.conversationState;
      const target = op.source === "current"
        ? cs.currentMessage.userInputMessage
        : cs.history[op.index].userInputMessage;
      target.content = op.value;
      return;
    }
    default:
      throw new Error(`op tidak dikenal: ${op.op}`);
  }
}

/** Plan mentah dari addon (bench/saksi); null bila addon/envelope gagal. */
export function systemInjectPlanJson(projectionJson) {
  const loaded = ensureAddon();
  if (typeof loaded?.systemInjectPlan !== "function") return null;
  try {
    const out = loaded.systemInjectPlan(projectionJson);
    return typeof out === "string" ? out : null;
  } catch {
    return null;
  }
}

/**
 * Jalur flag-nyala: plan Rust + apply, atau fallback JS asli sekali.
 * Selalu "tertangani" (fail-open); pemanggil tidak menjalankan JS lagi.
 */
export function tryNativeInject(body, format, prompt, position, createInstructions, fallback) {
  const runFallback = () => {
    stats.fallback += 1;
    fallback();
  };
  const projection = projectSystemInject(body, format, prompt, position, createInstructions);
  if (!projection) {
    runFallback();
    return;
  }
  let json;
  try {
    json = JSON.stringify(projection);
  } catch {
    runFallback();
    return;
  }
  const byteLength = typeof Buffer !== "undefined"
    ? Buffer.byteLength(json, "utf8")
    : json.length;
  if (byteLength > MAX_PROJECTION_BYTES) {
    runFallback();
    return;
  }
  const envelopeJson = systemInjectPlanJson(json);
  if (envelopeJson === null) {
    runFallback();
    return;
  }
  let op;
  try {
    const envelope = JSON.parse(envelopeJson);
    if (!envelope || typeof envelope !== "object" || typeof envelope.error === "string") {
      runFallback();
      return;
    }
    op = envelope.result;
  } catch {
    runFallback();
    return;
  }
  let valid = false;
  try {
    valid = validatePlan(body, op);
  } catch {
    valid = false;
  }
  if (!valid) {
    runFallback();
    return;
  }
  stats.native += 1;
  try {
    applyPlan(body, op);
  } catch {
    // Fail-open tanpa fallback ganda: cerminan injector asli yang
    // berhenti di operasi yang throw (frozen/setter/sealed).
  }
}
