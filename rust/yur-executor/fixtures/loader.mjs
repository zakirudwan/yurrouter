// Resolve Next.js path aliases (@/ -> src/, open-sse/ -> open-sse/) so the
// live JS executors can be imported by plain node, same aliases as
// tests/vitest.config.js. Used only by generate.mjs.
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

export async function resolve(specifier, context, nextResolve) {
  let rel = null;
  if (specifier.startsWith("@/")) rel = join(ROOT, "src", specifier.slice(2));
  else if (specifier.startsWith("open-sse/")) rel = join(ROOT, "open-sse", specifier.slice(9));
  else if (specifier === "open-sse") rel = join(ROOT, "open-sse", "index.js");
  if (rel) {
    for (const cand of [rel, `${rel}.js`, `${rel}.mjs`, join(rel, "index.js")]) {
      if (existsSync(cand)) return { url: pathToFileURL(cand).href, shortCircuit: true };
    }
  }
  return nextResolve(specifier, context);
}
