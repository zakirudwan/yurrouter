<script>
  import { ICONS, ICONS_FILL } from "../icons.js";

  let { name, size = 18, filled = false } = $props();
  const svg = $derived((filled && ICONS_FILL[name]) || ICONS[name] || "");
</script>

<span class="icon" style="--icon-size:{size}px" aria-hidden="true">{@html svg}</span>

<style>
  .icon {
    display: inline-flex;
    flex-shrink: 0;
    width: var(--icon-size);
    height: var(--icon-size);
    overflow: hidden;
  }
  .icon :global(svg) {
    width: 100%;
    height: 100%;
    fill: currentColor;
  }
</style>
