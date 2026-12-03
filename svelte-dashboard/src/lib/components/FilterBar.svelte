<script>
  // Bilah filter bersama v2 — pengganti div.yr-search ad-hoc yang
  // disalin di providers/skills/free-rankings/pricing/combos.
  // value: kata pencarian (bind:value). children: filter tambahan
  // (yr-modes, checkbox, select) di kanan pencarian.
  // count/total: "12 dari 40" tampil bila keduanya diberikan dan
  // pencarian aktif — umpan balik hasil tanpa teks tambahan.
  // accent: warna menu (accents.css) untuk cincin fokus pencarian.
  // Escape / tombol × mengosongkan pencarian.
  import Icon from "./Icon.svelte";

  let {
    value = $bindable(""),
    placeholder = "Cari…",
    label = "Cari",
    accent = "",
    count = null,
    total = null,
    class: className = "",
    children,
  } = $props();

  const showCount = $derived(count !== null && total !== null && value.trim() !== "");
</script>

<div class="yr-filterbar {className}" data-accent={accent || undefined}>
  <label class="yr-search yr-filterbar-search">
    <Icon name="search" size={16} />
    <input
      type="search"
      {placeholder}
      aria-label={label}
      bind:value
      onkeydown={(e) => {
        if (e.key === "Escape" && value) {
          value = "";
          e.currentTarget.blur();
        }
      }}
    />
    {#if value}
      <button
        type="button"
        class="yr-filterbar-clear yr-transition"
        aria-label="Bersihkan pencarian"
        title="Bersihkan pencarian"
        onclick={() => (value = "")}
      >
        <Icon name="close" size={14} />
      </button>
    {/if}
  </label>
  {#if children}
    {@render children()}
  {/if}
  {#if showCount}
    <span class="yr-filterbar-count" role="status">{count} dari {total}</span>
  {/if}
</div>

<style>
  .yr-filterbar {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
    min-width: 0;
  }
  .yr-filterbar-search {
    flex: 1 1 220px;
    transition:
      border-color var(--yr-anim-fast) var(--yr-ease-standard),
      box-shadow var(--yr-anim-fast) var(--yr-ease-standard);
  }
  .yr-filterbar-search:focus-within {
    border-color: var(--yr-accent-border);
    box-shadow: 0 0 0 3px var(--yr-accent-ring);
  }
  .yr-filterbar-clear {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    flex-shrink: 0;
    border-radius: 50%;
    color: var(--color-text-muted);
  }
  .yr-filterbar-clear:hover {
    background: var(--yr-accent-soft);
    color: var(--color-text-main);
  }
  .yr-filterbar-count {
    font-size: 12px;
    color: var(--color-text-muted);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
</style>
