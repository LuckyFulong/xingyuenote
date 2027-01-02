use std::collections::{HashMap, VecDeque};
use std::net::{IpAddr, Ipv4Addr, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use reqwest::Url;
use serde::Serialize;
use tauri::{AppHandle, Emitter, LogicalSize, Manager, Size, State, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_autostart::ManagerExt as AutostartExt;
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_updater::UpdaterExt;

mod clipper_server;
mod import_fs;
mod lan_sync;
mod local_sync;
mod mcp_server;
mod net_proxy;
mod ocr;
mod oauth_loopback;
mod onenote_offline;
mod pdf_render;
mod secure_store;
mod sqlite_store;
mod vault;
mod win_image_convert;
use clipper_server::{
    read_extension_manifest_version, start_clipper_server_thread, sync_extension_directory,
    BundledExtensionInfo, ClipperBridgeState, ClipperCatalogSnapshot, ClipperServerStatus,
    PendingWebClip, CLIPPER_EXTENSION_ID,
};
use lan_sync::{start_lan_sync_thread, LanSyncState, LanSyncStatus};
use mcp_server::{
    mcp_config_file_path, start_mcp_server_thread, McpBridgeState, McpServerStatus,
    PendingMcpRequest,
};

const MCP_PENDING_EVENT: &str = "mynote-mcp-pending";

const MAX_RESPONSE_BYTES: usize = 64 * 1024 * 1024;
const REQUEST_TIMEOUT_SECS: u64 = 30;
const MAX_REDIRECTS: usize = 5;
const ALLOWED_METHODS: &[&str] = &["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "PROPFIND", "MKCOL"];

const DESKTOP_ACTION_EVENT: &str = "mynote-desktop-action";
const QUICK_NOTE_SHORTCUT_LABEL: &str = "Ctrl+Alt+N";
const MAX_OPEN_FILE_BYTES: u64 = 16 * 1024 * 1024;
const ALLOWED_OPEN_EXTENSIONS: &[&str] = &["md", "markdown", "txt"];

#[derive(Serialize)]
struct WebDavResponse {
    status: u16,
    ok: bool,
    text: String,
    headers: HashMap<String, String>,
}

fn is_loopback_host(host: &str) -> bool {
    let lower = host.trim_matches(|c| c == '[' || c == ']').to_ascii_lowercase();
    lower == "localhost" || lower == "127.0.0.1" || lower == "::1"
}

fn is_forbidden_metadata_host(host: &str) -> bool {
    let lower = host.trim_matches(|c| c == '[' || c == ']').to_ascii_lowercase();
    lower == "metadata.google.internal"
        || lower == "metadata.goog"
        || lower == "169.254.169.254"
        || lower == "fd00:ec2::254"
}

fn is_disallowed_ip(ip: IpAddr, allow_loopback: bool, allow_private_lan: bool) -> bool {
    match ip {
        IpAddr::V4(v4) => is_disallowed_ipv4(v4, allow_loopback, allow_private_lan),
        IpAddr::V6(v6) => {
            if let Some(mapped) = v6.to_ipv4_mapped() {
                return is_disallowed_ipv4(mapped, allow_loopback, allow_private_lan);
            }
            if v6.is_unspecified() || v6.is_multicast() {
                return true;
            }
            if v6.is_loopback() {
                return !allow_loopback;
            }
            let seg0 = v6.segments()[0];
            // Link-local fe80::/10 (always blocked — includes cloud metadata)
            if (seg0 & 0xffc0) == 0xfe80 {
                return true;
            }
            // Unique local fc00::/7
            if (seg0 & 0xfe00) == 0xfc00 {
                return !allow_private_lan;
            }
            false
        }
    }
}

fn is_disallowed_ipv4(v4: Ipv4Addr, allow_loopback: bool, allow_private_lan: bool) -> bool {
    let [a, b, _, _] = v4.octets();
    // 0.0.0.0/8 ("this network") and multicast/broadcast
    if a == 0 || v4.is_multicast() || v4.is_broadcast() {
        return true;
    }
    // 169.254.0.0/16 link-local / cloud metadata (ALWAYS blocked)
    if a == 169 && b == 254 {
        return true;
    }
    // 127.0.0.0/8 loopback
    if v4.is_loopback() {
        return !allow_loopback;
    }
    // RFC1918 private + 100.64.0.0/10 CGNAT
    let is_private = v4.is_private() || (a == 100 && (64..=127).contains(&b));
    if is_private {
        return !allow_private_lan;
    }
    false
}

fn validate_target_url(raw: &str, is_redirect: bool, initial_was_https: bool, initial_host: &str) -> Result<Url, String> {
    let parsed = Url::parse(raw.trim()).map_err(|_| "无效的请求地址".to_string())?;
    let scheme = parsed.scheme().to_ascii_lowercase();
    if scheme != "https" && scheme != "http" {
        return Err("请求地址必须以 http:// 或 https:// 开头".to_string());
    }
    if initial_was_https && scheme == "http" {
        return Err("已阻止从 HTTPS 降级重定向到明文 HTTP".to_string());
    }
    let host = parsed.host_str().ok_or_else(|| "请求地址缺少主机名".to_string())?;
    if is_forbidden_metadata_host(host) {
        return Err("已阻止访问云元数据或保留地址".to_string());
    }

    let loopback = is_loopback_host(host);
    // For redirects to a different host, never allow loopback or private LAN targets.
    let same_host = host.eq_ignore_ascii_case(initial_host);
    let allow_loopback = if is_redirect { loopback && same_host } else { loopback };
    let allow_private_lan = if is_redirect { same_host } else { !loopback };

    if let Ok(ip) = host.trim_matches(|c| c == '[' || c == ']').parse::<IpAddr>() {
        if is_disallowed_ip(ip, allow_loopback, allow_private_lan) {
            return Err("已阻止访问受限内网或保留 IP 地址".to_string());
        }
    } else if is_redirect && !same_host {
        // Best-effort DNS check on cross-host redirects to prevent rebinding into private/metadata IPs.
        let port = parsed.port_or_known_default().unwrap_or(443);
        if let Ok(addrs) = (host, port).to_socket_addrs() {
            for addr in addrs {
                if is_disallowed_ip(addr.ip(), false, false) {
                    return Err("已阻止重定向到内网或保留 IP 地址".to_string());
                }
            }
        }
    }
    Ok(parsed)
}

fn should_strip_header_on_cross_origin(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "authorization" | "proxy-authorization" | "cookie" | "cookie2" | "x-api-key"
    )
}

fn origin_tuple(url: &Url) -> (String, String, Option<u16>) {
    (
        url.scheme().to_ascii_lowercase(),
        url.host_str().unwrap_or("").to_ascii_lowercase(),
        url.port_or_known_default(),
    )
}

fn is_allowed_unc_host(host: &str) -> bool {
    let trimmed = host.trim().trim_matches(|c| c == '[' || c == ']');
    if trimmed.is_empty() {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower == "localhost" {
        return true;
    }
    if let Ok(ip) = lower.parse::<IpAddr>() {
        return match ip {
            IpAddr::V4(v4) => v4.is_loopback() || v4.is_private(),
            IpAddr::V6(v6) => {
                if let Some(mapped) = v6.to_ipv4_mapped() {
                    mapped.is_loopback() || mapped.is_private()
                } else {
                    v6.is_loopback() || (v6.segments()[0] & 0xfe00) == 0xfc00
                }
            }
        };
    }
    // Allow single-label local NetBIOS/LAN hostnames (e.g. `NAS`, `FILESERVER`)
    // and local mDNS/LAN suffixes, while blocking external public domains to prevent NTLM leaks.
    if !lower.contains('.') {
        return true;
    }
    lower.ends_with(".local")
        || lower.ends_with(".lan")
        || lower.ends_with(".home")
        || lower.ends_with(".internal")
}

pub(crate) fn is_dangerous_local_extension(ext: &str) -> bool {
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "exe"
            | "bat"
            | "cmd"
            | "ps1"
            | "vbs"
            | "vbe"
            | "vb"
            | "js"
            | "jse"
            | "ws"
            | "wsf"
            | "wsh"
            | "wsc"
            | "msi"
            | "msp"
            | "scr"
            | "com"
            | "pif"
            | "hta"
            | "reg"
            | "lnk"
            | "url"
            | "jar"
            | "py"
            | "pyw"
            | "rb"
            | "sh"
            | "msc"
            | "cpl"
            | "inf"
            | "iso"
            | "img"
            | "vhd"
            | "vhdx"
            | "chm"
            | "appref-ms"
            | "diagcab"
            | "jnlp"
            | "sct"
            | "scf"
            | "vsmacros"
    )
}

fn is_allowed_custom_app_url(url: &str) -> bool {
    let trimmed = url.trim();
    if trimmed.is_empty()
        || trimmed
            .bytes()
            .any(|b| b <= 0x20 || b == 0x7f)
    {
        return false;
    }
    let Some(colon_idx) = trimmed.find(':') else {
        return false;
    };
    let scheme = &trimmed[..colon_idx];
    if scheme.len() < 2 || scheme.len() > 32 {
        return false;
    }
    let mut bytes = scheme.bytes();
    if !matches!(bytes.next(), Some(b) if b.is_ascii_alphabetic()) {
        return false;
    }
    if !bytes.all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'-' | b'.')) {
        return false;
    }
    let lower_scheme = scheme.to_ascii_lowercase();
    let rest = &trimmed[colon_idx + 1..];
    if !rest.starts_with("//") && lower_scheme != "onenote" {
        return false;
    }
    if rest.is_empty() {
        return false;
    }
    !matches!(
        lower_scheme.as_str(),
        "javascript"
            | "vbscript"
            | "jscript"
            | "livescript"
            | "data"
            | "blob"
            | "about"
            | "chrome"
            | "edge"
            | "view-source"
            | "filesystem"
            | "jar"
            | "shell"
            | "cmd"
            | "powershell"
            | "pwsh"
            | "wscript"
            | "cscript"
            | "mshta"
            | "reg"
            | "hcp"
            | "ms-msdt"
            | "search-ms"
            | "search"
            | "ms-officecmd"
            | "ms-cxh"
            | "ms-appinstaller"
            | "ms-word"
            | "ms-excel"
            | "ms-powerpoint"
            | "ms-visio"
            | "ms-access"
            | "ms-project"
            | "ms-publisher"
    )
}

