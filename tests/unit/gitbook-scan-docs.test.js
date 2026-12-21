/**
 * D2 Scan docs: paritas EN/ID, nav, heading, fakta kode, anti-klaim, link.
 * Pola gitbook-persona-docs. File ID hilang jatuh ke EN diam-diam, jadi
 * paritas slug rekursif wajib.
 */
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (p) => readFileSync(join(ROOT, p), "utf-8");
const exists = (p) => existsSync(join(ROOT, p));

const EN_H2 = [
  "What Scan does",
  "Before you begin: cost and choices",
  "Run a scan",
  "Read the verdict and score",
  "What the full scan tests",
  "Quarantine and routing enforcement",
  "Scheduled scans and sampling",
  "Health, notifications, latency, and references",
  "Pin, lock, and capacity errors",
  "Scan API reference",
  "Troubleshooting and safety",
];
const ID_H2 = [
  "Fungsi Scan",
  "Sebelum mulai: biaya dan pilihan",
  "Jalankan scan",
  "Baca verdict dan skor",
  "Isi Tes Komplek",
  "Karantina dan penegakan routing",
  "Scan berkala dan sampling",
  "Kesehatan, notifikasi, latensi, dan referensi",
  "Pin akun, lock, dan error kapasitas",
  "Referensi API Scan",
  "Pemecahan masalah dan Hati-hati",
];

function slugs(lang) {
  const base = join(ROOT, "gitbook/content", lang);
  const out = [];
  const walk = (dir, rel = "") => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full, join(rel, name));
      else if (name.endsWith(".md")) out.push(join(rel, name));
    }
  };
  walk(base);
  return out.sort();
}
const headings = (md, level) =>
  [...md.matchAll(new RegExp(`^${"#".repeat(level)} (.+)$`, "gm"))].map((m) => m[1].trim());
const links = (md) => [...md.matchAll(/\]\(([^)]+)\)/g)].map((m) => m[1]);
const docs = () => [
  read("gitbook/content/en/dashboard/scan.md"),
  read("gitbook/content/id/dashboard/scan.md"),
];

describe("D2 scan docs parity + nav", () => {
  it("file scan EN dan ID ada; slug EN = ID rekursif", () => {
    expect(exists("gitbook/content/en/dashboard/scan.md")).toBe(true);
    expect(exists("gitbook/content/id/dashboard/scan.md")).toBe(true);
    expect(slugs("id")).toEqual(slugs("en"));
  });
  it("nav tepat satu dashboard/scan di dashboardUtilitas antara Chat dan Radar", () => {
    const cfg = read("gitbook/constants/docsConfig.js");
    const navSlugs = [...cfg.matchAll(/slug:\s*"([^"]*)"/g)].map((m) => m[1]);
    expect(navSlugs.filter((s) => s === "dashboard/scan")).toHaveLength(1);
    expect(cfg).toContain('{ key: "Scan", slug: "dashboard/scan" }');
    const chat = cfg.indexOf('"dashboard/chat"');
    const scan = cfg.indexOf('"dashboard/scan"');
    const radar = cfg.indexOf('"dashboard/radar"');
    expect(chat).toBeGreaterThan(cfg.indexOf('"dashboardUtilitas"'));
    expect(scan).toBeGreaterThan(chat);
    expect(radar).toBeGreaterThan(scan);
    for (const slug of navSlugs.filter((s) => s.startsWith("dashboard/"))) {
      expect(exists(`gitbook/content/en/${slug}.md`), `en ${slug}`).toBe(true);
      expect(exists(`gitbook/content/id/${slug}.md`), `id ${slug}`).toBe(true);
    }
  });
  it("H1 Scan + tepat 11 H2 persis daftar dua bahasa", () => {
    const [en, id] = docs();
    expect(headings(en, 1)).toEqual(["Scan"]);
    expect(headings(id, 1)).toEqual(["Scan"]);
    expect(headings(en, 2)).toEqual(EN_H2);
    expect(headings(id, 2)).toEqual(ID_H2);
  });
  it("tes terdaftar di allowlist ci.yml", () => {
    expect(read(".github/workflows/ci.yml")).toContain("unit/gitbook-scan-docs.test.js");
  });
});

