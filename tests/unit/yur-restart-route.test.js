import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mocks = vi.hoisted(() => ({
  scheduleRestart: vi.fn(),
}));

vi.mock("next/server", () => ({
  NextResponse: {
    json: vi.fn((body, init) => ({ status: init?.status || 200, body })),
  },
}));

vi.mock("@/lib/yur/restartServer", () => ({
  scheduleRestart: mocks.scheduleRestart,
}));

const { POST } = await import("../../src/app/api/version/restart/route.js");

function request({ contentType = "application/json", body = { confirm: true } } = {}) {
  return {
    headers: new Headers(contentType ? { "content-type": contentType } : {}),
    json: async () => {
      if (body instanceof Error) throw body;
      return body;
    },
  };
}

describe("POST /api/version/restart", () => {
  const origNodeEnv = process.env.NODE_ENV;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NODE_ENV = "production";
    mocks.scheduleRestart.mockReturnValue({
      ok: true,
      exitCode: 75,
      exitDelayMs: 500,
      helperSpawned: true,
    });
  });

  afterEach(() => {
    process.env.NODE_ENV = origNodeEnv;
  });

  it("schedules restart and answers 202 on confirm:true JSON", async () => {
    const res = await POST(request());
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({ success: true, exitCode: 75, helperSpawned: true });
    expect(mocks.scheduleRestart).toHaveBeenCalledTimes(1);
  });

  it("rejects non-JSON content type (CSRF simple request)", async () => {
    const res = await POST(request({ contentType: "text/plain" }));
    expect(res.status).toBe(415);
    expect(mocks.scheduleRestart).not.toHaveBeenCalled();
  });

  it("rejects missing confirm", async () => {
    const res = await POST(request({ body: {} }));
    expect(res.status).toBe(400);
    expect(mocks.scheduleRestart).not.toHaveBeenCalled();
  });

  it("rejects unparsable body", async () => {
    const res = await POST(request({ body: new Error("bad json") }));
    expect(res.status).toBe(400);
    expect(mocks.scheduleRestart).not.toHaveBeenCalled();
  });

  it("answers 409 when restart already scheduled", async () => {
    mocks.scheduleRestart.mockReturnValue({ ok: false, reason: "already-scheduled" });
    const res = await POST(request());
    expect(res.status).toBe(409);
  });

  it("refuses in development mode", async () => {
    process.env.NODE_ENV = "development";
    const res = await POST(request());
    expect(res.status).toBe(403);
    expect(mocks.scheduleRestart).not.toHaveBeenCalled();
  });
});
