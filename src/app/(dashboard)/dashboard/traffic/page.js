// Dashboard Traffic Inspector (YurRouter Fase D item 35).
//
// Tabel request terbaru yang ter-refresh otomatis via SSE
// (/api/yur/traffic/stream), fallback polling 5 detik bila SSE putus.
// Klik baris → drawer detail (field teredaksi + keputusan routing kandidat).
//
// Yang TIDAK pernah tampil di sini: isi request/response mentah — API hanya
// mengembalikan {redacted:true} untuk payload, dan lapis usage tidak
// menyimpan latensi (kolom Latensi "—" untuk baris usage; latensi routing
// ada di drawer keputusan). Kaitan request ↔ keputusan routing adalah
// heuristik (model sama + waktu dekat) dan dilabeli "kemungkinan terkait".

"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { Card, Button, Input, Badge } from "@/shared/components";
import Drawer from "@/shared/components/Drawer";

function fmtDate(iso) {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("id-ID", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function fmtTokens(r) {
  return `${r.promptTokens ?? 0} / ${r.completionTokens ?? 0}`;
}

function statusVariant(status) {
  if (status === "ok" || status === "success") return "success";
  if (status === "error" || status === "failed") return "error";
  return "default";
}

export default function TrafficPage() {
  const [provider, setProvider] = useState("");
  const [model, setModel] = useState("");
  const [status, setStatus] = useState("");
  const [applied, setApplied] = useState({ provider: "", model: "", status: "" });
  const [requests, setRequests] = useState([]);
  const [routing, setRouting] = useState([]);
  const [pagination, setPagination] = useState(null);
  const [page, setPage] = useState(1);
  const [live, setLive] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState(null);
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const esRef = useRef(null);
  const pollRef = useRef(null);

  const fetchList = useCallback(async (pageNum, filters) => {
    const q = new URLSearchParams({ page: String(pageNum), pageSize: "20" });
    if (filters.provider) q.set("provider", filters.provider);
    if (filters.model) q.set("model", filters.model);
    if (filters.status) q.set("status", filters.status);
    const res = await fetch(`/api/yur/traffic?${q.toString()}`);
    if (!res.ok) throw new Error(res.status === 401 ? "Belum login" : res.status === 403 ? "MFA diperlukan" : `HTTP ${res.status}`);
    const data = await res.json();
    setRequests(data.requests || []);
    setRouting(data.routing || []);
    setPagination(data.pagination || null);
    setError("");
  }, []);

  // Muat ulang daftar (dipakai pemuatan awal, ganti filter/halaman, fallback polling).
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    fetchList(page, applied)
      .catch((e) => { if (!cancelled) setError(e.message || "Gagal memuat traffic"); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [page, applied, fetchList]);

  // SSE live: snapshot + baris baru didorong ke atas tabel (hanya halaman 1).
  // Bila SSE gagal/putus, fallback polling daftar tiap 5 detik.
  useEffect(() => {
    const q = new URLSearchParams();
    if (applied.provider) q.set("provider", applied.provider);
    if (applied.model) q.set("model", applied.model);
    if (applied.status) q.set("status", applied.status);
    const es = new EventSource(`/api/yur/traffic/stream?${q.toString()}`);
    esRef.current = es;
    const startFallback = () => {
      setLive(false);
      if (!pollRef.current) {
        pollRef.current = setInterval(() => { fetchList(1, applied).catch(() => {}); }, 5000);
      }
    };
    es.onopen = () => {
      setLive(true);
      if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
    };
    es.onmessage = (ev) => {
      try {
        const data = JSON.parse(ev.data);
        if (data.type === "snapshot") {
          if (page === 1) {
            setRequests(data.requests || []);
            setRouting(data.routing || []);
          }
          setLive(true);
        } else if (data.type === "rows") {
          if (page === 1) {
            if (data.requests?.length) setRequests((prev) => [...data.requests, ...prev].slice(0, 20));
            if (data.routing?.length) setRouting((prev) => [...data.routing, ...prev].slice(0, 20));
          }
        }
      } catch {}
    };
    es.onerror = startFallback;
    return () => {
      es.close();
      esRef.current = null;
      if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
    };
  }, [applied, page, fetchList]);

  const openDetail = async (row) => {
    setSelected(row);
    setDetail(null);
    setDetailLoading(true);
    try {
      const res = await fetch(`/api/yur/traffic/${encodeURIComponent(row.id)}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setDetail(await res.json());
    } catch {
      setDetail({ error: "Gagal memuat detail" });
    } finally {
      setDetailLoading(false);
    }
  };

  const applyFilters = () => {
    setPage(1);
    setApplied({ provider: provider.trim(), model: model.trim(), status: status.trim() });
  };

  return (
    <div className="flex min-w-0 flex-col gap-6 px-1 sm:px-0">
      <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold text-text-main">Traffic Inspector</h1>
          <p className="text-sm text-text-muted">
            Request terbaru yang lewat router — hanya data teredaksi. Latensi usage tidak disimpan; latensi routing ada di detail.
          </p>
        </div>
        <Badge variant={live ? "success" : "warning"} dot>{live ? "Live (SSE)" : "Polling"}</Badge>
      </div>

      <Card>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <Input label="Provider" value={provider} onChange={(e) => setProvider(e.target.value)} placeholder="mis. antigravity" className="flex-1" />
          <Input label="Model" value={model} onChange={(e) => setModel(e.target.value)} placeholder="mis. gemini-2.5-flash" className="flex-1" />
          <Input label="Status" value={status} onChange={(e) => setStatus(e.target.value)} placeholder="ok / error" className="flex-1" />
          <Button onClick={applyFilters}>Filter</Button>
          <Button variant="ghost" onClick={() => { setProvider(""); setModel(""); setStatus(""); setPage(1); setApplied({ provider: "", model: "", status: "" }); }}>Reset</Button>
        </div>
      </Card>

      {error && (
        <Card><p className="text-sm text-red-500">{error}</p></Card>
      )}

      <Card>
        {loading ? (
          <p className="p-4 text-sm text-text-muted">Memuat…</p>
        ) : requests.length === 0 ? (
          <p className="p-4 text-sm text-text-muted">
            Belum ada request tercatat{applied.provider || applied.model || applied.status ? " untuk filter ini" : ""}.
            Tabel terisi begitu ada trafik lewat router.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-left text-sm">
              <thead>
                <tr className="border-b border-border text-xs text-text-muted">
                  <th className="py-2 pr-3 font-medium">Waktu</th>
                  <th className="py-2 pr-3 font-medium">Provider</th>
                  <th className="py-2 pr-3 font-medium">Model</th>
                  <th className="py-2 pr-3 font-medium">Status</th>
                  <th className="py-2 pr-3 font-medium">Token in/out</th>
                  <th className="py-2 pr-3 font-medium">Biaya</th>
                </tr>
              </thead>
              <tbody>
                {requests.map((r) => (
                  <tr key={r.id} onClick={() => openDetail(r)} className="cursor-pointer border-b border-border last:border-0 hover:bg-surface-2">
                    <td className="py-2 pr-3 whitespace-nowrap">{fmtDate(r.timestamp)}</td>
                    <td className="py-2 pr-3">{r.provider || "—"}</td>
                    <td className="py-2 pr-3 break-all">{r.model || "—"}</td>
                    <td className="py-2 pr-3"><Badge variant={statusVariant(r.status)}>{r.status || "—"}</Badge></td>
                    <td className="py-2 pr-3 whitespace-nowrap">{fmtTokens(r)}</td>
                    <td className="py-2 pr-3 whitespace-nowrap">${Number(r.cost || 0).toFixed(4)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {pagination && pagination.totalPages > 1 && (
          <div className="mt-3 flex items-center justify-between text-sm">
            <span className="text-text-muted">Halaman {pagination.page} dari {pagination.totalPages} ({pagination.totalItems} request)</span>
            <div className="flex gap-2">
              <Button variant="ghost" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>← Sebelumnya</Button>
              <Button variant="ghost" disabled={page >= pagination.totalPages} onClick={() => setPage((p) => p + 1)}>Berikutnya →</Button>
            </div>
          </div>
        )}
      </Card>

      {routing.length > 0 && (
        <Card>
          <h2 className="mb-2 text-base font-semibold text-text-main">Keputusan routing terbaru</h2>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-left text-sm">
              <thead>
                <tr className="border-b border-border text-xs text-text-muted">
                  <th className="py-2 pr-3 font-medium">Waktu</th>
                  <th className="py-2 pr-3 font-medium">Strategi</th>
                  <th className="py-2 pr-3 font-medium">Tier</th>
                  <th className="py-2 pr-3 font-medium">Model terpilih</th>
                  <th className="py-2 pr-3 font-medium">Latensi</th>
                  <th className="py-2 pr-3 font-medium">Outcome</th>
                </tr>
              </thead>
              <tbody>
                {routing.slice(0, 10).map((d) => (
                  <tr key={d.id} className="border-b border-border last:border-0">
                    <td className="py-2 pr-3 whitespace-nowrap">{fmtDate(d.timestamp)}</td>
                    <td className="py-2 pr-3">{d.strategy || "—"}</td>
                    <td className="py-2 pr-3">{d.tier || "—"}</td>
                    <td className="py-2 pr-3 break-all">{d.chosenModel || d.actualModel || "—"}</td>
                    <td className="py-2 pr-3 whitespace-nowrap">{d.latencyMs != null ? `${d.latencyMs} ms` : "—"}</td>
                    <td className="py-2 pr-3">{d.outcome || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <Drawer isOpen={!!selected} onClose={() => { setSelected(null); setDetail(null); }} title={selected ? `Request ${selected.model || ""}` : "Detail"} width="lg">
        {selected && (
          <div className="flex flex-col gap-4 text-sm">
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2">
              <dt className="text-text-muted">Waktu</dt><dd>{fmtDate(selected.timestamp)}</dd>
              <dt className="text-text-muted">Provider</dt><dd>{selected.provider || "—"}</dd>
              <dt className="text-text-muted">Model</dt><dd className="break-all">{selected.model || "—"}</dd>
              <dt className="text-text-muted">Connection</dt><dd className="break-all">{selected.connectionId || "—"}</dd>
              <dt className="text-text-muted">Status</dt><dd>{selected.status || "—"}</dd>
              <dt className="text-text-muted">Token in/out</dt><dd>{fmtTokens(selected)}</dd>
              <dt className="text-text-muted">Biaya</dt><dd>${Number(selected.cost || 0).toFixed(4)}</dd>
              <dt className="text-text-muted">Endpoint</dt><dd className="break-all">{selected.endpoint || "—"}</dd>
              <dt className="text-text-muted">API key</dt><dd>{selected.apiKeyMasked || "—"}</dd>
            </dl>
            <div>
              <h3 className="mb-1 font-semibold">Isi request / response</h3>
              <p className="rounded bg-surface-2 p-2 font-mono text-xs">{"{ redacted: true }"} — isi tidak pernah ditampilkan inspector.</p>
            </div>
            <div>
              <h3 className="mb-1 font-semibold">Keputusan routing (kemungkinan terkait)</h3>
              {detailLoading ? (
                <p className="text-text-muted">Memuat…</p>
              ) : detail?.error ? (
                <p className="text-red-500">{detail.error}</p>
              ) : detail?.routingCandidates?.length ? (
                detail.routingCandidates.map((d) => (
                  <div key={d.id} className="mb-2 rounded bg-surface-2 p-2">
                    <p><span className="text-text-muted">Strategi:</span> {d.strategy || "—"} · <span className="text-text-muted">Tier:</span> {d.tier || "—"} · <span className="text-text-muted">Skor:</span> {d.score ?? "—"}</p>
                    <p><span className="text-text-muted">Model terpilih:</span> <span className="break-all">{d.chosenModel || d.actualModel || "—"}</span></p>
                    <p><span className="text-text-muted">Latensi:</span> {d.latencyMs != null ? `${d.latencyMs} ms` : "—"} · <span className="text-text-muted">Outcome:</span> {d.outcome || "—"}</p>
                    {d.reasons?.length > 0 && <p><span className="text-text-muted">Alasan:</span> {d.reasons.join("; ")}</p>}
                  </div>
                ))
              ) : (
                <p className="text-text-muted">Tidak ada keputusan routing yang cocok (model sama + waktu dekat ±2 menit).</p>
              )}
              <p className="mt-1 text-xs text-text-muted">Kaitan ini heuristik, bukan kaitan pasti — usageHistory dan yurRoutingLog tidak berbagi id/session.</p>
            </div>
          </div>
        )}
      </Drawer>
    </div>
  );
}
