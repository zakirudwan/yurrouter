import { describe, it, expect } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { spawnSync } from "child_process";
import { fileURLToPath } from "url";

// CI hygiene gate (20 Dec 2026): every external `uses:` in
// .github/workflows must be pinned to a full 40-hex commit SHA (no
// floating @v4/@main), the unit-test allowlist in ci.yml must fail
// loudly when a listed file is missing (tolerated with an explicit
// ::warning:: only when the explicit workflow_call input
// publish_gate=true, i.e. a publish-gate retry of an old tag), and
// non-allowlist unit tests run as 8 deterministic advisory shards
// that never run on, or block, the publish gate.
//
// SEMANTIC NOTE (reviewer P1): inside a reusable (called) workflow,
// github.event_name is ALWAYS the caller's event (push / release /
// workflow_dispatch from publish-npm.yml / docker-publish.yml) and
// NEVER "workflow_call". Discriminating on event_name is therefore
// dead code; publish_gate is the only discriminator. The tests below
// simulate caller events x publish_gate instead of regexing text.
const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const readWorkflow = (name) =>
  fs.readFileSync(path.join(REPO_ROOT, ".github/workflows", name), "utf-8");
const CI_YML = readWorkflow("ci.yml");
const PUBLISH_NPM_YML = readWorkflow("publish-npm.yml");
const DOCKER_PUBLISH_YML = readWorkflow("docker-publish.yml");
const ALL_WORKFLOWS = fs
  .readdirSync(path.join(REPO_ROOT, ".github/workflows"))
  .filter((f) => f.endsWith(".yml") || f.endsWith(".yaml"))
  .map((f) => [f, readWorkflow(f)]);

// Extract the dedented `run: |` script of the step whose name line
// contains `stepName`, so tests can EXECUTE the real shell logic
// under simulated caller-event / publish_gate combinations.
function extractRunScript(yml, stepName) {
  const lines = yml.split("\n");
  const nameIdx = lines.findIndex((l) => l.includes(stepName));
  if (nameIdx === -1) throw new Error(`step not found: ${stepName}`);
  const runIdx = lines.findIndex(
    (l, i) => i > nameIdx && /^\s*run:\s*\|\s*$/.test(l)
  );
  if (runIdx === -1) throw new Error(`run block not found: ${stepName}`);
  const runIndent = lines[runIdx].length - lines[runIdx].trimStart().length;
  const body = [];
  for (let i = runIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === "") {
      body.push("");
      continue;
    }
    const indent = line.length - line.trimStart().length;
    if (indent <= runIndent) break;
    body.push(line.slice(runIndent + 2));
  }
  return body.join("\n");
}

function runShell(script, { cwd, env = {} }) {
  const res = spawnSync("bash", ["-c", script], {
    cwd,
    env: { ...process.env, RUNNER_TEMP: cwd, ...env },
    encoding: "utf-8",
    timeout: 30000,
  });
  return { status: res.status, out: `${res.stdout || ""}${res.stderr || ""}` };
}

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "ci-pins-"));
}

const SHA = "ea165f8d65b6e75b540449e92b4886f43607fa02";

async function loadPins() {
  return import("../../scripts/check-workflow-pins.mjs");
}
async function loadShard() {
  return import("../../scripts/ci-advisory-shard.mjs");
}

describe("check-workflow-pins: floating refs rejected", () => {
  it("rejects a floating @v4 tag with file:line", async () => {
    const { checkWorkflowText } = await loadPins();
    const text = [
      "jobs:",
      "  test:",
      "    steps:",
      "      - uses: actions/upload-artifact@v4",
    ].join("\n");
    const violations = checkWorkflowText(text, "ci.yml");
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("ci.yml:4");
    expect(violations[0]).toContain("actions/upload-artifact@v4");
  });

  it("rejects @main and a missing ref", async () => {
    const { checkWorkflowText } = await loadPins();
    const text =
      "      - uses: actions/checkout@main\n      - uses: actions/setup-node\n";
    expect(checkWorkflowText(text, "x.yml")).toHaveLength(2);
  });

  it("accepts a full 40-hex SHA pin (with version comment)", async () => {
    const { checkWorkflowText } = await loadPins();
    const text = `      - uses: actions/upload-artifact@${SHA} # v4\n`;
    expect(checkWorkflowText(text, "ci.yml")).toEqual([]);
  });

  it("accepts quoted SHA pins and ignores commented-out uses:", async () => {
    const { checkWorkflowText } = await loadPins();
    const text = [
      `      - uses: "actions/checkout@${SHA}" # v5`,
      `      - uses: 'actions/setup-node@${SHA}'`,
      "      # - uses: actions/upload-artifact@v4",
    ].join("\n");
    expect(checkWorkflowText(text, "ci.yml")).toEqual([]);
  });

  it("ignores uses: inside a run: block scalar", async () => {
    const { checkWorkflowText } = await loadPins();
    const text = [
      "      - name: echo",
      "        run: |",
      "          echo 'uses: actions/upload-artifact@v4'",
      "          uses: not-a-real-step@v1",
      `      - uses: actions/checkout@${SHA} # v5`,
    ].join("\n");
    expect(checkWorkflowText(text, "ci.yml")).toEqual([]);
  });

  it("allows local ./ reusable workflows without a SHA", async () => {
    const { checkWorkflowText } = await loadPins();
    const text = "    uses: ./.github/workflows/ci.yml\n";
    expect(checkWorkflowText(text, "publish-npm.yml")).toEqual([]);
  });

  it("rejects docker:// without a sha256 digest, accepts with digest", async () => {
    const { checkWorkflowText } = await loadPins();
    const bad = "      - uses: docker://alpine:3.19\n";
    expect(checkWorkflowText(bad, "x.yml")).toHaveLength(1);
    const digest = "a".repeat(64);
    const good = `      - uses: docker://alpine:3.19@sha256:${digest}\n`;
    expect(checkWorkflowText(good, "x.yml")).toEqual([]);
  });

  it("rejects flow-mapping {uses:} bypass, accepts pinned flow", async () => {
    const { checkWorkflowText } = await loadPins();
    const bad = [
      "    steps:",
      "      - {uses: actions/upload-artifact@v4}",
      "      - { uses: actions/checkout@main, with: {ref: x} }",
      '      - {"uses": "actions/setup-node@v6"}',
    ].join("\n");
    expect(checkWorkflowText(bad, "x.yml")).toHaveLength(3);
    const good = `      - {uses: actions/upload-artifact@${SHA}} # v4\n`;
    expect(checkWorkflowText(good, "x.yml")).toEqual([]);
    const localFlow = "  ci: {uses: ./.github/workflows/ci.yml}\n";
    expect(checkWorkflowText(localFlow, "publish-npm.yml")).toEqual([]);
  });

  it("rejects quoted-key and space-before-colon bypasses", async () => {
    const { checkWorkflowText } = await loadPins();
    const bad = [
      '      - "uses": actions/upload-artifact@v4',
      "      - 'uses': actions/checkout@main",
      "      - uses : actions/setup-node@v6",
      "    uses : ./.github/workflows/ci.yml", // local: allowed
    ].join("\n");
    const violations = checkWorkflowText(bad, "x.yml");
    expect(violations).toHaveLength(3);
    const good = `      - "uses" : actions/checkout@${SHA} # v5\n`;
    expect(checkWorkflowText(good, "x.yml")).toEqual([]);
  });

  it("ignores uses: inside ANY block scalar, not just run:", async () => {
    const { checkWorkflowText } = await loadPins();
    const text = [
      "      - name: docs",
      "        env:",
      "          EXAMPLE: |",
      "            uses: fake/action@v1",
      "        name: >-",
      "          uses: also-fake@v2",
      "      - uses: actions/upload-artifact@v4", // real, after blocks
    ].join("\n");
    const violations = checkWorkflowText(text, "x.yml");
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("actions/upload-artifact@v4");
  });

  it("accepts uppercase / mixed-case hex SHA and docker digest", async () => {
    const { checkWorkflowText } = await loadPins();
    const upper = SHA.toUpperCase();
    expect(
      checkWorkflowText(`      - uses: actions/checkout@${upper}\n`, "x.yml")
    ).toEqual([]);
    const digest = "AB".repeat(32);
    expect(
      checkWorkflowText(
        `      - uses: docker://alpine:3.19@sha256:${digest}\n`,
        "x.yml"
      )
    ).toEqual([]);
  });

  it("real repo workflows are clean", async () => {
    const { checkWorkflowDir } = await loadPins();
    const violations = checkWorkflowDir(
      path.join(REPO_ROOT, ".github/workflows")
    );
    expect(violations).toEqual([]);
  });
});

