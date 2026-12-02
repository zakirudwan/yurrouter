import assert from "node:assert/strict";
import test from "node:test";
import {
  COWORK_COMBO_PREFIX,
  TOOL_ENDPOINTS,
  buildManualConfigs,
  emptyCliForm,
  installGuideFor,
  manualConfigTitle,
  moveComboModel,
  stripCoworkComboPrefix,
  validateCoworkComboName,
} from "../src/lib/cliTools.js";

// Paritas konfigurasi manual + panduan instalasi per-tool dan combo
// Cowork dengan kartu legacy (getManualConfigs/getManualConfigContent,
// blok not-detected, ComboFormModal forcePrefix "claude-").

const BASE = "http://127.0.0.1:20129/v1";
const form = (patch = {}) => ({ ...emptyCliForm(), ...patch });
const manual = (toolId, f = form(), opts = {}) =>
  buildManualConfigs(toolId, opts.tool || { name: toolId }, f, {
    baseUrl: BASE,
    selectedApiKey: "sk-test",
    ...opts,
  });

test("semua tool configurable punya konfigurasi manual", () => {
  for (const toolId of Object.keys(TOOL_ENDPOINTS)) {
    const configs = manual(toolId, form({ model: "prov/model", models: ["prov/model"] }));
    assert.ok(configs.length >= 1, toolId);
    for (const c of configs) assert.ok(c.filename, toolId);
    // Cline membuang /v1; berkas .env hermes/jcode tidak memuat baseUrl.
    assert.ok(
      configs.some((c) => c.content.includes(BASE)) || toolId === "cline",
      `${toolId}: baseUrl`
    );
  }
  assert.deepEqual(manual("tidak-ada"), []);
});

test("manual claude: env mapping + auto-compact, judul legacy", () => {
  const tool = {
    name: "Claude Code",
    defaultModels: [{ alias: "opus", envKey: "ANTHROPIC_DEFAULT_OPUS_MODEL" }],
  };
  const [cfg] = manual(
    "claude",
    form({ claudeMappings: { opus: "prov/opus" }, autoCompactWindow: "498000" }),
    { tool }
  );
  assert.equal(cfg.filename, "~/.claude/settings.json");
  assert.deepEqual(JSON.parse(cfg.content), {
    hasCompletedOnboarding: true,
    env: {
      ANTHROPIC_BASE_URL: BASE,
      ANTHROPIC_AUTH_TOKEN: "sk-test",
      ANTHROPIC_DEFAULT_OPUS_MODEL: "prov/opus",
      CLAUDE_CODE_AUTO_COMPACT_WINDOW: "498000",
    },
  });
  assert.equal(manualConfigTitle("claude", tool), "Claude CLI — Konfigurasi Manual");
  assert.equal(manualConfigTitle("pi", { name: "Pi" }), "Pi — Konfigurasi Manual");
});

test("fallback key manual: cloud nyala = placeholder, mati = sk_yurrouter; generic abaikan cloud", () => {
  const cloud = manual("codex", form({ model: "m" }), { selectedApiKey: "", cloudEnabled: true });
  assert.ok(cloud[0].content.includes('Authorization = "Bearer <API_KEY_FROM_DASHBOARD>"'));
  const local = manual("codex", form({ model: "m" }), { selectedApiKey: "  ", cloudEnabled: false });
  assert.ok(local[0].content.includes('Authorization = "Bearer sk_yurrouter"'));
  const generic = manual("forge", form({ model: "m" }), { selectedApiKey: "", cloudEnabled: true });
  assert.ok(generic[0].content.includes('api_key = "sk_yurrouter"'));
});

test("manual codex/cowork/deepseek/jcode: isi persis legacy", () => {
  const [codex] = manual("codex", form({ model: "prov/a" }));
  assert.ok(codex.content.includes('model = "prov/a"'));
  assert.ok(codex.content.includes('default_subagent_model = "prov/a"')); // fallback ke model utama
  const [cowork] = manual("cowork", form({ models: ["claude-x"] }), { baseUrl: "" });
  assert.deepEqual(JSON.parse(cowork.content), {
    inferenceProvider: "gateway",
    inferenceGatewayBaseUrl: "https://your-public-host/v1",
    inferenceGatewayApiKey: "sk-test",
    inferenceModels: [{ name: "claude-x" }],
  });
  const [deepseek] = manual("deepseek-tui");
  assert.ok(deepseek.content.includes('model = "provider/model-id"'));
  const jcode = manual("jcode");
  assert.equal(jcode.length, 2);
  assert.ok(jcode[0].content.includes('default_model = "cc/claude-opus-4-7"'));
  assert.equal(jcode[1].content, 'JCODE_YURROUTER_API_KEY="sk-test"');
});

test("manual cline membuang /v1, droid path Windows, opencode subagent", () => {
  const cline = manual("cline", form({ model: "prov/a" }));
  assert.equal(JSON.parse(cline[0].content).openAiBaseUrl, "http://127.0.0.1:20129");
  assert.deepEqual(JSON.parse(cline[1].content), { openAiApiKey: "sk-test" });
  const droid = manual("droid", form({ models: ["a", "b"] }), { isWindows: true });
  assert.equal(droid[0].filename, "%USERPROFILE%\\.factory\\settings.json");
  assert.equal(JSON.parse(droid[0].content).customModels[1].id, "custom:YurRouter-1");
  const [opencode] = manual("opencode", form({ models: ["prov/a"] }));
  const parsed = JSON.parse(opencode.content);
  assert.equal(parsed.model, "yurrouter/prov/a");
  assert.equal(parsed.agent.explorer.model, "yurrouter/prov/a");
});

