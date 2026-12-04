"use client";

import { useState, useEffect } from "react";
import PropTypes from "prop-types";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/shared/utils/cn";
import { APP_CONFIG, UPDATER_CONFIG } from "@/shared/constants/config";
import { MEDIA_PROVIDER_KINDS } from "@/shared/constants/providerMeta";
import {
  NAV_ITEMS as navItems,
  CORE_NAV_ITEMS as coreNavItems,
  UTILITAS_NAV_ITEMS as utilitasNavItems,
  SYSTEM_ITEMS as systemItems,
  DEBUG_ITEMS as debugItems,
  MEDIA_PROVIDER_ITEM,
  SETTINGS_ITEM,
  COMBINED_WEB_ITEM,
  VISIBLE_MEDIA_KINDS,
  menuColorVar,
  SIDEBAR_PRESETS,
  filterNavByHidden,
} from "@/shared/navigation";
import { isEnabled, setSettingsFlags } from "@/lib/yur/featureFlags";
import { useSidebarStore } from "@/store/sidebarStore";
import { useCopyToClipboard } from "@/shared/hooks/useCopyToClipboard";
import useSettingsStore from "@/store/settingsStore";
import Button from "./Button";
import dynamic from "next/dynamic";

// Perf: modal konfirmasi update hanya muncul saat ada update +
// diklik — load malas, jangan ikut bundle awal layout.
const ConfirmModal = dynamic(() => import("./Modal").then((m) => m.ConfirmModal), { ssr: false });

// Daftar menu berasal dari src/shared/navigation.js — sumber tunggal
// plain JS untuk Sidebar React sekarang dan Svelte nanti. Komponen ini
// hanya me-render data itu; jangan definisikan menu/grup/warna di sini.

// Chip ikon memakai design token Fase 0 dari colorToken item.
// Aktif: chip warna token + ikon putih; non-aktif: fill -soft + ikon token.
// Overflow dikunci supaya ligature ikon rusak tidak keluar kolom (item 7).
function SidebarIcon({ item, active, size = 18 }) {
  const color = menuColorVar(item);
  return (
    <span
      className="flex size-7 shrink-0 items-center justify-center overflow-hidden rounded-lg transition-colors"
      style={active ? { backgroundColor: color, color: "#fff" } : { backgroundColor: menuColorVar(item, true), color }}
    >
      <span className={cn("material-symbols-outlined max-w-full overflow-hidden", active && "fill-1")} style={{ fontSize: size }}>
        {item.icon}
      </span>
    </span>
  );
}

SidebarIcon.propTypes = {
  item: PropTypes.shape({
    icon: PropTypes.string.isRequired,
    colorToken: PropTypes.string,
  }).isRequired,
  active: PropTypes.bool,
  size: PropTypes.number,
};

// Baris nav: aktif = tint warna item + label tegas; non-aktif = redup.
function navRowClass(active) {
  return cn(
    "flex items-center gap-3 px-3 py-1 rounded-lg transition-all group",
    active ? "text-text-main" : "text-text-muted hover:bg-surface-2 hover:text-text-main"
  );
}

function navRowStyle(item, active) {
  return active ? { backgroundColor: menuColorVar(item, true) } : undefined;
}

// Baris nav + tombol semat (item 26). Pin di LUAR Link (tombol di dalam
// <a> tidak valid). Tombol pin muncul saat hover; item yang disematkan
// selalu menampilkan pin terisi supaya bisa dilepas.
function NavRow({ item, active, onClose, pinned, onTogglePin, labelClass, showPin, compact }) {
  return (
    <div className="group relative flex items-center">
      <Link
        href={item.href}
        onClick={onClose}
        title={item.label}
        className={cn(navRowClass(active), "min-w-0 flex-1", compact && "justify-center px-0")}
        style={navRowStyle(item, active)}
      >
        <SidebarIcon item={item} active={active} />
        <span className={cn("text-[13px] font-medium truncate", labelClass)}>{item.label}</span>
      </Link>
      {showPin && (
        <button
          type="button"
          onClick={() => onTogglePin(item.href)}
          title={pinned ? "Lepas sematan" : "Sematkan di atas"}
          aria-label={pinned ? `Lepas sematan ${item.label}` : `Sematkan ${item.label}`}
          className={cn(
            "absolute right-1.5 shrink-0 rounded-md p-1 text-text-muted transition-opacity hover:text-text-main cursor-pointer",
            pinned ? "opacity-100" : "opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto focus:opacity-100 focus:pointer-events-auto"
          )}
        >
          <span className={cn("material-symbols-outlined text-[16px]", pinned && "fill-1")}>push_pin</span>
        </button>
      )}
    </div>
  );
}

