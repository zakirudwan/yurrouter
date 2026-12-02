// YurRouter connection pinning.
//
// Adapted from OmniRoute's provider-detail connection pin system
// (MIT License, Copyright (c) 2026 Cheaper Inference - Diego Souza;
// see LICENSE-OMNIROUTE), with YurRouter's own header name.
//
// Clients pin one stored account by sending its connection ID in
// `x-yurrouter-connection`. The legacy media header `x-connection-id`
// and the internal body field `preferredConnectionId` remain accepted.
// Pinning is exclusive while that account is available; cooldown,
// quota exhaustion, inactivity, or a provider mismatch falls back to
// normal account selection in getProviderCredentials().

export const CONNECTION_PIN_HEADER = "x-yurrouter-connection";
export const LEGACY_CONNECTION_PIN_HEADER = "x-connection-id";

function cleanConnectionId(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 256 || /\s/.test(trimmed)) return null;
  return trimmed;
}

function headerValue(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === "function") return headers.get(name);
  const lowerName = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lowerName) {
      return Array.isArray(value) ? value[0] : value;
    }
  }
  return null;
}

export function resolvePinnedConnectionId(headers, body = null) {
  return (
    cleanConnectionId(headerValue(headers, CONNECTION_PIN_HEADER)) ||
    cleanConnectionId(headerValue(headers, LEGACY_CONNECTION_PIN_HEADER)) ||
    cleanConnectionId(body?.preferredConnectionId) ||
    null
  );
}
