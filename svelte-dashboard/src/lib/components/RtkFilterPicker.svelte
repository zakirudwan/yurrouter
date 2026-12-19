<script>
  // Picker RTK per combo (v2) — paritas legacy PipelineConfigCard.js:
  // enabled + style + maxLines + 55 filter (katalog GET
  // /api/yur/rtk/filters). Draft DIMILIKI parent combos (props draft +
  // onDraft) supaya bertahan saat <details> ditutup/dibuka; komponen ini
  // dihancurkan {#if openRtk} tapi draft-nya tidak. Simpan gabungan satu
  // tombol lewat onSave(draft) -> parent persistStrategies baca-segar +
  // applyRtkDraft (categories hanya terhapus bila filter diubah).
  import {
    RTK_STYLES,
    clampRtkMaxLines,
    effectiveRtkSelection,
    isRtkDraftDirty,
  } from "../rtkDraft.js";

  let { comboName, pipeline = null, globalRtkEnabled = null, draft, onDraft, onSave, onCatalog = null } = $props();

  let catalog = $state(null);
  let catalogError = $state("");
  let loadingCatalog = $state(false);
  let search = $state("");
  let saving = $state(false);
  let saveError = $state("");
  let notice = $state("");

  const allIds = $derived((catalog?.filters || []).map((f) => f.id));
  // Pilihan tampilan: hanya dari draft bila filter disentuh
  // (filtersTouched); selain itu turunan tersimpan = intersection
  // filters∩categories (AND sama backend). Snapshot draft.filters
  // tidak boleh membypass kategori — toggle dari sini tidak menyalakan
  // filter yang mati via kategori.
  const selected = $derived(effectiveRtkSelection(draft, pipeline, catalog?.filters || []));
  // Dirty semantik (rtkDraft.js): toggle bolak-balik / pilih semua
  // manual / draft default mati tanpa section = tidak dirty, simpan
  // no-op tidak boleh membuat section atau menyalakan RTK.
  const dirty = $derived(isRtkDraftDirty(draft, pipeline, allIds));
  const visible = $derived.by(() => {
    const q = search.trim().toLowerCase();
    const list = catalog?.filters || [];
    if (!q) return list;
    return list.filter(
      (f) =>
        f.id.toLowerCase().includes(q) ||
        String(f.label || "").toLowerCase().includes(q) ||
        String(f.category || "").toLowerCase().includes(q)
    );
  });

  async function loadCatalog() {
    loadingCatalog = true;
    catalogError = "";
    try {
      const res = await fetch("/api/yur/rtk/filters", { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || `Gagal memuat katalog (${res.status})`);
      catalog = data;
      // Beri tahu parent katalognya supaya chip di summary bisa jujur
      // soal jumlah filter + dirty semantik setelah details ditutup.
      // Sengaja BUKAN onDraft: memuat katalog tidak boleh menulis
      // snapshot draft (basi terhadap pipeline yang berubah belakangan).
      onCatalog?.(data.filters || []);
    } catch (e) {
      catalogError = e.message || "Gagal memuat katalog filter RTK.";
    } finally {
      loadingCatalog = false;
    }
  }
  loadCatalog();

  function patch(part) {
    notice = "";
    const next = { ...draft, ...part };
    // Draft yang kembali tidak dirty (toggle-balik) dibuang dari
    // parent, bukan disimpan sebagai snapshot basi: pipeline yang
    // berubah dari luar tidak boleh jadi dirty palsu.
    onDraft(isRtkDraftDirty(next, pipeline, allIds) ? next : null);
  }
  function patchFilters(filters) {
    // Semua = tanpa allowlist (undefined), bukan daftar penuh eksplisit.
    const isAll =
      filters !== undefined &&
      allIds.length > 0 &&
      filters.length === allIds.length &&
      allIds.every((id) => filters.includes(id));
    patch({ filters: isAll ? undefined : filters, filtersTouched: true });
  }
  function toggle(id) {
    const current = selected === null ? new Set(allIds) : new Set(selected);
    if (current.has(id)) current.delete(id);
    else current.add(id);
    patchFilters([...current]);
  }
  function cancelDraft() {
    notice = "";
    saveError = "";
    // Hapus draft parent sepenuhnya (bukan snapshot saved) supaya
    // perubahan pipeline dari luar terbaca apa adanya.
    onDraft(null);
  }
  async function save() {
    if (saving || !dirty) return; // no-op/konkuren: jangan sentuh config
    saving = true;
    saveError = "";
    notice = "";
    try {
      await onSave(draft);
      notice = "RTK tersimpan untuk combo ini.";
    } catch (e) {
      saveError = e.message || "Gagal menyimpan RTK.";
    } finally {
      saving = false;
    }
  }
</script>

<div class="rtk-picker">
  <div class="rtk-head">
    <strong>RTK per combo</strong>
    <span class="yr-small" aria-live="polite">
      {draft.enabled ? "Nyala" : "Mati"} ·
      {#if loadingCatalog}memuat katalog…
      {:else if !catalog}katalog belum termuat
      {:else if selected === null}semua filter aktif
      {:else}{selected.size} dari {allIds.length} filter aktif{/if}
      {#if dirty}· belum tersimpan{/if}
    </span>
  </div>

  <div class="rtk-controls">
    <label class="rtk-toggle">
      <input
        type="checkbox"
        checked={draft.enabled}
        disabled={saving}
        aria-label={`RTK aktif ${comboName}`}
        onchange={(e) => patch({ enabled: e.currentTarget.checked })}
      />
      <span>RTK aktif untuk combo ini</span>
    </label>
    <label class="rtk-field">
      <span>Gaya jawaban</span>
      <select
        class="yr-select"
        value={draft.style ?? ""}
        disabled={saving}
        aria-label={`Gaya jawaban RTK ${comboName}`}
        onchange={(e) => patch({ style: e.currentTarget.value || null })}
      >
        <option value="">Tanpa directive gaya</option>
        {#each RTK_STYLES as style (style)}
          <option value={style}>{style}</option>
        {/each}
      </select>
    </label>
    <label class="rtk-field">
      <span>Baris maksimum hasil tool</span>
      <input
        class="yr-input"
        type="number"
        min="0"
        max="10000"
        step="1"
        value={draft.maxLines}
        disabled={saving}
        aria-label={`Baris maksimum hasil tool RTK ${comboName}`}
        oninput={(e) => patch({ maxLines: clampRtkMaxLines(e.currentTarget.value) })}
      />
      <span class="yr-small">0 = bawaan filter.</span>
    </label>
  </div>

  {#if globalRtkEnabled === false}
    <p class="warn-text">Flag global RTK per combo sedang mati (Profil → Fitur) — pengaturan tersimpan tapi belum berjalan sampai flag dinyalakan.</p>
  {/if}
  {#if !draft.enabled}
    <p class="warn-text">RTK per combo ini mati — pengaturan di bawah tersimpan tapi tidak berjalan sampai dinyalakan.</p>
  {/if}
  {#if pipeline?.rtk?.categories !== undefined && !Array.isArray(pipeline.rtk.categories)}
    <p class="warn-text">Allowlist kategori tersimpan tidak valid (bukan daftar); kategori hanya terhapus bila filter diubah lalu disimpan.</p>
  {:else if pipeline?.rtk?.categories !== undefined}
    {#if draft.filtersTouched}
      <p class="warn-text">Combo ini memakai allowlist kategori dari API; filter sudah diubah, jadi menyimpan akan mengganti kategori dengan daftar filter.</p>
    {:else}
      <p class="warn-text">Combo ini memakai allowlist kategori dari API; kategori dipertahankan selama filter tidak diubah, dan hanya terhapus bila filter diubah lalu disimpan.</p>
    {/if}
  {/if}
  {#if catalogError}
    <p class="warn-text" role="alert">{catalogError}
      <button type="button" class="yr-btn ghost small" onclick={loadCatalog}>Coba lagi</button>
    </p>
  {/if}

  <div class="rtk-head">
    <strong>Filter RTK{catalog ? ` (${allIds.length})` : ""}</strong>
    <span class="yr-spacer"></span>
    <button type="button" class="yr-btn ghost small" aria-label={`Semua filter RTK ${comboName}`} disabled={!catalog || saving} onclick={() => patchFilters(undefined)}>Semua</button>
    <button type="button" class="yr-btn ghost small" aria-label={`Tidak ada filter RTK ${comboName}`} disabled={!catalog || saving} onclick={() => patchFilters([])}>Tidak ada</button>
  </div>

  {#if catalog}
    <input
      class="yr-input"
      type="search"
      placeholder="Cari filter…"
      aria-label={`Cari filter RTK ${comboName}`}
      bind:value={search}
    />
    {#each catalog.categories || [] as cat (cat)}
      {@const items = visible.filter((f) => f.category === cat)}
      {#if items.length}
        <fieldset>
          <legend>{cat}</legend>
          <div class="rtk-grid">
            {#each items as f (f.id)}
              <label class="rtk-item">
                <input
                  type="checkbox"
                  checked={selected === null || selected.has(f.id)}
                  disabled={saving}
                  onchange={() => toggle(f.id)}
                />
                <span class="rtk-text">
                  <span class="rtk-label">{f.label}</span>
                  <span class="rtk-id">{f.id}</span>
                </span>
              </label>
            {/each}
          </div>
        </fieldset>
      {/if}
    {/each}
    {#if !visible.length}<p class="yr-small">Tidak ada filter cocok dengan “{search.trim()}”.</p>{/if}
  {/if}

  <div class="rtk-actions">
    <button type="button" class="yr-btn primary small" aria-label={`Simpan RTK ${comboName}`} disabled={saving || !dirty} onclick={save}>
      {saving ? "Menyimpan…" : "Simpan RTK"}
    </button>
    {#if dirty}
      <button type="button" class="yr-btn ghost small" disabled={saving} onclick={cancelDraft}>Batalkan perubahan</button>
    {/if}
    {#if notice}<span class="yr-small" aria-live="polite">{notice}</span>{/if}
    {#if saveError}<span class="warn-text" role="alert">{saveError}</span>{/if}
  </div>
</div>

<style>
  .rtk-picker { display: flex; flex-direction: column; gap: 10px; margin-top: 10px; min-width: 0; }
  .rtk-head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .rtk-head button { min-height: 44px; }
  .rtk-controls { display: flex; flex-wrap: wrap; gap: 12px; align-items: end; }
  .rtk-toggle { display: flex; align-items: center; gap: 8px; min-height: 44px; cursor: pointer; font-size: 13px; font-weight: 500; }
  .rtk-toggle input { width: 20px; height: 20px; flex-shrink: 0; }
  .rtk-field { display: flex; flex-direction: column; gap: 4px; font-size: 13px; font-weight: 500; min-width: 0; flex: 1 1 180px; max-width: 280px; }
  .rtk-field .yr-input, .rtk-field .yr-select { min-height: 44px; }
  fieldset { border: 0; margin: 0; padding: 0; min-width: 0; }
  legend { font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: .04em; opacity: .7; padding: 0; }
  .rtk-grid { display: grid; grid-template-columns: 1fr; gap: 4px; margin-top: 4px; }
  @media (min-width: 640px) { .rtk-grid { grid-template-columns: 1fr 1fr; } }
  .rtk-item { display: flex; align-items: center; gap: 8px; min-height: 44px; padding: 6px 10px; border-radius: 10px; background: var(--yr-surface-2, rgba(127,127,127,.12)); cursor: pointer; min-width: 0; }
  .rtk-item input { width: 20px; height: 20px; flex-shrink: 0; }
  .rtk-text { min-width: 0; }
  .rtk-label, .rtk-id { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .rtk-label { font-size: 13px; font-weight: 500; }
  .rtk-id { font-size: 12px; opacity: .7; }
  .rtk-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; position: sticky; bottom: 0; padding: 8px 0; background: var(--yr-surface, inherit); z-index: 1; }
  .rtk-actions button { min-height: 44px; }
  .warn-text { color: #b45309; font-size: 13px; margin: 0; }
  :global(.dark) .warn-text { color: #fbbf24; }
</style>
