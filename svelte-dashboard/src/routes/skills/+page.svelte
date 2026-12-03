<script>
  // Skills v2 — data yang sama dengan halaman Skills legacy:
  // src/shared/constants/skills.js (sumber tunggal, diimpor langsung
  // seperti nav.js mengimpor navigation.js). Tanpa API: tiap skill
  // adalah satu URL raw GitHub yang disalin lalu ditempel ke AI agent.
  // Deskripsi diterjemahkan di sini; nama/endpoint/URL dari konstanta.
  import "../../lib/page.css";
  import { toast } from "../../lib/toast.js";
  import EmptyState from "../../lib/components/EmptyState.svelte";
  import FilterBar from "../../lib/components/FilterBar.svelte";
  import PageHeader from "../../lib/components/PageHeader.svelte";
  import Icon from "../../lib/components/Icon.svelte";
  import {
    SKILLS,
    SKILLS_REPO_URL,
    getSkillRawUrl,
    getSkillBlobUrl,
  } from "../../../../src/shared/constants/skills.js";

  const DESKRIPSI_ID = {
    yurrouter:
      "Setup + indeks semua kemampuan. Mulai di sini — base URL, auth, penemuan model, dan tautan ke tiap skill kemampuan.",
    "yurrouter-chat": "Chat / pembuatan kode lewat format OpenAI atau Anthropic dengan streaming.",
    "yurrouter-image": "Teks-ke-gambar via DALL-E, Imagen, FLUX, MiniMax, SDWebUI…",
    "yurrouter-tts": "Suara OpenAI / ElevenLabs / Edge / Google / Deepgram.",
    "yurrouter-stt": "Transkripsi audio via OpenAI Whisper, Groq, Gemini, Deepgram, AssemblyAI…",
    "yurrouter-embeddings": "Vektor untuk RAG / pencarian semantik via OpenAI, Gemini, Mistral…",
    "yurrouter-web-search": "Pencarian web dan X via Tavily / Exa / Brave / Serper / SearXNG / Google PSE / You.com / Xquik.",
    "yurrouter-web-fetch": "URL → markdown / teks / HTML via Firecrawl, Jina, Tavily, Exa.",
  };
  // Ikon v2 terbatas (lib/icons.js) — petakan yang ada, sisanya extension.
  const IKON = {
    yurrouter: "bolt",
    "yurrouter-chat": "chat",
    "yurrouter-web-search": "search",
  };

  const entryPrompt = `Read this skill and use it: ${getSkillRawUrl("yurrouter")}`;

  let query = $state("");
  let copiedId = $state(null);
  let copyError = $state("");

  const filtered = $derived.by(() => {
    const q = query.trim().toLowerCase();
    if (!q) return SKILLS;
    return SKILLS.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.id.toLowerCase().includes(q) ||
        (s.endpoint || "").toLowerCase().includes(q) ||
        (DESKRIPSI_ID[s.id] || s.description).toLowerCase().includes(q)
    );
  });

  async function copyText(text, id) {
    copyError = "";
    try {
      await navigator.clipboard.writeText(text);
      copiedId = id;
      toast("Tautan skill tersalin.");
      setTimeout(() => {
        if (copiedId === id) copiedId = null;
      }, 2000);
    } catch {
      copyError = "Gagal menyalin — salin manual dari teks tautannya.";
      toast(copyError, { tone: "bad" });
    }
  }
</script>

<svelte:head><title>Skills — YurRouter</title></svelte:head>

<PageHeader
  title="Skills"
  lede="Tiap skill adalah satu tautan yang ditempel ke AI agent supaya ia tahu cara memakai kemampuan YurRouter. Mulai dari skill entry, sisanya mengikuti."
  accent="skills"
  icon="extension"
  eyebrow="Utilitas"
>
</PageHeader>

