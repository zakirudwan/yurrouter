// Persisted per-model test status for the Omni-style provider detail
// Available Models cards (MIT License, Copyright (c) 2026 Cheaper
// Inference - Diego Souza; see LICENSE-OMNIROUTE).

import { makeKv } from "@/lib/db/helpers/kvStore.js";

const modelTestKv = makeKv("modelTestResults");

export async function getModelTestResults(providerAlias = null) {
  const all = await modelTestKv.getAll();
  if (!providerAlias) return all;
  const prefix = `${providerAlias}/`;
  return Object.fromEntries(
    Object.entries(all).filter(([model]) => model.startsWith(prefix)),
  );
}

export async function recordModelTestResult(model, result) {
  if (!model || !result) return null;
  // #266: hasil inconclusive (busy) tidak menimpa record ok sebelumnya.
  if (result.inconclusive) {
    const prev = (await modelTestKv.getAll())[model];
    if (prev?.ok) return prev;
  }
  const record = {
    ok: result.ok === true,
    inconclusive: result.inconclusive === true,
    status: result.status ?? null,
    latencyMs: typeof result.latencyMs === "number" ? result.latencyMs : null,
    error: result.error ? String(result.error).slice(0, 500) : null,
    testedAt: new Date().toISOString(),
  };
  await modelTestKv.set(model, record);
  return record;
}
