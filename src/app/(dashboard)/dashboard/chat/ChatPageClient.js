// YurRouter Fase 6 — halaman Chat (Fitur 3 + Compare 7.3).
// Alur 3 langkah yang kelihatan: 1 pilih provider, 2 pilih model,
// 3 ketik dan kirim. Chat lewat jalur proxy produksi (API /api/yur/chat).
// Riwayat per sesi tersimpan di DB lokal. Compare: centang "Bandingkan",
// pilih 2-3 model, satu prompt dijawab berdampingan.
"use client";

import CompactSelect from "@/shared/components/CompactSelect";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Badge, Button, Card, Input, ModelPicker, AccountPicker, Select } from "@/shared/components";
import { useProviderModels } from "@/shared/hooks/useProviderModels";
import useProviderStore from "@/store/providerStore";
import { ALIAS_TO_ID } from "@/shared/constants/providers";
import { filterModelsByConnection, parseModelValue, resolveProviderFromCatalog } from "@/shared/utils/modelValue";
import { pickDefaultModel, resolveStoredChatModel } from "@/lib/yur/chatDefaultModel";

function createId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `chat_${Date.now().toString(36)}_${Math.random().toString(16).slice(2)}`;
}

const COMBO_PROVIDER_ID = "__combo__";

function fmtLatency(ms) {
  if (ms === null || ms === undefined) return "—";
  if (ms < 1000) return `${ms} mdtk`;
  return `${(ms / 1000).toFixed(1)} dtk`;
}

function fmtUsd(micro) {
  if (micro === null || micro === undefined) return "—";
  return `$${(micro / 1_000_000).toFixed(4)}`;
}

