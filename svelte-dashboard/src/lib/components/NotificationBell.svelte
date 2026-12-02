<script>
  // Lonceng + panel notifikasi topbar v2 — setara NotificationBell +
  // NotificationPanel legacy: badge belum dibaca, poll server 60 dtk,
  // gabung notifikasi lokal (localStorage kunci sama dengan legacy),
  // tandai dibaca / semua dibaca / bersihkan semua lewat
  // POST /api/yur/notifications, footer tautan ke Scan v2.
  import { onMount } from "svelte";
  import Icon from "./Icon.svelte";
  import { dismissAllNotifications, dismissNotification, fetchNotifications } from "../api.js";
  import {
    INBOX_CLEARED_AT_KEY,
    kindStyle,
    mergeInbox,
    readClearedAt,
    readLocalInbox,
    relativeTime,
    sortInbox,
    unreadCount as countUnread,
    writeLocalInbox,
  } from "../notifications.js";

  let open = $state(false);
  let items = $state([]);
  let loading = $state(false);
  let rootEl = $state(null);

  const unread = $derived(countUnread(items));

  async function fetchFromServer() {
    if (loading) return;
    loading = true;
    try {
      const data = await fetchNotifications();
      items = mergeInbox(data?.notifications, items, readClearedAt(localStorage));
    } catch {
      /* panel gagal muat = non-fatal, daftar lokal tetap tampil */
    } finally {
      loading = false;
    }
  }

  onMount(() => {
    items = sortInbox(readLocalInbox(localStorage));
    fetchFromServer();
    const timer = setInterval(fetchFromServer, 60000);
    return () => clearInterval(timer);
  });

  // Tutup panel saat klik di luar / tekan Escape (sama legacy).
  $effect(() => {
    if (!open) return;
    const onPointerDown = (e) => {
      if (rootEl && !rootEl.contains(e.target)) open = false;
    };
    const onKey = (e) => {
      if (e.key === "Escape") open = false;
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  });

  function toggle() {
    open = !open;
    if (open) fetchFromServer();
  }

  function markRead(item) {
    if (item.read) return;
    items = items.map((n) => (n.id === item.id ? { ...n, read: true } : n));
    writeLocalInbox(localStorage, items);
    if (item.source === "server" && item.serverId != null) {
      dismissNotification(item.serverId).catch(() => {
        /* gagal dismiss = muncul lagi saat fetch berikut */
      });
    }
  }

  function markAllRead() {
    items = items.map((n) => ({ ...n, read: true }));
    writeLocalInbox(localStorage, items);
    dismissAllNotifications().catch(() => {});
  }

  function clearAll() {
    // Penanda clearedAt persisten mencegah poll berikutnya
    // memunculkan lagi notifikasi server lama.
    try {
      localStorage.setItem(INBOX_CLEARED_AT_KEY, new Date().toISOString());
    } catch {}
    writeLocalInbox(localStorage, []);
    items = [];
    dismissAllNotifications().catch(() => {});
  }
</script>

<div class="bell-root" bind:this={rootEl}>
  <button
    type="button"
    class="bell-btn yr-transition"
    title={unread > 0 ? `${unread} notifikasi aktif` : "Notifikasi"}
    aria-label={unread > 0 ? `${unread} notifikasi aktif` : "Notifikasi"}
    aria-haspopup="dialog"
    aria-expanded={open}
    onclick={toggle}
  >
    <Icon name="notifications" size={20} />
    {#if unread > 0}
      <span class="badge">{unread > 99 ? "99+" : unread}</span>
    {/if}
  </button>

  {#if open}
    <div class="panel" role="dialog" aria-label="Notifikasi">
      <div class="panel-head">
        <h2>Notifikasi</h2>
        {#if unread > 0}
          <span class="unread-pill">{unread > 99 ? "99+" : unread} baru</span>
        {/if}
        {#if items.length > 0}
          <button
            type="button"
            class="head-btn yr-transition"
            title="Tandai semua dibaca"
            aria-label="Tandai semua dibaca"
            onclick={markAllRead}
          >
            <Icon name="done_all" size={18} />
          </button>
          <button
            type="button"
            class="head-btn yr-transition"
            title="Bersihkan semua"
            aria-label="Bersihkan semua notifikasi"
            onclick={clearAll}
          >
            <Icon name="delete_sweep" size={18} />
          </button>
        {/if}
      </div>

      <div class="panel-list">
        {#if items.length === 0}
          <div class="empty">
            <span class="empty-icon"><Icon name="notifications_off" size={32} /></span>
            <p class="empty-title">Tidak ada notifikasi</p>
            <p class="empty-desc">
              {loading ? "Memuat…" : "Kesehatan model dan hasil uji akan muncul di sini."}
            </p>
          </div>
        {:else}
          <ul>
            {#each items as n (n.id)}
              {@const style = kindStyle(n.kind)}
              <li>
                {#if n.href}
                  <a
                    class="row yr-transition"
                    class:unread={!n.read}
                    href={n.href}
                    onclick={() => {
                      markRead(n);
                      open = false;
                    }}
                  >
                    <span class="kind-chip tone-{style.tone}"><Icon name={style.icon} size={18} /></span>
                    <span class="row-main">
                      <span class="row-title" class:bold={!n.read}>{n.title}</span>
                      {#if n.message}<span class="row-message">{n.message}</span>{/if}
                      <span class="row-time">{relativeTime(n.createdAt)}</span>
                    </span>
                    {#if !n.read}<span class="unread-dot" aria-label="Belum dibaca"></span>{/if}
                  </a>
                {:else}
                  <button
                    type="button"
                    class="row yr-transition"
                    class:unread={!n.read}
                    onclick={() => markRead(n)}
                  >
                    <span class="kind-chip tone-{style.tone}"><Icon name={style.icon} size={18} /></span>
                    <span class="row-main">
                      <span class="row-title" class:bold={!n.read}>{n.title}</span>
                      {#if n.message}<span class="row-message">{n.message}</span>{/if}
                      <span class="row-time">{relativeTime(n.createdAt)}</span>
                    </span>
                    {#if !n.read}<span class="unread-dot" aria-label="Belum dibaca"></span>{/if}
                  </button>
                {/if}
              </li>
            {/each}
          </ul>
        {/if}
      </div>

      <a class="panel-foot yr-transition" href="/v2/scan/" onclick={() => (open = false)}>
        Buka Scan
        <Icon name="open_in_new" size={16} />
      </a>
    </div>
  {/if}
</div>

<style>
  .bell-root {
    position: relative;
    display: inline-flex;
  }
  .bell-btn {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 44px;
    height: 44px;
    border-radius: var(--yr-radius-md);
    color: var(--color-text-muted);
  }
  .bell-btn:hover {
    background: var(--color-surface-2);
    color: var(--color-text-main);
  }
  .badge {
    position: absolute;
    top: 2px;
    right: 2px;
    display: flex;
    align-items: center;
    justify-content: center;
    height: 20px;
    min-width: 20px;
    padding: 0 4px;
    border-radius: var(--yr-radius-pill);
    background: #ef4444;
    color: #fff;
    font-size: 10px;
    font-weight: 700;
  }

  .panel {
    position: absolute;
    right: 0;
    top: calc(100% + 8px);
    z-index: 50;
    display: flex;
    flex-direction: column;
    width: min(92vw, 360px);
    max-height: min(70dvh, 520px);
    overflow: hidden;
    border: 1px solid var(--color-border);
    border-radius: var(--yr-radius-lg);
    background: var(--color-surface);
    box-shadow: var(--shadow-elevated);
    transform-origin: top right;
    animation: yr-panel-in 160ms ease-out;
  }
  @keyframes yr-panel-in {
    from {
      opacity: 0;
      transform: translateY(-4px) scale(0.98);
    }
    to {
      opacity: 1;
      transform: none;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .panel {
      animation: none;
    }
  }
  /* HP: panel fixed selebar viewport dikurangi margin — lonceng tidak
     di tepi kanan (masih ada toggle tema sesudahnya), jadi panel
     absolute akan menjorok keluar layar kiri dan kepotong. */
  @media (max-width: 640px) {
    .panel {
      position: fixed;
      left: 12px;
      right: 12px;
      top: 72px;
      width: auto;
      max-width: calc(100vw - 24px);
    }
  }

  .panel-head {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 12px 16px;
    border-bottom: 1px solid var(--color-border-subtle);
  }
  .panel-head h2 {
    flex: 1;
    margin: 0;
    font-size: 14px;
    font-weight: 650;
  }
  .unread-pill {
    border-radius: var(--yr-radius-pill);
    background: #ef4444;
    color: #fff;
    padding: 2px 8px;
    font-size: 10px;
    font-weight: 700;
  }
  .head-btn {
    display: inline-flex;
    padding: 6px;
    border-radius: 8px;
    color: var(--color-text-muted);
  }
  .head-btn:hover {
    background: var(--color-surface-2);
    color: var(--color-text-main);
  }

  .panel-list {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  .panel-list ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .panel-list li + li {
    border-top: 1px solid var(--color-border-subtle);
  }
  .row {
    display: flex;
    align-items: flex-start;
    gap: 12px;
    width: 100%;
    padding: 12px 16px;
    text-align: left;
    color: inherit;
  }
  .row:hover {
    background: var(--color-surface-2);
  }
  .row.unread {
    background: rgba(47, 107, 255, 0.04);
  }
  .kind-chip {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 32px;
    height: 32px;
    flex-shrink: 0;
    border-radius: 8px;
  }
  .tone-ok {
    background: rgba(16, 185, 129, 0.15);
    color: #059669;
  }
  .tone-warn {
    background: rgba(245, 158, 11, 0.15);
    color: #d97706;
  }
  .tone-bad {
    background: rgba(239, 68, 68, 0.15);
    color: #dc2626;
  }
  .tone-info {
    background: rgba(47, 107, 255, 0.15);
    color: var(--color-brand-500);
  }
  :global(.dark) .tone-ok {
    color: #34d399;
  }
  :global(.dark) .tone-warn {
    color: #fbbf24;
  }
  :global(.dark) .tone-bad {
    color: #f87171;
  }
  .row-main {
    flex: 1;
    min-width: 0;
  }
  .row-title {
    display: block;
    font-size: 13px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .row-title.bold {
    font-weight: 650;
  }
  .row-message {
    display: block;
    margin-top: 2px;
    font-size: 12px;
    line-height: 1.4;
    color: var(--color-text-muted);
    overflow-wrap: anywhere;
  }
  .row-time {
    display: block;
    margin-top: 4px;
    font-size: 11px;
    color: var(--color-text-subtle);
  }
  .unread-dot {
    margin-top: 6px;
    width: 8px;
    height: 8px;
    flex-shrink: 0;
    border-radius: 50%;
    background: #ef4444;
  }

  .empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    padding: 40px 16px;
    text-align: center;
  }
  .empty-icon {
    color: var(--color-text-subtle);
    opacity: 0.6;
  }
  .empty-title {
    margin: 0;
    font-size: 14px;
    font-weight: 550;
  }
  .empty-desc {
    margin: 0;
    font-size: 12px;
    color: var(--color-text-muted);
  }

  .panel-foot {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    padding: 12px 16px;
    border-top: 1px solid var(--color-border-subtle);
    font-size: 13px;
    font-weight: 550;
    color: var(--color-brand-500);
  }
  .panel-foot:hover {
    background: var(--color-surface-2);
  }
</style>
