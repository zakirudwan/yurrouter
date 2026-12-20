import { NextResponse } from "next/server";
import { maskRelaySecret } from "open-sse/utils/proxyShared.js";
const maskPool=(pool)=>pool?{...pool,proxyUrl:maskRelaySecret(pool.proxyUrl||"")}:pool;

import { assertPublicHostResolved, assertPublicUrlResolved } from "@/shared/utils/ssrfGuard.js";
import { isLocalRequest } from "@/dashboardGuard";
import { createProxyPool, getProviderConnections, getProxyPools } from "@/models";

function toBoolean(value) {
  if (value === "true") return true;
  if (value === "false") return false;
  return undefined;
}

const VALID_PROXY_TYPES = ["http", "vercel", "cloudflare", "deno", "netlify"];


function proxyUrlSchemeError(proxyUrl, type) {
  if (!proxyUrl.includes("://")) return null; // host:port lama
  let protocol;
  try { protocol = new URL(proxyUrl).protocol; } catch { return "Proxy URL is invalid"; }
  const allowed = type && type !== "http"
    ? ["http:", "https:"]
    : ["http:", "https:", "socks5:", "socks:"];
  return allowed.includes(protocol) ? null : `Proxy URL scheme ${protocol} is not allowed`;
}


// Validasi remote URL pool: pool standar (http) adalah URL PROXY,
// bukan target — userinfo kredensial proxy sah dan skema socks sah,
// yang divalidasi host-nya publik ter-resolve (metadata/privat tetap
// ditolak). Pool relay adalah endpoint target: userinfo tetap
// ditolak + wajib publik penuh.
async function assertRemotePoolUrlAllowed(proxyUrl, type) {
  if (type && type !== "http") {
    await assertPublicUrlResolved(proxyUrl);
    return;
  }
  const withScheme = proxyUrl.includes("://") ? proxyUrl : `http://${proxyUrl}`;
  await assertPublicHostResolved(withScheme, { strictDns: true });
}

function normalizeProxyPoolInput(body = {}) {
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  const proxyUrl = typeof body?.proxyUrl === "string" ? body.proxyUrl.trim() : "";
  const noProxy = typeof body?.noProxy === "string" ? body.noProxy.trim() : "";
  const isActive = body?.isActive === undefined ? true : body.isActive === true;
  const strictProxy = body?.strictProxy === true;
  const type = VALID_PROXY_TYPES.includes(body?.type) ? body.type : "http";

  if (!name) {
    return { error: "Name is required" };
  }

  if (!proxyUrl) {
    return { error: "Proxy URL is required" };
  }
  const schemeError = proxyUrlSchemeError(proxyUrl, type);
  if (schemeError) return { error: schemeError };

  return { name, proxyUrl, noProxy, isActive, strictProxy, type };
}

function buildUsageMap(connections = []) {
  const usageMap = new Map();

  for (const connection of connections) {
    const proxyPoolId = connection?.providerSpecificData?.proxyPoolId;
    if (!proxyPoolId) continue;

    usageMap.set(proxyPoolId, (usageMap.get(proxyPoolId) || 0) + 1);
  }

  return usageMap;
}

// GET /api/proxy-pools - List proxy pools
export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const isActive = toBoolean(searchParams.get("isActive"));
    const includeUsage = searchParams.get("includeUsage") === "true";

    const filter = {};
    if (isActive !== undefined) {
      filter.isActive = isActive;
    }

    const proxyPools = await getProxyPools(filter);

    if (!includeUsage) {
      return NextResponse.json({ proxyPools: proxyPools.map(maskPool) });
    }

    const connections = await getProviderConnections();
    const usageMap = buildUsageMap(connections);

    const enrichedProxyPools = proxyPools.map((pool) => ({
      ...pool,
      boundConnectionCount: usageMap.get(pool.id) || 0,
    }));

    return NextResponse.json({ proxyPools: enrichedProxyPools.map(maskPool) });
  } catch (error) {
    console.log("Error fetching proxy pools:", error);
    return NextResponse.json({ error: "Failed to fetch proxy pools" }, { status: 500 });
  }
}

// POST /api/proxy-pools - Create proxy pool
export async function POST(request) {
  try {
    const body = await request.json();
    const normalized = normalizeProxyPoolInput(body);

    if (normalized.error) {
      return NextResponse.json({ error: normalized.error }, { status: 400 });
    }

    if (!isLocalRequest(request)) { try { await assertRemotePoolUrlAllowed(normalized.proxyUrl, normalized.type); } catch(e){ return NextResponse.json({error:e.message},{status:400}); } }
    const proxyPool = await createProxyPool(normalized);
    return NextResponse.json({ proxyPool: maskPool(proxyPool) }, { status: 201 });
  } catch (error) {
    console.log("Error creating proxy pool:", error);
    return NextResponse.json({ error: "Failed to create proxy pool" }, { status: 500 });
  }
}
