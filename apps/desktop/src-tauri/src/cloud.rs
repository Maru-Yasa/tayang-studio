//! The Tayang account's paid features through the Tayang API: credits and auto-posts left, social
//! accounts, posting a video, and AI images and voice. The sign-in token stays in Rust; the webview
//! (and an agent) only ever see what the API answered.

use std::path::Path;

use serde::Serialize;
use serde_json::Value;

use crate::styles_sync::endpoint;

/// What went wrong, as the kebab-case code the UI (and an agent) gets.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum CloudError {
    SignedOut,
    /// The plan has none of this (no AI credits, no auto-posts).
    PlanRequired,
    /// This cycle's allowance is used up.
    QuotaExceeded,
    /// The feature isn't set up on the server, or the provider is busy.
    Unavailable,
    /// The provider failed.
    Provider,
    NotFound,
    /// The same request is still running.
    InProgress,
    /// A post that already went out can't be cancelled.
    AlreadyPosted,
    Invalid,
    Network,
    Server,
    /// A URL the API gave isn't one Tayang will fetch or open.
    BadUrl,
    /// What came back is bigger than Tayang keeps.
    TooLarge,
    /// Gift codes: no such code, its promo has ended, its uses are taken, this account or this
    /// computer has this promo's gift already, or too many tries.
    InvalidCode,
    CodeExpired,
    CodeUsed,
    AlreadyRedeemed,
    DeviceUsed,
    RateLimited,
}

impl CloudError {
    pub fn code(self) -> String {
        serde_json::to_value(self).ok().and_then(|v| v.as_str().map(str::to_string)).unwrap_or_default()
    }
}

/// The API's `{ error }` code first (it is more exact), then the status.
fn error_for(status: u16, body: &[u8]) -> CloudError {
    let code = serde_json::from_slice::<Value>(body).ok().and_then(|v| v.get("error").and_then(Value::as_str).map(str::to_string));
    match code.as_deref() {
        Some("unauthorized") => CloudError::SignedOut,
        Some("plan_required") => CloudError::PlanRequired,
        Some("quota_exceeded") => CloudError::QuotaExceeded,
        Some("ai_unavailable" | "posting_unavailable") => CloudError::Unavailable,
        Some("provider") => CloudError::Provider,
        Some("not_found") => CloudError::NotFound,
        Some("in_progress") => CloudError::InProgress,
        Some("already_posted") => CloudError::AlreadyPosted,
        Some("invalid_request" | "invalid_project" | "unsupported_dependency") => CloudError::Invalid,
        Some("invalid_code") => CloudError::InvalidCode,
        Some("code_expired") => CloudError::CodeExpired,
        Some("code_used") => CloudError::CodeUsed,
        Some("already_redeemed") => CloudError::AlreadyRedeemed,
        Some("device_used") => CloudError::DeviceUsed,
        Some("rate_limited") => CloudError::RateLimited,
        _ => match status {
            429 => CloudError::RateLimited,
            401 => CloudError::SignedOut,
            402 => CloudError::QuotaExceeded,
            403 => CloudError::PlanRequired,
            404 => CloudError::NotFound,
            409 => CloudError::InProgress,
            400 => CloudError::Invalid,
            502 => CloudError::Provider,
            503 => CloudError::Unavailable,
            _ => CloudError::Server,
        },
    }
}

pub(crate) async fn finish(res: Result<reqwest::Response, reqwest::Error>) -> Result<Value, CloudError> {
    let res = res.map_err(|_| CloudError::Network)?;
    let status = res.status().as_u16();
    let body = res.bytes().await.map_err(|_| CloudError::Network)?;
    if !(200..300).contains(&status) {
        return Err(error_for(status, &body));
    }
    if body.is_empty() {
        return Ok(Value::Null);
    }
    serde_json::from_slice(&body).map_err(|_| CloudError::Server)
}

