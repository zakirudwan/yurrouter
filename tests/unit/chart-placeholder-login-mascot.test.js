/**
 * QA perf: placeholder chart lazy + maskot login eager.
 *
 * Chart di-load malas via next/dynamic (recharts/@xyflow keluar dari
 * bundle awal). Tanpa `loading`, area chart kosong 0px sampai chunk
 * tiba lalu melonjak ke tinggi penuh (CLS, layout bergeser di HP).
 * Setiap dynamic chart wajib punya placeholder setinggi hasil akhir.
 *
 * Maskot login adalah gambar hero di atas fold (elemen visual terbesar
 * halaman login): loading="lazy" menunda LCP. Wajib eager +
 * fetchPriority="high". Maskot lain (sidebar/kombo/docs) tetap lazy.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const read = (...parts) => readFileSync(join(ROOT, ...parts), "utf8");

// Semua pemanggilan dynamic(...) untuk chart di satu file sumber.
function dynamicChartCalls(source) {
  return [...source.matchAll(/dynamic\(\(\) => import\("([^"]*(?:Chart|Topology)[^"]*)"\)([\s\S]*?)\)\s*;/g)]
    .map((match) => ({ target: match[1], options: match[2] }));
}

describe("placeholder chart lazy (next/dynamic)", () => {
  it("setiap dynamic chart UsageStats punya loading placeholder", () => {
    const calls = dynamicChartCalls(read("src", "shared", "components", "UsageStats.js"));
    expect(calls.map((c) => c.target.split("/").pop()).sort()).toEqual([
      "HourlyTrafficChart",
      "ProviderBarChart",
      "ProviderTopology",
      "TopModelsChart",
      "UsageChart",
    ]);
    for (const call of calls) {
      expect(call.options, `${call.target} tanpa placeholder`).toContain("loading:");
    }
  });

  it("dynamic PxpipeChart punya loading placeholder setinggi chart (220px)", () => {
    const calls = dynamicChartCalls(
      read("src", "app", "(dashboard)", "dashboard", "pxpipe", "PxpipeClient.js"),
    );
    expect(calls).toHaveLength(1);
    expect(calls[0].options).toContain("loading:");
    expect(calls[0].options).toContain("220");
  });
});

describe("maskot login eager", () => {
  it("img maskot login eager + fetchPriority high, bukan lazy", () => {
    const login = read("src", "app", "login", "page.js");
    const img = login.match(/<img[\s\S]*?src="\/mascot\.webp"[\s\S]*?\/>/)?.[0];
    expect(img, "img maskot login tidak ditemukan").toBeTruthy();
    expect(img).toContain('loading="eager"');
    expect(img).toContain('fetchPriority="high"');
    expect(img).not.toContain('loading="lazy"');
  });
});
