<script>
  // Scan v2 — API yang sama dengan ScanPageClient legacy:
  // GET/POST /api/yur/scan, GET/POST /api/yur/notifications.
  // Pilihan provider dari katalog+koneksi yang sama; model diisi
  // manual (pemilih model legacy belum pindah). Aksi: liveness,
  // masking, onboarding, banding lintas provider, jadwal berkala,
  // lepas karantina, simpan/bandingkan referensi, tutup notifikasi.
  import { onMount } from "svelte";
  import "../../lib/page.css";
  import EmptyState from "../../lib/components/EmptyState.svelte";
  import PageHeader from "../../lib/components/PageHeader.svelte";
  import Skeleton from "../../lib/components/Skeleton.svelte";
  import Icon from "../../lib/components/Icon.svelte";
  import {
    dismissNotification,
    fetchNotifications,
    fetchProvidersCatalog,
    fetchScan,
    postScanAction,
  } from "../../lib/api.js";
  import { fmtTime } from "../../lib/format.js";

  const VERDICT = {
    asli: { tone: "ok", label: "ASLI" },
    hidup: { tone: "ok", label: "HIDUP" },
    "lolos-ringan": { tone: "info", label: "LOLOS RINGAN — BELUM TERVERIFIKASI" },
    curiga: { tone: "warn", label: "CURIGA" },
    palsu: { tone: "bad", label: "PALSU" },
    dead: { tone: "bad", label: "MATI" },
    mati: { tone: "bad", label: "MATI" },
    rate_limited: { tone: "warn", label: "RATE LIMIT" },
    quota_exhausted: { tone: "warn", label: "KUOTA HABIS" },
    auth_failed: { tone: "bad", label: "AUTH GAGAL" },
    error: { tone: "bad", label: "ERROR" },
    healthy: { tone: "ok", label: "SEHAT" },
    "belum-terverifikasi": { tone: "", label: "BELUM TERVERIFIKASI" },
    "released-owner": { tone: "info", label: "DILEPAS MANUAL" },
  };

  let loading = $state(true);
  let error = $state("");
  let errorStatus = $state(0);
  let notice = $state("");
  let providers = $state([]);
  let providerId = $state("");
  let modelId = $state("");
  let claimedModel = $state("");
  let referenceModel = $state("");
  let running = $state("");
  let lastResult = $state(null);
  let crossResult = $state(null);

  let results = $state([]);
  let health = $state([]);
  let quarantine = $state([]);
  let schedules = $state([]);
  let latency = $state([]);
  let references = $state([]);
  let masking = $state([]);
  let sampling = $state(null);
  let notifications = $state([]);
  let unreadCount = $state(0);

  const target = $derived.by(() => {
    const raw = modelId.trim();
    if (!raw) return null;
    const i = raw.indexOf("/");
    return i > 0
      ? { provider: raw.slice(0, i), model: raw.slice(i + 1) }
      : { provider: providerId, model: raw };
  });

  function verdictMeta(v) {
    return VERDICT[v] || { tone: "", label: String(v || "—").toUpperCase() };
  }

  async function refresh() {
    const [scanData, notifData] = await Promise.all([
      fetchScan().catch(() => null),
      fetchNotifications().catch(() => null),
    ]);
    if (scanData) {
      results = scanData.results || [];
      health = scanData.health || [];
      quarantine = scanData.quarantine || [];
      schedules = scanData.schedules || [];
      latency = scanData.latency || [];
      references = scanData.references || [];
      masking = scanData.masking || [];
      sampling = scanData.sampling || null;
    }
    if (notifData) {
      notifications = notifData.notifications || [];
      unreadCount = notifData.unreadCount || 0;
    }
  }

  async function load() {
    loading = true;
    error = "";
    try {
      const [catalogData] = await Promise.all([fetchProvidersCatalog(), refresh()]);
      const connectedIds = new Set(catalogData.connections.map((c) => c.provider));
      providers = catalogData.catalog
        .filter((p) => p?.id && !p.hidden)
        .map((p) => ({ id: p.id, name: p.name || p.id, connected: connectedIds.has(p.id) }))
        .sort((a, b) => Number(b.connected) - Number(a.connected) || a.name.localeCompare(b.name));
      if (!providerId && providers.length) {
        providerId = (providers.find((p) => p.connected) || providers[0]).id;
      }
    } catch (e) {
      error = e.message || "Gagal memuat scan.";
      errorStatus = e.status || 0;
    } finally {
      loading = false;
    }
  }

  async function runScan(action, overrideTarget = null) {
    const t = overrideTarget || target;
    if (!t?.provider || !t?.model) {
      error = "Pilih provider dan isi model dulu.";
      return;
    }
    running = action;
    error = "";
    notice = "";
    try {
      const data = await postScanAction({
        action,
        provider: t.provider,
        model: t.model,
        claimedModel: claimedModel.trim() || undefined,
      });
      if (action === "onboarding") {
        lastResult = data.scan || null;
        notice = data.releaseNote || "";
      } else if (action === "masking") {
        lastResult = data.final || data.light || null;
        if (data.escalated) notice = "Tes Ringan CURIGA — otomatis lanjut ke Tes Komplek.";
      } else {
        lastResult = data.result || null;
      }
      await refresh();
    } catch (e) {
      error = e.message || "Scan gagal.";
    } finally {
      running = "";
    }
  }

  async function postAction(payload, label) {
    running = label;
    error = "";
    notice = "";
    try {
      const data = await postScanAction(payload);
      notice = data.note || data.message || "";
      if (data.verdict || data.similarity !== undefined) crossResult = data;
      await refresh();
      return data;
    } catch (e) {
      error = e.message || "Aksi gagal.";
      return null;
    } finally {
      running = "";
    }
  }

  async function runCrossProvider() {
    if (!target || !referenceModel.trim()) {
      error = "Isi model dan model referensi (format provider/model).";
      return;
    }
    crossResult = null;
    await postAction(
      {
        action: "cross-provider",
        provider: target.provider,
        model: target.model,
        claimedModel: claimedModel.trim() || undefined,
        referenceModel: referenceModel.trim(),
      },
      "cross-provider"
    );
  }

  async function scanQuarantine(entry) {
    providerId = entry.provider;
    modelId = `${entry.provider}/${entry.modelId}`;
    claimedModel = `${entry.provider}/${entry.modelId}`;
    await runScan("onboarding", { provider: entry.provider, model: entry.modelId });
  }

  async function dismiss(id) {
    try {
      await dismissNotification(id);
      await refresh();
    } catch {
      /* tutup notifikasi gagal = non-fatal, sama seperti legacy */
    }
  }

  onMount(load);
