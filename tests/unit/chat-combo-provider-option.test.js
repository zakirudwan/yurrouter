import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const chat = readFileSync(
  new URL("../../src/app/(dashboard)/dashboard/chat/ChatPageClient.js", import.meta.url),
  "utf8"
);

describe("chat combo selection", () => {
  it("offers Combo / Free Pool in the provider dropdown", () => {
    expect(chat).toContain('label: "Combo / Free Pool (auto/free)"');
    expect(chat).toContain('setModelId(e.target.value === COMBO_PROVIDER_ID ? "auto/free" : "")');
  });

  it("does not force auto/free into a fake provider", () => {
    expect(chat).toContain('parsed.provider === "auto"');
    expect(chat).toContain("setProviderId(COMBO_PROVIDER_ID)");
  });
});
