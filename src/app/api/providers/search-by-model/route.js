// Fase B item 13 — search providers by model name (server-side).
//
// GET /api/providers/search-by-model?q=... — searches the static
// per-provider model lists (open-sse/config/providerModels.js) on the
// server and returns matching providers. The client must NEVER import
// providerModels.js (it pulls the 1.4MB registry into the bundle);
// the Providers page calls this endpoint instead and intersects the
// returned provider ids with its name search.
//
// Response: { query, providers: [{ id, name, matchType, matchedModels }] }
//   matchType "model" = a model id/name contains q (matchedModels: up to
//   10 model ids); "name" = the provider name contains q.
// Passthrough providers (accept any model id) are NOT model-matched —
// their model list is open-ended, so a name query cannot verify them.

import { NextResponse } from "next/server";
import { PROVIDER_MODELS } from "open-sse/config/providerModels.js";
import { AI_PROVIDERS, ALIAS_TO_ID } from "@/shared/constants/providers.js";

export const dynamic = "force-dynamic";

const MAX_MODELS_PER_PROVIDER = 10;
const MAX_PROVIDERS = 100;

export async function GET(request) {
  try {
    const q = (new URL(request.url).searchParams.get("q") || "").trim().toLowerCase();
    if (!q || q.length < 2) {
      return NextResponse.json({ query: q, providers: [] });
    }

    const byId = new Map();

    // Model-name matches (server-side model lists only).
    for (const [alias, models] of Object.entries(PROVIDER_MODELS)) {
      if (!Array.isArray(models) || models.length === 0) continue;
      const matched = [];
      for (const m of models) {
        const id = String(m?.id || "");
        const name = String(m?.name || "");
        if (id.toLowerCase().includes(q) || name.toLowerCase().includes(q)) {
          matched.push(id);
          if (matched.length >= MAX_MODELS_PER_PROVIDER) break;
        }
      }
      if (matched.length === 0) continue;
      const id = ALIAS_TO_ID[alias] || alias;
      const info = AI_PROVIDERS[id];
      byId.set(id, {
        id,
        name: info?.name || id,
        matchType: "model",
        matchedModels: matched,
      });
    }

    // Provider-name matches (same as the list page's name search).
    for (const [id, info] of Object.entries(AI_PROVIDERS)) {
      if (byId.has(id)) continue;
      if (String(info?.name || "").toLowerCase().includes(q)) {
        byId.set(id, { id, name: info.name, matchType: "name", matchedModels: [] });
      }
    }

    const providers = [...byId.values()]
      .sort((a, b) =>
        a.matchType !== b.matchType
          ? (a.matchType === "model" ? -1 : 1)
          : a.name.localeCompare(b.name),
      )
      .slice(0, MAX_PROVIDERS);

    return NextResponse.json({ query: q, providers });
  } catch (error) {
    console.log("Error searching providers by model:", error);
    return NextResponse.json({ error: "Search failed" }, { status: 500 });
  }
}
