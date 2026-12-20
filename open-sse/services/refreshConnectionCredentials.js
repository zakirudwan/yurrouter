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
 *      baru, bukan pulang dengan token basi; waiter beda `purpose` —
 *      mis. copilot vs access-token — juga memicu flight berikutnya
 *      sesudah flight berjalan selesai, tidak pernah paralel),
 *   2. baca ulang DB di dalam flight + adopsi RT terbaru dari DB bila
 *      berubah (kecuali snapshot caller terbukti strictly lebih baru),
 *   3. retry di dalam flight (RT berotasi dari attempt gagal dipakai
 *      attempt berikutnya dan dipersist antara via CAS; adopsi DB lama
 *      di antara attempt tidak menimpa RT rotasi; error unrecoverable
 *      tidak di-retry),
 *   4. persist CAS: hanya menulis bila RT di DB masih sama dengan RT DB
 *      terakhir yang diketahui; CAS kalah = adopsi kredensial pemenang
 *      penuh, RT lebih baru tidak pernah tertimpa.
 *
 * Dependensi DB/refresh disuntik caller (src/sse/services/tokenRefresh.js
 * mengikat localDb; chatCore menyuntik executor.refreshCredentials),
 * jadi modul ini bebas DB/network dan bisa diuji konkurensinya.
 * Lock lama di bawah pintu (dedup per token di provider refresh) tetap
 * ada sebagai pertahanan lapis kedua untuk caller non-koneksi; yang
 * dilarang adalah jalur refresh koneksi yang melewati pintu ini
 * (scripts/check-oauth-refresh-gate.mjs).
 */

import { createHash } from "node:crypto";
import { isUnrecoverableRefreshError } from "./tokenRefresh.js";

/** Flight aktif per kunci koneksi: { promise, force, purpose }. */
const flights = new Map();

