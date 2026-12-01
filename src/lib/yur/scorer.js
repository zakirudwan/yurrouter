// YurRouter Fase 7 — rules scorer (Fitur 5).
//
// Murni, tanpa panggilan model: gratis, instan, bisa diubah pemilik dari
// dashboard (keyword + ambang di routingConfig). Dipakai SEBELUM pemilihan
// model; hasilnya (skor + alasan) dicatat di log supaya aturan yang salah
// bisa dibetulkan pemilik dari data nyata (cold start -> kalibrasi).
//
// Penilai zona abu-abu (±7, Fase 8) SENGAJA tidak ada di sini — tugas ini
// hanya Routing Fase 1 + Fase 2.

export const TIERS = ["light", "medium", "heavy"];

export const TIER_LABEL = { light: "ringan", medium: "menengah", heavy: "berat" };

/** Power 1-10 -> tingkat tangga (band tetap: 1-4 ringan, 5-7 menengah, 8-10 berat). */
export function tierOfPower(power) {
  const p = Number(power) || 1;
  if (p >= 8) return "heavy";
  if (p >= 5) return "medium";
  return "light";
}

/** Ambil teks prompt dari body apa pun formatnya (OpenAI / Claude / Gemini / Responses). */
export function extractPromptText(body) {
  if (!body || typeof body !== "object") return "";
  const texts = [];
  const push = (c) => {
    if (typeof c === "string" && c.trim()) texts.push(c);
    else if (Array.isArray(c)) {
      for (const b of c) {
        if (typeof b?.text === "string" && b.text.trim()) texts.push(b.text);
        else if (typeof b === "string" && b.trim()) texts.push(b);
      }
    }
  };
  // Pesan terakhir user paling menentukan; seluruh riwayat ikut dihitung
  // panjangnya (konteks sesi) tapi teks yang di-skor keyword-nya adalah
  // giliran user terakhir + system (bila ada).
  const msgs = body.messages || body.input || body.contents || [];
  if (Array.isArray(msgs)) {
    let lastUser = null;
    for (const m of msgs) {
      if (!m || typeof m !== "object") continue;
      const role = m.role;
      if (role === "user" || role === "human") lastUser = m;
    }
    if (lastUser) {
      push(lastUser.content ?? lastUser.parts?.map((p) => p?.text || "") ?? "");
      // System prompt ikut memberi konteks berat (mis. "buatkan aplikasi...").
      for (const m of msgs) {
        if (m?.role === "system") push(m.content ?? "");
      }
      return texts.join("\n");
    }
    for (const m of msgs) push(m?.content ?? m?.parts?.map((p) => p?.text || "") ?? "");
    return texts.join("\n");
  }
  if (typeof body.prompt === "string") return body.prompt;
  return "";
}

/** Hitung sinyal mentah dari body (dipakai scorer + log). */
export function collectSignals(body) {
  const text = extractPromptText(body);
  const msgs = body?.messages || body?.input || body?.contents || [];
  const messageCount = Array.isArray(msgs) ? msgs.length : 0;
  // Total karakter seluruh riwayat (konteks sesi), bukan cuma giliran terakhir.
  let totalChars = 0;
  if (Array.isArray(msgs)) {
    for (const m of msgs) {
      const c = m?.content;
      if (typeof c === "string") totalChars += c.length;
      else if (Array.isArray(c)) for (const b of c) if (typeof b?.text === "string") totalChars += b.text.length;
      if (Array.isArray(m?.parts)) for (const p of m.parts) if (typeof p?.text === "string") totalChars += p.text.length;
    }
  }
  let fileCount = 0;
  let toolCallCount = 0;
  const hasTools = Array.isArray(body?.tools) && body.tools.length > 0;
  if (Array.isArray(msgs)) {
    for (const m of msgs) {
      if (!m || typeof m !== "object") continue;
      if (Array.isArray(m.content)) {
        for (const b of m.content) {
          if (b?.type === "image_url" || b?.type === "input_image" || b?.type === "file" || b?.type === "document") fileCount++;
          if (b?.type === "tool_use" || b?.type === "function_call") toolCallCount++;
        }
      }
      if (Array.isArray(m.tool_calls)) toolCallCount += m.tool_calls.length;
      if (m.role === "tool") toolCallCount++;
    }
  }
  return {
    text,
    promptChars: text.length,
    messageCount,
    totalChars,
    fileCount,
    toolCallCount,
    hasTools,
  };
}

function findKeywords(text, keywords) {
  const lower = text.toLowerCase();
  const hit = [];
  for (const kw of keywords || []) {
    const k = String(kw || "").trim().toLowerCase();
    if (k && lower.includes(k)) hit.push(String(kw).trim());
  }
  return hit;
}

/**
 * Skor aturan 0-100 dari sinyal tanpa panggilan model.
 * @returns {{score, tier, reasons, signals, heavyHits, lightHits}}
 */
export function scoreRequest(body, config) {
  const cfg = config || {};
  const lightMax = Number(cfg.lightMax ?? 40);
  const heavyMin = Number(cfg.heavyMin ?? 70);
  const signals = collectSignals(body);
  const reasons = [];
  let score = 0;

  // 1. Panjang prompt (giliran terakhir) + konteks sesi.
  const len = signals.promptChars;
  if (len < 500) {
    score += 15;
    reasons.push(`prompt ${len} karakter (<500)`);
  } else if (len < 1500) {
    score += 40;
    reasons.push(`prompt ${len} karakter (500-1500)`);
  } else if (len < 3000) {
    score += 60;
    reasons.push(`prompt ${len} karakter (1500-3000)`);
  } else {
    score += 80;
    reasons.push(`prompt ${len} karakter (>3000)`);
  }
  if (signals.totalChars > 8000) {
    score += 8;
    reasons.push(`konteks sesi ${signals.totalChars} karakter`);
  }
  if (signals.messageCount > 6) {
    score += 8;
    reasons.push(`riwayat ${signals.messageCount} pesan`);
  }

  // 2. Keyword berat / ringan (bisa diedit pemilik).
  const heavyHits = findKeywords(signals.text, cfg.heavyKeywords);
  const lightHits = findKeywords(signals.text, cfg.lightKeywords);
  if (heavyHits.length) {
    const add = Math.min(45, heavyHits.length * 15);
    score += add;
    reasons.push(`keyword berat: ${heavyHits.map((k) => `'${k}'`).join(", ")} (+${add})`);
  }
  if (lightHits.length) {
    const sub = Math.min(24, lightHits.length * 12);
    score -= sub;
    reasons.push(`keyword ringan: ${lightHits.map((k) => `'${k}'`).join(", ")} (−${sub})`);
  }

  // 3. File + tool use.
  if (signals.fileCount > 0) {
    const add = Math.min(20, signals.fileCount * 10);
    score += add;
    reasons.push(`${signals.fileCount} file dilampirkan (+${add})`);
  }
  if (signals.hasTools) {
    score += 5;
    reasons.push("request memakai tools (+5)");
  }
  if (signals.toolCallCount > 0) {
    const add = Math.min(15, signals.toolCallCount * 5);
    score += add;
    reasons.push(`${signals.toolCallCount} tool call di riwayat (+${add})`);
  }

  score = Math.max(0, Math.min(100, Math.round(score)));
  const tier = score < lightMax ? "light" : score < heavyMin ? "medium" : "heavy";
  reasons.unshift(`skor ${score} → tingkat ${TIER_LABEL[tier]} (ambang ringan <${lightMax}, berat ≥${heavyMin})`);
  return { score, tier, reasons, signals, heavyHits, lightHits };
}
