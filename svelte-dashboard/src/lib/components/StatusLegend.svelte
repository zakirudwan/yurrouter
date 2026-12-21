<script>
  let { items = null } = $props();

  const defaultItems = [
    { tone: "ok", label: "Lolos / aktif" },
    { tone: "warn", label: "Cooldown / perhatian" },
    { tone: "bad", label: "Error" },
    { tone: "", label: "Belum diuji" },
  ];
</script>

<div class="yr-status-legend">
  {#each items ?? defaultItems as { tone, label }}
    <span class="yr-legend-item {tone}"><span class="yr-dot" aria-hidden="true"></span>{label}</span>
  {/each}
</div>