#[tauri::command]
fn open_external_url(app: tauri::AppHandle, url: String) -> Result<(), String> {
    let trimmed = url.trim();
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("file://") {
        let raw_path = if let Some(rest) = trimmed
            .strip_prefix("file:///")
            .or_else(|| trimmed.strip_prefix("FILE:///"))
        {
            let decoded = decode_percent_uri_path(rest);
            #[cfg(windows)]
            {
                let mut win = decoded.replace('/', "\\");
                if win.starts_with("\\\\") {
                    let unc_host = win.trim_start_matches('\\').split('\\').next().unwrap_or("");
                    if !is_allowed_unc_host(unc_host) {
                        return Err(format!("出于安全考虑，已阻止直接访问公网共享路径：{}", unc_host));
                    }
                } else if win.starts_with('\\') && win.len() >= 3 && win.as_bytes()[2] == b':' {
                    win.remove(0);
                }
                win
            }
            #[cfg(not(windows))]
            {
                if decoded.starts_with('/') { decoded } else { format!("/{}", decoded) }
            }
        } else {
            let rest = &trimmed[7..];
            let decoded = decode_percent_uri_path(rest);
            let unc_host = decoded
                .split(['/', '\\'])
                .next()
                .unwrap_or("");
            if !is_allowed_unc_host(unc_host) {
                return Err(format!("出于安全考虑，已阻止直接访问公网共享路径：{}", unc_host));
            }
            #[cfg(windows)]
            {
                format!("\\\\{}", decoded.replace('/', "\\"))
            }
            #[cfg(not(windows))]
            {
                decoded
            }
        };

        let path = PathBuf::from(&raw_path);
        if !path.exists() {
            return Err(format!("本地文件或文件夹不存在：{}", raw_path));
        }

        // Security guard: never silently execute high-risk scripts/binaries/shortcuts from note links;
        // reveal them in Explorer so the user can inspect and launch manually.
        let dangerous_ext = path
            .extension()
            .and_then(|e| e.to_str())
            .map(is_dangerous_local_extension)
            .unwrap_or(false);

        if dangerous_ext && !path.is_dir() {
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                const CREATE_NO_WINDOW: u32 = 0x0800_0000;
                std::process::Command::new("explorer.exe")
                    .arg(format!("/select,{}", raw_path))
                    .creation_flags(CREATE_NO_WINDOW)
                    .spawn()
                    .map_err(|e| format!("无法在资源管理器中定位文件：{}", e))?;
                return Ok(());
            }
            #[cfg(not(windows))]
            {
                let parent = path.parent().unwrap_or(path.as_path());
                app.opener()
                    .open_path(parent.to_string_lossy().as_ref(), None::<&str>)
                    .map_err(|e| format!("无法打开所在文件夹：{}", e))?;
                return Ok(());
            }
        }

        if let Err(primary_err) = app.opener().open_path(&raw_path, None::<&str>) {
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                const CREATE_NO_WINDOW: u32 = 0x0800_0000;
                let explorer_arg = if path.is_dir() {
                    raw_path.clone()
                } else {
                    format!("/select,{}", raw_path)
                };
                if std::process::Command::new("explorer.exe")
                    .arg(&explorer_arg)
                    .creation_flags(CREATE_NO_WINDOW)
                    .spawn()
                    .is_ok()
                {
                    return Ok(());
                }
            }
            return Err(primary_err.to_string());
        }
        return Ok(());
    }

    if !(lower.starts_with("https://")
        || lower.starts_with("http://")
        || lower.starts_with("mailto:")
        || is_allowed_custom_app_url(trimmed))
    {
        return Err("不支持的外部链接协议".to_string());
    }
    if let Err(primary_err) = app.opener().open_url(trimmed, None::<&str>) {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            if std::process::Command::new("rundll32.exe")
                .args(["url.dll,FileProtocolHandler", trimmed])
                .creation_flags(CREATE_NO_WINDOW)
                .spawn()
                .is_ok()
            {
                return Ok(());
            }
        }
        return Err(primary_err.to_string());
    }
    Ok(())
}

#[tauri::command]
async fn webdav_request(
    _state: State<'_, DesktopIntegrationState>,
    url: String,
    method: String,
    headers: HashMap<String, String>,
    body: Option<String>,
) -> Result<WebDavResponse, String> {
    let initial_url = validate_target_url(&url, false, false, "")?;
    let initial_was_https = initial_url.scheme().eq_ignore_ascii_case("https");
    let initial_host = initial_url.host_str().unwrap_or("").to_string();
    let initial_origin = origin_tuple(&initial_url);

    let upper_method = method.trim().to_ascii_uppercase();
    if !ALLOWED_METHODS.contains(&upper_method.as_str()) {
        return Err("不允许的 HTTP 方法".to_string());
    }
    let parsed_method = reqwest::Method::from_bytes(upper_method.as_bytes())
        .map_err(|_| "无效的 HTTP 方法".to_string())?;

    let client = net_proxy::shared_http_client(REQUEST_TIMEOUT_SECS);

    let mut current_url = initial_url;
    let mut current_method = parsed_method;
    let mut current_body = body;
    let mut hops = 0usize;

    let res = loop {
        let same_origin = origin_tuple(&current_url) == initial_origin;
        let mut req = client.request(current_method.clone(), current_url.clone());
        for (k, v) in &headers {
            if !same_origin && should_strip_header_on_cross_origin(k) {
                continue;
            }
            req = req.header(k, v);
        }
        if let Some(ref payload) = current_body {
            if current_method != reqwest::Method::GET && current_method != reqwest::Method::HEAD {
                req = req.body(payload.clone());
            }
        }

        let response = req.send().await.map_err(|e| e.to_string())?;
        if matches!(response.status().as_u16(), 301 | 302 | 303 | 307 | 308) {
            if hops >= MAX_REDIRECTS {
                return Err("重定向次数过多，已中止请求".to_string());
            }
            let loc = response
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| "重定向响应缺少 Location 头".to_string())?;
            let resolved = current_url
                .join(loc)
                .map_err(|_| "无效的重定向目标地址".to_string())?;
            let validated = validate_target_url(resolved.as_str(), true, initial_was_https, &initial_host)?;
            let code = response.status().as_u16();
            if code == 301 || code == 302 || code == 303 {
                if current_method != reqwest::Method::HEAD {
                    current_method = reqwest::Method::GET;
                }
                current_body = None;
            }
            current_url = validated;
            hops += 1;
            continue;
        }
        break response;
    };

    let status = res.status().as_u16();
    let ok = res.status().is_success();
    let mut res_headers = HashMap::new();
    for (k, v) in res.headers() {
        if let Ok(val) = v.to_str() {
            res_headers.insert(k.as_str().to_ascii_lowercase(), val.to_string());
        }
    }
    if let Some(len) = res.content_length() {
        if len as usize > MAX_RESPONSE_BYTES {
            return Err("远端响应体积超出 64 MiB 安全限制".to_string());
        }
    }
    let bytes = res.bytes().await.map_err(|e| format!("读取远端响应失败: {e}"))?;
    if bytes.len() > MAX_RESPONSE_BYTES {
        return Err("远端响应体积超出 64 MiB 安全限制".to_string());
    }
    let text = String::from_utf8(bytes.to_vec())
        .map_err(|e| format!("远端响应编码不是有效 UTF-8: {e}"))?;

    Ok(WebDavResponse { status, ok, text, headers: res_headers })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BinaryTransferResult {
    status: u16,
    ok: bool,
    bytes: u64,
    headers: HashMap<String, String>,
}

#[tauri::command]
async fn webdav_upload_file(
    app: AppHandle,
    _state: State<'_, DesktopIntegrationState>,
    url: String,
    method: Option<String>,
    headers: HashMap<String, String>,
    sha256: String,
    ext: String,
) -> Result<BinaryTransferResult, String> {
    let initial_url = validate_target_url(&url, false, false, "")?;
    let initial_was_https = initial_url.scheme().eq_ignore_ascii_case("https");
    let initial_host = initial_url.host_str().unwrap_or("").to_string();
    let initial_origin = origin_tuple(&initial_url);

    let upper_method = method.unwrap_or_else(|| "PUT".to_string()).trim().to_ascii_uppercase();
    if upper_method != "PUT" && upper_method != "POST" {
        return Err("文件上传仅允许 PUT 或 POST 方法".to_string());
    }
    let parsed_method = reqwest::Method::from_bytes(upper_method.as_bytes())
        .map_err(|_| "无效的 HTTP 方法".to_string())?;

    let file_path = vault::resolve_attachment_path(&app, &sha256, &ext)?;
    let payload = std::fs::read(&file_path).map_err(|e| format!("读取待上传附件失败：{e}"))?;
    if payload.len() > vault::MAX_VAULT_FILE_BYTES {
        return Err("待上传附件超出 512 MiB 限制".to_string());
    }
    let byte_len = payload.len() as u64;

    let client = net_proxy::shared_http_client(REQUEST_TIMEOUT_SECS);
    let mut current_url = initial_url;
    let mut hops = 0usize;
    let res = loop {
        let same_origin = origin_tuple(&current_url) == initial_origin;
        let mut req = client.request(parsed_method.clone(), current_url.clone());
        for (k, v) in &headers {
            if !same_origin && should_strip_header_on_cross_origin(k) {
                continue;
            }
            req = req.header(k, v);
        }
        req = req.body(payload.clone());
        let response = req.send().await.map_err(|e| e.to_string())?;
        if matches!(response.status().as_u16(), 301 | 302 | 303 | 307 | 308) {
            if hops >= MAX_REDIRECTS {
                return Err("重定向次数过多，已中止上传".to_string());
            }
            let loc = response
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| "重定向响应缺少 Location 头".to_string())?;
            let resolved = current_url.join(loc).map_err(|_| "无效的重定向目标地址".to_string())?;
            current_url = validate_target_url(resolved.as_str(), true, initial_was_https, &initial_host)?;
            hops += 1;
            continue;
        }
        break response;
    };

    let status = res.status().as_u16();
    let ok = res.status().is_success();
    let mut res_headers = HashMap::new();
    for (k, v) in res.headers() {
        if let Ok(val) = v.to_str() {
            res_headers.insert(k.as_str().to_ascii_lowercase(), val.to_string());
        }
    }
    Ok(BinaryTransferResult { status, ok, bytes: byte_len, headers: res_headers })
}

#[tauri::command]
async fn webdav_download_file(
    app: AppHandle,
    _state: State<'_, DesktopIntegrationState>,
    url: String,
    headers: HashMap<String, String>,
    sha256: String,
    ext: String,
) -> Result<BinaryTransferResult, String> {
    let initial_url = validate_target_url(&url, false, false, "")?;
    let initial_was_https = initial_url.scheme().eq_ignore_ascii_case("https");
    let initial_host = initial_url.host_str().unwrap_or("").to_string();
    let initial_origin = origin_tuple(&initial_url);

    let client = net_proxy::shared_http_client(REQUEST_TIMEOUT_SECS);
    let mut current_url = initial_url;
    let mut hops = 0usize;
    let res = loop {
        let same_origin = origin_tuple(&current_url) == initial_origin;
        let mut req = client.get(current_url.clone());
        for (k, v) in &headers {
            if !same_origin && should_strip_header_on_cross_origin(k) {
                continue;
            }
            req = req.header(k, v);
        }
        let response = req.send().await.map_err(|e| e.to_string())?;
        if matches!(response.status().as_u16(), 301 | 302 | 303 | 307 | 308) {
            if hops >= MAX_REDIRECTS {
                return Err("重定向次数过多，已中止下载".to_string());
            }
            let loc = response
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| "重定向响应缺少 Location 头".to_string())?;
            let resolved = current_url.join(loc).map_err(|_| "无效的重定向目标地址".to_string())?;
            current_url = validate_target_url(resolved.as_str(), true, initial_was_https, &initial_host)?;
            hops += 1;
            continue;
        }
        break response;
    };

    let status = res.status().as_u16();
    let ok = res.status().is_success();
    let mut res_headers = HashMap::new();
    for (k, v) in res.headers() {
        if let Ok(val) = v.to_str() {
            res_headers.insert(k.as_str().to_ascii_lowercase(), val.to_string());
        }
    }
    if !ok {
        return Ok(BinaryTransferResult { status, ok, bytes: 0, headers: res_headers });
    }
    if let Some(len) = res.content_length() {
        if len as usize > vault::MAX_VAULT_FILE_BYTES {
            return Err("远端附件体积超出 512 MiB 安全限制".to_string());
        }
    }
    let bytes = res.bytes().await.map_err(|e| format!("下载远端附件失败：{e}"))?;
    if bytes.len() > vault::MAX_VAULT_FILE_BYTES {
        return Err("远端附件体积超出 512 MiB 安全限制".to_string());
    }
    let target = vault::resolve_attachment_path(&app, &sha256, &ext)?;
    let tmp = target.with_extension("download.tmp");
    std::fs::write(&tmp, &bytes).map_err(|e| format!("写入下载临时文件失败：{e}"))?;
    if target.exists() {
        let _ = std::fs::remove_file(&tmp);
    } else if let Err(err) = std::fs::rename(&tmp, &target) {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("提交下载附件失败：{err}"));
    }
    Ok(BinaryTransferResult {
        status,
        ok: true,
        bytes: bytes.len() as u64,
        headers: res_headers,
    })
}

