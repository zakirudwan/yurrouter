import { describe, it, expect } from "vitest";
import {
  rtkEnabled, loadRtkFilters, rtkFilterCatalog, isStructuredJson,
  normalizeCommand, matchRtkFilter, compressToolOutput,
  compressToolMessages, injectStyleDirective, STYLE_DIRECTIVES,
} from "../../src/lib/yur/rtk.js";

const ON = { enabled: true };

describe("fase3 rtk: flag + katalog filter", () => {
  it("default OFF", () => {
    expect(rtkEnabled({ env: {}, storage: null })).toBe(false);
    expect(compressToolOutput("a\nb\nc", { env: {}, storage: null }).reason).toBe("flag-off");
  });
  it("55 filter ter-port, urut prioritas turun", () => {
    const filters = loadRtkFilters();
    expect(filters).toHaveLength(55);
    expect(filters[0].priority).toBeGreaterThanOrEqual(filters.at(-1).priority);
    expect(rtkFilterCatalog().map((f) => f.id)).toContain("git-diff");
    expect(rtkFilterCatalog().map((f) => f.id)).toContain("terraform-plan");
  });
});

describe("fase3 rtk: guard JSON/tool-call", () => {
  it("dokumen JSON utuh tidak di-rewrite walau command cocok", () => {
    const json = JSON.stringify({ a: 1, b: [1, 2, 3] }, null, 2);
    expect(isStructuredJson(json)).toBe(true);
    const r = compressToolOutput(json, { ...ON, command: "kubectl get pods -o json" });
    expect(r.reason).toBe("json-guard");
    expect(r.text).toBe(json);
  });
  it("pesan tool_calls tidak disentuh, hasil tool teks dikompres", () => {
    const longLog = Array.from({ length: 60 }, (_, i) => `line ${i}`).join("\n");
    const msgs = [
      { role: "assistant", content: null, tool_calls: [{ id: "1", function: { name: "bash", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "1", content: longLog },
      { role: "user", content: longLog },
    ];
    const r = compressToolMessages(msgs, { ...ON, maxLines: 10 });
    expect(r.messages[0]).toBe(msgs[0]);
    expect(r.messages[2]).toBe(msgs[2]);
    expect(r.changedCount).toBe(1);
    expect(r.messages[1].content).toContain("truncated by");
    expect(msgs[1].content).toBe(longLog); // input tidak dimutasi
  });
  it("flag OFF: messages passthrough", () => {
    const msgs = [{ role: "tool", content: "x".repeat(500) }];
    expect(compressToolMessages(msgs, { env: {}, storage: null }).messages).toBe(msgs);
  });
});

describe("fase3 rtk: mesin filter per-tool", () => {
  it("git-log: Author/Date dibuang, commit+subjek disimpan", () => {
    const input = [
      "commit abcdef1234567890", "Author: Dev <dev@example.com>", "Date: today", "",
      "    feat: add rtk", "",
      "commit 1234567abcdef", "Author: Dev <dev@example.com>", "Date: yesterday", "",
      "    fix: bug",
    ].join("\n");
    const r = compressToolOutput(input, { ...ON, command: "git log" });
    expect(r.filterId).toBe("git-log");
    expect(r.text).toContain("feat: add rtk");
    expect(r.text).not.toContain("Author:");
    expect(r.savedChars).toBeGreaterThan(0);
  });
  it("normalizeCommand membuang flag global git", () => {
    expect(normalizeCommand("git -C /repo diff")).toBe("git diff");
    expect(normalizeCommand("git --git-dir=/x log")).toBe("git log");
    expect(matchRtkFilter("diff --git a/a b/a\n@@ -1 +1 @@\n-x\n+y", "git -C /repo diff")?.id)
      .toBe("git-diff");
  });
  it("command dikenal tapi tak diklaim filter: isi tidak di-rewrite filter bernama-command", () => {
    const f = matchRtkFilter("commit abcdef1234567\nAuthor: x\n    subject", "cat notes.txt");
    expect(f?.id).toBe("generic-output");
  });
  it("filter bisa dimatikan per-id", () => {
    const r = compressToolOutput("commit abcdef1234567\nAuthor: x\nDate: y\n\n    s",
      { ...ON, command: "git log", filters: { "git-log": false } });
    expect(r.filterId).not.toBe("git-log");
  });
});

describe("fase3 rtk: style directives", () => {
  it("caveman/terse ada; injeksi idempoten; flag OFF passthrough", () => {
    expect(Object.keys(STYLE_DIRECTIVES)).toEqual(
      expect.arrayContaining(["caveman", "caveman-lite", "caveman-ultra", "terse"]));
    const body = { messages: [{ role: "user", content: "hi" }] };
    expect(injectStyleDirective(body, "caveman", { env: {}, storage: null }).applied).toBe(false);
    const once = injectStyleDirective(body, "terse", ON);
    expect(once.applied).toBe(true);
    expect(once.body.messages[0].role).toBe("system");
    expect(injectStyleDirective(once.body, "terse", ON).applied).toBe(false);
    const anthropic = injectStyleDirective({ system: "orig", messages: [] }, "caveman", ON);
    expect(anthropic.body.system).toContain("orig");
    expect(injectStyleDirective(body, "tidak-ada", ON).applied).toBe(false);
  });
});
