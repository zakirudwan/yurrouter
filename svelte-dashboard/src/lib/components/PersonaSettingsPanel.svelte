<script>
  // Persona scoped semua scope — padanan PersonaSettingsCard legacy
  // di Pengaturan (Profile), di bawah panel Fitur tempat flag
  // "persona" dinyalakan. Preset ditempel per global ("*"), per API
  // key, per combo (semua isinya kena), per provider (semua modelnya
  // kena), atau per model ("provider/model", hanya model itu).
  // Prioritas combo > provider > model > API key > global bila tumpuk
  // mati; binding mati = opt-out yang mengalahkan scope di bawahnya.
  // Disimpan ke settings.persona lewat PATCH /api/settings
  // (dinormalisasi server di pipelineSettings.js).
  import { onMount } from "svelte";
  import Icon from "./Icon.svelte";
  import { fetchSettings, patchSettings } from "../api.js";
  import {
    personaFormFromSettings,
    personaSettingsFromForm,
  } from "../../../../src/lib/yur/pipelineSettings.js";

  const SCOPES = [
    {
      key: "global",
      title: "Global",
      hint: "Semua request kena. Kunci binding isi *.",
      label: "Global",
      placeholder: "*",
    },
    {
      key: "apiKey",
      title: "Per API key",
      hint: "Hanya key ini (isi id key dari halaman Endpoint).",
      label: "Per API key",
      placeholder: "id API key",
    },
    {
      key: "combo",
      title: "Per combo",
      hint: "Semua isi combo ini kena persona-nya. Prioritas tertinggi.",
      label: "Per combo",
      placeholder: "nama combo, mis. Hidrogen",
    },
    {
      key: "provider",
      title: "Per provider",
      hint: "Semua model provider ini kena. Kalah dari binding combo.",
      label: "Per provider",
      placeholder: "id provider, mis. antigravity",
    },
    {
      key: "model",
      title: "Per model",
      hint: "Hanya model ini yang kena. Kalah dari combo dan provider.",
      label: "Per model",
      placeholder: "provider/model, mis. antigravity/gemini-x",
    },
  ];

  let form = $state(personaFormFromSettings(null));
  let comboNames = $state([]);
  let flagOn = $state(false);
  let loading = $state(true);
  let saving = $state(false);
  let status = $state(null); // { ok, message }
  // Teks textarea script LOKAL per preset (sejajar form.presets).
  // Textarea membaca state ini, BUKAN JSON.stringify(preset.script):
  // pola legacy itu menimpa teks tiap parse berhasil sehingga kursor
  // lompat. Ketikan hanya menulis state lokal + hasil parse ke
  // preset.script (JSON rusak disimpan sebagai string mentah supaya
  // personaSettingsFromForm menolaknya eksplisit saat simpan, sama
  // seperti legacy). Sinkron dari data eksternal hanya di
  // syncScriptTexts() sesudah load/save.
  let scriptTexts = $state([]);

  function syncScriptTexts() {
    scriptTexts = form.presets.map((preset) =>
      JSON.stringify(preset.script || [], null, 2)
    );
  }
  function onScriptInput(index, text) {
    scriptTexts[index] = text;
    try {
      form.presets[index].script = JSON.parse(text);
    } catch {
      form.presets[index].script = text;
    }
  }

  const bindingCount = $derived(
    SCOPES.reduce((n, s) => n + form.bindings[s.key].length, 0)
  );
  const presetOptions = $derived(
    form.presets.filter((p) => String(p.id || "").trim())
  );

  async function load() {
    loading = true;
    try {
      const [settings, combos] = await Promise.all([
        fetchSettings(),
        fetch("/api/combos", { cache: "no-store" })
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null),
      ]);
      form = personaFormFromSettings(settings?.persona);
      syncScriptTexts();
      flagOn = Boolean(settings?.featureFlagsEffective?.persona);
      comboNames = (combos?.combos || []).map((c) => c.name).filter(Boolean);
    } catch (e) {
      status = { ok: false, message: e.message || "Gagal memuat persona." };
    } finally {
      loading = false;
    }
  }
  onMount(load);

  function addPreset() {
    form.presets = [...form.presets, {
      id: `preset-${form.presets.length + 1}`, name: "", prompt: "",
      keywords: [], excludes: [], kind: "", order: 0,
      position: "prepend", mode: "system", script: [],
    }];
    scriptTexts = [...scriptTexts, "[]"];
  }
  function removePreset(index) {
    form.presets = form.presets.filter((_, i) => i !== index);
    scriptTexts = scriptTexts.filter((_, i) => i !== index);
  }
  function addBinding(scope) {
    form.bindings[scope] = [...form.bindings[scope], {
      key: "", presetId: form.presets[0]?.id || "", enabled: true,
    }];
  }
  function removeBinding(scope, index) {
    form.bindings[scope] = form.bindings[scope].filter((_, i) => i !== index);
  }

  async function save() {
    const { value, error } = personaSettingsFromForm(form);
    if (error) {
      status = { ok: false, message: error };
      return;
    }
    saving = true;
    status = null;
    try {
      const data = await patchSettings({ persona: value });
      form = personaFormFromSettings(data?.persona);
      syncScriptTexts();
      flagOn = Boolean(data?.featureFlagsEffective?.persona);
      status = {
        ok: true,
        message: flagOn
          ? "Persona tersimpan dan flag-nya nyala — langsung berlaku."
          : "Persona tersimpan. Nyalakan flag Persona di panel Fitur di atas supaya berlaku.",
      };
    } catch (e) {
      status = { ok: false, message: e.message || "Gagal menyimpan persona." };
    } finally {
      saving = false;
    }
  }