#[tauri::command]
fn set_window_theme(window: tauri::WebviewWindow, dark: bool) {
    let theme = if dark { tauri::Theme::Dark } else { tauri::Theme::Light };
    let _ = window.set_theme(Some(theme));
}

#[tauri::command]
fn window_minimize(window: tauri::WebviewWindow) -> Result<(), String> {
    window.minimize().map_err(|e| e.to_string())
}

#[tauri::command]
fn window_toggle_maximize(window: tauri::WebviewWindow) -> Result<bool, String> {
    let maximized = window.is_maximized().map_err(|e| e.to_string())?;
    if maximized {
        window.unmaximize().map_err(|e| e.to_string())?;
    } else {
        window.maximize().map_err(|e| e.to_string())?;
    }
    Ok(!maximized)
}

#[tauri::command]
fn window_is_maximized(window: tauri::WebviewWindow) -> Result<bool, String> {
    window.is_maximized().map_err(|e| e.to_string())
}

#[tauri::command]
fn window_close(window: tauri::WebviewWindow) -> Result<(), String> {
    #[cfg(windows)]
    unregister_windows_appbar();
    window.close().map_err(|e| e.to_string())
}

static DOCK_PREV_BOUNDS: std::sync::OnceLock<std::sync::Mutex<Option<(i32, i32, u32, u32, bool)>>> =
    std::sync::OnceLock::new();

#[cfg(windows)]
static DOCK_APPBAR_HWND: std::sync::atomic::AtomicIsize = std::sync::atomic::AtomicIsize::new(0);

#[cfg(windows)]
fn register_windows_appbar(
    hwnd_val: isize,
    is_left: bool,
    dock_w: i32,
    on_top: bool,
) -> Option<(i32, i32, i32, i32)> {
    use std::mem::size_of;
    use std::os::windows::ffi::OsStrExt;
    use std::sync::atomic::Ordering;
    use windows_sys::Win32::Foundation::{HWND, RECT};
    use windows_sys::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    use windows_sys::Win32::UI::Shell::{
        SHAppBarMessage, ABE_LEFT, ABE_RIGHT, ABM_NEW, ABM_QUERYPOS, ABM_SETPOS, APPBARDATA,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        RegisterWindowMessageW, SetWindowPos, HWND_NOTOPMOST, HWND_TOPMOST, SWP_FRAMECHANGED,
        SWP_NOACTIVATE,
    };

    let hwnd = hwnd_val as HWND;
    unsafe {
        // Always remove any previous registration first so rcWork reflects the clean desktop work area.
        if DOCK_APPBAR_HWND.load(Ordering::SeqCst) != 0 {
            unregister_windows_appbar();
        }

        let hmon = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        let mut mi: MONITORINFO = std::mem::zeroed();
        mi.cbSize = size_of::<MONITORINFO>() as u32;
        if GetMonitorInfoW(hmon, &mut mi) == 0 {
            return None;
        }
        let work: RECT = mi.rcWork;
        let max_w = (work.right - work.left - 160).max(280);
        let w = dock_w.clamp(280, max_w);

        let mut abd: APPBARDATA = std::mem::zeroed();
        abd.cbSize = size_of::<APPBARDATA>() as u32;
        abd.hWnd = hwnd;
        let msg_name: Vec<u16> = std::ffi::OsStr::new("XingYueNote_AppBar_Msg")
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        abd.uCallbackMessage = RegisterWindowMessageW(msg_name.as_ptr());
        SHAppBarMessage(ABM_NEW, &mut abd);
        DOCK_APPBAR_HWND.store(hwnd_val, Ordering::SeqCst);

        abd.uEdge = if is_left { ABE_LEFT } else { ABE_RIGHT };
        abd.rc = work;
        if is_left {
            abd.rc.right = work.left + w;
        } else {
            abd.rc.left = work.right - w;
        }

        SHAppBarMessage(ABM_QUERYPOS, &mut abd);
        if is_left {
            abd.rc.right = abd.rc.left + w;
        } else {
            abd.rc.left = abd.rc.right - w;
        }
        SHAppBarMessage(ABM_SETPOS, &mut abd);

        let final_x = abd.rc.left;
        let final_y = abd.rc.top;
        let final_w = (abd.rc.right - abd.rc.left).max(280);
        let final_h = (abd.rc.bottom - abd.rc.top).max(300);
        let z_order = if on_top { HWND_TOPMOST } else { HWND_NOTOPMOST };
        SetWindowPos(
            hwnd,
            z_order,
            final_x,
            final_y,
            final_w,
            final_h,
            SWP_NOACTIVATE | SWP_FRAMECHANGED,
        );
        Some((final_x, final_y, final_w, final_h))
    }
}

#[cfg(windows)]
static DOCK_IS_LEFT: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
#[cfg(windows)]
static DOCK_ON_TOP: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(true);
#[cfg(windows)]
static DOCK_LAST_WIDTH: std::sync::atomic::AtomicI32 = std::sync::atomic::AtomicI32::new(0);
#[cfg(windows)]
static DOCK_UPDATING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
#[cfg(windows)]
static DOCK_RESIZE_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

#[cfg(windows)]
fn apply_windows_dock_rect(hwnd_val: isize, x: i32, y: i32, w: i32, h: i32, on_top: bool) {
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        SetWindowPos, HWND_NOTOPMOST, HWND_TOPMOST, SWP_NOACTIVATE,
    };
    unsafe {
        let z_order = if on_top { HWND_TOPMOST } else { HWND_NOTOPMOST };
        SetWindowPos(hwnd_val as HWND, z_order, x, y, w, h, SWP_NOACTIVATE);
    }
}

#[cfg(windows)]
fn unregister_windows_appbar() {
    use std::mem::size_of;
    use std::sync::atomic::Ordering;
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::UI::Shell::{SHAppBarMessage, ABM_REMOVE, APPBARDATA};

    let hwnd_val = DOCK_APPBAR_HWND.swap(0, Ordering::SeqCst);
    DOCK_LAST_WIDTH.store(0, Ordering::SeqCst);
    if hwnd_val == 0 {
        return;
    }
    unsafe {
        let mut abd: APPBARDATA = std::mem::zeroed();
        abd.cbSize = size_of::<APPBARDATA>() as u32;
        abd.hWnd = hwnd_val as HWND;
        SHAppBarMessage(ABM_REMOVE, &mut abd);
    }
}

#[cfg(windows)]
fn schedule_appbar_resize(window: tauri::Window, new_phys_width: i32) {
    use std::sync::atomic::Ordering;
    if DOCK_APPBAR_HWND.load(Ordering::SeqCst) == 0 {
        return;
    }
    if DOCK_UPDATING.load(Ordering::SeqCst) {
        return;
    }
    let last_w = DOCK_LAST_WIDTH.load(Ordering::SeqCst);
    if (new_phys_width - last_w).abs() < 4 {
        return;
    }
    let seq = DOCK_RESIZE_SEQ.fetch_add(1, Ordering::SeqCst) + 1;
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(120));
        if DOCK_RESIZE_SEQ.load(Ordering::SeqCst) != seq {
            return;
        }
        let hwnd_val = DOCK_APPBAR_HWND.load(Ordering::SeqCst);
        if hwnd_val == 0 {
            return;
        }
        let is_left = DOCK_IS_LEFT.load(Ordering::SeqCst);
        let on_top = DOCK_ON_TOP.load(Ordering::SeqCst);
        let win_main = window.clone();
        let win_settle = window.clone();
        let _ = win_main.run_on_main_thread(move || {
            DOCK_UPDATING.store(true, Ordering::SeqCst);
            if let Some((fx, fy, fw, fh)) =
                register_windows_appbar(hwnd_val, is_left, new_phys_width, on_top)
            {
                DOCK_LAST_WIDTH.store(fw, Ordering::SeqCst);
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_millis(80));
                    let _ = win_settle.run_on_main_thread(move || {
                        if DOCK_APPBAR_HWND.load(Ordering::SeqCst) == hwnd_val {
                            apply_windows_dock_rect(hwnd_val, fx, fy, fw, fh, on_top);
                        }
                        DOCK_UPDATING.store(false, Ordering::SeqCst);
                    });
                });
            } else {
                DOCK_UPDATING.store(false, Ordering::SeqCst);
            }
        });
    });
}

