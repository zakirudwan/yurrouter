<script>
  // Editor Monaco v2 — padanan <Editor> legacy translator
  // (src/app/(dashboard)/dashboard/translator/page.js): tinggi 400px,
  // tema vs-dark, bahasa json/plaintext, opsi persis EDITOR_OPTIONS
  // legacy. Monaco di-lazy-load dari CDN pin yang sama (lib/monaco.js)
  // hanya saat editor dipasang; bila CDN tak terjangkau (mis. offline),
  // jatuh ke textarea monospace supaya langkah tetap bisa diedit.
  import { onDestroy, onMount } from "svelte";
  import { loadMonaco } from "../monaco.js";

  let {
    value = "",
    language = "json",
    ariaLabel = "Editor",
    onChange,
  } = $props();

  // Persis EDITOR_OPTIONS halaman translator legacy.
  const EDITOR_OPTIONS = {
    minimap: { enabled: false },
    fontSize: 12,
    lineNumbers: "on",
    scrollBeyondLastLine: false,
    wordWrap: "on",
    automaticLayout: true,
  };

  let host = $state(null);
  let editor = null;
  let monacoRef = null;
  let status = $state("loading"); // loading | ready | fallback
  let destroyed = false;

  onMount(async () => {
    try {
      const monaco = await loadMonaco();
      if (destroyed || !host) return;
      monacoRef = monaco;
      editor = monaco.editor.create(host, {
        value,
        language,
        theme: "vs-dark",
        ...EDITOR_OPTIONS,
      });
      editor.onDidChangeModelContent(() => {
        onChange?.(editor.getValue());
      });
      status = "ready";
    } catch {
      if (!destroyed) status = "fallback";
    }
  });

  // Sinkron nilai dari luar (muat log, format, hasil langkah, stream)
  // tanpa mengganggu ketikan: hanya tulis bila memang berbeda.
  $effect(() => {
    if (status === "ready" && editor && value !== editor.getValue()) {
      editor.setValue(value);
    }
    if (status === "ready" && editor && monacoRef) {
      const model = editor.getModel();
      if (model && model.getLanguageId() !== language) {
        monacoRef.editor.setModelLanguage(model, language);
      }
    }
  });

  onDestroy(() => {
    destroyed = true;
    editor?.dispose();
    editor = null;
  });
</script>

<div class="editor-shell">
  {#if status === "fallback"}
    <textarea
      class="fallback-area"
      rows="14"
      spellcheck="false"
      aria-label={ariaLabel}
      {value}
      oninput={(e) => onChange?.(e.currentTarget.value)}
    ></textarea>
    <p class="yr-small fallback-note">
      Editor Monaco tidak terjangkau (CDN) — memakai editor teks biasa.
    </p>
  {:else}
    <div bind:this={host} class="editor-host" role="group" aria-label={ariaLabel}></div>
    {#if status === "loading"}
      <p class="yr-muted loading-note">Memuat editor…</p>
    {/if}
  {/if}
</div>

<style>
  .editor-shell {
    margin-top: 12px;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--yr-radius-md);
    overflow: hidden;
    background: #1e1e1e;
  }
  .editor-host {
    height: 400px;
  }
  .loading-note {
    margin: 0;
    padding: 0 14px 14px;
    font-size: 13px;
  }
  .fallback-area {
    display: block;
    width: 100%;
    min-height: 280px;
    padding: 12px 14px;
    border: 0;
    background: var(--color-bg);
    color: var(--color-text-main);
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 12px;
    line-height: 1.55;
    white-space: pre;
    overflow-x: auto;
    resize: vertical;
  }
  .fallback-note {
    margin: 0;
    padding: 8px 14px;
    background: var(--color-surface);
  }
</style>
