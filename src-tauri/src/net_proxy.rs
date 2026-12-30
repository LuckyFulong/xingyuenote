use std::collections::HashSet;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct SystemProxySnapshot {
    pub enabled: bool,
    pub server: String,
    pub bypass: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ParsedProxyUrls {
    pub all: Option<String>,
    pub http: Option<String>,
    pub https: Option<String>,
    pub proxy_hosts: Vec<String>,
}

fn ensure_proxy_scheme(raw: &str, default_scheme: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.contains("://") {
        Some(trimmed.to_string())
    } else {
        Some(format!("{default_scheme}://{trimmed}"))
    }
}

fn extract_host_lower(proxy_url: &str) -> Option<String> {
    reqwest::Url::parse(proxy_url)
        .ok()
        .and_then(|u| u.host_str().map(|h| h.trim_matches(|c| c == '[' || c == ']').to_ascii_lowercase()))
        .filter(|h| !h.is_empty())
}

/// Parses Windows Internet Settings `ProxyServer` strings such as:
/// - `127.0.0.1:7890` (Clash / Mihomo / v2rayN mixed port)
/// - `http://127.0.0.1:7890`
/// - `http=127.0.0.1:7890;https=127.0.0.1:7890`
/// - `socks=127.0.0.1:10808`
pub fn parse_windows_proxy_server(raw: &str) -> ParsedProxyUrls {
    let mut out = ParsedProxyUrls::default();
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return out;
    }

    let mut host_set: HashSet<String> = HashSet::new();
    let mut record_host = |url: &str| {
        if let Some(h) = extract_host_lower(url) {
            if host_set.insert(h.clone()) {
                out.proxy_hosts.push(h);
            }
        }
    };

    if !trimmed.contains('=') {
        if let Some(url) = ensure_proxy_scheme(trimmed, "http") {
            record_host(&url);
            out.all = Some(url);
        }
        return out;
    }

    let mut socks_fallback: Option<String> = None;
    for part in trimmed.split(';') {
        let part = part.trim();
        if part.is_empty() {
            continue;
        }
        let Some((scheme, addr)) = part.split_once('=') else {
            continue;
        };
        let key = scheme.trim().to_ascii_lowercase();
        let addr = addr.trim();
        if addr.is_empty() {
            continue;
        }
        match key.as_str() {
            "http" => {
                if let Some(url) = ensure_proxy_scheme(addr, "http") {
                    record_host(&url);
                    out.http = Some(url);
                }
            }
            "https" => {
                if let Some(url) = ensure_proxy_scheme(addr, "http") {
                    record_host(&url);
                    out.https = Some(url);
                }
            }
            "socks" | "socks5" => {
                if let Some(url) = ensure_proxy_scheme(addr, "socks5h") {
                    record_host(&url);
                    socks_fallback = Some(url);
                }
            }
            "socks4" => {
                if let Some(url) = ensure_proxy_scheme(addr, "socks5h") {
                    record_host(&url);
                    if socks_fallback.is_none() {
                        socks_fallback = Some(url);
                    }
                }
            }
            _ => {}
        }
    }

    if out.http.is_none() && out.https.is_none() {
        out.all = socks_fallback;
    }
    out
}

/// Converts Windows `ProxyOverride` (semicolon-delimited) into a comma-delimited `NO_PROXY` list
/// while always bypassing loopback hosts so local services (clipper, LAN sync, OAuth loopback)
/// are never routed through an external proxy.
pub fn build_no_proxy_string(bypass: &str) -> String {
    let mut entries: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut push_entry = |item: &str| {
        let clean = item.trim();
        if clean.is_empty() {
            return;
        }
        let key = clean.to_ascii_lowercase();
        if seen.insert(key) {
            entries.push(clean.to_string());
        }
    };

    push_entry("localhost");
    push_entry("127.0.0.1");
    push_entry("127.0.0.0/8");
    push_entry("::1");

    for raw in bypass.split([';', ',']) {
        let token = raw.trim();
        if token.is_empty() {
            continue;
        }
        if token.eq_ignore_ascii_case("<local>") {
            continue;
        }
        // Translate common Windows ProxyOverride IP wildcards into CIDR blocks that reqwest::NoProxy understands
        let lower = token.to_ascii_lowercase();
        if lower == "127.*" || lower == "127.0.*" || lower == "127.0.0.*" {
            push_entry("127.0.0.0/8");
        } else if lower == "10.*" {
            push_entry("10.0.0.0/8");
        } else if lower == "192.168.*" {
            push_entry("192.168.0.0/16");
        } else if lower == "172.16.*" {
            push_entry("172.16.0.0/12");
        } else if lower == "169.254.*" {
            push_entry("169.254.0.0/16");
        } else if let Some(rest) = token.strip_prefix("*.") {
            // Normalize Windows wildcard prefixes like `*.local` -> `.local`
            push_entry(&format!(".{rest}"));
        } else if !token.contains('*') {
            push_entry(token);
        }
    }

    entries.join(",")
}