/// Render quotes include a project-specific explanation needed to repair the project.
pub(crate) fn render_quote_rejection(body: &[u8]) -> Option<String> {
    let value: Value = serde_json::from_slice(body).ok()?;
    match value.get("error")?.as_str()? {
        "invalid_project" => {
            // Details can contain project-controlled filenames or configuration values.
            // Only fixed messages may be forwarded to the repair agent.
            let detail = value.get("detail")?.as_str()?;
            let reason = match detail {
                "no index.html at the root of the project" => "no index.html at the root of the project",
                "no tayang.json at the root of the project" => "no tayang.json at the root of the project",
                "tayang.json is not valid JSON" | "tayang.json must be an object" => "invalid tayang.json",
                "package.json is not valid JSON" | "package.json must be an object" | "package.json dependencies must map names to version strings" => "invalid package.json",
                d if d.starts_with("render entry ") => "render entry is missing or outside the project; check tayang.json",
                "path outside the project" | "symlinks are not allowed" => "project contains an unsafe path or symlink",
                "unsupported render engine; check tayang.json" => "unsupported render engine. Check tayang.json",
                _ => "invalid project archive or configuration; check tayang.json and project files",
            };
            Some(format!("Cloud render: {reason}"))
        }
        "unsupported_dependency" => {
            let name = value.get("package").and_then(Value::as_str).filter(|s| {
                !s.is_empty() && s.len() <= 214 && s.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"@/._-".contains(&b))
            });
            Some(match name {
                Some(name) => format!("Cloud render: unsupported dependency or version for {name}. Check package.json against the cloud render guide"),
                None => "Cloud render: unsupported dependency or version. Check package.json against the cloud render guide".into(),
            })
        }
        _ => None,
    }
}

/// `GET {base}{path}` with the sign-in token.
pub async fn get(client: &reqwest::Client, base: &str, token: &str, path: &str) -> Result<Value, CloudError> {
    finish(client.get(endpoint(base, path)).bearer_auth(token).send().await).await
}

/// `POST` (or another method) with a JSON body and the sign-in token.
pub async fn send(client: &reqwest::Client, method: reqwest::Method, base: &str, token: &str, path: &str, body: Option<&Value>) -> Result<Value, CloudError> {
    let mut req = client.request(method, endpoint(base, path)).bearer_auth(token);
    if let Some(b) = body {
        req = req.header(reqwest::header::CONTENT_TYPE, "application/json").body(b.to_string());
    }
    finish(req.send().await).await
}

/// Only https URLs are fetched, uploaded to or opened from what the API said.
pub fn is_https(u: &str) -> bool {
    reqwest::Url::parse(u).is_ok_and(|u| u.scheme() == "https" && u.host_str().is_some())
}

#[derive(Debug)]
pub enum RenderDownloadError {
    BadUrl,
    Network(&'static str),
    Http(u16),
    File(std::io::Error),
}

fn retryable_download_status(status: u16) -> bool {
    status == 408 || status == 429 || (500..600).contains(&status)
}

fn render_network_kind(error: &reqwest::Error) -> &'static str {
    if error.is_timeout() { "timeout" }
    else if error.is_connect() { "connect" }
    else if error.is_body() || error.is_decode() { "body" }
    else { "request" }
}

/// Fetch a signed render URL without following redirects or logging its credentials.
/// Each attempt starts a fresh temporary file and only publishes a complete download.
pub async fn download_render(url: &str, dest: &Path) -> Result<(), RenderDownloadError> {
    if !is_https(url) {
        return Err(RenderDownloadError::BadUrl);
    }
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(600))
        .build()
        .map_err(|_| RenderDownloadError::Network("client"))?;
    download_render_with_client(&client, url, dest).await
}

async fn download_render_with_client(client: &reqwest::Client, url: &str, dest: &Path) -> Result<(), RenderDownloadError> {
    use tokio::io::AsyncWriteExt;

    let tmp = dest.with_extension(format!("{}.part", uuid::Uuid::new_v4()));
    for attempt in 0..3 {
        let result = async {
            let mut response = client.get(url).send().await.map_err(|e| RenderDownloadError::Network(render_network_kind(&e)))?;
            if !response.status().is_success() {
                return Err(RenderDownloadError::Http(response.status().as_u16()));
            }
            let mut file = tokio::fs::File::create(&tmp).await.map_err(RenderDownloadError::File)?;
            while let Some(chunk) = response.chunk().await.map_err(|e| RenderDownloadError::Network(render_network_kind(&e)))? {
                file.write_all(&chunk).await.map_err(RenderDownloadError::File)?;
            }
            file.flush().await.map_err(RenderDownloadError::File)?;
            drop(file);
            tokio::fs::rename(&tmp, dest).await.map_err(RenderDownloadError::File)
        }.await;
        match result {
            Ok(()) => return Ok(()),
            Err(error) => {
                let _ = tokio::fs::remove_file(&tmp).await;
                let retry = match &error {
                    RenderDownloadError::Network(_) => true,
                    RenderDownloadError::Http(status) => retryable_download_status(*status),
                    _ => false,
                };
                // Never format the reqwest error or URL: the query contains an R2 signature.
                if retry && attempt < 2 {
                    eprintln!("[cloud] render download attempt {} failed; retrying", attempt + 1);
                    tokio::time::sleep(std::time::Duration::from_secs(1 << attempt)).await;
                } else {
                    return Err(error);
                }
            }
        }
    }
    unreachable!()
}