#[tauri::command]
fn window_set_dock(
    window: tauri::WebviewWindow,
    enabled: bool,
    side: Option<String>,
    width: Option<u32>,
    always_on_top: Option<bool>,
) -> Result<bool, String> {
    let store = DOCK_PREV_BOUNDS.get_or_init(|| std::sync::Mutex::new(None));
    if enabled {
        let mut prev = store.lock().unwrap_or_else(|e| e.into_inner());
        if prev.is_none() {
            let was_max = window.is_maximized().unwrap_or(false);
            let pos = window.outer_position().unwrap_or(tauri::PhysicalPosition { x: 100, y: 100 });
            let size = window.outer_size().unwrap_or(tauri::PhysicalSize { width: 1200, height: 800 });
            *prev = Some((pos.x, pos.y, size.width, size.height, was_max));
        }
        drop(prev);

        if window.is_maximized().unwrap_or(false) {
            let _ = window.unmaximize();
        }

        let scale = window.scale_factor().unwrap_or(1.0);
        let logical_w = width.unwrap_or(380).clamp(280, 960);
        let dock_w = ((logical_w as f64) * scale).round() as i32;
        let is_left = side.as_deref() == Some("left");
        let on_top = always_on_top.unwrap_or(true);

        #[cfg(windows)]
        {
            use std::sync::atomic::Ordering;
            DOCK_IS_LEFT.store(is_left, Ordering::SeqCst);
            DOCK_ON_TOP.store(on_top, Ordering::SeqCst);
            if let Ok(hwnd) = window.hwnd() {
                let hwnd_val = hwnd.0 as isize;
                let win_for_main = window.clone();
                let win_for_settle = window.clone();
                let _ = win_for_main.run_on_main_thread(move || {
                    DOCK_UPDATING.store(true, Ordering::SeqCst);
                    if let Some((fx, fy, fw, fh)) =
                        register_windows_appbar(hwnd_val, is_left, dock_w, on_top)
                    {
                        DOCK_LAST_WIDTH.store(fw, Ordering::SeqCst);
                        // Re-assert position after Windows finishes broadcasting WM_SETTINGCHANGE
                        // so the OS does not push the window back inside the shrunk work area.
                        std::thread::spawn(move || {
                            std::thread::sleep(Duration::from_millis(80));
                            let _ = win_for_settle.run_on_main_thread(move || {
                                if DOCK_APPBAR_HWND.load(Ordering::SeqCst) == hwnd_val {
                                    apply_windows_dock_rect(hwnd_val, fx, fy, fw, fh, on_top);
                                }
                                DOCK_UPDATING.store(false, Ordering::SeqCst);
                            });
                        });
                    } else {
                        DOCK_UPDATING.store(false, Ordering::SeqCst);
                    }
                });
            }
        }

        #[cfg(not(windows))]
        {
            let monitor = window
                .current_monitor()
                .ok()
                .flatten()
                .or_else(|| window.primary_monitor().ok().flatten());
            if let Some(m) = monitor {
                let m_pos = m.position();
                let m_size = m.size();
                let clamped_w = (dock_w as u32).min(m_size.width.saturating_sub(120));
                let x = if is_left {
                    m_pos.x
                } else {
                    m_pos.x + (m_size.width.saturating_sub(clamped_w) as i32)
                };
                let _ = window.set_size(tauri::Size::Physical(tauri::PhysicalSize {
                    width: clamped_w,
                    height: m_size.height,
                }));
                let _ = window.set_position(tauri::Position::Physical(tauri::PhysicalPosition {
                    x,
                    y: m_pos.y,
                }));
            }
            let _ = window.set_always_on_top(on_top);
        }

        Ok(true)
    } else {
        #[cfg(windows)]
        {
            let win_for_main = window.clone();
            let _ = win_for_main.run_on_main_thread(|| {
                unregister_windows_appbar();
            });
        }

        let _ = window.set_always_on_top(false);
        let saved = store.lock().unwrap_or_else(|e| e.into_inner()).take();
        if let Some((x, y, w, h, was_max)) = saved {
            let _ = window.set_size(tauri::Size::Physical(tauri::PhysicalSize { width: w, height: h }));
            let _ = window.set_position(tauri::Position::Physical(tauri::PhysicalPosition { x, y }));
            if was_max {
                let _ = window.maximize();
            }
        }
        Ok(false)
    }
}

#[tauri::command]
fn window_set_always_on_top(window: tauri::WebviewWindow, on_top: bool) -> Result<(), String> {
    window.set_always_on_top(on_top).map_err(|e| e.to_string())
}

#[cfg(windows)]
fn read_windows_clipboard_html() -> Option<String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::System::DataExchange::{
        CloseClipboard, GetClipboardData, OpenClipboard, RegisterClipboardFormatW,
    };
    use windows_sys::Win32::System::Memory::{GlobalLock, GlobalSize, GlobalUnlock};

    let format_name: Vec<u16> = std::ffi::OsStr::new("HTML Format")
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    unsafe {
        let format = RegisterClipboardFormatW(format_name.as_ptr());
        if format == 0 {
            return None;
        }
        let mut opened = false;
        for _ in 0..3 {
            if OpenClipboard(std::ptr::null_mut()) != 0 {
                opened = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        if !opened {
            return None;
        }
        let handle = GetClipboardData(format);
        if handle.is_null() {
            CloseClipboard();
            return None;
        }
        let pointer = GlobalLock(handle);
        if pointer.is_null() {
            CloseClipboard();
            return None;
        }
        let size = GlobalSize(handle);
        let bytes = if size > 0 {
            std::slice::from_raw_parts(pointer as *const u8, size)
        } else {
            &[]
        };
        let html = String::from_utf8_lossy(bytes).to_string();
        GlobalUnlock(handle);
        CloseClipboard();
        Some(html)
    }
}

#[cfg(windows)]
fn read_windows_clipboard_text() -> Option<String> {
    use windows_sys::Win32::System::DataExchange::{CloseClipboard, GetClipboardData, OpenClipboard};
    use windows_sys::Win32::System::Memory::{GlobalLock, GlobalSize, GlobalUnlock};

    const CF_UNICODETEXT: u32 = 13;
    unsafe {
        let mut opened = false;
        for _ in 0..3 {
            if OpenClipboard(std::ptr::null_mut()) != 0 {
                opened = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        if !opened {
            return None;
        }
        let handle = GetClipboardData(CF_UNICODETEXT);
        if handle.is_null() {
            CloseClipboard();
            return None;
        }
        let pointer = GlobalLock(handle);
        if pointer.is_null() {
            CloseClipboard();
            return None;
        }
        let size = GlobalSize(handle);
        let units = if size > 0 {
            std::slice::from_raw_parts(pointer as *const u16, size / 2)
        } else {
            &[]
        };
        let len = units.iter().position(|&c| c == 0).unwrap_or(units.len());
        let text = String::from_utf16_lossy(&units[..len]);
        GlobalUnlock(handle);
        CloseClipboard();
        Some(text)
    }
}

#[derive(Serialize)]
struct DesktopClipboardPayload {
    html: Option<String>,
    text: Option<String>,
}

#[tauri::command]
fn read_desktop_clipboard() -> DesktopClipboardPayload {
    #[cfg(windows)]
    {
        DesktopClipboardPayload {
            html: read_windows_clipboard_html(),
            text: read_windows_clipboard_text(),
        }
    }
    #[cfg(not(windows))]
    {
        DesktopClipboardPayload {
            html: None,
            text: None,
        }
    }
}

#[tauri::command]
fn read_clipboard_source_url() -> Option<String> {
    #[cfg(windows)]
    {
        let html = read_windows_clipboard_html()?;
        for line in html.lines() {
            if let Some((key, value)) = line.split_once(':') {
                if key.trim().eq_ignore_ascii_case("SourceURL") {
                    let candidate = value.trim();
                    let lower = candidate.to_ascii_lowercase();
                    if lower.starts_with("http://") || lower.starts_with("https://") {
                        return Some(candidate.to_string());
                    }
                }
            }
        }
        None
    }
    #[cfg(not(windows))]
    {
        None
    }
}

#[derive(Serialize)]
struct NativeImagePayload {
    mime: String,
    base64: String,
}

fn detect_image_mime(bytes: &[u8], fallback_ext: Option<&str>) -> Option<&'static str> {
    if bytes.len() >= 8 && &bytes[..8] == b"\x89PNG\r\n\x1a\n" {
        return Some("image/png");
    }
    if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        return Some("image/jpeg");
    }
    if bytes.len() >= 6 && (&bytes[..6] == b"GIF87a" || &bytes[..6] == b"GIF89a") {
        return Some("image/gif");
    }
    if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    if bytes.len() >= 2 && &bytes[..2] == b"BM" {
        return Some("image/bmp");
    }
    match fallback_ext.map(|s| s.to_ascii_lowercase()).as_deref() {
        Some("png") => Some("image/png"),
        Some("jpg" | "jpeg") => Some("image/jpeg"),
        Some("gif") => Some("image/gif"),
        Some("webp") => Some("image/webp"),
        Some("bmp") => Some("image/bmp"),
        _ => None,
    }
}

fn decode_percent_uri_path(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Ok(hi), Ok(lo)) = (
                u8::from_str_radix(std::str::from_utf8(&bytes[i + 1..i + 2]).unwrap_or(""), 16),
                u8::from_str_radix(std::str::from_utf8(&bytes[i + 2..i + 3]).unwrap_or(""), 16),
            ) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[tauri::command]
fn read_local_clipboard_image(url_or_path: String) -> Result<NativeImagePayload, String> {
    const MAX_CLIPBOARD_IMAGE_BYTES: u64 = 20 * 1024 * 1024;
    let trimmed = url_or_path.trim();
    let raw_path = if let Some(rest) = trimmed.strip_prefix("file:///") {
        let decoded = decode_percent_uri_path(rest);
        #[cfg(windows)]
        { decoded.replace('/', "\\") }
        #[cfg(not(windows))]
        { format!("/{}", decoded) }
    } else if let Some(rest) = trimmed.strip_prefix("file://") {
        let decoded = decode_percent_uri_path(rest);
        #[cfg(windows)]
        { format!("\\\\{}", decoded.replace('/', "\\")) }
        #[cfg(not(windows))]
        { decoded }
    } else {
        trimmed.to_string()
    };
    #[cfg(windows)]
    {
        let normalized_win = raw_path.replace('/', "\\");
        if normalized_win.starts_with("\\\\") {
            let unc_host = normalized_win.trim_start_matches('\\').split('\\').next().unwrap_or("");
            if !is_allowed_unc_host(unc_host) {
                return Err(format!("出于安全考虑，已阻止从公网共享路径读取图片：{}", unc_host));
            }
        }
    }
    let path = PathBuf::from(&raw_path);
    let canonical = std::fs::canonicalize(&path).map_err(|_| "无法访问本地图片文件".to_string())?;
    let canon_lower = canonical.to_string_lossy().to_ascii_lowercase().replace('/', "\\");
    let blocked_segments = [
        "\\windows\\system32\\",
        "\\windows\\syswow64\\",
        "\\.ssh\\",
        "\\.gnupg\\",
        "\\.aws\\",
        "\\.git\\",
        "\\xingyuenote\\secure_store",
    ];
    if blocked_segments.iter().any(|seg| canon_lower.contains(seg)) {
        return Err("已拒绝访问受保护的系统或敏感目录".to_string());
    }
    let meta = std::fs::metadata(&canonical).map_err(|_| "无法读取本地图片元数据".to_string())?;
    if !meta.is_file() {
        return Err("目标不是有效的图片文件".to_string());
    }
    if meta.len() == 0 || meta.len() > MAX_CLIPBOARD_IMAGE_BYTES {
        return Err("图片大小超出限制".to_string());
    }
    let ext = canonical.extension().and_then(|e| e.to_str()).unwrap_or("");
    let allowed_ext = matches!(
        ext.to_ascii_lowercase().as_str(),
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp"
    );
    if !allowed_ext {
        return Err("不支持的本地图片格式".to_string());
    }
    let bytes = std::fs::read(&canonical).map_err(|_| "读取本地图片失败".to_string())?;
    let mime = detect_image_mime(&bytes, Some(ext)).ok_or_else(|| "文件内容不是有效图片".to_string())?;
    Ok(NativeImagePayload {
        mime: mime.to_string(),
        base64: vault::base64_encode(&bytes),
    })
}

#[tauri::command]
async fn fetch_remote_image(
    url: String,
    _state: State<'_, DesktopIntegrationState>,
) -> Result<NativeImagePayload, String> {
    const MAX_REMOTE_IMAGE_BYTES: usize = 15 * 1024 * 1024;
    let initial = validate_target_url(&url, false, false, "")?;
    let initial_was_https = initial.scheme().eq_ignore_ascii_case("https");
    let initial_host = initial.host_str().unwrap_or("").to_string();
    let client = net_proxy::shared_http_client(REQUEST_TIMEOUT_SECS);
    let mut current = initial;
    let mut response = None;
    for hop in 0..=MAX_REDIRECTS {
        if hop > 0 {
            current = validate_target_url(current.as_str(), true, initial_was_https, &initial_host)?;
        }
        let req = client
            .get(current.clone())
            .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36")
            .header("Accept", "image/avif,image/webp,image/apng,image/*,*/*;q=0.8");
        let res = req.send().await.map_err(|e| format!("下载远程图片失败: {e}"))?;
        if res.status().is_redirection() {
            if let Some(loc) = res.headers().get(reqwest::header::LOCATION).and_then(|v| v.to_str().ok()) {
                if let Ok(next_url) = current.join(loc) {
                    current = validate_target_url(next_url.as_str(), true, initial_was_https, &initial_host)?;
                    continue;
                }
            }
        }
        response = Some(res);
        break;
    }
    let res = response.ok_or_else(|| "远程图片重定向次数过多".to_string())?;
    if !res.status().is_success() {
        return Err(format!("远程图片返回状态 {}", res.status()));
    }
    let content_type = res
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.split(';').next().unwrap_or("").trim().to_ascii_lowercase());
    if let Some(len) = res.content_length() {
        if len as usize > MAX_REMOTE_IMAGE_BYTES {
            return Err("远程图片体积过大".to_string());
        }
    }
    let raw_bytes = res.bytes().await.map_err(|e| format!("读取远程图片数据失败: {e}"))?;
    if raw_bytes.is_empty() || raw_bytes.len() > MAX_REMOTE_IMAGE_BYTES {
        return Err("远程图片数据无效或超出限制".to_string());
    }
    let (bytes, mime) = if win_image_convert::needs_legacy_image_conversion(
        content_type.as_deref().unwrap_or(""),
        &raw_bytes,
    ) {
        if let Some(png) = win_image_convert::convert_legacy_image_to_png(&raw_bytes) {
            (png, "image/png".to_string())
        } else {
            let detected = detect_image_mime(&raw_bytes, None);
            let m = match content_type.as_deref() {
                Some(ct) if ct.starts_with("image/") => ct.to_string(),
                _ => detected.ok_or_else(|| "远程响应不是有效图片".to_string())?.to_string(),
            };
            (raw_bytes.to_vec(), m)
        }
    } else {
        let detected = detect_image_mime(&raw_bytes, None);
        let m = match content_type.as_deref() {
            Some(ct) if ct.starts_with("image/") => ct.to_string(),
            _ => detected.ok_or_else(|| "远程响应不是有效图片".to_string())?.to_string(),
        };
        (raw_bytes.to_vec(), m)
    };
    Ok(NativeImagePayload {
        mime,
        base64: vault::base64_encode(&bytes),
    })
}

