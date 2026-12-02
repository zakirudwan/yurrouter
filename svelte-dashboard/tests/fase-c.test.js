import assert from "node:assert/strict";
import test from "node:test";
import {
  kindStyle,
  mergeInbox,
  normalizeServerItem,
  relativeTime,
  unreadCount,
} from "../src/lib/notifications.js";
import { canBulkAdd, parseAccountsInput, planBulkAdd } from "../src/lib/bulkAdd.js";
import { blockedKeyFix } from "../src/lib/keys.js";
import { routingFormFromConfig, routingPatchFromForm } from "../src/lib/routing.js";

test("notifikasi server dinormalisasi + digabung lokal, clearedAt menyaring lama", () => {
  const server = [
    { id: 2, kind: "recovered", title: "Pulih", message: "ok", status: "active", createdAt: "2026-12-02T10:00:00.000Z" },
    { id: 1, kind: "warning", title: "Lama", status: "dismissed", createdAt: "2026-12-01T10:00:00.000Z" },
  ];
  const local = [
    { id: "local-1", kind: "info", title: "Lokal", message: "", href: null, createdAt: "2026-12-02T11:00:00.000Z", read: false, source: "local" },
  ];
  const merged = mergeInbox(server, local, "2026-12-02T00:00:00.000Z");
  assert.deepEqual(merged.map((n) => n.id), ["local-1", "srv-2"]);
  assert.equal(merged[1].href, "/v2/scan/");
  assert.equal(unreadCount(merged), 2);
  assert.equal(normalizeServerItem(server[1]).read, true);
  assert.equal(
    normalizeServerItem({ id: 3, kind: "success", provider: "codex", status: "active" }).href,
    "/v2/providers/detail/?id=codex"
  );
  assert.equal(kindStyle("combo_troubled").tone, "bad");
  assert.equal(kindStyle("apa-aja").icon, "notifications");
});

test("relativeTime Indonesia", () => {
  const now = Date.parse("2026-12-02T12:00:00.000Z");
  assert.equal(relativeTime("2026-12-02T11:59:30.000Z", now), "baru saja");
  assert.equal(relativeTime("2026-12-02T11:30:00.000Z", now), "30 mnt lalu");
  assert.equal(relativeTime("2026-12-02T09:00:00.000Z", now), "3 jam lalu");
  assert.equal(relativeTime(null, now), "");
});

test("planBulkAdd bebas tabrakan nama + format cloudflare/LLM", () => {
  const plan = planBulkAdd(
    ["nama1|sk-1", "sk-2", "", "nama1|sk-3", "  "],
    ["Nama1 1", "Key 1"]
  );
  assert.deepEqual(
    plan.map((p) => [p.name, p.apiKey]),
    [
      ["nama1 2", "sk-1"],
      ["Key 2", "sk-2"],
      ["nama1 3", "sk-3"],
    ]
  );
  const cf = planBulkAdd(["a|sk|x|acc9", "sk-saja"], [], { isCloudflareAi: true });
  assert.deepEqual(cf[0], { name: "a 1", apiKey: "sk|x", providerSpecificData: { accountId: "acc9" } });
  assert.equal(cf[1].name, "Key 1");
  assert.deepEqual(planBulkAdd(["LLM|token"], [])[0], { name: "LLM 1", apiKey: "LLM|token" });
  assert.equal(canBulkAdd({ id: "bedrock" }), false);
  assert.equal(canBulkAdd({ id: "openrouter" }), true);
  assert.equal(canBulkAdd(null), false);
});

test("parseAccountsInput array/objek/accounts/tempelan berurutan", () => {
  assert.equal(parseAccountsInput('[{"accessToken":"a"}]').length, 1);
  assert.equal(parseAccountsInput('{"accounts":[{"a":1},{"a":2}]}').length, 2);
  assert.equal(parseAccountsInput('{"access_token":"a"}').length, 1);
  assert.equal(parseAccountsInput('{"a":1}{"a":2}').length, 2);
  assert.deepEqual(parseAccountsInput("  "), []);
  assert.throws(() => parseAccountsInput("bukan json"));
});

test("blockedKeyFix izinkan semua combo / matikan batas bila tak ada combo", () => {
  assert.deepEqual(blockedKeyFix(["Main", "main", " Cadangan "]), {
    mode: "allow-combos",
    after: ["Main", "Cadangan"],
    access: { restricted: true, allow: ["Main", "Cadangan"] },
  });
  assert.deepEqual(blockedKeyFix([]), {
    mode: "unrestrict",
    after: [],
    access: { restricted: false, allow: [] },
  });
});

test("routingPatchFromForm konversi budget + validasi ambang", () => {
  const form = routingFormFromConfig({
    lightMax: 40,
    heavyMin: 70,
    shadowMode: true,
    perRequestBudgetMicroUsd: 500000,
    monthlyBudgetMicroUsd: 20000000,
    heavyKeywords: ["analisis"],
  });
  assert.equal(form.perRequestBudgetUsd, "0.50");
  const built = routingPatchFromForm({ ...form, lightKeywords: "halo, tes" });
  assert.equal(built.ok, true);
  assert.equal(built.patch.perRequestBudgetMicroUsd, 500000);
  assert.deepEqual(built.patch.lightKeywords, ["halo", "tes"]);
  assert.equal(routingPatchFromForm({ ...form, lightMax: 80 }).ok, false);
  assert.equal(routingPatchFromForm({ ...form, monthlyBudgetUsd: "0" }).ok, false);
  assert.equal(routingPatchFromForm({ ...form, smartStrategy: "ngawur" }).ok, false);
});
