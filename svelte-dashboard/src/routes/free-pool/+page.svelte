<script>
  // Free Pool v2 — API yang sama dengan free-pool/page.js +
  // FreePoolQuotaSection legacy: GET/POST/DELETE /api/free-pool/catalog,
  // GET/POST /api/free-pool/sync, GET /api/free-pool/quota.
  // Pool disajikan ke client sebagai combo `auto/free`.
  // Helper fetch lokal (bukan lib/api.js) supaya tidak bentrok worker paralel.
  import { onMount } from "svelte";
  import "../../lib/page.css";
  import Icon from "../../lib/components/Icon.svelte";
  import ConfirmDialog from "../../lib/components/ConfirmDialog.svelte";
  import { fmtNum } from "../../lib/format.js";

  const STATUS_META = {
    active: { label: "Aktif", tone: "ok" },
    quarantine: { label: "Karantina", tone: "warn" },
    disabled: { label: "Nonaktif", tone: "" },
    dead: { label: "Mati", tone: "bad" },
  };
  const EMPTY_FORM = {
    provider: "", modelId: "", displayName: "",
    rpmLimit: "", rpdLimit: "", tpmLimit: "", tpdLimit: "",
    contextWindow: "", power: "", status: "active", routable: true,
  };

  let entries = $state([]);
  let status = $state(null);
  let quotaRows = $state([]);
  let quotaError = $state("");
  let loading = $state(true);
  let loaded = $state(false);
  let syncing = $state(null);
  let error = $state("");
  let errorStatus = $state(0);
  let notice = $state("");
  let providerFilter = $state("all");
  let statusFilter = $state("all");
  let query = $state("");
  let editing = $state(null); // "new" | entry | null
  let form = $state({ ...EMPTY_FORM });
  let confirmDelete = $state(null);
  let deleteError = $state("");
  let saving = $state(false);
  let deleting = $state(false);

  const providers = $derived([...new Set(entries.map((e) => e.provider))].sort());
  const filtered = $derived.by(() => {
    const q = query.trim().toLowerCase();
    return entries.filter((e) => {
      if (providerFilter !== "all" && e.provider !== providerFilter) return false;
      if (statusFilter !== "all" && e.status !== statusFilter) return false;
      if (q && !(e.modelId.toLowerCase().includes(q) || (e.displayName || "").toLowerCase().includes(q))) return false;
      return true;
    });
  });
  const counts = $derived.by(() => {
    const c = { total: entries.length, active: 0, quarantine: 0, disabled: 0, dead: 0 };
    for (const e of entries) if (c[e.status] !== undefined) c[e.status]++;
    return c;
  });
  // Sama seperti legacy: hanya anggota terhubung yang routable / sudah
  // terpakai yang mengonsumsi kuota; karantina berusage tetap tampil.
  const quotaVisible = $derived(
    quotaRows.filter((r) => r.connected && (r.routable || r.used.rpm > 0 || r.used.tpm > 0))
  );
  const quotaExhausted = $derived(quotaVisible.filter((r) => r.exhausted));

  function fmtDate(iso) {
    if (!iso) return "—";
    return new Date(iso).toLocaleString("id-ID", {
      day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
    });
  }

  function fmtReset(resetAtMs) {
    if (!resetAtMs) return "—";
    const diffMin = Math.max(0, Math.round((resetAtMs - Date.now()) / 60000));
    if (diffMin < 60) return `${diffMin} mnt lagi`;
    if (diffMin < 60 * 24) return `${Math.floor(diffMin / 60)} jam ${diffMin % 60} mnt lagi`;
    return fmtDate(resetAtMs);
  }

  async function requestJson(path, options = {}) {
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
      throw err;
    }
    return data;
  }

  function jsonOptions(method, body) {
    return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
  }

  async function load() {
    loading = true;
    error = "";
    quotaError = "";
    try {
      const [cat, sync, quota] = await Promise.allSettled([
        requestJson("/api/free-pool/catalog"),
        requestJson("/api/free-pool/sync"),
        requestJson("/api/free-pool/quota"),
      ]);
      if (cat.status === "rejected") throw cat.reason;
      entries = Array.isArray(cat.value.entries) ? cat.value.entries : [];
      if (sync.status === "fulfilled") status = sync.value;
      if (quota.status === "fulfilled") {
        quotaRows = Array.isArray(quota.value.rows) ? quota.value.rows : [];
      } else {
        quotaError = quota.reason?.message || "Gagal memuat kuota.";
      }
      loaded = true;
    } catch (e) {
      error = e.message || "Gagal memuat katalog.";
      errorStatus = e.status || 0;
    } finally {
      loading = false;
    }
  }

  async function runSync(type) {
    syncing = type;
    notice = "";
    error = "";
    try {
      const json = await requestJson("/api/free-pool/sync", jsonOptions("POST", { type }));
      notice =
        type === "snapshot"
          ? `Snapshot ${json.version || ""} diterapkan: +${json.inserted || 0} baru, ${json.updated || 0} diperbarui.`
          : `${json.ok || 0}/${json.providers || 0} provider dicek, ${json.quarantined || 0} masuk karantina, ${json.died || 0} mati.`;
      await load();
    } catch (e) {
      error = e.message || "Sync gagal.";
      errorStatus = e.status || 0;
    } finally {
      syncing = null;
    }
  }

  function openAdd() {
    editing = "new";
    form = { ...EMPTY_FORM };
  }

  function openEdit(entry) {
    editing = entry;
    form = {
      provider: entry.provider,
      modelId: entry.modelId,
      displayName: entry.displayName || entry.modelId,
      rpmLimit: entry.rpmLimit ?? "",
      rpdLimit: entry.rpdLimit ?? "",
      tpmLimit: entry.tpmLimit ?? "",
      tpdLimit: entry.tpdLimit ?? "",
      contextWindow: entry.contextWindow ?? "",
      power: entry.power ?? "",
      status: entry.status || "active",
      routable: entry.routable === 1 || entry.routable === true,
    };
  }

  async function saveForm(event) {
    event.preventDefault();
    if (!form.provider.trim() || !form.modelId.trim()) {
      error = "Provider dan model wajib diisi.";
      return;
    }
    saving = true;
    error = "";
    try {
      const num = (v) => (v === "" || v === null ? null : Number(v));
      await requestJson(
        "/api/free-pool/catalog",
        jsonOptions("POST", {
          provider: form.provider.trim(),
          modelId: form.modelId.trim(),
          displayName: form.displayName.trim() || form.modelId.trim(),
          rpmLimit: num(form.rpmLimit),
          rpdLimit: num(form.rpdLimit),
          tpmLimit: num(form.tpmLimit),
          tpdLimit: num(form.tpdLimit),
          contextWindow: num(form.contextWindow),
          power: num(form.power),
          status: form.status,
          routable: !!form.routable,
        })
      );
      notice = editing === "new" ? "Entri ditambahkan." : "Entri diperbarui (nilai pemilik tidak akan ditimpa feed).";
      editing = null;
      await load();
    } catch (e) {
      error = e.message || "Gagal menyimpan.";
      errorStatus = e.status || 0;
    } finally {
      saving = false;
    }
  }

  async function doDelete() {
    if (!confirmDelete) return;
    deleting = true;
    deleteError = "";
    try {
      await requestJson(
        `/api/free-pool/catalog?provider=${encodeURIComponent(confirmDelete.provider)}&modelId=${encodeURIComponent(confirmDelete.modelId)}`,
        { method: "DELETE" }
      );
      notice = "Entri dihapus — feed tidak akan menghidupkannya lagi.";
      confirmDelete = null;
      await load();
    } catch (e) {
      deleteError = e.message || "Gagal menghapus.";
    } finally {
      deleting = false;
    }
  }

  onMount(load);