NavRow.propTypes = {
  item: PropTypes.shape({
    href: PropTypes.string.isRequired,
    label: PropTypes.string.isRequired,
    icon: PropTypes.string.isRequired,
    colorToken: PropTypes.string,
    group: PropTypes.string,
  }).isRequired,
  active: PropTypes.bool,
  onClose: PropTypes.func,
  pinned: PropTypes.bool,
  onTogglePin: PropTypes.func,
  labelClass: PropTypes.string,
  showPin: PropTypes.bool,
  compact: PropTypes.bool,
};

// Kepala grup collapsible (Utilitas item 14 / System) + isi yang melipat
// smooth (grid-template-rows 0fr<->1fr; hormati prefers-reduced-motion).
function GroupHeader({ label, open, onToggle, labelClass, compact }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      title={label}
      className={cn(
        "flex w-full cursor-pointer items-center gap-2 rounded-lg px-4 py-1.5 text-left text-xs font-semibold uppercase tracking-wider text-text-muted/60 transition-colors hover:text-text-muted",
        compact && "justify-center px-0"
      )}
    >
      <span className={cn("flex-1", labelClass)}>{label}</span>
      <span
        className="material-symbols-outlined text-[14px] transition-transform duration-300 motion-reduce:transition-none"
        style={{ transform: open ? "rotate(180deg)" : "rotate(0deg)" }}
      >
        expand_more
      </span>
    </button>
  );
}

GroupHeader.propTypes = {
  label: PropTypes.string.isRequired,
  open: PropTypes.bool,
  onToggle: PropTypes.func.isRequired,
  labelClass: PropTypes.string,
  compact: PropTypes.bool,
};

function Collapsible({ open, children }) {
  return (
    <div
      className={cn(
        "grid transition-[grid-template-rows] duration-300 ease-in-out motion-reduce:transition-none",
        open ? "[grid-template-rows:1fr]" : "[grid-template-rows:0fr]"
      )}
    >
      <div className="min-h-0 space-y-0.5 overflow-hidden" inert={!open} aria-hidden={!open}>{children}</div>
    </div>
  );
}

Collapsible.propTypes = {
  open: PropTypes.bool,
  children: PropTypes.node,
};

