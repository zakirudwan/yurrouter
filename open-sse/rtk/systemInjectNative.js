// YurRouter — jalur native injectSystemPrompt: plan Rust 0/1 op dari
// proyeksi field, apply JS ke referensi asli (batch system-inject).
//
// Opt-in: DEFAULT injector JS asli; native hanya bila
// YUR_NATIVE_SYSTEM_INJECT=1 persis (dibaca per panggilan, pola
// nativePlan.js). Addon dimuat malas hanya saat flag nyala.
//
// Kontrak fallback (fail-open, semantik asal tidak berubah):
// - Proyeksi SADAR-DISPATCH (REVISE P2): hanya cabang terpilih yang
//   dibaca/diseberangkan, urutan sniff cerminan injector asli (Kiro
//   tag/keberadaan -> label Claude/Gemini -> instructions string ->
//   messages[] -> input[] -> input string tag saja). Nilai cabang
//   tak terpakai tidak menyeberang dan getter/huge/lone-surrogate
//   di sana tidak memicu fallback; Kiro content hanya target
//   pertama, Gemini hanya holder+key terpilih, role/type hanya
//   enum relevan. Field terpilih dibaca lewat descriptor data
//   milik sendiri: getter, proxy, objek non-polos, properti
//   warisan (termasuk hole array berproto, REVISE P3), lone
//   surrogate, atau proyeksi melewati cap 1 MiB / 10000 item ->
//   tidak layak -> injector JS asli dijalankan SEKALI persis
//   seperti tanpa flag.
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
  if (!desc) {
    // Hole array: injector asli membaca nilai warisan rantai proto
    // (Array.prototype[i] hasil polusi) lewat iterasi/findIndex.
    // Hole berproto tidak boleh diproyeksikan sebagai absent ->
    // fallback JS asli (REVISE P3).
    let proto = Object.getPrototypeOf(arr);
    while (proto) {
      if (Object.getOwnPropertyDescriptor(proto, String(i))) {
        throw new Ineligible("hole proto");
      }
      proto = Object.getPrototypeOf(proto);
    }
    return { present: false, value: undefined };
  }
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
      // Sniff enum saja: injector hanya membandingkan role dengan
      // system/developer dan type dengan message; nilai role/type
      // lain (huge/lone-surrogate sekalipun) tidak menyeberang.
      const roleRead = readOwn(msg, "role");
      const role = (roleRead.value === "system" || roleRead.value === "developer")
        ? { t: "string", v: roleRead.value } : { t: "other" };
      const type = responses
        ? (readOwn(msg, "type").value === "message"
          ? { t: "string", v: "message" } : { t: "other" })
        : undefined;
      // Proyeksi minimal: content hanya dibaca injector untuk
      // system/developer (responses: hanya type message). Content
      // user/assistant/tool tidak menyeberang sama sekali.
      const relevant = role.t === "string" && (!responses || type.t === "string");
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
  // Cerminan injector: key dipilih dari KEPEMILIKAN system_instruction
  // (hasOwnProperty), bukan keberadaan di rantai proto. Hanya key
  // terpilih yang dibaca; key lain tidak disentuh sama sekali
  // (getter/huge/warisan di sana tidak memicu fallback).
  const hasSnake = !!Object.getOwnPropertyDescriptor(obj, "system_instruction");
  if (hasSnake) {
    return {
      hasSnake: true,
      snake: projectGeminiSys(readOwn(obj, "system_instruction"), state),
      camel: { t: "absent" },
    };
  }
  return {
    hasSnake: false,
    snake: { t: "absent" },
    camel: projectGeminiSys(readOwn(obj, "systemInstruction"), state),
  };
}

/**
 * Target Kiro pertama (satu-satunya content yang menyeberang).
 * read = descriptor userInputMessage yang sudah dibaca. Return
 * proyeksi user, atau null bila bukan target (falsy).
 */
function projectKiroTarget(read, state) {
  if (!read.present || !read.value) return null;
  const value = read.value;
  if (typeof value !== "object") {
    // Fungsi bisa membawa .content yang dibaca injector -> fallback.
    // Primitif truthy lain: content injector selalu "".
    if (typeof value === "function") throw new Ineligible("function kiro user");
    return { t: "truthy" };
  }
  traversable(value);
  return { t: "object", content: tagString(readOwn(value, "content"), state) };
}

/**
 * Sniff Kiro + (bila cabang Kiro terpilih) proyeksi target.
 * Urutan baca cerminan JS: isKiroBody memindai history sampai
 * user/assistant truthy pertama lalu currentMessage; injectKiro
 * memindai sampai user pertama lalu currentMessage. Gabungan
 * efektif: pindai history, berhenti total di user pertama
 * (item sesudahnya + currentMessage tidak dibaca), assistant
 * hanya dibaca sampai sniff terbukti, currentMessage hanya
 * dibaca bila tidak ada target history. Content hanya target
 * pertama yang menyeberang.
 * Return { isKiro, projection } — projection hanya bermakna
 * untuk cabang Kiro; pemanggil menggantinya tag absent bila
 * cabang lain terpilih.
 */
