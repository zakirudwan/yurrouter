// Free-pool catalog CRUD (YurRouter Fase 4).
//
// GET    /api/free-pool/catalog — list entries (+ ?provider= &status=)
// POST   /api/free-pool/catalog — add a manual entry, or edit one. Owner
//        values are stored BOTH as the live columns and in overrideJson,
//        so automatic feed updates can never overwrite them (plan v3.4).
// DELETE /api/free-pool/catalog?provider=&modelId= — owner delete. The
//        entry is tombstoned: feed updates will not resurrect it.
//
// Manual entries are owner-trusted: source "manual", status "active",
// no quarantine. The catalog is DATA — this endpoint cannot set a
// provider base URL or auth host (no such field exists here).

import { NextResponse } from "next/server";
import {
  getFreeCatalogEntry, listFreeCatalogEntries, upsertFreeCatalogEntry,
  deleteFreeCatalogEntry, isFreeCatalogTombstoned,
} from "@/lib/localDb";

export const dynamic = "force-dynamic";

const EDITABLE = [
  "displayName", "rpmLimit", "rpdLimit", "tpmLimit", "tpdLimit",
  "monthlyTokenBudget", "contextWindow", "capabilities", "power",
  "powerSource", "status", "routable", "sizeLabel",
];

function numOrNull(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
}

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    // ?summary=1 — lightweight distinct-provider rollup for the Providers
    // page FreeLLMAPI chip/section (Fase B item 10). The full catalog is
    // ~220KB; the chip only needs provider names + model counts.
    if (searchParams.get("summary") === "1") {
      const entries = await listFreeCatalogEntries({});
      const byProvider = {};
      for (const e of entries) {
        const p = byProvider[e.provider] || (byProvider[e.provider] = { provider: e.provider, total: 0, active: 0, routable: 0 });
        p.total += 1;
        if (e.status === "active") p.active += 1;
        if (e.routable === 1 && e.status === "active") p.routable += 1;
      }
      const providers = Object.values(byProvider).sort((a, b) => b.active - a.active || a.provider.localeCompare(b.provider));
      return NextResponse.json({ providers, totalProviders: providers.length, totalEntries: entries.length });
    }
    const filter = {};
    if (searchParams.get("provider")) filter.provider = searchParams.get("provider");
    if (searchParams.get("status")) filter.status = searchParams.get("status");
    const entries = await listFreeCatalogEntries(filter);
    const byStatus = {};
    for (const e of entries) byStatus[e.status] = (byStatus[e.status] || 0) + 1;
    return NextResponse.json({ entries, total: entries.length, byStatus });
  } catch (error) {
    return NextResponse.json({ error: "Failed to list catalog" }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const body = await request.json();
    const provider = typeof body?.provider === "string" ? body.provider.trim() : "";
    const modelId = typeof body?.modelId === "string" ? body.modelId.trim() : "";
    if (!provider || !modelId) {
      return NextResponse.json({ error: "provider and modelId are required" }, { status: 400 });
    }
    if (/[/\s]/.test(provider)) {
      return NextResponse.json({ error: "provider must not contain / or spaces" }, { status: 400 });
    }

    const existing = await getFreeCatalogEntry(provider, modelId);
    const base = existing || {
      provider, modelId,
      displayName: modelId, source: "manual", status: "active",
      sizeLabel: null, intelligenceRank: null, speedRank: null,
      rpmLimit: null, rpdLimit: null, tpmLimit: null, tpdLimit: null,
      monthlyTokenBudget: null, contextWindow: null, capabilities: ["chat"],
      power: null, powerSource: null, routable: 1,
      fetchedAt: new Date().toISOString(), verifiedAt: null,
      observedModelId: null, observedAt: null,
      consecutiveFailures: 0, lastError: null, lastSeenAt: null,
      overrideJson: null,
    };

    // Owner values -> live columns + override layer (feed-proof).
    const override = { ...(base.overrideJson && typeof base.overrideJson === "object" ? base.overrideJson : {}) };
    const next = { ...base, source: existing ? base.source : "manual" };
    for (const field of EDITABLE) {
      if (body[field] === undefined) continue;
      let value = body[field];
      if (["rpmLimit", "rpdLimit", "tpmLimit", "tpdLimit", "contextWindow", "power"].includes(field)) value = numOrNull(value);
      if (field === "routable") value = value === true || value === 1 ? 1 : 0;
      if (field === "status" && !["active", "quarantine", "disabled", "dead"].includes(value)) {
        return NextResponse.json({ error: "invalid status" }, { status: 400 });
      }
      if (field === "capabilities" && !Array.isArray(value)) {
        return NextResponse.json({ error: "capabilities must be an array" }, { status: 400 });
      }
      next[field] = value;
      override[field] = value;
    }
    if (typeof body.clearOverrides === "boolean" && body.clearOverrides) {
      next.overrideJson = null;
    } else {
      next.overrideJson = Object.keys(override).length ? override : base.overrideJson;
    }
    // A manual edit revives a dead entry only when the owner says so.
    if (next.status === "dead" && body.status !== "dead") next.consecutiveFailures = 0;
    const saved = await upsertFreeCatalogEntry(next);
    return NextResponse.json(saved, { status: existing ? 200 : 201 });
  } catch (error) {
    console.log("Error saving catalog entry:", error);
    return NextResponse.json({ error: "Failed to save catalog entry" }, { status: 500 });
  }
}

export async function DELETE(request) {
  try {
    const { searchParams } = new URL(request.url);
    const provider = searchParams.get("provider") || "";
    const modelId = searchParams.get("modelId") || "";
    if (!provider || !modelId) {
      return NextResponse.json({ error: "provider and modelId are required" }, { status: 400 });
    }
    const existing = await getFreeCatalogEntry(provider, modelId);
    if (!existing) {
      return NextResponse.json({ error: "entry not found" }, { status: 404 });
    }
    await deleteFreeCatalogEntry(provider, modelId);
    const tombstoned = await isFreeCatalogTombstoned(provider, modelId);
    return NextResponse.json({ deleted: true, tombstoned });
  } catch (error) {
    return NextResponse.json({ error: "Failed to delete catalog entry" }, { status: 500 });
  }
}
