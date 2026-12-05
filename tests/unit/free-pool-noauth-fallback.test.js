import { describe, expect, it } from "vitest";
import fs from "node:fs";
import opencode from "../../open-sse/providers/registry/opencode.js";

describe("free pool no-auth fallback", () => {
  it("does not advertise removed OpenCode contributor models", () => {
    const ids = opencode.models.map((m) => m.id);
    expect(ids).toContain("big-pickle");
    expect(ids).not.toContain("muse-spark-1.2-contributor-free");
    expect(ids).not.toContain("muse-spark-1.3-contributor-free");
    expect(ids).not.toContain("union-alpha");
  });

  it("keeps auto/free routable without provider connections", () => {
    const service = fs.readFileSync("../open-sse/services/freePool/service.js", "utf8");
    expect(service).toContain('"oc/big-pickle"');
    expect(service).toContain('"pol/openai-fast"');
    expect(service).toContain("noAuthFallback");
  });
});
