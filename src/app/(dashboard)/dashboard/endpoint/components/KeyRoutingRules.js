"use client";

import CompactSelect from "@/shared/components/CompactSelect";
// Fase C (item 28+30) — aturan routing per kunci API: grup, templat, dan
// aturan key sendiri. Templat = kumpulan aturan yang dipakai banyak key;
// aturan key MEMPERSempit templat (irisan untuk allow-list, min untuk
// maxPower). Aturan hanya ditegakkan bila flag keyRoutingRulesEnabled di
// halaman Routing menyala — bila mati, panel ini hanya menyimpan data.
//
// Item 2–6 (2 Des 2026): dipecah jadi bagian berjudul "Aturan routing" dan
// "Templat", keduanya dilipat secara bawaan; penjelasan panjang jadi hint
// singkat + "Cara kerja" yang bisa dilipat; label tombol Bahasa Indonesia;
// "Hapus aturan key" pindah ke footer bagian Aturan routing.
import { useState } from "react";
import PropTypes from "prop-types";
import { ModelSelectModal } from "@/shared/components";

const TIERS = [
  { value: "light", label: "Ringan" },
  { value: "medium", label: "Sedang" },
  { value: "heavy", label: "Berat" },
];

const inputClass =
  "w-full rounded-lg border border-black/10 bg-transparent px-2 py-1.5 text-xs text-text-main motion-safe:transition focus:border-primary/50 focus:outline-none dark:border-white/10";
const labelClass = "flex flex-col gap-1 text-xs font-medium text-text-muted";

function listFromText(text) {
  return String(text || "").split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
}

// Bagian berjudul yang bisa dilipat, dengan animasi buka/tutup halus
// (dihormati prefers-reduced-motion lewat motion-safe:).
function CollapsibleSection({ icon, iconClass, title, badge, open, onToggle, testId, children }) {
  return (
    <section
      className="rounded-2xl border border-black/[0.06] bg-black/[0.02] motion-safe:transition-colors dark:border-white/[0.08] dark:bg-white/[0.03]"
      data-testid={testId}
      aria-label={title}
    >
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex w-full items-center gap-2 rounded-2xl p-3 text-left motion-safe:transition hover:bg-black/[0.02] sm:p-4 dark:hover:bg-white/[0.03]"
      >
        <span className={`flex size-7 shrink-0 items-center justify-center rounded-lg ${iconClass}`}>
          <span className="material-symbols-outlined text-[16px]">{icon}</span>
        </span>
        <span className="text-sm font-semibold text-text-main">{title}</span>
        {badge}
        <span
          className={`material-symbols-outlined ml-auto shrink-0 text-[20px] text-text-muted motion-safe:transition-transform motion-safe:duration-300 ${open ? "rotate-180" : ""}`}
        >
          expand_more
        </span>
      </button>
      <div
        className="grid motion-safe:transition-[grid-template-rows] motion-safe:duration-300 motion-safe:ease-in-out"
        style={{ gridTemplateRows: open ? "1fr" : "0fr" }}
        aria-hidden={!open}
        inert={!open}
      >
        <div className="overflow-hidden">
          <div className="px-3 pb-3 sm:px-4 sm:pb-4">{children}</div>
        </div>
      </div>
    </section>
  );
}

CollapsibleSection.propTypes = {
  icon: PropTypes.string.isRequired,
  iconClass: PropTypes.string.isRequired,
  title: PropTypes.string.isRequired,
  badge: PropTypes.node,
  open: PropTypes.bool.isRequired,
  onToggle: PropTypes.func.isRequired,
  testId: PropTypes.string,
  children: PropTypes.node,
};

