<script>
  // Chat v2 — gabungan dua halaman legacy yang mirip:
  // 1) /dashboard/chat (ChatPageClient): provider -> akun -> model,
  //    temperature/max token, Compare 2-3 model, sesi tersimpan di
  //    server lewat /api/yur/chat (+ /api/yur/chat/compare).
  // 2) /dashboard/basic-chat (BasicChatPageClient): streaming SSE +
  //    lampiran gambar + tombol berhenti lewat
  //    /api/dashboard/chat/completions, draf tersimpan lokal.
  // Mode streaming adalah saklar: mati = jalur chat biasa (sesi server,
  // pin akun), nyala = jalur BasicChat (streaming + gambar; balasan
  // tidak disimpan sebagai sesi server, akun tidak di-pin — sama
  // seperti desain BasicChat legacy).
  //
  // Daftar model: model live per koneksi (GET /api/providers/:id/models)
  // + fallback defaultModel/customModels koneksi + model statis
  // provider free no-auth (opencode, devin-cli, pollinations) dari
  // GET /api/models — mereka tidak punya baris koneksi, jadi tanpa
  // ini halaman kosong/error walau backend menyediakan koneksi
  // virtual noauth. Pola noAuth+deactivated sama dengan pemilih
  // model bersama (lib/modelPicker.js, lib/freeNoAuth.js). Katalog
  // model statis legacy (getModelsByProviderId) TIDAK diimpor:
  // modulnya menarik registry 1,4 MB + alias @/open-sse yang tidak
  // dikenal Vite v2. Model statis provider terhubung yang tidak
  // muncul di katalog live tetap bisa diketik manual di kolom
  // "Model manual".
  import { onMount, tick } from "svelte";
  import "../../lib/page.css";
  import Icon from "../../lib/components/Icon.svelte";
  import ConfirmDialog from "../../lib/components/ConfirmDialog.svelte";
  import { fetchProvidersCatalog, fetchConnectionModels } from "../../lib/api.js";
  import { freeNoAuthCatalogEntries } from "../../lib/freeNoAuth.js";
  import {
    dedupeModels,
    pickDefaultModel,
    resolveStoredChatModel,
  } from "../../../../src/lib/yur/chatDefaultModel.js";
  import {
    filterModelsByConnection,
    resolveProviderDisplayName,
  } from "../../../../src/shared/utils/modelValue.js";
  import {
    isAnthropicCompatibleProvider,
    isOpenAICompatibleProvider,
  } from "../../../../src/shared/constants/providerMeta.js";

  const DRAFT_KEY = "yr-v2-chat.draft";

  let groups = $state([]);
  let catalog = $state([]);
  let loading = $state(true);
  let loadError = $state("");

  let providerId = $state("");
  let connectionId = $state("");
  let modelId = $state("");
  let manualModel = $state("");
  let temperature = $state(0.7);
  let maxTokens = $state(1024);

  let sessions = $state([]);
  let activeSessionId = $state("");
  let messages = $state([]);
  let draft = $state("");
  let attachments = $state([]);
  let sending = $state(false);
  let streamingText = $state("");
  let error = $state("");
  let copiedId = $state("");

  let compareOn = $state(false);
  let compareModels = $state(["", ""]);
  let compareResults = $state(null);
  let streamOn = $state(false);

  let confirmDelete = $state(false);
  let deleting = $state(false);

  let abortController = null;
  let scrollEl = null;
  let fileInput = null;

  const providerGroup = $derived(
    groups.find((g) => g.providerId === providerId) || groups[0] || null
  );
  const modelOptions = $derived(
    filterModelsByConnection(providerGroup?.models || [], connectionId)
  );
  const activeModel = $derived.by(() => {
    const manual = manualModel.trim();
    if (manual) return { id: manual, requestModel: manual, name: manual, providerId };
    const found = modelOptions.find((m) => m.id === modelId);
    if (found) return found;
    if (!modelId) return pickDefaultModel(providerGroup?.providerId, modelOptions);
    return { id: modelId, requestModel: modelId, name: modelId, providerId };
  });
  const allModels = $derived.by(() => {
    const seen = new Set();
    const list = [];
    for (const g of groups) {
      for (const m of g.models) {
        if (seen.has(m.id)) continue;
        seen.add(m.id);
        list.push({ ...m, providerName: g.providerName });
      }
    }
    return list;
  });
  const canSend = $derived(
    !sending && !!activeModel && (draft.trim().length > 0 || attachments.length > 0)
  );

  function createId() {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
    return `chat_${Date.now().toString(36)}_${Math.random().toString(16).slice(2)}`;
  }

  function fmtLatency(ms) {
    if (ms === null || ms === undefined) return "—";
    if (ms < 1000) return `${ms} mdtk`;
    return `${(ms / 1000).toFixed(1)} dtk`;
  }

  function fmtUsd(micro) {
    if (micro === null || micro === undefined) return "—";
    return `$${(micro / 1_000_000).toFixed(4)}`;
  }

  function textValue(value) {
    if (typeof value === "string") return value;
    if (value == null) return "";
    if (Array.isArray(value)) return value.map(textValue).filter(Boolean).join(" ");
    if (typeof value === "object") {
      if (typeof value.message === "string") return value.message;
      if (typeof value.error === "string") return value.error;
      try {
        return JSON.stringify(value);
      } catch {
        return String(value);
      }
    }
    return String(value);
  }

  async function loadGroups() {
    loading = true;
    loadError = "";
    try {
      // Model statis hanya untuk grup free no-auth; gagal memuatnya
      // tidak fatal selama jalur koneksi/live masih bisa dipakai.
      const [data, staticModels] = await Promise.all([
        fetchProvidersCatalog(),
        fetch("/api/models", { cache: "no-store" })
          .then((res) => (res.ok ? res.json() : null))
          .then((d) => (Array.isArray(d?.models) ? d.models : []))
          .catch(() => []),
      ]);
      catalog = data.catalog;
      const allConnections = data.connections;
      const connections = allConnections.filter((c) => c?.isActive !== false);
      const map = new Map();
      for (const conn of connections) {
        const pid = conn.provider || conn.id;
        if (!map.has(pid)) {
          map.set(pid, {
            providerId: pid,
            providerName: resolveProviderDisplayName(catalog, pid, conn.name),
            connections: [],
            models: [],
          });
        }
        const g = map.get(pid);
        g.connections.push(conn);
        // Fallback model dari konfigurasi koneksi sendiri (provider
        // compatible / tanpa katalog live) — pola yang sama dengan
        // halaman detail CLI Tools legacy.
        const fallback = [];
        if (conn.defaultModel) fallback.push(conn.defaultModel);
        for (const m of conn.providerSpecificData?.customModels || []) {
          if (m?.id && !fallback.includes(m.id)) fallback.push(m.id);
        }
        for (const id of fallback) {
          const requestModel = id.includes("/") ? id : `${pid}/${id}`;
          g.models.push({
            id: requestModel,
            requestModel,
            name: id,
            providerId: pid,
            source: "static",
            connectionIds: null,
          });
        }
      }
      // Grup free no-auth: muncul walau 0 koneksi (tanpa error),
      // hilang bila dideaktifkan. Model statis LLM dari /api/models
      // (barisnya dikunci alias registry, mis. "oc"); nilai request
      // "providerId/model" sama dengan grup no-auth Chat legacy
      // (noAuthProviderGroups) supaya binding persona tetap kena.
      // Provider yang juga terhubung tidak diduplikat — model
      // statisnya digabung ke grup koneksi, dedupe di bawah yang
      // menyelesaikan tumpang tindih dengan katalog live.
      for (const entry of freeNoAuthCatalogEntries(catalog, allConnections)) {
        const models = staticModels.filter(
          (row) =>
            row?.model &&
            (row.provider === entry.id || row.provider === entry.alias) &&
            (!row.kind || row.kind === "llm")
        );
        if (models.length === 0) continue;
        if (!map.has(entry.id)) {
          map.set(entry.id, {
            providerId: entry.id,
            providerName: resolveProviderDisplayName(catalog, entry.id, entry.name),
            connections: [],
            models: [],
          });
        }
        const g = map.get(entry.id);
        for (const row of models) {
          const requestModel = `${entry.id}/${row.model}`;
          g.models.push({
            id: requestModel,
            requestModel,
            name: row.name || row.model,
            providerId: entry.id,
            source: "static",
            connectionIds: null,
          });
        }
      }
      const live = await Promise.all(
        connections.map(async (conn) => {
          try {
            const models = await fetchConnectionModels(conn.id);
            const pid = conn.provider || conn.id;
            const compatible =
              isOpenAICompatibleProvider(pid) || isAnthropicCompatibleProvider(pid);
            return {
              conn,
              models: models
                .map((m) => {
                  const rawId = typeof m === "string" ? m : m?.id || m?.name || "";
                  if (!rawId) return null;
                  const requestModel =
                    compatible && !rawId.includes("/") ? `${pid}/${rawId}` : rawId;
                  return {
                    id: requestModel,
                    requestModel,
                    name: typeof m === "string" ? m : m?.name || m?.displayName || rawId,
                    providerId: pid,
                    source: "live",
                    connectionIds: [conn.id],
                  };
                })
                .filter(Boolean),
            };
          } catch {
            return { conn, models: [] };
          }
        })
      );
      for (const { conn, models } of live) {
        const g = map.get(conn.provider || conn.id);
        if (g) g.models.push(...models);
      }
      groups = [...map.values()]
        .map((g) => ({
          ...g,
          models: dedupeModels(g.models).sort((a, b) => a.name.localeCompare(b.name)),
        }))
        .filter((g) => g.models.length > 0)
        .sort((a, b) => a.providerName.localeCompare(b.providerName));
      if (groups.length === 0) {
        // Tanpa koneksi DAN tanpa grup free no-auth yang hidup baru
        // ini error; hanya-free bukan error.
        loadError =
          connections.length === 0
            ? "Belum ada provider terhubung. Tambah dulu di menu Providers."
            : "Provider terhubung, tapi tidak ada model live yang bisa dipakai. Ketik id model manual di bawah.";
        // Tetap tampilkan grup pertama supaya kolom manual bisa dipakai.
        groups = [...map.values()];
      }
      if (!providerId && groups.length > 0) selectProvider(groups[0].providerId, false);
    } catch (e) {
      loadError = e.message || "Gagal memuat provider/model.";
      groups = [];
    } finally {
      loading = false;
    }
  }

  async function loadSessions() {
    try {
      const res = await fetch("/api/yur/chat", { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (res.ok && Array.isArray(data.sessions)) sessions = data.sessions;
    } catch {
      /* daftar sesi gagal = non-fatal, sama seperti legacy */
    }
  }

  function selectProvider(pid, resetModel = true) {
    providerId = pid;
    const g = groups.find((x) => x.providerId === pid);
    connectionId = g?.connections[0]?.id || "";
    if (resetModel) {
      modelId = "";
      manualModel = "";
    }
  }

  function selectConnection(cid) {
    connectionId = cid;
    const options = filterModelsByConnection(providerGroup?.models || [], cid);
    if (modelId && !options.some((m) => m.id === modelId)) modelId = "";
  }

  async function openSession(id) {
    activeSessionId = id;
    compareResults = null;
    error = "";
    try {
      const res = await fetch(`/api/yur/chat?sessionId=${encodeURIComponent(id)}`, {
        cache: "no-store",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.session) throw new Error(data.error || "Sesi tidak ditemukan");
      messages = (data.session.messages || []).map((m, i) => ({
        id: `s${i}`,
        role: m.role,
        content: m.content,
      }));
      if (data.session.provider) selectProvider(data.session.provider, false);
      if (data.session.model) {
        const aliasToId = {};
        for (const entry of catalog) {
          if (entry?.alias) aliasToId[entry.alias] = entry.id;
          if (entry?.id) aliasToId[entry.id] = entry.id;
        }
        const resolved = resolveStoredChatModel(data.session.model, groups, aliasToId);
        if (resolved) {
          selectProvider(resolved.providerId || data.session.provider, false);
          modelId = resolved.id;
        } else {
          modelId = data.session.model;
        }
        manualModel = "";
      }
    } catch (e) {
      error = e.message || "Gagal memuat sesi.";
    }
  }

  function newChat() {
    activeSessionId = "";
    messages = [];
    compareResults = null;
    error = "";
    attachments = [];
  }

  async function deleteSession() {
    if (!activeSessionId) return;
    deleting = true;
    try {
      const res = await fetch(`/api/yur/chat?sessionId=${encodeURIComponent(activeSessionId)}`, {
        method: "DELETE",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Hapus sesi gagal (${res.status})`);
      confirmDelete = false;
      newChat();
      await loadSessions();
    } catch (e) {
      error = e.message || "Gagal menghapus sesi.";
      confirmDelete = false;
    } finally {
      deleting = false;
    }
  }

  function clampParams() {
    return {
      temperature: Math.min(2, Math.max(0, Number(temperature) || 0)),
      max_tokens: Math.min(8192, Math.max(1, Number(maxTokens) || 1024)),
    };
  }

  function buildUserContent(message) {
    const text = textValue(message.content).trim();
    const atts = Array.isArray(message.attachments) ? message.attachments : [];
    if (atts.length === 0) return text;
    const content = [];
    if (text) content.push({ type: "text", text });
    for (const a of atts) {
      if (a?.dataUrl) content.push({ type: "image_url", image_url: { url: a.dataUrl } });
    }
    return content.length > 0 ? content : text;
  }

  function readAssistantText(chunk) {
    if (!chunk || typeof chunk !== "object") return "";
    const choice = chunk.choices?.[0];
    const delta = choice?.delta || {};
    const pieces = [delta.content, choice?.message?.content, chunk.output_text, chunk.text]
      .map(textValue)
      .filter(Boolean);
    return pieces[0] || "";
  }

  async function sendCompare(text) {
    const chosen = [activeModel?.requestModel, ...compareModels].filter(Boolean);
    const unique = [...new Set(chosen)];
    if (unique.length < 2) {
      error = "Compare butuh 2-3 model yang berbeda.";
      return;
    }
    error = "";
    sending = true;
    compareResults = null;
    abortController = new AbortController();
    try {
      const res = await fetch("/api/yur/chat/compare", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          models: unique.slice(0, 3),
          messages: [...messages, { role: "user", content: text }].map((m) => ({
            role: m.role,
            content: textValue(m.content),
          })),
          ...clampParams(),
        }),
        signal: abortController.signal,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Compare gagal (${res.status})`);
      messages = [...messages, { id: createId(), role: "user", content: text }];
      compareResults = data;
      draft = "";
    } catch (e) {
      if (e.name !== "AbortError") error = e.message || "Compare gagal.";
    } finally {
      sending = false;
      abortController = null;
    }
  }

  async function sendNormal(text) {
    error = "";
    sending = true;
    const history = [...messages, { id: createId(), role: "user", content: text }];
    messages = history;
    draft = "";
    abortController = new AbortController();
    try {
      const res = await fetch("/api/yur/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionId: activeSessionId || undefined,
          provider: providerId,
          model: activeModel.requestModel || activeModel.id,
          connectionId: connectionId || undefined,
          messages: history.map((m) => ({ role: m.role, content: textValue(m.content) })),
          ...clampParams(),
        }),
        signal: abortController.signal,
      });
      const data = await res.json().catch(() => ({}));
      if (data.sessionId) activeSessionId = data.sessionId;
      if (!res.ok) throw new Error(data.error || `Chat gagal (${res.status})`);
      messages = [
        ...messages,
        { id: createId(), role: "assistant", content: data.text || "(jawaban kosong)" },
      ];
      loadSessions();
    } catch (e) {
      if (e.name === "AbortError") {
        messages = [
          ...messages,
          { id: createId(), role: "assistant", content: "(dihentikan)" },
        ];
      } else {
        messages = [
          ...messages,
          { id: createId(), role: "assistant", content: `Gagal: ${e.message || "provider error"}` },
        ];
        error = e.message || "Chat gagal.";
      }
      loadSessions();
    } finally {
      sending = false;
      abortController = null;
    }
  }

  async function sendStreaming(text) {
    error = "";
    sending = true;
    streamingText = "";
    const userMessage = {
      id: createId(),
      role: "user",
      content: text,
      attachments: attachments.map((a) => ({ ...a })),
    };
    const assistantId = createId();
    const history = [...messages, userMessage];
    messages = [...history, { id: assistantId, role: "assistant", content: "" }];
    draft = "";
    attachments = [];
    abortController = new AbortController();
    const setAssistant = (content) => {
      messages = messages.map((m) => (m.id === assistantId ? { ...m, content } : m));
    };
    try {
      const res = await fetch("/api/dashboard/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
        body: JSON.stringify({
          model: activeModel.requestModel || activeModel.id,
          messages: history.map((m) => ({
            role: m.role,
            content: m.role === "user" ? buildUserContent(m) : textValue(m.content),
          })),
          stream: true,
          ...clampParams(),
        }),
        signal: abortController.signal,
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(textValue(data.error || data.message || `Permintaan gagal (${res.status})`));
      }
      const reader = res.body?.getReader();
      if (!reader) {
        const data = await res.json().catch(() => ({}));
        setAssistant(
          textValue(data?.choices?.[0]?.message?.content || data?.output_text || "") ||
            "(jawaban kosong)"
        );
        return;
      }
      const decoder = new TextDecoder();
      let buffer = "";
      let assistantText = "";
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || "";
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith("data:")) continue;
          const payload = trimmed.slice(5).trim();
          if (!payload || payload === "[DONE]") continue;
          try {
            const piece = readAssistantText(JSON.parse(payload));
            if (!piece) continue;
            assistantText += piece;
            streamingText = assistantText;
            setAssistant(assistantText);
          } catch {
            /* potongan SSE rusak diabaikan, sama seperti legacy */
          }
        }
      }
      if (!assistantText) setAssistant("(jawaban kosong)");
    } catch (e) {
      if (e.name === "AbortError") {
        setAssistant(streamingText || "(dihentikan)");
      } else {
        setAssistant(streamingText || `Gagal: ${e.message || "provider error"}`);
        error = e.message || "Chat gagal.";
      }
    } finally {
      sending = false;
      streamingText = "";
      abortController = null;
    }
  }

  async function send() {
    const text = draft.trim();
    if (!canSend) return;
    if (!activeModel) {
      error = "Pilih model dulu.";
      return;
    }
    if (compareOn) return sendCompare(text);
    if (streamOn) return sendStreaming(text);
    if (attachments.length > 0) {
      error = "Lampiran gambar hanya bisa dikirim di mode streaming (BasicChat).";
      return;
    }
    return sendNormal(text);
  }

  function stop() {
    abortController?.abort();
  }

  async function attachFiles(event) {
    const files = [...(event.target.files || [])].filter((f) => f.type.startsWith("image/"));
    event.target.value = "";
    for (const file of files) {
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(reader.error || new Error("Gagal membaca berkas"));
        reader.readAsDataURL(file);
      }).catch(() => "");
      if (dataUrl) {
        attachments = [...attachments, { id: createId(), name: file.name, dataUrl }];
      }
    }
    if (files.length > 0) streamOn = true;
  }

  async function copyMessage(message) {
    try {
      await navigator.clipboard.writeText(textValue(message.content));
      copiedId = message.id;
      setTimeout(() => (copiedId = ""), 2000);
    } catch {
      error = "Gagal menyalin pesan.";
    }
  }

  function onDraftInput() {
    try {
      localStorage.setItem(DRAFT_KEY, draft);
    } catch {}
  }

  $effect(() => {
    const count = messages.length;
    const lastLen = textValue(messages[count - 1]?.content).length;
    void count;
    void lastLen;
    tick().then(() => {
      if (scrollEl) scrollEl.scrollTop = scrollEl.scrollHeight;
    });
  });

  onMount(() => {
    try {
      draft = localStorage.getItem(DRAFT_KEY) || "";
    } catch {}
    loadGroups();
    loadSessions();
  });
