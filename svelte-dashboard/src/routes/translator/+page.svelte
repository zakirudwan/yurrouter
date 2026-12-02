<script>
  // Translator Debug v2 — API yang sama persis dengan halaman legacy
  // src/app/(dashboard)/dashboard/translator/page.js:
  // GET /api/translator/load?file=, POST /api/translator/translate
  // (step 1 deteksi meta, 2 -> OpenAI, 3 -> target),
  // POST /api/translator/send (streaming), POST /api/translator/save.
  // Bedanya hanya editor: textarea monospace menggantikan Monaco
  // (Monaco tidak dibawa ke bundle v2) — fungsi inti 7 langkah sama.
  import "../../lib/page.css";
  import Icon from "../../lib/components/Icon.svelte";

  const STEPS = [
    { id: 1, label: "Client Request", file: "1_req_client.json", desc: "Request mentah dari klien" },
    { id: 2, label: "Source Body", file: "2_req_source.json", desc: "Setelah konversi awal" },
    { id: 3, label: "OpenAI Intermediate", file: "3_req_openai.json", desc: "source → openai" },
    { id: 4, label: "Target Request", file: "4_req_target.json", desc: "openai → target + URL + header" },
    { id: 5, label: "Provider Response", file: "5_res_provider.txt", desc: "SSE mentah dari provider" },
    { id: 6, label: "OpenAI Response", file: "6_res_openai.txt", desc: "target → openai (respons)" },
    { id: 7, label: "Client Response", file: "7_res_client.txt", desc: "Respons akhir ke klien" },
  ];

  let contents = $state({});
  let expanded = $state({ 1: true });
  let loading = $state({});
  let meta = $state(null);
  let error = $state("");
  let copiedId = $state(0);

  function setLoad(key, val) {
    loading = { ...loading, [key]: val };
  }
  function setContent(id, val) {
    contents = { ...contents, [id]: val };
  }
  function toggle(id) {
    expanded = { ...expanded, [id]: !expanded[id] };
  }
  function openNext(nextId) {
    const next = {};
    for (const s of STEPS) next[s.id] = false;
    next[nextId] = true;
    expanded = next;
  }

  async function detectMeta(rawContent) {
    try {
      const body = typeof rawContent === "string" ? JSON.parse(rawContent) : rawContent;
      const res = await fetch("/api/translator/translate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ step: 1, body }),
      });
      const data = await res.json().catch(() => ({}));
      if (data.success) meta = data.result;
    } catch {
      /* deteksi meta gagal = abaikan, sama seperti legacy */
    }
  }

  async function handleLoad(stepId) {
    const step = STEPS.find((s) => s.id === stepId);
    setLoad(`load-${stepId}`, true);
    error = "";
    try {
      const res = await fetch(`/api/translator/load?file=${step.file}`, { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (data.success) {
        setContent(stepId, data.content);
        expanded = { ...expanded, [stepId]: true };
        if (stepId === 1) await detectMeta(data.content);
      } else {
        error = data.error || "Berkas tidak ditemukan";
      }
    } catch (e) {
      error = e.message || "Gagal memuat berkas.";
    } finally {
      setLoad(`load-${stepId}`, false);
    }
  }

  function save(file, content) {
    return fetch("/api/translator/save", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ file, content }),
    }).catch(() => {});
  }

  async function handleToOpenAI() {
    setLoad("toOpenAI", true);
    error = "";
    try {
      const raw = contents[1] || "";
      const body = JSON.parse(raw);
      save("1_req_client.json", raw);
      save(
        "2_req_source.json",
        JSON.stringify(
          { timestamp: new Date().toISOString(), headers: {}, body: body.body || body },
          null,
          2
        )
      );
      const res = await fetch("/api/translator/translate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ step: 2, body }),
      });
      const data = await res.json().catch(() => ({}));
      if (!data.success) throw new Error(data.error || "Translasi ke OpenAI gagal");
      setContent(3, JSON.stringify(data.result.body, null, 2));
      openNext(3);
    } catch (e) {
      error = e.message || "Translasi ke OpenAI gagal.";
    } finally {
      setLoad("toOpenAI", false);
    }
  }

  async function handleToTarget() {
    setLoad("toTarget", true);
    error = "";
    try {
      const raw = contents[3] || "";
      const openaiBody = JSON.parse(raw);
      save("3_req_openai.json", raw);
      const res = await fetch("/api/translator/translate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          step: 3,
          body: { ...openaiBody, provider: meta?.provider, model: meta?.model },
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!data.success) throw new Error(data.error || "Translasi ke target gagal");
      const step4Content = { ...data.result, provider: meta?.provider, model: meta?.model };
      setContent(4, JSON.stringify(step4Content, null, 2));
      openNext(4);
    } catch (e) {
      error = e.message || "Translasi ke target gagal.";
    } finally {
      setLoad("toTarget", false);
    }
  }

  async function handleSend() {
    setLoad("send", true);
    error = "";
    try {
      const raw = contents[4] || "";
      const step4 = JSON.parse(raw);
      save("4_req_target.json", raw);
      const provider = step4.provider || meta?.provider;
      const model = step4.model || meta?.model;
      if (!provider || !model) {
        throw new Error("Provider/model belum terdeteksi. Jalankan langkah 1 dulu.");
      }
      const res = await fetch("/api/translator/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider, model, body: step4.body || step4 }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: res.statusText }));
        throw new Error(err.error || "Kirim ke provider gagal");
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let full = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        full += decoder.decode(value, { stream: true });
        setContent(5, full);
      }
      setContent(5, full);
      openNext(5);
      await save("5_res_provider.txt", full);
    } catch (e) {
      error = e.message || "Kirim ke provider gagal.";
    } finally {
      setLoad("send", false);
    }
  }

  function handleFormat(id) {
    try {
      const obj = JSON.parse(contents[id] || "");
      setContent(id, JSON.stringify(obj, null, 2));
    } catch {
      /* bukan JSON, lewati — sama seperti legacy */
    }
  }

  async function handleCopy(id) {
    if (!contents[id]) return;
    try {
      await navigator.clipboard.writeText(contents[id]);
      copiedId = id;
      setTimeout(() => (copiedId = 0), 2000);
    } catch {
      error = "Gagal menyalin isi langkah.";
    }
  }

  const ACTIONS = {
    1: { label: "→ OpenAI", key: "toOpenAI", run: handleToOpenAI },
    3: { label: "→ Target", key: "toTarget", run: handleToTarget },
    4: { label: "Kirim ke provider", key: "send", run: handleSend },
  };
