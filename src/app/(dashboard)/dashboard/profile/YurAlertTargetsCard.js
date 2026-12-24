// YurRouter Fase B — kartu target alert multi-target + scanner latar
// di Settings (Profile). Backend sudah ada (alerts.js + webhookBus +
// /api/yur/alerts); kartu ini UI-nya: daftar target
// telegram/discord/slack/generic/pushover/dingtalk/serverchan (URL atau
// bot token + chat ID, pilihan event, aktif/nonaktif), tombol uji, dan
// toggle scanner berkala +
// scan manual. Disimpan ke settings.alertTargets /
// settings.alertScannerEnabled lewat PATCH /api/settings. Token/secret
// tidak pernah ditampilkan (API hanya mengirim flag *Configured);
// kolom kosong saat edit = nilai lama dipertahankan (merge server).
// Semua hanya jalan bila flag telegramAlerts nyala (kartu Fitur).
// Desain standar mengikuti kartu lain; penyempurnaan visual menunggu
// konsultasi desain (parent).
"use client";

import { useCallback, useEffect, useState } from "react";
import { Button, Card, Input, Select, Toggle } from "@/shared/components";

const TYPE_OPTIONS = [
  { value: "telegram", label: "Telegram" },
  { value: "discord", label: "Discord" },
  { value: "slack", label: "Slack" },
  { value: "generic", label: "Webhook generik" },
  { value: "pushover", label: "Pushover" },
  { value: "dingtalk", label: "DingTalk" },
  { value: "serverchan", label: "ServerChan" },
];

const URL_FIELD_META = {
  pushover: {
    label: "URL Pushover (token & user di query)",
    placeholder: "https://api.pushover.net/1/messages.json?token=…&user=…",
    hint: "Token dan user dibaca dari query URL lalu dikirim di body form; API menampilkan keduanya teredaksi.",
  },
  dingtalk: {
    label: "URL robot DingTalk",
    placeholder: "https://oapi.dingtalk.com/robot/send?access_token=…",
    hint: "Mode bertanda tangan (加签) memakai parameter secret di query URL dan dihitung otomatis.",
  },
  serverchan: {
    label: "URL ServerChan (SendKey di path)",
    placeholder: "https://sctapi.ftqq.com/SCT….send",
    hint: "SendKey ada di path URL; judul dan isi dikirim sebagai query title/desp.",
  },
};

function urlFieldMeta(type) {
  return URL_FIELD_META[type] || {
    label: "URL webhook (http/https)",
    placeholder: "https://…",
    hint: "",
  };
}

const EVENT_OPTIONS = [
  { value: "model.dead", label: "Model mati (404)" },
  { value: "model.quota_exhausted", label: "Kuota habis" },
  { value: "model.rate_limited", label: "Kena rate limit" },
  { value: "model.auth_failed", label: "Auth gagal" },
  { value: "model.error", label: "Error model" },
  { value: "model.recovered", label: "Model pulih" },
  { value: "model.masking", label: "Masking terdeteksi (sampling)" },
  { value: "combo.troubled", label: "Combo bermasalah" },
  { value: "key.expired", label: "API key kedaluwarsa (scanner)" },
  { value: "request.failed", label: "Lonjakan error (scanner)" },
  { value: "update.available", label: "Update tersedia (scanner)" },
];

const emptyForm = {
  type: "telegram",
  url: "",
  botToken: "",
  chatId: "",
  secret: "",
  events: [],
  enabled: true,
};

function targetLabel(t) {
  if (t.type === "telegram") return `Telegram · chat ${t.chatId || "?"}`;
  const label = TYPE_OPTIONS.find((o) => o.value === t.type)?.label || t.type;
  return `${label} · ${t.url || "?"}`;
}

