// Provider proxy assignment planning adapted from OmniRoute's
// provider-detail Distribute Proxies / Remove account proxies actions
// (MIT License, Copyright (c) 2026 Cheaper Inference - Diego Souza;
// see LICENSE-OMNIROUTE).

export function planProxyAssignments({ connections = [], proxyPools = [], mode, proxyPoolId = null } = {}) {
  if (!["distribute", "remove", "single"].includes(mode)) {
    return { error: "mode must be distribute, remove, or single" };
  }
  if (!Array.isArray(connections) || connections.length === 0) {
    return { error: "No connections selected" };
  }

  const activePools = (proxyPools || []).filter((pool) => pool?.isActive === true);
  if (mode === "distribute" && activePools.length === 0) {
    return { error: "No active proxy pools available" };
  }
  if (mode === "single") {
    const pool = activePools.find((candidate) => candidate.id === proxyPoolId);
    if (!pool) return { error: "Proxy pool not found or inactive" };
  }

  return {
    assignments: connections.map((connection, index) => {
      const assignedPoolId =
        mode === "remove"
          ? null
          : mode === "single"
            ? proxyPoolId
            : activePools[index % activePools.length].id;
      const providerSpecificData = { ...(connection.providerSpecificData || {}) };
      if (assignedPoolId) providerSpecificData.proxyPoolId = assignedPoolId;
      else delete providerSpecificData.proxyPoolId;
      // A pool assignment supersedes the legacy per-connection proxy;
      // removing proxies must clear both or the legacy URL would keep
      // routing traffic after the UI says no proxy is assigned.
      providerSpecificData.connectionProxyEnabled = false;
      providerSpecificData.connectionProxyUrl = "";
      providerSpecificData.connectionNoProxy = "";
      return {
        connectionId: connection.id,
        proxyPoolId: assignedPoolId,
        providerSpecificData,
      };
    }),
  };
}
