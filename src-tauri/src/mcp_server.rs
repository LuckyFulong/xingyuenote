use crate::lan_sync::{ct_eq, generate_auth_token};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub const MCP_PORTS: &[u16] = &[27225, 27226, 27227, 27228, 27229, 27230];
pub const MCP_PROTOCOL_VERSION: &str = "2025-03-26";
const MAX_HEADER_BYTES: usize = 32 * 1024;
const MAX_BODY_BYTES: usize = 4 * 1024 * 1024;
const TOOL_RESULT_TIMEOUT_SECS: u64 = 45;

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct PersistedMcpConfig {
    #[serde(default)]
    enabled: bool,
    #[serde(default)]
    allow_write: bool,
    #[serde(default)]
    token: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PendingMcpRequest {
    pub request_id: String,
    pub tool_name: String,
    pub arguments: Value,
    pub allow_write: bool,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct McpServerStatus {
    pub enabled: bool,
    pub allow_write: bool,
    pub running: bool,
    pub port: Option<u16>,
    pub endpoint: Option<String>,
    pub token: String,
    pub last_error: Option<String>,
    pub last_request_at: Option<u64>,
    pub last_tool_name: Option<String>,
    pub pending_count: usize,
}

pub struct McpBridgeState {
    enabled: AtomicBool,
    allow_write: AtomicBool,
    running: AtomicBool,
    frontend_ready: AtomicBool,
    demo_mode: AtomicBool,
    port: Mutex<Option<u16>>,
    token: Mutex<String>,
    config_path: Mutex<Option<PathBuf>>,
    last_error: Mutex<Option<String>>,
    last_request_at: Mutex<Option<u64>>,
    last_tool_name: Mutex<Option<String>>,
    pending_requests: Mutex<VecDeque<PendingMcpRequest>>,
    results: Mutex<HashMap<String, Value>>,
    result_cv: Condvar,
    next_seq: Mutex<u64>,
}

impl Default for McpBridgeState {
    fn default() -> Self {
        Self {
            enabled: AtomicBool::new(false),
            allow_write: AtomicBool::new(false),
            running: AtomicBool::new(false),
            frontend_ready: AtomicBool::new(false),
            demo_mode: AtomicBool::new(false),
            port: Mutex::new(None),
            token: Mutex::new(generate_mcp_token()),
            config_path: Mutex::new(None),
            last_error: Mutex::new(None),
            last_request_at: Mutex::new(None),
            last_tool_name: Mutex::new(None),
            pending_requests: Mutex::new(VecDeque::new()),
            results: Mutex::new(HashMap::new()),
            result_cv: Condvar::new(),
            next_seq: Mutex::new(0),
        }
    }
}

fn generate_mcp_token() -> String {
    let raw = generate_auth_token();
    if let Some(stripped) = raw.strip_prefix("xy_") {
        format!("xyn_mcp_{stripped}")
    } else {
        format!("xyn_mcp_{raw}")
    }
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

impl McpBridgeState {
    pub fn load_config(&self, config_path: PathBuf) {
        if let Ok(mut guard) = self.config_path.lock() {
            *guard = Some(config_path.clone());
        }
        if let Ok(raw) = fs::read_to_string(&config_path) {
            if let Ok(cfg) = serde_json::from_str::<PersistedMcpConfig>(&raw) {
                self.enabled.store(cfg.enabled, Ordering::SeqCst);
                self.allow_write.store(cfg.allow_write, Ordering::SeqCst);
                let trimmed = cfg.token.trim();
                if trimmed.len() >= 16 {
                    if let Ok(mut guard) = self.token.lock() {
                        *guard = trimmed.to_string();
                    }
                    return;
                }
            }
        }
        // Persist initial generated token so it remains stable across restarts once enabled
        let _ = self.save_config();
    }

    fn save_config(&self) -> Result<(), String> {
        let Some(path) = self.config_path.lock().ok().and_then(|g| g.clone()) else {
            return Ok(());
        };
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("创建 MCP 配置目录失败：{e}"))?;
        }
        let cfg = PersistedMcpConfig {
            enabled: self.enabled.load(Ordering::SeqCst),
            allow_write: self.allow_write.load(Ordering::SeqCst),
            token: self.current_token(),
        };
        let raw = serde_json::to_string_pretty(&cfg).map_err(|e| e.to_string())?;
        fs::write(&path, raw).map_err(|e| format!("保存 MCP 配置失败：{e}"))
    }

    pub fn is_enabled(&self) -> bool {
        self.enabled.load(Ordering::SeqCst)
    }

    pub fn is_allow_write(&self) -> bool {
        self.allow_write.load(Ordering::SeqCst)
    }

    pub fn current_token(&self) -> String {
        self.token
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    pub fn set_config(&self, enabled: bool, allow_write: bool) {
        self.enabled.store(enabled, Ordering::SeqCst);
        self.allow_write.store(allow_write, Ordering::SeqCst);
        let _ = self.save_config();
    }

    pub fn rotate_token(&self) -> String {
        let next = generate_mcp_token();
        if let Ok(mut guard) = self.token.lock() {
            *guard = next.clone();
        }
        let _ = self.save_config();
        next
    }

    pub fn set_frontend_state(&self, ready: bool, demo_mode: bool) {
        self.frontend_ready.store(ready, Ordering::SeqCst);
        self.demo_mode.store(demo_mode, Ordering::SeqCst);
    }

    pub fn verify_token(&self, presented: &str) -> bool {
        let expected = self.current_token();
        if expected.len() < 16 || presented.trim().is_empty() {
            return false;
        }
        ct_eq(&expected, presented.trim())
    }

    pub fn take_pending_requests(&self) -> Vec<PendingMcpRequest> {
        match self.pending_requests.lock() {
            Ok(mut queue) => queue.drain(..).collect(),
            Err(_) => Vec::new(),
        }
    }

    pub fn resolve_request(&self, request_id: &str, result: Value) {
        if let Ok(mut guard) = self.results.lock() {
            if guard.len() > 128 {
                guard.clear();
            }
            guard.insert(request_id.to_string(), result);
            self.result_cv.notify_all();
        }
    }

    pub fn status(&self) -> McpServerStatus {
        let port = self.port.lock().ok().and_then(|g| *g);
        let running = self.running.load(Ordering::SeqCst);
        McpServerStatus {
            enabled: self.enabled.load(Ordering::SeqCst),
            allow_write: self.allow_write.load(Ordering::SeqCst),
            running,
            port,
            endpoint: if running {
                port.map(|p| format!("http://127.0.0.1:{p}/mcp"))
            } else {
                None
            },
            token: self.current_token(),
            last_error: self.last_error.lock().ok().and_then(|g| g.clone()),
            last_request_at: self.last_request_at.lock().ok().and_then(|g| *g),
            last_tool_name: self.last_tool_name.lock().ok().and_then(|g| g.clone()),
            pending_count: self.pending_requests.lock().map(|g| g.len()).unwrap_or(0),
        }
    }

    fn next_request_id(&self) -> String {
        let mut seq = self.next_seq.lock().unwrap_or_else(|e| e.into_inner());
        *seq += 1;
        format!("mcp-{}-{}", now_millis(), *seq)
    }

    fn enqueue_tool_call<F>(
        &self,
        tool_name: &str,
        arguments: Value,
        notify_frontend: F,
    ) -> Result<Value, String>
    where
        F: FnOnce(),
    {
        if !self.frontend_ready.load(Ordering::SeqCst) {
            return Err("星月笔记界面仍在初始化加载中，请稍候 2 秒重试。".to_string());
        }
        if self.demo_mode.load(Ordering::SeqCst) && is_write_tool(tool_name) {
            return Err("星月笔记当前处于演示模式，不允许写入或修改目录结构。".to_string());
        }
        let allow_write = self.is_allow_write();
        if is_write_tool(tool_name) && !allow_write {
            return Err(
                "当前本地 MCP 通道处于「仅只读模式」，禁止执行写入或结构修改。请在星月笔记「设置 → AI 助手 → 本地 MCP 通道」中开启允许写入后再试。"
                    .to_string(),
            );
        }

        let request_id = self.next_request_id();
        {
            let mut queue = self.pending_requests.lock().unwrap_or_else(|e| e.into_inner());
            if queue.len() >= 64 {
                return Err("待处理 MCP 请求队列已满，请稍后重试。".to_string());
            }
            queue.push_back(PendingMcpRequest {
                request_id: request_id.clone(),
                tool_name: tool_name.to_string(),
                arguments,
                allow_write,
            });
        }
        if let Ok(mut guard) = self.last_tool_name.lock() {
            *guard = Some(tool_name.to_string());
        }

        notify_frontend();

        let deadline = Instant::now() + Duration::from_secs(TOOL_RESULT_TIMEOUT_SECS);
        let mut guard = self.results.lock().unwrap_or_else(|e| e.into_inner());
        loop {
            if let Some(res) = guard.remove(&request_id) {
                return Ok(res);
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                drop(guard);
                if let Ok(mut queue) = self.pending_requests.lock() {
                    queue.retain(|item| item.request_id != request_id);
                }
                return Err("星月笔记前端响应超时，请确认桌面端主窗口仍在运行后重试。".to_string());
            }
            let (next_guard, wait_res) = self
                .result_cv
                .wait_timeout(guard, remaining)
                .unwrap_or_else(|e| e.into_inner());
            guard = next_guard;
            if wait_res.timed_out() && !guard.contains_key(&request_id) {
                drop(guard);
                if let Ok(mut queue) = self.pending_requests.lock() {
                    queue.retain(|item| item.request_id != request_id);
                }
                return Err("星月笔记前端响应超时，请确认桌面端主窗口仍在运行后重试。".to_string());
            }
        }
    }
}

pub fn is_write_tool(name: &str) -> bool {
    matches!(
        name,
        "create_section"
            | "rename_section"
            | "reorder_sections"
            | "rename_page"
            | "move_pages"
            | "organize_section_tree"
            | "update_page_tags"
            | "create_page"
            | "append_to_page"
            | "trash_pages"
    )
}

pub fn is_known_tool(name: &str) -> bool {
    matches!(
        name,
        "list_workspace"
            | "list_pages"
            | "search_notes"
            | "read_page"
            | "analyze_library_health"
    ) || is_write_tool(name)
}

/// Returns MCP tool descriptors respecting the active `allow_write` permission mode.
pub fn build_mcp_tools_list(allow_write: bool) -> Vec<Value> {
    let mut tools = vec![
        json!({
            "name": "list_workspace",
            "description": "列出星月笔记中所有笔记本、分节（含是否锁定标记与页面数量）以及当前打开的上下文。受密码锁保护的分节正文不会暴露。",
            "inputSchema": {
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }
        }),
        json!({
            "name": "list_pages",
            "description": "列出未锁定页面的完整目录结构（含 pageId、sectionId、parentId、order、title、tags、pinned、updatedAt）。可按 notebookId、sectionId 或 tag 筛选。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "notebookId": { "type": "string", "description": "可选：按笔记本 ID 筛选" },
                    "sectionId": { "type": "string", "description": "可选：按分节 ID 筛选" },
                    "tag": { "type": "string", "description": "可选：按标签名筛选" },
                    "includeExcerpt": { "type": "boolean", "description": "可选：是否附带每页前 120 字摘要（默认 false）" }
                }
            }
        }),
        json!({
            "name": "search_notes",
            "description": "使用星月笔记内置 BM25 引擎全文检索未锁定笔记（自动排除加密内容），返回相关页面片段与得分。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "query": { "type": "string", "description": "检索关键词或问题" },
                    "notebookId": { "type": "string", "description": "可选：限定在某个笔记本内搜索" },
                    "sectionId": { "type": "string", "description": "可选：限定在某个分节内搜索" },
                    "limit": { "type": "integer", "description": "最多返回条数（1-20，默认 8）" }
                },
                "required": ["query"]
            }
        }),
        json!({
            "name": "read_page",
            "description": "读取指定未锁定页面的完整结构化正文（含标题、标签、所在分节、正文文本、图片占位符与图注/OCR 摘要、内部双链）。加密页面将被拒绝读取。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "pageId": { "type": "string", "description": "页面 ID" },
                    "maxChars": { "type": "integer", "description": "可选：最大返回字符数（默认 16000，上限 40000）" }
                },
                "required": ["pageId"]
            }
        }),
        json!({
            "name": "analyze_library_health",
            "description": "快速巡检笔记库健康度：统计空白页、未命名页、无标签页、长页面与疑似重复页分组（自动跳过加密内容）。",
            "inputSchema": {
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }
        }),
    ];

    if allow_write {
        tools.extend([
            json!({
                "name": "create_section",
                "description": "在指定笔记本（默认当前笔记本）中新建一个分节。",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "name": { "type": "string", "description": "新分节名称" },
                        "notebookId": { "type": "string", "description": "可选：目标笔记本 ID，省略则使用当前笔记本" }
                    },
                    "required": ["name"]
                }
            }),
            json!({
                "name": "rename_section",
                "description": "重命名指定的未锁定分节（不修改其内部任何笔记正文）。",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "sectionId": { "type": "string", "description": "分节 ID" },
                        "newName": { "type": "string", "description": "新分节名称" }
                    },
                    "required": ["sectionId", "newName"]
                }
            }),
            json!({
                "name": "reorder_sections",
                "description": "按指定顺序重排某个笔记本内的分节标签栏顺序（未列出的分节会自动保留在末尾，绝不丢分节）。",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "notebookId": { "type": "string", "description": "笔记本 ID" },
                        "orderedSectionIds": {
                            "type": "array",
                            "items": { "type": "string" },
                            "description": "按新顺序排列的分节 ID 数组"
                        }
                    },
                    "required": ["notebookId", "orderedSectionIds"]
                }
            }),
            json!({
                "name": "rename_page",
                "description": "重命名指定的未锁定页面标题（不修改正文）。",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "pageId": { "type": "string", "description": "页面 ID" },
                        "newTitle": { "type": "string", "description": "新页面标题" }
                    },
                    "required": ["pageId", "newTitle"]
                }
            }),
            json!({
                "name": "move_pages",
                "description": "将一篇或多篇未锁定页面移动到另一个未锁定分节中（不修改正文）。",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "pageIds": {
                            "type": "array",
                            "items": { "type": "string" },
                            "description": "待移动的页面 ID 列表"
                        },
                        "targetSectionId": { "type": "string", "description": "目标分节 ID" }
                    },
                    "required": ["pageIds", "targetSectionId"]
                }
            }),
            json!({
                "name": "organize_section_tree",
                "description": "批量调整某个未锁定分节内页面的排序与父子层级关系（绝不修改笔记正文，自动防止循环嵌套）。",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "sectionId": { "type": "string", "description": "目标分节 ID" },
                        "pages": {
                            "type": "array",
                            "description": "按期望顺序排列的页面数组；省略 parentId 或设为 null 表示顶级页面",
                            "items": {
                                "type": "object",
                                "properties": {
                                    "pageId": { "type": "string" },
                                    "parentId": { "type": ["string", "null"] }
                                },
                                "required": ["pageId"]
                            }
                        }
                    },
                    "required": ["sectionId", "pages"]
                }
            }),
            json!({
                "name": "update_page_tags",
                "description": "批量为未锁定页面添加、移除或覆盖标签。",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "pageIds": { "type": "array", "items": { "type": "string" } },
                        "tags": { "type": "array", "items": { "type": "string" } },
                        "mode": { "type": "string", "enum": ["add", "remove", "set"], "description": "默认 add" }
                    },
                    "required": ["pageIds", "tags"]
                }
            }),
            json!({
                "name": "create_page",
                "description": "在指定未锁定分节（默认当前分节）新建一页笔记，支持标准 Markdown、[[双链]]、待办 `- [ ] ` 与表格。",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "title": { "type": "string", "description": "页面标题" },
                        "markdown": { "type": "string", "description": "页面 Markdown 正文" },
                        "sectionId": { "type": "string", "description": "可选：目标分节 ID" },
                        "tags": { "type": "array", "items": { "type": "string" }, "description": "可选：初始标签" }
                    },
                    "required": ["title"]
                }
            }),
            json!({
                "name": "append_to_page",
                "description": "在指定未锁定页面底部安全追加一个新的 Markdown 内容块（绝不覆盖已有内容与图片）。",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "pageId": { "type": "string", "description": "目标页面 ID" },
                        "markdown": { "type": "string", "description": "要追加的 Markdown 内容" }
                    },
                    "required": ["pageId", "markdown"]
                }
            }),
            json!({
                "name": "trash_pages",
                "description": "将指定的未锁定页面移入回收站（可随时从回收站恢复，不提供永久删除）。",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "pageIds": { "type": "array", "items": { "type": "string" } }
                    },
                    "required": ["pageIds"]
                }
            }),
        ]);
    }

    tools
}

