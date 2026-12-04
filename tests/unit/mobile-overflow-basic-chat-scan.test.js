// Overflow mobile 390px (pentest phone): header Basic Chat tombol
// Clear terdorong keluar layar (right 446) oleh label model panjang,
// dan select Provider/Model di Scan melebar 472px karena grid tanpa
// grid-cols-1 (track auto = max-content) + anak grid tanpa min-w-0.
// Mengunci kontrak reflow-nya di level sumber.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf-8");
const basicChat = read("../../src/app/(dashboard)/dashboard/basic-chat/BasicChatPageClient.js");
const scan = read("../../src/app/(dashboard)/dashboard/scan/ScanPageClient.js");
const select = read("../../src/shared/components/Select.js");
const modelPicker = read("../../src/shared/components/ModelPicker.js");
const input = read("../../src/shared/components/Input.js");

describe("basic-chat header tidak overflow di 390px", () => {
  it("pemilih model boleh menyusut dan labelnya truncate", () => {
    expect(basicChat).toContain('ref={modelMenuRef} className="relative min-w-0"');
    expect(basicChat).toContain("flex w-full max-w-full min-w-0 items-center");
    expect(basicChat).toContain("min-w-0 truncate text-sm font-semibold");
  });

  it("History + Clear tidak menyusut/terdorong keluar, target sentuh 44px", () => {
    expect(basicChat).toContain('className="flex shrink-0 items-center gap-2"');
    expect(basicChat).toContain('className="min-h-11 shrink-0"');
    expect(basicChat).toContain("min-h-11 shrink-0 rounded-2xl");
  });
});

describe("scan select tidak overflow di 390px", () => {
  it("semua grid form 1 kolom minmax(0,1fr) di HP, 2 kolom di sm", () => {
    expect(scan.match(/grid-cols-1 gap-3 sm:grid-cols-2/g)).toHaveLength(3);
    expect(scan).not.toContain('className="grid gap-3 sm:grid-cols-2"');
    expect(scan).not.toContain('className="mt-3 grid gap-3 sm:grid-cols-2"');
  });

  it("wrapper Select/ModelPicker/Input boleh menyusut sebagai anak grid", () => {
    for (const src of [select, modelPicker, input]) {
      expect(src).toContain("flex min-w-0 flex-col gap-1.5");
    }
    expect(modelPicker).toContain("w-full max-w-full min-w-0 flex items-center");
    expect(input).toContain("w-full min-w-0 py-2.5");
  });
});
