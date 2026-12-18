import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  handleUsageState,
  isValidUsageStateToken,
  USAGE_STATE_PATH,
} from "../../src/lib/yur/usageState.js";
import { isValidComboInvalidateToken } from "../../src/lib/yur/comboInvalidate.js";

const STATE_TOKEN = "s".repeat(64);
const INVALIDATE_TOKEN = "i".repeat(64);

function fakeDeps(snapshot) {
  return { getUsageStateSnapshot: () => snapshot };
}

describe("kanal state usage Rust<-Node read-only", () => {
  beforeEach(() => {
    process.env.YUR_INTERNAL_STATE_TOKEN = STATE_TOKEN;
    process.env.YUR_INTERNAL_INVALIDATE_TOKEN = INVALIDATE_TOKEN;
  });
  afterEach(() => {
    delete process.env.YUR_INTERNAL_STATE_TOKEN;
    delete process.env.YUR_INTERNAL_INVALIDATE_TOKEN;
  });

  it("path internal persis", () => {
    expect(USAGE_STATE_PATH).toBe("/api/yur/internal/usage-state");
  });

  it("token state sah: snapshot v1 apa adanya", () => {
    const snapshot = {
      pending: {
        byModel: { "gpt-x (openai)": 2 },
        byAccount: { conn1: { "gpt-x (openai)": 2 } },
      },
      errorProvider: "openai",
    };
    const r = handleUsageState({ token: STATE_TOKEN }, fakeDeps(snapshot));
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ v: 1, pending: snapshot.pending, errorProvider: "openai" });
  });

  it("token absen/salah/pendek: 403 tanpa snapshot", () => {
    let called = false;
    const deps = { getUsageStateSnapshot: () => { called = true; return {}; } };
    for (const token of [null, undefined, "", "salah", STATE_TOKEN.slice(0, 63)]) {
      const r = handleUsageState({ token }, deps);
      expect(r.status).toBe(403);
      expect(r.body).toEqual({ error: "Forbidden" });
    }
    expect(called).toBe(false);
  });

  it("env token absen/pendek: tolak semua", () => {
    delete process.env.YUR_INTERNAL_STATE_TOKEN;
    expect(isValidUsageStateToken(STATE_TOKEN)).toBe(false);
    process.env.YUR_INTERNAL_STATE_TOKEN = "pendek";
    expect(isValidUsageStateToken("pendek")).toBe(false);
  });

  it("token state dan token invalidasi tidak bisa saling pakai", () => {
    expect(isValidUsageStateToken(INVALIDATE_TOKEN)).toBe(false);
    expect(isValidComboInvalidateToken(STATE_TOKEN)).toBe(false);
    expect(isValidUsageStateToken(STATE_TOKEN)).toBe(true);
    expect(isValidComboInvalidateToken(INVALIDATE_TOKEN)).toBe(true);
  });
});
