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

// ─── Intrinsik import (FIX3 kelas intrinsik) ────────────────────────
//
// Semua intrinsik yang DIPAKAI jalur native ditangkap saat modul
// dimuat dan dicek native code; yang bukan (polusi sebelum
// import) = null = tidak layak (pola ARRAY_INTRINSICS di
// bawah), pemakaiannya melempar Ineligible -> fallback JS asli
// sekali. BATAS bootstrap (FIX4): cek native code itu sendiri
// bertumpu pada Function.prototype.toString +
// String.prototype.indexOf apa adanya saat import, dan binding
// global/prototipe (Array/Object/JSON/Set/Buffer) diasumsikan
// utuh saat import — polusi SEBELUM import yang memalsukan
// bootstrap itu bisa lolos cek, jadi "native code" di sini
// bukan bukti mutlak dan "tidak layak" hanya berlaku di bawah
// asumsi bootstrap utuh, bukan selamanya tanpa syarat. Polusi
// SESUDAH import tidak dikonsumsi native: pemakaian internal
// lewat tangkapan ini (push internal diganti index-assign,
// Math.min diganti ternary, dispatch switch manual, serialisasi
// proyeksi manual tanpa lookup toJSON implisit JSON.stringify
// — FIX4), sedangkan intrinsik yang DIPANGGIL injector JS asli
// diasert persis di titik panggil JS (chat-script:
// Array.isArray sesudah body valid sebelum turns, norm.push
// turn-valid pertama, JSON.stringify + descriptor toJSON
// Object/Array.prototype di titik sameSeq) supaya polusi hanya
// dikonsumsi JS asli sekali lewat fallback.
const FUNCTION_TO_STRING = Function.prototype.toString;
const STRING_INDEX_OF = String.prototype.indexOf;
function captureIntrinsic(fn) {
  try {
    return typeof fn === "function"
      && STRING_INDEX_OF.call(FUNCTION_TO_STRING.call(fn), "[native code]") !== -1
      ? fn : null;
  } catch {
    return null;
  }
}
const ARRAY_CTOR = captureIntrinsic(Array);
const ARRAY_PROTOTYPE = Array.prototype;
const OBJECT_CTOR = captureIntrinsic(Object);
const OBJECT_PROTOTYPE = Object.prototype;
const JSON_OBJ = JSON;
const SET_CTOR = captureIntrinsic(Set);
const ARRAY_IS_ARRAY = captureIntrinsic(Array.isArray);
const ARRAY_PUSH = captureIntrinsic(Array.prototype.push);
const OBJECT_GOPD = captureIntrinsic(Object.getOwnPropertyDescriptor);
const OBJECT_GPO = captureIntrinsic(Object.getPrototypeOf);
const OBJECT_KEYS = captureIntrinsic(Object.keys);
const JSON_STRINGIFY = captureIntrinsic(JSON.stringify);
const JSON_PARSE = captureIntrinsic(JSON.parse);
const NUMBER_IS_INTEGER = captureIntrinsic(Number.isInteger);
const IS_PROXY = captureIntrinsic(types.isProxy);
const SET_HAS = captureIntrinsic(Set.prototype.has);
const SET_ADD = captureIntrinsic(Set.prototype.add);
const SET_DELETE = captureIntrinsic(Set.prototype.delete);
const SYMBOL_ITERATOR = Symbol.iterator;
const SYMBOL_SPECIES = Symbol.species;
const STRING_PROTOTYPE = String.prototype;
const STRING_STARTS_WITH = captureIntrinsic(String.prototype.startsWith);
const STRING_ENDS_WITH = captureIntrinsic(String.prototype.endsWith);
const STRING_CHAR_CODE_AT = captureIntrinsic(String.prototype.charCodeAt);
// Buffer.byteLength bukan native code (JS Node): tangkap
// identitasnya saja, polusi sesudah import tidak dikonsumsi.
// Polusi sebelum import tidak terdeteksi identitasnya (batas
// bootstrap di atas); dampaknya dibatasi di
// projectionByteLength: throw/nilai bukan number masuk akal
// -> fallback JS asli, bukan lolos keluar injector / lolos cap.
const BUFFER_BYTE_LENGTH = typeof Buffer !== "undefined"
  && typeof Buffer.byteLength === "function" ? Buffer.byteLength : null;

function intrinsicOrThrow(fn) {
  if (!fn) throw new Ineligible("intrinsic unresolved");
  return fn;
}
function isProxyValue(value) {
  return intrinsicOrThrow(IS_PROXY)(value);
}
function arrayIsArray(value) {
  return intrinsicOrThrow(ARRAY_IS_ARRAY)(value);
}
function gopd(obj, key) {
  return intrinsicOrThrow(OBJECT_GOPD)(obj, key);
}
function gpo(obj) {
  return intrinsicOrThrow(OBJECT_GPO)(obj);
}
/** Nilai own data property tanpa memicu getter / warisan proto. */
function ownValue(obj, key) {
  const desc = gopd(obj, key);
  return desc && gopd(desc, "value") ? desc.value : undefined;
}
/**
 * Intrinsik yang dipanggil JS asli lewat binding global
 * (Array.isArray / JSON.stringify): binding global + properti
 * harus persis tangkapan import, descriptor-only tanpa memicu
 * getter polusi. Bukan -> Ineligible (fallback JS asli sekali,
 * yang mengonsumsi polusi itu di titik panggilnya).
 */
function assertGlobalIntrinsic(globalKey, capturedObj, propKey, capturedFn) {
  if (!capturedFn) throw new Ineligible("intrinsic unresolved");
  const globalDesc = gopd(globalThis, globalKey);
  if (!globalDesc || !gopd(globalDesc, "value")
    || globalDesc.value !== capturedObj) {
    throw new Ineligible("global intrinsic polluted");
  }
  const propDesc = gopd(capturedObj, propKey);
  if (!propDesc || !gopd(propDesc, "value")
    || propDesc.value !== capturedFn) {
    throw new Ineligible("intrinsic polluted");
  }
}
function assertJsArrayIsArray() {
  assertGlobalIntrinsic("Array", ARRAY_CTOR, "isArray", ARRAY_IS_ARRAY);
}
function assertJsJsonStringify() {
  assertGlobalIntrinsic("JSON", JSON_OBJ, "stringify", JSON_STRINGIFY);
}
/** Method String.prototype yang dipanggil JS asli (Kiro SEP). */
function assertJsStringMethod(key, capturedFn) {
  if (!capturedFn) throw new Ineligible("intrinsic unresolved");
  const desc = gopd(STRING_PROTOTYPE, key);
  if (!desc || !gopd(desc, "value") || desc.value !== capturedFn) {
    throw new Ineligible("string method polluted");
  }
}

/**
 * toJSON implisit JSON.stringify (FIX4): stringify tangkapan
 * import tetap lookup toJSON lewat prototipe, jadi descriptor
 * toJSON apa pun pada Object/Array.prototype (aslinya absent)
 * di titik sameSeq JS -> Ineligible, fallback JS asli yang
 * mengonsumsinya persis seperti tanpa flag. Descriptor-only,
 * getter polusi tidak dipicu native.
 */
function assertNoProtoToJson() {
  if (gopd(OBJECT_PROTOTYPE, "toJSON") || gopd(ARRAY_PROTOTYPE, "toJSON")) {
    throw new Ineligible("proto toJSON polluted");
  }
}

