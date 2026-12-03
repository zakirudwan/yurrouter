<script>
  // Kartu statistik bersama (yr-stat di page.css): nilai besar +
  // label kecil, pola yang sama di radar/free-pool/pxpipe/dll.
  // tone: "" | "ok" | "warn" | "bad" | "info" — warna nilai saja
  // (token --yr-status-* di page.css).
  // label boleh snippet bila butuh markup (mis. status dinamis).
  let { value, label, tone = "" } = $props();
</script>

<div class="yr-stat">
  <div class="yr-stat-value {tone}">{value}</div>
  <div class="yr-stat-label">
    {#if typeof label === "function"}
      {@render label()}
    {:else}
      {label}
    {/if}
  </div>
</div>
