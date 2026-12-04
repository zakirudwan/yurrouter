"use client";

import { DEFAULT_LOCALE, LOCALE_COOKIE, normalizeLocale } from "./config";

let translationMap = {};
let patternEntries = [];
let currentLocale = DEFAULT_LOCALE;
let reloadCallbacks = [];

// Attributes whose values are user-visible text. The text-node walker never
// reaches them, so placeholder/title/aria-label/alt used to stay English
// even when id.json had the translation.
const TRANSLATABLE_ATTRS = ["placeholder", "title", "aria-label", "alt"];
// element -> { [attr]: { original, translated } }
const attrState = new WeakMap();

// Read locale from cookie
function getLocaleFromCookie() {
  if (typeof document === "undefined") return DEFAULT_LOCALE;
  const cookie = document.cookie
    .split(";")
    .find((c) => c.trim().startsWith(`${LOCALE_COOKIE}=`));
  const value = cookie ? decodeURIComponent(cookie.split("=")[1]) : DEFAULT_LOCALE;
  return normalizeLocale(value);
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Dictionary keys may contain {} placeholders for dynamic strings, e.g.
// "{} selected" -> "{} terpilih" or "Select all ({})" -> "Pilih semua ({})".
// Compile them once per load; longest literal part first so specific
// patterns win over generic ones.
function compilePatterns() {
  patternEntries = Object.entries(translationMap)
    .filter(([key]) => key.includes("{}"))
    .map(([key, value]) => {
      const parts = key.split("{}");
      const literalLength = parts.reduce((n, p) => n + p.length, 0);
      return {
        key,
        value,
        parts,
        literalLength,
        regex: new RegExp(`^${parts.map(escapeRegExp).join("(.*?)")}$`),
      };
    })
    .filter((entry) => entry.literalLength >= 3)
    .sort((a, b) => b.literalLength - a.literalLength);
}

// Load translation map
async function loadTranslations(locale) {
  if (locale === "en") {
    translationMap = {};
    patternEntries = [];
    return;
  }

  try {
    const response = await fetch(`/i18n/literals/${locale}.json`);
    const raw = await response.json();
    // Lookups trim the source text, so normalize dictionary keys the same
    // way (fragment keys like " for {}" would otherwise never match).
    // Surrounding whitespace is preserved by translate() itself.
    translationMap = {};
    for (const [key, value] of Object.entries(raw)) {
      translationMap[key.trim()] = typeof value === "string" ? value.trim() : value;
    }
  } catch (err) {
    console.error("Failed to load translations:", err);
    translationMap = {};
  }
  compilePatterns();
}

function fillPlaceholders(template, values) {
  let i = 0;
  return template.replace(/\{\}/g, () =>
    i < values.length ? String(values[i++]) : "{}"
  );
}

function translateCore(trimmed) {
  const exact = translationMap[trimmed];
  if (exact != null && !trimmed.includes("{}")) return exact;
  for (const entry of patternEntries) {
    // Cheap pre-filter before running the regex on every text node.
    const firstLiteral = entry.parts[0].trim();
    if (firstLiteral.length >= 2 && !trimmed.includes(firstLiteral)) continue;
    const match = entry.regex.exec(trimmed);
    if (match) return fillPlaceholders(entry.value, match.slice(1));
  }
  return exact != null ? exact : null;
}

// Translate text - exported for use in components.
// Dynamic strings: translate("Failed to preview {}", label) looks up the
// {} pattern in the dictionary and substitutes the values in order. In the
// English locale the placeholders are filled into the source text itself.
export function translate(text, ...values) {
  if (!text || typeof text !== "string") return text;
  const trimmed = text.trim();
  if (!trimmed) return text;
  if (values.length > 0) {
    const template =
      currentLocale === "en" ? trimmed : translationMap[trimmed] || trimmed;
    return fillPlaceholders(template, values);
  }
  if (currentLocale === "en") return text;
  const translated = translateCore(trimmed);
  if (translated == null) return text;
  // Preserve surrounding whitespace: JSX text fragments rely on it
  // (e.g. " Combos rotate after ..." following an inline element).
  const leading = text.slice(0, text.length - text.trimStart().length);
  const trailing = text.slice(text.trimEnd().length);
  return leading + translated + trailing;
}

// Get current locale - exported for use in components
export function getCurrentLocale() {
  return currentLocale;
}

// Register callback for locale changes
export function onLocaleChange(callback) {
  reloadCallbacks.push(callback);
  return () => {
    reloadCallbacks = reloadCallbacks.filter(cb => cb !== callback);
  };
}

function hasSkipAncestor(element) {
  let el = element;
  while (el) {
    if (el.hasAttribute && el.hasAttribute('data-i18n-skip')) return true;
    el = el.parentElement;
  }
  return false;
}

// Teks di dalam ikon Material Symbols adalah nama ligature ("language",
// "route", "cancel"), bukan teks tampilan. Kamus literal punya entri
// untuk kata-kata itu ("language" -> "bahasa", "route" -> "rute"),
// jadi menerjemahkannya memecah ligature: ikon berubah jadi kata
// literal yang lebar dan keluar layout menimpa judul/kolom sebelahnya
// (kartu Bahasa di Pengaturan, ikon Routing di sidebar). Semua teks
// ikon wajib dilewati, apa pun isinya.
//
// Cocokkan prefix class, bukan daftar persis: varian sahnya banyak
// (material-symbols-outlined/-rounded/-sharp, material-icons-outlined/
// -round/-sharp/-two-tone, class dasar material-symbols) dan varian
// yang tidak terdaftar akan lolos diterjemahkan. Batas "-" wajib supaya
// class bukan ikon seperti "material-symbolsx" tidak ikut dilewati.
const ICON_CLASS_PREFIXES = ["material-symbols", "material-icons"];

function isIconClass(cls) {
  return ICON_CLASS_PREFIXES.some(
    (prefix) => cls === prefix || cls.startsWith(`${prefix}-`)
  );
}

export function hasIconAncestor(element) {
  let el = element;
  while (el) {
    const classList = el.classList;
    if (classList) {
      for (const cls of classList) {
        if (isIconClass(cls)) return true;
      }
    }
    el = el.parentElement;
  }
  return false;
}

// Process text node
function processTextNode(node) {
  const current = node.nodeValue;
  if (!current || !current.trim()) return;

  // Skip if parent is script, style, code, or structural elements
  const parent = node.parentElement;
  if (!parent) return;

  if (hasSkipAncestor(parent)) return;
  if (hasIconAncestor(parent)) return;

  const tagName = parent.tagName?.toLowerCase();

  // Skip elements that don't allow text nodes
  const skipTags = [
    "script", "style", "code", "pre",
    "colgroup", "table", "thead", "tbody", "tfoot", "tr",
    "select", "datalist", "optgroup"
  ];

  if (skipTags.includes(tagName)) return;

  // React reuses text nodes and rewrites their value on re-render (a
  // characterData mutation, no childList event). When the current value is
  // neither our last translation nor the recorded original, it is fresh
  // source text — re-capture it as the new original before translating.
  const isOurTranslation = node._translated != null && current === node._translated;
  const isSameAsOriginal = current === node._originalText;
  if (!isOurTranslation && !isSameAsOriginal) {
    node._originalText = current;
  }
  if (node._originalText == null) node._originalText = current;

  // Translate from the recorded original so locale switches stay idempotent
  const translated = translate(node._originalText);
  node._translated = translated;

  // Only update if different to avoid unnecessary DOM mutations
  if (translated !== node.nodeValue) {
    node.nodeValue = translated;
  }
}

// Process one translatable attribute on an element. Same original/translated
// bookkeeping as text nodes so React rewrites and locale switches work.
function processAttribute(element, attr) {
  if (!element.hasAttribute || !element.hasAttribute(attr)) return;
  if (hasSkipAncestor(element)) return;
  const current = element.getAttribute(attr);
  if (!current || !current.trim()) return;

  let state = attrState.get(element);
  if (!state) {
    state = {};
    attrState.set(element, state);
  }
  const record = state[attr];
  const isOurTranslation = record != null && current === record.translated;
  const isSameAsOriginal = record != null && current === record.original;
  const original = isOurTranslation || isSameAsOriginal ? record.original : current;
  const translated = translate(original);
  state[attr] = { original, translated };
  if (translated !== current) {
    element.setAttribute(attr, translated);
  }
}

function processElementAttributes(element) {
  if (!element || element.nodeType !== Node.ELEMENT_NODE) return;
  TRANSLATABLE_ATTRS.forEach((attr) => processAttribute(element, attr));
  if (element.querySelectorAll) {
    const selector = TRANSLATABLE_ATTRS.map((a) => `[${a}]`).join(",");
    element.querySelectorAll(selector).forEach((el) => {
      TRANSLATABLE_ATTRS.forEach((attr) => processAttribute(el, attr));
    });
  }
}

// Process all text nodes and translatable attributes in element
function processElement(element) {
  if (!element) return;

  const walker = document.createTreeWalker(
    element,
    NodeFilter.SHOW_TEXT,
    null,
    false
  );

  let node;
  const nodesToProcess = [];

  // Collect all nodes first to avoid live collection issues
  while ((node = walker.nextNode())) {
    nodesToProcess.push(node);
  }

  // Process collected nodes
  nodesToProcess.forEach(processTextNode);
  processElementAttributes(element);
}

// Initialize runtime i18n
export async function initRuntimeI18n() {
  if (typeof window === "undefined") return;

  currentLocale = getLocaleFromCookie();
  await loadTranslations(currentLocale);

  // Process existing DOM
  processElement(document.body);

  // Watch for new nodes AND in-place text rewrites. React reuses text nodes on
  // re-render (only nodeValue changes → a characterData mutation with no
  // childList event), so observing childList alone leaves later-updated labels
  // untranslated. Attribute mutations cover React rewriting
  // placeholder/title/aria-label/alt in place.
  const observer = new MutationObserver((mutations) => {
    mutations.forEach((mutation) => {
      if (mutation.type === "characterData") {
        processTextNode(mutation.target);
        return;
      }
      if (mutation.type === "attributes") {
        processAttribute(mutation.target, mutation.attributeName);
        return;
      }
      mutation.addedNodes.forEach((node) => {
        if (node.nodeType === Node.ELEMENT_NODE) {
          processElement(node);
        } else if (node.nodeType === Node.TEXT_NODE) {
          processTextNode(node);
        }
      });
    });
  });

  observer.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: TRANSLATABLE_ATTRS,
  });
}

// Reload translations when locale changes
export async function reloadTranslations() {
  currentLocale = getLocaleFromCookie();
  await loadTranslations(currentLocale);

  // Notify all registered callbacks
  reloadCallbacks.forEach(callback => callback());

  // Re-process entire DOM (will use stored original text)
  processElement(document.body);
}
