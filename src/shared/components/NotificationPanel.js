"use client";

// Panel notifikasi lonceng header (item 10). Datanya dari
// useInboxNotificationStore (server Scan + push lokal item 16/alert).
// Lonceng TIDAK lagi menavigasi ke /dashboard/scan — tautan ke Scan ada
// di footer panel ini.

import Link from "next/link";
import PropTypes from "prop-types";
import { cn } from "@/shared/utils/cn";
import { useInboxNotificationStore } from "@/store/notificationStore";

const KIND_STYLE = {
  recovered: { icon: "check_circle", className: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400" },
  masking: { icon: "visibility_off", className: "bg-amber-500/15 text-amber-600 dark:text-amber-400" },
  combo_troubled: { icon: "warning", className: "bg-red-500/15 text-red-600 dark:text-red-400" },
  success: { icon: "check_circle", className: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400" },
  error: { icon: "error", className: "bg-red-500/15 text-red-600 dark:text-red-400" },
  warning: { icon: "warning", className: "bg-amber-500/15 text-amber-600 dark:text-amber-400" },
};

function kindStyle(kind) {
  return KIND_STYLE[kind] || { icon: "notifications", className: "bg-brand-500/15 text-brand-500" };
}

function relativeTime(iso) {
  if (!iso) return "";
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - then) / 1000));
  if (diffSec < 60) return "baru saja";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} mnt lalu`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} jam lalu`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 7) return `${diffDay} hari lalu`;
  return new Date(iso).toLocaleDateString("id-ID", { day: "numeric", month: "short" });
}

export default function NotificationPanel({ onClose }) {
  const items = useInboxNotificationStore((s) => s.items);
  const unreadCount = useInboxNotificationStore((s) => s.unreadCount);
  const loading = useInboxNotificationStore((s) => s.loading);
  const markRead = useInboxNotificationStore((s) => s.markRead);
  const markAllRead = useInboxNotificationStore((s) => s.markAllRead);
  const clear = useInboxNotificationStore((s) => s.clear);

  return (
    <div
      role="dialog"
      aria-label="Notifikasi"
      // HP: panel fixed selebar viewport dikurangi margin (inset-x-3) —
      // dulu absolute right-0 menempel ke lonceng yang TIDAK di tepi kanan
      // (masih ada ThemeToggle/bahasa/menu sesudahnya), jadi panel
      // 92vw menjorok keluar layar kiri dan kepotong. sm ke atas cukup
      // lebar untuk absolute menempel lonceng seperti semula.
      className="fixed inset-x-3 top-[4.5rem] z-50 flex max-h-[min(70dvh,520px)] max-w-[calc(100vw-1.5rem)] origin-top-right flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-xl motion-safe:animate-[yr-panel-in_160ms_ease-out] sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-2 sm:w-[min(92vw,360px)]"
    >
      <style>{`@keyframes yr-panel-in{from{opacity:0;transform:translateY(-4px) scale(.98)}to{opacity:1;transform:none}}`}</style>

      {/* Kepala panel */}
      <div className="flex items-center gap-2 border-b border-border-subtle px-4 py-3">
        <h2 className="flex-1 text-sm font-semibold text-text-main">Notifikasi</h2>
        {unreadCount > 0 && (
          <span className="rounded-full bg-red-500 px-2 py-0.5 text-[10px] font-bold text-white">
            {unreadCount > 99 ? "99+" : unreadCount} baru
          </span>
        )}
        {items.length > 0 && (
          <>
            <button
              type="button"
              onClick={markAllRead}
              title="Tandai semua dibaca"
              aria-label="Tandai semua dibaca"
              className="cursor-pointer rounded-md p-1.5 text-text-muted transition-colors hover:bg-surface-2 hover:text-text-main"
            >
              <span className="material-symbols-outlined text-[18px]">done_all</span>
            </button>
            <button
              type="button"
              onClick={clear}
              title="Bersihkan semua"
              aria-label="Bersihkan semua notifikasi"
              className="cursor-pointer rounded-md p-1.5 text-text-muted transition-colors hover:bg-surface-2 hover:text-text-main"
            >
              <span className="material-symbols-outlined text-[18px]">delete_sweep</span>
            </button>
          </>
        )}
      </div>

      {/* Daftar */}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain custom-scrollbar">
        {items.length === 0 ? (
          <div className="flex flex-col items-center gap-2 px-4 py-10 text-center">
            <span className="material-symbols-outlined text-[32px] text-text-muted/50">notifications_off</span>
            <p className="text-sm font-medium text-text-main">Tidak ada notifikasi</p>
            <p className="text-xs text-text-muted">
              {loading ? "Memuat…" : "Kesehatan model dan hasil uji akan muncul di sini."}
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-border-subtle">
            {items.map((n) => {
              const style = kindStyle(n.kind);
              const body = (
                <>
                  <span className={cn("flex size-8 shrink-0 items-center justify-center rounded-lg", style.className)}>
                    <span className="material-symbols-outlined text-[18px]">{style.icon}</span>
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className={cn("block truncate text-[13px] text-text-main", n.read ? "font-normal" : "font-semibold")}>
                      {n.title}
                    </span>
                    {n.message ? (
                      <span className="mt-0.5 block text-xs leading-snug text-text-muted">{n.message}</span>
                    ) : null}
                    <span className="mt-1 block text-[11px] text-text-muted/70">{relativeTime(n.createdAt)}</span>
                  </span>
                  {!n.read && <span className="mt-1.5 size-2 shrink-0 rounded-full bg-red-500" aria-label="Belum dibaca" />}
                </>
              );
              const rowClass = cn(
                "flex w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-surface-2",
                !n.read && "bg-brand-500/[0.04]"
              );
              return (
                <li key={n.id}>
                  {n.href ? (
                    <Link
                      href={n.href}
                      className={rowClass}
                      onClick={() => { markRead(n.id); onClose?.(); }}
                    >
                      {body}
                    </Link>
                  ) : (
                    <button type="button" className={cn(rowClass, "cursor-pointer")} onClick={() => markRead(n.id)}>
                      {body}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* Footer: tautan ke Scan (dulu lonceng langsung ke sini) */}
      <Link
        href="/dashboard/scan"
        onClick={onClose}
        className="flex items-center justify-center gap-1.5 border-t border-border-subtle px-4 py-3 text-[13px] font-medium text-brand-500 transition-colors hover:bg-surface-2"
      >
        Buka Scan
        <span className="material-symbols-outlined text-[16px]">open_in_new</span>
      </Link>
    </div>
  );
}

NotificationPanel.propTypes = {
  onClose: PropTypes.func,
};
