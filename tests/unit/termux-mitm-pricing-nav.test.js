import { describe, expect, it } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { execFileSync } from "child_process";
import { fileURLToPath } from "url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

// Bug screenshot user (3 Des 2026): menu Harga keluar dari sidebar/dashboard,
// klik Combo tidak pindah, MITM trust cert gagal di Termux
// ("env: exec -S: No such file or directory").
describe("Pricing tetap di dalam layout dashboard", () => {
  it("halaman pricing ada di grup rute (dashboard), bukan di luar", () => {
    expect(
      fs.existsSync(path.join(root, "src/app/(dashboard)/dashboard/settings/pricing/page.js"))
    ).toBe(true);
    expect(fs.existsSync(path.join(root, "src/app/dashboard/settings/pricing/page.js"))).toBe(false);
  });

  it("rollback legacy pricing menunjuk /dashboard/settings/pricing", () => {
    const layout = fs.readFileSync(path.join(root, "svelte-dashboard/src/routes/+layout.svelte"), "utf8");
    expect(layout).toContain('"/v2/pricing/": "/dashboard/settings/pricing"');
    const route = fs.readFileSync(path.join(root, "src/app/v2/[[...path]]/route.js"), "utf8");
    expect(route).toContain('["/v2/pricing", "/dashboard/settings/pricing"]');
    expect(route).toContain('["/v2/combos", "/dashboard/combos"]');
  });

  it("drawer tertutup inert + tombol pin tidak menelan klik baris nav", () => {
    const layout = fs.readFileSync(path.join(root, "svelte-dashboard/src/routes/+layout.svelte"), "utf8");
    expect(layout).toContain("inert={!drawerOpen}");
    const dash = fs.readFileSync(
      path.join(root, "src/shared/components/layouts/DashboardLayout.js"), "utf8"
    );
    expect(dash).toContain("inert={!sidebarOpen}");
    const sidebar = fs.readFileSync(path.join(root, "src/shared/components/Sidebar.js"), "utf8");
    expect(sidebar).toContain("pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto");
  });
});

describe("MITM trust cert di Termux", () => {
  it("installCert menulis ke $PREFIX/etc/ca-certificates tanpa sudo walau update-ca-certificates shebang-nya rusak", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "yr-termux-"));
    const prefix = path.join(tmp, "data/data/com.termux/files/usr");
    fs.mkdirSync(path.join(prefix, "bin"), { recursive: true });
    // Script update dengan shebang env -S persis yang gagal di toybox env,
    // plus sudo wrapper rusak yang sama.
    const upd = path.join(prefix, "bin/update-ca-certificates");
    fs.writeFileSync(upd, "#!/usr/bin/env -S bash\ntouch \"$PREFIX/update-ran\"\n");
    fs.chmodSync(upd, 0o755);
    // sudo wrapper Termux: shebang env -S ditolak toybox env di HP
    // ("env: exec -S: No such file or directory"). Disimulasikan dengan
    // interpreter yang menolak opsi -S supaya exec gagal total.
    const sudo = path.join(prefix, "bin/sudo");
    fs.writeFileSync(sudo, "#!/bin/sh -S\nexec \"$@\"\n");
    fs.chmodSync(sudo, 0o755);
    const cert = path.join(tmp, "rootCA.crt");
    fs.writeFileSync(cert, "-----BEGIN CERTIFICATE-----\nZmFrZQ==\n-----END CERTIFICATE-----\n");

    const script = `
      const { installCert, checkCertInstalled } = require(${JSON.stringify(path.join(root, "src/mitm/cert/install.js"))});
      const { isTermux, isSudoAvailable } = require(${JSON.stringify(path.join(root, "src/mitm/dns/dnsConfig.js"))});
      (async () => {
        if (!isTermux()) throw new Error("isTermux false");
        if (isSudoAvailable()) throw new Error("sudo rusak dianggap tersedia");
        await installCert(null, ${JSON.stringify(cert)});
        if (!(await checkCertInstalled(${JSON.stringify(cert)}))) throw new Error("cert tidak terdeteksi terpasang");
        console.log("OK");
      })().catch((e) => { console.error(e.message); process.exit(1); });
    `;
    const out = execFileSync(process.execPath, ["-e", script], {
      encoding: "utf8",
      env: {
        ...process.env,
        TERMUX_VERSION: "0.118",
        PREFIX: prefix,
        PATH: `${path.join(prefix, "bin")}:${process.env.PATH}`,
        HOME: tmp,
      },
    });
    expect(out).toContain("OK");
    expect(fs.existsSync(path.join(prefix, "etc/ca-certificates/yurrouter-root-ca.crt"))).toBe(true);
    // update-ca-certificates tetap jalan lewat interpreter eksplisit.
    expect(fs.existsSync(path.join(prefix, "update-ran"))).toBe(true);
  });
});
