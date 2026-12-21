<script>
  import { onMount } from "svelte";
  import { page } from "$app/state";
  import "../app.css";
  import Sidebar from "../lib/components/Sidebar.svelte";
  import NotificationBell from "../lib/components/NotificationBell.svelte";
  import Icon from "../lib/components/Icon.svelte";
  import Toasts from "../lib/components/Toasts.svelte";
  import { toast } from "../lib/toast.js";
  import { fetchHealth, fetchVersion } from "../lib/api.js";

  // Aksen pastel per menu untuk KONTEN halaman (kartu/panel tinted):
  // sama dengan map data-accent di accents.css; pathname → id aksen.
  const ACCENT_BY_PATH = [
    ["/providers", "providers"],
    ["/usage", "usage"],
    ["/combos", "combo"],
    ["/quota", "quota"],
    ["/endpoint", "endpoint"],
    ["/api-keys", "endpoint"],
    ["/scan", "scan"],
    ["/radar", "scan"],
    ["/routing", "routing"],
    ["/token-saver", "tokensaver"],
    ["/cli-tools", "cli"],
    ["/traffic", "traffic"],
    ["/free-pool", "freepool"],
    ["/pricing", "pricing"],
    ["/security-log", "console"],
    ["/console-log", "console"],
    ["/translator", "translator"],
    ["/profile", "settings"],
    ["/settings", "settings"],
    ["/gamifikasi", "settings"],
    ["/skills", "skills"],
    ["/mitm", "mitm"],
    ["/pxpipe", "pxpipe"],
    ["/proxy-pools", "proxy"],
    ["/media", "media"],
  ];
  const pageAccent = $derived(
    ACCENT_BY_PATH.find(([p]) => page.url.pathname.includes(p))?.[1] || ""
  );

  let { children } = $props();

  let compact = $state(false);
  let drawerOpen = $state(false);
  let version = $state("");
  let online = $state(null);
  let dark = $state(false);
  let density = $state("comfortable");

  // Rollback: /v2/...?ui=legacy selalu kembali ke dashboard lama.
  const LEGACY_FOR = {
    "/v2/api-keys/": "/dashboard/endpoint",
    "/v2/endpoint/": "/dashboard/endpoint",
    "/v2/providers/": "/dashboard/providers",
    "/v2/providers/detail/": "/dashboard/providers",
    "/v2/usage/": "/dashboard/usage",
    "/v2/scan/": "/dashboard/scan",
    "/v2/radar/": "/dashboard/radar",
    "/v2/routing/": "/dashboard/routing",
    "/v2/security-log/": "/dashboard/security-log",
    "/v2/settings/": "/dashboard/profile",
    "/v2/combos/": "/dashboard/combos",
    "/v2/quota/": "/dashboard/quota",
    "/v2/traffic/": "/dashboard/traffic",
    "/v2/translator/": "/dashboard/translator",
    "/v2/console-log/": "/dashboard/console-log",
    "/v2/cli-tools/": "/dashboard/cli-tools",
    "/v2/free-pool/": "/dashboard/free-pool",
    "/v2/gamifikasi/": "/dashboard/gamifikasi",
    "/v2/skills/": "/dashboard/skills",
    "/v2/mitm/": "/dashboard/mitm",
    "/v2/proxy-pools/": "/dashboard/proxy-pools",
    "/v2/pxpipe/": "/dashboard/pxpipe",
    "/v2/token-saver/": "/dashboard/token-saver",
    "/v2/profile/": "/dashboard/profile",
    "/v2/pricing/": "/dashboard/settings/pricing",
  };

  onMount(() => {
    const params = new URLSearchParams(location.search);
    if (params.get("ui") === "legacy") {
      location.replace(LEGACY_FOR[page.url.pathname] || "/dashboard");
      return;
    }
    compact = localStorage.getItem("yr-v2-compact") === "1";
    density = document.documentElement.dataset.density === "compact" ? "compact" : "comfortable";
    dark = document.documentElement.classList.contains("dark");
    fetchVersion()
      .then((data) => (version = data.currentVersion || ""))
      .catch(() => {});
    fetchHealth()
      .then((ok) => (online = ok))
      .catch(() => (online = false));
  });

  function toggleCompact() {
    compact = !compact;
    try {
      localStorage.setItem("yr-v2-compact", compact ? "1" : "0");
    } catch {}
  }

  function toggleDensity() {
    density = density === "compact" ? "comfortable" : "compact";
    document.documentElement.dataset.density = density;
    try {
      localStorage.setItem("yr-v2-density", density);
    } catch {}
    toast(density === "compact" ? "Tampilan rapat aktif." : "Tampilan nyaman aktif.", { tone: "info" });
  }

  function toggleTheme() {
    dark = !dark;
    document.documentElement.classList.toggle("dark", dark);
    try {
      // Bentuk sama dengan zustand persist dashboard lama.
      localStorage.setItem("theme", JSON.stringify({ state: { theme: dark ? "dark" : "light" }, version: 0 }));
    } catch {}
    toast(dark ? "Mode gelap aktif." : "Mode terang aktif.", { tone: "info" });
  }
