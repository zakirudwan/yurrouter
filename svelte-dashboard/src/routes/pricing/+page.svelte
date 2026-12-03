<script>
  // Pricing v2 — API yang sama dengan legacy
  // src/app/dashboard/settings/pricing/page.js + PricingModal:
  // GET /api/pricing, PATCH /api/pricing (seluruh objek),
  // DELETE /api/pricing (reset ke bawaan, balikan pricing terbaru).
  // Editor modal legacy menjadi panel inline + pencarian supaya
  // nyaman di HP; tarif tetap $ per 1 juta token.
  import { onMount } from "svelte";
  import "../../lib/page.css";
  import FilterBar from "../../lib/components/FilterBar.svelte";
  import PageHeader from "../../lib/components/PageHeader.svelte";
  import Skeleton from "../../lib/components/Skeleton.svelte";
  import Icon from "../../lib/components/Icon.svelte";
  import ConfirmDialog from "../../lib/components/ConfirmDialog.svelte";
  import { fmtNum } from "../../lib/format.js";

  // Helper lokal meniru requestJson di lib/api.js (halaman ini tidak
  // mengubah file bersama).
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
      throw err;
    }
    return data;
  }
  const json = (method, body) => ({
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  const FIELDS = [
    { id: "input", label: "Input" },
    { id: "output", label: "Output" },
    { id: "cached", label: "Cached" },
    { id: "reasoning", label: "Reasoning" },
    { id: "cache_creation", label: "Pembuatan cache" },
  ];

  let pricing = $state(null);
  let snapshot = $state("");
  let loading = $state(true);
  let saving = $state(false);
  let resetting = $state(false);
  let confirmReset = $state(false);
  let error = $state("");
  let errorStatus = $state(0);
  let notice = $state("");
  let query = $state("");

  const providers = $derived(pricing ? Object.keys(pricing).sort() : []);
  const modelCount = $derived(
    providers.reduce((sum, p) => sum + Object.keys(pricing[p] || {}).length, 0)
  );
  const dirty = $derived(pricing !== null && JSON.stringify(pricing) !== snapshot);

  // Provider/model yang cocok dengan pencarian; data utuh tetap
  // dikirim saat simpan (sama seperti modal legacy).
  const visible = $derived.by(() => {
    if (!pricing) return [];
    const q = query.trim().toLowerCase();
    return providers
      .map((provider) => {
        const models = Object.keys(pricing[provider] || {}).sort();
        const matched = !q || provider.toLowerCase().includes(q)
          ? models
          : models.filter((m) => m.toLowerCase().includes(q));
        return { provider, models: matched, total: models.length };
      })
      .filter((entry) => entry.models.length > 0);
  });

  async function load() {
    loading = true;
    error = "";
    notice = "";
    try {
      pricing = await req("/api/pricing");
      snapshot = JSON.stringify(pricing);
    } catch (e) {
      error = e.message || "Gagal memuat pricing.";
      errorStatus = e.status || 0;
    } finally {
      loading = false;
    }
  }

  function setRate(provider, model, field, event) {
    const raw = event.currentTarget.value;
    const value = Number.parseFloat(raw);
    if (!Number.isFinite(value) || value < 0) {
      // Sama seperti legacy: nilai tidak valid diabaikan.
      event.currentTarget.value = pricing[provider][model][field] ?? 0;
      return;
    }
    pricing[provider][model][field] = value;
    notice = "";
  }

  async function save() {
    saving = true;
    error = "";
    notice = "";
    try {
      pricing = await req("/api/pricing", json("PATCH", pricing));
      snapshot = JSON.stringify(pricing);
      notice = "Pricing tersimpan.";
    } catch (e) {
      error = e.message || "Gagal menyimpan pricing.";
    } finally {
      saving = false;
    }
  }

  async function reset() {
    resetting = true;
    error = "";
    notice = "";
    try {
      pricing = await req("/api/pricing", { method: "DELETE" });
      snapshot = JSON.stringify(pricing);
      confirmReset = false;
      notice = "Pricing direset ke tarif bawaan.";
    } catch (e) {
      error = e.message || "Gagal mereset pricing.";
      confirmReset = false;
    } finally {
      resetting = false;
    }
  }

  onMount(load);
</script>

<svelte:head><title>Harga — YurRouter</title></svelte:head>

<PageHeader
  title="Harga"
  lede="Tarif per model untuk hitung biaya pemakaian. Semua tarif dalam dolar per 1 juta token ($/1M token) — tarif input 2,50 berarti $2,50 per 1.000.000 token input."
  accent="pricing"
  icon="payments"
  eyebrow="Pengaturan"
>
  {#snippet actions()}
    <button type="button" class="yr-btn ghost yr-transition" disabled={loading || saving} onclick={load}>
      <Icon name="refresh" size={15} /> Muat ulang
    </button>
    <button
      type="button"
      class="yr-btn primary yr-transition"
      disabled={!dirty || saving || loading}
      onclick={save}
    >
      <Icon name="check" size={15} /> {saving ? "Menyimpan…" : "Simpan perubahan"}
    </button>
  {/snippet}
</PageHeader>

{#if loading && !pricing}
  <Skeleton label="Memuat pricing" />
{:else if error && !pricing}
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
      <Icon name="check_circle" size={16} />
      <p>{notice}</p>
    </div>
  {/if}
  {#if dirty}
    <div class="yr-notice warn" role="status">
      <Icon name="warning" size={16} />
      <p>Ada perubahan tarif yang belum disimpan.</p>
    </div>
  {/if}

  <section class="yr-panel" aria-label="Ringkasan harga">
    <div class="yr-stat-grid" style="margin-top:0">
      <div class="yr-stat">
        <div class="yr-stat-value">{fmtNum(modelCount)}</div>
        <div class="yr-stat-label">model bertarif</div>
      </div>
      <div class="yr-stat">
        <div class="yr-stat-value">{fmtNum(providers.length)}</div>
        <div class="yr-stat-label">provider</div>
      </div>
      <div class="yr-stat">
        <div class="yr-stat-value">{dirty ? "Berubah" : "Aktif"}</div>
        <div class="yr-stat-label">status tarif</div>
      </div>
    </div>
  </section>

  <section class="yr-panel" aria-label="Cara kerja harga">
    <div class="yr-panel-head">
      <span class="yr-chip" style="background:var(--yr-menu-settings-soft);color:var(--yr-menu-settings)">
        <Icon name="payments" size={16} />
      </span>
      <h2>Cara kerja harga</h2>
    </div>
    <div class="info">
      <p>
        <strong>Hitung biaya:</strong> biaya tiap request =
        (token input × tarif input) + (token output × tarif output) +
        (token cached × tarif cached).
      </p>
      <ul>
        <li><strong>Masukan:</strong> token prompt standar.</li>
        <li><strong>Keluaran:</strong> token jawaban/completion.</li>
        <li><strong>Cached:</strong> token input dari cache (biasanya 50% tarif input).</li>
        <li><strong>Reasoning:</strong> token thinking khusus (fallback ke tarif output).</li>
        <li><strong>Pembuatan cache:</strong> token untuk membuat entri cache (fallback ke tarif input).</li>
      </ul>
      <p>
        Tarif bawaan bisa ditimpa per model di bawah. Reset mengembalikan semua tarif ke bawaan.
      </p>
    </div>
  </section>

  <section class="yr-panel" aria-label="Editor tarif">
    <div class="yr-panel-head">
      <h2>Tarif saat ini</h2>
      <span class="yr-spacer"></span>
      <button
        type="button"
        class="yr-btn danger-ghost small yr-transition"
        disabled={saving || resetting}
        onclick={() => (confirmReset = true)}
      >
        Reset ke bawaan
      </button>
    </div>

    <FilterBar
      class="pricing-filter"
      bind:value={query}
      placeholder="Cari provider atau model…"
      label="Cari provider atau model"
      accent="pricing"
      count={visible.length}
      total={providers.length}
    />

    {#if visible.length === 0}
      <p class="yr-panel-desc">
        {query.trim() ? "Tidak ada provider/model yang cocok dengan pencarian." : "Belum ada data pricing."}
      </p>
    {:else}
      {#each visible as entry (entry.provider)}
        <h3 class="provider-head">
          {entry.provider.toUpperCase()}
          <span class="yr-small">
            {entry.models.length === entry.total
              ? `${entry.total} model`
              : `${entry.models.length} dari ${entry.total} model`}
          </span>
        </h3>
        <div class="yr-table-wrap">
          <table class="yr-table">
            <thead>
              <tr>
                <th>Model</th>
                {#each FIELDS as field (field.id)}
                  <th class="num">{field.label}</th>
                {/each}
              </tr>
            </thead>
            <tbody>
              {#each entry.models as model (model)}
                <tr>
                  <td><code>{model}</code></td>
                  {#each FIELDS as field (field.id)}
                    <td class="num">
                      <input
                        class="rate"
                        type="number"
                        step="0.01"
                        min="0"
                        inputmode="decimal"
                        aria-label="{entry.provider} {model} {field.label}"
                        value={pricing[entry.provider][model][field.id] ?? 0}
                        onchange={(e) => setRate(entry.provider, model, field.id, e)}
                      />
                    </td>
                  {/each}
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {/each}
    {/if}

    <div class="yr-form-actions">
      <button
        type="button"
        class="yr-btn primary yr-transition"
        disabled={!dirty || saving}
        onclick={save}
      >
        {saving ? "Menyimpan…" : "Simpan perubahan"}
      </button>
      {#if dirty}
        <button type="button" class="yr-btn ghost yr-transition" disabled={saving} onclick={load}>
          Buang perubahan
        </button>
      {/if}
    </div>
  </section>
{/if}

<ConfirmDialog
  open={confirmReset}
  title="Atur ulang harga ke bawaan?"
  message="Semua tarif kustom dihapus dan diganti tarif bawaan. Tindakan ini tidak bisa dibatalkan."
  confirmLabel="Reset"
  danger
  busy={resetting}
  onConfirm={reset}
  onCancel={() => (confirmReset = false)}
/>

<style>
  .info {
    margin-top: 10px;
    font-size: 13.5px;
    color: var(--color-text-muted);
    min-width: 0;
  }
  .info p {
    margin: 0 0 8px;
    overflow-wrap: anywhere;
  }
  .info ul {
    margin: 0 0 8px;
    padding-left: 18px;
  }
  .info li {
    margin: 2px 0;
  }
  :global(.pricing-filter) {
    margin-top: 14px;
  }
  .provider-head {
    margin: 20px 0 2px;
    font-size: 13px;
    font-weight: 700;
    letter-spacing: 0.02em;
    overflow-wrap: anywhere;
  }
  .provider-head .yr-small {
    font-weight: 500;
    letter-spacing: 0;
  }
  .rate {
    width: 84px;
    padding: 6px 8px;
    border: 1px solid var(--color-border);
    border-radius: 8px;
    background: var(--color-surface);
    color: var(--color-text-main);
    font: inherit;
    font-size: 13px;
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  .rate:focus {
    outline: 2px solid var(--color-brand-500);
    outline-offset: 1px;
    border-color: transparent;
  }
</style>