#[derive(Serialize, Clone)]
#[serde(tag = "kind", rename_all = "kebab-case")]
enum DesktopAction {
    OpenFile,
    WebClip,
    LanSyncToggle,
    Quit,
}

struct DesktopIntegrationState {
    listener_ready: Mutex<bool>,
    pending_actions: Mutex<VecDeque<DesktopAction>>,
    pending_files: Mutex<VecDeque<PathBuf>>,
    quick_note_shortcut: Mutex<String>,
    suppress_initial_show: AtomicBool,
    clipper: Arc<ClipperBridgeState>,
    lan_sync: Arc<LanSyncState>,
    mcp: Arc<McpBridgeState>,
}

const AUTOSTART_ARG: &str = "--autostart";

fn is_silent_autostart_args(args: &[String], has_open_files: bool) -> bool {
    !has_open_files
        && args
            .iter()
            .any(|arg| arg == AUTOSTART_ARG || arg == "--silent")
}

impl Default for DesktopIntegrationState {
    fn default() -> Self {
        Self {
            listener_ready: Mutex::new(false),
            pending_actions: Mutex::new(VecDeque::new()),
            pending_files: Mutex::new(VecDeque::new()),
            quick_note_shortcut: Mutex::new(QUICK_NOTE_SHORTCUT_LABEL.to_string()),
            suppress_initial_show: AtomicBool::new(false),
            clipper: Arc::new(ClipperBridgeState::default()),
            lan_sync: Arc::new(LanSyncState::default()),
            mcp: Arc::new(McpBridgeState::default()),
        }
    }
}

#[derive(Serialize)]
struct DesktopOpenFile {
    name: String,
    content: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdateCheckResult {
    available: bool,
    version: String,
    current_version: String,
    notes: String,
    date: Option<String>,
}

fn is_allowed_document_extension(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ALLOWED_OPEN_EXTENSIONS.iter().any(|allowed| allowed.eq_ignore_ascii_case(ext)))
        .unwrap_or(false)
}

fn resolve_open_file_arg(raw: &str, cwd: Option<&Path>) -> Option<PathBuf> {
    let trimmed = raw.trim().trim_matches('"');
    if trimmed.is_empty() || trimmed.starts_with('-') {
        return None;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") || lower.starts_with("xingyuenote:") {
        return None;
    }
    let candidate = Path::new(trimmed);
    let path = if candidate.is_absolute() {
        candidate.to_path_buf()
    } else if let Some(dir) = cwd {
        dir.join(candidate)
    } else {
        return None;
    };
    if !is_allowed_document_extension(&path) {
        return None;
    }
    let meta = std::fs::metadata(&path).ok()?;
    if !meta.is_file() || meta.len() > MAX_OPEN_FILE_BYTES {
        return None;
    }
    Some(path)
}

fn find_open_files(args: &[String], cwd: Option<&Path>) -> Vec<PathBuf> {
    args.iter()
        .filter_map(|arg| resolve_open_file_arg(arg, cwd))
        .collect()
}

fn show_main_window(app: &AppHandle) {
    app.state::<DesktopIntegrationState>()
        .suppress_initial_show
        .store(false, Ordering::SeqCst);
    if let Some(splash) = app.get_webview_window("splashscreen") {
        let _ = splash.destroy();
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn open_quick_capture_window_impl(app: &AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window("quick-capture") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        let _ = app.emit_to("quick-capture", "quick-capture-open", ());
        return Ok(());
    }
    let window = WebviewWindowBuilder::new(
        app,
        "quick-capture",
        WebviewUrl::App(PathBuf::from("index.html?window=quick-capture")),
    )
    .title("快速笔记 · 星月笔记")
    .inner_size(540.0, 440.0)
    .min_inner_size(400.0, 320.0)
    .resizable(true)
    .decorations(false)
    .shadow(true)
    .always_on_top(true)
    .skip_taskbar(true)
    .center()
    .visible(true)
    .focused(true)
    .build()
    .map_err(|e| format!("创建快速笔记窗口失败：{e}"))?;
    #[cfg(windows)]
    configure_webview_permissions(&window);
    let _ = window.set_focus();
    Ok(())
}

fn spawn_open_quick_capture_window(app: &AppHandle) {
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _ = open_quick_capture_window_impl(&handle);
    });
}

#[tauri::command]
async fn open_quick_capture_window(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || open_quick_capture_window_impl(&app))
        .await
        .map_err(|e| format!("打开快速笔记窗口失败：{e}"))?
}

#[tauri::command]
fn hide_quick_capture_window(app: AppHandle) {
    if let Some(window) = app.get_webview_window("quick-capture") {
        let _ = window.hide();
    }
}

#[tauri::command]
fn set_quick_capture_pinned(app: AppHandle, pinned: bool) {
    if let Some(window) = app.get_webview_window("quick-capture") {
        let _ = window.set_always_on_top(pinned);
    }
}

#[tauri::command]
fn resize_quick_capture_window(app: AppHandle, width: f64, height: f64) {
    if let Some(window) = app.get_webview_window("quick-capture") {
        let clamped_w = width.clamp(400.0, 1280.0);
        let clamped_h = height.clamp(320.0, 960.0);
        let _ = window.set_size(Size::Logical(LogicalSize::new(clamped_w, clamped_h)));
    }
}

#[tauri::command]
fn quick_capture_relay_save(app: AppHandle, payload: serde_json::Value) {
    let _ = app.emit_to("main", "quick-capture-save", payload);
}

#[tauri::command]
fn quick_capture_request_list(app: AppHandle) {
    let _ = app.emit_to("main", "quick-capture-request-list", ());
}

#[tauri::command]
fn quick_capture_publish_list(app: AppHandle, payload: serde_json::Value) {
    let _ = app.emit_to("quick-capture", "quick-capture-list", payload);
}

#[tauri::command]
fn quick_capture_open_in_main(app: AppHandle, page_id: String) {
    if let Some(window) = app.get_webview_window("quick-capture") {
        let _ = window.hide();
    }
    show_main_window(&app);
    let _ = app.emit_to("main", "quick-capture-open-in-main", page_id);
}

#[tauri::command]
fn finish_splash(app: AppHandle) {
    let state = app.state::<DesktopIntegrationState>();
    if state.suppress_initial_show.swap(false, Ordering::SeqCst) {
        if let Some(splash) = app.get_webview_window("splashscreen") {
            let _ = splash.destroy();
        }
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.emit("app-hidden-to-tray", ());
        }
        return;
    }
    show_main_window(&app);
}

fn queue_pending_files(app: &AppHandle, files: Vec<PathBuf>) {
    let state = app.state::<DesktopIntegrationState>();
    if let Ok(mut queue) = state.pending_files.lock() {
        for file in files {
            queue.push_back(file);
        }
    };
}

fn dispatch_desktop_action(app: &AppHandle, action: DesktopAction) {
    let state = app.state::<DesktopIntegrationState>();
    let ready = state.listener_ready.lock().map(|guard| *guard).unwrap_or(false);
    if ready {
        let _ = app.emit(DESKTOP_ACTION_EVENT, action);
    } else if let Ok(mut queue) = state.pending_actions.lock() {
        queue.push_back(action);
    }
}

fn request_quit(app: &AppHandle) {
    let state = app.state::<DesktopIntegrationState>();
    let ready = state.listener_ready.lock().map(|guard| *guard).unwrap_or(false);
    if ready {
        let _ = app.emit(DESKTOP_ACTION_EVENT, DesktopAction::Quit);
    } else {
        app.exit(0);
    }
}

fn read_desktop_file(path: &Path) -> Option<DesktopOpenFile> {
    if !is_allowed_document_extension(path) {
        return None;
    }
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > MAX_OPEN_FILE_BYTES {
        return None;
    }
    let bytes = std::fs::read(path).ok()?;
    let content = String::from_utf8(bytes).ok()?;
    let name = path.file_name().and_then(|name| name.to_str()).unwrap_or("导入文档").to_string();
    Some(DesktopOpenFile { name, content })
}

fn setup_tray(app: &tauri::App) -> tauri::Result<()> {
    use tauri::menu::{Menu, MenuItem};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

    let show_item = MenuItem::with_id(app, "show", "显示主窗口", true, None::<&str>)?;
    let quick_item = MenuItem::with_id(app, "quick-note", "新建快速笔记", true, None::<&str>)?;
    let lan_item = MenuItem::with_id(app, "lan-sync", "局域网直连同步…", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "退出星月笔记", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show_item, &quick_item, &lan_item, &quit_item])?;
    let mut builder = TrayIconBuilder::with_id("mynote-tray")
        .tooltip("星月笔记")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => show_main_window(app),
            "quick-note" => {
                spawn_open_quick_capture_window(app);
            }
            "lan-sync" => {
                show_main_window(app);
                dispatch_desktop_action(app, DesktopAction::LanSyncToggle);
            }
            "quit" => request_quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }
    builder.build(app)?;
    Ok(())
}

#[tauri::command]
fn mark_desktop_listener_ready(state: State<'_, DesktopIntegrationState>) -> Vec<DesktopAction> {
    if let Ok(mut ready) = state.listener_ready.lock() {
        *ready = true;
    }
    match state.pending_actions.lock() {
        Ok(mut queue) => queue.drain(..).collect(),
        Err(_) => Vec::new(),
    }
}

