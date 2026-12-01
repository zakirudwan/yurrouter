"use client";

import { useState, useEffect } from "react";
import PropTypes from "prop-types";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/shared/utils/cn";
import { APP_CONFIG, UPDATER_CONFIG } from "@/shared/constants/config";
import { MEDIA_PROVIDER_KINDS } from "@/shared/constants/providerMeta";
import { navColor, withAlpha } from "@/shared/constants/sweetTheme";
import {
  NAV_ITEMS as navItems,
  SYSTEM_ITEMS as systemItems,
  DEBUG_ITEMS as debugItems,
  COMBINED_WEB_ITEM,
  VISIBLE_MEDIA_KINDS,
} from "@/shared/constants/navigation";
import { useSidebarStore } from "@/store/sidebarStore";
import { useCopyToClipboard } from "@/shared/hooks/useCopyToClipboard";
import useSettingsStore from "@/store/settingsStore";
import Button from "./Button";
import { ConfirmModal } from "./Modal";

// Daftar menu dipindah ke src/shared/constants/navigation.js (Fase A
// item 26) — dipakai Sidebar + Command Palette dari satu sumber.

// Fase A (item 2) — chip ikon berwarna per item (palet manis).
// Aktif: chip warna solid + ikon putih, baris tint warna item.
// Non-aktif: chip tint 14% + ikon berwarna, label redup.
function SidebarIcon({ icon, href, active, size = 18 }) {
  const color = navColor(href);
  return (
    <span
      className="flex size-7 shrink-0 items-center justify-center rounded-lg transition-colors"
      style={active ? { backgroundColor: color, color: "#fff" } : { backgroundColor: withAlpha(color, 0.14), color }}
    >
      <span className={cn("material-symbols-outlined", active && "fill-1")} style={{ fontSize: size }}>
        {icon}
      </span>
    </span>
  );
}

