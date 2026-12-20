import { NextResponse } from "next/server";
import { getDisabledModels, disableModels, enableModels } from "@/lib/disabledModelsDb";
import { validateEnabledModels } from "@/shared/utils/modelAllowlist.js";

export const dynamic = "force-dynamic";

// Kunci disabled case-insensitive (C3/P3-1): "OpenAI"/"openai"
// kunci yang sama untuk baca/hapus, konsisten disabledSetFor yang
// menggabung varian case. Penulisan POST tetap verbatim asal.
function matchingKeys(all, providerAlias) {
  const lower = providerAlias.toLowerCase();
  return Object.keys(all || {})
    .filter((key) => key.trim().toLowerCase() === lower);
}

// GET /api/models/disabled?providerAlias=xxx
// Alias case-insensitive: ids semua kunci varian case digabung,
// dedupe persis urutan pertama.
export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const providerAlias = searchParams.get("providerAlias")?.trim();
    const all = await getDisabledModels();
    if (providerAlias) {
      const ids = [];
      const seen = new Set();
      for (const key of matchingKeys(all, providerAlias)) {
        for (const id of Array.isArray(all[key]) ? all[key] : []) {
          if (seen.has(id)) continue;
          seen.add(id);
          ids.push(id);
        }
      }
      return NextResponse.json({ ids });
    }
    return NextResponse.json({ disabled: all });
  } catch (error) {
    console.log("Error fetching disabled models:", error);
    return NextResponse.json({ error: "Failed to fetch disabled models" }, { status: 500 });
  }
}

// POST /api/models/disabled  body: { providerAlias, ids: [...] }
// Batch C2: validasi tulis — providerAlias string non-kosong (trim),
// ids array maks 500 entri string non-kosong (trim, dedupe persis).
// Invalid = 400 dan kv utuh. Kunci tak dikenal diterima apa adanya
// (alias/prefix node/kunci semu search/fetch sah sebagai kunci).
export async function POST(request) {
  try {
    const { providerAlias, ids } = await request.json();
    if (typeof providerAlias !== "string" || !providerAlias.trim()) {
      return NextResponse.json(
        { error: "providerAlias must be a non-empty string" }, { status: 400 });
    }
    const checked = validateEnabledModels(ids);
    if (!checked.ok) {
      return NextResponse.json(
        { error: checked.error.replace("enabledModels", "ids") },
        { status: 400 });
    }
    await disableModels(providerAlias.trim(), checked.value);
    return NextResponse.json({ success: true });
  } catch (error) {
    console.log("Error disabling models:", error);
    return NextResponse.json({ error: "Failed to disable models" }, { status: 500 });
  }
}

// DELETE /api/models/disabled?providerAlias=xxx[&id=yyy]
// id di-trim; tanpa id = clear-all kunci itu (semantik asal).
// id hadir tapi kosong sesudah trim = 400, bukan clear-all diam-diam.
// P3-1: alias + id case-insensitive di semua kunci varian case
// (id tersimpan verbatim yang dihapus); kunci lain tidak disentuh.
// Tanpa kecocokan = sukses no-op seperti asal.
export async function DELETE(request) {
  try {
    const { searchParams } = new URL(request.url);
    const providerAlias = searchParams.get("providerAlias")?.trim();
    const rawId = searchParams.get("id");
    const id = rawId === null ? null : rawId.trim();
    if (!providerAlias) {
      return NextResponse.json({ error: "providerAlias required" }, { status: 400 });
    }
    if (rawId !== null && !id) {
      return NextResponse.json({ error: "id must be non-empty" }, { status: 400 });
    }
    const all = await getDisabledModels();
    const keys = matchingKeys(all, providerAlias);
    if (!id) {
      // Clear-all: semua varian case; tak ada kunci = panggilan asal.
      for (const key of keys.length ? keys : [providerAlias]) {
        await enableModels(key, []);
      }
    } else {
      const lowerId = id.toLowerCase();
      for (const key of keys) {
        const stored = (Array.isArray(all[key]) ? all[key] : [])
          .filter((entry) => typeof entry === "string"
            && entry.trim().toLowerCase() === lowerId);
        // Hanya kunci ber-kecocokan: enableModels(key, []) artinya
        // clear-all, tidak boleh terpanggil untuk id tak cocok.
        if (stored.length) await enableModels(key, stored);
      }
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    console.log("Error enabling models:", error);
    return NextResponse.json({ error: "Failed to enable models" }, { status: 500 });
  }
}
