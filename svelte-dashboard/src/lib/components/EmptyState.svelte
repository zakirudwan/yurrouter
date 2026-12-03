<script>
  // Keadaan kosong/error bersama halaman v2 — markup yang sama
  // disalin di providers/endpoint/detail (yr-empty di page.css).
  // children = aksi opsional (tombol masuk lagi / muat ulang).
  let { title, desc = "", children } = $props();
</script>

<div class="yr-empty">
  <p class="yr-empty-title">{title}</p>
  {#if desc}
    <p>{desc}</p>
  {/if}
  {#if children}
    {@render children()}
  {/if}
</div>
