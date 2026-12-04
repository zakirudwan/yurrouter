"use client";

import { useState, useEffect } from "react";
import Card from "@/shared/components/Card";
import Button from "@/shared/components/Button";
import Input from "@/shared/components/Input";
import Ribbon5 from "@/shared/components/Ribbon5";
import { APP_CONFIG } from "@/shared/constants/config";

// Item 27b: kode error dari redirect callback OIDC/SAML (?error=...) selama
// ini tidak pernah ditampilkan — user mendarat di halaman login tanpa tahu
// kenapa. Petakan ke pesan yang bisa dibaca manusia.
const SSO_ERROR_MESSAGES = {
  oidc_not_configured: "OIDC belum terkonfigurasi — lengkapi issuer URL, client ID, dan client secret di pengaturan.",
  oidc_invalid_state: "Sesi login OIDC tidak valid atau kedaluwarsa — coba login lagi.",
  oidc_missing_code: "Login OIDC tidak mengembalikan kode — mungkin dibatalkan di provider.",
  oidc_start_failed: "Login OIDC gagal dimulai — periksa konfigurasi OIDC.",
  oidc_callback_failed: "Login OIDC gagal — periksa konfigurasi OIDC.",
  saml_not_configured: "SAML belum terkonfigurasi — lengkapi pengaturan SAML di pengaturan.",
  saml_missing_response: "Login SAML tidak mengembalikan respons — mungkin dibatalkan di provider.",
  saml_acs_failed: "Login SAML gagal — periksa konfigurasi SAML.",
  access_denied: "Login SSO dibatalkan di provider.",
};

function ssoErrorMessage(code) {
  if (!code) return "";
  return SSO_ERROR_MESSAGES[code] || `Login SSO gagal: ${code}`;
}

