//! Provider executor tahap 4: perencanaan request murni per format
//! (OpenAI/Claude/Gemini/Antigravity) lewat `executor_plan`, meniru
//! DefaultExecutor + AntigravityExecutor JS (buildUrl/buildHeaders/
//! transformRequest). Tanpa I/O, tanpa kredensial disimpan; eksekusi
//! HTTP tetap milik Node/sidecar sampai golden per format lulus dan
//! switch diputuskan. Golden massal: fixtures/golden.json (generate.mjs
//! menjalankan JS hidup), dites di tests/golden.rs.

#![forbid(unsafe_code)]

mod antigravity;
mod gemini_schema;
mod js;
mod plan;
mod retry;
mod session;
mod transform;

pub use plan::executor_plan;
pub use retry::{retry_decision, RetryDecision, DEFAULT_RETRY_DELAY_MS};

/// Envelope JSON-string untuk binding napi (pola translatorNative):
/// input JSON executor_plan -> `{"result":{url,headers,body}}` atau
/// `{"error":"<pesan JS>"}`; None = input JSON rusak (fallback JS).
/// Error berawalan `yur-fallback:`/`nondeterministic` = wrapper jatuh
/// ke JS, error lain = throw JS yang dicerminkan.
pub fn executor_plan_json(input: &str) -> Option<String> {
    let value: serde_json::Value = serde_json::from_str(input).ok()?;
    let envelope = match executor_plan(&value) {
        Ok(result) => serde_json::json!({ "result": result }),
        Err(error) => serde_json::json!({ "error": error }),
    };
    serde_json::to_string(&envelope).ok()
}

#[derive(Clone, PartialEq, Eq)]
pub struct RequestPlan {
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub stream: bool,
}

// Debug manual: Authorization tidak pernah tercetak ke log.
impl std::fmt::Debug for RequestPlan {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let headers: Vec<(&str, &str)> = self
            .headers
            .iter()
            .map(|(n, v)| {
                (
                    n.as_str(),
                    if n == "authorization" {
                        "<redacted>"
                    } else {
                        v.as_str()
                    },
                )
            })
            .collect();
        f.debug_struct("RequestPlan")
            .field("url", &self.url)
            .field("headers", &headers)
            .field("stream", &self.stream)
            .finish()
    }
}

/// Gabung baseUrl provider + path chat, toleran trailing slash dan
/// base yang sudah berakhiran /v1. Query/fragment dipertahankan di
/// belakang path (Azure `?api-version=`): path ditempel sebelum `?`,
/// bukan sesudahnya. Base Gemini OpenAI-compat `.../v1beta/openai`
/// (atau `.../v1beta`) dan Azure deployment
/// `.../openai/deployments/<deployment>` langsung +/chat/completions
/// tanpa menyisipkan /v1 lagi; root Azure `*.openai.azure.com`
/// memakai jalur v1 resmi `/openai/v1/chat/completions`.
pub fn chat_url(base_url: &str) -> String {
    let trimmed = base_url.trim();
    let (before_fragment, fragment) = match trimmed.split_once('#') {
        Some((head, frag)) => (head, Some(frag)),
        None => (trimmed, None),
    };
    let (path, query) = match before_fragment.split_once('?') {
        Some((head, q)) => (head, Some(q)),
        None => (before_fragment, None),
    };
    let base = path.trim_end_matches('/');
    let lower = base.to_ascii_lowercase();
    let azure_deployment = lower
        .rsplit_once("/openai/deployments/")
        .is_some_and(|(_, deployment)| !deployment.is_empty() && !deployment.contains('/'));
    let azure_root = {
        let after_scheme = lower
            .split_once("://")
            .map(|(_, rest)| rest)
            .unwrap_or(&lower);
        let host = after_scheme.split('/').next().unwrap_or("");
        host.ends_with(".openai.azure.com") && !after_scheme.contains('/')
    };
    let mut url = if lower.ends_with("/chat/completions")
        || lower.ends_with("/v1")
        || lower.ends_with("/v1beta/openai")
        || azure_deployment
    {
        if lower.ends_with("/chat/completions") {
            base.to_string()
        } else {
            format!("{base}/chat/completions")
        }
    } else if lower.ends_with("/v1beta") {
        format!("{base}/openai/chat/completions")
    } else if azure_root {
        format!("{base}/openai/v1/chat/completions")
    } else {
        format!("{base}/v1/chat/completions")
    };
    if let Some(q) = query {
        url.push('?');
        url.push_str(q);
    }
    if let Some(frag) = fragment {
        url.push('#');
        url.push_str(frag);
    }
    url
}