SidebarIcon.propTypes = {
  icon: PropTypes.string.isRequired,
  href: PropTypes.string.isRequired,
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

function navRowStyle(href, active) {
  return active ? { backgroundColor: withAlpha(navColor(href), 0.1) } : undefined;
}

// Baris nav + tombol semat (item 26). Pin di LUAR Link (tombol di dalam
// <a> tidak valid). Tombol pin muncul saat hover; item yang disematkan
// selalu menampilkan pin terisi supaya bisa dilepas.
function NavRow({ item, active, onClose, pinned, onTogglePin, labelClass, showPin }) {
  return (
    <div className="group relative flex items-center">
      <Link
        href={item.href}
        onClick={onClose}
        title={item.label}
        className={cn(navRowClass(active), "min-w-0 flex-1")}
        style={navRowStyle(item.href, active)}
      >
        <SidebarIcon icon={item.icon} href={item.href} active={active} />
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
            pinned ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus:opacity-100"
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
  }).isRequired,
  active: PropTypes.bool,
  onClose: PropTypes.func,
  pinned: PropTypes.bool,
  onTogglePin: PropTypes.func,
  labelClass: PropTypes.string,
  showPin: PropTypes.bool,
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

  useEffect(() => {
    useSettingsStore.getState().fetchSettings().then((data) => {
      if (data?.enableTranslator) setEnableTranslator(true);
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
  const [searchQuery, setSearchQuery] = useState("");
  const [systemOpen, setSystemOpen] = useState(true);
  const q = searchQuery.trim().toLowerCase();
  const searching = q.length > 0;
  const match = (label) => !searching || String(label || "").toLowerCase().includes(q);
  const visibleNavItems = navItems.filter((it) => match(it.label));
  const visibleSystemItems = systemItems.filter((it) => match(it.label));
  const visibleDebugItems = debugItems.filter((it) => it.href !== "/dashboard/translator" || enableTranslator).filter((it) => match(it.label));
  const visibleMediaKinds = MEDIA_PROVIDER_KINDS.filter((k) => VISIBLE_MEDIA_KINDS.includes(k.id) && match(k.label));
  const visibleWebItem = match(COMBINED_WEB_ITEM.label);
  const pinnedItems = navItems.filter((it) => pinned.includes(it.href));
  // Item yang disematkan pindah ke seksi "Disematkan" (tidak digandakan di
  // daftar utama); saat mencari, semua yang cocok tetap tampil.
  const mainNavItems = searching ? visibleNavItems : visibleNavItems.filter((it) => !pinned.includes(it.href));
  const hasSearchResults = visibleNavItems.length > 0 || visibleSystemItems.length > 0 || visibleDebugItems.length > 0 || visibleMediaKinds.length > 0 || visibleWebItem;
  // Label disembunyikan HANYA di desktop saat mode rapat (lg:hidden) —
  // drawer mobile tetap menampilkan label.
  const labelClass = compact ? "lg:hidden" : "";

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
      <aside className={cn("flex w-72 flex-col border-r border-border-subtle bg-vibrancy backdrop-blur-xl transition-all duration-300 min-h-full", compact && "lg:w-[4.5rem]")}>
        {/* Traffic lights */}
        <div className="flex items-center gap-2 px-6 pt-5 pb-2">
          <div className="w-3 h-3 rounded-full bg-[#FF5F56]" />
          <div className="w-3 h-3 rounded-full bg-[#FFBD2E]" />
          <div className="w-3 h-3 rounded-full bg-[#27C93F]" />
        </div>

        {/* Logo */}
        <div className="px-6 py-4 flex flex-col gap-2">
          <Link href="/dashboard" className="flex items-center gap-3">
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
          {updateInfo && (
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
        <nav className="flex-1 px-4 py-2 space-y-0.5 overflow-y-auto custom-scrollbar">
          {/* Cari menu (item 26) — di mode rapat desktop jadi tombol kaca pembesar */}
          <div className={cn("pb-2", compact && "lg:hidden")}>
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
          <div className={cn("pb-2", compact ? "hidden lg:block" : "hidden")}>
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
                <NavRow key={item.href} item={item} active={isActive(item.href)} onClose={onClose} pinned onTogglePin={togglePin} labelClass={labelClass} showPin={!compact} />
              ))}
            </div>
          )}

          {mainNavItems.map((item) => (
            <NavRow key={item.href} item={item} active={isActive(item.href)} onClose={onClose} pinned={pinned.includes(item.href)} onTogglePin={togglePin} labelClass={labelClass} showPin={!compact} />
          ))}

          {/* System section — bisa dilipat (item 26); saat mencari, isinya
              selalu tampil dan hanya yang cocok */}
          <div className="pt-3 mt-2 space-y-0.5">
            <button
              type="button"
              onClick={() => setSystemOpen((v) => !v)}
              aria-expanded={systemOpen}
              className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-4 py-1.5 text-left text-xs font-semibold uppercase tracking-wider text-text-muted/60 hover:text-text-muted"
            >
              <span className={cn("flex-1", labelClass)}>System</span>
              <span className="material-symbols-outlined text-[14px] transition-transform" style={{ transform: systemOpen ? "rotate(180deg)" : "rotate(0deg)" }}>
                expand_more
              </span>
            </button>

            {(systemOpen || searching) && (
              <>
            {/* Media Providers accordion */}
            <button
              onClick={() => setMediaOpen((v) => !v)}
              className={cn(navRowClass(pathname.startsWith("/dashboard/media-providers")), "w-full")}
              style={navRowStyle("/dashboard/media-providers", pathname.startsWith("/dashboard/media-providers"))}
            >
              <SidebarIcon icon="perm_media" href="/dashboard/media-providers" active={pathname.startsWith("/dashboard/media-providers")} />
              <span className={cn("text-[13px] font-medium flex-1 text-left truncate", labelClass)}>Media Providers</span>
              <span className="material-symbols-outlined text-[14px] transition-transform" style={{ transform: mediaOpen ? "rotate(180deg)" : "rotate(0deg)" }}>
                expand_more
              </span>
            </button>
            {(mediaOpen || searching) && (
              <div className="pl-4">
                {visibleMediaKinds.map((kind) => (
                  <Link
                    key={kind.id}
                    href={`/dashboard/media-providers/${kind.id}`}
                    onClick={onClose}
                    title={kind.label}
                    className={cn(
                      "flex items-center gap-3 px-4 py-1 rounded-lg transition-all group",
                      pathname.startsWith(`/dashboard/media-providers/${kind.id}`)
                        ? "bg-primary/10 text-primary"
                        : "text-text-muted hover:bg-surface-2 hover:text-text-main"
                    )}
                  >
                    <span className="material-symbols-outlined text-[16px]">{kind.icon}</span>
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
                    pathname.startsWith(COMBINED_WEB_ITEM.href)
                      ? "bg-primary/10 text-primary"
                      : "text-text-muted hover:bg-surface-2 hover:text-text-main"
                  )}
                >
                  <span className="material-symbols-outlined text-[16px]">{COMBINED_WEB_ITEM.icon}</span>
                  <span className={cn("text-sm truncate", labelClass)}>{COMBINED_WEB_ITEM.label}</span>
                </Link>
                )}
              </div>
            )}

            {visibleSystemItems.map((item) => (
              <NavRow key={item.href} item={item} active={isActive(item.href)} onClose={onClose} pinned={pinned.includes(item.href)} onTogglePin={togglePin} labelClass={labelClass} showPin={!compact} />
            ))}

            {/* Debug items (inside System section, before Settings) */}
            {visibleDebugItems.map((item) => (
              <NavRow key={item.href} item={item} active={isActive(item.href)} onClose={onClose} pinned={pinned.includes(item.href)} onTogglePin={togglePin} labelClass={labelClass} showPin={!compact} />
            ))}

            {/* Settings */}
            {match("Settings") && (
              <NavRow item={{ href: "/dashboard/profile", label: "Settings", icon: "settings" }} active={isActive("/dashboard/profile")} onClose={onClose} pinned={pinned.includes("/dashboard/profile")} onTogglePin={togglePin} labelClass={labelClass} showPin={!compact} />
            )}
              </>
            )}
          </div>
        </nav>

        {/* Mode rapat (item 26) */}
        <div className="px-4 pb-2">
          <button
            type="button"
            onClick={toggleCompact}
            title={compact ? "Kembali ke sidebar lebar" : "Mode rapat (ikon saja)"}
            aria-label={compact ? "Kembali ke sidebar lebar" : "Mode rapat"}
            aria-pressed={compact}
            className="flex w-full cursor-pointer items-center gap-3 rounded-[10px] px-3 py-2 text-text-muted transition-colors hover:bg-surface-2 hover:text-text-main"
          >
            <span className="material-symbols-outlined text-[20px]">{compact ? "left_panel_open" : "left_panel_close"}</span>
            <span className={cn("text-[13px] font-medium flex-1 text-left", labelClass)}>{compact ? "Mode lebar" : "Mode rapat"}</span>
          </button>
        </div>

        {/* Mascot — disembunyikan di desktop saat mode rapat */}
        <div className={cn("px-4 pb-4", compact && "lg:hidden")}>
          <div className="flex items-center gap-3 rounded-xl border border-border-subtle bg-surface-2/60 p-3">
            <img
              src="/mascot.png"
              alt="Maskot YurRouter"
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