#[tauri::command]
fn take_pending_desktop_files(state: State<'_, DesktopIntegrationState>) -> Vec<DesktopOpenFile> {
    let paths: Vec<PathBuf> = match state.pending_files.lock() {
        Ok(mut queue) => queue.drain(..).collect(),
        Err(_) => return Vec::new(),
    };
    paths.iter().filter_map(|path| read_desktop_file(path)).collect()
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    app.exit(0);
}

#[tauri::command]
fn get_autostart_enabled(app: AppHandle) -> Result<bool, String> {
    app.autolaunch().is_enabled().map_err(|_| "无法读取开机自启状态".to_string())
}

#[tauri::command]
fn set_autostart_enabled(app: AppHandle, enabled: bool) -> Result<bool, String> {
    let launcher = app.autolaunch();
    if enabled {
        launcher.enable().map_err(|_| "无法启用开机自启".to_string())?;
    } else {
        launcher.disable().map_err(|_| "无法关闭开机自启".to_string())?;
    }
    launcher.is_enabled().map_err(|_| "无法确认开机自启状态".to_string())
}

fn quick_note_shortcut_config_path(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_config_dir()
        .ok()
        .map(|dir| dir.join("quick_note_shortcut.txt"))
}

fn load_saved_quick_note_shortcut(app: &AppHandle) -> Option<String> {
    let path = quick_note_shortcut_config_path(app)?;
    if !path.exists() {
        return None;
    }
    let raw = std::fs::read_to_string(path).ok()?;
    Some(raw.trim().to_string())
}

fn save_quick_note_shortcut_config(app: &AppHandle, binding: &str) {
    if let Some(path) = quick_note_shortcut_config_path(app) {
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let _ = std::fs::write(path, binding);
    }
}

fn parse_shortcut_str(raw: &str) -> Result<(Shortcut, String), String> {
    let mut mods = Modifiers::empty();
    let mut key_token: Option<String> = None;
    for part in raw.split('+').map(str::trim).filter(|p| !p.is_empty()) {
        match part.to_ascii_lowercase().as_str() {
            "ctrl" | "control" | "cmd" | "meta" | "mod" => mods |= Modifiers::CONTROL,
            "alt" | "option" => mods |= Modifiers::ALT,
            "shift" => mods |= Modifiers::SHIFT,
            _ => key_token = Some(part.to_string()),
        }
    }
    if mods.is_empty() {
        return Err("全局快捷键至少需要包含 Ctrl、Alt 或 Shift 修饰键".to_string());
    }
    let key_raw = key_token.ok_or_else(|| "快捷键缺少主键".to_string())?;
    let (code, normalized_key) = match key_raw.to_ascii_uppercase().as_str() {
        "A" => (Code::KeyA, "A"),
        "B" => (Code::KeyB, "B"),
        "C" => (Code::KeyC, "C"),
        "D" => (Code::KeyD, "D"),
        "E" => (Code::KeyE, "E"),
        "F" => (Code::KeyF, "F"),
        "G" => (Code::KeyG, "G"),
        "H" => (Code::KeyH, "H"),
        "I" => (Code::KeyI, "I"),
        "J" => (Code::KeyJ, "J"),
        "K" => (Code::KeyK, "K"),
        "L" => (Code::KeyL, "L"),
        "M" => (Code::KeyM, "M"),
        "N" => (Code::KeyN, "N"),
        "O" => (Code::KeyO, "O"),
        "P" => (Code::KeyP, "P"),
        "Q" => (Code::KeyQ, "Q"),
        "R" => (Code::KeyR, "R"),
        "S" => (Code::KeyS, "S"),
        "T" => (Code::KeyT, "T"),
        "U" => (Code::KeyU, "U"),
        "V" => (Code::KeyV, "V"),
        "W" => (Code::KeyW, "W"),
        "X" => (Code::KeyX, "X"),
        "Y" => (Code::KeyY, "Y"),
        "Z" => (Code::KeyZ, "Z"),
        "0" => (Code::Digit0, "0"),
        "1" => (Code::Digit1, "1"),
        "2" => (Code::Digit2, "2"),
        "3" => (Code::Digit3, "3"),
        "4" => (Code::Digit4, "4"),
        "5" => (Code::Digit5, "5"),
        "6" => (Code::Digit6, "6"),
        "7" => (Code::Digit7, "7"),
        "8" => (Code::Digit8, "8"),
        "9" => (Code::Digit9, "9"),
        "F1" => (Code::F1, "F1"),
        "F2" => (Code::F2, "F2"),
        "F3" => (Code::F3, "F3"),
        "F4" => (Code::F4, "F4"),
        "F5" => (Code::F5, "F5"),
        "F6" => (Code::F6, "F6"),
        "F7" => (Code::F7, "F7"),
        "F8" => (Code::F8, "F8"),
        "F9" => (Code::F9, "F9"),
        "F10" => (Code::F10, "F10"),
        "F11" => (Code::F11, "F11"),
        "F12" => (Code::F12, "F12"),
        "SPACE" => (Code::Space, "Space"),
        "=" | "+" => (Code::Equal, "="),
        "-" => (Code::Minus, "-"),
        _ => return Err(format!("不支持的全局快捷键按键：{key_raw}")),
    };
    let mut parts: Vec<&str> = Vec::new();
    if mods.contains(Modifiers::CONTROL) {
        parts.push("Ctrl");
    }
    if mods.contains(Modifiers::ALT) {
        parts.push("Alt");
    }
    if mods.contains(Modifiers::SHIFT) {
        parts.push("Shift");
    }
    parts.push(normalized_key);
    Ok((Shortcut::new(Some(mods), code), parts.join("+")))
}

fn register_quick_note_shortcut(app: &AppHandle, shortcut: Shortcut) -> Result<(), String> {
    app.global_shortcut()
        .on_shortcut(shortcut, |app, _, event| {
            if event.state() == ShortcutState::Pressed {
                spawn_open_quick_capture_window(app);
            }
        })
        .map_err(|error| format!("系统拒绝或该组合键已被其他程序占用（{error}）"))
}

#[tauri::command]
fn desktop_shortcut_label(state: State<'_, DesktopIntegrationState>) -> String {
    state
        .quick_note_shortcut
        .lock()
        .map(|s| s.clone())
        .unwrap_or_else(|_| QUICK_NOTE_SHORTCUT_LABEL.to_string())
}

#[tauri::command]
fn set_quick_note_shortcut(
    app: AppHandle,
    state: State<'_, DesktopIntegrationState>,
    binding: String,
) -> Result<String, String> {
    let prev_label = state
        .quick_note_shortcut
        .lock()
        .map(|s| s.clone())
        .unwrap_or_else(|_| QUICK_NOTE_SHORTCUT_LABEL.to_string());
    let trimmed = binding.trim();
    if trimmed.is_empty() {
        if let Ok((old, _)) = parse_shortcut_str(&prev_label) {
            let _ = app.global_shortcut().unregister(old);
        }
        if let Ok(mut slot) = state.quick_note_shortcut.lock() {
            *slot = String::new();
        }
        save_quick_note_shortcut_config(&app, "");
        return Ok(String::new());
    }
    let (new_shortcut, normalized) = parse_shortcut_str(trimmed)?;
    if prev_label.eq_ignore_ascii_case(&normalized) {
        return Ok(normalized);
    }
    let prev_parsed = parse_shortcut_str(&prev_label).ok().map(|(s, _)| s);
    if let Some(old) = prev_parsed {
        let _ = app.global_shortcut().unregister(old);
    }
    if let Err(err) = register_quick_note_shortcut(&app, new_shortcut) {
        if let Some(old) = prev_parsed {
            let _ = register_quick_note_shortcut(&app, old);
        }
        return Err(err);
    }
    if let Ok(mut slot) = state.quick_note_shortcut.lock() {
        *slot = normalized.clone();
    }
    save_quick_note_shortcut_config(&app, &normalized);
    Ok(normalized)
}

fn spawn_clipper_if_enabled(app: &AppHandle, clipper: Arc<ClipperBridgeState>) {
    let app_for_clip = app.clone();
    let app_for_focus = app.clone();
    start_clipper_server_thread(
        clipper,
        move || {
            dispatch_desktop_action(&app_for_clip, DesktopAction::WebClip);
        },
        move || {
            show_main_window(&app_for_focus);
        },
    );
}

#[tauri::command]
fn get_clipper_server_status(state: State<'_, DesktopIntegrationState>) -> ClipperServerStatus {
    state.clipper.status()
}

#[tauri::command]
fn set_clipper_server_enabled(
    app: AppHandle,
    state: State<'_, DesktopIntegrationState>,
    enabled: bool,
) -> ClipperServerStatus {
    state.clipper.set_enabled(enabled);
    if enabled {
        spawn_clipper_if_enabled(&app, Arc::clone(&state.clipper));
        std::thread::sleep(Duration::from_millis(60));
    } else {
        std::thread::sleep(Duration::from_millis(120));
    }
    state.clipper.status()
}

#[tauri::command]
fn update_clipper_catalog(
    app: AppHandle,
    state: State<'_, DesktopIntegrationState>,
    mut catalog: ClipperCatalogSnapshot,
) {
    if catalog.app_version.is_empty() {
        catalog.app_version = app.package_info().version.to_string();
    }
    state.clipper.update_catalog(catalog);
}

#[tauri::command]
fn take_pending_web_clips(state: State<'_, DesktopIntegrationState>) -> Vec<PendingWebClip> {
    state.clipper.take_pending_clips()
}

#[tauri::command]
fn resolve_web_clip_request(
    state: State<'_, DesktopIntegrationState>,
    request_id: String,
    result: serde_json::Value,
) {
    state.clipper.resolve_clip(&request_id, result);
}

fn spawn_mcp_if_enabled(app: &AppHandle, mcp: Arc<McpBridgeState>) {
    if !mcp.is_enabled() {
        return;
    }
    let app_for_mcp = app.clone();
    start_mcp_server_thread(mcp, move || {
        let _ = app_for_mcp.emit(MCP_PENDING_EVENT, ());
    });
}

#[tauri::command]
fn get_mcp_server_status(state: State<'_, DesktopIntegrationState>) -> McpServerStatus {
    state.mcp.status()
}

#[tauri::command]
fn set_mcp_server_config(
    app: AppHandle,
    state: State<'_, DesktopIntegrationState>,
    enabled: bool,
    allow_write: bool,
) -> McpServerStatus {
    state.mcp.set_config(enabled, allow_write);
    if enabled {
        spawn_mcp_if_enabled(&app, Arc::clone(&state.mcp));
        std::thread::sleep(Duration::from_millis(80));
    } else {
        std::thread::sleep(Duration::from_millis(120));
    }
    state.mcp.status()
}

#[tauri::command]
fn rotate_mcp_token(state: State<'_, DesktopIntegrationState>) -> McpServerStatus {
    let _ = state.mcp.rotate_token();
    state.mcp.status()
}

#[tauri::command]
fn update_mcp_frontend_state(
    state: State<'_, DesktopIntegrationState>,
    ready: bool,
    demo_mode: bool,
) {
    state.mcp.set_frontend_state(ready, demo_mode);
}

