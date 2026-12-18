// YurRouter — katalog 55 filter RTK mesin B (per-tool).
// GET /api/yur/rtk/filters — auth sama /api/* lain (dashboardGuard
// deny-by-default; route ini tidak masuk daftar publik).
// Query opsional: ?filters=id1,id2 &categories=git,build untuk melihat
// status enabled terhadap allowlist per-combo ([] = semua mati).

import { NextResponse } from "next/server";
import { rtkFilterCatalog } from "@/lib/yur/rtk.js";

export const dynamic = "force-dynamic";

function parseList(value) {
  if (value === null) return undefined;
  if (value === "") return []; // eksplisit kosong = allowlist kosong
  return value.split(",").map((v) => v.trim()).filter(Boolean);
}

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const filters = rtkFilterCatalog({
      filters: parseList(searchParams.get("filters")),
      categories: parseList(searchParams.get("categories")),
    });
    return NextResponse.json({
      total: filters.length,
      categories: [...new Set(filters.map((f) => f.category))].sort(),
      filters,
    });
  } catch (e) {
    return NextResponse.json(
      { error: e?.message || "Gagal memuat katalog filter RTK" },
      { status: 500 },
    );
  }
}
