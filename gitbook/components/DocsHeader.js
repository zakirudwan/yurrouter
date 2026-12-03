"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { DOCS_CONFIG, t } from "@/constants/docsConfig";
import { DEFAULT_LANG } from "@/constants/languages";
import { ExternalLink, Menu, X } from "lucide-react";
import DocsSidebar from "./DocsSidebar";
import LanguageSwitcher from "./LanguageSwitcher";
import YLogo from "./YLogo";

export default function DocsHeader({ lang = DEFAULT_LANG }) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  useEffect(() => {
    if (!mobileMenuOpen) return undefined;
    document.body.style.overflow = "hidden";
    const onKey = (e) => { if (e.key === "Escape") setMobileMenuOpen(false); };
    document.addEventListener("keydown", onKey);
    return () => { document.body.style.overflow = ""; document.removeEventListener("keydown", onKey); };
  }, [mobileMenuOpen]);

  return (
    <>
      <header className="sticky top-0 z-50 w-full border-b border-[#E9E2D8] bg-white/85 backdrop-blur-xl shadow-[0_1px_2px_rgba(60,50,45,.04)]">
        {/* YurRouter 5-color brand strip */}
        <div className="flex h-1 w-full" aria-hidden="true">
          <div className="flex-1 bg-[#FFA8C5]" />
          <div className="flex-1 bg-[#C4B5FD]" />
          <div className="flex-1 bg-[#7ED3A6]" />
          <div className="flex-1 bg-[#FFB59E]" />
          <div className="flex-1 bg-[#FFD166]" />
        </div>
        <div className="mx-auto flex h-16 max-w-[1600px] items-center justify-between gap-2 px-3 sm:px-5">
          {/* Mobile menu button */}
          <button
            onClick={() => setMobileMenuOpen(true)}
            className="lg:hidden p-2 rounded-[10px] hover:bg-[#F4F4F5] transition-colors"
            aria-label="Open menu" aria-expanded={mobileMenuOpen}
          >
            <Menu className="w-6 h-6 text-gray-600" />
          </button>

          {/* Logo */}
          <Link href={`/${lang}`} className="flex items-center gap-2.5 font-bold text-lg sm:text-xl tracking-tight whitespace-nowrap text-[#172033] hover:opacity-80 transition-opacity">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-[10px] bg-[#2F6BFF] shadow-[0_2px_12px_-2px_rgba(47,107,255,.35)]"><img src={`${process.env.NEXT_PUBLIC_BASE_PATH || ""}/logo-y-white.svg`} alt="" className="size-6" /></span>
            <span>{DOCS_CONFIG.logo} <span className="text-[#2F6BFF]">Docs</span></span>
          </Link>

          {/* Right side */}
          <div className="flex items-center gap-2 sm:gap-3">
            <LanguageSwitcher currentLang={lang} />

            {/* Go to App */}
            <Link
              href={DOCS_CONFIG.appUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-2 px-3 sm:px-4 py-2 bg-[#2F6BFF] text-white rounded-[10px] font-semibold shadow-sm hover:bg-[#2457D6] active:scale-[.97] transition text-sm"
            >
              <span className="hidden sm:inline">{t(lang, "goToApp")}</span>
              <ExternalLink className="w-4 h-4" />
            </Link>
          </div>
        </div>
      </header>

      {/* Mobile menu */}
      {mobileMenuOpen && (
        <>
          <div
            className="mobile-menu-overlay lg:hidden"
            onClick={() => setMobileMenuOpen(false)}
          />
          
          <div className="mobile-menu-drawer lg:hidden">
            <div className="flex items-center justify-between p-4 border-b border-[#F1EAE0]">
              <span className="font-bold text-lg text-[#172033] flex items-center gap-2">
                <YLogo className="h-5 w-5 shrink-0" />
                <span>{DOCS_CONFIG.logo} <span className="text-[#2F6BFF]">Docs</span></span>
              </span>
              <button
                onClick={() => setMobileMenuOpen(false)}
                className="p-2 rounded-lg hover:bg-gray-100 transition-colors"
                aria-label="Close menu"
              >
                <X className="w-5 h-5 text-gray-600" />
              </button>
            </div>
            <DocsSidebar isMobile onClose={() => setMobileMenuOpen(false)} lang={lang} />
          </div>
        </>
      )}
    </>
  );
}
