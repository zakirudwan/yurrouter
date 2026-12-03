// Store CONTOH untuk preview dashboard di docs.
//
// Semua state hidup di memori browser saja: tidak ada fetch/XHR,
// tidak ada localStorage, tidak ada key asli. Key & akun yang
// dibuat di sini selalu berlabel "contoh" dan tidak bisa dipakai
// ke router/provider mana pun. Refresh halaman atau tombol
// "Reset contoh" mengembalikan state awal persis seperti semula.
//
// Logika murni (tanpa React) supaya bisa diuji programatis:
//   node --test components/previewStore.test.mjs

let seq = 0;
const nextId = (prefix) => `${prefix}-contoh-${++seq}`;

/** Key palsu yang jelas-jelas contoh: selalu mengandung "contoh". */
export function fakeKeyValue(rand = Math.random) {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  let tail = "";
  for (let i = 0; i < 16; i++) tail += chars[Math.floor(rand() * chars.length)];
  return `sk-contoh-${tail}`;
}

/** Samarkan key: 6 awal + • + 4 akhir (sama seperti dashboard asli). */
export function maskKey(fullKey) {
  if (!fullKey || fullKey.length <= 10) return fullKey || "";
  return fullKey.slice(0, 6) + "•".repeat(fullKey.length - 10) + fullKey.slice(-4);
}

/** Nama key wajib terisi (sama seperti dashboard asli). */
export function validateKeyName(name, existing = []) {
  const trimmed = (name || "").trim();
  if (!trimmed) return { ok: false, error: "Nama key wajib diisi." };
  if (existing.some((k) => k.name.toLowerCase() === trimmed.toLowerCase()))
    return { ok: false, error: `Key bernama "${trimmed}" sudah ada (contoh). Pakai nama lain.` };
  return { ok: true, name: trimmed };
}

export function initialPreviewState() {
  seq = 0;
  return {
    keys: [
      { id: "key-awal-1", name: "key-laptop (contoh)", value: "sk-contoh-laptop00000001", active: true, createdLabel: "contoh" },
      { id: "key-awal-2", name: "key-hp (contoh)", value: "sk-contoh-hp000000000002", active: true, createdLabel: "contoh" },
    ],
    // Satu provider SUDAH aktif dan SUDAH ada akunnya — tapi palsu,
    // supaya fitur lain (combo, chat, tes model) bisa dicoba.
    providers: [
      {
        id: "prov-contoh-ai",
        name: "ContohAI",
        note: "provider contoh — bukan layanan sungguhan",
        models: ["contoh-kuat", "contoh-murah", "contoh-gratis"],
        connections: [
          { id: "conn-awal-1", account: "akun-contoh@contoh.local", active: true, quotaLeft: 72 },
        ],
      },
      {
        id: "prov-contoh-b",
        name: "ContohB",
        note: "provider contoh kedua",
        models: ["contoh-b-1"],
        connections: [
          { id: "conn-awal-2", account: "akun-contoh-b@contoh.local", active: true, quotaLeft: 18 },
        ],
      },
    ],
    // Katalog contoh yang bisa "dihubungkan" (tetap palsu).
    catalog: [
      { id: "prov-contoh-c", name: "ContohC", note: "provider contoh di katalog", models: ["contoh-c-1", "contoh-c-2"] },
      { id: "prov-gratis-contoh", name: "GratisContoh", note: "tanpa kunci (contoh)", models: ["gratis-contoh-1"] },
    ],
    combos: [
      { id: "combo-awal-1", name: "kerja-harian", strategy: "fallback", models: ["contoh-kuat", "contoh-murah", "contoh-gratis"] },
    ],
    requireApiKey: true,
    chatCount: 0,
    testCount: 0,
  };
}

// --- API key -------------------------------------------------------

export function createKey(state, name, rand) {
  const checked = validateKeyName(name, state.keys);
  if (!checked.ok) return { state, error: checked.error };
  const key = { id: nextId("key"), name: checked.name, value: fakeKeyValue(rand), active: true, createdLabel: "baru dibuat (contoh)" };
  return { state: { ...state, keys: [...state.keys, key] }, key };
}

