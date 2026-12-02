<script>
  // Dialog konfirmasi v2 — padanan confirmState di dashboard lama.
  // Fokus awal ke Batal supaya Enter tidak sengaja mengonfirmasi aksi
  // merusak; error server tampil di dalam dialog, dialog tetap terbuka.
  let {
    open = false,
    title = "",
    message = "",
    confirmLabel = "Ya, lanjutkan",
    danger = false,
    busy = false,
    error = "",
    onConfirm,
    onCancel,
  } = $props();

  let cancelBtn = $state(null);

  $effect(() => {
    if (open) cancelBtn?.focus();
  });

  function onKeydown(event) {
    if (event.key === "Escape" && !busy) onCancel?.();
  }
</script>

<svelte:window onkeydown={open ? onKeydown : undefined} />

{#if open}
  <div class="backdrop" role="presentation" onclick={(e) => e.target === e.currentTarget && !busy && onCancel?.()}>
    <div
      class="dialog"
      role="alertdialog"
      aria-modal="true"
      tabindex="-1"
      aria-label={title}
    >
      <h2>{title}</h2>
      <p class="message">{message}</p>
      {#if error}
        <p class="error" role="alert">{error}</p>
      {/if}
      <div class="actions">
        <button
          type="button"
          class="btn ghost yr-transition"
          bind:this={cancelBtn}
          disabled={busy}
          onclick={() => onCancel?.()}
        >
          Batal
        </button>
        <button
          type="button"
          class="btn yr-transition"
          class:danger
          class:primary={!danger}
          disabled={busy}
          onclick={() => onConfirm?.()}
        >
          {busy ? "Memproses…" : confirmLabel}
        </button>
      </div>
    </div>
  </div>
{/if}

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
    max-width: 420px;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--yr-radius-lg);
    background: var(--color-surface);
    box-shadow: var(--shadow-elevated);
    padding: 20px;
  }
  h2 {
    margin: 0 0 8px;
    font-size: 16px;
    font-weight: 700;
  }
  .message {
    margin: 0;
    font-size: 13.5px;
    color: var(--color-text-muted);
    white-space: pre-line;
  }
  .error {
    margin: 12px 0 0;
    padding: 9px 12px;
    border-radius: var(--yr-radius-md);
    background: rgba(207, 34, 46, 0.09);
    color: var(--color-danger);
    font-size: 13px;
  }
  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 18px;
    flex-wrap: wrap;
  }
  .btn {
    padding: 9px 16px;
    border-radius: var(--yr-radius-md);
    font-size: 13.5px;
    font-weight: 600;
    color: #fff;
  }
  .btn.primary {
    background: var(--color-brand-500);
  }
  .btn.primary:hover:not(:disabled) {
    background: var(--color-primary-hover);
  }
  .btn.danger {
    background: var(--color-danger);
  }
  .btn.ghost {
    background: var(--color-surface-2);
    color: var(--color-text-main);
  }
  .btn:disabled {
    opacity: 0.6;
  }
</style>
