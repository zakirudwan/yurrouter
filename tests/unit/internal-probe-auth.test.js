// Regresi 401 scan Inferway (18 Des 2026): apiKeys ter-hash sehingga
// getInternalApiKey() null; probe internal tanpa key kena
// requireApiKey=true -> 401, padahal chat eksternal sehat.
// Fix: penanda Symbol in-process, tidak bisa dipalsukan klien.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf-8");
const chat = read("../../src/sse/handlers/chat.js");
const probe = read("../../src/lib/yur/probe.js");
const latency = read("../../src/lib/yur/latency.js");
const scan = read("../../src/app/(dashboard)/dashboard/scan/ScanPageClient.js");

describe("probe internal tidak kena 401 requireApiKey", () => {
  it("penanda Symbol, auth dilewati hanya untuk panggilan internal", () => {
    expect(chat).toContain('export const INTERNAL_CALL = Symbol("yur-internal-call")');
    expect(chat).toContain("settings.requireApiKey && !clientRawRequest?.[INTERNAL_CALL]");
    expect(probe).toContain("[INTERNAL_CALL]: true");
    expect(latency).toContain("[INTERNAL_CALL]: true");
  });
  it("scan simple di HP: label pendek, lanjutan terlipat, peringatan kuota kondisional", () => {
    expect(scan).toContain(">Tes Masking</Button>");
    expect(scan).toContain("Lanjutan (opsional)");
    expect(scan).toContain('probe.mode === "full"');
    expect(scan).toContain("membakar kuota ±84 request");
    expect(scan).not.toContain("Tes Masking (ringan → komplek bila curiga)");
  });
});
