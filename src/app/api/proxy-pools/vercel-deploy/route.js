import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { createProxyPool } from "@/models";
import { buildRelayCode } from "@/lib/network/relayTemplate.js";
import { assertRelayDeployCode, maskRelaySecret, sanitizeRelayError } from "open-sse/utils/proxyShared.js";

const VERCEL_API = "https://api.vercel.com";

// Relay function: core bersama relayTemplate (auth fail-closed +
// classifier final URL + strip/cap), paritas 4 platform.
const RELAY_FUNCTION_CODE = buildRelayCode("vercel");

async function pollDeployment(deploymentId, token, maxMs = 120000) {
  const start = Date.now();
  while (Date.now() - start < maxMs) {
    const res = await fetch(`${VERCEL_API}/v13/deployments/${deploymentId}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = await res.json();
    if (data.readyState === "READY") return data;
    if (data.readyState === "ERROR" || data.readyState === "CANCELED") {
      throw new Error(`Deployment failed: ${data.readyState}`);
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  throw new Error("Deployment timed out");
}

// POST /api/proxy-pools/vercel-deploy
export async function POST(request) {
  try {
    const body = await request.json(); const relaySecret = randomBytes(24).toString("hex");
    const vercelToken = body.vercelToken;
    const projectName = body.projectName?.trim() || `relay-${Date.now().toString(36)}`;

    if (!vercelToken) {
      return NextResponse.json({ error: "Vercel API token is required" }, { status: 400 });
    }

    // Deploy relay function to Vercel
    const deployRes = await fetch(`${VERCEL_API}/v13/deployments`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${vercelToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: projectName,
        files: [
          {
            file: "api/relay.js",
            data: assertRelayDeployCode(RELAY_FUNCTION_CODE.replaceAll("__RELAY_SECRET__", relaySecret), relaySecret),
          },
          {
            file: "package.json",
            data: JSON.stringify({ name: projectName, version: "1.0.0" }),
          },
          {
            file: "vercel.json",
            data: JSON.stringify({
              rewrites: [{ source: "/(.*)", destination: "/api/relay" }],
            }),
          },
        ],
        projectSettings: {
          framework: null,
        },
        target: "production",
      }),
    });

    if (!deployRes.ok) {
      const err = await deployRes.json().catch(() => ({}));
      return NextResponse.json(
        { error: maskRelaySecret(err.error?.message || "Failed to create Vercel deployment") },
        { status: deployRes.status }
      );
    }

    const deployment = await deployRes.json();
    const deploymentId = deployment.id || deployment.uid;

    // Disable deployment protection (Vercel Authentication)
    const projectId = deployment.projectId || projectName;
    await fetch(`${VERCEL_API}/v9/projects/${projectId}`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${vercelToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ ssoProtection: null }),
    });

    // Poll until deployment is ready
    const ready = await pollDeployment(deploymentId, vercelToken);
    const deployUrl = `https://${ready.url}`;

    // Create proxy pool entry with type vercel
    const proxyPool = await createProxyPool({
      name: projectName,
      proxyUrl: `${deployUrl}?relay_secret=${relaySecret}`,
      type: "vercel",
      noProxy: "",
      isActive: true,
      strictProxy: false,
    });

    return NextResponse.json({ proxyPool: {...proxyPool, proxyUrl: maskRelaySecret(proxyPool.proxyUrl||"")}, deployUrl }, { status: 201 });
  } catch (error) {
    console.log("Error deploying Vercel relay:", sanitizeRelayError(error));
    return NextResponse.json({ error: sanitizeRelayError(error) || "Deploy failed" }, { status: 500 });
  }
}
