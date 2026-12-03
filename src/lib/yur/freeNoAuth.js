// YurRouter — provider free no-auth LLM di sisi server.
//
// Provider kategori "free" + noAuth (opencode/OpenCode Free, devin-cli,
// pollinations) tidak punya baris koneksi: backend menyediakan koneksi
// virtual "noauth" untuk mereka (src/sse/services/auth.js hanya untuk
// FREE_PROVIDERS noAuth), dan pemilih dashboard sudah memunculkannya
// (ModelSelectModal via NO_AUTH_PROVIDER_IDS, Chat/Scan via
// noAuthProviderGroups). Modul ini sumber kebenaran yang sama untuk
// permukaan server yang sebelumnya hanya melihat koneksi tersimpan:
// tangga routing (ladder.js), semesta wildcard combo (comboSteps.js),
// peringkat gratis (freeRankings.js), dan Radar (radar.js).
//
// Kriteria persis jalur virtual auth + syarat tampil pemilih:
// kategori free, noAuth, tidak hidden, serviceKinds memuat "llm"
// (tanpa deklarasi = llm), dan punya model statis LLM. Syarat kategori
// menyingkirkan provider lokal no-auth (lm-studio dkk. — mereka tetap
// butuh baris koneksi), syarat llm/model menyingkirkan media/search
// no-auth (edge-tts, searxng), hidden menyingkirkan mimo-free.
//
// Deactivated dihormati: provider yang SEMUA baris koneksinya nonaktif
// tidak dimunculkan lagi (pola getDeactivatedProviderIds di pemilih).
// Provider tanpa baris koneksi sama sekali BUKAN deactivated — justru
// mereka yang ditambah di sini.

import REGISTRY from "open-sse/providers/registry/index.js";
import { resolveProviderServiceKinds } from "./providerMetadata.js";

/** Id provider yang semua koneksinya nonaktif (total > 0, aktif = 0). */
export function deactivatedProviderIds(allConnections = []) {
  const byProvider = new Map();
  for (const c of allConnections || []) {
    if (!c?.provider) continue;
    const stats = byProvider.get(c.provider) || { total: 0, active: 0 };
    stats.total += 1;
    if (c.isActive !== false) stats.active += 1;
    byProvider.set(c.provider, stats);
  }
  const out = new Set();
  for (const [provider, stats] of byProvider) {
    if (stats.total > 0 && stats.active === 0) out.add(provider);
  }
  return out;
}

const isLlmModel = (m) => {
  const kind = m?.kind || m?.type;
  return !kind || kind === "llm";
};

/**
 * Daftar provider free no-auth LLM + model statis LLM-nya.
 * @param {object} [input]
 * @param {Array} [input.allConnections] Semua koneksi (aktif + nonaktif)
 *   untuk deteksi deactivated.
 * @param {Array} [input.registry] Registry provider (default asli);
 *   bisa disuntik untuk tes.
 * @returns {Array<{id: string, alias: string, name: string,
 *   models: Array<object>}>} models = entri model registry apa adanya
 *   (id, name, contextLength, yur, …), hanya yang LLM.
 */
export function listFreeNoAuthLlmProviders({ allConnections = [], registry = REGISTRY } = {}) {
  const deactivated = deactivatedProviderIds(allConnections);
  const out = [];
  for (const entry of registry || []) {
    if (!entry?.id || entry.category !== "free" || !entry.noAuth || entry.hidden) continue;
    if (deactivated.has(entry.id)) continue;
    let kinds;
    try {
      kinds = resolveProviderServiceKinds(entry);
    } catch {
      kinds = entry.serviceKinds || ["llm"];
    }
    if (!kinds.includes("llm")) continue;
    const models = (entry.models || []).filter((m) => m?.id && isLlmModel(m) && !m.imageGen);
    if (models.length === 0) continue;
    out.push({
      id: entry.id,
      alias: entry.uiAlias || entry.alias || entry.id,
      name: entry.display?.name || entry.id,
      models,
    });
  }
  return out;
}

/** Set id provider free no-auth LLM (deactivated tersingkir). */
export function freeNoAuthLlmProviderIds(input = {}) {
  return new Set(listFreeNoAuthLlmProviders(input).map((p) => p.id));
}

/**
 * Gabungkan set provider "hidup" dari koneksi aktif dengan provider
 * free no-auth — pola yang sama di ladder + wildcard combo.
 * @param {Iterable<string>} liveProviderIds Id kanonik koneksi aktif.
 * @param {Array} [allConnections] Semua koneksi (deteksi deactivated).
 * @returns {Set<string>} Set baru; input tidak diubah.
 */
export function withFreeNoAuthProviders(liveProviderIds, allConnections = []) {
  const out = new Set(liveProviderIds || []);
  for (const id of freeNoAuthLlmProviderIds({ allConnections })) out.add(id);
  return out;
}
