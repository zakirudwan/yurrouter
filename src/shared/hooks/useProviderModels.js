// YurRouter Fase 6 — hook pemuat provider + model untuk halaman Chat/Scan.
// Sumber: koneksi aktif (/api/providers) + model live per koneksi
// (/api/providers/[id]/models) + model statis katalog. Dipakai Chat & Scan.

"use client";

import { useEffect, useState } from "react";
import { getModelsByProviderId } from "@/shared/constants/models";
import { isAnthropicCompatibleProvider, isOpenAICompatibleProvider } from "@/shared/constants/providers";

function humanize(value = "") {
  return String(value)
    .replace(/[-_]/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim() || "Unknown";
}

function parseModelsPayload(data) {
  if (Array.isArray(data?.models)) return data.models;
  if (Array.isArray(data?.data)) return data.data;
  if (Array.isArray(data)) return data;
  return [];
}

export function useProviderModels() {
  const [groups, setGroups] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError("");
      try {
        const res = await fetch("/api/providers", { cache: "no-store" });
        const data = await res.json().catch(() => ({}));
        const connections = Array.isArray(data.connections)
          ? data.connections.filter((c) => c?.isActive !== false)
          : [];
        if (connections.length === 0) {
          if (!cancelled) { setGroups([]); setError("Belum ada provider terhubung. Tambah dulu di menu Providers."); }
          return;
        }
        const map = new Map();
        for (const conn of connections) {
          const providerId = conn.provider || conn.id;
          if (!map.has(providerId)) {
            map.set(providerId, {
              providerId,
              providerName: conn.name || humanize(providerId),
              connections: [],
              models: [],
            });
          }
          const g = map.get(providerId);
          g.connections.push(conn);
          for (const m of getModelsByProviderId(providerId)) {
            if (!m?.id) continue;
            g.models.push({ id: `${providerId}/${m.id}`, requestModel: `${providerId}/${m.id}`, name: m.name || m.id, providerId });
          }
        }
        const live = await Promise.all(connections.map(async (conn) => {
          try {
            const r = await fetch(`/api/providers/${conn.id}/models`, { cache: "no-store" });
            const d = await r.json().catch(() => ({}));
            if (!r.ok) return { conn, models: [] };
            return {
              conn,
              models: parseModelsPayload(d).map((m) => {
                const rawId = typeof m === "string" ? m : m?.id || m?.name || "";
                if (!rawId) return null;
                const providerId = conn.provider || conn.id;
                const compatible = isOpenAICompatibleProvider(providerId) || isAnthropicCompatibleProvider(providerId);
                const requestModel = compatible && !rawId.includes("/") ? `${providerId}/${rawId}` : rawId;
                return {
                  id: requestModel,
                  requestModel,
                  name: typeof m === "string" ? m : m?.name || m?.displayName || rawId,
                  providerId,
                };
              }).filter(Boolean),
            };
          } catch {
            return { conn, models: [] };
          }
        }));
        for (const { conn, models } of live) {
          const g = map.get(conn.provider || conn.id);
          if (g) g.models.push(...models);
        }
        const normalized = Array.from(map.values()).map((g) => {
          const seen = new Map();
          for (const m of g.models) if (!seen.has(m.id)) seen.set(m.id, m);
          return { ...g, models: Array.from(seen.values()).sort((a, b) => a.name.localeCompare(b.name)) };
        }).filter((g) => g.models.length > 0)
          .sort((a, b) => a.providerName.localeCompare(b.providerName));
        if (!cancelled) {
          setGroups(normalized);
          if (normalized.length === 0) setError("Provider terhubung, tapi tidak ada model yang bisa dipakai.");
        }
      } catch (e) {
        if (!cancelled) { setError(e?.message || "Gagal memuat provider/model."); setGroups([]); }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => { cancelled = true; };
  }, []);

  return { groups, loading, error };
}
