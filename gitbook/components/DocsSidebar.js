"use client";

import { useState, useEffect } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { getNavigation } from "@/constants/docsConfig";
import { DEFAULT_LANG } from "@/constants/languages";
import { ChevronDown, ChevronRight, BookOpen, Rocket, Terminal, Monitor, HelpCircle, MessageCircle, Layers, Plug, Cloud, Zap, Wallet, Gift, GitBranch, BarChart3, Code2, Sparkles, Server } from "lucide-react";

// Icons keyed by structural key (language-independent)
const SECTION_ICONS = {
  gettingStarted: Rocket,
  previewSection: Monitor,
  dashboardCore: Layers,
  dashboardUtilitas: Zap,
  dashboardSystem: Server,
  providers: Layers,
  features: Zap,
  integration: Plug,
  deployment: Cloud,
  help: HelpCircle
};

const ITEM_ICONS = {
  introduction: BookOpen,
  quickStart: Rocket,
  installation: Terminal,
  subscription: Sparkles,
  cheap: Wallet,
  free: Gift,
  smartRouting: GitBranch,
  combos: Layers,
  quotaTracking: BarChart3,
  claudeCode: Code2,
  codex: Code2,
  cursor: Code2,
  cline: Code2,
  roo: Code2,
  continue: Code2,
  otherTools: Plug,
  localhost: Monitor,
  cloud: Server,
  troubleshooting: HelpCircle,
  faq: MessageCircle
};

export default function DocsSidebar({ isMobile = false, onClose, lang = DEFAULT_LANG }) {
  const pathname = usePathname();
  const navigation = getNavigation(lang);
  const [openSections, setOpenSections] = useState(() => {
    const all = navigation.map((_, i) => i);
    if (typeof window === "undefined") return all;
    try {
      const saved = sessionStorage.getItem("sidebarOpen");
      return saved ? JSON.parse(saved) : all;
    } catch { return all; }
  });

  useEffect(() => {
    sessionStorage.setItem("sidebarOpen", JSON.stringify(openSections));
  }, [openSections]);

  const toggleSection = (index) => {
    setOpenSections(prev =>
      prev.includes(index)
        ? prev.filter(i => i !== index)
        : [...prev, index]
    );
  };

  const buildHref = (slug) => (slug ? `/${lang}/${slug}` : `/${lang}`);
  const isActive = (slug) => pathname?.replace(/\/$/, "") === buildHref(slug).replace(/\/$/, "");

  const handleLinkClick = () => {
    if (isMobile && onClose) onClose();
  };

  return (
    <aside className={`${isMobile ? 'w-full' : 'w-72'} border-r border-[#E9E2D8] bg-[#FFFCF7] ${isMobile ? 'h-full' : 'h-[calc(100dvh-69px)] sticky top-[69px]'} overflow-y-auto`}>
      <nav className="p-4 space-y-6">
        {navigation.map((section, sectionIndex) => {
          const SectionIcon = SECTION_ICONS[section.key] || BookOpen;

          return (
            <div key={section.key}>
              <button
                onClick={() => toggleSection(sectionIndex)}
                className="flex items-center justify-between w-full px-2 text-xs font-bold uppercase tracking-wider text-[#8A93A3] mb-2 hover:text-[#2457D6] transition-colors"
              >
                <span className="flex items-center gap-2">
                  <SectionIcon className="w-4 h-4" />
                  {section.title}
                </span>
                {openSections.includes(sectionIndex) ? (
                  <ChevronDown className="w-4 h-4" />
                ) : (
                  <ChevronRight className="w-4 h-4" />
                )}
              </button>

              {openSections.includes(sectionIndex) && (
                <ul className="space-y-1">
                  {section.items.map((item) => {
                    const ItemIcon = ITEM_ICONS[item.key] || BookOpen;

                    return (
                      <li key={item.key}>
                        <Link
                          href={buildHref(item.slug)}
                          onClick={handleLinkClick}
                          className={`flex items-center gap-2.5 px-3 py-2 text-sm rounded-[10px] transition-colors ${
                            isActive(item.slug)
                              ? "bg-[#EFF4FF] text-[#2457D6] font-semibold shadow-[inset_0_0_0_1px_#DCE6FF]"
                              : "text-[#5B6472] hover:bg-white hover:text-[#172033]"
                          }`}
                        >
                          <ItemIcon className="w-4 h-4" />
                          {item.title}
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          );
        })}
      </nav>
    </aside>
  );
}
