// YurRouter Fase 7 — API label capability bertingkat.
// GET ?provider=&model= : label per model (atau semua).
// PUT: { provider, model, capability, level 1-10, details?, source? }.
// DELETE: { provider, model, capability }.

import { NextResponse } from "next/server";
import { listCapabilityLabels, setCapabilityLabel, deleteCapabilityLabel } from "@/lib/db/index.js";
import { resolveCapabilities, normalizeCapability, CAPABILITY_NAMES } from "@/lib/yur/capabilities.js";

export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const provider = searchParams.get("provider") || null;
    const model = searchParams.get("model") || null;
    if (provider && model) {
      const caps = await resolveCapabilities(provider, model);
      const labels = [...caps.entries()].map(([capability, v]) => ({ provider, model, capability, ...v }));
      return NextResponse.json({ labels });
    }
    const labels = await listCapabilityLabels({ provider, model });
    return NextResponse.json({ labels });
  } catch (e) {
    return NextResponse.json({ error: e?.message || "Gagal memuat label capability" }, { status: 500 });
  }
}

export async function PUT(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const { provider, model, capability, level, details, source } = body;
    if (!provider || !model || !capability) {
      return NextResponse.json({ error: "provider, model, dan capability wajib diisi" }, { status: 400 });
    }
    const cap = normalizeCapability(capability);
    if (!CAPABILITY_NAMES.includes(cap)) {
      return NextResponse.json({ error: `capability tak dikenal: ${capability}` }, { status: 400 });
    }
    const row = await setCapabilityLabel({
      provider, model, capability: cap, level,
      details: details || {}, source: source === "catalog" || source === "scan" ? source : "owner",
    });
    return NextResponse.json({ label: row });
  } catch (e) {
    return NextResponse.json({ error: e?.message || "Gagal menyimpan label" }, { status: 500 });
  }
}

export async function DELETE(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const { provider, model, capability } = body;
    if (!provider || !model || !capability) {
      return NextResponse.json({ error: "provider, model, dan capability wajib diisi" }, { status: 400 });
    }
    await deleteCapabilityLabel({ provider, model, capability: normalizeCapability(capability) });
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json({ error: e?.message || "Gagal menghapus label" }, { status: 500 });
  }
}
