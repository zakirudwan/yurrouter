<script>
  // Detail provider v2 (?id=<providerId>): koneksi tersimpan, tambah
  // kunci API/cookie (tab Tunggal / Tambah Massal seperti
  // AddApiKeyModal legacy), impor massal akun Codex/Grok CLI, impor
  // otomatis Command Code CLI, jeda/lanjutkan, uji, hapus, dan daftar
  // model live per koneksi (on-demand). API sama dengan detail legacy:
  // POST /api/providers (+ /validate dulu), PUT/DELETE
  // /api/providers/:id, POST /api/providers/:id/test, GET
  // /api/providers/:id/models, POST /api/oauth/{codex,grok-cli}/
  // bulk-import, GET /api/oauth/commandcode/auto-import. OAuth
  // interaktif dan alias tetap di dashboard lama.
  import { onMount } from "svelte";
  import "../../../lib/page.css";
  import Skeleton from "../../../lib/components/Skeleton.svelte";
  import Icon from "../../../lib/components/Icon.svelte";
  import EmptyState from "../../../lib/components/EmptyState.svelte";
  import ConfirmDialog from "../../../lib/components/ConfirmDialog.svelte";
  import ProviderSettingsPanel from "../../../lib/components/ProviderSettingsPanel.svelte";
  import ProviderModelsPanel from "../../../lib/components/ProviderModelsPanel.svelte";
  import {
    bulkImportAccounts,
    assignProxyPool,
    fetchProxyPools,
    createProviderConnection,
    deleteProviderConnection,
    disableModels,
    enableDisabledEntry,
    fetchCommandCodeAutoImport,
    fetchDisabledModels,
    fetchStaticModels,
    fetchConnectionModels,
    fetchProviderNodes,
    fetchProvidersCatalog,
    testProviderConnection,
    updateProviderConnection,
    validateProviderKey,
  } from "../../../lib/api.js";
  import { canBulkAdd, parseAccountsInput, planBulkAdd } from "../../../lib/bulkAdd.js";
  import { canAddApiKey, connectionBadge, credentialLabel, providerEntries } from "../../../lib/providers.js";
  import ConnectionAllowlistEditor from "../../../lib/components/ConnectionAllowlistEditor.svelte";
  import {
    allowlistChipLabel,
    draftFromConnection,
    buildAllowlistPayload,
    clearAllowlistDraftIfSame,
    pruneAllowlistDrafts,
    disabledStorageAlias,
    otherDisabledKeys,
    disabledPanelRows,
    enabledModelsCurationWarning,
    isAllowlistEnforcedProvider,
    providerAllowlistSummary,
    matchingDisabledEntries,
    snapshotDisabledEntries,
    disabledPanelLoadError,
    panelCatalogModelIds,
    enabledWarningPrefixes,
    planDisableAll,
    knownDisabledKeys,
  } from "../../../lib/modelAllowlistDraft.js";
  import { fmtTime } from "../../../lib/format.js";

  let loading = $state(true);
  let error = $state("");
  let errorStatus = $state(0);
  let providerId = $state("");
  let entry = $state(null);
  let connections = $state([]);
  let notice = $state("");
  let busyId = $state("");
  let testResults = $state({});
  let modelsById = $state({});
  let deleteTarget = $state(null);
  // Batch D: draft allowlist per conn.id di parent (pola RTK) +
  // panel disabled per-provider (semua koneksi).
  let allowlistDrafts = $state({});
  let allowlistSaving = $state({});
  let allowlistErrors = $state({});
  let allowlistWarnings = $state({});
  let disabledByAlias = $state({});
  let staticModels = $state([]);
  let disabledError = $state("");
  let disabledNotice = $state("");
  let disabledBusy = $state(false);
  let blockModelId = $state("");
  let disabledConfirm = $state(null); // { title, message, confirmLabel, run }
  let deleteBusy = $state(false);
  let deleteError = $state("");
  let edit = $state(null);
  let editError = $state("");
  let updating = $state(false);
  let pools = $state(null);
  let poolError = $state("");
  let proxyDrafts = $state({});
  let proxyStatus = $state({});

  async function loadPools() {
    poolError = "";
    try { pools = await fetchProxyPools(); }
    catch (e) { poolError = e.message; }
  }

  function startEdit(conn) {
    editError = "";
    edit = {
      id: conn.id, name: conn.name || conn.displayName || conn.email || "",
      priority: conn.priority ?? 1, defaultModel: conn.defaultModel || "", isActive: conn.isActive !== false,
    };
  }

  async function saveEdit(event) {
    event.preventDefault();
    if (updating || !edit) return;
    const { id, name, priority, defaultModel, isActive } = edit;
    if (!name.trim()) { editError = "Nama koneksi wajib diisi."; return; }
    updating = true;
    editError = notice = "";
    try {
      await updateProviderConnection(id, { name: name.trim(), priority, defaultModel: defaultModel.trim(), isActive });
      edit = null;
      notice = "Koneksi diperbarui.";
      await refreshConnections().catch(() => { notice += " Gagal memuat ulang daftar koneksi."; });
    } catch (e) { editError = e.message; }
    finally { updating = false; }
  }

  async function saveProxy(id) {
    proxyStatus[id] = { busy: true };
    try {
      await assignProxyPool(providerId, id, proxyDrafts[id]);
      proxyStatus[id] = { message: "Proxy disimpan." };
      await refreshConnections();
      delete proxyDrafts[id];
    } catch (e) {
      proxyStatus[id] = { bad: true, message: proxyStatus[id].busy ? e.message : "Proxy disimpan, gagal memuat ulang koneksi." };
    }
  }

  // Form tambah koneksi.
  let formName = $state("");
  let formKey = $state("");
  let formPriority = $state(1);
  let formDefaultModel = $state("");
  let validating = $state(false);
  let saving = $state(false);
  let validation = $state(null); // { ok, message }
  let formError = $state("");

  // Tab Tunggal / Tambah Massal (sama AddApiKeyModal legacy).
  let addMode = $state("single"); // "single" | "bulk"
  let bulkText = $state("");
  let bulkPriority = $state(1);
  let bulkValidate = $state(false);
  let bulkSaving = $state(false);
  let bulkResult = $state(null); // { success, failed }
  let bulkError = $state("");

  // Impor otomatis Command Code CLI.
  let cliDetecting = $state(false);
  let cliError = $state("");

  // Impor massal akun Codex / Grok CLI.
  let importText = $state("");
  let importBusy = $state(false);
  let importError = $state("");
  let importResult = $state(null); // { success, failed, results }
  let importFileInfo = $state("");

  const ownConnections = $derived(
    connections
      .filter((c) => c.provider === providerId)
      .sort((a, b) => (a.priority ?? 999) - (b.priority ?? 999))
  );
  const addable = $derived(canAddApiKey(entry));
  const bulkable = $derived(addable && canBulkAdd(entry));
  const isCompatible = $derived(entry?.kind === "compatible");
  const isOllamaLocal = $derived(providerId === "ollama-local");
  const isCloudflareAi = $derived(providerId === "cloudflare-ai");
  const isBulkImportable = $derived(providerId === "codex" || providerId === "grok-cli");
  const keyLabel = $derived(credentialLabel(entry));
  const disabledKnownKeys = $derived(knownDisabledKeys([
    providerId, entry?.alias, entry?.prefix,
    ...ownConnections.map((c) => c?.providerSpecificData?.prefix),
  ]));
  const storageAlias = $derived(disabledStorageAlias({
    providerId, alias: entry?.alias, isCompatible,
  }));
  // Subset jujur: model chat katalog statis + live yang sudah dimuat.
  const catalogModelIds = $derived(panelCatalogModelIds({
    staticModels, providerId, alias: entry?.alias, liveModelsById: modelsById,
  }));
  const panelRows = $derived(disabledPanelRows({
    modelIds: catalogModelIds, disabledByAlias, keys: disabledKnownKeys,
  }));
  const otherKeys = $derived(otherDisabledKeys(disabledByAlias, disabledKnownKeys, storageAlias));
  const curationBanner = $derived(
    !isAllowlistEnforcedProvider(providerId)
      && ownConnections.some((c) => Array.isArray(c?.providerSpecificData?.enabledModels)
        && c.providerSpecificData.enabledModels.length > 0)
      ? enabledModelsCurationWarning(providerId, ["x"]) : null,
  );
  const providerSummary = $derived(
    ownConnections.length ? providerAllowlistSummary(ownConnections, providerId) : null,
  );
  const bulkPlaceholder = $derived(
    isCloudflareAi
      ? "nama1|sk-key1|acc123456\nnama2|sk-key2|def789012\nsk-key-saja-dinamai-otomatis"
      : providerId === "qoder" || providerId === "qoder-cn"
        ? "nama1|pt-xxxxx\nnama2|pt-yyyyy\npt-saja-dinamai-otomatis"
        : "nama1|sk-key1\nnama2|sk-key2\nsk-key-saja-dinamai-otomatis"
  );
  const importPlaceholder = $derived(
    providerId === "grok-cli"
      ? '[\n  {\n    "access_token": "eyJ0eXAiOiJhdCtqd3Qi...",\n    "refresh_token": "LZhriF9bf88pPykpXCuZ9...",\n    "id_token": "eyJ0eXAiOiJKV1QiLCJhbGci...",\n    "email": "akun1@example.com"\n  }\n]'
      : '[\n  {\n    "accessToken": "eyJhbGc...",\n    "refreshToken": "rt_...",\n    "idToken": "eyJhbGc...",\n    "email": "user@example.com"\n  }\n]'
  );

  async function load() {
    loading = true;
    error = "";
    try {
      providerId = new URLSearchParams(location.search).get("id") || "";
      const [providers, nodes] = await Promise.all([
        fetchProvidersCatalog(),
        fetchProviderNodes().catch(() => []),
      ]);
      connections = providers.connections;
      void loadPools();
      // Error disabled/katalog statis TIDAK ditelan jadi {}/[] diam:
      // panel ditandai tidak andal lewat disabledError.
      const loadErrors = [];
      [disabledByAlias, staticModels] = await Promise.all([
        fetchDisabledModels().catch((e) => {
          loadErrors.push(`gagal memuat model nonaktif (${e.message || "error"})`);
          return {};
        }),
        fetchStaticModels().catch((e) => {
          loadErrors.push(`gagal memuat katalog statis (${e.message || "error"})`);
          return [];
        }),
      ]);
      disabledError = disabledPanelLoadError(loadErrors);
      entry = providerEntries(providers.catalog, nodes).find((e) => e.id === providerId) || null;
      if (!entry && providerId) {
        // Provider tak ada di katalog terlihat (hidden / node embedding):
        // tetap tampilkan koneksinya dari data tersimpan.
        entry = { id: providerId, name: providerId, category: "other", kind: "registry" };
      }
    } catch (e) {
      error = e.message || "Gagal memuat provider.";
      errorStatus = e.status || 0;
    } finally {
      loading = false;
    }
  }

  async function refreshConnections() {
    const providers = await fetchProvidersCatalog();
    connections = providers.connections;
    const byId = Object.fromEntries(
      connections.filter((c) => c.provider === providerId).map((c) => [c.id, c]),
    );
    allowlistDrafts = pruneAllowlistDrafts(allowlistDrafts, byId);
  }

  // preserveError: refetch sesudah aksi parsial tidak menghapus error
  // aksi; sukses biasa membersihkan disabledError lama.
  async function refreshDisabled({ preserveError = false } = {}) {
    try {
      disabledByAlias = await fetchDisabledModels();
      if (!preserveError) disabledError = "";
      return true;
    } catch (e) {
      disabledError = disabledPanelLoadError([
        `gagal memuat ulang model nonaktif (${e.message || "error"})`,
      ]);
      return false;
    }
  }

  function setAllowlistDraft(conn, draft) {
    if (!draft) {
      const rest = { ...allowlistDrafts };
      delete rest[conn.id];
      allowlistDrafts = rest;
      return;
    }
    allowlistDrafts = { ...allowlistDrafts, [conn.id]: draft };
  }

  async function saveAllowlist(conn) {
    if (allowlistSaving[conn.id]) return;
    const draft = allowlistDrafts[conn.id] ?? draftFromConnection(conn);
    const built = buildAllowlistPayload(draft, conn);
    if (!built.ok) {
      allowlistErrors = { ...allowlistErrors, [conn.id]: built.error };
      return;
    }
    if (built.omit) {
      setAllowlistDraft(conn, null);
      return;
    }
    allowlistSaving = { ...allowlistSaving, [conn.id]: true };
    allowlistErrors = { ...allowlistErrors, [conn.id]: "" };
    allowlistWarnings = { ...allowlistWarnings, [conn.id]: [] };
    let data;
    try {
      data = await updateProviderConnection(conn.id, built.payload);
    } catch (e) {
      // Error simpan jujur, draft dipertahankan.
      allowlistErrors = { ...allowlistErrors, [conn.id]: e.message || "Gagal menyimpan daftar model." };
      allowlistSaving = { ...allowlistSaving, [conn.id]: false };
      return;
    }
    // Simpan SUDAH sukses: kegagalan refresh dipisah, bukan error simpan.
    try {
      await refreshConnections();
    } catch (e) {
      allowlistWarnings = {
        ...allowlistWarnings,
        [conn.id]: [
          ...(data?.warnings || []),
          `Daftar model tersimpan, tapi gagal memuat ulang koneksi (${e.message || "error"}) — muat ulang halaman untuk melihat keadaan terbaru.`,
        ],
      };
      allowlistDrafts = clearAllowlistDraftIfSame(allowlistDrafts, conn.id, draft);
      notice = "Daftar model koneksi disimpan (refresh gagal).";
      allowlistSaving = { ...allowlistSaving, [conn.id]: false };
      return;
    }
    try {
      // Draft dipertahankan bila user mengedit lagi saat simpan jalan.
      allowlistDrafts = clearAllowlistDraftIfSame(allowlistDrafts, conn.id, draft);
      if (data?.warnings?.length) {
        allowlistWarnings = { ...allowlistWarnings, [conn.id]: data.warnings };
      }
      notice = "Daftar model koneksi disimpan.";
    } finally {
      allowlistSaving = { ...allowlistSaving, [conn.id]: false };
    }
  }

  async function toggleDisabledModel(row) {
    if (disabledBusy) return;
    disabledBusy = true;
    disabledError = "";
    disabledNotice = "";
    try {
      if (row.disabled) {
        const entries = matchingDisabledEntries(disabledByAlias, disabledKnownKeys, row.id);
        const failures = [];
        for (const entry of entries) {
          try {
            await enableDisabledEntry(entry.key, entry.id);
          } catch (e) {
            failures.push(`${entry.key}/${entry.id}: ${e.message}`);
          }
        }
        if (failures.length) disabledError = `Gagal mengizinkan sebagian: ${failures.join("; ")}`;
        else disabledNotice = `${row.id} diizinkan kembali.`;
      } else {
        await disableModels(storageAlias, [row.id]);
        disabledNotice = `${row.id} diblokir (routing + listing, semua koneksi provider ini).`;
      }
    } catch (e) {
      disabledError = e.message || "Gagal mengubah status model.";
    } finally {
      disabledBusy = false;
      await refreshDisabled({ preserveError: true });
    }
  }

  async function blockManualModel() {
    const id = blockModelId.trim();
    if (!id || disabledBusy) return;
    disabledBusy = true;
    disabledError = "";
    disabledNotice = "";
    try {
      await disableModels(storageAlias, [id]);
      blockModelId = "";
      disabledNotice = `${id} diblokir (routing + listing, semua koneksi provider ini).`;
    } catch (e) {
      disabledError = e.message || "Gagal memblokir model.";
    } finally {
      disabledBusy = false;
      await refreshDisabled({ preserveError: true });
    }
  }

  function confirmBlockAll() {
    const plan = planDisableAll(catalogModelIds, disabledByAlias, disabledKnownKeys);
    if (!plan.ids.length) return;
    disabledConfirm = {
      title: "Blokir semua model yang tampil?",
      message: `Blokir ${plan.ids.length} model yang tampil di panel (subset katalog statis + live yang sudah dimuat, bukan semua model provider)? Model terblokir tidak bisa routing dan tidak tampil di listing, untuk semua koneksi provider ini.`,
      confirmLabel: `Blokir ${plan.ids.length} model`,
      run: async () => {
        let done = 0;
        const failures = [];
        for (const chunk of plan.chunks) {
          try {
            await disableModels(storageAlias, chunk);
            done += chunk.length;
          } catch (e) {
            failures.push(e.message);
          }
        }
        if (failures.length) {
          disabledError = `Blokir semua parsial: ${done} dari ${plan.ids.length} berhasil (${failures.join("; ")}).`;
        } else {
          disabledNotice = `${done} model diblokir.`;
        }
      },
    };
  }

  function confirmAllowAll() {
    // Snapshot per-entri saat confirm: hapus hanya entri ini, bukan
    // clear-all kunci — entri provider lain yang prefix-nya tabrakan /
    // ditambah sesudah snapshot tetap utuh.
    const snapshot = snapshotDisabledEntries(disabledByAlias, disabledKnownKeys);
    if (!snapshot.length) return;
    const keys = [...new Set(snapshot.map((entry) => entry.key))];
    disabledConfirm = {
      title: "Izinkan semua model?",
      message: `Izinkan kembali ${snapshot.length} entri model terblokir provider ini (${keys.length} kunci: ${keys.join(", ")})?`,
      confirmLabel: "Izinkan semua",
      run: async () => {
        const failures = [];
        for (const entry of snapshot) {
          try {
            await enableDisabledEntry(entry.key, entry.id);
          } catch (e) {
            failures.push(`${entry.key}/${entry.id}: ${e.message}`);
          }
        }
        if (failures.length) disabledError = `Izinkan semua parsial, entri gagal: ${failures.join("; ")}`;
        else disabledNotice = "Semua model provider ini diizinkan kembali.";
      },
    };
  }

  async function runDisabledConfirm() {
    const target = disabledConfirm;
    if (!target || disabledBusy) return;
    disabledBusy = true;
    disabledError = "";
    disabledNotice = "";
    try {
      await target.run();
    } catch (e) {
      disabledError = e.message || "Gagal menjalankan aksi.";
    } finally {
      disabledBusy = false;
      disabledConfirm = null;
      await refreshDisabled({ preserveError: true });
    }
  }

  async function validateKey() {
    validating = true;
    validation = null;
    try {
      const data = await validateProviderKey({ provider: providerId, apiKey: formKey });
      validation = data?.valid
        ? { ok: true, message: `${keyLabel} valid.` }
        : { ok: false, message: data?.error || `${keyLabel} tidak valid.` };
      return !!data?.valid;
    } catch (e) {
      validation = { ok: false, message: e.message || "Validasi gagal." };
      return false;
    } finally {
      validating = false;
    }
  }

  async function addConnection(event) {
    event.preventDefault();
    formError = "";
    notice = "";
    if (!isOllamaLocal && !formName.trim()) {
      formError = "Nama koneksi wajib diisi.";
      return;
    }
    if (!isOllamaLocal && !formKey.trim()) {
      formError = `${keyLabel} wajib diisi.`;
      return;
    }
    if (isCompatible && !formDefaultModel.trim()) {
      formError = "Model bawaan wajib diisi untuk node compatible.";
      return;
    }
    saving = true;
    try {
      // Seperti legacy: validasi dulu, simpan apa pun hasilnya —
      // status koneksi "active" bila valid, "unknown" bila tidak.
      let isValid = false;
      if (formKey.trim()) isValid = await validateKey();
      await createProviderConnection({
        provider: providerId,
        name: formName.trim() || (isOllamaLocal ? "Ollama Local" : ""),
        apiKey: formKey,
        priority: Number(formPriority) || 1,
        ...(isCompatible ? { defaultModel: formDefaultModel.trim() } : {}),
        testStatus: isValid ? "active" : "unknown",
      });
      formName = "";
      formKey = "";
      formDefaultModel = "";
      validation = null;
      notice = isValid
        ? "Koneksi ditambahkan dan kuncinya valid."
        : "Koneksi ditambahkan. Kuncinya belum terverifikasi — uji dari daftar koneksi.";
      await refreshConnections();
    } catch (e) {
      formError = e.message || "Gagal menambah koneksi.";
    } finally {
      saving = false;
    }
  }

  // Tambah massal: nama direncanakan bebas tabrakan terhadap koneksi
  // tersimpan (backend upsert berdasarkan nama), validasi tiap kunci
  // hanya bila checkbox dinyalakan — sama persis legacy.
  async function addBulk(event) {
    event.preventDefault();
    bulkError = "";
    bulkResult = null;
    notice = "";
    if (isCompatible && !formDefaultModel.trim()) {
      bulkError = "Model bawaan wajib diisi untuk node compatible.";
      return;
    }
    const plan = planBulkAdd(
      bulkText.split("\n"),
      ownConnections.map((c) => c.name),
      { isCloudflareAi }
    );
    if (!plan.length) {
      bulkError = "Tidak ada baris kunci yang bisa ditambahkan.";
      return;
    }
    bulkSaving = true;
    let success = 0;
    let failed = 0;
    for (const item of plan) {
      try {
        let isValid = false;
        if (bulkValidate) {
          try {
            const vdata = await validateProviderKey({
              provider: providerId,
              apiKey: item.apiKey,
              ...(item.providerSpecificData
                ? { providerSpecificData: item.providerSpecificData }
                : {}),
            });
            isValid = !!vdata?.valid;
          } catch {
            isValid = false;
          }
        }
        await createProviderConnection({
          provider: providerId,
          apiKey: item.apiKey,
          name: item.name,
          priority: Math.max(1, Number(bulkPriority) || 1),
          ...(isCompatible ? { defaultModel: formDefaultModel.trim() } : {}),
          testStatus: isValid ? "active" : "unknown",
          ...(item.providerSpecificData
            ? { providerSpecificData: item.providerSpecificData }
            : {}),
        });
        success += 1;
      } catch {
        failed += 1;
      }
    }
    bulkSaving = false;
    bulkResult = { success, failed };
    if (success > 0) {
      bulkText = "";
      await refreshConnections().catch(() => {});
    }
  }

  async function importFromCli() {
    cliDetecting = true;
    cliError = "";
    try {
      const data = await fetchCommandCodeAutoImport();
      if (data?.found && data.apiKey) {
        formName = formName || data.userName || data.keyName || "CommandCode CLI";
        formKey = data.apiKey;
        notice = "Kunci Command Code CLI terimpor ke formulir — periksa lalu tambah koneksi.";
      } else {
        cliError = data?.error || "Kredensial Command Code tidak ditemukan";
      }
    } catch (e) {
      cliError = e.message || "Gagal mengimpor otomatis dari Command Code CLI";
    } finally {
      cliDetecting = false;
    }
  }

  async function submitImport(event) {
    event.preventDefault();
    importError = "";
    importResult = null;
    let accounts;
    try {
      accounts = parseAccountsInput(importText);
    } catch (e) {
      importError = `JSON tidak valid: ${e.message}`;
      return;
    }
    if (!accounts.length) {
      importError = "Tidak ada akun di input.";
      return;
    }
    importBusy = true;
    try {
      const data = await bulkImportAccounts(providerId, accounts);
      importResult = data;
      if (data?.success > 0) {
        importText = "";
        importFileInfo = "";
        await refreshConnections().catch(() => {});
      }
    } catch (e) {
      importError = e.message || "Impor gagal.";
    } finally {
      importBusy = false;
    }
  }

  // Unggah berkas .json (Grok CLI legacy): gabung semua akun dari
  // berkas terpilih ke textarea supaya bisa diperiksa sebelum impor.
  async function onImportFiles(event) {
    const files = Array.from(event.currentTarget.files || []);
    event.currentTarget.value = "";
    if (!files.length) return;
    importError = "";
    const jsonFiles = files.filter(
      (f) => f.name.endsWith(".json") || f.type === "application/json" || f.type === ""
    );
    if (!jsonFiles.length) {
      importError = "Pilih berkas .json yang valid.";
      return;
    }
    try {
      const all = [];
      for (const file of jsonFiles) {
        all.push(...parseAccountsInput(await file.text()));
      }
      if (!all.length) {
        importError = "Tidak ada akun di berkas terpilih.";
        return;
      }
      importText = JSON.stringify(all, null, 2);
      importFileInfo = `${jsonFiles.length} berkas, ${all.length} akun siap diimpor.`;
    } catch (e) {
      importError = `Gagal membaca berkas: ${e.message}`;
    }
  }

  async function toggleConnection(conn) {
    busyId = conn.id;
    error = "";
    try {
      await updateProviderConnection(conn.id, { isActive: conn.isActive === false });
      await refreshConnections();
    } catch (e) {
      error = e.message || "Gagal mengubah koneksi.";
    } finally {
      busyId = "";
    }
  }

  async function testConnection(conn) {
    busyId = conn.id;
    testResults = { ...testResults, [conn.id]: { state: "testing" } };
    try {
      const data = await testProviderConnection(conn.id);
      testResults = {
        ...testResults,
        [conn.id]: data?.valid
          ? { state: "ok", message: "Uji lolos." }
          : { state: "error", message: data?.error || "Uji gagal." },
      };
      await refreshConnections();
    } catch (e) {
      testResults = {
        ...testResults,
        [conn.id]: { state: "error", message: e.message || "Uji gagal." },
      };
    } finally {
      busyId = "";
    }
  }

  async function loadModels(conn) {
    busyId = conn.id;
    modelsById = { ...modelsById, [conn.id]: { state: "loading", models: [] } };
    try {
      const models = await fetchConnectionModels(conn.id);
      modelsById = { ...modelsById, [conn.id]: { state: "ok", models } };
    } catch (e) {
      modelsById = {
        ...modelsById,
        [conn.id]: { state: "error", models: [], message: e.message || "Gagal memuat model." },
      };
    } finally {
      busyId = "";
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    deleteBusy = true;
    deleteError = "";
    try {
      await deleteProviderConnection(deleteTarget.id);
      deleteTarget = null;
      notice = "Koneksi dihapus.";
      await refreshConnections();
    } catch (e) {
      deleteError = e.message || "Gagal menghapus koneksi.";
    } finally {
      deleteBusy = false;
    }
  }

  onMount(load);
</script>

<svelte:head><title>{entry?.name || "Penyedia"} — YurRouter</title></svelte:head>

<header class="yr-page-head">
  <div>
    <h1 class="yr-title">{entry?.name || providerId || "Penyedia"}</h1>
    <p class="yr-lede">
      {#if entry}
        <code>{entry.id}</code>
        {#if entry.alias && entry.alias !== entry.id} · alias <code>{entry.alias}</code>{/if}
        {#if entry.categoryLabel} · {entry.categoryLabel}{/if}
        {#if entry.baseUrl} · <span class="yr-break">{entry.baseUrl}</span>{/if}
      {:else}
        Detail provider dan koneksinya.
      {/if}
    </p>
  </div>
  <div class="yr-head-actions">
    <a class="yr-btn ghost yr-transition" href="/v2/providers/">
      <Icon name="arrow_back" size={15} /> Semua provider
    </a>
    {#if providerId}
      <a class="yr-btn ghost yr-transition" href={`/dashboard/providers/${encodeURIComponent(providerId)}`}>
        Detail lengkap di dashboard lama
      </a>
    {/if}
  </div>
</header>

{#if loading}
  <Skeleton label="Memuat provider" />
{:else if error && !entry}
  <EmptyState title={error}>
    {#if errorStatus === 401}
      <a class="yr-btn primary yr-transition" href="/login">Masuk lagi</a>
    {:else}
      <button type="button" class="yr-btn primary yr-transition" onclick={load}>Coba lagi</button>
    {/if}
  </EmptyState>
{:else if !providerId}
  <EmptyState title="Provider tidak dipilih" desc="Buka provider dari daftar untuk melihat koneksinya.">
    <a class="yr-btn primary yr-transition" href="/v2/providers/">Ke daftar provider</a>
  </EmptyState>
{:else}
  {#if error}
    <div class="yr-notice error" role="alert">
      <Icon name="warning" size={16} />
      <p>{error}</p>
    </div>
  {/if}
  {#if notice}
    <div class="yr-notice ok" role="status">
      <Icon name="check" size={16} />
      <p>{notice}</p>
    </div>
  {/if}
  {#if entry?.tosAvoid}
    <div class="yr-notice warn" role="note">
      <Icon name="warning" size={16} />
      <p>
        Provider ini memakai sesi langganan yang tidak dilisensikan resmi untuk proxy/router —
        penggunaannya bisa melanggar ketentuan upstream dan akun bisa dibatasi.
      </p>
    </div>
  {/if}

  {#if providerSummary && providerSummary.explicit > 0}
    <p role="status" class="connection-note">{providerSummary.label}</p>
  {/if}
  {#if curationBanner}
    <div class="yr-notice warn" role="note">
      <Icon name="warning" size={16} />
      <p>{curationBanner}</p>
    </div>
  {/if}

  <section class="yr-panel" aria-label="Koneksi tersimpan">
    <div class="yr-panel-head">
      <span class="yr-chip" style="background:var(--yr-menu-providers-soft);color:var(--yr-menu-providers)">
        <Icon name="dns" size={16} />
      </span>
      <h2>Koneksi</h2>
      <span class="yr-tag">{ownConnections.length}</span>
    </div>

    {#if ownConnections.length === 0}
      <p class="yr-panel-desc">
        {#if entry?.noAuth}
          Provider ini bisa dipakai tanpa kunci, jadi belum ada koneksi tersimpan.
        {:else if addable}
          Belum ada koneksi. Tambahkan {keyLabel.toLowerCase()} pertamamu di bawah.
        {:else}
          Belum ada koneksi. Provider ini masuk lewat OAuth di dashboard lama.
        {/if}
      </p>
    {:else}
      <ul class="yr-list">
        {#each ownConnections as conn (conn.id)}
          {@const badge = connectionBadge(conn)}
          {@const test = testResults[conn.id]}
          {@const modelState = modelsById[conn.id]}
          <li class="connection">
            <div class="connection-head">
              <div class="yr-list-main">
                <div class="connection-name">{conn.name || conn.email || conn.displayName || conn.id}</div>
                <div class="yr-small yr-break">
                  {conn.authType || "apikey"} · prioritas {conn.priority ?? "—"}
                  {#if conn.defaultModel} · model bawaan <code>{conn.defaultModel}</code>{/if}
                  {#if conn.lastError} · error terakhir: {conn.lastError}{/if}
                  {#if conn.lastErrorAt} ({fmtTime(conn.lastErrorAt)}){/if}
                </div>
              </div>
              <span class="yr-tag {badge.tone}"><span class="yr-dot"></span>{badge.label}</span>
            </div>
            <div class="connection-actions">
              <button type="button" class="yr-btn ghost small allowlist-btn" disabled={updating || !!edit || busyId === conn.id}
                onclick={() => startEdit(conn)}>Edit koneksi</button>
              <button
                type="button"
                class="yr-btn ghost small yr-transition"
                disabled={busyId === conn.id || edit?.id === conn.id}
                onclick={() => toggleConnection(conn)}
              >
                <Icon name={conn.isActive === false ? "play_arrow" : "pause"} size={14} />
                {conn.isActive === false ? "Aktifkan" : "Nonaktifkan"}
              </button>
              <button
                type="button"
                class="yr-btn ghost small yr-transition"
                disabled={busyId === conn.id}
                onclick={() => testConnection(conn)}
              >
                <Icon name="bolt" size={14} />
                {test?.state === "testing" ? "Menguji…" : "Uji koneksi"}
              </button>
              <button
                type="button"
                class="yr-btn ghost small yr-transition"
                disabled={busyId === conn.id}
                onclick={() => loadModels(conn)}
              >
                <Icon name="layers" size={14} />
                {modelState?.state === "loading" ? "Memuat model…" : "Lihat model"}
              </button>
              <button
                type="button"
                class="yr-btn danger-ghost small yr-transition"
                disabled={busyId === conn.id || edit?.id === conn.id || proxyStatus[conn.id]?.busy}
                onclick={() => {
                  deleteTarget = conn;
                  deleteError = "";
                }}
              >
                <Icon name="delete" size={14} /> Hapus
              </button>
            </div>
            {#if edit?.id === conn.id}
              <form class="edit-grid" onsubmit={saveEdit}>
                <label>Nama koneksi<input class="yr-input" required bind:value={edit.name} disabled={updating} /></label>
                <label>Prioritas<input class="yr-input" type="number" min="1" required bind:value={edit.priority} disabled={updating} /></label>
                <label>Model bawaan<input class="yr-input" bind:value={edit.defaultModel} disabled={updating} /></label>
                <label class="check-row"><input type="checkbox" bind:checked={edit.isActive} disabled={updating} /> Aktif</label>
                <div class="connection-actions">
                  <button class="yr-btn primary" disabled={updating}>{updating ? "Menyimpan…" : "Simpan"}</button>
                  <button class="yr-btn ghost" type="button" disabled={updating} onclick={() => edit = null}>Batal</button>
                </div>
              </form>
              {#if editError}<p class="connection-note bad" role="alert">{editError}</p>{/if}
            {/if}
            {#if pools}
              {@const current = conn.providerSpecificData?.proxyPoolId || ""}
              {@const status = proxyStatus[conn.id]}
              <div class="connection-actions proxy">
                <label>Proxy pool
                  <select class="yr-select" value={proxyDrafts[conn.id] ?? current} disabled={status?.busy || (!pools.length && !current)}
                    onchange={(e) => { proxyDrafts[conn.id] = e.currentTarget.value; delete proxyStatus[conn.id]; }}>
                    <option value="">—</option>
                    {#if current && !pools.some(p => p.id === current)}<option value={current} disabled>Pool tidak tersedia</option>{/if}
                    {#each pools as pool}<option value={pool.id}>{pool.name || pool.id}</option>{/each}
                  </select>
                </label>
                <button class="yr-btn ghost" disabled={status?.busy || (proxyDrafts[conn.id] ?? current) === current}
                  onclick={() => saveProxy(conn.id)}>{status?.busy ? "Menyimpan…" : "Simpan proxy"}</button>
              </div>
              {#if !pools.length}<p class="connection-note">Belum ada pool aktif.</p>{/if}
              {#if conn.providerSpecificData?.connectionProxyEnabled}<p class="connection-note">Menyimpan pool akan mengganti proxy manual.</p>{/if}
              {#if status?.message}<p class="connection-note" class:bad={status.bad} role="status">{status.message}</p>{/if}
            {/if}
            {#if test && test.state !== "testing"}
              <p class="connection-note" class:bad={test.state === "error"}>{test.message}</p>
            {/if}
            {#if modelState?.state === "error"}
              <p class="connection-note bad">{modelState.message}</p>
            {:else if modelState?.state === "ok"}
              {#if modelState.models.length === 0}
                <p class="connection-note">Provider tidak mengembalikan daftar model.</p>
              {:else}
                <div class="model-tags">
                  {#each modelState.models.slice(0, 60) as model (model.id || model.name)}
                    <span class="yr-tag"><code>{model.id || model.name}</code></span>
                  {/each}
                  {#if modelState.models.length > 60}
                    <span class="yr-tag">+{modelState.models.length - 60} lagi</span>
                  {/if}
                </div>
              {/if}
            {/if}
            <details class="allowlist-details">
              <summary class="allowlist-summary">
                Daftar model: {allowlistChipLabel(conn, allowlistDrafts[conn.id] ?? null)}
              </summary>
              <ConnectionAllowlistEditor
                connection={conn}
                draft={allowlistDrafts[conn.id] ?? null}
                saving={!!allowlistSaving[conn.id]}
                error={allowlistErrors[conn.id] || ""}
                warnings={allowlistWarnings[conn.id] || []}
                warningPrefixes={enabledWarningPrefixes({
                  providerId, alias: entry?.alias, prefix: entry?.prefix, connection: conn,
                })}
                onDraft={(draft) => setAllowlistDraft(conn, draft)}
                onSave={() => saveAllowlist(conn)}
                onCancel={() => setAllowlistDraft(conn, null)}
              />
            </details>
          </li>
        {/each}
      </ul>
    {/if}
  </section>

  {#if poolError && ownConnections.length}
    <p class="connection-note bad" role="alert">Proxy pool: {poolError} <button class="yr-btn ghost" onclick={loadPools}>Coba lagi</button></p>
  {/if}
  <ProviderSettingsPanel {providerId} connections={ownConnections} />
  <ProviderModelsPanel {providerId} {storageAlias} {isCompatible} connections={ownConnections} />

  <section class="yr-panel" aria-label="Nonaktifkan model">
    <div class="yr-panel-head">
      <span class="yr-chip" style="background:var(--yr-menu-providers-soft);color:var(--yr-menu-providers)">
        <Icon name="block" size={16} />
      </span>
      <h2>Nonaktifkan model (semua koneksi provider ini)</h2>
    </div>
    <p class="yr-panel-desc">
      Model terblokir tidak bisa routing dan tidak tampil di listing.
      Entri kanonik <code>search</code>/<code>fetch</code> memblokir web search/fetch provider ini.
      Daftar di bawah adalah subset katalog statis model chat + katalog live yang sudah
      dimuat per koneksi — bukan semua model provider.
    </p>
    {#if disabledError}
      <p role="alert" class="connection-note bad">{disabledError}</p>
    {/if}
    {#if disabledNotice}
      <p role="status" class="connection-note">{disabledNotice}</p>
    {/if}
    <div class="disabled-actions">
      <button type="button" class="yr-btn ghost yr-transition allowlist-btn"
        disabled={disabledBusy || !catalogModelIds.length} onclick={confirmBlockAll}>
        Blokir semua yang tampil
      </button>
      <button type="button" class="yr-btn ghost yr-transition allowlist-btn"
        disabled={disabledBusy} onclick={confirmAllowAll}>
        Izinkan semua
      </button>
    </div>
    <div class="disabled-manual">
      <label for="block-model-id">Blokir model berdasarkan id</label>
      <input id="block-model-id" class="yr-input allowlist-input" type="text"
        placeholder="mis. search, fetch, atau id model" bind:value={blockModelId}
        autocomplete="off" spellcheck="false" />
      <button type="button" class="yr-btn primary yr-transition allowlist-btn"
        disabled={disabledBusy || !blockModelId.trim()} onclick={blockManualModel}>
        Blokir
      </button>
    </div>
    {#if panelRows.length === 0}
      <p class="yr-panel-desc">Belum ada katalog model untuk provider ini; blokir berdasarkan id di atas.</p>
    {:else}
      <ul class="yr-list">
        {#each panelRows as row (row.id)}
          <li class="disabled-row">
            <span class="disabled-id">
              <code>{row.id}</code>
              {#if row.orphan}<span class="yr-tag">di luar katalog</span>{/if}
              {#if row.searchFetch}<span class="yr-tag">search/fetch</span>{/if}
              {#if row.disabled}<span class="yr-tag">terblokir</span>{/if}
            </span>
            <button type="button" class="yr-btn ghost yr-transition allowlist-btn"
              disabled={disabledBusy}
              aria-label={row.disabled ? `Izinkan ${row.id}` : `Blokir ${row.id}`}
              onclick={() => toggleDisabledModel(row)}>
              {row.disabled ? "Izinkan" : "Blokir"}
            </button>
          </li>
        {/each}
      </ul>
    {/if}
    {#if otherKeys.length}
      <p class="yr-panel-desc">Kunci lain yang dikenal (read-only, diubah lewat Blokir/Izinkan di atas):</p>
      <ul class="yr-list">
        {#each otherKeys as other (other.key)}
          <li class="disabled-row">
            <span class="disabled-id"><code>{other.key}</code>: {other.ids.join(", ")}</span>
          </li>
        {/each}
      </ul>
    {/if}
  </section>

  {#if addable}
    <section class="yr-panel" aria-label="Tambah koneksi">
      <div class="yr-panel-head">
        <span class="yr-chip" style="background:var(--yr-menu-providers-soft);color:var(--yr-menu-providers)">
          <Icon name="add" size={16} />
        </span>
        <h2>Tambah koneksi {keyLabel.toLowerCase()}</h2>
      </div>
      <p class="yr-panel-desc">
        Kunci divalidasi ke provider sebelum disimpan. Bila validasi gagal, koneksi tetap
        disimpan dengan status belum terverifikasi — sama seperti dashboard lama.
      </p>
      {#if bulkable}
        <!-- Tab Tunggal / Tambah Massal. Disembunyikan untuk kredensial
             AWS (bedrock): baris massal hanya membawa kunci. -->
        <div class="add-tabs" role="tablist" aria-label="Mode tambah kunci">
          <button
            type="button"
            role="tab"
            class="add-tab yr-transition"
            class:active={addMode === "single"}
            aria-selected={addMode === "single"}
            onclick={() => {
              addMode = "single";
              bulkResult = null;
            }}
          >
            Tunggal
          </button>
          <button
            type="button"
            role="tab"
            class="add-tab yr-transition"
            class:active={addMode === "bulk"}
            aria-selected={addMode === "bulk"}
            onclick={() => {
              addMode = "bulk";
              bulkResult = null;
            }}
          >
            Tambah Massal
          </button>
        </div>
      {/if}
      {#if bulkable && addMode === "bulk"}
        <form onsubmit={addBulk}>
          <p class="yr-panel-desc">
            {#if isCloudflareAi}
              Satu kunci per baris. Format: <code>nama|apiKey|accountId</code> atau hanya
              <code>apiKey</code> (dinamai otomatis).
            {:else if providerId === "qoder" || providerId === "qoder-cn"}
              Satu PAT per baris. Format: <code>nama|pt-...</code> atau hanya <code>pt-...</code>
              (dinamai otomatis).
            {:else}
              Satu kunci per baris. Format: <code>nama|apiKey</code> atau hanya <code>apiKey</code>
              (dinamai otomatis).
            {/if}
          </p>
          <div class="yr-field bulk-field">
            <label for="bulk-keys">Daftar {keyLabel.toLowerCase()}, satu per baris</label>
            <textarea
              id="bulk-keys"
              class="yr-textarea bulk-textarea"
              placeholder={bulkPlaceholder}
              bind:value={bulkText}
              autocomplete="off"
              spellcheck="false"
            ></textarea>
          </div>
          <div class="yr-form-grid">
            <div class="yr-field">
              <label for="bulk-priority">Prioritas</label>
              <input id="bulk-priority" class="yr-input" type="number" min="1" bind:value={bulkPriority} />
              <span class="yr-hint">Dipakai semua entri. Angka kecil dipakai duluan.</span>
            </div>
            {#if isCompatible}
              <div class="yr-field">
                <label for="bulk-model">Model bawaan</label>
                <input
                  id="bulk-model"
                  class="yr-input"
                  type="text"
                  placeholder="mis. gpt-4o-mini"
                  bind:value={formDefaultModel}
                  autocomplete="off"
                />
              </div>
            {/if}
          </div>
          <label class="check-row">
            <input type="checkbox" bind:checked={bulkValidate} />
            <span>Validasi setiap kunci sebelum menyimpan (lebih lambat)</span>
          </label>
          {#if bulkResult}
            <p class="connection-note" class:bad={bulkResult.failed > 0} role="status">
              ✓ {bulkResult.success} ditambahkan{bulkResult.failed > 0
                ? `, ✗ ${bulkResult.failed} gagal`
                : ""}
            </p>
          {/if}
          {#if bulkError}
            <p class="connection-note bad" role="alert">{bulkError}</p>
          {/if}
          <div class="yr-form-actions">
            <button
              type="submit"
              class="yr-btn primary yr-transition"
              disabled={bulkSaving || !bulkText.trim()}
            >
              {bulkSaving ? "Menambahkan…" : "Tambahkan Semua Kunci"}
            </button>
          </div>
        </form>
      {:else}
      <form onsubmit={addConnection}>
        <div class="yr-form-grid">
          <div class="yr-field">
            <label for="conn-name">Nama koneksi</label>
            <input
              id="conn-name"
              class="yr-input"
              type="text"
              placeholder="mis. Akun utama"
              bind:value={formName}
              autocomplete="off"
            />
          </div>
          <div class="yr-field">
            <label for="conn-key">{keyLabel}</label>
            <input
              id="conn-key"
              class="yr-input"
              type="password"
              placeholder={entry?.category === "webCookie" ? "Tempel nilai cookie sesi" : "Tempel kunci API"}
              bind:value={formKey}
              autocomplete="off"
            />
          </div>
          <div class="yr-field">
            <label for="conn-priority">Prioritas</label>
            <input id="conn-priority" class="yr-input" type="number" min="1" bind:value={formPriority} />
            <span class="yr-hint">Angka kecil dipakai duluan.</span>
          </div>
          {#if isCompatible}
            <div class="yr-field">
              <label for="conn-model">Model bawaan</label>
              <input
                id="conn-model"
                class="yr-input"
                type="text"
                placeholder="mis. gpt-4o-mini"
                bind:value={formDefaultModel}
                autocomplete="off"
              />
            </div>
          {/if}
        </div>
        {#if providerId === "commandcode"}
          <div class="cli-box">
            <div class="cli-text">
              <p class="cli-title">Command Code CLI terdeteksi?</p>
              <p class="cli-desc">Impor kunci API langsung dari ~/.commandcode/auth.json</p>
              {#if cliError}<p class="connection-note bad" role="alert">{cliError}</p>{/if}
            </div>
            <button
              type="button"
              class="yr-btn ghost small yr-transition"
              disabled={cliDetecting || saving}
              onclick={importFromCli}
            >
              {cliDetecting ? "Mengimpor…" : "Impor dari CLI"}
            </button>
          </div>
        {/if}
        {#if validation}
          <p class="connection-note" class:bad={!validation.ok} role="status">{validation.message}</p>
        {/if}
        {#if formError}
          <p class="connection-note bad" role="alert">{formError}</p>
        {/if}
        <div class="yr-form-actions">
          <button type="submit" class="yr-btn primary yr-transition" disabled={saving || validating}>
            {saving ? "Menyimpan…" : "Tambah koneksi"}
          </button>
          <button
            type="button"
            class="yr-btn ghost yr-transition"
            disabled={saving || validating || !formKey.trim()}
            onclick={validateKey}
          >
            {validating ? "Memvalidasi…" : "Validasi saja"}
          </button>
        </div>
      </form>
      {/if}
    </section>
  {:else}
    <section class="yr-panel" aria-label="Cara menghubungkan">
      <div class="yr-panel-head">
        <span class="yr-chip" style="background:var(--yr-menu-providers-soft);color:var(--yr-menu-providers)">
          <Icon name="lock" size={16} />
        </span>
        <h2>Hubungkan lewat dashboard lama</h2>
      </div>
      <p class="yr-panel-desc">
        {#if entry?.noAuth}
          Provider ini tidak butuh kunci — modelnya langsung bisa dipakai routing.
        {:else}
          Provider ini masuk lewat OAuth (atau cara khusus lain) yang belum pindah ke v2.
          Koneksi yang sudah ada tetap bisa diuji, dinonaktifkan, dan dihapus dari sini.
        {/if}
      </p>
      <div class="yr-form-actions">
        <a class="yr-btn primary yr-transition" href={`/dashboard/providers/${encodeURIComponent(providerId)}`}>
          Buka di dashboard lama
        </a>
      </div>
    </section>
  {/if}

  {#if isBulkImportable}
    <section class="yr-panel" aria-label="Impor massal akun">
      <div class="yr-panel-head">
        <span class="yr-chip" style="background:var(--yr-menu-providers-soft);color:var(--yr-menu-providers)">
          <Icon name="playlist_add" size={16} />
        </span>
        <h2>Impor massal akun {entry?.name || providerId}</h2>
      </div>
      <p class="yr-panel-desc">
        {#if providerId === "grok-cli"}
          Unggah beberapa berkas .json atau tempel array / objek JSON akun Grok CLI
          (access_token, refresh_token, id_token).
        {:else}
          Tempel array objek JSON akun Codex. Tiap akun wajib berisi accessToken
          (idealnya juga refreshToken dan idToken).
        {/if}
      </p>
      <form onsubmit={submitImport}>
        <div class="yr-field bulk-field">
          <label for="import-json">JSON akun</label>
          <textarea
            id="import-json"
            class="yr-textarea bulk-textarea import-textarea"
            placeholder={importPlaceholder}
            bind:value={importText}
            autocomplete="off"
            spellcheck="false"
            disabled={importBusy}
          ></textarea>
        </div>
        {#if importFileInfo}
          <p class="connection-note" role="status">{importFileInfo}</p>
        {/if}
        {#if importError}
          <p class="connection-note bad" role="alert">{importError}</p>
        {/if}
        {#if importResult}
          <p class="connection-note" class:bad={importResult.failed > 0} role="status">
            ✓ {importResult.success} ditambahkan{importResult.failed > 0
              ? `, ✗ ${importResult.failed} gagal`
              : ""}
          </p>
          {#if (importResult.results || []).some((r) => !r.ok)}
            <ul class="import-failures">
              {#each importResult.results.filter((r) => !r.ok) as item (item.index)}
                <li>#{item.index + 1}: {item.error || "gagal"}</li>
              {/each}
            </ul>
          {/if}
        {/if}
        <div class="yr-form-actions">
          <button
            type="submit"
            class="yr-btn primary yr-transition"
            disabled={importBusy || !importText.trim()}
          >
            {importBusy ? "Mengimpor…" : "Impor Semua"}
          </button>
          {#if providerId === "grok-cli"}
            <label class="yr-btn ghost yr-transition file-btn">
              <Icon name="upload_file" size={15} /> Unggah .json
              <input
                type="file"
                accept=".json,application/json"
                multiple
                class="file-input"
                onchange={onImportFiles}
              />
            </label>
          {/if}
        </div>
      </form>
    </section>
  {/if}
{/if}

<ConfirmDialog
  open={!!deleteTarget}
  title="Hapus koneksi?"
  message={deleteTarget
    ? `Koneksi “${deleteTarget.name || deleteTarget.id}” dihapus permanen. Kunci yang tersimpan ikut hilang dan tidak bisa dikembalikan.`
    : ""}
  confirmLabel="Hapus koneksi"
  danger
  busy={deleteBusy}
  error={deleteError}
  onConfirm={confirmDelete}
  onCancel={() => (deleteTarget = null)}
/>

<ConfirmDialog
  open={!!disabledConfirm}
  title={disabledConfirm?.title || ""}
  message={disabledConfirm?.message || ""}
  confirmLabel={disabledConfirm?.confirmLabel || "Ya, lanjutkan"}
  danger
  busy={disabledBusy}
  onConfirm={runDisabledConfirm}
  onCancel={() => (disabledConfirm = null)}
/>

<style>
  .edit-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 210px), 1fr));
    gap: 12px;
    margin-top: 12px;
  }
  .proxy { align-items: end; }
  .proxy label { flex: 0 1 270px; }
  .edit-grid label, .proxy label { min-width: 0; font-size: 13px; }
  .proxy select { width: 100%; max-width: 100%; }
  .allowlist-summary {
    min-height: 44px;
    display: flex;
    align-items: center;
    cursor: pointer;
    font-size: 13px;
    overflow-wrap: anywhere;
  }
  .allowlist-btn {
    min-height: 44px;
  }
  .allowlist-input {
    min-height: 44px;
    font-size: 16px;
  }
  .disabled-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 10px;
  }
  .disabled-manual {
    display: flex;
    flex-wrap: wrap;
    align-items: end;
    gap: 8px;
    margin-top: 12px;
  }
  .disabled-manual label {
    width: 100%;
    font-size: 13px;
    color: var(--color-text-muted);
  }
  .disabled-manual input {
    flex: 1;
    min-width: 180px;
  }
  .disabled-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
    padding: 6px 0;
  }
  .disabled-id {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
    overflow-wrap: anywhere;
    min-width: 0;
  }
  .connection {
    border-radius: var(--yr-radius-md);
    background: var(--color-bg);
    padding: 12px 14px;
    min-width: 0;
  }
  .connection-head {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    flex-wrap: wrap;
  }
  .connection-name {
    font-weight: 650;
    overflow-wrap: anywhere;
  }
  .connection-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 7px;
    margin-top: 10px;
  }
  .connection-note {
    margin: 10px 0 0;
    font-size: 13px;
    color: var(--color-text-muted);
    overflow-wrap: anywhere;
  }
  .connection-note.bad {
    color: var(--color-danger);
  }
  .model-tags {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
    margin-top: 10px;
    min-width: 0;
  }
  .model-tags code {
    font-size: 11px;
    overflow-wrap: anywhere;
  }
  .add-tabs {
    display: flex;
    gap: 4px;
    padding: 4px;
    margin-top: 14px;
    border: 1px solid var(--color-border);
    border-radius: var(--yr-radius-pill);
  }
  .add-tab {
    flex: 1;
    min-height: 36px;
    border-radius: var(--yr-radius-pill);
    font-size: 13.5px;
    font-weight: 550;
    color: var(--color-text-muted);
  }
  .add-tab:hover {
    color: var(--color-text-main);
  }
  .add-tab.active {
    background: #ffb59e;
    color: #000;
    font-weight: 650;
  }
  .bulk-field {
    margin-top: 14px;
  }
  .bulk-textarea {
    min-height: 140px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 13px;
  }
  .import-textarea {
    min-height: 200px;
  }
  .check-row {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    margin-top: 14px;
    font-size: 13.5px;
    cursor: pointer;
  }
  .check-row input {
    margin-top: 2px;
    width: 16px;
    height: 16px;
    flex-shrink: 0;
  }
  .cli-box {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
    margin-top: 14px;
    padding: 12px;
    border-radius: var(--yr-radius-md);
    background: var(--color-surface-2);
  }
  .cli-text {
    min-width: 0;
  }
  .cli-title {
    margin: 0;
    font-size: 13px;
    font-weight: 600;
  }
  .cli-desc {
    margin: 2px 0 0;
    font-size: 12px;
    color: var(--color-text-muted);
  }
  .import-failures {
    margin: 8px 0 0;
    padding: 10px 12px 10px 28px;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--yr-radius-md);
    background: var(--color-bg);
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 12px;
    color: var(--color-danger);
    max-height: 160px;
    overflow-y: auto;
    overflow-wrap: anywhere;
  }
  .file-btn {
    cursor: pointer;
  }
  .file-input {
    position: absolute;
    width: 1px;
    height: 1px;
    opacity: 0;
    overflow: hidden;
  }
</style>
