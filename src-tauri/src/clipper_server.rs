use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub const CLIPPER_PORTS: &[u16] = &[27124, 27125, 27126, 27127, 27128, 27129];
const MAX_HEADER_BYTES: usize = 32 * 1024;
const MAX_BODY_BYTES: usize = 64 * 1024 * 1024;
const CLIP_RESULT_TIMEOUT_SECS: u64 = 25;

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct ClipperNotebookInfo {
    pub id: String,
    pub name: String,
    pub order: i64,
}

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct ClipperSectionInfo {
    pub id: String,
    pub notebook_id: String,
    pub name: String,
    pub order: i64,
    pub locked: bool,
}

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct ClipperCatalogSnapshot {
    pub ready: bool,
    pub demo_mode: bool,
    pub app_version: String,
    pub current_notebook_id: Option<String>,
    pub current_section_id: Option<String>,
    pub current_page_id: Option<String>,
    pub current_page_title: Option<String>,
    pub notebooks: Vec<ClipperNotebookInfo>,
    pub sections: Vec<ClipperSectionInfo>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PendingWebClip {
    pub request_id: String,
    pub payload: serde_json::Value,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ClipperServerStatus {
    pub enabled: bool,
    pub running: bool,
    pub port: Option<u16>,
    pub last_error: Option<String>,
    pub last_request_at: Option<u64>,
    pub pending_count: usize,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct BundledExtensionInfo {
    pub available: bool,
    pub path: String,
    pub version: Option<String>,
    pub extension_id: String,
}

fn collect_relative_files(root: &Path, dir: &Path, out: &mut Vec<PathBuf>) -> Result<(), String> {
    let entries = fs::read_dir(dir)
        .map_err(|e| format!("读取扩展目录失败（{}）：{e}", dir.display()))?;
    for entry in entries {
        let entry = entry.map_err(|e| format!("遍历扩展目录失败：{e}"))?;
        let path = entry.path();
        let file_type = entry
            .file_type()
            .map_err(|e| format!("读取文件类型失败：{e}"))?;
        if file_type.is_symlink() {
            continue;
        }
        if file_type.is_dir() {
            collect_relative_files(root, &path, out)?;
        } else if file_type.is_file() {
            let rel = path
                .strip_prefix(root)
                .map_err(|e| format!("计算扩展相对路径失败：{e}"))?
                .to_path_buf();
            out.push(rel);
        }
    }
    Ok(())
}

fn prune_empty_subdirs(root: &Path, dir: &Path) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            prune_empty_subdirs(root, &path);
            if path != root {
                let _ = fs::remove_dir(&path);
            }
        }
    }
}

pub fn read_extension_manifest_version(dir: &Path) -> Option<String> {
    let raw = fs::read_to_string(dir.join("manifest.json")).ok()?;
    let json: serde_json::Value = serde_json::from_str(&raw).ok()?;
    json.get("version")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

/// Synchronize the bundled browser extension directory into a stable user-writable
/// directory so Chrome/Edge can load it once and automatically receive updates whenever
/// the desktop app upgrades.
pub fn sync_extension_directory(src_dir: &Path, dst_dir: &Path) -> Result<(), String> {
    if !src_dir.join("manifest.json").is_file() {
        return Err(format!("内置扩展目录缺少 manifest.json：{}", src_dir.display()));
    }
    fs::create_dir_all(dst_dir)
        .map_err(|e| format!("创建浏览器扩展目录失败（{}）：{e}", dst_dir.display()))?;

    let mut src_files = Vec::new();
    collect_relative_files(src_dir, src_dir, &mut src_files)?;
    let expected: HashSet<PathBuf> = src_files.iter().cloned().collect();

    for rel in &src_files {
        let src_file = src_dir.join(rel);
        let dst_file = dst_dir.join(rel);
        if let Some(parent) = dst_file.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("创建扩展子目录失败（{}）：{e}", parent.display()))?;
        }
        let src_bytes = fs::read(&src_file)
            .map_err(|e| format!("读取内置扩展文件失败（{}）：{e}", src_file.display()))?;
        let unchanged = fs::read(&dst_file)
            .map(|existing| existing == src_bytes)
            .unwrap_or(false);
        if !unchanged {
            fs::write(&dst_file, &src_bytes)
                .map_err(|e| format!("写入浏览器扩展文件失败（{}）：{e}", dst_file.display()))?;
        }
    }

    let mut dst_files = Vec::new();
    if collect_relative_files(dst_dir, dst_dir, &mut dst_files).is_ok() {
        for rel in dst_files {
            if !expected.contains(&rel) {
                let _ = fs::remove_file(dst_dir.join(rel));
            }
        }
        prune_empty_subdirs(dst_dir, dst_dir);
    }

    Ok(())
}

