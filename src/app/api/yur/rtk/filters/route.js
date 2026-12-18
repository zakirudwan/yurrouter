// YurRouter — katalog 55 filter RTK mesin B (per-tool).
// GET /api/yur/rtk/filters — auth sama /api/* lain (dashboardGuard
// deny-by-default; route ini tidak masuk daftar publik).
// Query opsional: ?filters=id1,id2 &categories=git,build untuk melihat
// status enabled terhadap allowlist per-combo ([] = semua mati).
// Nilai tak dikenal = 400 (bukan diam-diam diabaikan); trim +
// lowercase + alias kategori sama persis dengan settings
// (normalizeRtkAllowlist di pipelineSettings.js).

import { NextResponse } from "next/server";
import { rtkFilterCatalog } from "@/lib/yur/rtk.js";
import {
  normalizeRtkAllowlist,
  RTK_FILTER_IDS,
  RTK_CATEGORIES,
  RTK_CATEGORY_ALIASES,
} from "@/lib/yur/pipelineSettings.js";

export const dynamic = "force-dynamic";

function parseList(value) {
  if (value === null) return undefined;
  if (value === "") return []; // eksplisit kosong = allowlist kosong
  return value.split(",").map((v) => v.trim()).filter(Boolean);
}

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const filtersAllow = normalizeRtkAllowlist(
      parseList(searchParams.get("filters")), "Filter", RTK_FILTER_IDS,
    );
    if (filtersAllow.error) {
      return NextResponse.json({ error: filtersAllow.error }, { status: 400 });
    }
    const categoriesAllow = normalizeRtkAllowlist(
      parseList(searchParams.get("categories")), "Kategori", RTK_CATEGORIES, RTK_CATEGORY_ALIASES,
    );
    if (categoriesAllow.error) {
      return NextResponse.json({ error: categoriesAllow.error }, { status: 400 });
    }
    const filters = rtkFilterCatalog({
      filters: filtersAllow.value,
      categories: categoriesAllow.value,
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
