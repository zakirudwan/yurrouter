"use client";

import { MarkdownRenderer } from "@/utils/markdown";

export default function DocsContent({ content, hero }) {
  return (
    <main className="flex-1 min-w-0 overflow-x-hidden overflow-y-auto">
      {hero}
      <article className="max-w-4xl mx-auto px-4 sm:px-6 py-8">
        <MarkdownRenderer content={content} />
      </article>
    </main>
  );
}
