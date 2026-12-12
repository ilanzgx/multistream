use std::collections::HashMap;
use std::io::Write;
use std::path::PathBuf;
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use reqwest::header::{HeaderMap, AUTHORIZATION, COOKIE, ORIGIN, REFERER, SET_COOKIE};
use reqwest::{Client, RequestBuilder};
use serde_json::{json, Value};
use sha1::{Digest, Sha1};
use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, WebviewUrl, WebviewWindowBuilder, WindowEvent};

use super::error::YouTubeError;
use super::state::YouTubeAuthInfo;

const AUTH_FILE_KEY: &str = "youtube_auth";
const YOUTUBE_ORIGIN: &str = "https://www.youtube.com";
const GOOGLE_LOGIN_URL: &str =
    "https://accounts.google.com/ServiceLogin?service=youtube&uilel=3&passive=true&continue=https%3A%2F%2Fwww.youtube.com%2Fsignin%3Faction_handle_signin%3Dtrue%26app%3Ddesktop%26next%3Dhttps%253A%252F%252Fwww.youtube.com%252F";

pub const ALLOWED_COOKIES: &[&str] = &[
    "SAPISID",
    "APISID",
    "HSID",
    "SSID",
    "SID",
    "LOGIN_INFO",
    "SIDCC",
    "PREF",
    "__Secure-1PSID",
    "__Secure-3PSID",
    "__Secure-1PAPISID",
    "__Secure-3PAPISID",
    "__Secure-1PSIDTS",
    "__Secure-3PSIDTS",
    "__Secure-1PSIDCC",
    "__Secure-3PSIDCC",
];

fn auth_file_path() -> Result<PathBuf, YouTubeError> {
    let mut path = dirs::config_dir()
        .ok_or_else(|| YouTubeError::Storage("Could not resolve config directory".to_owned()))?;
    path.push("multistream");

    #[cfg(debug_assertions)]
    path.push(format!("{AUTH_FILE_KEY}_dev"));
    #[cfg(not(debug_assertions))]
    path.push(AUTH_FILE_KEY);

    Ok(path.with_extension("json"))
}

pub fn store_auth(auth: &YouTubeAuthInfo) -> Result<(), YouTubeError> {
    let json = serde_json::to_string(auth).map_err(|e| YouTubeError::Storage(e.to_string()))?;
    let target_path = auth_file_path()?;
    store_auth_file(&target_path, json.as_bytes())
}

fn store_auth_file(path: &std::path::Path, contents: &[u8]) -> Result<(), YouTubeError> {
    let dir = path
        .parent()
        .ok_or_else(|| YouTubeError::Storage("Missing config directory".into()))?;
    std::fs::create_dir_all(dir).map_err(|e| YouTubeError::Storage(e.to_string()))?;
    let mut tmp =
        tempfile::NamedTempFile::new_in(dir).map_err(|e| YouTubeError::Storage(e.to_string()))?;
    tmp.write_all(contents)
        .map_err(|e| YouTubeError::Storage(e.to_string()))?;
    tmp.as_file()
        .sync_all()
        .map_err(|e| YouTubeError::Storage(e.to_string()))?;
    tmp.persist(path)
        .map_err(|e| YouTubeError::Storage(e.error.to_string()))?;
    Ok(())
}

pub fn load_auth() -> Option<YouTubeAuthInfo> {
    let path = auth_file_path().ok()?;
    let bytes = std::fs::read(&path).ok()?;
    let info: YouTubeAuthInfo = serde_json::from_slice(&bytes).ok()?;
    has_required_cookies(&info.cookies).then_some(info)
}

pub fn clear_auth() -> Result<(), YouTubeError> {
    remove_auth_file(&auth_file_path()?)
}

fn remove_auth_file(path: &std::path::Path) -> Result<(), YouTubeError> {
    match std::fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(YouTubeError::Storage(error.to_string())),
    }
}

pub fn filter_allowed_cookies(
    raw: impl IntoIterator<Item = (String, String)>,
) -> HashMap<String, String> {
    let mut filtered = HashMap::new();
    for (name, value) in raw {
        if !value.is_empty() && ALLOWED_COOKIES.contains(&name.as_str()) {
            filtered.insert(name, value);
        }
    }
    filtered
}

