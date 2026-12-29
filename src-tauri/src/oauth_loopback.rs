use reqwest::Url;
use serde::Serialize;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};

const LOOPBACK_TIMEOUT_SECS: u64 = 300;
const LOOPBACK_POLL_MS: u64 = 30;
const MAX_REQUEST_BYTES: usize = 16 * 1024;
pub const OAUTH_LOOPBACK_EVENT: &str = "oauth-loopback-callback";

#[derive(Default)]
pub struct OAuthLoopbackState {
    generation: Arc<AtomicU64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuthLoopbackStartResult {
    pub listening: bool,
    pub redirect_uri: String,
    pub reason: Option<String>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct OAuthLoopbackCallbackPayload {
    pub callback_url: String,
    pub state: String,
}

#[derive(Debug, PartialEq, Eq)]
struct LoopbackTarget {
    port: u16,
    origin_base: String,
    is_localhost: bool,
    is_ipv6_only: bool,
}

fn parse_loopback_target(raw: &str) -> Option<LoopbackTarget> {
    let url = Url::parse(raw.trim()).ok()?;
    if !url.scheme().eq_ignore_ascii_case("http") {
        return None;
    }
    let host_raw = url.host_str()?;
    let host_lower = host_raw.trim_matches(|c| c == '[' || c == ']').to_ascii_lowercase();
    let (host_disp, is_localhost, is_ipv6_only) = match host_lower.as_str() {
        "localhost" => ("localhost", true, false),
        "127.0.0.1" => ("127.0.0.1", false, false),
        "::1" => ("[::1]", false, true),
        _ => return None,
    };
    let port = url.port_or_known_default().unwrap_or(80);
    let origin_base = if port == 80 {
        format!("http://{}", host_disp)
    } else {
        format!("http://{}:{}", host_disp, port)
    };
    Some(LoopbackTarget {
        port,
        origin_base,
        is_localhost,
        is_ipv6_only,
    })
}

fn html_escape(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

fn write_http_response(stream: &mut TcpStream, status: &str, content_type: &str, body: &str) {
    let bytes = body.as_bytes();
    let resp = format!(
        "HTTP/1.1 {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        status,
        content_type,
        bytes.len()
    );
    let _ = stream.write_all(resp.as_bytes());
    let _ = stream.write_all(bytes);
    let _ = stream.flush();
    let _ = stream.shutdown(std::net::Shutdown::Both);
}

fn build_completion_html(success: bool, title: &str, detail: &str) -> String {
    let icon_bg = if success { "#ecfdf5" } else { "#fef2f2" };
    let icon_color = if success { "#0d9488" } else { "#dc2626" };
    let icon_svg = if success {
        r#"<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>"#
    } else {
        r#"<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>"#
    };
    let script = if success {
        "<script>setTimeout(function(){window.close();},1200);</script>"
    } else {
        ""
    };
    format!(
        r#"<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>{title_esc} - 星月笔记</title>
<style>
  body {{
    margin: 0;
    min-height: 100vh;
    display: flex;
    align-items: center;
    justify-content: center;
    background: #f8fafc;
    color: #0f172a;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif;
  }}
  .card {{
    width: min(90vw, 420px);
    background: #ffffff;
    border: 1px solid #e2e8f0;
    border-radius: 14px;
    padding: 32px 28px;
    text-align: center;
    box-shadow: 0 12px 32px rgba(15, 23, 42, 0.08);
  }}
  .icon {{
    width: 56px;
    height: 56px;
    margin: 0 auto 16px;
    border-radius: 999px;
    display: flex;
    align-items: center;
    justify-content: center;
    background: {icon_bg};
    color: {icon_color};
  }}
  h1 {{
    margin: 0 0 8px;
    font-size: 18px;
    font-weight: 600;
  }}
  p {{
    margin: 0;
    font-size: 13.5px;
    line-height: 1.6;
    color: #475569;
    word-break: break-word;
  }}
</style>
</head>
<body>
  <div class="card">
    <div class="icon">{icon_svg}</div>
    <h1>{title_esc}</h1>
    <p>{detail_esc}</p>
  </div>
  {script}
</body>
</html>"#,
        title_esc = html_escape(title),
        detail_esc = html_escape(detail),
        icon_bg = icon_bg,
        icon_color = icon_color,
        icon_svg = icon_svg,
        script = script,
    )
}

fn read_request_head(stream: &mut TcpStream) -> Option<String> {
    let mut buf = Vec::with_capacity(2048);
    let mut chunk = [0u8; 1024];
    loop {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                buf.extend_from_slice(&chunk[..n]);
                if buf.windows(4).any(|w| w == b"\r\n\r\n") || buf.len() >= MAX_REQUEST_BYTES {
                    break;
                }
            }
            Err(_) => break,
        }
    }
    if buf.is_empty() {
        return None;
    }
    Some(String::from_utf8_lossy(&buf).into_owned())
}

fn focus_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

fn handle_incoming(
    mut stream: TcpStream,
    origin_base: &str,
    expected_state: &str,
    app: &AppHandle,
) -> bool {
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_read_timeout(Some(Duration::from_millis(800)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(800)));

    let Some(head) = read_request_head(&mut stream) else {
        return false;
    };
    let Some(request_line) = head.lines().next() else {
        return false;
    };
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let req_target = parts.next().unwrap_or("");
    if !method.eq_ignore_ascii_case("GET") || req_target.is_empty() || req_target == "/favicon.ico" {
        write_http_response(&mut stream, "204 No Content", "text/plain; charset=utf-8", "");
        return false;
    }

    let full_url = if req_target.starts_with('/') {
        format!("{}{}", origin_base, req_target)
    } else {
        format!("{}/{}", origin_base, req_target)
    };
    let Ok(parsed) = Url::parse(&full_url) else {
        write_http_response(&mut stream, "204 No Content", "text/plain; charset=utf-8", "");
        return false;
    };

    let mut code: Option<String> = None;
    let mut received_state = String::new();
    let mut error: Option<String> = None;
    let mut error_description: Option<String> = None;
    for (k, v) in parsed.query_pairs() {
        match k.as_ref() {
            "code" => code = Some(v.into_owned()),
            "state" => received_state = v.into_owned(),
            "error" => error = Some(v.into_owned()),
            "error_description" => error_description = Some(v.into_owned()),
            _ => {}
        }
    }

    if code.is_none() && error.is_none() {
        write_http_response(&mut stream, "204 No Content", "text/plain; charset=utf-8", "");
        return false;
    }

    if !expected_state.is_empty() && received_state != expected_state {
        let html = build_completion_html(
            false,
            "授权校验失败",
            "授权校验失败（state 不匹配），请返回星月笔记重新发起登录。",
        );
        write_http_response(
            &mut stream,
            "400 Bad Request",
            "text/html; charset=utf-8",
            &html,
        );
        return false;
    }

    let html = if let Some(ref err_code) = error {
        let msg = error_description.as_deref().unwrap_or(err_code.as_str());
        build_completion_html(false, "微软账号授权未完成", msg)
    } else {
        build_completion_html(
            true,
            "授权成功，正在返回星月笔记",
            "此标签页将自动关闭，您也可以直接关闭它。",
        )
    };

    write_http_response(&mut stream, "200 OK", "text/html; charset=utf-8", &html);
    let _ = app.emit(
        OAUTH_LOOPBACK_EVENT,
        OAuthLoopbackCallbackPayload {
            callback_url: full_url,
            state: received_state,
        },
    );
    focus_main_window(app);
    true
}

#[tauri::command]
pub async fn start_oauth_loopback(
    app: AppHandle,
    state: State<'_, OAuthLoopbackState>,
    redirect_uri: String,
    expected_state: String,
) -> Result<OAuthLoopbackStartResult, String> {
    let Some(target) = parse_loopback_target(&redirect_uri) else {
        return Ok(OAuthLoopbackStartResult {
            listening: false,
            redirect_uri,
            reason: Some("非本地 HTTP 回调地址".to_string()),
        });
    };

    let prev_gen = state.generation.fetch_add(1, Ordering::SeqCst);
    let my_gen = prev_gen + 1;
    if prev_gen > 0 {
        std::thread::sleep(Duration::from_millis(90));
    }

    let mut listeners: Vec<TcpListener> = Vec::new();
    if !target.is_ipv6_only {
        if let Ok(l) = TcpListener::bind(("127.0.0.1", target.port)) {
            if l.set_nonblocking(true).is_ok() {
                listeners.push(l);
            }
        }
    }
    if target.is_localhost || target.is_ipv6_only {
        if let Ok(l) = TcpListener::bind(("::1", target.port)) {
            if l.set_nonblocking(true).is_ok() {
                listeners.push(l);
            }
        }
    }

    if listeners.is_empty() {
        return Ok(OAuthLoopbackStartResult {
            listening: false,
            redirect_uri,
            reason: Some(format!(
                "本地端口 {} 已被其他程序占用，请使用手动粘贴回调链接完成授权",
                target.port
            )),
        });
    }

    let gen_ref = Arc::clone(&state.generation);
    let origin_base = target.origin_base;
    std::thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(LOOPBACK_TIMEOUT_SECS);
        while Instant::now() < deadline && gen_ref.load(Ordering::SeqCst) == my_gen {
            for listener in &listeners {
                if let Ok((stream, _)) = listener.accept() {
                    if handle_incoming(stream, &origin_base, &expected_state, &app) {
                        return;
                    }
                }
            }
            std::thread::sleep(Duration::from_millis(LOOPBACK_POLL_MS));
        }
    });

    Ok(OAuthLoopbackStartResult {
        listening: true,
        redirect_uri,
        reason: None,
    })
}

#[tauri::command]
pub fn cancel_oauth_loopback(state: State<'_, OAuthLoopbackState>) {
    state.generation.fetch_add(1, Ordering::SeqCst);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_loopback_targets_correctly() {
        assert_eq!(
            parse_loopback_target("http://localhost/"),
            Some(LoopbackTarget {
                port: 80,
                origin_base: "http://localhost".to_string(),
                is_localhost: true,
                is_ipv6_only: false,
            })
        );
        assert_eq!(
            parse_loopback_target("http://127.0.0.1:5173/cb"),
            Some(LoopbackTarget {
                port: 5173,
                origin_base: "http://127.0.0.1:5173".to_string(),
                is_localhost: false,
                is_ipv6_only: false,
            })
        );
        assert!(parse_loopback_target("https://example.com/").is_none());
        assert!(parse_loopback_target("xingyuenote://oauth/callback").is_none());
    }

    #[test]
    fn escapes_html_special_characters() {
        assert_eq!(html_escape("<script>&\""), "&lt;script&gt;&amp;&quot;");
    }
}