/// Nama header valid = token RFC 7230 (tanpa spasi/kontrol/colon).
fn valid_header_name(name: &str) -> bool {
    !name.is_empty()
        && name.bytes().all(|b| {
            b.is_ascii_alphanumeric()
                || matches!(
                    b,
                    b'!' | b'#'
                        | b'$'
                        | b'%'
                        | b'&'
                        | b'\''
                        | b'*'
                        | b'+'
                        | b'-'
                        | b'.'
                        | b'^'
                        | b'_'
                        | b'`'
                        | b'|'
                        | b'~'
                )
        })
}

/// Rencana request: Authorization hanya bila key non-kosong dan bebas
/// karakter kontrol (key berisi CR/LF ditolak utuh, bukan disanitasi
/// diam-diam — cegah header injection). Header kustom diteruskan
/// kecuali yang menimpa auth/host, nama bukan token (mis. mengandung
/// spasi), nilai berkontrol, atau duplikat nama yang sudah ada
/// (termasuk Accept stream: satu saja, yang pertama menang).
pub fn plan_openai_chat(
    base_url: &str,
    api_key: Option<&str>,
    stream: bool,
    custom_headers: &[(String, String)],
) -> RequestPlan {
    let mut headers = vec![("content-type".to_string(), "application/json".to_string())];
    if let Some(key) = api_key
        .map(str::trim)
        .filter(|k| !k.is_empty() && !k.chars().any(|c| c.is_control()))
    {
        headers.push(("authorization".to_string(), format!("Bearer {key}")));
    }
    if stream {
        headers.push(("accept".to_string(), "text/event-stream".to_string()));
    }
    for (name, value) in custom_headers {
        let n = name.to_ascii_lowercase();
        if [
            "authorization",
            "host",
            "content-length",
            "content-type",
            "transfer-encoding",
            "connection",
            "proxy-authorization",
            "cookie",
        ]
        .contains(&n.as_str())
            || n.starts_with("x-forwarded-")
            || !valid_header_name(name)
            || value.chars().any(|c| c.is_control())
            || headers.iter().any(|(existing, _)| existing == &n)
        {
            continue;
        }
        headers.push((n, value.clone()));
    }
    RequestPlan {
        url: chat_url(base_url),
        headers,
        stream,
    }
}

/// Klasifikasi status untuk fallback, semantik status-only dari JS
/// checkFallbackError (accountFallback.js): Retryable = shouldFallback
/// (ganti akun/kredensial: 401/402/403/404/429 dari ERROR_RULES, 5xx
/// transient, dan default JS untuk status lain di luar 4xx), Fatal =
/// requestScoped (4xx lain termasuk 408: request-nya yang ditolak,
/// kredensial sehat, jangan cooldown akun). Aturan teks JS tidak
/// tersedia di sini karena hanya status yang masuk.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    Success,
    Retryable,
    Fatal,
}