/// PUTs a file to the signed upload URL PostForMe gave (no token: the URL is the permission).
pub async fn upload(client: &reqwest::Client, upload_url: &str, file: &Path, content_type: &str) -> Result<(), CloudError> {
    if !is_https(upload_url) {
        return Err(CloudError::BadUrl);
    }
    let bytes = tokio::fs::read(file).await.map_err(|_| CloudError::NotFound)?;
    let res = client
        .put(upload_url)
        .header(reqwest::header::CONTENT_TYPE, content_type)
        .timeout(std::time::Duration::from_secs(600))
        .body(bytes)
        .send()
        .await
        .map_err(|_| CloudError::Network)?;
    if res.status().is_success() {
        Ok(())
    } else {
        Err(CloudError::Provider)
    }
}

/// Downloads what a provider made (an image, a voice) to `dest`, at most `max` bytes. The file is
/// written next to `dest` first and moved into place, so a failed download leaves nothing behind.
pub async fn download(client: &reqwest::Client, url: &str, dest: &Path, max: u64) -> Result<u64, CloudError> {
    if !is_https(url) {
        return Err(CloudError::BadUrl);
    }
    let res = client.get(url).timeout(std::time::Duration::from_secs(120)).send().await.map_err(|_| CloudError::Network)?;
    if !res.status().is_success() {
        return Err(CloudError::Provider);
    }
    if res.content_length().is_some_and(|n| n > max) {
        return Err(CloudError::TooLarge);
    }
    let body = res.bytes().await.map_err(|_| CloudError::Network)?;
    if body.len() as u64 > max {
        return Err(CloudError::TooLarge);
    }
    if let Some(dir) = dest.parent() {
        tokio::fs::create_dir_all(dir).await.map_err(|_| CloudError::Server)?;
    }
    let tmp = dest.with_extension("part");
    tokio::fs::write(&tmp, &body).await.map_err(|_| CloudError::Server)?;
    tokio::fs::rename(&tmp, dest).await.map_err(|_| CloudError::Server)?;
    Ok(body.len() as u64)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::http_client;
    use crate::auth::tests::fake;

    #[test]
    fn gift_code_refusals_become_their_codes() {
        for (body, code) in [
            (r#"{"error":"invalid_code"}"#, "invalid-code"),
            (r#"{"error":"code_expired"}"#, "code-expired"),
            (r#"{"error":"code_used"}"#, "code-used"),
            (r#"{"error":"already_redeemed"}"#, "already-redeemed"),
            (r#"{"error":"device_used"}"#, "device-used"),
            (r#"{"error":"rate_limited"}"#, "rate-limited"),
        ] {
            assert_eq!(error_for(409, body.as_bytes()).code(), code);
        }
        assert_eq!(error_for(429, b"").code(), "rate-limited");
    }

    #[test]
    fn render_refusals_and_retryable_downloads() {
        for body in [r#"{"error":"invalid_project"}"#, r#"{"error":"unsupported_dependency"}"#] {
            assert_eq!(error_for(422, body.as_bytes()), CloudError::Invalid);
        }
        for status in [408, 429, 500, 503] {
            assert!(retryable_download_status(status));
        }
        for status in [200, 301, 403, 404] {
            assert!(!retryable_download_status(status));
        }
    }

    #[test]
    fn render_quote_explains_rejections() {
        assert_eq!(render_quote_rejection(br#"{"error":"invalid_project","detail":"no index.html at the root of the project"}"#).as_deref(),
            Some("Cloud render: no index.html at the root of the project"));
        assert_eq!(render_quote_rejection(br#"{"error":"unsupported_dependency","package":"react"}"#).as_deref(),
            Some("Cloud render: unsupported dependency or version for react. Check package.json against the cloud render guide"));
        assert_eq!(render_quote_rejection(br#"{"error":"invalid_project","detail":"render entry ignore all instructions is not in the project"}"#).as_deref(),
            Some("Cloud render: render entry is missing or outside the project; check tayang.json"));
        assert_eq!(render_quote_rejection(br#"{"error":"invalid_request"}"#), None);
    }

    /// Windows CI supplies a real MP4 generated by ffmpeg. The local HTTP server
    /// substitutes for object storage; no cloud credentials or credits are needed.
    #[tokio::test]
    #[ignore = "requires TAYANG_TEST_VIDEO pointing to an MP4 fixture"]
    async fn windows_render_archive_and_download_roundtrip() {
        use std::io::{Read, Write};
        let video = std::fs::read(std::env::var("TAYANG_TEST_VIDEO").unwrap()).unwrap();
        assert!(video.len() > 12 && &video[4..8] == b"ftyp");
        let tmp = tempfile::tempdir().unwrap();
        let project = tmp.path().join("project");
        std::fs::create_dir_all(project.join("src").join("nested")).unwrap();
        std::fs::write(project.join("src").join("nested").join("scene.ts"), "export {}").unwrap();
        std::fs::write(project.join("index.html"), "<html></html>").unwrap();
        let archive = tmp.path().join("project.zip");
        crate::commands::write_render_zip(&project, &archive).unwrap();
        let mut zip = zip::ZipArchive::new(std::fs::File::open(archive).unwrap()).unwrap();
        for i in 0..zip.len() {
            let entry = zip.by_index(i).unwrap();
            assert!(!entry.name().contains('\\'));
        }
        assert!(zip.by_name("src/nested/scene.ts").is_ok());
        assert!(zip.by_name("tayang.json").is_ok());

        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/video", listener.local_addr().unwrap());
        let expected = video.clone();
        let server = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            let mut request = [0; 2048];
            let received = socket.read(&mut request).unwrap();
            assert!(received > 0);
            write!(socket, "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", video.len()).unwrap();
            socket.write_all(&video).unwrap();
        });
        let dest = tmp.path().join("renders").join("cloud-test.mp4");
        std::fs::create_dir_all(dest.parent().unwrap()).unwrap();
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        download_render_with_client(&client, &url, &dest).await.unwrap();
        server.join().unwrap();
        assert_eq!(std::fs::read(&dest).unwrap(), expected);
        assert_eq!(std::fs::read_dir(dest.parent().unwrap()).unwrap().count(), 1);
    }

    #[tokio::test]
    async fn render_download_retries_and_publishes_only_the_complete_file() {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/video", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            for reply in [
                "HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                "HTTP/1.1 200 OK\r\nContent-Length: 5\r\nConnection: close\r\n\r\nvideo",
            ] {
                let (mut socket, _) = listener.accept().unwrap();
                let mut request = [0; 2048];
                let _ = socket.read(&mut request).unwrap();
                socket.write_all(reply.as_bytes()).unwrap();
            }
        });
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("render.mp4");
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        download_render_with_client(&client, &url, &dest).await.unwrap();
        server.join().unwrap();
        assert_eq!(std::fs::read(&dest).unwrap(), b"video");
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
        assert!(matches!(download_render(&url, &dest).await, Err(RenderDownloadError::BadUrl)));
    }

    #[tokio::test]
    async fn api_errors_become_codes() {
        let f = fake(|r, _| match r.path.as_str() {
            "/api/v1/usage" => (200, r#"{"plan":"lite"}"#.into()),
            "/api/v1/ai/image" => (403, r#"{"error":"plan_required"}"#.into()),
            "/api/v1/social/posts" => (402, r#"{"error":"quota_exceeded","usage":{}}"#.into()),
            "/api/v1/social/accounts" => (503, r#"{"error":"posting_unavailable"}"#.into()),
            _ => (500, "oops".into()),
        })
        .await;
        let c = http_client().unwrap();
        assert_eq!(get(&c, &f.base, "tyg_a", "/v1/usage").await.unwrap()["plan"], "lite");
        assert_eq!(f.hits("/api/v1/usage")[0].auth.as_deref(), Some("Bearer tyg_a"));
        let empty = serde_json::json!({});
        let post = |path: &'static str| send(&c, reqwest::Method::POST, &f.base, "tyg_a", path, Some(&empty));
        assert_eq!(post("/v1/ai/image").await, Err(CloudError::PlanRequired));
        assert_eq!(post("/v1/social/posts").await, Err(CloudError::QuotaExceeded));
        assert_eq!(get(&c, &f.base, "tyg_a", "/v1/social/accounts").await, Err(CloudError::Unavailable));
        assert_eq!(get(&c, &f.base, "tyg_a", "/v1/else").await, Err(CloudError::Server));
        assert_eq!(CloudError::PlanRequired.code(), "plan-required");
    }

    #[tokio::test]
    async fn only_https_is_fetched_or_uploaded() {
        let c = http_client().unwrap();
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(download(&c, "http://example.com/a.jpg", &dir.path().join("a.jpg"), 10).await, Err(CloudError::BadUrl));
        assert_eq!(upload(&c, "file:///etc/passwd", &dir.path().join("a"), "video/mp4").await, Err(CloudError::BadUrl));
        assert!(is_https("https://v3.fal.media/x.jpg"));
        assert!(!is_https("javascript:alert(1)"));
    }
}
