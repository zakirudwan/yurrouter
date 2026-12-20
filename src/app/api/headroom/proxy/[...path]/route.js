import { NextResponse } from "next/server";
import { getSettings } from "@/lib/localDb";
import { DEFAULT_HEADROOM_URL } from "@/lib/headroom/detect";
import {
  stripRequestHeaders, stripResponseHeaders, assertHeaderCap, headerEntries,
  capBodyStream, readBodyTextCapped,
} from "open-sse/utils/proxyShared.js";

export const dynamic = "force-dynamic";

const DASHBOARD_PREFIX = "/api/headroom/proxy";

async function getTargetBase() {
  const settings = await getSettings();
  const url = settings.headroomUrl || DEFAULT_HEADROOM_URL;
  const target = new URL(url);
  if (!["http:", "https:"].includes(target.protocol)) {
    throw new Error("Headroom URL must use http or https");
  }
  return target;
}

function buildTargetUrl(base, path, search) {
  const target = new URL(base);
  target.pathname = `/${path.join("/")}`;
  target.search = search;
  return target;
}

function forwardedHeaders(request) {
  // Cap SEBELUM strip (byte UTF-8), lalu strip satu set bersama
  // (hop-by-hop + nominasi + platform + forwarded); kredensial
  // dashboard (cookie/authorization) tetap dibuang khusus headroom.
  assertHeaderCap(headerEntries(request.headers));
  const headers = stripRequestHeaders(request.headers, {
    extraStrip: ["cookie", "authorization"],
  });
  for (const header of [...headers.keys()]) {
    if (header.toLowerCase().startsWith("x-9r-")) headers.delete(header);
  }
  return headers;
}

function rewriteDashboardHtml(html) {
  return html.replace(
    /fetch\('(?=\/(?:stats|health|stats-history|transformations\/feed))/g,
    `fetch('${DASHBOARD_PREFIX}`,
  );
}

async function proxy(request, { params }) {
  try {
    const base = await getTargetBase();
    const { search } = new URL(request.url);
    const path = (await params).path || [];
    const target = buildTargetUrl(base, path, search);
    const method = request.method;
    const hasBody = !["GET", "HEAD"].includes(method) && request.body;
    const declared = Number(request.headers.get("content-length") || 0);
    if (declared > 64 * 1024 * 1024) {
      return NextResponse.json({ error: "Request body too large" }, { status: 413 });
    }
    let headers;
    try {
      headers = forwardedHeaders(request);
    } catch (err) {
      if (err?.status === 431) {
        return NextResponse.json({ error: "Request Header Fields Too Large" }, { status: 431 });
      }
      throw err;
    }
    const flag = { exceeded: false };
    const body = hasBody
      ? capBodyStream(request.body, 64 * 1024 * 1024, "request body")
      : undefined;
    // capBodyStream menandai lewat error stream; flag dibaca dari
    // pesan error di catch bawah.
    let response;
    try {
      response = await fetch(target, {
        method,
        headers,
        body,
        duplex: hasBody ? "half" : undefined,
        redirect: "manual",
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(120000)]),
      });
    } catch (err) {
      if (String(err?.message || "").includes("exceeds cap") || flag.exceeded) {
        return NextResponse.json({ error: "Request body too large" }, { status: 413 });
      }
      throw err;
    }

    // Response: strip hop-by-hop + content-length/encoding, set-cookie
    // dibuang (headroom bukan relay kredensial provider).
    const resHeaders = stripResponseHeaders(response.headers, { keepSetCookie: false });

    if (path.join("/") === "dashboard") {
      const contentType = response.headers.get("content-type") || "";
      if (contentType.includes("text/html")) {
        let html;
        try {
          html = await readBodyTextCapped(response, 4 * 1024 * 1024, "headroom HTML");
        } catch {
          return NextResponse.json({ error: "Headroom HTML too large" }, { status: 502 });
        }
        return new NextResponse(rewriteDashboardHtml(html), {
          status: response.status,
          headers: resHeaders,
        });
      }
    }

    return new NextResponse(response.body, { status: response.status, headers: resHeaders });
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

export const GET = proxy;
export const POST = proxy;
export const PUT = proxy;
export const PATCH = proxy;
export const DELETE = proxy;
export const HEAD = proxy;
export const OPTIONS = proxy;