</script>

<svelte:head><title>Pool Gratis — YurRouter</title></svelte:head>

<header class="yr-page-head">
  <div>
    <h1 class="yr-title">Pool Gratis</h1>
    <p class="yr-lede">
      Kumpulan provider gratis sebagai satu pool — combo <code>auto/free</code>. Seed dari snapshot
      FreeLLMAPI (gratis, terverifikasi), diperbarui dari <code>/v1/models</code> tiap provider.
      Entri baru masuk karantina sampai lolos scan onboarding.
    </p>
  </div>
  <div class="yr-head-actions">
    <button type="button" class="yr-btn ghost yr-transition" disabled={loading} onclick={load}>
      <Icon name="refresh" size={15} /> Muat ulang
    </button>
  </div>
</header>

{#if loading && !loaded}
  <div class="yr-skeleton" aria-label="Memuat free pool">
    <div class="yr-skeleton-line wide"></div>
    <div class="yr-skeleton-line"></div>
    <div class="yr-skeleton-line narrow"></div>
  </div>
{:else if error && !loaded}
  <div class="yr-empty">
    <p class="yr-empty-title">{error}</p>
    {#if errorStatus === 401}
      <a class="yr-btn primary yr-transition" href="/login">Masuk lagi</a>
    {:else}
      <button type="button" class="yr-btn primary yr-transition" onclick={load}>Coba lagi</button>
    {/if}
  </div>
{:else}
  {#if error}
    <div class="yr-notice error" role="alert">
      <Icon name="warning" size={16} />
      <p>{error}</p>
    </div>
  {/if}
  {#if notice}
    <div class="yr-notice ok" role="status">
      <Icon name="check" size={16} />
      <p>{notice}</p>
    </div>
  {/if}

  <section class="yr-panel" aria-label="Apa itu Free Pool dan cara pakai">
    <div class="yr-panel-head">
      <span class="yr-chip" style="background:var(--yr-menu-freepool-soft);color:var(--yr-menu-freepool)">
        <Icon name="group" size={16} />
      </span>
      <h2>Apa itu Free Pool &amp; cara pakai</h2>
    </div>
    <p class="yr-panel-desc">
      Free Pool mengumpulkan model-model gratis dari banyak provider dan menyajikannya sebagai
      <strong>satu combo</strong> <code>auto/free</code>. Saat dipakai, router memilih model gratis
      yang sehat dan kuotanya masih ada — terbaik dulu, dan otomatis pindah ke model lain bila satu
      model mati atau limitnya habis.
    </p>
    <ol class="steps">
      <li>
        <strong>Lewat API:</strong> kirim request ke <code>/v1/chat/completions</code> dengan
        <code>"model": "auto/free"</code> — tidak perlu menyebut nama model gratis satu per satu.
      </li>
      <li>
        <strong>Lewat dasbor Obrolan:</strong> pilih model <code>auto/free</code> di pemilih model
        (ada di bagian Combos).
      </li>
      <li>
        <strong>Tambah model sendiri:</strong> tombol "Tambah model" di katalog bawah. Entri baru
        masuk <strong>Karantina</strong> dan baru dipakai router setelah lolos scan onboarding
        (halaman Scan).
      </li>
    </ol>
    <p class="yr-panel-desc">
      Tiap model punya batas gratisnya sendiri (kolom RPM/RPD/TPM/TPD di tabel) dan kuota dihitung
      per akun provider — lihat bagian "Pool Gratis — Kuota per Kunci" di bawah. Katalog diperbarui dari
      snapshot FreeLLMAPI (harian) + cek live tiap provider (6 jam sekali, tombol di kartu Feed katalog).
    </p>
    <div class="yr-form-actions">
      <a class="yr-btn primary yr-transition" href="/dashboard/chat">Coba auto/free di Chat</a>
      <a class="yr-btn ghost yr-transition" href="/v2/scan/">Buka halaman Scan</a>
    </div>
    <pre class="example">{`POST /v1/chat/completions
{
  "model": "auto/free",
  "messages": [{ "role": "user", "content": "Halo" }]
}`}</pre>
  </section>

  <section class="yr-panel" aria-label="Feed katalog">
    <div class="yr-panel-head">
      <span class="yr-chip" style="background:var(--yr-menu-freepool-soft);color:var(--yr-menu-freepool)">
        <Icon name="refresh" size={16} />
      </span>
      <h2>Feed katalog</h2>
    </div>
    <p class="yr-panel-desc">Snapshot bulanan FreeLLMAPI (gratis) + daftar model live per provider.</p>
    <div class="yr-form-actions">
      <button
        type="button"
        class="yr-btn primary yr-transition"
        disabled={syncing !== null}
        onclick={() => runSync("snapshot")}
      >
        {syncing === "snapshot" ? "Memperbarui…" : "Perbarui snapshot"}
      </button>
      <button
        type="button"
        class="yr-btn ghost yr-transition"
        disabled={syncing !== null}
        onclick={() => runSync("live")}
      >
        {syncing === "live" ? "Mengecek…" : "Cek /v1/models provider"}
      </button>
    </div>
    <div class="yr-stat-grid">
      <div class="yr-stat">
        <div class="yr-stat-value">{counts.total}</div>
        <div class="yr-stat-label">entri katalog</div>
      </div>
      <div class="yr-stat">
        <div class="yr-stat-value ok-text">{counts.active}</div>
        <div class="yr-stat-label">aktif</div>
      </div>
      <div class="yr-stat">
        <div class="yr-stat-value warn-text">{counts.quarantine}</div>
        <div class="yr-stat-label">karantina</div>
      </div>
      <div class="yr-stat">
        <div class="yr-stat-value">{counts.disabled}</div>
        <div class="yr-stat-label">nonaktif</div>
      </div>
      <div class="yr-stat">
        <div class="yr-stat-value bad-text">{counts.dead}</div>
        <div class="yr-stat-label">mati</div>
      </div>
    </div>
    <p class="yr-small" style="margin-top:12px">
      Snapshot: {status?.snapshot?.version
        ? `${status.snapshot.version} (${fmtDate(status.snapshot.generatedAt || status.snapshot.appliedAt)})`
        : status?.seed
          ? `seed ${status.seed.snapshotVersion || "?"} (${fmtDate(status.seed.appliedAt)})`
          : "belum pernah"}{status?.snapshot?.lastError
        ? ` · galat terakhir: ${status.snapshot.lastError}`
        : ""}{status?.live
        ? ` · cek live terakhir ${fmtDate(status.live.at)} (${status.live.ok}/${status.live.providers} provider)`
        : ""}
    </p>
  </section>

  <section class="yr-panel" aria-label="Pool gratis kuota per kunci">
    <div class="yr-panel-head">
      <span class="yr-chip" style="background:var(--yr-menu-freepool-soft);color:var(--yr-menu-freepool)">
        <Icon name="data_usage" size={16} />
      </span>
      <h2>Pool Gratis — Kuota per Kunci</h2>
    </div>
    <p class="yr-panel-desc">Combo auto/free · kuota dihitung per akun penyedia, bukan per model.</p>
    {#if quotaError}
      <p class="yr-panel-desc" role="alert">
        {quotaError}
        <button type="button" class="link-btn" onclick={load}>Coba lagi</button>
      </p>
    {:else if quotaVisible.length === 0}
      <p class="yr-panel-desc">
        Belum ada provider free-pool yang terhubung. Hubungkan salah satu provider gratis (mis. AI
        Horde) di menu Providers, lalu katalog akan terisi otomatis.
      </p>
    {:else}
      <p class="yr-panel-desc">
        {quotaVisible.length} model terhubung{quotaExhausted.length > 0
          ? ` · ${quotaExhausted.length} kuota habis (otomatis dilewati routing)`
          : " · semua bisa di-route"}. Batas yang tidak diketahui tampil "—", bukan 0.
      </p>
      <div class="yr-table-wrap">
        <table class="yr-table quota">
          <thead>
            <tr>
              <th>Model</th><th class="num">RPM</th><th class="num">RPD</th>
              <th class="num">TPM</th><th class="num">TPD</th><th>Reset</th><th>Status</th>
            </tr>
          </thead>
          <tbody>
            {#each quotaVisible as r (`${r.provider}/${r.modelId}`)}
              {@const meta = STATUS_META[r.status] || STATUS_META.active}
              <tr>
                <td>
                  <div class="yr-break"><code>{r.provider}/{r.modelId}</code></div>
                  {#if r.observedModelId && r.observedModelId !== r.modelId}
                    <div class="yr-small">teramati sebagai {r.observedModelId}</div>
                  {/if}
                </td>
                <td class="num">{fmtNum(r.used.rpm)} / {fmtNum(r.limits.rpm)}</td>
                <td class="num">{fmtNum(r.used.rpd)} / {fmtNum(r.limits.rpd)}</td>
                <td class="num">{fmtNum(r.used.tpm)} / {fmtNum(r.limits.tpm)}</td>
                <td class="num">{fmtNum(r.used.tpd)} / {fmtNum(r.limits.tpd)}</td>
                <td>{r.exhausted ? fmtReset(r.resetAtMs) : "—"}</td>
                <td>
                  {#if r.exhausted}
                    <span class="yr-tag bad">
                      Habis{r.exhaustedReason && r.exhaustedReason !== "cooldown"
                        ? ` (${r.exhaustedReason.toUpperCase()})`
                        : ""}
                    </span>
                  {:else}
                    <span class="yr-tag {meta.tone}">{meta.label}</span>
                  {/if}
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
      <p class="yr-small" style="margin-top:12px">
        Kuota dicatat dari pemakaian nyata + batas yang dilaporkan provider saat kena 429. Model yang
        kuotanya habis dilewati otomatis dan dipakai lagi setelah jendela reset.
      </p>
    {/if}
  </section>

  <section class="yr-panel" aria-label="Katalog model gratis">
    <div class="yr-panel-head">
      <span class="yr-chip" style="background:var(--yr-menu-freepool-soft);color:var(--yr-menu-freepool)">
        <Icon name="group" size={16} />
      </span>
      <h2>Katalog model gratis</h2>
      <span class="yr-tag">{filtered.length} entri</span>
      <span class="yr-spacer"></span>
      <button type="button" class="yr-btn primary small yr-transition" onclick={openAdd}>
        <Icon name="add" size={14} /> Tambah model
      </button>
    </div>
    <p class="yr-panel-desc">
      Tambah, ubah, hapus entri. Nilai yang diubah di sini tersimpan sebagai override pemilik dan
      tidak ditimpa update otomatis.
    </p>

    {#if editing}
      <form class="edit-form" onsubmit={saveForm}>
        <h3>{editing === "new" ? "Tambah model gratis" : `Ubah ${editing.provider}/${editing.modelId}`}</h3>
        <div class="yr-form-grid" style="margin-top:0">
          <div class="yr-field">
            <label for="fp-provider">Provider</label>
            <input
              id="fp-provider" class="yr-input" type="text" placeholder="mis. aihorde"
              disabled={editing !== "new"} bind:value={form.provider}
            />
          </div>
          <div class="yr-field">
            <label for="fp-model">Model ID</label>
            <input
              id="fp-model" class="yr-input" type="text" placeholder="mis. koboldcpp/Apertus-v1.5-8B"
              disabled={editing !== "new"} bind:value={form.modelId}
            />
          </div>
          <div class="yr-field">
            <label for="fp-display">Nama tampilan</label>
            <input id="fp-display" class="yr-input" type="text" bind:value={form.displayName} />
          </div>
          <div class="yr-field">
            <label for="fp-status">Status</label>
            <select id="fp-status" class="yr-select" bind:value={form.status}>
              <option value="active">Aktif</option>
              <option value="quarantine">Karantina</option>
              <option value="disabled">Nonaktif</option>
            </select>
          </div>
          <div class="yr-field">
            <label for="fp-rpm">RPM (kosong = tidak diketahui)</label>
            <input id="fp-rpm" class="yr-input" type="number" bind:value={form.rpmLimit} />
          </div>
          <div class="yr-field">
            <label for="fp-rpd">RPD</label>
            <input id="fp-rpd" class="yr-input" type="number" bind:value={form.rpdLimit} />
          </div>
          <div class="yr-field">
            <label for="fp-tpm">TPM</label>
            <input id="fp-tpm" class="yr-input" type="number" bind:value={form.tpmLimit} />
          </div>
          <div class="yr-field">
            <label for="fp-tpd">TPD</label>
            <input id="fp-tpd" class="yr-input" type="number" bind:value={form.tpdLimit} />
          </div>
          <div class="yr-field">
            <label for="fp-context">Context window</label>
            <input id="fp-context" class="yr-input" type="number" bind:value={form.contextWindow} />
          </div>
          <div class="yr-field">
            <label for="fp-power">Power 1–10</label>
            <input id="fp-power" class="yr-input" type="number" bind:value={form.power} />
          </div>
        </div>
        <label class="check-row">
          <input type="checkbox" bind:checked={form.routable} />
          Bisa di-route oleh pool (routable)
        </label>
        <div class="yr-form-actions">
          <button type="submit" class="yr-btn primary yr-transition" disabled={saving}>
            {saving ? "Menyimpan…" : "Simpan"}
          </button>
          <button
            type="button" class="yr-btn ghost yr-transition" disabled={saving}
            onclick={() => (editing = null)}
          >
            Batal
          </button>
        </div>
      </form>
    {/if}

    <div class="yr-form-grid">
      <div class="yr-field">
        <label for="fp-search">Cari model</label>
        <div class="yr-search">
          <Icon name="search" size={16} />
          <input id="fp-search" type="search" placeholder="Cari model…" bind:value={query} />
        </div>
      </div>
      <div class="yr-field">
        <label for="fp-provider-filter">Provider</label>
        <select id="fp-provider-filter" class="yr-select" bind:value={providerFilter}>
          <option value="all">Semua provider</option>
          {#each providers as p (p)}
            <option value={p}>{p}</option>
          {/each}
        </select>
      </div>
      <div class="yr-field">
        <label for="fp-status-filter">Status</label>
        <select id="fp-status-filter" class="yr-select" bind:value={statusFilter}>
          <option value="all">Semua status</option>
          <option value="active">Aktif</option>
          <option value="quarantine">Karantina</option>
          <option value="disabled">Nonaktif</option>
          <option value="dead">Mati</option>
        </select>
      </div>
    </div>

    {#if filtered.length === 0}
      <p class="yr-panel-desc">
        Tidak ada entri yang cocok.
        {entries.length === 0 ? 'Katalog kosong — jalankan "Perbarui snapshot".' : ""}
      </p>
    {:else}
      <div class="yr-table-wrap">
        <table class="yr-table catalog">
          <thead>
            <tr>
              <th>Model</th><th>Status</th><th class="num">RPM / RPD</th>
              <th class="num">TPM / TPD</th><th class="num">Konteks</th><th>Sumber</th><th>Aksi</th>
            </tr>
          </thead>
          <tbody>
            {#each filtered.slice(0, 200) as e (`${e.provider}/${e.modelId}`)}
              {@const meta = STATUS_META[e.status] || STATUS_META.active}
              <tr>
                <td>
                  <div class="yr-break"><code>{e.provider}/{e.modelId}</code></div>
                  <div class="yr-small">
                    {e.displayName}{e.observedModelId && e.observedModelId !== e.modelId
                      ? ` · teramati: ${e.observedModelId}`
                      : ""}
                  </div>
                </td>
                <td><span class="yr-tag {meta.tone}">{meta.label}</span></td>
                <td class="num">{fmtNum(e.rpmLimit)} / {fmtNum(e.rpdLimit)}</td>
                <td class="num">{fmtNum(e.tpmLimit)} / {fmtNum(e.tpdLimit)}</td>
                <td class="num">{fmtNum(e.contextWindow)}</td>
                <td>
                  <div class="yr-small">{e.source}</div>
                  <div class="yr-small">{fmtDate(e.fetchedAt)}</div>
                </td>
                <td>
                  <div class="row-actions">
                    <button type="button" class="link-btn" onclick={() => openEdit(e)}>Ubah</button>
                    <button
                      type="button" class="link-btn danger"
                      onclick={() => { confirmDelete = e; deleteError = ""; }}
                    >
                      Hapus
                    </button>
                  </div>
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
      {#if filtered.length > 200}
        <p class="yr-small" style="margin-top:10px">
          Menampilkan 200 dari {filtered.length} entri — persempit dengan filter.
        </p>
      {/if}
    {/if}
  </section>
{/if}

<ConfirmDialog
  open={confirmDelete !== null}
  title="Hapus entri katalog?"
  message={confirmDelete
    ? `${confirmDelete.provider}/${confirmDelete.modelId} akan dihapus. Feed tidak akan menghidupkannya lagi.`
    : ""}
  confirmLabel="Hapus"
  danger
  busy={deleting}
  error={deleteError}
  onConfirm={doDelete}
  onCancel={() => (confirmDelete = null)}
/>

<style>
  code {
    font-size: 12.5px;
    overflow-wrap: anywhere;
  }
  .steps {
    margin: 12px 0 0;
    padding-left: 20px;
    display: flex;
    flex-direction: column;
    gap: 6px;
    font-size: 13.5px;
    color: var(--color-text-muted);
  }
  .steps strong {
    color: var(--color-text-main);
  }
  .example {
    margin: 14px 0 0;
    padding: 12px;
    border-radius: var(--yr-radius-md);
    background: var(--color-surface-2);
    font-size: 12px;
    line-height: 1.55;
    overflow-x: auto;
    max-width: 100%;
  }
  .ok-text {
    color: #15803d;
  }
  .warn-text {
    color: #b45309;
  }
  .bad-text {
    color: var(--color-danger);
  }
  :global(.dark) .ok-text {
    color: #4ade80;
  }
  :global(.dark) .warn-text {
    color: #fbbf24;
  }
  .quota {
    min-width: 640px;
  }
  .catalog {
    min-width: 720px;
  }
  .edit-form {
    margin-top: 16px;
    padding: 14px;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--yr-radius-md);
    background: var(--color-bg);
    min-width: 0;
  }
  .edit-form h3 {
    margin: 0 0 12px;
    font-size: 14px;
    font-weight: 650;
    overflow-wrap: anywhere;
  }
  .check-row {
    display: flex;
    align-items: center;
    gap: 9px;
    margin-top: 14px;
    font-size: 13.5px;
    min-height: 38px;
  }
  .check-row input {
    width: 18px;
    height: 18px;
    flex-shrink: 0;
  }
  .row-actions {
    display: flex;
    gap: 12px;
    white-space: nowrap;
  }
  .link-btn {
    padding: 4px 0;
    font-size: 13px;
    font-weight: 600;
    color: var(--color-brand-600);
    text-decoration: underline;
    min-height: 32px;
  }
  .link-btn.danger {
    color: var(--color-danger);
  }
</style>