pub fn is_safe_local_host(host: &str) -> bool {
    let trimmed = host.trim().to_ascii_lowercase();
    if trimmed.is_empty() {
        return true;
    }
    let bare = trimmed
        .strip_prefix('[')
        .and_then(|s| s.split(']').next())
        .unwrap_or_else(|| trimmed.split(':').next().unwrap_or(""));
    matches!(bare, "127.0.0.1" | "localhost" | "::1")
}

pub fn is_safe_local_origin(origin: &str) -> bool {
    let trimmed = origin.trim().to_ascii_lowercase();
    if trimmed.is_empty() || trimmed == "null" {
        return true;
    }
    trimmed.starts_with("http://127.0.0.1")
        || trimmed.starts_with("http://localhost")
        || trimmed.starts_with("https://127.0.0.1")
        || trimmed.starts_with("https://localhost")
        || trimmed.starts_with("http://tauri.localhost")
        || trimmed.starts_with("tauri://")
}

struct ParsedHttpRequest {
    method: String,
    path: String,
    headers: HashMap<String, String>,
    body: Vec<u8>,
}

fn read_http_request(stream: &mut TcpStream) -> Result<ParsedHttpRequest, (u16, String)> {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
    let mut raw = Vec::new();
    let mut buf = [0u8; 4096];
    let header_end;
    loop {
        match stream.read(&mut buf) {
            Ok(0) => return Err((400, "连接提前关闭".to_string())),
            Ok(n) => {
                raw.extend_from_slice(&buf[..n]);
                if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                    header_end = pos + 4;
                    break;
                }
                if raw.len() > MAX_HEADER_BYTES {
                    return Err((431, "请求头过大".to_string()));
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock || e.kind() == std::io::ErrorKind::TimedOut => {
                return Err((408, "读取请求超时".to_string()));
            }
            Err(e) => return Err((400, format!("读取请求失败：{e}"))),
        }
    }

    let head_str = String::from_utf8_lossy(&raw[..header_end - 4]);
    let mut lines = head_str.lines();
    let req_line = lines.next().ok_or_else(|| (400, "缺少请求行".to_string()))?;
    let mut parts = req_line.split_whitespace();
    let method = parts.next().unwrap_or("").to_ascii_uppercase();
    let full_target = parts.next().unwrap_or("/");
    let path = full_target.split('?').next().unwrap_or("/").to_string();

    let mut headers = HashMap::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }

    let content_length = headers
        .get("content-length")
        .and_then(|v| v.parse::<usize>().ok())
        .unwrap_or(0);
    if content_length > MAX_BODY_BYTES {
        return Err((413, "请求体过大".to_string()));
    }

    let mut body = raw[header_end..].to_vec();
    while body.len() < content_length {
        let remain = content_length - body.len();
        let chunk_len = remain.min(buf.len());
        match stream.read(&mut buf[..chunk_len]) {
            Ok(0) => break,
            Ok(n) => body.extend_from_slice(&buf[..n]),
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock || e.kind() == std::io::ErrorKind::TimedOut => {
                return Err((408, "读取请求体超时".to_string()));
            }
            Err(e) => return Err((400, format!("读取请求体失败：{e}"))),
        }
    }
    body.truncate(content_length);

    Ok(ParsedHttpRequest {
        method,
        path,
        headers,
        body,
    })
}

