// Item 11 (Grid 2x2 Usage) + item 13 (Routing disederhanakan).
// Mengunci kontrak tampilannya di level sumber: grid benar-benar 2 kolom
// di HP (bukan lg: saja), Default tidak berubah, dan pengaturan lanjutan
// Routing dilipat secara default tanpa menghilangkan field config.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf-8");
const overview = read("../../src/app/(dashboard)/dashboard/usage/components/OverviewCards.js");
const usageStats = read("../../src/shared/components/UsageStats.js");
const routing = read("../../src/app/(dashboard)/dashboard/routing/page.js");

describe("item 11 — Grid 2x2 Usage", () => {
  it("kartu grid 2 kolom sejak layar terkecil dengan 4 kartu KeiRouter", () => {
    expect(overview).toContain("grid-cols-2");
    expect(overview).not.toContain("grid-cols-1 gap-2 lg:grid-cols-2");
    for (const label of ["Total request", "Token masuk", "Token keluar", "Estimasi biaya upstream"]) {
      expect(overview).toContain(label);
    }
    for (const field of ["totalRequests", "totalPromptTokens", "totalCompletionTokens", "totalCost"]) {
      expect(overview).toContain(field);
    }
  });

  it("Default tetap kartu lama 5 kolom bertumpuk di HP", () => {
    expect(overview).toContain("grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5");
    expect(overview).toContain("Total Requests");
    expect(overview).toContain("Cached Tokens");
  });

  it("mode grid menampilkan kartu 2x2 + Trafik per jam, tanpa dobel", () => {
    expect(usageStats).toContain('<OverviewCards stats={stats} variant="grid" />');
    const gridBlock = usageStats.match(/variant="grid"[\s\S]{0,200}/)?.[0] || "";
    expect(gridBlock).toContain("<HourlyTrafficChart />");
    // Trafik per jam di bawah hanya untuk Default.
    expect(usageStats).toContain('layoutMode !== "grid"');
    expect(usageStats).not.toContain("grid-cols-1 gap-2 lg:grid-cols-2\">\n          {loading ? spinner : <UsageChart");
  });
});

describe("item 13 — Routing disederhanakan", () => {
  it("ringkasan bahasa gampang + rekomendasi bawaan di atas", () => {
    expect(routing).toContain("Ringkasnya");
    expect(routing).toContain("Rekomendasi bawaan:");
    expect(routing).toContain("biarkan apa adanya (ambang 40/70, preset Smart)");
  });

  it("bagian berjudul jelas", () => {
    for (const title of ["Pengaturan", "Pantau hasil", "Model & kemampuan"]) {
      expect(routing).toContain(`<SectionHeading title="${title}"`);
    }
  });

  it("pengaturan lanjutan dilipat secara default", () => {
    expect(routing).toContain("const [open, setOpen] = useState(false)");
    expect(routing).toContain(
      '<Fold title="Pengaturan lanjutan — ambang, keyword, shadow mode, budget"'
    );
    expect((routing.match(/<Fold /g) || []).length).toBe(10);
  });

  it("field config yang ada tidak hilang", () => {
    for (const field of [
      "lightMax", "heavyMin", "shadowMode", "heavyKeywords", "lightKeywords",
      "perRequestBudgetMicroUsd", "monthlyBudgetMicroUsd", "capabilityMinLevel",
      "judgeEnabled", "samplingEnabled", "autoTuneMode", "autoPromoteEnabled",
      "strategiesEnabled", "smartStrategy", "keyRoutingRulesEnabled",
      "contextCompressionEnabled", "chaosEnabled", "routingPreset",
    ]) {
      expect(routing).toContain(`config.${field}`);
    }
    expect(routing).toContain("saveConfig(config)");
  });
});