pub fn has_required_cookies(cookies: &HashMap<String, String>) -> bool {
    let has_sapisid = cookies.contains_key("SAPISID") || cookies.contains_key("__Secure-3PAPISID");
    let has_sid = cookies.contains_key("SID") || cookies.contains_key("__Secure-3PSID");
    has_sapisid && has_sid
}

pub fn build_cookie_header(cookies: &HashMap<String, String>) -> String {
    let mut pairs: Vec<(&String, &String)> = cookies.iter().collect();
    pairs.sort_by(|a, b| a.0.cmp(b.0));
    pairs
        .into_iter()
        .map(|(k, v)| format!("{k}={v}"))
        .collect::<Vec<_>>()
        .join("; ")
}

pub fn compute_sapisidhash(sapisid: &str, timestamp_secs: u64, origin: &str) -> String {
    let input = format!("{timestamp_secs} {sapisid} {origin}");
    let mut hasher = Sha1::new();
    hasher.update(input.as_bytes());
    let digest = hasher.finalize();
    let hex: String = digest.iter().map(|b| format!("{b:02x}")).collect();
    format!("SAPISIDHASH {timestamp_secs}_{hex}")
}

pub fn build_sapisidhash_from_cookies(cookies: &HashMap<String, String>) -> Option<String> {
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();

    let mut parts = Vec::new();
    if let Some(sapisid) = cookies
        .get("SAPISID")
        .or_else(|| cookies.get("__Secure-3PAPISID"))
    {
        parts.push(compute_sapisidhash(sapisid, ts, YOUTUBE_ORIGIN));
    }
    if let Some(s1p) = cookies.get("__Secure-1PAPISID") {
        let h = compute_sapisidhash(s1p, ts, YOUTUBE_ORIGIN).replacen(
            "SAPISIDHASH ",
            "SAPISID1PHASH ",
            1,
        );
        parts.push(h);
    }
    if let Some(s3p) = cookies.get("__Secure-3PAPISID") {
        let h = compute_sapisidhash(s3p, ts, YOUTUBE_ORIGIN).replacen(
            "SAPISIDHASH ",
            "SAPISID3PHASH ",
            1,
        );
        parts.push(h);
    }

    (!parts.is_empty()).then(|| parts.join(" "))
}

pub fn apply_auth_headers(mut builder: RequestBuilder, auth: &YouTubeAuthInfo) -> RequestBuilder {
    let cookie_header = build_cookie_header(&auth.cookies);
    if !cookie_header.is_empty() {
        builder = builder.header(COOKIE, cookie_header);
    }
    if let Some(sapisidhash) = build_sapisidhash_from_cookies(&auth.cookies) {
        builder = builder.header(AUTHORIZATION, sapisidhash);
    }
    builder = builder
        .header(ORIGIN, YOUTUBE_ORIGIN)
        .header("X-Origin", YOUTUBE_ORIGIN)
        .header(REFERER, format!("{YOUTUBE_ORIGIN}/"))
        .header("X-Goog-AuthUser", &auth.auth_user);

    if let Some(page_id) = auth.page_id.as_deref().filter(|s| !s.is_empty()) {
        builder = builder.header("X-Goog-PageId", page_id);
    }

    builder
}

pub fn merge_set_cookie_headers(
    cookies: &mut HashMap<String, String>,
    headers: &HeaderMap,
) -> bool {
    let mut changed = false;
    for value in headers.get_all(SET_COOKIE) {
        let Ok(raw) = value.to_str() else {
            continue;
        };
        let Some(first_part) = raw.split(';').next() else {
            continue;
        };
        let Some((name, val)) = first_part.split_once('=') else {
            continue;
        };
        let name = name.trim();
        let val = val.trim();
        if val.is_empty() || !ALLOWED_COOKIES.contains(&name) {
            continue;
        }
        if cookies.get(name).map(String::as_str) != Some(val) {
            cookies.insert(name.to_owned(), val.to_owned());
            changed = true;
        }
    }
    changed
}

pub fn extract_ytcfg_string(html: &str, key: &str) -> Option<String> {
    let needle = format!("\"{key}\":\"");
    let start = html.find(&needle)? + needle.len();
    let rest = &html[start..];
    let end = rest.find('"')?;
    Some(rest[..end].to_owned())
}