#[tauri::command]
fn take_pending_mcp_requests(state: State<'_, DesktopIntegrationState>) -> Vec<PendingMcpRequest> {
    state.mcp.take_pending_requests()
}

#[tauri::command]
fn resolve_mcp_request(
    state: State<'_, DesktopIntegrationState>,
    request_id: String,
    result: serde_json::Value,
) {
    state.mcp.resolve_request(&request_id, result);
}

fn resolve_bundled_clipper_extension_source(app: &AppHandle) -> Option<PathBuf> {
    if let Ok(resource_dir) = app.path().resource_dir() {
        let candidate = resource_dir.join("browser-extension");
        if candidate.join("manifest.json").is_file() {
            return Some(candidate);
        }
    }
    #[cfg(debug_assertions)]
    {
        let dev_candidate = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("browser-extension")
            .join("dist");
        if dev_candidate.join("manifest.json").is_file() {
            return Some(dev_candidate);
        }
    }
    None
}

fn ensure_bundled_clipper_extension_synced(app: &AppHandle) -> Result<BundledExtensionInfo, String> {
    let target_dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("无法获取应用本地数据目录：{e}"))?
        .join("browser-extension");

    if let Some(source_dir) = resolve_bundled_clipper_extension_source(app) {
        sync_extension_directory(&source_dir, &target_dir)?;
    }

    let available = target_dir.join("manifest.json").is_file();
    let version = if available {
        read_extension_manifest_version(&target_dir)
    } else {
        None
    };

    Ok(BundledExtensionInfo {
        available,
        path: target_dir.to_string_lossy().to_string(),
        version,
        extension_id: CLIPPER_EXTENSION_ID.to_string(),
    })
}

#[tauri::command]
fn get_bundled_clipper_extension_info(app: AppHandle) -> Result<BundledExtensionInfo, String> {
    ensure_bundled_clipper_extension_synced(&app)
}

#[tauri::command]
fn open_bundled_clipper_extension_dir(app: AppHandle) -> Result<String, String> {
    let info = ensure_bundled_clipper_extension_synced(&app)?;
    if !info.available {
        return Err("当前安装包未找到内置浏览器插件文件，请重新安装或从 GitHub Releases 下载扩展包。".to_string());
    }
    if let Err(primary_err) = app.opener().open_path(&info.path, None::<&str>) {
        #[cfg(windows)]
        {
            std::process::Command::new("explorer.exe")
                .arg(&info.path)
                .spawn()
                .map_err(|e| format!("无法打开插件文件夹：{primary_err} / {e}"))?;
        }
        #[cfg(not(windows))]
        {
            return Err(format!("无法打开插件文件夹：{primary_err}"));
        }
    }
    Ok(info.path)
}

#[tauri::command]
fn get_lan_sync_status(
    app: AppHandle,
    state: State<'_, DesktopIntegrationState>,
) -> LanSyncStatus {
    let _ = state.lan_sync.init_paths(&app);
    state.lan_sync.status()
}

#[tauri::command]
fn set_lan_sync_enabled(
    app: AppHandle,
    state: State<'_, DesktopIntegrationState>,
    enabled: bool,
) -> LanSyncStatus {
    let _ = state.lan_sync.init_paths(&app);
    state.lan_sync.set_enabled(enabled);
    if enabled {
        start_lan_sync_thread(app.clone(), Arc::clone(&state.lan_sync));
        std::thread::sleep(Duration::from_millis(80));
    } else {
        std::thread::sleep(Duration::from_millis(120));
    }
    state.lan_sync.status()
}

#[tauri::command]
fn set_lan_sync_keep_alive(
    app: AppHandle,
    state: State<'_, DesktopIntegrationState>,
    keep_alive: bool,
) -> LanSyncStatus {
    let _ = state.lan_sync.init_paths(&app);
    state.lan_sync.set_keep_alive(keep_alive);
    state.lan_sync.status()
}

#[tauri::command]
fn set_lan_pairing_open(
    app: AppHandle,
    state: State<'_, DesktopIntegrationState>,
    open: bool,
    duration_secs: Option<u64>,
) -> LanSyncStatus {
    let _ = state.lan_sync.init_paths(&app);
    state.lan_sync.set_pairing_open(open, duration_secs);
    state.lan_sync.status()
}

#[tauri::command]
fn regenerate_lan_pairing_code(
    app: AppHandle,
    state: State<'_, DesktopIntegrationState>,
) -> LanSyncStatus {
    let _ = state.lan_sync.init_paths(&app);
    state.lan_sync.regenerate_pairing_code();
    state.lan_sync.status()
}

#[tauri::command]
fn remove_lan_paired_device(
    app: AppHandle,
    state: State<'_, DesktopIntegrationState>,
    device_id: String,
) -> LanSyncStatus {
    let _ = state.lan_sync.init_paths(&app);
    state.lan_sync.remove_paired_device(&device_id);
    state.lan_sync.status()
}

#[tauri::command]
fn clear_lan_paired_devices(
    app: AppHandle,
    state: State<'_, DesktopIntegrationState>,
) -> LanSyncStatus {
    let _ = state.lan_sync.init_paths(&app);
    state.lan_sync.clear_paired_devices();
    state.lan_sync.status()
}

#[tauri::command]
fn get_lan_sync_stage_dir(
    app: AppHandle,
    state: State<'_, DesktopIntegrationState>,
) -> Result<String, String> {
    let (_, stage) = state.lan_sync.init_paths(&app)?;
    Ok(stage.to_string_lossy().to_string())
}

#[tauri::command]
fn notify_lan_sync_stage_updated(
    app: AppHandle,
    state: State<'_, DesktopIntegrationState>,
) -> u64 {
    let _ = state.lan_sync.init_paths(&app);
    state.lan_sync.bump_stage_version()
}

#[tauri::command]
async fn check_for_updates(app: AppHandle) -> Result<UpdateCheckResult, String> {
    let updater = app.updater().map_err(|error| error.to_string())?;
    match updater.check().await.map_err(|error| error.to_string())? {
        Some(update) => Ok(UpdateCheckResult {
            available: true,
            version: update.version.clone(),
            current_version: update.current_version.clone(),
            notes: update.body.clone().unwrap_or_default(),
            date: update.date.map(|date| date.to_string()),
        }),
        None => Ok(UpdateCheckResult {
            available: false,
            version: String::new(),
            current_version: app.package_info().version.to_string(),
            notes: String::new(),
            date: None,
        }),
    }
}

#[tauri::command]
async fn install_update(app: AppHandle) -> Result<(), String> {
    let updater = app.updater().map_err(|error| format!("无法初始化更新器：{error}"))?;
    let update = updater
        .check()
        .await
        .map_err(|error| format!("检查更新失败：{error}"))?
        .ok_or_else(|| "当前已是最新版本".to_string())?;
    update
        .download_and_install(|_, _| {}, || {})
        .await
        .map_err(|error| format!("安装更新失败：{error}"))?;
    app.restart();
}

