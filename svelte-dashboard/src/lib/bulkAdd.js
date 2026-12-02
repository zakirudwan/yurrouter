// Perencana tambah massal + parser impor akun — port murni dari
// src/shared/utils/bulkAdd.js dan BulkImport{Codex,GrokCli}Modal.js
// legacy, supaya perilaku v2 sama persis.
//
// Backend meng-upsert koneksi apikey BERDASARKAN NAMA, jadi nama
// hasil generate tidak boleh bertabrakan dengan koneksi tersimpan
// maupun entri lain di batch yang sama: planner mengisi celah
// "<base> <n>" terkecil yang bebas.

function parseLine(line, opts = {}) {
  const { isCloudflareAi = false } = opts;
  if (!isCloudflareAi && /^LLM\|/i.test(line.trim())) {
    return { baseName: "LLM", apiKey: line.trim() };
  }
  const parts = line.split("|");

  if (isCloudflareAi && parts.length >= 3) {
    // name|apiKey|accountId (apiKey boleh mengandung pipa)
    const baseName = parts[0].trim();
    const apiKey = parts.slice(1, -1).join("|").trim();
    const accountId = parts[parts.length - 1].trim();
    return { baseName: baseName || "Key", apiKey, providerSpecificData: { accountId } };
  }

  if (parts.length >= 2) {
    // name|apiKey (apiKey boleh mengandung pipa)
    const baseName = parts[0].trim();
    const apiKey = parts.slice(1).join("|").trim();
    return { baseName: baseName || "Key", apiKey };
  }

  // apiKey saja — dinamai otomatis "Key N"
  return { baseName: "Key", apiKey: parts[0].trim() };
}

/**
 * Rencanakan tambah massal: parse baris, beri nama "<base> <n>"
 * bebas tabrakan terhadap nama koneksi yang sudah tersimpan.
 * @returns {{name: string, apiKey: string, providerSpecificData?: object}[]}
 */
export function planBulkAdd(lines, existingNames, opts = {}) {
  const { isCloudflareAi = false } = opts;
  const safeExisting = Array.isArray(existingNames) ? existingNames : [];
  const used = new Set(safeExisting.map((n) => (typeof n === "string" ? n.toLowerCase() : "")));

  const out = [];
  for (const raw of lines || []) {
    const line = typeof raw === "string" ? raw.trim() : "";
    if (!line) continue;
    const parsed = parseLine(line, { isCloudflareAi });
    if (!parsed || !parsed.apiKey) continue;

    let idx = 1;
    let name;
    for (;;) {
      name = `${parsed.baseName} ${idx}`;
      if (!used.has(name.toLowerCase())) break;
      idx += 1;
    }
    used.add(name.toLowerCase());

    const entry = { name, apiKey: parsed.apiKey };
    if (parsed.providerSpecificData) entry.providerSpecificData = parsed.providerSpecificData;
    out.push(entry);
  }
  return out;
}

// Provider kredensial AWS: baris massal hanya membawa kunci, jadi
// entri Bedrock akan tersimpan tanpa access key id / profil dan
// tidak akan pernah berfungsi — tab massal disembunyikan, sama
// seperti legacy (usesAwsCredentialForm). Katalog v2 belum membawa
// credentialForm, jadi id-nya disebut eksplisit di sini.
const AWS_CREDENTIAL_PROVIDER_IDS = new Set(["bedrock", "bedrock-xai"]);

export function canBulkAdd(entry) {
  if (!entry) return false;
  if (entry.credentialForm === "aws") return false;
  return !AWS_CREDENTIAL_PROVIDER_IDS.has(entry.id);
}

/**
 * Parse teks impor akun (Codex/Grok CLI): array JSON, objek
 * { accounts: [...] }, objek tunggal, atau objek-objek JSON yang
 * ditempel berurutan (parser toleran Grok CLI legacy).
 * Melempar Error bila JSON tidak valid / bukan objek.
 */
export function parseAccountsInput(rawText) {
  const trimmed = String(rawText || "").trim();
  if (!trimmed) return [];

  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (initialErr) {
    try {
      let fixed = trimmed;
      if (!fixed.startsWith("[")) {
        fixed = fixed.replace(/\}\s*,\s*\{/g, "},{").replace(/\}\s*\{/g, "},{");
        if (fixed.endsWith(",")) fixed = fixed.slice(0, -1);
        fixed = `[${fixed}]`;
      }
      parsed = JSON.parse(fixed);
    } catch {
      throw initialErr;
    }
  }

  if (Array.isArray(parsed)) return parsed;
  if (parsed && typeof parsed === "object") {
    if (Array.isArray(parsed.accounts)) return parsed.accounts;
    return [parsed];
  }
  throw new Error("Input harus objek JSON atau array objek");
}