/**
 * Serialisasi proyeksi MANUAL tanpa toJSON (FIX4): proyeksi
 * objek/array polos buatan internal, tapi JSON.stringify
 * tangkapan tetap memanggil Object/Array.prototype.toJSON
 * polusi (pengubah proyeksi / throw-first terkonsumsi native,
 * termasuk di titik yang JS asli tidak pernah stringify).
 * Serializer ini hanya membaca descriptor data own + kunci
 * enumerable tangkapan; string/number primitif lewat stringify
 * tangkapan (primitif tidak lookup toJSON). Hasil byte-identik
 * JSON.stringify untuk bentuk proyeksi (kunci urutan
 * Object.keys, undefined di objek dilewati / di array null).
 */
function stringifyProjection(value) {
  if (value === null) return "null";
  const kind = typeof value;
  if (kind === "string" || kind === "number") {
    return intrinsicOrThrow(JSON_STRINGIFY)(value);
  }
  if (kind === "boolean") return value ? "true" : "false";
  if (kind !== "object") throw new Ineligible("projection non-plain");
  if (arrayIsArray(value)) {
    let out = "[";
    for (let i = 0; i < value.length; i++) {
      if (i) out += ",";
      const desc = gopd(value, `${i}`);
      const el = desc && gopd(desc, "value") ? desc.value : undefined;
      out += el === undefined ? "null" : stringifyProjection(el);
    }
    return `${out}]`;
  }
  const keys = intrinsicOrThrow(OBJECT_KEYS)(value);
  let out = "{";
  let first = true;
  for (let ki = 0; ki < keys.length; ki++) {
    const key = keys[ki];
    const desc = gopd(value, key);
    if (!desc || !gopd(desc, "value") || desc.value === undefined) continue;
    if (!first) out += ",";
    first = false;
    out += `${intrinsicOrThrow(JSON_STRINGIFY)(key)}:${stringifyProjection(desc.value)}`;
  }
  return `${out}}`;
}

/**
 * Panjang byte UTF-8 proyeksi, atau null bila tidak layak
 * (fallback JS asli). Buffer.byteLength tangkapan identitas
 * bisa fungsi polusi sebelum import (FIX4 P3): throw wajib
 * ditangkap di sini — caller injector tanpa try — dan nilai
 * wajib number integer dalam rentang masuk akal UTF-8
 * [json.length, 3*json.length]; string/NaN/negatif/0/huge di
 * luar rentang = sampah -> null. Palsu yang mengembalikan
 * angka dalam rentang tidak terdeteksi (cap saja; proyeksi
 * sudah dibatasi state bytes/items saat dibangun).
 */
function projectionByteLength(json) {
  if (!BUFFER_BYTE_LENGTH) return json.length;
  let byteLength;
  try {
    byteLength = BUFFER_BYTE_LENGTH(json, "utf8");
  } catch {
    return null;
  }
  if (typeof byteLength !== "number" || !NUMBER_IS_INTEGER
    || !NUMBER_IS_INTEGER(byteLength)
    || byteLength < json.length || byteLength > json.length * 3) {
    return null;
  }
  return byteLength;
}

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
    const candidateList = candidates();
    for (let ci = 0; ci < candidateList.length; ci++) {
      const candidate = candidateList[ci];
      try {
        const loaded = require(candidate);
        if (typeof loaded?.hello !== "function" || loaded.hello() !== HELLO) {
          throw new Error(`addon ${candidate} tidak menjawab hello() yang diharapkan`);
        }
        addon = loaded;
        break;
      } catch (error) {
        errors[errors.length] = `${candidate}: ${error?.message || error}`;
      }
    }
    if (!addon) {
      loadError = "";
      for (let ei = 0; ei < errors.length; ei++) {
        loadError += (ei ? "; " : "") + errors[ei];
      }
    }
  } catch (error) {
    loadError = `${error?.message || error}`;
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
    const code = intrinsicOrThrow(STRING_CHAR_CODE_AT).call(value, i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = intrinsicOrThrow(STRING_CHAR_CODE_AT).call(value, i + 1);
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
  if (isProxyValue(value)) throw new Ineligible("proxy");
  if (arrayIsArray(value)) {
    const proto = gpo(value);
    if (proto !== ARRAY_PROTOTYPE && proto !== null) throw new Ineligible("array subclass");
    return true;
  }
  const proto = gpo(value);
  if (proto !== OBJECT_PROTOTYPE && proto !== null) throw new Ineligible("non-plain");
  return true;
}

/**
 * Baca properti data milik sendiri tanpa memicu getter. Absent hanya
 * sah bila tidak ada di rantai prototipe (warisan = fallback, karena
 * injector asli akan membacanya). Return {present, value}.
 */
function readOwn(obj, key) {
  const desc = gopd(obj, key);
  if (!desc) {
    let proto = gpo(obj);
    while (proto) {
      if (gopd(proto, key)) {
        throw new Ineligible("inherited");
      }
      proto = gpo(proto);
    }
    return { present: false, value: undefined };
  }
  if (!gopd(desc, "value")) throw new Ineligible("getter");
  return { present: true, value: desc.value };
}

function tagString(read, state) {
  if (!read.present) return { t: "absent" };
  if (typeof read.value === "string") return { t: "string", v: stringSafe(read.value, state) };
  return { t: "other" };
}

function elementAt(arr, i) {
  const desc = gopd(arr, `${i}`);
  if (!desc) {
    // Hole array: injector asli membaca nilai warisan rantai proto
    // (Array.prototype[i] hasil polusi) lewat iterasi/findIndex.
    // Hole berproto tidak boleh diproyeksikan sebagai absent ->
    // fallback JS asli (REVISE P3).
    let proto = gpo(arr);
    while (proto) {
      if (gopd(proto, `${i}`)) {
        throw new Ineligible("hole proto");
      }
      proto = gpo(proto);
    }
    return { present: false, value: undefined };
  }
  if (!gopd(desc, "value")) throw new Ineligible("getter element");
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
      items[items.length] = { text: tagString(readOwn(part, "text"), state) };
    } else if (typeof part === "function") {
      throw new Ineligible("function part");
    } else {
      items[items.length] = { text: { t: "absent" } };
    }
  }
  return items;
}

function projectContent(read, state) {
  if (!read.present) return { t: "other" };
  const value = read.value;
  if (typeof value === "string") return { t: "string", v: stringSafe(value, state) };
  if (arrayIsArray(value)) {
    if (isProxyValue(value)) throw new Ineligible("proxy");
    traversable(value);
    return { t: "array", items: projectParts(value, state) };
  }
  return { t: "other" };
}

function projectMessages(read, state, responses) {
  if (!read.present) return { t: "absent" };
  const arr = read.value;
  if (!arrayIsArray(arr)) return { t: "other" };
  if (isProxyValue(arr)) throw new Ineligible("proxy");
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
      items[items.length] = item;
    } else if (typeof msg === "function") {
      throw new Ineligible("function message");
    } else {
      items[items.length] = { t: "other" };
    }
  }
  return { t: "array", items };
}

