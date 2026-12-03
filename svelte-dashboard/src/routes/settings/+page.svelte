<script>
  // Kompatibilitas: Settings dasar (wajib login, kata sandi, strategi
  // akun/combo, proxy keluar) sudah digabung ke Profil — sidebar
  // Settings memang menunjuk ke sana, jadi halaman ini tidak lagi
  // menggandakan kontrol yang sama. Bookmark lama /v2/settings/
  // diarahkan ke Profil; ?ui=legacy tetap ditangani layout
  // (ke /dashboard/profile).
  import { onMount } from "svelte";

  onMount(() => {
    const params = new URLSearchParams(location.search);
    if (params.get("ui") === "legacy") return;
    location.replace("/v2/profile/#keamanan-akun");
  });
</script>

<svelte:head><title>Settings — YurRouter</title></svelte:head>

<p>Pengaturan dasar sudah digabung ke <a href="/v2/profile/#keamanan-akun">Profil</a>…</p>
