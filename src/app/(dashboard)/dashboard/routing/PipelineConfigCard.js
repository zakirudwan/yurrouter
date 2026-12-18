"use client";

// UI config pipeline per combo (cache / guardrails / RTK / Persona /
// GCF / Web Executors / prompt cache). Fairshare global TIDAK di sini —
// rumahnya Endpoint & Key (batas per API key), kartu ini hanya menaut.
// Disimpan ke settings.comboStrategies[<nama>].pipeline
// lewat PATCH /api/settings (dinormalisasi server
// di pipelineSettings.js). Nama yang diisi bisa nama combo ATAU nama
// model langsung — chatPipeline memakai nama yang diminta client.
//
// Flag tiap fitur default OFF dan tetap gerbang utama (dinyalakan di
// Settings > Fitur atau env): kartu ini hanya opt-in per combo.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, Card, Input, Select, Toggle } from "@/shared/components";
import { isEnabled, setSettingsFlags } from "@/lib/yur/featureFlags";
import {
  RTK_STYLES,
  applyPipelineToComboStrategies,
  pipelineFormFromPipeline,
  pipelineFromForm,
} from "@/lib/yur/pipelineSettings";

const FEATURES = [
  {
    key: "cache",
    flag: "responseCache",
    env: "YUR_FEATURE_RESPONSE_CACHE",
    title: "Cache respons",
    hint: "Respons non-stream yang sama persis dilayani dari cache (per API key, tidak pernah lintas key). Hanya request deterministik tanpa tools.",
  },
  {
    key: "guardrails",
    flag: "guardrails",
    env: "YUR_FEATURE_GUARDRAILS",
    title: "Guardrails schema",
    hint: "Validasi JSON-schema request (inbound) dan respons (outbound). Aktif hanya bila minimal satu schema diisi. Shadow mencatat pelanggaran, enforce menolak.",
  },
  {
    key: "rtk",
    flag: "rtk",
    env: "YUR_FEATURE_RTK",
    title: "RTK per combo — hemat token tool",
    hint: "Khusus combo ini: kompres hasil tool yang panjang sebelum dikirim ke model, plus directive gaya jawaban opsional. Saklar RTK global (semua request) ada di Token Saver — ini bukan duplikatnya, cakupannya per combo.",
  },
  {
    key: "persona",
    flag: "persona",
    env: "YUR_FEATURE_PERSONA",
    title: "Persona",
    hint: "Sisipkan prompt preset buatanmu sebagai system terdepan untuk combo ini. Persona per model/provider/combo diatur di Pengaturan (Profile) > Persona, prioritas combo > provider > model. Tidak ada preset bawaan — isi sendiri di bawah.",
  },
  {
    key: "gcf",
    flag: "gcf",
    env: "YUR_FEATURE_GCF",
    title: "GCF — padatkan tool-output",
    hint: "Tool-output JSON tabular dipadatkan sebelum dikirim ke model; bukan JSON / tidak lebih kecil = teks asli.",
  },
  {
    key: "webExecutors",
    flag: "webExecutors",
    env: "YUR_FEATURE_WEB_EXECUTORS",
    title: "Web Executors — pool sesi web",
    hint: "Ambil slot pool sesi web sebelum dispatch; pool penuh/cooldown = target dilewati sementara. ToS-adjacent.",
  },
  {
    key: "promptCache",
    flag: "promptCache",
    env: "YUR_FEATURE_PROMPT_CACHE",
    title: "Prompt cache — afinitas + cache_control",
    hint: "Penanda cache_control dipertahankan melewati transform, dan urutan anggota combo fallback menempel ke model yang sama untuk prefix yang sama.",
  },
];

