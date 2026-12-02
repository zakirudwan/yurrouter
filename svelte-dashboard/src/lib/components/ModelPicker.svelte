<script>
  // Pemilih model bersama v2 — padanan ModelPicker + ModelSelectModal
  // legacy: tombol pemicu (mode field, satu nilai) atau modal saja
  // (mode multi, klik untuk tambah/hapus), pencarian dengan eksklusi
  // !token/-token dan /regex/, grup Combos dulu lalu per provider.
  // Data + aturan pengelompokan di lib/modelPicker.js.
  // Isian manual tetap tersedia di modal untuk model yang tidak ada
  // di katalog (provider passthrough / id baru).
  import Icon from "./Icon.svelte";
  import {
    buildModelGroups,
    filterModelGroups,
    loadModelPickerData,
    parseSearchQuery,
  } from "../modelPicker.js";

  let {
    // Mode field: pemicu + modal satu nilai.
    field = false,
    label = "",
    value = "",
    placeholder = "Pilih model…",
    disabled = false,
    allowClear = false,
    clearLabel = "Bersihkan pilihan",
    onChange,
    // Mode modal: induk yang membuka/menutup.
    open = false,
    onClose,
    title = "Pilih Model",
    kindFilter = null,
    capFilter = null,
    showCombos = true,
    selectedValues = null,
    closeOnSelect = null,
    onSelect,
    onDeselect,
    onSelectBatch,
    onDeselectBatch,
  } = $props();

  let fieldOpen = $state(false);
  let query = $state("");
  let manual = $state("");
  let loading = $state(false);
  let loadError = $state("");
  let data = $state(null);
  let searchInput = $state(null);
  let manualInput = $state(null);

  const modalOpen = $derived(field ? fieldOpen : open);
  const multi = $derived(closeOnSelect === null ? !field : !closeOnSelect);
  const selected = $derived(
    selectedValues ?? (field && value ? [value] : [])
  );
  const parsedQuery = $derived(parseSearchQuery(query));
  const built = $derived(
    data ? buildModelGroups(data, { kindFilter, capFilter }) : { combos: [], groups: [] }
  );
  const visible = $derived.by(() => {
    const filtered = filterModelGroups(built, query, selected);
    return showCombos ? filtered : { ...filtered, combos: [] };
  });
  const visibleModels = $derived(
    visible.groups.flatMap((g) => g.models.filter((m) => !m.isPlaceholder))
  );
  const visibleUnadded = $derived(
    visibleModels.filter((m) => !selected.includes(m.value))
  );
  const visibleAdded = $derived(
    visibleModels.filter((m) => selected.includes(m.value))
  );
  const isEmpty = $derived(
    !loading && !loadError && visible.combos.length === 0 && visible.groups.length === 0
  );

  async function load(force = false) {
    loading = true;
    loadError = "";
    try {
      data = await loadModelPickerData({ force });
    } catch (e) {
      // Daftar yang sudah tampil tidak dibuang gara-gara muat ulang
      // gagal; error hanya untuk keadaan belum ada data sama sekali.
      if (!data) loadError = e?.message || "Gagal memuat daftar model.";
    } finally {
      loading = false;
    }
  }

  // Transisi buka saja (bukan tiap perubahan loading/data, supaya
  // efek tidak memicu muat ulang berputar). Tiap bukaan memuat lagi:
  // cache modul di-revalidate terhadap model custom, jadi perubahan
  // dari halaman lain/tab lain ikut terbaca tanpa reload halaman.
  // Daftar lama tetap tampil selama probe/muat ulang berjalan.
  let wasOpen = false;
  $effect(() => {
    if (modalOpen && !wasOpen) {
      query = "";
      manual = "";
      load();
      // Fokus pencarian setelah modal ter-render.
      queueMicrotask(() => searchInput?.focus());
    }
    wasOpen = modalOpen;
  });

  function close() {
    if (field) fieldOpen = false;
    else onClose?.();
  }

  function pick(model) {
    if (model.isPlaceholder) {
      // Node compatible tanpa model terdaftar: isi kolom manual
      // dengan pola prefix/model-id supaya id-nya diedit dulu.
      manual = model.value;
      manualInput?.focus();
      manualInput?.select();
      return;
    }
    const isAdded = selected.includes(model.value);
    if (field) {
      onChange?.(model.value, model);
      close();
      return;
    }
    if (isAdded && onDeselect) onDeselect(model.value, model);
    else onSelect?.(model.value, model);
    if (!multi) close();
  }

  function pickManual() {
    const v = manual.trim();
    if (!v) return;
    // Manual = tambah/pakai, bukan toggle: nilai yang sudah terpilih
    // tidak dihapus oleh tombol Tambah.
    if (field) {
      onChange?.(v, { id: v, name: v, value: v });
      close();
    } else {
      if (!selected.includes(v)) onSelect?.(v, { id: v, name: v, value: v });
      if (multi) manual = "";
      else close();
    }
  }

  function selectAllVisible() {
    if (onSelectBatch) onSelectBatch(visibleUnadded.map((m) => m.value));
    else visibleUnadded.forEach((m) => onSelect?.(m.value, m));
  }
  function deselectAllVisible() {
    if (onDeselectBatch) onDeselectBatch(visibleAdded.map((m) => m.value));
    else visibleAdded.forEach((m) => onDeselect?.(m.value, m));
  }

  function onKeydown(event) {
    if (event.key === "Escape") close();
  }