function projectClaudeSystem(read, state) {
  if (!read.present) return { t: "absent" };
  const value = read.value;
  if (typeof value === "string") return { t: "string", v: stringSafe(value, state) };
  if (!arrayIsArray(value)) return { t: "other" };
  if (isProxyValue(value)) throw new Ineligible("proxy");
  traversable(value);
  const items = [];
  for (let i = 0; i < value.length; i++) {
    countItem(state);
    const el = elementAt(value, i);
    const block = el.present ? el.value : undefined;
    if (block !== null && typeof block === "object") {
      traversable(block);
      items[items.length] = {
        text: tagString(readOwn(block, "text"), state),
        cache: !!readOwn(block, "cache_control").value,
      };
    } else if (typeof block === "function") {
      throw new Ineligible("function block");
    } else {
      items[items.length] = { text: { t: "absent" }, cache: false };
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
  if (!parts.present || !arrayIsArray(parts.value)) {
    return { t: "object", parts: { t: "other" } };
  }
  if (isProxyValue(parts.value)) throw new Ineligible("proxy");
  traversable(parts.value);
  return { t: "object", parts: { t: "array", items: projectParts(parts.value, state) } };
}

function projectGeminiHolder(obj, state) {
  // Cerminan injector: key dipilih dari KEPEMILIKAN system_instruction
  // (hasOwnProperty), bukan keberadaan di rantai proto. Hanya key
  // terpilih yang dibaca; key lain tidak disentuh sama sekali
  // (getter/huge/warisan di sana tidak memicu fallback).
  const hasSnake = !!gopd(obj, "system_instruction");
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
  } else if (!arrayIsArray(historyRead.value)) {
    history = { t: "other" };
  } else {
    const arr = historyRead.value;
    if (isProxyValue(arr)) throw new Ineligible("proxy");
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
          items[items.length] = { user: target, assistant: false };
          isKiro = true;
          targetFound = true;
          break; // item sesudah target + current tidak dibaca JS
        }
        // Assistant hanya untuk sniff, dan hanya sampai terbukti.
        const assistant = isKiro ? false : !!readOwn(item, "assistantResponseMessage").value;
        if (assistant) isKiro = true;
        items[items.length] = { user: { t: "absent" }, assistant };
      } else if (typeof item === "function") {
        throw new Ineligible("function kiro item");
      } else {
        items[items.length] = { user: { t: "absent" }, assistant: false };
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
    // Switch manual, bukan Array.prototype.includes (FIX2-3
    // kelas sama): polusi includes tidak mengubah tag.
    let formatTag = null;
    switch (format) {
      case "kiro":
      case "claude":
      case "gemini":
      case "gemini-cli":
      case "vertex":
      case "antigravity":
        formatTag = format;
        break;
      default:
        break;
    }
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
        const holder = projectGeminiHolder(body, state);
        projectedBody.hasSnake = holder.hasSnake;
        projectedBody.snake = holder.snake;
        projectedBody.camel = holder.camel;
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
    if (arrayIsArray(messagesRead.value)) {
      projectedBody.messages = projectMessages(messagesRead, state, false);
      return finish();
    }
    projectedBody.messages = messagesRead.present ? { t: "other" } : ABSENT();
    const inputRead = readOwn(body, "input");
    if (arrayIsArray(inputRead.value)) {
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
  return intrinsicOrThrow(NUMBER_IS_INTEGER)(v) && v >= 0 && v <= len;
}

function validBlockValue(v) {
  return v !== null && typeof v === "object" && !arrayIsArray(v);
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
      return arrayIsArray(arr) && isIndex(op.index, arr.length - 1)
        && (typeof op.value === "string" || arrayIsArray(op.value));
    }
    case "insertMessage": {
      const arr = op.collection === "messages" ? body.messages
        : op.collection === "input" ? body.input : null;
      return arrayIsArray(arr) && validBlockValue(op.value);
    }
    case "insertPart": {
      const arr = op.collection === "messages" ? body.messages
        : op.collection === "input" ? body.input : null;
      if (!arrayIsArray(arr) || !isIndex(op.index, arr.length - 1)) return false;
      const msg = arr[op.index];
      return msg !== null && typeof msg === "object" && arrayIsArray(msg.content)
        && (op.at === "push" || op.at === "unshift") && validBlockValue(op.value);
    }
    case "spliceSystem":
      return arrayIsArray(body.system) && isIndex(op.index, body.system.length)
        && validBlockValue(op.value);
    case "setGemini":
    case "insertGeminiPart": {
      const target = op.target === "request" ? body.request
        : op.target === "body" ? body : null;
      if (!target || typeof target !== "object") return false;
      if (op.key !== "system_instruction" && op.key !== "systemInstruction") return false;
      if (op.op === "setGemini") return validBlockValue(op.value);
      const sys = target[op.key];
      return !!sys && arrayIsArray(sys.parts)
        && (op.at === "push" || op.at === "unshift") && validBlockValue(op.value);
    }
    case "setKiro": {
      const cs = body.conversationState;
      if (!cs || typeof cs !== "object" || typeof op.value !== "string") return false;
      if (op.source === "current") return !!cs.currentMessage?.userInputMessage;
      return arrayIsArray(cs.history) && isIndex(op.index, cs.history.length - 1)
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
    // Manual tanpa toJSON implisit (FIX4, kelas sama
    // chat-script): polusi proto toJSON tidak dikonsumsi.
    json = stringifyProjection(projection);
  } catch {
    runFallback();
    return;
  }
  const byteLength = projectionByteLength(json);
  if (byteLength === null || byteLength > MAX_PROJECTION_BYTES) {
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
    const envelope = intrinsicOrThrow(JSON_PARSE)(envelopeJson);
    // "error" hadir bentuk apa pun = envelope rusak, selaras
    // chat-script P3b (bukan hanya string).
    if (!envelope || typeof envelope !== "object" || gopd(envelope, "error")) {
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

// ─── Chat-script native (batch chat-script) ──────────────────────────
//
// Jalur native injectChatScript: plan Rust 0/1 op dari proyeksi
// SADAR-DISPATCH per label format, apply JS satu operasi ke
// referensi asli. Opt-in terpisah YUR_NATIVE_CHAT_SCRIPT=1 persis
// (per panggilan), addon malas (ensureAddon bersama di atas).
//
// PRIVASI: isi turns TIDAK menyeberang (hanya role enum + panjang
// content; content asli tetap di JS untuk membangun seq saat
// apply). Isi body tidak menyeberang: role/type enum saja,
// boolean tool-result/previous_response_id/conversation/
// modelId-presence, dan boolean alreadyInjected/idempotent dari
// perbandingan eksak JS (kunci+urutan+nilai) sesudah
// descriptor-walk membuktikan data polos — slice kepala sameSeq
// tidak menyeberang. Cabang tak terpilih dan ekor sesudah
// idx+seq tidak dibaca/diseberangkan; urutan baca + titik berhenti
// cerminan injector asli (termasuk scan modelId Kiro: getter
// sesudah modelId ketemu tidak fallback, sebelum wajib fallback).
//
// Fallback JS asli SEKALI: proyeksi tidak layak (getter/proxy/
// non-polos/warisan proto/hole berproto di cabang terpilih,
// function/String-object hanya di posisi yang ditraversal —
// turn/content turns/item; role String-object/function pada
// item body hanya enum "other" -> native none identik JS —
// override method array yang dipanggil JS asli (REVISE P2 +
// FIX2: iterator/slice/some/find/every/map di titik persis JS
// memanggilnya, own constructor/resolusi species slice+map
// bukan intrinsik import; dispatch format switch manual,
// bukan Array.prototype.includes; FIX3 kelas intrinsik:
// intrinsik yang dipakai native ditangkap import native-code
// — Array.isArray/push internal index-assign/JSON.stringify+
// parse/Object GOPD+GPO+keys/Set/types.isProxy, Math.min
// ternary — dan yang dipanggil JS asli diasert di titik
// persis: Array.isArray sesudah body valid sebelum turns,
// norm.push turn-valid pertama, JSON.stringify titik sameSeq,
// startsWith/endsWith Kiro sesudah exact mismatch; presisi
// titik tak terpanggil tetap native; FIX4 toJSON implisit:
// serialisasi proyeksi manual tanpa toJSON, descriptor toJSON
// Object/Array.prototype diasert di titik sameSeq, own toJSON
// elemen head/nested fallback di walkPlain; Buffer.byteLength
// throw/nilai sampah -> fallback di kedua injector), cap
// proyeksi 1MiB/10000
// item hanya yang dipindai), addon
// hilang/throw, envelope rusak/"error" hadir bentuk apa pun
// (REVISE P3b), plan invalid (divalidasi sebelum mutasi). Apply throw
// mutasi (frozen/sealed/setter) = return false fail-open TANPA
// fallback ganda; asert intrinsik apply throw (native-only,
// sebelum mutasi) = fallback JS asli sekali, bukan false.
// Kiro history absent dibuat [] lalu unshift throw -> []
// tertinggal, sama seperti JS asli. Hole bersih = undefined.
// Lone surrogate di nilai non-enum/tag tidak fallback (tidak
// menyeberang). Null-proto objek boleh; array relevan
// null-proto fallback (method JS tak ter-resolve, REVISE P2).

/**
 * Label format chat-script sah -> tag, selain itu null. Switch
 * manual, BUKAN Array.prototype.includes (FIX2-3): polusi
 * includes tidak boleh mengubah dispatch label.
 */
function chatFormatTag(format) {
  switch (format) {
    case "openai":
    case "ollama":
    case "cursor":
    case "claude":
    case "gemini":
    case "gemini-cli":
    case "vertex":
    case "antigravity":
    case "commandcode":
    case "openai-responses":
    case "openai-response":
    case "codex":
    case "kiro":
      return format;
    default:
      return null;
  }
}

export function chatScriptNativeEnabled() {
  return process.env.YUR_NATIVE_CHAT_SCRIPT === "1";
}

/** true bila opt-in aktif, addon termuat, dan membawa chatScriptPlan. */
export function isChatScriptNative() {
  return chatScriptNativeEnabled()
    && typeof ensureAddon()?.chatScriptPlan === "function";
}

/** Alasan native tidak dipakai (null bila native aktif). */
export function chatScriptNativeLoadError() {
  if (!chatScriptNativeEnabled()) {
    return "native opt-in mati (default fallback); set YUR_NATIVE_CHAT_SCRIPT=1 untuk native";
  }
  if (typeof ensureAddon()?.chatScriptPlan !== "function") {
    return loadError || "addon termuat tanpa chatScriptPlan (binary lama)";
  }
  return null;
}

const chatStats = { native: 0, fallback: 0 };

/** Saksi jalur chat-script: plan Rust vs fallback JS. */
export function chatScriptNativeStats() {
  return { ...chatStats };
}

/**
 * Intrinsik method array yang DIPANGGIL injector asli pada array
 * relevan (REVISE P2): turns[Symbol.iterator] (for-of),
 * arr.slice (sameSeq), content.some (gerbang tool-result),
 * history.find (scan modelId Kiro), seq.every (idempotensi
 * Kiro, hanya bila history.length >= seq.length), norm.map
 * (seq dibangun JS sekali; native dua kali proyeksi+apply),
 * norm.push (FIX3, hanya turn-valid pertama yang diasert;
 * push internal native diganti index-assign).
 * Override own maupun polusi
 * Array.prototype mengubah return/mutasi JS asli, jadi wajib
 * fallback; own splice/unshift tidak, karena apply native
 * memanggil method yang sama pada array yang sama (identik).
 * Intrinsik ditangkap saat modul dimuat; yang bukan native code
 * (polusi sebelum import) diperlakukan tidak layak — di bawah
 * asumsi bootstrap utuh saat import (batas FIX4 di atas).
 */
const ARRAY_INTRINSICS = {
  slice: captureIntrinsic(ARRAY_PROTOTYPE.slice),
  some: captureIntrinsic(ARRAY_PROTOTYPE.some),
  find: captureIntrinsic(ARRAY_PROTOTYPE.find),
  every: captureIntrinsic(ARRAY_PROTOTYPE.every),
  map: captureIntrinsic(ARRAY_PROTOTYPE.map),
  push: ARRAY_PUSH,
  [SYMBOL_ITERATOR]: captureIntrinsic(ARRAY_PROTOTYPE[SYMBOL_ITERATOR]),
};

/**
 * Method `key` pada array relevan harus ter-resolve persis ke
 * intrinsik Array.prototype: own property apa pun (data/getter,
 * tanpa memicu getter), proto null (method tak ter-resolve, JS
 * throw), atau Array.prototype[key] bukan intrinsik (polusi
 * nilai/getter/dihapus) -> Ineligible (fallback JS asli sekali).
 * `arr` null = array segar buatan JS asli (history absent):
 * hanya polusi proto yang relevan.
 */
function assertArrayMethod(arr, key) {
  if (!ARRAY_INTRINSICS[key]) {
    throw new Ineligible("array method unresolved");
  }
  if (arr) {
    if (gopd(arr, key)) {
      throw new Ineligible("array method override");
    }
    if (gpo(arr) === null) {
      throw new Ineligible("array method unresolved");
    }
  }
  const desc = gopd(ARRAY_PROTOTYPE, key);
  if (!desc || !gopd(desc, "value") || desc.value !== ARRAY_INTRINSICS[key]) {
    throw new Ineligible("array method polluted");
  }
}

/**
 * Intrinsik resolusi species ditangkap saat import: konstruktor
 * Array.prototype.constructor + getter Array[Symbol.species],
 * keduanya wajib native code (polusi sebelum import = tidak
 * layak di bawah asumsi bootstrap utuh, pola ARRAY_INTRINSICS).
 */
let ARRAY_CONSTRUCTOR = null;
let ARRAY_SPECIES_GET = null;
{
  const ctorDesc = gopd(ARRAY_PROTOTYPE, "constructor");
  const ctor = ctorDesc && gopd(ctorDesc, "value") ? ctorDesc.value : null;
  if (captureIntrinsic(ctor)) {
    const speciesDesc = gopd(ctor, SYMBOL_SPECIES);
    const speciesGet = speciesDesc ? ownValue(speciesDesc, "get") : undefined;
    if (speciesDesc && ownValue(speciesDesc, "set") === undefined
      && captureIntrinsic(speciesGet)) {
      ARRAY_CONSTRUCTOR = ctor;
      ARRAY_SPECIES_GET = speciesGet;
    }
  }
}

/**
 * ArraySpeciesCreate slice/map membaca arr.constructor lalu
 * constructor[Symbol.species] (FIX2-4). Wajib fallback bila:
 * own constructor hadir bentuk apa pun pada array relevan
 * (tanpa memicu getter-nya), atau resolusi species bukan
 * intrinsik import (Array.prototype.constructor polusi/
 * getter/dihapus, Array[Symbol.species] diganti). Pemeriksaan
 * descriptor saja; getter polusi hanya dipicu JS asli sekali.
 * `arr` null = array segar (norm): hanya resolusi proto.
 */
function assertArraySpecies(arr) {
  if (arr && gopd(arr, "constructor")) {
    throw new Ineligible("array own constructor");
  }
  if (!ARRAY_CONSTRUCTOR) throw new Ineligible("array species unresolved");
  const ctorDesc = gopd(ARRAY_PROTOTYPE, "constructor");
  if (!ctorDesc || !gopd(ctorDesc, "value") || ctorDesc.value !== ARRAY_CONSTRUCTOR) {
    throw new Ineligible("array constructor polluted");
  }
  const speciesDesc = gopd(ARRAY_CONSTRUCTOR, SYMBOL_SPECIES);
  if (!speciesDesc || ownValue(speciesDesc, "get") !== ARRAY_SPECIES_GET
    || ownValue(speciesDesc, "set") !== undefined) {
    throw new Ineligible("array species polluted");
  }
}

function enumRole(value) {
  return value === "system" || value === "developer" || value === "user"
    ? value : "other";
}

/** Warisan prototipe primitif (mis. String.prototype.role polusi). */
function primitiveInherited(value, key) {
  let proto = gpo(intrinsicOrThrow(OBJECT_CTOR)(value));
  while (proto) {
    if (gopd(proto, key)) return true;
    proto = gpo(proto);
  }
  return false;
}

/**
 * Baca properti seperti `value?.key` injector asli, tanpa memicu
 * getter: fungsi/non-polos/proxy/warisan -> Ineligible (fallback).
 * Primitif: hanya polusi prototipe yang memicu fallback.
 */
function readProp(value, key) {
  if (value === null || value === undefined) {
    return { present: false, value: undefined };
  }
  if (typeof value === "function") throw new Ineligible("function traversal");
  if (typeof value !== "object") {
    if (primitiveInherited(value, key)) throw new Ineligible("primitive inherited");
    if (key === "length" && typeof value === "string") {
      return { present: true, value: value.length };
    }
    return { present: false, value: undefined };
  }
  traversable(value);
  return readOwn(value, key);
}

/** Objek/array non-polos atau proxy sebagai nilai terpilih. */
function assertPlainValue(value) {
  if (typeof value === "function") throw new Ineligible("function value");
  if (value !== null && typeof value === "object") traversable(value);
}

function collTag(read) {
  if (!read.present) return { t: "absent" };
  if (!arrayIsArray(read.value)) return { t: "other" };
  if (isProxyValue(read.value)) throw new Ineligible("proxy");
  traversable(read.value);
  return { t: "array" };
}

/**
 * hasToolResultBlocks cerminan JS: berhenti di blok pertama yang
 * cocok; type dibaca dulu, functionResponse hanya bila type tidak
 * cocok. Nilai blok tidak menyeberang, hanya boolean.
 */
function toolBlocks(content, state) {
  if (!arrayIsArray(content)) return false;
  if (isProxyValue(content)) throw new Ineligible("proxy");
  traversable(content);
  // JS memanggil content.some(...) di sini (REVISE P2).
  assertArrayMethod(content, "some");
  for (let i = 0; i < content.length; i++) {
    countItem(state);
    const el = elementAt(content, i);
    const block = el.present ? el.value : undefined;
    if (block !== null && typeof block === "object") {
      traversable(block);
      const type = readOwn(block, "type").value;
      if (type === "tool_result" || type === "tool-result") return true;
      if (readOwn(block, "functionResponse").value) return true;
    }
    // Primitif/fungsi: typeof !== "object" di JS, tidak dibaca.
  }
  return false;
}

/** Seq sisipan persis bentuk injector asli (dibangun di JS saja). */
function chatSeq(format, norm, modelId) {
  switch (format) {
    case "claude":
    case "commandcode":
      return norm.map(t => ({ role: t.role, content: [{ type: "text", text: t.content }] }));
    case "gemini":
    case "gemini-cli":
    case "vertex":
    case "antigravity":
      return norm.map(t => ({
        role: t.role === "assistant" ? "model" : "user",
        parts: [{ text: t.content }],
      }));
    case "openai-responses":
    case "openai-response":
    case "codex":
      return norm.map(t => ({
        type: "message",
        role: t.role,
        content: [{
          type: t.role === "assistant" ? "output_text" : "input_text",
          text: t.content,
        }],
      }));
    case "kiro":
      return norm.map(t => t.role === "user"
        ? { userInputMessage: { content: t.content, ...(modelId ? { modelId } : {}) } }
        : { assistantResponseMessage: { content: t.content } });
    default:
      return norm.map(t => ({ role: t.role, content: t.content }));
  }
}

/**
 * Descriptor-walk data polos untuk slice kepala sameSeq: hanya
 * kunci enumerable string yang dibaca JSON.stringify JS. Getter/
 * proxy/non-polos/fungsi/bigint/symbol/siklus/hole berproto/cap
 * -> Ineligible (fallback JS asli sekali).
 */
function walkPlain(value, state, seen) {
  countItem(state);
  if (value === null || value === undefined) return;
  const kind = typeof value;
  if (kind === "string") {
    state.bytes += value.length;
    if (state.bytes > MAX_PROJECTION_BYTES) throw new Ineligible("cap bytes");
    return;
  }
  if (kind === "number" || kind === "boolean") return;
  if (kind !== "object") throw new Ineligible("non-plain value");
  if (isProxyValue(value)) throw new Ineligible("proxy");
  traversable(value);
  // Own toJSON bentuk apa pun (FIX4): JSON.stringify JS
  // memanggilnya walau non-enumerable/getter, di elemen head
  // maupun nested — descriptor-only tanpa memicu getter,
  // fallback JS asli yang mengonsumsinya sekali. Warisan
  // hanya bisa dari Object/Array.prototype (traversable),
  // diasert di titik sameSeq (assertNoProtoToJson).
  if (gopd(value, "toJSON")) throw new Ineligible("own toJSON");
  if (intrinsicOrThrow(SET_HAS).call(seen, value)) throw new Ineligible("cycle");
  intrinsicOrThrow(SET_ADD).call(seen, value);
  try {
    if (arrayIsArray(value)) {
      for (let i = 0; i < value.length; i++) {
        const el = elementAt(value, i);
        if (el.present) walkPlain(el.value, state, seen);
        else countItem(state);
      }
    } else {
      const keys = intrinsicOrThrow(OBJECT_KEYS)(value);
      for (let ki = 0; ki < keys.length; ki++) {
        const key = keys[ki];
        state.bytes += key.length;
        if (state.bytes > MAX_PROJECTION_BYTES) throw new Ineligible("cap bytes");
        const desc = gopd(value, key);
        if (!desc) continue;
        if (!gopd(desc, "value")) throw new Ineligible("getter");
        walkPlain(desc.value, state, seen);
      }
    }
  } finally {
    intrinsicOrThrow(SET_DELETE).call(seen, value);
  }
}

/**
 * Boolean alreadyInjected: perbandingan eksak JS (JSON.stringify,
 * kunci+urutan+nilai) atas slice kepala, sesudah walkPlain.
 * Slice-nya sendiri tidak menyeberang ke Rust.
 */
function alreadyInjected(arr, idx, seq, state) {
  // JS memanggil arr.slice(idx, ...) di sameSeq di sini, hanya
  // sesudah gerbang first/next lolos (REVISE P2).
  assertArrayMethod(arr, "slice");
  assertArraySpecies(arr);
  // Math.min JS tidak memanggilnya: ternary saja (FIX3),
  // polusi Math.min tidak mengubah head/duplikat already.
  const end = (arr.length < idx + seq.length ? arr.length : idx + seq.length);
  const head = [];
  for (let i = idx; i < end; i++) {
    const el = elementAt(arr, i);
    const value = el.present ? el.value : undefined;
    walkPlain(value, state, new (intrinsicOrThrow(SET_CTOR))());
    head[head.length] = value;
  }
  // JS memanggil JSON.stringify di sameSeq persis di sini
  // (sesudah slice+gerbang): asert intrinsik binding global
  // (FIX3) + descriptor toJSON Object/Array.prototype (FIX4,
  // lookup implisit stringify atas head+seq) -> fallback,
  // polusi hanya dikonsumsi JS sekali. Perbandingan sendiri
  // lewat tangkapan import, sesudah kedua asert bersih.
  assertJsJsonStringify();
  assertNoProtoToJson();
  return intrinsicOrThrow(JSON_STRINGIFY)(head) === intrinsicOrThrow(JSON_STRINGIFY)(seq);
}

/** Gerbang first (Claude/Gemini/CommandCode). */
function projectFirst(arr, contentKey, state) {
  if (arr.length === 0) {
    return { first: { present: false, role: null, tool: false }, gate: true };
  }
  countItem(state);
  const el = elementAt(arr, 0);
  const first = el.present ? el.value : undefined;
  if (!first) {
    return { first: { present: false, role: null, tool: false }, gate: true };
  }
  const role = enumRole(readProp(first, "role").value);
  if (role !== "user") {
    // Content tidak dibaca JS bila role bukan user.
    return { first: { present: true, role, tool: false }, gate: false };
  }
  const tool = toolBlocks(readProp(first, contentKey).value, state);
  return { first: { present: true, role, tool }, gate: !tool };
}

function projectFirstGateBranch(arr, contentKey, getSeq, state) {
  const { first, gate } = projectFirst(arr, contentKey, state);
  return {
    coll: { t: "array" },
    first,
    already: gate ? alreadyInjected(arr, 0, getSeq(), state) : false,
  };
}

function projectOpenAiBranch(body, getSeq, state) {
  const read = readOwn(body, "messages");
  const coll = collTag(read);
  if (coll.t !== "array") return { t: "messages", coll };
  const arr = read.value;
  const prefix = [];
  let idx = 0;
  let next = { present: false, role: null, tool: false };
  let gate = true;
  while (idx < arr.length) {
    countItem(state);
    const el = elementAt(arr, idx);
    const item = el.present ? el.value : undefined;
    if (!item) {
      next = { present: true, role: null, tool: false };
      break;
    }
    const role = enumRole(readProp(item, "role").value);
    if (role === "system" || role === "developer") {
      prefix[prefix.length] = role;
      idx += 1;
      continue;
    }
    let tool = false;
    if (role === "user") {
      tool = toolBlocks(readProp(item, "content").value, state);
      gate = !tool;
    } else {
      gate = false;
    }
    next = { present: true, role, tool };
    break;
  }
  return {
    t: "messages",
    coll,
    prefix,
    next,
    already: gate ? alreadyInjected(arr, idx, getSeq(), state) : false,
  };
}

function projectResponsesBranch(body, getSeq, state) {
  const read = readOwn(body, "input");
  const coll = collTag(read);
  if (coll.t !== "array") return { t: "input", coll };
  const arr = read.value;
  // Urutan JS: input array dulu, baru previous/conversation;
  // conversation tidak dibaca bila previous truthy.
  const prev = !!readOwn(body, "previous_response_id").value;
  const conv = prev ? false : !!readOwn(body, "conversation").value;
  if (prev || conv) {
    return {
      t: "input", coll, prev, conv,
      scanned: [], nextPresent: false, nextTool: false, already: false,
    };
  }
  const scanned = [];
  let idx = 0;
  let nextPresent = false;
  let nextTool = false;
  let gate = true;
  while (idx < arr.length) {
    countItem(state);
    const el = elementAt(arr, idx);
    const item = el.present ? el.value : undefined;
    if (!item || typeof item !== "object") {
      // isMsg false tanpa membaca role (termasuk fungsi/primitif).
      scanned[scanned.length] = { type: "other", role: null, roleString: false };
      // nextPresent = next truthy; falsy lolos gerbang JS.
      nextPresent = !!item;
      gate = !item;
      break;
    }
    traversable(item);
    const typeValue = readOwn(item, "type").value;
    let entry;
    let isMsg;
    if (typeValue === "message") {
      const roleValue = readOwn(item, "role").value;
      entry = { type: "message", role: enumRole(roleValue), roleString: typeof roleValue === "string" };
      isMsg = true;
    } else if (typeValue === undefined) {
      const roleValue = readOwn(item, "role").value;
      entry = { type: "absent", role: enumRole(roleValue), roleString: typeof roleValue === "string" };
      isMsg = typeof roleValue === "string";
    } else {
      // Role tidak dibaca JS bila type asing.
      entry = { type: "other", role: null, roleString: false };
      isMsg = false;
    }
    scanned[scanned.length] = entry;
    if (isMsg && (entry.role === "system" || entry.role === "developer")) {
      idx += 1;
      continue;
    }
    nextPresent = true;
    if (isMsg && entry.role === "user") {
      nextTool = toolBlocks(readProp(item, "content").value, state);
      gate = !nextTool;
    } else {
      gate = false;
    }
    break;
  }
  return {
    t: "input", coll, prev, conv, scanned, nextPresent, nextTool,
    already: gate ? alreadyInjected(arr, idx, getSeq(), state) : false,
  };
}

function projectKiroBranch(body, norm, state) {
  const csRead = readOwn(body, "conversationState");
  const cs = csRead.present ? csRead.value : undefined;
  if (!cs || typeof cs !== "object") {
    return {
      t: "kiro", cs: csRead.present ? "other" : "absent",
      history: "absent", modelId: false, idempotent: false,
      first: { present: false, hasUser: false, tool: false },
      modelIdValue: undefined,
    };
  }
  traversable(cs);
  const historyRead = readOwn(cs, "history");
  const historyValue = historyRead.present ? historyRead.value : undefined;
  if (historyValue !== undefined && !arrayIsArray(historyValue)) {
    // Non-array dipertahankan; currentMessage tidak dibaca JS.
    return {
      t: "kiro", cs: "object", history: "other", modelId: false,
      idempotent: false,
      first: { present: false, hasUser: false, tool: false },
      modelIdValue: undefined,
    };
  }
  const historyAbsent = historyValue === undefined;
  const history = historyAbsent ? [] : historyValue;
  if (!historyAbsent) {
    if (isProxyValue(history)) throw new Ineligible("proxy");
    traversable(history);
  }
  // Scan modelId cerminan JS: current dulu; history.find hanya
  // bila current falsy, berhenti di modelId truthy pertama.
  let modelIdValue;
  const current = readOwn(cs, "currentMessage").value;
  if (current !== null && current !== undefined) {
    const user = readProp(current, "userInputMessage").value;
    if (user !== null && user !== undefined) {
      const mid = readProp(user, "modelId").value;
      if (mid) modelIdValue = mid;
    }
  }
  if (!modelIdValue) {
    // JS memanggil history.find(...) di sini (history absent =
    // array segar, hanya polusi proto yang relevan) (REVISE P2).
    assertArrayMethod(historyAbsent ? null : history, "find");
  }
  if (!modelIdValue && !historyAbsent) {
    for (let i = 0; i < history.length; i++) {
      countItem(state);
      const el = elementAt(history, i);
      const item = el.present ? el.value : undefined;
      if (item === null || item === undefined) continue;
      const user = readProp(item, "userInputMessage").value;
      if (user === null || user === undefined) continue;
      const mid = readProp(user, "modelId").value;
      if (mid) {
        modelIdValue = mid;
        break;
      }
    }
  }
  // JS memanggil norm.map di sini: sesudah scan modelId,
  // sebelum seq.every idempotensi (FIX2-2, norm array segar
  // hanya polusi proto yang relevan).
  assertArrayMethod(null, "map");
  assertArraySpecies(null);
  // Idempotensi SEP exact/prefix/suffix, boolean saja yang
  // menyeberang; berhenti di mismatch pertama seperti every().
  let idempotent = false;
  if (!historyAbsent && history.length >= norm.length) {
    // JS memanggil seq.every(...) hanya di titik ini
    // (history.length >= seq.length, short-circuit &&); seq
    // array segar, hanya polusi proto yang relevan (FIX2-1).
    assertArrayMethod(null, "every");
    idempotent = true;
    for (let i = 0; i < norm.length; i++) {
      countItem(state);
      const el = elementAt(history, i);
      const got = el.present ? el.value : undefined;
      const turn = norm[i];
      let content;
      if (got !== null && got !== undefined) {
        const holderKey = turn.role === "user"
          ? "userInputMessage" : "assistantResponseMessage";
        const holder = readProp(got, holderKey).value;
        if (holder !== null && holder !== undefined) {
          content = readProp(holder, "content").value;
        }
      }
      if (typeof content === "string") {
        state.bytes += content.length;
        if (state.bytes > MAX_PROJECTION_BYTES) throw new Ineligible("cap bytes");
      }
      // JS memanggil startsWith/endsWith hanya sesudah exact
      // mismatch (short-circuit ||): asert intrinsik persis di
      // titik itu (FIX3 kelas sama), pemakaian lewat tangkapan.
      let match;
      if (turn.role !== "user") {
        match = content === turn.content;
      } else if (typeof content !== "string" || content === turn.content) {
        match = typeof content === "string";
      } else {
        assertJsStringMethod("startsWith", STRING_STARTS_WITH);
        match = intrinsicOrThrow(STRING_STARTS_WITH)
          .call(content, `${turn.content}\n\n`);
        if (!match) {
          assertJsStringMethod("endsWith", STRING_ENDS_WITH);
          match = intrinsicOrThrow(STRING_ENDS_WITH)
            .call(content, `\n\n${turn.content}`);
        }
      }
      if (!match) {
        idempotent = false;
        break;
      }
    }
  }
  // Gerbang first hanya dibaca JS bila tidak idempoten.
  let first = { present: false, hasUser: false, tool: false };
  if (!idempotent && !historyAbsent && history.length > 0) {
    const el = elementAt(history, 0);
    const head = el.present ? el.value : undefined;
    if (head) {
      const user = readProp(head, "userInputMessage").value;
      const hasUser = !!user;
      let tool = false;
      if (hasUser) {
        const context = readProp(user, "userInputMessageContext").value;
        if (context !== null && context !== undefined) {
          const results = readProp(context, "toolResults").value;
          if (results !== null && results !== undefined) {
            tool = !!readProp(results, "length").value;
          }
        }
      }
      first = { present: true, hasUser, tool };
    }
  }
  return {
    t: "kiro", cs: "object",
    history: historyAbsent ? "absent" : "array",
    modelId: !!modelIdValue, idempotent, first, modelIdValue,
  };
}

/**
 * Proyeksi turns: role enum + panjang content saja. Urutan baca
 * cerminan JS (panjang dulu, role sebelum content; content tidak
 * dibaca bila role tidak sah). Scan BERHENTI di penolak per-turn
 * pertama (turn bukan objek/role asing/content bukan string/
 * kosong/>8000/total>64000): ekor sesudahnya tidak dibaca JS,
 * jadi getter di sana tidak fallback (REVISE P3a). Alternasi/
 * awal/akhir baru dinilai sesudah loop penuh, seperti JS.
 */
function projectTurns(turns, state) {
  if (turns !== null
    && (typeof turns === "object" || typeof turns === "function")
    && isProxyValue(turns)) {
    throw new Ineligible("proxy turns");
  }
  if (!arrayIsArray(turns)) return { proj: { t: "other" }, norm: [], valid: false };
  const length = readOwn(turns, "length").value;
  if (length < 2 || length > 20) {
    return { proj: { t: "length" }, norm: [], valid: false };
  }
  traversable(turns);
  // JS mengiterasi turns (for-of -> Symbol.iterator) di sini,
  // hanya sesudah panjang lolos cap (REVISE P2).
  assertArrayMethod(turns, SYMBOL_ITERATOR);
  const items = [];
  const norm = [];
  let total = 0;
  let valid = true;
  for (let i = 0; i < length; i++) {
    countItem(state);
    const el = elementAt(turns, i);
    const turn = el.present ? el.value : undefined;
    if (!turn || typeof turn !== "object") {
      if (typeof turn === "function") throw new Ineligible("function turn");
      if (turn) {
        // JS membaca t.role/t.content pada primitif.
        if (primitiveInherited(turn, "role") || primitiveInherited(turn, "content")) {
          throw new Ineligible("primitive inherited");
        }
      }
      items[items.length] = { role: null, len: null };
      valid = false;
      break;
    }
    traversable(turn);
    const role = readOwn(turn, "role").value;
    if (role !== "user" && role !== "assistant") {
      assertPlainValue(role);
      items[items.length] = { role: null, len: null };
      valid = false;
      break;
    }
    const content = readOwn(turn, "content").value;
    if (typeof content !== "string") {
      assertPlainValue(content);
      items[items.length] = { role, len: null };
      valid = false;
      break;
    }
    items[items.length] = { role, len: content.length };
    total += content.length;
    if (!content || content.length > 8000 || total > 64000) {
      valid = false;
      break;
    }
    // JS memanggil norm.push persis di sini, pertama kali pada
    // turn-valid pertama (FIX3): asert intrinsik proto sebelum
    // index-assign internal -> fallback, polusi push hanya
    // dikonsumsi JS asli sekali. Turn invalid/panjang di luar
    // cap berhenti sebelum titik ini: tetap native.
    if (norm.length === 0) assertArrayMethod(null, "push");
    norm[norm.length] = { role, content };
  }
  if (valid) {
    if (norm[0].role !== "user" || norm[norm.length - 1].role !== "assistant") {
      valid = false;
    }
    for (let i = 1; i < norm.length; i++) {
      if (norm[i].role === norm[i - 1].role) valid = false;
    }
  }
  return { proj: { t: "array", items }, norm: valid ? norm : [], valid };
}

function projectChatScriptFull(body, format, turns) {
  try {
    const state = { items: 0, bytes: 0 };
    const formatTag = chatFormatTag(format);
    // Body bukan objek: JS berhenti sebelum membaca turns.
    if (!body || typeof body !== "object") {
      return {
        projection: { v: 1, format: formatTag, turns: { t: "other" }, body: { t: "other" } },
        norm: [], modelId: undefined,
      };
    }
    // JS memanggil Array.isArray(turns) persis di sini:
    // sesudah body valid, sebelum turns dibaca (FIX3). Asert
    // intrinsik binding global -> fallback; body invalid di
    // atas short-circuit JS, jadi tetap native di sana.
    // Pemakaian isArray internal sesudah ini lewat tangkapan.
    assertJsArrayIsArray();
    const { proj: turnsProj, norm, valid } = projectTurns(turns, state);
    // Turns tidak sah / format asing: cabang body tidak dibaca.
    if (!valid || !formatTag) {
      return {
        projection: { v: 1, format: formatTag, turns: turnsProj, body: { t: "absent" } },
        norm: [], modelId: undefined,
      };
    }
    traversable(body);
    let branch;
    let modelId;
    // Seq malas: JS memanggil norm.map hanya sesudah gerbang
    // cabang lolos (Kiro: sesudah scan modelId, di
    // projectKiroBranch). Asert intrinsik map SEBELUM chatSeq
    // pertama (FIX2-2): native memanggil map dua kali
    // (proyeksi+apply) vs JS sekali, jadi polusi map
    // bergantian/throw panggilan-2 wajib fallback sebelum
    // panggilan native pertama mengonsumsi polusi itu.
    let seqCache = null;
    const getSeq = () => {
      if (!seqCache) {
        assertArrayMethod(null, "map");
        assertArraySpecies(null);
        seqCache = chatSeq(formatTag, norm, undefined);
      }
      return seqCache;
    };
    switch (formatTag) {
      case "openai":
      case "ollama":
      case "cursor":
        branch = projectOpenAiBranch(body, getSeq, state);
        break;
      case "claude": {
        const read = readOwn(body, "messages");
        const coll = collTag(read);
        branch = coll.t === "array"
          ? { t: "claude", ...projectFirstGateBranch(read.value, "content", getSeq, state) }
          : { t: "claude", coll };
        break;
      }
      case "gemini":
      case "gemini-cli":
      case "vertex": {
        const read = readOwn(body, "contents");
        const coll = collTag(read);
        branch = coll.t === "array"
          ? { t: "contents", ...projectFirstGateBranch(read.value, "parts", getSeq, state) }
          : { t: "contents", coll };
        break;
      }
      case "antigravity": {
        const request = readOwn(body, "request").value;
        if (!request || typeof request !== "object") {
          branch = { t: "requestContents", holder: request ? "other" : "absent" };
        } else {
          traversable(request);
          const read = readOwn(request, "contents");
          const coll = collTag(read);
          branch = coll.t === "array"
            ? { t: "requestContents", holder: "object", ...projectFirstGateBranch(read.value, "parts", getSeq, state) }
            : { t: "requestContents", holder: "object", coll };
        }
        break;
      }
      case "commandcode": {
        const params = readOwn(body, "params").value;
        if (params === null || params === undefined) {
          branch = { t: "paramsMessages", holder: "absent" };
        } else if (typeof params !== "object") {
          // JS membaca params.messages pada primitif/fungsi.
          readProp(params, "messages");
          branch = { t: "paramsMessages", holder: "other" };
        } else {
          traversable(params);
          const read = readOwn(params, "messages");
          const coll = collTag(read);
          branch = coll.t === "array"
            ? { t: "paramsMessages", holder: "object", ...projectFirstGateBranch(read.value, "content", getSeq, state) }
            : { t: "paramsMessages", holder: "object", coll };
        }
        break;
      }
      case "openai-responses":
      case "openai-response":
      case "codex":
        branch = projectResponsesBranch(body, getSeq, state);
        break;
      case "kiro": {
        const kiro = projectKiroBranch(body, norm, state);
        modelId = kiro.modelIdValue;
        const { modelIdValue, ...rest } = kiro;
        branch = rest;
        break;
      }
      default:
        return null;
    }
    return {
      projection: { v: 1, format: formatTag, turns: turnsProj, body: branch },
      norm, modelId,
    };
  } catch {
    return null;
  }
}

/**
 * Proyeksi sadar-dispatch chat-script; null bila tidak layak
 * (fallback JS asli). Diekspor untuk generator golden + bench +
 * saksi privasi; jalur produksi lewat tryNativeChatScript.
 */
export function projectChatScript(body, format, turns) {
  return projectChatScriptFull(body, format, turns)?.projection ?? null;
}

/** Plan mentah dari addon (bench/saksi); null bila gagal. */
export function chatScriptPlanJson(projectionJson) {
  const loaded = ensureAddon();
  if (typeof loaded?.chatScriptPlan !== "function") return null;
  try {
    const out = loaded.chatScriptPlan(projectionJson);
    return typeof out === "string" ? out : null;
  } catch {
    return null;
  }
}

const CHAT_COLLECTION = {
  openai: "messages", ollama: "messages", cursor: "messages",
  claude: "messages",
  gemini: "contents", "gemini-cli": "contents", vertex: "contents",
  antigravity: "requestContents",
  commandcode: "paramsMessages",
  "openai-responses": "input", "openai-response": "input", codex: "input",
  kiro: "kiroHistory",
};

function chatTargetArray(body, collection) {
  switch (collection) {
    case "messages": return body.messages;
    case "input": return body.input;
    case "contents": return body.contents;
    case "requestContents": return body.request?.contents;
    case "paramsMessages": return body.params?.messages;
    case "kiroHistory": return body.conversationState?.history;
    default: return undefined;
  }
}

/** Validasi rencana sebelum mutasi; false = fallback JS sekali. */
function validateChatPlan(body, format, op) {
  if (!op || typeof op !== "object" || arrayIsArray(op)) return false;
  if (op.op === "none") return op.result === false;
  if (op.op !== "insert" || op.result !== true) return false;
  if (op.collection !== CHAT_COLLECTION[format]) return false;
  if (typeof op.createHistory !== "boolean") return false;
  if (!intrinsicOrThrow(NUMBER_IS_INTEGER)(op.index) || op.index < 0) return false;
  if (op.collection === "kiroHistory") {
    const cs = body.conversationState;
    if (!cs || typeof cs !== "object" || op.index !== 0) return false;
    return op.createHistory
      ? cs.history === undefined
      : arrayIsArray(cs.history);
  }
  if (op.createHistory) return false;
  const arr = chatTargetArray(body, op.collection);
  if (!arrayIsArray(arr) || op.index > arr.length) return false;
  // Index bukan 0 hanya sah untuk prefix OpenAI/Responses.
  if (op.index !== 0 && op.collection !== "messages" && op.collection !== "input") {
    return false;
  }
  if (op.index !== 0 && format === "claude") return false;
  return true;
}

function applyChatPlan(body, format, op, norm, modelId) {
  // Map panggilan-2 native: intrinsik+species sudah diasert di
  // proyeksi pada jalur sah; asert ulang menjaga plan insert
  // palsu (addon rusak) saat gerbang JS sebenarnya gagal.
  assertArrayMethod(null, "map");
  assertArraySpecies(null);
  const seq = chatSeq(format, norm, modelId);
  switch (op.collection) {
    case "messages":
      if (format === "claude") body.messages.unshift(...seq);
      else body.messages.splice(op.index, 0, ...seq);
      return;
    case "input":
      body.input.splice(op.index, 0, ...seq);
      return;
    case "contents":
      body.contents.unshift(...seq);
      return;
    case "requestContents":
      body.request.contents.unshift(...seq);
      return;
    case "paramsMessages":
      body.params.messages.unshift(...seq);
      return;
    case "kiroHistory": {
      const cs = body.conversationState;
      if (op.createHistory) cs.history = [];
      cs.history.unshift(...seq);
      return;
    }
    default:
      throw new Error(`collection tidak dikenal: ${op.collection}`);
  }
}

/**
 * Jalur flag-nyala: plan Rust + apply satu operasi, atau fallback
 * JS asli sekali. Return boolean identik injector asli.
 */
export function tryNativeChatScript(body, format, turns, fallback) {
  const runFallback = () => {
    chatStats.fallback += 1;
    return fallback();
  };
  const full = projectChatScriptFull(body, format, turns);
  if (!full) return runFallback();
  let json;
  try {
    // Manual tanpa toJSON implisit (FIX4): Object/Array
    // .prototype.toJSON pengubah/throw-first tidak
    // dikonsumsi native, termasuk gerbang gagal/Kiro yang
    // di JS asli tidak pernah stringify.
    json = stringifyProjection(full.projection);
  } catch {
    return runFallback();
  }
  const byteLength = projectionByteLength(json);
  if (byteLength === null || byteLength > MAX_PROJECTION_BYTES) {
    return runFallback();
  }
  const envelopeJson = chatScriptPlanJson(json);
  if (envelopeJson === null) return runFallback();
  let op;
  try {
    const envelope = intrinsicOrThrow(JSON_PARSE)(envelopeJson);
    // "error" hadir bentuk apa pun = envelope rusak (REVISE P3b),
    // bukan hanya string.
    if (!envelope || typeof envelope !== "object" || gopd(envelope, "error")) {
      return runFallback();
    }
    op = envelope.result;
  } catch {
    return runFallback();
  }
  let valid = false;
  try {
    valid = validateChatPlan(body, format, op);
  } catch {
    valid = false;
  }
  if (!valid) return runFallback();
  if (op.op === "none") {
    chatStats.native += 1;
    return false;
  }
  try {
    applyChatPlan(body, format, op, full.norm, full.modelId);
    chatStats.native += 1;
    return true;
  } catch (error) {
    // Asert intrinsik apply (map/species, FIX3) adalah
    // kegagalan native-only SEBELUM mutasi apa pun di
    // applyChatPlan: jangan jadi false tanpa fallback —
    // JS asli dijalankan sekali persis seperti tanpa flag.
    if (error instanceof Ineligible) return runFallback();
    // Fail-open tanpa fallback ganda (frozen/sealed/setter):
    // cerminan JS asli yang berhenti di operasi yang throw.
    chatStats.native += 1;
    return false;
  }
}