export default function YurAlertTargetsCard() {
  const [targets, setTargets] = useState([]);
  const [flagOn, setFlagOn] = useState(false);
  const [scannerEnabled, setScannerEnabled] = useState(false);
  const [scannerRunning, setScannerRunning] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState({ type: "", text: "" });
  const [findings, setFindings] = useState(null);
  const [editing, setEditing] = useState(-1); // -1 = form tambah / tertutup
  const [form, setForm] = useState(emptyForm);
  const [formOpen, setFormOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [settingsRes, alertsRes] = await Promise.all([
        fetch("/api/settings", { cache: "no-store" }),
        fetch("/api/yur/alerts", { cache: "no-store" }),
      ]);
      const settings = await settingsRes.json().catch(() => ({}));
      const alerts = await alertsRes.json().catch(() => ({}));
      if (!settingsRes.ok) throw new Error(settings.error || "Gagal memuat target alert");
      setTargets(Array.isArray(settings.alertTargets) ? settings.alertTargets : []);
      setScannerEnabled(settings.alertScannerEnabled === true);
      setFlagOn(Boolean(settings.featureFlagsEffective?.telegramAlerts));
      setScannerRunning(Boolean(alerts.scannerRunning));
    } catch (e) {
      setMessage({ type: "error", text: e?.message || "Gagal memuat target alert" });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // Defer ke microtask: load() memperbarui state sesudah fetch; hindari
    // setState sinkron di body effect (react-hooks/set-state-in-effect).
    let active = true;
    Promise.resolve().then(() => {
      if (active) load();
    });
    return () => { active = false; };
  }, [load]);

  const patchSettings = async (body) => {
    const res = await fetch("/api/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Gagal menyimpan");
    return data;
  };

  const saveTargets = async (next, successText) => {
    setBusy("save");
    setMessage({ type: "", text: "" });
    try {
      const data = await patchSettings({ alertTargets: next });
      const saved = Array.isArray(data.alertTargets) ? data.alertTargets : [];
      setTargets(saved);
      if (saved.length < next.length) {
        setMessage({
          type: "error",
          text: "Sebagian target ditolak server (URL/token tidak valid) dan tidak disimpan.",
        });
      } else {
        setMessage({ type: "success", text: successText });
      }
      return saved;
    } catch (e) {
      setMessage({ type: "error", text: e?.message || "Gagal menyimpan target alert" });
      return null;
    } finally {
      setBusy("");
    }
  };

  const openAdd = () => {
    setEditing(-1);
    setForm(emptyForm);
    setFormOpen(true);
  };

  const openEdit = (index) => {
    const t = targets[index];
    setEditing(index);
    setForm({
      type: t.type,
      url: t.url || "",
      botToken: "",
      chatId: t.chatId || "",
      secret: "",
      events: Array.isArray(t.events) ? t.events : [],
      enabled: t.enabled !== false,
    });
    setFormOpen(true);
  };

  const submitForm = async () => {
    const entry = { type: form.type, enabled: form.enabled, events: form.events };
    if (form.type === "telegram") {
      entry.chatId = form.chatId.trim();
      if (form.botToken.trim()) entry.botToken = form.botToken.trim();
      else if (editing >= 0 && targets[editing]?.botTokenConfigured) entry.botTokenConfigured = true;
      if (!entry.chatId || (!entry.botToken && !entry.botTokenConfigured)) {
        setMessage({ type: "error", text: "Telegram butuh bot token dan chat ID." });
        return;
      }
    } else {
      entry.url = form.url.trim();
      let parsed = null;
      try { parsed = new URL(entry.url); } catch { parsed = null; }
      if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) {
        setMessage({ type: "error", text: "URL target harus http:// atau https:// yang valid." });
        return;
      }
    }
    if (form.secret) entry.secret = form.secret;
    else if (editing >= 0 && targets[editing]?.secretConfigured) entry.secretConfigured = true;

    const next = editing >= 0
      ? targets.map((t, i) => (i === editing ? entry : t))
      : [...targets, entry];
    const saved = await saveTargets(next, editing >= 0 ? "Target alert diperbarui." : "Target alert ditambahkan.");
    if (saved) setFormOpen(false);
  };

  const removeTarget = async (index) => {
    await saveTargets(targets.filter((_, i) => i !== index), "Target alert dihapus.");
    setFormOpen(false);
  };

  const toggleTargetEnabled = async (index, enabled) => {
    const next = targets.map((t, i) => (i === index ? { ...t, enabled } : t));
    await saveTargets(next, enabled ? "Target diaktifkan." : "Target dinonaktifkan.");
  };

  const runAction = async (action) => {
    setBusy(action);
    setMessage({ type: "", text: "" });
    if (action === "scan") setFindings(null);
    try {
      const res = await fetch("/api/yur/alerts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Permintaan gagal");
      if (action === "test") {
        const results = Array.isArray(data.results) ? data.results : [];
        const okCount = results.filter((r) => r.ok).length;
        setMessage({
          type: data.ok ? "success" : "error",
          text: results.length
            ? `Uji terkirim ke ${okCount}/${results.length} target.`
            : "Tidak ada target aktif yang cocok — tambahkan/aktifkan target dulu.",
        });
      } else {
        const list = Array.isArray(data.findings) ? data.findings : [];
        setFindings(list);
        setMessage({
          type: "success",
          text: list.length
            ? `Scan selesai: ${list.length} temuan dikirim ke target.`
            : "Scan selesai: tidak ada temuan.",
        });
      }
    } catch (e) {
      setMessage({ type: "error", text: e?.message || "Permintaan gagal" });
    } finally {
      setBusy("");
    }
  };

  const toggleScanner = async (value) => {
    setBusy("scanner");
    setMessage({ type: "", text: "" });
    try {
      const data = await patchSettings({ alertScannerEnabled: value });
      setScannerEnabled(data.alertScannerEnabled === true);
      setMessage({
        type: "success",
        text: value
          ? "Scanner latar dinyalakan (cek tiap 5 menit selama flag Alert multi-target nyala)."
          : "Scanner latar dimatikan.",
      });
      await load();
    } catch (e) {
      setMessage({ type: "error", text: e?.message || "Gagal menyimpan scanner" });
    } finally {
      setBusy("");
    }
  };

  const isEventOn = (ev) => form.events.length === 0 || form.events.includes(ev);
  const toggleFormEvent = (ev) => {
    const all = EVENT_OPTIONS.map((o) => o.value);
    const current = form.events.length > 0 ? form.events : all;
    let next = current.includes(ev) ? current.filter((e) => e !== ev) : [...current, ev];
    if (next.length === all.length) next = []; // semua = kosong
    setForm((prev) => ({ ...prev, events: next }));
  };

  return (
    <Card>
      <div className="flex items-center gap-3 mb-4">
        <div className="p-2 rounded-lg bg-rose-500/10 text-rose-500 shrink-0">
          <span className="material-symbols-outlined text-[20px]">notifications_active</span>
        </div>
        <h3 className="text-base sm:text-lg font-semibold">Alert multi-target &amp; scanner</h3>
      </div>

      {!flagOn && (
        <p className="text-xs sm:text-sm text-amber-600 dark:text-amber-400 mb-4">
          Flag <span className="font-medium">Alert multi-target</span> masih mati — target bisa
          diatur sekarang, tapi pengiriman dan scanner baru jalan setelah flag itu dinyalakan
          di kartu Fitur di atas.
        </p>
      )}

      <div className="flex flex-col gap-3">
        {loading && <p className="text-xs sm:text-sm text-text-muted">Memuat target…</p>}
        {!loading && targets.length === 0 && (
          <p className="text-xs sm:text-sm text-text-muted">Belum ada target alert.</p>
        )}
        {targets.map((t, i) => (
          <div key={`${t.type}-${t.chatId || t.url}-${i}`} className="flex flex-wrap items-center gap-3 rounded-[10px] border border-border/50 px-3 py-2.5">
            <div className="flex-1 min-w-0">
              <p className="font-medium text-sm break-all">{targetLabel(t)}</p>
              <p className="text-[11px] text-text-muted">
                {Array.isArray(t.events) && t.events.length > 0
                  ? `${t.events.length} event dipilih`
                  : "semua event"}
                {t.botTokenConfigured ? " · token tersimpan" : ""}
                {t.secretConfigured ? " · secret tersimpan" : ""}
              </p>
            </div>
            <Toggle
              checked={t.enabled !== false}
              onChange={(v) => toggleTargetEnabled(i, v)}
              disabled={loading || busy !== ""}
            />
            <Button variant="secondary" onClick={() => openEdit(i)} disabled={busy !== ""}>
              Edit
            </Button>
            <Button variant="secondary" onClick={() => removeTarget(i)} disabled={busy !== ""}>
              Hapus
            </Button>
          </div>
        ))}

        {!formOpen && (
          <div>
            <Button variant="secondary" onClick={openAdd} disabled={loading || busy !== ""}>
              Tambah target
            </Button>
          </div>
        )}

        {formOpen && (
          <div className="flex flex-col gap-3 rounded-[10px] border border-border/50 p-3 sm:p-4">
            <p className="font-medium text-sm sm:text-base">
              {editing >= 0 ? "Edit target alert" : "Target alert baru"}
            </p>
            <Select
              label="Jenis target"
              value={form.type}
              onChange={(e) => setForm((prev) => ({ ...prev, type: e.target.value }))}
              options={TYPE_OPTIONS}
              className="w-full min-w-0 max-w-[280px]"
            />
            {form.type === "telegram" ? (
              <>
                <Input
                  label="Bot token"
                  type="password"
                  placeholder={editing >= 0 && targets[editing]?.botTokenConfigured
                    ? "Sudah tersimpan — kosongkan untuk memakai yang lama"
                    : "123456789:AA…"}
                  value={form.botToken}
                  onChange={(e) => setForm((prev) => ({ ...prev, botToken: e.target.value }))}
                />
                <Input
                  label="Chat ID"
                  placeholder="mis. 123456789 atau -1001234567890"
                  value={form.chatId}
                  onChange={(e) => setForm((prev) => ({ ...prev, chatId: e.target.value }))}
                />
              </>
            ) : (
              <>
                <Input
                  label={urlFieldMeta(form.type).label}
                  placeholder={urlFieldMeta(form.type).placeholder}
                  value={form.url}
                  onChange={(e) => setForm((prev) => ({ ...prev, url: e.target.value }))}
                />
                {urlFieldMeta(form.type).hint && (
                  <p className="text-[11px] text-text-muted">{urlFieldMeta(form.type).hint}</p>
                )}
                {editing >= 0 && String(targets[editing]?.url || "").includes("***") && (
                  <p className="text-[11px] text-text-muted">
                    URL di atas adalah bentuk teredaksi — kredensial tersimpan dipertahankan otomatis saat disimpan. Isi URL lengkap baru untuk mengganti kredensial.
                  </p>
                )}
              </>
            )}
            <Input
              label="Secret HMAC (opsional)"
              type="password"
              placeholder={editing >= 0 && targets[editing]?.secretConfigured
                ? "Sudah tersimpan — kosongkan untuk memakai yang lama"
                : "Kosong = tanpa tanda tangan"}
              value={form.secret}
              onChange={(e) => setForm((prev) => ({ ...prev, secret: e.target.value }))}
            />
            <div className="flex flex-col gap-1.5">
              <span className="text-sm font-medium">Event yang dikirim</span>
              <div className="flex flex-wrap gap-1.5">
                {EVENT_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => toggleFormEvent(opt.value)}
                    className={`rounded-full px-2.5 py-1 text-xs font-medium transition-colors ${
                      isEventOn(opt.value)
                        ? "bg-brand-500/15 text-brand-600 dark:text-brand-400"
                        : "bg-surface-2 text-text-muted"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <p className="text-[11px] text-text-muted">Semua menyala = semua event (termasuk yang baru nanti).</p>
            </div>
            <div className="flex items-center justify-between gap-4">
              <p className="font-medium text-sm">Target aktif</p>
              <Toggle
                checked={form.enabled}
                onChange={(v) => setForm((prev) => ({ ...prev, enabled: v }))}
              />
            </div>
            <div className="flex flex-col sm:flex-row gap-2">
              <Button variant="primary" onClick={submitForm} loading={busy === "save"} className="w-full sm:w-auto">
                Simpan target
              </Button>
              <Button variant="secondary" onClick={() => setFormOpen(false)} disabled={busy !== ""} className="w-full sm:w-auto">
                Batal
              </Button>
            </div>
          </div>
        )}

        <div className="flex flex-col gap-3 pt-3 border-t border-border/50">
          <div className="flex items-start sm:items-center justify-between gap-4">
            <div className="flex-1 min-w-0">
              <p className="font-medium text-sm sm:text-base">Scanner latar</p>
              <p className="text-xs sm:text-sm text-text-muted">
                Cek berkala tiap 5 menit: API key kedaluwarsa dan lonjakan error,
                dikirim ke target di atas. {scannerRunning ? "Sedang berjalan." : "Tidak berjalan."}
              </p>
            </div>
            <Toggle
              checked={scannerEnabled}
              onChange={toggleScanner}
              disabled={loading || busy !== ""}
            />
          </div>
          <div className="flex flex-col sm:flex-row gap-2">
            <Button
              variant="secondary"
              onClick={() => runAction("test")}
              loading={busy === "test"}
              disabled={loading || !flagOn || targets.length === 0}
              className="w-full sm:w-auto"
            >
              Kirim uji ke semua target
            </Button>
            <Button
              variant="secondary"
              onClick={() => runAction("scan")}
              loading={busy === "scan"}
              disabled={loading || !flagOn}
              className="w-full sm:w-auto"
            >
              Scan sekarang
            </Button>
          </div>
          {Array.isArray(findings) && findings.length > 0 && (
            <ul className="flex flex-col gap-1 text-xs sm:text-sm text-text-muted">
              {findings.map((f, i) => (
                <li key={`${f.dedupeKey || f.type}-${i}`}>• {f.title}</li>
              ))}
            </ul>
          )}
        </div>

        {message.text && (
          <p className={`text-xs sm:text-sm ${message.type === "error" ? "text-red-500" : "text-green-500"}`}>
            {message.text}
          </p>
        )}
      </div>
    </Card>
  );
}
