import { afterEach, describe, expect, it, vi } from "vitest";
// Boundary: lewat fetchConfiguredGuarded (SSRF guard), bukan fetch
// global — mock di boundary itu, Response asli.
const mocks = vi.hoisted(() => ({ fetchConfiguredGuarded: vi.fn() }));
vi.mock("../../src/shared/utils/ssrfGuard.js", async (importOriginal) => ({
  ...(await importOriginal()),
  fetchConfiguredGuarded: mocks.fetchConfiguredGuarded,
}));
import REGISTRY from "../../open-sse/providers/registry/index.js";
import { PROVIDER_MEDIA } from "../../open-sse/providers/index.js";
import { buildSystemoneUrl, handleSystemoneCore } from "../../open-sse/handlers/systemoneCore.js";

const localCfg = PROVIDER_MEDIA["ollama-local"]?.systemoneConfig;

describe("buildSystemoneUrl", () => {
  it("uses the registry URL when no host is saved", () => {
    expect(buildSystemoneUrl(undefined, localCfg)).toBe("http://localhost:11434/v1/systemone");
  });

  it.each([
    ["http://localhost:11434", "http://localhost:11434/v1/systemone"],
    ["http://localhost:11434/", "http://localhost:11434/v1/systemone"],
    ["http://localhost:11434/v1", "http://localhost:11434/v1/systemone"],
    ["http://localhost:11434/v1/", "http://localhost:11434/v1/systemone"],
    ["http://localhost:11434/v1/systemone", "http://localhost:11434/v1/systemone"],
    ["http://localhost:11434/v1/systemone/", "http://localhost:11434/v1/systemone"],
  ])("joins saved host %s", (host, expected) => {
    expect(buildSystemoneUrl(host, localCfg)).toBe(expected);
  });

  it("keeps an override untouched when the provider defines no path", () => {
    expect(buildSystemoneUrl("https://proxy.example/custom", { baseUrl: "https://x/y" })).toBe("https://proxy.example/custom");
  });
});

describe("Ollama System One providers", () => {
  it.each(["ollama", "ollama-local"])("%s supports System One", (id) => {
    const entry = REGISTRY.find((e) => e.id === id);
    expect(entry.serviceKinds).toContain("systemone");
    expect(entry.serviceKinds).toContain("llm");
    expect(PROVIDER_MEDIA[id]?.systemoneConfig?.baseUrl).toMatch(/\/v1\/systemone$/);
  });

  it("lists clef models as System One kind", () => {
    const kinds = (id) => Object.fromEntries(REGISTRY.find((e) => e.id === id).models.map((m) => [m.id, m.kind]));
    expect(kinds("ollama")).toMatchObject({ clef: "systemone", "clef-flash": "systemone", "clef:cloud": "systemone" });
    expect(kinds("ollama-local")).toMatchObject({ clef: "systemone", "clef-flash": "systemone" });
  });
});

describe("handleSystemoneCore request", () => {
  afterEach(() => mocks.fetchConfiguredGuarded.mockReset());

  async function call(provider, model, credentials) {
    mocks.fetchConfiguredGuarded.mockReset();
    const fetchMock = mocks.fetchConfiguredGuarded.mockImplementation(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const result = await handleSystemoneCore({
      body: { state: "s", questions: { q: { type: "noul", instructions: "i" } } },
      modelInfo: { provider, model },
      credentials,
    });
    expect(result.success).toBe(true);
    const [url, init, options] = fetchMock.mock.calls[0];
    expect(options).toEqual({ proxyOptions: { connectionProxyEnabled: false, connectionProxyUrl: "", connectionNoProxy: "", vercelRelayUrl: "", proxyPoolId: null, strictProxy: false }, maxBytes: 8 * 1024 * 1024, timeoutMs: 60000, refuseRedirects: true });
    return { url, headers: init.headers, body: JSON.parse(init.body) };
  }

  it("posts to <host>/v1/systemone for Ollama Local without OpenCode header", async () => {
    const r = await call("ollama-local", "clef-flash", { providerSpecificData: { baseUrl: "http://192.168.1.5:11434/" } });
    expect(r.url).toBe("http://192.168.1.5:11434/v1/systemone");
    expect(r.headers["x-opencode-session"]).toBeUndefined();
    expect(r.body.model).toBe("clef-flash");
  });

  it("posts to ollama.com with Bearer auth for Ollama Cloud", async () => {
    const r = await call("ollama", "clef:cloud", { apiKey: "key123" });
    expect(r.url).toBe("https://ollama.com/v1/systemone");
    expect(r.headers.Authorization).toBe("Bearer key123");
    expect(r.headers["x-opencode-session"]).toBeUndefined();
  });

  it("still sends the session header to OpenCode Zen", async () => {
    const r = await call("opencode-zen", "jev-1.13", { apiKey: "k" });
    expect(r.headers["x-opencode-session"]).toMatch(/^ses_/);
  });
});