</script>

<svelte:window onkeydown={modalOpen ? onKeydown : undefined} />

{#if field}
  <div class="picker-field">
    {#if label}<span class="picker-label">{label}</span>{/if}
    <div class="picker-trigger-row">
      <button
        type="button"
        class="picker-trigger yr-transition"
        {disabled}
        title={value ? `Model: ${value}` : placeholder}
        aria-haspopup="dialog"
        onclick={() => (fieldOpen = true)}
      >
        {#if value}
          <code class="picker-value">{value}</code>
        {:else}
          <span class="picker-placeholder">{placeholder}</span>
        {/if}
        <Icon name="expand_more" size={18} />
      </button>
      {#if allowClear && value}
        <button
          type="button"
          class="picker-clear yr-transition"
          {disabled}
          title={clearLabel}
          aria-label={clearLabel}
          onclick={() => onChange?.("", null)}
        >
          <Icon name="close" size={15} />
        </button>
      {/if}
    </div>
  </div>
{/if}

{#if modalOpen}
  <div
    class="backdrop"
    role="presentation"
    onclick={(e) => e.target === e.currentTarget && close()}
  >
    <div class="dialog" role="dialog" aria-modal="true" aria-label={title}>
      <div class="dialog-head">
        <h2>{title}</h2>
        <button
          type="button"
          class="icon-btn yr-transition"
          aria-label="Tutup pemilih model"
          onclick={close}
        >
          <Icon name="close" size={17} />
        </button>
      </div>

      <p class="info-bar">
        <Icon name="info" size={14} />
        <span>
          {multi
            ? "Klik untuk menambah, klik lagi untuk menghapus."
            : "Klik model untuk memilih."}
          Pencarian mendukung eksklusi (mis. claude -haiku) dan RegEx (/pola/).
        </span>
      </p>

      <div class="search-row">
        <Icon name="search" size={15} />
        <input
          bind:this={searchInput}
          type="text"
          placeholder="Cari model (mis. claude -haiku, !embed, /regex/)…"
          aria-label="Cari model"
          autocomplete="off"
          bind:value={query}
        />
        {#if parsedQuery.isRegex}<span class="query-badge">regex</span>{/if}
        {#if parsedQuery.negativeTerms.length && !parsedQuery.isRegex}
          <span class="query-badge warn">!exclude</span>
        {/if}
        {#if query}
          <button
            type="button"
            class="icon-btn small yr-transition"
            aria-label="Bersihkan pencarian"
            onclick={() => (query = "")}
          >
            <Icon name="close" size={14} />
          </button>
        {/if}
      </div>

      {#if multi && visibleModels.length}
        <div class="batch-row">
          <span>
            {visibleModels.length} model
            {#if selected.length}
              <span class="batch-selected">({selected.length} terpilih)</span>
            {/if}
          </span>
          <span class="batch-actions">
            {#if visibleUnadded.length}
              <button type="button" class="batch-btn yr-transition" onclick={selectAllVisible}>
                Pilih semua ({visibleUnadded.length})
              </button>
            {/if}
            {#if visibleAdded.length}
              <button type="button" class="batch-btn muted yr-transition" onclick={deselectAllVisible}>
                Hapus pilihan ({visibleAdded.length})
              </button>
            {/if}
          </span>
        </div>
      {/if}

      <div class="model-scroll">
        {#if loading && !data}
          <p class="state-text">Memuat daftar model…</p>
        {:else if loadError}
          <div class="state-box">
            <p class="state-text error-text">{loadError}</p>
            <button type="button" class="batch-btn yr-transition" onclick={() => load(true)}>
              Coba lagi
            </button>
          </div>
        {:else if isEmpty}
          <div class="state-box">
            <Icon name="search_off" size={26} />
            <p class="state-text">
              {query
                ? "Tidak ada model cocok dengan pencarian."
                : "Tidak ada model tersedia — hubungkan provider dulu, atau isi manual di bawah."}
            </p>
          </div>
        {:else}
          {#if visible.combos.length}
            <section aria-label="Combo">
              <h3 class="group-head">
                <Icon name="layers" size={14} /> Combo
                <span class="group-count">({visible.combos.length})</span>
              </h3>
              <div class="chips">
                {#each visible.combos as combo (combo.id || combo.name)}
                  {@const isAdded = selected.includes(combo.name)}
                  <button
                    type="button"
                    class="model-chip yr-transition"
                    class:selected={isAdded}
                    aria-pressed={multi ? isAdded : undefined}
                    onclick={() =>
                      pick({ id: combo.name, name: combo.name, value: combo.name })}
                  >
                    {#if isAdded}<Icon name="check" size={11} />{/if}
                    {combo.name}
                  </button>
                {/each}
              </div>
            </section>
          {/if}

          {#each visible.groups as group (group.providerId)}
            <section aria-label={group.name}>
              <h3 class="group-head">
                <span
                  class="provider-mark"
                  style={group.color ? `background:${group.color}` : undefined}
                  aria-hidden="true"
                >
                  <img
                    src={`/providers/${group.providerId}.png`}
                    alt=""
                    width="16"
                    height="16"
                    loading="lazy"
                    onerror={(e) => (e.currentTarget.style.display = "none")}
                  />
                  <span>{(group.name || group.providerId).slice(0, 2).toUpperCase()}</span>
                </span>
                {group.name}
                <span class="group-count">({group.models.length})</span>
              </h3>
              <div class="chips">
                {#each group.models as model (model.value)}
                  {@const isAdded = selected.includes(model.value)}
                  <button
                    type="button"
                    class="model-chip yr-transition"
                    class:selected={isAdded}
                    class:placeholder={model.isPlaceholder}
                    aria-pressed={multi && !model.isPlaceholder ? isAdded : undefined}
                    title={model.isPlaceholder
                      ? "Klik untuk mengisi manual, lalu edit id modelnya"
                      : model.value}
                    onclick={() => pick(model)}
                  >
                    {#if isAdded && !model.isPlaceholder}<Icon name="check" size={11} />{/if}
                    {#if model.isPlaceholder}<Icon name="edit" size={11} />{/if}
                    <span class="chip-name">{model.name}</span>
                    {#if model.isCustom}<span class="custom-tag">custom</span>{/if}
                    {#if model.caps?.vision}
                      <span class="cap-icon" title="Vision — mendukung input gambar">
                        <Icon name="visibility" size={12} />
                      </span>
                    {/if}
                    {#if model.caps?.reasoning}
                      <span class="cap-icon" title="Reasoning — mendukung penalaran">
                        <Icon name="neurology" size={12} />
                      </span>
                    {/if}
                  </button>
                {/each}
              </div>
            </section>
          {/each}
        {/if}
      </div>

      <div class="manual-row">
        <input
          bind:this={manualInput}
          type="text"
          placeholder="Isi manual: provider/model-id"
          aria-label="Isi model manual"
          autocomplete="off"
          bind:value={manual}
          onkeydown={(e) => e.key === "Enter" && (e.preventDefault(), pickManual())}
        />
        <button
          type="button"
          class="manual-btn yr-transition"
          disabled={!manual.trim()}
          onclick={pickManual}
        >
          {multi ? "Tambah" : "Pakai"}
        </button>
        {#if multi}
          <button type="button" class="manual-btn done yr-transition" onclick={close}>
            Selesai
          </button>
        {/if}
      </div>
    </div>
  </div>
{/if}

<style>
  .picker-field {
    display: flex;
    flex-direction: column;
    gap: 5px;
    min-width: 0;
  }
  .picker-label {
    font-size: 12.5px;
    font-weight: 600;
    color: var(--color-text-main);
  }
  .picker-trigger-row {
    display: flex;
    gap: 6px;
    min-width: 0;
  }
  .picker-trigger {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 9px 12px;
    border: 1px solid var(--color-border);
    border-radius: var(--yr-radius-md);
    background: var(--color-surface);
    color: var(--color-text-muted);
    font: inherit;
    font-size: 13.5px;
    text-align: left;
  }
  .picker-trigger:hover:not(:disabled) {
    border-color: var(--color-brand-500);
  }
  .picker-trigger:disabled {
    opacity: 0.55;
  }
  .picker-value {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--color-text-main);
    font-size: 13px;
  }
  .picker-placeholder {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .picker-clear {
    display: inline-flex;
    align-items: center;
    padding: 0 10px;
    border: 1px solid var(--color-border);
    border-radius: var(--yr-radius-md);
    background: var(--color-surface);
    color: var(--color-text-muted);
  }
  .picker-clear:hover:not(:disabled) {
    color: var(--color-danger);
  }

  .backdrop {
    position: fixed;
    inset: 0;
    z-index: 70;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
    background: rgba(10, 10, 10, 0.45);
  }
  .dialog {
    width: 100%;
    max-width: 720px;
    max-height: min(88dvh, 760px);
    display: flex;
    flex-direction: column;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--yr-radius-lg);
    background: var(--color-surface);
    box-shadow: var(--shadow-elevated);
    padding: 16px;
    min-width: 0;
  }
  .dialog-head {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .dialog-head h2 {
    flex: 1;
    min-width: 0;
    margin: 0;
    font-size: 15.5px;
    font-weight: 700;
    overflow-wrap: anywhere;
  }
  .icon-btn {
    display: inline-flex;
    padding: 6px;
    border-radius: 8px;
    color: var(--color-text-muted);
    flex-shrink: 0;
  }
  .icon-btn:hover {
    background: var(--color-surface-2);
    color: var(--color-text-main);
  }
  .icon-btn.small {
    padding: 3px;
  }
  .info-bar {
    display: flex;
    align-items: flex-start;
    gap: 7px;
    margin: 12px 0 0;
    padding: 8px 11px;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--yr-radius-md);
    background: var(--color-bg);
    color: var(--color-text-muted);
    font-size: 12px;
  }
  .search-row {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 12px;
    padding: 8px 11px;
    border: 1px solid var(--color-border);
    border-radius: var(--yr-radius-md);
    background: var(--color-surface);
    color: var(--color-text-muted);
    min-width: 0;
  }
  .search-row input {
    flex: 1;
    min-width: 0;
    border: 0;
    outline: 0;
    background: none;
    color: var(--color-text-main);
    font: inherit;
    font-size: 13.5px;
  }
  .query-badge {
    font-size: 10px;
    font-weight: 700;
    padding: 1px 6px;
    border-radius: 5px;
    background: var(--color-surface-2);
    color: var(--color-brand-600);
    flex-shrink: 0;
  }
  .query-badge.warn {
    color: #b45309;
  }
  .batch-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
    margin-top: 10px;
    font-size: 11.5px;
    color: var(--color-text-muted);
  }
  .batch-selected {
    color: var(--color-brand-600);
    font-weight: 600;
  }
  .batch-actions {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
  }
  .batch-btn {
    padding: 4px 10px;
    border-radius: 7px;
    background: var(--color-surface-2);
    color: var(--color-brand-600);
    font-size: 11.5px;
    font-weight: 600;
  }
  .batch-btn.muted {
    color: var(--color-text-muted);
  }
  .batch-btn:hover {
    background: var(--color-surface-3);
  }
  .model-scroll {
    flex: 1;
    min-height: 120px;
    overflow-y: auto;
    overscroll-behavior: contain;
    margin-top: 12px;
    padding-right: 2px;
  }
  .model-scroll section {
    margin-bottom: 14px;
  }
  .group-head {
    position: sticky;
    top: 0;
    z-index: 1;
    display: flex;
    align-items: center;
    gap: 7px;
    margin: 0 0 7px;
    padding: 3px 0;
    background: var(--color-surface);
    font-size: 12.5px;
    font-weight: 650;
    color: var(--color-brand-600);
  }
  .group-count {
    font-size: 10.5px;
    font-weight: 500;
    color: var(--color-text-muted);
  }
  .provider-mark {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 18px;
    height: 18px;
    border-radius: 5px;
    background: var(--color-surface-3);
    color: #fff;
    font-size: 8px;
    font-weight: 700;
    overflow: hidden;
    flex-shrink: 0;
  }
  .provider-mark img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: contain;
    background: var(--color-surface);
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .model-chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    max-width: 100%;
    padding: 5px 10px;
    border: 1px solid var(--color-border);
    border-radius: 999px;
    background: var(--color-surface);
    color: var(--color-text-main);
    font-size: 12px;
    font-weight: 550;
    text-align: left;
  }
  .model-chip:hover {
    border-color: var(--color-brand-500);
  }
  .model-chip.selected {
    background: var(--color-brand-500);
    border-color: var(--color-brand-500);
    color: #fff;
  }
  .model-chip.placeholder {
    border-style: dashed;
    color: var(--color-text-muted);
    font-style: italic;
  }
  .chip-name {
    overflow-wrap: anywhere;
    min-width: 0;
  }
  .custom-tag {
    font-size: 9px;
    opacity: 0.65;
    font-weight: 500;
  }
  .cap-icon {
    display: inline-flex;
    opacity: 0.75;
  }
  .state-box {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    padding: 28px 16px;
    color: var(--color-text-muted);
    text-align: center;
  }
  .state-text {
    margin: 0;
    font-size: 13px;
    color: var(--color-text-muted);
  }
  .error-text {
    color: var(--color-danger);
  }
  .manual-row {
    display: flex;
    gap: 8px;
    margin-top: 12px;
    padding-top: 12px;
    border-top: 1px solid var(--color-border-subtle);
    min-width: 0;
  }
  .manual-row input {
    flex: 1;
    min-width: 0;
    padding: 9px 12px;
    border: 1px solid var(--color-border);
    border-radius: var(--yr-radius-md);
    background: var(--color-surface);
    color: var(--color-text-main);
    font: inherit;
    font-size: 13.5px;
  }
  .manual-btn {
    padding: 9px 14px;
    border-radius: var(--yr-radius-md);
    background: var(--color-surface-2);
    color: var(--color-text-main);
    font-size: 13px;
    font-weight: 600;
    white-space: nowrap;
  }
  .manual-btn.done {
    background: var(--color-brand-500);
    color: #fff;
  }
  .manual-btn:disabled {
    opacity: 0.55;
  }
</style>