function sniffKiro(body, format, state) {
  const read = readOwn(body, "conversationState");
  if (!read.present) return { isKiro: false, projection: { t: "absent" } };
  const cs = read.value;
  if (cs === null || typeof cs !== "object") {
    // Label kiro: injectKiro tetap membaca cs.history pada fungsi
    // -> fallback. Selain itu cs primitif/fungsi bukan Kiro.
    if (typeof cs === "function" && format === "kiro") {
      throw new Ineligible("function conversationState");
    }
    return { isKiro: false, projection: { t: "other" } };
  }
  traversable(cs);
  const historyRead = readOwn(cs, "history");
  let history;
  let isKiro = false;
  let targetFound = false;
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
        const userRead = readOwn(item, "userInputMessage");
        const target = projectKiroTarget(userRead, state);
        if (target) {
          items.push({ user: target, assistant: false });
          isKiro = true;
          targetFound = true;
          break; // item sesudah target + current tidak dibaca JS
        }
        // Assistant hanya untuk sniff, dan hanya sampai terbukti.
        const assistant = isKiro ? false : !!readOwn(item, "assistantResponseMessage").value;
        if (assistant) isKiro = true;
        items.push({ user: { t: "absent" }, assistant });
      } else if (typeof item === "function") {
        throw new Ineligible("function kiro item");
      } else {
        items.push({ user: { t: "absent" }, assistant: false });
      }
    }
    history = { t: "array", items };
  }
  let current = { t: "absent" };
  if (!targetFound) {
    const currentRead = readOwn(cs, "currentMessage");
    if (!currentRead.present || currentRead.value === null
      || typeof currentRead.value !== "object") {
      if (typeof currentRead.value === "function") {
        throw new Ineligible("function currentMessage");
      }
      current = { t: currentRead.present ? "other" : "absent" };
    } else {
      traversable(currentRead.value);
      const target = projectKiroTarget(
        readOwn(currentRead.value, "userInputMessage"), state);
      if (target) isKiro = true;
      current = { t: "object", user: target ?? { t: "absent" } };
    }
  }
  return { isKiro, projection: { t: "object", history, current } };
}

const ABSENT = () => ({ t: "absent" });

/**
 * Proyeksi SADAR-DISPATCH field cabang terpilih; null bila tidak
 * layak (getter/proxy/non-polos/lone-surrogate/cap di cabang
 * terpilih). Urutan dispatch cerminan persis injector asli:
 * Kiro (sniff bentuk / label) -> Claude -> Gemini -> instructions
 * string -> messages[] -> input[] -> input string (tag saja).
 * Field tak terpilih = tag absent, nilainya tidak dibaca sama
 * sekali. Diekspor untuk generator golden + bench; jalur
 * produksi lewat tryNativeInject.
 */
export function projectSystemInject(body, format, prompt, position, createInstructions) {
  try {
    if (!body || typeof body !== "object" || typeof prompt !== "string") return null;
    const state = { items: 0, bytes: 0 };
    stringSafe(prompt, state);
    // Sniff enum saja: format/position hanya dibandingkan injector
    // dengan label dikenal; nilai lain tidak menyeberang.
    const formatTag = ["kiro", "claude", "gemini", "gemini-cli", "vertex", "antigravity"]
      .includes(format) ? format : null;
    const positionTag = position === "prepend" ? "prepend" : null;
    const projectedBody = {
      instructions: ABSENT(),
      messages: ABSENT(),
      input: ABSENT(),
      system: ABSENT(),
      request: ABSENT(),
      hasSnake: false,
      snake: ABSENT(),
      camel: ABSENT(),
      conversationState: ABSENT(),
    };
    // CLAUDE_SYSTEM_PROMPT hanya menyeberang untuk blok system
    // Claude terpilih (satu-satunya pemakai di Rust).
    let claudeSystemPrompt = "";
    const finish = () => ({
      v: 1,
      format: formatTag,
      prompt,
      position: positionTag,
      createInstructions: !!createInstructions,
      claudeSystemPrompt,
      body: projectedBody,
    });
    // Prompt kosong: injector asli no-op sebelum membaca field apa pun.
    if (!prompt) return finish();
    traversable(body);

    const kiro = sniffKiro(body, format, state);
    if (kiro.isKiro || format === "kiro") {
      projectedBody.conversationState = kiro.projection;
      return finish();
    }
    if (format === "claude") {
      const system = projectClaudeSystem(readOwn(body, "system"), state);
      projectedBody.system = system;
      if (system.t === "array") {
        claudeSystemPrompt = stringSafe(CLAUDE_SYSTEM_PROMPT, state);
      }
      return finish();
    }
    if (format === "gemini" || format === "gemini-cli"
      || format === "vertex" || format === "antigravity") {
      // Holder terpilih saja: body.request bila objek, selain itu
      // body. Sniff request hanya tag/keberadaan.
      const requestRead = readOwn(body, "request");
      if (requestRead.present && requestRead.value !== null
        && typeof requestRead.value === "object") {
        traversable(requestRead.value);
        projectedBody.request = { t: "object", ...projectGeminiHolder(requestRead.value, state) };
      } else {
        projectedBody.request = requestRead.present ? { t: "other" } : ABSENT();
        Object.assign(projectedBody, projectGeminiHolder(body, state));
      }
      return finish();
    }
    const instructionsRead = readOwn(body, "instructions");
    if (typeof instructionsRead.value === "string") {
      projectedBody.instructions = {
        t: "string", v: stringSafe(instructionsRead.value, state),
      };
      return finish();
    }
    projectedBody.instructions = instructionsRead.present ? { t: "other" } : ABSENT();
    const messagesRead = readOwn(body, "messages");
    if (Array.isArray(messagesRead.value)) {
      projectedBody.messages = projectMessages(messagesRead, state, false);
      return finish();
    }
    projectedBody.messages = messagesRead.present ? { t: "other" } : ABSENT();
    const inputRead = readOwn(body, "input");
    if (Array.isArray(inputRead.value)) {
      projectedBody.input = projectMessages(inputRead, state, true);
      return finish();
    }
    if (typeof inputRead.value === "string") {
      // Tag saja: nilai input string tidak pernah dipakai injector.
      projectedBody.input = { t: "string" };
      return finish();
    }
    projectedBody.input = inputRead.present ? { t: "other" } : ABSENT();
    return finish();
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