</script>

<svelte:head><title>Obrolan — YurRouter</title></svelte:head>

<header class="yr-page-head">
  <div>
    <h1 class="yr-title">Obrolan</h1>
    <p class="yr-lede">
      Langkah 1 pilih provider · 2 pilih akun (bila lebih dari satu) · 3 pilih model · 4 ketik
      dan kirim. Jawaban lewat jalur proxy YurRouter yang sama dengan API publik.
    </p>
  </div>
</header>

{#if loadError}
  <div class="yr-notice warn" role="alert">
    <Icon name="warning" size={16} />
    <p>{loadError}</p>
  </div>
{/if}
{#if error}
  <div class="yr-notice error" role="alert">
    <Icon name="warning" size={16} />
    <p>{error}</p>
  </div>
{/if}

<section class="yr-panel" aria-label="Pilihan model">
  <div class="yr-form-grid" style="margin-top:0">
    <div class="yr-field">
      <label for="chat-provider">1 · Penyedia</label>
      <select
        id="chat-provider"
        class="yr-select"
        value={providerGroup?.providerId || ""}
        disabled={loading || groups.length === 0}
        onchange={(e) => selectProvider(e.currentTarget.value)}
      >
        {#if loading}<option value="">Memuat…</option>{/if}
        {#each groups as g (g.providerId)}
          <option value={g.providerId}>{g.providerName} ({g.models.length})</option>
        {/each}
      </select>
    </div>
    {#if (providerGroup?.connections.length || 0) > 1}
      <div class="yr-field">
        <label for="chat-account">2 · Akun</label>
        <select
          id="chat-account"
          class="yr-select"
          value={connectionId}
          disabled={loading}
          onchange={(e) => selectConnection(e.currentTarget.value)}
        >
          {#each providerGroup.connections as conn (conn.id)}
            <option value={conn.id}>{conn.name || conn.id}</option>
          {/each}
        </select>
      </div>
    {/if}
    <div class="yr-field">
      <label for="chat-model">3 · Model</label>
      <select
        id="chat-model"
        class="yr-select"
        value={activeModel?.id || ""}
        disabled={loading || modelOptions.length === 0}
        onchange={(e) => {
          modelId = e.currentTarget.value;
          manualModel = "";
        }}
      >
        {#if loading}<option value="">Memuat…</option>{/if}
        {#each modelOptions as m (m.id)}
          <option value={m.id}>{m.name}{m.source === "live" ? "" : " (konfigurasi)"}</option>
        {/each}
      </select>
      <input
        class="yr-input"
        type="text"
        placeholder="atau ketik id model manual…"
        bind:value={manualModel}
        aria-label="Id model manual"
      />
    </div>
    <div class="yr-field">
      <label for="chat-temp">Temperature</label>
      <input
        id="chat-temp"
        class="yr-input"
        type="number"
        min="0"
        max="2"
        step="0.1"
        bind:value={temperature}
      />
    </div>
    <div class="yr-field">
      <label for="chat-maxtok">Token maks</label>
      <input
        id="chat-maxtok"
        class="yr-input"
        type="number"
        min="1"
        max="8192"
        step="1"
        bind:value={maxTokens}
      />
    </div>
  </div>

  <label class="check-row">
    <input
      type="checkbox"
      checked={compareOn}
      onchange={(e) => {
        compareOn = e.currentTarget.checked;
        if (compareOn) streamOn = false;
        compareResults = null;
      }}
    />
    Bandingkan jawaban (Compare) — satu prompt ke 2-3 model sekaligus
  </label>
  {#if compareOn}
    <div class="yr-form-grid">
      {#each [0, 1] as i (i)}
        <div class="yr-field">
          <label for="chat-compare-{i}">Model pembanding {i + 1}</label>
          <select
            id="chat-compare-{i}"
            class="yr-select"
            value={compareModels[i]}
            onchange={(e) => {
              compareModels = compareModels.map((x, j) =>
                j === i ? e.currentTarget.value : x
              );
            }}
          >
            <option value="">Pilih model pembanding</option>
            {#each allModels as m (m.id)}
              <option value={m.requestModel}>{m.providerName} · {m.name}</option>
            {/each}
          </select>
        </div>
      {/each}
    </div>
  {/if}

  <label class="check-row">
    <input
      type="checkbox"
      checked={streamOn}
      onchange={(e) => {
        streamOn = e.currentTarget.checked;
        if (streamOn) compareOn = false;
      }}
    />
    Mode streaming + gambar (BasicChat) — jawaban mengalir, bisa lampir gambar; tidak disimpan
    sebagai sesi server
  </label>
</section>

<div class="session-row">
  <button type="button" class="yr-btn ghost small yr-transition" onclick={newChat}>
    <Icon name="add" size={15} /> Chat baru
  </button>
  <select
    class="yr-select session-select"
    value={activeSessionId}
    aria-label="Riwayat chat"
    onchange={(e) => (e.currentTarget.value ? openSession(e.currentTarget.value) : newChat())}
  >
    <option value="">Riwayat chat…</option>
    {#each sessions as s (s.id)}
      <option value={s.id}>{s.title || "Percakapan"} ({s.messageCount || 0} pesan)</option>
    {/each}
  </select>
  {#if activeSessionId}
    <button
      type="button"
      class="yr-btn danger-ghost small yr-transition"
      onclick={() => (confirmDelete = true)}
    >
      <Icon name="delete" size={15} /> Hapus sesi
    </button>
  {/if}
  {#if activeModel}
    <span class="yr-tag info">{activeModel.providerId} / {activeModel.name}</span>
  {/if}
</div>

<section class="yr-panel chat-panel" aria-label="Percakapan">
  <div class="chat-scroll" bind:this={scrollEl}>
    {#if messages.length === 0 && !compareResults}
      <div class="chat-empty">
        <Icon name="chat" size={32} />
        <p>Belum ada pesan. Pilih provider dan model di atas, lalu ketik pesanmu.</p>
      </div>
    {/if}
    {#each messages as m (m.id)}
      <div class="bubble-row" class:user={m.role === "user"}>
        <div class="bubble" class:user={m.role === "user"}>
          {#if m.attachments?.length}
            <div class="bubble-images">
              {#each m.attachments as a (a.id)}
                <img src={a.dataUrl} alt={a.name || "Lampiran"} />
              {/each}
            </div>
          {/if}
          <span class="bubble-text">{textValue(m.content) || (sending ? "Mengetik…" : "")}</span>
          {#if m.role === "assistant" && textValue(m.content)}
            <button
              type="button"
              class="copy-btn"
              aria-label="Salin jawaban"
              onclick={() => copyMessage(m)}
            >
              <Icon name={copiedId === m.id ? "check" : "content_copy"} size={14} />
            </button>
          {/if}
        </div>
      </div>
    {/each}
    {#if sending && !streamOn && !compareOn}
      <div class="bubble-row"><div class="bubble yr-muted">Mengetik…</div></div>
    {/if}
    {#if compareResults}
      <div class="compare-block">
        <p class="compare-title">
          Hasil Compare
          <span class="yr-muted">
            estimasi {fmtUsd(compareResults.estimatedMicroUsd)} · aktual
            {fmtUsd(compareResults.actualMicroUsd)}{compareResults.actualHasBound
              ? " (batas atas)"
              : ""} · cap {fmtUsd(compareResults.budgetMicroUsd)}
          </span>
        </p>
        <p class="yr-small">
          Hasil Compare tidak dihitung ke statistik penghematan. Tidak ada pemenang otomatis —
          kamu yang menilai.
        </p>
        <div class="compare-grid">
          {#each compareResults.results as r (r.model)}
            <div class="compare-card">
              <p class="compare-model" title={r.model}>{r.model}</p>
              <p class="yr-small">
                {fmtLatency(r.latencyMs)} ·
                {r.usage
                  ? `${r.usage.prompt_tokens ?? 0} in / ${r.usage.completion_tokens ?? 0} out token`
                  : "token —"} · biaya
                {r.costMicroUsd == null
                  ? "—"
                  : `${fmtUsd(r.costMicroUsd)}${r.costBound ? " (batas atas, harga tak diketahui)" : ""}`}
              </p>
              <div class="bubble-text">
                {r.ok ? r.text || "(jawaban kosong)" : `Gagal: ${r.error || "provider error"}`}
              </div>
            </div>
          {/each}
        </div>
      </div>
    {/if}
  </div>
</section>

{#if attachments.length > 0}
  <div class="attach-row">
    {#each attachments as a (a.id)}
      <span class="attach-chip">
        <img src={a.dataUrl} alt="" />
        <span class="attach-name">{a.name}</span>
        <button
          type="button"
          aria-label="Hapus lampiran {a.name}"
          onclick={() => (attachments = attachments.filter((x) => x.id !== a.id))}
        >
          <Icon name="close" size={14} />
        </button>
      </span>
    {/each}
  </div>
{/if}

<div class="composer">
  <input
    type="file"
    accept="image/*"
    multiple
    hidden
    bind:this={fileInput}
    onchange={attachFiles}
  />
  <button
    type="button"
    class="yr-btn ghost yr-transition"
    aria-label="Lampirkan gambar"
    disabled={sending}
    onclick={() => fileInput?.click()}
  >
    <Icon name="upload_file" size={16} />
  </button>
  <textarea
    class="yr-textarea composer-input"
    rows="2"
    placeholder="4 · Ketik pesanmu… (Enter untuk kirim)"
    bind:value={draft}
    oninput={onDraftInput}
    onkeydown={(e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        send();
      }
    }}
    disabled={sending}
  ></textarea>
  {#if sending}
    <button type="button" class="yr-btn danger-ghost yr-transition" onclick={stop}>
      <Icon name="pause" size={15} /> Berhenti
    </button>
  {:else}
    <button
      type="button"
      class="yr-btn primary yr-transition"
      disabled={!canSend}
      onclick={send}
    >
      Kirim <Icon name="arrow_forward" size={15} />
    </button>
  {/if}
</div>

<ConfirmDialog
  open={confirmDelete}
  title="Hapus sesi chat?"
  message="Sesi ini dan seluruh pesannya dihapus dari server. Tindakan ini tidak bisa dibatalkan."
  confirmLabel="Hapus sesi"
  danger
  busy={deleting}
  onConfirm={deleteSession}
  onCancel={() => (confirmDelete = false)}
/>

<style>
  .check-row {
    display: flex;
    align-items: center;
    gap: 9px;
    min-height: 44px;
    margin-top: 8px;
    font-size: 13.5px;
    cursor: pointer;
  }
  .check-row input {
    width: 20px;
    height: 20px;
    accent-color: #ffa8c5;
    flex-shrink: 0;
  }
  .session-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    margin-bottom: 16px;
  }
  .session-select {
    width: auto;
    flex: 1;
    min-width: min(200px, 100%);
  }
  .chat-panel {
    padding: 0;
    overflow: hidden;
  }
  .chat-scroll {
    display: flex;
    flex-direction: column;
    gap: 12px;
    min-height: 260px;
    max-height: 60vh;
    overflow-y: auto;
    padding: 16px;
    overscroll-behavior: contain;
  }
  .chat-empty {
    margin: auto;
    text-align: center;
    color: var(--color-text-muted);
    font-size: 13.5px;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    padding: 32px 12px;
  }
  .chat-empty p {
    margin: 0;
  }
  .bubble-row {
    display: flex;
    justify-content: flex-start;
  }
  .bubble-row.user {
    justify-content: flex-end;
  }
  .bubble {
    position: relative;
    max-width: 88%;
    border-radius: 16px;
    padding: 10px 14px;
    font-size: 14px;
    line-height: 1.55;
    background: var(--color-surface-2);
    color: var(--color-text-main);
    min-width: 0;
  }
  .bubble.user {
    background: var(--color-brand-500);
    color: #fff;
  }
  .bubble-text {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .bubble-images {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-bottom: 6px;
  }
  .bubble-images img {
    max-width: 180px;
    max-height: 180px;
    border-radius: 10px;
    object-fit: cover;
  }
  .copy-btn {
    display: inline-flex;
    margin-left: 8px;
    padding: 4px;
    border-radius: 6px;
    color: var(--color-text-muted);
    vertical-align: middle;
  }
  .copy-btn:hover {
    background: var(--color-surface-3);
    color: var(--color-text-main);
  }
  .compare-block {
    margin-top: 4px;
  }
  .compare-title {
    margin: 0 0 4px;
    font-weight: 650;
    font-size: 14px;
  }
  .compare-title .yr-muted {
    font-weight: 400;
    margin-left: 6px;
  }
  .compare-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(240px, 100%), 1fr));
    gap: 12px;
    margin-top: 10px;
  }
  .compare-card {
    border: 1px solid rgba(255, 168, 197, 0.45);
    border-radius: var(--yr-radius-md);
    background: var(--color-surface-2);
    padding: 12px;
    min-width: 0;
    font-size: 14px;
    line-height: 1.55;
  }
  .compare-model {
    margin: 0;
    font-weight: 650;
    font-size: 13.5px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .attach-row {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-bottom: 10px;
  }
  .attach-chip {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 5px 8px 5px 5px;
    border-radius: var(--yr-radius-md);
    background: var(--color-surface-2);
    font-size: 12.5px;
    max-width: 100%;
  }
  .attach-chip img {
    width: 30px;
    height: 30px;
    border-radius: 6px;
    object-fit: cover;
  }
  .attach-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 160px;
  }
  .attach-chip button {
    display: inline-flex;
    padding: 4px;
    color: var(--color-text-muted);
  }
  .composer {
    display: flex;
    align-items: flex-end;
    gap: 8px;
  }
  .composer-input {
    flex: 1;
    min-height: 52px;
    resize: none;
  }
</style>