</script>

<div class="shell">
  <div class="sidebar-desktop">
    <Sidebar {compact} {version} {online} onToggleCompact={toggleCompact} />
  </div>

  {#if drawerOpen}
    <button class="scrim" aria-label="Tutup menu" onclick={() => (drawerOpen = false)}></button>
  {/if}
  <div class="sidebar-mobile" class:open={drawerOpen} inert={!drawerOpen} aria-hidden={!drawerOpen}>
    <!-- Compact mode ikut drawer HP: toggle di drawer mengubah state
         yang sama (persisten yr-v2-compact) seperti sidebar desktop. -->
    <Sidebar
      {compact}
      {version}
      {online}
      onToggleCompact={toggleCompact}
      onNavigate={() => (drawerOpen = false)}
    />
  </div>

  <div class="main-column">
    <header class="topbar">
      <button
        type="button"
        class="icon-btn yr-transition menu-btn"
        aria-label="Buka menu"
        aria-expanded={drawerOpen}
        onclick={() => (drawerOpen = true)}
      >
        <Icon name="menu" size={20} />
      </button>
      <img class="topbar-logo" src="/logo-y.svg" alt="" width="22" height="22" />
      <span class="topbar-title">YurRouter</span>
      <span class="spacer"></span>
      <a class="legacy-link yr-transition" href="/dashboard">
        <Icon name="arrow_back" size={16} />
        <span>Dashboard lama</span>
      </a>
      <NotificationBell />
      <button
        type="button"
        class="icon-btn yr-transition"
        aria-label={density === "compact" ? "Tampilan nyaman" : "Tampilan rapat"}
        aria-pressed={density === "compact"}
        title={density === "compact" ? "Tampilan nyaman" : "Tampilan rapat"}
        onclick={toggleDensity}
      >
        <Icon name={density === "compact" ? "view_stream" : "view_agenda"} size={19} />
      </button>
      <button
        type="button"
        class="icon-btn yr-transition"
        aria-label={dark ? "Mode terang" : "Mode gelap"}
        title={dark ? "Mode terang" : "Mode gelap"}
        onclick={toggleTheme}
      >
        <Icon name={dark ? "light_mode" : "dark_mode"} size={19} />
      </button>
    </header>

    <main class="content" data-accent={pageAccent || undefined}>
      {@render children()}
    </main>
  </div>
</div>

<Toasts />

<style>
  .shell {
    display: flex;
    min-height: 100dvh;
  }
  .main-column {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .content {
    flex: 1;
    width: 100%;
    max-width: 960px;
    margin: 0 auto;
    padding: 28px 24px 48px;
  }

  .topbar {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 10px 16px;
    border-bottom: 1px solid var(--color-border-subtle);
    background: var(--color-sidebar);
    backdrop-filter: blur(12px);
    position: sticky;
    top: 0;
    z-index: 20;
  }
  .topbar-title {
    font-weight: 650;
    font-size: 15px;
  }
  .spacer {
    flex: 1;
  }
  .icon-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 38px;
    height: 38px;
    border-radius: var(--yr-radius-md);
    color: var(--color-text-muted);
  }
  .icon-btn:hover {
    background: var(--color-surface-2);
    color: var(--color-text-main);
  }
  .legacy-link {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 7px 10px;
    border-radius: var(--yr-radius-md);
    font-size: 13px;
    font-weight: 500;
    color: var(--color-text-muted);
  }
  .legacy-link:hover {
    background: var(--color-surface-2);
    color: var(--color-text-main);
  }

  .sidebar-mobile {
    display: none;
  }
  .scrim {
    display: none;
  }
  .menu-btn,
  .topbar-logo,
  .topbar-title {
    display: none;
  }

  @media (max-width: 860px) {
    .sidebar-desktop {
      display: none;
    }
    .menu-btn {
      display: inline-flex;
    }
    .topbar-logo,
    .topbar-title {
      display: block;
    }
    .sidebar-mobile {
      display: block;
      position: fixed;
      inset: 0 auto 0 0;
      z-index: 40;
      transform: translateX(-100%);
      visibility: hidden;
      transition: transform var(--yr-anim-slow) var(--yr-ease-standard), visibility 0s linear var(--yr-anim-slow);
      box-shadow: var(--shadow-elevated);
    }
    .sidebar-mobile.open {
      transform: translateX(0);
      visibility: visible;
      transition: transform var(--yr-anim-slow) var(--yr-ease-standard);
    }
    .scrim {
      display: block;
      position: fixed;
      inset: 0;
      z-index: 30;
      background: rgba(10, 10, 10, 0.4);
      cursor: default;
    }
    .content {
      padding: 20px 16px 40px;
    }
    .legacy-link span {
      display: none;
    }
  }
</style>
