import { NextResponse } from "next/server";
import { listKeyTemplates, createKeyTemplate } from "@/lib/db/repos/keyTemplatesRepo.js";
import { validateRoutingRules } from "@/lib/yur/keyRules.js";

export const dynamic = "force-dynamic";

// GET /api/key-templates — daftar templat aturan key.
export async function GET() {
  try {
    const templates = await listKeyTemplates();
    return NextResponse.json({ templates });
  } catch (error) {
    console.log("Error listing key templates:", error);
    return NextResponse.json({ error: "Failed to list key templates" }, { status: 500 });
  }
}

// POST /api/key-templates — buat templat ({name, rules}).
export async function POST(request) {
  try {
    const body = await request.json();
    const { name, rules } = body;
    if (!name || typeof name !== "string" || !name.trim()) {
      return NextResponse.json({ error: "name wajib diisi" }, { status: 400 });
    }
    const checked = validateRoutingRules(rules ?? null);
    if (!checked.ok) return NextResponse.json({ error: checked.error }, { status: 400 });
    const tpl = await createKeyTemplate(name.trim(), checked.value);
    return NextResponse.json({ template: tpl }, { status: 201 });
  } catch (error) {
    if (String(error?.message || "").includes("UNIQUE")) {
      return NextResponse.json({ error: "nama templat sudah dipakai" }, { status: 409 });
    }
    console.log("Error creating key template:", error);
    return NextResponse.json({ error: "Failed to create key template" }, { status: 500 });
  }
}
