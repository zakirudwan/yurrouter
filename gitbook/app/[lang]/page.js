import DocsLayout from "@/components/DocsLayout";
import DocsContent from "@/components/DocsContent";
import DocsHero from "@/components/DocsHero";
import { extractHeadings } from "@/utils/markdown";
import { loadContent } from "@/lib/content";
import { LANG_CODES, isValidLang } from "@/constants/languages";
import { notFound } from "next/navigation";

export const dynamicParams = false;

export async function generateStaticParams() {
  return LANG_CODES.map(lang => ({ lang }));
}

export default async function LangHomePage({ params }) {
  const { lang } = await params;
  if (!isValidLang(lang)) notFound();

  const content = loadContent(lang, "index") || "# YurRouter Documentation\n\nContent coming soon...";
  const headings = extractHeadings(content);

  return (
    <DocsLayout headings={headings} lang={lang}>
      <DocsContent content={content} hero={<DocsHero lang={lang} />} />
    </DocsLayout>
  );
}
