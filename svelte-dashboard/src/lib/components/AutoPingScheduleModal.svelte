<script>
  // Modal jadwal auto-ping v2 — port AutoPingScheduleModal legacy
  // (src/app/(dashboard)/dashboard/providers/[id]/AutoPingScheduleModal.js):
  // satu mode dipilih (mati / saat reset / terjadwal), anchor + jendela +
  // slot per hari divalidasi sama, pratinjau slot + akhir cakupan sama.
  // Dipasang hanya saat terbuka supaya state form selalu segar dari
  // konfigurasi tersimpan, sama seperti legacy.
  import Icon from "./Icon.svelte";
  import {
    PING_SCHEDULE_DEFAULTS,
    getLocalTimezone,
    getScheduleSlotLabels,
    maxSlotsPerDay,
    parseAnchor,
  } from "../quota.js";

  let {
    connection = null,
    reactive = false,
    schedule = null,
    onSave,
    onClose,
  } = $props();

  const MODE_OPTIONS = [
    { value: "off", label: "Mati" },
    { value: "reset", label: "Saat reset" },
    { value: "schedule", label: "Terjadwal" },
  ];

  // svelte-ignore state_referenced_locally -- form awal memang dari props saat modal dipasang
  let form = $state({
    mode: schedule?.enabled === true ? "schedule" : reactive === true ? "reset" : "off",
    anchor: schedule?.anchor || PING_SCHEDULE_DEFAULTS.anchor,
    timezone: getLocalTimezone(),
    windowHours: String(schedule?.windowHours ?? PING_SCHEDULE_DEFAULTS.windowHours),
    slotsPerDay: String(schedule?.slotsPerDay ?? PING_SCHEDULE_DEFAULTS.slotsPerDay),
  });

  const windowHours = $derived(Number(form.windowHours));
  const slotsPerDay = $derived(Number(form.slotsPerDay));
  const anchorValid = $derived(Boolean(parseAnchor(form.anchor)));
  const windowValid = $derived(
    Number.isFinite(windowHours) && windowHours >= 0.5 && windowHours <= 24
  );
  const slotsMax = $derived(windowValid ? maxSlotsPerDay(windowHours) : 24);
  const slotsValid = $derived(
    Number.isInteger(slotsPerDay) && slotsPerDay >= 1 && slotsPerDay <= slotsMax
  );
  const canSaveSchedule = $derived(anchorValid && windowValid && slotsValid);
  const canSave = $derived(form.mode !== "schedule" || canSaveSchedule);
  const previewSlots = $derived(
    canSaveSchedule
      ? getScheduleSlotLabels({ enabled: true, ...form, windowHours, slotsPerDay })
      : []
  );
  // Akhir jendela slot terakhir — momen cakupan berhenti sampai anchor berikutnya.
  const coverageEnd = $derived.by(() => {
    if (!previewSlots.length || !windowValid) return "";
    const { hour, minute } = parseAnchor(form.anchor);
    const total = Math.round(hour * 60 + minute + slotsPerDay * windowHours * 60) % 1440;
    return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
  });

  function handleSave() {
    if (!canSave) return;
    onSave?.({
      reactive: form.mode === "reset",
      schedule:
        form.mode === "schedule"
          ? {
              enabled: true,
              anchor: form.anchor,
              timezone: form.timezone,
              windowHours,
              slotsPerDay,
            }
          : { enabled: false },
    });
    onClose?.();
  }

  function onKeydown(event) {
    if (event.key === "Escape") onClose?.();
  }
</script>

<svelte:window onkeydown={onKeydown} />

<div
  class="backdrop"
  role="presentation"
  onclick={(e) => e.target === e.currentTarget && onClose?.()}
