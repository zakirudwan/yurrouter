import DocsHeader from "@/components/DocsHeader";
import DashboardPreview from "@/components/DashboardPreview";
import { LANG_CODES, isValidLang } from "@/constants/languages";
import { notFound } from "next/navigation";

export const dynamicParams = false;

export async function generateStaticParams() {
  return LANG_CODES.map((lang) => ({ lang }));
}

// Lapis (a): preview clone dashboard. Sengaja di luar DocsLayout
// (tanpa sidebar docs/TOC) supaya clone-nya selebar dashboard asli.
export default async function PreviewPage({ params }) {
  const { lang } = await params;
  if (!isValidLang(lang)) notFound();
  return (
    <div className="min-h-screen flex flex-col bg-[#FDFAF6]">
      <DocsHeader lang={lang} />
      <main className="flex-1">
        <DashboardPreview lang={lang} />
      </main>
    </div>
  );
}
