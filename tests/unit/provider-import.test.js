// YurRouter — provider file import parser/validator.
// Run: cd tests && npx vitest run unit/provider-import.test.js

import { describe, expect, it } from "vitest";
import {
  MAX_PROVIDER_IMPORT_ENTRIES,
  parseProviderImportFile,
  validateProviderImportEntries,
} from "@/lib/yur/providerImport.js";

describe("parseProviderImportFile", () => {
  it("parses CSV with header, quoted commas, doubled quotes, and priority", () => {
    const parsed = parseProviderImportFile(
      [
        "provider,name,apiKey,baseUrl,priority",
        'openai,"Main, account","sk-""quoted""",https://api.example.com/v1,2',
        "# comment",
        "",
      ].join("\n"),
      "csv",
    );

    expect(parsed.errors).toEqual([]);
    expect(parsed.entries).toEqual([
      {
        provider: "openai",
        name: "Main, account",
        apiKey: 'sk-"quoted"',
        baseUrl: "https://api.example.com/v1",
        priority: 2,
      },
    ]);
  });

  it("parses JSON arrays and reports row-level errors", () => {
    const parsed = parseProviderImportFile(
      JSON.stringify([
        { provider: "openai", name: "Main", apiKey: "sk-test" },
        { provider: "", name: "Missing", apiKey: "sk-test" },
        { provider: "openai", name: "Bad priority", apiKey: "sk-test", priority: 0 },
        { provider: "openai", name: "Bad URL", apiKey: "sk-test", baseUrl: "ftp://x" },
      ]),
      "json",
    );

    expect(parsed.entries).toHaveLength(1);
    expect(parsed.errors).toEqual([
      { line: 2, reason: "missingProvider" },
      { line: 3, reason: "invalidPriority" },
      { line: 4, reason: "invalidBaseUrl" },
    ]);
  });

  it("rejects non-array JSON and malformed CSV rows", () => {
    expect(parseProviderImportFile("{}", "json").errors).toEqual([
      { line: 1, reason: "notArray" },
    ]);
    expect(parseProviderImportFile("openai,Only two", "csv").errors).toEqual([
      { line: 1, reason: "malformedRow" },
    ]);
  });
});

describe("validateProviderImportEntries", () => {
  it("normalizes valid entries", () => {
    const result = validateProviderImportEntries([
      { provider: " openai ", name: " Main ", apiKey: " sk-test ", priority: "3" },
    ]);
    expect(result.error).toBeUndefined();
    expect(result.entries).toEqual([
      { provider: "openai", name: "Main", apiKey: "sk-test", priority: 3 },
    ]);
  });

  it("rejects empty and oversized batches", () => {
    expect(validateProviderImportEntries([]).error).toMatch(/non-empty/);
    const oversized = Array.from({ length: MAX_PROVIDER_IMPORT_ENTRIES + 1 }, (_, i) => ({
      provider: "openai",
      name: `Main ${i}`,
      apiKey: "sk-test",
    }));
    expect(validateProviderImportEntries(oversized).error).toMatch(/at most 100/);
  });
});
