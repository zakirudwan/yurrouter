import { NextResponse } from "next/server";
import { maskRelaySecret } from "open-sse/utils/proxyShared.js";
const maskPool=(pool)=>pool?{...pool,proxyUrl:maskRelaySecret(pool.proxyUrl||"")}:pool;

import { assertPublicHostResolved, assertPublicUrlResolved } from "@/shared/utils/ssrfGuard.js";
import { isLocalRequest } from "@/dashboardGuard";
import {
  deleteProxyPool,
  getProviderConnections,
  getProxyPoolById,
  updateProxyPool,
} from "@/models";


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

function normalizeProxyPoolUpdate(body = {}) {
  const updates = {};

  if (Object.prototype.hasOwnProperty.call(body, "name")) {
    const name = typeof body?.name === "string" ? body.name.trim() : "";
    if (!name) {
      return { error: "Name is required" };
    }
    updates.name = name;
  }

  if (Object.prototype.hasOwnProperty.call(body, "proxyUrl")) {
    const proxyUrl = typeof body?.proxyUrl === "string" ? body.proxyUrl.trim() : "";
    if (!proxyUrl) {
      return { error: "Proxy URL is required" };
    }
    updates.proxyUrl = proxyUrl;
  }

  if (Object.prototype.hasOwnProperty.call(body, "noProxy")) {
    updates.noProxy = typeof body?.noProxy === "string" ? body.noProxy.trim() : "";
  }

  if (Object.prototype.hasOwnProperty.call(body, "isActive")) {
    updates.isActive = body?.isActive === true;
  }

  if (Object.prototype.hasOwnProperty.call(body, "strictProxy")) {
    updates.strictProxy = body?.strictProxy === true;
  }

  if (Object.prototype.hasOwnProperty.call(body, "type")) {
    const validTypes = ["http", "vercel", "cloudflare", "deno", "netlify"];
    updates.type = validTypes.includes(body?.type) ? body.type : "http";
  }

  if (updates.proxyUrl) {
    const schemeError = proxyUrlSchemeError(updates.proxyUrl, updates.type);
    if (schemeError) return { error: schemeError };
  }

  return { updates };
}

function countBoundConnections(connections = [], proxyPoolId) {
  return connections.filter((connection) => connection?.providerSpecificData?.proxyPoolId === proxyPoolId).length;
}

// GET /api/proxy-pools/[id] - Get proxy pool
export async function GET(request, { params }) {
  try {
    const { id } = await params;
    const proxyPool = await getProxyPoolById(id);

    if (!proxyPool) {
      return NextResponse.json({ error: "Proxy pool not found" }, { status: 404 });
    }

    return NextResponse.json({ proxyPool: maskPool(proxyPool) });
  } catch (error) {
    console.log("Error fetching proxy pool:", error);
    return NextResponse.json({ error: "Failed to fetch proxy pool" }, { status: 500 });
  }
}

