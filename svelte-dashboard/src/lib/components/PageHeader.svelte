<script>
  // Kepala halaman bersama v2 — pengganti blok
  // <header class="yr-page-head"> yang disalin di tiap rute.
  // accent: nama menu di accents.css (endpoint/providers/scan/…)
  // memberi chip ikon + garis aksen warna menu itu; tanpa accent
  // jatuh ke biru brand. eyebrow: label kecil di atas judul.
  // lede: teks, atau snippet bila butuh markup (<code>, {#if}).
  // actions: snippet tombol kanan (muat ulang, buat baru, …).
  import Icon from "./Icon.svelte";

  let { title, lede = "", eyebrow = "", icon = "", accent = "", actions } = $props();
</script>

<header class="yr-page-head yr-page-header" data-accent={accent || undefined}>
  <div class="yr-page-header-main">
    {#if icon}
      <span class="yr-page-header-chip" aria-hidden="true"><Icon name={icon} size={20} /></span>
    {/if}
    <div class="yr-page-header-text">
      {#if eyebrow}
        <p class="yr-page-header-eyebrow">{eyebrow}</p>
      {/if}
      <h1 class="yr-title">{title}</h1>
      {#if typeof lede === "function"}
        <p class="yr-lede">{@render lede()}</p>
      {:else if lede}
        <p class="yr-lede">{lede}</p>
      {/if}
    </div>
  </div>
  {#if actions}
    <div class="yr-head-actions">{@render actions()}</div>
  {/if}
</header>

<style>
  .yr-page-header {
    position: relative;
    padding-left: 14px;
  }
  /* Garis aksen vertikal warna menu di kiri judul. */
  .yr-page-header::before {
    content: "";
    position: absolute;
    left: 0;
    top: 4px;
    bottom: 4px;
    width: 3px;
    border-radius: var(--yr-radius-pill);
    background: var(--yr-accent);
  }
  .yr-page-header-main {
    display: flex;
    align-items: flex-start;
    gap: 12px;
    min-width: 0;
  }
  .yr-page-header-chip {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 40px;
    height: 40px;
    flex-shrink: 0;
    border-radius: var(--yr-radius-md);
    border: 1px solid var(--yr-accent-border);
    background: var(--yr-accent-soft);
    color: var(--yr-accent-ink);
  }
  .yr-page-header-text {
    min-width: 0;
  }
  .yr-page-header-eyebrow {
    margin: 0 0 2px;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--yr-accent-ink);
  }
  @media (max-width: 560px) {
    .yr-page-header-chip {
      width: 34px;
      height: 34px;
    }
  }
</style>