function FlagChip({ flag }) {
  const on = isEnabled(flag);
  return (
    <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${on ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400" : "bg-surface-2 text-text-muted"}`}>
      flag {on ? "nyala" : "mati"}
    </span>
  );
}

function Section({ feature, enabled, onToggle, children }) {
  return (
    <div className="rounded-[10px] border border-border-subtle p-3 sm:p-4">
      <div className="flex flex-wrap items-center gap-2">
        <Toggle checked={enabled} onChange={onToggle} label={feature.title} />
        <FlagChip flag={feature.flag} />
      </div>
      <p className="mt-1.5 text-[13px] leading-snug text-text-muted">
        {feature.hint}{" "}
        <span className="whitespace-nowrap">Flag server: <code className="break-all">{feature.env}</code></span>
      </p>
      {enabled && <div className="mt-3 flex flex-col gap-3">{children}</div>}
    </div>
  );
}

const textareaClass =
  "w-full min-w-0 rounded-[10px] border border-transparent bg-surface-2 px-3 py-2.5 font-mono text-[13px] text-text-main placeholder-text-muted/70 focus:border-brand-500/40 focus:outline-none focus:ring-2 focus:ring-brand-500/30";

export default function PipelineConfigCard() {
  const [comboNames, setComboNames] = useState([]);
  const [strategies, setStrategies] = useState({});
  const [comboName, setComboName] = useState("");
  const [form, setForm] = useState(() => pipelineFormFromPipeline(null));
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const comboNameRef = useRef("");
  const [rtkCatalog, setRtkCatalog] = useState(null);
  const [rtkCatalogError, setRtkCatalogError] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [combosRes, settingsRes] = await Promise.all([
        fetch("/api/combos", { cache: "no-store" }),
        fetch("/api/settings", { cache: "no-store" }),
      ]);
      const combosData = combosRes.ok ? await combosRes.json() : {};
      const settingsData = settingsRes.ok ? await settingsRes.json() : {};
      if (settingsData.featureFlags) setSettingsFlags(settingsData.featureFlags);
      const names = (combosData.combos || []).map((c) => c.name).filter(Boolean);
      const map = settingsData.comboStrategies || {};
      setComboNames(names);
      setStrategies(map);
      const next = comboNameRef.current || names[0] || Object.keys(map)[0] || "";
      comboNameRef.current = next;
      setComboName(next);
      setForm(pipelineFormFromPipeline(map[next]?.pipeline));
    } catch (err) {
      setError(err?.message || "gagal memuat config pipeline");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    let alive = true;
    fetch("/api/yur/rtk/filters", { cache: "no-store" })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data?.error || "gagal memuat katalog filter RTK");
        if (alive) setRtkCatalog(data);
      })
      .catch((err) => { if (alive) setRtkCatalogError(err?.message || "gagal memuat katalog filter RTK"); });
    return () => { alive = false; };
  }, []);

  const pickCombo = (name) => {
    comboNameRef.current = name;
    setComboName(name);
    setNotice(null);
    setError(null);
    setForm(pipelineFormFromPipeline(strategies[name]?.pipeline));
  };

  const patch = (partial) => setForm((prev) => ({ ...prev, ...partial }));

  const configuredNames = useMemo(
    () => Object.entries(strategies)
      .filter(([, entry]) => entry && typeof entry === "object" && entry.pipeline)
      .map(([name]) => name),
    [strategies],
  );

  async function save() {
    const name = comboName.trim();
    if (!name) {
      setError("Isi nama combo (atau nama model) dulu.");
      return;
    }
    const { value, error: formError } = pipelineFromForm(form);
    if (formError) {
      setError(formError);
      return;
    }
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      // Baca ulang settings: PATCH mengganti seluruh comboStrategies,
      // jadi gabungkan ke peta terbaru supaya config combo lain dan
      // field strategi lain tidak tertimpa salinan lama di halaman ini.
      const freshRes = await fetch("/api/settings", { cache: "no-store" });
      const fresh = freshRes.ok ? await freshRes.json() : {};
      const updated = applyPipelineToComboStrategies(fresh.comboStrategies || {}, name, value);
      const res = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ comboStrategies: updated }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || "gagal menyimpan config pipeline");
      setStrategies(data.comboStrategies || updated);
      setNotice(
        value
          ? `Pipeline untuk "${name}" tersimpan. Berlaku setelah flag servernya dinyalakan.`
          : `Pipeline untuk "${name}" dimatikan semua.`,
      );
    } catch (err) {
      setError(err?.message || "gagal menyimpan config pipeline");
    } finally {
      setSaving(false);
    }
  }

  const [cacheF, guardrailsF, rtkF, personaF, gcfF, webExecF, promptCacheF] = FEATURES;
  const rtkAllIds = (rtkCatalog?.filters || []).map((f) => f.id);
  // Set efektif = filters ∩ categories (semantik AND server); tanpa
  // keduanya = semua. Katalog belum termuat + categories saja: tampilkan
  // belum tahu (null hanya bila benar-benar semua).
  const rtkSelected = (() => {
    if (form.rtkFilters === undefined && form.rtkCategories === undefined) return null;
    const byFilter = form.rtkFilters === undefined ? null : new Set(form.rtkFilters);
    const byCategory = form.rtkCategories === undefined ? null
      : new Set((rtkCatalog?.filters || []).filter((f) => form.rtkCategories.includes(f.category)).map((f) => f.id));
    if (byFilter && byCategory) return new Set([...byFilter].filter((id) => byCategory.has(id)));
    return byFilter || byCategory || new Set();
  })();
  const toggleRtkFilter = (id) => {
    const current = rtkSelected === null ? new Set(rtkAllIds) : new Set(rtkSelected);
    if (current.has(id)) current.delete(id); else current.add(id);
    // Satu dimensi saja: picker menulis filters, categories dibersihkan
    // supaya semantik AND tidak membingungkan.
    patch({ rtkFilters: [...current], rtkCategories: undefined });
  };

  return (
    <Card
      padding="sm"
      className="min-w-0 overflow-hidden"
      title="Pipeline per combo"
      subtitle="Cache, guardrails, RTK, Persona, GCF, Web Executors, dan prompt cache per combo — opt-in, flag tetap default mati"
    >
      <div className="flex flex-col gap-4">
        <p className="text-[13px] leading-snug text-text-muted">
          Pilih combo, nyalakan fitur yang mau dipakai untuk combo itu, lalu simpan.
          Fitur baru benar-benar jalan setelah flag-nya dinyalakan di Settings &gt; Fitur
          (chip &quot;flag mati&quot; = belum jalan, config-nya saja yang tersimpan).
        </p>

        <div className="flex flex-wrap items-end gap-3">
          <div className="w-full min-w-0 max-w-[320px]">
            <Input
              label="Nama combo / model"
              value={comboName}
              onChange={(e) => pickCombo(e.target.value)}
              placeholder="mis. Main"
              list="pipeline-combo-names"
              disabled={loading || saving}
            />
            <datalist id="pipeline-combo-names">
              {comboNames.map((name) => <option key={name} value={name} />)}
            </datalist>
          </div>
          {configuredNames.length > 0 && (
            <p className="pb-2 text-[13px] text-text-muted">
              Sudah dikonfigurasi: {configuredNames.join(", ")}
            </p>
          )}
        </div>

        <Section feature={cacheF} enabled={form.cacheEnabled} onToggle={(v) => patch({ cacheEnabled: v })}>
          <Input
            label="Temperature maksimum yang boleh di-cache"
            type="number"
            step="0.1"
            min="0"
            max="2"
            value={form.cacheMaxTemperature}
            onChange={(e) => patch({ cacheMaxTemperature: e.target.value })}
            hint="0 = hanya request deterministik (paling aman)."
            className="w-full min-w-0 max-w-[280px]"
          />
        </Section>

        <Section feature={guardrailsF} enabled={form.guardrailsEnabled} onToggle={(v) => patch({ guardrailsEnabled: v })}>
          <div className="flex flex-wrap gap-3">
            <Select
              label="Mode"
              value={form.guardrailsMode}
              onChange={(e) => patch({ guardrailsMode: e.target.value })}
              options={[
                { value: "shadow", label: "Shadow — catat saja" },
                { value: "enforce", label: "Enforce — tolak pelanggaran" },
              ]}
              className="w-full min-w-0 max-w-[260px]"
            />
            <Select
              label="Target schema outbound"
              value={form.guardrailsOutboundTarget}
              onChange={(e) => patch({ guardrailsOutboundTarget: e.target.value })}
              options={[
                { value: "body", label: "Body respons utuh" },
                { value: "content", label: "Isi content saja" },
              ]}
              className="w-full min-w-0 max-w-[260px]"
            />
          </div>
          <label className="flex min-w-0 flex-col gap-1.5">
            <span className="text-sm font-medium text-text-main">Schema inbound (JSON, boleh kosong)</span>
            <textarea
              className={textareaClass}
              rows={5}
              value={form.guardrailsInboundSchema}
              onChange={(e) => patch({ guardrailsInboundSchema: e.target.value })}
              placeholder={'{"type":"object","required":["messages"]}'}
              spellCheck={false}
            />
          </label>
          <label className="flex min-w-0 flex-col gap-1.5">
            <span className="text-sm font-medium text-text-main">Schema outbound (JSON, boleh kosong)</span>
            <textarea
              className={textareaClass}
              rows={5}
              value={form.guardrailsOutboundSchema}
              onChange={(e) => patch({ guardrailsOutboundSchema: e.target.value })}
              placeholder={'{"type":"object","required":["choices"]}'}
              spellCheck={false}
            />
          </label>
          {form.guardrailsEnabled && !form.guardrailsInboundSchema.trim() && !form.guardrailsOutboundSchema.trim() && (
            <p className="text-[13px] text-amber-600 dark:text-amber-400">
              Belum ada schema — guardrails tersimpan tapi tidak memvalidasi apa pun sampai schema diisi.
            </p>
          )}
        </Section>

        <Section feature={rtkF} enabled={form.rtkEnabled} onToggle={(v) => patch({ rtkEnabled: v })}>
          <div className="flex flex-wrap gap-3">
            <Select
              label="Gaya jawaban"
              value={form.rtkStyle}
              onChange={(e) => patch({ rtkStyle: e.target.value })}
              options={[
                { value: "", label: "Tanpa directive gaya" },
                ...RTK_STYLES.map((style) => ({ value: style, label: style })),
              ]}
              className="w-full min-w-0 max-w-[260px]"
            />
            <Input
              label="Baris maksimum hasil tool"
              type="number"
              min="0"
              value={form.rtkMaxLines}
              onChange={(e) => patch({ rtkMaxLines: e.target.value })}
              hint="0 = bawaan filter."
              className="w-full min-w-0 max-w-[240px]"
            />
          </div>
          <div className="flex min-w-0 flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium text-text-main">Filter RTK{rtkCatalog ? ` (${rtkAllIds.length})` : ""}</span>
              <span className="text-xs text-text-muted">
                {!rtkCatalog ? "Memuat katalog…" : rtkSelected === null ? "Semua filter aktif" : `${rtkSelected.size} dari ${rtkAllIds.length} aktif`}
              </span>
              <button type="button" disabled={!rtkCatalog} className="min-h-[44px] rounded-[10px] bg-surface-2 px-3 text-[13px] font-medium disabled:opacity-50"
                onClick={() => patch({ rtkFilters: undefined, rtkCategories: undefined })}>Semua</button>
              <button type="button" disabled={!rtkCatalog} className="min-h-[44px] rounded-[10px] bg-surface-2 px-3 text-[13px] font-medium disabled:opacity-50"
                onClick={() => patch({ rtkFilters: [], rtkCategories: undefined })}>Tidak ada</button>
            </div>
            {form.rtkCategories !== undefined && (
              <p className="text-[13px] text-amber-600 dark:text-amber-400">
                Combo ini memakai allowlist kategori dari API; mengubah picker akan menggantinya dengan daftar filter.
              </p>
            )}
            {rtkCatalogError && <p className="text-[13px] text-red-500">{rtkCatalogError}</p>}
            {!rtkCatalog && !rtkCatalogError && <p className="text-[13px] text-text-muted">Memuat katalog filter…</p>}
            {rtkCatalog && (rtkCatalog.categories || []).map((cat) => (
              <fieldset key={cat} className="min-w-0">
                <legend className="text-xs font-semibold uppercase tracking-wide text-text-muted">{cat}</legend>
                <div className="mt-1 grid grid-cols-1 gap-1 sm:grid-cols-2">
                  {rtkCatalog.filters.filter((f) => f.category === cat).map((f) => (
                    <label key={f.id} className="flex min-h-[44px] min-w-0 items-center gap-2 rounded-[10px] bg-surface-2 px-3 py-2">
                      <input type="checkbox" className="h-5 w-5 shrink-0"
                        checked={rtkSelected === null || rtkSelected.has(f.id)}
                        onChange={() => toggleRtkFilter(f.id)} />
                      <span className="min-w-0">
                        <span className="block truncate text-[13px] font-medium text-text-main">{f.label}</span>
                        <span className="block truncate text-xs text-text-muted">{f.id}</span>
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>
            ))}
          </div>
        </Section>

        <Section feature={personaF} enabled={form.personaEnabled} onToggle={(v) => patch({ personaEnabled: v })}>
          <label className="flex min-w-0 flex-col gap-1.5">
            <span className="text-sm font-medium text-text-main">Preset persona (array JSON)</span>
            <textarea
              className={textareaClass}
              rows={6}
              value={form.personaPresets}
              onChange={(e) => patch({ personaPresets: e.target.value })}
              placeholder={'[{"id":"ringkas","name":"Ringkas","prompt":"Jawab singkat dan langsung ke inti.","keywords":["Main"]}]'}
              spellCheck={false}
            />
            <span className="text-xs leading-snug text-text-muted">
              Tiap preset: id, name, prompt, keywords (nama combo/model yang cocok), excludes.
              Preset tanpa prompt dibuang saat disimpan.
            </span>
          </label>
          {form.personaEnabled && form.personaPresets.trim() === "[]" && (
            <p className="text-[13px] text-amber-600 dark:text-amber-400">
              Belum ada preset — persona tersimpan tapi tidak menyisipkan apa pun sampai preset diisi.
            </p>
          )}
        </Section>

        <Section feature={gcfF} enabled={form.gcfEnabled} onToggle={(v) => patch({ gcfEnabled: v })}>
          <p className="text-[13px] leading-snug text-text-muted">
            Tanpa pengaturan tambahan — berlaku untuk pesan tool combo ini.
          </p>
        </Section>

        <Section feature={webExecF} enabled={form.webExecutorsEnabled} onToggle={(v) => patch({ webExecutorsEnabled: v })}>
          <Input
            label="Account ID pool (opsional)"
            value={form.webExecutorsAccountId}
            onChange={(e) => patch({ webExecutorsAccountId: e.target.value })}
            hint="Kosong = pakai ID API key pemanggil sebagai identitas slot."
            className="w-full min-w-0 max-w-[320px]"
          />
        </Section>

        <Section feature={promptCacheF} enabled={form.promptCacheEnabled} onToggle={(v) => patch({ promptCacheEnabled: v })}>
          <p className="text-[13px] leading-snug text-text-muted">
            Tanpa pengaturan tambahan — afinitas hanya mengurutkan ulang strategi fallback;
            strategi round-robin/smart/fusion tidak disentuh.
          </p>
        </Section>

        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={save} disabled={loading || saving}>
            {saving ? "Menyimpan…" : "Simpan pipeline combo"}
          </Button>
          {notice && <p className="min-w-0 text-sm text-text-muted">{notice}</p>}
        </div>
        {error && <p className="text-sm text-red-500">{error}</p>}

        <p className="border-t border-border-subtle pt-4 text-[13px] leading-snug text-text-muted">
          Fairshare per API key (mode + batas token global) diatur di{" "}
          <a href="/dashboard/endpoint" className="text-primary underline hover:opacity-80">
            Endpoint &amp; Key
          </a>{" "}
          — satu tempat saja, tidak digandakan di kartu pipeline ini.
        </p>
      </div>
    </Card>
  );
}
