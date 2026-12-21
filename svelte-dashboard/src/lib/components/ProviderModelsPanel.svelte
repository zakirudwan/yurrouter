<script>
  import { onMount } from "svelte";
  import { addCustomModel, fetchModelSyncSettings, syncProviderModels } from "../api.js";

  let { providerId, storageAlias, isCompatible, connections } = $props();
  let modelId = $state("");
  let type = $state("llm");
  let adding = $state(false);
  let customError = $state("");
  let customNotice = $state("");
  const active = $derived(connections.some(c => c.isActive !== false));
  const options = [
    ["autoFetch", "Ambil dan impor model saat halaman dibuka"],
    ["autoSync", "Sinkronkan otomatis"],
    ["autoHideFailed", "Sembunyikan otomatis model yang gagal"],
  ];
  let settings = $state(null);
  let settingsError = $state("");
  let syncing = $state(false);
  let syncError = $state("");
  let result = $state(null);
  let saving = $state(false);
  let saved = $state(false);
  let fetched = $state(false);

  async function add(event) {
    event.preventDefault();
    if (adding || !modelId.trim()) return;
    adding = true;
    customError = customNotice = "";
    try {
      const data = await addCustomModel(storageAlias, modelId.trim(), type);
      if (data.added === false || data.error) {
        customError = data.error || data.message || "Model sudah terdaftar.";
        return;
      }
      customNotice = `Model ${modelId.trim()} ditambahkan.`;
      modelId = "";
      window.dispatchEvent(new CustomEvent("customModelChanged"));
    } catch (e) { customError = e.message; }
    finally { adding = false; }
  }

  async function loadSettings() {
    settingsError = "";
    try { settings = (await fetchModelSyncSettings(providerId)).settings; }
    catch (e) { settingsError = e.message; }
  }

  async function sync() {
    if (!active || syncing) return;
    fetched = true;
    syncing = true;
    result = null;
    syncError = "";
    try {
      result = await syncProviderModels(providerId, "sync");
      window.dispatchEvent(new CustomEvent("customModelChanged"));
    } catch (e) {
      // Pesan upstream bisa memuat URL atau kredensial. Jangan tampilkan mentah.
      syncError = e.status === 401 ? e.message : "Sinkronisasi gagal. Periksa koneksi dan daftar model upstream, lalu coba lagi.";
    } finally { syncing = false; }
  }

  async function changeSetting(key, checked) {
    const previous = settings;
    settings = { ...settings, [key]: checked };
    saving = true;
    saved = false;
    settingsError = "";
    try {
      const data = await syncProviderModels(providerId, "settings", { [key]: checked });
      settings = data.settings;
      saved = true;
      if (checked && (key === "autoFetch" || key === "autoSync")) await sync();
    } catch {
      settings = previous;
      settingsError = "Gagal menyimpan pengaturan sinkronisasi.";
    } finally { saving = false; }
  }

  onMount(() => { if (isCompatible) void loadSettings(); });
  $effect(() => {
    if (isCompatible && settings?.autoFetch && active && !saving && !fetched) void sync();
  });
</script>

<section class="yr-panel" aria-label="Tambah model kustom">
  <div class="yr-panel-head"><h2>Tambah model kustom</h2></div>
  <form onsubmit={add}>
    <label>ID model<input class="yr-input" placeholder="ID dari provider" required bind:value={modelId} disabled={adding} /></label>
    <label>Jenis<select class="yr-select" bind:value={type} disabled={adding}>
      <option value="llm">Chat / LLM</option><option value="stt">Suara ke teks (STT)</option>
    </select></label>
    <button class="yr-btn primary" disabled={adding || !modelId.trim()}>{adding ? "Menambahkan…" : "Tambah model"}</button>
  </form>
  {#if customError}<p class="bad" role="alert">{customError}</p>{/if}
  {#if customNotice}<p role="status">{customNotice}</p>{/if}
</section>

{#if isCompatible}
  <section class="yr-panel" aria-label="Model Compatible">
    <div class="yr-panel-head"><h2>Model Compatible</h2></div>
    <p class="yr-panel-desc">{active ? "Impor daftar model dari koneksi aktif dan perbarui model yang sudah ada." : "Tambahkan atau aktifkan koneksi untuk menyinkronkan model."}</p>
    <button class="yr-btn primary" disabled={!active || syncing || saving} onclick={sync}>{syncing ? "Menyinkronkan…" : "Sinkronkan"}</button>
    {#if syncError}<p class="bad" role="alert">{syncError}</p>{/if}
    {#if result}
      <p role="status">Total {result.total} · Diimpor {result.imported} · Diperbarui {result.updated} · Dilewati {result.skipped}</p>
    {/if}
    {#if settings}
      {#each options as [key, label]}
        <label class="option"><input type="checkbox" checked={settings[key] === true} disabled={saving || syncing}
          onchange={(e) => changeSetting(key, e.currentTarget.checked)} />{label}</label>
      {/each}
      {#if saved}<p role="status">Pengaturan disimpan.</p>{/if}
    {:else if !settingsError}<p>Memuat pengaturan…</p>{/if}
    {#if settingsError}
      <p class="bad" role="alert">{settingsError} {#if !settings}<button class="yr-btn ghost" onclick={loadSettings}>Coba lagi</button>{/if}</p>
    {/if}
  </section>
{/if}

<style>
  form { display: flex; flex-wrap: wrap; align-items: end; gap: 10px; }
  label { min-width: 0; font-size: 13px; }
  form label:first-child { flex: 1 1 230px; }
  .option { display: flex; align-items: center; gap: 8px; min-height: 38px; }
  p { overflow-wrap: anywhere; font-size: 13px; }
  .bad { color: var(--color-danger); }
</style>
