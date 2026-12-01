import { NextResponse } from "next/server";
import { getKeyTemplateByName, updateKeyTemplate, deleteKeyTemplate } from "@/lib/db/repos/keyTemplatesRepo.js";
import { validateRoutingRules } from "@/lib/yur/keyRules.js";

export const dynamic = "force-dynamic";

// GET /api/key-templates/[name]
export async function GET(request, { params }) {
  try {
    const { name } = await params;
    const tpl = await getKeyTemplateByName(decodeURIComponent(name));
    if (!tpl) return NextResponse.json({ error: "Templat tidak ditemukan" }, { status: 404 });
    return NextResponse.json({ template: tpl });
  } catch (error) {
    console.log("Error fetching key template:", error);
    return NextResponse.json({ error: "Failed to fetch key template" }, { status: 500 });
  }
}

// PUT /api/key-templates/[name] — {name?, rules?}
export async function PUT(request, { params }) {
  try {
    const { name } = await params;
    const decoded = decodeURIComponent(name);
    const existing = await getKeyTemplateByName(decoded);
    if (!existing) return NextResponse.json({ error: "Templat tidak ditemukan" }, { status: 404 });
    const body = await request.json();
    const patch = {};
    if (body.name !== undefined) {
      if (!body.name || typeof body.name !== "string" || !body.name.trim()) {
        return NextResponse.json({ error: "name wajib diisi" }, { status: 400 });
      }
      patch.name = body.name.trim();
    }
    if (body.rules !== undefined) {
      const checked = validateRoutingRules(body.rules);
      if (!checked.ok) return NextResponse.json({ error: checked.error }, { status: 400 });
      patch.rules = checked.value;
    }
    const updated = await updateKeyTemplate(existing.id, patch);
    return NextResponse.json({ template: updated });
  } catch (error) {
    if (String(error?.message || "").includes("UNIQUE")) {
      return NextResponse.json({ error: "nama templat sudah dipakai" }, { status: 409 });
    }
    console.log("Error updating key template:", error);
    return NextResponse.json({ error: "Failed to update key template" }, { status: 500 });
  }
}

// DELETE /api/key-templates/[name] — blokir bila masih dipakai key (409).
export async function DELETE(request, { params }) {
  try {
    const { name } = await params;
    const decoded = decodeURIComponent(name);
    const existing = await getKeyTemplateByName(decoded);
    if (!existing) return NextResponse.json({ error: "Templat tidak ditemukan" }, { status: 404 });
    const res = await deleteKeyTemplate(existing.id);
    if (!res.ok && res.reason === "in_use") {
      return NextResponse.json(
        { error: `Templat masih dipakai ${res.count} key: ${res.keyNames.join(", ")} — lepas dulu dari key tersebut` },
        { status: 409 }
      );
    }
    return NextResponse.json({ message: "Templat dihapus" });
  } catch (error) {
    console.log("Error deleting key template:", error);
    return NextResponse.json({ error: "Failed to delete key template" }, { status: 500 });
  }
}
