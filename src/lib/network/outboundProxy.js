function normalizeString(value) {
  if (value === undefined || value === null) return "";
  return String(value).trim();
}

const ALLOWED_PROXY_SCHEMES = ["http:", "https:", "socks5:", "socks:"]; // selaras proxyFetch SSRF3

function validateProxyUrl(url) {
  if (!url) return null;
  if (/[\n\r`$]/.test(url)) return null;
  try {
    const parsed = new URL(url);
    if (!ALLOWED_PROXY_SCHEMES.includes(parsed.protocol)) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

// Error outbound terakhir yang terlihat operator (settings GET).
let outboundProxyError = null;
export function getOutboundProxyError() { return outboundProxyError; }

// Validasi skema outbound SEBELUM disimpan (settings route) dan
// sebelum env disentuh (apply/init). Hanya saat enabled+URL:
// URL legacy socks5h tersimpan dalam keadaan disabled sah disimpan,
// tapi meng-enable-nya ditolak. Null = sah.
export function validateOutboundProxySettings(
  { outboundProxyEnabled, outboundProxyUrl } = {}
) {
  const proxyUrl = normalizeString(outboundProxyUrl);
  if (!outboundProxyEnabled || !proxyUrl) return null;
  if (/[\n\r`$]/.test(proxyUrl) || !validateProxyUrl(proxyUrl)) {
    const scheme = proxyUrl.includes(":")
      ? `${proxyUrl.split(":")[0].toLowerCase()}:` : "(tanpa skema)";
    return `[OutboundProxy] Skema proxy ${scheme} tidak didukung `
      + "(http/https/socks5/socks saja); ubah URL proxy di settings";
  }
  return null;
}

// Init restart gagal (mis. URL legacy socks5h tersimpan enabled):
// FAIL-CLOSED terlihat, bukan direct senyap. Env proxy diarahkan ke
// discard port loopback (egress gagal eksplisit) + error dicatat
// untuk settings GET, sampai operator memperbaiki settings —
// apply sah berikutnya membersihkan keduanya.
export function applyOutboundProxyFailClosed(error) {
  outboundProxyError = error?.message || String(error);
  if (typeof process === "undefined" || !process.env) return;
  const discard = "http://127.0.0.1:9";
  process.env.HTTP_PROXY = discard;
  process.env.HTTPS_PROXY = discard;
  process.env.ALL_PROXY = discard;
  // Lowercase juga: pembaca env lain (curl http_proxy, undici)
  // tidak boleh lolos direct / ke proxy lama.
  process.env.http_proxy = discard;
  process.env.https_proxy = discard;
  process.env.all_proxy = discard;
  // NO_PROXY=* (atau host apa pun) membypass discard = direct
  // senyap, persis yang fail-closed ini cegah: bersihkan semua.
  delete process.env.NO_PROXY;
  delete process.env.no_proxy;
  delete process.env.NINE_ROUTER_NO_PROXY;
  process.env.NINE_ROUTER_PROXY_MANAGED = "1";
  process.env.NINE_ROUTER_PROXY_URL = discard;
}

export function applyOutboundProxyEnv(
  { outboundProxyEnabled, outboundProxyUrl, outboundNoProxy } = {}
) {
  if (typeof process === "undefined" || !process.env) return;
  const enabled = Boolean(outboundProxyEnabled);
  const proxyUrl = normalizeString(outboundProxyUrl);
  // Skema di luar allowlist (socks5h/socks4 legacy, ftp, malformed):
  // error eksplisit SEBELUM menyentuh env — jangan clear env lama
  // diam-diam lalu egress direct tanpa operator tahu.
  const validationError = validateOutboundProxySettings(
    { outboundProxyEnabled: enabled, outboundProxyUrl: proxyUrl });
  if (validationError) {
    outboundProxyError = validationError;
    throw new Error(`${validationError}; env proxy lama dipertahankan`);
  }
  outboundProxyError = null;
  const noProxy = normalizeString(outboundNoProxy);

  // If disabled, only clear env vars we previously managed.
  if (!enabled) {
    if (process.env.NINE_ROUTER_PROXY_MANAGED === "1") {
      delete process.env.HTTP_PROXY;
      delete process.env.HTTPS_PROXY;
      delete process.env.ALL_PROXY;
      delete process.env.http_proxy;
      delete process.env.https_proxy;
      delete process.env.all_proxy;
      delete process.env.NO_PROXY;
      delete process.env.no_proxy;
      delete process.env.NINE_ROUTER_PROXY_MANAGED;
      delete process.env.NINE_ROUTER_PROXY_URL;
      delete process.env.NINE_ROUTER_NO_PROXY;
    }
    return;
  }

  // When enabled:
  // - If values are provided, write them and mark as managed
  // - If values are empty, do not touch externally-provided env,
  //   but do clear values we previously managed.
  const wasManaged = process.env.NINE_ROUTER_PROXY_MANAGED === "1";
  let managed = false;

  if (wasManaged) {
    if (!proxyUrl) {
      delete process.env.HTTP_PROXY;
      delete process.env.HTTPS_PROXY;
      delete process.env.ALL_PROXY;
      delete process.env.http_proxy;
      delete process.env.https_proxy;
      delete process.env.all_proxy;
      delete process.env.NINE_ROUTER_PROXY_URL;
    }
    if (!noProxy) {
      delete process.env.NO_PROXY;
      delete process.env.no_proxy;
      delete process.env.NINE_ROUTER_NO_PROXY;
    }
  }

  if (proxyUrl) {
    const validated = validateProxyUrl(proxyUrl);
    if (validated) {
      process.env.HTTP_PROXY = validated;
      process.env.HTTPS_PROXY = validated;
      process.env.ALL_PROXY = validated;
      process.env.http_proxy = validated;
      process.env.https_proxy = validated;
      process.env.all_proxy = validated;
      process.env.NINE_ROUTER_PROXY_URL = validated;
      managed = true;
    }
  }

  if (noProxy) {
    process.env.NO_PROXY = noProxy;
    process.env.no_proxy = noProxy;
    process.env.NINE_ROUTER_NO_PROXY = noProxy;
    managed = true;
  }

  if (managed) {
    process.env.NINE_ROUTER_PROXY_MANAGED = "1";
  } else if (wasManaged) {
    // If we previously managed env but now cleared everything, drop the marker.
    delete process.env.NINE_ROUTER_PROXY_MANAGED;
  }
}