#[cfg(windows)]
fn read_reg_dword(subkey: &[u16], value_name: &[u16]) -> Option<u32> {
    use windows_sys::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD};
    let mut val: u32 = 0;
    let mut size = std::mem::size_of::<u32>() as u32;
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            subkey.as_ptr(),
            value_name.as_ptr(),
            RRF_RT_REG_DWORD,
            std::ptr::null_mut(),
            (&mut val as *mut u32).cast(),
            &mut size,
        )
    };
    if status == 0 { Some(val) } else { None }
}

#[cfg(windows)]
fn read_reg_string(subkey: &[u16], value_name: &[u16]) -> Option<String> {
    use windows_sys::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_SZ};
    let mut size: u32 = 0;
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            subkey.as_ptr(),
            value_name.as_ptr(),
            RRF_RT_REG_SZ,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            &mut size,
        )
    };
    if status != 0 || size < 2 {
        return None;
    }
    let mut buf = vec![0u16; (size as usize / 2) + 1];
    let status2 = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            subkey.as_ptr(),
            value_name.as_ptr(),
            RRF_RT_REG_SZ,
            std::ptr::null_mut(),
            buf.as_mut_ptr().cast(),
            &mut size,
        )
    };
    if status2 != 0 {
        return None;
    }
    let nul_pos = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    Some(String::from_utf16_lossy(&buf[..nul_pos]).trim().to_string())
}

#[cfg(windows)]
fn to_wide_null(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

#[cfg(windows)]
pub fn read_system_proxy_snapshot() -> SystemProxySnapshot {
    let subkey = to_wide_null(r"Software\Microsoft\Windows\CurrentVersion\Internet Settings");
    let enable_name = to_wide_null("ProxyEnable");
    let server_name = to_wide_null("ProxyServer");
    let override_name = to_wide_null("ProxyOverride");

    let enabled = read_reg_dword(&subkey, &enable_name).unwrap_or(0) != 0;
    if !enabled {
        return SystemProxySnapshot::default();
    }
    let server = read_reg_string(&subkey, &server_name).unwrap_or_default();
    if server.is_empty() {
        return SystemProxySnapshot::default();
    }
    let bypass = read_reg_string(&subkey, &override_name).unwrap_or_default();
    SystemProxySnapshot {
        enabled: true,
        server,
        bypass,
    }
}

#[cfg(not(windows))]
pub fn read_system_proxy_snapshot() -> SystemProxySnapshot {
    SystemProxySnapshot::default()
}

pub fn current_proxy_fingerprint(snapshot: &SystemProxySnapshot) -> String {
    let env_http = std::env::var("HTTP_PROXY").or_else(|_| std::env::var("http_proxy")).unwrap_or_default();
    let env_https = std::env::var("HTTPS_PROXY").or_else(|_| std::env::var("https_proxy")).unwrap_or_default();
    let env_all = std::env::var("ALL_PROXY").or_else(|_| std::env::var("all_proxy")).unwrap_or_default();
    let env_no = std::env::var("NO_PROXY").or_else(|_| std::env::var("no_proxy")).unwrap_or_default();
    format!(
        "win:{}:{}:{}|env:{}:{}:{}:{}",
        snapshot.enabled as u8, snapshot.server, snapshot.bypass, env_http, env_https, env_all, env_no
    )
}

pub fn apply_proxy_to_builder(
    mut builder: reqwest::ClientBuilder,
    snapshot: &SystemProxySnapshot,
) -> (reqwest::ClientBuilder, HashSet<String>) {
    let mut allowed_hosts = HashSet::new();

    if snapshot.enabled && !snapshot.server.trim().is_empty() {
        let parsed = parse_windows_proxy_server(&snapshot.server);
        for h in &parsed.proxy_hosts {
            allowed_hosts.insert(h.clone());
        }
        let no_proxy_str = build_no_proxy_string(&snapshot.bypass);
        let no_proxy = reqwest::NoProxy::from_string(&no_proxy_str);

        if let Some(ref all_url) = parsed.all {
            if let Ok(p) = reqwest::Proxy::all(all_url) {
                builder = builder.proxy(p.no_proxy(no_proxy.clone()));
            }
        } else {
            if let Some(ref http_url) = parsed.http {
                if let Ok(p) = reqwest::Proxy::http(http_url) {
                    builder = builder.proxy(p.no_proxy(no_proxy.clone()));
                }
            }
            if let Some(ref https_url) = parsed.https {
                if let Ok(p) = reqwest::Proxy::https(https_url) {
                    builder = builder.proxy(p.no_proxy(no_proxy.clone()));
                }
            }
        }
    } else {
        // Also collect hosts from explicit env proxies so SafeDnsResolver never blocks a local proxy host
        for key in ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"] {
            if let Ok(val) = std::env::var(key) {
                if let Some(url) = ensure_proxy_scheme(&val, "http") {
                    if let Some(h) = extract_host_lower(&url) {
                        allowed_hosts.insert(h);
                    }
                }
            }
        }
    }

    (builder, allowed_hosts)
}