export default function Sidebar({ onClose }) {
  const pathname = usePathname();
  const [mediaOpen, setMediaOpen] = useState(false);
  const [isDisconnected, setIsDisconnected] = useState(false);
  const [updateInfo, setUpdateInfo] = useState(null);
  const [showUpdateModal, setShowUpdateModal] = useState(false);
  const [isUpdating, setIsUpdating] = useState(false);
  const [shutdownCountdown, setShutdownCountdown] = useState(0);
  const [enableTranslator, setEnableTranslator] = useState(false);
  const { copied, copy } = useCopyToClipboard(2000);

  const INSTALL_CMD = UPDATER_CONFIG.installCmdLatest;

  const [, setFlagsTick] = useState(0);
  useEffect(() => {
    useSettingsStore.getState().fetchSettings().then((data) => {
      if (data?.enableTranslator) setEnableTranslator(true);
      // Fase B: flag dari Settings (toggle di Profile) berlaku juga di
      // client — isi cache lapis-settings lalu render ulang.
      if (data?.featureFlags) {
        setSettingsFlags(data.featureFlags);
        setFlagsTick((t) => t + 1);
      }
    });
  }, []);

  // Lazy check for new npm version in background after initial render
  useEffect(() => {
    const timer = setTimeout(() => {
      fetch("/api/version")
        .then(res => res.json())
        .then(data => { if (data.hasUpdate) setUpdateInfo(data); })
        .catch(() => {});
    }, 2500);
    return () => clearTimeout(timer);
  }, []);

  const isActive = (href) => {
    if (href === "/dashboard/endpoint") {
      return pathname === "/dashboard" || pathname.startsWith("/dashboard/endpoint");
    }
    return pathname.startsWith(href);
  };

  // Fase A (item 26): cari + semat + lipat + mode rapat.
  const pinned = useSidebarStore((s) => s.pinned);
  const compact = useSidebarStore((s) => s.compact);
  const togglePin = useSidebarStore((s) => s.togglePin);
  const toggleCompact = useSidebarStore((s) => s.toggleCompact);
  const setPaletteOpen = useSidebarStore((s) => s.setPaletteOpen);
  const utilitasOpen = useSidebarStore((s) => s.utilitasOpen);
  const toggleUtilitas = useSidebarStore((s) => s.toggleUtilitas);
  const systemOpen = useSidebarStore((s) => s.systemOpen);
  const toggleSystem = useSidebarStore((s) => s.toggleSystem);
  const preset = useSidebarStore((s) => s.preset);
  const setPreset = useSidebarStore((s) => s.setPreset);
  const hiddenHrefs = useSidebarStore((s) => s.hiddenHrefs);
  // Fase 3: preset hanya berlaku saat flag sidebarPresets nyala; mati =
  // perilaku lama persis (semua menu tampil).
  const presetsOn = isEnabled("sidebarPresets");
  const applyHidden = (items) => (presetsOn ? filterNavByHidden(items, hiddenHrefs) : items);
  const mediaHidden = presetsOn && hiddenHrefs.includes(MEDIA_PROVIDER_ITEM.href);
  const [searchQuery, setSearchQuery] = useState("");
  const q = searchQuery.trim().toLowerCase();
  const searching = q.length > 0;
  const match = (label) => !searching || String(label || "").toLowerCase().includes(q);
  const visibleNavItems = navItems.filter((it) => match(it.label));
  const visibleSystemItems = applyHidden(systemItems).filter((it) => match(it.label));
  const visibleDebugItems = applyHidden(debugItems).filter((it) => it.href !== "/dashboard/translator" || enableTranslator).filter((it) => match(it.label));
  const visibleMediaKinds = MEDIA_PROVIDER_KINDS.filter((k) => VISIBLE_MEDIA_KINDS.includes(k.id) && match(k.label));
  const visibleWebItem = match(COMBINED_WEB_ITEM.label);
  const pinnedItems = navItems.filter((it) => pinned.includes(it.href));
  // Item yang disematkan pindah ke seksi "Disematkan" (tidak digandakan di
  // daftar utama); saat mencari, semua yang cocok tetap tampil di grupnya.
  const unpinned = (items) => (searching ? items : items.filter((it) => !pinned.includes(it.href)));
  const mainNavItems = unpinned(applyHidden(coreNavItems).filter((it) => match(it.label)));
  const utilitasItems = unpinned(applyHidden(utilitasNavItems).filter((it) => match(it.label)));
  const hasSearchResults = visibleNavItems.length > 0 || visibleSystemItems.length > 0 || visibleDebugItems.length > 0 || visibleMediaKinds.length > 0 || visibleWebItem;
  // Item 15: mode rapat berlaku juga di HP — label sembunyi di semua
  // ukuran, drawer menyempit jadi kolom ikon saja.
  const labelClass = compact ? "hidden" : "";

  // Open manual update panel (no countdown yet — user must click Copy to trigger shutdown)
  const handleUpdate = () => {
    setShowUpdateModal(false);
    setIsUpdating(true);
  };

  // Triggered by Copy button inside ManualUpdatePanel: copy + countdown + shutdown
  const handleCopyAndShutdown = async () => {
    try { await navigator.clipboard.writeText(INSTALL_CMD); } catch { /* clipboard blocked */ }
    copy(INSTALL_CMD);
    let remaining = UPDATER_CONFIG.shutdownCountdownSec;
    setShutdownCountdown(remaining);
    const timer = setInterval(() => {
      remaining -= 1;
      setShutdownCountdown(remaining);
      if (remaining <= 0) {
        clearInterval(timer);
        fetch("/api/version/shutdown", { method: "POST" }).catch(() => {});
        setIsDisconnected(true);
      }
    }, 1000);
  };

  const handleCancelUpdate = () => {
    setIsUpdating(false);
    setShutdownCountdown(0);
  };

  // Note: legacy updater poll removed. New flow: copy install cmd + shutdown server,
  // user runs the command manually in another terminal.


  return (
    <>
      <aside className={cn("flex h-full max-h-full min-h-0 flex-col border-r border-border-subtle bg-vibrancy backdrop-blur-xl transition-[width] duration-300 ease-in-out motion-reduce:transition-none", compact ? "w-[4.5rem]" : "w-72")}>
        {/* Traffic lights */}
        <div className={cn("flex shrink-0 items-center gap-2 px-6 pt-5 pb-2", compact && "justify-center px-2")}>
          <div className="w-3 h-3 rounded-full bg-[#FF5F56]" />
          <div className="w-3 h-3 rounded-full bg-[#FFBD2E]" />
          <div className="w-3 h-3 rounded-full bg-[#27C93F]" />
        </div>

        {/* Logo */}
        <div className={cn("flex shrink-0 flex-col gap-2 px-6 py-4", compact && "px-3")}>
          <Link href="/dashboard" title={APP_CONFIG.name} className={cn("flex items-center gap-3", compact && "justify-center")}>
            <div className="flex items-center justify-center size-9 rounded-[10px] bg-brand-500 shadow-[var(--shadow-warm)]">
              <img src="/logo-y-white.svg" alt="YurRouter" className="size-6" />
            </div>
            <div className={cn("flex flex-col", labelClass)}>
              <h1 className="text-lg font-semibold tracking-tight text-text-main">
                {APP_CONFIG.name}
              </h1>
              <span className="text-xs text-text-muted">v{APP_CONFIG.version}</span>
            </div>
          </Link>
          {updateInfo && !compact && (
            <div className="flex flex-col gap-1.5 rounded p-1 -m-1">
              <span className="text-xs font-semibold text-green-600 dark:text-amber-500">
                ↑ New version available: v{updateInfo.latestVersion}
              </span>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setShowUpdateModal(true)}
                  className="px-2 py-1 rounded bg-green-600 hover:bg-green-700 dark:bg-amber-500 dark:hover:bg-amber-600 text-white text-[11px] font-semibold transition-colors cursor-pointer"
                >
                  Update now
                </button>
                <button
                  onClick={() => copy(INSTALL_CMD)}
                  title="Copy install command"
                  className="flex-1 text-left hover:opacity-80 transition-opacity cursor-pointer min-w-0"
                >
                  <code className="block text-[10px] text-green-600/80 dark:text-amber-400/70 font-mono truncate">
                    {copied ? "✓ copied!" : INSTALL_CMD}
                  </code>
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Navigation */}
        <nav className={cn("min-h-0 flex-1 space-y-0.5 overflow-y-auto overscroll-contain px-4 py-2 custom-scrollbar", compact && "px-2")}>
          {/* Cari menu (item 26) — di mode rapat desktop jadi tombol kaca pembesar */}
          <div className={cn("pb-2", compact && "hidden")}>
            <div className="relative">
              <span className="material-symbols-outlined absolute left-3 top-1/2 -translate-y-1/2 text-[18px] text-text-muted pointer-events-none">search</span>
              <input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Cari menu…"
                aria-label="Cari menu"
                className="w-full rounded-[10px] border border-transparent bg-surface-2 py-2.5 pl-9 pr-9 text-sm text-text-main outline-none placeholder:text-text-muted focus:ring-2 focus:ring-brand-500/30"
              />
              <button
                type="button"
                onClick={() => setPaletteOpen(true)}
                title="Buka Command Palette (Ctrl+K)"
                className="absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-[10px] text-text-muted"
              >
                ⌘K
              </button>
            </div>
          </div>
          <div className={cn("pb-2", compact ? "block" : "hidden")}>
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              title="Cari menu (Ctrl+K)"
              aria-label="Cari menu"
              className="mx-auto flex size-9 cursor-pointer items-center justify-center rounded-[10px] bg-surface-2 text-text-muted hover:text-text-main"
            >
              <span className="material-symbols-outlined text-[20px]">search</span>
            </button>
          </div>

          {searching && !hasSearchResults && (
            <p className="px-3 py-4 text-center text-sm text-text-muted">Tidak ada menu yang cocok dengan &quot;{searchQuery}&quot;.</p>
          )}

          {/* Disematkan (item 26) */}
          {!searching && pinnedItems.length > 0 && (
            <div className="space-y-0.5 pb-2">
              <p className={cn("mb-1 px-4 text-xs font-semibold uppercase tracking-wider text-text-muted/60", labelClass)}>Disematkan</p>
              {pinnedItems.map((item) => (
                <NavRow key={item.href} item={item} active={isActive(item.href)} onClose={onClose} pinned onTogglePin={togglePin} labelClass={labelClass} showPin={!compact} compact={compact} />
              ))}
            </div>
          )}

          {mainNavItems.map((item) => (
            <NavRow key={item.href} item={item} active={isActive(item.href)} onClose={onClose} pinned={pinned.includes(item.href)} onTogglePin={togglePin} labelClass={labelClass} showPin={!compact} compact={compact} />
          ))}

          {/* Utilitas (item 14) — fitur bikinan sendiri, collapsible,
              DI ATAS System; saat mencari isinya selalu tampil */}
          {utilitasItems.length > 0 && (
            <div className="mt-2 space-y-0.5 pt-3">
              <GroupHeader label="Utilitas" open={utilitasOpen || searching} onToggle={toggleUtilitas} labelClass={labelClass} compact={compact} />
              <Collapsible open={utilitasOpen || searching}>
                {utilitasItems.map((item) => (
                  <NavRow key={item.href} item={item} active={isActive(item.href)} onClose={onClose} pinned={pinned.includes(item.href)} onTogglePin={togglePin} labelClass={labelClass} showPin={!compact} compact={compact} />
                ))}
              </Collapsible>
            </div>
          )}

          {/* System section — bisa dilipat (item 26); saat mencari, isinya
              selalu tampil dan hanya yang cocok */}
          <div className="pt-3 mt-2 space-y-0.5">
            <GroupHeader label="System" open={systemOpen || searching} onToggle={toggleSystem} labelClass={labelClass} compact={compact} />

            <Collapsible open={systemOpen || searching}>
            {/* Media Providers accordion */}
            {!mediaHidden && (<>
            <button
              onClick={() => setMediaOpen((v) => !v)}
              title={MEDIA_PROVIDER_ITEM.label}
              className={cn(navRowClass(pathname.startsWith(MEDIA_PROVIDER_ITEM.href)), "w-full", compact && "justify-center px-0")}
              style={navRowStyle(MEDIA_PROVIDER_ITEM, pathname.startsWith(MEDIA_PROVIDER_ITEM.href))}
            >
              <SidebarIcon item={MEDIA_PROVIDER_ITEM} active={pathname.startsWith(MEDIA_PROVIDER_ITEM.href)} />
              <span className={cn("text-[13px] font-medium flex-1 text-left truncate", labelClass)}>{MEDIA_PROVIDER_ITEM.label}</span>
              <span className="material-symbols-outlined text-[14px] transition-transform" style={{ transform: mediaOpen ? "rotate(180deg)" : "rotate(0deg)" }}>
                expand_more
              </span>
            </button>
            {(mediaOpen || searching) && (
              <div className={cn("pl-4", compact && "pl-0")}>
                {visibleMediaKinds.map((kind) => (
                  <Link
                    key={kind.id}
                    href={`/dashboard/media-providers/${kind.id}`}
                    onClick={onClose}
                    title={kind.label}
                    className={cn(
                      "flex items-center gap-3 px-4 py-1 rounded-lg transition-all group",
                      compact && "justify-center px-0",
                      pathname.startsWith(`/dashboard/media-providers/${kind.id}`)
                        ? "bg-primary/10 text-primary"
                        : "text-text-muted hover:bg-surface-2 hover:text-text-main"
                    )}
                  >
                    <span className="material-symbols-outlined max-w-full overflow-hidden text-[16px]">{kind.icon}</span>
                    <span className={cn("text-sm truncate", labelClass)}>{kind.label}</span>
                  </Link>
                ))}
                {visibleWebItem && (
                <Link
                  key={COMBINED_WEB_ITEM.id}
                  href={COMBINED_WEB_ITEM.href}
                  onClick={onClose}
                  title={COMBINED_WEB_ITEM.label}
                  className={cn(
                    "flex items-center gap-3 px-4 py-1 rounded-lg transition-all group",
                      compact && "justify-center px-0",
                    pathname.startsWith(COMBINED_WEB_ITEM.href)
                      ? "bg-primary/10 text-primary"
                      : "text-text-muted hover:bg-surface-2 hover:text-text-main"
                  )}
                >
                  <span className="material-symbols-outlined max-w-full overflow-hidden text-[16px]">{COMBINED_WEB_ITEM.icon}</span>
                  <span className={cn("text-sm truncate", labelClass)}>{COMBINED_WEB_ITEM.label}</span>
                </Link>
                )}
              </div>
            )}
            </>)}

            {visibleSystemItems.map((item) => (
              <NavRow key={item.href} item={item} active={isActive(item.href)} onClose={onClose} pinned={pinned.includes(item.href)} onTogglePin={togglePin} labelClass={labelClass} showPin={!compact} compact={compact} />
            ))}

            {/* Debug items (inside System section, before Settings) */}
            {visibleDebugItems.map((item) => (
              <NavRow key={item.href} item={item} active={isActive(item.href)} onClose={onClose} pinned={pinned.includes(item.href)} onTogglePin={togglePin} labelClass={labelClass} showPin={!compact} compact={compact} />
            ))}

            {/* Settings */}
            {match(SETTINGS_ITEM.label) && (
              <NavRow item={SETTINGS_ITEM} active={isActive(SETTINGS_ITEM.href)} onClose={onClose} pinned={pinned.includes(SETTINGS_ITEM.href)} onTogglePin={togglePin} labelClass={labelClass} showPin={!compact} compact={compact} />
            )}
            </Collapsible>
          </div>
        </nav>

        {/* Fase 3: preset visibilitas sidebar (flag sidebarPresets) */}
        {presetsOn && !compact && (
          <div className="shrink-0 px-4 pb-2">
            <label className="mb-1 block text-[11px] font-medium text-text-muted" htmlFor="yur-sidebar-preset">
              Tampilan menu
            </label>
            <select
              id="yur-sidebar-preset"
              value={preset}
              onChange={(e) => setPreset(e.target.value)}
              className="w-full cursor-pointer rounded-[10px] border border-border bg-surface-2 px-2 py-1.5 text-[13px] text-text-main outline-none"
            >
              {SIDEBAR_PRESETS.map((p) => (
                <option key={p.id} value={p.id} title={p.hint}>{p.label}</option>
              ))}
            </select>
          </div>
        )}

        {/* Mode rapat (item 26) */}
        <div className={cn("shrink-0 px-4 pb-2", compact && "px-2")}>
          <button
            type="button"
            onClick={toggleCompact}
            title={compact ? "Kembali ke sidebar lebar" : "Mode rapat (ikon saja)"}
            aria-label={compact ? "Kembali ke sidebar lebar" : "Mode rapat"}
            aria-pressed={compact}
            className={cn("flex w-full cursor-pointer items-center gap-3 rounded-[10px] px-3 py-2 text-text-muted transition-colors hover:bg-surface-2 hover:text-text-main", compact && "justify-center px-0")}
          >
            <span className="material-symbols-outlined text-[20px]">{compact ? "left_panel_open" : "left_panel_close"}</span>
            <span className={cn("text-[13px] font-medium flex-1 text-left", labelClass)}>{compact ? "Mode lebar" : "Mode rapat"}</span>
          </button>
        </div>

        {/* Mascot — disembunyikan saat mode rapat (semua ukuran) */}
        <div className={cn("shrink-0 px-4 pb-4", compact && "hidden")}>
          <div className="flex items-center gap-3 rounded-xl border border-border-subtle bg-surface-2/60 p-3">
            <img
              src="/mascot.webp"
              alt="Maskot YurRouter"
              width={44}
              height={44}
              loading="lazy"
              decoding="async"
              className="size-11 rounded-full object-cover ring-2 ring-[#FFA8C5] shrink-0"
            />
            <div className="min-w-0">
              <p className="text-[13px] font-semibold text-text-main truncate">YurRouter</p>
              <p className="text-[11px] text-text-muted truncate">v{APP_CONFIG.version}</p>
            </div>
          </div>
        </div>
      </aside>


      {/* Update Confirmation Modal */}
      {showUpdateModal && (
      <ConfirmModal
        isOpen={showUpdateModal}
        onClose={() => setShowUpdateModal(false)}
        onConfirm={handleUpdate}
        title="Update YurRouter"
        message={`Show install command for v${updateInfo?.latestVersion || ""}? You can copy it and shutdown to install manually.`}
        confirmText="Show Command"
        cancelText="Cancel"
        variant="primary"
      />
      )}

      {/* Disconnected / Updating Overlay */}
      {(isDisconnected || isUpdating) && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-6">
          {isUpdating ? (
            <ManualUpdatePanel
              latestVersion={updateInfo?.latestVersion}
              installCmd={INSTALL_CMD}
              copied={copied}
              onCopyAndShutdown={handleCopyAndShutdown}
              onCancel={handleCancelUpdate}
              countdown={shutdownCountdown}
              isDisconnected={isDisconnected}
            />
          ) : (
            <div className="text-center p-8">
              <div className="flex items-center justify-center size-16 rounded-full bg-red-500/20 text-red-500 mx-auto mb-4">
                <span className="material-symbols-outlined text-[32px]">power_off</span>
              </div>
              <h2 className="text-xl font-semibold text-white mb-2">Server Disconnected</h2>
              <p className="text-text-muted mb-6">The proxy server has been stopped.</p>
              <Button variant="secondary" onClick={() => globalThis.location.reload()}>
                Reload Page
              </Button>
            </div>
          )}
        </div>
      )}
    </>
  );
}