describe("ci.yml: artifact actions pinned to repo-proven SHAs", () => {
  it("upload-artifact uses the SHA already used by docker/tray", () => {
    const hits = CI_YML.match(/actions\/upload-artifact@([0-9a-z]+)/g) || [];
    expect(hits.length).toBeGreaterThanOrEqual(3);
    for (const hit of hits) {
      expect(hit).toBe(
        "actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02"
      );
    }
  });

  it("download-artifact uses the SHA already used by docker-publish", () => {
    const hits = CI_YML.match(/actions\/download-artifact@([0-9a-z]+)/g) || [];
    expect(hits.length).toBeGreaterThanOrEqual(1);
    for (const hit of hits) {
      expect(hit).toBe(
        "actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093"
      );
    }
  });
});

describe("publish_gate discriminator (never github.event_name)", () => {
  it("no workflow discriminates on event_name ==/!= 'workflow_call'", () => {
    // In a called workflow github.event_name is the CALLER's event
    // (push/release/workflow_dispatch), never "workflow_call": any
    // such comparison is dead code and must not come back.
    for (const [name, yml] of ALL_WORKFLOWS) {
      expect(yml, name).not.toMatch(
        /event_name\s*(==|!=)\s*['"]workflow_call['"]/
      );
      expect(yml, name).not.toMatch(
        /\$\{?EVENT_NAME\}?"?\s*(=|!=)\s*"?workflow_call/
      );
      expect(yml, name).not.toMatch(/\[.*workflow_call.*\]/);
    }
  });

  it("ci.yml declares publish_gate boolean input, default false", () => {
    const callIdx = CI_YML.indexOf("workflow_call:");
    expect(callIdx).toBeGreaterThan(-1);
    const slice = CI_YML.slice(callIdx, callIdx + 800);
    expect(slice).toMatch(/publish_gate:/);
    expect(slice).toMatch(/type:\s*boolean/);
    expect(slice).toMatch(/default:\s*false/);
    // Passed to shell via env (boolean input renders "true"/"false"),
    // never interpolated into run: (script-injection hygiene).
    const envHits =
      CI_YML.match(/PUBLISH_GATE:\s*\$\{\{\s*inputs\.publish_gate\s*\}\}/g) ||
      [];
    expect(envHits.length).toBeGreaterThanOrEqual(2);
  });

  it("both publish callers pass publish_gate: true to ci.yml", () => {
    for (const [name, yml] of [
      ["publish-npm.yml", PUBLISH_NPM_YML],
      ["docker-publish.yml", DOCKER_PUBLISH_YML],
    ]) {
      const usesIdx = yml.indexOf("uses: ./.github/workflows/ci.yml");
      expect(usesIdx, name).toBeGreaterThan(-1);
      const withSlice = yml.slice(usesIdx, usesIdx + 300);
      expect(withSlice, name).toMatch(/publish_gate:\s*true/);
      expect(withSlice, name).toMatch(/ref:/);
    }
  });

  // Simulate the REAL pin-gate shell: script missing in the checked
  // out ref. Caller events push/release/workflow_dispatch (and even a
  // hypothetical workflow_call) must NOT matter -- only publish_gate.
  it("pin gate missing-script: tolerated ONLY when publish_gate=true", () => {
    const script = extractRunScript(CI_YML, "Workflow pin gate");
    for (const event of ["push", "release", "workflow_dispatch"]) {
      const tolerated = runShell(script, {
        cwd: tempDir(),
        env: { EVENT_NAME: event, PUBLISH_GATE: "true" },
      });
      expect(tolerated.status, `${event}+gate`).toBe(0);
      expect(tolerated.out).toMatch(/::warning::pin gate script missing/);
      const strict = runShell(script, {
        cwd: tempDir(),
        env: { EVENT_NAME: event, PUBLISH_GATE: "false" },
      });
      expect(strict.status, `${event}+no-gate`).toBe(1);
      expect(strict.out).toMatch(/::error::.*check-workflow-pins/);
    }
    // Direct push/PR (publish_gate unset/false) and even a forged
    // EVENT_NAME=workflow_call without the input stay strict.
    for (const env of [
      { EVENT_NAME: "push", PUBLISH_GATE: "" },
      { EVENT_NAME: "pull_request", PUBLISH_GATE: "false" },
      { EVENT_NAME: "workflow_call", PUBLISH_GATE: "false" },
    ]) {
      const res = runShell(script, { cwd: tempDir(), env });
      expect(res.status, JSON.stringify(env)).toBe(1);
    }
  });

  // Simulate the REAL Unit tests shell up to (not including) vitest:
  // one allowlist file present, the rest missing (old publish tag).
  function unitGuardScript() {
    const full = extractRunScript(CI_YML, "name: Unit tests");
    const cut = full.indexOf('echo "unit tests:');
    expect(cut).toBeGreaterThan(-1);
    return `${full.slice(0, cut)}\necho "GUARD_PASSED files=$files"`;
  }

  it("allowlist missing: warning ONLY publish_gate=true, else strict", async () => {
    const { parseAllowlist } = await loadShard();
    const first = parseAllowlist(CI_YML)[0];
    const script = unitGuardScript();
    for (const event of ["push", "release", "workflow_dispatch"]) {
      const dir = tempDir();
      fs.mkdirSync(path.join(dir, "unit"), { recursive: true });
      fs.writeFileSync(path.join(dir, first), "// present\n");
      const tolerated = runShell(script, {
        cwd: dir,
        env: { EVENT_NAME: event, PUBLISH_GATE: "true" },
      });
      expect(tolerated.status, `${event}+gate`).toBe(0);
      expect(tolerated.out).toMatch(/::warning::allowlist file missing/);
      expect(tolerated.out).toContain("GUARD_PASSED");

      const strict = runShell(script, {
        cwd: dir,
        env: { EVENT_NAME: event, PUBLISH_GATE: "false" },
      });
      expect(strict.status, `${event}+no-gate`).toBe(1);
      expect(strict.out).toMatch(/::error::allowlist files missing/);
      expect(strict.out).not.toContain("GUARD_PASSED");
    }
    // Forged workflow_call event without the input: still strict.
    const dir = tempDir();
    fs.mkdirSync(path.join(dir, "unit"), { recursive: true });
    fs.writeFileSync(path.join(dir, first), "// present\n");
    const forged = runShell(script, {
      cwd: dir,
      env: { EVENT_NAME: "workflow_call", PUBLISH_GATE: "false" },
    });
    expect(forged.status).toBe(1);
  });

  it("allowlist ALL missing: explicit empty error even publish_gate", () => {
    // Empty $files must never reach `vitest run` unfiltered (that
    // would run the whole suite) -- not even on the publish gate.
    const script = unitGuardScript();
    // publish_gate=true: missing tolerated per-file, so the EMPTY
    // guard is what must stop it. publish_gate=false: strict missing
    // error fires first. Either way explicit ::error::, exit 1,
    // vitest never reached.
    const gated = runShell(script, {
      cwd: tempDir(),
      env: { EVENT_NAME: "release", PUBLISH_GATE: "true" },
    });
    expect(gated.status).toBe(1);
    expect(gated.out).toMatch(/::error::.*(empty|no allowlist)/i);
    expect(gated.out).not.toContain("GUARD_PASSED");
    const strict = runShell(script, {
      cwd: tempDir(),
      env: { EVENT_NAME: "push", PUBLISH_GATE: "false" },
    });
    expect(strict.status).toBe(1);
    expect(strict.out).toMatch(/::error::allowlist files missing/);
    expect(strict.out).not.toContain("GUARD_PASSED");
  });

  it("this test file itself is on the allowlist", async () => {
    const { parseAllowlist } = await loadShard();
    expect(parseAllowlist(CI_YML)).toContain("unit/ci-workflow-pins.test.js");
  });
});

describe("ci.yml: advisory shards are non-blocking, not on publish gate", () => {
  it("defines advisory-unit-shards with matrix 1..8 + continue-on-error", () => {
    expect(CI_YML).toMatch(/advisory-unit-shards:/);
    expect(CI_YML).toMatch(/shard:\s*\[1,\s*2,\s*3,\s*4,\s*5,\s*6,\s*7,\s*8\]/);
    const jobIdx = CI_YML.indexOf("advisory-unit-shards:");
    const jobSlice = CI_YML.slice(jobIdx, jobIdx + 600);
    expect(jobSlice).toMatch(/continue-on-error:\s*true/);
    expect(jobSlice).toMatch(/timeout-minutes:\s*\d+/);
  });

  it("advisory runs only when publish_gate is not true (boolean input)", () => {
    const jobIdx = CI_YML.indexOf("advisory-unit-shards:");
    const jobSlice = CI_YML.slice(jobIdx, jobIdx + 600);
    // Boolean reusable-workflow input: compare to boolean true, not
    // the string 'true'. Push/PR: input defaults false -> runs.
    // Publish callers pass true -> skipped entirely.
    expect(jobSlice).toMatch(/if:\s*inputs\.publish_gate\s*!=\s*true/);
  });

  it("advisory empty shard: explicit error, never unfiltered vitest", () => {
    // In a bare temp dir the shard script is absent, so $files is
    // empty: the step must fail explicitly BEFORE cd/vitest.
    const script = extractRunScript(CI_YML, "Advisory unit tests");
    const res = runShell(script, { cwd: tempDir(), env: { SHARD: "1" } });
    expect(res.status).toBe(1);
    expect(res.out).toMatch(/::error::.*(empty|no advisory)/i);
  });

  it("advisory artifact name is unique per run attempt (rerun-safe)", () => {
    expect(CI_YML).toMatch(
      /name:\s*advisory-shard-\$\{\{\s*matrix\.shard\s*\}\}-log[^\n]*\$\{\{\s*github\.run_attempt\s*\}\}/
    );
  });

  it("pin gate step runs in the test job before install", () => {
    const gateIdx = CI_YML.indexOf("check-workflow-pins.mjs");
    const installIdx = CI_YML.indexOf("npm ci");
    expect(gateIdx).toBeGreaterThan(-1);
    expect(installIdx).toBeGreaterThan(gateIdx);
  });
});

describe("ci-advisory-shard: deterministic partition of non-allowlist", () => {
  const all = Array.from({ length: 40 }, (_, i) =>
    `unit/t${String(i).padStart(2, "0")}.test.js`
  );
  const allowlist = ["unit/t00.test.js", "unit/t01.test.js", "unit/t02.test.js"];

  it("union of 8 shards = non-allowlist, disjoint, deterministic", async () => {
    const { shardFiles } = await loadShard();
    const shards = Array.from({ length: 8 }, (_, i) =>
      shardFiles(all, allowlist, i + 1, 8)
    );
    const union = shards.flat();
    expect(new Set(union).size).toBe(union.length); // disjoint
    expect([...union].sort()).toEqual(
      all.filter((f) => !allowlist.includes(f)).sort()
    );
    // Deterministic: same input (even shuffled) -> same shards.
    const shuffled = [...all].reverse();
    for (let i = 0; i < 8; i++) {
      expect(shardFiles(shuffled, allowlist, i + 1, 8)).toEqual(shards[i]);
    }
    // Balanced round-robin: shard sizes differ by at most 1.
    const sizes = shards.map((s) => s.length);
    expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1);
  });

  it("excludes opt-in live/cloud/benchmark suites (vitest defaults)", async () => {
    const { shardFiles } = await loadShard();
    const files = [
      "unit/a.test.js",
      "unit/b.live.test.js",
      "unit/c.cloud.test.js",
      "unit/db-benchmark.test.js",
    ];
    const union = Array.from({ length: 8 }, (_, i) =>
      shardFiles(files, [], i + 1, 8)
    ).flat();
    expect(union).toEqual(["unit/a.test.js"]);
  });

  it("rejects invalid shard numbers", async () => {
    const { shardFiles } = await loadShard();
    for (const bad of [0, 9, -1, 1.5, NaN, "x", undefined]) {
      expect(() => shardFiles(all, allowlist, bad, 8)).toThrow();
    }
    expect(() => shardFiles(all, allowlist, 1, 0)).toThrow();
  });

  it("CLI: empty shard is an explicit error, not empty stdout success", () => {
    // Fixture repo where every unit file is allowlisted: shard 1 is
    // empty and the CLI must exit nonzero saying so (an empty list
    // reaching vitest would run the whole suite unfiltered).
    const dir = tempDir();
    fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
    fs.mkdirSync(path.join(dir, ".github/workflows"), { recursive: true });
    fs.mkdirSync(path.join(dir, "tests/unit"), { recursive: true });
    fs.copyFileSync(
      path.join(REPO_ROOT, "scripts/ci-advisory-shard.mjs"),
      path.join(dir, "scripts/ci-advisory-shard.mjs")
    );
    fs.writeFileSync(
      path.join(dir, ".github/workflows/ci.yml"),
      "for f in unit/only.test.js; do echo $f; done\n"
    );
    fs.writeFileSync(path.join(dir, "tests/unit/only.test.js"), "// x\n");
    const res = spawnSync(
      process.execPath,
      [path.join(dir, "scripts/ci-advisory-shard.mjs"), "1", "8"],
      { encoding: "utf-8", timeout: 30000 }
    );
    expect(res.status).not.toBe(0);
    expect(`${res.stdout}${res.stderr}`).toMatch(/empty/i);
  });

  it("real repo: union = non-allowlist minus opt-in, disjoint", async () => {
    const { parseAllowlist, shardFiles } = await loadShard();
    const allow = parseAllowlist(CI_YML);
    expect(allow.length).toBeGreaterThanOrEqual(73);
    expect(new Set(allow).size).toBe(allow.length); // no duplicates
    const onDisk = fs
      .readdirSync(path.join(REPO_ROOT, "tests/unit"))
      .filter((f) => f.endsWith(".test.js"))
      .map((f) => `unit/${f}`);
    // Every allowlist entry exists on this ref (push/PR strictness).
    for (const f of allow) expect(onDisk).toContain(f);
    const optIn = (f) =>
      f.endsWith(".live.test.js") ||
      f.endsWith(".cloud.test.js") ||
      f === "unit/db-benchmark.test.js";
    const expected = onDisk
      .filter((f) => !allow.includes(f) && !optIn(f))
      .sort();
    const shards = Array.from({ length: 8 }, (_, i) =>
      shardFiles(onDisk, allow, i + 1, 8)
    );
    const union = shards.flat();
    expect(new Set(union).size).toBe(union.length);
    expect([...union].sort()).toEqual(expected);
    // Invariant, not a count pin: advisory shrinks as tranches promote
    // files to the allowlist (424 -> 391 on 21 Dec 2026), so only the
    // partition identity and non-emptiness are asserted.
    expect(expected.length).toBe(
      onDisk.length - allow.length - onDisk.filter(optIn).length
    );
    expect(expected.length).toBeGreaterThan(0);
  });
});