export default function ChatPageClient() {
  const { groups, loading, error: loadError } = useProviderModels();
  const [sessions, setSessions] = useState([]);
  const [activeSessionId, setActiveSessionId] = useState("");
  const [messages, setMessages] = useState([]);
  const [providerId, setProviderId] = useState("");
  const [modelId, setModelId] = useState("");
  // Item 3: akun terpilih (langkah ke-2). Kosong = belum dipilih / 1 akun.
  const [connectionId, setConnectionId] = useState("");
  const [compareOn, setCompareOn] = useState(false);
  const [compareModels, setCompareModels] = useState(["", ""]);
  const [compareResults, setCompareResults] = useState(null);
  const [draft, setDraft] = useState("");
  const [temperature, setTemperature] = useState(0.7);
  const [maxTokens, setMaxTokens] = useState(1024);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const bottomRef = useRef(null);

  const loadSessions = useCallback(async () => {
    try {
      const res = await fetch("/api/yur/chat", { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (res.ok && Array.isArray(data.sessions)) setSessions(data.sessions);
    } catch { /* daftar sesi gagal = non-fatal */ }
  }, []);

  useEffect(() => { loadSessions(); }, [loadSessions]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, compareResults]);

  const isComboMode = providerId === COMBO_PROVIDER_ID;
  const providerGroup = useMemo(
    () => (isComboMode ? null : groups.find((g) => g.providerId === providerId) || groups[0] || null),
    [groups, providerId, isComboMode]
  );
  // Item 3: daftar model disaring ke akun terpilih (model live hanya
  // berlaku untuk akun sumbernya; model statis berlaku untuk semua akun).
  const modelOptions = useMemo(
    () => filterModelsByConnection(providerGroup?.models || [], connectionId),
    [providerGroup, connectionId]
  );
  // Akun default = koneksi pertama provider aktif; ikut berubah saat
  // provider berganti (bila akun lama tak ada di provider baru).
  useEffect(() => {
    const conns = providerGroup?.connections || [];
    if (conns.length === 0) { if (connectionId) setConnectionId(""); return; }
    if (!conns.some((c) => c.id === connectionId)) setConnectionId(conns[0].id);
  }, [providerGroup, connectionId]);
  // Fase A (item 4): ModelPicker mengembalikan nilai "alias/model" —
  // hormati pilihan pemetik bila tak ada di opsi (entri sintetis).
  const activeModel = useMemo(() => {
    const found = modelOptions.find((m) => m.id === modelId);
    if (found) return found;
    // Belum ada pilihan: default provider (preferensi terbukti hidup /
    // model live pertama), BUKAN modelOptions[0] alfabetis — untuk
    // Antigravity itu claude-opus-4-6-thinking yang sudah dicabut
    // upstream. Pilihan manual (modelId terisi) tidak ditimpa.
    if (!modelId) return isComboMode ? null : pickDefaultModel(providerGroup?.providerId, modelOptions);
    const parsed = parseModelValue(modelId);
    return { id: modelId, requestModel: modelId, name: parsed.label || modelId, providerId: providerId || parsed.provider };
  }, [modelOptions, modelId, providerId, providerGroup, isComboMode]);

  // Katalog (id + alias) untuk memetakan alias pilihan pemetik ke id
  // provider pada Select provider di atas.
  const catalog = useProviderStore((s) => s.catalog);
  const handleModelPick = useCallback((nextValue) => {
    setModelId(nextValue);
    const parsed = parseModelValue(nextValue);
    // Combo bukan provider: auto/free dan combo bernama bebas dipilih dari
    // pemilih model tanpa memaksa dropdown provider ke provider palsu.
    if (!parsed.provider || parsed.provider === "auto") {
      setProviderId(COMBO_PROVIDER_ID);
      setConnectionId("");
      return;
    }
    if (parsed.provider) {
      const resolved = resolveProviderFromCatalog(catalog, parsed.provider)?.id
        || ALIAS_TO_ID[parsed.provider]
        || parsed.provider;
      setProviderId(resolved);
    }
  }, [catalog]);

  useEffect(() => {
    if (!providerId && groups.length > 0) setProviderId(groups[0].providerId);
  }, [groups, providerId]);

  useEffect(() => {
    if (activeModel && !modelId) setModelId(activeModel.id);
  }, [activeModel, modelId]);

  const openSession = async (id) => {
    setActiveSessionId(id);
    setCompareResults(null);
    setError("");
    try {
      const res = await fetch(`/api/yur/chat?sessionId=${encodeURIComponent(id)}`, { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.session) {
        setMessages(data.session.messages || []);
        if (data.session.provider) setProviderId(data.session.provider);
        if (data.session.model) {
          // Sesi lama dengan model yang sudah dicabut upstream
          // dialihkan ke default grupnya; model valid dipertahankan.
          const resolved = resolveStoredChatModel(data.session.model, groups, ALIAS_TO_ID);
          if (resolved) {
            setProviderId(resolved.providerId || data.session.provider);
            setModelId(resolved.id);
          } else {
            setModelId(data.session.model);
          }
        }
      }
    } catch { /* gagal muat sesi */ }
  };

  const newChat = () => {
    setActiveSessionId("");
    setMessages([]);
    setCompareResults(null);
    setError("");
    setDraft("");
  };

  const send = async () => {
    const text = draft.trim();
    if (!text || sending) return;
    if (compareOn) {
      const chosen = [modelId, ...compareModels].filter(Boolean);
      const unique = [...new Set(chosen)];
      if (unique.length < 2) { setError("Compare butuh 2-3 model yang berbeda."); return; }
      setError("");
      setSending(true);
      setCompareResults(null);
      try {
        const res = await fetch("/api/yur/chat/compare", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            models: unique.slice(0, 3),
            messages: [...messages, { role: "user", content: text }].map((m) => ({ role: m.role, content: m.content })),
            temperature, max_tokens: maxTokens,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `Compare gagal (${res.status})`);
        setMessages((prev) => [...prev, { role: "user", content: text }]);
        setCompareResults(data);
        setDraft("");
      } catch (e) {
        setError(e?.message || "Compare gagal.");
      } finally {
        setSending(false);
      }
      return;
    }
    if (!activeModel) { setError("Pilih model dulu."); return; }
    setError("");
    setSending(true);
    const history = [...messages, { role: "user", content: text }];
    setMessages(history);
    setDraft("");
    try {
      const res = await fetch("/api/yur/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionId: activeSessionId || undefined,
          provider: providerId,
          model: activeModel.requestModel || activeModel.id,
          // Item 3: akun terpilih dicoba dulu (pin; fail-open ke rotasi).
          connectionId: connectionId || undefined,
          messages: history.map((m) => ({ role: m.role, content: m.content })),
          temperature, max_tokens: maxTokens,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Chat gagal (${res.status})`);
      setActiveSessionId(data.sessionId);
      setMessages((prev) => [...prev, { role: "assistant", content: data.text || "(jawaban kosong)" }]);
      loadSessions();
    } catch (e) {
      setMessages((prev) => [...prev, { role: "assistant", content: `Gagal: ${e?.message || "provider error"}` }]);
      setError(e?.message || "Chat gagal.");
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex min-w-0 flex-col gap-4 px-1 sm:px-0">
      <div>
        <h1 className="text-xl font-semibold text-text-main">Chat</h1>
        <p className="text-sm text-text-muted">Langkah 1 pilih provider atau Combo / Free Pool · 2 pilih akun (bila provider punya lebih dari satu akun) · 3 pilih model/combo · 4 ketik dan kirim. Jawaban lewat jalur proxy YurRouter yang sama dengan API publik.</p>
      </div>

      {loadError ? (
        <Card><p className="text-sm text-red-500">{loadError}</p></Card>
      ) : null}

      <Card>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Select
            label="1 · Provider"
            value={isComboMode ? COMBO_PROVIDER_ID : providerGroup?.providerId || ""}
            onChange={(e) => { setProviderId(e.target.value); setModelId(e.target.value === COMBO_PROVIDER_ID ? "auto/free" : ""); setConnectionId(""); }}
            options={[{ value: COMBO_PROVIDER_ID, label: "Combo / Free Pool (auto/free)" }, ...groups.map((g) => ({ value: g.providerId, label: `${g.providerName} (${g.models.length})` }))]}
            placeholder={loading ? "Memuat…" : "Pilih provider"}
            disabled={loading}
          />
          <AccountPicker
            label="2 · Akun"
            connections={providerGroup?.connections || []}
            value={connectionId}
            onChange={setConnectionId}
            disabled={loading || isComboMode}
          />
          <ModelPicker
            label="3 · Model"
            value={modelId}
            onChange={handleModelPick}
            placeholder={loading ? "Memuat…" : "Pilih model"}
            disabled={loading || (!isComboMode && modelOptions.length === 0)}
          />
          <Input
            label="Temperature"
            type="number" min={0} max={2} step={0.1}
            value={temperature}
            onChange={(e) => setTemperature(Math.min(2, Math.max(0, Number(e.target.value) || 0)))}
          />
          <Input
            label="Max token"
            type="number" min={1} max={8192} step={1}
            value={maxTokens}
            onChange={(e) => setMaxTokens(Math.min(8192, Math.max(1, Number(e.target.value) || 1024)))}
          />
        </div>

        <label className="mt-3 flex min-h-11 cursor-pointer items-center gap-2 text-sm text-text-main">
          <input
            type="checkbox" checked={compareOn} onChange={(e) => { setCompareOn(e.target.checked); setCompareResults(null); }}
            className="size-5 accent-[#FFA8C5]"
          />
          Bandingkan jawaban (Compare) — satu prompt ke 2-3 model sekaligus
        </label>
        {compareOn ? (
          <div className="mt-2 grid gap-3 sm:grid-cols-2">
            {[0, 1].map((i) => (
              <ModelPicker
                key={i}
                label={`Model pembanding ${i + 1}`}
                value={compareModels[i] || ""}
                onChange={(v) => setCompareModels((prev) => prev.map((x, j) => (j === i ? v : x)))}
                placeholder="Pilih model pembanding"
              />
            ))}
          </div>
        ) : null}
      </Card>

      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" size="sm" icon="add" onClick={newChat} className="min-h-11">Chat baru</Button>
        <CompactSelect
          value={activeSessionId}
          onChange={(e) => (e.target.value ? openSession(e.target.value) : newChat())}
          className="min-h-11 rounded-[10px] border border-transparent bg-surface-2 px-3 text-sm text-text-main"
          aria-label="Riwayat chat"
        >
          <option value="">Riwayat chat…</option>
          {sessions.map((s) => (
            <option key={s.id} value={s.id}>{s.title || "Percakapan"} ({s.messageCount || 0} pesan)</option>
          ))}
        </CompactSelect>
        {activeModel ? <Badge variant="primary">{activeModel.providerId} / {activeModel.name}</Badge> : null}
      </div>

      {error ? (
        <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-500">{error}</div>
      ) : null}

      <Card>
        <div className="flex min-h-64 flex-col gap-4">
          {messages.length === 0 && !compareResults ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 py-10 text-center">
              <span className="material-symbols-outlined text-[32px] text-text-muted">chat</span>
              <p className="text-sm text-text-muted">Belum ada pesan. Pilih provider dan model di atas, lalu ketik pesanmu.</p>
            </div>
          ) : null}
          {messages.map((m, i) => (
            <div key={i} className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}>
              <div className={`max-w-[88%] whitespace-pre-wrap break-words rounded-2xl px-4 py-3 text-sm leading-6 ${m.role === "user" ? "bg-brand-500 text-white" : "bg-surface-2 text-text-main"}`}>
                {m.content}
              </div>
            </div>
          ))}
          {sending && !compareOn ? (
            <div className="flex justify-start"><div className="rounded-2xl bg-surface-2 px-4 py-3 text-sm text-text-muted">Mengetik…</div></div>
          ) : null}
          {compareResults ? (
            <div className="mt-2">
              <p className="mb-2 text-sm font-semibold text-text-main">
                Hasil Compare
                <span className="ml-2 font-normal text-text-muted">
                  estimasi {fmtUsd(compareResults.estimatedMicroUsd)} · aktual {fmtUsd(compareResults.actualMicroUsd)}{compareResults.actualHasBound ? " (batas atas)" : ""} · cap {fmtUsd(compareResults.budgetMicroUsd)}
                </span>
              </p>
              <p className="mb-3 text-xs text-text-muted">Hasil Compare tidak dihitung ke statistik penghematan. Tidak ada pemenang otomatis — kamu yang menilai.</p>
              <div className="grid gap-3 lg:grid-cols-3">
                {compareResults.results.map((r) => (
                  <div key={r.model} className="min-w-0 rounded-xl border border-[#FFA8C5]/40 bg-surface-2 p-3">
                    <p className="truncate text-sm font-semibold text-text-main" title={r.model}>{r.model}</p>
                    <p className="mt-1 text-xs text-text-muted">
                      {fmtLatency(r.latencyMs)} · {r.usage ? `${r.usage.prompt_tokens ?? 0} in / ${r.usage.completion_tokens ?? 0} out token` : "token —"} · biaya {r.costMicroUsd == null ? "—" : `${fmtUsd(r.costMicroUsd)}${r.costBound ? " (batas atas, harga tak diketahui)" : ""}`}
                    </p>
                    <div className="mt-2 whitespace-pre-wrap break-words text-sm leading-6 text-text-main">
                      {r.ok ? (r.text || "(jawaban kosong)") : `Gagal: ${r.error || "provider error"}`}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
          <div ref={bottomRef} />
        </div>
      </Card>

      <div className="flex items-end gap-2">
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }}
          placeholder="3 · Ketik pesanmu… (Enter untuk kirim)"
          rows={2}
          disabled={sending}
          className="min-h-11 flex-1 resize-none rounded-[10px] border border-transparent bg-surface-2 px-3 py-2.5 text-sm text-text-main outline-none focus:ring-2 focus:ring-brand-500/30"
        />
        <Button variant="primary" icon="send" onClick={send} disabled={sending || !draft.trim()} className="min-h-11 min-w-11">
          Kirim
        </Button>
      </div>
    </div>
  );
}