fn write_http_response(
    stream: &mut TcpStream,
    status: u16,
    reason: &str,
    body: &[u8],
    extra_headers: &[(&str, &str)],
) {
    let mut resp = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Length: {}\r\nConnection: close\r\nCache-Control: no-store\r\n",
        body.len()
    );
    for (k, v) in extra_headers {
        resp.push_str(k);
        resp.push_str(": ");
        resp.push_str(v);
        resp.push_str("\r\n");
    }
    resp.push_str("\r\n");
    let _ = stream.write_all(resp.as_bytes());
    if !body.is_empty() {
        let _ = stream.write_all(body);
    }
    let _ = stream.flush();
}

fn write_json(stream: &mut TcpStream, status: u16, reason: &str, payload: &Value, origin: Option<&str>) {
    let bytes = serde_json::to_vec(payload).unwrap_or_else(|_| b"{}".to_vec());
    let mut extra = vec![
        ("Content-Type", "application/json; charset=utf-8"),
        ("Mcp-Protocol-Version", MCP_PROTOCOL_VERSION),
    ];
    if let Some(org) = origin {
        if !org.is_empty() && is_safe_local_origin(org) {
            extra.push(("Access-Control-Allow-Origin", org));
            extra.push(("Vary", "Origin"));
        }
    }
    write_http_response(stream, status, reason, &bytes, &extra);
}

