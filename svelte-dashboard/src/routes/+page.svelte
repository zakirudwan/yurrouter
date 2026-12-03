<script>
  import Icon from "../lib/components/Icon.svelte";
</script>

<svelte:head><title>YurRouter — Dashboard v2</title></svelte:head>

<h1>Dashboard v2</h1>
<p class="lede">
  Tampilan baru YurRouter, dibangun bertahap di samping dashboard lama.
  Halaman yang belum pindah tetap dibuka dari menu seperti biasa.
</p>

<div class="cards">
  <a class="card yr-transition" href="/v2/api-keys/">
    <span class="chip" style="background:var(--yr-menu-endpoint-soft);color:var(--yr-menu-endpoint)">
      <Icon name="vpn_key" size={20} />
    </span>
    <span class="card-text">
      <span class="card-title">API Keys <span class="badge">v2</span></span>
      <span class="card-desc">Buat, jeda, hapus key dan atur batas aksesnya.</span>
    </span>
  </a>

  <a class="card yr-transition" href="/v2/usage/">
    <span class="chip" style="background:var(--yr-menu-usage-soft);color:var(--yr-menu-usage)">
      <Icon name="bar_chart" size={20} />
    </span>
    <span class="card-text">
      <span class="card-title">Usage <span class="badge">v2</span></span>
      <span class="card-desc">Request, token, dan estimasi biaya per periode.</span>
    </span>
  </a>

  <a class="card yr-transition" href="/v2/routing/">
    <span class="chip" style="background:var(--yr-menu-routing-soft);color:var(--yr-menu-routing)">
      <Icon name="route" size={20} />
    </span>
    <span class="card-text">
      <span class="card-title">Routing <span class="badge">v2</span></span>
      <span class="card-desc">Konfigurasi aktif, tangga model, dan log keputusan.</span>
    </span>
  </a>

  <a class="card yr-transition" href="/v2/providers/">
    <span class="chip" style="background:var(--yr-menu-providers-soft);color:var(--yr-menu-providers)">
      <Icon name="dns" size={20} />
    </span>
    <span class="card-text">
      <span class="card-title">Providers <span class="badge">v2</span></span>
      <span class="card-desc">Daftar provider, koneksi tersimpan, dan tambah kunci API.</span>
    </span>
  </a>

  <a class="card yr-transition" href="/v2/endpoint/">
    <span class="chip" style="background:var(--yr-menu-endpoint-soft);color:var(--yr-menu-endpoint)">
      <Icon name="api" size={20} />
    </span>
    <span class="card-text">
      <span class="card-title">Endpoint <span class="badge">v2</span></span>
      <span class="card-desc">Alamat API lokal, tunnel, dan Tailscale.</span>
    </span>
  </a>

  <a class="card yr-transition" href="/v2/scan/">
    <span class="chip" style="background:var(--yr-menu-scan-soft);color:var(--yr-menu-scan)">
      <Icon name="document_scanner" size={20} />
    </span>
    <span class="card-text">
      <span class="card-title">Scan <span class="badge">v2</span></span>
      <span class="card-desc">Cek liveness dan masking model, karantina, dan riwayat scan.</span>
    </span>
  </a>

  <a class="card yr-transition" href="/v2/radar/">
    <span class="chip" style="background:var(--yr-menu-scan-soft);color:var(--yr-menu-scan)">
      <Icon name="radar" size={20} />
    </span>
    <span class="card-text">
      <span class="card-title">Radar <span class="badge">v2</span></span>
      <span class="card-desc">Combo, model gratis terbaik, dan penawaran free pool.</span>
    </span>
  </a>

  <a class="card yr-transition" href="/v2/free-rankings/">
    <span class="chip" style="background:var(--yr-menu-quota-soft);color:var(--yr-menu-quota)">
      <Icon name="leaderboard" size={20} />
    </span>
    <span class="card-text">
      <span class="card-title">Peringkat Gratis <span class="badge">v2</span></span>
      <span class="card-desc">Skor kesehatan model gratis per rentang waktu.</span>
    </span>
  </a>

  <a class="card yr-transition" href="/v2/security-log/">
    <span class="chip" style="background:var(--yr-menu-console-soft);color:var(--yr-menu-console)">
      <Icon name="shield_lock" size={20} />
    </span>
    <span class="card-text">
      <span class="card-title">Log Keamanan <span class="badge">v2</span></span>
      <span class="card-desc">Event keamanan dan audit dari server.</span>
    </span>
  </a>

  <a class="card yr-transition" href="/v2/profile/">
    <span class="chip" style="background:var(--yr-menu-settings-soft);color:var(--yr-menu-settings)">
      <Icon name="settings" size={20} />
    </span>
    <span class="card-text">
      <span class="card-title">Settings / Profil <span class="badge">v2</span></span>
      <span class="card-desc">Login, kata sandi, strategi akun, proxy keluar, dan pengaturan lanjutan.</span>
    </span>
  </a>

  <a class="card yr-transition" href="/dashboard">
    <span class="chip" style="background:var(--yr-menu-settings-soft);color:var(--yr-menu-settings)">
      <Icon name="arrow_back" size={20} />
    </span>
    <span class="card-text">
      <span class="card-title">Dashboard lama</span>
      <span class="card-desc">Semua halaman lain masih di sana, tidak berubah.</span>
    </span>
  </a>
</div>

<style>
  h1 {
    margin: 0 0 6px;
    font-size: 24px;
    font-weight: 700;
    letter-spacing: -0.02em;
  }
  .lede {
    margin: 0 0 24px;
    color: var(--color-text-muted);
    max-width: 56ch;
  }
  .cards {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
    gap: 14px;
  }
  .card {
    display: flex;
    gap: 14px;
    padding: 18px;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--yr-radius-lg);
    background: var(--color-surface);
    box-shadow: var(--shadow-soft);
  }
  .card:hover {
    border-color: var(--color-border);
    transform: translateY(-1px);
  }
  .chip {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 40px;
    height: 40px;
    border-radius: var(--yr-radius-md);
    flex-shrink: 0;
  }
  .card-text {
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
  }
  .card-title {
    font-weight: 650;
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .badge {
    font-size: 10px;
    font-weight: 700;
    color: #fff;
    background: var(--color-brand-500);
    border-radius: var(--yr-radius-pill);
    padding: 1px 6px;
    line-height: 15px;
  }
  .card-desc {
    font-size: 13px;
    color: var(--color-text-muted);
  }
</style>
