import { NextResponse } from "next/server";
import { getProxyPoolById, updateProxyPool } from "@/models";
import { testProxyUrl } from "@/lib/network/proxyTest";
import { fetch as undiciFetch } from "undici";
import { isLocalRequest } from "@/dashboardGuard";
import { assertPublicHostResolved, assertPublicUrlResolved } from "@/shared/utils/ssrfGuard.js";
import { maskRelaySecret, sanitizeRelayError } from "open-sse/utils/proxyShared.js";

async function testVercelRelay(relayUrl, timeoutMs = 10000) {
  const controller = new AbortController();
  const startedAt = Date.now();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let endpoint=relayUrl, secret=""; try{const u=new URL(relayUrl); secret=u.searchParams.get("relay_secret")||""; u.searchParams.delete("relay_secret"); endpoint=u.toString();}catch{}
    const res = await undiciFetch(endpoint, {
      method: "GET",
      headers: {
        "x-relay-target": "https://httpbin.org",
        "x-relay-path": "/get",
        ...(secret?{"x-relay-secret":secret}:{}),
      },
      signal: controller.signal,
      redirect: "error",
    });
    return {
      ok: res.ok,
      status: res.status,
      statusText: res.statusText,
      elapsedMs: Date.now() - startedAt,
    };
  } catch (err) {
    return {
      ok: false,
      status: 500,
      error: err?.name === "AbortError" ? "Relay test timed out" : sanitizeRelayError(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

// POST /api/proxy-pools/[id]/test - Test proxy pool entry
export async function POST(request, { params }) {
  try {
    const { id } = await params;
    const proxyPool = await getProxyPoolById(id);

    if (!proxyPool) {
      return NextResponse.json({ error: "Proxy pool not found" }, { status: 404 });
    }

    const localCaller = isLocalRequest(request);
    const isRelay = proxyPool.type === "vercel" || proxyPool.type === "cloudflare" || proxyPool.type === "deno" || proxyPool.type === "netlify";
    // Caller remote tidak boleh menembak relay/proxy internal tersimpan.
    if (!localCaller) {
      try {
        if (isRelay) {
          const u = new URL(proxyPool.proxyUrl); u.searchParams.delete("relay_secret");
          await assertPublicUrlResolved(u.toString(), { strictDns: true });
        } else {
          await assertPublicHostResolved(proxyPool.proxyUrl, { strictDns: true });
        }
      } catch {
        return NextResponse.json({ ok: false, error: "URL not allowed" }, { status: 400 });
      }
    }
    const result = isRelay
      ? await testVercelRelay(proxyPool.proxyUrl)
      : await testProxyUrl({ proxyUrl: proxyPool.proxyUrl, localCaller });
    const now = new Date().toISOString();

    await updateProxyPool(id, {
      testStatus: result.ok ? "active" : "error",
      lastTestedAt: now,
      lastError: result.ok ? null : maskRelaySecret(result.error || `Proxy test failed with status ${result.status}`),
      isActive: result.ok,
    });

    return NextResponse.json({
      ok: result.ok,
      status: result.status,
      statusText: result.statusText || null,
      error: result.error ? maskRelaySecret(result.error) : null,
      elapsedMs: result.elapsedMs || 0,
      testedAt: now,
    });
  } catch (error) {
    console.log("Error testing proxy pool:", sanitizeRelayError(error));
    return NextResponse.json({ error: "Failed to test proxy pool" }, { status: 500 });
  }
}