describe("D2 scan docs fakta kode", () => {
  it("label UI asli bold + badge muncul di dua bahasa", () => {
    const labels = [
      "**Cek Liveness (1 token)**", "**Tes Masking**", "**Scan Onboarding**",
      "**Provider**", "**Akun**", "**Model**",
      "**Model yang diklaim (untuk tes masking)**", "**Lanjutan (opsional)**",
      "**Relay Probe**", "**LOLOS RINGAN — BELUM TERVERIFIKASI**",
      "ASLI", "CURIGA", "PALSU",
    ];
    for (const md of docs()) for (const l of labels) expect(md, l).toContain(l);
  });
  it("biaya, verdict, bobot, eskalasi terkunci dua bahasa", () => {
    const [en, id] = docs();
    for (const md of [en, id]) {
      expect(md).toMatch(/\b200\b/);
      expect(md).toMatch(/\b80\b/);
      expect(md).toMatch(/\b50\b/);
      expect(md).toMatch(/\b79\b/);
      for (const t of [
        "≥80", "50-79", "<50",
        "kemampuan 30 · tokenizer 20 · identitas 10 · bocoran prompt 10 · cutoff 15 · refusal 10 · konsistensi 10 · bahasa 10 · latensi 5",
        "likelihood-ratio", "provisional", "renormalisasi",
        "lolos-ringan", "belum-terverifikasi",
        "asli ≈ palsu > curiga > lolos-ringan > belum-terverifikasi",
        "346.0", "3.46", "yakin",
      ]) expect(md, t).toContain(t);
    }
    expect(en).toContain("2,000–2,500");
    expect(id).toContain("2.000–2.500");
    expect(en).toContain("9 tests");
    expect(id).toContain("9 tes");
    expect(en).toContain("never returns ASLI");
    expect(id).toContain("tidak pernah memberi ASLI");
    expect(en).toContain("the light scan escalates to the full scan under one lock");
    expect(id).toContain("scan ringan naik ke Tes Komplek dalam satu lock");
    expect(en).toContain("`yakin` is not `ya`");
    expect(id).toContain("`yakin` bukan `ya`");
  });
  it("P2 rentang skor: PALSU >=2 tes kuat gagal di skor berapa pun, CURIGA bisa <50", () => {
    const [en, id] = docs();
    expect(en).toContain("PALSU is not limited to <50");
    expect(en).toContain("PALSU at any score, including 50-79");
    expect(en).toContain("CURIGA can also occur below <50");
    expect(en).not.toContain("PALSU below <50");
    expect(id).toContain("PALSU tidak terbatas di bawah <50");
    expect(id).toContain("PALSU pada skor berapa pun, termasuk 50-79");
    expect(id).toContain("CURIGA juga bisa terjadi di bawah <50");
    expect(id).not.toContain("PALSU di bawah <50");
  });
  it("residual 409: pin inactive 400 preflight; 409 hanya scanAlreadyRunning/pinnedConnectionUnavailable, pemicu pin lengkap, nol excluded", () => {
    const [en, id] = docs();
    expect(en).toContain("a missing or inactive pinned account is rejected in preflight with 400 invalidConnectionId");
    expect(en).toContain("409 pinnedConnectionUnavailable means the pinned account is not eligible for that model right now, with zero rotation to another account");
    for (const t of ["disabledModels", "enabledModels", "model-lock cooldown (modelLock)",
      "permanent quarantine until the connection config changes (not the masking quarantine",
      "no-auth provider with no real account to pin",
      "Antigravity's cached quota for the model is 0% until its reset time",
      "the next probe gets 409 pinnedConnectionUnavailable and the whole scan aborts with zero rotation",
      "deactivated or deleted after preflight",
      "An upstream 409 on its own is just a failed probe, not a scan 409",
      "invalidConnectionId, invalidScanTarget, scanAlreadyRunning, pinnedConnectionUnavailable, scanCapacityExceeded, and scanTargetUnresolved",
      "HTTP 400 for a bad request, 409 with only the two codes scanAlreadyRunning and pinnedConnectionUnavailable, 429 for capacity (with Retry-After: 60), and 503",
      "wait for the running scan, the model-lock cooldown, or the Antigravity quota reset",
    ]) expect(en, t).toContain(t);
    expect(en).not.toContain("excluded");
    expect(en).not.toContain("is only for an excluded");
    expect(id).toContain("akun terpin yang tidak ada atau tidak aktif ditolak di preflight dengan 400 invalidConnectionId");
    expect(id).toContain("409 pinnedConnectionUnavailable berarti akun terpin sedang tidak eligible untuk model itu, dengan nol rotasi ke akun lain");
    for (const t of ["disabledModels", "enabledModels", "model-lock cooldown (modelLock)",
      "karantina permanen sampai config koneksi berubah (bukan karantina masking",
      "provider no-auth tanpa akun nyata untuk dipin",
      "kuota Antigravity ter-cache untuk model itu 0% sampai waktu resetnya",
      "probe berikutnya kena 409 pinnedConnectionUnavailable dan seluruh scan abort dengan nol rotasi",
      "dinonaktifkan atau dihapus sesudah preflight",
      "409 dari upstream sendirian hanya probe gagal, bukan 409 scan",
      "invalidConnectionId, invalidScanTarget, scanAlreadyRunning, pinnedConnectionUnavailable, scanCapacityExceeded, dan scanTargetUnresolved",
      "HTTP 400 untuk request buruk, 409 hanya dengan dua kode scanAlreadyRunning dan pinnedConnectionUnavailable, 429 untuk kapasitas (dengan Retry-After: 60), dan 503",
      "tunggu scan yang berjalan, cooldown model-lock, atau reset kuota Antigravity",
    ]) expect(id, t).toContain(t);
    expect(id).not.toContain("excluded");
    expect(id).not.toContain("hanya untuk pin yang excluded");
  });
  it("P3-2 eskalasi light tanpa PALSU; label v2 beda dikualifikasi", () => {
    const [en, id] = docs();
    for (const md of [en, id]) {
      expect(md).toContain("**Tes Masking (ringan → komplek bila curiga)**");
      expect(md).toContain("**Model yang diklaim (tes masking)**");
    }
    expect(en).toContain("the light scan never returns PALSU, so PALSU is not an escalation trigger");
    expect(en).toContain("**Cek Liveness** (without \"(1 token)\")");
    expect(en).toContain("**Model yang diklaim (tes masking)** (without \"untuk\")");
    expect(en).not.toContain("CURIGA, PALSU, or thin");
    expect(en).not.toContain("the same three scan buttons");
    expect(id).toContain("scan ringan tidak pernah memberi PALSU, jadi PALSU bukan pemicu eskalasi");
    expect(id).toContain("**Cek Liveness** (tanpa \"(1 token)\")");
    expect(id).toContain("**Model yang diklaim (tes masking)** (tanpa \"untuk\")");
    expect(id).not.toContain("CURIGA, PALSU, atau bukti");
    expect(id).not.toContain("tiga tombol scan yang sama");
  });
  it("P3-4 kualifikasi scheduler default config, healthPruned, CURIGA hanya ladder", () => {
    const [en, id] = docs();
    for (const md of [en, id])
      for (const t of ["healthPruned", "scanLightIntervalDays", "scanFullIntervalDays"])
        expect(md, t).toContain(t);
    expect(en).toContain("every 30 days by default (config scanLightIntervalDays/scanFullIntervalDays)");
    expect(en).toContain("a CURIGA model is deprioritised only in the smart-routing ladder, not blocked; an explicit combo keeps its order unchanged");
    expect(en).not.toContain("deprioritised rather than blocked");
    expect(id).toContain("tiap 30 hari secara default (config scanLightIntervalDays/scanFullIntervalDays)");
    expect(id).toContain("model CURIGA turun prioritas hanya di ladder smart-routing, bukan diblokir; combo eksplisit urutannya tidak diubah");
    expect(id).not.toContain("turun prioritas, bukan diblokir");
  });
  it("karantina, routing, scheduler, sampling, cross-provider, referensi", () => {
    const [en, id] = docs();
    for (const md of [en, id])
      for (const t of [
        "allowMaskedDirect", "model_masking_quarantine", "403",
        "samplingEnabled", "samplingRate", "released-owner",
      ]) expect(md, t).toContain(t);
    expect(en).toContain("every 7 days");
    expect(en).toContain("every 30 days");
    expect(en).toContain("at most 5");
    expect(id).toContain("tiap 7 hari");
    expect(id).toContain("tiap 30 hari");
    expect(id).toContain("maks 5");
    expect(en).toContain("0.5");
    expect(en).toContain("0.25");
    expect(id).toContain("0,5");
    expect(id).toContain("0,25");
    expect(en).toMatch(/default `?false`?/);
    expect(id).toMatch(/default `?false`?/);
  });
  it("pin, lock, kapasitas, API internal terkunci", () => {
    const [en, id] = docs();
    for (const md of [en, id])
      for (const t of [
        "pinnedConnectionUnavailable", "scanAlreadyRunning",
        "scanCapacityExceeded", "Retry-After", "400", "409", "429", "503",
        "results", "health", "quarantine", "schedules", "latency",
        "references", "masking", "sampling",
        "liveness", "light", "full", "onboarding", "release-quarantine",
        "cross-provider", "save-reference", "compare-reference",
        "schedule-run", "schedule-run-now", "schedule-seed", "schedule-toggle",
        "/api/yur/scan", "/v2/scan",
      ]) expect(md, t).toContain(t);
    expect(en).toContain("global cap of 2");
    expect(id).toContain("batas global 2");
    expect(en).toContain("Retry-After: 60");
    expect(id).toContain("Retry-After: 60");
    expect(en).toContain("has no **Akun** picker and no **Relay Probe**");
    expect(id).toContain("tanpa picker **Akun** dan tanpa **Relay Probe**");
    expect(en).toContain("not a public API");
    expect(id).toContain("bukan API publik");
  });
  it("Careful EN + Hati-hati ID ada", () => {
    const [en, id] = docs();
    expect(en).toContain("Careful");
    expect(id).toContain("Hati-hati");
  });
  it("anti-klaim terlarang nol di dua bahasa", () => {
    const [en, id] = docs();
    const scrub = (md) =>
      md.replace(/never claims 100%/g, "").replace(/tidak pernah klaim 100%/g, "")
        .replace(/not a public API/g, "").replace(/bukan API publik/g, "");
    for (const md of [scrub(en), scrub(id)]) {
      expect(md).not.toContain("100%");
      expect(md).not.toMatch(/public API|API publik/i);
      expect(md).not.toMatch(/10 tests|10 tes/);
      expect(md).not.toMatch(/exactly 200|tepat 200|persis 200/i);
      expect(md).not.toMatch(/cross-process|antar-proses/i);
      expect(md).not.toMatch(/all routes|semua jalur|all media|semua media/i);
      expect(md).not.toMatch(/exactly on time|tepat waktu/i);
      expect(md).not.toMatch(/sampling is free|sampling gratis|sampling tanpa biaya/i);
      expect(md).not.toMatch(/100%\s*(accurate|akurat)/i);
    }
  });
  it("link internal ../x/ saja, sama EN/ID, nol .md mentah", () => {
    const [en, id] = docs();
    expect(links(en)).toEqual(links(id));
    expect(links(en).length).toBeGreaterThan(0);
    const cfg = read("gitbook/constants/docsConfig.js");
    const navSet = new Set(
      [...cfg.matchAll(/slug:\s*"([^"]*)"/g)].map((m) => m[1]));
    for (const target of links(en)) {
      expect(target, target).toMatch(/^\.\.\/[a-z-]+\/$/);
      expect(target).not.toMatch(/\.md($|#)/);
      const slug = target.replace("../", "").replace(/\/$/, "");
      expect(exists(`gitbook/content/en/dashboard/${slug}.md`), slug).toBe(true);
      expect(exists(`gitbook/content/id/dashboard/${slug}.md`), slug).toBe(true);
      expect(navSet.has(`dashboard/${slug}`), `nav dashboard/${slug}`).toBe(true);
    }
  });
});
