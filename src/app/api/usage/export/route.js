// YurRouter Fase D (item 37) — export log jadi file (CSV/JSON).
// GET /api/usage/export?source=usage|routing|request-details&format=csv|json
//   &provider=&model=&connectionId=&status=&mode=&startDate=&endDate=&limit=
// Filter sama dengan endpoint baca yang sudah ada; limit maks 10.000 baris
// per export (dijepit ke bawah bila diminta lebih; sempitkan filter untuk
// data yang lebih besar). Streaming per halaman 500 baris — tidak memuat
// seluruh log ke memori sekaligus.
//
// Auth: route ini di bawah /api/usage, yang sudah masuk PROTECTED_API_PATHS
// di src/dashboardGuard.js — penjagaan dashboard login yang sama dengan
// route /api/usage/* lainnya. Tidak ada skema auth baru di sini.
//
// Redaksi: request-details diredaksi persis seperti API baca
// (/api/usage/request-details) via redactRequestDetail di logExport.js —
// payload request/response TIDAK PERNAH keluar mentah. usage/routing hanya
// mengekspor kolom yang sudah terekspos API baca (apiKeyMasked / apiKeyHash).

import { NextResponse } from "next/server";
import { getUsageHistory, getRequestDetails, listRoutingDecisions } from "@/lib/db/index.js";
import { authorizeTrafficInspector } from "@/lib/yur/trafficInspector";
import {
  LOG_EXPORT_COLUMNS,
  LOG_EXPORT_PAGE_SIZE,
  exportFilename,
  exportRowToObject,
  exportRowToValues,
  parseExportParams,
  toCsvLine,
} from "@/lib/yur/logExport.js";

export const dynamic = "force-dynamic";

// Ambil satu halaman (maks LOG_EXPORT_PAGE_SIZE baris) dari sumber yang benar.
async function fetchPage(source, filters, pageSize, offset) {
  if (source === "usage") {
    return getUsageHistory({ ...filters, limit: pageSize, offset });
  }
  if (source === "routing") {
    return listRoutingDecisions({
      mode: filters.mode || null,
      limit: pageSize,
      offset,
      since: filters.startDate || null,
      until: filters.endDate || null,
      // H5 (audit 2026-12-02): filter provider/model/status sebelumnya hilang
      // diam-diam di cabang ini — kini diteruskan ke listRoutingDecisions.
      provider: filters.provider || null,
      model: filters.model || null,
      status: filters.status || null,
    });
  }
  const page = Math.floor(offset / pageSize) + 1;
  const { details } = await getRequestDetails({ ...filters, page, pageSize });
  return details || [];
}

export async function GET(request) {
  // H3: gate sesi penuh (MFA-aware) DI ROUTE — jangan hanya mengandalkan
  // middleware, yang mengizinkan lewat bila requireLogin=false.
  const auth = await authorizeTrafficInspector(request);
  if (auth.status !== 200) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }
  try {
    const { searchParams } = new URL(request.url);
    const parsed = parseExportParams(searchParams);
    if (parsed.error) {
      return NextResponse.json({ error: parsed.error }, { status: parsed.status });
    }
    const { source, format, limit, filters } = parsed;

    const encoder = new TextEncoder();
    let exported = 0;
    let offset = 0;
    let started = false;

    const stream = new ReadableStream({
      async pull(controller) {
        if (exported >= limit) {
          if (format === "json") controller.enqueue(encoder.encode("]"));
          controller.close();
          return;
        }
        const pageSize = Math.min(LOG_EXPORT_PAGE_SIZE, limit - exported);
        const rows = await fetchPage(source, filters, pageSize, offset);
        offset += rows.length;

        if (!started) {
          started = true;
          if (format === "csv") {
            controller.enqueue(encoder.encode(`${toCsvLine(LOG_EXPORT_COLUMNS[source])}\r\n`));
          } else {
            controller.enqueue(encoder.encode("["));
          }
        } else if (format === "json" && rows.length > 0) {
          controller.enqueue(encoder.encode(","));
        }

        const chunks = [];
        for (const row of rows) {
          if (format === "csv") {
            chunks.push(`${toCsvLine(exportRowToValues(source, row))}\r\n`);
          } else {
            chunks.push(JSON.stringify(exportRowToObject(source, row)));
          }
          exported += 1;
          if (exported >= limit) break;
        }
        if (chunks.length > 0) {
          controller.enqueue(encoder.encode(chunks.join(format === "json" ? "," : "")));
        }
        if (rows.length < pageSize || exported >= limit) {
          if (format === "json") controller.enqueue(encoder.encode("]"));
          controller.close();
        }
      },
      cancel() {},
    });

    return new NextResponse(stream, {
      status: 200,
      headers: {
        "Content-Type": format === "csv" ? "text/csv; charset=utf-8" : "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="${exportFilename(source, format)}"`,
        "Cache-Control": "no-store",
        // L2: header berisi limit AKTUAL yang dipakai export ini (dari
        // parseExportParams — sudah dijepit ke LOG_EXPORT_MAX_ROWS), bukan
        // selalu 10000.
        "X-Export-Limit": String(limit),
      },
    });
  } catch (error) {
    console.error("[API] Gagal export log:", error);
    return NextResponse.json({ error: "Gagal mengekspor log" }, { status: 500 });
  }
}