fn jsonrpc_result(id: Value, result: Value) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": result
    })
}

fn jsonrpc_error(id: Value, code: i64, message: impl Into<String>) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": {
            "code": code,
            "message": message.into()
        }
    })
}

fn extract_bearer_token(headers: &HashMap<String, String>) -> Option<&str> {
    let auth = headers.get("authorization")?;
    let trimmed = auth.trim();
    if trimmed.len() > 7 && trimmed[..7].eq_ignore_ascii_case("bearer ") {
        Some(trimmed[7..].trim())
    } else {
        None
    }
}

/// Processes a single JSON-RPC 2.0 MCP message. Returns `None` for notifications (no `id`).
pub fn handle_jsonrpc_message<F>(
    state: &McpBridgeState,
    msg: &Value,
    notify_frontend: &F,
) -> Option<Value>
where
    F: Fn(),
{
    let id = msg.get("id").cloned();
    let method = match msg.get("method").and_then(|m| m.as_str()) {
        Some(m) => m,
        None => {
            return id.map(|req_id| jsonrpc_error(req_id, -32600, "Invalid JSON-RPC request: missing method"));
        }
    };

    // Notifications (no id) do not return a JSON-RPC response body
    if id.is_none() || method.starts_with("notifications/") {
        return None;
    }
    let req_id = id.unwrap();

    match method {
        "initialize" => {
            let requested_version = msg
                .get("params")
                .and_then(|p| p.get("protocolVersion"))
                .and_then(|v| v.as_str())
                .unwrap_or(MCP_PROTOCOL_VERSION);
            let negotiated = if requested_version == "2024-11-05" || requested_version == "2025-03-26" {
                requested_version
            } else {
                MCP_PROTOCOL_VERSION
            };
            let mode_note = if state.is_allow_write() {
                "当前已开启结构整理与新建写入权限（仍严格屏蔽加密分区，且不提供永久删除）。"
            } else {
                "当前处于只读检索模式（仅可浏览目录、全文搜索与阅读未锁定笔记）。"
            };
            Some(jsonrpc_result(
                req_id,
                json!({
                    "protocolVersion": negotiated,
                    "capabilities": {
                        "tools": { "listChanged": false }
                    },
                    "serverInfo": {
                        "name": "xingyuenote",
                        "version": env!("CARGO_PKG_VERSION")
                    },
                    "instructions": format!(
                        "星月笔记（XingYueNote）本地 MCP 服务。{mode_note} 受密码锁保护的分节与页面一律 fail-closed 屏蔽。整理目录结构时请先调用 list_workspace / list_pages 确认真实 ID，再按需执行结构工具。"
                    )
                }),
            ))
        }
        "ping" => Some(jsonrpc_result(req_id, json!({}))),
        "tools/list" => Some(jsonrpc_result(
            req_id,
            json!({ "tools": build_mcp_tools_list(state.is_allow_write()) }),
        )),
        "tools/call" => {
            let params = msg.get("params").cloned().unwrap_or(Value::Null);
            let tool_name = match params.get("name").and_then(|n| n.as_str()) {
                Some(n) if !n.trim().is_empty() => n.trim(),
                _ => return Some(jsonrpc_error(req_id, -32602, "Missing required params.name")),
            };
            if !is_known_tool(tool_name) {
                return Some(jsonrpc_error(
                    req_id,
                    -32602,
                    format!("Unknown MCP tool: {tool_name}"),
                ));
            }
            let arguments = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));

            match state.enqueue_tool_call(tool_name, arguments, || notify_frontend()) {
                Ok(tool_res) => {
                    let is_error = tool_res
                        .get("isError")
                        .and_then(|v| v.as_bool())
                        .unwrap_or(false);
                    let text = if let Some(t) = tool_res.get("text").and_then(|v| v.as_str()) {
                        t.to_string()
                    } else {
                        serde_json::to_string_pretty(&tool_res).unwrap_or_else(|_| "{}".to_string())
                    };
                    Some(jsonrpc_result(
                        req_id,
                        json!({
                            "content": [{ "type": "text", "text": text }],
                            "isError": is_error
                        }),
                    ))
                }
                Err(err_msg) => Some(jsonrpc_result(
                    req_id,
                    json!({
                        "content": [{ "type": "text", "text": err_msg }],
                        "isError": true
                    }),
                )),
            }
        }
        _ => Some(jsonrpc_error(
            req_id,
            -32601,
            format!("Method not found: {method}"),
        )),
    }
}

