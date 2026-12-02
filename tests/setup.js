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
  "NO_PROXY", "no_proxy",
]) {
  delete process.env[key];
}