describe("darwin-arm64: experimental terpisah, bukan racun gate CI", () => {
  // 19 Dec 2026 (e7b404a1): darwin-arm64 dinyatakan experimental
  // continue-on-error karena kapasitas runner macOS arm64. Tapi
  // cancelled "not acquired by Runner" TIDAK ditelan
  // continue-on-error: conclusion run CI tetap failure walau job
  // test hijau (#177-#182, 21 Dec 2026, label macos-latest yang
  // sama hijau #168-#176 hari yang sama = kapasitas, bukan label
  // usang). Fix akar: darwin dicoba di workflow sendiri yang
  // sungguh non-blocking; matrix CI sisanya tetap blocking.
  it("ci.yml rust-binaries: 3 target blocking, tanpa darwin/macos", () => {
    const idx = CI_YML.indexOf("rust-binaries:");
    expect(idx).toBeGreaterThan(-1);
    const end = CI_YML.indexOf("advisory-unit-shards:", idx);
    const job = CI_YML.slice(idx, end)
      .split("\n")
      .filter((l) => !l.trimStart().startsWith("#"))
      .join("\n");
    for (const target of ["linux-x64-gnu", "linux-arm64-gnu", "win32-x64"]) {
      expect(job).toContain(`target: ${target}`);
    }
    expect(job).not.toMatch(/darwin/);
    expect(job).not.toMatch(/macos/);
    expect(job).not.toMatch(/experimental/);
    expect(job).not.toMatch(/continue-on-error/);
    expect(job).toMatch(/needs:\s*dashboard-build/);
    expect(job).toMatch(/fail-fast:\s*false/);
  });

  it("workflow darwin sendiri: macos-15 arm64, dicoba tiap push", () => {
    const p = path.join(REPO_ROOT, ".github/workflows/darwin-arm64.yml");
    expect(fs.existsSync(p), "darwin-arm64.yml exists").toBe(true);
    const yml = fs
      .readFileSync(p, "utf-8")
      .split("\n")
      .filter((l) => !l.trimStart().startsWith("#"))
      .join("\n");
    // macos-15 = arm64 (sama bentuk dgn macos-latest=macos-26),
    // pool berbeda dari yang gagal acquire 6x beruntun; label
    // versi eksplisit, bukan floating latest.
    expect(yml).toMatch(/runs-on:\s*macos-15\s*$/m);
    expect(yml).not.toMatch(/macos-latest/);
    expect(yml).toMatch(/branches:\s*\[rebuild, main, master\]/);
    expect(yml).toMatch(/workflow_dispatch:/);
    expect(yml).toMatch(/needs:\s*dashboard-build/);
    expect(yml).toMatch(/name:\s*yur-sidecar-darwin-arm64/);
    expect(yml).toMatch(/cargo build --locked --release/);
    expect(yml).toMatch(/embed smoke OK \(darwin-arm64\)/);
    // Non-blocking sungguhan = workflow terpisah dari gate CI/
    // publish; tidak ada caller publish yang memanggilnya.
    for (const caller of [PUBLISH_NPM_YML, DOCKER_PUBLISH_YML]) {
      expect(caller).not.toMatch(/darwin-arm64\.yml/);
      expect(caller).not.toMatch(/yur-sidecar-darwin/);
    }
  });
});

