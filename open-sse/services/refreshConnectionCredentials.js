/**
 * Pintu tunggal refresh kredensial OAuth per koneksi.
 *
 * Sebelumnya ada tiga lock yang tidak saling kenal — singleFlight
 * (accountRotation, dipakai checkAndRefreshToken), refreshLocks
 * (oauthCredentialManager), dedupRefresh (tokenRefresh/dedup, per nilai
 * token) — plus bypass 401 chatCore yang memanggil
 * executor.refreshCredentials langsung tanpa lock sama sekali. Dua jalur
 * bersamaan bisa memakai refresh-token berotasi yang sama (yang kedua
 * kena invalid_grant, sesi dicabut) atau persist RT lama menimpa RT baru.
 *
 * Semua jalur refresh koneksi sekarang lewat sini:
 *   1. single-flight per koneksi (waiter berbagi satu flight; waiter
 *      force yang gabung flight non-force tanpa refresh memicu flight
 *      baru, bukan pulang dengan token basi),
 *   2. baca ulang DB di dalam flight + adopsi RT terbaru dari DB bila
 *      berubah (kecuali snapshot caller terbukti strictly lebih baru),
 *   3. retry di dalam flight (RT berotasi dari attempt gagal dipakai
 *      attempt berikutnya; error unrecoverable tidak di-retry),
 *   4. persist CAS: hanya menulis bila RT di DB masih sama dengan RT
 *      yang dipakai refresh; CAS kalah = adopsi kredensial pemenang,
 *      RT lebih baru tidak pernah tertimpa.
 *
 * Dependensi DB/refresh disuntik caller (src/sse/services/tokenRefresh.js
 * mengikat localDb; chatCore menyuntik executor.refreshCredentials),
 * jadi modul ini bebas DB/network dan bisa diuji konkurensinya.
 * Lock lama di bawah pintu (dedup per token di provider refresh) tetap
 * ada sebagai pertahanan lapis kedua untuk caller non-koneksi; yang
 * dilarang adalah jalur refresh koneksi yang melewati pintu ini
 * (scripts/check-oauth-refresh-gate.mjs).
 */

import { isUnrecoverableRefreshError } from "./tokenRefresh.js";

/** Flight aktif per kunci koneksi: { promise, force }. */
const flights = new Map();

function flightKey(provider, credentials) {
  const connectionId = credentials?.connectionId || credentials?.id;
  if (connectionId) return `conn:${connectionId}`;
  // Kunci in-memory saja, tidak pernah dilog (sama seperti jalur lama).
  return `token:${provider}:${credentials?.refreshToken || ""}`;
}

function parseMs(value) {
  const ms = Date.parse(value || "");
  return Number.isFinite(ms) ? ms : null;
}

function cloneResult(result) {
  return {
    ...result,
    credentials: result.credentials
      ? {
          ...result.credentials,
          providerSpecificData: result.credentials.providerSpecificData
            ? { ...result.credentials.providerSpecificData }
            : result.credentials.providerSpecificData,
        }
      : result.credentials,
  };
}

/**
 * Adopsi token DB ke snapshot caller bila DB berubah dan tidak terbukti
 * lebih lama. Mengembalikan { creds, adopted }.
 */
function adoptFromDb(creds, latest) {
  if (!latest?.refreshToken || latest.refreshToken === creds.refreshToken) {
    return { creds, adopted: false };
  }
  const dbMs = parseMs(latest.lastRefreshAt);
  const credsMs = parseMs(creds.lastRefreshAt);
  if (credsMs !== null && dbMs !== null && credsMs > dbMs) {
    return { creds, adopted: false };
  }
  return {
    adopted: true,
    creds: {
      ...creds,
      refreshToken: latest.refreshToken,
      accessToken: latest.accessToken || creds.accessToken,
      expiresAt: latest.expiresAt || latest.tokenExpiresAt || creds.expiresAt,
      lastRefreshAt: latest.lastRefreshAt || creds.lastRefreshAt,
      providerSpecificData: latest.providerSpecificData
        ? { ...creds.providerSpecificData, ...latest.providerSpecificData }
        : creds.providerSpecificData,
    },
  };
}

function mergeRefreshed(creds, refreshed) {
  const next = { ...creds, ...refreshed };
  if (refreshed.expiresIn && !refreshed.expiresAt) {
    next.expiresAt = new Date(Date.now() + refreshed.expiresIn * 1000).toISOString();
  }
  if (refreshed.providerSpecificData) {
    next.providerSpecificData = {
      ...creds.providerSpecificData,
      ...refreshed.providerSpecificData,
    };
  }
  if (!next.lastRefreshAt || next.lastRefreshAt === creds.lastRefreshAt) {
    next.lastRefreshAt = refreshed.lastRefreshAt || new Date().toISOString();
  }
  return next;
}

function isSuccess(result) {
  return !!(result?.accessToken || result?.apiKey || result?.copilotToken || result?.token);
}

