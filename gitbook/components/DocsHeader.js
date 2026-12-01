"use client";

import { useState } from "react";
import Link from "next/link";
import { DOCS_CONFIG, t } from "@/constants/docsConfig";
import { DEFAULT_LANG } from "@/constants/languages";
import { ExternalLink, Menu, X } from "lucide-react";
import DocsSidebar from "./DocsSidebar";
import LanguageSwitcher from "./LanguageSwitcher";

// YurRouter Y mark (blue #2F6BFF) — same shape as the app logo.
function YLogo({ className = "h-7 w-7" }) {
  return (
    <svg viewBox="0 0 64 64" fill="none" className={className} aria-hidden="true">
      <path d="M15 15 L32 33" stroke="#2F6BFF" strokeWidth="7" strokeLinecap="round" />
      <path d="M49 15 L32 33" stroke="#2F6BFF" strokeWidth="7" strokeLinecap="round" />
      <path d="M32 33 L32 49" stroke="#2F6BFF" strokeWidth="7" strokeLinecap="round" />
      <circle cx="15" cy="15" r="6" fill="#2F6BFF" />
      <circle cx="49" cy="15" r="6" fill="#2F6BFF" />
      <circle cx="32" cy="49" r="6" fill="#2F6BFF" />
      <circle cx="32" cy="33" r="4.6" fill="#2F6BFF" />
    </svg>
  );
}

export default function DocsHeader({ lang = DEFAULT_LANG }) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  return (
    <>
      <header className="sticky top-0 z-50 w-full border-b bg-white/80 backdrop-blur-sm border-gray-200">
        {/* YurRouter 5-color brand strip */}
        <div className="flex h-1 w-full" aria-hidden="true">
          <div className="flex-1 bg-[#FFA8C5]" />
          <div className="flex-1 bg-[#C4B5FD]" />
          <div className="flex-1 bg-[#7ED3A6]" />
          <div className="flex-1 bg-[#FFB59E]" />
          <div className="flex-1 bg-[#FFD166]" />
        </div>
        <div className=" mx-auto px-4 h-16 flex items-center justify-between">
          {/* Mobile menu button */}
          <button
            onClick={() => setMobileMenuOpen(true)}
            className="lg:hidden p-2 rounded-lg hover:bg-gray-100 transition-colors"
            aria-label="Open menu"
          >
            <Menu className="w-6 h-6 text-gray-600" />
          </button>

          {/* Logo */}
          <Link href={`/${lang}`} className="flex items-center gap-2 font-bold text-2xl text-black hover:opacity-80 transition-opacity">
            <YLogo className="h-7 w-7 shrink-0" />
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
              className="flex items-center gap-2 px-3 sm:px-4 py-2 bg-[#2F6BFF] text-white rounded-lg font-medium hover:bg-[#2456D6] transition-colors text-sm"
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
            <div className="flex items-center justify-between p-4 border-b border-gray-200">
              <span className="font-bold text-lg text-black flex items-center gap-2">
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
