// YurRouter — kartu Persona scoped di Pengaturan (Profile), tepat di
// bawah kartu Fitur tempat flag "persona" dinyalakan. Preset buatan
// operator ditempel per combo (semua isi combo kena), per provider
// (semua model provider itu kena), atau per model ("provider/model",
// hanya model itu kena). Prioritas combo > provider > model; binding
// yang dimatikan = opt-out yang mengalahkan scope di bawahnya.
// Disimpan ke settings.persona lewat PATCH /api/settings
// (dinormalisasi server di pipelineSettings.js). Persona pipeline per
// combo lama di Routing tetap jalan di bawah binding combo di sini.
"use client";

import { useCallback, useEffect, useState } from "react";
import { Button, Card, Input, Select, Toggle } from "@/shared/components";
import {
  personaFormFromSettings,
  personaSettingsFromForm,
} from "@/lib/yur/pipelineSettings";

const SCOPES = [
  { key: "global", title: "Global", hint: "Semua request kena. Kunci binding isi *.", placeholder: "*" },
  { key: "apiKey", title: "Per API key", hint: "Hanya key ini (isi id key dari halaman Endpoint).", placeholder: "id API key" },
  {
    key: "combo",
    title: "Per combo",
    hint: "Semua isi combo ini kena persona-nya. Prioritas tertinggi.",
    placeholder: "nama combo, mis. Hidrogen",
  },
  {
    key: "provider",
    title: "Per provider",
    hint: "Semua model provider ini kena. Kalah dari binding combo.",
    placeholder: "id provider, mis. antigravity",
  },
  {
    key: "model",
    title: "Per model",
    hint: "Hanya model ini yang kena. Kalah dari combo dan provider.",
    placeholder: "provider/model, mis. antigravity/gemini-x",
  },
];

const textareaClass =
  "w-full min-w-0 rounded-[10px] border border-transparent bg-surface-2 px-3 py-2.5 text-[13px] text-text-main placeholder-text-muted/70 focus:border-brand-500/40 focus:outline-none focus:ring-2 focus:ring-brand-500/30";

const emptyForm = () => personaFormFromSettings(null);

