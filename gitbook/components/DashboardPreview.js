"use client";

// Preview clone dashboard LEGACY YurRouter untuk docs.
// Struktur/kelas/geometri disalin dari dashboard asli:
// DashboardLayout, Sidebar, Header, Ribbon5, Card, Button, Modal,
// CompactSelect, Toggle, Input, Badge, halaman Endpoint/Providers/Combo.
// Ikon Material Symbols asli (paket material-symbols), bukan lucide.
// Semua data contoh aman di memori (previewStore.js): create/delete key,
// provider aktif berakun fake, combo, chat. Tidak ada fetch/request nyata,
// tidak ada key asli. Klik menu/fitur/pilihan -> pengertian di bawah.

import { useEffect, useMemo, useRef, useState } from "react";
import "material-symbols/outlined.css";
import {
  initialPreviewState, resetPreviewState, createKey, deleteKey, setKeyActive,
  maskKey, connectCatalogProvider, addConnection, deleteConnection,
  setConnectionActive, simulateModelTest, createCombo, deleteCombo,
  setComboStrategy, availableModels,
} from "./previewStore";

const BASE = process.env.NEXT_PUBLIC_BASE_PATH || "";
const VERSION = "1.10.0";

const CORE = [
  ["endpoint", "Endpoint & Key", "api", "endpoint"],
  ["providers", "Providers", "dns", "providers"],
  ["combos", "Combo & Vision Adapter", "layers", "combo"],
  ["usage", "Usage", "bar_chart", "usage"],
  ["quota", "Quota Tracker", "data_usage", "quota"],
  ["token-saver", "Token Saver", "savings", "tokensaver"],
  ["cli-tools", "CLI Tools", "terminal", "cli"],
];
const UTILITAS = [
  ["traffic", "Traffic Inspector", "visibility", "utilitas"],
  ["free-pool", "Free Pool", "group", "freepool"],
  ["free-rankings", "Peringkat Gratis", "leaderboard", "quota"],
  ["chat", "Chat", "chat", "chat"],
  ["scan", "Scan", "document_scanner", "scan"],
  ["radar", "Radar", "radar", "scan"],
  ["evals", "Evals", "assessment", "combo"],
  ["gamifikasi", "Gamifikasi", "emoji_events", "settings"],
  ["routing", "Routing", "route", "routing"],
];
const SYSTEM = [
  ["proxy-pools", "Proxy Pools", "lan", "proxy"],
  ["skills", "Skills", "extension", "skills"],
  ["mitm", "MITM", "swap_horiz", "mitm"],
  ["pxpipe", "PXPIPE", "compress", "pxpipe"],
  ["pricing", "Pricing", "payments", "pricing"],
  ["security-log", "Log Keamanan", "shield_lock", "console"],
  ["console-log", "Console Log", "terminal", "console"],
  ["translator", "Translator", "translate", "console"],
];
const MEDIA_ITEM = ["media-providers", "Media Providers", "perm_media", "media"];
const SETTINGS_ITEM = ["settings", "Settings", "settings", "settings"];
const MEDIA_KINDS = [
  ["embedding", "Embedding", "data_array"],
  ["image", "Text to Image", "brush"],
  ["tts", "Text To Speech", "record_voice_over"],
  ["stt", "Speech To Text", "mic"],
  ["video", "Video", "movie"],
  ["systemone", "System One", "psychology"],
  ["web", "Web Fetch & Search", "travel_explore"],
];
export const PREVIEW_GROUPS = [
  { id: "core", label: null, items: CORE },
  { id: "utilitas", label: "Utilitas", items: UTILITAS },
  { id: "system", label: "System", items: [MEDIA_ITEM, ...SYSTEM, SETTINGS_ITEM] },
];
const ALL_NAV = [...CORE, ...UTILITAS, MEDIA_ITEM, ...SYSTEM, SETTINGS_ITEM];

const PAGE_INFO = {
  endpoint: ["Endpoint", "Konfigurasi endpoint API", "api", ""],
  providers: ["Providers", "Kelola koneksi provider AI kamu", "dns", "area-providers"],
  combos: ["Kombinasi", "Kombinasi model dengan fallback", "layers", ""],
  usage: ["Usage & Analytics", "Pantau pemakaian API, konsumsi token, dan log request", "bar_chart", "area-usage"],
  quota: ["Quota Tracker", "Lacak dan kelola batas kuota API", "data_usage", ""],
  "token-saver": ["Token Saver", "Kompres prompt dan output untuk menghemat token", "savings", "area-saver"],
  "cli-tools": ["CLI Tools", "Konfigurasi tool CLI", "terminal", ""],
  traffic: ["Traffic Inspector", "Keputusan routing terbaru dan rincian request", "visibility", ""],
  "free-pool": ["Free Pool", "Katalog model gratis dan kuotanya", "group", ""],
  "free-rankings": ["Peringkat Gratis", "Model gratis terbaik menurut pengukuran", "leaderboard", ""],
  chat: ["Chat", "Chat langsung ke satu model, atau bandingkan 2-3 model", "chat", "area-saver"],
  scan: ["Scan", "Liveness, deteksi masking, kesehatan model, dan notifikasi", "radar", "area-scan"],
  radar: ["Radar", "Combos, Intel, Offers, Setup", "radar", ""],
  evals: ["Evals", "Penilaian kualitas model dari waktu ke waktu", "assessment", ""],
  gamifikasi: ["Gamifikasi", "Poin dan level dari pemakaian YurRouter", "emoji_events", ""],
  routing: ["Routing", "Smart routing auto/smart", "route", ""],
  "media-providers": ["Media Providers", "Embedding, gambar, video, TTS, STT, System One, Web", "perm_media", ""],
  "proxy-pools": ["Proxy Pools", "Kelola konfigurasi proxy pool", "lan", ""],
  skills: ["Agent Skills", "Salin tautan dan tempel ke AI kamu untuk memakai YurRouter — tanpa install", "extension", ""],
  mitm: ["MITM Proxy", "Cegat lalu lintas tool CLI dan arahkan lewat YurRouter", "security", ""],
  pxpipe: ["PXPIPE", "Kompresi prompt sebagai gambar", "compress", ""],
  pricing: ["Pricing", "Tarif harga model untuk estimasi biaya", "payments", ""],
  "security-log": ["Log Keamanan", "Kejadian keamanan dan perubahan sensitif", "shield_lock", ""],
  "console-log": ["Console Log", "Output konsol server langsung", "monitor", ""],
  translator: ["Translator", "Debug alur terjemahan antar format", "translate", ""],
  settings: ["Settings", "Kelola preferensi kamu", "settings", "area-settings"],
};

const MENU_MEANING = {
  endpoint: "Alamat API YurRouter dan kunci aksesnya. Di sinilah alamat /v1 yang ditempel ke tool AI, plus keamanan endpoint-nya.",
  providers: "Daftar layanan AI yang terhubung ke YurRouter. Satu provider bisa punya banyak koneksi (akun/key).",
  combos: "Satu nama model buatanmu yang isinya beberapa model asli. Tool AI cukup memanggil nama combo; YurRouter yang memilih model di dalamnya.",
  usage: "Catatan pemakaian: berapa request, token, dan estimasi biaya upstream per periode.",
  quota: "Sisa kuota tiap koneksi provider dan kuota Free Pool per key, supaya tahu mana yang hampir habis sebelum mentok.",
  "token-saver": "Penghemat token: memampatkan prompt (mis. output git/grep/log) sebelum dikirim ke model, jadi token input lebih sedikit.",
  "cli-tools": "Pengaturan tool coding di terminal (Claude Code, Codex, OpenCode, dll.) supaya mengarah ke YurRouter.",
  traffic: "Pemeriksa lalu lintas request: keputusan routing terbaru dan rincian tiap request yang lewat.",
  "free-pool": "Kumpulan model 100% gratis yang kuotanya dilacak per key. Model baru dikarantina dulu sampai lolos verifikasi.",
  "free-rankings": "Peringkat model gratis berdasarkan kualitas/keandalan terukur, termasuk yang dikeluarkan dari peringkat.",
  chat: "Ngobrol langsung dengan model apa pun dari dashboard, untuk mencoba model tanpa tool lain.",
  scan: "Masking scan: menguji apakah sebuah model benar sesuai klaimnya, atau model lebih lemah yang memakai nama terkenal.",
  radar: "Pantauan peluang dan intel model/combo: tawaran, perubahan, dan hal yang layak dicoba.",
  evals: "Penilaian kualitas model dari waktu ke waktu dengan anggaran terkendali, supaya pilihan model berdasarkan bukti.",
  gamifikasi: "Poin, level, dan badge dari pemakaian YurRouter, plus peringkat combo dan model.",
  routing: "Otak smart routing (auto/smart): tangga model, ambang ringan/berat, dan alasan kenapa sebuah model dipilih.",
  "media-providers": "Provider media: embedding, gambar, video, TTS, STT, System One, serta Web Fetch & Search.",
  "proxy-pools": "Kumpulan proxy keluar dan relay, supaya request upstream bisa lewat jalur jaringan tertentu.",
  skills: "Skill siap tempel ke AI kamu, plus daftar skill lain di GitHub.",
  mitm: "Server MITM lokal untuk tool yang tidak bisa diarahkan lewat base URL biasa; lalu lintasnya dibelokkan ke YurRouter.",
  pxpipe: "Kompresi prompt sebagai gambar: prompt panjang diubah jadi gambar supaya token yang terpakai jauh lebih sedikit. Aktif dan terpasang otomatis saat boot.",
  pricing: "Tarif harga model yang dipakai YurRouter untuk mengestimasi biaya di Usage dan Token Saver.",
  "security-log": "Log keamanan & audit: kejadian penting seperti login dan perubahan sensitif.",
  "console-log": "Log konsol server YurRouter untuk melihat apa yang terjadi di belakang layar.",
  translator: "Translator Debug: melihat bagaimana request diterjemahkan antar format API (OpenAI, Anthropic, Gemini, dll.).",
  settings: "Pengaturan akun dan sistem: keamanan, webhook, feature flag, bahasa, sesi, backup, dan tombol restart router.",
};

export const COMBO_STRATEGIES = [
  ["fallback", "Fallback", "Coba anggota secara berurutan", "Model dicoba satu per satu sesuai urutan. Model pertama selalu dipakai duluan; kalau gagal atau kena rate limit, lanjut ke model berikutnya."],
  ["round-robin", "Putaran Bulat", "Rotasi anggota tiap request", "Giliran berputar antar model di combo. Request pertama ke model A, berikutnya ke B, lalu C, lalu balik ke A — beban dan kuota terbagi rata."],
  ["smart", "Smart Router", "System One memilih per sesi", "Model keputusan System One membaca prompt lalu memilih model di combo yang paling cocok untuk tugas itu sebelum jawaban dibuat."],
  ["fusion", "Fusi", "Panel paralel + juri", "Semua model panel menjawab bersamaan, lalu satu model juri menggabungkan jawaban-jawaban itu jadi satu jawaban akhir."],
  ["p2c", "P2C", "Power of two choices — dua kandidat acak, yang lebih sehat menang", "Dua model dipilih acak dari combo, lalu yang lebih sehat/lebih ringan bebannya yang dipakai."],
  ["least-used", "Least-used", "Paling jarang dipakai 24 jam dicoba dulu", "Model yang paling jarang dipakai dalam 24 jam terakhir dicoba lebih dulu."],
  ["cost-optimized", "Cost-optimized", "Paling murah dicoba dulu", "Model termurah di combo dicoba lebih dulu untuk menekan biaya."],
  ["reset-aware", "Reset-aware", "Sisa kuota terbanyak dicoba dulu", "Model dengan sisa kuota terbanyak dicoba lebih dulu."],
  ["expiry-first", "Expiry-first", "Jendela kuota yang segera habis dipakai dulu", "Kuota yang jendela resetnya paling dekat dipakai lebih dulu supaya tidak terbuang."],
  ["headroom", "Headroom", "p95 latensi terendah dicoba dulu", "Model dengan latensi p95 terendah dicoba lebih dulu."],
  ["quota-weighted", "Quota-weighted", "Sisa token terbanyak dicoba dulu", "Model dengan sisa token terbanyak dicoba lebih dulu."],
  ["quota-share", "Quota-share", "Kuota bersama + reservasi atomik", "Kuota dibagi bersama dengan reservasi atomik supaya tidak kelebihan pakai."],
];
const COMPRESSION_OPTIONS = [
  ["", "Kompresi: ikut global"], ["off", "Kompresi: mati"], ["lite", "Kompresi: Lite"],
  ["dedup", "Kompresi: Dedup"], ["trim", "Kompresi: Trim"],
];
const CHAOS_OPTIONS = [
  ["", "Chaos: mati"], ["timeout", "Chaos: Timeout (504)"], ["error-500", "Chaos: Error 500"],
  ["slow", "Chaos: Lambat lalu gagal"], ["garbage", "Chaos: Respons rusak"],
];

// Skala ikon konsisten di seluruh preview (ukuran efektif, inline style
// mengalahkan font-size 24px bawaan Material Symbols):
// 24 judul kartu/header · 20 tombol utama & ikon dalam chip/kartu ·
// 18 aksi baris (salin/sunting/hapus, filter) · 16 affordance kecil
// (chevron, pin, expand, tutup) · 14 ikon segmented/xs · 12 badge kapasitas.
function Icon({ name, size, className = "", fill = false }) {
  return (
    <span
      aria-hidden="true"
      className={`material-symbols-outlined ${fill ? "fill-1 " : ""}${className}`}
      style={size ? { fontSize: size } : undefined}
    >{name}</span>
  );
}

function Card({ children, className = "", padding = "md", id }) {
  const paddings = { none: "", xs: "p-3", sm: "p-4", md: "p-6", lg: "p-8" };
  return (
    <div id={id} className={`bg-surface border border-border-subtle rounded-[14px] shadow-[var(--shadow-soft)] ${paddings[padding]} ${className}`}>
      {children}
    </div>
  );
}

function Button({ children, variant = "primary", size = "md", icon, disabled, loading, fullWidth, className = "", ...props }) {
  const variants = {
    primary: "bg-brand-500 hover:bg-brand-600 text-white shadow-sm disabled:bg-surface-3 disabled:text-text-muted",
    secondary: "bg-surface-2 hover:bg-surface-3 text-text-main border border-border disabled:opacity-50",
    outline: "border border-border text-text-main hover:bg-surface-2 hover:border-brand-500/40",
    ghost: "text-text-muted hover:bg-surface-2 hover:text-text-main",
    danger: "bg-red-500 hover:bg-red-600 text-white shadow-sm disabled:bg-surface-3 disabled:text-text-muted",
    success: "bg-green-600 hover:bg-green-700 text-white shadow-sm disabled:bg-surface-3 disabled:text-text-muted",
  };
  const sizes = {
    xs: "h-6 px-2.5 text-[11px] rounded-[6px] gap-1.5",
    sm: "h-7 px-3 text-xs rounded-[8px]",
    md: "h-9 px-4 text-sm rounded-[10px]",
    lg: "h-11 px-6 text-sm rounded-[10px]",
  };
  return (
    <button
      type="button"
      className={`inline-flex items-center justify-center gap-2 font-semibold transition-all duration-150 ease-out cursor-pointer active:scale-[0.97] disabled:opacity-50 disabled:cursor-not-allowed disabled:active:scale-100 ${variants[variant]} ${sizes[size]} ${fullWidth ? "w-full" : ""} ${className}`}
      disabled={disabled || loading}
      {...props}
    >
      {loading
        ? <Icon name="progress_activity" size={size === "xs" ? 14 : 20} className="animate-spin" />
        : icon ? <Icon name={icon} size={size === "xs" ? 14 : 20} /> : null}
      {children}
    </button>
  );
}

