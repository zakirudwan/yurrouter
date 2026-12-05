import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { wreqBindingPackage } = require("../../cli/hooks/wreqRuntime.js");

describe("wreq runtime binding selection", () => {
  it("selects the Android arm64 binding used by Termux", () => {
    expect(wreqBindingPackage("android", "arm64")).toBe("@wreq-js/binding-android-arm64");
  });

  it("selects glibc and musl Linux bindings separately", () => {
    expect(wreqBindingPackage("linux", "x64", true)).toBe("@wreq-js/binding-linux-x64-gnu");
    expect(wreqBindingPackage("linux", "x64", false)).toBe("@wreq-js/binding-linux-x64-musl");
  });

  it("returns null for unsupported platforms", () => {
    expect(wreqBindingPackage("freebsd", "x64")).toBeNull();
  });
});
