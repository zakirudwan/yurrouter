<script>
  // Proxy Pools v2 — API yang sama dengan legacy
  // src/app/(dashboard)/dashboard/proxy-pools/page.js:
  // GET /api/proxy-pools?includeUsage=true, POST/PUT/DELETE
  // /api/proxy-pools[/:id], POST /api/proxy-pools/:id/test, dan deploy
  // relay POST /api/proxy-pools/{vercel,cloudflare,deno,netlify}-deploy.
  // Modal legacy menjadi panel inline supaya nyaman di HP.
  import { onMount } from "svelte";
  import "../../lib/page.css";
  import Icon from "../../lib/components/Icon.svelte";
  import ConfirmDialog from "../../lib/components/ConfirmDialog.svelte";
  import { fmtTime } from "../../lib/format.js";
  import {
    filterProxyPools,
    getVisibleProxyPoolSelection,
    updateProxyPoolSelection,
  } from "../../../../src/shared/utils/proxyPoolSelection.js";

  async function req(path, options = {}) {
    let res;
    try {
      res = await fetch(path, { cache: "no-store", ...options });
    } catch {
      const err = new Error("Tidak bisa menjangkau server. Periksa koneksi lalu coba lagi.");
      err.status = 0;
      throw err;
    }
    const data = await res.json().catch(() => null);
    if (res.status === 401) {
      const err = new Error("Sesi berakhir. Masuk lagi untuk melanjutkan.");
      err.status = 401;
      throw err;
    }
    if (!res.ok) {
      const err = new Error(data?.error || `Permintaan gagal (${res.status})`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }
  const json = (method, body) => ({
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  const RELAYS = {
    vercel: {
      label: "Vercel Relay",
      endpoint: "vercel-deploy",
      desc: "Deploy fungsi relay edge ke Vercel. Semua request provider AI diteruskan lewat jaringan edge Vercel, menyembunyikan IP asli dari provider.",
      bullets: [
        "IP diganti IP edge dinamis Vercel (ratusan IP di 20+ region)",
        "Tier gratis: bandwidth 100 GB/bulan, 500 ribu invokasi edge",
        "Deploy beberapa relay di akun berbeda untuk keragaman IP",
      ],
      fields: [
        { id: "vercelToken", label: "API Token Vercel", type: "password", placeholder: "token-api-vercel", required: true, hint: "Token dipakai sekali untuk deploy dan tidak disimpan." },
        { id: "projectName", label: "Nama proyek", placeholder: "my-relay", hint: "Nama unik proyek Vercel. Kosongkan untuk nama otomatis." },
      ],
      defaults: { vercelToken: "", projectName: "vercel-relay" },
    },
    cloudflare: {
      label: "Cloudflare Relay",
      endpoint: "cloudflare-deploy",
      desc: "Deploy Cloudflare Worker sebagai relay proxy. Semua request provider AI diteruskan lewat jaringan edge global Cloudflare.",
      bullets: [
        "Routing global berperforma tinggi + penyamaran IP via Workers",
        "Tier gratis: 100.000 request per hari",
        "Butuh Account ID dan API Token Workers (izin Edit Workers)",
        "Buat token: My Profile → API Tokens → Create Token → Custom Token → Permissions: Account | Workers Scripts | Edit → Account Resources: Include akunmu → Create Token",
      ],
      fields: [
        { id: "accountId", label: "Account ID", placeholder: "account-id-cloudflare", required: true, hint: "Ada di sisi kanan halaman overview dashboard Cloudflare." },
        { id: "apiToken", label: "API Token", type: "password", placeholder: "token-api-cloudflare", required: true, hint: 'Butuh izin "Workers Scripts: Edit".' },
        { id: "projectName", label: "Nama Worker", placeholder: "my-relay", hint: "Nama unik Worker. Kosongkan untuk nama otomatis." },
      ],
      defaults: { accountId: "", apiToken: "", projectName: "cloudflare-relay" },
    },
    deno: {
      label: "Deno Relay",
      endpoint: "deno-deploy",
      desc: "Deploy relay worker ke jaringan edge global Deno Deploy. Semua request provider AI diteruskan lewat edge Deno, menyembunyikan IP asli.",
      bullets: [
        "Tier gratis: 1 juta request & 100 GiB trafik keluar per bulan",
        "Tanpa batas CPU time per request (beda dari Vercel/Cloudflare)",
        "Buat token: console.deno.com → Organization → Settings → Organization Tokens (awalan ddo_)",
      ],
      fields: [
        { id: "denoToken", label: "API Token Deno Deploy", type: "password", placeholder: "ddo_xxxxxxxxxxxxxxxx", required: true, hint: "Token dipakai sekali untuk deploy, tidak disimpan." },
        { id: "orgDomain", label: "Domain organisasi", placeholder: "organisasimu.deno.net", required: true, hint: "URL relay: https://nama-app.organisasimu.deno.net" },
        { id: "projectName", label: "Nama app", placeholder: "deno-relay", hint: "Nama app unik. Kosongkan untuk nama otomatis." },
      ],
      defaults: { denoToken: "", orgDomain: "", projectName: "" },
    },
    netlify: {
      label: "Netlify Relay",
      endpoint: "netlify-deploy",
      desc: "Deploy fungsi relay serverless ke jaringan edge global Netlify. Semua request provider AI diteruskan lewat edge Netlify, menyembunyikan IP asli.",
      bullets: [
        "Netlify Functions: batas eksekusi 60 detik + dukungan streaming",
        "Tier gratis: 125.000 invokasi fungsi dan bandwidth 100 GB/bulan",
        "Format URL relay: https://nama-situs.netlify.app/.netlify/functions/relay",
      ],
      fields: [
        { id: "netlifyToken", label: "API Token Netlify", type: "password", placeholder: "nfp_xxxxxxxxxxxxxxxx", required: true, hint: "Token dipakai sekali untuk deploy dan tidak disimpan. Buat di User Settings → Applications → Personal access tokens." },
        { id: "projectName", label: "Nama situs", placeholder: "netlify-relay", hint: "Nama situs unik (huruf kecil, angka, tanda hubung)." },
      ],
      defaults: { netlifyToken: "", projectName: "netlify-relay" },
    },
  };

  let pools = $state([]);
  let loading = $state(true);
  let error = $state("");
  let errorStatus = $state(0);
  let notice = $state("");
  let panel = $state(null); // create|edit|import|relay|vercel|cloudflare|deno|netlify
  let editing = $state(null);
  let form = $state({ name: "", proxyUrl: "", noProxy: "", isActive: true, strictProxy: false });
  let saving = $state(false);
  let importText = $state("");
  let importing = $state(false);
  let deployForm = $state({});
  let deploying = $state(false);
  let testingId = $state(null);
  let selectedIds = $state([]);
  let statusFilter = $state("all");
  let healthChecking = $state(false);
  let healthProgress = $state({ current: 0, total: 0 });
  let bulkBusy = $state(false);
  let confirm = $state(null);
  let confirmBusy = $state(false);
  let anchorId = null;

  const visiblePools = $derived(filterProxyPools(pools, statusFilter));
  const selectedVisible = $derived(getVisibleProxyPoolSelection(visiblePools, selectedIds));
  const allSelected = $derived(visiblePools.length > 0 && selectedVisible.length === visiblePools.length);
  const activeCount = $derived(pools.filter((p) => p.isActive === true).length);
  const relay = $derived(RELAYS[panel] || null);
  const deployReady = $derived(
    relay ? relay.fields.every((f) => !f.required || String(deployForm[f.id] || "").trim()) : false
  );

  async function load() {
    error = "";
    try {
      const data = await req("/api/proxy-pools?includeUsage=true");
      pools = data.proxyPools || [];
      selectedIds = selectedIds.filter((id) => pools.some((p) => p.id === id));
    } catch (e) {
      error = e.message || "Gagal memuat proxy pools.";
      errorStatus = e.status || 0;
    } finally {
      loading = false;
    }
  }

  function openPanel(kind) {
    panel = kind;
    notice = "";
    error = "";
    setTimeout(() => {
      document.getElementById("pool-panel")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 0);
  }
  function openCreate() {
    editing = null;
    form = { name: "", proxyUrl: "", noProxy: "", isActive: true, strictProxy: false };
    openPanel("create");
  }
  function openEdit(pool) {
    editing = pool;
    form = {
      name: pool.name || "",
      proxyUrl: pool.proxyUrl || "",
      noProxy: pool.noProxy || "",
      isActive: pool.isActive !== false,
      strictProxy: pool.strictProxy === true,
    };
    openPanel("edit");
  }
  function openDeploy(kind) {
    deployForm = { ...RELAYS[kind].defaults };
    openPanel(kind);
  }
  function closePanel() {
    if (saving || importing || deploying) return;
    panel = null;
    editing = null;
  }

  async function save() {
    const payload = {
      name: form.name.trim(),
      proxyUrl: form.proxyUrl.trim(),
      noProxy: form.noProxy.trim(),
      isActive: form.isActive === true,
      strictProxy: form.strictProxy === true,
    };
    if (!payload.name || !payload.proxyUrl) return;
    saving = true;
    error = "";
    try {
      if (editing) await req(`/api/proxy-pools/${editing.id}`, json("PUT", payload));
      else await req("/api/proxy-pools", json("POST", payload));
      notice = editing ? "Proxy pool diperbarui." : "Proxy pool dibuat.";
      panel = null;
      editing = null;
      await load();
    } catch (e) {
      error = e.message || "Gagal menyimpan proxy pool.";
    } finally {
      saving = false;
    }
  }

  function askDelete(pool) {
    confirm = {
      title: "Hapus proxy pool?",
      message: `Hapus proxy pool "${pool.name}"?`,
      confirmLabel: "Hapus",
      run: async () => {
        try {
          await req(`/api/proxy-pools/${pool.id}`, { method: "DELETE" });
          pools = pools.filter((p) => p.id !== pool.id);
          notice = "Proxy pool dihapus.";
        } catch (e) {
          error =
            e.status === 409
              ? `Tidak bisa dihapus: ${e.data?.boundConnectionCount || 0} koneksi masih memakai pool ini.`
              : e.message || "Gagal menghapus proxy pool.";
        }
      },
    };
  }

  async function testPool(pool) {
    testingId = pool.id;
    error = "";
    notice = "";
    try {
      const data = await req(`/api/proxy-pools/${pool.id}/test`, { method: "POST" });
      await load();
      if (data.ok) notice = `Uji proxy "${pool.name}" lolos.`;
      else error = `Uji proxy "${pool.name}" gagal.`;
    } catch (e) {
      error = e.message || "Gagal menguji proxy.";
    } finally {
      testingId = null;
    }
  }

  async function toggleActive(pool) {
    const next = !pool.isActive;
    pools = pools.map((p) => (p.id === pool.id ? { ...p, isActive: next } : p));
    try {
      await req(`/api/proxy-pools/${pool.id}`, json("PUT", { isActive: next }));
    } catch (e) {
      pools = pools.map((p) => (p.id === pool.id ? { ...p, isActive: pool.isActive } : p));
      error = e.message || "Gagal mengubah status aktif.";
    }
  }

  function toggleSelect(id, checked, shiftKey) {
    selectedIds = updateProxyPoolSelection(visiblePools, selectedIds, {
      id,
      checked,
      shiftKey,
      anchorId,
    });
    anchorId = id;
  }
  function toggleSelectAll() {
    selectedIds = allSelected ? [] : visiblePools.map((p) => p.id);
    anchorId = null;
  }
  function clearSelection() {
    selectedIds = [];
    anchorId = null;
  }

  async function bulkSetActive(isActive) {
    const targets = selectedVisible.length > 0 ? selectedVisible : visiblePools.map((p) => p.id);
    if (targets.length === 0) return;
    bulkBusy = true;
    error = "";
    let ok = 0;
    let failed = 0;
    for (const id of targets) {
      try {
        await req(`/api/proxy-pools/${id}`, json("PUT", { isActive }));
        ok += 1;
      } catch {
        failed += 1;
      }
    }
    await load();
    bulkBusy = false;
    notice = `${isActive ? "Diaktifkan" : "Dinonaktifkan"} ${ok}${failed ? `, gagal ${failed}` : ""}.`;
  }

  function askBulkDelete() {
    if (selectedVisible.length === 0) return;
    const targets = [...selectedVisible];
    confirm = {
      title: "Hapus proxy pools?",
      message: `Hapus ${targets.length} proxy pool terpilih?`,
      confirmLabel: "Hapus",
      run: async () => {
        bulkBusy = true;
        let ok = 0;
        let blocked = 0;
        let failed = 0;
        for (const id of targets) {
          try {
            await req(`/api/proxy-pools/${id}`, { method: "DELETE" });
            ok += 1;
          } catch (e) {
            if (e.status === 409) blocked += 1;
            else failed += 1;
          }
        }
        await load();
        clearSelection();
        bulkBusy = false;
        notice = `Dihapus ${ok}${blocked ? `, ${blocked} masih terikat koneksi` : ""}${failed ? `, ${failed} gagal` : ""}.`;
      },
    };
  }

  async function healthCheck() {
    const targets =
      selectedVisible.length > 0
        ? visiblePools.filter((p) => selectedVisible.includes(p.id))
        : visiblePools;
    if (targets.length === 0) return;
    healthChecking = true;
    error = "";
    notice = "";
    healthProgress = { current: 0, total: targets.length };
    let alive = 0;
    const deadIds = [];
    let done = 0;
    const queue = [...targets];
    const worker = async () => {
      while (queue.length > 0) {
        const pool = queue.shift();
        if (!pool) break;
        try {
          const data = await req(`/api/proxy-pools/${pool.id}/test`, { method: "POST" });
          if (data.ok) alive += 1;
          else deadIds.push(pool.id);
        } catch {
          deadIds.push(pool.id);
        } finally {
          done += 1;
          healthProgress = { current: done, total: targets.length };
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(10, targets.length) }, worker));
    await load();
    healthChecking = false;
    healthProgress = { current: 0, total: 0 };
    if (deadIds.length > 0) {
      confirm = {
        title: "Nonaktifkan proxy mati?",
        message: `Hidup: ${alive}, mati: ${deadIds.length}.\n\nNonaktifkan ${deadIds.length} proxy yang mati?`,
        confirmLabel: "Nonaktifkan",
        run: async () => {
          bulkBusy = true;
          for (const id of deadIds) {
            try {
              await req(`/api/proxy-pools/${id}`, json("PUT", { isActive: false }));
            } catch {
              /* lanjut ke berikutnya, sama seperti legacy */
            }
          }
          await load();
          bulkBusy = false;
          notice = `${deadIds.length} proxy mati dinonaktifkan.`;
        },
      };
    } else {
      notice = `Health check selesai. Hidup: ${alive}, mati: 0.`;
    }
  }

  function parseProxyLine(line) {
    const trimmed = line.trim();
    if (!trimmed) return null;
    if (trimmed.includes("://")) {
      const parsed = new URL(trimmed);
      const hostLabel = parsed.port ? `${parsed.hostname}:${parsed.port}` : parsed.hostname;
      return { proxyUrl: parsed.toString(), name: `Imported ${hostLabel}` };
    }
    const parts = trimmed.split(":");
    if (parts.length === 4) {
      const [host, port, username, password] = parts;
      if (!host || !port || !username || !password) {
        throw new Error("format host:port:user:pass tidak valid");
      }
      const proxyUrl = `http://${encodeURIComponent(username)}:${encodeURIComponent(password)}@${host}:${port}`;
      const parsed = new URL(proxyUrl);
      return { proxyUrl: parsed.toString(), name: `Imported ${host}:${port}` };
    }
    throw new Error("format tidak didukung");
  }

  async function batchImport() {
    const lines = importText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) {
      error = "Tempel minimal satu baris proxy dulu.";
      return;
    }
    const entries = [];
    const invalid = [];
    lines.forEach((line, index) => {
      try {
        const parsed = parseProxyLine(line);
        if (parsed) entries.push(parsed);
      } catch (e) {
        invalid.push(`Baris ${index + 1}: ${e.message}`);
      }
    });
    if (invalid.length > 0) {
      error = `Format proxy tidak valid:\n${invalid.join("\n")}`;
      return;
    }
    importing = true;
    error = "";
    try {
      const existing = new Set(
        pools.map((p) => `${(p.proxyUrl || "").trim()}|||${(p.noProxy || "").trim()}`)
      );
      let created = 0;
      let skipped = 0;
      let failed = 0;
      for (const entry of entries) {
        const key = `${entry.proxyUrl}|||`;
        if (existing.has(key)) {
          skipped += 1;
          continue;
        }
        try {
          await req(
            "/api/proxy-pools",
            json("POST", { name: entry.name, proxyUrl: entry.proxyUrl, noProxy: "", isActive: true })
          );
          created += 1;
          existing.add(key);
        } catch {
          failed += 1;
        }
      }
      await load();
      panel = null;
      importText = "";
      notice = `Impor massal selesai: dibuat ${created}, dilewati ${skipped}, gagal ${failed}.`;
    } catch (e) {
      error = e.message || "Impor massal gagal.";
    } finally {
      importing = false;
    }
  }

  async function deploy() {
    if (!relay || !deployReady) return;
    deploying = true;
    error = "";
    notice = "";
    try {
      const data = await req(`/api/proxy-pools/${relay.endpoint}`, json("POST", deployForm));
      await load();
      panel = null;
      notice = `Relay ter-deploy: ${data.deployUrl || ""}`;
    } catch (e) {
      error = e.message || "Deploy relay gagal.";
    } finally {
      deploying = false;
    }
  }

  async function runConfirm() {
    const run = confirm?.run;
    confirmBusy = true;
    try {
      await run?.();
    } finally {
      confirmBusy = false;
      confirm = null;
    }
  }

  onMount(load);
</script>

<svelte:head><title>Proxy Pools — YurRouter</title></svelte:head>

<header class="yr-page-head">
  <div>
    <h1 class="yr-title">Proxy Pools</h1>
    <p class="yr-lede">
      Kumpulan proxy untuk koneksi provider. Buat entri pool, lalu tetapkan ke koneksi.
    </p>
  </div>
  <div class="yr-head-actions">
    <button type="button" class="yr-btn ghost yr-transition" onclick={() => openPanel("relay")}>
      <Icon name="arrow_forward" size={15} /> Deploy relay
    </button>
    <button type="button" class="yr-btn ghost yr-transition" onclick={() => { importText = ""; openPanel("import"); }}>
      <Icon name="upload_file" size={15} /> Impor massal
    </button>
    <button type="button" class="yr-btn primary yr-transition" onclick={openCreate}>
      <Icon name="add" size={15} /> Tambah pool
    </button>
  </div>
</header>

{#if error}
  <div class="yr-notice error" role="alert">
    <Icon name="warning" size={16} />
    <p style="white-space:pre-line">{error}</p>
  </div>
{/if}
{#if notice}
  <div class="yr-notice ok" role="status">
    <Icon name="check_circle" size={16} />
    <p>{notice}</p>
  </div>
{/if}

{#if panel}
  <section class="yr-panel" id="pool-panel" aria-label="Formulir proxy pool">
    {#if panel === "create" || panel === "edit"}
      <div class="yr-panel-head">
        <span class="yr-chip" style="background:var(--yr-menu-proxy-soft);color:var(--yr-menu-proxy)">
          <Icon name="lan" size={16} />
        </span>
        <h2>{panel === "edit" ? "Edit proxy pool" : "Tambah proxy pool"}</h2>
      </div>
      <div class="yr-form-grid">
        <div class="yr-field">
          <label for="pool-name">Nama</label>
          <input id="pool-name" class="yr-input" bind:value={form.name} placeholder="Proxy kantor" />
        </div>
        <div class="yr-field">
          <label for="pool-url">URL proxy</label>
          <input id="pool-url" class="yr-input" bind:value={form.proxyUrl} placeholder="http://127.0.0.1:7897" />
        </div>
        <div class="yr-field">
          <label for="pool-noproxy">No proxy</label>
          <input id="pool-noproxy" class="yr-input" bind:value={form.noProxy} placeholder="localhost,127.0.0.1,.internal" />
          <span class="yr-hint">Host/domain dipisah koma yang bypass proxy.</span>
        </div>
      </div>
      <div class="yr-toggle-row">
        <div class="yr-toggle-text">
          <div class="yr-toggle-title">Aktif</div>
          <div class="yr-toggle-desc">Pool nonaktif diabaikan resolusi runtime.</div>
        </div>
        <button type="button" class="yr-switch" role="switch" aria-checked={form.isActive} aria-label="Pool aktif" disabled={saving} onclick={() => (form.isActive = !form.isActive)}></button>
      </div>
      <div class="yr-toggle-row">
        <div class="yr-toggle-text">
          <div class="yr-toggle-title">Strict proxy</div>
          <div class="yr-toggle-desc">Request gagal bila proxy tidak terjangkau, bukan fallback ke direct.</div>
        </div>
        <button type="button" class="yr-switch" role="switch" aria-checked={form.strictProxy} aria-label="Strict proxy" disabled={saving} onclick={() => (form.strictProxy = !form.strictProxy)}></button>
      </div>
      <div class="yr-form-actions">
        <button type="button" class="yr-btn primary yr-transition" disabled={!form.name.trim() || !form.proxyUrl.trim() || saving} onclick={save}>
          {saving ? "Menyimpan…" : "Simpan"}
        </button>
        <button type="button" class="yr-btn ghost yr-transition" disabled={saving} onclick={closePanel}>Batal</button>
      </div>
    {:else if panel === "import"}
      <div class="yr-panel-head">
        <span class="yr-chip" style="background:var(--yr-menu-proxy-soft);color:var(--yr-menu-proxy)">
          <Icon name="upload_file" size={16} />
        </span>
        <h2>Impor proxy massal</h2>
      </div>
      <div class="yr-field" style="margin-top:14px">
        <label for="import-text">Tempel daftar proxy (satu per baris)</label>
        <textarea
          id="import-text"
          class="yr-textarea mono"
          rows="8"
          bind:value={importText}
          placeholder={"http://user:pass@127.0.0.1:7897\n127.0.0.1:7897:user:pass"}
        ></textarea>
        <span class="yr-hint">Format didukung: protocol://user:pass@host:port, host:port:user:pass. Duplikat dilewati.</span>
      </div>
      <div class="yr-form-actions">
        <button type="button" class="yr-btn primary yr-transition" disabled={!importText.trim() || importing} onclick={batchImport}>
          {importing ? "Mengimpor…" : "Impor"}
        </button>
        <button type="button" class="yr-btn ghost yr-transition" disabled={importing} onclick={closePanel}>Batal</button>
      </div>
    {:else if panel === "relay"}
      <div class="yr-panel-head">
        <span class="yr-chip" style="background:var(--yr-menu-proxy-soft);color:var(--yr-menu-proxy)">
          <Icon name="arrow_forward" size={16} />
        </span>
        <h2>Deploy relay</h2>
      </div>
      <p class="yr-panel-desc">
        Relay edge meneruskan request provider lewat jaringan penyedia cloud, menyembunyikan IP
        asli dari provider. Pilih penyedianya:
      </p>
      <div class="relay-grid">
        {#each Object.entries(RELAYS) as [kind, cfg] (kind)}
          <button type="button" class="relay-choice yr-transition" onclick={() => openDeploy(kind)}>
            <strong>{cfg.label}</strong>
            <span class="yr-small">{cfg.desc}</span>
          </button>
        {/each}
      </div>
      <div class="yr-form-actions">
        <button type="button" class="yr-btn ghost yr-transition" onclick={closePanel}>Batal</button>
      </div>
    {:else if relay}
      <div class="yr-panel-head">
        <span class="yr-chip" style="background:var(--yr-menu-proxy-soft);color:var(--yr-menu-proxy)">
          <Icon name="arrow_forward" size={16} />
        </span>
        <h2>Deploy {relay.label}</h2>
      </div>
      <p class="yr-panel-desc">{relay.desc}</p>
      <ul class="bullets">
        {#each relay.bullets as bullet (bullet)}
          <li>{bullet}</li>
        {/each}
      </ul>
      <div class="yr-form-grid">
        {#each relay.fields as field (field.id)}
          <div class="yr-field">
            <label for="deploy-{field.id}">{field.label}</label>
            <input
              id="deploy-{field.id}"
              class="yr-input"
              type={field.type || "text"}
              autocomplete="off"
              bind:value={deployForm[field.id]}
              placeholder={field.placeholder}
            />
            {#if field.hint}<span class="yr-hint">{field.hint}</span>{/if}
          </div>
        {/each}
      </div>
      <div class="yr-form-actions">
        <button type="button" class="yr-btn primary yr-transition" disabled={!deployReady || deploying} onclick={deploy}>
          {deploying ? "Deploying… (bisa ~1 menit)" : "Deploy"}
        </button>
        <button type="button" class="yr-btn ghost yr-transition" disabled={deploying} onclick={closePanel}>Batal</button>
      </div>
    {/if}
  </section>
{/if}

{#if loading}
  <div class="yr-skeleton" aria-label="Memuat proxy pools">
    <div class="yr-skeleton-line wide"></div>
    <div class="yr-skeleton-line"></div>
    <div class="yr-skeleton-line narrow"></div>
  </div>
{:else if error && pools.length === 0 && errorStatus === 401}
  <div class="yr-empty">
    <p class="yr-empty-title">{error}</p>
    <a class="yr-btn primary yr-transition" href="/login">Masuk lagi</a>
  </div>
{:else}
  <section class="yr-panel" aria-label="Daftar proxy pools">
    <div class="toolbar">
      <label class="filter">
        Status
        <select
          class="yr-select filter-select"
          bind:value={statusFilter}
          disabled={bulkBusy || healthChecking}
          onchange={clearSelection}
          aria-label="Filter status proxy pool"
        >
          <option value="all">Semua</option>
          <option value="enabled">Aktif</option>
          <option value="disabled">Nonaktif</option>
        </select>
      </label>
      {#if visiblePools.length > 0}
        <label class="check-label">
          <input type="checkbox" checked={allSelected} disabled={bulkBusy || healthChecking} onchange={toggleSelectAll} />
          {allSelected ? "Batal pilih terlihat" : "Pilih semua terlihat"}
        </label>
      {/if}
      <span class="yr-tag">Total: {pools.length}</span>
      <span class="yr-tag ok">Aktif: {activeCount}</span>
      <span class="yr-small">Menampilkan {visiblePools.length} · Shift+klik untuk pilih rentang</span>
    </div>

    {#if visiblePools.length > 0}
      <div class="bulk-bar">
        <span class="yr-small bulk-label">
          {selectedVisible.length > 0 ? `${selectedVisible.length} terpilih` : "Semua yang terlihat"}
        </span>
        <span class="yr-spacer"></span>
        <button type="button" class="yr-btn ghost small yr-transition" disabled={healthChecking || bulkBusy} onclick={healthCheck}>
          <Icon name="check_circle" size={14} />
          {healthChecking ? `Memeriksa ${healthProgress.current}/${healthProgress.total}` : "Health check"}
        </button>
        {#if selectedVisible.length > 0}
          <button type="button" class="yr-btn ghost small yr-transition" disabled={bulkBusy || healthChecking} onclick={() => bulkSetActive(true)}>
            Aktifkan
          </button>
          <button type="button" class="yr-btn ghost small yr-transition" disabled={bulkBusy || healthChecking} onclick={() => bulkSetActive(false)}>
            Nonaktifkan
          </button>
          <button type="button" class="yr-btn danger-ghost small yr-transition" disabled={bulkBusy || healthChecking} onclick={askBulkDelete}>
            Hapus
          </button>
          <button type="button" class="yr-btn ghost small yr-transition" disabled={bulkBusy || healthChecking} onclick={clearSelection}>
            Bersihkan
          </button>
        {/if}
      </div>
    {/if}

    {#if pools.length === 0}
      <div class="empty-inner">
        <p class="yr-empty-title">Belum ada entri proxy pool</p>
        <p class="yr-muted">Buat entri proxy pool, lalu tetapkan ke koneksi.</p>
        <button type="button" class="yr-btn primary yr-transition" onclick={openCreate}>
          <Icon name="add" size={15} /> Tambah pool
        </button>
      </div>
    {:else if visiblePools.length === 0}
      <p class="yr-panel-desc" style="text-align:center;padding:24px 0">
        Tidak ada proxy pool dengan status ini.
      </p>
    {:else}
      <ul class="yr-list">
        {#each visiblePools as pool (pool.id)}
          <li class="yr-list-row pool-row">
            <input
              type="checkbox"
              class="pool-check"
              checked={selectedVisible.includes(pool.id)}
              disabled={bulkBusy || healthChecking}
              aria-label="Pilih {pool.name}"
              onclick={(e) => toggleSelect(pool.id, e.currentTarget.checked, e.shiftKey)}
            />
            <div class="yr-list-main">
              <div class="pool-head">
                <strong class="pool-name">{pool.name}</strong>
                <span class="yr-tag {pool.testStatus === 'active' ? 'ok' : pool.testStatus === 'error' ? 'bad' : ''}">
                  <span class="yr-dot"></span>{pool.testStatus || "unknown"}
                </span>
                <span class="yr-tag {pool.isActive ? 'ok' : ''}">{pool.isActive ? "aktif" : "nonaktif"}</span>
                {#if pool.type}<span class="yr-tag">{pool.type} relay</span>{/if}
                {#if pool.strictProxy}<span class="yr-tag warn">strict</span>{/if}
                <span class="yr-tag">{pool.boundConnectionCount || 0} terikat</span>
              </div>
              <p class="yr-small yr-break pool-url"><code>{pool.proxyUrl}</code></p>
              {#if pool.noProxy}
                <p class="yr-small yr-break">No proxy: {pool.noProxy}</p>
              {/if}
              <p class="yr-small">
                Terakhir diuji: {pool.lastTestedAt ? fmtTime(pool.lastTestedAt) : "belum pernah"}
                {#if pool.lastError}· {pool.lastError}{/if}
              </p>
            </div>
            <div class="pool-actions">
              <button
                type="button"
                class="yr-switch"
                role="switch"
                aria-checked={pool.isActive === true}
                aria-label="{pool.isActive ? 'Nonaktifkan' : 'Aktifkan'} {pool.name}"
                onclick={() => toggleActive(pool)}
              ></button>
              <button type="button" class="yr-btn ghost small yr-transition" disabled={testingId === pool.id} onclick={() => testPool(pool)}>
                <Icon name="bolt" size={14} /> {testingId === pool.id ? "Menguji…" : "Uji"}
              </button>
              <button type="button" class="yr-btn ghost small yr-transition" onclick={() => openEdit(pool)}>Edit</button>
              <button type="button" class="yr-btn danger-ghost small yr-transition" onclick={() => askDelete(pool)}>
                <Icon name="delete" size={14} /> Hapus
              </button>
            </div>
          </li>
        {/each}
      </ul>
    {/if}
  </section>
{/if}

<ConfirmDialog
  open={!!confirm}
  title={confirm?.title || ""}
  message={confirm?.message || ""}
  confirmLabel={confirm?.confirmLabel || "Ya, lanjutkan"}
  danger
  busy={confirmBusy}
  onConfirm={runConfirm}
  onCancel={() => (confirm = null)}
/>

<style>
  .mono {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 13px;
  }
  .bullets {
    margin: 10px 0 0;
    padding-left: 18px;
    font-size: 13px;
    color: var(--color-text-muted);
  }
  .bullets li {
    margin: 3px 0;
    overflow-wrap: anywhere;
  }
  .relay-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(240px, 100%), 1fr));
    gap: 10px;
    margin-top: 14px;
  }
  .relay-choice {
    display: flex;
    flex-direction: column;
    gap: 4px;
    text-align: left;
    padding: 14px;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--yr-radius-md);
    background: var(--color-bg);
    color: var(--color-text-main);
    min-width: 0;
  }
  .relay-choice:hover {
    background: var(--color-surface-2);
  }
  .toolbar {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
    min-width: 0;
  }
  .filter {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: 12.5px;
    color: var(--color-text-muted);
  }
  .filter-select {
    width: auto;
    padding: 7px 10px;
  }
  .check-label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 12.5px;
    color: var(--color-text-muted);
    cursor: pointer;
    min-height: 34px;
  }
  .check-label input,
  .pool-check {
    width: 16px;
    height: 16px;
    flex-shrink: 0;
  }
  .bulk-bar {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    margin-top: 14px;
    padding: 10px 12px;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--yr-radius-md);
    background: var(--color-bg);
    min-width: 0;
  }
  .bulk-label {
    font-weight: 600;
  }
  .empty-inner {
    text-align: center;
    padding: 36px 16px;
  }
  .empty-inner .yr-btn {
    margin-top: 12px;
  }
  .pool-row {
    align-items: flex-start;
  }
  .pool-check {
    margin-top: 3px;
  }
  .pool-head {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
    min-width: 0;
  }
  .pool-name {
    overflow-wrap: anywhere;
  }
  .pool-url {
    margin: 4px 0 0;
  }
  .pool-actions {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }
</style>