pub struct ClipperBridgeState {
    enabled: AtomicBool,
    running: AtomicBool,
    port: Mutex<Option<u16>>,
    last_error: Mutex<Option<String>>,
    last_request_at: Mutex<Option<u64>>,
    catalog: Mutex<ClipperCatalogSnapshot>,
    pending_clips: Mutex<VecDeque<PendingWebClip>>,
    results: Mutex<HashMap<String, serde_json::Value>>,
    result_cv: Condvar,
    next_seq: Mutex<u64>,
}

impl Default for ClipperBridgeState {
    fn default() -> Self {
        Self {
            enabled: AtomicBool::new(true),
            running: AtomicBool::new(false),
            port: Mutex::new(None),
            last_error: Mutex::new(None),
            last_request_at: Mutex::new(None),
            catalog: Mutex::new(ClipperCatalogSnapshot::default()),
            pending_clips: Mutex::new(VecDeque::new()),
            results: Mutex::new(HashMap::new()),
            result_cv: Condvar::new(),
            next_seq: Mutex::new(0),
        }
    }
}

impl ClipperBridgeState {
    pub fn is_enabled(&self) -> bool {
        self.enabled.load(Ordering::SeqCst)
    }

    pub fn set_enabled(&self, enabled: bool) {
        self.enabled.store(enabled, Ordering::SeqCst);
    }

    pub fn update_catalog(&self, snapshot: ClipperCatalogSnapshot) {
        if let Ok(mut guard) = self.catalog.lock() {
            *guard = snapshot;
        }
    }

    pub fn snapshot_catalog(&self) -> ClipperCatalogSnapshot {
        self.catalog
            .lock()
            .map(|guard| guard.clone())
            .unwrap_or_default()
    }

    pub fn take_pending_clips(&self) -> Vec<PendingWebClip> {
        match self.pending_clips.lock() {
            Ok(mut queue) => queue.drain(..).collect(),
            Err(_) => Vec::new(),
        }
    }

    pub fn resolve_clip(&self, request_id: &str, result: serde_json::Value) {
        if let Ok(mut guard) = self.results.lock() {
            if guard.len() > 128 {
                guard.clear();
            }
            guard.insert(request_id.to_string(), result);
            self.result_cv.notify_all();
        }
    }

    pub fn status(&self) -> ClipperServerStatus {
        ClipperServerStatus {
            enabled: self.enabled.load(Ordering::SeqCst),
            running: self.running.load(Ordering::SeqCst),
            port: self.port.lock().ok().and_then(|g| *g),
            last_error: self.last_error.lock().ok().and_then(|g| g.clone()),
            last_request_at: self.last_request_at.lock().ok().and_then(|g| *g),
            pending_count: self.pending_clips.lock().map(|g| g.len()).unwrap_or(0),
        }
    }

    fn next_request_id(&self) -> String {
        let mut seq = self.next_seq.lock().unwrap_or_else(|e| e.into_inner());
        *seq += 1;
        let now = now_millis();
        format!("clip-{now}-{}", *seq)
    }