</script>

<svelte:head><title>Scan — YurRouter</title></svelte:head>

<PageHeader
  title="Scan"
  lede="Pilih provider dan model, lalu scan. Liveness memakai probe beneran (1 token). Masking memakai Tes Ringan lalu Tes Komplek bila curiga. Skor dan bukti ditampilkan — tidak pernah ada klaim 100%."
  accent="scan"
  icon="document_scanner"
  eyebrow="Penemuan"
>
  {#snippet actions()}
    <button type="button" class="yr-btn ghost yr-transition" disabled={loading} onclick={load}>
      <Icon name="refresh" size={15} /> Muat ulang
    </button>
  {/snippet}
</PageHeader>

{#if loading && providers.length === 0}
  <Skeleton label="Memuat scan" />
{:else if error && providers.length === 0 && errorStatus === 401}
  <EmptyState title={error} tone="error" icon="lock" accent="scan">
    <a class="yr-btn primary yr-transition" href="/login">Masuk lagi</a>
  </EmptyState>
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

  <section class="yr-panel" aria-label="Jalankan scan">
    <div class="yr-panel-head">
      <span class="yr-chip" style="background:var(--yr-menu-scan-soft);color:var(--yr-menu-scan)">
        <Icon name="document_scanner" size={16} />
      </span>
      <h2>Jalankan scan</h2>
    </div>
    <div class="yr-form-grid">
      <div class="yr-field">
        <label for="scan-provider">Provider</label>
        <select id="scan-provider" class="yr-select" bind:value={providerId}>
          {#each providers as provider (provider.id)}
            <option value={provider.id}>{provider.name}{provider.connected ? " (terhubung)" : ""}</option>
          {/each}
        </select>
      </div>
      <div class="yr-field">
        <label for="scan-model">Model</label>
        <input
          id="scan-model"
          class="yr-input mono"
          type="text"
          placeholder="mis. gemini-2.5-flash atau ag/gemini-2.5-flash"
          bind:value={modelId}
          autocomplete="off"
        />
        <span class="yr-hint">Boleh format provider/model untuk menimpa pilihan provider.</span>
      </div>
      <div class="yr-field">
        <label for="scan-claimed">Model yang diklaim (tes masking)</label>
        <input
          id="scan-claimed"
          class="yr-input mono"
          type="text"
          placeholder="mis. claude-opus-4"
          bind:value={claimedModel}
          autocomplete="off"
        />
        <span class="yr-hint">Isi nama sesuai klaim provider. Bila model kecil dilabeli model besar, isi klaim besarnya.</span>
      </div>
      <div class="yr-field">
        <label for="scan-reference">Model referensi terpercaya</label>
        <input
          id="scan-reference"
          class="yr-input mono"
          type="text"
          placeholder="mis. ag/gemini-2.5-flash"
          bind:value={referenceModel}
          autocomplete="off"
        />
        <span class="yr-hint">Untuk banding lintas provider: prompt yang sama dikirim ke dua model.</span>
      </div>
    </div>
    <div class="yr-form-actions">
      <button type="button" class="yr-btn primary yr-transition" disabled={!!running || !target} onclick={() => runScan("liveness")}>
        {running === "liveness" ? "Mengecek…" : "Cek Liveness"}
      </button>
      <button type="button" class="yr-btn ghost yr-transition" disabled={!!running || !target} onclick={() => runScan("masking")}>
        {running === "masking" ? "Menguji…" : "Tes Masking (ringan → komplek bila curiga)"}
      </button>
      <button type="button" class="yr-btn ghost yr-transition" disabled={!!running || !target} onclick={() => runScan("onboarding")}>
        {running === "onboarding" ? "Menscan…" : "Scan Onboarding"}
      </button>
      <button
        type="button"
        class="yr-btn ghost yr-transition"
        disabled={!!running || !target || !referenceModel.trim()}
        onclick={runCrossProvider}
      >
        {running === "cross-provider" ? "Membandingkan…" : "Bandingkan lintas provider"}
      </button>
    </div>
    {#if crossResult}
      <div class="result-box">
        <p>
          <strong>Perbandingan lintas provider:</strong>
          <span class="yr-tag {verdictMeta(crossResult.verdict).tone}">{verdictMeta(crossResult.verdict).label}</span>
          kemiripan {crossResult.similarity ?? "—"}
        </p>
        {#each crossResult.details || [] as detail, i (i)}
          <p class="yr-muted">Soal: {String(detail.question || "").slice(0, 60)}… — kemiripan {detail.similarity ?? "—"}</p>
        {/each}
        <p class="yr-small">Selisih besar = sinyal curiga, bukan bukti palsu. {crossResult.note || ""}</p>
      </div>
    {/if}
  </section>

  {#if lastResult}
    {@const meta = verdictMeta(lastResult.verdict)}
    <section class="yr-panel" aria-label="Hasil scan terakhir">
      <div class="yr-panel-head">
        <h2>Hasil scan terakhir</h2>
        <span class="yr-tag {meta.tone}">{meta.label}</span>
        {#if typeof lastResult.score === "number"}<span class="yr-tag">Skor {lastResult.score}/100</span>{/if}
        <span class="yr-small">
          {lastResult.provider}/{lastResult.model} · {lastResult.kind} · {fmtTime(lastResult.createdAt)}
          {#if lastResult.latencyMs} · {lastResult.latencyMs} ms{/if}
        </span>
      </div>
      {#if lastResult.error}<p class="yr-panel-desc error-text">{lastResult.error}</p>{/if}
      {#if lastResult.tests?.length}
        <div class="yr-list">
          {#each lastResult.tests as test, i (i)}
            <div class="yr-list-row test-row">
              <div class="yr-list-main">
                <strong>{test.name}</strong>
                <span class="yr-small">
                  {#if typeof test.score === "number"}skor {test.score} · {/if}bobot {test.weight}%{test.strong ? " · tes kuat" : ""}
                </span>
                <span class="yr-muted evidence">{test.evidence || ""}</span>
              </div>
              {#if test.result === "pass"}
                <span class="yr-tag ok">Lolos</span>
              {:else if test.result === "fail"}
                <span class="yr-tag bad">Gagal</span>
              {:else}
                <span class="yr-tag">Tidak dapat disimpulkan</span>
              {/if}
            </div>
          {/each}
        </div>
      {/if}
      <p class="yr-small footnote">
        Tes Ringan tidak pernah berlabel ASLI — hanya “lolos ringan, belum terverifikasi”.
        Verdict PALSU mensyaratkan minimal 2 tes kuat gagal.
      </p>
      {#if lastResult.verdict === "asli"}
        <div class="yr-form-actions">
          <button
            type="button"
            class="yr-btn ghost small yr-transition"
            disabled={!!running}
            onclick={() =>
              postAction(
                { action: "save-reference", provider: lastResult.provider, model: lastResult.model },
                "save-reference"
              )}
          >
            Simpan hasil ASLI ini sebagai referensi
          </button>
        </div>
      {/if}
    </section>
  {/if}

  <section class="yr-panel" aria-label="Notifikasi kesehatan">
    <div class="yr-panel-head">
      <h2>Notifikasi</h2>
      {#if unreadCount > 0}
        <span class="yr-tag bad">{unreadCount} aktif</span>
      {:else}
        <span class="yr-tag ok">Tidak ada yang aktif</span>
      {/if}
    </div>
    {#if notifications.length === 0}
      <p class="yr-panel-desc">
        Belum ada notifikasi. Bila model mati, kena rate limit, kuota habis, atau auth gagal
        3x berturut-turut, pemberitahuannya muncul di sini dan model itu dilewati routing.
      </p>
    {:else}
      <ul class="yr-list">
        {#each notifications.slice(0, 20) as notif (notif.id)}
          <li class="yr-list-row">
            <div class="yr-list-main">
              <strong>{notif.title}</strong>
              {#if notif.status === "active"}
                <span class="yr-tag bad">Aktif</span>
              {:else if notif.status === "recovered"}
                <span class="yr-tag ok">Pulih</span>
              {:else}
                <span class="yr-tag">Ditutup</span>
              {/if}
              <span class="yr-muted evidence">{notif.message}</span>
              <span class="yr-small">
                {fmtTime(notif.createdAt)}{#if notif.resolvedAt} · selesai {fmtTime(notif.resolvedAt)}{/if}
              </span>
            </div>
            {#if notif.status === "active"}
              <button type="button" class="yr-btn ghost small yr-transition" onclick={() => dismiss(notif.id)}>Tutup</button>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
  </section>

  <section class="yr-panel" aria-label="Kesehatan model">
    <div class="yr-panel-head"><h2>Kesehatan model</h2></div>
    {#if health.length === 0}
      <p class="yr-panel-desc">Belum ada data kesehatan. Jalankan Cek Liveness atau kirim chat — status tiap model tercatat di sini.</p>
    {:else}
      <div class="yr-table-wrap">
        <table class="yr-table wide-table">
          <thead>
            <tr><th>Model</th><th>Status</th><th class="num">Gagal beruntun</th><th>Error terakhir</th><th>Dicek</th></tr>
          </thead>
          <tbody>
            {#each health.slice(0, 30) as row (`${row.provider}/${row.model}`)}
              {@const meta = verdictMeta(row.status)}
              <tr>
                <td><code>{row.provider}/{row.model}</code></td>
                <td><span class="yr-tag {meta.tone}">{meta.label}</span></td>
                <td class="num">{row.consecutiveFailures || 0}</td>
                <td class="yr-muted yr-break">{row.lastError || "—"}</td>
                <td class="yr-muted nowrap">{fmtTime(row.lastCheckedAt)}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  </section>

  <section class="yr-panel" aria-label="Karantina">
    <div class="yr-panel-head"><h2>Karantina — entri baru menunggu scan onboarding</h2></div>
    {#if quarantine.length === 0}
      <p class="yr-panel-desc">Tidak ada entri karantina. Model baru dari feed katalog masuk sini sampai lolos scan onboarding.</p>
    {:else}
      <ul class="yr-list">
        {#each quarantine as entry (`${entry.provider}/${entry.modelId}`)}
          <li class="yr-list-row">
            <div class="yr-list-main">
              <code>{entry.provider}/{entry.modelId}</code>
              <span class="yr-small evidence">sumber {entry.source} · ditemukan {fmtTime(entry.fetchedAt)}</span>
            </div>
            <button type="button" class="yr-btn primary small yr-transition" disabled={!!running} onclick={() => scanQuarantine(entry)}>
              Scan onboarding
            </button>
            <button
              type="button"
              class="yr-btn ghost small yr-transition"
              disabled={!!running}
              onclick={() =>
                postAction(
                  { action: "release-quarantine", provider: entry.provider, model: entry.modelId, reason: "owner-manual-scan-page" },
                  `release-${entry.provider}/${entry.modelId}`
                )}
            >
              Lepas manual
            </button>
          </li>
        {/each}
      </ul>
    {/if}
  </section>

  <section class="yr-panel" aria-label="Jadwal scan berkala">
    <div class="yr-panel-head"><h2>Jadwal scan berkala</h2></div>
    <p class="yr-panel-desc">
      Scan ringan tiap 7 hari, scan penuh tiap 30 hari per model aktif. Scheduler server
      mengecek tiap jam (maks 5 scan per tick).
    </p>
    <div class="yr-form-actions">
      <button type="button" class="yr-btn ghost small yr-transition" disabled={!!running} onclick={() => postAction({ action: "schedule-run" }, "schedule-run")}>
        Jalankan yang jatuh tempo
      </button>
      <button type="button" class="yr-btn ghost small yr-transition" disabled={!!running} onclick={() => postAction({ action: "schedule-seed" }, "schedule-seed")}>
        Seed jadwal model aktif
      </button>
    </div>
    {#if schedules.length === 0}
      <p class="yr-panel-desc">Belum ada jadwal — tekan “Seed jadwal model aktif”.</p>
    {:else}
      <div class="yr-table-wrap">
        <table class="yr-table wide-table">
          <thead>
            <tr><th>Model</th><th>Jenis</th><th>Terakhir</th><th>Berikutnya</th><th>Hasil</th><th>Aksi</th></tr>
          </thead>
          <tbody>
            {#each schedules.slice(0, 30) as schedule (`${schedule.provider}/${schedule.model}/${schedule.kind}`)}
              <tr>
                <td><code>{schedule.provider}/{schedule.model}</code></td>
                <td>{schedule.kind === "full" ? "Penuh (30 hari)" : "Ringan (7 hari)"}</td>
                <td class="yr-muted nowrap">{fmtTime(schedule.lastRunAt)}</td>
                <td class="yr-muted nowrap">{fmtTime(schedule.nextRunAt)}</td>
                <td>
                  {#if schedule.lastVerdict}
                    {@const meta = verdictMeta(schedule.lastVerdict)}
                    <span class="yr-tag {meta.tone}">{meta.label}</span>
                  {:else}—{/if}
                </td>
                <td>
                  <button
                    type="button"
                    class="yr-btn ghost small yr-transition"
                    disabled={!!running}
                    onclick={() =>
                      postAction(
                        {
                          action: "schedule-run-now",
                          provider: schedule.provider,
                          model: schedule.model,
                          claimedModel: schedule.claimedModel,
                          kind: schedule.kind,
                        },
                        `run-now-${schedule.provider}/${schedule.model}/${schedule.kind}`
                      )}
                  >
                    Scan sekarang
                  </button>
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  </section>

  <section class="yr-panel" aria-label="Profil latensi dan sampling">
    <div class="yr-panel-head"><h2>Profil latensi + sampling traffic nyata</h2></div>
    {#if sampling}
      <p class="yr-panel-desc">
        Sampling {sampling.enabled ? "NYALA" : "MATI"} — {Math.round((sampling.rate || 0) * 100)}
        dari 100 request chat nyata diprobe ringan diam-diam. {sampling.total} probe tercatat
        30 hari terakhir{#each Object.entries(sampling.byVerdict || {}) as [verdict, count] (verdict)} · {verdict}: {count}{/each}.
      </p>
    {/if}
    {#if latency.length === 0}
      <p class="yr-panel-desc">Belum ada profil latensi — profil dibuat otomatis saat Tes Komplek jalan.</p>
    {:else}
      <div class="yr-table-wrap">
        <table class="yr-table wide-table">
          <thead>
            <tr><th>Model</th><th class="num">TTFT</th><th class="num">Token/detik</th><th class="num">Sampel</th><th>Drift</th><th>Diukur</th></tr>
          </thead>
          <tbody>
            {#each latency.slice(0, 20) as row (`${row.provider}/${row.model}`)}
              <tr>
                <td><code>{row.provider}/{row.model}</code></td>
                <td class="num">{row.ttftMs ?? "—"} ms</td>
                <td class="num">{row.tokensPerSec ?? "—"}</td>
                <td class="num">{row.samples || 0}</td>
                <td>
                  {#if row.driftFlag}
                    <span class="yr-tag warn">DRIFT — sinyal curiga</span>
                  {:else}
                    <span class="yr-tag ok">Stabil</span>
                  {/if}
                </td>
                <td class="yr-muted nowrap">{fmtTime(row.lastMeasuredAt)}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
    <p class="yr-small footnote">Drift latensi = sinyal curiga, bukan bukti palsu (region/beban ikut memengaruhi).</p>
  </section>

  <section class="yr-panel" aria-label="Sidik jari referensi">
    <div class="yr-panel-head"><h2>Sidik jari referensi (model terverifikasi ASLI)</h2></div>
    {#if references.length === 0}
      <p class="yr-panel-desc">
        Belum ada referensi. Referensi hanya dibuat dari scan ASLI — dipakai untuk perbandingan
        cepat model baru yang mengklaim identitas sama.
      </p>
    {:else}
      <ul class="yr-list">
        {#each references.slice(0, 20) as ref (`${ref.provider}/${ref.model}`)}
          <li class="yr-list-row">
            <div class="yr-list-main">
              <code>{ref.provider}/{ref.model}</code>
              <span class="yr-small">({ref.claimedModel || "—"})</span>
              <span class="yr-small evidence">
                keluarga {ref.family || "—"} · tokenizer Δ {ref.tokenizerDelta ?? "—"} · benchmark
                {ref.benchmarkScore ?? "—"}/100 · diverifikasi {fmtTime(ref.verifiedAt)}
              </span>
            </div>
            <button
              type="button"
              class="yr-btn ghost small yr-transition"
              disabled={!!running}
              onclick={() =>
                postAction(
                  { action: "compare-reference", provider: ref.provider, model: ref.model, claimedModel: ref.claimedModel },
                  `compare-ref-${ref.provider}/${ref.model}`
                )}
            >
              Bandingkan cepat
            </button>
          </li>
        {/each}
      </ul>
    {/if}
    {#if masking.length > 0}
      <h3 class="subhead">Status masking (dipakai routing — PALSU dilewati otomatis)</h3>
      <ul class="yr-list">
        {#each masking.slice(0, 20) as row (`${row.provider}/${row.model}`)}
          {@const meta = verdictMeta(row.verdict)}
          <li class="yr-list-row">
            <span class="yr-list-main"><code>{row.provider}/{row.model}</code></span>
            <span class="yr-tag {meta.tone}">{meta.label}</span>
            {#if row.quarantined}<span class="yr-tag warn">dikarantina</span>{/if}
            <span class="yr-small">{fmtTime(row.lastScanAt)}</span>
          </li>
        {/each}
      </ul>
    {/if}
  </section>

  <section class="yr-panel" aria-label="Riwayat scan">
    <div class="yr-panel-head"><h2>Riwayat scan</h2></div>
    {#if results.length === 0}
      <p class="yr-panel-desc">Belum ada scan.</p>
    {:else}
      <ul class="yr-list">
        {#each results.slice(0, 20) as result (result.id)}
          {@const meta = verdictMeta(result.verdict)}
          <li class="yr-list-row">
            <span class="yr-tag {meta.tone}">{meta.label}</span>
            <span class="yr-list-main"><code>{result.provider}/{result.model}</code></span>
            <span class="yr-small">
              {result.kind}{#if typeof result.score === "number"} · skor {result.score}{/if}
              {#if result.latencyMs} · {result.latencyMs} ms{/if} · {fmtTime(result.createdAt)}
            </span>
          </li>
        {/each}
      </ul>
    {/if}
  </section>
{/if}

<style>
  .result-box {
    margin-top: 14px;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--yr-radius-md);
    background: var(--color-bg);
    padding: 12px 14px;
    min-width: 0;
  }
  .result-box p {
    margin: 0 0 6px;
    overflow-wrap: anywhere;
  }
  .result-box p:last-child {
    margin-bottom: 0;
  }
  .error-text {
    color: var(--color-danger);
  }
  .test-row {
    align-items: flex-start;
  }
  .evidence {
    display: block;
    margin-top: 2px;
    overflow-wrap: anywhere;
  }
  .footnote {
    margin: 14px 0 0;
  }
  .subhead {
    margin: 18px 0 4px;
    font-size: 13px;
    font-weight: 650;
  }
  .wide-table {
    min-width: 620px;
  }
  .nowrap {
    white-space: nowrap;
  }
</style>
