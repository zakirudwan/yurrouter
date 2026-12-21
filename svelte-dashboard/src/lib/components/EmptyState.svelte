<script>
  // Keadaan kosong/error bersama halaman v2 — markup yang sama
  // disalin di providers/endpoint/detail (yr-empty di page.css).
  // children = aksi opsional (tombol masuk lagi / muat ulang).
  // tone: "" (kosong biasa) | "error" (gagal muat: aksen bad).
  // icon: nama ikon Material opsional di atas judul.
  // accent: nama menu (accents.css) — ikon + tepi putus-putus
  // memakai warna menu halaman, bukan abu netral.
  // compact: bantalan rapat untuk kosong di dalam panel.
  import Icon from "./Icon.svelte";

  let { title, desc = "", tone = "", icon = "", accent = "", compact = false, mascot = false, children } = $props();
</script>

<div
  class="yr-empty {tone}"
  class:compact
  class:mascot
  data-accent={accent || undefined}
  role={tone === "error" ? "alert" : undefined}
>
  {#if mascot}
    <img
      class="yr-empty-mascot"
      src="/mascot.webp"
      alt="Maskot YurRouter"
      width="48"
      height="48"
      loading="lazy"
      decoding="async"
    />
  {/if}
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
