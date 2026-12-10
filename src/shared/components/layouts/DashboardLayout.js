"use client";

import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";
import { useNotificationStore } from "@/store/notificationStore";
import { useSidebarStore } from "@/store/sidebarStore";
import Sidebar from "../Sidebar";
import Header from "../Header";
import Ribbon5 from "../Ribbon5";

// Fase A (item 26): Command Palette di-load malas + baru di-render saat
// dibuka — tidak ada di bundle awal.
const CommandPalette = dynamic(() => import("../CommandPalette"), { ssr: false });
// Batch D performa: wizard onboarding render null sampai fetch status
// selesai (dan hilang permanen setelah setup lengkap/ditutup), jadi
// tidak perlu ikut bundle awal setiap rute dashboard.
const OnboardingWizard = dynamic(() => import("../OnboardingWizard"), { ssr: false });

function getToastStyle(type) {
  if (type === "success") {
    return {
      wrapper: "border-green-500/30 bg-green-500/10 text-green-600 dark:text-green-400",
      icon: "check_circle",
    };
  }
  if (type === "error") {
    return {
      wrapper: "border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-400",
      icon: "error",
    };
  }
  if (type === "warning") {
    return {
      wrapper: "border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400",
      icon: "warning",
    };
  }
  return {
    wrapper: "border-blue-500/30 bg-blue-500/10 text-blue-600 dark:text-blue-400",
    icon: "info",
  };
}

export default function DashboardLayout({ children }) {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const pathname = usePathname();
  const notifications = useNotificationStore((state) => state.notifications);
  const removeNotification = useNotificationStore((state) => state.removeNotification);
  const paletteOpen = useSidebarStore((s) => s.paletteOpen);
  const togglePalette = useSidebarStore((s) => s.togglePalette);
  const setPaletteOpen = useSidebarStore((s) => s.setPaletteOpen);

  // Fase A (item 26): Ctrl+K / Cmd+K membuka palette; Esc menutup.
  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        togglePalette();
      } else if (e.key === "Escape") {
        setPaletteOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [togglePalette, setPaletteOpen]);

  // NOTE (perf, 1 Des 2026): dulu layout ini mem-preload UsageStats +
  // 3 chart berat (UsageChart, ProviderBarChart, TopModelsChart) saat
  // browser idle / 2,5 dtk setelah tiap halaman dibuka. Di HP itu malah
  // bikin semua halaman terasa ngeleg — CPU HP dipakai download + parse
  // chart padahal user belum tentu buka halaman Usage. Chart dimuat
  // on-demand saat halaman Usage dibuka (sekali, ~1 dtk) — jauh lebih ringan.

  return (
    <div className="flex h-dvh w-full overflow-hidden bg-bg">
      <div className="fixed top-4 right-4 z-[80] flex w-[min(92vw,380px)] flex-col gap-2">
        {notifications.map((n) => {
          const style = getToastStyle(n.type);
          return (
            <div
              key={n.id}
              className={`rounded-lg border px-3 py-2 shadow-lg backdrop-blur-sm ${style.wrapper}`}
            >
              <div className="flex items-start gap-2">
                <span className="material-symbols-outlined text-[18px] leading-5">{style.icon}</span>
                <div className="min-w-0 flex-1">
                  {n.title ? <p className="text-xs font-semibold mb-0.5">{n.title}</p> : null}
                  <p className="text-xs whitespace-pre-wrap break-words">{n.message}</p>
                </div>
                {n.dismissible ? (
                  <button
                    type="button"
                    onClick={() => removeNotification(n.id)}
                    className="text-current/70 hover:text-current"
                    aria-label="Dismiss notification"
                  >
                    <span className="material-symbols-outlined text-[16px]">close</span>
                  </button>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
      {/* Command Palette (item 26) — hanya di-render saat dibuka */}
      {paletteOpen && <CommandPalette />}

      {/* Mobile sidebar overlay */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/20 lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Sidebar - Desktop */}
      <div className="hidden lg:flex">
        <Sidebar />
      </div>

      {/* Sidebar - Mobile */}
      <div
        inert={!sidebarOpen}
        aria-hidden={!sidebarOpen}
        className={`fixed inset-y-0 left-0 z-50 transform lg:hidden transition-[transform,visibility] duration-300 ease-in-out ${
          sidebarOpen ? "translate-x-0 visible" : "-translate-x-full invisible"
        }`}
      >
        <Sidebar onClose={() => setSidebarOpen(false)} />
      </div>

      {/* Main content */}
      <main className="flex flex-col flex-1 h-full min-w-0 relative transition-colors duration-300 isolate">
        {/* Five-color ribbon at the top edge of the dashboard */}
        <Ribbon5 />
        {/* Faint grid background */}
        <div className="landing-grid absolute inset-0 pointer-events-none -z-10" aria-hidden="true" />
        <Header key={pathname} onMenuClick={() => setSidebarOpen(true)} />
        <div className={`flex-1 overflow-y-auto custom-scrollbar ${pathname === "/dashboard/basic-chat" ? "" : "p-4 sm:p-6 lg:p-10"} ${pathname === "/dashboard/basic-chat" ? "flex flex-col overflow-hidden" : ""}`}>
          <div className={`${pathname === "/dashboard/basic-chat" ? "flex-1 w-full h-full flex flex-col" : "max-w-7xl mx-auto"}`}><OnboardingWizard />{children}</div>
        </div>
      </main>
    </div>
  );
}
