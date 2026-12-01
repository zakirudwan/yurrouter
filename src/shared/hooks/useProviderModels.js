// YurRouter Fase 6 — hook pemuat provider + model untuk halaman Chat/Scan.
// Sumber: koneksi aktif (/api/providers) + model live per koneksi
// (/api/providers/[id]/models) + model statis katalog. Dipakai Chat & Scan.
//
// Fase A (item 3): nama grup = NAMA REGISTRY dari katalog (bukan nama
// koneksi — nama koneksi akun OAuth adalah email); model ditandai akun
// sumbernya (connectionIds: null = semua akun provider itu, [id] = akun
// live tertentu) supaya langkah akun bisa menyaring daftar model.

"use client";

import { useEffect, useMemo, useState } from "react";
import { getModelsByProviderId } from "@/shared/constants/models";
import { isAnthropicCompatibleProvider, isOpenAICompatibleProvider } from "@/shared/constants/providers";
import useProviderStore from "@/store/providerStore";
import { humanize, resolveProviderDisplayName } from "@/shared/utils/modelValue";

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
  const catalog = useProviderStore((s) => s.catalog);
  const fetchCatalog = useProviderStore((s) => s.fetchCatalog);

  // Katalog dipakai HANYA untuk nama tampil provider (di-cache + dipakai
  // bersama halaman Providers/Header — tanpa ini nama jatuh ke humanize).
  useEffect(() => { fetchCatalog(); }, [fetchCatalog]);

  // Nama tampil dihitung dari katalog saat tersedia; sebelum itu dari
  // nama koneksi non-email / humanize — TIDAK PERNAH email. Grup
  // diurutkan berdasarkan nama tampil supaya urutan stabil saat katalog
  // tiba (bukan berdasarkan email koneksi).
  const displayGroups = useMemo(
    () => groups
      .map((g) => ({
        ...g,
        providerName: resolveProviderDisplayName(catalog, g.providerId, g.rawName),
      }))
      .sort((a, b) => a.providerName.localeCompare(b.providerName)),
    [groups, catalog]
  );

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
              // Nama mentah koneksi pertama — HANYA fallback non-email;
              // nama tampil dihitung dari katalog di displayGroups.
              rawName: conn.name || "",
              connections: [],
              models: [],
            });
          }
          const g = map.get(providerId);
          g.connections.push(conn);
          for (const m of getModelsByProviderId(providerId)) {
            if (!m?.id) continue;
            // Model statis berlaku untuk semua akun provider ini.
            g.models.push({ id: `${providerId}/${m.id}`, requestModel: `${providerId}/${m.id}`, name: m.name || m.id, providerId, connectionIds: null });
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
                  // Model live hanya berlaku untuk akun sumbernya.
                  connectionIds: [conn.id],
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
          for (const m of g.models) {
            if (!seen.has(m.id)) { seen.set(m.id, m); continue; }
            // Model yang sama dari 2 akun: gabung connectionIds-nya.
            // null (statis, semua akun) menang atas daftar akun.
            const prev = seen.get(m.id);
            if (prev.connectionIds === null || m.connectionIds === null) {
              prev.connectionIds = null;
            } else {
              prev.connectionIds = [...new Set([...prev.connectionIds, ...m.connectionIds])];
            }
          }
          return { ...g, models: Array.from(seen.values()).sort((a, b) => a.name.localeCompare(b.name)) };
        }).filter((g) => g.models.length > 0);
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

  return { groups: displayGroups, loading, error };
}
