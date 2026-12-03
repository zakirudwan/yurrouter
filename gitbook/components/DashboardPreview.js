"use client";

// Preview clone dashboard YurRouter 1.6.0 untuk docs (lapis a).
// Bisa DIPAKAI secara lokal/contoh: buat/hapus/jeda API key,
// provider contoh yang sudah aktif + sudah ada akunnya (palsu),
// hubungkan provider katalog contoh, buat/hapus combo, chat contoh.
// Semua state di memori saja (previewStore.js): tidak ada request
// jaringan, tidak ada key asli, dan ada tombol "Reset contoh".
// Tampilan meniru dashboard asli: token warna/radius dari
// svelte-dashboard/src/lib/tokens.css, geometri sidebar dari
// Sidebar.svelte (272px, chip 28px, baris nav 38px), urutan/label/
// warna menu dari src/shared/navigation.js, judul & bagian halaman
// dari rute Svelte /v2. Semua data CONTOH AMAN (key palsu ter-mask,
// angka karangan) — tidak terhubung ke server/router mana pun.
// Klik menu/fitur/pilihan -> panel pengertian di bawah preview.
// Pengertian saja; cara pakai langkah demi langkah ada di halaman
// penjelasan terpisah per menu (content/<lang>/dashboard/*.md).

import { useMemo, useState } from "react";
import {
  initialPreviewState, resetPreviewState, createKey, deleteKey, setKeyActive,
  maskKey, connectCatalogProvider, addConnection, deleteConnection,
  setConnectionActive, simulateModelTest, createCombo, deleteCombo,
  setComboStrategy, availableModels,
} from "./previewStore";
import {
  Api, Dns, Layers, BarChart3, Visibility, DataUsage, Group, Leaderboard,
  Chat, DocumentScanner, Radar, Assessment, EmojiEvents, Route, Savings,
  Terminal, PermMedia, Lan, Extension, SwapHoriz, Compress, Payments,
  ShieldLock, Translate, Settings, Search, ExpandMore, Menu, DarkMode,
  LightMode, ArrowBack, Notifications, LeftPanelClose, LeftPanelOpen,
  Plus, Copy, Trash2, Check, Eye, EyeOff, Pause,
} from "./previewIcons";

// Warna menu persis token --yr-menu-* (tokens.css).
const C = {
  endpoint: "#7FA8FF", providers: "#7ED3A6", combo: "#B79CED", usage: "#FFB59E",
  quota: "#F2C14E", freepool: "#6FD3C9", chat: "#8ECDF0", scan: "#C4B5FD",
  routing: "#F49AC1", tokensaver: "#FFA8C5", cli: "#A8C686", media: "#E8A2D8",
  proxy: "#94B8D8", skills: "#D9B380", console: "#9AA5B1", settings: "#FFD166",
  utilitas: "#B8A9E8", mitm: "#E88CA0", pxpipe: "#7FC8BC", pricing: "#E5B567",
};
const soft = (hex) => hex + "29"; // ~0.16 alpha, sama seperti token -soft

// Urutan & label persis NAV_GROUPS (core tanpa label, Utilitas, System).
export const PREVIEW_GROUPS = [
  { id: "core", label: null, items: [
    ["endpoint", "Endpoint & Key", Api, C.endpoint],
    ["providers", "Providers", Dns, C.providers],
    ["combos", "Combo & Vision Adapter", Layers, C.combo],
    ["usage", "Usage", BarChart3, C.usage],
    ["quota", "Quota Tracker", DataUsage, C.quota],
    ["token-saver", "Token Saver", Savings, C.tokensaver],
    ["cli-tools", "CLI Tools", Terminal, C.cli],
  ]},
  { id: "utilitas", label: "Utilitas", items: [
    ["traffic", "Traffic Inspector", Visibility, C.utilitas],
    ["free-pool", "Free Pool", Group, C.freepool],
    ["free-rankings", "Peringkat Gratis", Leaderboard, C.quota],
    ["chat", "Chat", Chat, C.chat],
    ["scan", "Scan", DocumentScanner, C.scan],
    ["radar", "Radar", Radar, C.scan],
    ["evals", "Evals", Assessment, C.combo],
    ["gamifikasi", "Gamifikasi", EmojiEvents, C.settings],
    ["routing", "Routing", Route, C.routing],
  ]},
  { id: "system", label: "System", items: [
    ["media-providers", "Media Providers", PermMedia, C.media],
    ["proxy-pools", "Proxy Pools", Lan, C.proxy],
    ["skills", "Skills", Extension, C.skills],
    ["mitm", "MITM", SwapHoriz, C.mitm],
    ["pxpipe", "PXPIPE", Compress, C.pxpipe],
    ["pricing", "Pricing", Payments, C.pricing],
    ["security-log", "Log Keamanan", ShieldLock, C.console],
    ["console-log", "Console Log", Terminal, C.console],
    ["translator", "Translator", Translate, C.console],
    ["settings", "Settings", Settings, C.settings],
  ]},
];

// Pengertian menu (bukan cara pakai).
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
  pxpipe: "Kompresi prompt sebagai gambar: prompt panjang diubah jadi gambar supaya token yang terpakai jauh lebih sedikit. Sejak 1.5.0 aktif dan terpasang otomatis saat boot.",
  pricing: "Tarif harga model yang dipakai YurRouter untuk mengestimasi biaya di Usage dan Token Saver.",
  "security-log": "Log keamanan & audit: kejadian penting seperti login dan perubahan sensitif.",
  "console-log": "Log konsol server YurRouter untuk melihat apa yang terjadi di belakang layar.",
  translator: "Translator Debug: melihat bagaimana request diterjemahkan antar format API (OpenAI, Anthropic, Gemini, dll.).",
  settings: "Pengaturan akun dan sistem: keamanan, webhook, feature flag, bahasa, sesi, backup, dan tombol restart router (1.5.0).",
};

// Strategi Combo — pengertian saja (tanpa cara pakai terpisah).
export const COMBO_STRATEGIES = [
  ["fallback", "Fallback — berurutan", "Model dicoba satu per satu sesuai urutan. Model pertama selalu dipakai duluan; kalau gagal atau kena rate limit, lanjut ke model berikutnya."],
  ["round-robin", "Putaran Bulat — rotasi", "Giliran berputar antar model di combo. Request pertama ke model A, berikutnya ke B, lalu C, lalu balik ke A — beban dan kuota terbagi rata."],
  ["smart", "Smart Router — System One memilih", "Model keputusan System One membaca prompt lalu memilih model di combo yang paling cocok untuk tugas itu sebelum jawaban dibuat."],
  ["fusion", "Fusi — panel paralel + juri", "Semua model panel menjawab bersamaan, lalu satu model juri menggabungkan jawaban-jawaban itu jadi satu jawaban akhir."],
  ["p2c", "P2C — dua kandidat acak", "Dua model dipilih acak dari combo, lalu yang lebih sehat/lebih ringan bebannya yang dipakai. Acak tapi tetap memilih yang lebih baik dari dua kandidat."],
];

