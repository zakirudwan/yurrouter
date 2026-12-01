"use client";

import { create } from "zustand";
import { CLIENT_STORE_TTL_MS } from "@/shared/constants/config";

const useProviderStore = create((set, get) => ({
  providers: [],
  loading: false,
  error: null,
  lastFetched: 0,
  // Slim provider catalog (display metadata + flags, ~70KB) served by
  // GET /api/providers?catalog=1. Perf (1 Des 2026): the dashboard used
  // to bundle the whole 1.4MB open-sse registry for this data; now it is
  // fetched once and shared by the providers page, header and usage stats.
  catalog: [],
  catalogLastFetched: 0,

  setProviders: (providers) => set({ providers, lastFetched: Date.now() }),

  addProvider: (provider) =>
    set((state) => ({ providers: [provider, ...state.providers] })),

  updateProvider: (id, updates) =>
    set((state) => ({
      providers: state.providers.map((p) =>
        p._id === id ? { ...p, ...updates } : p
      ),
    })),

  removeProvider: (id) =>
    set((state) => ({
      providers: state.providers.filter((p) => p._id !== id),
    })),

  invalidate: () => set({ lastFetched: 0 }),

  setLoading: (loading) => set({ loading }),

  setError: (error) => set({ error }),

  // Skips network when cache is fresh (< CLIENT_STORE_TTL_MS). Pass {force:true} to override.
  fetchProviders: async ({ force = false } = {}) => {
    const { lastFetched, providers } = get();
    if (!force && providers.length > 0 && Date.now() - lastFetched < CLIENT_STORE_TTL_MS) return;
    set({ loading: true, error: null });
    try {
      const response = await fetch("/api/providers");
      const data = await response.json();
      if (response.ok) {
        set({ providers: data.connections || data.providers || [], loading: false, lastFetched: Date.now() });
      } else {
        set({ error: data.error, loading: false });
      }
    } catch (error) {
      set({ error: "Failed to fetch providers", loading: false });
    }
  },

  // Same TTL/inflight rules as fetchProviders, but also captures the slim
  // catalog (the response carries connections too, so both stay fresh).
  // Concurrent callers share one inflight request.
  fetchCatalog: (() => {
    let inflight = null;
    return async ({ force = false } = {}) => {
      const { catalogLastFetched, catalog } = get();
      if (!force && catalog.length > 0 && Date.now() - catalogLastFetched < CLIENT_STORE_TTL_MS) return;
      if (inflight) return inflight;
      inflight = (async () => {
        try {
          const response = await fetch("/api/providers?catalog=1");
          const data = await response.json();
          if (response.ok) {
            set((state) => ({
              catalog: Array.isArray(data.catalog) ? data.catalog : state.catalog,
              catalogLastFetched: Date.now(),
              providers: data.connections || data.providers || state.providers,
              lastFetched: Date.now(),
            }));
          }
        } catch {
          // Callers fall back to id strings when the catalog is unavailable.
        } finally {
          inflight = null;
        }
      })();
      return inflight;
    };
  })(),
}));

export default useProviderStore;

