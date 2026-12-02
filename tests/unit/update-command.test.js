import { createRequire } from "module";
const require = createRequire(import.meta.url);
const u = require("../../cli/src/cli/commands/update.js");

describe("yurrouter update", () => {
  it("compares versions", () => {
    expect(u.compareVersions("1.2.1", "1.2.0")).toBe(1);
    expect(u.compareVersions("1.2.0", "1.2.0")).toBe(0);
    expect(u.compareVersions("1.1.9", "1.2.0")).toBe(-1);
  });
  it("builds GitHub tarball URL and validates version", () => {
    expect(u.tarballUrl("1.2.1")).toBe(
      "https://raw.githubusercontent.com/zakirudwan/yurrouter/master/yurrouter-1.2.1.tgz"
    );
    expect(u.isValidVersion("1.2.1")).toBe(true);
    expect(u.isValidVersion("1.2")).toBe(false);
    expect(u.isValidVersion("../etc")).toBe(false);
  });
});
