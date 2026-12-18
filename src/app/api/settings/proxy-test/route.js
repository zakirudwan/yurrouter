import { NextResponse } from "next/server";
import { testProxyUrl } from "@/lib/network/proxyTest";
import { isLocalRequest } from "@/dashboardGuard";
import { assertPublicHostResolved, assertPublicUrlResolved } from "@/shared/utils/ssrfGuard.js";

export async function POST(request) {
  try {
    const body = await request.json();
    // Caller remote tidak boleh menembak proxy/target internal (SSRF);
    // caller lokal tetap bisa tes proxy LAN/localhost.
    const localCaller = isLocalRequest(request);
    if (!localCaller) {
      try {
        if (body?.proxyUrl) await assertPublicHostResolved(body.proxyUrl, { strictDns: true });
        if (body?.testUrl) await assertPublicUrlResolved(body.testUrl, { strictDns: true });
      } catch {
        return NextResponse.json({ ok: false, error: "URL not allowed" }, { status: 400 });
      }
    }
    const result = await testProxyUrl({
      proxyUrl: body?.proxyUrl,
      testUrl: body?.testUrl,
      timeoutMs: body?.timeoutMs,
      localCaller,
    });

    if (result?.ok) {
      return NextResponse.json(result);
    }

    const status = typeof result?.status === "number" ? result.status : 500;
    return NextResponse.json({ ok: false, error: result?.error || "Proxy test failed" }, { status });
  } catch (err) {
    const message = err?.name === "AbortError" ? "Proxy test timed out" : (err?.message || String(err));
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
