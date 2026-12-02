// Radar: monthlyTokenBudget di freeCatalog adalah TEXT deskriptif, bukan
// angka — "$0.25/week shared recurring credit", "Kudos queue (no token cap)",
// "~3M" (semua 426 baris). Number() membabi buta atas string itu = NaN,
// yang tampil sebagai "NaN token/bulan" di setiap kartu penawaran.
// fmtNum/fmtLimit harus menampilkan string deskriptif apa adanya.

import { describe, expect, it } from "vitest";
import { fmtNum, fmtLimit } from "@/lib/yur/radarFormat.js";

describe("fmtNum", () => {
  it("memformat angka id-ID", () => {
    expect(fmtNum(1000000)).toBe("1.000.000");
    expect(fmtNum(60)).toBe("60");
    expect(fmtNum(0)).toBe("0");
  });

  it("memformat string numerik", () => {
    expect(fmtNum("5000")).toBe("5.000");
  });

  it("null/undefined/string kosong -> em dash", () => {
    expect(fmtNum(null)).toBe("—");
    expect(fmtNum(undefined)).toBe("—");
    expect(fmtNum("")).toBe("—");
    expect(fmtNum("   ")).toBe("—");
  });

  it("string deskriptif non-numerik ditampilkan apa adanya (bukan NaN)", () => {
    expect(fmtNum("$0.25/week shared recurring credit")).toBe("$0.25/week shared recurring credit");
    expect(fmtNum("Kudos queue (no token cap)")).toBe("Kudos queue (no token cap)");
    expect(fmtNum("~3M")).toBe("~3M");
    expect(fmtNum("5,000 requests/month; 100 requests and $0.50 usage/day shared"))
      .toBe("5,000 requests/month; 100 requests and $0.50 usage/day shared");
  });

  it("NaN/Infinity angka -> em dash (bukan 'NaN')", () => {
    expect(fmtNum(NaN)).toBe("—");
    expect(fmtNum(Infinity)).toBe("—");
  });
});

describe("fmtLimit", () => {
  it("angka + satuan", () => {
    expect(fmtLimit(60, "RPM")).toBe("60 RPM");
    expect(fmtLimit(1000000, "token/bulan")).toBe("1.000.000 token/bulan");
    expect(fmtLimit(0, "RPM")).toBe("0 RPM");
  });

  it("string numerik + satuan", () => {
    expect(fmtLimit("5000", "TPM")).toBe("5.000 TPM");
  });

  it("null/undefined/string kosong -> null (baris limit hilang)", () => {
    expect(fmtLimit(null, "RPM")).toBeNull();
    expect(fmtLimit(undefined, "RPM")).toBeNull();
    expect(fmtLimit("", "token/bulan")).toBeNull();
    expect(fmtLimit("   ", "token/bulan")).toBeNull();
  });

  it("string deskriptif dikembalikan apa adanya TANPA satuan", () => {
    expect(fmtLimit("$0.25/week shared recurring credit", "token/bulan"))
      .toBe("$0.25/week shared recurring credit");
    expect(fmtLimit("Kudos queue (no token cap)", "token/bulan"))
      .toBe("Kudos queue (no token cap)");
    expect(fmtLimit("~3M", "token/bulan")).toBe("~3M");
  });

  it("NaN angka -> null (bukan 'NaN token/bulan')", () => {
    expect(fmtLimit(NaN, "token/bulan")).toBeNull();
  });
});
