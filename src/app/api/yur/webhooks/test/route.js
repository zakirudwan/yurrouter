// YurRouter Fase D (item 36) — endpoint uji webhook.
// POST: kirim satu event `webhook.test` ke URL webhook yang tersimpan
// (atau `url` di body, bila user mengetes sebelum menyimpan) dengan SATU
// percobaan sinkron — hasilnya dilaporkan apa adanya (status/error).
// SSRF guard jalan di deliverWebhookOnce: URL privat ditolak di sini
// sebelum ada koneksi keluar. Secret TIDAK PERNAH ditulis ke log.
// GET: config webhook yang aman ditampilkan (tanpa secret).
//
// Auth (H3): gate sesi penuh (MFA-aware) DI ROUTE via
// authorizeTrafficInspector — jangan hanya mengandalkan middleware, yang
// mengizinkan lewat bila requireLogin=false.
// Rate limit (M9): tiap sesi/IP dibatasi 10 percobaan/menit + maks 2
// percobaan bersamaan (sliding window in-memory, pola Map seperti
// loginLimiter / rateLimit.js). Tanpa ini endpoint bisa dipakai membanjiri
// URL target (SSRF-adjacent abuse) atau menghabiskan worker fetch.

import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { getSettings } from "@/lib/db/index.js";
import { getClientIp } from "@/lib/auth/loginLimiter";
import { authorizeTrafficInspector } from "@/lib/yur/trafficInspector";
import { buildWebhookEvent, getWebhookConfig, WEBHOOK_EVENTS, WEBHOOK_EVENT_LABELS } from "@/lib/yur/webhookBus.js";
import { deliverWebhookOnce } from "@/lib/yur/webhookDispatch.js";

export const dynamic = "force-dynamic";

export const WEBHOOK_TEST_RATE_WINDOW_MS = 60_000;
export const WEBHOOK_TEST_MAX_PER_WINDOW = 10;
export const WEBHOOK_TEST_MAX_CONCURRENT = 2;

// Factory (pola createLoginLimiter): kunci = sesi/IP -> { hits, inFlight }.
// Instance default dipakai route; factory diekspor supaya bisa diuji unit
// tanpa state global bocor antar-tes.
export function createWebhookTestLimiter() {
  const buckets = new Map(); // key -> { hits: number[], inFlight: number }

  function getBucket(key) {
    let b = buckets.get(key);
    if (!b) {
      b = { hits: [], inFlight: 0 };
      buckets.set(key, b);
    }
    return b;
  }

  // Cek + catat. Mengembalikan { allowed } atau { allowed:false,
  // retryAfterSec }. Slot bersamaan dilepas lewat release() — pemanggil
  // WAJIB memanggilnya di finally.
  function check(key, now = Date.now()) {
    const b = getBucket(key);
    b.hits = b.hits.filter((t) => t > now - WEBHOOK_TEST_RATE_WINDOW_MS);
    if (b.inFlight >= WEBHOOK_TEST_MAX_CONCURRENT) {
      return { allowed: false, reason: "concurrent", retryAfterSec: 5 };
    }
    if (b.hits.length >= WEBHOOK_TEST_MAX_PER_WINDOW) {
      const retryAfterSec = Math.max(1, Math.ceil((b.hits[0] + WEBHOOK_TEST_RATE_WINDOW_MS - now) / 1000));
      return { allowed: false, reason: "rate", retryAfterSec };
    }
    b.hits.push(now);
    b.inFlight += 1;
    return { allowed: true };
  }

  function release(key) {
    const b = buckets.get(key);
    if (b) b.inFlight = Math.max(0, b.inFlight - 1);
  }

  function reset() {
    buckets.clear();
  }

  return { check, release, reset };
}

const webhookTestLimiter = createWebhookTestLimiter();
export const resetWebhookTestLimiter = webhookTestLimiter.reset;

// Kunci limiter: IP klien (getClientIp — anti-spoof seperti loginLimiter)
// + hash token sesi, supaya beberapa admin di belakang satu IP tidak
// saling menghabiskan kuota. Hash saja yang dipakai — token tidak pernah
// disimpan di bucket.
export function webhookTestLimitKey(request) {
  const token = request?.cookies?.get?.("auth_token")?.value || "";
  const tokenHash = createHash("sha256").update(token, "utf8").digest("hex").slice(0, 16);
  return `${getClientIp(request)}:${tokenHash}`;
}

export async function GET(request) {
  const auth = await authorizeTrafficInspector(request);
  if (auth.status !== 200) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }
  try {
    const config = await getWebhookConfig();
    return NextResponse.json({ ...config, allEvents: WEBHOOK_EVENTS, eventLabels: WEBHOOK_EVENT_LABELS });
  } catch (e) {
    return NextResponse.json({ error: e?.message || "Gagal memuat config webhook" }, { status: 500 });
  }
}

export async function POST(request) {
  const auth = await authorizeTrafficInspector(request);
  if (auth.status !== 200) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }
  const limitKey = webhookTestLimitKey(request);
  const limit = webhookTestLimiter.check(limitKey);
  if (!limit.allowed) {
    return NextResponse.json(
      {
        ok: false,
        error:
          limit.reason === "concurrent"
            ? `Terlalu banyak percobaan webhook bersamaan (maks ${WEBHOOK_TEST_MAX_CONCURRENT}) — tunggu percobaan yang sedang jalan selesai`
            : `Terlalu banyak percobaan webhook (maks ${WEBHOOK_TEST_MAX_PER_WINDOW}/menit) — coba lagi setelah ${limit.retryAfterSec} detik`,
      },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSec) } }
    );
  }
  try {
    const body = await request.json().catch(() => ({}));
    const settings = await getSettings();
    const url = String(body.url || settings.webhookUrl || "").trim();
    if (!url) {
      return NextResponse.json({ ok: false, error: "URL webhook belum diisi — simpan dulu di Settings" }, { status: 400 });
    }
    const payload = buildWebhookEvent({
      event: "webhook.test",
      kind: "test",
      title: "Uji webhook YurRouter",
      message: "Ini event uji dari YurRouter. Bila Anda menerima ini, webhook sudah terpasang benar.",
      status: "active",
      dedupKey: `webhook-test|${Date.now()}`,
    });
    const res = await deliverWebhookOnce(url, payload, { secret: settings.webhookSecret || "" });
    if (res.ok) {
      return NextResponse.json({ ok: true, status: res.status, event: payload.event });
    }
    return NextResponse.json({ ok: false, status: res.status ?? null, error: res.error || "Gagal mengirim webhook" }, { status: 502 });
  } catch (e) {
    return NextResponse.json({ ok: false, error: e?.message || "Gagal mengirim webhook" }, { status: 500 });
  } finally {
    webhookTestLimiter.release(limitKey);
  }
}