export default function PersonaSettingsCard() {
  const [form, setForm] = useState(emptyForm);
  const [comboNames, setComboNames] = useState([]);
  const [flagOn, setFlagOn] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState({ type: "", text: "" });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [settingsRes, combosRes] = await Promise.all([
        fetch("/api/settings", { cache: "no-store" }),
        fetch("/api/combos", { cache: "no-store" }).catch(() => null),
      ]);
      const data = await settingsRes.json().catch(() => ({}));
      if (!settingsRes.ok) throw new Error(data.error || "Gagal memuat persona");
      setForm(personaFormFromSettings(data.persona));
      setFlagOn(Boolean(data.featureFlagsEffective?.persona));
      if (combosRes?.ok) {
        const combos = await combosRes.json().catch(() => ({}));
        setComboNames((combos.combos || []).map((c) => c.name).filter(Boolean));
      }
    } catch (e) {
      setMessage({ type: "error", text: e?.message || "Gagal memuat persona" });
    } finally {
      setLoading(false);
    }
  }, []);

  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { load(); }, [load]);

  const patchPreset = (index, partial) => setForm((prev) => ({
    ...prev,
    presets: prev.presets.map((p, i) => (i === index ? { ...p, ...partial } : p)),
  }));
  const addPreset = () => setForm((prev) => ({
    ...prev,
    presets: [...prev.presets, {
      id: `preset-${prev.presets.length + 1}`, name: "", prompt: "",
      keywords: [], excludes: [], kind: "", order: 0,
    }],
  }));
  const removePreset = (index) => setForm((prev) => ({
    ...prev,
    presets: prev.presets.filter((_, i) => i !== index),
  }));

  const patchBinding = (scope, index, partial) => setForm((prev) => ({
    ...prev,
    bindings: {
      ...prev.bindings,
      [scope]: prev.bindings[scope].map((b, i) => (i === index ? { ...b, ...partial } : b)),
    },
  }));
  const addBinding = (scope) => setForm((prev) => ({
    ...prev,
    bindings: {
      ...prev.bindings,
      [scope]: [...prev.bindings[scope], {
        key: "", presetId: prev.presets[0]?.id || "", enabled: true,
      }],
    },
  }));
  const removeBinding = (scope, index) => setForm((prev) => ({
    ...prev,
    bindings: {
      ...prev.bindings,
      [scope]: prev.bindings[scope].filter((_, i) => i !== index),
    },
  }));

  async function save() {
    const { value, error } = personaSettingsFromForm(form);
    if (error) {
      setMessage({ type: "error", text: error });
      return;
    }
    setSaving(true);
    setMessage({ type: "", text: "" });
    try {
      const res = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ persona: value }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Gagal menyimpan persona");
      setForm(personaFormFromSettings(data.persona));
      setFlagOn(Boolean(data.featureFlagsEffective?.persona));
      setMessage({
        type: "success",
        text: flagOn
          ? "Persona tersimpan dan flag-nya nyala — langsung berlaku."
          : "Persona tersimpan. Nyalakan flag Persona di kartu Fitur di atas supaya berlaku.",
      });
    } catch (e) {
      setMessage({ type: "error", text: e?.message || "Gagal menyimpan persona" });
    } finally {
      setSaving(false);
    }
  }

  const presetOptions = form.presets
    .filter((p) => String(p.id || "").trim())
    .map((p) => ({ value: p.id, label: p.name ? `${p.name} (${p.id})` : p.id }));
  const bindingCount = SCOPES.reduce((n, s) => n + form.bindings[s.key].length, 0);

  return (
    <Card>
      <div className="flex items-center gap-3 mb-4">
        <div className="p-2 rounded-lg bg-violet-500/10 text-violet-500 shrink-0">
          <span className="material-symbols-outlined text-[20px]">theater_comedy</span>
        </div>
        <h3 className="text-base sm:text-lg font-semibold">Prompt Injection / Persona semua scope</h3>
        <span className="ml-auto text-xs sm:text-sm text-text-muted">
          {loading ? "memuat…" : `flag ${flagOn ? "nyala" : "mati"} · ${bindingCount} binding`}
        </span>
      </div>

      <p className="text-xs sm:text-sm text-text-muted mb-4">
        Buat preset prompt, lalu tempel ke combo (semua isinya kena), provider
        (semua modelnya kena), atau model tertentu saja. Bila beberapa scope
        cocok sekaligus, yang menang: <strong>combo &gt; provider &gt; model &gt; API key &gt; global</strong> bila tumpuk mati.
        Binding yang dimatikan berarti scope itu menolak persona dari scope di
        bawahnya. Persona baru jalan setelah flag Persona dinyalakan di kartu
        Fitur di atas.
      </p>

      <div className="flex flex-wrap gap-4 mb-4">
        <Toggle checked={form.stacking===true} onChange={(v)=>setForm(prev=>({...prev,stacking:v}))} label="Tumpuk (stacking) semua scope aktif" disabled={loading||saving} />
        <Toggle checked={form.chatScriptEnabled===true} onChange={(v)=>setForm(prev=>({...prev,chatScriptEnabled:v}))} label="Chat-script (riwayat sisipan)" disabled={loading||saving} />
      </div>
      <p className="text-xs text-text-muted mb-4">Tumpuk OFF (default): satu scope prioritas tertinggi saja. Tumpuk ON: global → API key → combo → provider → model disisipkan berurutan. Scope yang dimatikan di bawah dilewati di kedua mode. <strong>Eksklusif</strong> pada binding hanya berlaku bila Tumpuk (stacking) ON: binding eksklusif pertama menghentikan tumpukan dan hanya persona itu yang dipakai; bila Tumpuk OFF, Eksklusif diabaikan.</p>
      <div className="flex flex-col gap-5">
        <div className="flex flex-col gap-3">
          <p className="text-sm font-medium">Preset</p>
          {form.presets.length === 0 && (
            <p className="text-[13px] text-text-muted">
              Belum ada preset — tidak ada preset bawaan, isi sendiri.
            </p>
          )}
          {form.presets.map((preset, index) => (
            <div key={index} className="rounded-[10px] border border-border-subtle p-3 flex flex-col gap-3">
              <div className="flex flex-wrap gap-3">
                <Input
                  label="Nama preset"
                  value={preset.name || ""}
                  onChange={(e) => patchPreset(index, { name: e.target.value })}
                  placeholder="mis. Jawab ringkas"
                  disabled={loading || saving}
                  className="w-full min-w-0 max-w-[260px]"
                />
                <Input
                  label="Id preset"
                  value={preset.id || ""}
                  onChange={(e) => patchPreset(index, { id: e.target.value })}
                  placeholder="mis. ringkas"
                  disabled={loading || saving}
                  className="w-full min-w-0 max-w-[200px]"
                />
              </div>
              <label className="flex min-w-0 flex-col gap-1.5">
                <span className="text-sm font-medium text-text-main">Prompt persona (system terdepan)</span>
                <textarea
                  className={textareaClass}
                  rows={3}
                  value={preset.prompt || ""}
                  onChange={(e) => patchPreset(index, { prompt: e.target.value })}
                  placeholder="mis. Jawab singkat dan langsung ke inti."
                  disabled={loading || saving}
                />
              </label>
              <div className="flex flex-wrap gap-3">
                <Select label="Posisi" value={preset.position||"prepend"} onChange={(e)=>patchPreset(index,{position:e.target.value})} options={[{value:"prepend",label:"Prepend (depan)"},{value:"append",label:"Append (belakang)"}]} disabled={loading||saving} />
                <Select label="Mode" value={preset.mode||"system"} onChange={(e)=>patchPreset(index,{mode:e.target.value})} options={[{value:"system",label:"System prompt"},{value:"chat-script",label:"Chat-script"}]} disabled={loading||saving} />
              </div>
              {preset.mode==="chat-script" && (<label className="flex flex-col gap-1.5"><span className="text-sm font-medium">Script JSON [{`{"role":"user","content":"..."},{"role":"assistant","content":"..."}`}]</span><textarea className={textareaClass} rows={4} value={typeof preset.script==="string"?preset.script:JSON.stringify(preset.script||[],null,2)} onChange={(e)=>{try{patchPreset(index,{script:JSON.parse(e.target.value)});}catch{patchPreset(index,{script:e.target.value});}}} disabled={loading||saving}/></label>)}
              <div>
                <Button variant="secondary" onClick={() => removePreset(index)} disabled={loading || saving}>
                  Hapus preset
                </Button>
              </div>
            </div>
          ))}
          <div>
            <Button variant="secondary" onClick={addPreset} disabled={loading || saving}>
              + Tambah preset
            </Button>
          </div>
        </div>

        {SCOPES.map((scope) => (
          <div key={scope.key} className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <div><p className="text-sm font-medium">{scope.title}</p><p className="text-xs text-text-muted">{scope.hint}</p></div>
              <Toggle checked={form.scopeEnabled?.[scope.key]!==false} onChange={(v)=>setForm(prev=>({...prev,scopeEnabled:{...prev.scopeEnabled,[scope.key]:v}}))} label="Scope aktif" disabled={loading||saving} />
            </div>
            {form.bindings[scope.key].map((binding, index) => (
              <div key={index} className="flex flex-wrap items-end gap-3">
                <Input
                  label={scope.title}
                  value={binding.key}
                  onChange={(e) => patchBinding(scope.key, index, { key: e.target.value })}
                  placeholder={scope.placeholder}
                  list={scope.key === "combo" ? "persona-combo-names" : undefined}
                  disabled={loading || saving}
                  className="w-full min-w-0 max-w-[300px]"
                />
                <Select
                  label="Preset"
                  value={binding.presetId}
                  onChange={(e) => patchBinding(scope.key, index, { presetId: e.target.value })}
                  options={presetOptions.length ? presetOptions : [{ value: "", label: "(buat preset dulu)" }]}
                  disabled={loading || saving}
                  className="w-full min-w-0 max-w-[260px]"
                />
                <Toggle
                  checked={binding.enabled !== false}
                  onChange={(v) => patchBinding(scope.key, index, { enabled: v })}
                  label="Aktif"
                  ariaLabel={`Binding ${scope.key} ${binding.key || index + 1} aktif`}
                  disabled={loading || saving}
                />
                {/* Eksklusif saat stacking OFF: redup + catatan perlu
                    stacking ON, tapi TIDAK disabled total — nilai
                    boleh disiapkan dulu, berlaku saat stacking ON. */}
                <div className="flex flex-col">
                  <div className={form.stacking === true ? undefined : "opacity-60"}>
                    <Toggle
                      checked={binding.exclusive === true}
                      onChange={(v) => patchBinding(scope.key, index, { exclusive: v })}
                      label="Eksklusif"
                      ariaLabel={`Binding ${scope.key} ${binding.key || index + 1} eksklusif (hanya berlaku bila stacking ON)`}
                      disabled={loading || saving}
                    />
                  </div>
                  {form.stacking !== true && (
                    <span className="text-xs text-text-muted">Perlu stacking ON agar Eksklusif berlaku</span>
                  )}
                </div>
                <Button variant="secondary" onClick={() => removeBinding(scope.key, index)} disabled={loading || saving}>
                  Hapus
                </Button>
              </div>
            ))}
            <div>
              <Button variant="secondary" onClick={() => addBinding(scope.key)} disabled={loading || saving}>
                + Tambah binding {scope.key}
              </Button>
            </div>
          </div>
        ))}
        <datalist id="persona-combo-names">
          {comboNames.map((name) => <option key={name} value={name} />)}
        </datalist>

        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={save} disabled={loading || saving}>
            {saving ? "Menyimpan…" : "Simpan persona"}
          </Button>
          {message.text && (
            <p className={`text-xs sm:text-sm ${message.type === "error" ? "text-red-500" : "text-green-500"}`}>
              {message.text}
            </p>
          )}
        </div>
      </div>
    </Card>
  );
}
