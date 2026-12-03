"use client";

// YurRouter — kontrol Persona inline: tempel preset persona
// (settings.persona yang sama dengan kartu Persona di Pengaturan) tanpa
// pindah halaman. Dipakai di tiga tempat:
//   model    -> menu gear kartu model (kunci "provider/model")
//   provider -> header halaman provider (kunci id provider)
//   combo    -> samping tombol Edit/Sunting combo (kunci nama combo)
// Prioritas resolusi tetap combo > provider > model; binding mati =
// opt-out yang mengalahkan scope di bawahnya. Persona baru berlaku
// setelah flag Persona dinyalakan di Pengaturan.
//
// Semua instance berbagi satu cache /api/settings (halaman Combo bisa
// punya banyak kartu) dan saling diberi tahu setelah salah satu menyimpan.

import { useCallback, useEffect, useState } from "react";
import PropTypes from "prop-types";
import Link from "next/link";
import Button from "./Button";
import Input from "./Input";
import Modal from "./Modal";
import Select from "./Select";
import Toggle from "./Toggle";
import {
  applyPersonaBinding,
  getPersonaBinding,
  normalizePersonaSettings,
} from "@/lib/yur/pipelineSettings";

const SCOPE_META = {
  combo: {
    label: "combo",
    hint: "Semua isi combo ini kena persona-nya. Prioritas tertinggi (combo > provider > model).",
  },
  provider: {
    label: "provider",
    hint: "Semua model provider ini kena. Kalah dari binding combo, menang atas binding model.",
  },
  model: {
    label: "model",
    hint: "Hanya model ini yang kena. Kalah dari binding combo dan provider.",
  },
};

let personaCache = null; // { persona, flagOn }
let personaInflight = null;
const personaListeners = new Set();

function publishPersonaCache(next) {
  personaCache = next;
  personaListeners.forEach((listener) => listener(next));
}

