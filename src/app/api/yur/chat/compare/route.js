// YurRouter Fase 6 — Compare 2-3 model dari layar Chat yang sama (Fitur 7.3).
//
// - Satu prompt ke 2-3 model sekaligus, jawaban berdampingan (UI) + nama
//   model + latensi + token tiap model.
// - Budget cap sendiri (default $0.50/Compare, bisa diatur pemilik di
//   pengaturan penghematan): estimasi dihitung SEBELUM jalan; bila estimasi
//   melewati cap, request ditolak dengan angkanya.
// - Concurrency dibatasi 2 (VPS kecil).
// - Hasil Compare TIDAK dihitung ke statistik penghematan (endpoint
//   "yur-compare" -> ledger includeInSavings=0).
// - TIDAK ADA label pemenang otomatis.

import { NextResponse } from "next/server";
import { probeChat } from "@/lib/yur/probe.js";
import { getSavingsSettings, getMostExpensivePricing, getModelPricing } from "@/lib/yur/savings.js";

export const dynamic = "force-dynamic";

const MAX_CONCURRENCY = 2;

function estimatePromptTokens(messages) {
  const chars = (messages || []).reduce((n, m) => n + String(m?.content || "").length, 0);
  return Math.max(1, Math.ceil(chars / 4));
}

async function runWithLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next;
      next += 1;
      results[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return results;
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const { models, messages, temperature, max_tokens } = body;
    if (!Array.isArray(models) || models.length < 2 || models.length > 3) {
      return NextResponse.json({ error: "Compare butuh 2-3 model" }, { status: 400 });
    }
    const unique = [...new Set(models.filter((m) => typeof m === "string" && m.includes("/")))];
    if (unique.length !== models.length) {
      return NextResponse.json({ error: "Model harus berbeda dan berformat provider/model" }, { status: 400 });
    }
    if (!Array.isArray(messages) || messages.length === 0) {
      return NextResponse.json({ error: "Pesan kosong" }, { status: 400 });
    }
    const cleanMessages = messages
      .filter((m) => m && typeof m.content === "string" && ["user", "assistant", "system"].includes(m.role))
      .map((m) => ({ role: m.role, content: m.content }));
    const maxTokens = typeof max_tokens === "number" && max_tokens > 0 ? Math.min(max_tokens, 4096) : 1024;
    const temp = typeof temperature === "number" ? temperature : 0.7;

    // Budget cap: estimasi sebelum jalan. Harga tak diketahui -> pakai harga
    // model termahal sebagai batas konservatif.
    const settings = await getSavingsSettings();
    const expensive = await getMostExpensivePricing();
    const estPrompt = estimatePromptTokens(cleanMessages);
    let estimatedMicroUsd = 0;
    const pricings = {};
    const priceKnown = {};
    for (const m of unique) {
      const known = await getModelPricing(m);
      // Harga tak diketahui -> pakai harga model termahal sebagai BATAS ATAS
      // konservatif (bukan harga sebenarnya). priceKnown=false menandai ini.
      priceKnown[m] = !!known;
      const p = known || expensive;
      pricings[m] = p;
      if (!p) continue;
      estimatedMicroUsd += Math.round((((estPrompt + maxTokens) * p.input + maxTokens * p.output) / 1_000_000) * 1_000_000);
    }
    if (estimatedMicroUsd > settings.compareBudgetMicroUsd) {
      return NextResponse.json({
        error: "Estimasi biaya Compare melewati budget cap",
        estimatedMicroUsd,
        budgetMicroUsd: settings.compareBudgetMicroUsd,
      }, { status: 400 });
    }

    const results = await runWithLimit(unique, MAX_CONCURRENCY, async (model) => {
      const r = await probeChat({ model, messages: cleanMessages, temperature: temp, maxTokens, endpoint: "yur-compare", timeoutMs: 120000 });
      const p = pricings[model];
      let costMicroUsd = null;
      if (r.ok && r.usage && p) {
        costMicroUsd = Math.round((((r.usage.prompt_tokens || 0) * p.input + (r.usage.completion_tokens || 0) * p.output) / 1_000_000) * 1_000_000);
      }
      return {
        model,
        ok: r.ok,
        text: r.ok ? r.text : "",
        usage: r.usage,
        latencyMs: r.latencyMs,
        error: r.ok ? null : (r.error || "Provider error"),
        costMicroUsd,
        // Harga tak diketahui: costMicroUsd adalah BATAS ATAS (harga termahal),
        // bukan biaya sebenarnya — sama seperti ledger yang mencatatnya NULL.
        costBound: !priceKnown[model],
        priceKnown: priceKnown[model],
      };
    });

    const actualMicroUsd = results.reduce((n, r) => n + (r.costMicroUsd || 0), 0);
    const actualHasBound = results.some((r) => r.costBound);
    return NextResponse.json({
      results,
      estimatedMicroUsd,
      actualMicroUsd,
      // Bila ada model yang harganya tak diketahui, actualMicroUsd mengandung
      // batas atas (harga termahal) untuk model itu — bukan biaya pastinya.
      actualHasBound,
      budgetMicroUsd: settings.compareBudgetMicroUsd,
      note: "Hasil Compare tidak dihitung ke statistik penghematan.",
    });
  } catch (e) {
    return NextResponse.json({ error: e?.message || "Gagal menjalankan Compare" }, { status: 500 });
  }
}