Sidebar.propTypes = {
  onClose: PropTypes.func,
};

function ManualUpdatePanel({ latestVersion, installCmd, copied, onCopyAndShutdown, onCancel, countdown, isDisconnected }) {
  const isCountingDown = countdown > 0;
  return (
    <div className="w-full max-w-lg rounded-xl bg-neutral-900/95 border border-white/10 p-6 text-white">
      <div className="flex items-center gap-3 mb-4">
        <div className="flex items-center justify-center size-11 rounded-full bg-amber-500/20 text-amber-400">
          <span className="material-symbols-outlined text-[24px]">content_copy</span>
        </div>
        <div>
          <h2 className="text-lg font-semibold">Update YurRouter{latestVersion ? ` to v${latestVersion}` : ""}</h2>
          <p className="text-xs text-white/60">
            {isDisconnected
              ? "Server stopped. Paste the command into a terminal to install."
              : isCountingDown
                ? `Command copied. Server will stop in ${countdown}s...`
                : "Click the button below to copy the install command and shutdown."}
          </p>
        </div>
      </div>

      <p className="text-sm text-white/80 mb-2">Install command:</p>
      <div className="w-full px-3 py-2 rounded bg-white/5 mb-4">
        <code className="text-xs font-mono text-amber-400 break-all">{installCmd}</code>
      </div>

      <ol className="text-xs text-white/70 space-y-1 list-decimal list-inside mb-4">
        <li>Click <strong>Copy & Shutdown</strong> below.</li>
        <li>Paste the command into your terminal and press Enter.</li>
        <li>Run <code className="px-1 rounded bg-white/10 text-green-400">yurrouter</code> again after install.</li>
      </ol>

      {isDisconnected ? (
        <Button variant="secondary" fullWidth onClick={() => globalThis.location.reload()}>
          Reload Page
        </Button>
      ) : (
        <div className="flex gap-2">
          <Button variant="secondary" onClick={onCancel} disabled={isCountingDown}>
            Cancel
          </Button>
          <Button variant="primary" fullWidth onClick={onCopyAndShutdown} disabled={isCountingDown}>
            {copied ? "✓ Copied — shutting down..." : isCountingDown ? `Shutting down in ${countdown}s` : "Copy & Shutdown"}
          </Button>
        </div>
      )}
    </div>
  );
}

ManualUpdatePanel.propTypes = {
  latestVersion: PropTypes.string,
  installCmd: PropTypes.string.isRequired,
  copied: PropTypes.bool,
  onCopyAndShutdown: PropTypes.func.isRequired,
  onCancel: PropTypes.func.isRequired,
  countdown: PropTypes.number,
  isDisconnected: PropTypes.bool,
};
