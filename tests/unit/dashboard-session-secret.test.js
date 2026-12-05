import { describe, it, expect, vi, beforeAll } from "vitest";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const mocks = vi.hoisted(() => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "yurrouter-jwt-"));
  fs.writeFileSync(path.join(dataDir, "jwt-secret"), "", { mode: 0o644 });
  return { dataDir };
});

vi.mock("@/lib/dataDir", () => ({ DATA_DIR: mocks.dataDir }));
vi.mock("@/lib/localDb", () => ({ getSettings: vi.fn(async () => ({})) }));

let createDashboardAuthToken;
let verifyDashboardAuthToken;

beforeAll(async () => {
  delete process.env.JWT_SECRET;
  const dashboardSession = await import("@/lib/auth/dashboardSession");
  createDashboardAuthToken = dashboardSession.createDashboardAuthToken;
  verifyDashboardAuthToken = dashboardSession.verifyDashboardAuthToken;
});

function forgedToken(secret) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const header = encode({ alg: "HS256", typ: "JWT" });
  const payload = encode({
    authenticated: true,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 3600,
  });
  const signature = crypto
    .createHmac("sha256", secret)
    .update(`${header}.${payload}`)
    .digest("base64url");
  return `${header}.${payload}.${signature}`;
}

describe("dashboard JWT secret persistence", () => {
  it("replaces an empty persisted secret with a random private secret", async () => {
    const file = path.join(mocks.dataDir, "jwt-secret");
    const persisted = fs.readFileSync(file, "utf8").trim();

    expect(persisted).toMatch(/^[0-9a-f]{64}$/);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);

    const token = await createDashboardAuthToken();
    expect(await verifyDashboardAuthToken(token)).toBe(true);
    expect(await verifyDashboardAuthToken(await forgedToken(""))).toBe(false);
    expect(
      await verifyDashboardAuthToken(
        await forgedToken("9router-default-secret-change-me")
      )
    ).toBe(false);
  });
});