pub fn is_post_login_youtube_url(url: &reqwest::Url) -> bool {
    let host = url.host_str().unwrap_or_default();
    if host != "www.youtube.com" && host != "youtube.com" && host != "m.youtube.com" {
        return false;
    }
    let path = url.path();
    !path.starts_with("/signin")
        && !path.starts_with("/ServiceLogin")
        && !path.starts_with("/channel_switcher")
        && !path.starts_with("/select_site")
        && !path.starts_with("/logout")
}

pub fn build_innertube_http_client() -> Result<Client, YouTubeError> {
    Client::builder()
        .user_agent(crate::USER_AGENT)
        .use_rustls_tls()
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(YouTubeError::Http)
}

pub async fn authenticate_from_cookies(
    http: &Client,
    mut cookies: HashMap<String, String>,
) -> Result<YouTubeAuthInfo, YouTubeError> {
    if !has_required_cookies(&cookies) {
        return Err(YouTubeError::Auth(
            "Missing required YouTube session cookies".to_owned(),
        ));
    }

    let cookie_header = build_cookie_header(&cookies);
    let home_resp = super::limits::AUTH
        .send(
            http.get(YOUTUBE_ORIGIN)
                .header(COOKIE, &cookie_header)
                .header("Accept-Language", "en-US,en;q=0.9"),
            false,
        )
        .await?;

    merge_set_cookie_headers(&mut cookies, home_resp.headers());
    let html = home_resp.text().await?;

    let api_key = extract_ytcfg_string(&html, "INNERTUBE_API_KEY")
        .ok_or_else(|| YouTubeError::Auth("Could not extract INNERTUBE_API_KEY".to_owned()))?;
    let client_version = extract_ytcfg_string(&html, "INNERTUBE_CLIENT_VERSION")
        .unwrap_or_else(|| "2.20260101.00.00".to_owned());
    let page_id = extract_ytcfg_string(&html, "DELEGATED_SESSION_ID").filter(|s| !s.is_empty());
    let auth_user = extract_ytcfg_string(&html, "SESSION_INDEX")
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "0".to_owned());

    let mut temp_auth = YouTubeAuthInfo {
        cookies,
        username: String::new(),
        channel_name: None,
        avatar_url: None,
        page_id,
        auth_user,
    };

    let (username, channel_name, avatar_url) = fetch_account_menu(
        http,
        YOUTUBE_ORIGIN,
        &mut temp_auth,
        &api_key,
        &client_version,
    )
    .await?;

    temp_auth.username = username;
    temp_auth.channel_name = channel_name;
    temp_auth.avatar_url = avatar_url;

    Ok(temp_auth)
}

pub async fn validate_stored_auth(
    http: &Client,
    auth: &mut YouTubeAuthInfo,
) -> Result<bool, YouTubeError> {
    validate_stored_auth_at(http, auth, YOUTUBE_ORIGIN).await
}

async fn validate_stored_auth_at(
    http: &Client,
    auth: &mut YouTubeAuthInfo,
    origin: &str,
) -> Result<bool, YouTubeError> {
    let home_resp = super::limits::AUTH
        .send(
            apply_auth_headers(http.get(origin), auth).header("Accept-Language", "en-US,en;q=0.9"),
            false,
        )
        .await?;
    if home_resp.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err(YouTubeError::AuthExpired);
    }
    let home_resp = home_resp.error_for_status()?;

    let mut changed = merge_set_cookie_headers(&mut auth.cookies, home_resp.headers());
    let html = home_resp.text().await?;

    let Some(api_key) = extract_ytcfg_string(&html, "INNERTUBE_API_KEY") else {
        return Err(YouTubeError::Auth(
            "YouTube homepage metadata is unavailable".to_owned(),
        ));
    };
    let client_version = extract_ytcfg_string(&html, "INNERTUBE_CLIENT_VERSION")
        .unwrap_or_else(|| "2.20260101.00.00".to_owned());

    let before_cookies = auth.cookies.clone();
    let (username, channel_name, avatar_url) =
        fetch_account_menu(http, origin, auth, &api_key, &client_version).await?;

    if auth.username != username
        || auth.channel_name != channel_name
        || auth.avatar_url != avatar_url
        || auth.cookies != before_cookies
    {
        auth.username = username;
        auth.channel_name = channel_name;
        auth.avatar_url = avatar_url;
        changed = true;
    }

    Ok(changed)
}

