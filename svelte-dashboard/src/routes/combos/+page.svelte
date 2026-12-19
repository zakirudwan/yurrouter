<script>
  // Combos v2 — API yang sama dengan dashboard/combos/page.js legacy:
  // GET/POST /api/combos, PUT/DELETE /api/combos/:id,
  // GET /api/combos/health, POST /api/combos/preview, dan
  // PATCH /api/settings untuk comboStrategies + capacityAdapter.
  // Pemilih model bersama (lib/components/ModelPicker.svelte, port
  // ModelSelectModal legacy): form + capacity multi-pilih, juri dan
  // router System One satu nilai. Isian manual ada di dalam modal.
  // Preset Cursor/Claude legacy tersembunyi (class hidden) — tidak dibawa.
  import { onMount } from "svelte";
  import "../../lib/page.css";
  import { toast } from "../../lib/toast.js";
  import FilterBar from "../../lib/components/FilterBar.svelte";
  import PageHeader from "../../lib/components/PageHeader.svelte";
  import Skeleton from "../../lib/components/Skeleton.svelte";
  import Icon from "../../lib/components/Icon.svelte";
  import ConfirmDialog from "../../lib/components/ConfirmDialog.svelte";
  import ModelPicker from "../../lib/components/ModelPicker.svelte";
  import RtkFilterPicker from "../../lib/components/RtkFilterPicker.svelte";
  import {
    applyRtkDraft,
    clearRtkDraftIfSame,
    draftFromPipeline,
    isRtkDraftDirty,
    pruneRtkDrafts,
    rtkChipLabel,
  } from "../../lib/rtkDraft.js";
  import { invalidateModelPickerData } from "../../lib/modelPicker.js";
  import { fetchSettings, patchSettings } from "../../lib/api.js";
  import { fmtNum } from "../../lib/format.js";

  const VALID_NAME = /^[a-zA-Z0-9_.\-]+$/;
  const STRATEGIES = [
    { value: "fallback", label: "Fallback — berurutan" },
    { value: "round-robin", label: "Putaran Bulat — rotasi" },
    { value: "smart", label: "Smart Router — System One memilih" },
    { value: "fusion", label: "Fusi — panel paralel + juri" },
    { value: "p2c", label: "P2C — dua kandidat acak" },
    { value: "least-used", label: "Least-used — paling jarang dipakai" },
    { value: "cost-optimized", label: "Cost-optimized — paling murah dulu" },
    { value: "reset-aware", label: "Reset-aware — sisa kuota terbanyak" },
    { value: "expiry-first", label: "Expiry-first — jendela segera habis" },
    { value: "headroom", label: "Headroom — p95 latensi terendah" },
    { value: "quota-weighted", label: "Quota-weighted — sisa token terbanyak" },
    { value: "quota-share", label: "Quota-share — kuota bersama" },
  ];
  const COMPRESSION = [
    { value: "", label: "Kompresi: ikut global" },
    { value: "off", label: "Kompresi: mati" },
    { value: "lite", label: "Kompresi: Lite" },
    { value: "dedup", label: "Kompresi: Dedup" },
    { value: "trim", label: "Kompresi: Trim" },
  ];
  const CHAOS = [
    { value: "", label: "Chaos: mati" },
    { value: "timeout", label: "Chaos: Timeout (504)" },
    { value: "error-500", label: "Chaos: Error 500" },
    { value: "slow", label: "Chaos: Lambat lalu gagal" },
    { value: "garbage", label: "Chaos: Respons rusak" },
  ];
  const CAPS = [
    { key: "vision", label: "Vision", desc: "gambar (png, jpg, webp, …)" },
    { key: "audioInput", label: "Audio", desc: "input audio" },
  ];
  const DEFAULT_FALLBACK = "oc/mimo-v2.6-flash-free";

  async function req(path, options = {}) {
    let res;
    try {
      res = await fetch(path, { cache: "no-store", ...options });
    } catch {
      throw new Error("Tidak bisa menjangkau server. Periksa koneksi lalu coba lagi.");
    }
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const err = new Error(data?.error || `Permintaan gagal (${res.status})`);
      err.status = res.status;
      throw err;
    }
    return data;
  }
  const json = (method, body) => ({
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  let loading = $state(true);
  let error = $state("");
  let errorStatus = $state(0);
  let notice = $state("");
  let combos = $state([]);
  let strategies = $state({});
  let health = $state(null);
  let capacityRaw = $state({});
  let search = $state("");
  let selectedIds = $state([]);
  let busy = $state(false);
  let copiedName = $state("");
  let openRtk = $state({});
  let globalRtkEnabled = $state(null);
  // Draft RTK per combo.id DIMILIKI parent: picker dihancurkan
  // {#if openRtk} saat <details> ditutup, draft-nya harus bertahan.
  let rtkDrafts = $state({});
  // Katalog filter (dari picker yang pernah dibuka) untuk chip summary
  // (hitungan efektif filters∩categories) + dirty semantik; kosong =
  // chip tanpa denominator/katalog.
  let rtkCatalog = $state([]);
  const rtkAllIds = $derived(rtkCatalog.map((f) => f.id));
  // Combo yang simpan RTK-nya sedang berjalan (cegah simpan konkuren
  // dari picker yang ditutup-dibuka saat save pertama belum selesai).
  let rtkSaving = $state({});

  // Form buat/edit (panel inline).
  let formOpen = $state(false);
  let editingId = $state(null);
  let formName = $state("");
  let formModels = $state([]);
  let nameError = $state("");
  let formPickerOpen = $state(false);
  let capPickerKey = $state(null);
  let refTarget = $state("");
  let wildcardPattern = $state("");
  let preview = $state(null);
  let saving = $state(false);
  let formError = $state("");

  let confirm = $state(null); // { title, message, label, run }
  let confirmBusy = $state(false);
  let confirmError = $state("");

  const healthByName = $derived(
    Object.fromEntries((health?.combos || []).map((c) => [c.name, c]))
  );
  const troubled = $derived(
    (health?.combos || []).filter((c) => c.status === "degraded" || c.status === "down")
  );
  const filtered = $derived.by(() => {
    const q = search.trim().toLowerCase();
    if (!q) return combos;
    return combos.filter(
      (c) =>
        String(c.name || "").toLowerCase().includes(q) ||
        (c.models || []).some((m) => stepLabel(m).toLowerCase().includes(q))
    );
  });
  const allSelected = $derived(
    filtered.length > 0 && filtered.every((c) => selectedIds.includes(c.id))
  );
  const refOptions = $derived(
    combos.filter((c) => c.name !== formName.trim() && (!c.kind || c.kind === "llm"))
  );

  function stepLabel(entry) {
    if (typeof entry === "string") return entry;
    if (entry?.type === "combo-ref") return `↪ ${entry.combo || ""}`;
    if (entry?.type === "wildcard") return `✳ ${entry.pattern || ""}`;
    if (entry?.type === "model") return entry.model || "";
    return String(entry ?? "");
  }
  function strategyOf(combo) {
    return strategies[combo.name] || {};
  }
  function healthTag(h) {
    if (!h) return null;
    if (h.status === "healthy") return { tone: "ok", label: "Sehat" };
    if (h.status === "down") return { tone: "bad", label: "Mati — semua anggota error" };
    if (h.status === "degraded") return { tone: "warn", label: "Terganggu" };
    return { tone: "", label: "Idle — belum ada traffic" };
  }

  async function load() {
    loading = true;
    error = "";
    try {
      const [comboData, settings, healthData] = await Promise.all([
        req("/api/combos"),
        fetchSettings().catch(() => ({})),
        req("/api/combos/health").catch(() => null),
      ]);
      combos = (comboData.combos || []).filter((c) => !c.kind || c.kind === "llm");
      strategies = settings.comboStrategies || {};
      globalRtkEnabled = settings.featureFlagsEffective?.rtk ?? null;
      capacityRaw = settings.capacityAdapter || {};
      health = healthData && !healthData.error ? healthData : null;
      const alive = new Set(combos.map((c) => c.id));
      selectedIds = selectedIds.filter((id) => alive.has(id));
      // Draft RTK basi (sudah tidak dirty vs pipeline segar, mis.
      // berubah dari legacy/tab lain) dibuang; draft dirty dipertahankan.
      rtkDrafts = pruneRtkDrafts(
        rtkDrafts,
        Object.fromEntries(combos.map((c) => [c.id, strategies[c.name]?.pipeline || null])),
        rtkAllIds,
      );
    } catch (e) {
      error = e.message || "Gagal memuat combo.";
      errorStatus = e.status || 0;
    } finally {
      loading = false;
    }
  }
  onMount(load);

  async function persistStrategies(mutator) {
    // Baca ulang segar sebelum PATCH (sama legacy): tab basi tidak
    // menimpa config picker/pipeline yang baru disimpan di legacy.
    const fresh = await fetchSettings();
    const updated = mutator({ ...(fresh.comboStrategies || {}) });
    await patchSettings({ comboStrategies: updated });
    strategies = updated;
  }

  // Gabung patch strategi satu combo; entri dibuang bila tak ada yang
  // bermakna tersisa (sama seperti handleSetComboStrategy legacy).
  async function setStrategy(comboName, patch) {
    notice = "";
    try {
      await persistStrategies((updated) => {
        const next = { ...(updated[comboName] || {}), ...patch };
        const meaningful = Object.entries(next).some(([k, v]) => {
          if (v === undefined || v === null || v === "") return false;
          if (k === "fallbackStrategy" && v === "fallback") return false;
          return true;
        });
        if (!meaningful) delete updated[comboName];
        else updated[comboName] = next;
        return updated;
      });
    } catch (e) {
      error = e.message || "Gagal menyimpan strategi.";
    }
  }

  function setRtkDraft(comboId, next) {
    // next null = hapus draft (cancel / kembali tidak dirty): jangan
    // simpan snapshot basi di parent.
    if (next === null) {
      const rest = { ...rtkDrafts };
      delete rest[comboId];
      rtkDrafts = rest;
      return;
    }
    rtkDrafts = { ...rtkDrafts, [comboId]: next };
  }
  function rtkDirty(combo, pipeline) {
    const draft = rtkDrafts[combo.id];
    return draft ? isRtkDraftDirty(draft, pipeline || null, rtkAllIds) : false;
  }

  // Simpan draft RTK gabungan (enabled/style/maxLines/filters) per combo
  // ke pipeline.rtk; section pipeline lain + strategi lain dipertahankan
  // (persistStrategies baca-segar). No-op bila tidak dirty terhadap data
  // segar: jangan buat section/menyalakan RTK hanya karena Simpan
  // ditekan. categories hanya terhapus bila filter diubah
  // (applyRtkDraft + filtersTouched). Simpan konkuren per combo
  // dicegah; sesudah simpan draft dibersihkan hanya bila masih identik
  // dengan yang disimpan (edit baru saat simpan tidak terhapus).
  async function saveRtk(comboName, draft) {
    const combo = combos.find((c) => c.name === comboName);
    if (combo && rtkSaving[combo.id]) {
      throw new Error("Penyimpanan RTK combo ini sedang berjalan; tunggu selesai dulu.");
    }
    if (combo) rtkSaving = { ...rtkSaving, [combo.id]: true };
    try {
      await persistStrategies((updated) => {
        const entry = { ...(updated[comboName] || {}) };
        const pipeline = { ...(entry.pipeline || {}) };
        if (!isRtkDraftDirty(draft, entry.pipeline || null, rtkAllIds)) return updated;
        pipeline.rtk = applyRtkDraft(pipeline.rtk, draft);
        entry.pipeline = pipeline;
        updated[comboName] = entry;
        return updated;
      });
      // Bersihkan hanya bila draft parent masih identik dengan yang
      // disimpan; edit baru saat simpan berjalan tidak boleh terhapus.
      if (combo) rtkDrafts = clearRtkDraftIfSame(rtkDrafts, combo.id, draft);
    } finally {
      if (combo) {
        const rest = { ...rtkSaving };
        delete rest[combo.id];
        rtkSaving = rest;
      }
    }
  }

  async function bulkSetStrategy(value) {
    if (!value || !selectedIds.length) return;
    busy = true;
    try {
      await persistStrategies((updated) => {
      for (const combo of combos.filter((c) => selectedIds.includes(c.id))) {
        if (value === "fallback") {
          const rest = { ...(updated[combo.name] || {}) };
          delete rest.fallbackStrategy;
          if (Object.keys(rest).length) updated[combo.name] = rest;
          else delete updated[combo.name];
        } else {
          updated[combo.name] = { ...(updated[combo.name] || {}), fallbackStrategy: value };
        }
      }
      return updated;
      });
      notice = `Strategi ${selectedIds.length} combo diperbarui.`;
    } catch (e) {
      error = e.message || "Gagal memperbarui strategi massal.";
    } finally {
      busy = false;
    }
  }

  function askDelete(combo) {
    confirmError = "";
    confirm = {
      title: "Hapus combo",
      message: `Hapus combo "${combo.name}"? Tindakan ini tidak bisa dibatalkan.`,
      label: "Hapus",
      run: async () => {
        await req(`/api/combos/${encodeURIComponent(combo.id)}`, { method: "DELETE" });
        if (strategies[combo.name]) {
          await persistStrategies((updated) => { delete updated[combo.name]; return updated; });
        }
        combos = combos.filter((c) => c.id !== combo.id);
        invalidateModelPickerData();
        selectedIds = selectedIds.filter((id) => id !== combo.id);
        notice = `Combo "${combo.name}" dihapus.`;
      },
    };
  }

  function askBulkDelete() {
    const targets = combos.filter((c) => selectedIds.includes(c.id));
    if (!targets.length) return;
    confirmError = "";
    confirm = {
      title: "Hapus combo terpilih",
      message: `Hapus ${targets.length} combo terpilih? Tindakan ini tidak bisa dibatalkan.`,
      label: `Hapus (${targets.length})`,
      run: async () => {
        const results = await Promise.allSettled(
          targets.map((c) => req(`/api/combos/${encodeURIComponent(c.id)}`, { method: "DELETE" }))
        );
        const failed = results.filter((r) => r.status === "rejected").length;
        await persistStrategies((updated) => {
          for (const c of targets) delete updated[c.name];
          return updated;
        });
        const ids = new Set(targets.map((c) => c.id));
        combos = combos.filter((c) => !ids.has(c.id));
        invalidateModelPickerData();
        selectedIds = [];
        notice = failed
          ? `Terhapus dengan ${failed} kegagalan.`
          : `${targets.length} combo dihapus.`;
      },
    };
  }

  async function runConfirm() {
    if (!confirm) return;
    confirmBusy = true;
    confirmError = "";
    try {
      await confirm.run();
      confirm = null;
    } catch (e) {
      confirmError = e.message || "Gagal menjalankan aksi.";
    } finally {
      confirmBusy = false;
    }
  }

  async function copyName(name) {
    try {
      await navigator.clipboard.writeText(name);
      copiedName = name;
      toast(`Nama combo “${name}” tersalin.`);
      setTimeout(() => (copiedName = ""), 1600);
    } catch {
      notice = `Nama combo: ${name}`;
    }
  }

  // ─── Form ──────────────────────────────────────────────────────────
  function openCreate() {
    editingId = null;
    formName = "";
    formModels = [];
    nameError = "";
    formError = "";
    preview = null;
    formOpen = true;
  }
  function openEdit(combo) {
    editingId = combo.id;
    formName = combo.name;
    formModels = [...(combo.models || [])];
    nameError = "";
    formError = "";
    preview = null;
    formOpen = true;
    refreshPreview();
  }
  function validateName() {
    const name = formName.trim();
    nameError = !name
      ? "Nama wajib diisi."
      : !VALID_NAME.test(name)
        ? "Nama hanya boleh huruf, angka, -, _ dan ."
        : "";
    return !nameError;
  }
  async function refreshPreview() {
    if (!formModels.length) {
      preview = null;
      return;
    }
    try {
      preview = await req("/api/combos/preview", json("POST", {
        name: formName.trim() || undefined,
        models: formModels,
      }));
    } catch {
      preview = null;
    }
  }
  function addModel(value) {
    if (!value || formModels.includes(value)) return;
    formModels = [...formModels, value];
    refreshPreview();
  }
  function removeModelValue(value) {
    formModels = formModels.filter((m) => m !== value);
    refreshPreview();
  }
  function addModelsBatch(values) {
    const fresh = values.filter((v) => !formModels.includes(v));
    if (!fresh.length) return;
    formModels = [...formModels, ...fresh];
    refreshPreview();
  }
  function removeModelsBatch(values) {
    const drop = new Set(values);
    formModels = formModels.filter((m) => !drop.has(m));
    refreshPreview();
  }
  function addRef() {
    if (!refTarget) return;
    if (formModels.some((m) => m?.type === "combo-ref" && m.combo === refTarget)) return;
    formModels = [...formModels, { type: "combo-ref", combo: refTarget }];
    refTarget = "";
    refreshPreview();
  }
  function addWildcard() {
    const pattern = wildcardPattern.trim();
    if (!pattern) return;
    if (formModels.some((m) => m?.type === "wildcard" && m.pattern === pattern)) return;
    formModels = [...formModels, { type: "wildcard", pattern }];
    wildcardPattern = "";
    refreshPreview();
  }
  function moveModel(index, delta) {
    const target = index + delta;
    if (target < 0 || target >= formModels.length) return;
    const next = [...formModels];
    [next[index], next[target]] = [next[target], next[index]];
    formModels = next;
    refreshPreview();
  }
  function removeModel(index) {
    formModels = formModels.filter((_, i) => i !== index);
    refreshPreview();
  }
  async function saveForm() {
    if (!validateName() || preview?.errors?.length) return;
    saving = true;
    formError = "";
    const oldName = editingId ? combos.find((c) => c.id === editingId)?.name : null;
    try {
      const payload = { name: formName.trim(), models: formModels };
      if (editingId) await req(`/api/combos/${encodeURIComponent(editingId)}`, json("PUT", payload));
      else await req("/api/combos", json("POST", payload));
      // Nama berubah: pindahkan entri strategi supaya tidak yatim.
      if (oldName && oldName !== payload.name && strategies[oldName]) {
        await persistStrategies((updated) => {
          if (updated[oldName]) updated[payload.name] = updated[oldName];
          delete updated[oldName];
          return updated;
        });
      }
      formOpen = false;
      invalidateModelPickerData();
      notice = editingId ? `Combo "${payload.name}" diperbarui.` : `Combo "${payload.name}" dibuat.`;
      await load();
    } catch (e) {
      formError = e.message || "Gagal menyimpan combo.";
    } finally {
      saving = false;
    }
  }

  // ─── Adaptor kapasitas ──────────────────────────────────────────────
  function capEntry(key) {
    const entry = capacityRaw[key];
    if (Array.isArray(entry))
      return { enabled: true, roundRobin: false, models: entry.map((e) => e?.model || e).filter(Boolean) };
    if (entry && typeof entry === "object")
      return {
        enabled: entry.enabled !== false,
        roundRobin: !!entry.roundRobin,
        models: Array.isArray(entry.models) ? [...entry.models] : [],
      };
    return { enabled: true, roundRobin: false, models: [] };
  }
  async function saveCap(key, entry) {
    const next = { ...capacityRaw, [key]: entry };
    capacityRaw = next;
    try {
      await patchSettings({ capacityAdapter: next });
    } catch (e) {
      error = e.message || "Gagal menyimpan capacity adapter.";
    }
  }
  function capAdd(key, value) {
    const entry = capEntry(key);
    if (!value || entry.models.includes(value)) return;
    saveCap(key, { ...entry, models: [...entry.models, value] });
  }
  function capRemoveValue(key, value) {
    const entry = capEntry(key);
    const models = entry.models.filter((m) => m !== value);
    saveCap(key, { ...entry, models: models.length ? models : [DEFAULT_FALLBACK] });
  }
  function capAddBatch(key, values) {
    const entry = capEntry(key);
    const fresh = values.filter((v) => !entry.models.includes(v));
    if (!fresh.length) return;
    saveCap(key, { ...entry, models: [...entry.models, ...fresh] });
  }
  function capRemoveBatch(key, values) {
    const entry = capEntry(key);
    const drop = new Set(values);
    const models = entry.models.filter((m) => !drop.has(m));
    saveCap(key, { ...entry, models: models.length ? models : [DEFAULT_FALLBACK] });
  }
  function capRemove(key, index) {
    const entry = capEntry(key);
    const models = entry.models.filter((_, i) => i !== index);
    saveCap(key, { ...entry, models: models.length ? models : [DEFAULT_FALLBACK] });
  }
  function capMove(key, index, delta) {
    const entry = capEntry(key);
    const target = index + delta;
    if (target < 0 || target >= entry.models.length) return;
    const models = [...entry.models];
    [models[index], models[target]] = [models[target], models[index]];
    saveCap(key, { ...entry, models });
  }
</script>

<svelte:head><title>Combo — YurRouter</title></svelte:head>

<PageHeader
  title="Combo"
  lede="Kelompokkan model dalam satu nama, lalu pilih strategi per combo: fallback berurutan, putaran bulat, smart router, atau fusi panel + juri."
  accent="combo"
  icon="layers"
  eyebrow="Routing"
>
  {#snippet actions()}
    <button type="button" class="yr-btn ghost yr-transition" disabled={loading} onclick={load}>
      <Icon name="refresh" size={15} /> Muat ulang
    </button>
    <a class="yr-btn ghost yr-transition" href="/dashboard/combos">Dashboard lama</a>
    <button type="button" class="yr-btn primary yr-transition" onclick={openCreate}>
      <Icon name="add" size={15} /> Buat combo
    </button>
  {/snippet}
</PageHeader>

{#if notice}
  <div class="yr-notice ok" role="status"><Icon name="check_circle" size={16} /><p>{notice}</p></div>
{/if}
{#if error && combos.length}
  <div class="yr-notice error" role="alert"><Icon name="error" size={16} /><p>{error}</p></div>
{/if}

{#if formOpen}
  <section class="yr-panel" aria-label={editingId ? "Edit combo" : "Buat combo"}>
    <div class="yr-panel-head">
      <span class="yr-chip" aria-hidden="true"><Icon name="layers" size={16} /></span>
      <h2>{editingId ? "Edit combo" : "Buat combo"}</h2>
      <span class="yr-spacer"></span>
      <button type="button" class="yr-btn ghost small yr-transition" onclick={() => (formOpen = false)}>
        <Icon name="close" size={14} /> Tutup
      </button>
    </div>
    <div class="yr-form-grid">
      <div class="yr-field">
        <label for="combo-name">Nama combo</label>
        <input
          id="combo-name"
          class="yr-input"
          type="text"
          placeholder="mis. main"
          autocomplete="off"
          bind:value={formName}
          oninput={validateName}
          onblur={refreshPreview}
        />
        {#if nameError}<span class="yr-hint danger-text">{nameError}</span>{/if}
      </div>
      <div class="yr-field">
        <span class="yr-label">Tambah model</span>
        <button
          type="button"
          class="yr-btn ghost yr-transition"
          onclick={() => (formPickerOpen = true)}
        >
          <Icon name="add" size={15} /> Pilih model
        </button>
        <span class="yr-hint">Urutan = urutan coba pada strategi fallback.</span>
      </div>
      <div class="yr-field">
        <label for="combo-ref">Referensi combo lain</label>
        <div class="inline-add">
          <select id="combo-ref" class="yr-select" bind:value={refTarget}>
            <option value="">Pilih combo…</option>
            {#each refOptions as c (c.id)}<option value={c.name}>{c.name}</option>{/each}
          </select>
          <button type="button" class="yr-btn ghost yr-transition" disabled={!refTarget} onclick={addRef}>Tambah</button>
        </div>
      </div>
      <div class="yr-field">
        <label for="combo-wildcard">Pola wildcard</label>
        <div class="inline-add">
          <input
            id="combo-wildcard"
            class="yr-input"
            type="text"
            placeholder="mis. provider/*"
            autocomplete="off"
            bind:value={wildcardPattern}
            onkeydown={(e) => e.key === "Enter" && (e.preventDefault(), addWildcard())}
          />
          <button type="button" class="yr-btn ghost yr-transition" onclick={addWildcard}>Tambah</button>
        </div>
      </div>
    </div>

    {#if formModels.length}
      <ul class="yr-list">
        {#each formModels as model, i (i)}
          <li class="yr-list-row">
            <span class="yr-tag">{i + 1}</span>
            <code class="yr-list-main">{stepLabel(model)}</code>
            <button type="button" class="yr-btn ghost small yr-transition" disabled={i === 0} aria-label="Naikkan" onclick={() => moveModel(i, -1)}>
              <Icon name="arrow_upward" size={14} />
            </button>
            <button type="button" class="yr-btn ghost small yr-transition" disabled={i === formModels.length - 1} aria-label="Turunkan" onclick={() => moveModel(i, 1)}>
              <Icon name="arrow_downward" size={14} />
            </button>
            <button type="button" class="yr-btn danger-ghost small yr-transition" aria-label="Hapus dari daftar" onclick={() => removeModel(i)}>
              <Icon name="delete" size={14} />
            </button>
          </li>
        {/each}
      </ul>
    {:else}
      <p class="yr-muted" style="margin-top:12px">Belum ada model ditambahkan.</p>
    {/if}

    {#if preview}
      <div class="preview-box">
        <p>
          <strong>Ekspansi:</strong> {preview.members?.length ?? 0} model
          {#if preview.members?.length}
            <span class="yr-muted">— {preview.members.slice(0, 5).join(", ")}{preview.members.length > 5 ? ` +${preview.members.length - 5} lagi` : ""}</span>
          {/if}
        </p>
        {#if preview.expansion?.length}
          <p class="yr-muted">Jalur: {preview.expansion.map((e) => `${e.via ? `${e.via} → ` : ""}${e.combo}`).join(", ")}</p>
        {/if}
        {#if preview.warnings?.length}<p class="warn-text">{preview.warnings.join("; ")}</p>{/if}
        {#if preview.errors?.length}<p class="danger-text">{preview.errors.join("; ")}</p>{/if}
      </div>
    {/if}
    {#if formError}
      <div class="yr-notice error" role="alert" style="margin-top:12px"><Icon name="error" size={16} /><p>{formError}</p></div>
    {/if}
    <div class="yr-form-actions">
      <button
        type="button"
        class="yr-btn primary yr-transition"
        disabled={saving || !formName.trim() || !!nameError || !!preview?.errors?.length}
        onclick={saveForm}
      >
        {saving ? "Menyimpan…" : editingId ? "Simpan perubahan" : "Buat combo"}
      </button>
      <button type="button" class="yr-btn ghost yr-transition" disabled={saving} onclick={() => (formOpen = false)}>Batal</button>
    </div>
  </section>
{/if}

{#if loading && !combos.length}
  <Skeleton label="Memuat combo" />
{:else if error && !combos.length}
  <div class="yr-empty">
    <p class="yr-empty-title">{error}</p>
    {#if errorStatus === 401}
      <a class="yr-btn primary yr-transition" href="/login">Masuk lagi</a>
    {:else}
      <button type="button" class="yr-btn primary yr-transition" onclick={load}>Coba lagi</button>
    {/if}
  </div>
{:else}
  {#if health}
    <section class="yr-panel" aria-label="Ringkasan kesehatan combo">
      <div class="yr-stat-grid" style="margin-top:0">
        <div class="yr-stat"><div class="yr-stat-value">{fmtNum(health.today?.requests ?? 0)}</div><div class="yr-stat-label">Request hari ini</div></div>
        <div class="yr-stat"><div class="yr-stat-value">{fmtNum(health.today?.tokens ?? 0)}</div><div class="yr-stat-label">Token hari ini</div></div>
        <div class="yr-stat"><div class="yr-stat-value">${(health.today?.cost ?? 0).toFixed(4)}</div><div class="yr-stat-label">Estimasi biaya upstream</div></div>
        <div class="yr-stat"><div class="yr-stat-value">{health.activeKeys ?? 0} / {health.totalCombos ?? 0}</div><div class="yr-stat-label">Key aktif / combo terdaftar</div></div>
      </div>
      {#if troubled.length}
        <div class="yr-notice warn" role="alert" style="margin:14px 0 0">
          <Icon name="warning" size={16} />
          <p>
            Ada {troubled.length} combo bermasalah — {troubled.map((c) => c.name).join(", ")}.
            {troubled.map((c) => `${c.name}: ${c.status === "down" ? "semua anggota error" : `anggota bermasalah ${c.worstMember || ""}`} (${c.requests24h} request 24 jam)`).join(" · ")}
          </p>
        </div>
      {/if}
    </section>
  {/if}

  <div class="toolbar">
    <FilterBar
      class="combo-filter"
      bind:value={search}
      placeholder="Cari combo atau model…"
      label="Cari combo"
      accent="combo"
      count={filtered.length}
      total={combos.length}
    />
    {#if combos.length}
      <label class="check-label">
        <input
          type="checkbox"
          checked={allSelected}
          onchange={() => (selectedIds = allSelected ? [] : filtered.map((c) => c.id))}
        />
        {selectedIds.length ? `${selectedIds.length} terpilih` : `Pilih semua (${filtered.length})`}
      </label>
    {/if}
  </div>

  {#if selectedIds.length}
    <div class="toolbar bulk-bar">
      <select
        class="yr-select bulk-select"
        aria-label="Atur strategi terpilih"
        disabled={busy}
        onchange={(e) => { bulkSetStrategy(e.currentTarget.value); e.currentTarget.value = ""; }}
      >
        <option value="">Atur strategi…</option>
        {#each STRATEGIES as s (s.value)}<option value={s.value}>{s.label}</option>{/each}
      </select>
      <button type="button" class="yr-btn danger-ghost small yr-transition" disabled={busy} onclick={askBulkDelete}>
        <Icon name="delete" size={14} /> Hapus ({selectedIds.length})
      </button>
      <button type="button" class="yr-btn ghost small yr-transition" disabled={busy} onclick={() => (selectedIds = [])}>Bersihkan</button>
    </div>
  {/if}

  {#if !combos.length}
    <div class="yr-empty">
      <p class="yr-empty-title">Belum ada combo</p>
      <p>Buat combo model dengan dukungan fallback.</p>
      <button type="button" class="yr-btn primary yr-transition" onclick={openCreate}>
        <Icon name="add" size={15} /> Buat combo
      </button>
    </div>
  {:else if !filtered.length}
    <div class="yr-empty">
      <p class="yr-empty-title">Tidak ada combo cocok dengan “{search.trim()}”</p>
      <p>Coba kata kunci lebih pendek, atau bersihkan pencarian untuk melihat {combos.length} combo.</p>
      <button type="button" class="yr-btn ghost yr-transition" onclick={() => (search = "")}>Bersihkan pencarian</button>
    </div>
  {:else}
    {#each filtered as combo (combo.id)}
      {@const strat = strategyOf(combo)}
      {@const h = healthByName[combo.name]}
      {@const tag = healthTag(h)}
      <section class="yr-panel combo-card" class:selected={selectedIds.includes(combo.id)} aria-label={`Combo ${combo.name}`}>
        <div class="combo-head">
          <input
            type="checkbox"
            aria-label={`Pilih ${combo.name}`}
            checked={selectedIds.includes(combo.id)}
            onchange={() =>
              (selectedIds = selectedIds.includes(combo.id)
                ? selectedIds.filter((id) => id !== combo.id)
                : [...selectedIds, combo.id])}
          />
          <span class="yr-chip" aria-hidden="true"><Icon name="layers" size={16} /></span>
          <code class="combo-name">{combo.name}</code>
          <button type="button" class="yr-btn ghost small yr-transition" title="Salin nama combo" onclick={() => copyName(combo.name)}>
            <Icon name={copiedName === combo.name ? "check" : "content_copy"} size={14} />
            {copiedName === combo.name ? "Tersalin" : "Salin"}
          </button>
          <span class="yr-spacer"></span>
          <button type="button" class="yr-btn ghost small yr-transition" onclick={() => openEdit(combo)}>Edit</button>
          <button type="button" class="yr-btn danger-ghost small yr-transition" onclick={() => askDelete(combo)}>
            <Icon name="delete" size={14} /> Hapus
          </button>
        </div>

        <div class="chips">
          {#if !(combo.models || []).length}
            <span class="yr-muted"><em>Tidak ada model</em></span>
          {:else}
            {#each combo.models.slice(0, 3) as model, i (i)}
              <code class="model-chip">{stepLabel(model)}</code>
            {/each}
            {#if combo.models.length > 3}<span class="yr-small">+{combo.models.length - 3} lagi</span>{/if}
          {/if}
        </div>

        {#if tag}
          <div class="health-line">
            <span class="yr-tag {tag.tone}"><span class="yr-dot" aria-hidden="true"></span>{tag.label}</span>
            <span class="yr-small">
              {h.requests24h} request 24 jam
              {#if h.successRate !== null && h.successRate !== undefined}· {Math.round(h.successRate * 100)}% sukses{/if}
              {#if h.worstMember}· bermasalah: {h.worstMember}{/if}
            </span>
          </div>
        {/if}

        <div class="combo-controls">
          <select
            class="yr-select"
            aria-label={`Strategi ${combo.name}`}
            value={strat.fallbackStrategy || "fallback"}
            onchange={(e) => setStrategy(combo.name, { fallbackStrategy: e.currentTarget.value })}
          >
            {#each STRATEGIES as s (s.value)}<option value={s.value}>{s.label}</option>{/each}
          </select>
          <select
            class="yr-select"
            aria-label={`Kompresi ${combo.name}`}
            value={strat.contextCompression || ""}
            onchange={(e) => setStrategy(combo.name, { contextCompression: e.currentTarget.value })}
          >
            {#each COMPRESSION as s (s.value)}<option value={s.value}>{s.label}</option>{/each}
          </select>
          <select
            class="yr-select"
            aria-label={`Chaos ${combo.name}`}
            value={strat.chaosMode || ""}
            onchange={(e) => setStrategy(combo.name, { chaosMode: e.currentTarget.value })}
          >
            {#each CHAOS as s (s.value)}<option value={s.value}>{s.label}</option>{/each}
          </select>
        </div>
        {#if strat.chaosMode}
          <p class="warn-text small-note">
            Chaos aktif — mode tes yang sengaja merusak respons (hanya jalan bila chaos global menyala di Routing). Jangan pakai di combo produksi.
          </p>
        {/if}
        {#if (strat.fallbackStrategy || "fallback") === "fusion"}
          <div style="margin-top:10px">
            <ModelPicker
              field
              label="Model juri (kosong = model pertama)"
              title="Pilih Model Juri"
              value={strat.judgeModel || ""}
              placeholder={`Auto — ${stepLabel(combo.models?.[0]) || "model pertama"}`}
              allowClear
              clearLabel="Reset juri ke Auto"
              onChange={(v) => setStrategy(combo.name, { judgeModel: v })}
            />
          </div>
        {/if}
        {#if (strat.fallbackStrategy || "fallback") === "smart"}
          <div style="margin-top:10px">
            <ModelPicker
              field
              label="Model router System One (kosong = bawaan)"
              title="Pilih Model Router System One"
              kindFilter="systemone"
              value={strat.routerModel || ""}
              placeholder="Auto — oc/jev-1.13-free"
              allowClear
              clearLabel="Reset router ke Auto"
              onChange={(v) => setStrategy(combo.name, { routerModel: v })}
            />
          </div>
        {/if}
        <details class="rtk-details" ontoggle={(e) => (openRtk = { ...openRtk, [combo.id]: e.currentTarget.open })}>
          <summary>RTK per combo <span class="yr-chip">{rtkChipLabel({ pipeline: strat.pipeline || null, draft: rtkDrafts[combo.id] ?? null, globalRtkEnabled, allCount: rtkAllIds.length, catalogFilters: rtkCatalog, dirty: rtkDirty(combo, strat.pipeline) })}</span></summary>
          {#if openRtk[combo.id]}
          <RtkFilterPicker
            comboName={combo.name}
            pipeline={strat.pipeline || null}
            {globalRtkEnabled}
            draft={rtkDrafts[combo.id] ?? draftFromPipeline(strat.pipeline || null)}
            onDraft={(next) => setRtkDraft(combo.id, next)}
            onSave={(draft) => saveRtk(combo.name, draft)}
            onCatalog={(filters) => (rtkCatalog = filters)}
          />
          {/if}
        </details>
      </section>
    {/each}
  {/if}

  <section class="yr-panel" aria-label="Adaptor kapasitas">
    <div class="yr-panel-head">
      <span class="yr-chip" aria-hidden="true"><Icon name="bolt" size={16} /></span>
      <h2>Adaptor kapasitas</h2>
    </div>
    <p class="yr-panel-desc">
      Pool fallback global per kemampuan input: request yang butuh kemampuan yang tidak dimiliki
      model/combo tujuan langsung beralih ke model pertama yang aktif di sini.
    </p>
    {#each CAPS as cap (cap.key)}
      {@const entry = capEntry(cap.key)}
      <div class="cap-block">
        <div class="yr-toggle-row" style="border-top:0">
          <div class="yr-toggle-text">
            <div class="yr-toggle-title">{cap.label}</div>
            <div class="yr-toggle-desc">{cap.desc}</div>
          </div>
          <label class="check-label">
            <input
              type="checkbox"
              checked={entry.roundRobin}
              disabled={!entry.enabled}
              onchange={(e) => saveCap(cap.key, { ...entry, roundRobin: e.currentTarget.checked })}
            />
            Putaran bulat
          </label>
          <button
            type="button"
            class="yr-switch"
            role="switch"
            aria-checked={entry.enabled}
            aria-label={`${cap.label} aktif`}
            onclick={() => saveCap(cap.key, { ...entry, enabled: !entry.enabled })}
          ></button>
        </div>
        {#if entry.models.length}
          <ul class="yr-list">
            {#each entry.models as model, i (i)}
              <li class="yr-list-row">
                <code class="yr-list-main">{model}</code>
                <button type="button" class="yr-btn ghost small yr-transition" disabled={i === 0} aria-label="Naikkan" onclick={() => capMove(cap.key, i, -1)}>
                  <Icon name="arrow_upward" size={14} />
                </button>
                <button type="button" class="yr-btn ghost small yr-transition" disabled={i === entry.models.length - 1} aria-label="Turunkan" onclick={() => capMove(cap.key, i, 1)}>
                  <Icon name="arrow_downward" size={14} />
                </button>
                <button type="button" class="yr-btn danger-ghost small yr-transition" aria-label="Hapus dari pool" onclick={() => capRemove(cap.key, i)}>
                  <Icon name="delete" size={14} />
                </button>
              </li>
            {/each}
          </ul>
        {:else}
          <p class="yr-muted">Pool kosong (fallback ke {DEFAULT_FALLBACK}).</p>
        {/if}
        <div style="margin-top:10px">
          <button
            type="button"
            class="yr-btn ghost small yr-transition"
            disabled={!entry.enabled}
            onclick={() => (capPickerKey = cap.key)}
          >
            <Icon name="add" size={14} /> Tambah model {cap.label}
          </button>
        </div>
      </div>
    {/each}
  </section>
{/if}

<ModelPicker
  open={formPickerOpen}
  title="Tambah Model ke Combo"
  selectedValues={formModels.filter((m) => typeof m === "string")}
  closeOnSelect={false}
  onSelect={addModel}
  onDeselect={removeModelValue}
  onSelectBatch={addModelsBatch}
  onDeselectBatch={removeModelsBatch}
  onClose={() => (formPickerOpen = false)}
/>

{#if capPickerKey}
  {@const capKey = capPickerKey}
  <ModelPicker
    open
    title={`Tambah Model ${CAPS.find((c) => c.key === capKey)?.label || ""}`}
    capFilter={capKey}
    selectedValues={capEntry(capKey).models}
    closeOnSelect={false}
    onSelect={(v) => capAdd(capKey, v)}
    onDeselect={(v) => capRemoveValue(capKey, v)}
    onSelectBatch={(values) => capAddBatch(capKey, values)}
    onDeselectBatch={(values) => capRemoveBatch(capKey, values)}
    onClose={() => (capPickerKey = null)}
  />
{/if}

<ConfirmDialog
  open={!!confirm}
  title={confirm?.title || ""}
  message={confirm?.message || ""}
  confirmLabel={confirm?.label || "Ya, lanjutkan"}
  danger
  busy={confirmBusy}
  error={confirmError}
  onConfirm={runConfirm}
  onCancel={() => (confirm = null)}
/>

<style>
  .toolbar {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
    margin-bottom: 12px;
  }
  :global(.combo-filter) {
    flex: 1;
    min-width: min(220px, 100%);
  }
  .check-label {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font-size: 13px;
    color: var(--color-text-muted);
    cursor: pointer;
    white-space: nowrap;
  }
  .bulk-bar {
    padding: 10px 12px;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--yr-radius-md);
    background: var(--color-surface);
  }
  .bulk-select {
    width: auto;
    flex: 1;
    min-width: min(200px, 100%);
  }
  .combo-card.selected {
    border-color: var(--color-brand-500);
  }
  .combo-head {
    display: flex;
    align-items: center;
    gap: 9px;
    flex-wrap: wrap;
    min-width: 0;
  }
  .combo-name {
    font-size: 14.5px;
    font-weight: 650;
    overflow-wrap: anywhere;
    min-width: 0;
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    margin-top: 10px;
  }
  .model-chip {
    max-width: 100%;
    min-width: 0;
    padding: 2px 8px;
    border-radius: 6px;
    background: var(--color-surface-2);
    color: var(--color-text-muted);
    font-size: 12px;
    overflow-wrap: anywhere;
  }
  .health-line {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    margin-top: 9px;
    min-width: 0;
  }
  .health-line .yr-small {
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .combo-controls {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(210px, 100%), 1fr));
    gap: 9px;
    margin-top: 12px;
  }
  .inline-add {
    display: flex;
    gap: 8px;
    min-width: 0;
  }
  .inline-add .yr-input,
  .inline-add .yr-select {
    flex: 1;
  }
  .preview-box {
    margin-top: 14px;
    padding: 11px 14px;
    border-radius: var(--yr-radius-md);
    background: var(--color-bg);
    font-size: 13px;
  }
  .preview-box p {
    margin: 0 0 4px;
    overflow-wrap: anywhere;
  }
  .cap-block {
    margin-top: 14px;
    padding-top: 6px;
    border-top: 1px solid var(--color-border-subtle);
  }
  .danger-text {
    color: var(--color-danger);
  }
  .warn-text {
    color: #b45309;
  }
  :global(.dark) .warn-text {
    color: #fbbf24;
  }
  .rtk-details { margin-top: 10px; }
  .rtk-details summary { min-height: 44px; display: flex; align-items: center; cursor: pointer; font-size: 13px; font-weight: 600; }
  .small-note {
    font-size: 12px;
    margin: 8px 0 0;
  }
</style>