async function loadPersonaSettings(force = false) {
  if (personaCache && !force) return personaCache;
  if (personaInflight && !force) return personaInflight;
  personaInflight = (async () => {
    const res = await fetch("/api/settings", { cache: "no-store" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Gagal memuat persona");
    const next = {
      persona: normalizePersonaSettings(data.persona).value,
      flagOn: Boolean(data.featureFlagsEffective?.persona),
    };
    publishPersonaCache(next);
    return next;
  })();
  try {
    return await personaInflight;
  } finally {
    personaInflight = null;
  }
}

const textareaClass =
  "w-full min-w-0 rounded-[10px] border border-transparent bg-surface-2 px-3 py-2.5 text-[13px] text-text-main placeholder-text-muted/70 focus:border-brand-500/40 focus:outline-none focus:ring-2 focus:ring-brand-500/30";

export default function PersonaInlineControl({ scope, bindingKey, variant = "pill" }) {
  const [cache, setCache] = useState(personaCache);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [presetChoice, setPresetChoice] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [newName, setNewName] = useState("");
  const [newPrompt, setNewPrompt] = useState("");
  const [message, setMessage] = useState({ type: "", text: "" });

  useEffect(() => {
    const listener = (next) => setCache(next);
    personaListeners.add(listener);
    loadPersonaSettings().catch(() => {});
    return () => personaListeners.delete(listener);
  }, []);

  const binding = cache ? getPersonaBinding(cache.persona, scope, bindingKey) : null;
  const activePreset = binding
    ? cache.persona.presets.find((p) => p.id === binding.presetId) || null
    : null;
  const meta = SCOPE_META[scope] || SCOPE_META.model;

  const openModal = useCallback(async () => {
    setOpen(true);
    setMessage({ type: "", text: "" });
    setNewName("");
    setNewPrompt("");
    setLoading(true);
    try {
      const fresh = await loadPersonaSettings(true);
      const current = getPersonaBinding(fresh.persona, scope, bindingKey);
      setPresetChoice(current?.presetId || "");
      setEnabled(current ? current.enabled !== false : true);
    } catch (e) {
      setMessage({ type: "error", text: e?.message || "Gagal memuat persona" });
    } finally {
      setLoading(false);
    }
  }, [scope, bindingKey]);

  async function save() {
    if (!cache) return;
    const isNew = presetChoice === "__new__";
    const { value, error } = applyPersonaBinding(
      cache.persona,
      scope,
      bindingKey,
      presetChoice === ""
        ? null
        : { presetId: isNew ? "" : presetChoice, enabled },
      isNew ? { name: newName, prompt: newPrompt } : null,
    );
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
      publishPersonaCache({
        persona: normalizePersonaSettings(data.persona).value,
        flagOn: Boolean(data.featureFlagsEffective?.persona),
      });
      setOpen(false);
    } catch (e) {
      setMessage({ type: "error", text: e?.message || "Gagal menyimpan persona" });
    } finally {
      setSaving(false);
    }
  }

  const presetOptions = [
    { value: "", label: "(tidak ada binding)" },
    ...(cache?.persona.presets || []).map((p) => ({
      value: p.id,
      label: p.name ? `${p.name} (${p.id})` : p.id,
    })),
    { value: "__new__", label: "+ Preset baru…" },
  ];

  const statusText = !binding
    ? "Persona"
    : binding.enabled === false
      ? "Persona (mati)"
      : `Persona: ${activePreset?.name || binding.presetId}`;
  const title = `Persona ${meta.label} ${bindingKey}${binding ? ` — ${statusText}` : ""}`;

  return (
    <>
      {variant === "combo-action" ? (
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); openModal(); }}
          className={`flex flex-col items-center rounded px-2 py-1 transition-colors hover:bg-black/5 hover:text-primary dark:hover:bg-white/5 ${
            binding && binding.enabled !== false ? "text-violet-500" : "text-text-muted"
          }`}
          title={title}
          aria-label={title}
        >
          <span className="material-symbols-outlined text-[18px]">theater_comedy</span>
          <span className="text-[10px] leading-tight">Persona</span>
        </button>
      ) : variant === "row" ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-text-muted">Persona</span>
          <button
            type="button"
            onClick={openModal}
            className={`inline-flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
              binding && binding.enabled !== false
                ? "border-violet-500/40 bg-violet-500/10 text-violet-600 dark:text-violet-400"
                : "border-border text-text-muted hover:border-primary/50 hover:text-text-main"
            }`}
            title={title}
          >
            <span className="material-symbols-outlined text-[14px]">theater_comedy</span>
            <span className="truncate">{binding ? statusText : "Atur persona model ini"}</span>
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={openModal}
          className={`inline-flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
            binding && binding.enabled !== false
              ? "border-violet-500/40 bg-violet-500/10 text-violet-600 dark:text-violet-400"
              : "border-border text-text-muted hover:border-primary/50 hover:text-text-main"
          }`}
          title={title}
        >
          <span className="material-symbols-outlined text-[14px]">theater_comedy</span>
          <span className="truncate">{statusText}</span>
        </button>
      )}

      <Modal isOpen={open} onClose={() => setOpen(false)} title={`Persona ${meta.label}`}>
        <div className="flex flex-col gap-4 text-sm">
          <code className="break-all rounded-lg bg-black/[0.04] px-3 py-2 font-mono text-xs dark:bg-white/[0.05]">
            {bindingKey}
          </code>
          <p className="text-xs text-text-muted">{meta.hint}</p>
          {cache && !cache.flagOn && (
            <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
              Flag Persona masih mati — binding tersimpan, tapi baru berlaku
              setelah flag Persona dinyalakan di{" "}
              <Link href="/dashboard/profile" className="font-medium underline">
                Pengaturan
              </Link>
              .
            </p>
          )}
          <Select
            label="Preset persona"
            value={presetChoice}
            onChange={(e) => setPresetChoice(e.target.value)}
            options={presetOptions}
            disabled={loading || saving}
          />
          {presetChoice === "__new__" && (
            <>
              <Input
                label="Nama preset baru"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="mis. Jawab ringkas"
                disabled={loading || saving}
              />
              <label className="flex min-w-0 flex-col gap-1.5">
                <span className="text-sm font-medium text-text-main">
                  Prompt persona (system terdepan)
                </span>
                <textarea
                  className={textareaClass}
                  rows={3}
                  value={newPrompt}
                  onChange={(e) => setNewPrompt(e.target.value)}
                  placeholder="mis. Jawab singkat dan langsung ke inti."
                  disabled={loading || saving}
                />
              </label>
            </>
          )}
          {presetChoice !== "" && (
            <Toggle
              checked={enabled}
              onChange={setEnabled}
              label="Aktif"
              description="Mati = opt-out: scope ini menolak persona dari scope di bawahnya."
              disabled={loading || saving}
            />
          )}
          {message.text && (
            <p className={`text-xs ${message.type === "error" ? "text-red-500" : "text-green-500"}`}>
              {message.text}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button onClick={save} disabled={loading || saving || !cache}>
              {saving ? "Menyimpan…" : "Simpan persona"}
            </Button>
            <Button variant="ghost" onClick={() => setOpen(false)} disabled={saving}>
              Batal
            </Button>
          </div>
        </div>
      </Modal>
    </>
  );
}

PersonaInlineControl.propTypes = {
  scope: PropTypes.oneOf(["combo", "provider", "model"]).isRequired,
  bindingKey: PropTypes.string.isRequired,
  variant: PropTypes.oneOf(["pill", "row", "combo-action"]),
};
