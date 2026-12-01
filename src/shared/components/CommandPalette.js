// YurRouter Fase A (item 26) — Command Palette (Ctrl+K).
//
// Lompat ke halaman mana pun + perintah yang sering dipakai, tanpa
// mengklik sidebar. Di-load malas (next/dynamic di host) + baru
// di-render saat dibuka, supaya tidak membebani bundle awal.
// Pencarian: scorer di navigation.js (awalan label > awal kata >
// di dalam label > href > subsequence).

"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { buildCommandItems, filterCommandItems } from "@/shared/constants/navigation";
import { useSidebarStore } from "@/store/sidebarStore";
import { cn } from "@/shared/utils/cn";
import { navColor, withAlpha } from "@/shared/constants/sweetTheme";

const SECTION_ORDER = ["Navigasi", "Media", "Sistem", "Perintah"];

export default function CommandPalette() {
  const router = useRouter();
  const setPaletteOpen = useSidebarStore((s) => s.setPaletteOpen);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const inputRef = useRef(null);
  const listRef = useRef(null);

  const allItems = useMemo(() => buildCommandItems(), []);
  const results = useMemo(() => filterCommandItems(query, allItems), [query, allItems]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    setSelected(0);
  }, [query]);

  useEffect(() => {
    const el = listRef.current?.querySelector(`[data-index="${selected}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  const close = () => setPaletteOpen(false);
  const go = (item) => {
    if (!item?.href) return;
    close();
    router.push(item.href);
  };

  const onKeyDown = (e) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelected((s) => Math.min(results.length - 1, s + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelected((s) => Math.max(0, s - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      go(results[selected]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      close();
    }
  };

  // Kelompokkan hasil per seksi (urutan seksi tetap).
  const groups = useMemo(() => {
    const map = new Map();
    for (const item of results) {
      if (!map.has(item.section)) map.set(item.section, []);
      map.get(item.section).push(item);
    }
    return SECTION_ORDER.filter((s) => map.has(s)).map((s) => ({ section: s, items: map.get(s) }));
  }, [results]);

  // Indeks global per item (untuk navigasi keyboard lintas seksi).
  let runningIndex = -1;

  return (
    <div
      className="fixed inset-0 z-[90] bg-black/40 backdrop-blur-sm"
      onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}
    >
      <div className="mx-auto mt-[12vh] w-[min(92vw,560px)] overflow-hidden rounded-2xl border border-border bg-surface shadow-2xl">
        <div className="flex items-center gap-2 border-b border-border px-4 py-3">
          <span className="material-symbols-outlined text-[20px] text-text-muted">search</span>
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Cari menu atau perintah…"
            aria-label="Cari menu"
            className="min-w-0 flex-1 bg-transparent text-sm text-text-main outline-none placeholder:text-text-muted"
          />
          <kbd className="shrink-0 rounded border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-[10px] text-text-muted">Esc</kbd>
        </div>

        <div ref={listRef} className="max-h-[50vh] overflow-y-auto p-2 custom-scrollbar">
          {results.length === 0 ? (
            <p className="px-3 py-6 text-center text-sm text-text-muted">Tidak ada menu yang cocok dengan &quot;{query}&quot;.</p>
          ) : (
            groups.map(({ section, items }) => (
              <div key={section}>
                <p className="px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wider text-text-muted/70">{section}</p>
                {items.map((item) => {
                  runningIndex += 1;
                  const idx = runningIndex;
                  const color = navColor(item.href);
                  return (
                    <button
                      key={item.href + item.label}
                      type="button"
                      data-index={idx}
                      onMouseEnter={() => setSelected(idx)}
                      onClick={() => go(item)}
                      className={cn(
                        "flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left transition-colors cursor-pointer",
                        selected === idx ? "bg-surface-2" : ""
                      )}
                    >
                      <span
                        className="flex size-7 shrink-0 items-center justify-center rounded-lg"
                        style={{ backgroundColor: withAlpha(color, 0.14), color }}
                      >
                        <span className="material-symbols-outlined text-[18px]">{item.icon}</span>
                      </span>
                      <span className="min-w-0 flex-1 truncate text-sm font-medium text-text-main">{item.label}</span>
                      <span className="shrink-0 truncate text-xs text-text-muted">{item.href.replace("/dashboard/", "")}</span>
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>

        <div className="flex items-center gap-3 border-t border-border px-4 py-2 text-[11px] text-text-muted">
          <span><kbd className="rounded border border-border bg-surface-2 px-1 font-mono">↑↓</kbd> pilih</span>
          <span><kbd className="rounded border border-border bg-surface-2 px-1 font-mono">Enter</kbd> buka</span>
          <span><kbd className="rounded border border-border bg-surface-2 px-1 font-mono">Esc</kbd> tutup</span>
        </div>
      </div>
    </div>
  );
}