fn handle_connection<F>(mut stream: TcpStream, state: Arc<McpBridgeState>, notify_frontend: F)
where
    F: Fn(),
{
    let req = match read_http_request(&mut stream) {
        Ok(r) => r,
        Err((code, msg)) => {
            write_json(&mut stream, code, "Bad Request", &json!({ "error": msg }), None);
            return;
        }
    };

    let origin = req.headers.get("origin").map(|s| s.as_str());
    let host = req.headers.get("host").map(|s| s.as_str()).unwrap_or("");

    // Defense-in-depth against DNS rebinding & cross-site localhost probing
    if !is_safe_local_host(host) {
        write_json(&mut stream, 403, "Forbidden", &json!({ "error": "Forbidden host header" }), None);
        return;
    }
    if let Some(org) = origin {
        if !is_safe_local_origin(org) {
            write_json(&mut stream, 403, "Forbidden", &json!({ "error": "Forbidden origin" }), None);
            return;
        }
    }

    if req.method == "OPTIONS" {
        let mut extra = vec![
            ("Access-Control-Allow-Methods", "POST, GET, DELETE, OPTIONS"),
            ("Access-Control-Allow-Headers", "Authorization, Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version"),
            ("Access-Control-Max-Age", "600"),
        ];
        if let Some(org) = origin {
            if !org.is_empty() && is_safe_local_origin(org) {
                extra.push(("Access-Control-Allow-Origin", org));
                extra.push(("Vary", "Origin"));
            }
        }
        write_http_response(&mut stream, 204, "No Content", &[], &extra);
        return;
    }

    if req.path == "/health" && req.method == "GET" {
        write_json(
            &mut stream,
            200,
            "OK",
            &json!({
                "ok": true,
                "server": "xingyuenote-mcp",
                "version": env!("CARGO_PKG_VERSION"),
                "protocolVersion": MCP_PROTOCOL_VERSION,
                "allowWrite": state.is_allow_write()
            }),
            origin,
        );
        return;
    }

    if req.path != "/mcp" {
        write_json(&mut stream, 404, "Not Found", &json!({ "error": "Use /mcp endpoint" }), origin);
        return;
    }

    // Require Bearer token for all /mcp traffic
    let Some(token) = extract_bearer_token(&req.headers) else {
        write_json(
            &mut stream,
            401,
            "Unauthorized",
            &jsonrpc_error(Value::Null, -32001, "Missing Authorization: Bearer <token> header"),
            origin,
        );
        return;
    };
    if !state.verify_token(token) {
        write_json(
            &mut stream,
            401,
            "Unauthorized",
            &jsonrpc_error(Value::Null, -32001, "Invalid MCP Bearer token"),
            origin,
        );
        return;
    }

    if let Ok(mut guard) = state.last_request_at.lock() {
        *guard = Some(now_millis());
    }

    if req.method == "DELETE" {
        write_http_response(&mut stream, 204, "No Content", &[], &[]);
        return;
    }

    if req.method == "GET" {
        write_http_response(
            &mut stream,
            405,
            "Method Not Allowed",
            b"Use POST /mcp for JSON-RPC requests",
            &[("Allow", "POST, DELETE, OPTIONS"), ("Content-Type", "text/plain; charset=utf-8")],
        );
        return;
    }

    if req.method != "POST" {
        write_http_response(&mut stream, 405, "Method Not Allowed", &[], &[("Allow", "POST, DELETE, OPTIONS")]);
        return;
    }

    let parsed: Value = match serde_json::from_slice(&req.body) {
        Ok(v) => v,
        Err(e) => {
            write_json(
                &mut stream,
                400,
                "Bad Request",
                &jsonrpc_error(Value::Null, -32700, format!("Parse error: {e}")),
                origin,
            );
            return;
        }
    };

    if let Some(batch) = parsed.as_array() {
        let mut responses = Vec::new();
        for item in batch {
            if let Some(resp) = handle_jsonrpc_message(&state, item, &notify_frontend) {
                responses.push(resp);
            }
        }
        if responses.is_empty() {
            write_http_response(&mut stream, 202, "Accepted", &[], &[]);
        } else {
            write_json(&mut stream, 200, "OK", &Value::Array(responses), origin);
        }
        return;
    }

    match handle_jsonrpc_message(&state, &parsed, &notify_frontend) {
        Some(resp) => write_json(&mut stream, 200, "OK", &resp, origin),
        None => write_http_response(&mut stream, 202, "Accepted", &[], &[]),
    }
}

