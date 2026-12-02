// Provider file import adapted from OmniRoute cc595e50
// (src/app/(dashboard)/dashboard/providers/components/parseProviderImportFile.ts
// and src/app/api/providers/import/route.ts).
// Copyright (c) 2026 Cheaper Inference - Created by Diego Souza.
// Licensed under the MIT License; see LICENSE-OMNIROUTE.
//
// Supported file shapes:
// - CSV: provider,name,apiKey,baseUrl(optional),priority(optional)
// - JSON: [{ provider, name, apiKey, baseUrl?, priority? }]
//
// The parser is pure and never logs entry values. Provider existence and
// connection creation are validated again on the server.

export const MAX_PROVIDER_IMPORT_ENTRIES = 100;

const MAX_PROVIDER_LENGTH = 128;
const MAX_NAME_LENGTH = 128;
const MAX_API_KEY_LENGTH = 8192;
const MAX_BASE_URL_LENGTH = 2048;

function parseOptionalPriority(raw) {
  if (raw === undefined || raw === null || raw === "") {
    return { ok: true, priority: undefined };
  }
  const value = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 100) {
    return { ok: false };
  }
  return { ok: true, priority: value };
}

function isValidBaseUrl(value) {
  if (!value) return true;
  if (value.length > MAX_BASE_URL_LENGTH) return false;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function pushParsedEntry(entries, errors, line, raw) {
  const provider = typeof raw.provider === "string" ? raw.provider.trim() : "";
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  const apiKey = typeof raw.apiKey === "string" ? raw.apiKey.trim() : "";
  const baseUrl = typeof raw.baseUrl === "string" ? raw.baseUrl.trim() : "";

  if (!provider) {
    errors.push({ line, reason: "missingProvider" });
    return;
  }
  if (!name) {
    errors.push({ line, reason: "missingName" });
    return;
  }
  if (!apiKey) {
    errors.push({ line, reason: "missingApiKey" });
    return;
  }
  if (
    provider.length > MAX_PROVIDER_LENGTH ||
    name.length > MAX_NAME_LENGTH ||
    apiKey.length > MAX_API_KEY_LENGTH
  ) {
    errors.push({ line, reason: "tooLong" });
    return;
  }
  if (!isValidBaseUrl(baseUrl)) {
    errors.push({ line, reason: "invalidBaseUrl" });
    return;
  }

  const priorityResult = parseOptionalPriority(raw.priority);
  if (!priorityResult.ok) {
    errors.push({ line, reason: "invalidPriority" });
    return;
  }

  entries.push({
    provider,
    name,
    apiKey,
    ...(baseUrl ? { baseUrl } : {}),
    ...(priorityResult.priority !== undefined
      ? { priority: priorityResult.priority }
      : {}),
  });
}

// Small RFC4180-style CSV reader: quoted fields may contain commas,
// newlines, and doubled quotes. This matters for pasted cookie values.
function parseCsvRows(text) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  let line = 1;
  let rowLine = 1;

  const finishField = () => {
    row.push(field);
    field = "";
  };
  const finishRow = () => {
    finishField();
    rows.push({ line: rowLine, fields: row });
    row = [];
  };

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (char === '"' && next === '"') {
        field += '"';
        i += 1;
      } else if (char === '"') {
        inQuotes = false;
      } else {
        field += char;
        if (char === "\n") line += 1;
      }
      continue;
    }

    if (char === '"' && field === "") {
      inQuotes = true;
    } else if (char === ",") {
      finishField();
    } else if (char === "\r") {
      if (next === "\n") i += 1;
      finishRow();
      line += 1;
      rowLine = line;
    } else if (char === "\n") {
      finishRow();
      line += 1;
      rowLine = line;
    } else {
      field += char;
    }
  }

  if (inQuotes) return null;
  if (field !== "" || row.length > 0) finishRow();
  return rows;
}

function parseCsv(text) {
  const rows = parseCsvRows(text);
  if (!rows) {
    return {
      entries: [],
      errors: [{ line: 1, reason: "malformedRow" }],
      skipped: 0,
    };
  }

  const entries = [];
  const errors = [];
  let skipped = 0;
  let headerChecked = false;

  for (const { line, fields } of rows) {
    const trimmed = fields.map((field) => field.trim());
    if (trimmed.every((field) => !field) || trimmed[0]?.startsWith("#")) {
      skipped += 1;
      continue;
    }

    if (!headerChecked) {
      headerChecked = true;
      if ((trimmed[0] || "").toLowerCase() === "provider") {
        skipped += 1;
        continue;
      }
    }

    if (trimmed.length < 3 || trimmed.length > 5) {
      errors.push({ line, reason: "malformedRow" });
      continue;
    }

    const [provider, name, apiKey, baseUrl, priority] = trimmed;
    pushParsedEntry(entries, errors, line, {
      provider,
      name,
      apiKey,
      baseUrl,
      priority,
    });
  }

  return { entries, errors, skipped };
}

function parseJson(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return {
      entries: [],
      errors: [{ line: 1, reason: "malformedRow" }],
      skipped: 0,
    };
  }

  if (!Array.isArray(parsed)) {
    return {
      entries: [],
      errors: [{ line: 1, reason: "notArray" }],
      skipped: 0,
    };
  }

  const entries = [];
  const errors = [];
  parsed.forEach((row, index) => {
    const line = index + 1;
    if (!row || typeof row !== "object" || Array.isArray(row)) {
      errors.push({ line, reason: "malformedRow" });
      return;
    }
    pushParsedEntry(entries, errors, line, row);
  });

  return { entries, errors, skipped: 0 };
}

export function parseProviderImportFile(text, format) {
  return format === "json" ? parseJson(text) : parseCsv(text);
}

/**
 * Server-side validation for POST /api/providers/import. Returns normalized
 * entries or a single request-level error. Per-provider existence is checked
 * by the route so one unknown provider does not reject the whole batch.
 */
export function validateProviderImportEntries(input) {
  if (!Array.isArray(input) || input.length === 0) {
    return { error: "entries must be a non-empty array" };
  }
  if (input.length > MAX_PROVIDER_IMPORT_ENTRIES) {
    return {
      error: `entries must contain at most ${MAX_PROVIDER_IMPORT_ENTRIES} providers`,
    };
  }

  const entries = [];
  const errors = [];
  input.forEach((row, index) => {
    if (!row || typeof row !== "object" || Array.isArray(row)) {
      errors.push({ line: index + 1, reason: "malformedRow" });
      return;
    }
    pushParsedEntry(entries, errors, index + 1, row);
  });

  if (errors.length > 0) {
    return { error: "One or more import entries are invalid", errors };
  }
  return { entries };
}
