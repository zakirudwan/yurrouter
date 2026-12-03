import Link from "next/link";
import { DOCS_CONFIG, t } from "@/constants/docsConfig";

export default function DocsHero({ lang }) {
  return (
    <section className="relative overflow-hidden border-b border-[#E9E2D8] bg-[linear-gradient(135deg,#EFF4FF_0%,#FDFAF6_58%,#FFF5F8_100%)]">
      <div className="relative max-w-[52rem] mx-auto px-5 sm:px-8 py-12 sm:py-16">
        <span className="mb-5 flex size-14 items-center justify-center rounded-2xl bg-[#2F6BFF] shadow-[0_8px_24px_-8px_rgba(47,107,255,.55)]"><img src={`${process.env.NEXT_PUBLIC_BASE_PATH || ""}/logo-y-white.svg`} alt="" className="size-9" /></span>
        <h1 className="text-4xl sm:text-5xl font-extrabold tracking-tight text-[#172033] leading-[1.08] mb-4">
          {t(lang, "heroTitle")}
        </h1>
        <p className="text-base sm:text-lg font-semibold text-[#2457D6] mb-3">
          {t(lang, "heroTagline")}
        </p>
        <p className="text-base sm:text-lg leading-relaxed text-[#5B6472] mb-7 max-w-2xl">
          {t(lang, "heroIntro")}
        </p>
        <div className="flex flex-wrap gap-3">
          <Link
            href={`/${lang}/getting-started/quick-start`}
            className="px-5 py-2.5 bg-[#2F6BFF] text-white rounded-[10px] font-semibold shadow-sm hover:bg-[#2457D6] active:scale-[.97] transition"
          >
            {t(lang, "heroCtaStart")}
          </Link>
          <Link
            href={`/${lang}/preview`}
            className="px-5 py-2.5 bg-white/80 text-[#2457D6] border border-[#B9CCFF] rounded-[10px] font-semibold hover:bg-[#EFF4FF] active:scale-[.97] transition"
          >
            {lang === "id" ? "Preview Dashboard" : "Dashboard Preview"}
          </Link>
          <Link
            href={DOCS_CONFIG.githubUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="px-5 py-2.5 bg-white/80 text-[#172033] border border-[#E9E2D8] rounded-[10px] font-semibold hover:bg-white active:scale-[.97] transition"
          >
            GitHub
          </Link>
        </div>
      </div>
    </section>
  );
}
