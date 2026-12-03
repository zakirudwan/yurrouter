// Uji programatis store contoh preview docs.
// Jalankan: node --test components/previewStore.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  initialPreviewState, createKey, deleteKey, setKeyActive, maskKey,
  connectCatalogProvider, addConnection, deleteConnection,
  setConnectionActive, simulateModelTest, createCombo, deleteCombo,
  setComboStrategy, availableModels, resetPreviewState,
} from "./previewStore.js";

test("state awal: satu provider aktif + sudah ada akun contoh", () => {
  const s = initialPreviewState();
  const aktif = s.providers.filter((p) => p.connections.some((c) => c.active));
  assert.ok(aktif.length >= 1);
  assert.equal(aktif[0].name, "ContohAI");
  assert.match(aktif[0].connections[0].account, /@contoh\.local$/);
  assert.ok(availableModels(s).includes("contoh-kuat"));
});

test("create key: key palsu berlabel contoh, masuk daftar", () => {
  const s = initialPreviewState();
  const { state, key, error } = createKey(s, "key-tes", () => 0.5);
  assert.equal(error, undefined);
  assert.match(key.value, /^sk-contoh-/);
  assert.equal(state.keys.length, s.keys.length + 1);
  assert.ok(maskKey(key.value).includes("•"));
  assert.ok(!maskKey(key.value).includes(key.value.slice(10, -4)));
});

test("create key: nama kosong / duplikat ditolak", () => {
  const s = initialPreviewState();
  assert.match(createKey(s, "  ").error, /wajib diisi/);
  assert.match(createKey(s, "KEY-LAPTOP (CONTOH)").error, /sudah ada/);
});

test("delete key + jeda/lanjutkan", () => {
  let s = initialPreviewState();
  const created = createKey(s, "key-hapus");
  s = created.state;
  s = setKeyActive(s, created.key.id, false);
  assert.equal(s.keys.find((k) => k.id === created.key.id).active, false);
  const del = deleteKey(s, created.key.id);
  assert.equal(del.key.name, "key-hapus");
  assert.ok(!del.state.keys.some((k) => k.id === created.key.id));
  assert.match(deleteKey(del.state, created.key.id).error, /tidak ditemukan/);
});

test("provider: hubungkan katalog, tambah/hapus koneksi, tes simulasi", () => {
  let s = initialPreviewState();
  const conn = connectCatalogProvider(s, "prov-contoh-c");
  assert.equal(conn.error, undefined);
  s = conn.state;
  assert.match(connectCatalogProvider(s, "prov-contoh-c").error, /sudah terhubung/);

  const added = addConnection(s, "prov-contoh-ai", "akun-kedua");
  assert.equal(added.connection.account, "akun-kedua@contoh.local");
  s = added.state;
  s = deleteConnection(s, "prov-contoh-ai", added.connection.id);
  assert.equal(s.providers[0].connections.length, 1);

  const tes = simulateModelTest(s, "prov-contoh-ai");
  assert.ok(tes.results.every((r) => r.ok && /simulasi lokal/.test(r.label)));
  s = setConnectionActive(tes.state, "prov-contoh-ai", s.providers[0].connections[0].id, false);
  const tesGagal = simulateModelTest(s, "prov-contoh-ai");
  assert.ok(tesGagal.results.every((r) => !r.ok));
});

test("combo: buat, ganti strategi, hapus; validasi", () => {
  let s = initialPreviewState();
  assert.match(createCombo(s, "", "fallback", ["contoh-kuat"]).error, /wajib diisi/);
  assert.match(createCombo(s, "x", "fallback", []).error, /minimal satu model/);
  const made = createCombo(s, "combo-tes", "fusion", ["contoh-kuat", "contoh-murah"]);
  assert.equal(made.error, undefined);
  s = setComboStrategy(made.state, made.combo.id, "p2c");
  assert.equal(s.combos.find((c) => c.id === made.combo.id).strategy, "p2c");
  s = deleteCombo(s, made.combo.id);
  assert.ok(!s.combos.some((c) => c.id === made.combo.id));
});

test("reset mengembalikan state awal persis", () => {
  let s = initialPreviewState();
  s = createKey(s, "key-sementara").state;
  s = deleteKey(s, s.keys[0].id).state;
  const fresh = resetPreviewState();
  assert.deepEqual(fresh, initialPreviewState());
  assert.equal(fresh.keys.length, 2);
});
