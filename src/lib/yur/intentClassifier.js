// YurRouter Fase C (item 25) — intent classifier berbasis aturan.
//
// Menebak MAKSUD request dari teks prompt (BUKAN dari skor — jangan
// duplikasi scorer.js) SEBELUM classifySmartRequest memilih tingkat.
// Hasilnya menyesuaikan skor/tingkat: coding/reasoning naik (butuh model
// lebih kuat), sapaan/ucapan terima kasih dikunci di tingkat ringan.
// Aturan dulu (regex + keyword, Indonesia + Inggris); murah, instan,
// tanpa panggilan model. Bila tidak ada aturan yang cocok → "general"
// (tanpa efek). Dijalankan hanya bila routingVariantsEnabled +
// intentClassifierEnabled (keduanya default mati).
//
// @returns {{intent, confidence, scoreDelta, tierFloor|null, tierCap|null, matched: string[], reasons: string[]}}

const RULES = [
  {
    intent: "coding",
    scoreDelta: 20,
    tierFloor: "medium",
    tierCap: null,
    patterns: [
      { re: /```/, label: "blok kode ```" },
      { re: /\b(function|const|let|var|class|def|import|return)\b/, label: "kata kunci kode" },
      { re: /\b(debug|refactor|stack trace|compile|regex)\b/i, label: "istilah pemrograman" },
      { re: /tulis kode|buatkan (fungsi|kode|program|aplikasi|script)|perbaiki bug|tulis program/i, label: "minta kode" },
      { re: /\.(js|ts|py|java|go|rs|php|rb|cpp|c|html|css|sql)\b/i, label: "ekstensi file kode" },
      { re: /\bSQL\b|\bAPI\b.{0,20}\bendpoint\b/i, label: "SQL/API" },
    ],
  },
  {
    intent: "reasoning",
    scoreDelta: 15,
    tierFloor: "medium",
    tierCap: null,
    patterns: [
      { re: /analisis mendalam|buktikan|pembuktian|penalaran/i, label: "minta analisis/bukti" },
      { re: /\b(hitung|rumus|integral|persamaan|turunan|probabilitas|statistik)\b/i, label: "istilah matematika" },
      { re: /bandingkan|evaluasi|pro kontra|kelebihan dan kekurangan/i, label: "minta perbandingan" },
      { re: /\b(why|how)\b.{0,40}\b(works|happen)\b/i, label: "pertanyaan penalaran" },
    ],
  },
  {
    intent: "creative",
    scoreDelta: 5,
    tierFloor: null,
    tierCap: null,
    patterns: [
      { re: /tuliskan (cerita|puisi|sajak|naskah|dongeng|lirik)/i, label: "minta karya tulis" },
      { re: /\b(cerita|puisi|sajak|naskah|dongeng|pantun|cerpen)\b/i, label: "istilah kreatif" },
      { re: /buatkan (cerita|puisi|nama|ide|slogan)/i, label: "minta dibuatkan" },
    ],
  },
  {
    intent: "translation",
    scoreDelta: 0,
    tierFloor: null,
    tierCap: null,
    patterns: [
      { re: /terjemahkan|translate|artikan|alih bahasa/i, label: "minta terjemahan" },
      { re: /\bbahasa (inggris|indonesia|jepang|korea|arab)\b/i, label: "nama bahasa" },
    ],
  },
  {
    intent: "qa",
    scoreDelta: 0,
    tierFloor: null,
    tierCap: null,
    patterns: [
      { re: /^(apa itu|siapa|kapan|di mana|dimana|mengapa|kenapa|bagaimana cara|jelaskan|apa arti)/i, label: "kata tanya" },
      { re: /\b(what is|who is|when did|where is|how to|explain)\b/i, label: "question words" },
    ],
  },
];

const SIMPLE_RE = /^(halo|hai|hi|hello|selamat (pagi|siang|sore|malam)|apa kabar|terima kasih|thanks|thank you|makasih|oke|ok|sip|baik|iya|ya)[!.?,\s]*$/i;

export function classifyIntent(text = "") {
  const t = String(text || "");
  const trimmed = t.trim();
  // Sapaan / ucapan singkat → simple (dikunci ringan). Cek dulu supaya
  // "halo, buatkan fungsi..." tidak salah dikunci (ada koma + lanjutan).
  if (trimmed.length <= 40 && SIMPLE_RE.test(trimmed)) {
    return {
      intent: "simple", confidence: 0.95, scoreDelta: -15,
      tierFloor: null, tierCap: "light", matched: ["sapaan/ucapan singkat"],
      reasons: ["intent: simple (sapaan/ucapan singkat) → skor −15, dikunci tingkat ringan"],
    };
  }
  if (trimmed.length > 0 && trimmed.length < 25 && !/[?`{}();]/.test(trimmed) && !/\b(buatkan|tulis|jelaskan|analisis|hitung|terjemahkan)\b/i.test(trimmed)) {
    return {
      intent: "simple", confidence: 0.7, scoreDelta: -15,
      tierFloor: null, tierCap: "light", matched: ["prompt sangat pendek"],
      reasons: ["intent: simple (prompt sangat pendek) → skor −15, dikunci tingkat ringan"],
    };
  }
  let best = null;
  let bestPoints = 0;
  for (const rule of RULES) {
    let points = 0;
    const matched = [];
    for (const p of rule.patterns) {
      if (p.re.test(t)) { points += 1; matched.push(p.label); }
    }
    if (points > bestPoints) { bestPoints = points; best = { ...rule, matched }; }
  }
  if (!best || bestPoints === 0) {
    return { intent: "general", confidence: 0, scoreDelta: 0, tierFloor: null, tierCap: null, matched: [], reasons: [] };
  }
  const confidence = Math.min(0.95, 0.5 + bestPoints * 0.15);
  const effects = [];
  if (best.scoreDelta) effects.push(`skor ${best.scoreDelta > 0 ? "+" : ""}${best.scoreDelta}`);
  if (best.tierFloor) effects.push(`lantai ${best.tierFloor}`);
  if (best.tierCap) effects.push(`kunci ${best.tierCap}`);
  return {
    intent: best.intent,
    confidence: Math.round(confidence * 100) / 100,
    scoreDelta: best.scoreDelta,
    tierFloor: best.tierFloor,
    tierCap: best.tierCap,
    matched: best.matched,
    reasons: [`intent: ${best.intent} (${best.matched.join(", ")})${effects.length ? ` → ${effects.join(", ")}` : ""}`],
  };
}
