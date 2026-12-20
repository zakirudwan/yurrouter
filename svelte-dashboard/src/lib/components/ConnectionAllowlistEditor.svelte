<script>
  // Editor enabledModels per koneksi (Batch D) — presentasional:
  // draft dimiliki parent per conn.id (pola RTK), komponen ini hanya
  // menampilkan + meneruskan perubahan lewat onDraft. Teks textarea
  // state lokal supaya kursor tidak lompat saat parent re-render.
  import {
    draftFromConnection,
    isAllowlistDraftDirty,
    parseEnabledModelsText,
    countInvalidEnabledEntries,
    enabledModelsCurationWarning,
    isAllowlistEnforcedProvider,
    normalizedDuplicateGroups,
    defaultModelOutsideList,
    enabledWarningPrefixes,
  } from "../modelAllowlistDraft.js";

  let {
    connection,
    draft = null,
    saving = false,
    error = "",
    warnings = [],
    warningPrefixes = null,
    onDraft,
    onSave,
    onCancel,
  } = $props();

  const effective = $derived(draft ?? draftFromConnection(connection));
  // draft null memakai effective supaya non-array warisan (mode all,
  // pembersihan tertunda) tetap bisa disimpan/dibersihkan.
  const dirty = $derived(isAllowlistDraftDirty(draft ?? effective, connection));
  const parsed = $derived(parseEnabledModelsText(effective.text));
  const invalidInherited = $derived(
    countInvalidEnabledEntries(connection?.providerSpecificData?.enabledModels),
  );
  const prefixes = $derived(warningPrefixes?.length
    ? warningPrefixes
    : enabledWarningPrefixes({ providerId: connection?.provider, connection }));
  const duplicates = $derived(
    parsed.ok ? normalizedDuplicateGroups(parsed.value, prefixes) : [],
  );
  const defaultOutside = $derived(
    effective.mode === "only" && parsed.ok
      && defaultModelOutsideList(connection?.defaultModel, parsed.value, prefixes),
  );
  const curation = $derived(
    effective.mode === "only" && parsed.ok
      ? enabledModelsCurationWarning(connection?.provider, parsed.value)
      : null,
  );

  // Teks lokal anti-kursor: sinkron hanya saat koneksi berganti atau
  // draft dibuang parent (cancel/simpan/prune), bukan tiap ketikan.
  let localText = $state("");
  let syncKey = $state("");
  $effect(() => {
    const key = `${connection?.id}:${draft ? "draft" : "saved"}`;
    if (key !== syncKey) {
      syncKey = key;
      localText = effective.text;
    }
  });

  function setMode(mode) {
    onDraft?.({ mode, text: localText });
  }
  function onText(event) {
    localText = event.currentTarget.value;
    onDraft?.({ mode: effective.mode, text: localText });
  }
  function removeEntry(entry) {
    if (!parsed.ok) return;
    localText = parsed.value.filter((e) => e !== entry).join("\n");
    onDraft?.({ mode: effective.mode, text: localText });
  }
</script>