// Isi halaman contoh. Judul/bagian mengikuti halaman Svelte /v2;
// angka & nama adalah karangan aman khusus penjelasan.
const PAGES = {
  endpoint: { title: "Endpoint & Key", sub: "Alamat API dan kunci akses YurRouter kamu.", stats: [], sections: [] },
  providers: { title: "Providers", sub: "Provider terhubung, koneksi, dan katalog.", stats: [], sections: [] },
  combos: { title: "Combo", sub: "Kelompokkan model dalam satu nama, lalu pilih strategi per combo: fallback berurutan, putaran bulat, smart router, atau fusi panel + juri.", stats: [], sections: [] },
  usage: { title: "Usage", sub: "Request, token, dan estimasi biaya upstream per periode.",
    stats: [["Request", "1.240"], ["Token masuk", "3,2 jt"], ["Token keluar", "890 rb"], ["Estimasi biaya", "Rp48.500"]],
    sections: [
      { h: "Token per hari", bars: [40, 65, 52, 80, 58, 92, 70] },
      { h: "Model teratas", table: [["Model", "Request", "Token", "Biaya"],
        ["model-kuat-contoh", "420", "1,4 jt", "Rp31.000"], ["model-murah-contoh", "610", "1,1 jt", "Rp9.800"], ["model-gratis-contoh", "210", "700 rb", "Rp0"]] },
      { h: "Request terakhir", rows: [
        ["model-murah-contoh", "masuk 1.204 / keluar 380 · 2 mnt lalu", "Baris request terakhir: model yang menjawab dan token masuk/keluarnya."],
        ["Request berjalan", "0", "Request yang sedang diproses saat ini juga."],
      ]},
    ]},
  quota: { title: "Kuota", sub: "Sisa kuota per koneksi provider dan kuota free pool per key.",
    stats: [["Koneksi aktif", "5"], ["Kuota hampir habis", "1"], ["Kuota habis", "0"]],
    sections: [
      { h: "Per koneksi (contoh)", rows: [
        ["Provider Contoh A · akun-1", "sisa 72% · reset 3 jam", "Sisa kuota dan kapan kuota itu diisi ulang."],
        ["Provider Contoh B · akun-1", "sisa 18% · reset besok", "Kuota hampir habis: YurRouter akan melewati koneksi ini saat habis."],
        ["Free Pool — Kuota per Key", "key-laptop sisa 64%", "Kuota model gratis dilacak per API key YurRouter."],
        ["Auto-ping", "jadwal contoh 06.00", "Ping otomatis terjadwal supaya jendela kuota mulai/reset sesuai jadwal."],
      ]},
    ]},
  "token-saver": { title: "Token Saver", sub: "Penghemat token — git/grep/ls/tree/logs jadi token input 60–90% lebih sedikit.",
    stats: [["Status", "Aktif (contoh)"], ["Token terhemat", "1,8 jt"], ["Estimasi hemat", "Rp22.400"]],
    sections: [
      { h: "Penghemat token", toggles: [
        ["Kompresi prompt", true, "Prompt dipampatkan lewat /v1/compress sebelum di-routing ke model."],
        ["System prompt kustom", false, "Prompt sistem tambahan yang disisipkan YurRouter."],
      ]},
      { h: "Kompresi prompt sebagai gambar (PXPIPE)", rows: [
        ["Buka dashboard PXPIPE", "eksperimental", "PXPIPE mengubah prompt panjang jadi gambar; pengelolaannya di menu PXPIPE."],
      ]},
    ]},
  "cli-tools": { title: "CLI Tools", sub: "Atur tool coding terminal supaya memakai YurRouter.",
    stats: [["Tool terdeteksi", "6"], ["Sudah diarahkan", "2"]],
    sections: [
      { h: "Tool (contoh)", rows: [
        ["Claude Code", "terpasang · model: kerja-harian", "Kartu per tool: API key, model, dan status konfigurasinya."],
        ["Codex", "terpasang", "Terapkan/reset konfigurasi tool dari sini tanpa edit file manual."],
        ["OpenCode", "belum diarahkan", "Panduan per tool dan konfigurasi manual tersedia di kartu tool."],
        ["MITM", "", "Untuk tool yang tidak bisa diarahkan lewat base URL, jalurnya lewat MITM."],
      ]},
    ]},
  traffic: { title: "Traffic Inspector", sub: "Keputusan routing terbaru dan rincian request.",
    stats: [["Request tercatat", "1.240"], ["Rata-rata latensi", "1,8 dtk"]],
    sections: [
      { h: "Keputusan routing terbaru", rows: [
        ["auto/smart → model-murah-contoh", "tugas ringan", "Alasan model itu dipilih untuk request tersebut."],
        ["kerja-harian → model-kuat-contoh", "fallback #1 sukses", "Jalur yang ditempuh request di dalam combo."],
        ["Request #contoh-1042", "200 · 1,2 dtk", "Rincian satu request: status, waktu, token, dan model penjawab."],
      ]},
    ]},
  "free-pool": { title: "Free Pool", sub: "Apa itu Free Pool & cara pakai — katalog model gratis dan kuotanya.",
    stats: [["Model gratis", "42"], ["Karantina", "3"], ["Kuota key-laptop", "sisa 64%"]],
    sections: [
      { h: "Katalog model gratis", rows: [
        ["model-gratis-contoh", "kuota harian · sehat", "Model gratis yang sudah lolos verifikasi dan bisa dipakai auto/free."],
        ["Feed katalog", "terakhir dicek 1 jam lalu", "Sumber daftar model gratis; feed tidak pernah bisa mengubah endpoint."],
        ["Karantina", "3 entri menunggu scan", "Model baru ditahan dulu sampai lolos scan onboarding."],
        ["Free Pool — Kuota per Key", "", "Kuota gratis dihitung per API key, bukan global."],
      ]},
    ]},
  "free-rankings": { title: "Peringkat Gratis", sub: "Model gratis terbaik menurut pengukuran.",
    stats: [["Diperingkat", "39"], ["Dikeluarkan", "3"]],
    sections: [
      { h: "Peringkat", table: [["#", "Model", "Skor", "Sukses"],
        ["1", "model-gratis-a", "92", "99%"], ["2", "model-gratis-b", "88", "97%"], ["3", "model-gratis-c", "85", "96%"]] },
      { h: "Dikeluarkan dari peringkat", rows: [
        ["model-gratis-x", "sering gagal", "Model yang dikeluarkan beserta alasannya, supaya tidak dipilih diam-diam."],
      ]},
    ]},
  chat: { title: "Chat", sub: "Ngobrol dengan model apa pun dari dashboard.",
    stats: [["Model", "kerja-harian"], ["Mode", "Satu model"]],
    sections: [{ h: "Percakapan contoh", chat: true }],
  },
  scan: { title: "Scan", sub: "Masking scan: asli, curiga, atau palsu.",
    stats: [["Scan terakhir", "model-contoh"], ["Hasil", "ASLI"], ["Karantina", "3"]],
    sections: [
      { h: "Jalankan scan", rows: [
        ["Scan ringan", "~200 token", "Cek cepat. Scan ringan tidak pernah bisa menyatakan model asli sendirian."],
        ["Scan penuh", "~2.000–2.500 token · 10 tes", "Baterai tes lengkap dengan sidik jari tokenizer dan canary probe."],
      ]},
      { h: "Hasil scan terakhir", rows: [
        ["model-contoh", "ASLI", "Vonis scan: ASLI, CURIGA, atau PALSU."],
        ["Kesehatan model", "98% sukses", "Kesehatan model dari request nyata."],
        ["Karantina — entri baru menunggu scan onboarding", "3", "Model baru menunggu scan sebelum masuk Free Pool."],
      ]},
    ]},
  radar: { title: "Radar", sub: "Combos, Intel, Offers, Setup.",
    stats: [["Sinyal baru", "4"], ["Offers aktif", "2"]],
    sections: [
      { h: "Intel & Offers", rows: [
        ["Intel", "4 sinyal contoh", "Kabar perubahan model/provider yang relevan buat routing kamu."],
        ["Offers", "2 tawaran contoh", "Tawaran kuota/harga yang bisa dimanfaatkan."],
        ["Combos", "", "Saran combo dari sinyal radar."],
        ["Setup", "", "Pengaturan sumber radar."],
      ]},
    ]},
  evals: { title: "Evals — Penilaian Kualitas Model", sub: "Skor kualitas model dari waktu ke waktu.",
    stats: [["Model dinilai", "5"], ["Anggaran eval", "Rp10.000/bln"]],
    sections: [
      { h: "Model & Anggaran", rows: [
        ["model-kuat-contoh", "skor 91", "Skor eval model ini pada putaran terakhir."],
        ["Tren per model (skor dari waktu ke waktu)", "", "Grafik skor supaya penurunan kualitas kelihatan."],
        ["Riwayat eval", "", "Putaran eval sebelumnya beserta biayanya."],
      ]},
    ]},
  gamifikasi: { title: "Gamifikasi", sub: "Poin & level dari pemakaian YurRouter.",
    stats: [["Poin", "12.480"], ["Level", "7"], ["Badge", "9"]],
    sections: [
      { h: "Poin & level", bars: [70] },
      { h: "Badge", rows: [
        ["Penghemat Pertama", "terbuka", "Badge pencapaian; contoh saja."],
        ["Peringkat Combo", "kerja-harian #1", "Combo paling berjasa menurut pemakaian."],
        ["Peringkat Model", "model-murah-contoh #1", "Model paling sering menjawab."],
      ]},
    ]},
  routing: { title: "Routing", sub: "Smart routing auto/smart: tugas ringan tidak pernah menyentuh model berat.",
    stats: [["Shadow mode", "Mati"], ["Judge zona abu-abu", "Aktif"], ["Budget bulanan/key", "Rp150.000"]],
    sections: [
      { h: "Konfigurasi aktif", rows: [
        ["Ambang ringan <", "skor tugas < 35", "Di bawah ambang ini tugas dianggap ringan dan diarahkan ke model murah/gratis."],
        ["Ambang berat ≥", "skor tugas ≥ 70", "Di atas ambang ini tugas dianggap berat dan boleh memakai model kuat."],
        ["Shadow mode", "", "Threshold baru diuji diam-diam tanpa mengubah routing sungguhan."],
        ["Judge zona abu-abu aktif", "", "Model kecil penilai hanya turun tangan untuk tugas di antara ringan dan berat."],
      ]},
      { h: "Tangga model", table: [["Model", "Power", "Tingkat", "Harga/1jt"],
        ["model-gratis-contoh", "20", "gratis", "Rp0"], ["model-murah-contoh", "55", "murah", "Rp4.000"], ["model-kuat-contoh", "95", "kuat", "Rp48.000"]] },
      { h: "Kenapa model ini dipilih", rows: [
        ["Keputusan terakhir", "tugas ringan → model-murah-contoh", "Penjelasan keputusan routing terakhir."],
        ["Alternatif (kenapa tidak dipilih)", "", "Model lain yang dipertimbangkan dan alasan tidak dipilihnya."],
      ]},
    ]},
  "media-providers": { title: "Media Providers", sub: "Embedding, gambar, video, TTS, STT, System One, Web.",
    stats: [["Jenis media", "7"], ["Terhubung", "2"]],
    sections: [
      { h: "Jenis", rows: [
        ["Embedding", "", "Model yang mengubah teks jadi vektor untuk pencarian makna."],
        ["Image", "auto/image", "Pembuatan gambar; di-routing berdasarkan kemampuan."],
        ["Video", "", "Pembuatan video dari provider media."],
        ["TTS", "auto/tts", "Teks jadi suara."],
        ["STT", "", "Suara jadi teks (transkripsi)."],
        ["System One", "", "Model keputusan yang memilih model untuk Smart Router."],
        ["Web Fetch & Search", "", "Mengambil halaman web dan pencarian web untuk model."],
      ]},
    ]},
  "proxy-pools": { title: "Proxy Pools", sub: "Proxy keluar dan relay untuk request upstream.",
    stats: [["Pool", "2"], ["Proxy aktif", "3"]],
    sections: [
      { h: "Pool contoh", rows: [
        ["pool-rumah", "2 proxy · aktif", "Kumpulan proxy yang dirotasi untuk request keluar."],
        ["Impor proxy massal", "", "Menambah banyak proxy sekaligus dari daftar."],
        ["Deploy relay", "", "Memasang relay (mis. Cloudflare Worker) sebagai jalur keluar."],
      ]},
    ]},
  skills: { title: "Skills", sub: "Tempel ini ke AI kamu.",
    stats: [["Skill tersedia", "12"]],
    sections: [
      { h: "Skill contoh", rows: [
        ["yurrouter-routing", "salin", "Skill siap tempel supaya AI tahu cara memakai YurRouter."],
        ["Lainnya di GitHub", "", "Daftar skill tambahan di repositori."],
      ]},
    ]},
  mitm: { title: "MITM", sub: "Server MITM lokal untuk tool tanpa base URL kustom.",
    stats: [["Server MITM", "Mati (contoh)"], ["Port", "443"]],
    sections: [
      { h: "Server MITM", toggles: [
        ["Server MITM", false, "Membelokkan lalu lintas tool tertentu ke YurRouter lewat sertifikat lokal."],
      ]},
      { h: "Sertifikat", rows: [
        ["Trust cert", "", "Memasang sertifikat lokal supaya tool percaya pada jalur MITM. Di Termux jalurnya khusus $PREFIX."],
        ["Port 443 sudah dipakai", "", "Peringatan kalau port HTTPS sedang dipakai proses lain."],
      ]},
    ]},
  pxpipe: { title: "PXPIPE", sub: "Kompresi prompt sebagai gambar. Sejak 1.5.0 aktif & terpasang otomatis saat boot.",
    stats: [["Status", "Aktif (contoh)"], ["Token terhemat 30 hari", "1,8 jt"]],
    sections: [
      { h: "Kelola", toggles: [
        ["PXPIPE", true, "Sakelar pipeline kompresi prompt sebagai gambar."],
      ]},
      { h: "Penghematan token (estimasi)", bars: [30, 45, 38, 60, 55, 74, 68] },
      { h: "Riwayat", rows: [
        ["Token terhemat — 30 hari terakhir", "1,8 jt", "Estimasi token yang tidak jadi terkirim berkat kompresi."],
        ["Log instalasi", "", "Catatan pemasangan otomatis PXPIPE saat boot (1.5.0)."],
      ]},
    ]},
  pricing: { title: "Pricing", sub: "Cara kerja pricing dan tarif saat ini.",
    stats: [["Model bertarif", "1.800+"], ["Mata uang tampil", "Rupiah"]],
    sections: [
      { h: "Tarif saat ini", table: [["Model", "Masuk/1jt", "Keluar/1jt"],
        ["model-kuat-contoh", "Rp48.000", "Rp144.000"], ["model-murah-contoh", "Rp4.000", "Rp12.000"], ["model-gratis-contoh", "Rp0", "Rp0"]] },
      { h: "Cara kerja pricing", rows: [
        ["Harga tidak diketahui tampil —", "", "Model tanpa tarif tidak dikarang harganya; estimasi diberi label estimasi."],
      ]},
    ]},
  "security-log": { title: "Log Keamanan & Audit", sub: "Kejadian keamanan dan perubahan sensitif.",
    stats: [["Kejadian 7 hari", "14"]],
    sections: [
      { h: "Kejadian contoh", rows: [
        ["Login dashboard berhasil", "hari ini 09.12", "Catatan login; contoh saja, bukan log sungguhan."],
        ["API key dibuat", "kemarin", "Perubahan sensitif tercatat untuk audit."],
        ["Restart router diminta", "1.5.0", "Tombol restart router di Settings tercatat di sini."],
      ]},
    ]},
  "console-log": { title: "Console Log", sub: "Log konsol server YurRouter.",
    stats: [["Baris log", "contoh"]],
    sections: [
      { h: "Log contoh", code: "[contoh] YurRouter 1.5.0 jalan di :20129\n[contoh] PXPIPE aktif (boot auto-install)\n[contoh] 402 provider di katalog" },
    ]},
  translator: { title: "Translator Debug", sub: "Lihat terjemahan request antar format API.",
    stats: [["Format", "OpenAI ⇄ Anthropic"]],
    sections: [
      { h: "Contoh terjemahan", code: 'masuk : {"model":"kerja-harian","messages":[...]}\nkeluar: {"model":"model-kuat-contoh","system":"..."}' },
      { h: "Editor", rows: [
        ["Editor Monaco", "", "Editor kode untuk memeriksa/mengubah contoh payload."],
      ]},
    ]},
  settings: { title: "Profil", sub: "Ringkasan, keamanan akun, webhook, feature flag, bahasa, sesi & server.",
    stats: [["Versi", "v1.6.0"], ["Server", "jalan"], ["Bahasa", "Indonesia"]],
    sections: [
      { h: "Ringkasan", rows: [
        ["Versi YurRouter", "1.6.0", "Versi yang sedang jalan."],
        ["Restart router", "tombol (1.5.0)", "Merestart server YurRouter dari dashboard; halaman dimuat ulang otomatis begitu server menjawab lagi."],
      ]},
      { h: "Keamanan akun", toggles: [
        ["Wajib login", true, "Dashboard minta password."],
        ["Autentikasi Dua Faktor (TOTP)", false, "Kode sekali pakai dari aplikasi authenticator saat login."],
      ]},
      { h: "Webhook", rows: [
        ["Target webhook", "Telegram/Discord/Slack/generic", "Kabar kejadian penting dikirim ke target webhook."],
        ["Fitur (feature flag)", "21 flag, default mati", "Fitur besar bisa dinyalakan satu-satu tanpa restart."],
      ]},
      { h: "Keamanan sistem", rows: [
        ["Backup Terenkripsi", "", "Cadangan data terenkripsi untuk dipindah/dipulihkan."],
        ["Language", "Indonesia / English", "Bahasa dashboard."],
        ["Sesi & server", "", "Sesi login aktif dan kendali server, termasuk restart."],
        ["Strategi akun & combo", "", "Strategi routing akun dan combo bawaan (round robin, sticky, dll.)."],
        ["Proxy keluar", "", "Proxy untuk semua request keluar YurRouter."],
      ]},
    ]},
};