</script>

<section class="yr-panel" aria-label="Prompt Injection / Persona semua scope">
  <div class="yr-panel-head">
    <span class="yr-chip" style="background:var(--yr-menu-settings-soft);color:var(--yr-menu-settings)">
      <Icon name="bolt" size={16} />
    </span>
    <h2>Prompt Injection / Persona semua scope</h2>
    <span class="yr-tag">{loading ? "memuat…" : `flag ${flagOn ? "nyala" : "mati"} · ${bindingCount} binding`}</span>
  </div>
  <p class="yr-panel-desc">
    Buat preset prompt, lalu tempel ke combo (semua isinya kena), provider
    (semua modelnya kena), atau model tertentu saja. Bila beberapa scope
    cocok sekaligus, yang menang: <strong>combo &gt; provider &gt; model &gt; API key &gt; global</strong> bila tumpuk mati.
    Binding yang dimatikan berarti scope itu menolak persona dari scope di
    bawahnya. Persona baru jalan setelah flag Persona dinyalakan di panel
    Fitur di atas.
  </p>
  <!-- Satu button switch berisi label+visual: label ikut clickable
       dan keyboard-accessible, tanpa span onclick (warning a11y). -->
  <button
    type="button" class="persona-switch-row persona-switch-control" role="switch"
    aria-checked={form.stacking === true}
    aria-label="Tumpuk (stacking) semua scope aktif"
    disabled={loading || saving}
    onclick={() => { form.stacking = form.stacking !== true; }}
  >
    <span class="persona-switch-label">Tumpuk (stacking) semua scope aktif</span>
    <span class="yr-switch persona-switch-btn" aria-hidden="true"></span>
  </button>
  <button
    type="button" class="persona-switch-row persona-switch-control" role="switch"
    aria-checked={form.chatScriptEnabled === true}
    aria-label="Chat-script (riwayat sisipan)"
    disabled={loading || saving}
    onclick={() => { form.chatScriptEnabled = form.chatScriptEnabled !== true; }}
  >
    <span class="persona-switch-label">Chat-script (riwayat sisipan)</span>
    <span class="yr-switch persona-switch-btn" aria-hidden="true"></span>
  </button>
  <p class="yr-small">
    Tumpuk OFF (default): satu scope prioritas tertinggi saja. Tumpuk ON:
    global → API key → combo → provider → model disisipkan berurutan.
    Scope yang dimatikan di bawah dilewati di kedua mode.
    <strong>Eksklusif</strong> pada binding hanya berlaku bila Tumpuk
    (stacking) ON: binding eksklusif pertama menghentikan tumpukan dan
    hanya persona itu yang dipakai; bila Tumpuk OFF, Eksklusif diabaikan.
  </p>

  <h3 class="persona-sub">Preset</h3>
  {#if form.presets.length === 0}
    <p class="yr-muted">Belum ada preset — tidak ada preset bawaan, isi sendiri.</p>
  {/if}
  {#each form.presets as preset, index (index)}
    <div class="persona-box">
      <div class="persona-row">
        <div class="yr-field">
          <label for={`persona-preset-name-${index}`}>Nama preset</label>
          <input
            id={`persona-preset-name-${index}`} class="yr-input" type="text"
            bind:value={preset.name} placeholder="mis. Jawab ringkas"
            disabled={loading || saving}
          />
        </div>
        <div class="yr-field">
          <label for={`persona-preset-id-${index}`}>Id preset</label>
          <input
            id={`persona-preset-id-${index}`} class="yr-input" type="text"
            bind:value={preset.id} placeholder="mis. ringkas"
            disabled={loading || saving}
          />
        </div>
      </div>
      <div class="yr-field">
        <label for={`persona-preset-prompt-${index}`}>Prompt persona (system terdepan)</label>
        <textarea
          id={`persona-preset-prompt-${index}`} class="yr-textarea" rows="3"
          bind:value={preset.prompt}
          placeholder="mis. Jawab singkat dan langsung ke inti."
          disabled={loading || saving}
        ></textarea>
      </div>
      <div class="persona-row">
        <div class="yr-field">
          <label for={`persona-preset-position-${index}`}>Posisi</label>
          <select
            id={`persona-preset-position-${index}`} class="yr-select"
            bind:value={preset.position} disabled={loading || saving}
          >
            <option value="prepend">Prepend (depan)</option>
            <option value="append">Append (belakang)</option>
          </select>
        </div>
        <div class="yr-field">
          <label for={`persona-preset-mode-${index}`}>Mode</label>
          <select
            id={`persona-preset-mode-${index}`} class="yr-select"
            bind:value={preset.mode} disabled={loading || saving}
          >
            <option value="system">System prompt</option>
            <option value="chat-script">Chat-script</option>
          </select>
        </div>
      </div>
      {#if preset.mode === "chat-script"}
        <div class="yr-field">
          <label for={`persona-preset-script-${index}`}>
            Script JSON [&#123;"role":"user","content":"..."&#125;,&#123;"role":"assistant","content":"..."&#125;]
          </label>
          <textarea
            id={`persona-preset-script-${index}`} class="yr-textarea" rows="4"
            value={scriptTexts[index] ?? "[]"}
            oninput={(e) => onScriptInput(index, e.currentTarget.value)}
            disabled={loading || saving}
          ></textarea>
        </div>
      {/if}
      <div class="yr-form-actions">
        <button
          type="button" class="yr-btn ghost yr-transition"
          disabled={loading || saving} onclick={() => removePreset(index)}
        >
          Hapus preset
        </button>
      </div>
    </div>
  {/each}
  <div class="yr-form-actions">
    <button
      type="button" class="yr-btn ghost yr-transition"
      disabled={loading || saving} onclick={addPreset}
    >
      + Tambah preset
    </button>
  </div>

  {#each SCOPES as scope (scope.key)}
    <div class="persona-scope-head">
      <div>
        <h3 class="persona-sub">{scope.title}</h3>
        <p class="yr-small">{scope.hint}</p>
      </div>
      <button
        type="button" class="persona-switch-row persona-switch-control" role="switch"
        aria-checked={form.scopeEnabled?.[scope.key] !== false}
        aria-label={`Scope ${scope.key} aktif`}
        disabled={loading || saving}
        onclick={() => {
          form.scopeEnabled = {
            ...form.scopeEnabled,
            [scope.key]: form.scopeEnabled?.[scope.key] === false,
          };
        }}
      >
        <span class="persona-switch-label">Scope aktif</span>
        <span class="yr-switch persona-switch-btn" aria-hidden="true"></span>
      </button>
    </div>
    {#each form.bindings[scope.key] as binding, index (index)}
      <div class="persona-row persona-binding">
        <div class="yr-field">
          <label for={`persona-${scope.key}-key-${index}`}>{scope.label}</label>
          <input
            id={`persona-${scope.key}-key-${index}`} class="yr-input" type="text"
            bind:value={binding.key} placeholder={scope.placeholder}
            list={scope.key === "combo" ? "persona-combo-names" : undefined}
            disabled={loading || saving}
          />
        </div>
        <div class="yr-field">
          <label for={`persona-${scope.key}-preset-${index}`}>Preset</label>
          <select
            id={`persona-${scope.key}-preset-${index}`} class="yr-select"
            bind:value={binding.presetId} disabled={loading || saving}
          >
            {#if presetOptions.length === 0}
              <option value="">(buat preset dulu)</option>
            {/if}
            {#each presetOptions as preset (preset.id)}
              <option value={preset.id}>{preset.name ? `${preset.name} (${preset.id})` : preset.id}</option>
            {/each}
          </select>
        </div>
        <button
          type="button" class="persona-switch-row persona-switch-control" role="switch"
          aria-checked={binding.enabled !== false}
          aria-label={`Binding ${scope.key} ${binding.key || index + 1} aktif`}
          disabled={loading || saving}
          onclick={() => { binding.enabled = binding.enabled === false; }}
        >
          <span class="persona-switch-label">Aktif</span>
          <span class="yr-switch persona-switch-btn" aria-hidden="true"></span>
        </button>
        <!-- Eksklusif saat stacking OFF: redup + catatan perlu
             stacking ON, tapi TIDAK disabled total — nilai boleh
             disiapkan dulu, berlaku saat stacking ON. -->
        <div class="persona-exclusive">
          <button
            type="button" class="persona-switch-row persona-switch-control" role="switch"
            class:persona-switch-dimmed={form.stacking !== true}
            aria-checked={binding.exclusive === true}
            aria-label={`Binding ${scope.key} ${binding.key || index + 1} eksklusif (hanya berlaku bila stacking ON)`}
            title="Eksklusif: hanya persona ini yang dipakai (perlu stacking ON)"
            disabled={loading || saving}
            onclick={() => { binding.exclusive = binding.exclusive !== true; }}
          >
            <span class="persona-switch-label">Eksklusif</span>
            <span class="yr-switch persona-switch-btn" aria-hidden="true"></span>
          </button>
          {#if form.stacking !== true}
            <span class="yr-small">Perlu stacking ON agar Eksklusif berlaku</span>
          {/if}
        </div>
        <button
          type="button" class="yr-btn ghost yr-transition"
          disabled={loading || saving} onclick={() => removeBinding(scope.key, index)}
        >
          Hapus
        </button>
      </div>
    {/each}
    <div class="yr-form-actions">
      <button
        type="button" class="yr-btn ghost yr-transition"
        disabled={loading || saving} onclick={() => addBinding(scope.key)}
      >
        + Tambah binding {scope.key}
      </button>
    </div>
  {/each}
  <datalist id="persona-combo-names">
    {#each comboNames as name (name)}
      <option value={name}></option>
    {/each}
  </datalist>

  <div class="yr-form-actions">
    <button
      type="button" class="yr-btn primary yr-transition"
      disabled={loading || saving} onclick={save}
    >
      {saving ? "Menyimpan…" : "Simpan persona"}
    </button>
  </div>
  {#if status}
    <p class="form-note" class:bad={!status.ok} role={status.ok ? undefined : "alert"}>
      {status.message}
    </p>
  {/if}
</section>

<style>
  .persona-sub {
    margin: 16px 0 6px;
    font-size: 14px;
  }
  .persona-scope-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 12px;
    justify-content: space-between;
  }
  .persona-box {
    border: 1px solid var(--yr-border, rgba(127, 127, 127, 0.25));
    border-radius: 10px;
    padding: 12px;
    margin-bottom: 10px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .persona-row {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    align-items: end;
  }
  .persona-row .yr-field {
    flex: 1 1 200px;
    min-width: 0;
  }
  .persona-binding {
    margin-bottom: 10px;
  }
  /* Label switch terlihat + clickable, baris sentuh minimal 44px. */
  .persona-switch-row {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 44px;
  }
  .persona-switch-label {
    font-size: 13px;
    font-weight: 500;
    cursor: pointer;
    padding: 12px 2px;
    user-select: none;
  }
  .persona-switch-control {
    text-align: left;
    padding: 0;
  }
  /* Disabled: label ikut redup bersama switch-nya. */
  .persona-switch-control:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }
  .persona-switch-control[aria-checked="true"] .yr-switch {
    background: var(--color-brand-500);
  }
  .persona-switch-control[aria-checked="true"] .yr-switch::after {
    transform: translateX(19px);
  }
  .persona-switch-dimmed {
    opacity: 0.55;
  }
  .persona-exclusive {
    display: flex;
    flex-direction: column;
  }
  .persona-switch-btn::before {
    content: "";
    position: absolute;
    inset: -9px -2px;
  }
  .form-note {
    font-size: 13px;
    margin-top: 10px;
  }
  .form-note.bad {
    color: var(--yr-danger, #dc2626);
  }
</style>
