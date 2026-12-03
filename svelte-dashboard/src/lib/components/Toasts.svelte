<script>
  // Penampil toast (lib/toast.js), dipasang sekali di layout.
  // Kanan bawah di desktop, melebar di HP; tidak menggeser konten.
  // Warna dari token --yr-status-*; masuk dengan geser halus yang
  // mati saat prefers-reduced-motion (accents.css).
  import Icon from "./Icon.svelte";
  import { toasts, dismissToast } from "../toast.js";

  const ICONS = { ok: "check_circle", warn: "warning", bad: "error", info: "info" };
</script>

<div class="yr-toasts" aria-live="polite">
  {#each $toasts as t (t.id)}
    <div class="yr-toast {t.tone}" role={t.tone === "bad" ? "alert" : "status"}>
      <span class="yr-toast-icon" aria-hidden="true">
        <Icon name={ICONS[t.tone] || "info"} size={17} />
      </span>
      <p class="yr-toast-text">{t.message}</p>
      <button
        type="button"
        class="yr-toast-close yr-transition"
        aria-label="Tutup pemberitahuan"
        onclick={() => dismissToast(t.id)}
      >
        <Icon name="close" size={14} />
      </button>
    </div>
  {/each}
</div>

<style>
  .yr-toasts {
    position: fixed;
    right: 16px;
    bottom: 16px;
    z-index: 60;
    display: flex;
    flex-direction: column;
    gap: 8px;
    max-width: min(360px, calc(100vw - 32px));
    pointer-events: none;
  }
  .yr-toast {
    pointer-events: auto;
    display: flex;
    align-items: flex-start;
    gap: 9px;
    padding: 11px 12px;
    border-radius: var(--yr-radius-md);
    border: 1px solid var(--yr-status-neutral-border);
    background: var(--color-surface);
    color: var(--color-text-main);
    box-shadow: var(--shadow-elevated);
    font-size: 13.5px;
    animation: yr-toast-in var(--yr-anim-slow) var(--yr-ease-out);
  }
  .yr-toast.ok { border-color: var(--yr-status-ok-border); }
  .yr-toast.warn { border-color: var(--yr-status-warn-border); }
  .yr-toast.bad { border-color: var(--yr-status-bad-border); }
  .yr-toast.info { border-color: var(--yr-status-info-border); }
  .yr-toast-icon {
    display: inline-flex;
    flex-shrink: 0;
    margin-top: 1px;
    color: var(--yr-status-neutral-fg);
  }
  .yr-toast.ok .yr-toast-icon { color: var(--yr-status-ok-fg); }
  .yr-toast.warn .yr-toast-icon { color: var(--yr-status-warn-fg); }
  .yr-toast.bad .yr-toast-icon { color: var(--yr-status-bad-fg); }
  .yr-toast.info .yr-toast-icon { color: var(--yr-status-info-fg); }
  .yr-toast-text {
    margin: 0;
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .yr-toast-close {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    flex-shrink: 0;
    border-radius: 50%;
    color: var(--color-text-muted);
  }
  .yr-toast-close:hover {
    background: var(--color-surface-2);
    color: var(--color-text-main);
  }
  @keyframes yr-toast-in {
    from {
      opacity: 0;
      transform: translateY(8px);
    }
    to {
      opacity: 1;
      transform: none;
    }
  }
  @media (max-width: 560px) {
    .yr-toasts {
      left: 16px;
      right: 16px;
      max-width: none;
    }
  }
</style>