test("manual hermes per profil + role/audio, grok subagent + context window", () => {
  const hermes = manual(
    "hermes",
    form({
      model: "prov/a",
      roleModels: { delegation: "prov/d", vision: "prov/v", kosong: " " },
      audioEnabled: true,
      sttModel: "prov/whisper",
    }),
    { activeProfile: "kerja", hermesCommand: "hermes-kerja" }
  );
  assert.equal(hermes[0].filename, "~/.hermes/profiles/kerja/config.yaml");
  assert.ok(hermes[0].content.startsWith("# Run this profile: hermes-kerja\n"));
  assert.ok(hermes[0].content.includes("delegation:\n  model: \"prov/d\""));
  assert.ok(hermes[0].content.includes("auxiliary:\n  vision:"));
  assert.ok(!hermes[0].content.includes("kosong"));
  assert.ok(hermes[0].content.includes('model: "prov/whisper"'));
  assert.equal(hermes[1].content, "OPENAI_API_KEY=sk-test\n");

  const [grok] = manual(
    "grok-build",
    form({ model: "prov/a", grokSubagents: { explore: "prov/b" } }),
    { contextWindowFor: (m) => (m === "prov/a" ? 500000 : null) }
  );
  assert.ok(grok.content.includes("[subagents.models]\nexplore = \"yurrouter-explore\""));
  assert.ok(grok.content.includes("context_window = 500000"));
  assert.ok(grok.content.includes("context_window = 200000")); // fallback legacy
});

test("manual generic pi/omp/crush/smelt/codewhale", () => {
  const [pi] = manual("pi", form({ models: ["prov/a"] }));
  assert.equal(pi.filename, "~/.pi/agent/models.json");
  assert.equal(JSON.parse(pi.content).providers.yurrouter.models[0].id, "prov/a");
  const [omp] = manual("omp");
  assert.ok(omp.content.includes("discovery:\n      type: proxy"));
  const [crush] = manual("crush", form({ model: "prov/a" }));
  assert.equal(JSON.parse(crush.content).providers.yurrouter.models[0].context_window, 128000);
  const [smelt] = manual("smelt", form({ model: "prov/a" }));
  assert.equal(JSON.parse(smelt.content)._managedBy, "yurrouter");
  const [codewhale] = manual("codewhale", form({ model: "prov/a" }));
  assert.ok(codewhale.content.startsWith("# CodeWhale config — managed by YurRouter"));
});

test("panduan instalasi: toggle vs inline vs tidak ada, perintah persis legacy", () => {
  const claude = installGuideFor("claude", {});
  assert.equal(claude.heading, "Claude CLI tidak terdeteksi lokal");
  assert.equal(claude.manualNote, true);
  assert.equal(claude.toggle[0].code, "npm install -g @anthropic-ai/claude-code");
  assert.deepEqual(claude.toggle[1], { kind: "verify", command: "claude" });

  const cowork = installGuideFor("cowork", {});
  assert.equal(cowork.toggle, null);
  assert.equal(cowork.manualNote, false);
  assert.ok(cowork.inline[0].text.includes("Enable Developer mode"));

  const openclaw = installGuideFor("openclaw", {});
  assert.equal(openclaw.toggle, null);
  assert.deepEqual(openclaw.inline, []);

  const hermes = installGuideFor("hermes", {});
  assert.ok(hermes.inline[0].text.includes("NousResearch/hermes-agent"));

  const pi = installGuideFor("pi", { name: "Pi", docsUrl: "https://pi.dev" });
  assert.equal(pi.heading, "Pi tidak terdeteksi lokal");
  assert.ok(pi.toggle[0].code.startsWith("curl -fsSL https://pi.dev/install.sh"));
  assert.equal(pi.toggle[1].href, "https://pi.dev");

  for (const toolId of Object.keys(TOOL_ENDPOINTS)) {
    assert.ok(installGuideFor(toolId, { name: toolId }), toolId);
  }
  assert.equal(installGuideFor("tidak-ada", {}), null);
});

test("combo Cowork: prefix claude-, validasi nama, geser model", () => {
  assert.equal(COWORK_COMBO_PREFIX, "claude-");
  assert.equal(stripCoworkComboPrefix("claude-my-combo"), "my-combo");
  assert.equal(stripCoworkComboPrefix("my-combo"), "my-combo");
  assert.equal(validateCoworkComboName(""), "Nama wajib diisi.");
  assert.equal(validateCoworkComboName("   "), "Nama wajib diisi.");
  assert.equal(validateCoworkComboName("nama combo"), "Nama hanya boleh huruf, angka, -, _ dan .");
  assert.equal(validateCoworkComboName("a/b"), "Nama hanya boleh huruf, angka, -, _ dan .");
  assert.equal(validateCoworkComboName("my-combo_1.2"), "");

  assert.deepEqual(moveComboModel(["a", "b", "c"], 1, -1), ["b", "a", "c"]);
  assert.deepEqual(moveComboModel(["a", "b", "c"], 1, 1), ["a", "c", "b"]);
  assert.deepEqual(moveComboModel(["a", "b"], 0, -1), ["a", "b"]);
  assert.deepEqual(moveComboModel(["a", "b"], 1, 1), ["a", "b"]);
});