pub fn start_mcp_server_thread<F>(state: Arc<McpBridgeState>, notify_frontend: F)
where
    F: Fn() + Send + Sync + 'static,
{
    if state.running.swap(true, Ordering::SeqCst) {
        return;
    }

    let notify = Arc::new(notify_frontend);
    std::thread::spawn(move || {
        let mut bound_listener: Option<(TcpListener, u16)> = None;
        for &port in MCP_PORTS {
            let addr = SocketAddr::from(([127, 0, 0, 1], port));
            if let Ok(listener) = TcpListener::bind(addr) {
                let _ = listener.set_nonblocking(true);
                bound_listener = Some((listener, port));
                break;
            }
        }

        let Some((listener, port)) = bound_listener else {
            if let Ok(mut err) = state.last_error.lock() {
                *err = Some("无法绑定本地 MCP 端口（27225-27230 均被占用）".to_string());
            }
            state.running.store(false, Ordering::SeqCst);
            return;
        };

        if let Ok(mut p) = state.port.lock() {
            *p = Some(port);
        }
        if let Ok(mut err) = state.last_error.lock() {
            *err = None;
        }

        while state.is_enabled() {
            match listener.accept() {
                Ok((stream, _peer)) => {
                    let st = Arc::clone(&state);
                    let nf = Arc::clone(&notify);
                    std::thread::spawn(move || {
                        handle_connection(stream, st, move || nf());
                    });
                }
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(60));
                }
                Err(_) => {
                    std::thread::sleep(Duration::from_millis(120));
                }
            }
        }

        if let Ok(mut p) = state.port.lock() {
            *p = None;
        }
        state.running.store(false, Ordering::SeqCst);
    });
}

