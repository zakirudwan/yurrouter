import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { matchRtkFilter } from "../../src/lib/yur/rtk.js";
import { NAV_ITEMS } from "../../src/shared/navigation.js";

describe("audit bugfix 1.13.4", () => {
  it("PXPIPE menghormati header bypass token-saver", () => {
    const src = readFileSync(new URL("../../open-sse/handlers/chatCore.js", import.meta.url), "utf8");
    expect(src).toContain("enabled: tokenSaverEnabled"); expect(src).toContain("token_saver_off");
  });
  it("RTK per-combo filter array = allowlist", () => {
    const text = "commit abcdef1234567\nAuthor: x\nDate: y\n\n    s";
    expect(matchRtkFilter(text, "git log", { filters: ["git-log"] })?.id).toBe("git-log");
    expect(matchRtkFilter(text, "git log", { filters: ["git-diff"] })).toBeNull();
    expect(matchRtkFilter(text, "git log", { categories: ["git"] })?.id).toBe("git-log");
    expect(matchRtkFilter(text, "git log", { categories: ["build"] })).toBeNull();
    expect(matchRtkFilter(text, "git log", { filters: ["git-log"], categories: ["build"] })).toBeNull();
  });
  it("basic-chat ada di menu", () => {
    expect(NAV_ITEMS.some((i) => i.href === "/dashboard/basic-chat")).toBe(true);
  });
});