>
  <div class="dialog" role="dialog" aria-modal="true" aria-label="Pengaturan auto-ping">
    <div class="dialog-head">
      <h2>Pengaturan auto-ping</h2>
      <button
        type="button"
        class="yr-btn ghost small yr-transition"
        aria-label="Tutup"
        onclick={() => onClose?.()}
      >
        <Icon name="close" size={15} />
      </button>
    </div>

    <p class="yr-muted desc">
      Atur ping kuota otomatis{connection?.name ? ` untuk ${connection.name}` : ""} — pilih satu
      mode.
    </p>

    <div class="mode-grid" role="radiogroup" aria-label="Mode auto-ping">
      {#each MODE_OPTIONS as option (option.value)}
        <button
          type="button"
          role="radio"
          aria-checked={form.mode === option.value}
          class="mode-btn yr-transition"
          class:selected={form.mode === option.value}
          onclick={() => (form = { ...form, mode: option.value })}
        >
          {#if option.value === "reset"}<Icon name="bolt" size={15} />{/if}
          {option.label}
        </button>
      {/each}
    </div>

    {#if form.mode === "reset"}
      <p class="yr-small note">
        Ping tepat setelah jendela kuota 5 jam reset, supaya jendela baru langsung mulai.
      </p>
    {/if}

    {#if form.mode === "schedule"}
      <p class="yr-small note">
        Ping pada jam lokal tetap supaya jendela 5 jam sejajar dengan jam kerja.
      </p>
      <div class="field-grid">
        <div class="yr-field">
          <label for="ap-anchor">Jam anchor</label>
          <input
            id="ap-anchor"
            class="yr-input"
            type="time"
            bind:value={form.anchor}
            aria-invalid={!anchorValid}
          />
          {#if !anchorValid}<span class="field-error">Pakai HH:MM</span>{/if}
        </div>
        <div class="yr-field">
          <label for="ap-window">Jendela (jam)</label>
          <input
            id="ap-window"
            class="yr-input"
            type="number"
            min="0.5"
            max="24"
            step="0.5"
            bind:value={form.windowHours}
            aria-invalid={!windowValid}
          />
          {#if !windowValid}<span class="field-error">0,5 – 24</span>{/if}
        </div>
        <div class="yr-field">
          <label for="ap-slots">Ping per hari</label>
          <input
            id="ap-slots"
            class="yr-input"
            type="number"
            min="1"
            max={slotsMax}
            step="1"
            bind:value={form.slotsPerDay}
            aria-invalid={!slotsValid}
          />
          {#if !slotsValid}
            <span class="field-error">1 – {slotsMax}</span>
          {:else}
            <span class="yr-hint">Maks {slotsMax}</span>
          {/if}
        </div>
      </div>

      {#if previewSlots.length > 0}
        <div class="preview">
          <p class="preview-title">Slot harian ({form.timezone})</p>
          <p class="preview-slots">{previewSlots.join("  →  ")}</p>
          <p class="yr-small">
            Mencakup {previewSlots[0]} – {coverageEnd}, lalu jeda sampai {previewSlots[0]} besok.
          </p>
        </div>
      {/if}
    {/if}

    <div class="actions">
      <button type="button" class="yr-btn ghost yr-transition" onclick={() => onClose?.()}>
        Batal
      </button>
      <button
        type="button"
        class="yr-btn primary yr-transition"
        disabled={!canSave}
        onclick={handleSave}
      >
        Simpan
      </button>
    </div>
  </div>
</div>

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    z-index: 60;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 20px;
    background: rgba(10, 10, 10, 0.45);
  }
  .dialog {
    width: 100%;
    max-width: 560px;
    max-height: 85vh;
    overflow-y: auto;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--yr-radius-lg);
    background: var(--color-surface);
    box-shadow: var(--shadow-elevated);
    padding: 20px;
  }
  .dialog-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
  }
  .dialog-head h2 {
    margin: 0;
    font-size: 16px;
    font-weight: 700;
  }
  .desc {
    margin: 10px 0 0;
    font-size: 13.5px;
  }
  .mode-grid {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 4px;
    margin-top: 16px;
    padding: 4px;
    border-radius: var(--yr-radius-md);
    background: var(--color-surface-2, var(--color-bg));
  }
  .mode-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-height: 36px;
    padding: 6px 10px;
    border-radius: calc(var(--yr-radius-md) - 2px);
    font-size: 13.5px;
    font-weight: 550;
    color: var(--color-text-muted);
  }
  .mode-btn.selected {
    background: var(--color-surface);
    color: var(--color-text-main);
    box-shadow: var(--shadow-elevated);
  }
  .note {
    margin: 12px 0 0;
  }
  .field-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(150px, 100%), 1fr));
    gap: 12px;
    margin-top: 14px;
  }
  .field-error {
    font-size: 12px;
    color: var(--color-danger);
  }
  .preview {
    margin-top: 14px;
    padding: 10px 12px;
    border-radius: var(--yr-radius-md);
    background: var(--color-surface-2, var(--color-bg));
  }
  .preview-title {
    margin: 0;
    font-size: 11px;
    font-weight: 650;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: var(--color-text-muted);
  }
  .preview-slots {
    margin: 4px 0;
    font-size: 14px;
    font-weight: 600;
  }
  .preview .yr-small {
    margin: 0;
  }
  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 18px;
    flex-wrap: wrap;
  }
</style>