async fn fetch_account_menu(
    http: &Client,
    origin: &str,
    auth: &mut YouTubeAuthInfo,
    api_key: &str,
    client_version: &str,
) -> Result<(String, Option<String>, Option<String>), YouTubeError> {
    let url = format!("{origin}/youtubei/v1/account/account_menu?key={api_key}");
    let body = json!({
        "context": {
            "client": {
                "clientName": "WEB",
                "clientVersion": client_version,
                "hl": "en",
                "gl": "US"
            }
        }
    });

    let resp = super::limits::AUTH
        .send(
            apply_auth_headers(http.post(&url), auth)
                .header("X-YouTube-Client-Name", "1")
                .header("X-YouTube-Client-Version", client_version)
                .json(&body),
            false,
        )
        .await?;

    let (data, headers) = read_authenticated_json(resp).await?;
    if data.pointer("/error/status").is_some() {
        let msg = data
            .pointer("/error/message")
            .and_then(Value::as_str)
            .unwrap_or("Account menu error");
        return Err(YouTubeError::Auth(msg.to_owned()));
    }
    merge_set_cookie_headers(&mut auth.cookies, &headers);

    parse_account_menu_profile(&data).ok_or_else(|| {
        log::warn!("[YouTubeAuth] account_menu returned unexpected payload without activeAccountHeaderRenderer");
        YouTubeError::Auth("Could not read YouTube channel profile from session".to_owned())
    })
}

fn is_auth_expired(status: reqwest::StatusCode, data: &Value) -> bool {
    status == reqwest::StatusCode::UNAUTHORIZED
        || data.pointer("/error/status").and_then(Value::as_str) == Some("UNAUTHENTICATED")
}

pub async fn read_authenticated_json(
    response: reqwest::Response,
) -> Result<(Value, HeaderMap), YouTubeError> {
    let status = response.status();
    if is_auth_expired(status, &Value::Null) {
        return Err(YouTubeError::AuthExpired);
    }
    let headers = response.headers().clone();
    let http_error = response.error_for_status_ref().err();
    let data = response.json().await?;
    if is_auth_expired(status, &data) {
        return Err(YouTubeError::AuthExpired);
    }
    if let Some(error) = http_error {
        return Err(error.into());
    }
    Ok((data, headers))
}

fn extract_text(val: Option<&Value>) -> Option<String> {
    let v = val?;
    if let Some(s) = v.get("simpleText").and_then(Value::as_str) {
        let trimmed = s.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_owned());
        }
    }
    if let Some(runs) = v.get("runs").and_then(Value::as_array) {
        let joined: String = runs
            .iter()
            .filter_map(|r| r.get("text").and_then(Value::as_str))
            .collect();
        let trimmed = joined.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_owned());
        }
    }
    None
}

fn find_active_account_header(val: &Value) -> Option<&Value> {
    match val {
        Value::Object(map) => {
            if let Some(header) = map.get("activeAccountHeaderRenderer") {
                return Some(header);
            }
            for child in map.values() {
                if let Some(found) = find_active_account_header(child) {
                    return Some(found);
                }
            }
            None
        }
        Value::Array(arr) => {
            for item in arr {
                if let Some(found) = find_active_account_header(item) {
                    return Some(found);
                }
            }
            None
        }
        _ => None,
    }
}

pub fn parse_account_menu_profile(
    data: &Value,
) -> Option<(String, Option<String>, Option<String>)> {
    let header = find_active_account_header(data)?;

    let account_name = extract_text(header.get("accountName"));
    let channel_handle =
        extract_text(header.get("channelHandle")).map(|s| s.trim_start_matches('@').to_owned());
    let avatar_url = header
        .pointer("/accountPhoto/thumbnails/0/url")
        .and_then(Value::as_str)
        .map(str::to_owned);

    let username = channel_handle.or_else(|| account_name.clone())?;
    Some((username, account_name, avatar_url))
}

