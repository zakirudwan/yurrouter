// Provider file import adapted from OmniRoute cc595e50
// (src/app/api/providers/import/route.ts).
// Copyright (c) 2026 Cheaper Inference - Created by Diego Souza.
// Licensed under the MIT License; see LICENSE-OMNIROUTE.
//
// POST /api/providers/import — create API-key/cookie provider connections
// from parsed CSV/JSON entries. Each row succeeds or fails independently;
// existing connection names are never overwritten silently.

import { NextResponse } from "next/server";
import { createProviderConnection, getProviderNodeById } from "@/models";
import {
  AI_PROVIDERS,
  APIKEY_PROVIDERS,
  FREE_TIER_PROVIDERS,
  WEB_COOKIE_PROVIDERS,
  isAnthropicCompatibleProvider,
  isOpenAICompatibleProvider,
} from "@/shared/constants/providers";
import { normalizeProviderId, normalizeProviderSpecificData } from "@/lib/providerNormalization";
import { validateProviderImportEntries } from "@/lib/yur/providerImport.js";
import { isLocalRequest } from "@/dashboardGuard";
import { assertPublicUrlResolved } from "@/shared/utils/ssrfGuard.js";

export const dynamic = "force-dynamic";

async function importOneEntry(entry, request) {
  if (entry.baseUrl && request && !isLocalRequest(request)) {
    try { await assertPublicUrlResolved(entry.baseUrl); } catch { return { error: "URL not allowed" }; }
  }
  const provider = normalizeProviderId(entry.provider);
  const isCompatible =
    isOpenAICompatibleProvider(provider) || isAnthropicCompatibleProvider(provider);

  let providerSpecificData = null;
  if (isCompatible) {
    const node = await getProviderNodeById(provider);
    if (!node) return { error: "Provider node not found" };
    providerSpecificData = {
      prefix: node.prefix,
      ...(node.apiType ? { apiType: node.apiType } : {}),
      baseUrl: entry.baseUrl || node.baseUrl,
      nodeName: node.name,
    };
  } else {
    const info = AI_PROVIDERS[provider];
    if (!info) return { error: "Unknown or unsupported provider" };

    const supportsApiKey =
      !!APIKEY_PROVIDERS[provider] ||
      !!FREE_TIER_PROVIDERS[provider] ||
      !!WEB_COOKIE_PROVIDERS[provider] ||
      info.authModes?.includes("apikey");
    if (!supportsApiKey) {
      return { error: "Provider does not accept an API key import; use OAuth import instead" };
    }

    providerSpecificData = normalizeProviderSpecificData(
      provider,
      entry,
      entry.baseUrl ? { baseUrl: entry.baseUrl } : null,
    );
  }

  const connection = await createProviderConnection({
    provider,
    authType: WEB_COOKIE_PROVIDERS[provider] ? "cookie" : "apikey",
    name: entry.name,
    apiKey: entry.apiKey,
    priority: entry.priority || 1,
    globalPriority: null,
    defaultModel: null,
    providerSpecificData,
    isActive: true,
    testStatus: "unknown",
    allowOverwrite: false,
  });

  return {
    created: {
      id: connection.id,
      provider: connection.provider,
      name: connection.name,
      authType: connection.authType,
    },
  };
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => null);
    const validation = validateProviderImportEntries(body?.entries);
    if (validation.error) {
      return NextResponse.json(
        { error: validation.error, errors: validation.errors || [] },
        { status: 400 },
      );
    }

    const created = [];
    const errors = [];

    for (let index = 0; index < validation.entries.length; index += 1) {
      const entry = validation.entries[index];
      try {
        const result = await importOneEntry(entry, request);
        if (result.error) {
          errors.push({
            index,
            provider: entry.provider,
            name: entry.name,
            message: result.error,
          });
        } else {
          created.push(result.created);
        }
      } catch (error) {
        errors.push({
          index,
          provider: entry.provider,
          name: entry.name,
          message:
            error?.code === "PROVIDER_NAME_CONFLICT"
              ? "A connection with this name already exists for the provider"
              : "Failed to import provider",
        });
      }
    }

    return NextResponse.json({
      success: created.length,
      failed: errors.length,
      created,
      errors,
    });
  } catch (error) {
    console.log("Error importing providers:", error?.message || error);
    return NextResponse.json({ error: "Provider import failed" }, { status: 500 });
  }
}
