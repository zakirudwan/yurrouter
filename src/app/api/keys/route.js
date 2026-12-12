import { NextResponse } from "next/server";
import { getApiKeys, createApiKey } from "@/lib/localDb";
import { getConsistentMachineId } from "@/shared/utils/machineId";

export const dynamic = "force-dynamic";

// GET /api/keys - List API keys
export async function GET() {
  try {
    const keys = await getApiKeys();
    const { getQuotaUsage } = await import("@/lib/yur/keyQuota.js");
    const { getFxRate } = await import("@/lib/yur/fxRate.js");
    for (const k of keys) { try { k.quotaUsage = await getQuotaUsage(k.id); } catch {} }
    return NextResponse.json({ keys, fxRate: await getFxRate().catch(()=>null) });
  } catch (error) {
    console.log("Error fetching keys:", error);
    return NextResponse.json({ error: "Failed to fetch keys" }, { status: 500 });
  }
}

// POST /api/keys - Create new API key
export async function POST(request) {
  try {
    const body = await request.json();
    const { name, keyGroup, keyTemplate, routingRules, ...quotaInput } = body;

    if (!name) {
      return NextResponse.json({ error: "Name is required" }, { status: 400 });
    }

    // Always get machineId from server
    const machineId = await getConsistentMachineId();
    const apiKey = await createApiKey(name, machineId);

    // Fase C (item 28+30): grup / templat / aturan opsional saat membuat key.
    const patch = {};
    if (keyGroup !== undefined && keyGroup !== null) {
      if (typeof keyGroup !== "string" || !keyGroup.trim()) {
        return NextResponse.json({ error: "keyGroup harus berupa string" }, { status: 400 });
      }
      patch.keyGroup = keyGroup.trim();
    }
    if (keyTemplate !== undefined && keyTemplate !== null && keyTemplate !== "") {
      const { getKeyTemplateByName } = await import("@/lib/db/repos/keyTemplatesRepo.js");
      if (!(await getKeyTemplateByName(keyTemplate))) {
        return NextResponse.json({ error: `templat "${keyTemplate}" tidak ada` }, { status: 404 });
      }
      patch.keyTemplate = keyTemplate;
    }
    if (routingRules !== undefined && routingRules !== null) {
      const { validateRoutingRules } = await import("@/lib/yur/keyRules.js");
      const checked = validateRoutingRules(routingRules);
      if (!checked.ok) return NextResponse.json({ error: checked.error }, { status: 400 });
      patch.routingRules = checked.value;
    }
    const { validateQuotaCaps } = await import("@/lib/yur/keyQuota.js");
    const qc = validateQuotaCaps(quotaInput);
    if (!qc.ok) { const {deleteApiKey}=await import("@/lib/localDb"); await deleteApiKey(apiKey.id); return NextResponse.json({ error: qc.error }, { status: 400 }); }
    Object.assign(patch, qc.value);
    if (Object.keys(patch).length) {
      const { updateApiKey } = await import("@/lib/localDb");
      await updateApiKey(apiKey.id, patch);
    }

    return NextResponse.json({
      key: apiKey.key,
      name: apiKey.name,
      id: apiKey.id,
      machineId: apiKey.machineId,
    }, { status: 201 });
  } catch (error) {
    console.log("Error creating key:", error);
    return NextResponse.json({ error: "Failed to create key" }, { status: 500 });
  }
}