pub async fn start_webview_login(
    app: &AppHandle,
    state: &super::state::YouTubeState,
    attempt_id: u64,
    cancel_rx: &mut tokio::sync::oneshot::Receiver<()>,
) -> Result<HashMap<String, String>, YouTubeError> {
    let attempt = state.login_attempt.lock().await;
    if attempt.is_cancelled(attempt_id) {
        return Err(YouTubeError::LoginCancelled);
    }
    let (result_tx, result_rx) =
        tokio::sync::oneshot::channel::<Result<HashMap<String, String>, YouTubeError>>();
    let shared_tx = Arc::new(StdMutex::new(Some(result_tx)));

    let login_url: tauri::Url = GOOGLE_LOGIN_URL
        .parse()
        .map_err(|e| YouTubeError::Webview(format!("Invalid login URL: {e}")))?;

    let tx_load = Arc::clone(&shared_tx);
    let tx_close = Arc::clone(&shared_tx);

    let login_window = WebviewWindowBuilder::new(
        app,
        format!("youtube-login-{attempt_id}"),
        WebviewUrl::External(login_url),
    )
    .title("YouTube Login")
    .incognito(true)
    .inner_size(520.0, 680.0)
    .center()
    .resizable(true)
    .user_agent(crate::USER_AGENT)
    .additional_browser_args(crate::BROWSER_ARGS)
    .on_page_load(move |window, payload| {
        if payload.event() != PageLoadEvent::Finished {
            return;
        }
        let Ok(parsed) = reqwest::Url::parse(payload.url().as_str()) else {
            return;
        };
        if !is_post_login_youtube_url(&parsed) {
            return;
        }

        // Must run off the WebView2 UI thread — calling cookies_for_url synchronously
        // inside on_page_load deadlocks the window's STA thread on Windows.
        let tx_load = Arc::clone(&tx_load);
        tauri::async_runtime::spawn(async move {
            let mut collected = Vec::new();
            if let Ok(url) = "https://www.youtube.com".parse() {
                if let Ok(cookies) = window.cookies_for_url(url) {
                    for c in cookies {
                        collected.push((c.name().to_owned(), c.value().to_owned()));
                    }
                }
            }

            let filtered = filter_allowed_cookies(collected);
            if has_required_cookies(&filtered) {
                if let Ok(mut guard) = tx_load.lock() {
                    if let Some(tx) = guard.take() {
                        let _ = tx.send(Ok(filtered));
                    }
                }
            }
        });
    })
    .build()
    .map_err(|e| YouTubeError::Webview(format!("Failed to open YouTube login window: {e}")))?;

    login_window.on_window_event(move |event| {
        if matches!(
            event,
            WindowEvent::CloseRequested { .. } | WindowEvent::Destroyed
        ) {
            if let Ok(mut guard) = tx_close.lock() {
                if let Some(tx) = guard.take() {
                    let _ = tx.send(Err(YouTubeError::LoginCancelled));
                }
            }
        }
    });

    drop(attempt);
    let outcome = tokio::select! {
        biased;
        _ = cancel_rx => Err(YouTubeError::LoginCancelled),
        res = result_rx => res.unwrap_or_else(|_| {
            Err(YouTubeError::Auth("Login window closed unexpectedly".to_owned()))
        }),
        _ = tokio::time::sleep(Duration::from_secs(300)) => {
            Err(YouTubeError::Auth("Authentication timeout (5 minutes).".to_owned()))
        }
    };
    let _ = login_window.close();

    outcome
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn atomic_storage_replaces_old_credentials_and_reports_real_removal_failures() {
        // Arrange
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("session.json");
        let invalid_target = dir.path().join("directory");
        std::fs::create_dir(&invalid_target).unwrap();

        // Act
        store_auth_file(&path, b"first").unwrap();
        store_auth_file(&path, b"second").unwrap();
        let failed_write = store_auth_file(&invalid_target, b"unpublished");
        let failed_removal = remove_auth_file(&invalid_target);

        // Assert
        assert_eq!(std::fs::read(&path).unwrap(), b"second");
        assert!(matches!(failed_write, Err(YouTubeError::Storage(_))));
        assert!(matches!(failed_removal, Err(YouTubeError::Storage(_))));
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 2);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        remove_auth_file(&path).unwrap();
        remove_auth_file(&path).unwrap();
    }

    #[tokio::test]
    async fn saved_credentials_survive_connectivity_and_permission_failures_then_validate() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        // Arrange
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let offline_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let offline = format!("http://{}", offline_listener.local_addr().unwrap());
        drop(offline_listener);
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("session.json");
        let mut auth = YouTubeAuthInfo {
            cookies: HashMap::from([
                ("SAPISID".into(), "pretend".into()),
                ("SID".into(), "test".into()),
            ]),
            username: "tester".into(),
            channel_name: Some("Tester".into()),
            avatar_url: None,
            page_id: None,
            auth_user: "0".into(),
        };
        let saved = serde_json::to_vec(&auth).unwrap();
        store_auth_file(&path, &saved).unwrap();
        let home = r#"<script>ytcfg.set({"INNERTUBE_API_KEY":"test"});</script>"#;
        let account = r#"{"activeAccountHeaderRenderer":{"accountName":{"simpleText":"Tester"},"channelHandle":{"simpleText":"@tester"}}}"#;
        let server = tokio::spawn(async move {
            for (status, body) in [
                ("200 OK", home),
                (
                    "403 Forbidden",
                    r#"{"error":{"status":"PERMISSION_DENIED"}}"#,
                ),
                ("429 Too Many Requests\r\nRetry-After: 0", ""),
                ("503 Service Unavailable", ""),
                ("200 OK", home),
                ("200 OK", account),
                ("401 Unauthorized", ""),
            ] {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut request = [0; 4096];
                stream.read(&mut request).await.unwrap();
                let response = format!(
                    "HTTP/1.1 {status}\r\nContent-Length: {}\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                stream.write_all(response.as_bytes()).await.unwrap();
            }
        });
        let http = Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(3))
            .build()
            .unwrap();

        // Act
        let lost_network = validate_stored_auth_at(&http, &mut auth, &offline).await;
        let permission_denied = validate_stored_auth_at(&http, &mut auth, &origin).await;
        let rate_limited = validate_stored_auth_at(&http, &mut auth, &origin).await;
        let unavailable = validate_stored_auth_at(&http, &mut auth, &origin).await;
        let recovered = validate_stored_auth_at(&http, &mut auth, &origin).await;
        let expired = validate_stored_auth_at(&http, &mut auth, &origin).await;
        let mut current = None;
        let clear = || remove_auth_file(&path).unwrap();
        let was_unavailable = matches!(unavailable, Err(YouTubeError::Http(_)));
        let retry =
            !super::super::commands::apply_restore(&mut current, auth.clone(), unavailable, clear);
        let preserved = std::fs::read(&path).unwrap();
        let was_expired = matches!(expired, Err(YouTubeError::AuthExpired));
        let revoked = super::super::commands::apply_restore(&mut current, auth, expired, clear);

        // Assert
        assert!(matches!(lost_network, Err(YouTubeError::Http(_))));
        assert!(matches!(rate_limited, Err(YouTubeError::Throttled)));
        assert!(matches!(permission_denied, Err(YouTubeError::Http(_))));
        assert!(matches!(recovered, Ok(false)));
        assert!(was_unavailable && retry);
        assert_eq!(preserved, saved);
        assert!(was_expired && revoked);
        assert!(current.is_none());
        assert!(!path.exists());
        server.await.unwrap();
    }

    #[test]
    fn only_revokes_an_explicitly_rejected_session() {
        // Arrange
        use reqwest::StatusCode;
        let denied = json!({ "error": { "status": "PERMISSION_DENIED" } });
        let expired = json!({ "error": { "status": "UNAUTHENTICATED" } });

        // Act & Assert
        assert!(is_auth_expired(StatusCode::UNAUTHORIZED, &Value::Null));
        assert!(is_auth_expired(StatusCode::FORBIDDEN, &expired));
        assert!(!is_auth_expired(StatusCode::FORBIDDEN, &denied));
        assert!(!is_auth_expired(
            StatusCode::TOO_MANY_REQUESTS,
            &Value::Null
        ));
        assert!(!is_auth_expired(
            StatusCode::SERVICE_UNAVAILABLE,
            &Value::Null
        ));
    }
    use reqwest::header::HeaderValue;

    #[test]
    fn should_compute_deterministic_sapisidhash() {
        // Arrange
        let sapisid = "test_sapisid_value";
        let timestamp = 1_700_000_000_u64;
        let origin = "https://www.youtube.com";

        // Act
        let header = compute_sapisidhash(sapisid, timestamp, origin);

        // Assert
        assert!(header.starts_with("SAPISIDHASH 1700000000_"));
        let hex_part = header.strip_prefix("SAPISIDHASH 1700000000_").unwrap();
        assert_eq!(hex_part.len(), 40);
        assert!(hex_part
            .chars()
            .all(|c| c.is_ascii_hexdigit() && !c.is_uppercase()));
    }

    #[test]
    fn should_filter_only_allowed_cookies_and_validate_required_pair() {
        // Arrange
        let raw = vec![
            ("SAPISID".to_owned(), "sap123".to_owned()),
            ("SID".to_owned(), "sid456".to_owned()),
            ("UNRELATED_TRACKER".to_owned(), "nope".to_owned()),
            ("HSID".to_owned(), "".to_owned()),
        ];

        // Act
        let filtered = filter_allowed_cookies(raw);

        // Assert
        assert_eq!(filtered.len(), 2);
        assert!(has_required_cookies(&filtered));
        assert!(!filtered.contains_key("UNRELATED_TRACKER"));
        assert!(!filtered.contains_key("HSID"));
    }

    #[test]
    fn should_merge_rotated_set_cookie_headers_and_detect_noop() {
        // Arrange
        let mut cookies = HashMap::from([
            ("SAPISID".to_owned(), "sap1".to_owned()),
            ("__Secure-1PSIDTS".to_owned(), "old_ts".to_owned()),
        ]);
        let mut headers = HeaderMap::new();
        headers.append(
            SET_COOKIE,
            HeaderValue::from_static("__Secure-1PSIDTS=new_ts; Path=/; Secure; HttpOnly"),
        );
        headers.append(
            SET_COOKIE,
            HeaderValue::from_static("IGNORED_COOKIE=abc; Path=/"),
        );

        // Act
        let first_changed = merge_set_cookie_headers(&mut cookies, &headers);
        let second_changed = merge_set_cookie_headers(&mut cookies, &headers);

        // Assert
        assert!(first_changed);
        assert!(!second_changed);
        assert_eq!(
            cookies.get("__Secure-1PSIDTS").map(String::as_str),
            Some("new_ts")
        );
        assert!(!cookies.contains_key("IGNORED_COOKIE"));
    }

    #[test]
    fn should_detect_post_login_youtube_urls() {
        // Arrange
        let home = reqwest::Url::parse("https://www.youtube.com/").unwrap();
        let signin = reqwest::Url::parse("https://www.youtube.com/signin?next=/").unwrap();
        let switcher = reqwest::Url::parse("https://www.youtube.com/channel_switcher").unwrap();
        let google = reqwest::Url::parse("https://accounts.google.com/v3/signin").unwrap();

        // Act & Assert
        assert!(is_post_login_youtube_url(&home));
        assert!(!is_post_login_youtube_url(&signin));
        assert!(!is_post_login_youtube_url(&switcher));
        assert!(!is_post_login_youtube_url(&google));
    }

    #[test]
    fn should_parse_account_menu_profile_with_handle() {
        // Arrange
        let payload = json!({
            "actions": [{
                "openPopupAction": {
                    "popup": {
                        "multiPageMenuRenderer": {
                            "header": {
                                "activeAccountHeaderRenderer": {
                                    "accountName": { "simpleText": "Ilan Gaming" },
                                    "channelHandle": { "simpleText": "@ilangaming" },
                                    "accountPhoto": {
                                        "thumbnails": [{ "url": "https://yt3.ggpht.com/avatar.jpg" }]
                                    }
                                }
                            }
                        }
                    }
                }
            }]
        });

        // Act
        let profile = parse_account_menu_profile(&payload);

        // Assert
        assert_eq!(
            profile,
            Some((
                "ilangaming".to_owned(),
                Some("Ilan Gaming".to_owned()),
                Some("https://yt3.ggpht.com/avatar.jpg".to_owned())
            ))
        );
    }
}
