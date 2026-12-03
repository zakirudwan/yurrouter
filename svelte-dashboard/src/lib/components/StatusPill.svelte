<script>
  // Pill status bersama halaman v2 (pengganti span.yr-tag ad-hoc
  // yang disalin di providers/free-pool/dll). Warna dari token
  // --yr-status-* (globals.css → tokens.css), gaya di page.css
  // (.yr-tag + .yr-status-pill).
  // tone: "" (netral) | "ok" | "warn" | "bad" | "info".
  // dot: titik status di kiri; pulse: titik berdenyut (mis.
  // terhubung) — mati otomatis saat prefers-reduced-motion.
  // compact: density rapat untuk sel tabel padat.
  // Isi: label, atau children bila butuh markup.
  let { tone = "", label = "", dot = false, pulse = false, compact = false, title = "", children } = $props();
</script>

<span class="yr-tag yr-status-pill {tone}" class:compact title={title || undefined}>
  {#if dot}
    <span class="yr-dot" class:pulse aria-hidden="true"></span>
  {/if}
  {#if children}
    {@render children()}
  {:else}
    {label}
  {/if}
</span>