describe("ci-advisory-report: 1 anotasi per shard gagal, redacted, non-blocking", () => {
  async function loadReport() {
    return import("../../scripts/ci-advisory-report.mjs");
  }
  const fixture = () => ({
    numTotalTests: 5,
    numPassedTests: 2,
    numFailedTests: 3,
    testResults: [
      {
        name: "/home/runner/work/yurrouter/tests/unit/zeta.test.js",
        status: "failed",
        message: "",
        assertionResults: [
          {
            fullName: "zeta rejects Bearer abcdefghijklmnop",
            status: "failed",
            failureMessages: [
              "\u001b[31mError: api_key=\"sk-proj-1234567890abcdef\" token:8192 user@example.com https://user:pass@host.example/x /home/runner/secret.txt\nsecond line ghp_1234567890abcdefghij",
            ],
          },
          {
            fullName: "zeta rejects Bearer abcdefghijklmnop",
            status: "failed",
            failureMessages: [
              "\u001b[31mError: api_key=\"sk-proj-1234567890abcdef\" token:8192 user@example.com https://user:pass@host.example/x /home/runner/secret.txt\nsecond line ghp_1234567890abcdefghij",
            ],
          },
        ],
      },
      {
        name: "C:\\work\\tests\\unit\\alpha.test.js",
        status: "failed",
        message: "suite boom password=hunter2secret AKIA1234567890ABCDEF",
        assertionResults: [],
      },
      {
        name: "/etc/passwd",
        status: "failed",
        message: "",
        assertionResults: [
          {
            fullName: "outside |pipe| `tick` <tag>",
            status: "failed",
            failureMessages: ["xoxb-1234567890-abcdefghij github_pat_1234567890abcdefghij Basic dXNlcjpwYXNz"],
          },
        ],
      },
    ],
  });

  it("extractFailures: assertion+suite, dedupe, sort, first line, redacted", async () => {
    const { extractFailures, normalizePath, redact } = await loadReport();
    const failures = extractFailures(fixture());
    expect(failures).toHaveLength(3); // dup zeta collapsed
    expect(failures.map((f) => f.file)).toEqual([
      null,
      "tests/unit/alpha.test.js",
      "tests/unit/zeta.test.js",
    ]);
    const zeta = failures.find((f) => f.file?.endsWith("zeta.test.js"));
    expect(zeta.message).not.toContain("second line");
    expect(zeta.message).toContain("token:8192"); // numeric token intact
    for (const secret of [
      "sk-proj-1234567890abcdef", "user@example.com", "user:pass@",
      "/home/runner/secret.txt", "abcdefghijklmnop", "hunter2secret",
      "AKIA1234567890ABCDEF", "xoxb-1234567890", "github_pat_1234567890",
      "dXNlcjpwYXNz",
    ]) {
      expect(JSON.stringify(failures), secret).not.toContain(secret);
    }
    expect(normalizePath("/x/tests/unit/a-b.test.js")).toBe("tests/unit/a-b.test.js");
    expect(normalizePath("unit/a.test.js")).toBe("tests/unit/a.test.js");
    expect(normalizePath("/x/src/evil.test.js")).toBeNull();
    expect(normalizePath("tests/unit/../evil.test.js")).toBeNull();
    expect(normalizePath("tests/unit/a.test.js:1:2")).toBeNull();
    expect(redact("'client-secret': 'abc123secret'")).not.toContain("abc123secret");
    expect(redact("access-token=abc123secret")).not.toContain("abc123secret");
    expect(redact("token: 8192")).toContain("8192");
  });

  it("escapeData/escapeProperty sesuai workflow commands", async () => {
    const { escapeData, escapeProperty } = await loadReport();
    expect(escapeData("100%\r\nnext")).toBe("100%25%0D%0Anext");
    expect(escapeProperty("a:b,c%d\re\nf")).toBe("a%3Ab%2Cc%25d%0De%0Af");
  });

  it("annotation: tepat 1 ::error, title shard, maks 8 entri, cap ~900, overflow", async () => {
    const { buildAnnotation } = await loadReport();
    const failures = Array.from({ length: 20 }, (_, i) => ({
      file: `tests/unit/f${String(i).padStart(2, "0")}.test.js`,
      test: `test ${i} ${"x".repeat(120)}`,
      message: "boom",
    }));
    const line = buildAnnotation({ shard: 3, total: 8, exitCode: 1, failures });
    expect(line.match(/::error/g)).toHaveLength(1);
    expect(line).toContain("title=advisory shard 3/8 FAIL");
    expect(line).toContain("file=tests/unit/f00.test.js");
    expect(line).toContain("20 failed test(s) in 20 file(s)");
    expect(line).toContain("+12 more");
    expect(line).toContain("(non-blocking)");
    expect(line.length).toBeLessThanOrEqual(1000);
    expect(line).not.toContain("\n");
    // Unsafe first file: no file= property at all.
    const unsafe = buildAnnotation({
      shard: 1, total: 8, exitCode: 1,
      failures: [{ file: null, test: "t", message: "m" }],
    });
    expect(unsafe).not.toContain("file=");
  });

  it("summary: tabel maks 50 baris ter-escape; PASS hitungan nol anotasi", async () => {
    const { buildSummary } = await loadReport();
    const failures = Array.from({ length: 80 }, (_, i) => ({
      file: "tests/unit/a.test.js",
      test: `t${i} |x| \`y\` <z>`,
      message: "m | ` < >",
    }));
    const fail = buildSummary({ shard: 2, total: 8, exitCode: 1, failures, report: fixture() });
    expect(fail.split("\n").filter(Boolean).length).toBeLessThanOrEqual(50);
    expect(fail).toContain("| File | Test | Error |");
    expect(fail).not.toContain("<z>");
    expect(fail).not.toContain("`y`");
    const pass = buildSummary({ shard: 2, total: 8, exitCode: 0, failures: [], report: fixture() });
    expect(pass).toContain("PASS");
    expect(pass).toContain("5");
    expect(pass).not.toContain("::error");
  });

  function runReportCli(args, cwd) {
    return spawnSync(
      process.execPath,
      [path.join(REPO_ROOT, "scripts/ci-advisory-report.mjs"), ...args],
      { cwd, encoding: "utf-8", timeout: 30000 }
    );
  }

  it("CLI: gagal -> 1 anotasi + summary append, exit selalu 0", () => {
    const dir = tempDir();
    const json = path.join(dir, "r.json");
    const summary = path.join(dir, "summary.md");
    fs.writeFileSync(json, JSON.stringify(fixture()));
    fs.writeFileSync(summary, "preexisting\n");
    const res = runReportCli(
      ["--shard", "4", "--total", "8", "--exit-code", "1", "--json", json, "--summary", summary],
      dir
    );
    expect(res.status).toBe(0);
    expect(res.stdout.match(/::error/g)).toHaveLength(1);
    expect(res.stdout).toContain("title=advisory shard 4/8 FAIL");
    const md = fs.readFileSync(summary, "utf-8");
    expect(md).toContain("preexisting");
    expect(md).toContain("| File | Test | Error |");
  });

  it("CLI PASS: nol anotasi, summary hitungan, exit 0", () => {
    const dir = tempDir();
    const json = path.join(dir, "r.json");
    const summary = path.join(dir, "summary.md");
    fs.writeFileSync(json, JSON.stringify({ numTotalTests: 7, numPassedTests: 7, numFailedTests: 0, testResults: [] }));
    const res = runReportCli(
      ["--shard", "1", "--total", "8", "--exit-code", "0", "--json", json, "--summary", summary],
      dir
    );
    expect(res.status).toBe(0);
    expect(res.stdout).not.toContain("::error");
    expect(fs.readFileSync(summary, "utf-8")).toContain("PASS");
  });

  it("CLI fallback exit!=0: missing/empty/invalid/oversize/no-failures = 1 ::error, exit 0", () => {
    const cases = [];
    const dir = tempDir();
    cases.push(path.join(dir, "missing.json"));
    const empty = path.join(dir, "empty.json");
    fs.writeFileSync(empty, "");
    cases.push(empty);
    const invalid = path.join(dir, "invalid.json");
    fs.writeFileSync(invalid, "{nope");
    cases.push(invalid);
    const noFail = path.join(dir, "nofail.json");
    fs.writeFileSync(noFail, JSON.stringify({ numFailedTests: 0, testResults: [] }));
    cases.push(noFail);
    const big = path.join(dir, "big.json");
    fs.writeFileSync(big, "");
    fs.truncateSync(big, 32 * 1024 * 1024 + 1);
    cases.push(big);
    for (const json of cases) {
      const res = runReportCli(
        ["--shard", "5", "--total", "8", "--exit-code", "2", "--json", json, "--summary", path.join(dir, "s.md")],
        dir
      );
      expect(res.status, json).toBe(0);
      expect(res.stdout.match(/::error/g), json).toHaveLength(1);
      expect(res.stdout, json).toContain("title=advisory shard 5/8 FAIL");
      expect(res.stdout, json).toContain("(non-blocking)");
    }
  });

  it("REVISE-P1: nama/pesan/suite 100k slice sebelum redact, cepat + cap semua jalur", async () => {
    const { extractFailures, buildAnnotation, buildSummary } = await loadReport();
    const longQuote = `password="${"a".repeat(100000)}`;
    const plain = "x".repeat(100000);
    const t0 = Date.now();
    const failures = extractFailures({
      testResults: [
        {
          name: "/x/tests/unit/a.test.js",
          status: "failed",
          assertionResults: [
            { fullName: longQuote, status: "failed", failureMessages: [plain] },
          ],
        },
        {
          name: "/x/tests/unit/b.test.js",
          status: "failed",
          message: longQuote,
          assertionResults: [],
        },
      ],
    });
    // Jalur langsung buildAnnotation/buildSummary juga tidak boleh
    // me-redact teks 100k utuh (file/test/message/fallbackReason).
    const ann = buildAnnotation({
      shard: 1, total: 8, exitCode: 1,
      failures: [{ file: "tests/unit/a.test.js", test: plain, message: plain }],
    });
    const sum = buildSummary({
      shard: 1, total: 8, exitCode: 1,
      failures: [{ file: plain, test: plain, message: longQuote }],
      report: fixture(),
    });
    const elapsed = Date.now() - t0;
    expect(elapsed).toBeLessThan(2000);
    expect(failures).toHaveLength(2);
    for (const f of failures) {
      expect(f.test.length).toBeLessThanOrEqual(650);
      expect(f.message.length).toBeLessThanOrEqual(650);
    }
    expect(JSON.stringify(failures)).not.toContain("a".repeat(700));
    expect(JSON.stringify(failures)).not.toContain("x".repeat(700));
    expect(ann.length).toBeLessThanOrEqual(1000);
    for (const line of sum.split("\n")) {
      expect(line.length).toBeLessThanOrEqual(700);
    }
  });

  it("REVISE-P2: Bearer/Basic berkutip, JWT polos, sufiks _key, file: path absen di anotasi+summary", async () => {
    const { extractFailures, buildAnnotation, buildSummary, redact } = await loadReport();
    const jwt =
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJVadQssw5c";
    const shapes = [
      ['Bearer "bearerquotedsecret123"', "bearerquotedsecret123"],
      ["Bearer 'bearersinglequoted123'", "bearersinglequoted123"],
      ['Basic "basicquotedsecret123"', "basicquotedsecret123"],
      [`jwt ${jwt}`, "SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJVadQssw5c"],
      [`jwt ${jwt}`, "eyJzdWIiOiIxMjM0NTY3ODkwIn0"],
      ["secret_key=secretkeyvalue123", "secretkeyvalue123"],
      ["private_key: privatekeyvalue123", "privatekeyvalue123"],
      ['access_key="accesskeyvalue123"', "accesskeyvalue123"],
      ['"secret_key": "jsonsecretkey123"', "jsonsecretkey123"],
      ["signing_key=signingkeyvalue123", "signingkeyvalue123"],
      ["file:///home/runner/filesecret.txt", "filesecret"],
      ["file:/home/runner/filesecret2.txt", "filesecret2"],
    ];
    for (const [shape, secret] of shapes) {
      const failures = extractFailures({
        testResults: [
          {
            name: "/x/tests/unit/a.test.js",
            status: "failed",
            assertionResults: [
              {
                fullName: `token:8192 t ${shape}`,
                status: "failed",
                failureMessages: [`token:8192 m ${shape}`],
              },
            ],
          },
        ],
      });
      const ann = buildAnnotation({ shard: 1, total: 8, exitCode: 1, failures });
      const sum = buildSummary({
        shard: 1, total: 8, exitCode: 1, failures, report: fixture(),
      });
      expect(JSON.stringify(failures), shape).not.toContain(secret);
      expect(ann, shape).not.toContain(secret);
      expect(sum, shape).not.toContain(secret);
      // Numerik bukan secret: token:8192 tetap utuh di semua jalur.
      expect(failures[0].test, shape).toContain("token:8192");
      expect(failures[0].message, shape).toContain("token:8192");
      expect(ann, shape).toContain("token:8192");
      expect(sum, shape).toContain("token:8192");
    }
    expect(redact("token:8192")).toContain("token:8192");
    expect(redact("secret_key:8192")).toContain("8192");
  });

  it("REVISE-P3a: counts summary finite semua angka + link/image markdown ter-escape di sel", async () => {
    const { buildSummary } = await loadReport();
    const failures = [
      {
        file: "tests/unit/a.test.js",
        test: "[click](https://evil.example) ![img](https://evil.example/i.png)",
        message: "[x](https://evil.example) ![y](https://evil.example/j.png)",
      },
    ];
    const badReports = [
      { numTotalTests: 5, numPassedTests: "[p](https://evil.example)", numFailedTests: 1 },
      { numTotalTests: 5, numPassedTests: 4, numFailedTests: Infinity },
      { numTotalTests: NaN, numPassedTests: 4, numFailedTests: 1 },
      { numTotalTests: "5", numPassedTests: "4", numFailedTests: "1" },
      { numTotalTests: 5, numPassedTests: 4 },
      { numTotalTests: 5, numPassedTests: null, numFailedTests: 1 },
    ];
    for (const report of badReports) {
      const sum = buildSummary({ shard: 1, total: 8, exitCode: 1, failures, report });
      expect(sum).not.toContain("Infinity");
      expect(sum).not.toContain("NaN");
      expect(sum).not.toContain("[p](");
      expect(sum).toContain("1 failed test(s) parsed");
      // Link/image markdown di sel tidak boleh jadi link/image aktif,
      // dan URL polosnya tidak boleh autolink.
      expect(sum).not.toContain("[click](");
      expect(sum).not.toContain("![img](");
      expect(sum).not.toContain("[x](");
      expect(sum).not.toContain("![y](");
      expect(sum).not.toContain("https://evil.example");
      expect(sum).toContain("\\[click\\]");
    }
    const passBad = buildSummary({
      shard: 1, total: 8, exitCode: 0, failures: [],
      report: { numTotalTests: 5, numPassedTests: "[p](https://evil.example)", numFailedTests: 0 },
    });
    expect(passBad).toContain("PASS");
    expect(passBad).not.toContain("evil.example");
    // Counts valid tetap ditampilkan persis.
    const ok = buildSummary({ shard: 1, total: 8, exitCode: 1, failures, report: fixture() });
    expect(ok).toContain("2 passed, 3 failed, 5 total");
  });

  it("REVISE-P3b: fallbackReason di-cap + ter-redact di anotasi+summary", async () => {
    const { buildAnnotation, buildSummary } = await loadReport();
    const reason =
      `Bearer "fallbacksecret123" [click](https://evil.example) ${"y".repeat(100000)}`;
    const t0 = Date.now();
    const ann = buildAnnotation({ shard: 1, total: 8, exitCode: 1, fallbackReason: reason });
    const sum = buildSummary({ shard: 1, total: 8, exitCode: 1, fallbackReason: reason });
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(ann.length).toBeLessThanOrEqual(1000);
    expect(ann).not.toContain("fallbacksecret123");
    expect(ann).not.toContain("y".repeat(700));
    expect(ann.match(/::error/g)).toHaveLength(1);
    expect(sum.length).toBeLessThanOrEqual(1000);
    expect(sum).not.toContain("fallbacksecret123");
    expect(sum).not.toContain("y".repeat(700));
    expect(sum).not.toContain("[click](");
    expect(sum).not.toContain("https://evil.example");
  });

  it("REVISE2-P2: camelCase *Key + plain key + Bearer/Basic [:=]/backtick + escaped quote absen; monkey/token utuh", async () => {
    const { extractFailures, buildAnnotation, buildSummary, redact } = await loadReport();
    const shapes = [
      // Generik camelCase *Key (K kapital).
      ["myCustomKey=camelBareSecret123", "camelBareSecret123"],
      ["fooKey: camelColonSecret123", "camelColonSecret123"],
      ['"fooKey": "camelJsonSecret123"', "camelJsonSecret123"],
      ["customKey='camelSingleSecret123'", "camelSingleSecret123"],
      // Plain key assignment JSON/bare.
      ['"key": "plainJsonSecret123"', "plainJsonSecret123"],
      ["key=plainBareSecret123", "plainBareSecret123"],
      ["key: plainColonSecret123", "plainColonSecret123"],
      ["'key': 'plainSingleSecret123'", "plainSingleSecret123"],
      // Bearer/Basic pemisah opsional [:=] + quote backtick.
      ["Bearer: bearerColonSecret123", "bearerColonSecret123"],
      ["Bearer=bearerEqSecret123", "bearerEqSecret123"],
      ["Bearer `bearerTickSecret123`", "bearerTickSecret123"],
      ["Basic: `basicTickSecret123`", "basicTickSecret123"],
      ["Bearer:`bearerColonTickSecret123`", "bearerColonTickSecret123"],
      ['Basic="basicEqQuotedSecret123"', "basicEqQuotedSecret123"],
      // Escaped quote di dalam quoted value tidak mengakhiri value.
      ['"password": "a b\\" jsonEscapedSecret123 c"', "jsonEscapedSecret123"],
      ["api_key='a b\\' singleEscapedSecret123 c'", "singleEscapedSecret123"],
      ['Bearer "a\\" bearerEscapedSecret123"', "bearerEscapedSecret123"],
    ];
    for (const [shape, secret] of shapes) {
      const failures = extractFailures({
        testResults: [
          {
            name: "/x/tests/unit/a.test.js",
            status: "failed",
            assertionResults: [
              {
                fullName: `token:8192 monkey=banana123 t ${shape}`,
                status: "failed",
                failureMessages: [`token:8192 monkey=banana123 m ${shape}`],
              },
            ],
          },
        ],
      });
      const ann = buildAnnotation({ shard: 1, total: 8, exitCode: 1, failures });
      const sum = buildSummary({
        shard: 1, total: 8, exitCode: 1, failures, report: fixture(),
      });
      expect(JSON.stringify(failures), shape).not.toContain(secret);
      expect(ann, shape).not.toContain(secret);
      expect(sum, shape).not.toContain(secret);
      // Bukan secret: token numerik + monkey (key huruf kecil di
      // dalam kata) tetap utuh di semua jalur.
      expect(failures[0].test, shape).toContain("token:8192");
      expect(failures[0].test, shape).toContain("monkey=banana123");
      expect(failures[0].message, shape).toContain("token:8192");
      expect(failures[0].message, shape).toContain("monkey=banana123");
      expect(ann, shape).toContain("token:8192");
      expect(ann, shape).toContain("monkey=banana123");
      expect(sum, shape).toContain("token:8192");
      expect(sum, shape).toContain("monkey=banana123");
    }
    expect(redact("monkey=banana123 turkey: gobble123")).toContain("monkey=banana123");
    expect(redact("monkey=banana123 turkey: gobble123")).toContain("turkey: gobble123");
    expect(redact('"monkey": "banana123"')).toContain("banana123");
    expect(redact("keyboard: layout123")).toContain("layout123");
    expect(redact("token:8192")).toContain("token:8192");
  });

  it("REVISE2-P3: www. autolink netral + file:C:/ + file:relative redact + cap sesudah escape", async () => {
    const { extractFailures, buildAnnotation, buildSummary } = await loadReport();
    const shapes = [
      ["file:C:/Users/runner/winFileSecret123.txt", "winFileSecret123"],
      ["file:relative/dir/relFileSecret123.txt", "relFileSecret123"],
      ["file:relativeFileSecret123.txt", "relativeFileSecret123"],
    ];
    for (const [shape, secret] of shapes) {
      const failures = extractFailures({
        testResults: [
          {
            name: "/x/tests/unit/a.test.js",
            status: "failed",
            assertionResults: [
              {
                fullName: `token:8192 t ${shape}`,
                status: "failed",
                failureMessages: [`token:8192 m ${shape}`],
              },
            ],
          },
        ],
      });
      const ann = buildAnnotation({ shard: 1, total: 8, exitCode: 1, failures });
      const sum = buildSummary({
        shard: 1, total: 8, exitCode: 1, failures, report: fixture(),
      });
      expect(JSON.stringify(failures), shape).not.toContain(secret);
      expect(ann, shape).not.toContain(secret);
      expect(sum, shape).not.toContain(secret);
      expect(ann, shape).toContain("token:8192");
      expect(sum, shape).toContain("token:8192");
    }
    // www. polos di sel summary tidak boleh autolink.
    const wwwSum = buildSummary({
      shard: 1, total: 8, exitCode: 1,
      failures: [
        {
          file: "tests/unit/a.test.js",
          test: "see www.evil.example/x",
          message: "see WWW.evil2.example/y",
        },
      ],
      report: fixture(),
    });
    expect(wwwSum).not.toContain("www.evil.example");
    expect(wwwSum).not.toContain("WWW.evil2.example");
    expect(wwwSum).toContain("www&#46;evil.example");
    // Cap anotasi sesudah escapeData: nama %x600 tidak meledak
    // jadi %25x600 (~1800 char).
    const pctFailures = extractFailures({
      testResults: [
        {
          name: "/x/tests/unit/a.test.js",
          status: "failed",
          assertionResults: [
            { fullName: "%".repeat(600), status: "failed", failureMessages: ["boom"] },
          ],
        },
      ],
    });
    const pctAnn = buildAnnotation({ shard: 1, total: 8, exitCode: 1, failures: pctFailures });
    expect(pctAnn.length).toBeLessThanOrEqual(1000);
    expect(pctAnn.match(/::error/g)).toHaveLength(1);
    const pctDirect = buildAnnotation({
      shard: 1, total: 8, exitCode: 1,
      failures: [{ file: "tests/unit/a.test.js", test: "%".repeat(600), message: "m" }],
    });
    expect(pctDirect.length).toBeLessThanOrEqual(1000);
    const pctFallback = buildAnnotation({
      shard: 1, total: 8, exitCode: 1, fallbackReason: "%".repeat(600),
    });
    expect(pctFallback.length).toBeLessThanOrEqual(1000);
    // Cap sel summary sesudah escapeCell: escape yang mengembang
    // (&#96; / &lt; / \[) tidak melewati cap sel 80/160/200.
    const cellSum = buildSummary({
      shard: 1, total: 8, exitCode: 1,
      failures: [
        { file: "[".repeat(80), test: "`".repeat(160), message: "<".repeat(200) },
      ],
      report: fixture(),
    });
    const row = cellSum.split("\n").find((l) => l.startsWith("| \\["));
    expect(row).toBeTruthy();
    const cells = row.split(" | ").map((c) => c.replace(/^\| /, "").replace(/ \|$/, ""));
    expect(cells).toHaveLength(3);
    expect(cells[0].length).toBeLessThanOrEqual(80);
    expect(cells[1].length).toBeLessThanOrEqual(160);
    expect(cells[2].length).toBeLessThanOrEqual(200);
    expect(row.length).toBeLessThanOrEqual(450);
  });

  it("REVISE3-P1: quoted value tak tertutup penuh backslash tidak eksponensial; escaped quote tetap redact", async () => {
    const { extractFailures, buildAnnotation, buildSummary, redact } = await loadReport();
    // Alternasi quoted lama (\\.|(?!\2).)* tumpang tindih di
    // backslash: value tak tertutup \a\a\a... meledak eksponensial
    // (probe: 25 pasang 3 dtk, 30 pasang >30 dtk) walau sudah
    // di-slice 600 char. Pin: \a x200 + bentuk ~600 char, jalur
    // assignment DAN Bearer, selesai <2 dtk semua jalur.
    const shapes = [
      `password="${"\\a".repeat(200)}`,
      `password="${"\\a".repeat(295)}`,
      `Bearer "${"\\a".repeat(200)}`,
      `Bearer "${"\\a".repeat(295)}`,
      `api_key='${"\\a".repeat(200)}`,
    ];
    const t0 = Date.now();
    for (const shape of shapes) {
      const failures = extractFailures({
        testResults: [
          {
            name: "/x/tests/unit/a.test.js",
            status: "failed",
            assertionResults: [
              { fullName: shape, status: "failed", failureMessages: [shape] },
            ],
          },
        ],
      });
      const ann = buildAnnotation({ shard: 1, total: 8, exitCode: 1, failures });
      const sum = buildSummary({
        shard: 1, total: 8, exitCode: 1, failures, report: fixture(),
      });
      expect(ann.length, shape.slice(0, 20)).toBeLessThanOrEqual(1000);
      expect(sum.length, shape.slice(0, 20)).toBeLessThanOrEqual(1000);
      expect(redact(shape), shape.slice(0, 20)).not.toContain("\\a".repeat(50));
    }
    expect(Date.now() - t0).toBeLessThan(2000);
    // Escaped quote di dalam value tetap tidak mengakhiri value
    // (spasi sesudah \" supaya bare-fallback tidak menutupi).
    expect(redact('password="a \\" escapedSecret123 b" tail')).not.toContain(
      "escapedSecret123"
    );
    expect(redact('Bearer "a \\" bearerEscaped123 b" tail')).not.toContain(
      "bearerEscaped123"
    );
    expect(redact("api_key='a \\' singleEscaped123 b' tail")).not.toContain(
      "singleEscaped123"
    );
  });

  it("REVISE3-P2: KEY= dan \"KEY\": redact; MONKEY/TURKEY utuh semua jalur", async () => {
    const { extractFailures, buildAnnotation, buildSummary, redact } = await loadReport();
    const shapes = [
      ["KEY=upperKeySecret123", "upperKeySecret123"],
      ['"KEY": "upperJsonKeySecret123"', "upperJsonKeySecret123"],
      ["Key=mixedKeySecret123", "mixedKeySecret123"],
      ["kEy: mixed2KeySecret123", "mixed2KeySecret123"],
      ["'KEY': 'upperSingleKeySecret123'", "upperSingleKeySecret123"],
    ];
    for (const [shape, secret] of shapes) {
      const failures = extractFailures({
        testResults: [
          {
            name: "/x/tests/unit/a.test.js",
            status: "failed",
            assertionResults: [
              {
                fullName: `MONKEY=banana123 TURKEY: dinner123 t ${shape}`,
                status: "failed",
                failureMessages: [`MONKEY=banana123 TURKEY: dinner123 m ${shape}`],
              },
            ],
          },
        ],
      });
      const ann = buildAnnotation({ shard: 1, total: 8, exitCode: 1, failures });
      const sum = buildSummary({
        shard: 1, total: 8, exitCode: 1, failures, report: fixture(),
      });
      expect(JSON.stringify(failures), shape).not.toContain(secret);
      expect(ann, shape).not.toContain(secret);
      expect(sum, shape).not.toContain(secret);
      // MONKEY/TURKEY bukan assignment key: utuh di semua jalur.
      expect(failures[0].test, shape).toContain("MONKEY=banana123");
      expect(failures[0].test, shape).toContain("TURKEY: dinner123");
      expect(failures[0].message, shape).toContain("MONKEY=banana123");
      expect(ann, shape).toContain("MONKEY=banana123");
      expect(sum, shape).toContain("MONKEY=banana123");
      expect(sum, shape).toContain("TURKEY: dinner123");
    }
    expect(redact("MONKEY=banana123")).toContain("MONKEY=banana123");
    expect(redact("TURKEY: dinner123")).toContain("TURKEY: dinner123");
    expect(redact('"MONKEY": "banana123"')).toContain("banana123");
    expect(redact("KEY=8192")).toContain("8192");
  });

  it("REVISE3-P3: assignment backtick value berspasi redact utuh semua jalur", async () => {
    const { extractFailures, buildAnnotation, buildSummary, redact } = await loadReport();
    const shapes = [
      ["fooKey=`a b tickSecret123 c`", "tickSecret123"],
      ["password=`a b tickPassSecret123 c`", "tickPassSecret123"],
      ['"api_key": `a b tickJsonSecret123 c`', "tickJsonSecret123"],
      ["KEY=`a b tickUpperSecret123 c`", "tickUpperSecret123"],
    ];
    for (const [shape, secret] of shapes) {
      const failures = extractFailures({
        testResults: [
          {
            name: "/x/tests/unit/a.test.js",
            status: "failed",
            assertionResults: [
              {
                fullName: `token:8192 t ${shape}`,
                status: "failed",
                failureMessages: [`token:8192 m ${shape}`],
              },
            ],
          },
        ],
      });
      const ann = buildAnnotation({ shard: 1, total: 8, exitCode: 1, failures });
      const sum = buildSummary({
        shard: 1, total: 8, exitCode: 1, failures, report: fixture(),
      });
      expect(JSON.stringify(failures), shape).not.toContain(secret);
      expect(ann, shape).not.toContain(secret);
      expect(sum, shape).not.toContain(secret);
      expect(failures[0].test, shape).toContain("token:8192");
      expect(ann, shape).toContain("token:8192");
      expect(sum, shape).toContain("token:8192");
    }
    expect(redact("fooKey=`a b tickSecret123 c`")).not.toContain("tickSecret123");
  });

  it("wiring ci.yml: reporter json + parser || true + exit code vitest persis", () => {
    const advIdx = CI_YML.indexOf("advisory-unit-shards:");
    const adv = CI_YML.slice(advIdx);
    expect(adv).toContain("--reporter=default --reporter=json");
    expect(adv).toContain('--outputFile.json="$RUNNER_TEMP/advisory-shard-$SHARD.json"');
    expect(adv).toContain("ci-advisory-report.mjs");
    expect(adv).toMatch(/ci-advisory-report\.mjs[^\n]*\|\| true/);
    // Parser guard: script hilang tidak mengubah exit vitest.
    expect(adv).toContain("[ -f ../scripts/ci-advisory-report.mjs ]");
    expect(adv).not.toContain("::warning::advisory shard");
    const script = extractRunScript(CI_YML, "Advisory unit tests");
    expect(script.trimEnd().endsWith('exit "$code"')).toBe(true);
    expect(script).not.toContain("${{");
    // Nol uses baru di job advisory: checkout + setup-node + upload saja.
    expect(adv.match(/^\s*(?:- )?uses:/gm)).toHaveLength(3);
    // publish_gate=true: job advisory skip total -> parser/report
    // script (belum ada di tag lama) tidak pernah jalan di sana;
    // checkout advisory ref yang sama dengan definisi CI ini.
    expect(adv).toMatch(/if:\s*inputs\.publish_gate\s*!=\s*true/);
    expect(CI_YML.indexOf("ci-advisory-report.mjs")).toBeGreaterThan(advIdx);
  });

  it("wiring ffmpeg kondisional advisory: sesudah setup-node sebelum install", () => {
    const advIdx = CI_YML.indexOf("advisory-unit-shards:");
    const adv = CI_YML.slice(advIdx);
    const setupIdx = adv.indexOf("actions/setup-node@");
    const ffmpegIdx = adv.indexOf("ffmpeg");
    const installIdx = adv.indexOf("- name: Install\n");
    expect(setupIdx).toBeGreaterThan(-1);
    expect(ffmpegIdx).toBeGreaterThan(setupIdx);
    expect(installIdx).toBeGreaterThan(ffmpegIdx);
    const script = extractRunScript(CI_YML, "Install ffmpeg");
    expect(script).toContain('node scripts/ci-advisory-shard.mjs "$SHARD" 8');
    expect(script).toMatch(/grep[^\n]*codex-stt/);
    expect(script).toContain("sudo apt-get update -qq");
    expect(script).toContain("sudo apt-get install -y -qq ffmpeg");
    expect(script).not.toContain("${{");
    expect(script).not.toMatch(/skip|command -v ffmpeg/);
    // Keputusan tercatat: transport karantina permanen advisory,
    // persisted-refresh sudah dipromosi ke allowlist job test.
    expect(adv).toMatch(/codex-stt-transport[^\n]*karantina permanen/);
    expect(adv).not.toMatch(/kandidat promosi/);
  });

  it("wiring ffmpeg job test: promosi codex-stt-persisted-refresh exact allowlist", async () => {
    const { parseAllowlist } = await loadShard();
    expect(parseAllowlist(CI_YML)).toContain(
      "unit/codex-stt-persisted-refresh.test.js"
    );
    const testJob = CI_YML.slice(
      CI_YML.indexOf("\n  test:"),
      CI_YML.indexOf("\n  rust:")
    );
    const pinGateIdx = testJob.indexOf("- name: Workflow pin gate");
    const ffmpegIdx = testJob.indexOf(
      "- name: ffmpeg kondisional (allowlist codex-stt-persisted-refresh)"
    );
    const installIdx = testJob.indexOf("- name: Install\n");
    expect(pinGateIdx).toBeGreaterThan(-1);
    expect(ffmpegIdx).toBeGreaterThan(pinGateIdx);
    expect(installIdx).toBeGreaterThan(ffmpegIdx);
    // env PUBLISH_GATE di step, bukan interpolasi di run.
    const stepBlock = testJob.slice(ffmpegIdx, testJob.indexOf("run: |", ffmpegIdx));
    expect(stepBlock).toContain("PUBLISH_GATE: ${{ inputs.publish_gate }}");
    const script = extractRunScript(CI_YML, "ffmpeg kondisional");
    // Guard script hilang: publish_gate warning-skip, selain itu error.
    expect(script).toContain("[ ! -f scripts/ci-advisory-shard.mjs ]");
    expect(script).toMatch(/PUBLISH_GATE[^\n]*true[\s\S]*::warning::[^\n]*publish_gate/);
    expect(script).toContain(
      "::error::scripts/ci-advisory-shard.mjs missing (publish_gate=$PUBLISH_GATE)"
    );
    // Deteksi exact filename lewat parseAllowlist, bukan grep longgar.
    expect(script).toContain("parseAllowlist");
    expect(script).toContain("'unit/codex-stt-persisted-refresh.test.js'");
    expect(script).not.toMatch(/grep[^\n]*codex-stt/);
    // apt identik step advisory.
    expect(script).toContain(
      "sudo apt-get update -qq && sudo apt-get install -y -qq ffmpeg"
    );
    expect(script).not.toContain("${{");
    // Tanpa skip-if-absent ffmpeg: install sungguhan atau tidak sama
    // sekali berdasar allowlist, bukan command -v.
    expect(script).not.toContain("command -v ffmpeg");
    // Parse error != tidak-di-allowlist: node exit 3 khusus untuk
    // kegagalan parse/import, shell membedakannya dari exit 1
    // (tidak di allowlist -> skip) dan gagal strict selain itu.
    expect(script).toContain("process.exit(3)");
    expect(script).toContain("|| rc=$?");
    expect(script).toMatch(/::error::[^\n]*parseAllowlist/);
  });

  it("ffmpeg job test dieksekusi: allowlist install, tanpa allowlist skip, parse error gagal strict", () => {
    const script = extractRunScript(CI_YML, "ffmpeg kondisional");
    const runCase = (shardModule) => {
      const dir = tempDir();
      fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
      fs.mkdirSync(path.join(dir, ".github/workflows"), { recursive: true });
      fs.mkdirSync(path.join(dir, "bin"), { recursive: true });
      fs.writeFileSync(path.join(dir, "scripts/ci-advisory-shard.mjs"), shardModule);
      fs.writeFileSync(path.join(dir, ".github/workflows/ci.yml"), "dummy\n");
      const sudoLog = path.join(dir, "sudo.log");
      fs.writeFileSync(
        path.join(dir, "bin/sudo"),
        `#!/bin/sh\necho "$@" >> ${JSON.stringify(sudoLog)}\n`,
        { mode: 0o755 }
      );
      const res = runShell(script, {
        cwd: dir,
        env: { PATH: `${path.join(dir, "bin")}:${process.env.PATH}` },
      });
      return { ...res, sudo: fs.existsSync(sudoLog) ? fs.readFileSync(sudoLog, "utf-8") : "" };
    };
    const inAllow = runCase(
      "export const parseAllowlist = () => ['unit/codex-stt-persisted-refresh.test.js'];\n"
    );
    expect(inAllow.status).toBe(0);
    expect(inAllow.sudo).toContain("apt-get install -y -qq ffmpeg");
    const notInAllow = runCase("export const parseAllowlist = () => [];\n");
    expect(notInAllow.status).toBe(0);
    expect(notInAllow.sudo).toBe("");
    expect(notInAllow.out).toContain("ffmpeg dilewati");
    const parseError = runCase(
      "export const parseAllowlist = () => { throw new Error('parse boom'); };\n"
    );
    expect(parseError.status).toBe(1);
    expect(parseError.sudo).toBe("");
    expect(parseError.out).toMatch(/::error::[^\n]*parseAllowlist/);
    expect(parseError.out).not.toContain("ffmpeg dilewati");
  });

  it("wiring dashboard-build: assert output HTML /v2/_app sesudah build:v2", () => {
    const job = CI_YML.slice(
      CI_YML.indexOf("\n  dashboard-build:"),
      CI_YML.indexOf("\n  rust-binaries:")
    );
    const script = extractRunScript(CI_YML, "Install + build svelte-dashboard");
    const buildIdx = script.indexOf("npm run build:v2");
    expect(buildIdx).toBeGreaterThan(-1);
    for (const html of [
      "svelte-dashboard/build/index.html",
      "svelte-dashboard/build/api-keys/index.html",
    ]) {
      // Kutip ganda DAN tunggal: HTML hasil build bisa memakai
      // salah satu; assert tidak boleh lolos buta pada kutip tunggal.
      const absIdx = script.indexOf(`grep -Eq "[\\"']/v2/_app/" ${html}`);
      const relIdx = script.indexOf(`! grep -Eq "[\\"'](\\./|\\.\\./)_app/" ${html}`);
      expect(absIdx, html).toBeGreaterThan(buildIdx);
      expect(relIdx, html).toBeGreaterThan(buildIdx);
    }
    expect(script).not.toContain("${{");
    // Nol uses baru di job dashboard-build: checkout+setup-node+upload.
    expect(job.match(/^\s*(?:- )?uses:/gm)).toHaveLength(3);
  });

  it("plugin oxc ter-anchor path repo + engines tests selaras jsdom/.nvmrc", () => {
    const vitestConfig = fs.readFileSync(
      path.join(REPO_ROOT, "tests/vitest.config.js"),
      "utf-8"
    );
    // Transform JSX hanya file di <repo>/src/shared/components/*.js:
    // prefix absolut dari __dirname, bukan regex path longgar yang
    // ikut menangkap src/shared/components milik repo/worktree lain.
    expect(vitestConfig).toContain(
      'resolve(__dirname, "../src/shared/components")'
    );
    expect(vitestConfig).toContain("startsWith(sharedComponentsPrefix)");
    expect(vitestConfig).not.toMatch(/shared\\\/components/);
    const testsPkg = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, "tests/package.json"), "utf-8")
    );
    // jsdom ^31.3.0 engines ^22.22.2 || ^24.15.0 || >=26.0.0;
    // .nvmrc 22.23.4 masuk rentang itu. engines tests tidak boleh
    // lebih longgar (>=18 lama mengizinkan node yang jsdom tolak).
    expect(testsPkg.engines.node).toBe("^22.22.2 || ^24.15.0 || >=26.0.0");
    expect(
      fs.readFileSync(path.join(REPO_ROOT, ".nvmrc"), "utf-8").trim()
    ).toBe("22.23.4");
  });
});
