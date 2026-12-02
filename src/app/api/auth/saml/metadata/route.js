import { getSettings } from "@/lib/localDb";
import { generateSamlMetadata, isSamlConfigured } from "@/lib/auth/saml";

export async function GET(request) {
  try {
    const settings = await getSettings();
    // D2: SAML belum dikonfigurasi = jangan sajikan metadata sama sekali.
    // Tanpa gate ini generateSamlMetadata jatuh ke DUMMY_FALLBACK_CERT dan
    // menyajikan sertifikat palsu seolah SP siap dipakai IdP.
    if (!isSamlConfigured(settings)) {
      return new Response(
        `<?xml version="1.0"?><Error>saml_not_configured</Error>`,
        {
          status: 404,
          headers: {
            "Content-Type": "application/xml",
            "Cache-Control": "no-cache",
          },
        }
      );
    }
    const origin = new URL(request.url).origin;
    const metadataXml = generateSamlMetadata(origin, settings);

    return new Response(metadataXml, {
      status: 200,
      headers: {
        "Content-Type": "application/xml",
        "Cache-Control": "no-cache",
      },
    });
  } catch (error) {
    return new Response(`<?xml version="1.0"?><Error>${error.message || "Failed to generate metadata"}</Error>`, {
      status: 500,
      headers: {
        "Content-Type": "application/xml",
      },
    });
  }
}
