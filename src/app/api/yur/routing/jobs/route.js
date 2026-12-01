// YurRouter Fase 7 — API job resep Colorful Routing.
// GET: daftar job (?id= untuk satu manifest + kode).
// POST: jalankan resep { recipeId, prompt, durationSec?, voice?, language? }.
//   Mengembalikan manifest + kode Remotion + audio TTS (base64 bila <1,5 MB).
//   Router TIDAK me-render video — render di pipeline video yang sudah ada.

import { NextResponse } from "next/server";
import { runJobRecipe, listJobs, getJob } from "@/lib/yur/jobs.js";
import { getRoutingConfig } from "@/lib/yur/routingConfig.js";
import { hashApiKey } from "@/lib/yur/smartRouting.js";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id");
    if (id) {
      const job = getJob(id);
      if (!job) return NextResponse.json({ error: "job tidak ditemukan" }, { status: 404 });
      return NextResponse.json({ job });
    }
    return NextResponse.json({ jobs: listJobs(50) });
  } catch (e) {
    return NextResponse.json({ error: e?.message || "Gagal memuat job" }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const { recipeId, prompt, durationSec, voice, language } = body;
    if (!prompt || !String(prompt).trim()) {
      return NextResponse.json({ error: "prompt wajib diisi" }, { status: 400 });
    }
    const cfg = await getRoutingConfig();
    if (recipeId && !cfg.recipes?.[recipeId]) {
      return NextResponse.json({ error: `resep tak dikenal: ${recipeId}`, recipes: Object.keys(cfg.recipes || {}) }, { status: 400 });
    }
    const apiKey = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") || null;
    const job = await runJobRecipe({
      recipeId: recipeId || "remotion-tts",
      prompt,
      durationSec: durationSec !== undefined && durationSec !== null ? Number(durationSec) : null,
      voice: voice || null,
      language: language || "id",
      apiKeyHash: hashApiKey(apiKey),
    });
    return NextResponse.json({ job }, { status: job.ok ? 200 : 502 });
  } catch (e) {
    return NextResponse.json({ error: e?.message || "Gagal menjalankan job" }, { status: 500 });
  }
}