export default function KeyRoutingRules({ apiKey, templates, onTemplatesChange, onUpdate }) {
  const rules = apiKey.routingRules || {};
  const [groupDraft, setGroupDraft] = useState(apiKey.keyGroup || "");
  const [allowCombosDraft, setAllowCombosDraft] = useState((rules.allowCombos || []).join(", "));
  const [pickerOpen, setPickerOpen] = useState(false);
  const [activeProviders, setActiveProviders] = useState([]);
  const [modelAliases, setModelAliases] = useState({});
  const [newTemplateName, setNewTemplateName] = useState("");
  const [newTemplateMaxPower, setNewTemplateMaxPower] = useState("");
  const [busy, setBusy] = useState(false);
  // Item 3: aturan routing (dan templat) dilipat secara bawaan.
  const [routingOpen, setRoutingOpen] = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [howItWorksOpen, setHowItWorksOpen] = useState(false);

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
  const clearRules = () => {
    if (!window.confirm(`Hapus semua aturan routing khusus key "${apiKey.name}"? Grup dan templat tidak ikut terhapus.`)) return;
    save({ routingRules: null });
  };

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
  const templateList = templates || [];

  return (
    <>
      <CollapsibleSection
        icon="alt_route"
        iconClass="bg-violet-500/10 text-violet-600 dark:text-violet-300"
        title="Aturan routing"
        testId="key-routing-rules"
        open={routingOpen}
        onToggle={() => setRoutingOpen((v) => !v)}
        badge={
          hasRules ? (
            <span className="rounded-full bg-violet-500/10 px-2 py-0.5 text-[11px] font-medium text-violet-600 dark:text-violet-300">
              Ada aturan khusus
            </span>
          ) : null
        }
      >
        {/* Item 4: hint singkat; detail di "Cara kerja" yang bisa dilipat. */}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <p className="text-xs text-text-muted">Kosong = tanpa batasan.</p>
          <button
            type="button"
            onClick={() => setHowItWorksOpen((v) => !v)}
            aria-expanded={howItWorksOpen}
            className="inline-flex items-center gap-0.5 text-xs font-medium text-primary motion-safe:transition hover:underline"
          >
            Cara kerja
            <span
              className={`material-symbols-outlined text-[14px] motion-safe:transition-transform motion-safe:duration-300 ${howItWorksOpen ? "rotate-180" : ""}`}
            >
              expand_more
            </span>
          </button>
        </div>
        <div
          className="grid motion-safe:transition-[grid-template-rows] motion-safe:duration-300 motion-safe:ease-in-out"
          style={{ gridTemplateRows: howItWorksOpen ? "1fr" : "0fr" }}
          aria-hidden={!howItWorksOpen}
          inert={!howItWorksOpen}
        >
          <div className="overflow-hidden">
            <p className="mt-1 rounded-xl bg-black/[0.03] p-2.5 text-[11px] leading-relaxed text-text-muted dark:bg-white/[0.04]">
              Aturan key mempersempit templat: daftar izin adalah irisan keduanya, dan power maks mengambil nilai
              terkecil. Aturan hanya ditegakkan bila &quot;aturan routing per key&quot; di halaman Routing menyala;
              bila mati, pengaturan di sini hanya tersimpan.
            </p>
          </div>
        </div>

        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className={labelClass}>
            Grup
            <input
              value={groupDraft}
              onChange={(e) => setGroupDraft(e.target.value)}
              onBlur={() => { if (groupDraft !== (apiKey.keyGroup || "")) save({ keyGroup: groupDraft.trim() || null }); }}
              placeholder="mis. tim-a"
              className={inputClass}
            />
          </label>
          <label className={labelClass}>
            Templat
            <CompactSelect
              value={apiKey.keyTemplate || ""}
              onChange={(e) => save({ keyTemplate: e.target.value || null })}
              className={inputClass}
            >
              <option value="">— tanpa templat —</option>
              {templateList.map((t) => (
                <option key={t.id} value={t.name}>{t.name}</option>
              ))}
            </CompactSelect>
          </label>
          <label className={labelClass}>
            Combo diizinkan (pisah koma)
            <input
              value={allowCombosDraft}
              onChange={(e) => setAllowCombosDraft(e.target.value)}
              onBlur={() => saveRules({ allowCombos: listFromText(allowCombosDraft) })}
              placeholder="mis. Ny-b, t22-ref"
              className={`${inputClass} font-mono`}
            />
          </label>
          <div className={labelClass}>
            <span>Model diizinkan</span>
            <span className="flex flex-wrap items-center gap-1">
              {(rules.allowModels || []).map((m) => (
                <span key={m} className="inline-flex items-center gap-1 rounded-xl border border-primary/30 bg-primary/10 px-2 py-0.5 font-mono text-xs text-text-main">
                  {m}
                  <button
                    type="button"
                    onClick={() => saveRules({ allowModels: (rules.allowModels || []).filter((e) => e !== m) })}
                    className="rounded text-text-muted motion-safe:transition hover:text-red-500"
                    title={`Hapus ${m} dari model diizinkan`}
                    aria-label={`Hapus ${m} dari model diizinkan`}
                  >
                    <span className="material-symbols-outlined leading-none" style={{ fontSize: "12px" }}>close</span>
                  </button>
                </span>
              ))}
              <button
                type="button"
                onClick={openPicker}
                className="inline-flex items-center gap-0.5 rounded-xl border border-dashed border-black/10 px-2 py-0.5 text-xs font-medium text-primary motion-safe:transition hover:border-primary/50 dark:border-white/10"
              >
                <span className="material-symbols-outlined leading-none" style={{ fontSize: "14px" }}>add</span>
                Tambah model
              </button>
            </span>
          </div>
          <div className={labelClass}>
            <span>Tingkat diizinkan</span>
            <span className="flex flex-wrap gap-1">
              {TIERS.map((tier) => {
                const on = (rules.allowTiers || []).includes(tier.value);
                return (
                  <button
                    key={tier.value}
                    type="button"
                    aria-pressed={on}
                    onClick={() => {
                      const current = rules.allowTiers || [];
                      saveRules({ allowTiers: on ? current.filter((e) => e !== tier.value) : [...current, tier.value] });
                    }}
                    className={`rounded-xl border px-2.5 py-1 text-xs font-medium motion-safe:transition ${on ? "border-primary/50 bg-primary/10 text-primary" : "border-black/10 text-text-muted hover:border-primary/40 dark:border-white/10"}`}
                  >
                    {tier.label}
                  </button>
                );
              })}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className={labelClass}>
              Power maks
              <input
                type="number"
                min={1}
                max={10}
                value={rules.maxPower ?? ""}
                onChange={(e) => saveRules({ maxPower: e.target.value === "" ? null : Number(e.target.value) })}
                placeholder="1–10"
                className={inputClass}
              />
            </label>
            <label className={labelClass}>
              Default tingkat
              <CompactSelect
                value={rules.defaultTier || ""}
                onChange={(e) => saveRules({ defaultTier: e.target.value || null })}
                className={inputClass}
              >
                <option value="">— tidak ada —</option>
                {TIERS.map((tier) => (<option key={tier.value} value={tier.value}>{tier.label}</option>))}
              </CompactSelect>
            </label>
          </div>
        </div>

        {/* Item 6: aksi hapus di footer bagian, bukan nyempil di tengah field. */}
        {hasRules && (
          <div className="mt-4 flex justify-end border-t border-black/[0.06] pt-3 dark:border-white/[0.08]">
            <button
              type="button"
              onClick={clearRules}
              disabled={busy}
              className="inline-flex items-center gap-1 rounded-xl border border-red-500/30 px-3 py-1.5 text-xs font-medium text-red-600 motion-safe:transition hover:bg-red-500/10 disabled:opacity-60 dark:text-red-300"
            >
              <span className="material-symbols-outlined text-[14px]">delete</span>
              Hapus aturan key
            </button>
          </div>
        )}
      </CollapsibleSection>

      <CollapsibleSection
        icon="content_copy"
        iconClass="bg-teal-500/10 text-teal-600 dark:text-teal-300"
        title="Templat"
        testId="key-templates"
        open={templatesOpen}
        onToggle={() => setTemplatesOpen((v) => !v)}
        badge={
          <span className="rounded-full bg-teal-500/10 px-2 py-0.5 text-[11px] font-medium text-teal-600 dark:text-teal-300">
            {templateList.length === 0 ? "Belum ada" : `${templateList.length} templat`}
          </span>
        }
      >
        <p className="text-xs text-text-muted">Kumpulan aturan yang bisa dipakai banyak key.</p>
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {templateList.length === 0 && <span className="text-xs text-text-muted">Belum ada templat.</span>}
          {templateList.map((t) => (
            <span key={t.id} className="inline-flex items-center gap-1 rounded-xl border border-black/10 px-2 py-0.5 text-xs text-text-main dark:border-white/10" title={JSON.stringify(t.rules || {})}>
              {t.name}
              {t.rules?.maxPower ? ` (power ≤ ${t.rules.maxPower})` : ""}
              <button
                type="button"
                onClick={() => deleteTemplate(t.name)}
                className="rounded text-text-muted motion-safe:transition hover:text-red-500"
                title={`Hapus templat ${t.name}`}
                aria-label={`Hapus templat ${t.name}`}
              >
                <span className="material-symbols-outlined leading-none" style={{ fontSize: "12px" }}>close</span>
              </button>
            </span>
          ))}
        </div>
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-[1fr_auto_auto] sm:items-end">
          <label className={labelClass}>
            Nama templat baru
            <input
              value={newTemplateName}
              onChange={(e) => setNewTemplateName(e.target.value)}
              placeholder="mis. tim-a-ringan"
              className={inputClass}
            />
          </label>
          <label className={labelClass}>
            Power maks
            <input
              type="number" min={1} max={10}
              value={newTemplateMaxPower}
              onChange={(e) => setNewTemplateMaxPower(e.target.value)}
              placeholder="opsional"
              className={`${inputClass} sm:w-24`}
            />
          </label>
          <button
            type="button"
            onClick={createTemplate}
            disabled={busy || !newTemplateName.trim()}
            className="inline-flex items-center justify-center gap-0.5 rounded-xl border border-dashed border-black/10 px-3 py-1.5 text-xs font-medium text-primary motion-safe:transition hover:border-primary/50 disabled:opacity-60 dark:border-white/10"
          >
            <span className="material-symbols-outlined leading-none" style={{ fontSize: "14px" }}>add</span>
            Buat templat
          </button>
        </div>
      </CollapsibleSection>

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
    </>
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