    fn enqueue_and_wait<F>(&self, payload: serde_json::Value, notify_frontend: F) -> Result<serde_json::Value, (u16, String)>
    where
        F: FnOnce(),
    {
        let snapshot = self.snapshot_catalog();
        if !snapshot.ready {
            return Err((503, "星月笔记正在启动加载中，请稍候重试".to_string()));
        }
        if snapshot.demo_mode {
            return Err((409, "当前处于本地演示模式，无法保存网页剪辑".to_string()));
        }

        let request_id = self.next_request_id();
        {
            let mut queue = self.pending_clips.lock().unwrap_or_else(|e| e.into_inner());
            if queue.len() >= 64 {
                return Err((429, "待处理剪辑队列已满，请稍后重试".to_string()));
            }
            queue.push_back(PendingWebClip {
                request_id: request_id.clone(),
                payload,
            });
        }

        notify_frontend();

        let deadline = Instant::now() + Duration::from_secs(CLIP_RESULT_TIMEOUT_SECS);
        let mut guard = self.results.lock().unwrap_or_else(|e| e.into_inner());
        loop {
            if let Some(res) = guard.remove(&request_id) {
                return Ok(res);
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                drop(guard);
                if let Ok(mut queue) = self.pending_clips.lock() {
                    queue.retain(|item| item.request_id != request_id);
                }
                return Err((504, "星月笔记响应超时，请重试".to_string()));
            }
            let (next_guard, wait_res) = self
                .result_cv
                .wait_timeout(guard, remaining)
                .unwrap_or_else(|e| e.into_inner());
            guard = next_guard;
            if wait_res.timed_out() && !guard.contains_key(&request_id) {
                drop(guard);
                if let Ok(mut queue) = self.pending_clips.lock() {
                    queue.retain(|item| item.request_id != request_id);
                }
                return Err((504, "星月笔记响应超时，请重试".to_string()));
            }
        }
    }
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

const CLIPPER_CLIENT_HEADER: &str = "x-xingyue-clipper";
const CLIPPER_CLIENT_VALUE: &str = "xingyue-web-clipper";
const CLIPPER_EXTENSION_HEADER: &str = "x-xingyue-extension";
pub const CLIPPER_EXTENSION_ID: &str = "iifdcgjhgdlepbpphniikhhlbojnggnl";
/// Allowlist of permitted extension IDs (add Chrome Web Store / Edge Add-ons IDs here upon store release).
pub const ALLOWED_CLIPPER_EXTENSION_IDS: &[&str] = &[CLIPPER_EXTENSION_ID];

pub fn is_allowed_extension_id(id: &str) -> bool {
    let trimmed = id.trim();
    ALLOWED_CLIPPER_EXTENSION_IDS.iter().any(|allowed| *allowed == trimmed)
}

pub fn is_allowed_extension_origin(origin: &str) -> bool {
    let trimmed = origin.trim();
    let rest = trimmed
        .strip_prefix("chrome-extension://")
        .or_else(|| trimmed.strip_prefix("edge-extension://"));
    let Some(host) = rest else {
        return false;
    };
    is_allowed_extension_id(host)
}

struct ParsedHttpRequest {
    method: String,
    path: String,
    headers: HashMap<String, String>,
    body: Vec<u8>,
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n")
}

fn read_http_request(stream: &mut TcpStream) -> Result<ParsedHttpRequest, (u16, String)> {
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
    let mut buf: Vec<u8> = Vec::with_capacity(4096);
    let mut temp = [0u8; 4096];

    let header_end = loop {
        if let Some(pos) = find_header_end(&buf) {
            break pos;
        }
        if buf.len() > MAX_HEADER_BYTES {
            return Err((431, "请求头过大".to_string()));
        }
        match stream.read(&mut temp) {
            Ok(0) => return Err((400, "连接提前关闭".to_string())),
            Ok(n) => buf.extend_from_slice(&temp[..n]),
            Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(err) => return Err((400, format!("读取请求失败：{err}"))),
        }
    };

    let header_str = std::str::from_utf8(&buf[..header_end])
        .map_err(|_| (400, "请求头编码无效".to_string()))?;
    let mut lines = header_str.split("\r\n");
    let request_line = lines.next().ok_or((400, "缺少请求行".to_string()))?;
    let mut parts = request_line.split_whitespace();
    let method = parts
        .next()
        .ok_or((400, "缺少请求方法".to_string()))?
        .to_ascii_uppercase();
    let raw_target = parts.next().ok_or((400, "缺少请求路径".to_string()))?;
    let path = raw_target.split('?').next().unwrap_or("/").to_string();

    let mut headers = HashMap::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }

    if headers
        .get("transfer-encoding")
        .map(|v| !v.is_empty())
        .unwrap_or(false)
    {
        return Err((411, "不支持分块传输请求".to_string()));
    }

    let content_length = match headers.get("content-length") {
        Some(raw) => raw
            .parse::<usize>()
            .map_err(|_| (400, "无效的 Content-Length".to_string()))?,
        None => 0,
    };
    if content_length > MAX_BODY_BYTES {
        return Err((413, "网页剪辑内容过大（上限 64MB）".to_string()));
    }

    let body_start = header_end + 4;
    let mut body = Vec::with_capacity(content_length);
    if buf.len() > body_start {
        let already = &buf[body_start..];
        let take = already.len().min(content_length);
        body.extend_from_slice(&already[..take]);
    }
    while body.len() < content_length {
        let need = (content_length - body.len()).min(temp.len());
        match stream.read(&mut temp[..need]) {
            Ok(0) => return Err((400, "请求体不完整".to_string())),
            Ok(n) => body.extend_from_slice(&temp[..n]),
            Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(err) => return Err((400, format!("读取请求体失败：{err}"))),
        }
    }

    Ok(ParsedHttpRequest {
        method,
        path,
        headers,
        body,
    })
}

fn status_reason(code: u16) -> &'static str {
    match code {
        200 => "OK",
        204 => "No Content",
        400 => "Bad Request",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        409 => "Conflict",
        411 => "Length Required",
        413 => "Payload Too Large",
        415 => "Unsupported Media Type",
        423 => "Locked",
        429 => "Too Many Requests",
        431 => "Request Header Fields Too Large",
        503 => "Service Unavailable",
        504 => "Gateway Timeout",
        _ => "Internal Server Error",
    }
}

fn write_http_response(
    stream: &mut TcpStream,
    status: u16,
    origin: Option<&str>,
    body: Option<&[u8]>,
) {
    let payload = body.unwrap_or(&[]);
    let mut resp = format!(
        "HTTP/1.1 {} {}\r\nContent-Length: {}\r\nConnection: close\r\nCache-Control: no-store\r\n",
        status,
        status_reason(status),
        payload.len()
    );
    if !payload.is_empty() {
        resp.push_str("Content-Type: application/json; charset=utf-8\r\n");
    }
    if let Some(allowed) = origin {
        resp.push_str(&format!(
            "Access-Control-Allow-Origin: {allowed}\r\nVary: Origin\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\nAccess-Control-Allow-Headers: Content-Type, X-XingYue-Clipper, X-XingYue-Extension\r\nAccess-Control-Allow-Private-Network: true\r\n"
        ));
    }
    resp.push_str("\r\n");
    let _ = stream.write_all(resp.as_bytes());
    if !payload.is_empty() {
        let _ = stream.write_all(payload);
    }
    let _ = stream.flush();
}

fn write_json_error(stream: &mut TcpStream, status: u16, origin: Option<&str>, message: &str) {
    let json = serde_json::json!({ "ok": false, "error": message }).to_string();
    write_http_response(stream, status, origin, Some(json.as_bytes()));
}

