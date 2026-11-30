// YurRouter model labels — capability + power per model, read from the
// registry `yur` field (see scripts/omniroute-convert.mjs).
//
// Source of truth is the registry itself: every model that carries a `yur`
// field was labeled at conversion time (capabilities from vendor flags +
// tight name patterns; power from 9Router pricing.js when a price is known,
// else a documented family-tier heuristic). Labels are PROVISIONAL until the
// Fase 6 capability scan verifies them live; the dashboard (Fase 7) can
// correct them per model. Models without a `yur` field return null — smart
// routing must never guess labels from a bare model name.
//
// Server-side only: imports PROVIDER_MODELS (the whole registry). Do NOT
// import this from capabilities.js (that module is bundled into the browser
// dashboard and must stay free of the registry import).

import { PROVIDER_MODELS } from "./index.js";
import REGISTRY from "./registry/index.js";

// Provider id → alias (PROVIDER_MODELS is keyed by alias).
const ID_TO_ALIAS = Object.fromEntries(REGISTRY.map((e) => [e.id, e.alias || e.id]));

// Plan v3.8 capability vocabulary (Fitur 1).
export const YUR_CAPABILITIES = ["chat", "thinking", "vision", "image", "video", "tts", "coding"];

/**
 * Resolve YurRouter labels for one model.
 * @param {string} providerIdOrAlias - provider id or UI alias (e.g. "pol", "ai21")
 * @param {string} modelId - model id as sent by the client
 * @returns {{capabilities: string[], power: number, powerSource: string, priceIn?: number, priceOut?: number} | null}
 */
export function getYurLabels(providerIdOrAlias, modelId) {
  if (!providerIdOrAlias || !modelId) return null;
  const models = PROVIDER_MODELS[providerIdOrAlias]
    ?? PROVIDER_MODELS[ID_TO_ALIAS[providerIdOrAlias]];
  if (!Array.isArray(models)) return null;
  const baseModel = String(modelId).includes("/")
    ? String(modelId).split("/").pop()
    : String(modelId);
  const found = models.find((m) => m.id === modelId || m.id === baseModel);
  if (!found?.yur) return null;
  const yur = found.yur;
  if (!Array.isArray(yur.capabilities) || typeof yur.power !== "number") return null;
  return {
    capabilities: [...yur.capabilities],
    power: yur.power,
    powerSource: yur.powerSource || "unknown",
    ...(typeof yur.priceIn === "number" ? { priceIn: yur.priceIn } : {}),
    ...(typeof yur.priceOut === "number" ? { priceOut: yur.priceOut } : {}),
  };
}

/** Power 1-10 for one model, or null when the model carries no label. */
export function getYurPower(providerIdOrAlias, modelId) {
  return getYurLabels(providerIdOrAlias, modelId)?.power ?? null;
}
