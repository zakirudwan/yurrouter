<script>
  // Evals v2 — API yang sama dengan dashboard/evals/EvalsPageClient.js
  // legacy: GET /api/yur/evals, POST /api/yur/evals/run, config lewat
  // PUT /api/yur/routing/config. Pemilih model bersama
  // (ModelPicker, port ModelSelectModal legacy; grup Combo
  // disembunyikan karena eval butuh provider/model). Preselect
  // meniru legacy: model eval terakhir bila masih tersedia, kalau
  // tidak model pertama; pilihan manual tidak pernah ditimpa.
  // Eval hanya manual, tanpa jadwal otomatis.
  import { onMount } from "svelte";
  import "../../lib/page.css";
  import Icon from "../../lib/components/Icon.svelte";
  import { updateRoutingConfig } from "../../lib/api.js";
  import ModelPicker from "../../lib/components/ModelPicker.svelte";
  import { loadModelPickerData } from "../../lib/modelPicker.js";
  import { freeNoAuthCatalogEntries } from "../../lib/freeNoAuth.js";
  import {
    mergeModelValues,
    nextEvalPreselect,
  } from "../../../../src/lib/yur/evalDefaultModel.js";
  import { fmtTime } from "../../lib/format.js";

  const VERDICT = {
    baik: { tone: "ok", label: "BAIK" },
    cukup: { tone: "warn", label: "CUKUP" },
    kurang: { tone: "bad", label: "KURANG" },
    gagal: { tone: "bad", label: "GAGAL" },
  };

  let modelValue = $state("");
  let autoApplied = $state(null);
  let results = $state([]);
  let availableModels = $state([]);
  let config = $state({ evalEnabled: false, evalBudgetTokens: 2000, evalMaxQuestions: 6 });
  let loading = $state(true);
  let running = $state(false);
  let saving = $state(false);
  let error = $state("");
  let notice = $state("");
  let expandedId = $state(null);
  let aliasToId = $state({});

  const parsed = $derived.by(() => {
    const raw = modelValue.trim();
    const i = raw.indexOf("/");
    return i > 0
      ? { provider: raw.slice(0, i), model: raw.slice(i + 1) }
      : { provider: null, model: raw };
  });
  const estimatedTokens = $derived((config.evalMaxQuestions || 6) * 120);
  const trends = $derived.by(() => {
    const byModel = new Map();
    for (const r of results) {
      const key = `${r.provider}/${r.model}`;
      if (!byModel.has(key)) byModel.set(key, []);
      byModel.get(key).push(r);
    }
    return [...byModel.entries()].map(([key, rows]) => ({
      key,
      rows: [...rows]
        .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))
        .slice(-8),
    }));
  });

  function correctOf(row) {
    const details = row?.tests?.[0]?.details;
    if (!Array.isArray(details)) return null;
    return {
      correct: details.filter((d) => d.correct).length,
      answered: details.filter(
        (d) => d.answer && !String(d.answer).startsWith("(probe gagal")
      ).length,
      total: details.length,
    };
  }

  async function req(path, options = {}) {
    let res;
    try {
      res = await fetch(path, { cache: "no-store", ...options });
    } catch {
      throw new Error("Tidak bisa menjangkau server. Periksa koneksi lalu coba lagi.");
    }
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(data?.error || `Permintaan gagal (${res.status})`);
    return data;
  }

  async function refresh() {
    try {
      const data = await req("/api/yur/evals");
      results = data.results || [];
      if (data.config) config = { ...config, ...data.config };
    } catch (e) {
      error = e.message || "Gagal memuat hasil eval.";
    } finally {
      loading = false;
    }
  }

  // Daftar untuk preselect, urutan legacy: model statis per koneksi
  // aktif (urutan koneksi), lalu model statis provider free no-auth
  // (opencode, devin-cli, pollinations — tanpa baris koneksi, pola
  // noAuth+deactivated lib/freeNoAuth.js), lalu katalog live
  // digabung. Sumbernya data pemilih bersama (cache yang sama dengan
  // modal), jadi tidak ada fetch live ke semua koneksi seperti versi
  // datalist lama — live hanya provider katalog-live legacy.
  async function loadAvailableModels() {
    try {
      const data = await loadModelPickerData();
      const catalogById = new Map(
        (data.catalog || []).filter((p) => p?.id).map((p) => [p.id, p])
      );
      aliasToId = Object.fromEntries(
        (data.catalog || [])
          .filter((p) => p?.id)
          .flatMap((p) => [[p.id, p.id], ...(p.alias ? [[p.alias, p.id]] : [])])
      );
      const staticByKey = new Map();
      for (const row of data.staticModels || []) {
        if (!row?.provider || !row?.model) continue;
        if (row.kind && row.kind !== "llm") continue;
        if (!staticByKey.has(row.provider)) staticByKey.set(row.provider, []);
        staticByKey.get(row.provider).push(row.model);
      }
      const connections = (data.connections || []).filter(
        (c) => c?.isActive !== false
      );
      const staticValues = [];
      const seen = new Set();
      const push = (v) => {
        if (v && !seen.has(v)) {
          seen.add(v);
          staticValues.push(v);
        }
      };
      for (const conn of connections) {
        const providerId = conn.provider || conn.id;
        const entry = catalogById.get(providerId);
        const alias = entry?.alias || providerId;
        const ids = new Set([
          ...(staticByKey.get(providerId) || []),
          ...(staticByKey.get(alias) || []),
        ]);
        for (const id of ids) push(`${alias}/${id}`);
      }
      // Free no-auth sesudah koneksi aktif: preselect lama (model
      // koneksi pertama) tidak berubah, tapi tanpa koneksi pun ada
      // yang bisa di-preselect. push() mendupe yang sudah terhubung.
      for (const entry of freeNoAuthCatalogEntries(data.catalog, data.connections)) {
        const alias = entry.alias || entry.id;
        const ids = new Set([
          ...(staticByKey.get(entry.id) || []),
          ...(staticByKey.get(alias) || []),
        ]);
        for (const id of ids) push(`${alias}/${id}`);
      }
      const liveLists = Object.entries(data.liveModelsByProvider || {}).map(
        ([providerId, models]) => {
          const alias = catalogById.get(providerId)?.alias || providerId;
          return (models || []).map((m) => (m?.id ? `${alias}/${m.id}` : null));
        }
      );
      availableModels = mergeModelValues(staticValues, liveLists);
    } catch {
      /* gagal = non-fatal, pemilih tetap bisa isi manual */
    }
  }

  // Preselect saat daftar + riwayat siap; nilai otomatis boleh
  // ditingkatkan, pilihan manual tidak pernah ditimpa (helper legacy).
  $effect(() => {
    const last = results[0]
      ? { provider: results[0].provider, model: results[0].model }
      : null;
    const next = nextEvalPreselect({
      modelValue,
      autoAppliedValue: autoApplied,
      availableModels,
      lastEval: last,
      resolveProviderId: (p) => aliasToId[p] || p,
    });
    if (next) {
      autoApplied = next;
      modelValue = next;
    }
  });

  async function saveConfig(patch) {
    saving = true;
    error = "";
    notice = "";
    try {
      await updateRoutingConfig(patch);
      config = { ...config, ...patch };
      notice = "Config eval disimpan.";
    } catch (e) {
      error = e.message || "Gagal menyimpan config.";
    } finally {
      saving = false;
    }
  }

  async function runEval() {
    if (!parsed.provider || !parsed.model) {
      error = "Pilih model dulu (format provider/model).";
      return;
    }
    running = true;
    error = "";
    notice = "";
    try {
      const data = await req("/api/yur/evals/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: parsed.provider,
          model: parsed.model,
          maxQuestions: config.evalMaxQuestions,
        }),
      });
      const r = data.result || {};
      notice = `Eval selesai: ${parsed.provider}/${parsed.model} — skor ${r.score ?? "—"} (benar ${r.correct ?? "?"}/${r.total ?? "?"} soal, terjawab ${r.answered ?? "?"}/${r.total ?? "?"}), ${r.tokensUsed ?? "?"} token dipakai.`;
      await refresh();
    } catch (e) {
      error = e.message || "Gagal menjalankan eval.";
    } finally {
      running = false;
    }
  }

  onMount(() => {
    refresh();
    loadAvailableModels();
  });