pub fn handle_connection<F, G>(
    stream: &mut TcpStream,
    state: &ClipperBridgeState,
    port: u16,
    notify_clip: F,
    focus_window: G,
) where
    F: FnOnce(),
    G: FnOnce(),
{
    let req = match read_http_request(stream) {
        Ok(r) => r,
        Err((code, msg)) => {
            write_json_error(stream, code, None, &msg);
            return;
        }
    };

    let raw_origin = req.headers.get("origin").map(|s| s.trim()).unwrap_or("");
    let client_ok = req
        .headers
        .get(CLIPPER_CLIENT_HEADER)
        .map(|s| s.trim() == CLIPPER_CLIENT_VALUE)
        .unwrap_or(false);
    let extension_ok = req
        .headers
        .get(CLIPPER_EXTENSION_HEADER)
        .map(|s| is_allowed_extension_id(s))
        .unwrap_or(false);
    let is_preflight = req.method == "OPTIONS";
    let cors_origin = if raw_origin.is_empty() {
        // Chromium MV3 service workers with host_permissions omit Origin on simple GETs;
        // require both the public client tag and the pinned extension id there too.
        if !client_ok || !extension_ok {
            write_json_error(
                stream,
                403,
                None,
                "仅允许星月笔记浏览器扩展访问本地剪辑服务",
            );
            return;
        }
        None
    } else if is_allowed_extension_origin(raw_origin) {
        // Preflights do not carry the actual request headers; all other requests must
        // identify the same pinned extension that the browser origin identifies.
        if !is_preflight && (!client_ok || !extension_ok) {
            write_json_error(
                stream,
                403,
                Some(raw_origin),
                "浏览器扩展身份校验失败",
            );
            return;
        }
        Some(raw_origin)
    } else {
        write_json_error(
            stream,
            403,
            None,
            "仅允许星月笔记浏览器扩展访问本地剪辑服务",
        );
        return;
    };

    if let Ok(mut ts) = state.last_request_at.lock() {
        *ts = Some(now_millis());
    }

    if req.method == "OPTIONS" {
        write_http_response(stream, 204, cors_origin, None);
        return;
    }

    match (req.method.as_str(), req.path.as_str()) {
        ("GET", "/api/v1/health") => {
            let snap = state.snapshot_catalog();
            let body = serde_json::json!({
                "ok": true,
                "app": "xingyuenote",
                "version": snap.app_version,
                "ready": snap.ready,
                "demoMode": snap.demo_mode,
                "port": port,
            })
            .to_string();
            write_http_response(stream, 200, cors_origin, Some(body.as_bytes()));
        }
        ("GET", "/api/v1/catalog") => {
            let snap = state.snapshot_catalog();
            let body = serde_json::to_string(&snap).unwrap_or_else(|_| "{}".to_string());
            write_http_response(stream, 200, cors_origin, Some(body.as_bytes()));
        }
        ("POST", "/api/v1/focus") => {
            focus_window();
            let body = serde_json::json!({ "ok": true }).to_string();
            write_http_response(stream, 200, cors_origin, Some(body.as_bytes()));
        }
        ("POST", "/api/v1/clips") => {
            let ctype = req
                .headers
                .get("content-type")
                .map(|s| s.to_ascii_lowercase())
                .unwrap_or_default();
            if !ctype.starts_with("application/json") {
                write_json_error(stream, 415, cors_origin, "Content-Type 必须为 application/json");
                return;
            }
            let payload: serde_json::Value = match serde_json::from_slice(&req.body) {
                Ok(v) => v,
                Err(_) => {
                    write_json_error(stream, 400, cors_origin, "剪辑 JSON 格式无效");
                    return;
                }
            };
            match state.enqueue_and_wait(payload, notify_clip) {
                Ok(result) => {
                    let ok = result.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
                    let skipped = result
                        .get("skippedReason")
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    let status = if ok {
                        200
                    } else {
                        match skipped {
                            "target-locked" => 423,
                            "not-ready" => 503,
                            "demo-mode" => 409,
                            _ => 400,
                        }
                    };
                    let body = serde_json::to_string(&result).unwrap_or_else(|_| "{}".to_string());
                    write_http_response(stream, status, cors_origin, Some(body.as_bytes()));
                }
                Err((status, msg)) => {
                    write_json_error(stream, status, cors_origin, &msg);
                }
            }
        }
        (_, "/api/v1/health" | "/api/v1/catalog" | "/api/v1/clips" | "/api/v1/focus") => {
            write_json_error(stream, 405, cors_origin, "不支持的请求方法");
        }
        _ => {
            write_json_error(stream, 404, cors_origin, "未找到接口");
        }
    }
}

pub fn bind_clipper_listener() -> Result<(TcpListener, u16), String> {
    for &port in CLIPPER_PORTS {
        let addr = SocketAddr::from(([127, 0, 0, 1], port));
        if let Ok(listener) = TcpListener::bind(addr) {
            let _ = listener.set_nonblocking(true);
            return Ok((listener, port));
        }
    }
    Err("本地剪辑端口 27124-27129 均被占用".to_string())
}

