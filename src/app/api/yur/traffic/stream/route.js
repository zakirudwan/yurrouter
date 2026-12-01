// YurRouter Fase D (item 35) — Traffic Inspector: live stream (SSE).
//
// GET /api/yur/traffic/stream?provider=&model=&status=
// → text/event-stream, event JSON:
//   { "type": "snapshot", "requests": [...], "routing": [...] }
//   { "type": "rows", "requests": [...baru...], "routing": [...baru...] }
//   keepalive ": ping" tiap 25 detik (pola /api/usage/stream).
//
// Pendekatan: polling DB sendiri tiap TRAFFIC_POLL_MS (3 detik) — TANPA
// mengubah hot path saveRequestUsage/saveRoutingDecision (tidak ada emit
// baru di jalur panas). Hanya baris dengan id di atas id terbesar yang sudah
// terkirim yang didorong; keterlambatan maks ~3 detik masih "live" untuk
// inspector. Filter provider/model/status diterapkan ke snapshot dan ke
// baris baru. Batas yang diketahui: snapshot hanya 20 baris terbaru — bila
// >20 request baru masuk dalam satu interval 3 detik, baris terlewat tidak
// dikirim ulang (tampil lagi lewat refresh daftar / paginasi). Di bawah
// beban normal (<20 req/3 detik) tidak ada yang hilang.
//
// Auth: gate inspector sendiri — 401 tanpa sesi, 403 bila sesi belum MFA
// padahal MFA aktif (lihat src/lib/yur/trafficInspector.js).

import { getUsageHistoryPage, listRoutingDecisions } from "@/lib/db/index.js";
import {
  TRAFFIC_POLL_MS,
  authorizeTrafficInspector,
  toTrafficRequest,
  toTrafficRouting,
} from "@/lib/yur/trafficInspector";

export const dynamic = "force-dynamic";

const SNAPSHOT_LIMIT = 20;

function usageNumericId(row) {
  return Number(String(row.id || "").replace(/^usage-/, ""));
}

function routingNumericId(row) {
  return Number(String(row.id || "").replace(/^routing-/, ""));
}

async function fetchSnapshot(filters) {
  const { rows } = await getUsageHistoryPage({ ...filters, page: 1, pageSize: SNAPSHOT_LIMIT });
  let decisions = await listRoutingDecisions({ limit: SNAPSHOT_LIMIT });
  if (filters.model) {
    decisions = decisions.filter((d) => d.chosenModel === filters.model || d.actualModel === filters.model);
  }
  if (filters.status) {
    decisions = decisions.filter((d) => d.outcome === filters.status);
  }
  return { requests: rows.map(toTrafficRequest), routing: decisions.map(toTrafficRouting) };
}

export async function GET(request) {
  const auth = await authorizeTrafficInspector(request);
  if (auth.status !== 200) {
    return new Response(JSON.stringify({ error: auth.error }), {
      status: auth.status,
      headers: { "Content-Type": "application/json" },
    });
  }

  const { searchParams } = new URL(request.url);
  const filters = {};
  for (const key of ["provider", "model", "status"]) {
    const v = searchParams.get(key);
    if (v) filters[key] = v;
  }

  const encoder = new TextEncoder();
  const state = { closed: false, timer: null, keepalive: null, lastUsageId: 0, lastRoutingId: 0 };

  const stream = new ReadableStream({
    async start(controller) {
      const send = (obj) => {
        if (state.closed) return;
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
      };

      const poll = async () => {
        if (state.closed) return;
        try {
          const snap = await fetchSnapshot(filters);
          const freshRequests = snap.requests.filter((r) => usageNumericId(r) > state.lastUsageId);
          const freshRouting = snap.routing.filter((r) => routingNumericId(r) > state.lastRoutingId);
          for (const r of snap.requests) state.lastUsageId = Math.max(state.lastUsageId, usageNumericId(r));
          for (const r of snap.routing) state.lastRoutingId = Math.max(state.lastRoutingId, routingNumericId(r));
          if (freshRequests.length || freshRouting.length) {
            send({ type: "rows", requests: freshRequests, routing: freshRouting });
          }
        } catch {
          // Poll gagal sekali (mis. DB terkunci sesaat) = lewati siklus ini,
          // jangan matikan stream. Siklus berikutnya mencoba lagi.
        }
      };

      try {
        const snap = await fetchSnapshot(filters);
        for (const r of snap.requests) state.lastUsageId = Math.max(state.lastUsageId, usageNumericId(r));
        for (const r of snap.routing) state.lastRoutingId = Math.max(state.lastRoutingId, routingNumericId(r));
        send({ type: "snapshot", ...snap });
      } catch {
        state.closed = true;
        clearInterval(state.timer);
        clearInterval(state.keepalive);
        return;
      }

      state.timer = setInterval(poll, TRAFFIC_POLL_MS);
      state.keepalive = setInterval(() => {
        if (state.closed) { clearInterval(state.keepalive); return; }
        try {
          controller.enqueue(encoder.encode(": ping\n\n"));
        } catch {
          state.closed = true;
          clearInterval(state.timer);
          clearInterval(state.keepalive);
        }
      }, 25000);
    },

    cancel() {
      state.closed = true;
      clearInterval(state.timer);
      clearInterval(state.keepalive);
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    },
  });
}
