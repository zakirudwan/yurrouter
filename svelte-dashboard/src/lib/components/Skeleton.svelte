<script>
  // Kerangka muat bersama v2 — pengganti blok yr-skeleton tiga
  // garis yang disalin di hampir tiap rute. variant:
  // "lines" (panel teks), "cards" (grid kartu statistik),
  // "rows" (daftar baris). count: jumlah garis/kartu/baris.
  // Gaya dasar yr-skeleton di page.css; varian di sini.
  // Denyut mati saat prefers-reduced-motion (accents.css).
  let { label = "Memuat", variant = "lines", count = 3 } = $props();

  const items = $derived(Array.from({ length: Math.max(1, count) }, (_, i) => i));
  const widths = ["wide", "", "narrow", "wide", "", "narrow"];
</script>

<div
  class="yr-skeleton yr-skeleton-{variant}"
  role="status"
  aria-busy="true"
  aria-label={label}
>
  {#each items as i (i)}
    {#if variant === "cards"}
      <div class="yr-skeleton-card" aria-hidden="true">
        <div class="yr-skeleton-line narrow"></div>
        <div class="yr-skeleton-line"></div>
      </div>
    {:else if variant === "rows"}
      <div class="yr-skeleton-row" aria-hidden="true">
        <div class="yr-skeleton-line narrow"></div>
        <div class="yr-skeleton-line wide"></div>
      </div>
    {:else}
      <div class="yr-skeleton-line {widths[i % widths.length]}" aria-hidden="true"></div>
    {/if}
  {/each}
</div>

<style>
  .yr-skeleton-cards {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(150px, 100%), 1fr));
    gap: 10px;
    border: 0;
    background: none;
    padding: 0;
  }
  .yr-skeleton-card {
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--yr-radius-md);
    background: var(--color-surface);
    padding: var(--yr-density-stat-y) var(--yr-density-stat-x);
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .yr-skeleton-row {
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 4px 0;
  }
  .yr-skeleton-row .yr-skeleton-line.narrow {
    width: 22%;
    flex-shrink: 0;
  }
  .yr-skeleton-row .yr-skeleton-line.wide {
    flex: 1;
    width: auto;
  }
</style>