pub fn start_clipper_server_thread<F, G>(
    state: Arc<ClipperBridgeState>,
    notify_clip: F,
    focus_window: G,
) where
    F: Fn() + Send + Sync + 'static,
    G: Fn() + Send + Sync + 'static,
{
    if state.running.load(Ordering::SeqCst) || !state.is_enabled() {
        return;
    }
    let notify_arc = Arc::new(notify_clip);
    let focus_arc = Arc::new(focus_window);
    std::thread::spawn(move || {
        let (listener, port) = match bind_clipper_listener() {
            Ok(bound) => bound,
            Err(err) => {
                if let Ok(mut guard) = state.last_error.lock() {
                    *guard = Some(err);
                }
                state.running.store(false, Ordering::SeqCst);
                return;
            }
        };
        if let Ok(mut p) = state.port.lock() {
            *p = Some(port);
        }
        if let Ok(mut err) = state.last_error.lock() {
            *err = None;
        }
        state.running.store(true, Ordering::SeqCst);

        while state.is_enabled() {
            match listener.accept() {
                Ok((mut stream, _addr)) => {
                    let st = Arc::clone(&state);
                    let nf = Arc::clone(&notify_arc);
                    let fw = Arc::clone(&focus_arc);
                    std::thread::spawn(move || {
                        handle_connection(&mut stream, &st, port, move || nf(), move || fw());
                    });
                }
                Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(80));
                }
                Err(_) => {
                    std::thread::sleep(Duration::from_millis(150));
                }
            }
        }

        state.running.store(false, Ordering::SeqCst);
        if let Ok(mut p) = state.port.lock() {
            *p = None;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_extension_origins_strictly() {
        assert!(is_allowed_extension_origin(&format!(
            "chrome-extension://{CLIPPER_EXTENSION_ID}"
        )));
        assert!(is_allowed_extension_origin(&format!(
            "edge-extension://{CLIPPER_EXTENSION_ID}"
        )));
        assert!(!is_allowed_extension_origin("chrome-extension://abcdefghijklmnop"));
        assert!(!is_allowed_extension_origin("moz-extension://1234-5678"));
        assert!(!is_allowed_extension_origin("https://evil.example.com"));
        assert!(!is_allowed_extension_origin("http://127.0.0.1:5173"));
        assert!(!is_allowed_extension_origin("chrome-extension://"));
        assert!(!is_allowed_extension_origin("chrome-extension://bad/path"));
        assert!(!is_allowed_extension_origin(""));
    }

    #[test]
    fn rejects_non_extension_origin_and_serves_catalog_to_extension() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let state = Arc::new(ClipperBridgeState::default());
        state.update_catalog(ClipperCatalogSnapshot {
            ready: true,
            demo_mode: false,
            app_version: "1.0.0".to_string(),
            current_notebook_id: Some("nb-1".to_string()),
            current_section_id: Some("sec-1".to_string()),
            current_page_id: Some("pg-1".to_string()),
            current_page_title: Some("测试页".to_string()),
            notebooks: vec![ClipperNotebookInfo {
                id: "nb-1".to_string(),
                name: "默认笔记本".to_string(),
                order: 0,
            }],
            sections: vec![ClipperSectionInfo {
                id: "sec-1".to_string(),
                notebook_id: "nb-1".to_string(),
                name: "快速笔记".to_string(),
                order: 0,
                locked: false,
            }],
        });

        let server_state = Arc::clone(&state);
        let handle = std::thread::spawn(move || {
            for _ in 0..7 {
                let (mut stream, _) = listener.accept().unwrap();
                handle_connection(&mut stream, &server_state, port, || {}, || {});
            }
        });
        let allowed_origin = format!("chrome-extension://{CLIPPER_EXTENSION_ID}");
        let auth_headers = format!(
            "X-XingYue-Clipper: xingyue-web-clipper\r\nX-XingYue-Extension: {CLIPPER_EXTENSION_ID}\r\n"
        );

        // 1) Normal webpage origin must get 403 even with custom header
        let mut bad = TcpStream::connect(("127.0.0.1", port)).unwrap();
        bad.write_all(format!(
            "GET /api/v1/catalog HTTP/1.1\r\nHost: 127.0.0.1\r\nOrigin: https://evil.com\r\n{auth_headers}\r\n"
        ).as_bytes()).unwrap();
        let mut bad_resp = String::new();
        bad.read_to_string(&mut bad_resp).unwrap();
        assert!(bad_resp.starts_with("HTTP/1.1 403 Forbidden"));

        // 2) Missing both Origin and the extension headers must get 403
        let mut bare = TcpStream::connect(("127.0.0.1", port)).unwrap();
        bare.write_all(b"GET /api/v1/health HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
            .unwrap();
        let mut bare_resp = String::new();
        bare.read_to_string(&mut bare_resp).unwrap();
        assert!(bare_resp.starts_with("HTTP/1.1 403 Forbidden"));

        // 3) Origin-less MV3 service worker GET with both identity headers receives health JSON
        let mut sw = TcpStream::connect(("127.0.0.1", port)).unwrap();
        sw.write_all(format!(
            "GET /api/v1/health HTTP/1.1\r\nHost: 127.0.0.1\r\n{auth_headers}\r\n"
        ).as_bytes()).unwrap();
        let mut sw_resp = String::new();
        sw.read_to_string(&mut sw_resp).unwrap();
        assert!(sw_resp.starts_with("HTTP/1.1 200 OK"));
        assert!(sw_resp.contains("\"xingyuenote\""));

        // 4) The pinned extension origin receives catalog JSON with CORS header
        let mut good = TcpStream::connect(("127.0.0.1", port)).unwrap();
        good.write_all(format!(
            "GET /api/v1/catalog HTTP/1.1\r\nHost: 127.0.0.1\r\nOrigin: {allowed_origin}\r\n{auth_headers}\r\n"
        ).as_bytes()).unwrap();
        let mut good_resp = String::new();
        good.read_to_string(&mut good_resp).unwrap();
        assert!(good_resp.starts_with("HTTP/1.1 200 OK"));
        assert!(good_resp.contains(&format!("Access-Control-Allow-Origin: {allowed_origin}")));
        assert!(good_resp.contains("\"默认笔记本\""));

        // 5) Another extension origin is rejected even when it guesses both public header values.
        let mut other = TcpStream::connect(("127.0.0.1", port)).unwrap();
        other.write_all(format!(
            "GET /api/v1/catalog HTTP/1.1\r\nHost: 127.0.0.1\r\nOrigin: chrome-extension://abcdefghijklmnop\r\n{auth_headers}\r\n"
        ).as_bytes()).unwrap();
        let mut other_resp = String::new();
        other.read_to_string(&mut other_resp).unwrap();
        assert!(other_resp.starts_with("HTTP/1.1 403 Forbidden"));

        // 6) The pinned Origin without the per-request identity headers is rejected.
        let mut headerless = TcpStream::connect(("127.0.0.1", port)).unwrap();
        headerless.write_all(format!(
            "GET /api/v1/catalog HTTP/1.1\r\nHost: 127.0.0.1\r\nOrigin: {allowed_origin}\r\n\r\n"
        ).as_bytes()).unwrap();
        let mut headerless_resp = String::new();
        headerless.read_to_string(&mut headerless_resp).unwrap();
        assert!(headerless_resp.starts_with("HTTP/1.1 403 Forbidden"));

        // 7) CORS preflight carries the Origin but not the actual request headers.
        let mut preflight = TcpStream::connect(("127.0.0.1", port)).unwrap();
        preflight.write_all(format!(
            "OPTIONS /api/v1/clips HTTP/1.1\r\nHost: 127.0.0.1\r\nOrigin: {allowed_origin}\r\nAccess-Control-Request-Method: POST\r\nAccess-Control-Request-Headers: content-type,x-xingyue-clipper,x-xingyue-extension\r\n\r\n"
        ).as_bytes()).unwrap();
        let mut preflight_resp = String::new();
        preflight.read_to_string(&mut preflight_resp).unwrap();
        assert!(preflight_resp.starts_with("HTTP/1.1 204 No Content"));
        assert!(preflight_resp.contains("X-XingYue-Extension"));

        handle.join().unwrap();
    }

    #[test]
    fn reads_split_request_body_from_nonblocking_listener() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        listener.set_nonblocking(true).unwrap();
        let state = Arc::new(ClipperBridgeState::default());
        let server_state = Arc::clone(&state);
        let handle = std::thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_secs(5);
            loop {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        handle_connection(&mut stream, &server_state, port, || {}, || {});
                        break;
                    }
                    Err(err) if err.kind() == std::io::ErrorKind::WouldBlock && Instant::now() < deadline => {
                        std::thread::sleep(Duration::from_millis(5));
                    }
                    Err(err) => panic!("accept failed: {err}"),
                }
            }
        });

        let allowed_origin = format!("chrome-extension://{CLIPPER_EXTENSION_ID}");
        let auth_headers = format!(
            "X-XingYue-Clipper: xingyue-web-clipper\r\nX-XingYue-Extension: {CLIPPER_EXTENSION_ID}\r\n"
        );
        let body = "x".repeat(2048);
        let mut client = TcpStream::connect(("127.0.0.1", port)).unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        client
            .write_all(
                format!(
                    "GET /api/v1/health HTTP/1.1\r\nHost: 127.0.0.1\r\nOrigin: {allowed_origin}\r\n{auth_headers}Content-Length: {}\r\n\r\n",
                    body.len()
                )
                .as_bytes(),
            )
            .unwrap();
        client.flush().unwrap();
        // Browser fetches can deliver headers and body in separate TCP segments.
        std::thread::sleep(Duration::from_millis(80));
        client.write_all(body.as_bytes()).unwrap();

        let mut resp = String::new();
        client.read_to_string(&mut resp).unwrap();
        assert!(resp.starts_with("HTTP/1.1 200 OK"), "unexpected response: {resp}");
        assert!(resp.contains("\"xingyuenote\""));
        handle.join().unwrap();
    }

    #[test]
    fn syncs_bundled_extension_recursively_and_prunes_stale_files() {
        let base = std::env::temp_dir().join(format!(
            "xingyuenote-ext-sync-test-{}-{}",
            std::process::id(),
            now_millis()
        ));
        let src = base.join("src");
        let dst = base.join("dst");
        fs::create_dir_all(src.join("icons")).unwrap();
        fs::write(
            src.join("manifest.json"),
            r#"{"manifest_version":3,"name":"Test","version":"1.0.0"}"#,
        )
        .unwrap();
        fs::write(src.join("background.js"), "console.log('v1');").unwrap();
        fs::write(src.join("icons/32x32.png"), [1u8, 2, 3, 4]).unwrap();

        sync_extension_directory(&src, &dst).unwrap();
        assert_eq!(read_extension_manifest_version(&dst).as_deref(), Some("1.0.0"));
        assert_eq!(fs::read_to_string(dst.join("background.js")).unwrap(), "console.log('v1');");
        assert_eq!(fs::read(dst.join("icons/32x32.png")).unwrap(), vec![1u8, 2, 3, 4]);

        // Add a stale file in dst and update src to v1.0.1
        fs::create_dir_all(dst.join("obsolete")).unwrap();
        fs::write(dst.join("obsolete/old.js"), "stale").unwrap();
        fs::write(
            src.join("manifest.json"),
            r#"{"manifest_version":3,"name":"Test","version":"1.0.1"}"#,
        )
        .unwrap();
        fs::write(src.join("background.js"), "console.log('v2');").unwrap();

        sync_extension_directory(&src, &dst).unwrap();
        assert_eq!(read_extension_manifest_version(&dst).as_deref(), Some("1.0.1"));
        assert_eq!(fs::read_to_string(dst.join("background.js")).unwrap(), "console.log('v2');");
        assert!(!dst.join("obsolete/old.js").exists());
        assert!(!dst.join("obsolete").exists());

        let _ = fs::remove_dir_all(&base);
    }
}