export default function LoginPage() {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [resetHint, setResetHint] = useState("");
  const [retryAfter, setRetryAfter] = useState(0);
  const [loading, setLoading] = useState(false);
  const [hasPassword, setHasPassword] = useState(null);
  const [authMode, setAuthMode] = useState("password");
  const [ssoType, setSsoType] = useState("oidc");
  const [oidcConfigured, setOidcConfigured] = useState(false);
  const [oidcLoginLabel, setOidcLoginLabel] = useState("Sign in with OIDC");
  const [samlConfigured, setSamlConfigured] = useState(false);
  const [samlLoginLabel, setSamlLoginLabel] = useState("Sign in with SAML SSO");
  const [mustChange, setMustChange] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  // Fase S (item 27a): langkah kedua login — kode TOTP / pemulihan.
  const [mfaRequired, setMfaRequired] = useState(false);
  const [mfaCode, setMfaCode] = useState("");
  // Item 27b: true bila langkah MFA ini berasal dari login OIDC (redirect
  // callback ?mfaRequired=1), bukan dari login password.
  const [mfaViaOidc, setMfaViaOidc] = useState(false);
  // Perbaikan SAML: true bila langkah MFA ini berasal dari login SAML
  // (redirect ACS ?mfaRequired=1&mfaVia=saml) — teks form menyesuaikan.
  const [mfaViaSaml, setMfaViaSaml] = useState(false);

  // Countdown for rate-limit
  useEffect(() => {
    if (retryAfter <= 0) return;
    const id = setInterval(() => setRetryAfter((s) => (s > 0 ? s - 1 : 0)), 1000);
    return () => clearInterval(id);
  }, [retryAfter]);

  useEffect(() => {
    async function checkAuth() {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 5000);
      const baseUrl = typeof window !== "undefined" ? window.location.origin : "";

      // Item 27b + perbaikan SAML: callback OIDC / ACS SAML mengarahkan ke
      // sini dengan ?mfaRequired=1 (TOTP aktif) atau ?error=... (login SSO
      // gagal) — tampilkan langkah / pesan yang sesuai, jangan diam-diam
      // kembali ke form password.
      if (typeof window !== "undefined") {
        const params = new URLSearchParams(window.location.search);
        if (params.get("mfaRequired") === "1") {
          setMfaRequired(true);
          if (params.get("mfaVia") === "saml") {
            setMfaViaSaml(true);
          } else {
            setMfaViaOidc(true);
          }
        }
        const errorParam = params.get("error");
        if (errorParam) setError(ssoErrorMessage(errorParam));
      }

      try {
        const res = await fetch(`${baseUrl}/api/auth/status`, {
          signal: controller.signal,
        });
        clearTimeout(timeoutId);

        if (res.ok) {
          const data = await res.json();
          if (data.authenticated === true || data.requireLogin === false) {
            window.location.assign("/dashboard");
            return;
          }
          setHasPassword(!!data.hasPassword);
          setAuthMode(data.authMode || "password");
          setSsoType(data.ssoType || "oidc");
          setOidcConfigured(data.oidcConfigured === true);
          setOidcLoginLabel(data.oidcLoginLabel || "Sign in with OIDC");
          setSamlConfigured(data.samlConfigured === true);
          setSamlLoginLabel(data.samlLoginLabel || "Sign in with SAML SSO");
        } else {
          // Safe fallback on non-OK response to avoid infinite loading state.
          setHasPassword(true);
        }
      } catch (err) {
        clearTimeout(timeoutId);
        setHasPassword(true);
      }
    }
    checkAuth();
  }, []);

  const handleLogin = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError("");
    setResetHint("");

    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });

      if (res.ok) {
        const data = await res.json();
        if (data.mustChangePassword) {
          setMustChange(true);
          return;
        }
        // Fase S (item 27a): password benar, TOTP aktif — lanjut ke kode.
        if (data.mfaRequired) {
          setMfaRequired(true);
          return;
        }
        window.location.assign("/dashboard");
      } else {
        const data = await res.json();
        setError(data.error || "Invalid password");
        if (data.resetHint) setResetHint(data.resetHint);
        if (data.retryAfter) setRetryAfter(Number(data.retryAfter));
      }
    } catch (err) {
      setError("An error occurred. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  // Fase S (item 27a): verifikasi kode TOTP / pemulihan (cookie pending
  // sudah di-set server saat login password berhasil).
  const handleMfaVerify = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/auth/mfa/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: mfaCode }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        window.location.assign("/dashboard");
      } else {
        setError(data.error || "Kode salah");
        if (data.retryAfter) setRetryAfter(Number(data.retryAfter));
      }
    } catch (err) {
      setError("An error occurred. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  // Force a new password before entering the dashboard (default + remote).
  const handleSetNewPassword = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword: password, newPassword }),
      });
      if (res.ok) {
        window.location.assign("/dashboard");
      } else {
        const data = await res.json();
        setError(data.error || "Failed to set password");
      }
    } catch (err) {
      setError("An error occurred. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  const handleOidcLogin = () => {
    window.location.href = "/api/auth/oidc/start";
  };

  const handleSamlLogin = () => {
    window.location.href = "/api/auth/saml/start";
  };

  const isSsoEnabled = ["sso", "oidc", "saml", "both"].includes(authMode);
  const activeSsoType = ssoType || (authMode === "saml" ? "saml" : "oidc");

  const samlAvailable = isSsoEnabled && activeSsoType === "saml" && samlConfigured;
  const oidcAvailable = isSsoEnabled && activeSsoType === "oidc" && oidcConfigured;
  const ssoAvailable = samlAvailable || oidcAvailable;

  const passwordAvailable = authMode === "password" || authMode === "both" || !ssoAvailable;

  // Show loading state while checking password
  if (hasPassword === null) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-bg p-4">
        <div className="text-center">
          <div className="inline-block animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
          <p className="text-text-muted mt-4">Loading...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-bg p-4 relative overflow-hidden">
      {/* Five-color ribbon at the top edge */}
      <div className="absolute top-0 inset-x-0 z-20">
        <Ribbon5 />
      </div>
      {/* Faint grid background */}
      <div className="landing-grid absolute inset-0 pointer-events-none" aria-hidden="true" />
      <div className="relative z-10 w-full max-w-md">
        <div className="text-center mb-8 flex flex-col items-center gap-3">
          {/* Perf: webp 192px (7,5KB) ganti png 512px (239KB). Hero di atas
              fold = LCP halaman login, jadi eager + prioritas tinggi. */}
          <img
            src="/mascot.webp"
            alt="Maskot YurRouter"
            width={96}
            height={96}
            loading="eager"
            fetchPriority="high"
            decoding="async"
            className="size-24 rounded-full object-cover ring-4 ring-[#FFA8C5]"
          />
          <div className="flex items-center gap-2">
            <img src="/logo-y.svg" alt="" className="size-9" />
            <h1 className="text-3xl font-bold text-primary">YurRouter</h1>
          </div>
          <p className="text-xs text-text-muted">v{APP_CONFIG.version}</p>
          <p className="text-text-muted">
            {samlAvailable
              ? "Sign in with SAML 2.0 Single Sign-On"
              : oidcAvailable
              ? "Sign in with your OIDC provider to access the dashboard"
              : "Enter your password to access the dashboard"}
          </p>
        </div>

        <Card>
          {mustChange ? (
            <form onSubmit={handleSetNewPassword} className="flex flex-col gap-4">
              <p className="text-sm text-amber-600 dark:text-amber-400 text-center">
                Set a new password before accessing the dashboard remotely.
              </p>
              <div className="flex flex-col gap-2">
                <label className="text-sm font-medium">New password</label>
                <Input
                  type="password"
                  placeholder="Enter new password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  required
                  autoFocus
                />
                {error && <p className="text-xs text-red-500">{error}</p>}
              </div>
              <Button type="submit" variant="primary" className="w-full" loading={loading} disabled={!newPassword}>
                Set password
              </Button>
            </form>
          ) : mfaRequired ? (
            <form onSubmit={handleMfaVerify} className="flex flex-col gap-4">
              <p className="text-sm text-text-muted text-center">
                {mfaViaSaml
                  ? "Login SAML berhasil. Masukkan kode 6 digit dari aplikasi authenticator."
                  : mfaViaOidc
                    ? "Login OIDC berhasil. Masukkan kode 6 digit dari aplikasi authenticator."
                    : "Password benar. Masukkan kode 6 digit dari aplikasi authenticator."}
              </p>
              <div className="flex flex-col gap-2">
                <label className="text-sm font-medium">Kode authenticator</label>
                <Input
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  placeholder="123456"
                  value={mfaCode}
                  onChange={(e) => setMfaCode(e.target.value)}
                  required
                  autoFocus
                  maxLength={11}
                />
                {error && <p className="text-xs text-red-500">{error}</p>}
                {retryAfter > 0 && (
                  <p className="text-xs text-amber-600 dark:text-amber-400">
                    Locked. Retry in <span className="font-mono">{retryAfter}s</span>.
                  </p>
                )}
              </div>
              <Button type="submit" variant="primary" className="w-full" loading={loading} disabled={!mfaCode || retryAfter > 0}>
                {retryAfter > 0 ? `Wait ${retryAfter}s` : "Verifikasi"}
              </Button>
              <p className="text-xs text-center text-text-muted">
                Kehilangan authenticator? Masukkan salah satu kode pemulihan (XXXXX-XXXXX) di kolom yang sama.
              </p>
              {passwordAvailable && (
                <button type="button" onClick={() => { setMfaRequired(false); setMfaViaOidc(false); setMfaCode(""); setError(""); }} className="text-xs text-center text-text-muted underline cursor-pointer">
                  Kembali ke login password
                </button>
              )}
            </form>
          ) : (
          <div className="flex flex-col gap-4">
            {samlAvailable && (
              <Button type="button" variant="primary" className="w-full" onClick={handleSamlLogin}>
                {samlLoginLabel}
              </Button>
            )}

            {oidcAvailable && (
              <Button type="button" variant="primary" className="w-full" onClick={handleOidcLogin}>
                {oidcLoginLabel}
              </Button>
            )}

            {ssoAvailable && passwordAvailable && <div className="h-px bg-border/60" />}

            {passwordAvailable ? (
              <form onSubmit={handleLogin} className="flex flex-col gap-4">
                {isSsoEnabled && !ssoAvailable && (
                  <p className="text-xs text-amber-600 dark:text-amber-400 text-center">
                    {activeSsoType === "saml" ? "SAML SSO" : "OIDC"} login is enabled, but configuration is incomplete. Password login is still available for recovery.
                  </p>
                )}

                {authMode === "both" && ssoAvailable && (
                  <p className="text-xs text-text-muted text-center">
                    Password and {activeSsoType === "saml" ? "SAML SSO" : "OIDC"} login are both enabled.
                  </p>
                )}

                <div className="flex flex-col gap-2">
                  <label className="text-sm font-medium">Password</label>
                  <Input
                    type="password"
                    placeholder="Enter password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                    autoFocus={!oidcAvailable}
                  />
                  {error && <p className="text-xs text-red-500">{error}</p>}
                  {retryAfter > 0 && (
                    <p className="text-xs text-amber-600 dark:text-amber-400">
                      Locked. Retry in <span className="font-mono">{retryAfter}s</span>.
                    </p>
                  )}
                  {resetHint && (
                    <p className="text-xs text-text-muted">
                      Forgot password? Open <code className="bg-sidebar px-1 rounded">yurrouter</code> CLI on the host → <b>Settings</b> → <b>Reset Password to Default</b>.
                    </p>
                  )}
                </div>

                <Button
                  type="submit"
                  variant="primary"
                  className="w-full"
                  loading={loading}
                  disabled={retryAfter > 0}
                >
                  {retryAfter > 0 ? `Wait ${retryAfter}s` : "Login"}
                </Button>

                <p className="text-xs text-center text-text-muted mt-2">
                  Default password is <code className="bg-sidebar px-1 rounded">123456</code>
                </p>
                {hasPassword === false && (
                  <p className="text-xs text-center text-amber-600 dark:text-amber-400">
                    Security risk: no password set. You will be asked to set one when logging in remotely.
                  </p>
                )}
              </form>
            ) : (
              error && <p className="text-xs text-red-500">{error}</p>
            )}
          </div>
          )}
        </Card>
      </div>
    </div>
  );
}