/// Helper for config file path inside app data directory.
pub fn mcp_config_file_path(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join("mcp_config.json")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_local_host_and_origin_strictly() {
        assert!(is_safe_local_host("127.0.0.1:27225"));
        assert!(is_safe_local_host("localhost:27225"));
        assert!(is_safe_local_host("[::1]:27225"));
        assert!(!is_safe_local_host("evil.example.com:27225"));

        assert!(is_safe_local_origin(""));
        assert!(is_safe_local_origin("null"));
        assert!(is_safe_local_origin("http://127.0.0.1:5173"));
        assert!(is_safe_local_origin("tauri://localhost"));
        assert!(!is_safe_local_origin("https://evil.example.com"));
    }

    #[test]
    fn tools_list_and_call_enforce_read_only_guard() {
        let state = McpBridgeState::default();
        state.set_frontend_state(true, false);

        // Default is read-only: only 5 read tools exposed
        let read_only_tools = build_mcp_tools_list(false);
        assert_eq!(read_only_tools.len(), 5);
        assert!(read_only_tools.iter().all(|t| !is_write_tool(t["name"].as_str().unwrap())));

        // Calling a write tool in read-only mode fails closed with isError=true
        let call_msg = json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/call",
            "params": { "name": "rename_section", "arguments": { "sectionId": "s1", "newName": "新名" } }
        });
        let resp = handle_jsonrpc_message(&state, &call_msg, &|| {}).unwrap();
        assert_eq!(resp["result"]["isError"], true);
        assert!(resp["result"]["content"][0]["text"].as_str().unwrap().contains("仅只读模式"));

        // Enabling write exposes all 15 tools (still zero permanent-delete tools)
        let write_tools = build_mcp_tools_list(true);
        assert_eq!(write_tools.len(), 15);
        assert!(!write_tools.iter().any(|t| t["name"].as_str().unwrap().contains("permanent")));
    }

    #[test]
    fn loopback_http_enforces_bearer_auth_and_roundtrips_jsonrpc() {
        let state = Arc::new(McpBridgeState::default());
        state.set_frontend_state(true, false);
        let token = state.current_token();

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();

        let st_srv = Arc::clone(&state);
        let srv_handle = std::thread::spawn(move || {
            for _ in 0..3 {
                let (stream, _) = listener.accept().unwrap();
                let st = Arc::clone(&st_srv);
                handle_connection(stream, st, || {});
            }
        });

        let send_raw = |raw_req: &str| -> String {
            let mut client = TcpStream::connect(addr).unwrap();
            client.write_all(raw_req.as_bytes()).unwrap();
            let mut out = String::new();
            client.read_to_string(&mut out).unwrap();
            out
        };

        // 1) Missing token -> 401
        let body_init = r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26"}}"#;
        let r1 = send_raw(&format!(
            "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nContent-Length: {}\r\n\r\n{}",
            addr.port(),
            body_init.len(),
            body_init
        ));
        assert!(r1.starts_with("HTTP/1.1 401"));

        // 2) Valid Bearer token -> initialize 200
        let r2 = send_raw(&format!(
            "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer {}\r\nContent-Length: {}\r\n\r\n{}",
            addr.port(),
            token,
            body_init.len(),
            body_init
        ));
        assert!(r2.starts_with("HTTP/1.1 200"));
        assert!(r2.contains("\"name\":\"xingyuenote\""));

        // 3) Valid Bearer token -> tools/list 200
        let body_list = r#"{"jsonrpc":"2.0","id":2,"method":"tools/list"}"#;
        let r3 = send_raw(&format!(
            "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer {}\r\nContent-Length: {}\r\n\r\n{}",
            addr.port(),
            token,
            body_list.len(),
            body_list
        ));
        assert!(r3.starts_with("HTTP/1.1 200"));
        assert!(r3.contains("\"list_workspace\""));

        srv_handle.join().unwrap();
    }
}
