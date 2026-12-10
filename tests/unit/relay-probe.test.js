import { describe, it, expect } from "vitest";
import { aggregateProbeChecks, PROBE_STANDARD_COUNT, PROBE_OPTIONAL_COUNT } from "../../src/lib/yur/relayProbe.js";

describe("relay probe", () => {
  it("katalog 84 standar + 2 opsional", () => {
    expect(PROBE_STANDARD_COUNT).toBe(84);
    expect(PROBE_OPTIONAL_COUNT).toBe(2);
  });
  it("satu sinyal kuat gagal = peringatan, bukan mismatch kuat", () => {
    const out = aggregateProbeChecks([
      { id: "a", result: "fail", strong: true },
      { id: "b", result: "pass" }, { id: "c", result: "pass" },
    ]);
    expect(out.verdict).toBe("peringatan");
  });
  it("tiga sinyal kuat konsisten = mismatch kuat", () => {
    const out = aggregateProbeChecks([1,2,3].map((i) => ({ id: `s${i}`, result: "fail", strong: true })));
    expect(out.verdict).toBe("mismatch-kuat");
  });
  it("semua inconclusive = belum terverifikasi, skor null", () => {
    const out = aggregateProbeChecks([{ id: "a", result: "inconclusive" }]);
    expect(out.verdict).toBe("belum-terverifikasi");
    expect(out.score).toBeNull();
  });
});