function Badge({ children, variant = "default", dot = false }) {
  const variants = {
    default: "bg-surface-2 text-text-muted",
    primary: "bg-brand-500/10 text-brand-600 dark:text-brand-300",
    success: "bg-green-500/10 text-green-600 dark:text-green-400",
    warning: "bg-yellow-500/10 text-yellow-600 dark:text-yellow-400",
    error: "bg-red-500/10 text-red-600 dark:text-red-400",
    info: "bg-blue-500/10 text-blue-600 dark:text-blue-400",
  };
  const dots = { default: "bg-gray-500", primary: "bg-brand-500", success: "bg-green-500", warning: "bg-yellow-500", error: "bg-red-500", info: "bg-blue-500" };
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full font-semibold px-2 py-0.5 text-[10px] ${variants[variant]}`}>
      {dot && <span className={`size-1.5 rounded-full ${dots[variant]}`} />}
      {children}
    </span>
  );
}

function Toggle({ checked = false, onChange, disabled = false, size = "md", label, description, title, hideLabel = false }) {
  const sizes = {
    sm: { track: "w-8 h-4", thumb: "size-3", translate: "translate-x-4" },
    md: { track: "w-11 h-6", thumb: "size-5", translate: "translate-x-5" },
    lg: { track: "w-14 h-7", thumb: "size-6", translate: "translate-x-7" },
  };
  return (
    <div className={`flex items-center gap-3 ${disabled ? "opacity-50 cursor-not-allowed" : ""}`} title={title}>
      <button
        type="button" role="switch" aria-checked={checked} aria-label={label || title || "Toggle"}
        disabled={disabled}
        onClick={() => !disabled && onChange?.(!checked)}
        className={`relative inline-flex shrink-0 cursor-pointer rounded-full transition-colors duration-200 ease-in-out focus:outline-none focus:ring-2 focus:ring-brand-500/30 ${checked ? "bg-brand-500" : "bg-surface-3"} ${sizes[size].track} ${disabled ? "cursor-not-allowed" : ""}`}
      >
        <span className={`pointer-events-none inline-block rounded-full bg-white shadow-sm transform transition duration-200 ease-in-out mt-0.5 ${checked ? sizes[size].translate : "translate-x-0.5"} ${sizes[size].thumb}`} />
      </button>
      {(!hideLabel && (label || description)) && (
        <div className="flex flex-col">
          {label && <span className="text-sm font-medium text-text-main">{label}</span>}
          {description && <span className="text-xs text-text-muted">{description}</span>}
        </div>
      )}
    </div>
  );
}

function Input({ label, error, hint, icon, className = "", inputClassName = "", ...props }) {
  return (
    <div className={`flex flex-col gap-1.5 ${className}`}>
      {label && <label htmlFor={props.id} className="text-sm font-medium text-text-main">{label}</label>}
      <div className="relative">
        {icon && (
          <div className="absolute inset-y-0 left-0 flex items-center pl-3 pointer-events-none text-text-muted">
            <Icon name={icon} size={20} />
          </div>
        )}
        <input
          className={`w-full py-2.5 px-3 text-sm text-text-main bg-surface-2 rounded-[10px] border border-transparent placeholder-text-muted/70 focus:outline-none focus:ring-2 focus:ring-brand-500/30 focus:border-brand-500/40 transition-all duration-150 ease-out disabled:opacity-50 disabled:cursor-not-allowed text-[16px] sm:text-sm ${icon ? "pl-10" : ""} ${error ? "ring-1 ring-red-500 focus:ring-2 focus:ring-red-500/40 border-red-500/40" : ""} ${inputClassName}`}
          {...props}
        />
      </div>
      {error && <p className="text-xs text-red-500 flex items-center gap-1"><Icon name="error" size={16} />{error}</p>}
      {hint && !error && <p className="text-xs text-text-muted">{hint}</p>}
    </div>
  );
}

// CompactSelect persis dashboard asli: panel fixed, scroll internal,
// opsi judul + deskripsi, check di pilihan aktif.
function CompactSelect({ options = [], value, onChange, placeholder = "Pilih opsi", disabled, className = "", selectClassName = "", title, ariaLabel }) {
  const [open, setOpen] = useState(false);
  const [rect, setRect] = useState(null);
  const buttonRef = useRef(null);
  const panelRef = useRef(null);
  const selected = options.find((o) => String(o.value) === String(value ?? ""));
  const openPanel = () => {
    if (disabled) return;
    const r = buttonRef.current?.getBoundingClientRect();
    if (r) setRect(r);
    setOpen(true);
  };
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === "Escape") setOpen(false); };
    const onResize = () => setOpen(false);
    const onScroll = (e) => { if (!panelRef.current?.contains(e.target)) setOpen(false); };
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open]);
  const panelWidth = rect ? Math.min(Math.max(rect.width, 240), window.innerWidth * 0.92) : 280;
  const panelLeft = rect ? Math.max(8, Math.min(rect.left, window.innerWidth - panelWidth - 8)) : 8;
  const spaceBelow = rect ? window.innerHeight - rect.bottom : 0;
  const openUp = rect && spaceBelow < 280 && rect.top > spaceBelow;
  return (
    <span className={`relative inline-block min-w-0 max-w-full ${className}`}>
      <button
        ref={buttonRef} type="button" title={title} aria-label={ariaLabel}
        aria-haspopup="listbox" aria-expanded={open} disabled={disabled}
        onClick={() => (open ? setOpen(false) : openPanel())}
        className={`flex w-full min-w-0 items-center justify-between gap-2 border text-left text-text-main transition-colors focus:outline-none focus:ring-2 focus:ring-brand-500/30 disabled:cursor-not-allowed disabled:opacity-50 ${selectClassName || "rounded-[10px] border-transparent bg-surface-2 px-3 py-2.5 text-[16px] sm:text-sm"}`}
      >
        <span className="min-w-0 flex-1 truncate">
          {selected ? selected.label : placeholder}
          {selected?.description && <span className="text-text-muted"> — {selected.description}</span>}
        </span>
        <Icon name="expand_more" size={20} className="shrink-0 text-text-muted" />
      </button>
      {open && rect && (
        <>
          <span className="fixed inset-0 z-[70]" onClick={() => setOpen(false)} aria-hidden="true" />
          <span
            ref={panelRef} role="listbox"
            className="fixed z-[71] block max-h-[min(22rem,70vh)] overflow-y-auto overscroll-contain rounded-xl border border-border bg-surface p-1 shadow-2xl"
            style={{ width: panelWidth, left: panelLeft, ...(openUp ? { bottom: window.innerHeight - rect.top + 6 } : { top: rect.bottom + 6 }) }}
          >
            {options.map((option) => {
              const isSelected = String(option.value) === String(value ?? "");
              return (
                <button
                  key={String(option.value)} type="button" role="option" aria-selected={isSelected}
                  onClick={() => { setOpen(false); onChange?.({ target: { value: option.value } }); }}
                  className={`flex w-full items-start gap-2 rounded-lg px-3 py-2.5 text-left transition-colors ${isSelected ? "bg-brand-500/15 text-text-main" : "text-text-main hover:bg-surface-2"}`}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{option.label}</span>
                    {option.description && <span className="mt-0.5 block text-xs leading-snug text-text-muted">{option.description}</span>}
                  </span>
                  {isSelected && <Icon name="check" size={18} className="shrink-0 text-brand-500" />}
                </button>
              );
            })}
          </span>
        </>
      )}
    </span>
  );
}

function Modal({ isOpen, onClose, title, children, footer, size = "md" }) {
  const sizes = { sm: "max-w-sm", md: "max-w-md", lg: "max-w-lg", xl: "max-w-xl", full: "max-w-4xl" };
  useEffect(() => {
    if (!isOpen) return undefined;
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [isOpen, onClose]);
  if (!isOpen) return null;
  return (
    <div className="absolute inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label={title}>
      <div className="absolute inset-0 bg-black/50 backdrop-blur-[2px] fade-in" onClick={onClose} />
      <div className={`relative w-full bg-surface border border-border-subtle rounded-[14px] shadow-[var(--shadow-elev)] fade-in max-h-full overflow-y-auto custom-scrollbar ${sizes[size]}`}>
        <div className="flex items-center justify-between p-2 border-b border-border-subtle">
          <div className="flex items-center">
            <div className="hidden md:flex items-center gap-2 mr-4 ml-2">
              <button type="button" onClick={onClose} aria-label="Close" title="Close"
                className="w-4 h-4 rounded-full bg-[#FF5F56] hover:brightness-90 transition-all cursor-pointer flex items-center justify-center group/dot">
                <span className="text-[9px] font-bold text-white opacity-0 group-hover/dot:opacity-100 transition-opacity leading-none">✕</span>
              </button>
              <div className="w-4 h-4 rounded-full bg-[#3a3a3a]/20 dark:bg-white/15 cursor-not-allowed" />
              <div className="w-4 h-4 rounded-full bg-[#3a3a3a]/20 dark:bg-white/15 cursor-not-allowed" />
            </div>
            {title && <h2 className="text-lg font-semibold text-text-main">{title}</h2>}
          </div>
          <button type="button" onClick={onClose} aria-label="Close"
            className="md:hidden p-1.5 rounded-[10px] text-text-muted hover:bg-surface-2 hover:text-text-main transition-colors">
            <Icon name="close" size={20} />
          </button>
        </div>
        <div className="p-6">{children}</div>
        {footer && <div className="flex items-center justify-end gap-3 p-6 border-t border-border-subtle">{footer}</div>}
      </div>
    </div>
  );
}

function ConfirmModal({ confirm, onClose }) {
  if (!confirm) return null;
  return (
    <Modal isOpen onClose={onClose} title={confirm.title} size="sm"
      footer={<>
        <Button variant="ghost" onClick={onClose}>{confirm.cancelLabel || "Batal"}</Button>
        <Button variant={confirm.danger ? "danger" : "primary"} onClick={() => { confirm.run(); onClose(); }}>
          {confirm.confirmLabel || "Ya, lanjutkan"}
        </Button>
      </>}>
      <p className="text-text-muted whitespace-pre-line">{confirm.message}</p>
    </Modal>
  );
}

// Halaman selain Endpoint/Providers/Combo/Settings: struktur kartu legacy,
// isi contoh. Judul halaman ada di Header persis dashboard asli.
const GENERIC_PAGES = {
  usage: { sections: [
    { h: "Ringkasan pemakaian", stats: [["Request", "1.240"], ["Token masuk", "3,2 jt"], ["Token keluar", "890 rb"], ["Estimasi biaya", "Rp48.500"]] },
    { h: "Token per hari", bars: [40, 65, 52, 80, 58, 92, 70] },
    { h: "Model teratas", table: [["Model", "Request", "Token", "Biaya"],
      ["contoh-kuat", "420", "1,4 jt", "Rp31.000"], ["contoh-murah", "610", "1,1 jt", "Rp9.800"], ["contoh-gratis", "210", "700 rb", "Rp0"]] },
    { h: "Request terakhir", rows: [
      ["contoh-murah", "masuk 1.204 / keluar 380 · 2 mnt lalu", "Baris request terakhir: model yang menjawab dan token masuk/keluarnya."],
      ["Request berjalan", "0", "Request yang sedang diproses saat ini juga."]] },
  ]},
  quota: { sections: [
    { h: "Kuota per koneksi", quota: [
      ["ContohAI · akun-contoh@contoh.local", 72, "sisa 72% · reset 3 jam"],
      ["ContohB · akun-contoh-b@contoh.local", 18, "sisa 18% · reset besok"]] },
    { h: "Free Pool — Kuota per Key", rows: [
      ["key-laptop (contoh)", "sisa 64%", "Kuota model gratis dilacak per API key YurRouter."],
      ["Auto-ping", "jadwal contoh 06.00", "Ping otomatis terjadwal supaya jendela kuota mulai/reset sesuai jadwal."]] },
  ]},
  "token-saver": { sections: [
    { h: "RTK — kompresi output tool", toggles: [
      ["Kompresi prompt", true, "Prompt dipampatkan sebelum di-routing ke model."],
      ["Filter git/grep/log", true, "Output tool yang panjang dipangkas jadi bagian pentingnya saja."],
      ["System prompt kustom", false, "Prompt sistem tambahan yang disisipkan YurRouter."]] },
    { h: "Headroom", rows: [
      ["Status", "contoh: belum jalan", "Layanan kompresi lokal tambahan untuk prompt sangat panjang."],
      ["Buka dashboard PXPIPE", "eksperimental", "PXPIPE mengubah prompt panjang jadi gambar; pengelolaannya di menu PXPIPE."]] },
  ]},
  traffic: { sections: [
    { h: "Keputusan routing terbaru", rows: [
      ["auto/smart → contoh-murah", "tugas ringan", "Alasan model itu dipilih untuk request tersebut."],
      ["kerja-harian → contoh-kuat", "fallback #1 sukses", "Jalur yang ditempuh request di dalam combo."],
      ["Request #contoh-1042", "200 · 1,2 dtk", "Rincian satu request: status, waktu, token, dan model penjawab."]] },
  ]},
  "free-pool": { sections: [
    { h: "Katalog model gratis", rows: [
      ["contoh-gratis", "kuota harian · sehat", "Model gratis yang sudah lolos verifikasi dan bisa dipakai auto/free."],
      ["Feed katalog", "terakhir dicek 1 jam lalu", "Sumber daftar model gratis; feed tidak pernah bisa mengubah endpoint."],
      ["Karantina", "3 entri menunggu scan", "Model baru ditahan dulu sampai lolos scan onboarding."],
      ["Free Pool — Kuota per Key", "", "Kuota gratis dihitung per API key, bukan global."]] },
  ]},
  "free-rankings": { sections: [
    { h: "Peringkat", table: [["#", "Model", "Skor", "Sukses"],
      ["1", "contoh-gratis-a", "92", "99%"], ["2", "contoh-gratis-b", "88", "97%"], ["3", "contoh-gratis-c", "85", "96%"]] },
    { h: "Dikeluarkan dari peringkat", rows: [
      ["contoh-gratis-x", "sering gagal", "Model yang dikeluarkan beserta alasannya, supaya tidak dipilih diam-diam."]] },
  ]},
  scan: { sections: [
    { h: "Jalankan scan", rows: [
      ["Scan ringan", "~200 token", "Cek cepat. Scan ringan tidak pernah bisa menyatakan model asli sendirian."],
      ["Scan penuh", "~2.000–2.500 token · 10 tes", "Baterai tes lengkap dengan sidik jari tokenizer dan canary probe."]] },
    { h: "Hasil scan terakhir", rows: [
      ["contoh-kuat", "ASLI", "Vonis scan: ASLI, CURIGA, atau PALSU."],
      ["Kesehatan model", "98% sukses", "Kesehatan model dari request nyata."],
      ["Karantina — entri baru menunggu scan onboarding", "3", "Model baru menunggu scan sebelum masuk Free Pool."]] },
  ]},
  radar: { sections: [
    { h: "Intel & Offers", rows: [
      ["Intel", "4 sinyal contoh", "Kabar perubahan model/provider yang relevan buat routing kamu."],
      ["Offers", "2 tawaran contoh", "Tawaran kuota/harga yang bisa dimanfaatkan."],
      ["Combos", "", "Saran combo dari sinyal radar."],
      ["Setup", "", "Pengaturan sumber radar."]] },
  ]},
  evals: { sections: [
    { h: "Model & Anggaran", rows: [
      ["contoh-kuat", "skor 91", "Skor eval model ini pada putaran terakhir."],
      ["Tren per model (skor dari waktu ke waktu)", "", "Grafik skor supaya penurunan kualitas kelihatan."],
      ["Riwayat eval", "", "Putaran eval sebelumnya beserta biayanya."]] },
  ]},
  gamifikasi: { sections: [
    { h: "Poin & level", stats: [["Poin", "12.480"], ["Level", "7"], ["Badge", "9"]] },
    { h: "Badge", rows: [
      ["Penghemat Pertama", "terbuka", "Badge pencapaian; contoh saja."],
      ["Peringkat Combo", "kerja-harian #1", "Combo paling berjasa menurut pemakaian."],
      ["Peringkat Model", "contoh-murah #1", "Model paling sering menjawab."]] },
  ]},
  routing: { sections: [
    { h: "Konfigurasi aktif", rows: [
      ["Ambang ringan <", "skor tugas < 35", "Di bawah ambang ini tugas dianggap ringan dan diarahkan ke model murah/gratis."],
      ["Ambang berat ≥", "skor tugas ≥ 70", "Di atas ambang ini tugas dianggap berat dan boleh memakai model kuat."],
      ["Shadow mode", "mati", "Threshold baru diuji diam-diam tanpa mengubah routing sungguhan."],
      ["Judge zona abu-abu", "aktif", "Model kecil penilai hanya turun tangan untuk tugas di antara ringan dan berat."]] },
    { h: "Tangga model", table: [["Model", "Power", "Tingkat", "Harga/1jt"],
      ["contoh-gratis", "20", "gratis", "Rp0"], ["contoh-murah", "55", "murah", "Rp4.000"], ["contoh-kuat", "95", "kuat", "Rp48.000"]] },
  ]},
  "media-providers": { sections: [
    { h: "Jenis media", rows: MEDIA_KINDS.map(([, label]) => [label, "", `Provider media jenis ${label}.`]) },
  ]},
  "proxy-pools": { sections: [
    { h: "Pool contoh", rows: [
      ["pool-rumah", "2 proxy · aktif", "Kumpulan proxy yang dirotasi untuk request keluar."],
      ["Impor proxy massal", "", "Menambah banyak proxy sekaligus dari daftar."],
      ["Deploy relay", "", "Memasang relay (mis. Cloudflare Worker) sebagai jalur keluar."]] },
  ]},
  skills: { sections: [
    { h: "Skill contoh", rows: [
      ["yurrouter-routing", "salin", "Skill siap tempel supaya AI tahu cara memakai YurRouter."],
      ["Lainnya di GitHub", "", "Daftar skill tambahan di repositori."]] },
  ]},
  mitm: { sections: [
    { h: "Server MITM", toggles: [
      ["Server MITM", false, "Membelokkan lalu lintas tool tertentu ke YurRouter lewat sertifikat lokal."]] },
    { h: "Sertifikat", rows: [
      ["Trust cert", "", "Memasang sertifikat lokal supaya tool percaya pada jalur MITM. Di Termux jalurnya khusus $PREFIX."],
      ["Port 443", "contoh: bebas", "Peringatan muncul kalau port HTTPS sedang dipakai proses lain."]] },
  ]},
  pxpipe: { sections: [
    { h: "Kelola", toggles: [["PXPIPE", true, "Sakelar pipeline kompresi prompt sebagai gambar."]] },
    { h: "Penghematan token (estimasi)", bars: [30, 45, 38, 60, 55, 74, 68] },
    { h: "Riwayat", rows: [
      ["Token terhemat — 30 hari terakhir", "1,8 jt", "Estimasi token yang tidak jadi terkirim berkat kompresi."],
      ["Log instalasi", "", "Catatan pemasangan otomatis PXPIPE saat boot."]] },
  ]},
  pricing: { sections: [
    { h: "Tarif saat ini", table: [["Model", "Masuk/1jt", "Keluar/1jt"],
      ["contoh-kuat", "Rp48.000", "Rp144.000"], ["contoh-murah", "Rp4.000", "Rp12.000"], ["contoh-gratis", "Rp0", "Rp0"]] },
    { h: "Cara kerja pricing", rows: [
      ["Harga tidak diketahui tampil —", "", "Model tanpa tarif tidak dikarang harganya; estimasi diberi label estimasi."]] },
  ]},
  "security-log": { sections: [
    { h: "Kejadian contoh", rows: [
      ["Login dashboard berhasil", "hari ini 09.12", "Catatan login; contoh saja, bukan log sungguhan."],
      ["API key dibuat", "kemarin", "Perubahan sensitif tercatat untuk audit."],
      ["Restart router diminta", "", "Tombol restart router di Settings tercatat di sini."]] },
  ]},
  "console-log": { sections: [
    { h: "Log contoh", code: `[contoh] YurRouter ${VERSION} jalan di :20129\n[contoh] PXPIPE aktif (boot auto-install)\n[contoh] katalog provider dimuat` },
  ]},
  translator: { sections: [
    { h: "Contoh terjemahan", code: 'masuk : {"model":"kerja-harian","messages":[...]}\nkeluar: {"model":"contoh-kuat","system":"..."}' },
    { h: "Editor", rows: [["Editor Monaco", "", "Editor kode untuk memeriksa/mengubah contoh payload."]] },
  ]},
};

const CLI_TOOLS = [
  ["Claude Code", "terminal", "terpasang · model: kerja-harian"],
  ["Codex", "code", "terpasang"],
  ["OpenCode", "integration_instructions", "belum diarahkan"],
  ["Cursor", "mouse", "belum diarahkan"],
  ["Cline", "extension", "terpasang"],
  ["Continue", "play_arrow", "belum diarahkan"],
];

export default function DashboardPreview({ lang = "id" }) {
  const [active, setActive] = useState("combos");
  const [explain, setExplain] = useState({ title: "Combo & Vision Adapter", text: MENU_MEANING.combos });
  const [dark, setDark] = useState(true);
  const [drawer, setDrawer] = useState(false);
  const [compact, setCompact] = useState(false);
  const [query, setQuery] = useState("");
  const [pinned, setPinned] = useState([]);
  const [groupsOpen, setGroupsOpen] = useState({ utilitas: true, system: true });
  const [mediaOpen, setMediaOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [bellOpen, setBellOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [langOpen, setLangOpen] = useState(false);
  const [toggles, setToggles] = useState({});
  const [store, setStore] = useState(initialPreviewState);
  const [notice, setNotice] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const [copiedId, setCopiedId] = useState(null);
  const [visibleKeys, setVisibleKeys] = useState({});
  const [showCreateKey, setShowCreateKey] = useState(false);
  const [newKeyName, setNewKeyName] = useState("");
  const [createKeyError, setCreateKeyError] = useState("");
  const [createdKey, setCreatedKey] = useState(null);
  const [keyAccess, setKeyAccess] = useState({});
  const [keySections, setKeySections] = useState({});
  const [fairshare, setFairshare] = useState({ mode: "shadow", limit: "" });
  const [providerDetailId, setProviderDetailId] = useState(null);
  const [providerSearch, setProviderSearch] = useState("");
  const [modelSearch, setModelSearch] = useState("");
  const [displayMode, setDisplayMode] = useState("all");
  const [category, setCategory] = useState("all");
  const [mediaKind, setMediaKind] = useState(null);
  const [statusFilter, setStatusFilter] = useState("all");
  const [testResults, setTestResults] = useState(null);
  const [newAccount, setNewAccount] = useState({});
  const [comboSearch, setComboSearch] = useState("");
  const [selectedCombos, setSelectedCombos] = useState([]);
  const [comboExtra, setComboExtra] = useState({}); // id -> {compression, chaos}
  const [comboModal, setComboModal] = useState(null); // {mode:'create'|'edit', combo?}
  const [capacity, setCapacity] = useState({
    vision: { enabled: true, roundRobin: false, models: ["contoh-kuat"] },
    audioInput: { enabled: true, roundRobin: false, models: [] },
  });
  const [chatMsgs, setChatMsgs] = useState([
    ["kamu", "Halo, model apa yang menjawab?"],
    ["kerja-harian", "Halo! Ini contoh jawaban di preview docs — bukan model sungguhan."],
  ]);
  const [chatInput, setChatInput] = useState("");
  const [chatModel, setChatModel] = useState("kerja-harian");
  const [usagePeriod, setUsagePeriod] = useState("24h");
  const bellRef = useRef(null);
  const bellPanelRef = useRef(null);
  const menuRef = useRef(null);

  // Dropdown header (bell + menu grid) dan drawer: tutup klik-luar/Escape.
  useEffect(() => {
    if (!bellOpen && !menuOpen && !drawer) return undefined;
    const onDown = (e) => {
      if (bellOpen && !bellRef.current?.contains(e.target) && !bellPanelRef.current?.contains(e.target)) setBellOpen(false);
      if (menuOpen && !menuRef.current?.contains(e.target)) setMenuOpen(false);
    };
    const onKey = (e) => {
      if (e.key !== "Escape") return;
      setBellOpen(false); setMenuOpen(false); setDrawer(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [bellOpen, menuOpen, drawer]);

  const say = (title, text) => setExplain({ title, text });
  const ok = (text) => setNotice({ kind: "ok", text });
  const copyText = async (text, id) => {
    try { await navigator.clipboard.writeText(text); setCopiedId(id); }
    catch { setNotice({ kind: "error", text: "Browser menolak salin otomatis — salin manual dari teksnya (contoh)." }); }
  };
  const pick = (id, label) => {
    setActive(id); setDrawer(false); setProviderDetailId(null);
    say(label, MENU_MEANING[id]);
  };
  const resetContoh = () => {
    setStore(resetPreviewState());
    setToggles({}); setVisibleKeys({}); setSelectedCombos([]); setComboExtra({});
    setProviderDetailId(null); setKeyAccess({}); setKeySections({});
    setChatMsgs([["kamu", "Halo, model apa yang menjawab?"], ["kerja-harian", "Halo! Ini contoh jawaban di preview docs — bukan model sungguhan."]]);
    setChatModel("kerja-harian");
    ok("Contoh direset ke keadaan awal. Semua key/akun/combo contoh buatanmu di preview ini sudah dibuang.");
    say("Reset contoh", "Mengembalikan preview ke data contoh awal. Tidak ada yang tersimpan di server atau browser — refresh halaman juga mereset.");
  };

  const searching = query.trim().length > 0;
  const match = (label) => !searching || label.toLowerCase().includes(query.trim().toLowerCase());
  const pinnedItems = ALL_NAV.filter(([id]) => pinned.includes(id));
  const unpinned = (items) => (searching ? items : items.filter(([id]) => !pinned.includes(id)));
  const modelsAvail = availableModels(store);
  const activeKeys = store.keys.filter((k) => k.active).length;
  const detailProvider = store.providers.find((p) => p.id === providerDetailId)
    || store.catalog.find((p) => p.id === providerDetailId) || null;
  const pageInfo = PAGE_INFO[active] || PAGE_INFO.endpoint;

  function SidebarIcon({ item, active: isActive }) {
    const token = item[3];
    return (
      <span
        className="flex size-7 shrink-0 items-center justify-center overflow-hidden rounded-lg transition-colors"
        style={isActive
          ? { backgroundColor: `var(--yr-menu-${token})`, color: "#fff" }
          : { backgroundColor: `var(--yr-menu-${token}-soft)`, color: `var(--yr-menu-${token})` }}
      >
        <Icon name={item[2]} size={18} fill={isActive} className="max-w-full overflow-hidden" />
      </span>
    );
  }

  function NavRow({ item }) {
    const [id, label] = item;
    const isActive = active === id;
    const isPinned = pinned.includes(id);
    return (
      <div className="group relative flex items-center">
        <button
          type="button" title={label} aria-current={isActive ? "page" : undefined}
          onClick={() => pick(id, label)}
          className={`flex items-center py-1 rounded-lg transition-all group min-w-0 flex-1 text-left ${compact ? "justify-center px-0" : "gap-3 px-3"} ${isActive ? "text-text-main" : "text-text-muted hover:bg-surface-2 hover:text-text-main"}`}
          style={isActive ? { backgroundColor: `var(--yr-menu-${item[3]}-soft)` } : undefined}
        >
          <SidebarIcon item={item} active={isActive} />
          <span className={`text-[13px] font-medium truncate ${compact ? "hidden" : ""}`}>{label}</span>
        </button>
        {!compact && (
          <button
            type="button"
            onClick={() => setPinned(isPinned ? pinned.filter((p) => p !== id) : [...pinned, id])}
            title={isPinned ? "Lepas sematan" : "Sematkan di atas"}
            aria-label={isPinned ? `Lepas sematan ${label}` : `Sematkan ${label}`}
            className={`absolute right-1.5 shrink-0 rounded-md p-1 text-text-muted transition-opacity hover:text-text-main cursor-pointer ${isPinned ? "opacity-100" : "opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto focus:opacity-100 focus:pointer-events-auto"}`}
          >
            <Icon name="push_pin" size={16} fill={isPinned} />
          </button>
        )}
      </div>
    );
  }

  function GroupHeader({ id, label }) {
    const open = groupsOpen[id] || searching;
    return (
      <button
        type="button" aria-expanded={open} title={label}
        onClick={() => setGroupsOpen({ ...groupsOpen, [id]: !groupsOpen[id] })}
        className={`flex w-full cursor-pointer items-center rounded-lg py-1.5 text-left text-xs font-semibold uppercase tracking-wider text-text-muted/60 transition-colors hover:text-text-muted ${compact ? "justify-center px-0" : "gap-2 px-4"}`}
      >
        <span className={`flex-1 ${compact ? "hidden" : ""}`}>{label}</span>
        <span className="material-symbols-outlined transition-transform duration-300 motion-reduce:transition-none"
          style={{ fontSize: 14, transform: open ? "rotate(180deg)" : "rotate(0deg)" }}>expand_more</span>
        <span className="sr-only">{open ? "Tutup" : "Buka"}</span>
      </button>
    );
  }

  function Collapsible({ open, children }) {
    return (
      <div className={`grid transition-[grid-template-rows] duration-300 ease-in-out motion-reduce:transition-none ${open ? "[grid-template-rows:1fr]" : "[grid-template-rows:0fr]"}`}>
        <div className="min-h-0 space-y-0.5 overflow-hidden" inert={!open ? true : undefined} aria-hidden={!open}>{children}</div>
      </div>
    );
  }

  const sidebar = (
    <aside className={`flex h-full max-h-full min-h-0 flex-col border-r border-border-subtle bg-vibrancy backdrop-blur-xl transition-[width] duration-300 ease-in-out motion-reduce:transition-none ${compact ? "w-[4.5rem]" : "w-[min(288px,85vw)]"}`}>
      <div className={`flex shrink-0 items-center gap-2 pt-5 pb-2 ${compact ? "justify-center px-2" : "px-6"}`}>
        <div className="w-3 h-3 rounded-full bg-[#FF5F56]" />
        <div className="w-3 h-3 rounded-full bg-[#FFBD2E]" />
        <div className="w-3 h-3 rounded-full bg-[#27C93F]" />
      </div>
      <div className={`flex shrink-0 flex-col gap-2 py-4 ${compact ? "px-3" : "px-6"}`}>
        <button type="button" title="YurRouter" onClick={() => pick("endpoint", "Endpoint & Key")}
          className={`flex items-center gap-3 text-left ${compact ? "justify-center" : ""}`}>
          <span className="flex items-center justify-center size-9 rounded-[10px] bg-brand-500 shadow-[var(--shadow-warm)]">
            <img src={`${BASE}/logo-y-white.svg`} alt="YurRouter" className="size-6" />
          </span>
          <span className={`flex flex-col ${compact ? "hidden" : ""}`}>
            <span className="text-lg font-semibold tracking-tight text-text-main">YurRouter</span>
            <span className="text-xs text-text-muted">v{VERSION}</span>
          </span>
        </button>
      </div>
      <nav className={`min-h-0 flex-1 space-y-0.5 overflow-y-auto overscroll-contain py-2 custom-scrollbar ${compact ? "px-2" : "px-4"}`} aria-label="Menu utama">
        <div className={`pb-2 ${compact ? "hidden" : ""}`}>
          <div className="relative">
            <Icon name="search" size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted pointer-events-none" />
            <input
              value={query} onChange={(e) => setQuery(e.target.value)}
              placeholder="Cari menu…" aria-label="Cari menu"
              className="w-full rounded-[10px] border border-transparent bg-surface-2 py-2.5 pl-9 pr-9 text-sm text-text-main outline-none placeholder:text-text-muted focus:ring-2 focus:ring-brand-500/30"
            />
            <button type="button" onClick={() => setPaletteOpen(true)} title="Buka Command Palette (Ctrl+K)"
              className="absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-[10px] text-text-muted">⌘K</button>
          </div>
        </div>
        <div className={`pb-2 ${compact ? "block" : "hidden"}`}>
          <button type="button" onClick={() => setPaletteOpen(true)} title="Cari menu (Ctrl+K)" aria-label="Cari menu"
            className="mx-auto flex size-9 cursor-pointer items-center justify-center rounded-[10px] bg-surface-2 text-text-muted hover:text-text-main">
            <Icon name="search" size={20} />
          </button>
        </div>
        {searching && !ALL_NAV.some(([, label]) => match(label)) && (
          <p className="px-3 py-4 text-center text-sm text-text-muted">Tidak ada menu yang cocok dengan “{query}”.</p>
        )}
        {!searching && pinnedItems.length > 0 && (
          <div className="space-y-0.5 pb-2">
            <p className={`mb-1 text-xs font-semibold uppercase tracking-wider text-text-muted/60 ${compact ? "hidden" : "px-4"}`}>Disematkan</p>
            {pinnedItems.map((item) => <NavRow key={item[0]} item={item} />)}
          </div>
        )}
        {unpinned(CORE.filter(([, label]) => match(label))).map((item) => <NavRow key={item[0]} item={item} />)}
        {unpinned(UTILITAS.filter(([, label]) => match(label))).length > 0 && (
          <div className="mt-2 space-y-0.5 pt-3">
            <GroupHeader id="utilitas" label="Utilitas" />
            <Collapsible open={groupsOpen.utilitas || searching}>
              {unpinned(UTILITAS.filter(([, label]) => match(label))).map((item) => <NavRow key={item[0]} item={item} />)}
            </Collapsible>
          </div>
        )}
        <div className="pt-3 mt-2 space-y-0.5">
          <GroupHeader id="system" label="System" />
          <Collapsible open={groupsOpen.system || searching}>
            {match(MEDIA_ITEM[1]) && (
              <>
                <button type="button" title={MEDIA_ITEM[1]} onClick={() => { setMediaOpen(!mediaOpen); say(MEDIA_ITEM[1], MENU_MEANING["media-providers"]); }}
                  className={`flex items-center py-1 rounded-lg transition-all group w-full text-left ${compact ? "justify-center px-0" : "gap-3 px-3"} ${active === "media-providers" ? "text-text-main" : "text-text-muted hover:bg-surface-2 hover:text-text-main"}`}
                  style={active === "media-providers" ? { backgroundColor: "var(--yr-menu-media-soft)" } : undefined}>
                  <SidebarIcon item={MEDIA_ITEM} active={active === "media-providers"} />
                  <span className={`text-[13px] font-medium flex-1 text-left truncate ${compact ? "hidden" : ""}`}>{MEDIA_ITEM[1]}</span>
                  <span className="material-symbols-outlined transition-transform" style={{ fontSize: 16, transform: mediaOpen || searching ? "rotate(180deg)" : "rotate(0deg)" }}>expand_more</span>
                </button>
                {(mediaOpen || searching) && (
                  <div className={compact ? "pl-0" : "pl-4"}>
                    {MEDIA_KINDS.filter(([, label]) => match(label)).map(([kind, label, icon]) => (
                      <button key={kind} type="button" title={label}
                        onClick={() => pick("media-providers", label)}
                        className={`flex w-full items-center py-1 rounded-lg transition-all group text-left ${compact ? "justify-center px-0" : "gap-3 px-4"} text-text-muted hover:bg-surface-2 hover:text-text-main`}>
                        <Icon name={icon} size={16} className="max-w-full overflow-hidden" />
                        <span className={`text-sm truncate ${compact ? "hidden" : ""}`}>{label}</span>
                      </button>
                    ))}
                  </div>
                )}
              </>
            )}
            {unpinned(SYSTEM.filter(([, label]) => match(label))).map((item) => <NavRow key={item[0]} item={item} />)}
            {match(SETTINGS_ITEM[1]) && <NavRow item={SETTINGS_ITEM} />}
          </Collapsible>
        </div>
      </nav>
      <div className={`shrink-0 pb-2 ${compact ? "px-2" : "px-4"}`}>
        <button type="button" onClick={() => setCompact(!compact)}
          title={compact ? "Kembali ke sidebar lebar" : "Mode rapat (ikon saja)"}
          aria-label={compact ? "Kembali ke sidebar lebar" : "Mode rapat"} aria-pressed={compact}
          className={`flex w-full cursor-pointer items-center rounded-[10px] py-2 text-text-muted transition-colors hover:bg-surface-2 hover:text-text-main ${compact ? "justify-center px-0" : "gap-3 px-3"}`}>
          <Icon name={compact ? "left_panel_open" : "left_panel_close"} size={20} />
          <span className={`text-[13px] font-medium flex-1 text-left ${compact ? "hidden" : ""}`}>{compact ? "Mode lebar" : "Mode rapat"}</span>
        </button>
      </div>
      <div className={`shrink-0 pb-4 ${compact ? "hidden" : "px-4"}`}>
        <div className="flex items-center gap-3 rounded-xl border border-border-subtle bg-surface-2/60 p-3">
          <img src={`${BASE}/mascot.webp`} alt="Maskot YurRouter" width={44} height={44} loading="lazy" decoding="async" className="size-11 rounded-full object-cover ring-2 ring-[#FFA8C5] shrink-0" />
          <div className="min-w-0">
            <p className="text-[13px] font-semibold text-text-main truncate">YurRouter</p>
            <p className="text-[11px] text-text-muted truncate">v{VERSION}</p>
          </div>
        </div>
      </div>
    </aside>
  );

  const header = (
    <header className={`relative shrink-0 flex items-center justify-between gap-3 px-4 lg:px-8 pt-3 pb-2 border-b border-border-subtle bg-surface/60 backdrop-blur-xl lg:bg-transparent lg:backdrop-blur-none z-20 ${pageInfo[3]}`}>
      <div className="flex items-center gap-3 lg:hidden shrink-0">
        <button type="button" onClick={() => setDrawer(true)} aria-label="Buka menu" aria-expanded={drawer}
          className="text-text-main hover:text-primary transition-colors">
          <Icon name="menu" size={24} />
        </button>
      </div>
      <div className="flex flex-col min-w-0 flex-1">
        {active === "providers" && detailProvider ? (
          <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
            <button type="button" onClick={() => setProviderDetailId(null)}
              className="hidden sm:flex shrink-0 text-text-muted hover:text-primary transition-colors truncate">Providers</button>
            <Icon name="chevron_right" size={16} className="text-text-muted hidden sm:inline" />
            <h1 className="text-base lg:text-2xl font-semibold text-text-main tracking-tight truncate">{detailProvider.name}</h1>
          </div>
        ) : (
          <div>
            <div className="flex items-center gap-2">
              <Icon name={pageInfo[2]} size={24} className="text-primary" />
              <h1 className="text-base lg:text-2xl font-semibold tracking-tight truncate text-text-main">{pageInfo[0]}</h1>
            </div>
            <p className="hidden lg:block text-sm text-text-muted truncate">{pageInfo[1]}</p>
          </div>
        )}
      </div>
      <div className="flex items-center gap-1 shrink-0">
        <div className="relative" ref={bellRef}>
          <button type="button" onClick={() => { setBellOpen(!bellOpen); setMenuOpen(false); say("Notifikasi", "Kabar kejadian penting, mis. ringkasan tes semua model atau kuota hampir habis."); }}
            title="2 notifikasi aktif" aria-label="2 notifikasi aktif" aria-haspopup="dialog" aria-expanded={bellOpen}
            className="relative flex min-h-11 min-w-11 cursor-pointer items-center justify-center rounded-lg text-text-muted transition-colors hover:bg-surface-2 hover:text-text-main">
            <Icon name="notifications" size={20} />
            <span className="absolute right-0.5 top-0.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-red-500 px-1 text-[10px] font-bold text-white">2</span>
          </button>
        </div>
        <button type="button" onClick={() => { setDark(!dark); say(dark ? "Mode terang" : "Mode gelap", "Tema dashboard terang/gelap."); }}
          aria-label={`Switch to ${dark ? "light" : "dark"} mode`} title={`Switch to ${dark ? "light" : "dark"} mode`}
          className="flex items-center justify-center size-10 rounded-full text-text-muted hover:text-text-main hover:bg-surface-2 transition-colors">
          <Icon name={dark ? "light_mode" : "dark_mode"} size={20} />
        </button>
        <button type="button" onClick={() => setLangOpen(true)} title="Language"
          className="flex items-center justify-center p-2 rounded-lg text-text-muted hover:text-text-main hover:bg-black/5 dark:hover:bg-white/5 transition-all">
          <span className="text-lg leading-none">🇮🇩</span>
        </button>
        <div className="relative" ref={menuRef}>
          <button type="button" onClick={() => { setMenuOpen(!menuOpen); setBellOpen(false); }} title="Menu" aria-label="Menu" aria-expanded={menuOpen}
            className="flex items-center justify-center p-2 rounded-lg text-text-muted hover:text-text-main hover:bg-black/5 dark:hover:bg-white/5 transition-all">
            <Icon name="grid_view" size={20} />
          </button>
          {menuOpen && (
            <div className="absolute right-0 top-full mt-2 w-60 bg-surface border border-black/10 dark:border-white/10 rounded-xl shadow-2xl z-50 overflow-hidden py-1">
              {[
                ["history", "Change Log", false, () => say("Change Log", "Catatan perubahan tiap versi YurRouter.")],
                [dark ? "light_mode" : "dark_mode", "Theme", false, () => setDark(!dark)],
                ["power_settings_new", "Shutdown", true, () => say("Shutdown", "Mematikan server YurRouter. Di preview ini tidak ada server yang dimatikan.")],
                ["logout", "Logout", true, () => say("Logout", "Keluar dari dashboard. Di preview ini kamu tetap di halaman docs.")],
              ].map(([icon, label, danger, run]) => (
                <button key={label} type="button" onClick={() => { setMenuOpen(false); run(); }}
                  className={`flex items-center gap-3 w-full px-4 py-2.5 text-sm transition-colors ${danger ? "text-red-500 hover:bg-red-500/10" : "text-text-main hover:bg-black/5 dark:hover:bg-white/5"}`}>
                  <Icon name={icon} size={20} className={danger ? "" : "text-text-muted"} />
                  <span className="flex-1 text-left">{label}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
      {bellOpen && (
        <div ref={bellPanelRef} className="absolute right-3 lg:right-8 top-full mt-2 w-[min(92vw,340px)] max-w-[calc(100%-1.5rem)] rounded-xl border border-border bg-surface shadow-2xl z-50 overflow-hidden" role="dialog" aria-label="Notifikasi">
          <p className="px-4 py-3 text-sm font-semibold text-text-main border-b border-border-subtle">Notifikasi</p>
          {[["Tes semua model selesai", "3 dari 3 model contoh OK (simulasi)."], ["Kuota hampir habis", "ContohB sisa 18% (contoh)."]].map(([t, d]) => (
            <button key={t} type="button" onClick={() => say(t, d)} className="block w-full px-4 py-3 text-left hover:bg-surface-2 transition-colors">
              <span className="block text-sm font-medium text-text-main">{t}</span>
              <span className="block text-xs text-text-muted mt-0.5">{d}</span>
            </button>
          ))}
        </div>
      )}
    </header>
  );

  function EndpointPage() {
    // Urutan/warna/ikon/sub persis SummaryTiles dashboard asli:
    // mint/dns, pink/radar, lavender/bar_chart, peach/layers, butter/group, biru/key.
    const tiles = [
      { id: "providers", label: "Providers", icon: "dns", color: "#7ED3A6", value: store.providers.length, sub: "terhubung" },
      { id: "scan", label: "Model Sehat", icon: "radar", color: "#FFA8C5", value: `${modelsAvail.length}/${modelsAvail.length}`, sub: "24 jam terakhir" },
      { id: "usage", label: "Request 24 Jam", icon: "bar_chart", color: "#C4B5FD", value: 15, sub: "semua model" },
      { id: "combos", label: "Combo", icon: "layers", color: "#FFB59E", value: store.combos.length, sub: "combo tersimpan" },
      { id: "free-pool", label: "Free Pool", icon: "group", color: "#FFD166", value: 1, sub: "model aktif" },
      { id: "endpoint", label: "API Key", icon: "key", color: "#2F6BFF", value: activeKeys, sub: "kunci aktif" },
    ];
    const endpoints = [
      { kind: "Local", url: "http://localhost:20129/v1", desc: "Alamat API YurRouter di mesin ini. Tempel alamat ini sebagai base URL di tool AI kamu." },
    ];
    return (
      <div className="flex flex-col gap-8">
        <section aria-label="Ringkasan" className="flex flex-col gap-3">
          <div>
            <h2 className="text-lg font-semibold text-text-main">Ringkasan</h2>
            <p className="text-sm text-text-muted">Sekilas kondisi router — ketuk ubin untuk membuka halamannya.</p>
          </div>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
            {tiles.map((t) => (
              <button key={t.label} type="button" onClick={() => pick(t.id, t.label)}
                className="group flex min-w-0 flex-col gap-2 overflow-hidden rounded-2xl border border-border-subtle bg-surface p-4 text-left transition-all hover:-translate-y-0.5 hover:shadow-md"
                style={{ borderTopWidth: 3, borderTopColor: t.color }}>
                <span className="flex items-center justify-between">
                  <span className="flex size-9 shrink-0 items-center justify-center rounded-xl" style={{ backgroundColor: `${t.color}29`, color: t.color }}>
                    <Icon name={t.icon} size={20} />
                  </span>
                  <Icon name="chevron_right" size={16} className="shrink-0 text-text-muted" />
                </span>
                <span className="block min-w-0">
                  <span className="block truncate text-2xl font-bold leading-none text-text-main">{t.value}</span>
                  <span className="mt-1 block truncate text-sm font-medium text-text-main">{t.label}</span>
                  <span className="block truncate text-xs text-text-muted">{t.sub}</span>
                </span>
              </button>
            ))}
          </div>
        </section>

        <Card id="api-endpoint">
          <h2 className="text-lg font-semibold text-text-main mb-4 flex items-center gap-2">
            <Icon name="api" size={24} className="text-primary" />
            API Endpoint
          </h2>
          <div className="flex flex-col gap-2">
            {endpoints.map((e) => (
              <div key={e.kind} className="flex items-center gap-2">
                <span className="text-xs font-mono px-1.5 py-0.5 rounded shrink-0 min-w-[88px] text-center bg-surface-2 text-text-muted">{e.kind}</span>
                <div className="flex-1 min-w-0 flex items-center gap-2">
                  <input readOnly value={e.url} aria-label={`Endpoint ${e.kind}`}
                    onClick={() => say(`Endpoint ${e.kind}`, e.desc)}
                    className="flex-1 min-w-0 py-2.5 px-3 text-sm text-text-main bg-surface-2 rounded-[10px] border border-transparent font-mono truncate focus:outline-none focus:ring-2 focus:ring-brand-500/30" />
                  <button type="button" onClick={() => copyText(e.url, `endpoint-${e.kind}`)} title="Copy to clipboard" aria-label="Copy to clipboard"
                    className="p-2 hover:bg-black/5 dark:hover:bg-white/5 rounded text-text-muted hover:text-primary transition-colors shrink-0">
                    <Icon name={copiedId === `endpoint-${e.kind}` ? "check" : "content_copy"} size={18} />
                  </button>
                </div>
              </div>
            ))}
            {["Tunnel", "Tailscale"].map((kind) => (
              <div key={kind} className="flex items-center gap-2">
                <span className="text-xs font-mono px-1.5 py-0.5 rounded shrink-0 min-w-[88px] text-center bg-surface-2 text-text-muted">{kind}</span>
                <div className="flex-1 min-w-0 flex items-center gap-2">
                  <input readOnly value="" placeholder={kind === "Tunnel" ? "Tunnel tidak berjalan (contoh)" : "Tailscale tidak terhubung (contoh)"} aria-label={`Endpoint ${kind}`}
                    onClick={() => say(kind, kind === "Tunnel"
                      ? "Tunnel membuka alamat publik sementara ke dashboard/API ini. Di preview tidak ada tunnel yang dibuka."
                      : "Tailscale memberi alamat privat antarperangkatmu. Di preview tidak ada koneksi Tailscale.")}
                    className="flex-1 min-w-0 py-2.5 px-3 text-sm text-text-main bg-surface-2 rounded-[10px] border border-transparent font-mono truncate placeholder:text-text-muted/70 focus:outline-none focus:ring-2 focus:ring-brand-500/30" />
                  <Button size="sm" className="shrink-0"
                    onClick={() => say(kind, kind === "Tunnel"
                      ? "Tombol ini menyalakan tunnel publik di dashboard asli. Di preview sengaja tidak membuka apa pun."
                      : "Tombol ini menyambungkan Tailscale di dashboard asli. Di preview sengaja tidak menyambungkan apa pun.")}>
                    Enable
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </Card>

        <Card id="api-keys">
          <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-lg font-semibold text-text-main flex items-center gap-2">
                <Icon name="vpn_key" size={24} className="text-primary" />
                API Keys
              </h2>
              <Button icon="add"
                onClick={() => { setShowCreateKey(true); say("Buat key", "Membuat API key baru untuk ditempel ke tool AI. Nilai key hanya ditampilkan sekali saat dibuat."); }}>
                Buat key
              </Button>
            </div>
            <div className="flex items-center justify-between gap-4 pb-4 border-b border-border">
              <div className="min-w-0">
                <p className="font-medium text-text-main">Wajib pakai API key</p>
                <p className="text-sm text-text-muted">Permintaan tanpa key yang valid akan ditolak</p>
              </div>
              <Toggle hideLabel checked={store.requireApiKey} label="Wajib pakai API key"
                onChange={(v) => { setStore({ ...store, requireApiKey: v }); say("Wajib pakai API key", v ? "Request tanpa API key ditolak (401)." : "Request tanpa API key diterima. Lebih longgar, tapi siapa pun yang bisa menjangkau endpoint bisa memakai kuotamu."); }} />
            </div>
            <div className="pb-4 border-b border-border">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-semibold text-text-main">Fairshare per API key</h3>
                <span className="rounded-full px-2 py-0.5 text-[11px] font-medium bg-surface-2 text-text-muted">flag mati</span>
              </div>
              <p className="mt-1 text-[13px] leading-snug text-text-muted">
                Pemakaian tiap API key dihitung sendiri dalam jendela bergulir 1 jam. Mode shadow hanya mencatat; enforce menolak request (429) bila batas token per key terlampaui. Tanpa batas, fairshare hanya jadi petunjuk penjadwalan. Flag server <code className="break-all font-mono">YUR_FEATURE_FAIRSHARE</code> default mati — pengaturan ini baru berlaku setelah flag dinyalakan.
              </p>
              <div className="mt-3 flex flex-wrap items-end gap-3">
                <div className="flex flex-col gap-1.5 w-full min-w-0 max-w-[260px]">
                  <label className="text-sm font-medium text-text-main">Mode</label>
                  <CompactSelect value={fairshare.mode} ariaLabel="Mode fairshare"
                    options={[{ value: "shadow", label: "Shadow — catat saja" }, { value: "enforce", label: "Enforce — tolak bila lewat batas" }]}
                    onChange={(e) => { setFairshare({ ...fairshare, mode: e.target.value }); say("Mode fairshare", e.target.value === "enforce" ? "Enforce menolak request (429) bila batas token per key terlampaui." : "Shadow hanya mencatat pemakaian per key, tidak menolak apa pun."); }} />
                </div>
                <Input label="Batas token per key per jam" type="number" min="1" value={fairshare.limit}
                  placeholder="kosong = tanpa batas keras" className="w-full min-w-0 max-w-[240px]"
                  onChange={(e) => setFairshare({ ...fairshare, limit: e.target.value })} />
                <Button onClick={() => { ok("Pengaturan fairshare tersimpan (contoh)."); say("Simpan fairshare", "Menyimpan mode dan batas fairshare. Di preview hanya contoh di memori."); }}>
                  Simpan fairshare
                </Button>
              </div>
            </div>
            {store.keys.length === 0 && (
              <p className="text-center py-8 text-text-muted">Belum ada API key. Buat key pertama untuk mulai memakai API.</p>
            )}
            {store.keys.map((k) => {
              const accessOn = !!keyAccess[k.id];
              const sections = keySections[k.id] || {};
              return (
                <div key={k.id} className="flex flex-col gap-2">
                  <section aria-label="Key" className="rounded-2xl border border-black/[0.06] bg-black/[0.02] p-3 sm:p-4 dark:border-white/[0.08] dark:bg-white/[0.03]">
                    <div className="mb-2 flex items-center gap-2">
                      <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-sky-500/15 text-sky-600 dark:text-sky-300">
                        <Icon name="vpn_key" size={16} />
                      </span>
                      <h3 className="text-sm font-semibold text-text-main">Key</h3>
                      {!k.active && <Badge variant="warning">paused</Badge>}
                      <span className="flex-1" />
                      <Toggle size="sm" hideLabel checked={k.active} label={`Aktifkan ${k.name}`}
                        onChange={(v) => { setStore(setKeyActive(store, k.id, v)); say(v ? "Key diaktifkan" : "Key dijeda", "Key yang dijeda langsung ditolak, tanpa perlu dihapus."); }} />
                      <button type="button" title="Hapus key" aria-label={`Hapus key ${k.name}`}
                        onClick={() => setConfirm({ title: "Hapus API Key", danger: true, confirmLabel: "Hapus",
                          message: `Hapus API key "${k.name}"? Tool yang memakai key ini akan berhenti bekerja.`,
                          run: () => { setStore(deleteKey(store, k.id).state); ok("API key contoh dihapus."); say("Hapus key", "Key yang dihapus tidak bisa dipakai lagi dan tidak bisa dikembalikan."); } })}
                        className="p-1.5 rounded-lg text-red-500 hover:bg-red-500/10 transition-colors">
                        <Icon name="delete" size={18} />
                      </button>
                    </div>
                    <div className="flex flex-col gap-1">
                      <p className="font-medium text-text-main truncate">{k.name}</p>
                      <div className="flex items-center gap-1 min-w-0">
                        <code className="flex-1 min-w-0 truncate font-mono text-sm text-text-muted">
                          {visibleKeys[k.id] ? k.value : maskKey(k.value)}
                        </code>
                        <button type="button" title={visibleKeys[k.id] ? "Sembunyikan key" : "Tampilkan key"}
                          aria-label={visibleKeys[k.id] ? "Sembunyikan key" : "Tampilkan key"}
                          onClick={() => { setVisibleKeys({ ...visibleKeys, [k.id]: !visibleKeys[k.id] }); say("Tampilkan key", "Melihat nilai key contoh. Key sungguhan jangan dibagikan."); }}
                          className="p-1.5 rounded-lg text-text-muted hover:bg-black/5 dark:hover:bg-white/5 hover:text-primary transition-colors shrink-0">
                          <Icon name={visibleKeys[k.id] ? "visibility_off" : "visibility"} size={18} />
                        </button>
                        <button type="button" title="Copy to clipboard" aria-label="Copy to clipboard"
                          onClick={() => copyText(k.value, k.id)}
                          className="p-1.5 rounded-lg text-text-muted hover:bg-black/5 dark:hover:bg-white/5 hover:text-primary transition-colors shrink-0">
                          <Icon name={copiedId === k.id ? "check" : "content_copy"} size={18} />
                        </button>
                      </div>
                      <p className="text-xs text-text-muted">Dibuat {k.createdLabel}</p>
                    </div>
                  </section>
                  <section aria-label="Batas akses" className="rounded-2xl border border-black/[0.06] bg-black/[0.02] p-3 sm:p-4 dark:border-white/[0.08] dark:bg-white/[0.03]">
                    <div className="flex items-center gap-2">
                      <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-amber-500/15 text-amber-600 dark:text-amber-300">
                        <Icon name="lock" size={16} />
                      </span>
                      <h3 className="text-sm font-semibold text-text-main">Batas akses</h3>
                      <span className="flex-1" />
                      <Toggle size="sm" hideLabel checked={accessOn} label={`Batasi akses ${k.name}`}
                        onChange={(v) => { setKeyAccess({ ...keyAccess, [k.id]: v }); say("Batasi akses", v ? "Key ini hanya boleh memanggil combo/model yang kamu daftarkan." : "Key ini boleh memanggil semua combo/model."); }} />
                    </div>
                    {!accessOn && <p className="mt-2 text-xs text-text-muted">Key ini boleh memanggil semua combo/model.</p>}
                    {accessOn && (
                      <div className="mt-3 flex flex-wrap gap-2">
                        {modelsAvail.slice(0, 3).map((m) => (
                          <span key={m} className="inline-flex items-center gap-1 rounded-full bg-surface-2 px-2.5 py-1 text-xs font-mono text-text-main">
                            {m}
                            <button type="button" aria-label={`Hapus ${m} dari daftar izin`} className="text-text-muted hover:text-red-500"><Icon name="close" size={16} /></button>
                          </span>
                        ))}
                        <Button size="sm" variant="secondary" icon="add" onClick={() => say("Tambah izin model", "Memilih combo/model yang boleh dipanggil key ini.")}>Tambah model</Button>
                      </div>
                    )}
                  </section>
                  {[
                    ["routing", "Aturan routing", "route", "bg-violet-500/15 text-violet-600 dark:text-violet-300",
                      "Aturan per key: model diizinkan, batas token, dan strategi khusus key ini."],
                    ["templates", "Templat", "dashboard_customize", "bg-emerald-500/15 text-emerald-600 dark:text-emerald-300",
                      "Kumpulan aturan yang bisa dipakai banyak key."],
                  ].map(([sec, title, icon, chip, desc]) => (
                    <section key={sec} aria-label={title} className="rounded-2xl border border-black/[0.06] bg-black/[0.02] dark:border-white/[0.08] dark:bg-white/[0.03]">
                      <button type="button" aria-expanded={!!sections[sec]}
                        onClick={() => { setKeySections({ ...keySections, [k.id]: { ...sections, [sec]: !sections[sec] } }); say(title, desc); }}
                        className="flex w-full items-center gap-2 rounded-2xl p-3 text-left transition hover:bg-black/[0.02] sm:p-4 dark:hover:bg-white/[0.03]">
                        <span className={`flex size-7 shrink-0 items-center justify-center rounded-lg ${chip}`}><Icon name={icon} size={16} /></span>
                        <span className="text-sm font-semibold text-text-main">{title}</span>
                        <span className="flex-1" />
                        <Icon name={sections[sec] ? "expand_less" : "expand_more"} size={20} className="text-text-muted" />
                      </button>
                      {sections[sec] && (
                        <div className="px-3 pb-3 sm:px-4 sm:pb-4">
                          <p className="text-xs text-text-muted">{desc}</p>
                          {sec === "routing" ? (
                            <div className="mt-3 flex flex-wrap gap-2">
                              <CompactSelect className="w-full max-w-[260px]" value="fallback" ariaLabel="Strategi key"
                                options={COMBO_STRATEGIES.map(([v, l, d]) => ({ value: v, label: l, description: d }))}
                                onChange={(e) => { const s = COMBO_STRATEGIES.find(([v]) => v === e.target.value); say(s[1], s[3]); }} />
                              <Button size="sm" variant="secondary" icon="add" onClick={() => say("Tambah model diizinkan", "Model yang boleh dipanggil key ini.")}>Model diizinkan</Button>
                            </div>
                          ) : (
                            <Button size="sm" variant="secondary" icon="add" className="mt-3" onClick={() => say("Buat templat", "Templat aturan baru untuk dipakai banyak key.")}>Buat templat</Button>
                          )}
                        </div>
                      )}
                    </section>
                  ))}
                </div>
              );
            })}
          </div>
        </Card>
      </div>
    );
  }

  function providerEntries() {
    const connected = store.providers.map((p) => ({ ...p, connected: true, category: p.id === "prov-contoh-ai" ? "free" : "apikey" }));
    const catalog = store.catalog.map((p) => ({ ...p, connected: false, category: p.id === "prov-gratis-contoh" ? "free" : "apikey" }));
    return [
      { id: "custom", title: "Custom Providers (OpenAI/Anthropic Compatible)", desc: "Endpoint kompatibel buatanmu sendiri.", items: [
        { id: "custom-contoh", name: "ContohCustom", connected: false, category: "custom", models: ["contoh-custom-1"], connections: [] },
      ]},
      { id: "oauth", title: "OAuth Providers", desc: "Login dengan akun langganan.", items: [
        { id: "oauth-contoh", name: "ContohOAuth", connected: false, category: "oauth", models: ["contoh-oauth-1"], connections: [] },
      ]},
      { id: "free", title: "Free Tier Providers", desc: "Tier gratis tanpa kartu.", items: connected.concat(catalog).filter((p) => p.category === "free") },
      { id: "apikey", title: "API Key Providers", desc: "Tempel API key provider.", items: connected.concat(catalog).filter((p) => p.category === "apikey") },
      { id: "media", title: "Media Providers", desc: "Embedding, gambar, video, TTS, STT.", items: [
        { id: "media-contoh", name: "ContohMedia", connected: false, category: "media", models: ["contoh-image-1", "contoh-tts-1"], connections: [] },
      ]},
      { id: "freellmapi", title: "FreeLLMAPI", desc: "Agregator model gratis.", items: [
        { id: "freellm-contoh", name: "FreeLLMAPI (contoh)", connected: false, category: "free", models: ["contoh-free-1"], connections: [] },
      ]},
    ];
  }

  function ProviderCard({ p }) {
    const initial = p.name.replace(/[^A-Za-z]/g, "").slice(0, 2).toUpperCase();
    if (displayMode === "compact") {
      return (
        <button type="button" onClick={() => { setProviderDetailId(p.id); say(p.name, p.connected ? "Provider contoh yang sudah aktif dengan akun fake. Klik model untuk tes simulasi." : "Provider contoh yang belum terhubung. Hubungkan untuk melihat alurnya — tetap fake."); }}
          className="flex w-full items-center gap-2 rounded-lg border border-border-subtle bg-surface px-2 py-1.5 text-left hover:bg-surface-2 transition-colors">
          <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-brand-500/10 text-[10px] font-bold text-brand-600 dark:text-brand-300">{initial}</span>
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-text-main">{p.name}</span>
          <Badge variant={p.connected ? "success" : "default"} dot>{p.connected ? "aktif" : "belum"}</Badge>
        </button>
      );
    }
    return (
      <Card padding="xs" className="h-full">
        <button type="button" onClick={() => { setProviderDetailId(p.id); say(p.name, p.connected ? "Provider contoh yang sudah aktif dengan akun fake. Klik model untuk tes simulasi." : "Provider contoh yang belum terhubung. Hubungkan untuk melihat alurnya — tetap fake."); }}
          className="flex w-full items-start gap-3 text-left">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-brand-500/10 text-xs font-bold text-brand-600 dark:text-brand-300">{initial}</span>
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2 min-w-0">
              <span className="truncate text-base font-semibold text-text-main">{p.name}</span>
              <Badge variant={p.connected ? "success" : "default"} dot>{p.connected ? "aktif" : "belum"}</Badge>
            </span>
            <span className="mt-0.5 block truncate text-xs text-text-muted">
              {p.connected ? `${p.connections.length} koneksi · ${p.models.length} model (contoh)` : `${p.models.length} model · belum terhubung (contoh)`}
            </span>
          </span>
          <Icon name="chevron_right" size={16} className="shrink-0 text-text-muted" />
        </button>
      </Card>
    );
  }

  function ProvidersPage() {
    const groups = providerEntries();
    const all = groups.flatMap((g) => g.items);
    const configured = all.filter((p) => p.connected).length;
    const groupStat = (id) => {
      const items = groups.find((g) => g.id === id).items;
      return [items.filter((p) => p.connected).length, items.length];
    };
    const cats = [
      ["all", "Semua", configured, all.length, "#2F6BFF"],
      ["custom", "Custom", ...groupStat("custom"), "#94B8D8"],
      ["oauth", "OAuth", ...groupStat("oauth"), "#C4B5FD"],
      ["free", "Free Tier", ...groupStat("free"), "#7ED3A6"],
      ["apikey", "API Key", ...groupStat("apikey"), "#FFD166"],
      ["media", "Media", ...groupStat("media"), "#FFA8C5"],
    ];
    const visible = (p) => {
      if (displayMode === "configured" && !p.connected) return false;
      if (statusFilter === "active" && !p.connected) return false;
      if (statusFilter === "inactive" && p.connected) return false;
      if (providerSearch && !p.name.toLowerCase().includes(providerSearch.toLowerCase())) return false;
      if (modelSearch && !p.models.some((m) => m.toLowerCase().includes(modelSearch.toLowerCase()))) return false;
      return true;
    };
    // Susunan persis ProviderSummaryCard asli: satu baris flex-wrap
    // (cari + mode tampilan + aksi h-9), lalu filter kategori dan media
    // masing-masing dipisah garis border-t.
    const actionBtn = "inline-flex h-9 items-center gap-2 rounded-full px-4 text-[15px] font-medium transition-colors";
    const secondaryBtn = `${actionBtn} border border-border bg-transparent text-text-main hover:bg-surface-2`;
    const filterBtn = (active) => `inline-flex h-9 grow items-center justify-center gap-1.5 rounded-full px-3 text-sm font-medium text-text-main transition-colors sm:grow-0 ${active ? "border border-border bg-surface-2" : "bg-transparent hover:bg-surface-2"}`;
    const searchField = (value, setValue, placeholder, icon) => (
      <div className="relative min-w-[140px] flex-1">
        <Icon name={icon} size={20} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted pointer-events-none" />
        <input value={value} onChange={(e) => setValue(e.target.value)} placeholder={placeholder} aria-label={placeholder.replace(/…$/, "")}
          className="h-10 w-full rounded-[10px] border border-border bg-transparent py-2 pl-10 pr-3 text-[15px] text-text-main outline-none placeholder:text-text-muted focus:ring-2 focus:ring-brand-500/30 sm:text-sm" />
      </div>
    );
    return (
      <div className="flex min-w-0 flex-col gap-6">
        <Card padding="sm">
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-3">
              {searchField(providerSearch, setProviderSearch, "Cari provider…", "search")}
              {searchField(modelSearch, setModelSearch, "Cari berdasarkan model…", "psychology")}
              <div className="flex w-full items-center rounded-[10px] border border-border bg-black/[0.02] p-0.5 dark:bg-white/[0.03] sm:w-auto" role="tablist" aria-label="Mode tampilan">
                {[["all", "Semua", "view_module"], ["configured", "Terkonfigurasi", "check_circle"], ["compact", "Rapat", "view_agenda"]].map(([v, label, icon]) => (
                  <button key={v} type="button" role="tab" aria-selected={displayMode === v}
                    onClick={() => { setDisplayMode(v); say(`Mode ${label}`, v === "compact" ? "Daftar provider rapat satu baris." : v === "configured" ? "Hanya provider yang sudah terkonfigurasi." : "Semua provider di katalog."); }}
                    className={`inline-flex h-8 grow cursor-pointer items-center justify-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors sm:grow-0 ${displayMode === v ? "bg-bg text-text-main shadow-sm dark:bg-black/40" : "text-text-muted hover:bg-surface-2/70 hover:text-text-main"}`}>
                    <Icon name={icon} size={14} />{label}
                  </button>
                ))}
              </div>
              <button type="button" className={`${actionBtn} bg-[#FFB59E] text-black hover:bg-[#FFA88F]`}
                onClick={() => say("Guided Tour", "Tur terpandu mengenalkan dashboard. Di preview ini cukup klik menu dan baca pengertian di bawah.")}>
                <Icon name="add" size={20} /> Guided Tour
              </button>
              <button type="button" className={secondaryBtn} onClick={() => say("Impor dari file", "Mengimpor koneksi provider dari file ekspor. Di preview tidak ada file yang dibaca.")}>
                <Icon name="upload_file" size={20} /> Impor dari file
              </button>
              <button type="button" className={secondaryBtn} onClick={() => say("Model baru", "Menambah model kustom ke katalog lokal.")}>
                <Icon name="new_releases" size={20} /> Model baru
              </button>
              <button type="button" className={secondaryBtn} onClick={() => say("Impor ekspor OAuth", "Mengimpor hasil ekspor OAuth dari tool lain. Di preview tidak ada token yang dibaca.")}>
                <Icon name="key_vertical" size={20} /> Impor ekspor OAuth
              </button>
              <button type="button" className={secondaryBtn}
                onClick={() => { setStore(simulateModelTest(store, store.providers[0]?.id).state); setTestResults(modelsAvail.map((m) => [m, true])); say("Tes Semua", "Menguji semua model terhubung. Di preview hasilnya simulasi, tanpa request ke provider."); }}>
                <Icon name="play_arrow" size={20} /> Tes Semua
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
              {cats.map(([id, label, done, total, color]) => (
                <button key={id} type="button" aria-pressed={category === id} title={label}
                  onClick={() => { setCategory(id); say(label, `Filter kategori provider: ${label}.`); }}
                  className={filterBtn(category === id)}>
                  <span aria-hidden="true" className="size-2 shrink-0 rounded-full" style={{ backgroundColor: color }} />
                  <span>{label}</span>
                  <span className="text-[11px] text-text-muted">{done}/{total}</span>
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
              <span className="mr-1 text-[11px] font-medium uppercase tracking-wide text-text-muted">Media</span>
              {MEDIA_KINDS.map(([kind, label, icon]) => (
                <button key={kind} type="button" aria-pressed={mediaKind === kind}
                  onClick={() => { setMediaKind(mediaKind === kind ? null : kind); say(label, `Filter provider media jenis ${label}.`); }}
                  className={filterBtn(mediaKind === kind)}>
                  <Icon name={icon} size={18} />{label}
                </button>
              ))}
              {mediaKind && (
                <button type="button" onClick={() => setMediaKind(null)}
                  className={`${filterBtn(false)} text-text-muted underline-offset-2 hover:underline`}>
                  Bersihkan filter
                </button>
              )}
            </div>
          </div>
        </Card>
        <div className="flex items-center justify-end">
          <CompactSelect className="w-full sm:w-[240px]"
            selectClassName="h-8 rounded-lg border-black/10 bg-black/[0.02] px-2 py-1 text-xs dark:border-white/10 dark:bg-white/[0.03]"
            value={statusFilter} ariaLabel="Filter status"
            options={[{ value: "all", label: "Semua status" }, { value: "active", label: "Aktif" }, { value: "inactive", label: "Belum terhubung" }]}
            onChange={(e) => { setStatusFilter(e.target.value); say("Filter status", "Menyaring provider menurut status koneksinya."); }} />
        </div>
        {groups.filter((g) => category === "all" || g.id === category).map((g) => {
          const items = g.items.filter(visible);
          if (!items.length) return null;
          return (
            <section key={g.id} className="flex min-w-0 flex-col gap-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="text-lg sm:text-xl font-semibold text-text-main">{g.title} <span className="text-sm font-normal text-text-muted">({items.length})</span></h2>
                  <p className="text-xs text-text-muted">{g.desc}</p>
                </div>
                <Button size="sm" variant="outline" className="shrink-0"
                  onClick={() => { setStore(simulateModelTest(store, store.providers[0]?.id).state); setTestResults(items.flatMap((p) => p.models).map((m) => [m, true])); say("Tes Semua", "Menguji model di grup ini. Di preview hasilnya simulasi."); }}>
                  Tes Semua
                </Button>
              </div>
              <div className={displayMode === "compact" ? "flex flex-col gap-1" : "grid grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-4 lg:grid-cols-3 2xl:grid-cols-4"}>
                {items.map((p) => <ProviderCard key={p.id} p={p} />)}
              </div>
            </section>
          );
        })}
      </div>
    );
  }

  function ProviderDetailPage({ p }) {
    const connected = store.providers.find((x) => x.id === p.id);
    const catalog = store.catalog.find((x) => x.id === p.id);
    const models = p.models || [];
    return (
      <div className="flex min-w-0 flex-col gap-6">
        <div className="flex items-center gap-3">
          <span className="flex size-11 shrink-0 items-center justify-center rounded-[10px] bg-brand-500/10 text-sm font-bold text-brand-600 dark:text-brand-300">
            {p.name.replace(/[^A-Za-z]/g, "").slice(0, 2).toUpperCase()}
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="text-lg font-semibold text-text-main truncate">{p.name}</h2>
              <Badge variant={connected ? "success" : "default"} dot>{connected ? "aktif" : "belum terhubung"}</Badge>
            </div>
            <p className="text-sm text-text-muted">Provider contoh — akun dan key di sini fake, tidak bisa dipakai.</p>
          </div>
        </div>
        <Card>
          <div className="flex items-center justify-between gap-3 mb-4">
            <h3 className="text-base font-semibold text-text-main">Koneksi</h3>
            {catalog && (
              <Button size="sm" icon="link"
                onClick={() => { const r = connectCatalogProvider(store, p.id); if (!r.error) setStore(r.state); ok(`${p.name} terhubung (contoh).`); say("Hubungkan provider", "Provider contoh kini aktif dengan akun fake."); }}>
                Hubungkan (contoh)
              </Button>
            )}
          </div>
          {!connected && <p className="text-sm text-text-muted">Belum ada koneksi. Hubungkan untuk melihat alur contohnya.</p>}
          {connected && (
            <div className="flex flex-col gap-3">
              {connected.connections.map((c) => (
                <div key={c.id} className="flex items-center gap-3 rounded-[10px] border border-border-subtle bg-bg p-3">
                  <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-surface-2 text-text-muted"><Icon name="person" size={20} /></span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-text-main">{c.account}</p>
                    <p className="text-xs text-text-muted">sisa kuota {c.quotaLeft}% (contoh)</p>
                    <div className="mt-1.5 h-1.5 rounded-full bg-surface-3 overflow-hidden">
                      <div className="h-full rounded-full bg-brand-500" style={{ width: `${c.quotaLeft}%` }} />
                    </div>
                  </div>
                  <Toggle size="sm" hideLabel checked={c.active} label={`Aktifkan ${c.account}`}
                    onChange={(v) => { setStore(setConnectionActive(store, p.id, c.id, v)); say(v ? "Koneksi diaktifkan" : "Koneksi dimatikan", "Koneksi mati dilewati routing."); }} />
                  <button type="button" title="Hapus koneksi" aria-label={`Hapus koneksi ${c.account}`}
                    onClick={() => setConfirm({ title: "Hapus koneksi", danger: true, confirmLabel: "Hapus",
                      message: `Hapus koneksi "${c.account}" dari ${p.name}?`,
                      run: () => { setStore(deleteConnection(store, p.id, c.id)); ok("Koneksi contoh dihapus."); } })}
                    className="p-1.5 rounded-lg text-red-500 hover:bg-red-500/10 transition-colors shrink-0">
                    <Icon name="delete" size={18} />
                  </button>
                </div>
              ))}
              <div className="flex flex-col sm:flex-row gap-2">
                <input value={newAccount[p.id] || ""} onChange={(e) => setNewAccount({ ...newAccount, [p.id]: e.target.value })}
                  placeholder="akun-baru@contoh.local" aria-label="Akun fake baru"
                  className="flex-1 min-w-0 py-2.5 px-3 text-sm text-text-main bg-surface-2 rounded-[10px] border border-transparent placeholder-text-muted/70 focus:outline-none focus:ring-2 focus:ring-brand-500/30" />
                <Button variant="secondary" icon="person_add"
                  onClick={() => { const r = addConnection(store, p.id, newAccount[p.id] || "akun-baru"); if (!r.error) setStore(r.state); setNewAccount({ ...newAccount, [p.id]: "" }); ok("Koneksi fake ditambah."); say("Tambah koneksi", "Akun/key kedua di provider yang sama, untuk rotasi dan cadangan kuota."); }}>
                  Tambah koneksi (contoh)
                </Button>
              </div>
            </div>
          )}
        </Card>
        <Card>
          <h3 className="text-base font-semibold text-text-main mb-4">Model</h3>
          <div className="flex flex-col divide-y divide-border-subtle">
            {models.map((m) => (
              <div key={m} className="flex items-center gap-3 py-3">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-2 text-text-muted"><Icon name="smart_toy" size={18} /></span>
                <code className="min-w-0 flex-1 truncate font-mono text-sm text-text-main">{m}</code>
                <Badge variant="success" dot>sehat</Badge>
                <Button size="sm" variant="secondary"
                  onClick={() => { setStore(simulateModelTest(store, store.providers[0]?.id).state); setTestResults([[m, true]]); say("Tes model", "Menguji satu model. Di preview hasilnya simulasi, tanpa request sungguhan."); }}>
                  Tes
                </Button>
              </div>
            ))}
          </div>
        </Card>
      </div>
    );
  }

  function CapacityCard({ kind, title, icon, desc, emptyText }) {
    const cap = capacity[kind];
    return (
      <Card padding="sm" className={cap.enabled ? "" : "opacity-50"}>
        <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 flex-1 items-start gap-2.5 sm:items-center">
            <Toggle hideLabel checked={cap.enabled} label={`Aktifkan ${title}`}
              onChange={(v) => { setCapacity({ ...capacity, [kind]: { ...cap, enabled: v } }); say(title, desc); }} />
            <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <Icon name={icon} size={18} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <code className="font-mono text-sm font-medium text-text-main">{title}</code>
                <span className="text-[10px] text-text-muted">— {desc}</span>
              </div>
            </div>
          </div>
          <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center sm:gap-3 sm:shrink-0">
          <label className="flex items-center gap-1.5 text-xs text-text-muted cursor-pointer select-none">
            <Toggle hideLabel checked={cap.roundRobin} label="Round"
              onChange={(v) => { setCapacity({ ...capacity, [kind]: { ...cap, roundRobin: v } }); say("Round kapasitas", "Model di pool kapasitas dipakai bergiliran."); }} />
            <span>Round</span>
          </label>
          <Button size="sm" variant="ghost" icon="add"
            onClick={() => {
              const next = modelsAvail.find((m) => !cap.models.includes(m));
              if (next) setCapacity({ ...capacity, [kind]: { ...cap, models: [...cap.models, next] } });
              say("Tambah Model", "Menambah model ke pool kapasitas ini.");
            }}>Tambah Model</Button>
          </div>
        </div>
        {cap.models.length === 0 ? (
          <p className="mt-3 py-2 text-center text-xs italic text-text-muted">{emptyText}</p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs text-text-muted">
                <th className="py-1.5 pr-3 font-medium">#</th><th className="py-1.5 pr-3 font-medium">Model</th><th className="py-1.5 font-medium" />
              </tr></thead>
              <tbody>
                {cap.models.map((m, i) => (
                  <tr key={m} className="border-t border-border-subtle">
                    <td className="py-2 pr-3 text-text-muted">{i + 1}</td>
                    <td className="py-2 pr-3 font-mono text-text-main">{m}</td>
                    <td className="py-2 text-right">
                      <button type="button" aria-label={`Hapus ${m}`}
                        onClick={() => setCapacity({ ...capacity, [kind]: { ...cap, models: cap.models.filter((x) => x !== m) } })}
                        className="p-1.5 rounded-lg text-red-500 hover:bg-red-500/10 transition-colors">
                        <Icon name="delete" size={18} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    );
  }

  function CombosPage() {
    const combos = store.combos.filter((c) => !comboSearch || c.name.toLowerCase().includes(comboSearch.toLowerCase()));
    const allSelected = combos.length > 0 && combos.every((c) => selectedCombos.includes(c.id));
    const toggleSelect = (id) => setSelectedCombos(selectedCombos.includes(id)
      ? selectedCombos.filter((x) => x !== id) : [...selectedCombos, id]);
    return (
      <div className="flex min-w-0 flex-col gap-6">
        <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0 text-sm text-text-muted">
            <p>Combo mengelompokkan model di belakang satu nama (mis. <code className="font-mono">kerja-harian</code>) — panggil nama combo-nya dan YurRouter mencoba anggota di bawah strategi yang dipilih.</p>
            <ul className="mt-2 list-none space-y-1 pl-0">
              <li><strong className="text-text-main">Fallback</strong> — model dicoba satu per satu; anggota berikutnya dipakai saat yang sekarang gagal atau kena rate limit.</li>
              <li><strong className="text-text-main">Putaran Bulat</strong> — rotasi antar anggota tiap request, jadi kuota terbagi.</li>
              <li><strong className="text-text-main">Smart Router</strong> — model keputusan System One membaca prompt dan memilih anggota yang cocok sebelum jawaban dibuat.</li>
              <li><strong className="text-text-main">Fusi</strong> — semua panel menjawab paralel, lalu juri menggabungkan jadi satu.</li>
            </ul>
          </div>
          <div className="flex w-full shrink-0 flex-col gap-2 sm:w-auto sm:items-stretch">
            <div className="relative w-full sm:w-64">
              <Icon name="search" size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted pointer-events-none" />
              <input value={comboSearch} onChange={(e) => setComboSearch(e.target.value)} placeholder="Cari kombinasi…" aria-label="Cari kombinasi"
                className="w-full rounded-[10px] border border-transparent bg-surface-2 py-2 pl-10 pr-9 text-sm text-text-main outline-none placeholder:text-text-muted focus:ring-2 focus:ring-brand-500/30" />
              {comboSearch && (
                <button type="button" aria-label="Bersihkan pencarian" onClick={() => setComboSearch("")}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-text-muted hover:text-text-main">
                  <Icon name="close" size={16} />
                </button>
              )}
            </div>
            <Button icon="add" className="w-full sm:w-auto whitespace-nowrap"
              onClick={() => { setComboModal({ mode: "create" }); say("Buat Kombinasi", "Membuat combo baru: beri nama, pilih model anggotanya, lalu panggil nama combo itu dari tool AI."); }}>
              Buat Kombinasi
            </Button>
          </div>
        </div>

        <Card>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              ["Request hari ini", "15"], ["Token hari ini", "1.675"],
              ["Estimasi biaya upstream", "$0.0038"],
              ["Key aktif / combo terdaftar", `${activeKeys} / ${store.combos.length}`],
            ].map(([label, value]) => (
              <div key={label} className="min-w-0">
                <p className="text-xs text-text-muted">{label}</p>
                <p className="text-lg font-semibold text-text-main">{value}</p>
              </div>
            ))}
          </div>
        </Card>

        <div className="flex flex-col gap-3">
        <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-black/5 bg-black/[0.015] px-3 py-2 dark:border-white/5 dark:bg-white/[0.02] sm:flex-row sm:items-center sm:justify-between">
          <label className="flex cursor-pointer items-center gap-2 text-xs text-text-muted hover:text-primary select-none">
            <input type="checkbox" checked={allSelected} aria-label="Pilih semua"
              onChange={() => setSelectedCombos(allSelected ? [] : combos.map((c) => c.id))}
              className="h-3.5 w-3.5 rounded accent-[#2F6BFF]" />
            {selectedCombos.length ? `${selectedCombos.length} dipilih` : `Pilih semua (${combos.length})`}
          </label>
          {selectedCombos.length > 0 && (
            <>
              <CompactSelect className="w-full min-w-[160px] sm:w-[200px]" selectClassName="rounded-[10px] border-transparent bg-surface-2 px-3 py-1.5 text-xs" value="" placeholder="Ubah strategi…" ariaLabel="Ubah strategi massal"
                options={COMBO_STRATEGIES.map(([v, l, d]) => ({ value: v, label: l, description: d }))}
                onChange={(e) => {
                  let next = store;
                  selectedCombos.forEach((id) => { next = setComboStrategy(next, id, e.target.value); });
                  setStore(next);
                  const s = COMBO_STRATEGIES.find(([v]) => v === e.target.value);
                  say(s[1], s[3]);
                }} />
              <Button size="sm" variant="danger" icon="delete"
                onClick={() => setConfirm({ title: "Hapus kombinasi", danger: true, confirmLabel: "Hapus",
                  message: `Hapus ${selectedCombos.length} kombinasi contoh yang dipilih?`,
                  run: () => { let next = store; selectedCombos.forEach((id) => { next = deleteCombo(next, id); }); setStore(next); setSelectedCombos([]); ok("Kombinasi contoh dihapus."); } })}>
                Hapus
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setSelectedCombos([])}>Bersihkan</Button>
            </>
          )}
        </div>

        {combos.length === 0 && (
          <Card padding="sm"><p className="py-6 text-center text-sm text-text-muted">Tidak ada kombinasi yang cocok.</p></Card>
        )}
        {combos.map((combo) => {
          const extra = comboExtra[combo.id] || { compression: "", chaos: "" };
          return (
            <Card key={combo.id} padding="sm">
              <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex min-w-0 flex-1 items-start gap-3 sm:items-center">
                  <input type="checkbox" checked={selectedCombos.includes(combo.id)} aria-label={`Pilih ${combo.name}`}
                    onChange={() => toggleSelect(combo.id)} className="mt-2 size-4 shrink-0 rounded accent-[#2F6BFF]" />
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                    <Icon name="layers" size={20} />
                  </span>
                  <div className="min-w-0">
                    <code className="block truncate font-mono text-sm font-medium text-text-main">{combo.name}</code>
                    <div className="mt-1 flex min-w-0 flex-wrap items-center gap-1">
                      {combo.models.slice(0, 3).map((m) => (
                        <code key={m} className="inline-flex items-center gap-1 rounded bg-black/5 px-1.5 py-0.5 font-mono text-xs text-text-muted dark:bg-white/5">
                          {m}
                          <Icon name="visibility" size={12} className="text-emerald-500" />
                          <Icon name="psychology" size={12} className="text-violet-500" />
                        </code>
                      ))}
                      {combo.models.length > 3 && <span className="text-xs text-text-muted">+{combo.models.length - 3}</span>}
                    </div>
                    <p className="mt-1 text-[11px] text-text-muted">konteks 200 rb · keluaran maks 8 rb (contoh)</p>
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <Badge variant="success" dot>sehat</Badge>
                      <span className="text-xs text-text-muted">15 request · 100% sukses (contoh)</span>
                    </div>
                  </div>
                </div>
                <div className="flex w-full min-w-0 flex-col gap-2 sm:w-auto sm:flex-row sm:flex-wrap sm:items-center sm:justify-end sm:gap-3 sm:shrink-0">
                    <CompactSelect className="w-full sm:w-[200px]" value={combo.strategy} ariaLabel={`Strategi ${combo.name}`} selectClassName="rounded-[10px] border-transparent bg-surface-2 px-3 py-1.5 text-xs"
                      options={COMBO_STRATEGIES.map(([v, l, d]) => ({ value: v, label: l, description: d }))}
                      onChange={(e) => {
                        setStore(setComboStrategy(store, combo.id, e.target.value));
                        const s = COMBO_STRATEGIES.find(([v]) => v === e.target.value);
                        say(s[1], s[3]);
                      }} />
                    <CompactSelect className="w-full sm:w-[200px]" value={extra.compression} ariaLabel={`Kompresi ${combo.name}`} selectClassName="rounded-[10px] border-transparent bg-surface-2 px-3 py-1.5 text-xs"
                      options={COMPRESSION_OPTIONS.map(([v, l]) => ({ value: v, label: l }))}
                      onChange={(e) => { setComboExtra({ ...comboExtra, [combo.id]: { ...extra, compression: e.target.value } }); say("Kompresi combo", "Kompresi prompt khusus combo ini: ikut global, mati, Lite, Dedup, atau Trim."); }} />
                    <CompactSelect className="w-full sm:w-[200px]" value={extra.chaos} ariaLabel={`Chaos ${combo.name}`} selectClassName="rounded-[10px] border-transparent bg-surface-2 px-3 py-1.5 text-xs"
                      options={CHAOS_OPTIONS.map(([v, l]) => ({ value: v, label: l }))}
                      onChange={(e) => { setComboExtra({ ...comboExtra, [combo.id]: { ...extra, chaos: e.target.value } }); say("Chaos combo", "Suntik kegagalan buatan untuk menguji fallback combo. Mati di pemakaian normal."); }} />
                  <div className="grid grid-cols-3 gap-1 sm:flex">
                    {[
                      ["content_copy", "Salin", () => { copyText(combo.name, `combo-${combo.id}`); say("Salin nama combo", "Nama combo inilah yang ditempel sebagai nama model di tool AI."); }],
                      ["edit", "Sunting", () => { setComboModal({ mode: "edit", combo }); say("Sunting Kombinasi", "Mengubah nama dan anggota combo."); }],
                      ["delete", "Hapus", () => setConfirm({ title: "Hapus Kombinasi", danger: true, confirmLabel: "Hapus",
                        message: `Hapus kombinasi "${combo.name}"? Tool yang memanggil nama ini akan gagal.`,
                        run: () => { setStore(deleteCombo(store, combo.id)); ok("Kombinasi contoh dihapus."); say("Hapus Kombinasi", "Combo yang dihapus tidak bisa dipanggil lagi."); } })],
                    ].map(([icon, label, run]) => (
                      <button key={label} type="button" onClick={run} title={label}
                        className={`flex flex-col items-center rounded px-2 py-1 transition-colors ${label === "Hapus" ? "text-red-500 hover:bg-red-500/10" : "text-text-muted hover:bg-surface-2 hover:text-primary dark:hover:bg-white/5"}`}>
                        <Icon name={icon} size={18} />
                        <span className="text-[10px] leading-tight">{label}</span>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </Card>
          );
        })}
        </div>

        <section className="flex min-w-0 flex-col gap-3">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <p className="text-sm font-medium text-text-main">Vision Adapter</p>
              <p className="text-xs text-text-muted mt-0.5">Model kamu tidak bisa membaca gambar/audio? Otomatis dialihkan ke model di pool bawah.</p>
            </div>
          </div>
          <div className="flex flex-col gap-4">
              <CapacityCard kind="vision" title="Vision" icon="visibility"
                desc="gambar (png, jpg, webp, …)"
                emptyText="Tidak ada model di pool (contoh)." />
              <CapacityCard kind="audioInput" title="Audio" icon="graphic_eq"
                desc="input audio"
                emptyText="Tidak ada model di pool (contoh)." />
          </div>
        </section>
      </div>
    );
  }

  function ComboModal() {
    const [name, setName] = useState(comboModal?.combo?.name || "");
    const [models, setModels] = useState(comboModal?.combo?.models || []);
    const [picker, setPicker] = useState(false);
    const [ref, setRef] = useState("");
    const [wildcard, setWildcard] = useState("");
    const [error, setError] = useState("");
    if (!comboModal) return null;
    const editing = comboModal.mode === "edit";
    const move = (i, dir) => {
      const next = [...models]; const j = i + dir;
      if (j < 0 || j >= next.length) return;
      [next[i], next[j]] = [next[j], next[i]]; setModels(next);
    };
    const submit = () => {
      const clean = name.trim();
      if (!clean) { setError("Nama combo wajib diisi."); return; }
      if (!models.length) { setError("Pilih minimal satu model anggota."); return; }
      if (editing) {
        setStore({ ...store, combos: store.combos.map((c) => (c.id === comboModal.combo.id ? { ...c, name: clean, models } : c)) });
        ok("Kombinasi contoh disimpan.");
      } else {
        const result = createCombo(store, clean, "fallback", models);
        if (result.error) { setError(result.error); return; }
        setStore(result.state); ok("Kombinasi contoh dibuat.");
      }
      setComboModal(null);
      say(editing ? "Sunting Kombinasi" : "Buat Kombinasi", "Combo contoh tersimpan di memori preview. Panggil namanya sebagai nama model di tool AI.");
    };
    return (
      <>
        <Modal isOpen onClose={() => setComboModal(null)} title={editing ? "Sunting Kombinasi" : "Buat Kombinasi"} size="lg"
          footer={<>
            <Button variant="ghost" onClick={() => setComboModal(null)}>Batal</Button>
            <Button onClick={submit}>{editing ? "Simpan" : "Buat"}</Button>
          </>}>
          <div className="flex flex-col gap-4">
            <Input id="combo-name" label="Nama combo" value={name} placeholder="mis. kerja-harian"
              onChange={(e) => setName(e.target.value)} hint="Nama ini yang dipanggil tool AI sebagai nama model." />
            <div>
              <p className="text-sm font-medium text-text-main mb-2">Model anggota</p>
              <div className="flex flex-col gap-2">
                {models.map((m, i) => (
                  <div key={`${m}-${i}`} className="flex items-center gap-2 rounded-[10px] border border-border-subtle bg-bg px-2 py-2">
                    <Icon name="drag_indicator" size={18} className="text-text-muted shrink-0" />
                    <span className="text-xs text-text-muted w-5 text-center shrink-0">{i + 1}</span>
                    <code className="min-w-0 flex-1 truncate font-mono text-sm text-text-main">{m}</code>
                    <button type="button" aria-label={`Naikkan ${m}`} onClick={() => move(i, -1)} className="p-1 rounded text-text-muted hover:text-text-main"><Icon name="arrow_upward" size={16} /></button>
                    <button type="button" aria-label={`Turunkan ${m}`} onClick={() => move(i, 1)} className="p-1 rounded text-text-muted hover:text-text-main"><Icon name="arrow_downward" size={16} /></button>
                    <button type="button" aria-label={`Hapus ${m}`} onClick={() => setModels(models.filter((_, x) => x !== i))} className="p-1 rounded text-red-500 hover:bg-red-500/10"><Icon name="close" size={16} /></button>
                  </div>
                ))}
                <button type="button" onClick={() => setPicker(true)}
                  className="flex items-center justify-center gap-2 rounded-[10px] border border-dashed border-border px-3 py-2.5 text-sm font-medium text-text-muted hover:border-brand-500/50 hover:text-text-main transition-colors">
                  <Icon name="add" size={18} /> Tambah Model
                </button>
              </div>
            </div>
            <div className="flex flex-col gap-1.5">
              <label className="text-sm font-medium text-text-main">Referensi combo</label>
              <CompactSelect value={ref} ariaLabel="Referensi combo"
                options={[{ value: "", label: "Tidak ada" }, ...store.combos.map((c) => ({ value: c.name, label: c.name }))]}
                onChange={(e) => setRef(e.target.value)} />
            </div>
            <Input id="combo-wildcard" label="Wildcard model" value={wildcard} placeholder="mis. contoh-*"
              onChange={(e) => setWildcard(e.target.value)} hint="Pola nama model yang ikut masuk combo." />
            <div className="rounded-[10px] bg-surface-2 p-3">
              <p className="text-xs font-medium text-text-muted">Pratinjau ekspansi</p>
              <p className="mt-1 font-mono text-xs text-text-main break-all">
                {name.trim() || "nama-combo"} → {models.length ? models.join(" → ") : "(belum ada model)"}
              </p>
            </div>
            {error && <p className="text-sm text-red-500 flex items-center gap-1"><Icon name="error" size={16} />{error}</p>}
          </div>
        </Modal>
        {picker && (
          <Modal isOpen onClose={() => setPicker(false)} title="Pilih Model" size="md"
            footer={<Button variant="ghost" onClick={() => setPicker(false)}>Selesai</Button>}>
            <div className="flex flex-col divide-y divide-border-subtle">
              {modelsAvail.map((m) => (
                <button key={m} type="button" disabled={models.includes(m)}
                  onClick={() => setModels([...models, m])}
                  className="flex items-center gap-3 py-3 text-left disabled:opacity-40 hover:bg-surface-2 rounded-lg px-2 transition-colors">
                  <Icon name="smart_toy" size={20} className="text-text-muted" />
                  <code className="min-w-0 flex-1 truncate font-mono text-sm text-text-main">{m}</code>
                  {models.includes(m) ? <Icon name="check" size={18} className="text-brand-500" /> : <Icon name="add" size={18} className="text-text-muted" />}
                </button>
              ))}
            </div>
          </Modal>
        )}
      </>
    );
  }

  function GenericPage({ id }) {
    const page = GENERIC_PAGES[id];
    if (!page) return null;
    return (
      <div className="flex min-w-0 flex-col gap-6">
        {id === "usage" && (
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex p-1 rounded-lg bg-black/5 dark:bg-white/5" role="tablist" aria-label="Periode">
              {[["24h", "24 jam"], ["7d", "7 hari"], ["30d", "30 hari"]].map(([v, label]) => (
                <button key={v} type="button" role="tab" aria-selected={usagePeriod === v}
                  onClick={() => { setUsagePeriod(v); say(`Periode ${label}`, "Rentang waktu ringkasan pemakaian."); }}
                  className={`px-3 py-1.5 rounded-md text-[13px] font-medium transition-all ${usagePeriod === v ? "bg-white dark:bg-white/10 text-text-main shadow-sm" : "text-text-muted hover:text-text-main"}`}>
                  {label}
                </button>
              ))}
            </div>
            <span className="flex-1" />
            <Button size="sm" variant="secondary" icon="download" onClick={() => say("Unduh CSV", "Mengunduh ringkasan pemakaian sebagai CSV. Di preview tidak ada file yang dibuat.")}>CSV</Button>
            <Button size="sm" variant="secondary" icon="download" onClick={() => say("Unduh JSON", "Mengunduh ringkasan pemakaian sebagai JSON. Di preview tidak ada file yang dibuat.")}>JSON</Button>
          </div>
        )}
        {page.sections.map((sec) => (
          <Card key={sec.h}>
            <h2 className="text-base sm:text-lg font-semibold text-text-main mb-4">{sec.h}</h2>
            {sec.stats && (
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                {sec.stats.map(([label, value]) => (
                  <button key={label} type="button" onClick={() => say(label, "Angka contoh di preview docs.")}
                    className="min-w-0 text-left">
                    <span className="block truncate text-xs text-text-muted">{label}</span>
                    <span className="block truncate text-lg font-semibold text-text-main">{value}</span>
                  </button>
                ))}
              </div>
            )}
            {sec.bars && (
              <div className="flex h-32 items-end gap-2" role="img" aria-label="Grafik batang contoh">
                {sec.bars.map((v, i) => (
                  <button key={i} type="button" aria-label={`Hari ${i + 1}: ${v}`}
                    onClick={() => say("Grafik", "Batang pemakaian per hari (contoh).")}
                    className="flex-1 rounded-t-md bg-brand-500/70 hover:bg-brand-500 transition-colors" style={{ height: `${v}%` }} />
                ))}
              </div>
            )}
            {sec.quota && (
              <div className="flex flex-col gap-4">
                {sec.quota.map(([label, pct, sub]) => (
                  <button key={label} type="button" onClick={() => say(label, "Sisa kuota koneksi contoh dan waktu resetnya.")}
                    className="text-left">
                    <span className="flex items-center justify-between gap-3">
                      <span className="min-w-0 truncate text-sm font-medium text-text-main">{label}</span>
                      <span className="shrink-0 text-xs text-text-muted">{sub}</span>
                    </span>
                    <span className="mt-2 block h-2 rounded-full bg-surface-3 overflow-hidden">
                      <span className={`block h-full rounded-full ${pct < 25 ? "bg-red-500" : "bg-brand-500"}`} style={{ width: `${pct}%` }} />
                    </span>
                  </button>
                ))}
              </div>
            )}
            {sec.toggles && (
              <div className="flex flex-col divide-y divide-border-subtle">
                {sec.toggles.map(([label, initial, desc]) => {
                  const key = `${id}:${label}`;
                  const value = key in toggles ? toggles[key] : initial;
                  return (
                    <div key={label} className="flex items-start sm:items-center justify-between gap-4 py-4 first:pt-0 last:pb-0">
                      <div className="flex-1 min-w-0">
                        <p className="font-medium text-sm sm:text-base text-text-main">{label}</p>
                        <p className="text-xs sm:text-sm text-text-muted">{desc}</p>
                      </div>
                      <Toggle hideLabel checked={value} label={label}
                        onChange={(v) => { setToggles({ ...toggles, [key]: v }); say(label, desc); }} />
                    </div>
                  );
                })}
              </div>
            )}
            {sec.table && (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead><tr className="text-left text-xs text-text-muted">
                    {sec.table[0].map((h) => <th key={h} className="py-2 pr-3 font-medium">{h}</th>)}
                  </tr></thead>
                  <tbody>
                    {sec.table.slice(1).map((row) => (
                      <tr key={row.join("-")} className="border-t border-border-subtle">
                        {row.map((cell, i) => (
                          <td key={i} className={`py-2.5 pr-3 ${i === 0 ? "font-mono text-text-main" : "text-text-muted"}`}>{cell}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {sec.rows && (
              <div className="flex flex-col divide-y divide-border-subtle">
                {sec.rows.map(([label, sub, desc]) => (
                  <button key={label} type="button" onClick={() => say(label, desc)}
                    className="flex items-center gap-3 py-3 text-left hover:bg-surface-2 rounded-lg px-2 -mx-2 transition-colors">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-text-main">{label}</span>
                      {sub && <span className="block truncate text-xs text-text-muted">{sub}</span>}
                    </span>
                    <Icon name="chevron_right" size={16} className="shrink-0 text-text-muted" />
                  </button>
                ))}
              </div>
            )}
            {sec.code && (
              <pre className="overflow-x-auto rounded-[10px] bg-surface-2 p-4 font-mono text-xs leading-relaxed text-text-main">{sec.code}</pre>
            )}
          </Card>
        ))}
      </div>
    );
  }

  function CliToolsPage() {
    return (
      <div className="flex min-w-0 flex-col gap-6">
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
          {CLI_TOOLS.map(([name, icon, status]) => (
            <Card key={name} padding="sm" className="h-full">
              <div className="flex items-start gap-3">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-[10px] bg-surface-2 text-text-muted">
                  <Icon name={icon} size={20} />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-text-main">{name}</p>
                  <p className="truncate text-xs text-text-muted">{status} (contoh)</p>
                </div>
                <Badge variant={status.startsWith("terpasang") ? "success" : "default"} dot>
                  {status.startsWith("terpasang") ? "aktif" : "belum"}
                </Badge>
              </div>
              <div className="mt-4 flex gap-2">
                <Button size="sm" variant="secondary" className="flex-1"
                  onClick={() => say(`Terapkan ${name}`, `Menulis konfigurasi ${name} supaya mengarah ke YurRouter. Di preview tidak ada file yang ditulis.`)}>
                  Terapkan
                </Button>
                <Button size="sm" variant="ghost" className="flex-1"
                  onClick={() => say(`Reset ${name}`, `Mengembalikan konfigurasi ${name} seperti semula. Di preview tidak ada file yang diubah.`)}>
                  Reset
                </Button>
              </div>
            </Card>
          ))}
        </div>
        <Card>
          <h2 className="text-base sm:text-lg font-semibold text-text-main mb-4">MITM Tools</h2>
          <p className="text-sm text-text-muted">Tool yang tidak bisa diarahkan lewat base URL biasa dibelokkan lewat MITM.</p>
          <Button size="sm" variant="secondary" className="mt-4" onClick={() => pick("mitm", "MITM")}>Buka MITM</Button>
        </Card>
      </div>
    );
  }

  function SettingsPage() {
    const settingToggle = (label, initial, desc) => {
      const key = `settings:${label}`;
      const value = key in toggles ? toggles[key] : initial;
      return (
        <div key={label} className="flex items-start sm:items-center justify-between gap-4">
          <div className="flex-1 min-w-0">
            <p className="font-medium text-sm sm:text-base text-text-main">{label}</p>
            <p className="text-xs sm:text-sm text-text-muted">{desc}</p>
          </div>
          <Toggle hideLabel checked={value} label={label}
            onChange={(v) => { setToggles({ ...toggles, [key]: v }); say(label, desc); }} />
        </div>
      );
    };
    const head = (icon, chip, title) => (
      <div className="flex items-center gap-3 mb-4">
        <div className={`p-2 rounded-lg shrink-0 ${chip}`}><Icon name={icon} size={20} /></div>
        <h3 className="text-base sm:text-lg font-semibold text-text-main">{title}</h3>
      </div>
    );
    return (
      <div className="max-w-2xl mx-auto">
        <div className="flex flex-col gap-6">
          <Card>
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-4">
              <div className="flex items-center gap-3 sm:gap-4">
                <div className="size-10 sm:size-12 rounded-lg bg-green-500/10 text-green-500 flex items-center justify-center shrink-0">
                  <Icon name="computer" size={24} />
                </div>
                <div>
                  <h2 className="text-lg sm:text-xl font-semibold text-text-main">Local Mode</h2>
                  <p className="text-sm text-text-muted">Running on your machine</p>
                </div>
              </div>
              <div className="inline-flex p-1 rounded-lg bg-black/5 dark:bg-white/5 w-full sm:w-auto">
                {[["light", "light_mode"], ["dark", "dark_mode"], ["system", "contrast"]].map(([option, icon]) => {
                  const selected = option === "dark" ? dark : option === "light" ? !dark : false;
                  return (
                    <button key={option} type="button"
                      onClick={() => { if (option !== "system") setDark(option === "dark"); say(`Tema ${option}`, "Tema dashboard terang, gelap, atau mengikuti sistem."); }}
                      className={`flex items-center justify-center gap-1 sm:gap-1.5 px-2 sm:px-3 py-1.5 rounded-md font-medium transition-all flex-1 sm:flex-initial ${selected ? "bg-white dark:bg-white/10 text-text-main shadow-sm" : "text-text-muted hover:text-text-main"}`}>
                      <Icon name={icon} size={18} />
                      <span className="capitalize text-xs sm:text-sm">{option}</span>
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="flex flex-col gap-3 pt-4 border-t border-border">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between p-3 rounded-lg bg-bg border border-border gap-2">
                <div>
                  <p className="font-medium text-sm sm:text-base text-text-main">Database Location</p>
                  <p className="text-xs sm:text-sm text-text-muted font-mono break-all">~/.yurrouter/db/data.sqlite</p>
                </div>
              </div>
              <div className="flex flex-col sm:flex-row gap-2">
                <Button variant="secondary" icon="download" className="w-full sm:w-auto"
                  onClick={() => say("Download Backup", "Mengunduh backup database. Di preview tidak ada file yang dibuat.")}>Download Backup</Button>
                <Button variant="outline" icon="upload" className="w-full sm:w-auto"
                  onClick={() => say("Import Backup", "Memulihkan database dari file backup. Di preview tidak ada file yang dibaca.")}>Import Backup</Button>
              </div>
            </div>
          </Card>
          <Card>
            {head("language", "bg-blue-500/10 text-blue-500", "Language")}
            <button type="button" onClick={() => setLangOpen(true)}
              className="flex items-center justify-between w-full p-3 rounded-lg bg-bg border border-border hover:border-primary/50 transition-colors">
              <span className="text-sm text-text-muted">Display language</span>
              <span className="text-2xl">🇮🇩</span>
            </button>
          </Card>
          <Card>
            {head("shield", "bg-primary/10 text-primary", "Security")}
            <div className="flex flex-col gap-4">
              {settingToggle("Require login", true, "When ON, dashboard requires password. When OFF, access without login.")}
              <div className="pt-4 border-t border-border/50">
                {settingToggle("Masking PII", false, "When ON, email, telepon, NIK, nomor kartu, dan NPWP di pesan diganti placeholder sebelum sampai ke model; jawaban dikembalikan ke nilai asli. Log tetap berisi placeholder.")}
              </div>
            </div>
          </Card>
          <Card>
            {head("webhook", "bg-primary/10 text-primary", "Webhook")}
            {settingToggle("Kirim notifikasi ke URL", false, "Saat model mati, kuota habis, kena rate limit, auth gagal, pulih, masking terdeteksi, atau combo bermasalah — YurRouter POST JSON ke URL Anda (HMAC-SHA256, maks 3x percobaan). Pengiriman tidak pernah memblokir request.")}
          </Card>
          <Card>
            {head("toggle_on", "bg-violet-500/10 text-violet-500", "Fitur")}
            <div className="flex flex-col gap-4">
              {settingToggle("Persona", true, "Persona bisa ditempel per model, per provider, atau per combo. Prioritas combo > provider > model.")}
              {settingToggle("Fairshare", false, "Batas token per API key dalam jendela bergulir 1 jam.")}
            </div>
          </Card>
          <Card>
            {head("lock_open", "bg-indigo-500/10 text-indigo-500", "Single Sign-On (SSO)")}
            <p className="text-xs sm:text-sm text-text-muted">Optional SSO via Okta, Entra ID, Keycloak, or OIDC</p>
          </Card>
          <Card>
            {head("route", "bg-blue-500/10 text-blue-500", "Routing Strategy")}
            <div className="flex flex-col gap-4">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                <div className="flex-1 min-w-0">
                  <p className="font-medium text-sm sm:text-base text-text-main">Account Rotation</p>
                  <p className="text-xs sm:text-sm text-text-muted">How requests are spread across accounts of the same provider</p>
                </div>
                <CompactSelect className="w-full sm:w-[200px] sm:shrink-0" value="fill-first" ariaLabel="Account Rotation"
                  options={[
                    { value: "fill-first", label: "Fill first (priority order)" },
                    { value: "round-robin", label: "Round robin" },
                    { value: "least-used", label: "Least used" },
                  ]}
                  onChange={(e) => say("Account Rotation", "Cara request dibagi antar akun di provider yang sama.")} />
              </div>
              <div className="pt-4 border-t border-border/50">
                {settingToggle("Combo Round Robin", false, "Cycle through providers in combos instead of always starting with first")}
              </div>
            </div>
          </Card>
          <Card>
            {head("wifi", "bg-purple-500/10 text-purple-500", "Network")}
            {settingToggle("Outbound Proxy", false, "Enable proxy for OAuth + provider outbound requests.")}
          </Card>
          <Card>
            {head("monitoring", "bg-orange-500/10 text-orange-500", "Observability")}
            {settingToggle("Enable Observability", true, "Record request details for inspection in the logs view")}
          </Card>
          <div className="flex flex-col sm:flex-row gap-2">
            <Button variant="outline" fullWidth icon="restart_alt"
              onClick={() => say("Restart", "Restart server YurRouter. Di preview tidak ada server yang direstart.")}>Restart</Button>
            <Button variant="outline" fullWidth icon="power_settings_new"
              className="text-red-500 border-red-200 hover:bg-red-50 hover:border-red-300"
              onClick={() => say("Shutdown", "Mematikan server YurRouter. Di preview tidak ada server yang dimatikan.")}>Shutdown</Button>
            <Button variant="outline" fullWidth icon="logout"
              onClick={() => say("Logout", "Keluar dari dashboard. Di preview kamu tetap di halaman docs.")}>Logout</Button>
          </div>
          <div className="text-center text-xs sm:text-sm text-text-muted py-4">
            <p>YurRouter v{VERSION}</p>
            <p className="mt-1">Local Mode - All data stored on your machine</p>
          </div>
        </div>
      </div>
    );
  }

  function ChatPage() {
    const send = () => {
      const text = chatInput.trim();
      if (!text) return;
      setChatMsgs([...chatMsgs, ["kamu", text],
        [chatModel, "Ini jawaban contoh dari preview docs — tidak ada model sungguhan yang dipanggil."]]);
      setChatInput("");
      say("Chat", "Ngobrol langsung dengan model. Di preview jawabannya contoh tetap.");
    };
    return (
      <div className="flex min-w-0 flex-col gap-4">
        <div className="flex flex-wrap items-center gap-2">
          <CompactSelect className="w-full sm:w-[260px]" value={chatModel} ariaLabel="Model chat"
            options={[...store.combos.map((c) => ({ value: c.name, label: c.name })), ...modelsAvail.map((m) => ({ value: m, label: m }))]}
            onChange={(e) => { setChatModel(e.target.value); say("Model chat", "Model/combo yang menjawab chat ini."); }} />
          <Button size="sm" variant="secondary" icon="compare"
            onClick={() => say("Bandingkan model", "Kirim prompt yang sama ke 2-3 model dan bandingkan jawabannya berdampingan.")}>
            Bandingkan
          </Button>
        </div>
        <Card padding="none" className="flex min-h-[420px] flex-col overflow-hidden">
          <div className="flex-1 overflow-y-auto custom-scrollbar p-4 sm:p-6">
            <div className="mx-auto flex max-w-3xl flex-col gap-4">
              {chatMsgs.map(([who, text], i) => (
                <div key={i} className={`flex ${who === "kamu" ? "justify-end" : "justify-start"}`}>
                  <div className={`max-w-[85%] rounded-2xl px-4 py-3 ${who === "kamu" ? "bg-brand-500 text-white" : "bg-surface-2 text-text-main"}`}>
                    <p className={`mb-1 font-mono text-[11px] ${who === "kamu" ? "text-white/70" : "text-text-muted"}`}>{who}</p>
                    <p className="text-sm leading-relaxed">{text}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
          <div className="border-t border-border-subtle p-3 sm:p-4">
            <div className="mx-auto flex max-w-3xl items-end gap-2">
              <textarea value={chatInput} onChange={(e) => setChatInput(e.target.value)} rows={2}
                placeholder="Tulis pesan… (contoh)" aria-label="Pesan chat"
                onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }}
                className="min-w-0 flex-1 resize-none rounded-[10px] border border-transparent bg-surface-2 px-3 py-2.5 text-sm text-text-main outline-none placeholder:text-text-muted focus:ring-2 focus:ring-brand-500/30" />
              <Button icon="send" onClick={send}>Kirim</Button>
            </div>
          </div>
        </Card>
      </div>
    );
  }

  const page = active === "endpoint" ? <EndpointPage />
    : active === "providers" ? (detailProvider ? <ProviderDetailPage p={detailProvider} /> : <ProvidersPage />)
    : active === "combos" ? <CombosPage />
    : active === "cli-tools" ? <CliToolsPage />
    : active === "settings" ? <SettingsPage />
    : active === "chat" ? <ChatPage />
    : <GenericPage id={active} />;

  return (
    <div className="yrp-wrap">
      <div className="yrp-banner">
        <p>
          <strong>Preview contoh — bukan dashboard sungguhan.</strong>{" "}
          <span className="sm:hidden">Data fake; klik apa pun untuk pengertiannya.</span>
          <span className="hidden sm:inline">
            Tampilannya meniru dashboard YurRouter, tapi semua data di sini contoh:
            key dan akun provider-nya fake dan tidak bisa dipakai.
            Klik menu, tombol, atau pilihan apa pun untuk membaca pengertiannya di bawah preview.
            {lang === "en" ? " (Preview labels follow the Indonesian dashboard.)" : ""}
          </span>
        </p>
        <button type="button" className="yrp-reset-btn" onClick={resetContoh}>Reset contoh</button>
      </div>

      <div className={`yrp-shell ${dark ? "dark" : ""} relative flex h-[min(980px,92dvh)] min-h-[600px] w-full overflow-hidden rounded-none sm:rounded-[18px] border border-border bg-bg text-text-main shadow-[var(--shadow-elevated)]`}>
        <div className="hidden h-full min-h-0 shrink-0 lg:flex">{sidebar}</div>
        {drawer && (
          <div className="absolute inset-0 z-40 bg-black/50 lg:hidden" onClick={() => setDrawer(false)} aria-hidden="true" />
        )}
        <div
          className={`absolute inset-y-0 left-0 z-50 h-full min-h-0 lg:hidden transition-[transform,visibility] duration-300 ease-in-out ${drawer ? "translate-x-0 visible" : "-translate-x-full invisible"}`}
          inert={!drawer ? true : undefined} aria-hidden={!drawer}
        >
          <button type="button" onClick={() => setDrawer(false)} aria-label="Tutup menu" title="Tutup menu"
            className="absolute right-2 top-3 z-10 flex size-9 cursor-pointer items-center justify-center rounded-full bg-surface/80 text-text-muted shadow-sm backdrop-blur transition-colors hover:text-text-main">
            <Icon name="close" size={20} />
          </button>
          {sidebar}
        </div>

        <main className="relative isolate flex min-w-0 flex-1 flex-col h-full">
          <div className="flex h-1 w-full shrink-0" aria-hidden="true">
            {["#FFA8C5", "#C4B5FD", "#7ED3A6", "#FFB59E", "#FFD166"].map((c) => (
              <span key={c} className="h-full flex-1" style={{ backgroundColor: c }} />
            ))}
          </div>
          <div className="landing-grid pointer-events-none absolute inset-0 -z-10" aria-hidden="true" />
          {header}
          <div className="min-h-0 flex-1 overflow-y-auto custom-scrollbar p-4 sm:p-6 lg:p-10" onClick={() => { setBellOpen(false); setMenuOpen(false); }}>
            <div className="max-w-7xl mx-auto">{page}</div>
          </div>
        </main>

        {notice && (
          <div className="absolute top-20 right-4 z-[80] w-[min(92vw,380px)] max-w-[calc(100%-2rem)]" role="status">
            <div className={`flex items-start gap-2 rounded-lg border px-3 py-2 shadow-lg backdrop-blur-sm text-sm ${notice.kind === "error"
              ? "border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-300"
              : "border-green-500/30 bg-green-500/10 text-green-700 dark:text-green-300"}`}>
              <Icon name={notice.kind === "error" ? "error" : "check_circle"} size={18} className="shrink-0 mt-0.5" />
              <p className="min-w-0 flex-1">{notice.text}</p>
              <button type="button" aria-label="Tutup notifikasi" onClick={() => setNotice(null)} className="shrink-0">
                <Icon name="close" size={16} />
              </button>
            </div>
          </div>
        )}

        <Modal isOpen={paletteOpen} onClose={() => setPaletteOpen(false)} title="Command Palette" size="lg">
          <div className="flex flex-col gap-3">
            <Input icon="search" placeholder="Cari menu…" aria-label="Cari menu" autoFocus
              value={query} onChange={(e) => setQuery(e.target.value)} />
            <div className="max-h-[50vh] overflow-y-auto custom-scrollbar">
              {ALL_NAV.filter(([, label]) => match(label)).map((item) => (
                <button key={item[0]} type="button"
                  onClick={() => { setPaletteOpen(false); pick(item[0], item[1]); }}
                  className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left hover:bg-surface-2 transition-colors">
                  <SidebarIcon item={item} active={active === item[0]} />
                  <span className="text-sm font-medium text-text-main">{item[1]}</span>
                </button>
              ))}
            </div>
          </div>
        </Modal>

        <Modal isOpen={langOpen} onClose={() => setLangOpen(false)} title="Language" size="sm">
          <div className="flex flex-col gap-1">
            {[["🇮🇩", "Bahasa Indonesia"], ["🇬🇧", "English"]].map(([flag, label]) => (
              <button key={label} type="button"
                onClick={() => { setLangOpen(false); say("Bahasa", `Bahasa tampilan: ${label}. Preview docs mengikuti bahasa dashboard Indonesia.`); }}
                className="flex items-center gap-3 rounded-lg px-3 py-2.5 text-left hover:bg-surface-2 transition-colors">
                <span className="text-xl">{flag}</span>
                <span className="text-sm font-medium text-text-main">{label}</span>
              </button>
            ))}
          </div>
        </Modal>

        <Modal isOpen={showCreateKey} onClose={() => setShowCreateKey(false)} title="Buat API Key" size="md"
          footer={<>
            <Button variant="ghost" onClick={() => setShowCreateKey(false)}>Batal</Button>
            <Button onClick={() => {
              const result = createKey(store, newKeyName);
              if (result.error) { setCreateKeyError(result.error); return; }
              setStore(result.state); setCreatedKey(result.key);
              setShowCreateKey(false); setNewKeyName(""); setCreateKeyError("");
              say("Key dibuat", "Nilai key contoh hanya ditampilkan sekali di modal berikutnya.");
            }}>Buat</Button>
          </>}>
          <Input id="new-key-name" label="Nama key" value={newKeyName} placeholder="mis. key-laptop"
            error={createKeyError || undefined}
            onChange={(e) => { setNewKeyName(e.target.value); setCreateKeyError(""); }}
            hint="Nama bebas untuk mengenali key ini nanti." />
        </Modal>

        <Modal isOpen={!!createdKey} onClose={() => setCreatedKey(null)} title="API Key Dibuat" size="md"
          footer={<Button onClick={() => setCreatedKey(null)}>Selesai</Button>}>
          <div className="flex flex-col gap-4">
            <div className="rounded-[10px] border border-yellow-500/30 bg-yellow-500/10 p-3 text-sm text-yellow-700 dark:text-yellow-300">
              Simpan key ini sekarang. Nilai lengkapnya hanya ditampilkan sekali. (Ini key contoh fake — tidak bisa dipakai.)
            </div>
            <div className="flex items-center gap-2">
              <code className="min-w-0 flex-1 truncate rounded-[10px] bg-surface-2 px-3 py-2.5 font-mono text-sm text-text-main">{createdKey?.value}</code>
              <button type="button" title="Copy to clipboard" aria-label="Copy to clipboard"
                onClick={() => createdKey && copyText(createdKey.value, "created-key")}
                className="p-2 hover:bg-black/5 dark:hover:bg-white/5 rounded text-text-muted hover:text-primary transition-colors shrink-0">
                <Icon name={copiedId === "created-key" ? "check" : "content_copy"} size={18} />
              </button>
            </div>
          </div>
        </Modal>

        <Modal isOpen={!!testResults} onClose={() => setTestResults(null)} title="Hasil Tes" size="lg"
          footer={<Button onClick={() => setTestResults(null)}>Tutup</Button>}>
          <p className="mb-3 text-sm text-text-muted">Hasil simulasi preview — tidak ada request ke provider.</p>
          <div className="flex max-h-[50vh] flex-col divide-y divide-border-subtle overflow-y-auto custom-scrollbar">
            {(testResults || []).map(([m]) => (
              <div key={m} className="flex items-center gap-3 py-2.5">
                <Icon name="check_circle" size={20} className="text-green-500 shrink-0" />
                <code className="min-w-0 flex-1 truncate font-mono text-sm text-text-main">{m}</code>
                <Badge variant="success">OK</Badge>
              </div>
            ))}
          </div>
        </Modal>

        <ComboModal />
        <ConfirmModal confirm={confirm} onClose={() => setConfirm(null)} />
      </div>

      <div className="yrp-explain" aria-live="polite">
        <p className="yrp-explain-k">Pengertian</p>
        <h3>{explain.title}</h3>
        <p>{explain.text}</p>
      </div>
    </div>
  );
}
