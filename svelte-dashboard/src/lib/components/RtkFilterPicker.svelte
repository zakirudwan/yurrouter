<script>
  // Picker 55 filter RTK per combo (v2) — katalog GET /api/yur/rtk/filters,
  // simpan ke pipeline.rtk.filters lewat callback parent (persistStrategies
  // baca-ulang segar, section pipeline lain tidak tertimpa).
  // Semantik sama legacy: tanpa filters+categories = semua aktif;
  // picker menulis satu dimensi (filters), categories dibersihkan.
  let { comboName, pipeline = null, globalRtkEnabled = null, onSave } = $props();

  let catalog = $state(null);
  let catalogError = $state("");
  let loadingCatalog = $state(false);
  let search = $state("");
  let saving = $state(false);
  let saveError = $state("");
  let notice = $state("");
  // Pilihan lokal (dirty): draft null + draftAll false = ikut tersimpan;
  // draftAll true = reset ke semua (sentinel terpisah, bukan null).
  let draft = $state(null);
  let draftAll = $state(false);

  const savedSelected = $derived.by(() => {
    const rtk = pipeline?.rtk;
    if (!rtk || (rtk.filters === undefined && rtk.categories === undefined)) return null;
    const byFilter = rtk.filters === undefined ? null : new Set(rtk.filters);
    const byCategory =
      rtk.categories === undefined
        ? null
        : new Set((catalog?.filters || []).filter((f) => rtk.categories.includes(f.category)).map((f) => f.id));
    if (byFilter && byCategory) return new Set([...byFilter].filter((id) => byCategory.has(id)));
    return byFilter || byCategory || new Set();
  });
  const selected = $derived(draftAll ? null : (draft ?? savedSelected));
  const allIds = $derived((catalog?.filters || []).map((f) => f.id));
  // Dirty = kesetaraan semantik, bukan keberadaan draft: toggle bolak-balik
  // / klik Semua saat sudah semua / pilih semua manual = tidak dirty,
  // simpan no-op tidak boleh menyalakan RTK combo.
  const sameSelection = (a, b) => {
    const norm = (x) => (x === null || (allIds.length > 0 && x.size === allIds.length && allIds.every((id) => x.has(id))) ? null : x);
    const na = norm(a), nb = norm(b);
    if (na === null || nb === null) return na === nb;
    return na.size === nb.size && [...na].every((id) => nb.has(id));
  };
  const dirty = $derived.by(() => {
    if (!draftAll && draft === null) return false;
    if (!catalog) return true;
    return !sameSelection(draftAll ? null : draft, savedSelected);
  });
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
    } catch (e) {
      catalogError = e.message || "Gagal memuat katalog filter RTK.";
    } finally {
      loadingCatalog = false;
    }
  }
  loadCatalog();

  function toggle(id) {
    const current = selected === null ? new Set(allIds) : new Set(selected);
    if (current.has(id)) current.delete(id);
    else current.add(id);
    draft = current;
    draftAll = false;
    notice = "";
  }
  function setAll() {
    draft = null;
    draftAll = true; // semua = tanpa allowlist
    notice = "";
  }
  function setNone() {
    draft = new Set();
    draftAll = false;
    notice = "";
  }
  function cancelDraft() {
    draft = null;
    draftAll = false;
  }
  async function save() {
    if (!dirty) return; // no-op: jangan sentuh config / nyalakan RTK
    saving = true;
    saveError = "";
    notice = "";
    try {
      const filters = draftAll ? undefined : [...(draft ?? [])];
      await onSave(filters);
      cancelDraft();
      notice = filters === undefined ? "Semua filter RTK aktif untuk combo ini." : `${filters.length} filter RTK tersimpan.`;
    } catch (e) {
      saveError = e.message || "Gagal menyimpan filter RTK.";
    } finally {
      saving = false;
    }
  }
</script>

<div class="rtk-picker">
  <div class="rtk-head">
    <strong>Filter RTK{catalog ? ` (${allIds.length})` : ""}</strong>
    <span class="yr-small" aria-live="polite">
      {#if loadingCatalog}Memuat katalog…
      {:else if !catalog}Katalog belum termuat
      {:else if selected === null}Semua filter aktif
      {:else}{selected.size} dari {allIds.length} aktif{/if}
      {#if dirty}· belum tersimpan{/if}
    </span>
    <span class="yr-spacer"></span>
    <button type="button" class="yr-btn ghost small" aria-label={`Semua filter RTK ${comboName}`} disabled={!catalog || saving} onclick={setAll}>Semua</button>
    <button type="button" class="yr-btn ghost small" aria-label={`Tidak ada filter RTK ${comboName}`} disabled={!catalog || saving} onclick={setNone}>Tidak ada</button>
  </div>

  {#if globalRtkEnabled === false}
    <p class="warn-text">Flag global RTK per combo sedang mati (Profil → Fitur) — filter tersimpan tapi belum berjalan sampai flag dinyalakan.</p>
  {/if}
  {#if pipeline?.rtk && pipeline.rtk.enabled === false}
    <p class="warn-text">RTK per combo ini sedang mati — menyimpan filter tidak menyalakannya.</p>
  {/if}
  {#if pipeline?.rtk?.categories !== undefined}
    <p class="warn-text">Combo ini memakai allowlist kategori dari API; menyimpan picker akan menggantinya dengan daftar filter.</p>
  {/if}
  {#if catalogError}
    <p class="warn-text" role="alert">{catalogError}
      <button type="button" class="yr-btn ghost small" onclick={loadCatalog}>Coba lagi</button>
    </p>
  {/if}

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
    <button type="button" class="yr-btn primary small" aria-label={`Simpan filter RTK ${comboName}`} disabled={saving || !catalog || !dirty} onclick={save}>
      {saving ? "Menyimpan…" : "Simpan filter RTK"}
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
