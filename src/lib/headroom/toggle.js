// Toggle Headroom nyata: saklar Token Saver bukan cuma PATCH
// setting. Menyalakan = start proxy lokal (atau verifikasi proxy
// eksternal terjangkau) + probe /health URL tujuan menjawab DULU,
// baru simpan headroomEnabled + reset breaker. Proses hidup /
// alreadyRunning dari pid file bukan bukti port tujuan melayani
// (ganti port: proxy lama di port lama, URL baru mati) — health
// mati = gagal, config lama utuh, rollback stop hanya proxy yang
// baru distart toggle ini (proxy lama tidak dibunuh);
// mematikan = stop proxy managed DULU, baru simpan. Bila langkah
// proses gagal, config tidak berubah; bila simpan gagal sesudah
// proses berubah, proses dikembalikan (rollback) supaya state UI,
// config, dan proxy tidak pernah beda cerita.
//
// Dependensi di-inject supaya logika rollback bisa dites tanpa
// spawn/kill proses sungguhan; route /api/headroom/toggle memasang
// implementasi aslinya (settingsRepo + process.js + detect.js).

function parsePortFromUrl(url) {
  try {
    const p = parseInt(new URL(url).port, 10);
    if (p > 0 && p < 65536) return p;
  } catch { /* default di bawah */ }
  return 8787;
}

/**
 * @param {{enabled: boolean, url?: string}} input
 * @param {object} deps getSettings/updateSettings/startProxy/
 *   stopProxy/probeRunning/isLoopbackUrl/getManagedPid +
 *   opsional onProxyReady/onProxyFailure (circuit breaker Headroom)
 * @returns {Promise<{enabled, running, external, managed, action, url}>}
 */
export async function toggleHeadroom(input, deps) {
  const enabled = input?.enabled === true;
  const settings = await deps.getSettings();
  const url = String(input?.url || settings.headroomUrl || "http://localhost:8787").trim()
    || "http://localhost:8787";
  const external = !deps.isLoopbackUrl(url);
  const startOpts = {
    port: parsePortFromUrl(url),
    codeAware: settings.headroomCodeAware === true,
    kompress: settings.headroomKompress !== false,
  };

  if (enabled) {
    let action = "already_running";
    let startedByUs = false;
    const running = await deps.probeRunning(url);
    if (!running) {
      if (external) {
        const err = new Error(
          "Proxy Headroom eksternal tidak terjangkau di URL yang dikonfigurasi — jalankan di luar YurRouter, lalu coba lagi. Pengaturan tidak diubah.",
        );
        err.code = "EXTERNAL_PROXY_UNREACHABLE";
        deps.onProxyFailure?.();
        throw err;
      }
      try {
        const result = await deps.startProxy(startOpts);
        startedByUs = !result?.alreadyRunning;
        action = result?.alreadyRunning ? "already_running" : "started";
      } catch (err) {
        deps.onProxyFailure?.();
        throw err;
      }
      // Gerbang health SEBELUM simpan + reset breaker: start/
      // alreadyRunning hanya membuktikan proses hidup, bukan URL
      // tujuan menjawab /health.
      const healthy = await deps.probeRunning(url);
      if (!healthy) {
        if (startedByUs) {
          try { await deps.stopProxy(); } catch { /* rollback terbaik */ }
        }
        deps.onProxyFailure?.();
        const err = new Error(
          `Proxy Headroom tidak menjawab /health di ${url} sesudah start — pengaturan tidak diubah. Cek proxy.log / port tujuan, lalu coba lagi.`,
        );
        err.code = "PROXY_HEALTH_UNREACHABLE";
        throw err;
      }
    }
    try {
      await deps.updateSettings({ headroomEnabled: true, headroomUrl: url });
    } catch (err) {
      // Rollback: proxy yang baru kita start dimatikan lagi; proxy
      // yang sudah jalan sebelum toggle tidak disentuh.
      if (startedByUs) {
        try { await deps.stopProxy(); } catch { /* rollback terbaik */ }
      }
      throw err;
    }
    deps.onProxyReady?.();
    // running true terbukti: probe awal menjawab, atau gerbang
    // health sesudah start menjawab sebelum simpan di atas.
    return {
      enabled: true,
      running: true,
      external,
      managed: !!deps.getManagedPid(),
      action,
      url,
    };
  }

  // Mematikan: hanya proxy managed lokal yang bisa di-stop dari
  // sini. Proxy eksternal/unmanaged tetap jalan di luar kendali
  // YurRouter — pipeline mati lewat setting, status dilaporkan
  // apa adanya (running bisa tetap true).
  const managedPid = deps.getManagedPid();
  let action = external ? "disabled_external" : "disabled_unmanaged";
  let stoppedByUs = false;
  if (managedPid) {
    try {
      const result = await deps.stopProxy();
      stoppedByUs = result?.stopped !== false;
      action = "stopped";
    } catch (err) {
      deps.onProxyFailure?.();
      throw err;
    }
  }
  try {
    await deps.updateSettings({ headroomEnabled: false, headroomUrl: url });
  } catch (err) {
    // Rollback: proxy managed yang baru di-stop distart lagi.
    if (stoppedByUs) {
      try { await deps.startProxy(startOpts); } catch { /* rollback terbaik */ }
    }
    throw err;
  }
  const running = await deps.probeRunning(url);
  return {
    enabled: false,
    running,
    external,
    managed: !!deps.getManagedPid(),
    action,
    url,
  };
}
