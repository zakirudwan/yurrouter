<script>
  // API Keys v2: baca + mutasi lewat API yang sama dengan halaman
  // Next Endpoint & Key (POST/PUT/DELETE /api/keys, PATCH
  // /api/settings). Konfirmasi jeda/hapus/batasi meniru dashboard
  // lama. Nama key tidak bisa diubah server — sama seperti legacy.
  // Aturan routing/templat per key masih di dashboard lama.
  import { onMount } from "svelte";
  import Icon from "../../lib/components/Icon.svelte";
  import ConfirmDialog from "../../lib/components/ConfirmDialog.svelte";
  import {
    createKey,
    deleteKey,
    fetchComboNames,
    fetchKeys,
    fetchSettings,
    setRequireApiKey,
    updateKey,
  } from "../../lib/api.js";
  import {
    accessSummary,
    blockedKeyFix,
    formatCreatedAt,
    isKeyBlocked,
    isKeyPaused,
    maskKey,
    nextAccess,
    pageWarnings,
    replaceKey,
    routingRows,
    validateKeyName,
  } from "../../lib/keys.js";

  let loading = $state(true);
  let error = $state("");
  let errorStatus = $state(0);
  let keys = $state([]);
  let requireApiKey = $state(false);
  let search = $state("");
  let visibleIds = $state(new Set());
  let copiedId = $state(null);
  let openRouting = $state(new Set());
  let comboNames = $state([]);
  // Mutasi: satu aksi berjalan dalam satu waktu (busyKey = id key,
  // "create"/"require" untuk aksi tingkat halaman).
  let busyKey = $state(null);
  let notice = $state(null); // { kind: "ok"|"error", text, status }
  let confirm = $state(null); // { title, message, confirmLabel, danger, run }
  let confirmError = $state("");
  let showCreate = $state(false);
  let newKeyName = $state("");
  let createError = $state("");
  let createdKey = $state(null); // { key, name }
  let allowDraft = $state({}); // id key -> teks entri izin baru
  // Panel perbaikan satu ketukan per key terblokir:
  // id -> { status: "loading"|"error"|"ready", mode, after, access, error }
  let fixByKey = $state({});

  const isRemoteHost = $derived(
    typeof location !== "undefined" &&
      !["localhost", "127.0.0.1", "::1"].includes(location.hostname)
  );
  const warnings = $derived(pageWarnings({ keys, requireApiKey, isRemoteHost }));
  const visibleKeys = $derived(
    search.trim()
      ? keys.filter((k) => (k.name || "").toLowerCase().includes(search.trim().toLowerCase()))
      : keys
  );
  const activeCount = $derived(keys.filter((k) => !isKeyPaused(k)).length);

  async function load() {
    loading = true;
    error = "";
    try {
      const [keyList, settings] = await Promise.all([fetchKeys(), fetchSettings()]);
      keys = keyList;
      requireApiKey = settings?.requireApiKey === true;
      // Saran nama combo untuk daftar izin; gagal = tanpa saran, bukan error halaman.
      fetchComboNames().then((names) => (comboNames = names)).catch(() => {});
    } catch (e) {
      error = e.message || "Gagal memuat API key.";
      errorStatus = e.status || 0;
    } finally {
      loading = false;
    }
  }

  onMount(load);

  function toggleVisible(id) {
    const next = new Set(visibleIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    visibleIds = next;
  }

  function toggleRouting(id) {
    const next = new Set(openRouting);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    openRouting = next;
  }

  function showNotice(kind, text, status = 0) {
    notice = { kind, text, status };
  }

  // Jalankan satu mutasi: kunci tombol, tampilkan error server apa
  // adanya, dan hanya ubah state lokal setelah server berhasil.
  async function runMutation(busyId, action, successText) {
    if (busyKey) return false;
    busyKey = busyId;
    notice = null;
    try {
      await action();
      if (successText) showNotice("ok", successText);
      return true;
    } catch (e) {
      showNotice("error", e.message || "Perubahan gagal disimpan.", e.status || 0);
      return false;
    } finally {
      busyKey = null;
    }
  }

  function askConfirm({ title, message, confirmLabel, danger = false, run }) {
    confirmError = "";
    confirm = { title, message, confirmLabel, danger, run };
  }

  async function runConfirm() {
    if (!confirm || busyKey) return;
    busyKey = "confirm";
    confirmError = "";
    try {
      await confirm.run();
      confirm = null;
    } catch (e) {
      // Dialog tetap terbuka dengan error server supaya bisa dicoba lagi.
      confirmError = e.message || "Perubahan gagal disimpan.";
    } finally {
      busyKey = null;
    }
  }

  async function submitCreate(event) {
    event.preventDefault();
    const checked = validateKeyName(newKeyName);
    if (!checked.ok) {
      createError = checked.error;
      return;
    }
    createError = "";
    await runMutation("create", async () => {
      const data = await createKey(checked.name);
      createdKey = { key: data.key, name: data.name || checked.name };
      showCreate = false;
      newKeyName = "";
      keys = await fetchKeys();
    });
    if (notice?.kind === "error") { createError = notice.text; notice = null; }
  }

  function askDelete(key) {
    askConfirm({
      title: "Hapus API Key",
      message: `Hapus API key "${key.name}"? Key yang sudah terlanjur dipakai akan langsung berhenti bekerja. Ini tidak bisa dibatalkan.`,
      confirmLabel: "Hapus key",
      danger: true,
      run: async () => {
        await deleteKey(key.id);
        keys = keys.filter((k) => k.id !== key.id);
        showNotice("ok", `Key "${key.name}" dihapus.`);
      },
    });
  }

  async function setKeyActive(key, isActive) {
    await runMutation(
      key.id,
      async () => {
        const updated = await updateKey(key.id, { isActive });
        keys = updated ? replaceKey(keys, updated) : keys.map((k) => (k.id === key.id ? { ...k, isActive } : k));
      },
      isActive ? `Key "${key.name}" dilanjutkan.` : `Key "${key.name}" dijeda.`
    );
  }

  function toggleKeyActive(key) {
    if (!isKeyPaused(key)) {
      askConfirm({
        title: "Jeda API Key",
        message: `Jeda API key "${key.name}"?\n\nKey ini akan langsung berhenti bekerja, tapi bisa dilanjutkan lagi nanti.`,
        confirmLabel: "Jeda key",
        run: async () => {
          const updated = await updateKey(key.id, { isActive: false });
          keys = updated ? replaceKey(keys, updated) : keys.map((k) => (k.id === key.id ? { ...k, isActive: false } : k));
          showNotice("ok", `Key "${key.name}" dijeda.`);
        },
      });
    } else {
      setKeyActive(key, true);
    }
  }

  async function saveAccess(key, access, successText) {
    return runMutation(
      key.id,
      async () => {
        const updated = await updateKey(key.id, { access });
        keys = updated ? replaceKey(keys, updated) : keys.map((k) => (k.id === key.id ? { ...k, access } : k));
      },
      successText
    );
  }

  function toggleRestrict(key) {
    const access = key.access || { restricted: false, allow: [] };
    if (!access.restricted) {
      askConfirm({
        title: "Batasi API Key",
        message: `Batasi API key "${key.name}"?\n\nKey ini hanya boleh memanggil combo dan model yang kamu tambahkan. Selama belum ada yang ditambahkan, key ini tidak bisa memanggil apa pun.`,
        confirmLabel: "Batasi akses",
        run: async () => {
          const next = nextAccess(key, { type: "restrict" });
          const updated = await updateKey(key.id, { access: next.access });
          keys = updated ? replaceKey(keys, updated) : keys.map((k) => (k.id === key.id ? { ...k, access: next.access } : k));
          showNotice("ok", `Batas akses key "${key.name}" menyala.`);
        },
      });
    } else {
      const next = nextAccess(key, { type: "unrestrict" });
      saveAccess(key, next.access, `Batas akses key "${key.name}" dimatikan.`);
    }
  }

  async function addAllowEntry(key) {
    const next = nextAccess(key, { type: "add", entry: allowDraft[key.id] });
    if (!next.ok) {
      showNotice("error", next.error);
      return;
    }
    const entry = next.access.allow[next.access.allow.length - 1];
    if (await saveAccess(key, next.access, `"${entry}" diizinkan untuk key "${key.name}".`)) {
      allowDraft = { ...allowDraft, [key.id]: "" };
    }
  }

  function removeAllowEntry(key, entry) {
    const next = nextAccess(key, { type: "remove", entry });
    if (next.access.allow.length === 0) {
      askConfirm({
        title: "Hapus izin terakhir",
        message: `"${entry}" adalah izin terakhir key "${key.name}". Kalau dihapus, batas akses tetap menyala tapi daftar izin kosong — key ini tidak bisa memanggil apa pun.`,
        confirmLabel: "Tetap hapus",
        danger: true,
        run: async () => {
          const updated = await updateKey(key.id, { access: next.access });
          keys = updated ? replaceKey(keys, updated) : keys.map((k) => (k.id === key.id ? { ...k, access: next.access } : k));
          showNotice("ok", `"${entry}" dihapus dari daftar izin key "${key.name}".`);
        },
      });
      return;
    }
    saveAccess(key, next.access, `"${entry}" dihapus dari daftar izin key "${key.name}".`);
  }

  // Satu ketukan "Perbaiki sekarang": susun usulan + tampilkan diff.
  // Belum ada yang disimpan; penyimpanan hanya setelah konfirmasi
  // eksplisit, lewat PUT /api/keys/:id { access } yang sama.
  async function openFix(key) {
    fixByKey = { ...fixByKey, [key.id]: { status: "loading" } };
    try {
      const names = await fetchComboNames();
      comboNames = names;
      fixByKey = { ...fixByKey, [key.id]: { status: "ready", ...blockedKeyFix(names) } };
    } catch (e) {
      fixByKey = {
        ...fixByKey,
        [key.id]: { status: "error", error: e.message || "Gagal memuat daftar combo." },
      };
    }
  }

  async function applyFix(key) {
    const fix = fixByKey[key.id];
    if (!fix || fix.status !== "ready") return;
    const ok = await saveAccess(
      key,
      fix.access,
      fix.mode === "allow-combos"
        ? `Key "${key.name}" diperbaiki: ${fix.after.length} combo diizinkan.`
        : `Key "${key.name}" diperbaiki: batas akses dimatikan.`
    );
    if (ok) {
      const next = { ...fixByKey };
      delete next[key.id];
      fixByKey = next;
    } else {
      fixByKey = { ...fixByKey, [key.id]: { ...fix, error: "Gagal menyimpan. Coba lagi." } };
    }
  }

  function closeFix(key) {
    const next = { ...fixByKey };
    delete next[key.id];
    fixByKey = next;
  }

  async function applyRequireApiKey(value) {
    await runMutation(
      "require",
      async () => {
        await setRequireApiKey(value);
        requireApiKey = value;
      },
      value ? "API key sekarang wajib dipakai." : "API key tidak lagi wajib dipakai."
    );
  }

  function toggleRequireApiKey() {
    if (requireApiKey) {
      askConfirm({
        title: "Matikan kewajiban API key",
        message:
          "Permintaan tanpa API key akan diterima. Siapa pun yang bisa menjangkau alamat ini dapat memakai endpoint-nya.",
        confirmLabel: "Matikan",
        danger: true,
        run: async () => {
          await setRequireApiKey(false);
          requireApiKey = false;
          showNotice("ok", "API key tidak lagi wajib dipakai.");
        },
      });
    } else {
      applyRequireApiKey(true);
    }
  }

  async function copyText(text, id) {
    try {
      await navigator.clipboard.writeText(text);
      copiedId = id;
      setTimeout(() => (copiedId = null), 1600);
    } catch {}
  }

  async function copyKey(key) {
    try {
      await navigator.clipboard.writeText(key.key);
      copiedId = key.id;
      setTimeout(() => (copiedId = null), 1600);
    } catch {}
  }
</script>

<svelte:head><title>API Keys — YurRouter</title></svelte:head>

<header class="page-head">
  <div>
    <h1>API Keys</h1>
    <p class="lede">
      Key untuk memanggil endpoint YurRouter dari aplikasi lain.
      {#if !loading && !error}{keys.length} key, {activeCount} aktif.{/if}
    </p>
  </div>
  <div class="head-actions">
    <a class="ghost-btn yr-transition" href="/dashboard/endpoint">Dashboard lama</a>
    <button type="button" class="primary-btn yr-transition" onclick={() => { createError = ""; showCreate = true; }}>
      <Icon name="add" size={16} /> Buat key
    </button>
  </div>
</header>

{#if notice}
  <div class="notice" class:error={notice.kind === "error"} role={notice.kind === "error" ? "alert" : "status"}>
    <Icon name={notice.kind === "error" ? "warning" : "check"} size={16} />
    <p>{notice.text}</p>
    {#if notice.status === 401}<a class="notice-link" href="/login">Masuk lagi</a>{/if}
    <button type="button" class="icon-btn yr-transition" aria-label="Tutup pesan" onclick={() => (notice = null)}>
      <Icon name="close" size={15} />
    </button>
  </div>
{/if}

{#if warnings.length}
  <div class="warnings">
    {#each warnings as warning (warning.id)}
      <div class="warning" role="alert">
        <Icon name="warning" size={17} />
        <p>{warning.message}</p>
      </div>
    {/each}
  </div>
{/if}

<section class="panel" aria-label="Pengaturan wajib API key">
  <div class="panel-row">
    <div>
      <p class="panel-title">Wajib pakai API key</p>
      <p class="panel-desc">Permintaan tanpa key yang valid akan ditolak.</p>
    </div>
    <button
      type="button"
      class="switch yr-transition"
      class:on={requireApiKey}
      role="switch"
      aria-checked={requireApiKey}
      aria-label="Wajib pakai API key"
      disabled={busyKey !== null || loading}
      onclick={toggleRequireApiKey}
    ><span class="switch-knob"></span></button>
  </div>
</section>

{#if keys.length > 1}
  <div class="search">
    <Icon name="search" size={16} />
    <input type="search" placeholder="Cari nama key" aria-label="Cari nama key" bind:value={search} />
  </div>
{/if}

{#if loading}
  <div class="skeleton" aria-label="Memuat API key">
    <div class="skeleton-line wide"></div>
    <div class="skeleton-line"></div>
    <div class="skeleton-line narrow"></div>
  </div>
{:else if error}
  <div class="empty">
    <p class="empty-title">{error}</p>
    {#if errorStatus === 401}
      <a class="primary-btn yr-transition" href="/login">Masuk lagi</a>
    {:else}
      <button type="button" class="primary-btn yr-transition" onclick={load}>Coba lagi</button>
    {/if}
  </div>
{:else if keys.length === 0}
  <div class="empty">
    <span class="empty-chip"><Icon name="vpn_key" size={28} /></span>
    <p class="empty-title">Belum ada API key</p>
    <p class="empty-desc">Buat API key pertamamu untuk mulai.</p>
    <button type="button" class="primary-btn yr-transition" onclick={() => { createError = ""; showCreate = true; }}>
      <Icon name="add" size={16} /> Buat key
    </button>
  </div>
{:else if visibleKeys.length === 0}
  <p class="no-result">Tidak ada key bernama “{search}”.</p>
{:else}
  <div class="key-list">
    {#each visibleKeys as key (key.id)}
      {@const access = accessSummary(key)}
      {@const rows = routingRows(key)}
      {@const blocked = isKeyBlocked(key)}
      <article class="key-card" class:paused={isKeyPaused(key)}>
        <!-- Bagian: Key -->
        <section class="key-section" aria-label="Key">
          <div class="section-head">
            <span class="section-chip endpoint"><Icon name="vpn_key" size={16} /></span>
            <h2>Key</h2>
            {#if isKeyPaused(key)}<span class="tag amber">Dijeda</span>{/if}
            {#if blocked}<span class="tag red">Tidak bisa dipakai</span>{/if}
            {#if key.keyGroup}<span class="tag neutral">{key.keyGroup}</span>{/if}
            <span class="head-spacer"></span>
            <button
              type="button"
              class="small-btn yr-transition"
              disabled={busyKey !== null}
              onclick={() => toggleKeyActive(key)}
            >
              <Icon name={isKeyPaused(key) ? "play_arrow" : "pause"} size={15} />
              {busyKey === key.id ? "Memproses…" : isKeyPaused(key) ? "Lanjutkan" : "Jeda"}
            </button>
            <button
              type="button"
              class="icon-btn danger yr-transition"
              title="Hapus key"
              aria-label={`Hapus key ${key.name}`}
              disabled={busyKey !== null}
              onclick={() => askDelete(key)}
            >
              <Icon name="delete" size={16} />
            </button>
          </div>
          <p class="key-name">{key.name}</p>
          <div class="key-value">
            <code>{visibleIds.has(key.id) ? key.key : maskKey(key.key)}</code>
            <button
              type="button"
              class="icon-btn yr-transition"
              title={visibleIds.has(key.id) ? "Sembunyikan key" : "Tampilkan key"}
              aria-label={visibleIds.has(key.id) ? "Sembunyikan key" : "Tampilkan key"}
              onclick={() => toggleVisible(key.id)}
            >
              <Icon name={visibleIds.has(key.id) ? "visibility_off" : "visibility"} size={16} />
            </button>
            <button
              type="button"
              class="icon-btn yr-transition"
              title="Salin key"
              aria-label="Salin key"
              onclick={() => copyKey(key)}
            >
              <Icon name={copiedId === key.id ? "check" : "content_copy"} size={16} />
            </button>
          </div>
          {#if formatCreatedAt(key.createdAt)}
            <p class="key-meta">Dibuat {formatCreatedAt(key.createdAt)}</p>
          {/if}
        </section>

        <!-- Bagian: Batas akses -->
        <section class="key-section" aria-label="Batas akses">
          <div class="section-head">
            <span class="section-chip scan"><Icon name="lock" size={16} /></span>
            <h2>Batas akses</h2>
            {#if access.restricted && !blocked}
              <span class="tag neutral">{access.allow.length} diizinkan</span>
            {/if}
          </div>
          <div class="access-toggle-row">
            <div>
              <p class="access-toggle-label">Batasi akses</p>
              <p class="access-toggle-desc">Hanya combo/model di daftar izin yang boleh dipanggil.</p>
            </div>
            <button
              type="button"
              class="switch yr-transition"
              class:on={access.restricted}
              role="switch"
              aria-checked={access.restricted}
              aria-label={`Batasi akses key ${key.name}`}
              disabled={busyKey !== null}
              onclick={() => toggleRestrict(key)}
            ><span class="switch-knob"></span></button>
          </div>
          {#if blocked}
            <div class="warning inline" role="alert">
              <Icon name="warning" size={17} />
              <div class="warning-body">
                <p>
                  <strong>Key ini tidak bisa dipakai.</strong>
                  Batas akses menyala, tapi daftar izinnya kosong — semua permintaan
                  dengan key ini akan ditolak.
                </p>
                {#if !fixByKey[key.id]}
                  <div class="fix-actions">
                    <button
                      type="button"
                      class="fix-btn yr-transition"
                      disabled={busyKey !== null}
                      onclick={() => openFix(key)}
                    >
                      Perbaiki sekarang
                    </button>
                  </div>
                {:else}
                  {@const fix = fixByKey[key.id]}
                  <div class="fix-panel">
                    {#if fix.status === "loading"}
                      <p class="fix-note">Menyusun usulan perbaikan…</p>
                    {:else if fix.status === "error"}
                      <p class="fix-note bad">
                        Gagal menyusun usulan perbaikan{fix.error ? `: ${fix.error}` : ""}. Belum
                        ada yang berubah.
                      </p>
                      <div class="fix-actions">
                        <button type="button" class="fix-btn yr-transition" onclick={() => openFix(key)}>
                          Coba lagi
                        </button>
                        <button type="button" class="fix-btn ghost yr-transition" onclick={() => closeFix(key)}>
                          Batal
                        </button>
                      </div>
                    {:else}
                      <p class="fix-title">
                        {fix.mode === "allow-combos"
                          ? "Usulan: izinkan semua combo yang ada sekarang"
                          : "Usulan: matikan batas akses (belum ada combo)"}
                      </p>
                      <dl class="fix-diff">
                        <div>
                          <dt>Batas akses</dt>
                          <dd>
                            <span class="fix-chip">Nyala</span>
                            <Icon name="arrow_forward" size={14} />
                            <span class="fix-chip">
                              {fix.mode === "allow-combos" ? "Nyala (tetap)" : "Mati"}
                            </span>
                          </dd>
                        </div>
                        <div>
                          <dt>Daftar izin sebelum</dt>
                          <dd class="fix-empty">(kosong — tidak ada yang diizinkan)</dd>
                        </div>
                        <div>
                          <dt>Daftar izin sesudah</dt>
                          <dd>
                            {#if fix.mode === "allow-combos"}
                              <span class="fix-after">
                                {#each fix.after as entry (entry)}
                                  <span class="fix-entry">+ {entry}</span>
                                {/each}
                              </span>
                            {:else}
                              <span class="fix-empty">
                                (tetap kosong, tapi batas akses dimatikan)
                              </span>
                            {/if}
                          </dd>
                        </div>
                      </dl>
                      <p class="fix-note">
                        Belum ada yang berubah. Perubahan baru disimpan setelah kamu menekan
                        tombol konfirmasi di bawah.
                      </p>
                      {#if fix.error}
                        <p class="fix-note bad">{fix.error}</p>
                      {/if}
                      <div class="fix-actions">
                        <button
                          type="button"
                          class="fix-btn yr-transition"
                          disabled={busyKey !== null}
                          onclick={() => applyFix(key)}
                        >
                          {busyKey === key.id ? "Menyimpan…" : "Ya, terapkan perubahan ini"}
                        </button>
                        <button
                          type="button"
                          class="fix-btn ghost yr-transition"
                          disabled={busyKey !== null}
                          onclick={() => closeFix(key)}
                        >
                          Batal
                        </button>
                      </div>
                    {/if}
                  </div>
                {/if}
              </div>
            </div>
          {:else}
            <p class="section-desc">{access.label}</p>
          {/if}
          {#if access.allow.length}
            <ul class="allow-list">
              {#each access.allow as entry (entry)}
                <li>
                  <code>{entry}</code>
                  <button
                    type="button"
                    class="allow-remove yr-transition"
                    title={`Hapus ${entry} dari daftar izin`}
                    aria-label={`Hapus ${entry} dari daftar izin`}
                    disabled={busyKey !== null}
                    onclick={() => removeAllowEntry(key, entry)}
                  >
                    <Icon name="close" size={13} />
                  </button>
                </li>
              {/each}
            </ul>
          {/if}
          <form
            class="allow-form"
            onsubmit={(e) => { e.preventDefault(); addAllowEntry(key); }}
          >
            <input
              type="text"
              list="combo-names"
              placeholder="Nama combo atau provider/model"
              aria-label={`Tambah izin untuk key ${key.name}`}
              value={allowDraft[key.id] || ""}
              oninput={(e) => (allowDraft = { ...allowDraft, [key.id]: e.currentTarget.value })}
              disabled={busyKey !== null}
            />
            <button type="submit" class="small-btn yr-transition" disabled={busyKey !== null || !(allowDraft[key.id] || "").trim()}>
              <Icon name="add" size={15} /> Tambah izin
            </button>
          </form>
          {#if !access.restricted}
            <p class="access-hint">Menambah izin langsung menyalakan batas akses untuk key ini.</p>
          {/if}
        </section>

        <!-- Bagian: Aturan routing & templat (dilipat secara bawaan) -->
        <section class="key-section" aria-label="Aturan routing dan templat">
          <button
            type="button"
            class="section-toggle yr-transition"
            aria-expanded={openRouting.has(key.id)}
            onclick={() => toggleRouting(key.id)}
          >
            <span class="section-chip routing"><Icon name="route" size={16} /></span>
            <span class="section-title">Aturan routing &amp; templat</span>
            {#if rows.length}<span class="tag neutral">{rows.length} aturan</span>{/if}
            <span class="chevron" class:open={openRouting.has(key.id)}>
              <Icon name="expand_more" size={18} />
            </span>
          </button>
          <div class="collapse" class:open={openRouting.has(key.id)}>
            <div class="collapse-inner">
              {#if rows.length}
                <dl class="rows">
                  {#each rows as row (row.label)}
                    <div class="row">
                      <dt>{row.label}</dt>
                      <dd>{row.value}</dd>
                    </div>
                  {/each}
                </dl>
              {:else}
                <p class="section-desc">Belum ada grup, templat, atau aturan routing untuk key ini.</p>
              {/if}
              <p class="access-hint">
                Ubah grup, templat, dan aturan routing masih di
                <a class="notice-link" href="/dashboard/endpoint">dashboard lama</a>.
              </p>
            </div>
          </div>
        </section>
      </article>
    {/each}
  </div>
{/if}

<datalist id="combo-names">
  {#each comboNames as name (name)}<option value={name}></option>{/each}
</datalist>

<ConfirmDialog
  open={confirm !== null}
  title={confirm?.title || ""}
  message={confirm?.message || ""}
  confirmLabel={confirm?.confirmLabel || "Ya, lanjutkan"}
  danger={confirm?.danger || false}
  busy={busyKey === "confirm"}
  error={confirmError}
  onConfirm={runConfirm}
  onCancel={() => (confirm = null)}
/>

{#if showCreate}
  <div class="backdrop" role="presentation" onclick={(e) => e.target === e.currentTarget && busyKey !== "create" && (showCreate = false)}>
    <form
      class="dialog"
      aria-label="Buat API Key"
      onsubmit={submitCreate}
    >
      <h2>Buat API Key</h2>
      <label class="field-label" for="new-key-name">Nama key</label>
      <input
        id="new-key-name"
        class="field-input"
        type="text"
        placeholder="mis. Key Produksi"
        bind:value={newKeyName}
        disabled={busyKey === "create"}
      />
      {#if createError}<p class="dialog-error" role="alert">{createError}</p>{/if}
      <div class="dialog-actions">
        <button type="button" class="ghost-btn yr-transition" disabled={busyKey === "create"} onclick={() => (showCreate = false)}>
          Batal
        </button>
        <button type="submit" class="primary-btn yr-transition" disabled={busyKey === "create" || !newKeyName.trim()}>
          {busyKey === "create" ? "Membuat…" : "Buat key"}
        </button>
      </div>
    </form>
  </div>
{/if}

{#if createdKey}
  <div class="backdrop" role="presentation" onclick={(e) => e.target === e.currentTarget && (createdKey = null)}>
    <div class="dialog" role="dialog" aria-modal="true" tabindex="-1" aria-label="API Key Dibuat">
      <h2>API Key Dibuat</h2>
      <p class="dialog-desc">
        Key "{createdKey.name}" sudah aktif. Simpan di tempat aman — kamu bisa
        melihat atau menyalinnya lagi nanti dari daftar API Keys.
      </p>
      <div class="created-row">
        <code>{createdKey.key}</code>
        <button type="button" class="small-btn yr-transition" onclick={() => copyText(createdKey.key, "created")}>
          <Icon name={copiedId === "created" ? "check" : "content_copy"} size={15} />
          {copiedId === "created" ? "Tersalin" : "Salin"}
        </button>
      </div>
      <div class="dialog-actions">
        <button type="button" class="primary-btn yr-transition" onclick={() => (createdKey = null)}>Selesai</button>
      </div>
    </div>
  </div>
{/if}

<style>
  .page-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 16px;
    flex-wrap: wrap;
    margin-bottom: 20px;
  }
  h1 {
    margin: 0 0 4px;
    font-size: 24px;
    font-weight: 700;
    letter-spacing: -0.02em;
  }
  .lede {
    margin: 0;
    color: var(--color-text-muted);
    max-width: 56ch;
  }
  .primary-btn {
    display: inline-flex;
    align-items: center;
    padding: 9px 16px;
    border-radius: var(--yr-radius-md);
    background: var(--color-brand-500);
    color: #fff;
    font-size: 13.5px;
    font-weight: 600;
    box-shadow: var(--shadow-warm);
    white-space: nowrap;
  }
  .primary-btn:hover {
    background: var(--color-primary-hover);
  }
  .primary-btn:active {
    transform: scale(0.98);
  }

  .warnings {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin-bottom: 16px;
  }
  .warning {
    display: flex;
    gap: 9px;
    align-items: flex-start;
    padding: 11px 14px;
    border: 1px solid rgba(245, 158, 11, 0.35);
    border-radius: var(--yr-radius-md);
    background: rgba(245, 158, 11, 0.1);
    color: #92400e;
  }
  :global(.dark) .warning {
    color: #fbbf24;
  }
  .warning p {
    margin: 0;
    font-size: 13px;
  }
  .warning.inline {
    margin-top: 10px;
  }
  .warning-body {
    flex: 1;
    min-width: 0;
  }
  .fix-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 10px;
  }
  .fix-btn {
    padding: 7px 12px;
    border-radius: var(--yr-radius-md);
    background: #f59e0b;
    color: #fff;
    font-size: 12.5px;
    font-weight: 650;
  }
  .fix-btn:hover:not(:disabled) {
    background: #d97706;
  }
  .fix-btn:disabled {
    opacity: 0.6;
  }
  .fix-btn.ghost {
    background: transparent;
    border: 1px solid rgba(245, 158, 11, 0.45);
    color: inherit;
    font-weight: 550;
  }
  .fix-panel {
    margin-top: 10px;
    padding: 12px;
    border: 1px solid rgba(245, 158, 11, 0.3);
    border-radius: var(--yr-radius-md);
    background: var(--color-surface);
    color: var(--color-text-main);
  }
  .fix-title {
    font-weight: 650;
  }
  .fix-diff {
    margin: 10px 0 0;
    display: flex;
    flex-direction: column;
    gap: 7px;
    font-size: 12.5px;
  }
  .fix-diff > div {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    gap: 6px 10px;
  }
  .fix-diff dt {
    width: 132px;
    flex-shrink: 0;
    color: var(--color-text-muted);
  }
  .fix-diff dd {
    margin: 0;
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    flex: 1;
  }
  .fix-chip {
    padding: 2px 7px;
    border-radius: 6px;
    background: var(--color-surface-2);
    font-weight: 600;
  }
  .fix-empty {
    color: var(--color-text-muted);
    font-style: italic;
  }
  .fix-after {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
    min-width: 0;
  }
  .fix-entry {
    padding: 2px 7px;
    border: 1px solid rgba(16, 185, 129, 0.35);
    border-radius: 7px;
    background: rgba(16, 185, 129, 0.1);
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 11.5px;
    color: #047857;
    overflow-wrap: anywhere;
  }
  :global(.dark) .fix-entry {
    color: #34d399;
  }
  .fix-note {
    margin-top: 9px;
    color: var(--color-text-muted);
  }
  .fix-note.bad {
    color: var(--color-danger);
    font-weight: 550;
  }

  .panel {
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--yr-radius-lg);
    background: var(--color-surface);
    box-shadow: var(--shadow-soft);
    padding: 16px 18px;
    margin-bottom: 16px;
  }
  .panel-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
  }
  .panel-title {
    margin: 0;
    font-weight: 600;
  }
  .panel-desc {
    margin: 2px 0 0;
    font-size: 13px;
    color: var(--color-text-muted);
  }

  .search {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 12px;
    margin-bottom: 16px;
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
    font-size: 13.5px;
    width: 100%;
    min-width: 0;
  }

  .key-list {
    display: flex;
    flex-direction: column;
    gap: 18px;
  }
  .key-card {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .key-card.paused {
    opacity: 0.65;
  }
  .key-section {
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--yr-radius-lg);
    background: var(--color-surface);
    box-shadow: var(--shadow-soft);
    padding: 14px 16px;
  }
  .section-head {
    display: flex;
    align-items: center;
    gap: 9px;
    flex-wrap: wrap;
  }
  .section-head h2,
  .section-title {
    margin: 0;
    font-size: 13.5px;
    font-weight: 650;
  }
  .section-chip {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    border-radius: 8px;
    flex-shrink: 0;
  }
  .section-chip.endpoint {
    background: var(--yr-menu-endpoint-soft);
    color: var(--yr-menu-endpoint);
  }
  .section-chip.scan {
    background: var(--yr-menu-scan-soft);
    color: var(--yr-menu-scan);
  }
  .section-chip.routing {
    background: var(--yr-menu-routing-soft);
    color: var(--yr-menu-routing);
  }
  .tag {
    font-size: 11px;
    font-weight: 650;
    padding: 2px 8px;
    border-radius: var(--yr-radius-pill);
  }
  .tag.amber {
    background: rgba(245, 158, 11, 0.14);
    color: #b45309;
  }
  .tag.red {
    background: rgba(207, 34, 46, 0.1);
    color: var(--color-danger);
  }
  .tag.neutral {
    background: var(--color-surface-2);
    color: var(--color-text-muted);
  }
  :global(.dark) .tag.amber {
    color: #fbbf24;
  }

  .key-name {
    margin: 12px 0 2px;
    font-weight: 600;
    font-size: 15px;
    overflow-wrap: anywhere;
  }
  .key-value {
    display: flex;
    align-items: center;
    gap: 4px;
    flex-wrap: wrap;
  }
  .key-value code {
    font-size: 12.5px;
    color: var(--color-text-muted);
    overflow-wrap: anywhere;
    min-width: 0;
  }
  .icon-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 32px;
    height: 32px;
    border-radius: 8px;
    color: var(--color-text-muted);
    flex-shrink: 0;
  }
  .icon-btn:hover {
    background: var(--color-surface-2);
    color: var(--color-primary-text);
  }
  .key-meta {
    margin: 4px 0 0;
    font-size: 12px;
    color: var(--color-text-subtle);
  }
  .section-desc {
    margin: 10px 0 0;
    font-size: 13px;
    color: var(--color-text-muted);
  }
  .allow-list {
    list-style: none;
    margin: 10px 0 0;
    padding: 0;
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .allow-list code {
    font-size: 12px;
    background: var(--color-surface-2);
    border-radius: 7px;
    padding: 3px 8px;
    overflow-wrap: anywhere;
  }

  .section-toggle {
    display: flex;
    align-items: center;
    gap: 9px;
    width: 100%;
    text-align: left;
    padding: 0;
  }
  .chevron {
    margin-left: auto;
    display: inline-flex;
    color: var(--color-text-muted);
    transition: transform var(--yr-anim-base) var(--yr-ease-standard);
  }
  .chevron.open {
    transform: rotate(180deg);
  }
  .collapse {
    display: grid;
    grid-template-rows: 0fr;
    transition: grid-template-rows var(--yr-anim-slow) var(--yr-ease-in-out);
  }
  .collapse.open {
    grid-template-rows: 1fr;
  }
  .collapse-inner {
    overflow: hidden;
  }
  .rows {
    margin: 12px 0 2px;
    display: flex;
    flex-direction: column;
  }
  .row {
    display: flex;
    justify-content: space-between;
    gap: 16px;
    padding: 7px 0;
    border-top: 1px solid var(--color-border-subtle);
    font-size: 13px;
  }
  .row dt {
    color: var(--color-text-muted);
    flex-shrink: 0;
  }
  .row dd {
    margin: 0;
    font-weight: 550;
    text-align: right;
    overflow-wrap: anywhere;
  }

  .empty {
    text-align: center;
    padding: 48px 20px;
    border: 1px dashed var(--color-border);
    border-radius: var(--yr-radius-lg);
    background: var(--color-surface);
  }
  .empty-chip {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 56px;
    height: 56px;
    border-radius: 50%;
    background: var(--yr-menu-endpoint-soft);
    color: var(--color-primary-text);
    margin-bottom: 14px;
  }
  .empty-title {
    margin: 0 0 4px;
    font-weight: 650;
    font-size: 15px;
  }
  .empty-desc {
    margin: 0 0 18px;
    color: var(--color-text-muted);
    font-size: 13.5px;
  }
  .no-result {
    color: var(--color-text-muted);
    font-size: 13.5px;
  }

  .skeleton {
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--yr-radius-lg);
    background: var(--color-surface);
    padding: 20px 18px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .skeleton-line {
    height: 14px;
    width: 60%;
    border-radius: 7px;
    background: var(--color-surface-2);
    animation: pulse 1.4s var(--yr-ease-in-out) infinite;
  }
  .skeleton-line.wide {
    width: 85%;
  }
  .skeleton-line.narrow {
    width: 38%;
  }
  @keyframes pulse {
    0%,
    100% {
      opacity: 1;
    }
    50% {
      opacity: 0.45;
    }
  }

  .head-actions {
    display: flex;
    gap: 8px;
    align-items: center;
    flex-wrap: wrap;
  }
  .primary-btn {
    gap: 6px;
  }
  .primary-btn:disabled {
    opacity: 0.6;
  }
  .ghost-btn {
    display: inline-flex;
    align-items: center;
    padding: 9px 14px;
    border-radius: var(--yr-radius-md);
    background: var(--color-surface-2);
    color: var(--color-text-main);
    font-size: 13.5px;
    font-weight: 550;
    white-space: nowrap;
  }
  .ghost-btn:hover:not(:disabled) {
    background: var(--color-surface-3);
  }
  .ghost-btn:disabled {
    opacity: 0.6;
  }
  .notice {
    display: flex;
    align-items: center;
    gap: 9px;
    padding: 11px 14px;
    margin-bottom: 16px;
    border-radius: var(--yr-radius-md);
    border: 1px solid rgba(21, 128, 61, 0.3);
    background: rgba(21, 128, 61, 0.09);
    color: #15803d;
    font-size: 13.5px;
  }
  .notice.error {
    border-color: rgba(207, 34, 46, 0.35);
    background: rgba(207, 34, 46, 0.08);
    color: var(--color-danger);
  }
  :global(.dark) .notice:not(.error) {
    color: #4ade80;
  }
  .notice p {
    margin: 0;
    flex: 1;
    min-width: 0;
  }
  .notice-link {
    font-weight: 650;
    text-decoration: underline;
    white-space: nowrap;
  }
  .switch {
    flex-shrink: 0;
    width: 46px;
    height: 26px;
    padding: 3px;
    border-radius: var(--yr-radius-pill);
    background: var(--color-surface-3);
    display: inline-flex;
    align-items: center;
  }
  .switch.on {
    background: var(--color-brand-500);
  }
  .switch:disabled {
    opacity: 0.55;
  }
  .switch-knob {
    width: 20px;
    height: 20px;
    border-radius: 50%;
    background: #fff;
    box-shadow: var(--shadow-soft);
    transition: transform var(--yr-anim-base) var(--yr-ease-standard);
  }
  .switch.on .switch-knob {
    transform: translateX(20px);
  }
  .head-spacer {
    flex: 1;
  }
  .small-btn {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 6px 11px;
    border-radius: var(--yr-radius-md);
    background: var(--color-surface-2);
    color: var(--color-text-main);
    font-size: 12.5px;
    font-weight: 600;
    white-space: nowrap;
  }
  .small-btn:hover:not(:disabled) {
    background: var(--color-surface-3);
  }
  .small-btn:disabled {
    opacity: 0.55;
  }
  .icon-btn.danger:hover:not(:disabled) {
    background: rgba(207, 34, 46, 0.1);
    color: var(--color-danger);
  }
  .icon-btn:disabled {
    opacity: 0.5;
  }
  .access-toggle-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    margin-top: 12px;
  }
  .access-toggle-label {
    margin: 0;
    font-size: 13.5px;
    font-weight: 600;
  }
  .access-toggle-desc {
    margin: 1px 0 0;
    font-size: 12.5px;
    color: var(--color-text-muted);
  }
  .allow-list li {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    background: var(--color-surface-2);
    border-radius: 7px;
    padding: 2px 4px 2px 8px;
  }
  .allow-list li code {
    background: none;
    padding: 0;
  }
  .allow-remove {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 20px;
    border-radius: 5px;
    color: var(--color-text-muted);
  }
  .allow-remove:hover:not(:disabled) {
    color: var(--color-danger);
    background: rgba(207, 34, 46, 0.1);
  }
  .allow-form {
    display: flex;
    gap: 8px;
    margin-top: 12px;
    flex-wrap: wrap;
  }
  .allow-form input {
    flex: 1;
    min-width: 200px;
    padding: 8px 11px;
    border: 1px solid var(--color-border);
    border-radius: var(--yr-radius-md);
    background: var(--color-surface);
    color: var(--color-text-main);
    font: inherit;
    font-size: 13px;
  }
  .access-hint {
    margin: 7px 0 0;
    font-size: 12px;
    color: var(--color-text-subtle);
  }
  .backdrop {
    position: fixed;
    inset: 0;
    z-index: 60;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 20px;
    background: rgba(10, 10, 10, 0.45);
  }
  .dialog {
    width: 100%;
    max-width: 440px;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--yr-radius-lg);
    background: var(--color-surface);
    box-shadow: var(--shadow-elevated);
    padding: 20px;
  }
  .dialog h2 {
    margin: 0 0 12px;
    font-size: 16px;
    font-weight: 700;
  }
  .dialog-desc {
    margin: 0 0 14px;
    font-size: 13.5px;
    color: var(--color-text-muted);
  }
  .field-label {
    display: block;
    margin-bottom: 6px;
    font-size: 13px;
    font-weight: 600;
  }
  .field-input {
    width: 100%;
    padding: 10px 12px;
    border: 1px solid var(--color-border);
    border-radius: var(--yr-radius-md);
    background: var(--color-surface);
    color: var(--color-text-main);
    font: inherit;
    font-size: 14px;
  }
  .dialog-error {
    margin: 12px 0 0;
    padding: 9px 12px;
    border-radius: var(--yr-radius-md);
    background: rgba(207, 34, 46, 0.09);
    color: var(--color-danger);
    font-size: 13px;
  }
  .dialog-actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 18px;
    flex-wrap: wrap;
  }
  .created-row {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
    padding: 11px 13px;
    border-radius: var(--yr-radius-md);
    background: var(--color-surface-2);
  }
  .created-row code {
    flex: 1;
    min-width: 0;
    font-size: 12.5px;
    overflow-wrap: anywhere;
  }
</style>
