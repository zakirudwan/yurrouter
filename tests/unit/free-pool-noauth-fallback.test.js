import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import opencode from "../../open-sse/providers/registry/opencode.js";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "free-pool-noauth-"));

describe("free pool no-auth fallback", () => {
  it("does not advertise removed OpenCode contributor models", () => {
    const ids = opencode.models.map((m) => m.id);
    expect(ids).toContain("big-pickle");
    expect(ids).not.toContain("muse-spark-1.2-contributor-free");
    expect(ids).not.toContain("muse-spark-1.3-contributor-free");
    expect(ids).not.toContain("union-alpha");
  });

  it("auto/free tetap routable tanpa koneksi, tapi model palsu dibuang dari fallback", async () => {
    const yurRepo = await import("../../src/lib/db/repos/yurRepo.js");
    const { getFreePoolModels } = await import("../../open-sse/services/freePool/service.js");
    const before = await getFreePoolModels();
    expect(before).toContain("oc/big-pickle");
    expect(before).toContain("pol/openai-fast");
    await yurRepo.upsertMaskingStatus({
      provider: "opencode", model: "big-pickle", verdict: "palsu", score: 5,
    });
    const after = await getFreePoolModels();
    expect(after).not.toContain("oc/big-pickle");
    expect(after).toContain("pol/openai-fast");
  });
});
