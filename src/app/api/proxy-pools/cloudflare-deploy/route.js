import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { createProxyPool } from "@/models";
import { buildCloudflareWorkerUploadRequest } from "@/lib/cloudflare-worker-upload";
import { buildRelayCode } from "@/lib/network/relayTemplate.js";
import { assertRelayDeployCode, maskRelaySecret, sanitizeRelayError } from "open-sse/utils/proxyShared.js";

// Relay worker: core bersama relayTemplate, paritas 4 platform.
const RELAY_WORKER_CODE = buildRelayCode("cloudflare");

// POST /api/proxy-pools/cloudflare-deploy
export async function POST(request) {
  try {
    const body = await request.json(); const relaySecret = randomBytes(24).toString("hex");
    const accountId = body.accountId?.trim();
    const apiToken = body.apiToken?.trim();
    const projectName = body.projectName?.trim() || `relay-${Date.now().toString(36)}`;

    if (!accountId || !apiToken) {
      return NextResponse.json({ error: "Cloudflare Account ID and API Token are required" }, { status: 400 });
    }

    // 1. Upload Worker Script
    const workerScriptUrl = `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/scripts/${projectName}`;

    const { body: uploadBody, contentType: uploadContentType } = buildCloudflareWorkerUploadRequest({
      scriptName: "index.js",
      scriptContent: assertRelayDeployCode(RELAY_WORKER_CODE.replaceAll("__RELAY_SECRET__", relaySecret), relaySecret),
      bindings: [],
      metadata: {
        compatibility_date: "2024-03-20",
        observability: { enabled: true },
      },
    });

    const uploadRes = await fetch(workerScriptUrl, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${apiToken}`,
        "Content-Type": uploadContentType,
      },
      body: uploadBody,
    });

    if (!uploadRes.ok) {
      const err = await uploadRes.json().catch(() => ({}));
      console.error("Cloudflare upload error:", maskRelaySecret(JSON.stringify(err)));
      return NextResponse.json(
        { error: maskRelaySecret(err.errors?.[0]?.message || "Failed to upload Worker to Cloudflare") },
        { status: uploadRes.status }
      );
    }

    // 2. Enable workers.dev subdomain for the script
    const enableSubdomainRes = await fetch(`${workerScriptUrl}/subdomain`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ enabled: true }),
    });

    if (!enableSubdomainRes.ok) {
      const err = await enableSubdomainRes.json().catch(() => ({}));
      console.error("Cloudflare subdomain enable error:", err);
      // We don't fail completely here, just continue
    }

    // 3. Get the workers.dev subdomain for the account to construct the final URL
    let deployUrl = "";
    const subdomainRes = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/subdomain`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${apiToken}`,
        "Content-Type": "application/json",
      },
    });

    if (subdomainRes.ok) {
      const subdomainData = await subdomainRes.json();
      if (subdomainData.result && subdomainData.result.subdomain) {
        deployUrl = `https://${projectName}.${subdomainData.result.subdomain}.workers.dev`;
      }
    }

    if (!deployUrl) {
       return NextResponse.json(
        { error: "Worker deployed but failed to retrieve workers.dev subdomain. Make sure you have setup a workers.dev subdomain in Cloudflare Dashboard." },
        { status: 400 }
      );
    }

    // Create proxy pool entry with type cloudflare
    const proxyPool = await createProxyPool({
      name: projectName,
      proxyUrl: `${deployUrl}?relay_secret=${relaySecret}`,
      type: "cloudflare",
      noProxy: "",
      isActive: true,
      strictProxy: false,
    });

    return NextResponse.json({ proxyPool: {...proxyPool, proxyUrl: maskRelaySecret(proxyPool.proxyUrl||"")}, deployUrl }, { status: 201 });
  } catch (error) {
    console.log("Error deploying Cloudflare relay:", sanitizeRelayError(error));
    return NextResponse.json({ error: sanitizeRelayError(error) || "Deploy failed" }, { status: 500 });
  }
}