</script>

<svelte:head><title>Translator — YurRouter</title></svelte:head>

<header class="yr-page-head">
  <div>
    <h1 class="yr-title">Translator Debug</h1>
    <p class="yr-lede">Putar ulang alur request — cocok dengan berkas log translator.</p>
  </div>
  {#if meta}
    <div class="meta-row" aria-label="Metadata terdeteksi">
      <span class="yr-tag info">src: {meta.sourceFormat}</span>
      <Icon name="arrow_forward" size={14} />
      <span class="yr-tag warn">dst: {meta.targetFormat}</span>
      <span class="yr-tag ok">provider: {meta.provider}</span>
      <span class="yr-tag">model: {meta.model}</span>
    </div>
  {/if}
</header>

{#if error}
  <div class="yr-notice error" role="alert">
    <Icon name="warning" size={16} />
    <p>{error}</p>
  </div>
{/if}

{#each STEPS as step (step.id)}
  {@const action = ACTIONS[step.id]}
  {@const isExpanded = !!expanded[step.id]}
  {@const content = contents[step.id] || ""}
  <section class="yr-panel step-panel" aria-label="Langkah {step.id}: {step.label}">
    <div class="step-head">
      <button type="button" class="step-toggle" onclick={() => toggle(step.id)} aria-expanded={isExpanded}>
        <span class="chevron" class:open={isExpanded}><Icon name="expand_more" size={18} /></span>
        <span class="step-num">{step.id}</span>
        <span class="step-label">{step.label}</span>
        <code class="step-file">{step.file}</code>
        {#if content}<span class="step-chars">({content.length} karakter)</span>{/if}
      </button>
      {#if !isExpanded}
        <div class="step-head-actions">
          <button
            type="button"
            class="yr-btn ghost small yr-transition"
            disabled={loading[`load-${step.id}`]}
            onclick={() => handleLoad(step.id)}
          >
            {loading[`load-${step.id}`] ? "Memuat…" : "Muat"}
          </button>
          {#if action}
            <button
              type="button"
              class="yr-btn primary small yr-transition"
              disabled={loading[action.key]}
              onclick={action.run}
            >
              {loading[action.key] ? "Proses…" : action.label}
            </button>
          {/if}
        </div>
      {/if}
    </div>
    <p class="yr-small step-desc">{step.desc}</p>

    {#if isExpanded}
      <textarea
        class="yr-textarea code-area"
        rows="14"
        spellcheck="false"
        aria-label="Isi langkah {step.id}: {step.label}"
        value={content}
        oninput={(e) => {
          setContent(step.id, e.currentTarget.value);
          if (step.id === 1) detectMeta(e.currentTarget.value);
        }}
      ></textarea>
      <div class="step-actions">
        <button
          type="button"
          class="yr-btn ghost small yr-transition"
          disabled={loading[`load-${step.id}`]}
          onclick={() => handleLoad(step.id)}
        >
          {loading[`load-${step.id}`] ? "Memuat…" : "Muat dari log"}
        </button>
        <button type="button" class="yr-btn ghost small yr-transition" onclick={() => handleFormat(step.id)}>
          Format JSON
        </button>
        <button type="button" class="yr-btn ghost small yr-transition" onclick={() => handleCopy(step.id)}>
          <Icon name={copiedId === step.id ? "check" : "content_copy"} size={14} />
          {copiedId === step.id ? "Tersalin" : "Salin"}
        </button>
        {#if action}
          <button
            type="button"
            class="yr-btn primary small yr-transition"
            disabled={loading[action.key]}
            onclick={action.run}
          >
            {loading[action.key] ? "Proses…" : action.label}
          </button>
        {/if}
      </div>
    {/if}
  </section>
{/each}

<style>
  .meta-row {
    display: flex;
    align-items: center;
    gap: 7px;
    flex-wrap: wrap;
    color: var(--color-text-muted);
  }
  .step-panel {
    padding: 14px 16px;
    margin-bottom: 12px;
  }
  .step-head {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }
  .step-toggle {
    display: flex;
    align-items: center;
    gap: 8px;
    flex: 1;
    min-width: min(260px, 100%);
    text-align: left;
    padding: 4px 0;
    color: var(--color-text-main);
  }
  .chevron {
    display: inline-flex;
    color: var(--color-text-muted);
    transform: rotate(-90deg);
    transition: transform var(--yr-anim-fast, 150ms) ease;
  }
  .chevron.open {
    transform: rotate(0deg);
  }
  .step-num {
    font-family: ui-monospace, monospace;
    font-size: 12px;
    color: var(--color-text-muted);
    width: 14px;
  }
  .step-label {
    font-weight: 650;
    font-size: 14px;
  }
  .step-file {
    font-size: 12px;
    color: var(--color-text-muted);
    overflow-wrap: anywhere;
  }
  .step-chars {
    font-size: 12px;
    color: #15803d;
    white-space: nowrap;
  }
  :global(.dark) .step-chars {
    color: #4ade80;
  }
  .step-desc {
    margin: 2px 0 0 40px;
  }
  .step-head-actions,
  .step-actions {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }
  .step-actions {
    margin-top: 10px;
  }
  .code-area {
    margin-top: 12px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 12px;
    line-height: 1.55;
    min-height: 280px;
    background: var(--color-bg);
    white-space: pre;
    overflow-x: auto;
  }
</style>