const ALL_ITEMS = PREVIEW_GROUPS.flatMap((g) => g.items.map(([id, label, Icon, color]) => ({ id, label, Icon, color, group: g.id })));

export default function DashboardPreview({ lang = "id" }) {
  const [active, setActive] = useState("combos");
  const [explain, setExplain] = useState({ title: "Combo & Vision Adapter", text: MENU_MEANING.combos });
  const [query, setQuery] = useState("");
  const [compact, setCompact] = useState(false);
  const [dark, setDark] = useState(false);
  const [openGroups, setOpenGroups] = useState({ utilitas: true, system: true });
  const [drawer, setDrawer] = useState(false);
  const [strategy, setStrategy] = useState("fallback");
  const [toggles, setToggles] = useState({});
  const [chatMsgs, setChatMsgs] = useState([
    ["kamu", "Halo, model apa yang menjawab?"],
    ["kerja-harian", "Halo! Ini contoh jawaban di preview docs — bukan model sungguhan."],
  ]);
  const [chatInput, setChatInput] = useState("");
  // State contoh yang bisa dipakai beneran secara lokal (palsu).
  const [store, setStore] = useState(initialPreviewState);
  const [notice, setNotice] = useState(null); // { kind, text }
  const [confirm, setConfirm] = useState(null); // { title, message, confirmLabel, danger, run }
  const [showCreateKey, setShowCreateKey] = useState(false);
  const [newKeyName, setNewKeyName] = useState("");
  const [createKeyError, setCreateKeyError] = useState("");
  const [createdKey, setCreatedKey] = useState(null);
  const [keySearch, setKeySearch] = useState("");
  const [visibleKeys, setVisibleKeys] = useState({});
  const [copiedId, setCopiedId] = useState(null);
  const [testResults, setTestResults] = useState({}); // providerId -> results
  const [newAccount, setNewAccount] = useState({}); // providerId -> teks
  const [comboName, setComboName] = useState("");
  const [comboStrategy, setComboStrategy] = useState("fallback");
  const [comboModels, setComboModels] = useState({});
  const [comboError, setComboError] = useState("");
  const [chatModel, setChatModel] = useState("kerja-harian");

  const ok = (text) => setNotice({ kind: "ok", text });
  const copyText = async (text, id) => {
    try { await navigator.clipboard.writeText(text); setCopiedId(id); }
    catch { setNotice({ kind: "error", text: "Browser menolak salin otomatis — salin manual dari teksnya (contoh)." }); }
  };
  const resetContoh = () => {
    setStore(resetPreviewState());
    setToggles({}); setTestResults({}); setVisibleKeys({}); setKeySearch("");
    setChatMsgs([["kamu", "Halo, model apa yang menjawab?"], ["kerja-harian", "Halo! Ini contoh jawaban di preview docs — bukan model sungguhan."]]);
    setChatModel("kerja-harian");
    ok("Contoh direset ke keadaan awal. Semua key/akun/combo contoh buatanmu di preview ini sudah dibuang.");
    say("Reset contoh", "Mengembalikan preview ke data contoh awal. Tidak ada yang tersimpan di server atau browser — refresh halaman juga mereset.");
  };
  const submitCreateKey = (e) => {
    e.preventDefault();
    const r = createKey(store, newKeyName);
    if (r.error) { setCreateKeyError(r.error); return; }
    setStore(r.state); setShowCreateKey(false); setNewKeyName(""); setCreateKeyError("");
    setCreatedKey(r.key);
    say("API Key Dibuat", "Key contoh baru sudah aktif di preview ini saja. Nilainya palsu (berlabel contoh) dan tidak bisa dipakai ke router/provider mana pun.");
  };
  const askDeleteKey = (key) => setConfirm({
    title: "Hapus API Key", danger: true, confirmLabel: "Hapus key",
    message: `Hapus API key "${key.name}"? Key yang sudah terlanjur dipakai akan langsung berhenti bekerja. Ini tidak bisa dibatalkan. (Di preview ini hanya key contoh yang terhapus.)`,
    run: () => { const r = deleteKey(store, key.id); setStore(r.state); ok(`Key "${key.name}" dihapus (contoh).`); },
  });
  const askPauseKey = (key) => setConfirm({
    title: "Jeda API Key", confirmLabel: "Jeda key",
    message: `Jeda API key "${key.name}"?\n\nKey ini akan langsung berhenti bekerja, tapi bisa dilanjutkan lagi nanti.`,
    run: () => { setStore(setKeyActive(store, key.id, false)); ok(`Key "${key.name}" dijeda (contoh).`); },
  });

  const searching = query.trim().length > 0;
  const groups = useMemo(() => PREVIEW_GROUPS.map((g) => ({
    ...g,
    items: searching ? g.items.filter(([, label]) => label.toLowerCase().includes(query.trim().toLowerCase())) : g.items,
  })).filter((g) => g.items.length > 0), [query, searching]);

  const page = PAGES[active];
  const activeKeys = store.keys.filter((k) => k.active).length;
  const totalConns = store.providers.reduce((n, p) => n + p.connections.length, 0);
  const activeConns = store.providers.reduce((n, p) => n + p.connections.filter((c) => c.active).length, 0);
  const modelsAvail = availableModels(store);
  const pageStats =
    active === "endpoint" ? [["Alamat lokal", "http://localhost:20129/v1"], ["Key aktif", `${activeKeys} dari ${store.keys.length}`], ["Wajib API key", store.requireApiKey ? "Ya" : "Tidak"]]
    : active === "providers" ? [["provider terhubung", String(store.providers.length)], ["total koneksi", String(totalConns)], ["koneksi aktif", String(activeConns)], ["model contoh tersedia", String(modelsAvail.length)]]
    : active === "combos" ? [["Combo terdaftar", String(store.combos.length)], ["Key aktif", String(activeKeys)], ["Model contoh tersedia", String(modelsAvail.length)], ["Provider aktif", String(store.providers.filter((p) => p.connections.some((c) => c.active)).length)]]
    : active === "usage" ? page.stats.map(([k, v]) => k === "Request" ? [k, (1240 + store.chatCount + store.testCount).toLocaleString("id-ID")] : [k, v])
    : page.stats;
  const pick = (id, label) => {
    setActive(id); setDrawer(false);
    setExplain({ title: label, text: MENU_MEANING[id] });
  };
  const say = (title, text) => setExplain({ title, text });

  // --- Halaman interaktif contoh (endpoint/providers/combos) ---
  const visibleKeyList = keySearch.trim()
    ? store.keys.filter((k) => k.name.toLowerCase().includes(keySearch.trim().toLowerCase()))
    : store.keys;

  const endpointPage = (
    <>
      <section className="yrp-panel" aria-label="Alamat API">
        <h3>Alamat API</h3>
        <div className="yrp-row">
          <button type="button" className="yrp-row-label yrp-plain" onClick={() => say("Lokal", "Alamat dari mesin yang sama. Ini yang ditempel sebagai base URL di tool AI.")}>Lokal</button>
          <span className="yrp-row-meta"><code>http://localhost:20129/v1</code></span>
          <button type="button" className="yrp-small-btn" onClick={() => copyText("http://localhost:20129/v1", "alamat")}>
            {copiedId === "alamat" ? <Check size={14} /> : <Copy size={14} />} {copiedId === "alamat" ? "Tersalin" : "Salin"}
          </button>
        </div>
        {[["Tunnel", "— (contoh: mati)", "Alamat publik lewat Cloudflare Tunnel, untuk akses API dari jaringan mana pun."],
          ["Tailscale", "— (contoh: mati)", "Alamat khusus perangkat di tailnet kamu saja, tidak terbuka ke publik."]].map(([label, meta, meaning]) => (
          <button type="button" key={label} className="yrp-row" onClick={() => say(label, meaning)}>
            <span className="yrp-row-label">{label}</span><span className="yrp-row-meta">{meta}</span>
          </button>
        ))}
      </section>
      <section className="yrp-panel" aria-label="API Keys">
        <div className="yrp-panel-head">
          <h3>API Keys</h3>
          <button type="button" className="yrp-primary-btn" onClick={() => { setCreateKeyError(""); setShowCreateKey(true); say("+ Buat API Key", "Membuat key baru. Di preview ini key-nya palsu berlabel contoh dan hanya hidup di halaman ini."); }}>
            <Plus size={15} /> Buat API Key
          </button>
        </div>
        {store.keys.length > 1 && (
          <div className="yrp-search yrp-key-search"><Search size={16} />
            <input type="search" placeholder="Cari nama key" aria-label="Cari nama key" value={keySearch} onChange={(e) => setKeySearch(e.target.value)} />
          </div>
        )}
        {store.keys.length === 0 ? (
          <div className="yrp-empty">
            <p className="yrp-empty-title">Belum ada API key</p>
            <p>Buat API key pertamamu untuk mulai. (Di preview ini key-nya contoh palsu.)</p>
            <button type="button" className="yrp-primary-btn" onClick={() => setShowCreateKey(true)}><Plus size={15} /> Buat key</button>
          </div>
        ) : visibleKeyList.length === 0 ? (
          <p className="yrp-noresult">Tidak ada key bernama “{keySearch}”.</p>
        ) : visibleKeyList.map((key) => (
          <article key={key.id} className={`yrp-key-card${key.active ? "" : " paused"}`}>
            <div className="yrp-key-head">
              <span className="yrp-key-name">{key.name}</span>
              {!key.active && <span className="yrp-tag amber">Dijeda</span>}
              <span className="yrp-spacer" />
              <button type="button" className="yrp-small-btn" onClick={() => {
                if (key.active) askPauseKey(key);
                else { setStore(setKeyActive(store, key.id, true)); ok(`Key "${key.name}" dilanjutkan (contoh).`); }
                say(key.active ? "Jeda key" : "Lanjutkan key", "Key yang dijeda langsung berhenti bekerja tapi bisa dilanjutkan lagi; key yang dihapus tidak bisa kembali.");
              }}>{key.active ? <Pause size={14} /> : <Check size={14} />} {key.active ? "Jeda" : "Lanjutkan"}</button>
              <button type="button" className="yrp-icon-btn danger" title="Hapus key" aria-label={`Hapus key ${key.name}`} onClick={() => askDeleteKey(key)}>
                <Trash2 size={16} />
              </button>
            </div>
            <div className="yrp-key-value">
              <code>{visibleKeys[key.id] ? key.value : maskKey(key.value)}</code>
              <button type="button" className="yrp-icon-btn" title={visibleKeys[key.id] ? "Sembunyikan key" : "Tampilkan key"} aria-label={visibleKeys[key.id] ? "Sembunyikan key" : "Tampilkan key"}
                onClick={() => setVisibleKeys({ ...visibleKeys, [key.id]: !visibleKeys[key.id] })}>
                {visibleKeys[key.id] ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
              <button type="button" className="yrp-icon-btn" title="Salin key" aria-label="Salin key" onClick={() => copyText(key.value, key.id)}>
                {copiedId === key.id ? <Check size={16} /> : <Copy size={16} />}
              </button>
            </div>
            <p className="yrp-key-meta">{key.createdLabel} · key palsu, tidak bisa dipakai nyata</p>
          </article>
        ))}
      </section>
      <section className="yrp-panel" aria-label="Keamanan endpoint">
        <h3>Keamanan endpoint</h3>
        <div className="yrp-row yrp-toggle-row">
          <button type="button" className="yrp-row-label yrp-plain" onClick={() => say("Wajib API key", "Request tanpa key ditolak. Matikan hanya kalau paham risikonya.")}>Wajib API key</button>
          <button type="button" role="switch" aria-checked={store.requireApiKey} aria-label="Wajib API key"
            className={`yrp-switch${store.requireApiKey ? " on" : ""}`}
            onClick={() => { setStore({ ...store, requireApiKey: !store.requireApiKey }); say("Wajib API key", "Request tanpa key ditolak. Matikan hanya kalau paham risikonya."); }}><span /></button>
        </div>
        <div className="yrp-row yrp-toggle-row">
          <button type="button" className="yrp-row-label yrp-plain" onClick={() => say("Login dashboard", "Dashboard minta password sebelum bisa dibuka.")}>Login dashboard</button>
          <button type="button" role="switch" aria-checked={toggles["endpoint:Login dashboard"] ?? true} aria-label="Login dashboard"
            className={`yrp-switch${(toggles["endpoint:Login dashboard"] ?? true) ? " on" : ""}`}
            onClick={() => { setToggles({ ...toggles, "endpoint:Login dashboard": !(toggles["endpoint:Login dashboard"] ?? true) }); say("Login dashboard", "Dashboard minta password sebelum bisa dibuka."); }}><span /></button>
        </div>
      </section>
    </>
  );

  const providersPage = (
    <>
      {store.providers.map((prov) => {
        const provActive = prov.connections.some((c) => c.active);
        return (
          <section key={prov.id} className="yrp-panel" aria-label={prov.name}>
            <div className="yrp-panel-head">
              <h3>{prov.name}</h3>
              <span className={`yrp-tag ${provActive ? "green" : "amber"}`}>{provActive ? "aktif (contoh)" : "nonaktif (contoh)"}</span>
              <span className="yrp-spacer" />
              <button type="button" className="yrp-small-btn" onClick={() => {
                const r = simulateModelTest(store, prov.id);
                if (r.error) { setNotice({ kind: "error", text: r.error }); return; }
                setStore(r.state); setTestResults({ ...testResults, [prov.id]: r.results });
                say("Tes semua model", "Menguji model-model sebuah provider dan merangkum berapa yang jalan. Di preview ini simulasinya lokal — tidak ada request ke provider mana pun.");
              }}>Tes semua model</button>
            </div>
            <p className="yrp-panel-note">{prov.note} · {prov.connections.length} koneksi · model: {prov.models.join(", ")}</p>
            {prov.connections.length === 0 && <p className="yrp-noresult">Belum ada koneksi (contoh). Tambah akun contoh di bawah.</p>}
            {prov.connections.map((conn) => (
              <div key={conn.id} className="yrp-row yrp-toggle-row">
                <button type="button" className="yrp-row-label yrp-plain" onClick={() => say(conn.account, "Akun contoh yang sudah terhubung ke provider contoh ini. Palsu — bukan akun sungguhan, tidak ada kredensial asli.")}>
                  {conn.account}<span className="yrp-row-meta"> · sisa kuota {conn.quotaLeft}% (contoh)</span>
                </button>
                <button type="button" role="switch" aria-checked={conn.active} aria-label={`Koneksi ${conn.account}`}
                  className={`yrp-switch${conn.active ? " on" : ""}`}
                  onClick={() => { setStore(setConnectionActive(store, prov.id, conn.id, !conn.active)); say("Koneksi provider", "Satu provider bisa punya beberapa koneksi; YurRouter merotasi antar koneksi yang aktif."); }}><span /></button>
                <button type="button" className="yrp-icon-btn danger" title="Hapus koneksi" aria-label={`Hapus koneksi ${conn.account}`}
                  onClick={() => setConfirm({
                    title: "Hapus koneksi", danger: true, confirmLabel: "Hapus koneksi",
                    message: `Hapus koneksi "${conn.account}" dari ${prov.name}? (Di preview ini hanya akun contoh yang terhapus.)`,
                    run: () => { setStore(deleteConnection(store, prov.id, conn.id)); ok(`Koneksi ${conn.account} dihapus (contoh).`); },
                  })}><Trash2 size={16} /></button>
              </div>
            ))}
            {testResults[prov.id] && (
              <ul className="yrp-test-results">
                {testResults[prov.id].map((r) => <li key={r.model}><code>{r.model}</code> — {r.label}</li>)}
              </ul>
            )}
            <form className="yrp-inline-form" onSubmit={(e) => {
              e.preventDefault();
              const r = addConnection(store, prov.id, newAccount[prov.id] || "");
              if (r.error) { setNotice({ kind: "error", text: r.error }); return; }
              setStore(r.state); setNewAccount({ ...newAccount, [prov.id]: "" });
              ok(`Akun contoh ${r.connection.account} ditambahkan ke ${prov.name}.`);
              say("Tambah koneksi", "Menambah akun/key lain ke provider yang sama. Di preview ini tidak ada kolom key — jangan pernah menempel key asli di docs; akunnya dibuat palsu otomatis.");
            }}>
              <input value={newAccount[prov.id] || ""} onChange={(e) => setNewAccount({ ...newAccount, [prov.id]: e.target.value })}
                placeholder="Nama akun contoh, mis. akun-kedua" aria-label={`Nama akun contoh untuk ${prov.name}`} />
              <button type="submit" className="yrp-small-btn"><Plus size={14} /> Tambah akun contoh</button>
            </form>
          </section>
        );
      })}
      <section className="yrp-panel" aria-label="Katalog">
        <h3>Katalog (contoh)</h3>
        {store.catalog.map((entry) => {
          const connected = store.providers.some((p) => p.id === entry.id);
          return (
            <div key={entry.id} className="yrp-row">
              <button type="button" className="yrp-row-label yrp-plain" onClick={() => say(entry.name, "Menghubungkan provider baru lewat OAuth, API key, atau cookie — tergantung providernya. Di preview ini provider katalognya contoh palsu.")}>
                {entry.name}<span className="yrp-row-meta"> · {entry.note}</span>
              </button>
              {connected
                ? <span className="yrp-tag green">sudah terhubung</span>
                : <button type="button" className="yrp-small-btn" onClick={() => {
                    const r = connectCatalogProvider(store, entry.id);
                    if (r.error) { setNotice({ kind: "error", text: r.error }); return; }
                    setStore(r.state); ok(`${entry.name} terhubung (contoh, akun palsu dibuat otomatis).`);
                  }}>Hubungkan (contoh)</button>}
            </div>
          );
        })}
      </section>
    </>
  );

  const combosPage = (
    <>
      {store.combos.map((combo) => (
        <section key={combo.id} className="yrp-panel" aria-label={`Combo ${combo.name}`}>
          <div className="yrp-panel-head">
            <h3>Combo: {combo.name}</h3>
            <span className="yrp-spacer" />
            <button type="button" className="yrp-icon-btn danger" title="Hapus combo" aria-label={`Hapus combo ${combo.name}`}
              onClick={() => setConfirm({
                title: "Hapus combo", danger: true, confirmLabel: "Hapus combo",
                message: `Hapus combo "${combo.name}"? Tool yang memanggil nama ini akan berhenti bekerja. (Di preview ini hanya combo contoh yang terhapus.)`,
                run: () => { setStore(deleteCombo(store, combo.id)); ok(`Combo "${combo.name}" dihapus (contoh).`); },
              })}><Trash2 size={16} /></button>
          </div>
          <p className="yrp-panel-note">Model dalam combo (urutan = urutan coba pada fallback): {combo.models.map((m, i) => `${i + 1} · ${m}`).join("  ")}</p>
          <div className="yrp-strategies" role="radiogroup" aria-label={`Strategi combo ${combo.name}`}>
            {COMBO_STRATEGIES.map(([value, label, meaning]) => (
              <button type="button" key={value} role="radio" aria-checked={combo.strategy === value}
                className={`yrp-strategy${combo.strategy === value ? " on" : ""}`}
                onClick={() => { setStore(setComboStrategy(store, combo.id, value)); setStrategy(value); say(label, meaning); }}>{label}</button>
            ))}
          </div>
        </section>
      ))}
      <section className="yrp-panel" aria-label="Buat combo contoh">
        <h3>Buat combo contoh</h3>
        <form className="yrp-combo-form" onSubmit={(e) => {
          e.preventDefault();
          const picked = modelsAvail.filter((m) => comboModels[m]);
          const r = createCombo(store, comboName, comboStrategy, picked);
          if (r.error) { setComboError(r.error); return; }
          setStore(r.state); setComboName(""); setComboModels({}); setComboError("");
          ok(`Combo "${r.combo.name}" dibuat (contoh). Coba panggil namanya di menu Chat.`);
          say("Combo", MENU_MEANING.combos);
        }}>
          <input value={comboName} onChange={(e) => setComboName(e.target.value)} placeholder="Nama combo, mis. kerja-cepat" aria-label="Nama combo" />
          <div className="yrp-strategies" role="radiogroup" aria-label="Strategi combo baru">
            {COMBO_STRATEGIES.map(([value, label, meaning]) => (
              <button type="button" key={value} role="radio" aria-checked={comboStrategy === value}
                className={`yrp-strategy${comboStrategy === value ? " on" : ""}`}
                onClick={() => { setComboStrategy(value); say(label, meaning); }}>{label}</button>
            ))}
          </div>
          <div className="yrp-model-pick" aria-label="Pilih model contoh">
            {modelsAvail.length === 0 && <p className="yrp-noresult">Tidak ada model contoh tersedia — aktifkan koneksi provider dulu di menu Providers.</p>}
            {modelsAvail.map((m) => (
              <label key={m} className="yrp-model-chip">
                <input type="checkbox" checked={!!comboModels[m]} onChange={(e) => setComboModels({ ...comboModels, [m]: e.target.checked })} /> {m}
              </label>
            ))}
          </div>
          {comboError && <p className="yrp-dialog-error" role="alert">{comboError}</p>}
          <button type="submit" className="yrp-primary-btn"><Plus size={15} /> Buat combo</button>
        </form>
        {[["Capacity adapter", "Adapter kapasitas: model pengganti saat konteks/kapasitas model utama tidak cukup."],
          ["Vision Adapter", "Bagian combo untuk request bergambar: gambar dialihkan ke model yang bisa melihat."]].map(([label, meaning]) => (
          <button type="button" key={label} className="yrp-row" onClick={() => say(label, meaning)}>
            <span className="yrp-row-label">{label}</span>
          </button>
        ))}
      </section>
    </>
  );

  const sidebar = (
    <aside className={`yrp-sidebar${compact ? " compact" : ""}`} aria-label="Sidebar preview dashboard">
      <div className="yrp-brand">
        <span className="yrp-logo"><img src="/logo-y.svg" alt="" width="26" height="26" /></span>
        {!compact && <span className="yrp-brand-text"><span className="yrp-brand-name">YurRouter</span><span className="yrp-version">v1.6.0</span></span>}
      </div>
      {!compact && (
        <div className="yrp-search"><Search size={16} />
          <input type="search" placeholder="Cari menu" aria-label="Cari menu" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
      )}
      <nav className="yrp-nav" aria-label="Menu utama">
        {groups.map((g) => (
          <div key={g.id}>
            {g.label && (compact
              ? <div className="yrp-divider" aria-hidden="true" />
              : <button type="button" className="yrp-group-head" aria-expanded={searching || !!openGroups[g.id]}
                  onClick={() => setOpenGroups({ ...openGroups, [g.id]: !openGroups[g.id] })}>
                  <span>{g.label}</span><span className="yrp-count">{g.items.length}</span>
                  <span className={`yrp-chev${searching || openGroups[g.id] ? " open" : ""}`}><ExpandMore size={16} /></span>
                </button>)}
            {(compact || !g.label || searching || openGroups[g.id]) && (
              <ul className="yrp-nav-list">
                {g.items.map(([id, label, Icon, color]) => (
                  <li key={id}>
                    <button type="button" title={compact ? label : undefined} aria-current={active === id ? "page" : undefined}
                      className={`yrp-nav-row${active === id ? " active" : ""}`}
                      style={active === id ? { background: soft(color) } : undefined}
                      onClick={() => pick(id, label)}>
                      <span className="yrp-chip" style={active === id ? { background: color, color: "#fff" } : { background: soft(color), color }}>
                        <Icon size={17} />
                      </span>
                      {!compact && <><span className="yrp-nav-label">{label}</span>{id !== "media-providers" && <span className="yrp-badge">v2</span>}</>}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ))}
        {searching && groups.length === 0 && <p className="yrp-noresult">Menu tidak ditemukan.</p>}
      </nav>
      <div className="yrp-side-foot">
        <button type="button" className="yrp-foot-btn" aria-pressed={compact} onClick={() => { setCompact(!compact); say(compact ? "Mode lebar" : "Mode rapat", "Sidebar menyempit jadi ikon saja, atau kembali lebar dengan label menu."); }}>
          {compact ? <LeftPanelOpen size={19} /> : <LeftPanelClose size={19} />}{!compact && <span>{compact ? "Mode lebar" : "Mode rapat"}</span>}
        </button>
        <button type="button" className="yrp-foot-btn" onClick={() => say("Dashboard lama", "Kembali ke dashboard lama (legacy). Halaman yang belum pindah ke v2 tetap dibuka dari sana.")}>
          <ArrowBack size={18} />{!compact && <span>Dashboard lama</span>}
        </button>
        {!compact && (
          <div className="yrp-mascot">
            <img src="/mascot.png" alt="Maskot YurRouter" width="40" height="40" />
            <div><p className="yrp-mascot-name">YurRouter</p>
            <p className="yrp-status"><span className="yrp-dot online" />Server jalan (contoh)</p></div>
          </div>
        )}
      </div>
    </aside>
  );

  return (
    <div className="yrp-wrap">
      <div className="yrp-banner">
        <p>
          <strong>Preview yang bisa dicoba — bukan router beneran.</strong> Tampilan meniru dashboard YurRouter 1.6.0
          dan fiturnya bisa dipakai secara lokal: buat/hapus API key, provider contoh yang sudah aktif dan sudah
          ada akunnya, buat combo, chat. Semuanya palsu (key/akun berlabel contoh), tidak ada request ke provider
          mana pun, dan tidak tersimpan di mana pun. Klik menu/fitur/pilihan: pengertiannya muncul di bawah preview.
        </p>
        <button type="button" className="yrp-reset-btn" onClick={resetContoh}>Reset contoh</button>
      </div>
      <div className={`yrp-shell${dark ? " dark" : ""}`}>
        <div className="yrp-side-desktop">{sidebar}</div>
        {drawer && <button type="button" className="yrp-scrim" aria-label="Tutup menu" onClick={() => setDrawer(false)} />}
        <div className={`yrp-side-mobile${drawer ? " open" : ""}`} aria-hidden={!drawer}>{sidebar}</div>
        <div className="yrp-main-col">
          <header className="yrp-topbar">
            <button type="button" className="yrp-icon-btn yrp-menu-btn" aria-label="Buka menu" aria-expanded={drawer} onClick={() => setDrawer(true)}><Menu size={20} /></button>
            <img src="/logo-y.svg" alt="" width="22" height="22" />
            <span className="yrp-top-title">YurRouter</span>
            <span className="yrp-spacer" />
            <button type="button" className="yrp-legacy" onClick={() => say("Dashboard lama", "Kembali ke dashboard lama (legacy).")}><ArrowBack size={16} /><span>Dashboard lama</span></button>
            <button type="button" className="yrp-icon-btn" aria-label="Notifikasi" onClick={() => say("Notifikasi", "Kabar kejadian penting, mis. ringkasan tes semua model atau kuota hampir habis.")}><Notifications size={19} /></button>
            <button type="button" className="yrp-icon-btn" aria-label={dark ? "Mode terang" : "Mode gelap"} onClick={() => { setDark(!dark); say(dark ? "Mode terang" : "Mode gelap", "Tema dashboard terang/gelap."); }}>
              {dark ? <LightMode size={19} /> : <DarkMode size={19} />}
            </button>
          </header>
          <main className="yrp-content" tabIndex={0} aria-label={`Halaman contoh ${page.title}`}>
            <h2 className="yrp-h1">{page.title}</h2>
            <p className="yrp-sub">{page.sub}</p>
            {notice && (
              <div className={`yrp-notice ${notice.kind}`} role="status">
                <span>{notice.text}</span>
                <button type="button" className="yrp-icon-btn" aria-label="Tutup pemberitahuan" onClick={() => setNotice(null)}>×</button>
              </div>
            )}
            <div className="yrp-stats">
              {pageStats.map(([k, v]) => (
                <button type="button" key={k} className="yrp-stat" onClick={() => say(k, `Angka contoh untuk “${k}” di halaman ${page.title}. Di dashboard beneran angka ini dari pemakaianmu sendiri.`)}>
                  <span className="yrp-stat-k">{k}</span><span className="yrp-stat-v">{v}</span>
                </button>
              ))}
            </div>
            {active === "endpoint" && endpointPage}
            {active === "providers" && providersPage}
            {active === "combos" && combosPage}
            {page.sections.map((s) => (
              <section key={s.h} className="yrp-panel" aria-label={s.h}>
                <h3>{s.h}</h3>
                {s.strategies && (
                  <div className="yrp-strategies" role="radiogroup" aria-label="Strategi combo">
                    {COMBO_STRATEGIES.map(([value, label, meaning]) => (
                      <button type="button" key={value} role="radio" aria-checked={strategy === value}
                        className={`yrp-strategy${strategy === value ? " on" : ""}`}
                        onClick={() => { setStrategy(value); say(label, meaning); }}>{label}</button>
                    ))}
                  </div>
                )}
                {s.rows && s.rows.map(([label, meta, meaning]) => (
                  <button type="button" key={label} className="yrp-row" onClick={() => say(label, meaning)}>
                    <span className="yrp-row-label">{label}</span>{meta && <span className="yrp-row-meta">{meta}</span>}
                  </button>
                ))}
                {s.toggles && s.toggles.map(([label, def, meaning]) => {
                  const key = `${active}:${label}`; const on = key in toggles ? toggles[key] : def;
                  return (
                    <div key={label} className="yrp-row yrp-toggle-row">
                      <button type="button" className="yrp-row-label yrp-plain" onClick={() => say(label, meaning)}>{label}</button>
                      <button type="button" role="switch" aria-checked={on} aria-label={label}
                        className={`yrp-switch${on ? " on" : ""}`}
                        onClick={() => { setToggles({ ...toggles, [key]: !on }); say(label, meaning); }}><span /></button>
                    </div>
                  );
                })}
                {s.table && (
                  <div className="yrp-table-wrap"><table className="yrp-table">
                    <thead><tr>{s.table[0].map((c) => <th key={c}>{c}</th>)}</tr></thead>
                    <tbody>{s.table.slice(1).map((r, i) => (
                      <tr key={i} onClick={() => say(r[0] === String(i + 1) ? r[1] : r[0], `Baris contoh di “${s.h}”. Klik baris lain untuk pengertian tiap entri.`)}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>
                    ))}</tbody>
                  </table></div>
                )}
                {s.bars && <div className="yrp-bars" aria-hidden="true">{s.bars.map((v, i) => <span key={i} style={{ height: `${v}%` }} />)}</div>}
                {s.code && <pre className="yrp-code">{s.code}</pre>}
                {s.chat && (
                  <div className="yrp-chat">
                    <label className="yrp-chat-model">Model/combo contoh{" "}
                      <select value={chatModel} onChange={(e) => setChatModel(e.target.value)} aria-label="Model atau combo contoh">
                        {store.combos.map((c) => <option key={c.id} value={c.name}>{c.name} (combo)</option>)}
                        {modelsAvail.map((m) => <option key={m} value={m}>{m}</option>)}
                      </select>
                    </label>
                    {chatMsgs.map(([who, text], i) => <p key={i} className={who === "kamu" ? "me" : "ai"}><strong>{who}:</strong> {text}</p>)}
                    <div className="yrp-chat-in">
                      <input value={chatInput} onChange={(e) => setChatInput(e.target.value)} placeholder="Tulis pesan contoh…"
                        aria-label="Pesan contoh" onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.nextSibling.click(); }} />
                      <button type="button" onClick={() => {
                        if (!chatInput.trim()) return;
                        setChatMsgs([...chatMsgs, ["kamu", chatInput.trim()], [chatModel, `Ini balasan contoh dari “${chatModel}” di preview — tidak ada model yang dipanggil.`]]);
                        setStore({ ...store, chatCount: store.chatCount + 1 });
                        setChatInput(""); say("Chat", MENU_MEANING.chat);
                      }}>Kirim</button>
                    </div>
                  </div>
                )}
              </section>
            ))}
          </main>
        </div>
        {showCreateKey && (
          <div className="yrp-backdrop" role="presentation" onClick={(e) => e.target === e.currentTarget && setShowCreateKey(false)}>
            <form className="yrp-dialog" aria-label="Buat API Key" onSubmit={submitCreateKey}>
              <h2>Buat API Key</h2>
              <label className="yrp-field-label" htmlFor="yrp-new-key-name">Nama key</label>
              <input id="yrp-new-key-name" className="yrp-field-input" type="text" placeholder="mis. Key Produksi"
                value={newKeyName} onChange={(e) => setNewKeyName(e.target.value)} autoFocus />
              {createKeyError && <p className="yrp-dialog-error" role="alert">{createKeyError}</p>}
              <p className="yrp-dialog-note">Di preview ini key yang dibuat palsu berlabel contoh dan hanya hidup di halaman ini.</p>
              <div className="yrp-dialog-actions">
                <button type="button" className="yrp-ghost-btn" onClick={() => setShowCreateKey(false)}>Batal</button>
                <button type="submit" className="yrp-primary-btn" disabled={!newKeyName.trim()}>Buat key</button>
              </div>
            </form>
          </div>
        )}
        {createdKey && (
          <div className="yrp-backdrop" role="presentation" onClick={(e) => e.target === e.currentTarget && setCreatedKey(null)}>
            <div className="yrp-dialog" role="dialog" aria-modal="true" aria-label="API Key Dibuat">
              <h2>API Key Dibuat</h2>
              <p className="yrp-dialog-desc">
                Key "{createdKey.name}" sudah aktif (contoh). Simpan di tempat aman — kamu bisa
                melihat atau menyalinnya lagi nanti dari daftar API Keys. Key ini palsu dan
                tidak bisa dipakai ke router/provider mana pun.
              </p>
              <div className="yrp-created-row">
                <code>{createdKey.value}</code>
                <button type="button" className="yrp-small-btn" onClick={() => copyText(createdKey.value, "created")}>
                  {copiedId === "created" ? <Check size={14} /> : <Copy size={14} />} {copiedId === "created" ? "Tersalin" : "Salin"}
                </button>
              </div>
              <div className="yrp-dialog-actions">
                <button type="button" className="yrp-primary-btn" autoFocus onClick={() => setCreatedKey(null)}>Selesai</button>
              </div>
            </div>
          </div>
        )}
        {confirm && (
          <div className="yrp-backdrop" role="presentation" onClick={(e) => e.target === e.currentTarget && setConfirm(null)}>
            <div className="yrp-dialog" role="alertdialog" aria-modal="true" aria-label={confirm.title}>
              <h2>{confirm.title}</h2>
              <p className="yrp-dialog-desc yrp-preline">{confirm.message}</p>
              <div className="yrp-dialog-actions">
                <button type="button" className="yrp-ghost-btn" autoFocus onClick={() => setConfirm(null)}>Batal</button>
                <button type="button" className={confirm.danger ? "yrp-danger-btn" : "yrp-primary-btn"}
                  onClick={() => { confirm.run(); setConfirm(null); }}>{confirm.confirmLabel}</button>
              </div>
            </div>
          </div>
        )}
      </div>
      <div className="yrp-explain" aria-live="polite">
        <p className="yrp-explain-k">Pengertian</p>
        <h3>{explain.title}</h3>
        <p>{explain.text}</p>
      </div>
    </div>
  );
}