function flightKey(provider, credentials) {
  const connectionId = credentials?.connectionId || credentials?.id;
  if (connectionId) return `conn:${connectionId}`;
  // Fallback standalone tanpa connectionId: identitas akun dari token
  // yang dimiliki caller — refreshToken bila ada, selain itu
  // accessToken (mis. copilot GitHub tanpa RT: kunci konstan lama
  // membuat dua akun berbagi satu flight dan akun kedua mengadopsi
  // copilotToken+accessToken akun pertama), terakhir copilotToken.
  // Hanya hash yang masuk kunci in-memory; token mentah tidak pernah
  // masuk kunci/log. Pengelompokan sama seperti sebelumnya untuk
  // pemegang RT yang sama (single-flight per RT tetap).
  const identity = credentials?.refreshToken
    || credentials?.accessToken
    || credentials?.providerSpecificData?.copilotToken
    || "";
  const digest = createHash("sha256").update(String(identity)).digest("hex");
  return `token:${provider}:${digest}`;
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

/**
 * Adopsi kredensial pemenang DB tanpa syarat timestamp: dipakai saat
 * CAS kalah (DB adalah kebenaran, walau lastRefreshAt pemenang lampau)
 * dan saat DB berubah ke RT ketiga di antara attempt. Semua field
 * kredensial pemenang menang, termasuk expiresAt/idToken/psd.
 */
function adoptWinner(creds, current) {
  if (!current) return creds;
  return {
    ...creds,
    accessToken: current.accessToken || creds.accessToken,
    refreshToken: current.refreshToken || creds.refreshToken,
    apiKey: current.apiKey || creds.apiKey,
    idToken: current.idToken || creds.idToken,
    expiresAt: current.expiresAt || current.tokenExpiresAt || creds.expiresAt,
    lastRefreshAt: current.lastRefreshAt || creds.lastRefreshAt,
    providerSpecificData: current.providerSpecificData
      ? { ...creds.providerSpecificData, ...current.providerSpecificData }
      : creds.providerSpecificData,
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
  // RT DB terakhir yang diketahui flight ini. undefined = DB belum
  // terbaca (tanpa loadConnection / baris tidak ada / baca gagal):
  // CAS expected jatuh ke RT yang dipakai attempt. null = baris DB
  // ada tapi tanpa RT. Nilai ini yang jadi expected CAS — bukan RT
  // attempt, karena RT rotasi/caller-baru belum tentu ada di DB.
  let dbKnownRefreshToken;

  if (connectionId && loadConnection) {
    const latest = await loadConnection(connectionId).catch(() => null);
    if (latest) dbKnownRefreshToken = latest.refreshToken || null;
    const adopted = adoptFromDb(creds, latest);
    creds = adopted.creds;
    adoptedFromDb = adopted.adopted;
  }

  const due = force === true
    || (typeof shouldRefresh === "function" ? !!shouldRefresh(creds) : shouldRefresh !== false);
  if (!due) {
    return { credentials: creds, refreshed: false, adoptedFromDb, casApplied: null, error: null };
  }

  const expectedForCas = (attemptRefreshToken) =>
    dbKnownRefreshToken !== undefined
      ? dbKnownRefreshToken
      : (attemptRefreshToken || null);

  // RT yang sudah dipakai attempt flight ini: tidak pernah diadopsi
  // balik dari DB (bacaan basi / replica lag), RT itu sudah terpakai.
  const consumedRefreshTokens = new Set();
  let lastError = null;
  for (let attempt = 0; attempt < Math.max(1, maxRetries); attempt++) {
    if (attempt > 0) {
      const delay = retryDelayMs ?? attempt * 1000;
      if (delay > 0) await new Promise((r) => setTimeout(r, delay));
      // Baca ulang DB di antara attempt, TAPI adopsi DB lama tidak
      // boleh menimpa RT rotasi attempt sebelumnya (RT lama sudah
      // terpakai; memakainya lagi = invalid_grant). Hanya RT DB yang
      // berubah dari yang terakhir diketahui DAN beda dari RT kita
      // (jalur/proses lain menang) yang diadopsi penuh.
      if (connectionId && loadConnection) {
        const latest = await loadConnection(connectionId).catch(() => null);
        if (latest) {
          const latestRt = latest.refreshToken || null;
          if (latestRt === creds.refreshToken) {
            dbKnownRefreshToken = latestRt;
          } else if (latestRt !== dbKnownRefreshToken && !consumedRefreshTokens.has(latestRt)) {
            creds = adoptWinner(creds, latest);
            dbKnownRefreshToken = latestRt;
            adoptedFromDb = true;
          }
          // latestRt === dbKnownRefreshToken: DB belum berubah —
          // pertahankan creds (termasuk RT rotasi yang belum terpersist).
        }
      }
    }

    const attemptRefreshToken = creds.refreshToken || null;
    if (attemptRefreshToken) consumedRefreshTokens.add(attemptRefreshToken);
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
      // wajib dipakai attempt berikutnya (RT lama sudah terpakai) dan
      // dipersist ANTARA via CAS expected RT DB terakhir, supaya
      // proses lain / restart tidak memakai RT lama lagi. Persist
      // antara gagal/kalah-baris-hilang tidak membuang RT rotasi:
      // CAS final tetap expected RT DB terakhir yang diketahui.
      if (result?.refreshToken && result.refreshToken !== creds.refreshToken) {
        const rotatedAt = result.lastRefreshAt || new Date().toISOString();
        creds = { ...creds, refreshToken: result.refreshToken, lastRefreshAt: rotatedAt };
        if (persist) {
          try {
            const persisted = await persist({
              connectionId,
              expectedRefreshToken: expectedForCas(attemptRefreshToken),
              updates: {
                ...result,
                lastRefreshAt: rotatedAt,
                existingProviderSpecificData: creds.providerSpecificData,
              },
              credentials: creds,
            });
            if (persisted === true || persisted?.applied === true) {
              dbKnownRefreshToken = result.refreshToken;
            } else if (persisted?.current) {
              // Jalur lain sudah menulis RT lebih baru: DB menang,
              // jangan retry memakai RT kita yang kalah balapan.
              return {
                credentials: adoptWinner(creds, persisted.current),
                refreshed: true, adoptedFromDb: true, casApplied: false, error: null,
              };
            }
          } catch (e) {
            log?.warn?.("TOKEN_REFRESH", `persist rotated refresh token failed: ${e?.message || e}`);
          }
        }
      }
      lastError = result?.error || "refresh returned no credentials";
      continue;
    }

    const merged = mergeRefreshed(creds, result);
    let casApplied = null;
    if (persist) {
      try {
        const persisted = await persist({
          connectionId,
          expectedRefreshToken: expectedForCas(attemptRefreshToken),
          updates: {
            ...result,
            // lastRefreshAt/expiresAt hasil merge ikut dipersist:
            // refreshFn yang tidak mengembalikan keduanya tidak boleh
            // meninggalkan timestamp/expiry lama di DB.
            ...(merged.lastRefreshAt ? { lastRefreshAt: merged.lastRefreshAt } : {}),
            ...(merged.expiresAt && !result.expiresAt && !result.expiresIn
              ? { expiresAt: merged.expiresAt }
              : {}),
            existingProviderSpecificData: creds.providerSpecificData,
          },
          credentials: merged,
        });
        casApplied = persisted === true || persisted?.applied === true;
        if (!casApplied && persisted?.current) {
          // CAS kalah: pemenang sudah menulis RT lebih baru. Adopsi
          // kredensial DB penuh (termasuk expiresAt/psd/idToken),
          // jangan timpa, jangan pakai hasil kita.
          return {
            credentials: adoptWinner(merged, persisted.current),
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
 * @param {string} [opts.purpose] tujuan refresh (default "credentials";
 *   mis. "copilot" untuk token Copilot GitHub). Waiter beda purpose
 *   tidak berbagi hasil flight lain: ia menunggu flight berjalan lalu
 *   memicu flight berikutnya dengan refreshFn-nya sendiri (serial per
 *   koneksi, tidak pernah dua refresh bersamaan).
 * @param {number} [opts.maxRetries] attempt di dalam flight (default 1)
 * @param {number} [opts.retryDelayMs] jeda antar attempt (default attempt*1000)
 * @returns {Promise<{credentials: object, refreshed: boolean, adoptedFromDb: boolean, casApplied: boolean|null, error: string|null}>}
 */
export async function refreshConnectionCredentials(opts) {
  const key = flightKey(opts.provider, opts.credentials);
  const force = opts.force === true;
  const purpose = opts.purpose || "credentials";
  let currentOpts = opts;
  let joins = 0;
  for (;;) {
    const existing = flights.get(key);
    if (existing) {
      const shared = await existing.promise;
      // Waiter yang tidak boleh pulang dengan hasil flight ini:
      //  - beda purpose (mis. copilot gabung flight access-token:
      //    refreshed=true flight lain bukan refresh copilot-nya), atau
      //  - force gabung flight non-force yang memutuskan tidak refresh
      //    (token basi untuk retry 401).
      // Keduanya memicu/gabung flight berikutnya dengan refreshFn
      // sendiri — serial sesudah flight berjalan, bukan paralel.
      const needsOwnFlight = existing.purpose !== purpose
        || (force && !existing.force && !shared.refreshed);
      if (needsOwnFlight && joins < 8) {
        joins++;
        // Snapshot waiter diperbarui dari hasil flight sebelumnya
        // (mis. access token baru untuk pertukaran copilot), supaya
        // flight berikutnya tidak memakai kredensial basi.
        if (shared.credentials) {
          currentOpts = {
            ...currentOpts,
            credentials: { ...currentOpts.credentials, ...shared.credentials },
          };
        }
        continue;
      }
      return cloneResult(shared);
    }
    const promise = runFlight({ maxRetries: 1, ...currentOpts, force });
    const flight = { promise, force, purpose };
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
