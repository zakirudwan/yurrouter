import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { getSettings } from "@/lib/localDb";
import { fetchOidcDiscovery, getPublicOrigin, isValidOidcIssuerUrl, probeOidcClientSecret, sameOidcIssuerUrl, validateOidcDiscovery } from "@/lib/auth/oidc";
import { isFullDashboardSession } from "@/lib/auth/mfaSession";

// H2: gate = sesi penuh (isFullDashboardSession), SAMA seperti dashboard
// dan authorizeTrafficInspector. Route ini dulu hanya memakai
// verifyDashboardAuthToken (tanpa cek totpVerified) + lolos begitu saja
// bila requireLogin=false — padahal ia mem-POST client_secret ke endpoint
// pilihan pemanggil. Sesi tanpa MFA saat MFA aktif kini 401 di sini.
async function canAccessTestRoute() {
  const cookieStore = await cookies();
  const token = cookieStore.get("auth_token")?.value;
  return await isFullDashboardSession(token);
}

function urlHostname(value) {
  try {
    return new URL(String(value || "")).hostname.toLowerCase();
  } catch {
    return null;
  }
}

export async function POST(request) {
  try {
    if (!(await canAccessTestRoute())) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await request.json().catch(() => ({}));
    const settings = await getSettings();

    const issuerUrl = String(body.issuerUrl || settings.oidcIssuerUrl || "").trim();
    const clientId = String(body.clientId || settings.oidcClientId || "").trim();
    const scopes = String(body.scopes || settings.oidcScopes || "openid profile email").trim() || "openid profile email";

    if (!issuerUrl) {
      return NextResponse.json({ error: "Issuer URL is required" }, { status: 400 });
    }
    if (!isValidOidcIssuerUrl(issuerUrl)) {
      return NextResponse.json({ error: "Issuer URL harus URL http:// atau https:// yang valid" }, { status: 400 });
    }
    if (!clientId) {
      return NextResponse.json({ error: "Client ID is required" }, { status: 400 });
    }

    // H2: secret tersimpan HANYA boleh dipakai bila issuer yang diuji SAMA
    // PERSIS dengan issuer terkonfigurasi. Bila body menguji issuer lain
    // (host/path berbeda), secret harus datang dari body — secret asli
    // tidak pernah dikirim ke endpoint pilihan pemanggil. Host issuer body
    // yang berbeda dari host issuer terkonfigurasi ditolak langsung.
    const configuredIssuerUrl = String(settings.oidcIssuerUrl || "").trim();
    const issuerMatchesSettings = configuredIssuerUrl !== "" && sameOidcIssuerUrl(issuerUrl, configuredIssuerUrl);
    if (configuredIssuerUrl !== "" && urlHostname(issuerUrl) !== urlHostname(configuredIssuerUrl)) {
      return NextResponse.json(
        { error: "Issuer URL harus sama host-nya dengan issuer OIDC yang terkonfigurasi" },
        { status: 400 }
      );
    }
    const clientSecret = String(
      Object.prototype.hasOwnProperty.call(body, "clientSecret")
        ? body.clientSecret
        : issuerMatchesSettings
          ? settings.oidcClientSecret || ""
          : ""
    ).trim();

    // Item 27b: secret kosong sebelumnya lolos sebagai ok:true ("validasi
    // dilewati") padahal OIDC tidak akan pernah terkonfigurasi tanpa secret
    // — login lalu gagal misterius. Tolak di sini dengan pesan yang jelas.
    if (!clientSecret) {
      return NextResponse.json({ error: "Client secret is required" }, { status: 400 });
    }

    const discovery = await fetchOidcDiscovery(issuerUrl);
    // Discovery yang tidak membawa endpoint yang dibutuhkan → tolak dengan
    // pesan jelas, jangan lanjut ke probe yang akan gagal misterius.
    const missingEndpoints = validateOidcDiscovery(discovery);
    if (missingEndpoints) {
      return NextResponse.json(
        { error: `Discovery document dari ${issuerUrl} tidak lengkap: ${missingEndpoints.join(", ")} tidak ada` },
        { status: 502 }
      );
    }
    // H2: token_endpoint hasil discovery harus sama host-nya dengan issuer
    // terkonfigurasi (bila ada) — discovery jahat tidak boleh mengarahkan
    // probe ber-secret ke host penyerang. fetchOidcDiscovery sudah
    // memastikan discovery.issuer === issuerUrl yang diminta.
    const configuredHost = urlHostname(configuredIssuerUrl);
    if (configuredHost && urlHostname(discovery.token_endpoint) !== configuredHost) {
      return NextResponse.json(
        { error: "token_endpoint dari discovery tidak sama host-nya dengan issuer OIDC yang terkonfigurasi" },
        { status: 502 }
      );
    }
    const redirectUri = `${getPublicOrigin(request)}/api/auth/oidc/callback`;
    const secretProbe = await probeOidcClientSecret({
      tokenEndpoint: discovery.token_endpoint,
      clientId,
      clientSecret,
      redirectUri,
    });

    if (secretProbe.tested && secretProbe.valid === false) {
      return NextResponse.json({
        ok: false,
        discoveryOk: true,
        clientSecretTested: true,
        clientSecretValid: false,
        issuerUrl,
        clientId,
        scopes,
        redirectUri,
        authorizationEndpoint: discovery.authorization_endpoint || "",
        tokenEndpoint: discovery.token_endpoint || "",
        jwksUri: discovery.jwks_uri || "",
        error: `Discovery loaded, but the client secret is not valid: ${secretProbe.message}`,
      });
    }

    return NextResponse.json({
      ok: true,
      discoveryOk: true,
      clientSecretTested: secretProbe.tested,
      clientSecretValid: secretProbe.valid,
      issuerUrl,
      clientId,
      scopes,
      redirectUri,
      authorizationEndpoint: discovery.authorization_endpoint || "",
      tokenEndpoint: discovery.token_endpoint || "",
      jwksUri: discovery.jwks_uri || "",
      message: secretProbe.message,
    });
  } catch (error) {
    return NextResponse.json({ error: error.message || "OIDC test failed" }, { status: 500 });
  }
}
