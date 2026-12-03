import Link from "next/link";
import { DOCS_CONFIG, t } from "@/constants/docsConfig";
import YLogo from "./YLogo";

export default function DocsHero({ lang }) {
  return (
    <section className="bg-[#EFF4FF] border-b border-[#DCE6FF]">
      <div className="max-w-4xl mx-auto px-4 sm:px-6 py-10 sm:py-12">
        <YLogo className="h-14 w-14 mb-4" />
        <h1 className="text-4xl sm:text-5xl font-extrabold text-[#2F6BFF] leading-tight mb-3">
          {t(lang, "heroTitle")}
        </h1>
        <p className="text-lg sm:text-xl font-semibold text-gray-900 mb-2">
          {t(lang, "heroTagline")}
        </p>
        <p className="text-base sm:text-lg text-gray-600 mb-6 max-w-2xl">
          {t(lang, "heroIntro")}
        </p>
        <div className="flex flex-wrap gap-3">
          <Link
            href={`/${lang}/getting-started/quick-start`}
            className="px-5 py-2.5 bg-[#2F6BFF] text-white rounded-lg font-medium hover:bg-[#2456D6] transition-colors"
          >
            {t(lang, "heroCtaStart")}
          </Link>
          <Link
            href={`/${lang}/preview`}
            className="px-5 py-2.5 bg-white text-[#2F6BFF] border border-[#2F6BFF] rounded-lg font-medium hover:bg-[#EFF4FF] transition-colors"
          >
            {lang === "id" ? "Preview Dashboard" : "Dashboard Preview"}
          </Link>
          <Link
            href={DOCS_CONFIG.githubUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="px-5 py-2.5 bg-white text-gray-900 border border-gray-300 rounded-lg font-medium hover:bg-gray-50 transition-colors"
          >
            GitHub
          </Link>
        </div>
      </div>
    </section>
  );
}
