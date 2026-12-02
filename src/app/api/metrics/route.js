// YurRouter Fase 3 (kandidat 6) — GET /api/metrics, eksposisi Prometheus.
//
// Digerbang flag "prometheus" (default OFF): flag mati → 503, tidak ada
// metrik yang diekspos. Auth mengikuti dashboardGuard: /api/* deny-by-
// default (sesi dashboard / CLI token, atau requireLogin=false), jadi
// scraper Prometheus butuh salah satu dari itu — bukan endpoint publik.

import { isEnabled } from "@/lib/yur/featureFlags.js";
import { getSettings } from "@/lib/db/index.js";
import { renderMetrics } from "@/lib/yur/prometheus.js";

export const dynamic = "force-dynamic";

export async function GET() {
  await getSettings().catch(() => null); // segarkan cache flag settings
  if (!isEnabled("prometheus")) {
    return new Response("metrics disabled\n", {
      status: 503,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
      },
    });
  }
  return new Response(renderMetrics(), {
    status: 200,
    headers: {
      "Content-Type": "text/plain; version=0.0.4; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}
