// YurRouter Fase A (item 8) — data "Trafik per jam".
// getChartData("24h") sudah mengembalikan 24 bucket per jam; tes ini
// mengunci kontrak itu (dipakai HourlyTrafficChart) + sebaran request
// ke bucket jam yang benar.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

const originalDataDir = process.env.DATA_DIR;
let tempDir;
let db;

beforeAll(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "yurrouter-hourly-"));
  process.env.DATA_DIR = tempDir;
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  await db.initDb();
});

afterAll(() => {
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
});

function isoHoursAgo(hours, minutes = 0) {
  return new Date(Date.now() - hours * 3600000 - minutes * 60000).toISOString();
}

describe("hourly traffic data (item 8)", () => {
  it("getChartData('24h') returns 24 hourly buckets with the chart keys", async () => {
    const data = await db.getChartData("24h");
    expect(data).toHaveLength(24);
    for (const b of data) {
      expect(b).toHaveProperty("label");
      expect(b).toHaveProperty("tokens");
      expect(b).toHaveProperty("cost");
      expect(b).toHaveProperty("requests");
      // Label jam: "HH:MM" (24 jam).
      expect(b.label).toMatch(/^\d{2}:\d{2}$/);
    }
  });

  it("seeds requests into the right hour buckets", async () => {
    // 2 request ~1 jam lalu, 1 request ~5 jam lalu. Offset menit
    // (5-10 mnt) menjauhkan seed dari batas bucket — bucket berjangkar
    // pada "sekarang" (rolling 24 jam), BUKAN jam kalender.
    await db.saveRequestUsage({
      timestamp: isoHoursAgo(1, 5), provider: "p1", model: "m1",
      tokens: { prompt_tokens: 10, completion_tokens: 5 },
    });
    await db.saveRequestUsage({
      timestamp: isoHoursAgo(1, 12), provider: "p1", model: "m1",
      tokens: { prompt_tokens: 10, completion_tokens: 5 },
    });
    await db.saveRequestUsage({
      timestamp: isoHoursAgo(5, 10), provider: "p2", model: "m2",
      tokens: { prompt_tokens: 20, completion_tokens: 0 },
    });

    const data = await db.getChartData("24h");
    const total = data.reduce((s, b) => s + b.requests, 0);
    expect(total).toBe(3);
    // Label bucket dihitung seperti getChartData: startTime = now-24j,
    // label ke-i = fmt(startTime + i*1j).
    const labelFn = (ts) => new Date(ts).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false });
    const now = Date.now();
    const startTime = now - 24 * 3600000;
    const labelForHoursAgo = (h, m) => {
      const t = now - h * 3600000 - m * 60000;
      const idx = Math.min(Math.floor((t - startTime) / 3600000), 23);
      return labelFn(startTime + idx * 3600000);
    };
    const bucketsByHour = new Map();
    for (const b of data) bucketsByHour.set(b.label, b.requests);
    expect(bucketsByHour.get(labelForHoursAgo(1, 5))).toBe(2);
    expect(bucketsByHour.get(labelForHoursAgo(5, 10))).toBe(1);
  });
});