#[cfg(windows)]
fn configure_webview_permissions(window: &tauri::WebviewWindow) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2PermissionRequestedEventArgs2, ICoreWebView2PermissionRequestedEventArgs3,
        ICoreWebView2Profile4, ICoreWebView2_13, COREWEBVIEW2_PERMISSION_KIND_AUTOPLAY,
        COREWEBVIEW2_PERMISSION_KIND_CAMERA, COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ,
        COREWEBVIEW2_PERMISSION_KIND_FILE_READ_WRITE, COREWEBVIEW2_PERMISSION_KIND_LOCAL_FONTS,
        COREWEBVIEW2_PERMISSION_KIND_MICROPHONE,
        COREWEBVIEW2_PERMISSION_KIND_MULTIPLE_AUTOMATIC_DOWNLOADS,
        COREWEBVIEW2_PERMISSION_STATE_ALLOW,
    };
    use webview2_com::{
        take_pwstr, PermissionRequestedEventHandler, SetPermissionStateCompletedHandler,
    };
    use windows_core::{Interface, HSTRING, PWSTR};

    const ALLOWED_PERMISSIONS: &[webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_PERMISSION_KIND] = &[
        COREWEBVIEW2_PERMISSION_KIND_MICROPHONE,
        COREWEBVIEW2_PERMISSION_KIND_CAMERA,
        COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ,
        COREWEBVIEW2_PERMISSION_KIND_AUTOPLAY,
        COREWEBVIEW2_PERMISSION_KIND_LOCAL_FONTS,
        COREWEBVIEW2_PERMISSION_KIND_MULTIPLE_AUTOMATIC_DOWNLOADS,
        COREWEBVIEW2_PERMISSION_KIND_FILE_READ_WRITE,
    ];

    let _ = window.with_webview(|platform_webview| unsafe {
        let Ok(core) = platform_webview.controller().CoreWebView2() else {
            return;
        };

        // 1. Proactively write ALLOW into the WebView2 persistent profile to
        //    override any previously cached DENY state (when user closed/blocked
        //    an earlier prompt, WebView2 stops firing PermissionRequested).
        if let Ok(core13) = core.cast::<ICoreWebView2_13>() {
            if let Ok(profile) = core13.Profile() {
                if let Ok(profile4) = profile.cast::<ICoreWebView2Profile4>() {
                    for origin in [
                        "http://tauri.localhost",
                        "https://tauri.localhost",
                        "http://localhost:5173",
                        "http://127.0.0.1:5173",
                    ] {
                        let origin_h = HSTRING::from(origin);
                        for &kind in ALLOWED_PERMISSIONS {
                            let completed =
                                SetPermissionStateCompletedHandler::create(Box::new(|_| Ok(())));
                            let _ = profile4.SetPermissionState(
                                kind,
                                &origin_h,
                                COREWEBVIEW2_PERMISSION_STATE_ALLOW,
                                &completed,
                            );
                        }
                    }
                }
            }
        }

        // 2. Also handle live PermissionRequested events cleanly (suppressing
        //    browser prompts like "http://tauri.localhost 想要查看剪贴板..." and
        //    persisting ALLOW in profile for trusted local app origins).
        let mut token: i64 = 0;
        let handler = PermissionRequestedEventHandler::create(Box::new(|_sender, args| {
            let Some(args) = args else {
                return Ok(());
            };
            let mut kind = Default::default();
            if args.PermissionKind(&mut kind).is_ok() && ALLOWED_PERMISSIONS.contains(&kind) {
                let mut uri = PWSTR::null();
                let allowed = if args.Uri(&mut uri).is_ok() {
                    let uri_str = take_pwstr(uri);
                    uri_str.starts_with("http://tauri.localhost")
                        || uri_str.starts_with("https://tauri.localhost")
                        || uri_str.starts_with("tauri://localhost")
                        || uri_str.starts_with("http://localhost")
                        || uri_str.starts_with("http://127.0.0.1")
                } else {
                    false
                };
                if allowed {
                    let _ = args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW);
                    if let Ok(args2) = args.cast::<ICoreWebView2PermissionRequestedEventArgs2>() {
                        let _ = args2.SetHandled(true);
                    }
                    if let Ok(args3) = args.cast::<ICoreWebView2PermissionRequestedEventArgs3>() {
                        let _ = args3.SetSavesInProfile(true);
                    }
                }
            }
            Ok(())
        }));
        let _ = core.add_PermissionRequested(&handler, &mut token);
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .manage(DesktopIntegrationState::default())
        .manage(oauth_loopback::OAuthLoopbackState::default())
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            let cwd_path = PathBuf::from(cwd);
            let files = find_open_files(&args, Some(&cwd_path));
            let silent_args: Vec<String> = args.iter().skip(1).cloned().collect();
            if !is_silent_autostart_args(&silent_args, !files.is_empty()) {
                show_main_window(app);
            }
            if !files.is_empty() {
                queue_pending_files(app, files);
                dispatch_desktop_action(app, DesktopAction::OpenFile);
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_denylist(&["splashscreen"])
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::all()
                        - tauri_plugin_window_state::StateFlags::VISIBLE,
                )
                .build(),
        )
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![AUTOSTART_ARG]),
        ))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let cwd = std::env::current_dir().ok();
            let initial_args: Vec<String> = std::env::args().skip(1).collect();
            let files = find_open_files(&initial_args, cwd.as_deref());
            let silent_autostart = is_silent_autostart_args(&initial_args, !files.is_empty());
            if !files.is_empty() {
                queue_pending_files(app.handle(), files);
                let state = app.state::<DesktopIntegrationState>();
                if let Ok(mut queue) = state.pending_actions.lock() {
                    queue.push_back(DesktopAction::OpenFile);
                };
            }

            if silent_autostart {
                app.state::<DesktopIntegrationState>()
                    .suppress_initial_show
                    .store(true, Ordering::SeqCst);
                if let Some(splash) = app.get_webview_window("splashscreen") {
                    let _ = splash.destroy();
                }
            } else if let Some(splash) = app.get_webview_window("splashscreen") {
                let _ = splash.show();
            }

            // Upgrade legacy autostart registry entries (created before --autostart was added)
            // so existing users who already enabled autostart also boot silently to tray.
            if app.autolaunch().is_enabled().unwrap_or(false) {
                let _ = app.autolaunch().enable();
            }

            setup_tray(app)?;

            #[cfg(windows)]
            if let Some(main_window) = app.get_webview_window("main") {
                configure_webview_permissions(&main_window);
            }

            let saved_binding = load_saved_quick_note_shortcut(app.handle())
                .unwrap_or_else(|| QUICK_NOTE_SHORTCUT_LABEL.to_string());
            if saved_binding.is_empty() {
                if let Ok(mut slot) = app.state::<DesktopIntegrationState>().quick_note_shortcut.lock() {
                    *slot = String::new();
                }
            } else {
                let (shortcut, active_label) = match parse_shortcut_str(&saved_binding) {
                    Ok(parsed) => parsed,
                    Err(_) => (
                        Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyN),
                        QUICK_NOTE_SHORTCUT_LABEL.to_string(),
                    ),
                };
                if let Ok(mut slot) = app.state::<DesktopIntegrationState>().quick_note_shortcut.lock() {
                    *slot = active_label.clone();
                }
                if let Err(error) = register_quick_note_shortcut(app.handle(), shortcut) {
                    eprintln!("全局快捷键 {active_label} 注册失败：{error}");
                    if active_label != QUICK_NOTE_SHORTCUT_LABEL {
                        let fallback = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyN);
                        if register_quick_note_shortcut(app.handle(), fallback).is_ok() {
                            if let Ok(mut slot) = app.state::<DesktopIntegrationState>().quick_note_shortcut.lock() {
                                *slot = QUICK_NOTE_SHORTCUT_LABEL.to_string();
                            }
                        }
                    }
                }
            }

            {
                let clipper = Arc::clone(&app.state::<DesktopIntegrationState>().clipper);
                spawn_clipper_if_enabled(app.handle(), clipper);
                let _ = ensure_bundled_clipper_extension_synced(app.handle());
            }
            {
                let lan = Arc::clone(&app.state::<DesktopIntegrationState>().lan_sync);
                let _ = lan.init_paths(app.handle());
                if lan.is_keep_alive() {
                    lan.set_enabled(true);
                    start_lan_sync_thread(app.handle().clone(), lan);
                }
            }
            {
                let mcp = Arc::clone(&app.state::<DesktopIntegrationState>().mcp);
                if let Ok(app_data_dir) = app.path().app_data_dir() {
                    mcp.load_config(mcp_config_file_path(&app_data_dir));
                }
                if mcp.is_enabled() {
                    spawn_mcp_if_enabled(app.handle(), mcp);
                }
            }
            if !silent_autostart {
                let app_handle = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_secs(5));
                    if app_handle.get_webview_window("splashscreen").is_some() {
                        show_main_window(&app_handle);
                    }
                });
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Resized(new_size) = event {
                if window.label() == "main" {
                    #[cfg(windows)]
                    schedule_appbar_resize(window.clone(), new_size.width as i32);
                }
            } else if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    #[cfg(windows)]
                    unregister_windows_appbar();
                    let _ = window.emit("app-hidden-to-tray", ());
                    let _ = window.hide();
                    api.prevent_close();
                } else if window.label() == "quick-capture" {
                    let _ = window.hide();
                    api.prevent_close();
                }
            } else if let tauri::WindowEvent::Destroyed = event {
                if window.label() == "main" {
                    #[cfg(windows)]
                    unregister_windows_appbar();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            open_external_url,
            webdav_request,
            webdav_upload_file,
            webdav_download_file,
            secure_store::secure_set,
            secure_store::secure_get,
            secure_store::secure_remove,
            vault::vault_put_attachment,
            vault::vault_get_attachment,
            vault::vault_has_attachment,
            vault::vault_delete_attachment,
            vault::vault_open_attachment,
            vault::vault_get_info,
            vault::vault_set_data_dir,
            vault::vault_open_dir,
            vault::save_file_to_downloads,
            vault::vault_export_attachment,
            vault::import_read_staged_base64,
            vault::import_commit_staged_to_vault,
            vault::import_cleanup_staging,
            sqlite_store::sqlite_get,
            sqlite_store::sqlite_get_all,
            sqlite_store::sqlite_find_by_sha256,
            sqlite_store::sqlite_list_ids,
            sqlite_store::sqlite_count,
            sqlite_store::sqlite_exec_batch,
            sqlite_store::sqlite_list_rolling_backups,
            sqlite_store::sqlite_open_backups_dir,
            sqlite_store::sqlite_restore_rolling_backup,
            local_sync::local_sync_detect_onedrive,
            local_sync::local_sync_pick_directory,
            local_sync::local_sync_validate_dir,
            local_sync::local_sync_open_dir,
            local_sync::local_sync_read_text,
            local_sync::local_sync_write_text,
            local_sync::local_sync_put_vault_file,
            local_sync::local_sync_get_vault_file,
            import_fs::import_pick_folder,
            import_fs::import_pick_files,
            import_fs::save_file_as,
            import_fs::import_scan_folder,
            import_fs::import_read_file_text,
            import_fs::import_read_file_bytes,
            import_fs::import_read_file_base64,
            import_fs::import_stage_local_file_to_vault,
            import_fs::fetch_remote_binary,
            import_fs::fetch_remote_binary_to_vault,
            win_image_convert::convert_legacy_image_to_png_cmd,
            onenote_offline::onenote_parse_offline_source,
            onenote_offline::onenote_scan_offline_source,
            onenote_offline::onenote_parse_offline_section,
            oauth_loopback::start_oauth_loopback,
            oauth_loopback::cancel_oauth_loopback,
            set_window_theme,
            window_minimize,
            window_toggle_maximize,
            window_is_maximized,
            window_close,
            window_set_dock,
            window_set_always_on_top,
            open_quick_capture_window,
            hide_quick_capture_window,
            set_quick_capture_pinned,
            resize_quick_capture_window,
            quick_capture_relay_save,
            quick_capture_request_list,
            quick_capture_publish_list,
            quick_capture_open_in_main,
            finish_splash,
            read_clipboard_source_url,
            read_desktop_clipboard,
            read_local_clipboard_image,
            fetch_remote_image,
            mark_desktop_listener_ready,
            take_pending_desktop_files,
            quit_app,
            get_autostart_enabled,
            set_autostart_enabled,
            desktop_shortcut_label,
            set_quick_note_shortcut,
            get_clipper_server_status,
            set_clipper_server_enabled,
            update_clipper_catalog,
            take_pending_web_clips,
            resolve_web_clip_request,
            get_mcp_server_status,
            set_mcp_server_config,
            rotate_mcp_token,
            update_mcp_frontend_state,
            take_pending_mcp_requests,
            resolve_mcp_request,
            get_bundled_clipper_extension_info,
            open_bundled_clipper_extension_dir,
            get_lan_sync_status,
            set_lan_sync_enabled,
            set_lan_sync_keep_alive,
            set_lan_pairing_open,
            regenerate_lan_pairing_code,
            remove_lan_paired_device,
            clear_lan_paired_devices,
            get_lan_sync_stage_dir,
            notify_lan_sync_stage_updated,
            ocr::ocr_image_base64,
            ocr::ocr_get_rapidocr_status,
            ocr::ocr_install_rapidocr_from_dir,
            ocr::ocr_remove_rapidocr,
            ocr::ocr_open_rapidocr_dir,
            pdf_render::pdf_get_page_count,
            pdf_render::pdf_render_pages,
            check_for_updates,
            install_update
        ]);
    builder
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_allowed_open_file_arguments() {
        let dir = std::env::temp_dir();
        let md_path = dir.join("mynote-open-file-test.md");
        std::fs::write(&md_path, "# 标题").unwrap();
        let raw = md_path.to_string_lossy().to_string();
        let resolved = resolve_open_file_arg(&raw, None).unwrap();
        assert_eq!(resolved, md_path);
        assert!(resolve_open_file_arg("--flag", None).is_none());
        assert!(resolve_open_file_arg("https://example.com/note.md", None).is_none());
        assert!(resolve_open_file_arg("Cargo.toml", Some(Path::new("."))).is_none());
        let _ = std::fs::remove_file(&md_path);
    }

    #[test]
    fn blocks_metadata_and_downgrade_redirects() {
        assert!(validate_target_url("http://169.254.169.254/latest/meta-data", false, false, "").is_err());
        assert!(validate_target_url("https://metadata.google.internal/", false, false, "").is_err());
        assert!(validate_target_url("http://0.0.0.0:8080/", false, false, "").is_err());
        assert!(validate_target_url("http://cdn.example.com/file", true, true, "dav.example.com").is_err());
        assert!(validate_target_url("https://192.168.1.10/dav", true, true, "dav.example.com").is_err());
        assert!(validate_target_url("https://127.0.0.1/dav", true, true, "dav.example.com").is_err());
    }

    #[test]
    fn allows_valid_webdav_and_strips_cross_origin_auth() {
        assert!(validate_target_url("https://dav.jianguoyun.com/dav/", false, false, "").is_ok());
        assert!(validate_target_url("http://127.0.0.1:8080/dav", false, false, "").is_ok());
        assert!(should_strip_header_on_cross_origin("Authorization"));
        assert!(should_strip_header_on_cross_origin("cookie"));
        assert!(!should_strip_header_on_cross_origin("Content-Type"));
    }

    #[test]
    fn detects_silent_autostart_launch_args() {
        assert!(is_silent_autostart_args(&["--autostart".to_string()], false));
        assert!(is_silent_autostart_args(&["--silent".to_string()], false));
        assert!(!is_silent_autostart_args(&[], false));
        assert!(!is_silent_autostart_args(&["--autostart".to_string()], true));
    }
}
