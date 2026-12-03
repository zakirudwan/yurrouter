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
  it("prompts only on TTY when newer and not skipped/tray", () => {
    const base = { latestVersion: "1.5.0", currentVersion: "1.4.3", isTTY: true };
    expect(u.shouldPromptForUpdate(base)).toBe(true);
    expect(u.shouldPromptForUpdate({ ...base, isTTY: false })).toBe(false);
    expect(u.shouldPromptForUpdate({ ...base, trayMode: true })).toBe(false);
    expect(u.shouldPromptForUpdate({ ...base, skipUpdate: true })).toBe(false);
    expect(u.shouldPromptForUpdate({ ...base, latestVersion: "1.4.3" })).toBe(false);
  });
  it("menu: Enter=update, explicit skip, Esc=skip", () => {
    const items = u.interfaceMenuItems("1.5.0", "1.4.3");
    expect(items[0].action).toBe("update");
    expect(u.resolveInterfaceChoice(items, 0)).toBe("update");
    expect(u.resolveInterfaceChoice(items, 1)).toBe("skip");
    expect(u.resolveInterfaceChoice(items, -1)).toBe("skip");
    const plain = u.interfaceMenuItems(null, "1.4.3");
    expect(plain[0].action).toBe("web");
    expect(u.resolveInterfaceChoice(plain, -1)).toBe("web");
  });
  it("relaunch args always skip update prompt", () => {
    expect(u.relaunchArgs(["-p", "20129"])).toEqual(["-p", "20129", "--skip-update"]);
    expect(u.relaunchArgs(["--skip-update"])).toEqual(["--skip-update"]);
  });
  it("prepareUpdate downloads and installTarball installs local file", async () => {
    let written = null;
    const file = await u.prepareUpdate("1.5.0", {
      httpsGet: async () => Buffer.alloc(2048),
      writeFileSync: (f, d) => { written = [f, d.length]; },
    });
    expect(file).toContain("yurrouter-1.5.0.tgz");
    expect(written[1]).toBe(2048);
    await expect(u.prepareUpdate("1.5.0", { httpsGet: async () => Buffer.alloc(10) })).rejects.toThrow();
    let cmd = null;
    const status = u.installTarball("/tmp/nonexistent-yur.tgz", {
      spawnSync: (c, a) => { cmd = [c, a]; return { status: 0 }; },
    });
    expect(status).toBe(0);
    expect(cmd[1]).toEqual(["install", "-g", "/tmp/nonexistent-yur.tgz"]);
  });
});
