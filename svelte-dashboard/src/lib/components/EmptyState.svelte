<script>
  // Keadaan kosong/error bersama halaman v2 — markup yang sama
  // disalin di providers/endpoint/detail (yr-empty di page.css).
  // children = aksi opsional (tombol masuk lagi / muat ulang).
  // tone: "" (kosong biasa) | "error" (gagal muat: aksen bad).
  // icon: nama ikon Material opsional di atas judul.
  import Icon from "./Icon.svelte";

  let { title, desc = "", tone = "", icon = "", children } = $props();
</script>

<div class="yr-empty {tone}" role={tone === "error" ? "alert" : undefined}>
  {#if icon}
    <span class="yr-empty-icon" aria-hidden="true"><Icon name={icon} size={26} /></span>
  {/if}
  <p class="yr-empty-title">{title}</p>
  {#if desc}
    <p>{desc}</p>
  {/if}
  {#if children}
    {@render children()}
  {/if}
</div>
