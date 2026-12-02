"use client";

import CompactSelect from "@/shared/components/CompactSelect";
// Fase C (item 28+30) — aturan routing per kunci API: grup, templat, dan
// aturan key sendiri. Templat = kumpulan aturan yang dipakai banyak key;
// aturan key MEMPERSempit templat (irisan untuk allow-list, min untuk
// maxPower). Aturan hanya ditegakkan bila flag keyRoutingRulesEnabled di
// halaman Routing menyala — bila mati, panel ini hanya menyimpan data.
import { useState } from "react";
import PropTypes from "prop-types";
import { ModelSelectModal } from "@/shared/components";

const TIERS = ["light", "medium", "heavy"];

function listFromText(text) {
  return String(text || "").split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
}

export default function KeyRoutingRules({ apiKey, templates, onTemplatesChange, onUpdate }) {
  const rules = apiKey.routingRules || {};
  const [groupDraft, setGroupDraft] = useState(apiKey.keyGroup || "");
  const [allowCombosDraft, setAllowCombosDraft] = useState((rules.allowCombos || []).join(", "));
  const [allowModelsDraft, setAllowModelsDraft] = useState((rules.allowModels || []).join(", "));
  const [pickerOpen, setPickerOpen] = useState(false);
  const [activeProviders, setActiveProviders] = useState([]);
  const [modelAliases, setModelAliases] = useState({});
  const [newTemplateName, setNewTemplateName] = useState("");
  const [newTemplateMaxPower, setNewTemplateMaxPower] = useState("");
  const [busy, setBusy] = useState(false);

  const save = async (patch) => {
    setBusy(true);
    try {
      const res = await fetch(`/api/keys/${apiKey.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      onUpdate(data.key);
    } catch (error) {
      alert(`Gagal menyimpan aturan key: ${error.message}`);
    } finally {
      setBusy(false);
    }
  };

  const saveRules = (patch) => save({ routingRules: { ...rules, ...patch } });
  const clearRules = () => save({ routingRules: null });

  const openPicker = async () => {
    setPickerOpen(true);
    try {
      const [providersRes, aliasRes] = await Promise.all([fetch("/api/providers"), fetch("/api/models/alias")]);
      if (providersRes.ok) setActiveProviders((await providersRes.json()).connections || []);
      if (aliasRes.ok) setModelAliases((await aliasRes.json()).aliases || {});
    } catch (error) {
      console.log("Error loading picker data:", error);
    }
  };
  const addModel = (model) => {
    const value = model?.value;
    if (!value) return;
    const current = rules.allowModels || [];
    if (!current.some((e) => e.toLowerCase() === value.toLowerCase())) {
      saveRules({ allowModels: [...current, value] });
    }
  };

  const createTemplate = async () => {
    const name = newTemplateName.trim();
    if (!name) return;
    setBusy(true);
    try {
      const res = await fetch("/api/key-templates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, rules: newTemplateMaxPower ? { maxPower: Number(newTemplateMaxPower) } : null }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setNewTemplateName("");
      setNewTemplateMaxPower("");
      onTemplatesChange();
    } catch (error) {
      alert(`Gagal membuat templat: ${error.message}`);
    } finally {
      setBusy(false);
    }
  };

  const deleteTemplate = async (name) => {
    if (!window.confirm(`Hapus templat "${name}"? Key yang memakainya harus dilepas dulu.`)) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/key-templates/${encodeURIComponent(name)}`, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      onTemplatesChange();
    } catch (error) {
      alert(`Gagal menghapus templat: ${error.message}`);
    } finally {
      setBusy(false);
    }
  };

  const hasRules = Object.keys(rules).length > 0;

  return (
    <div className="mt-2 rounded-xl border border-black/10 dark:border-white/10 p-2" data-testid="key-routing-rules">
      <p className="text-xs font-medium text-text-main">Aturan routing key (Fase C item 28+30)</p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <label className="text-xs text-text-muted">
          Grup
          <input
            value={groupDraft}
            onChange={(e) => setGroupDraft(e.target.value)}
            onBlur={() => { if (groupDraft !== (apiKey.keyGroup || "")) save({ keyGroup: groupDraft.trim() || null }); }}
            placeholder="mis. tim-a"
            className="ml-1 rounded border border-black/10 dark:border-white/10 bg-transparent px-1.5 py-0.5 text-xs text-text-main"
          />
        </label>
        <label className="text-xs text-text-muted">
          Templat
          <CompactSelect
            value={apiKey.keyTemplate || ""}
            onChange={(e) => save({ keyTemplate: e.target.value || null })}
            className="ml-1 rounded border border-black/10 dark:border-white/10 bg-transparent px-1.5 py-0.5 text-xs text-text-main"
          >
            <option value="">— tanpa templat —</option>
            {(templates || []).map((t) => (
              <option key={t.id} value={t.name}>{t.name}</option>
            ))}
          </CompactSelect>
        </label>
        {hasRules && (
          <button onClick={clearRules} disabled={busy} className="rounded-xl border border-dashed border-black/10 px-2 py-0.5 text-xs font-medium text-red-500 hover:border-red-400 dark:border-white/10">
            Hapus aturan key
          </button>
        )}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <label className="text-xs text-text-muted">
          Combo diizinkan (pisah koma)
          <input
            value={allowCombosDraft}
            onChange={(e) => setAllowCombosDraft(e.target.value)}
            onBlur={() => saveRules({ allowCombos: listFromText(allowCombosDraft) })}
            placeholder="mis. Ny-b, t22-ref"
            className="ml-1 w-56 rounded border border-black/10 dark:border-white/10 bg-transparent px-1.5 py-0.5 text-xs font-mono text-text-main"
          />
        </label>
        <label className="text-xs text-text-muted">
          Model diizinkan
          <span className="ml-1 inline-flex flex-wrap gap-1 align-middle">
            {(rules.allowModels || []).map((m) => (
              <span key={m} className="inline-flex items-center gap-1 rounded-xl border border-primary/30 bg-primary/10 px-2 py-0.5 font-mono text-xs text-text-main">
                {m}
                <button onClick={() => saveRules({ allowModels: (rules.allowModels || []).filter((e) => e !== m) })} className="rounded text-text-muted hover:text-red-500" aria-label={`Remove ${m}`}>×</button>
              </span>
            ))}
            <button onClick={openPicker} className="rounded-xl border border-dashed border-black/10 px-2 py-0.5 text-xs font-medium text-primary hover:border-primary/50 dark:border-white/10">+ Tambah model</button>
          </span>
        </label>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <span className="text-xs text-text-muted">Tingkat diizinkan</span>
        {TIERS.map((t) => {
          const on = (rules.allowTiers || []).includes(t);
          return (
            <button
              key={t}
              onClick={() => {
                const current = rules.allowTiers || [];
                saveRules({ allowTiers: on ? current.filter((e) => e !== t) : [...current, t] });
              }}
              className={`rounded-xl border px-2 py-0.5 text-xs font-medium ${on ? "border-primary/50 bg-primary/10 text-primary" : "border-black/10 text-text-muted dark:border-white/10"}`}
            >
              {t}
            </button>
          );
        })}
        <label className="text-xs text-text-muted">
          Power maks
          <input
            type="number"
            min={1}
            max={10}
            value={rules.maxPower ?? ""}
            onChange={(e) => saveRules({ maxPower: e.target.value === "" ? null : Number(e.target.value) })}
            placeholder="1–10"
            className="ml-1 w-16 rounded border border-black/10 dark:border-white/10 bg-transparent px-1.5 py-0.5 text-xs text-text-main"
          />
        </label>
        <label className="text-xs text-text-muted">
          Default tingkat
          <CompactSelect
            value={rules.defaultTier || ""}
            onChange={(e) => saveRules({ defaultTier: e.target.value || null })}
            className="ml-1 rounded border border-black/10 dark:border-white/10 bg-transparent px-1.5 py-0.5 text-xs text-text-main"
          >
            <option value="">— tidak ada —</option>
            {TIERS.map((t) => (<option key={t} value={t}>{t}</option>))}
          </CompactSelect>
        </label>
      </div>
      <p className="mt-1 text-[11px] text-text-muted">
        Aturan key MEMPERSempit templat (irisan). Kosong = tanpa batasan. Ditegakkan hanya bila flag &quot;aturan routing per key&quot; di halaman Routing menyala.
      </p>
      <div className="mt-2 border-t border-black/10 dark:border-white/10 pt-2">
        <p className="text-xs font-medium text-text-main">Templat</p>
        <div className="mt-1 flex flex-wrap items-center gap-1.5">
          {(templates || []).length === 0 && <span className="text-xs text-text-muted">Belum ada templat.</span>}
          {(templates || []).map((t) => (
            <span key={t.id} className="inline-flex items-center gap-1 rounded-xl border border-black/10 px-2 py-0.5 text-xs text-text-main dark:border-white/10" title={JSON.stringify(t.rules || {})}>
              {t.name}
              {t.rules?.maxPower ? ` (power ≤ ${t.rules.maxPower})` : ""}
              <button onClick={() => deleteTemplate(t.name)} className="rounded text-text-muted hover:text-red-500" aria-label={`Hapus templat ${t.name}`}>×</button>
            </span>
          ))}
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <input
            value={newTemplateName}
            onChange={(e) => setNewTemplateName(e.target.value)}
            placeholder="Nama templat baru"
            className="rounded border border-black/10 dark:border-white/10 bg-transparent px-1.5 py-0.5 text-xs text-text-main"
          />
          <label className="text-xs text-text-muted">
            Power maks
            <input
              type="number" min={1} max={10}
              value={newTemplateMaxPower}
              onChange={(e) => setNewTemplateMaxPower(e.target.value)}
              placeholder="opsional"
              className="ml-1 w-16 rounded border border-black/10 dark:border-white/10 bg-transparent px-1.5 py-0.5 text-xs text-text-main"
            />
          </label>
          <button onClick={createTemplate} disabled={busy || !newTemplateName.trim()} className="rounded-xl border border-dashed border-black/10 px-2 py-0.5 text-xs font-medium text-primary hover:border-primary/50 dark:border-white/10">
            + Buat templat
          </button>
        </div>
      </div>
      {pickerOpen && (
        <ModelSelectModal
          isOpen={pickerOpen}
          onClose={() => setPickerOpen(false)}
          onSelect={addModel}
          onDeselect={(model) => {
            const value = model?.value;
            if (value) saveRules({ allowModels: (rules.allowModels || []).filter((e) => e.toLowerCase() !== value.toLowerCase()) });
          }}
          activeProviders={activeProviders}
          modelAliases={modelAliases}
          title={`Model diizinkan untuk "${apiKey.name}"`}
          addedModelValues={rules.allowModels || []}
          closeOnSelect={false}
        />
      )}
    </div>
  );
}

KeyRoutingRules.propTypes = {
  apiKey: PropTypes.shape({
    id: PropTypes.string.isRequired,
    name: PropTypes.string,
    keyGroup: PropTypes.string,
    keyTemplate: PropTypes.string,
    routingRules: PropTypes.object,
  }).isRequired,
  templates: PropTypes.arrayOf(PropTypes.shape({ id: PropTypes.string, name: PropTypes.string, rules: PropTypes.object })),
  onTemplatesChange: PropTypes.func.isRequired,
  onUpdate: PropTypes.func.isRequired,
};