pub fn classify_status(status: u16) -> Outcome {
    match status {
        200..=299 => Outcome::Success,
        401 | 402 | 403 | 404 | 429 => Outcome::Retryable,
        400..=499 => Outcome::Fatal,
        _ => Outcome::Retryable,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn golden_urls() {
        assert_eq!(
            chat_url("https://api.example.com"),
            "https://api.example.com/v1/chat/completions"
        );
        assert_eq!(
            chat_url("https://api.example.com/v1/"),
            "https://api.example.com/v1/chat/completions"
        );
        assert_eq!(
            chat_url("https://api.example.com/v1/chat/completions"),
            "https://api.example.com/v1/chat/completions"
        );
    }

    #[test]
    fn golden_plan_auth_and_custom() {
        let p = plan_openai_chat(
            "https://x.test/v1",
            Some(" k "),
            true,
            &[
                ("X-Title".into(), "Yur".into()),
                ("Authorization".into(), "Bearer evil".into()),
            ],
        );
        assert!(p
            .headers
            .contains(&("authorization".into(), "Bearer k".into())));
        assert!(p.headers.contains(&("x-title".into(), "Yur".into())));
        assert_eq!(
            p.headers
                .iter()
                .filter(|(n, _)| n == "authorization")
                .count(),
            1
        );
        assert!(p.stream);
    }

    #[test]
    fn golden_no_key_no_auth() {
        let p = plan_openai_chat("https://x.test", None, false, &[]);
        assert!(!p.headers.iter().any(|(n, _)| n == "authorization"));
    }

    #[test]
    fn golden_outcomes() {
        assert_eq!(classify_status(200), Outcome::Success);
        assert_eq!(classify_status(429), Outcome::Retryable);
        assert_eq!(classify_status(503), Outcome::Retryable);
        // Semantik fallback JS: 401/402/403/404 ganti akun, 4xx lain
        // (termasuk 408) request-scoped.
        for status in [401, 402, 403, 404] {
            assert_eq!(classify_status(status), Outcome::Retryable, "{status}");
        }
        for status in [400, 408, 413, 422] {
            assert_eq!(classify_status(status), Outcome::Fatal, "{status}");
        }
    }

    #[test]
    fn chat_url_v1beta_azure_query() {
        assert_eq!(
            chat_url("https://generativelanguage.googleapis.com/v1beta/openai"),
            "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"
        );
        assert_eq!(
            chat_url("https://generativelanguage.googleapis.com/v1beta/openai/"),
            "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"
        );
        assert_eq!(
            chat_url("https://generativelanguage.googleapis.com/v1beta"),
            "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"
        );
        // Azure deployment + api-version: path sebelum query.
        assert_eq!(
            chat_url("https://res.openai.azure.com/openai/deployments/gpt-4o?api-version=2024-10-21"),
            "https://res.openai.azure.com/openai/deployments/gpt-4o/chat/completions?api-version=2024-10-21"
        );
        assert_eq!(
            chat_url("https://res.openai.azure.com"),
            "https://res.openai.azure.com/openai/v1/chat/completions"
        );
        assert_eq!(
            chat_url("https://api.example.com/v1?api-version=1"),
            "https://api.example.com/v1/chat/completions?api-version=1"
        );
        assert_eq!(
            chat_url("https://api.example.com/v1/chat/completions?api-version=1"),
            "https://api.example.com/v1/chat/completions?api-version=1"
        );
    }

    #[test]
    fn plan_rejects_control_key_spaced_header_dup_accept() {
        // API key berkontrol: tidak ada Authorization sama sekali.
        for key in ["sk-1\r\nX-Injected: 1", "sk-\u{0}1", "sk-\t1"] {
            let p = plan_openai_chat("https://x.test/v1", Some(key), false, &[]);
            assert!(
                !p.headers.iter().any(|(n, _)| n == "authorization"),
                "{key:?}"
            );
        }
        let p = plan_openai_chat(
            "https://x.test/v1",
            Some("sk-ok"),
            true,
            &[
                ("X Title".into(), "spasi".into()),
                (" X-Title".into(), "spasi-depan".into()),
                ("Accept".into(), "application/json".into()),
                ("accept".into(), "text/plain".into()),
                ("X-Title".into(), "Yur".into()),
                ("x-title".into(), "duplikat".into()),
            ],
        );
        assert_eq!(
            p.headers
                .iter()
                .filter(|(n, _)| n == "accept")
                .collect::<Vec<_>>(),
            vec![&("accept".to_string(), "text/event-stream".to_string())]
        );
        assert_eq!(
            p.headers
                .iter()
                .filter(|(n, _)| n == "x-title")
                .collect::<Vec<_>>(),
            vec![&("x-title".to_string(), "Yur".to_string())]
        );
        assert!(!p.headers.iter().any(|(n, _)| n.contains(' ')));
    }
}
