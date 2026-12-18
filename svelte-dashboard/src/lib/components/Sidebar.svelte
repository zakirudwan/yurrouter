<script>
  import { page } from "$app/state";
  import { NAV, isActive, menuColorVar } from "../nav.js";
  import Icon from "./Icon.svelte";

  let {
    compact = false,
    version = "",
    online = null,
    onToggleCompact,
    onNavigate,
  } = $props();

  let query = $state("");
  let openGroups = $state({ utilitas: true, system: true });
  let mediaOpen = $state(false);

  const searching = $derived(query.trim().length > 0);
  const visibleGroups = $derived(
    NAV.map((group) => ({
      ...group,
      items: searching
        ? group.items
            .map((item) => {
              const q = query.trim().toLowerCase();
              if (!item.children) return item.label.toLowerCase().includes(q) ? item : null;
              if (item.label.toLowerCase().includes(q)) return item;
              const children = item.children.filter((c) => c.label.toLowerCase().includes(q));
              return children.length ? { ...item, children } : null;
            })
            .filter(Boolean)
        : group.items,
    })).filter((group) => group.items.length > 0)
  );

  function toggleGroup(id) {
    openGroups = { ...openGroups, [id]: !openGroups[id] };
  }
</script>

<aside class="sidebar" class:compact>
  <div class="brand">
    <a class="brand-link" href="/v2/" title="YurRouter" onclick={onNavigate}>
      <span class="logo"><img src="/logo-y.svg" alt="" width="26" height="26" /></span>
      {#if !compact}
        <span class="brand-text">
          <span class="brand-name">YurRouter</span>
          {#if version}<span class="version-badge">v{version}</span>{/if}
        </span>
      {/if}
    </a>
  </div>

  {#if !compact}
    <div class="search">
      <Icon name="search" size={16} />
      <input
        type="search"
        placeholder="Cari menu"
        aria-label="Cari menu"
        bind:value={query}
      />
    </div>
  {/if}

  <nav class="nav" aria-label="Menu utama">
    {#each visibleGroups as group (group.id)}
      {#if group.label}
        {#if compact}
          <div class="group-divider" aria-hidden="true"></div>
        {:else}
          <button
            type="button"
            class="group-header yr-transition"
            aria-expanded={searching || openGroups[group.id]}
            onclick={() => toggleGroup(group.id)}
          >
            <span>{group.label}</span>
            <span class="count-badge">{group.items.length}</span>
            <span class="chevron" class:open={searching || openGroups[group.id]}>
              <Icon name="expand_more" size={16} />
            </span>
          </button>
        {/if}
      {/if}
      {#if compact || !group.label || searching || openGroups[group.id]}
        <ul class="nav-list">
          {#each group.items as item (item.href + item.label)}
            {@const active = isActive(item, page.url.pathname)}
            <li>
              {#if item.children}
                {@const open = searching || mediaOpen}
                <button
                  type="button"
                  class="nav-row yr-transition nav-button"
                  class:active
                  title={compact ? item.label : undefined}
                  aria-label={compact ? item.label : undefined}
                  aria-expanded={open}
                  aria-controls="media-children"
                  style={active ? `background:${menuColorVar(item, true)}` : undefined}
                  onclick={() => (mediaOpen = !mediaOpen)}
                >
                  <span class="chip" style={active ? `background:${menuColorVar(item)};color:#fff` : `background:${menuColorVar(item, true)};color:${menuColorVar(item)}`}>
                    <Icon name={item.icon} size={17} filled={active} />
                  </span>
                  {#if !compact}
                    <span class="nav-label">{item.label}</span>
                    <span class="chevron" class:open><Icon name="expand_more" size={16} /></span>
                  {/if}
                </button>
                {#if open}
                  <ul class="nav-list nav-children" id="media-children">
                    {#each item.children as child (child.href)}
                      {@const childActive = isActive(child, page.url.pathname)}
                      <li>
                        <a class="nav-row yr-transition" class:active={childActive} href={child.href}
                          title={compact ? child.label : undefined}
                          aria-label={compact ? child.label : undefined}
                          aria-current={childActive ? "page" : undefined} onclick={onNavigate}>
                          <span class="chip" style={`background:${menuColorVar(child, true)};color:${menuColorVar(child)}`}>
                            <Icon name={child.icon} size={16} filled={childActive} />
                          </span>
                          {#if !compact}<span class="nav-label">{child.label}</span>{/if}
                        </a>
                      </li>
                    {/each}
                  </ul>
                {/if}
              {:else}
              <a
                class="nav-row yr-transition"
                class:active
                href={item.href}
                title={compact ? item.label : undefined}
                aria-current={active ? "page" : undefined}
                style={active ? `background:${menuColorVar(item, true)}` : undefined}
                onclick={onNavigate}
              >
                <span
                  class="chip"
                  style={active
                    ? `background:${menuColorVar(item)};color:#fff`
                    : `background:${menuColorVar(item, true)};color:${menuColorVar(item)}`}
                >
                  <Icon name={item.icon} size={17} filled={active} />
                </span>
                {#if !compact}
                  <span class="nav-label">{item.label}</span>
                  {#if item.badge}<span class="badge">{item.badge}</span>{/if}
                {/if}
              </a>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
    {/each}
    {#if searching && visibleGroups.length === 0}
      <p class="no-result">Menu tidak ditemukan.</p>
    {/if}
  </nav>

  <div class="footer">
    <button
      type="button"
      class="footer-btn yr-transition"
      title={compact ? "Kembali ke sidebar lebar" : "Mode rapat (ikon saja)"}
      aria-pressed={compact}
      onclick={onToggleCompact}
    >
      <Icon name={compact ? "left_panel_open" : "left_panel_close"} size={19} />
      {#if !compact}<span>{compact ? "Mode lebar" : "Mode rapat"}</span>{/if}
    </button>

    <a class="footer-btn yr-transition" href="/dashboard" title="Kembali ke dashboard lama">
      <Icon name="arrow_back" size={18} />
      {#if !compact}<span>Dashboard lama</span>{/if}
    </a>

    {#if !compact}
      <div class="mascot-card">
        <img src="/mascot.webp" alt="Maskot YurRouter" width="40" height="40" loading="lazy" decoding="async" />
        <div class="mascot-text">
          <p class="mascot-name">YurRouter</p>
          <p class="status">
            <span
              class="status-dot"
              class:online={online === true}
              class:offline={online === false}
              aria-hidden="true"
            ></span>
            {online === null ? "Memeriksa server…" : online ? "Server jalan" : "Server tidak terjangkau"}
          </p>
        </div>
      </div>
    {/if}
  </div>
</aside>

<style>
  .sidebar {
    display: flex;
    flex-direction: column;
    width: 272px;
    max-width: 85vw;
    height: 100dvh;
    flex-shrink: 0;
    border-right: 1px solid var(--color-border-subtle);
    background: var(--color-sidebar);
    backdrop-filter: blur(12px);
    transition: width var(--yr-anim-slow) var(--yr-ease-standard);
  }
  .sidebar.compact {
    width: 72px;
  }

  .brand {
    padding: 20px 20px 8px;
  }
  .compact .brand {
    padding: 20px 0 8px;
  }
  .brand-link {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .compact .brand-link {
    justify-content: center;
  }
  .logo {
    display: inline-flex;
    padding: 5px;
    border-radius: var(--yr-radius-md);
    background: var(--color-brand-50);
  }
  :global(.dark) .logo {
    background: rgba(47, 107, 255, 0.16);
  }
  .brand-text {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .brand-name {
    font-size: 16px;
    font-weight: 650;
    letter-spacing: -0.01em;
  }
  .version-badge {
    font-size: 11px;
    font-weight: 600;
    color: var(--color-primary-text);
    background: var(--yr-menu-endpoint-soft);
    border-radius: var(--yr-radius-pill);
    padding: 1px 7px;
  }

  .search {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 10px 16px 4px;
    padding: 7px 10px;
    border: 1px solid var(--color-border);
    border-radius: var(--yr-radius-md);
    background: var(--color-surface);
    color: var(--color-text-muted);
  }
  .search input {
    border: 0;
    outline: 0;
    background: none;
    color: var(--color-text-main);
    font: inherit;
    font-size: 13px;
    width: 100%;
    min-width: 0;
  }

  .nav {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 8px 14px;
  }
  .compact .nav {
    padding: 8px 10px;
  }
  .nav-list {
    list-style: none;
    margin: 0 0 6px;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .group-header {
    display: flex;
    align-items: center;
    gap: 7px;
    width: 100%;
    padding: 14px 8px 6px;
    font-size: 11.5px;
    font-weight: 650;
    letter-spacing: 0.04em;
    color: var(--color-text-muted);
    text-align: left;
  }
  .group-header:hover {
    color: var(--color-text-main);
  }
  .count-badge {
    font-size: 10.5px;
    font-weight: 600;
    color: var(--color-text-muted);
    background: var(--color-surface-2);
    border-radius: var(--yr-radius-pill);
    padding: 0 6px;
    line-height: 16px;
  }
  .chevron {
    margin-left: auto;
    display: inline-flex;
    transition: transform var(--yr-anim-base) var(--yr-ease-standard);
  }
  .chevron.open {
    transform: rotate(180deg);
  }
  .group-divider {
    height: 1px;
    margin: 12px 8px;
    background: var(--color-border-subtle);
  }

  .nav-row {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 5px 8px;
    border-radius: var(--yr-radius-md);
    color: var(--color-text-muted);
    min-height: 38px;
  }
  .compact .nav-row {
    justify-content: center;
    padding: 5px 0;
  }
  .nav-button { width: 100%; text-align: left; font: inherit; }
  .nav-children { margin: 2px 0 4px 18px; }
  .compact .nav-children { margin-left: 0; }
  .nav-row:hover {
    background: var(--color-surface-2);
    color: var(--color-text-main);
  }
  .nav-row.active {
    color: var(--color-text-main);
    font-weight: 600;
  }
  .nav-row:active {
    transform: scale(0.99);
  }
  .chip {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    flex-shrink: 0;
    border-radius: 8px;
    overflow: hidden;
    transition: background-color var(--yr-anim-fast) var(--yr-ease-standard);
  }
  .nav-label {
    font-size: 13px;
    font-weight: 500;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .active .nav-label {
    font-weight: 650;
  }
  .badge {
    margin-left: auto;
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.03em;
    color: #fff;
    background: var(--color-brand-500);
    border-radius: var(--yr-radius-pill);
    padding: 1px 6px;
    line-height: 15px;
  }
  .no-result {
    font-size: 13px;
    color: var(--color-text-muted);
    padding: 8px;
  }

  .footer {
    flex-shrink: 0;
    padding: 10px 14px 16px;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .compact .footer {
    padding: 10px;
    align-items: center;
  }
  .footer-btn {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    padding: 8px;
    border-radius: var(--yr-radius-md);
    font-size: 13px;
    font-weight: 500;
    color: var(--color-text-muted);
    text-align: left;
  }
  .compact .footer-btn {
    justify-content: center;
    width: 44px;
  }
  .footer-btn:hover {
    background: var(--color-surface-2);
    color: var(--color-text-main);
  }
  .mascot-card {
    display: flex;
    align-items: center;
    gap: 11px;
    margin-top: 10px;
    padding: 10px 12px;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--yr-radius-lg);
    background: var(--color-surface);
  }
  .mascot-card img {
    border-radius: 50%;
    object-fit: cover;
    flex-shrink: 0;
  }
  .mascot-text {
    min-width: 0;
  }
  .mascot-name {
    margin: 0;
    font-size: 13px;
    font-weight: 650;
  }
  .status {
    margin: 1px 0 0;
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 11.5px;
    color: var(--color-text-muted);
    white-space: nowrap;
  }
  .status-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--color-text-subtle);
    flex-shrink: 0;
  }
  .status-dot.online {
    background: var(--color-success);
  }
  .status-dot.offline {
    background: var(--color-danger);
  }
</style>
