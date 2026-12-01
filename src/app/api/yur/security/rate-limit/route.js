// YurRouter Fase 9 — kelola rate limit /v1 (butuh login dashboard).
// GET -> default global + daftar key (TANPA nilai key) + hit 429 terakhir.
// PUT -> { keyId, rpmLimit, tpmLimit } (null = pakai default) atau
//        { defaults: { rpm, tpm, enabled } } untuk default global.

import { NextResponse } from "next/server";
import { getApiKeys, updateApiKey } from "@/lib/db/repos/apiKeysRepo.js";
import { getRateLimitDefaults, setRateLimitDefaults } from "@/lib/yur/rateLimit.js";
import { listRateLimitHits } from "@/lib/db/repos/yurRepo.js";

export const dynamic = "force-dynamic";

function cleanLimit(v, min, max) {
  if (v === null || v === undefined) return null;
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n) || n < min || n > max) return { error: true };
  return n;
}

export async function GET() {
  try {
    const [defaults, keys, hits] = await Promise.all([
      getRateLimitDefaults(),
      getApiKeys(),
      listRateLimitHits(20),
    ]);
    return NextResponse.json({
      defaults,
      keys: keys.map((k) => ({
        id: k.id,
        name: k.name,
        isActive: k.isActive,
        rpmLimit: k.rpmLimit ?? null,
        tpmLimit: k.tpmLimit ?? null,
      })),
      recentHits: hits,
    });
  } catch (e) {
    return NextResponse.json({ error: e?.message || "Gagal membaca rate limit" }, { status: 500 });
  }
}

export async function PUT(request) {
  try {
    const body = await request.json().catch(() => ({}));
    if (body?.defaults && typeof body.defaults === "object") {
      const rpm = cleanLimit(body.defaults.rpm, 1, 100000);
      const tpm = cleanLimit(body.defaults.tpm, 1, 100000000);
      if ((rpm && rpm.error) || (tpm && tpm.error)) {
        return NextResponse.json({ error: "Nilai default tidak valid" }, { status: 400 });
      }
      const next = await setRateLimitDefaults({
        rpm: rpm === null ? undefined : rpm,
        tpm: tpm === null ? undefined : tpm,
        enabled: body.defaults.enabled,
      });
      return NextResponse.json({ ok: true, defaults: next });
    }
    if (typeof body?.keyId === "string" && body.keyId) {
      const rpm = cleanLimit(body.rpmLimit, 1, 100000);
      const tpm = cleanLimit(body.tpmLimit, 1, 100000000);
      if ((rpm && rpm.error) || (tpm && tpm.error)) {
        return NextResponse.json({ error: "rpmLimit 1-100000, tpmLimit 1-100000000, atau null (= default)" }, { status: 400 });
      }
      const updated = await updateApiKey(body.keyId, { rpmLimit: rpm, tpmLimit: tpm });
      if (!updated) return NextResponse.json({ error: "API key tidak ditemukan" }, { status: 404 });
      return NextResponse.json({
        ok: true,
        key: { id: updated.id, name: updated.name, rpmLimit: updated.rpmLimit ?? null, tpmLimit: updated.tpmLimit ?? null },
      });
    }
    return NextResponse.json({ error: "Body harus berisi keyId atau defaults" }, { status: 400 });
  } catch (e) {
    return NextResponse.json({ error: e?.message || "Gagal menyimpan rate limit" }, { status: 500 });
  }
}