<fieldset class="allowlist-editor">
  <legend>Model yang diizinkan (koneksi ini saja)</legend>
  <p class="hint">
    {#if isAllowlistEnforcedProvider(connection?.provider)}
      Provider ini menegakkan daftar: model di luar daftar diblokir routing chat untuk koneksi ini.
    {:else}
      Untuk provider ini daftar adalah kurasi listing; searchViaChat/OCR tetap menegakkan
      modelnya. Gunakan panel Nonaktifkan model untuk memblokir.
    {/if}
  </p>
  <label class="radio-row">
    <input
      type="radio"
      name={`enabled-mode-${connection?.id}`}
      checked={effective.mode === "all"}
      onchange={() => setMode("all")}
    />
    Semua model (passthrough)
  </label>
  <label class="radio-row">
    <input
      type="radio"
      name={`enabled-mode-${connection?.id}`}
      checked={effective.mode === "only"}
      onchange={() => setMode("only")}
    />
    Hanya model ini
  </label>

  {#if effective.mode === "only"}
    <label class="text-label" for={`enabled-text-${connection?.id}`}>
      Satu model per baris atau pisah koma ({parsed.count}/500)
    </label>
    <textarea
      id={`enabled-text-${connection?.id}`}
      class="allowlist-textarea"
      rows="5"
      spellcheck="false"
      placeholder={"gpt-5\no3"}
      value={localText}
      oninput={onText}
      aria-label="Daftar model yang diizinkan"
    ></textarea>
    {#if !parsed.ok}
      <p role="alert" class="bad">{parsed.error}</p>
    {:else if parsed.value.length === 0}
      <p role="alert" class="bad">
        Daftar kosong tidak bisa disimpan sebagai Hanya model ini — isi minimal satu model
        atau pilih Semua model.
      </p>
    {/if}
    <div class="chips">
      {#each parsed.ok ? parsed.value : [] as entry (entry)}
        <span class="chip">
          <code>{entry}</code>
          <button
            type="button"
            class="chip-remove"
            aria-label={`Hapus ${entry}`}
            onclick={() => removeEntry(entry)}
          >×</button>
        </span>
      {/each}
    </div>
    {#if duplicates.length}
      <p role="status" class="warn">
        Peringatan: entri duplikat sesudah normalisasi:
        {duplicates.map((g) => g.join(" = ")).join("; ")}
      </p>
    {/if}
    {#if defaultOutside}
      <p role="status" class="warn">
        Peringatan: model bawaan {connection.defaultModel} di luar daftar ini.
      </p>
    {/if}
    {#if curation}
      <p role="status" class="warn">{curation}</p>
    {/if}
  {/if}

  {#if invalidInherited > 0}
    <p role="alert" class="warn">
      {#if Array.isArray(connection?.providerSpecificData?.enabledModels)}
        Peringatan: daftar tersimpan punya {invalidInherited} entri tidak valid warisan.
        Simpan mode Hanya untuk memperbaikinya, atau Semua model untuk membersihkannya.
      {:else}
        Peringatan: daftar tersimpan rusak (bukan array) sehingga koneksi ini passthrough
        semua model. Simpan Semua model untuk membersihkannya, atau Hanya model ini untuk membatasi.
      {/if}
    </p>
  {/if}
  {#if error}
    <p role="alert" class="bad">{error}</p>
  {/if}
  {#each warnings as warning (warning)}
    <p role="status" class="warn">{warning}</p>
  {/each}

  <div class="actions">
    <button
      type="button"
      class="yr-btn primary yr-transition allowlist-btn"
      disabled={saving || !dirty}
      onclick={() => onSave?.()}
    >
      {saving ? "Menyimpan…" : "Simpan daftar model"}
    </button>
    <button
      type="button"
      class="yr-btn ghost yr-transition allowlist-btn"
      disabled={saving || !draft}
      onclick={() => onCancel?.()}
    >
      Batalkan perubahan
    </button>
  </div>
</fieldset>

<style>
  .allowlist-editor {
    border: 1px solid var(--color-border);
    border-radius: var(--yr-radius-md);
    padding: 12px 14px;
    margin-top: 10px;
    min-width: 0;
  }
  .allowlist-editor legend {
    font-weight: 650;
    font-size: 13.5px;
    padding: 0 6px;
  }
  .hint, .text-label {
    font-size: 12.5px;
    color: var(--color-text-muted);
    overflow-wrap: anywhere;
  }
  .radio-row {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 44px;
    cursor: pointer;
    font-size: 14px;
  }
  .radio-row input {
    width: 20px;
    height: 20px;
    flex-shrink: 0;
  }
  .allowlist-textarea {
    width: 100%;
    box-sizing: border-box;
    font-size: 16px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    padding: 10px 12px;
    border: 1px solid var(--color-border);
    border-radius: var(--yr-radius-md);
    background: var(--color-bg);
    color: var(--color-text-main);
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 8px;
  }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    border-radius: 999px;
    background: var(--color-surface-2);
    padding-left: 12px;
    font-size: 12px;
    max-width: 100%;
  }
  .chip code {
    overflow-wrap: anywhere;
  }
  .chip-remove {
    min-height: 44px;
    min-width: 44px;
    border-radius: 999px;
    font-size: 16px;
    color: var(--color-text-muted);
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 10px;
  }
  .allowlist-btn {
    min-height: 44px;
  }
  .bad {
    color: var(--color-danger);
    font-size: 13px;
    overflow-wrap: anywhere;
  }
  .warn {
    color: var(--color-warning, #b45309);
    font-size: 13px;
    overflow-wrap: anywhere;
  }
</style>
