"use client";

import { MarkdownRenderer } from "@/utils/markdown";

export default function DocsContent({ content, hero }) {
  return (
    <main className="flex-1 min-w-0 overflow-x-hidden overflow-y-auto">
      {hero}
      <article className="max-w-[52rem] mx-auto px-5 sm:px-8 py-9 sm:py-12">
        <MarkdownRenderer content={content} />
      </article>
    </main>
  );
}
