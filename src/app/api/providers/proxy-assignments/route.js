// Bulk provider proxy assignments adapted from OmniRoute's
// provider-detail Distribute Proxies / Remove account proxies actions
// (MIT License, Copyright (c) 2026 Cheaper Inference - Diego Souza;
// see LICENSE-OMNIROUTE).

import { NextResponse } from "next/server";
import {
  getProviderConnections,
  getProxyPools,
  updateProviderConnection,
} from "@/models";
import { planProxyAssignments } from "@/lib/yur/proxyAssignments.js";

export const dynamic = "force-dynamic";

// POST /api/providers/proxy-assignments
// Body: { providerId, connectionIds?, mode: "distribute"|"remove"|"single", proxyPoolId? }
// Omitting connectionIds targets every connection of the provider.
export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const providerId = typeof body.providerId === "string" ? body.providerId.trim() : "";
    const mode = typeof body.mode === "string" ? body.mode : "";
    if (!providerId) {
      return NextResponse.json({ error: "providerId is required" }, { status: 400 });
    }

    const allConnections = await getProviderConnections({ provider: providerId });
    let connections = allConnections;
    if (body.connectionIds !== undefined) {
      if (!Array.isArray(body.connectionIds) || body.connectionIds.length === 0) {
        return NextResponse.json(
          { error: "connectionIds must be a non-empty array when provided" },
          { status: 400 },
        );
      }
      const wanted = new Set(body.connectionIds.map((id) => String(id)));
      connections = allConnections.filter((connection) => wanted.has(connection.id));
      if (connections.length !== wanted.size) {
        return NextResponse.json(
          { error: "One or more connections do not belong to this provider" },
          { status: 400 },
        );
      }
    }

    const proxyPools = await getProxyPools();
    const plan = planProxyAssignments({
      connections,
      proxyPools,
      mode,
      proxyPoolId: body.proxyPoolId || null,
    });
    if (plan.error) {
      return NextResponse.json({ error: plan.error }, { status: 400 });
    }

    let updated = 0;
    const errors = [];
    for (const assignment of plan.assignments) {
      try {
        const result = await updateProviderConnection(assignment.connectionId, {
          providerSpecificData: assignment.providerSpecificData,
        });
        if (!result) throw new Error("Connection not found");
        updated += 1;
      } catch (error) {
        errors.push({
          connectionId: assignment.connectionId,
          message: error?.message || "Failed to update proxy assignment",
        });
      }
    }

    return NextResponse.json({
      success: updated,
      failed: errors.length,
      assignments: plan.assignments.map(({ connectionId, proxyPoolId }) => ({
        connectionId,
        proxyPoolId,
      })),
      errors,
    });
  } catch (error) {
    console.log("Error applying proxy assignments:", error);
    return NextResponse.json(
      { error: "Failed to apply proxy assignments" },
      { status: 500 },
    );
  }
}
