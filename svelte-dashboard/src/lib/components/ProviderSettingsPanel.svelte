<script>
  import { onMount } from "svelte";
  import { fetchSettings, patchSettings } from "../api.js";

  let { providerId, connections } = $props();
  const AUTO_PING_SETTINGS_KEYS = new Map([["claude", "claudeAutoPing"], ["codex", "codexAutoPing"]]);
  const pingKey = $derived(AUTO_PING_SETTINGS_KEYS.get(providerId));
  const accounts = $derived(connections.filter(c => c.authType === "oauth"));
  let ready = $state(false);
  let loadError = $state("");
  let automatic = $state(true);
  let seconds = $state(2);
  let ping = $state({});
  let drafts = $state({});
  let busy = $state("");
  let messages = $state({});

  async function load() {
    loadError = "";
    try {
      const settings = await fetchSettings();
      const delay = settings.providerStrategies?.[providerId]?.retryDelayMs;
      automatic = delay == null;
      seconds = automatic ? 2 : Math.round(delay / 1000);
      if (pingKey) ping = settings[pingKey] || {};
      ready = true;
    } catch (e) { loadError = e.message; }
  }
  onMount(() => { void load(); });

  function pingDraft(id) {
    const schedule = ping.schedules?.[id];
    return {
      active: schedule?.enabled === true || ping.connections?.[id] === true,
      scheduled: schedule?.enabled === true,
      anchor: schedule?.anchor || "09:30",
      timezone: schedule?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
      windowHours: schedule?.windowHours ?? 5,
      slotsPerDay: schedule?.slotsPerDay ?? 3,
    };
  }

  function change(id, patch) {
    drafts[id] = { ...(drafts[id] || pingDraft(id)), ...patch };
    delete messages[id];
  }

  async function save(event, id) {
    event.preventDefault();
    if (busy) return;
    busy = id;
    delete messages[id];
    try {
      // PATCH mengganti seluruh map. Baca ulang agar entri provider/akun lain tetap utuh.
      const settings = await fetchSettings();
      if (id === "retry") {
        const providerStrategies = { ...settings.providerStrategies };
        const override = { ...providerStrategies[providerId] };
        if (automatic) delete override.retryDelayMs;
        else override.retryDelayMs = seconds * 1000;
        if (Object.keys(override).length) providerStrategies[providerId] = override;
        else delete providerStrategies[providerId];
        await patchSettings({ providerStrategies });
      } else {
        const current = settings[pingKey] || {};
        const { active, scheduled, anchor, timezone, windowHours, slotsPerDay } = drafts[id];
        const schedule = active && scheduled
          ? { enabled: true, anchor, timezone, windowHours, slotsPerDay } : { enabled: false };
        const next = {
          ...current, enabled: current.enabled === true,
          connections: { ...current.connections, [id]: active && !scheduled },
          schedules: { ...current.schedules, [id]: schedule },
        };
        await patchSettings({ [pingKey]: next });
        ping = next;
        delete drafts[id];
      }
      messages[id] = { text: "Pengaturan disimpan." };
    } catch (e) { messages[id] = { bad: true, text: e.message }; }
    finally { busy = ""; }
  }
</script>

{#snippet feedback(id)}
  {#if messages[id]}<p class="yr-panel-desc" class:bad={messages[id].bad} role="status">{messages[id].text}</p>{/if}
{/snippet}

<section class="yr-panel" aria-label="Pengaturan provider">
  <div class="yr-panel-head"><h2>Jeda percobaan ulang</h2></div>
  {#if loadError}
    <p class="bad" role="alert">{loadError} <button class="yr-btn ghost" onclick={load}>Coba lagi</button></p>
  {:else if !ready}
    <p class="yr-panel-desc">Memuat pengaturan…</p>
  {:else if !connections.length}
    <p class="yr-panel-desc">Tambahkan koneksi untuk mengatur jeda dan proxy pool.</p>
  {:else}
    <form onsubmit={(e) => save(e, "retry")} oninput={() => delete messages.retry}>
      <label class="toggle"><input type="checkbox" bind:checked={automatic} disabled={!!busy} /> Otomatis (2 detik)</label>
      {#if !automatic}
        <label>Jeda (1–3600 detik)<input class="yr-input" type="number" required min="1" max="3600" bind:value={seconds} disabled={!!busy} /></label>
      {/if}
      <button class="yr-btn primary" disabled={!!busy}>{busy === "retry" ? "Menyimpan…" : "Simpan jeda"}</button>
    </form>
    {@render feedback("retry")}
  {/if}

  <h3>Auto-ping</h3>
  {#if !pingKey || !accounts.length}
    <p class="yr-panel-desc">Tidak berlaku. Auto-ping tersedia untuk koneksi OAuth Claude dan Codex.</p>
  {:else if ready}
    {#each accounts as account (account.id)}
      {@const id = account.id}
      {@const draft = drafts[id] || pingDraft(id)}
      <form onsubmit={(e) => save(e, id)}>
        <label class="toggle"><input type="checkbox" checked={draft.active} disabled={!!busy}
          onchange={(e) => change(id, { active: e.currentTarget.checked })} />{account.name || account.email || id}</label>
        {#if draft.active}
          <label>Waktu ping<select class="yr-select" value={draft.scheduled ? "schedule" : "reset"} disabled={!!busy}
            onchange={(e) => change(id, { scheduled: e.currentTarget.value === "schedule" })}>
            <option value="reset">Saat kuota direset</option><option value="schedule">Terjadwal</option>
          </select></label>
          {#if draft.scheduled}
            <label>Mulai ({draft.timezone})<input class="yr-input" type="time" required value={draft.anchor} disabled={!!busy}
              oninput={(e) => change(id, { anchor: e.currentTarget.value })} /></label>
            <label>Interval (jam)<input class="yr-input" type="number" required min="0.5" max="24" step="any" value={draft.windowHours} disabled={!!busy}
              oninput={(e) => change(id, { windowHours: e.currentTarget.valueAsNumber })} /></label>
            <label>Ping per hari<input class="yr-input" type="number" required min="1" max={Math.floor(24 / draft.windowHours) || 1} value={draft.slotsPerDay} disabled={!!busy}
              oninput={(e) => change(id, { slotsPerDay: e.currentTarget.valueAsNumber })} /></label>
          {/if}
        {/if}
        <button class="yr-btn ghost" disabled={!!busy || !drafts[id]}>{busy === id ? "Menyimpan…" : "Simpan auto-ping"}</button>
      </form>
      {@render feedback(id)}
    {/each}
  {/if}
</section>

<style>
  section { overflow-wrap: anywhere; }
  h3 { font-size: 15px; margin: 18px 0 8px; }
  form { display: flex; flex-wrap: wrap; align-items: end; gap: 12px; margin-top: 10px; }
  label { min-width: 0; font-size: 13px; }
  .toggle { display: flex; align-items: center; gap: 7px; min-height: 38px; }
  .bad { color: var(--color-danger); }
</style>
