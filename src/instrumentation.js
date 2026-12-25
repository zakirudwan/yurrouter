export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { initConsoleLogCapture } = await import("@/lib/consoleLogBuffer");
    initConsoleLogCapture();

    // Server-only: lets capabilities.js read the synced catalog without pulling
    // node:fs into the dashboard's browser bundle.
    const { installCatalogSource } = await import("open-sse/providers/catalogOverride.js");
    await installCatalogSource();

    const { startModelCatalogSync } = await import("@/lib/modelCatalog/sync.js");
    startModelCatalogSync();

    const { startProviderModelSyncScheduler } = await import("@/lib/yur/providerModelSync.js");
    startProviderModelSyncScheduler();

    // Free pool (YurRouter Fase 4): seed the catalog + create the
    // `auto/free` combo on boot, then keep the snapshot and the live
    // /v1/models lists fresh on a timer. Fail-open — a pool failure must
    // never block the server from serving requests.
    const { ensureFreePool, startFreePoolSync } = await import("open-sse/services/freePool/service.js");
    ensureFreePool().catch((err) => console.log("[free-pool] boot ensure failed:", err?.message || err));
    startFreePoolSync();

    // Smart + Colorful Routing (YurRouter Fase 7): buat combo virtual
    // auto/smart, auto/image, auto/tts bila belum ada. Fail-open.
    const { ensureRoutingCombos } = await import("@/lib/yur/smartRouting.js");
    ensureRoutingCombos().catch((err) => console.log("[yur-routing] boot ensure failed:", err?.message || err));

    // Scan berkala (YurRouter Fase 8): ringan tiap 7 hari, penuh tiap 30
    // hari per model aktif. Fail-open — scheduler tidak pernah memblokir
    // request.
    const { startScanScheduler } = await import("@/lib/yur/scanSchedule.js");
    try { startScanScheduler(); } catch (err) { console.log("[yur-scan-schedule] boot start failed:", err?.message || err); }

    // Proxy pool health sweeper (default OFF): probes active proxy pools on a
    // timer when PROXY_HEALTH_SWEEPER is enabled. Fail-open.
    const { startProxyHealthSweeper } = await import("@/lib/network/proxyHealthSweeper.js");
    try { startProxyHealthSweeper(); } catch { console.log("[proxy-health] boot start failed"); }

    // PXPIPE: pasang (bila pxpipeAutoInstall) + muat modul transform saat
    // boot supaya pipeline langsung aktif tanpa klik Start manual.
    // Fire-and-forget + fail-open — npm install bisa makan menit dan tidak
    // boleh menahan server; request tetap jalan tanpa kompresi sampai siap.
    const { startPxpipeOnBoot } = await import("@/lib/pxpipe/boot.js");
    startPxpipeOnBoot().catch((err) => console.log("[pxpipe] boot failed:", err?.message || err));

    // Enkripsi kredensial (YurRouter Fase 9): migrasi malas — enkripsi ulang
    // koneksi yang masih plaintext di bawah master secret data dir.
    // Fail-open + fire-and-forget: migrasi tidak pernah memblokir request.
    const { migrateConnectionSecrets } = await import("@/lib/db/repos/connectionsRepo.js");
    migrateConnectionSecrets()
      .then((r) => {
        if (r.migrated > 0 || r.errors > 0) console.log(`[yur-security] boot migration: ${r.migrated} dienkripsi, ${r.alreadyEncrypted} sudah terenkripsi, ${r.errors} gagal`);
      })
      .catch((err) => console.log("[yur-security] boot migration failed:", err?.message || err));
  }
}