/// Returns a pooled `reqwest::Client` that automatically tracks live Windows system proxy changes
/// (e.g. toggling Clash / v2rayN 7890 on or off without restarting the app).
pub fn shared_http_client(timeout_secs: u64) -> reqwest::Client {
    static CACHE: OnceLock<Mutex<Option<(String, reqwest::Client)>>> = OnceLock::new();
    let snapshot = read_system_proxy_snapshot();
    let fp = format!("{timeout_secs}|{}", current_proxy_fingerprint(&snapshot));

    let cache = CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = cache.lock() {
        if let Some((ref cached_fp, ref client)) = *guard {
            if *cached_fp == fp {
                return client.clone();
            }
        }
    }

    let base = reqwest::Client::builder()
        .timeout(Duration::from_secs(timeout_secs))
        .redirect(reqwest::redirect::Policy::none());
    let (configured, _) = apply_proxy_to_builder(base, &snapshot);
    let built = configured.build().unwrap_or_else(|_| reqwest::Client::new());

    if let Ok(mut guard) = cache.lock() {
        *guard = Some((fp, built.clone()));
    }
    built
}

/// Returns a pooled `reqwest::Client` with a custom DNS resolver factory that receives the set of
/// configured local proxy hostnames (so SSRF protection never blocks `localhost:7890`), rebuilding
/// automatically whenever the Windows system proxy configuration changes.
pub fn shared_http_client_with_dns<F, R>(timeout_secs: u64, make_resolver: F) -> Result<reqwest::Client, String>
where
    F: FnOnce(HashSet<String>) -> R,
    R: reqwest::dns::Resolve + 'static,
{
    static CACHE: OnceLock<Mutex<Option<(String, reqwest::Client)>>> = OnceLock::new();
    let snapshot = read_system_proxy_snapshot();
    let fp = format!("dns|{timeout_secs}|{}", current_proxy_fingerprint(&snapshot));

    let cache = CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = cache.lock() {
        if let Some((ref cached_fp, ref client)) = *guard {
            if *cached_fp == fp {
                return Ok(client.clone());
            }
        }
    }

    let base = reqwest::Client::builder()
        .timeout(Duration::from_secs(timeout_secs))
        .pool_max_idle_per_host(8)
        .redirect(reqwest::redirect::Policy::none());
    let (configured, allowed_proxy_hosts) = apply_proxy_to_builder(base, &snapshot);
    let built = configured
        .dns_resolver(Arc::new(make_resolver(allowed_proxy_hosts)))
        .build()
        .map_err(|e| format!("初始化网络客户端失败：{e}"))?;

    if let Ok(mut guard) = cache.lock() {
        *guard = Some((fp, built.clone()));
    }
    Ok(built)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_plain_clash_7890_proxy_server() {
        let parsed = parse_windows_proxy_server("127.0.0.1:7890");
        assert_eq!(parsed.all.as_deref(), Some("http://127.0.0.1:7890"));
        assert_eq!(parsed.http, None);
        assert_eq!(parsed.https, None);
        assert_eq!(parsed.proxy_hosts, vec!["127.0.0.1".to_string()]);
    }

    #[test]
    fn parses_protocol_mapped_windows_proxy_server() {
        let parsed = parse_windows_proxy_server("http=localhost:7890;https=localhost:7891");
        assert_eq!(parsed.all, None);
        assert_eq!(parsed.http.as_deref(), Some("http://localhost:7890"));
        assert_eq!(parsed.https.as_deref(), Some("http://localhost:7891"));
        assert_eq!(parsed.proxy_hosts, vec!["localhost".to_string()]);

        let socks = parse_windows_proxy_server("socks=127.0.0.1:10808");
        assert_eq!(socks.all.as_deref(), Some("socks5h://127.0.0.1:10808"));
        assert_eq!(socks.proxy_hosts, vec!["127.0.0.1".to_string()]);
    }

    #[test]
    fn converts_windows_proxy_override_to_no_proxy() {
        let np = build_no_proxy_string("localhost;127.*;10.*;192.168.*;172.16.*;*.local;<local>");
        assert!(np.contains("localhost"));
        assert!(np.contains("127.0.0.1"));
        assert!(np.contains("127.0.0.0/8"));
        assert!(np.contains("10.0.0.0/8"));
        assert!(np.contains("192.168.0.0/16"));
        assert!(np.contains("172.16.0.0/12"));
        assert!(np.contains("::1"));
        assert!(np.contains(".local"));
        assert!(!np.contains("<local>"));
        assert!(!np.contains("192.168.*"));
    }
}
