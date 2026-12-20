import { getSettings } from "@/lib/localDb";
import { applyOutboundProxyEnv, applyOutboundProxyFailClosed } from "@/lib/network/outboundProxy";

let initialized = false;

export async function ensureOutboundProxyInitialized() {
  if (initialized) return true;

  try {
    const settings = await getSettings();
    applyOutboundProxyEnv(settings);
    initialized = true;
  } catch (error) {
    // Legacy socks5h dsb tersimpan enabled: jangan egress direct
    // senyap sesudah restart — fail-closed (discard proxy) +
    // error terlihat di settings GET sampai diperbaiki.
    applyOutboundProxyFailClosed(error);
    console.error("[ServerInit] Outbound proxy init gagal, fail-closed (bukan direct):", error);
  }

  return initialized;
}

// Defer init so HTTP server accepts connections first
setImmediate(() => {
  ensureOutboundProxyInitialized().catch(console.log);
});

export default ensureOutboundProxyInitialized;
