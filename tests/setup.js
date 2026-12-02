// Hermetic test env: a developer/CI machine may export HTTP(S)_PROXY (this VM
// does, for its egress proxy). proxyFetch honours those at call time, so tests
// that assume "no proxy configured" would silently route through the ambient
// proxy and fail (or worse, hit the real network). Clear them for every test
// file; tests that exercise env-proxy behaviour stub them back explicitly
// (vi.stubEnv), which still works after this runs.
for (const key of [
  "HTTP_PROXY", "http_proxy",
  "HTTPS_PROXY", "https_proxy",
  "ALL_PROXY", "all_proxy",
]) {
  delete process.env[key];
}

// Do NOT delete NO_PROXY — pin it to loopback instead. With
// NODE_USE_ENV_PROXY=1, Node installs an EnvHttpProxyAgent as the global
// dispatcher at process start and captures the proxy endpoints then, before
// this setup runs; deleting the proxy vars above (or NODE_USE_ENV_PROXY)
// afterwards does not disable it. NO_PROXY, however, is consulted per
// request, so it is the only lever left: without a loopback entry, builtin
// fetch (and npm undici fetch, which shares the global dispatcher) sends
// requests to local test servers through the captured egress proxy and hangs
// until the test times out. That is what broke custom-server-peer-headers
// (5 tests) and the codex-stt local-relay test. Verified on Node 24: env
// intact = 200 in ~30ms; proxy vars + NO_PROXY deleted = timeout; proxy vars
// deleted + NO_PROXY kept = 200.
process.env.NO_PROXY = "localhost,127.0.0.1,::1";
process.env.no_proxy = process.env.NO_PROXY;