</script>

<svelte:head><title>Evals — YurRouter</title></svelte:head>

<header class="yr-page-head">
  <div>
    <h1 class="yr-title">Evals — Penilaian Kualitas Model</h1>
    <p class="yr-lede">
      Satu eval menjalankan {config.evalMaxQuestions} soal mini-benchmark (rotasi dari pool 18 soal)
      terhadap satu model dan menilai jawabannya secara deterministik — tanpa model judge.
      Eval hanya manual; tidak ada jadwal otomatis. Hasil tersimpan bersama riwayat Scan (kind 'eval').
    </p>
  </div>
  <div class="yr-head-actions">
    <button type="button" class="yr-btn ghost yr-transition" disabled={loading} onclick={refresh}>
      <Icon name="refresh" size={15} /> Muat ulang
    </button>
    <a class="yr-btn ghost yr-transition" href="/dashboard/evals">Dashboard lama</a>
  </div>
</header>

{#if error}
  <div class="yr-notice error" role="alert"><Icon name="error" size={16} /><p>{error}</p></div>
{/if}
{#if notice}
  <div class="yr-notice ok" role="status"><Icon name="check_circle" size={16} /><p>{notice}</p></div>
{/if}

<section class="yr-panel" aria-label="Model dan anggaran">
  <div class="yr-panel-head">
    <span class="yr-chip" aria-hidden="true"><Icon name="assessment" size={16} /></span>
    <h2>Model &amp; Anggaran</h2>
  </div>
  <div class="yr-form-grid">
    <div class="yr-field">
      <ModelPicker
        field
        label="Model yang dievaluasi"
        title="Pilih Model Eval"
        value={modelValue}
        showCombos={false}
        onChange={(v) => (modelValue = v)}
      />
      {#if availableModels.length}
        <span class="yr-hint">{availableModels.length} model tersedia (koneksi aktif + free tanpa auth).</span>
      {/if}
    </div>
    <div class="yr-field">
      <label for="eval-budget">Anggaran token per run</label>
      <input
        id="eval-budget"
        class="yr-input"
        type="number"
        min="120"
        bind:value={config.evalBudgetTokens}
        onblur={() => saveConfig({ evalBudgetTokens: Number(config.evalBudgetTokens) || 2000 })}
      />
    </div>
    <div class="yr-field">
      <label for="eval-questions">Jumlah soal per eval (maks 18)</label>
      <input
        id="eval-questions"
        class="yr-input"
        type="number"
        min="1"
        max="18"
        bind:value={config.evalMaxQuestions}
        onblur={() =>
          saveConfig({
            evalMaxQuestions: Math.max(1, Math.min(18, Number(config.evalMaxQuestions) || 6)),
          })}
      />
    </div>
  </div>

  <div class="yr-toggle-row">
    <div class="yr-toggle-text">
      <div class="yr-toggle-title">Eval diaktifkan</div>
      <div class="yr-toggle-desc">Tanpa ini tombol Jalankan menolak — pengaman kuota.</div>
    </div>
    <button
      type="button"
      class="yr-switch"
      role="switch"
      aria-checked={!!config.evalEnabled}
      aria-label="Eval diaktifkan"
      disabled={saving}
      onclick={() => saveConfig({ evalEnabled: !config.evalEnabled })}
    ></button>
  </div>

  <p class="yr-muted" style="margin-top:12px">
    Estimasi satu run: ±{estimatedTokens} token ({config.evalMaxQuestions} soal × ±120 token).
    {#if estimatedTokens > config.evalBudgetTokens}
      Melebihi anggaran {config.evalBudgetTokens} token — eval akan menolak berjalan sampai anggaran dinaikkan atau soal dikurangi.
    {:else}
      Dalam anggaran {config.evalBudgetTokens} token.
    {/if}
  </p>

  <div class="yr-form-actions">
    <button
      type="button"
      class="yr-btn primary yr-transition"
      disabled={running || !parsed.provider || !parsed.model || !config.evalEnabled}
      onclick={runEval}
    >
      <Icon name="play_arrow" size={15} />
      {running ? "Eval berjalan…" : "Jalankan eval"}
    </button>
  </div>
  {#if !config.evalEnabled}
    <p class="yr-muted" style="margin-top:10px">
      Nyalakan dulu "Eval diaktifkan" di atas — eval mati secara default supaya kuota tidak terbakar tanpa keputusan pemilik.
    </p>
  {/if}
</section>

<section class="yr-panel" aria-label="Tren per model">
  <div class="yr-panel-head">
    <span class="yr-chip" aria-hidden="true"><Icon name="bar_chart" size={16} /></span>
    <h2>Tren per model (skor dari waktu ke waktu)</h2>
  </div>
  {#if loading}
    <p class="yr-muted" style="margin-top:12px">Memuat…</p>
  {:else if !trends.length}
    <p class="yr-muted" style="margin-top:12px">Belum ada hasil eval.</p>
  {:else}
    {#each trends as t (t.key)}
      <div class="trend">
        <p class="trend-key"><code>{t.key}</code></p>
        {#each t.rows as r (r.id)}
          <div class="trend-row">
            <span class="trend-time">{fmtTime(r.createdAt)}</span>
            <span class="trend-bar" aria-hidden="true" style="width:{Math.max(2, r.score ?? 0)}%"></span>
            <span>{r.score ?? "—"}</span>
            <span class="yr-muted">({r.verdict})</span>
          </div>
        {/each}
      </div>
    {/each}
  {/if}
</section>

<section class="yr-panel" aria-label="Riwayat eval">
  <div class="yr-panel-head">
    <span class="yr-chip" aria-hidden="true"><Icon name="leaderboard" size={16} /></span>
    <h2>Riwayat eval</h2>
  </div>
  {#if loading}
    <p class="yr-muted" style="margin-top:12px">Memuat…</p>
  {:else if !results.length}
    <p class="yr-muted" style="margin-top:12px">Belum ada hasil eval.</p>
  {:else}
    <div class="yr-table-wrap">
      <table class="yr-table eval-table">
        <thead>
          <tr>
            <th>Model</th><th class="num">Skor</th><th>Benar/total</th>
            <th class="num">Latensi</th><th>Tanggal</th><th>Detail</th>
          </tr>
        </thead>
        <tbody>
          {#each results as r (r.id)}
            {@const ct = correctOf(r)}
            {@const v = VERDICT[r.verdict] || { tone: "", label: String(r.verdict || "—").toUpperCase() }}
            {@const details = r?.tests?.[0]?.details || []}
            <tr>
              <td class="yr-break"><code>{r.provider}/{r.model}</code></td>
              <td class="num">{r.score ?? "—"} <span class="yr-tag {v.tone}">{v.label}</span></td>
              <td>{ct ? `${ct.correct}/${ct.total} soal (terjawab ${ct.answered}/${ct.total})` : "—"}</td>
              <td class="num">{r.latencyMs != null ? `${(r.latencyMs / 1000).toFixed(1)} dtk` : "—"}</td>
              <td class="nowrap">{fmtTime(r.createdAt)}</td>
              <td>
                {#if details.length}
                  <button
                    type="button"
                    class="yr-btn ghost small yr-transition"
                    onclick={() => (expandedId = expandedId === r.id ? null : r.id)}
                  >
                    {expandedId === r.id ? "Tutup" : "Lihat soal"}
                  </button>
                {/if}
                {#if expandedId === r.id}
                  <ul class="detail-list">
                    {#each details as d, i (i)}
                      <li>
                        {d.id}: {d.correct ? "benar" : "salah"} — jawab: "{d.answer}" (harap: {d.expected})
                      </li>
                    {/each}
                  </ul>
                {/if}
                {#if r.error}<p class="danger-text small-note">{r.error}</p>{/if}
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}
</section>

<style>
  .trend {
    margin-top: 14px;
  }
  .trend-key {
    margin: 0 0 6px;
    font-size: 13.5px;
    font-weight: 600;
    overflow-wrap: anywhere;
  }
  .trend-row {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
    padding: 2px 0;
    min-width: 0;
  }
  .trend-time {
    width: 150px;
    max-width: 42%;
    flex-shrink: 0;
    color: var(--color-text-muted);
    overflow-wrap: anywhere;
  }
  .trend-bar {
    height: 12px;
    max-width: 200px;
    min-width: 4px;
    border-radius: 4px;
    background: var(--color-brand-500);
    opacity: 0.75;
  }
  .eval-table {
    min-width: 680px;
  }
  .nowrap {
    white-space: nowrap;
  }
  .detail-list {
    margin: 8px 0 0;
    padding-left: 18px;
    font-size: 12px;
    overflow-wrap: anywhere;
  }
  .danger-text {
    color: var(--color-danger);
  }
  .small-note {
    font-size: 12px;
    margin: 6px 0 0;
  }
</style>
