// YurRouter Fase A (item 2) — ubin Ringkasan di halaman utama.
//
// Satu baris ubin berwarna-warni (palet manis, warna sama dengan sidebar
// untuk area yang sama — lihat sweetTheme.js), masing-masing menampilkan
// angka LIVE + tautan ke halamannya. Semua sumber fail-open: bila satu
// sumber gagal, ubin itu menampilkan "—", bukan merusak halaman.
// Sumber: providerStore (koneksi), /api/yur/health (item 19),
// /api/combos, /api/free-pool/catalog, /api/keys.

"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { cn } from "@/shared/utils/cn";
import useProviderStore from "@/store/providerStore";
import { SWEET_COLORS, withAlpha } from "@/shared/constants/sweetTheme";

async function fetchJson(url) {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function Tile({ color, icon, label, value, sub, href }) {
  const inner = (
    <div
      className="flex flex-col gap-2 rounded-2xl border border-border-subtle bg-surface p-4 transition-all hover:-translate-y-0.5 hover:shadow-md"
      style={{ borderTopWidth: 3, borderTopColor: color }}
    >
      <div className="flex items-center justify-between">
        <span
          className="flex size-9 items-center justify-center rounded-xl"
          style={{ backgroundColor: withAlpha(color, 0.16), color }}
        >
          <span className="material-symbols-outlined text-[20px]">{icon}</span>
        </span>
        <span className="material-symbols-outlined text-[16px] text-text-muted">chevron_right</span>
      </div>
      <div>
        <p className="text-2xl font-bold leading-none text-text-main">{value}</p>
        <p className="mt-1 text-sm font-medium text-text-main">{label}</p>
        <p className="text-xs text-text-muted">{sub}</p>
      </div>
    </div>
  );
  // Tautan jangkar dalam halaman yang sama (API Keys ada di bawah).
  if (href.startsWith("#")) {
    return (
      <a href={href} className="block min-w-0">
        {inner}
      </a>
    );
  }
  return (
    <Link href={href} className="block min-w-0">
      {inner}
    </Link>
  );
}

export default function SummaryTiles() {
  const providers = useProviderStore((s) => s.providers);
  const fetchCatalog = useProviderStore((s) => s.fetchCatalog);
  const [health, setHealth] = useState(null);
  const [comboCount, setComboCount] = useState(null);
  const [freePoolCount, setFreePoolCount] = useState(null);
  const [keyCount, setKeyCount] = useState(null);

  useEffect(() => { fetchCatalog(); }, [fetchCatalog]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [healthRes, comboRes, freeRes, keyRes] = await Promise.allSettled([
        fetchJson("/api/yur/health?range=24h"),
        fetchJson("/api/combos"),
        fetchJson("/api/free-pool/catalog"),
        fetchJson("/api/keys"),
      ]);
      if (cancelled) return;
      if (healthRes.status === "fulfilled") setHealth(healthRes.value);
      if (comboRes.status === "fulfilled") setComboCount((comboRes.value.combos || []).length);
      if (freeRes.status === "fulfilled") {
        setFreePoolCount((freeRes.value.entries || []).filter((e) => e.status === "active").length);
      }
      if (keyRes.status === "fulfilled") {
        setKeyCount((keyRes.value.keys || []).filter((k) => k.isActive !== false).length);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const providerCount = (providers || []).filter((p) => p?.isActive !== false).length;
  const healthyCount = health?.summary?.healthyCount;
  const modelCount = health?.summary?.modelCount;
  const requests24h = health?.providers
    ? health.providers.reduce((sum, p) => sum + (p.requests || 0), 0)
    : null;
  const fmt = (n) => (typeof n === "number" ? String(n) : "—");

  const tiles = [
    {
      color: SWEET_COLORS.mint, icon: "dns", label: "Providers",
      value: fmt(providerCount), sub: "terhubung", href: "/dashboard/providers",
    },
    {
      color: SWEET_COLORS.pink, icon: "radar", label: "Model Sehat",
      value: healthyCount != null && modelCount != null ? `${healthyCount}/${modelCount}` : "—",
      sub: "24 jam terakhir", href: "/dashboard/scan",
    },
    {
      color: SWEET_COLORS.lavender, icon: "bar_chart", label: "Request 24 Jam",
      value: fmt(requests24h), sub: "semua model", href: "/dashboard/usage",
    },
    {
      color: SWEET_COLORS.peach, icon: "layers", label: "Combo",
      value: fmt(comboCount), sub: "combo tersimpan", href: "/dashboard/combos",
    },
    {
      color: SWEET_COLORS.butter, icon: "group", label: "Free Pool",
      value: fmt(freePoolCount), sub: "model aktif", href: "/dashboard/free-pool",
    },
    {
      color: SWEET_COLORS.blue, icon: "key", label: "API Key",
      value: fmt(keyCount), sub: "kunci aktif", href: "#require-api-key",
    },
  ];

  return (
    <section aria-label="Ringkasan" className="flex flex-col gap-3">
      <div>
        <h2 className="text-lg font-semibold text-text-main">Ringkasan</h2>
        <p className="text-sm text-text-muted">Sekilas kondisi router — ketuk ubin untuk membuka halamannya.</p>
      </div>
      <div className={cn("grid grid-cols-2 gap-3 lg:grid-cols-3")}>
        {tiles.map((t) => (
          <Tile key={t.label} {...t} />
        ))}
      </div>
    </section>
  );
}