async function runFlight({
  provider, credentials, refreshFn, loadConnection, persist,
  shouldRefresh, force, maxRetries, retryDelayMs, log,
}) {
  let creds = { ...credentials };
  if (!creds.connectionId && creds.id) creds.connectionId = creds.id;
  const connectionId = creds.connectionId || null;
  let adoptedFromDb = false;

  if (connectionId && loadConnection) {
    const latest = await loadConnection(connectionId).catch(() => null);
    const adopted = adoptFromDb(creds, latest);
    creds = adopted.creds;
    adoptedFromDb = adopted.adopted;
  }

  const due = force === true
    || (typeof shouldRefresh === "function" ? !!shouldRefresh(creds) : shouldRefresh !== false);
  if (!due) {
    return { credentials: creds, refreshed: false, adoptedFromDb, casApplied: null, error: null };
  }

  let lastError = null;
  for (let attempt = 0; attempt < Math.max(1, maxRetries); attempt++) {
    if (attempt > 0) {
      const delay = retryDelayMs ?? attempt * 1000;
      if (delay > 0) await new Promise((r) => setTimeout(r, delay));
      // Proses/jalur lain mungkin sudah merotasi RT selama kita retry:
      // baca ulang DB sebelum memakai RT lama lagi.
      if (connectionId && loadConnection) {
        const latest = await loadConnection(connectionId).catch(() => null);
        const adopted = adoptFromDb(creds, latest);
        if (adopted.adopted) {
          creds = adopted.creds;
          adoptedFromDb = true;
        }
      }
    }

    const expectedRefreshToken = creds.refreshToken || null;
    let result = null;
    try {
      result = await refreshFn({ ...creds });
    } catch (e) {
      lastError = e?.message || String(e);
      log?.warn?.("TOKEN_REFRESH", `refresh attempt ${attempt + 1} threw: ${lastError}`);
      continue;
    }

    if (isUnrecoverableRefreshError(result)) {
      return {
        credentials: creds, refreshed: false, adoptedFromDb,
        casApplied: null, error: result.error,
      };
    }

    if (!isSuccess(result)) {
      // RT berotasi dari attempt yang belum menghasilkan access token
      // wajib dipakai attempt berikutnya (RT lama sudah terpakai).
      if (result?.refreshToken && result.refreshToken !== creds.refreshToken) {
        creds = { ...creds, refreshToken: result.refreshToken };
      }
      lastError = result?.error || "refresh returned no credentials";
      continue;
    }

    const merged = mergeRefreshed(creds, result);
    let casApplied = null;
    if (connectionId && persist) {
      try {
        const persisted = await persist({
          connectionId,
          expectedRefreshToken,
          updates: { ...result, existingProviderSpecificData: creds.providerSpecificData },
          credentials: merged,
        });
        casApplied = persisted === true || persisted?.applied === true;
        if (!casApplied && persisted?.current) {
          // CAS kalah: pemenang sudah menulis RT lebih baru. Adopsi
          // kredensial DB, jangan timpa, jangan pakai hasil kita.
          const winner = adoptFromDb(merged, persisted.current);
          return {
            credentials: winner.adopted ? winner.creds : {
              ...merged,
              accessToken: persisted.current.accessToken || merged.accessToken,
              refreshToken: persisted.current.refreshToken || merged.refreshToken,
              lastRefreshAt: persisted.current.lastRefreshAt || merged.lastRefreshAt,
            },
            refreshed: true, adoptedFromDb: true, casApplied: false, error: null,
          };
        }
      } catch (e) {
        // Persist gagal tidak menggagalkan request yang sudah dapat token
        // baru (perilaku lama updateProviderCredentials), tapi ditandai
        // supaya caller/log tahu RT baru belum tersimpan.
        casApplied = false;
        log?.warn?.("TOKEN_REFRESH", `persist refreshed credentials failed: ${e?.message || e}`);
      }
    }
    return { credentials: merged, refreshed: true, adoptedFromDb, casApplied, error: null };
  }

  return {
    credentials: creds, refreshed: false, adoptedFromDb,
    casApplied: null, error: lastError,
  };
}

/**
 * @param {object} opts
 * @param {string} opts.provider
 * @param {object} opts.credentials snapshot caller (connectionId/id bila ada)
 * @param {(creds: object) => Promise<object|null>} opts.refreshFn refresh sungguhan
 * @param {(connectionId: string) => Promise<object|null>} [opts.loadConnection]
 * @param {(arg: {connectionId: string, expectedRefreshToken: string|null, updates: object, credentials: object}) => Promise<{applied: boolean, current?: object}|boolean>} [opts.persist]
 * @param {boolean|((creds: object) => boolean)} [opts.shouldRefresh] default true
 * @param {boolean} [opts.force] refresh tanpa cek jatuh tempo (401/background)
 * @param {number} [opts.maxRetries] attempt di dalam flight (default 1)
 * @param {number} [opts.retryDelayMs] jeda antar attempt (default attempt*1000)
 * @returns {Promise<{credentials: object, refreshed: boolean, adoptedFromDb: boolean, casApplied: boolean|null, error: string|null}>}
 */
export async function refreshConnectionCredentials(opts) {
  const key = flightKey(opts.provider, opts.credentials);
  const force = opts.force === true;
  let joins = 0;
  for (;;) {
    const existing = flights.get(key);
    if (existing) {
      const shared = await existing.promise;
      // Waiter force (mis. retry 401) yang gabung flight proaktif yang
      // memutuskan tidak refresh tidak boleh pulang dengan token basi:
      // mulai/gabung flight berikutnya dengan refreshFn-nya sendiri.
      if (force && !existing.force && !shared.refreshed && joins < 2) {
        joins++;
        continue;
      }
      return cloneResult(shared);
    }
    const promise = runFlight({ maxRetries: 1, ...opts, force });
    const flight = { promise, force };
    flights.set(key, flight);
    try {
      const result = await promise;
      return cloneResult(result);
    } finally {
      if (flights.get(key) === flight) flights.delete(key);
    }
  }
}

/** Test/maintenance hook: drop in-flight entries (does not cancel runs). */
export function clearRefreshFlights() {
  flights.clear();
}
