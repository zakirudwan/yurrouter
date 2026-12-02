import { NextResponse } from "next/server";
import { pingModelByKind } from "./ping";
import {
  getModelTestResults,
  recordModelTestResult,
} from "@/lib/yur/modelTestResults.js";

export const dynamic = "force-dynamic";

// GET /api/models/test?providerAlias=ag - persisted per-model status
export async function GET(request) {
  const providerAlias = new URL(request.url).searchParams.get("providerAlias");
  return NextResponse.json({
    results: await getModelTestResults(providerAlias || null),
  });
}

// POST /api/models/test - Ping a single model via internal completions or embeddings.
// Optional connectionId pins the test to one stored account via
// x-yurrouter-connection.
export async function POST(request) {
  try {
    const { model, kind, connectionId } = await request.json();
    if (!model) return NextResponse.json({ error: "Model required" }, { status: 400 });
    const result = await pingModelByKind(
      model,
      kind || "llm",
      undefined,
      typeof connectionId === "string" && connectionId ? connectionId : null,
    );
    const record = await recordModelTestResult(model, result).catch(() => null);
    return NextResponse.json({ ...result, testedAt: record?.testedAt || null });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err.message }, { status: 500 });
  }
}
