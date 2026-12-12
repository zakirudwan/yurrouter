import { NextResponse } from "next/server";
import { deleteApiKey, getApiKeyById, updateApiKey } from "@/lib/localDb";
import { validateKeyAccessInput } from "@/shared/utils/keyAccess.js";

// GET /api/keys/[id] - Get single key
export async function GET(request, { params }) {
  try {
    const { id } = await params;
    const key = await getApiKeyById(id);
    if (!key) {
      return NextResponse.json({ error: "Key not found" }, { status: 404 });
    }
    return NextResponse.json({ key });
  } catch (error) {
    console.log("Error fetching key:", error);
    return NextResponse.json({ error: "Failed to fetch key" }, { status: 500 });
  }
}

// PUT /api/keys/[id] - Update key
export async function PUT(request, { params }) {
  try {
    const { id } = await params;
    const body = await request.json();
    const { isActive, access, keyGroup, keyTemplate, routingRules, resetQuotaUsage, ...quotaInput } = body;

    const existing = await getApiKeyById(id);
    if (!existing) {
      return NextResponse.json({ error: "Key not found" }, { status: 404 });
    }

    const updateData = {};
    if (isActive !== undefined) updateData.isActive = isActive;
    if (access !== undefined) {
      const checked = validateKeyAccessInput(access);
      if (!checked.ok) return NextResponse.json({ error: checked.error }, { status: 400 });
      updateData.access = checked.value;
    }
    // Fase C (item 28+30): grup / templat / aturan routing per key.
    // routingRules === null = hapus aturan key. keyTemplate "" = lepas templat.
    // Templat harus sudah ada (validasi 404) — jangan buat diam-diam.
    if (keyGroup !== undefined) {
      if (keyGroup !== null && (typeof keyGroup !== "string" || !keyGroup.trim())) {
        return NextResponse.json({ error: "keyGroup harus berupa string atau null" }, { status: 400 });
      }
      updateData.keyGroup = keyGroup === null ? null : keyGroup.trim();
    }
    if (keyTemplate !== undefined) {
      if (keyTemplate !== null && keyTemplate !== "" && typeof keyTemplate !== "string") {
        return NextResponse.json({ error: "keyTemplate harus berupa string atau null" }, { status: 400 });
      }
      const name = keyTemplate === "" ? null : keyTemplate;
      if (name) {
        const { getKeyTemplateByName } = await import("@/lib/db/repos/keyTemplatesRepo.js");
        if (!(await getKeyTemplateByName(name))) {
          return NextResponse.json({ error: `templat "${name}" tidak ada` }, { status: 404 });
        }
      }
      updateData.keyTemplate = name;
    }
    if (routingRules !== undefined) {
      const { validateRoutingRules } = await import("@/lib/yur/keyRules.js");
      const checked = validateRoutingRules(routingRules);
      if (!checked.ok) return NextResponse.json({ error: checked.error }, { status: 400 });
      updateData.routingRules = checked.value;
    }

    const { validateQuotaCaps, resetQuotaUsage: doReset } = await import("@/lib/yur/keyQuota.js");
    const qc = validateQuotaCaps(quotaInput);
    if (!qc.ok) return NextResponse.json({ error: qc.error }, { status: 400 });
    Object.assign(updateData, qc.value);
    const updated = await updateApiKey(id, updateData);
    if (resetQuotaUsage) await doReset(id);

    return NextResponse.json({ key: updated });
  } catch (error) {
    console.log("Error updating key:", error);
    return NextResponse.json({ error: "Failed to update key" }, { status: 500 });
  }
}

// DELETE /api/keys/[id] - Delete API key
export async function DELETE(request, { params }) {
  try {
    const { id } = await params;

    const deleted = await deleteApiKey(id);
    if (!deleted) {
      return NextResponse.json({ error: "Key not found" }, { status: 404 });
    }

    return NextResponse.json({ message: "Key deleted successfully" });
  } catch (error) {
    console.log("Error deleting key:", error);
    return NextResponse.json({ error: "Failed to delete key" }, { status: 500 });
  }
}