export function deleteKey(state, id) {
  const key = state.keys.find((k) => k.id === id);
  if (!key) return { state, error: "Key tidak ditemukan (contoh)." };
  return { state: { ...state, keys: state.keys.filter((k) => k.id !== id) }, key };
}

export function setKeyActive(state, id, active) {
  return { ...state, keys: state.keys.map((k) => (k.id === id ? { ...k, active } : k)) };
}

// --- Provider / koneksi -------------------------------------------

export function connectCatalogProvider(state, catalogId) {
  const entry = state.catalog.find((c) => c.id === catalogId);
  if (!entry) return { state, error: "Provider contoh tidak ada di katalog." };
  if (state.providers.some((p) => p.id === catalogId)) return { state, error: "Provider contoh ini sudah terhubung." };
  const provider = {
    ...entry,
    connections: [{ id: nextId("conn"), account: `akun-${entry.name.toLowerCase()}@contoh.local`, active: true, quotaLeft: 100 }],
  };
  return { state: { ...state, providers: [...state.providers, provider] }, provider };
}

export function addConnection(state, providerId, accountName) {
  const name = (accountName || "").trim();
  if (!name) return { state, error: "Nama akun contoh wajib diisi." };
  const provider = state.providers.find((p) => p.id === providerId);
  if (!provider) return { state, error: "Provider contoh tidak ditemukan." };
  const conn = { id: nextId("conn"), account: name.includes("@") ? name : `${name}@contoh.local`, active: true, quotaLeft: 100 };
  return {
    state: { ...state, providers: state.providers.map((p) => (p.id === providerId ? { ...p, connections: [...p.connections, conn] } : p)) },
    connection: conn,
  };
}

export function deleteConnection(state, providerId, connId) {
  return {
    ...state,
    providers: state.providers.map((p) =>
      p.id === providerId ? { ...p, connections: p.connections.filter((c) => c.id !== connId) } : p
    ),
  };
}

export function setConnectionActive(state, providerId, connId, active) {
  return {
    ...state,
    providers: state.providers.map((p) =>
      p.id === providerId
        ? { ...p, connections: p.connections.map((c) => (c.id === connId ? { ...c, active } : c)) }
        : p
    ),
  };
}

/** Tes model = simulasi lokal murni. Tidak ada request jaringan. */
export function simulateModelTest(state, providerId) {
  const provider = state.providers.find((p) => p.id === providerId);
  if (!provider) return { state, error: "Provider contoh tidak ditemukan." };
  const activeConns = provider.connections.filter((c) => c.active);
  const results = provider.models.map((model) => ({
    model,
    ok: activeConns.length > 0,
    label: activeConns.length > 0 ? "OK (simulasi lokal)" : "gagal — tidak ada koneksi aktif (contoh)",
  }));
  return { state: { ...state, testCount: state.testCount + 1 }, results };
}

// --- Combo ----------------------------------------------------------

export function createCombo(state, name, strategy, models) {
  const trimmed = (name || "").trim();
  if (!trimmed) return { state, error: "Nama combo wajib diisi." };
  if (state.combos.some((c) => c.name.toLowerCase() === trimmed.toLowerCase()))
    return { state, error: `Combo bernama "${trimmed}" sudah ada (contoh).` };
  const picked = (models || []).filter(Boolean);
  if (picked.length === 0) return { state, error: "Pilih minimal satu model contoh untuk combo ini." };
  const combo = { id: nextId("combo"), name: trimmed, strategy: strategy || "fallback", models: picked };
  return { state: { ...state, combos: [...state.combos, combo] }, combo };
}

export function deleteCombo(state, id) {
  return { ...state, combos: state.combos.filter((c) => c.id !== id) };
}

export function setComboStrategy(state, id, strategy) {
  return { ...state, combos: state.combos.map((c) => (c.id === id ? { ...c, strategy } : c)) };
}

/** Semua model contoh dari provider yang punya koneksi aktif. */
export function availableModels(state) {
  const out = [];
  for (const p of state.providers) {
    if (p.connections.some((c) => c.active)) out.push(...p.models);
  }
  return [...new Set(out)];
}

export function resetPreviewState() {
  return initialPreviewState();
}