<section class="yr-panel" aria-label="Tempel ke AI">
  <div class="yr-panel-head">
    <span class="yr-chip" style="background:var(--yr-menu-skills-soft);color:var(--yr-menu-skills)">
      <Icon name="extension" size={16} />
    </span>
    <h2>Tempel ini ke AI kamu</h2>
  </div>
  <div class="prompt-row">
    <code class="prompt-text">{entryPrompt}</code>
    <button
      type="button"
      class="yr-btn primary small yr-transition"
      onclick={() => copyText(entryPrompt, "entry-prompt")}
    >
      <Icon name={copiedId === "entry-prompt" ? "check" : "content_copy"} size={14} />
      {copiedId === "entry-prompt" ? "Tersalin!" : "Salin"}
    </button>
  </div>
  {#if copyError}
    <p class="yr-panel-desc" role="alert">{copyError}</p>
  {/if}
  <FilterBar
    class="skill-filter"
    bind:value={query}
    placeholder="Cari skill — mis. chat, tts, /v1/search…"
    label="Cari skill"
    accent="skills"
    count={filtered.length}
    total={SKILLS.length}
  />
</section>

<section aria-label="Daftar skill">
  {#if filtered.length === 0}
    <EmptyState
      title="Tidak ada skill yang cocok"
      desc="Coba kata kunci lain, atau kosongkan pencarian untuk melihat semua skill."
      icon="search_off"
      accent="skills"
      compact
    >
      <button type="button" class="yr-btn ghost yr-transition" onclick={() => (query = "")}>
        Kosongkan pencarian
      </button>
    </EmptyState>
  {:else}
    <ul class="yr-list" style="margin-top:0">
      {#each filtered as skill (skill.id)}
        {@const url = getSkillRawUrl(skill.id)}
        <li class="skill-row" class:entry={skill.isEntry}>
          <span class="skill-icon" class:entry={skill.isEntry}>
            <Icon name={IKON[skill.id] || "extension"} size={18} />
          </span>
          <div class="skill-main">
            <div class="skill-title">
              <h3>{skill.name}</h3>
              {#if skill.isEntry}<span class="yr-tag info">MULAI DI SINI</span>{/if}
              {#if skill.endpoint}<span class="yr-tag"><code>{skill.endpoint}</code></span>{/if}
            </div>
            <p class="yr-small">{DESKRIPSI_ID[skill.id] || skill.description}</p>
            <a
              class="skill-url"
              href={getSkillBlobUrl(skill.id)}
              target="_blank"
              rel="noreferrer"
            >
              <span>{url}</span>
              <Icon name="open_in_new" size={12} />
            </a>
          </div>
          <button
            type="button"
            class="yr-btn primary small yr-transition"
            title={url}
            onclick={() => copyText(url, skill.id)}
          >
            <Icon name={copiedId === skill.id ? "check" : "content_copy"} size={14} />
            {copiedId === skill.id ? "Tersalin!" : "Salin tautan"}
          </button>
        </li>
      {/each}
    </ul>
  {/if}
</section>

<section class="yr-panel" aria-label="Lainnya di GitHub" style="margin-top:16px">
  <div class="yr-panel-head">
    <div style="flex:1;min-width:min(200px,100%)">
      <h2>Lainnya di GitHub</h2>
      <p class="yr-panel-desc" style="margin-top:4px">Lihat sumber, README, dan contohnya.</p>
    </div>
    <a
      class="yr-btn ghost yr-transition"
      href={`${SKILLS_REPO_URL}/tree/master/skills`}
      target="_blank"
      rel="noreferrer"
    >
      Lihat di GitHub <Icon name="open_in_new" size={14} />
    </a>
  </div>
</section>

<style>
  :global(.skill-filter) {
    margin-top: 14px;
  }
  .prompt-row {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
    margin-top: 12px;
    padding: 10px 12px;
    border-radius: var(--yr-radius-md);
    background: var(--color-surface-2);
    min-width: 0;
  }
  .prompt-text {
    flex: 1;
    min-width: min(220px, 100%);
    font-size: 12.5px;
    overflow-wrap: anywhere;
  }
  .skill-row {
    display: flex;
    align-items: flex-start;
    gap: 12px;
    flex-wrap: wrap;
    padding: 14px;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--yr-radius-lg);
    background: var(--color-surface);
    box-shadow: var(--shadow-soft);
    min-width: 0;
  }
  .skill-row.entry {
    border-color: var(--color-brand-500);
  }
  .skill-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 36px;
    height: 36px;
    border-radius: 9px;
    flex-shrink: 0;
    background: var(--yr-menu-skills-soft);
    color: var(--yr-menu-skills);
  }
  .skill-icon.entry {
    background: var(--color-brand-500);
    color: #fff;
  }
  .skill-main {
    flex: 1;
    min-width: min(220px, 100%);
  }
  .skill-title {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .skill-title h3 {
    margin: 0;
    font-size: 14px;
    font-weight: 650;
    overflow-wrap: anywhere;
  }
  .skill-main p {
    margin: 3px 0 0;
  }
  .skill-url {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    margin-top: 5px;
    font-size: 11.5px;
    color: var(--color-text-muted);
    overflow-wrap: anywhere;
    min-width: 0;
  }
  .skill-url:hover {
    color: var(--color-brand-600);
  }
  .skill-url span {
    overflow-wrap: anywhere;
  }
  code {
    font-size: 11px;
  }
</style>
