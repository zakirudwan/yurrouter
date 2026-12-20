// Satu predikat bersama route login + onboarding: login password benar-
// benar dimatikan hanya bila mode SSO (sso/saml/oidc) DAN runtime SSO-nya
// bisa mulai. SAML: gate start/ACS hanya isSamlConfigured (entryPoint +
// cert), tanpa gate authMode. OIDC: isOidcSsoOnlyMode yang sama yang
// membuka getOidcRuntimeConfig — password tidak boleh mati untuk SSO
// yang start-nya ditolak runtime (lockout sso+oidc / stale saml+oidc).
// Mode "both" mempertahankan password, dan SSO yang belum terkonfigurasi
// jatuh kembali ke password — keduanya bukan "password mati", jadi
// password default tetap penghalang di sana.
import { isOidcSsoOnlyMode } from "@/lib/auth/oidc";
import { isSamlConfigured } from "@/lib/auth/saml.js";

/** @returns {"oidc"|"saml"|null} jenis SSO yang mematikan login password. */
export function ssoPasswordLoginDisabledBy(settings) {
  const authMode = settings?.authMode;
  if (authMode !== "sso" && authMode !== "saml" && authMode !== "oidc") return null;
  const ssoType = settings.ssoType || (authMode === "saml" ? "saml" : "oidc");
  if (ssoType === "saml" && isSamlConfigured(settings)) return "saml";
  if (isOidcSsoOnlyMode(settings)) return "oidc";
  return null;
}