// PUT /api/proxy-pools/[id] - Update proxy pool
export async function PUT(request, { params }) {
  try {
    const { id } = await params;
    const existing = await getProxyPoolById(id);

    if (!existing) {
      return NextResponse.json({ error: "Proxy pool not found" }, { status: 404 });
    }

    const body = await request.json();
    const normalized = normalizeProxyPoolUpdate(body);

    if (normalized.error) {
      return NextResponse.json({ error: normalized.error }, { status: 400 });
    }

    // Masking round-trip simetris: relay_secret=*** DAN userinfo
    // termasking (***@, hasil maskPool) hanya memulihkan kredensial
    // lama bila origin+path sama persis; beda host/path, atau tidak
    // ada kredensial lama untuk dipulihkan, = 400 (kredensial lama
    // tidak boleh dipindah ke endpoint lain, dan *** tidak boleh
    // tersimpan sebagai kredensial sungguhan).
    if (normalized.updates.proxyUrl) {
      let maskedSecret = /relay(?:%5f|_)secret=\*\*\*/i.test(normalized.updates.proxyUrl);
      let maskedUserinfo = /\/\/[^/@\s]*\*\*\*[^/@\s]*@/.test(normalized.updates.proxyUrl);
      let restoreError = null;
      try {
        const next = new URL(normalized.updates.proxyUrl);
        const decode = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
        maskedUserinfo = decode(next.username) === "***" || decode(next.password) === "***";
        maskedSecret = maskedSecret
          || [...next.searchParams.entries()].some(([k, v]) => k.toLowerCase() === "relay_secret" && v === "***");
        if (maskedSecret || maskedUserinfo) {
          const prev = new URL(existing.proxyUrl);
          if (next.origin !== prev.origin || next.pathname !== prev.pathname) {
            restoreError = "Masked credentials can only be restored for the same origin and path";
          } else {
            if (maskedUserinfo) {
              if (!prev.username && !prev.password) {
                restoreError = "Masked userinfo has no stored credentials to restore";
              } else {
                next.username = prev.username;
                next.password = prev.password;
              }
            }
            if (!restoreError && maskedSecret) {
              const oldSecret = prev.searchParams.get("relay_secret");
              if (!oldSecret) {
                restoreError = "Masked relay_secret has no stored secret to restore";
              } else {
                const rebuilt = new URLSearchParams();
                for (const [k, v] of next.searchParams.entries()) {
                  rebuilt.append(k, k.toLowerCase() === "relay_secret" && v === "***" ? oldSecret : v);
                }
                next.search = rebuilt.toString();
              }
            }
            if (!restoreError) normalized.updates.proxyUrl = next.toString();
          }
        }
      } catch {
        if (maskedSecret || maskedUserinfo) {
          restoreError = "Masked credentials can only be restored for the same origin and path";
        }
      }
      if (restoreError) {
        return NextResponse.json({ error: restoreError }, { status: 400 });
      }
    }
    // Ganti type saja (tanpa proxyUrl baru) tetap memvalidasi URL
    // EXISTING terhadap tipe efektif: pool http socks5/loopback yang
    // diganti jadi relay tidak boleh lolos tanpa cek skema/host,
    // dan sebaliknya. PUT field lain (nama/isActive) tidak
    // memvalidasi ulang URL lama. Skema dicek juga untuk lokal
    // (konfigurasi tak sah di mana pun); host publik hanya remote.
    if (normalized.updates.proxyUrl || normalized.updates.type !== undefined) {
      const effectiveType = normalized.updates.type ?? existing.type;
      const effectiveUrl = normalized.updates.proxyUrl ?? existing.proxyUrl;
      const schemeError = proxyUrlSchemeError(effectiveUrl, effectiveType);
      if (schemeError) return NextResponse.json({ error: schemeError }, { status: 400 });
      if (!isLocalRequest(request)) {
        try { await assertRemotePoolUrlAllowed(effectiveUrl, effectiveType); }
        catch(e){ return NextResponse.json({error:e.message},{status:400}); }
      }
    }
    const updated = await updateProxyPool(id, normalized.updates);
    return NextResponse.json({ proxyPool: maskPool(updated) });
  } catch (error) {
    console.log("Error updating proxy pool:", error);
    return NextResponse.json({ error: "Failed to update proxy pool" }, { status: 500 });
  }
}

// DELETE /api/proxy-pools/[id] - Delete proxy pool
export async function DELETE(request, { params }) {
  try {
    const { id } = await params;
    const existing = await getProxyPoolById(id);

    if (!existing) {
      return NextResponse.json({ error: "Proxy pool not found" }, { status: 404 });
    }

    const connections = await getProviderConnections();
    const boundConnectionCount = countBoundConnections(connections, id);

    if (boundConnectionCount > 0) {
      return NextResponse.json(
        {
          error: "Proxy pool is currently in use",
          boundConnectionCount,
        },
        { status: 409 }
      );
    }

    await deleteProxyPool(id);
    return NextResponse.json({ success: true });
  } catch (error) {
    console.log("Error deleting proxy pool:", error);
    return NextResponse.json({ error: "Failed to delete proxy pool" }, { status: 500 });
  }
}
