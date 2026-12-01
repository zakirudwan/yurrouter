// YurRouter Fase 7 — API tangga model (ladder).
// GET: daftar tangga (power + tier + capability + harga + kesehatan).
// POST action: add-extra | remove-extra | set-power | set-key-max-power |
//   set-key-default-tier (override pemilik, tersimpan di routing config).

import { NextResponse } from "next/server";
import { getRoutingConfig, saveRoutingConfig } from "@/lib/yur/routingConfig.js";
import { getLadderView } from "@/lib/yur/ladder.js";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const config = await getRoutingConfig();
    const ladder = await getLadderView(config);
    return NextResponse.json({ ladder, config: { lightMax: config.lightMax, heavyMin: config.heavyMin } });
  } catch (e) {
    return NextResponse.json({ error: e?.message || "Gagal memuat tangga" }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const { action } = body;
    const config = await getRoutingConfig();

    if (action === "add-extra") {
      const { provider, model, power, capabilities, contextWindow, costIn, costOut } = body;
      if (!provider || !model) return NextResponse.json({ error: "provider dan model wajib diisi" }, { status: 400 });
      const p = Number(power);
      if (!Number.isFinite(p) || p < 1 || p > 10) return NextResponse.json({ error: "power harus 1-10" }, { status: 400 });
      const extra = config.ladderExtra.filter((x) => !(x.provider === provider && x.model === model));
      extra.push({
        provider, model, power: Math.round(p),
        capabilities: Array.isArray(capabilities) ? capabilities : ["chat"],
        contextWindow: contextWindow ? Number(contextWindow) : null,
        costIn: costIn !== undefined && costIn !== null ? Number(costIn) : undefined,
        costOut: costOut !== undefined && costOut !== null ? Number(costOut) : undefined,
      });
      await saveRoutingConfig({ ladderExtra: extra });
      return NextResponse.json({ ok: true, ladderExtra: extra });
    }

    if (action === "remove-extra") {
      const { provider, model } = body;
      const extra = config.ladderExtra.filter((x) => !(x.provider === provider && x.model === model));
      await saveRoutingConfig({ ladderExtra: extra });
      return NextResponse.json({ ok: true, ladderExtra: extra });
    }

    if (action === "set-power") {
      const { model: modelStr, power } = body;
      if (!modelStr || !String(modelStr).includes("/")) return NextResponse.json({ error: "model harus 'provider/model'" }, { status: 400 });
      const p = Number(power);
      if (!Number.isFinite(p) || p < 1 || p > 10) return NextResponse.json({ error: "power harus 1-10" }, { status: 400 });
      const powerOverrides = { ...config.powerOverrides, [modelStr]: Math.round(p) };
      await saveRoutingConfig({ powerOverrides });
      return NextResponse.json({ ok: true, powerOverrides });
    }

    if (action === "set-key-max-power") {
      const { apiKeyHash, maxPower } = body;
      if (!apiKeyHash) return NextResponse.json({ error: "apiKeyHash wajib diisi" }, { status: 400 });
      const keyMaxPower = { ...config.keyMaxPower };
      if (maxPower === null || maxPower === undefined || maxPower === "") delete keyMaxPower[apiKeyHash];
      else {
        const p = Number(maxPower);
        if (!Number.isFinite(p) || p < 1 || p > 10) return NextResponse.json({ error: "maxPower harus 1-10" }, { status: 400 });
        keyMaxPower[apiKeyHash] = Math.round(p);
      }
      await saveRoutingConfig({ keyMaxPower });
      return NextResponse.json({ ok: true, keyMaxPower });
    }

    if (action === "set-key-default-tier") {
      const { apiKeyHash, tier } = body;
      if (!apiKeyHash) return NextResponse.json({ error: "apiKeyHash wajib diisi" }, { status: 400 });
      const keyDefaultTier = { ...config.keyDefaultTier };
      if (!tier) delete keyDefaultTier[apiKeyHash];
      else {
        if (!["light", "medium", "heavy"].includes(tier)) return NextResponse.json({ error: "tier harus light/medium/heavy" }, { status: 400 });
        keyDefaultTier[apiKeyHash] = tier;
      }
      await saveRoutingConfig({ keyDefaultTier });
      return NextResponse.json({ ok: true, keyDefaultTier });
    }

    return NextResponse.json({ error: `action tak dikenal: ${action}` }, { status: 400 });
  } catch (e) {
    return NextResponse.json({ error: e?.message || "Gagal mengubah tangga" }, { status: 500 });
  }
}
