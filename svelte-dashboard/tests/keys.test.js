import assert from "node:assert/strict";
import test from "node:test";
import {
  accessSummary,
  isKeyBlocked,
  maskKey,
  pageWarnings,
  routingRows,
} from "../src/lib/keys.js";
import { NAV, isActive } from "../src/lib/nav.js";
import { resolveV2File } from "../../src/app/v2/resolve.js";

test("maskKey sama dengan halaman lama", () => {
  assert.equal(maskKey("sk-1234567890abcdef"), "sk-123" + "•".repeat(9) + "cdef");
  assert.equal(maskKey("pendek"), "pendek");
  assert.equal(maskKey(""), "");
  assert.equal(maskKey(null), "");
});

test("key dibatasi + izin kosong = tidak bisa dipakai", () => {
  assert.equal(isKeyBlocked({ access: { restricted: true, allow: [] } }), true);
  assert.equal(isKeyBlocked({ access: { restricted: true, allow: ["combo-a"] } }), false);
  assert.equal(isKeyBlocked({ access: { restricted: false, allow: [] } }), false);
  assert.equal(isKeyBlocked({}), false);
});

test("peringatan halaman: terbuka + key terblokir", () => {
  const warnings = pageWarnings({
    keys: [{ name: "A", access: { restricted: true, allow: [] } }],
    requireApiKey: false,
    isRemoteHost: true,
  });
  assert.deepEqual(warnings.map((w) => w.id), ["exposed", "blocked"]);
  assert.match(warnings[1].message, /"A" tidak bisa dipakai/);
  assert.deepEqual(
    pageWarnings({ keys: [], requireApiKey: true, isRemoteHost: true }),
    []
  );
});

test("ringkasan akses + baris routing", () => {
  assert.equal(accessSummary({}).restricted, false);
  assert.match(accessSummary({ access: { restricted: true, allow: ["x"] } }).label, /1 diizinkan/);
  const rows = routingRows({
    keyGroup: "tim",
    keyTemplate: "hemat",
    routingRules: { allowCombos: ["a", "b"], maxPower: 4, defaultTier: "light" },
    rpmLimit: 60,
  });
  assert.deepEqual(rows.map((r) => r.label), [
    "Grup", "Templat", "Combo diizinkan", "Kekuatan maks", "Tingkat bawaan", "Batas RPM",
  ]);
  assert.equal(rows[3].value, "4/10");
  assert.deepEqual(routingRows({}), []);
});

test("nav dari sumber tunggal: Utilitas di atas System, endpoint ke v2", () => {
  assert.deepEqual(NAV.map((g) => g.id), ["core", "utilitas", "system"]);
  const endpoint = NAV[0].items.find((i) => i.label === "Endpoint & Kunci");
  assert.equal(endpoint.href, "/v2/endpoint/");
  assert.equal(endpoint.badge, "v2");
  const providers = NAV[0].items.find((i) => i.label === "Penyedia");
  assert.equal(providers.href, "/v2/providers/");
  assert.equal(providers.badge, "v2");
  assert.equal(isActive(endpoint, "/v2/endpoint/"), true);
  // API Keys sub-halaman Endpoint & Kunci tetap menyalakan menu itu.
  assert.equal(isActive(endpoint, "/v2/api-keys/"), true);
  assert.equal(isActive(providers, "/v2/providers/detail/"), true);
  assert.equal(isActive(endpoint, "/v2/"), false);
  const all = NAV.flatMap((g) => g.items);
  for (const [label, href] of [
    ["Scan", "/v2/scan/"],
    ["Radar", "/v2/radar/"],
    ["Peringkat Gratis", "/v2/free-rankings/"],
    ["Log Keamanan", "/v2/security-log/"],
    // Settings legacy = /dashboard/profile, jadi v2-nya halaman profile.
    ["Pengaturan", "/v2/profile/"],
  ]) {
    const item = all.find((i) => i.label === label);
    assert.equal(item?.href, href, label);
    assert.equal(item?.badge, "v2", label);
  }
});

test("resolveV2File memetakan rute + menolak traversal", () => {
  const dir = "/tmp/v2build";
  assert.equal(resolveV2File(dir, undefined), "/tmp/v2build/index.html");
  assert.equal(resolveV2File(dir, ["api-keys"]), "/tmp/v2build/api-keys/index.html");
  assert.equal(
    resolveV2File(dir, ["_app", "immutable", "app.js"]),
    "/tmp/v2build/_app/immutable/app.js"
  );
  assert.equal(resolveV2File(dir, ["..", "secret"]), null);
  assert.equal(resolveV2File(dir, ["_app", "..", "..", "etc"]), null);
});

test("Penyedia Media accordion 7 anak, tidak ada href root 404", () => {
  const all = NAV.flatMap((g) => g.items);
  const media = all.find((i) => i.legacyHref === "/dashboard/media-providers");
  assert.ok(media);
  assert.equal(media.badge, null);
  assert.deepEqual(media.children.map((c) => c.href), [
    "/dashboard/media-providers/embedding",
    "/dashboard/media-providers/image",
    "/dashboard/media-providers/tts",
    "/dashboard/media-providers/stt",
    "/dashboard/media-providers/video",
    "/dashboard/media-providers/systemone",
    "/dashboard/media-providers/web",
  ]);
  for (const item of all) {
    for (const node of [item, ...(item.children || [])]) {
      if (node.children) continue; // induk accordion bukan link
      assert.notEqual(node.href, "/dashboard/media-providers");
    }
  }
});
