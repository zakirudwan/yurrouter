// Satu predikat bersama route login + onboarding: login password benar-
// benar dimatikan hanya bila mode SSO (sso/saml/oidc) DAN IdP-nya
// terkonfigurasi. Mode "both" mempertahankan password, dan SSO yang
// belum terkonfigurasi jatuh kembali ke password — keduanya bukan
// "password mati", jadi password default tetap penghalang di sana.
import { isOidcConfigured } from "@/lib/auth/oidc";
import { isSamlConfigured } from "@/lib/auth/saml.js";

/** @returns {"oidc"|"saml"|null} jenis SSO yang mematikan login password. */
export function ssoPasswordLoginDisabledBy(settings) {
  const authMode = settings?.authMode;
  if (authMode !== "sso" && authMode !== "saml" && authMode !== "oidc") return null;
  const ssoType = settings.ssoType || (authMode === "saml" ? "saml" : "oidc");
  if (ssoType === "saml" && isSamlConfigured(settings)) return "saml";
  if (ssoType === "oidc" && isOidcConfigured(settings)) return "oidc";
  return null;
}
