use serde::{Deserialize, Serialize};
use std::collections::hash_map::RandomState;
use std::fs;
use std::hash::{BuildHasher, Hasher};
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream, UdpSocket};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};

use crate::vault;

pub const LAN_SYNC_PORTS: &[u16] = &[27134, 27135, 27136, 27137, 27138, 27139];
pub const DEFAULT_IDLE_TIMEOUT_SECS: u64 = 180;
pub const DEFAULT_PAIRING_WINDOW_SECS: u64 = 120;
const MAX_HEADER_BYTES: usize = 32 * 1024;
const MAX_TEXT_BODY_BYTES: usize = 64 * 1024 * 1024;
const MAX_VAULT_BODY_BYTES: usize = 512 * 1024 * 1024;
const MAX_CONCURRENT_LAN_CONNECTIONS: usize = 32;
const MAX_CONCURRENT_SSE_CONNECTIONS: usize = 6;
const PAIR_MAX_FAILURES: u32 = 5;
const PAIR_LOCKOUT_SECS: u64 = 60;
const LAST_SEEN_PERSIST_INTERVAL_SECS: u64 = 30;
pub const LAN_STATUS_EVENT: &str = "mynote-lan-sync-status";
pub const LAN_UPDATED_EVENT: &str = "mynote-lan-sync-updated";

static ENTROPY_COUNTER: AtomicU64 = AtomicU64::new(1);

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(windows)]
fn os_random_bytes(buf: &mut [u8]) -> bool {
    const BCRYPT_USE_SYSTEM_PREFERRED_RNG: u32 = 0x0000_0002;
    #[link(name = "bcrypt")]
    extern "system" {
        fn BCryptGenRandom(
            h_algorithm: *mut core::ffi::c_void,
            pb_buffer: *mut u8,
            cb_buffer: u32,
            dw_flags: u32,
        ) -> i32;
    }
    let Ok(len) = u32::try_from(buf.len()) else {
        return false;
    };
    unsafe {
        BCryptGenRandom(
            core::ptr::null_mut(),
            buf.as_mut_ptr(),
            len,
            BCRYPT_USE_SYSTEM_PREFERRED_RNG,
        ) == 0
    }
}

#[cfg(unix)]
fn os_random_bytes(buf: &mut [u8]) -> bool {
    fs::File::open("/dev/urandom")
        .and_then(|mut f| f.read_exact(buf))
        .is_ok()
}

#[cfg(not(any(windows, unix)))]
fn os_random_bytes(_buf: &mut [u8]) -> bool {
    false
}

fn random_u64() -> u64 {
    let mut bytes = [0u8; 8];
    if os_random_bytes(&mut bytes) {
        return u64::from_le_bytes(bytes);
    }
    let mut hasher = RandomState::new().build_hasher();
    let seq = ENTROPY_COUNTER.fetch_add(1, Ordering::Relaxed);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    hasher.write_u64(seq);
    hasher.write_u128(nanos);
    hasher.write_u32(std::process::id());
    hasher.finish()
}

pub fn generate_pairing_code() -> String {
    let n = random_u64() % 900_000 + 100_000;
    format!("{n:06}")
}

pub fn generate_auth_token() -> String {
    format!(
        "xy_{:016x}{:016x}{:016x}",
        random_u64(),
        random_u64(),
        random_u64()
    )
}

pub fn generate_sync_key() -> String {
    format!(
        "{:016x}{:016x}{:016x}{:016x}",
        random_u64(),
        random_u64(),
        random_u64(),
        random_u64()
    )
}

fn is_valid_sync_key(key: &str) -> bool {
    key.len() == 64 && key.bytes().all(|b| b.is_ascii_hexdigit())
}

pub fn ct_eq(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    if ab.len() != bb.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in ab.iter().zip(bb.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

pub fn detect_lan_ipv4_addresses() -> Vec<String> {
    let mut ips: Vec<String> = Vec::new();
    for target in ["8.8.8.8:80", "1.1.1.1:80", "192.168.1.1:80", "10.0.0.1:80"] {
        if let Ok(socket) = UdpSocket::bind("0.0.0.0:0") {
            if socket.connect(target).is_ok() {
                if let Ok(local) = socket.local_addr() {
                    if let std::net::IpAddr::V4(v4) = local.ip() {
                        if !v4.is_loopback() && !v4.is_unspecified() && !v4.is_link_local() {
                            let s = v4.to_string();
                            if !ips.contains(&s) {
                                ips.push(s);
                            }
                        }
                    }
                }
            }
        }
    }
    ips
}

fn default_device_name() -> String {
    std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .map(|s| s.trim().to_string())
        .ok()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "星月笔记 PC".to_string())
}

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct PairedDevice {
    pub id: String,
    pub name: String,
    pub token: String,
    pub paired_at: u64,
    pub last_seen_at: u64,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct PersistedLanConfig {
    #[serde(default)]
    keep_alive: bool,
    #[serde(default = "default_device_name")]
    device_name: String,
    #[serde(default)]
    paired_devices: Vec<PairedDevice>,
    #[serde(default)]
    sync_key: String,
}

impl Default for PersistedLanConfig {
    fn default() -> Self {
        Self {
            keep_alive: false,
            device_name: default_device_name(),
            paired_devices: Vec::new(),
            sync_key: generate_sync_key(),
        }
    }
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PairedDevicePublic {
    pub id: String,
    pub name: String,
    pub paired_at: u64,
    pub last_seen_at: u64,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LanSyncStatus {
    pub enabled: bool,
    pub running: bool,
    pub keep_alive: bool,
    pub port: Option<u16>,
    pub lan_ips: Vec<String>,
    pub primary_url: Option<String>,
    pub device_name: String,
    pub pairing_open: bool,
    pub pairing_remaining_secs: Option<u64>,
    pub pairing_code: String,
    pub sync_key: String,
    pub idle_timeout_secs: u64,
    pub remaining_secs: Option<u64>,
    pub paired_devices: Vec<PairedDevicePublic>,
    pub online_clients: usize,
    pub last_error: Option<String>,
    pub last_request_at: Option<u64>,
    pub stage_dir: String,
}

pub struct LanSyncState {
    enabled: AtomicBool,
    running: AtomicBool,
    thread_active: AtomicBool,
    keep_alive: AtomicBool,
    active_connections: AtomicUsize,
    sse_connections: AtomicUsize,
    stage_version: AtomicU64,
    stage_updated_at: AtomicU64,
    stage_signal: (Mutex<u64>, Condvar),
    pairing_open_until_secs: AtomicU64,
    last_activity_secs: AtomicU64,
    last_request_at: AtomicU64,
    last_seen_persisted_secs: AtomicU64,
    port: Mutex<Option<u16>>,
    pairing_code: Mutex<String>,
    sync_key: Mutex<String>,
    pair_fail_state: Mutex<(u32, u64)>,
    device_name: Mutex<String>,
    paired_devices: Mutex<Vec<PairedDevice>>,
    last_error: Mutex<Option<String>>,
    config_path: Mutex<Option<PathBuf>>,
    stage_dir: Mutex<Option<PathBuf>>,
}

impl Default for LanSyncState {
    fn default() -> Self {
        Self {
            enabled: AtomicBool::new(false),
            running: AtomicBool::new(false),
            thread_active: AtomicBool::new(false),
            keep_alive: AtomicBool::new(false),
            active_connections: AtomicUsize::new(0),
            sse_connections: AtomicUsize::new(0),
            stage_version: AtomicU64::new(1),
            stage_updated_at: AtomicU64::new(0),
            stage_signal: (Mutex::new(1), Condvar::new()),
            pairing_open_until_secs: AtomicU64::new(0),
            last_activity_secs: AtomicU64::new(0),
            last_request_at: AtomicU64::new(0),
            last_seen_persisted_secs: AtomicU64::new(0),
            port: Mutex::new(None),
            pairing_code: Mutex::new(generate_pairing_code()),
            sync_key: Mutex::new(generate_sync_key()),
            pair_fail_state: Mutex::new((0, 0)),
            device_name: Mutex::new(default_device_name()),
            paired_devices: Mutex::new(Vec::new()),
            last_error: Mutex::new(None),
            config_path: Mutex::new(None),
            stage_dir: Mutex::new(None),
        }
    }
}

impl LanSyncState {
    pub fn init_paths(&self, app: &AppHandle) -> Result<(PathBuf, PathBuf), String> {
        let base = app
            .path()
            .app_local_data_dir()
            .map_err(|e| format!("无法获取应用本地数据目录：{e}"))?;
        fs::create_dir_all(&base).map_err(|e| format!("无法创建应用配置目录：{e}"))?;
        let cfg_path = base.join("lan-sync-config.json");
        let stage = base.join("lan-sync-stage");
        fs::create_dir_all(&stage).map_err(|e| format!("无法创建局域网同步暂存目录：{e}"))?;

        let mut need_load = false;
        if let Ok(mut guard) = self.config_path.lock() {
            if guard.is_none() {
                *guard = Some(cfg_path.clone());
                need_load = true;
            }
        }
        if let Ok(mut guard) = self.stage_dir.lock() {
            if guard.is_none() {
                *guard = Some(stage.clone());
            }
        }
        if need_load {
            self.load_persisted(&cfg_path);
        }
        Ok((cfg_path, stage))
    }

    fn load_persisted(&self, path: &Path) {
        let Ok(raw) = fs::read_to_string(path) else {
            self.save_persisted();
            return;
        };
        let Ok(cfg) = serde_json::from_str::<PersistedLanConfig>(&raw) else {
            return;
        };
        self.keep_alive.store(cfg.keep_alive, Ordering::SeqCst);
        if !cfg.device_name.trim().is_empty() {
            if let Ok(mut name) = self.device_name.lock() {
                *name = cfg.device_name;
            }
        }
        if let Ok(mut list) = self.paired_devices.lock() {
            *list = cfg.paired_devices;
        }
        let trimmed_key = cfg.sync_key.trim();
        if is_valid_sync_key(trimmed_key) {
            if let Ok(mut k) = self.sync_key.lock() {
                *k = trimmed_key.to_ascii_lowercase();
            }
        } else {
            self.save_persisted();
        }
    }

    fn save_persisted(&self) {
        let path = match self.config_path.lock() {
            Ok(g) => g.clone(),
            Err(_) => return,
        };
        let Some(path) = path else {
            return;
        };
        let cfg = PersistedLanConfig {
            keep_alive: self.keep_alive.load(Ordering::SeqCst),
            device_name: self
                .device_name
                .lock()
                .map(|g| g.clone())
                .unwrap_or_else(|_| default_device_name()),
            paired_devices: self
                .paired_devices
                .lock()
                .map(|g| g.clone())
                .unwrap_or_default(),
            sync_key: self
                .sync_key
                .lock()
                .map(|g| g.clone())
                .unwrap_or_else(|_| generate_sync_key()),
        };
        if let Ok(json) = serde_json::to_string_pretty(&cfg) {
            let tmp = path.with_extension("json.tmp");
            if fs::write(&tmp, json.as_bytes()).is_ok() {
                let _ = fs::rename(&tmp, &path);
            }
        }
    }

    pub fn is_keep_alive(&self) -> bool {
        self.keep_alive.load(Ordering::SeqCst)
    }

    pub fn set_keep_alive(&self, keep: bool) {
        self.keep_alive.store(keep, Ordering::SeqCst);
        if !keep && self.enabled.load(Ordering::SeqCst) {
            self.touch_activity();
        }
        self.save_persisted();
    }

    pub fn touch_activity(&self) {
        self.last_activity_secs.store(now_secs(), Ordering::SeqCst);
    }

    fn record_request(&self) {
        let ts = now_millis();
        self.last_request_at.store(ts, Ordering::SeqCst);
        self.touch_activity();
    }

    pub fn stage_head(&self) -> (u64, u64) {
        (
            self.stage_version.load(Ordering::SeqCst),
            self.stage_updated_at.load(Ordering::SeqCst),
        )
    }

    pub fn bump_stage_version(&self) -> u64 {
        let next = self.stage_version.fetch_add(1, Ordering::SeqCst) + 1;
        self.stage_updated_at.store(now_millis(), Ordering::SeqCst);
        self.touch_activity();
        let (lock, cvar) = &self.stage_signal;
        if let Ok(mut guard) = lock.lock() {
            *guard = next;
        }
        cvar.notify_all();
        next
    }

    pub fn notify_stage_waiters(&self) {
        let (lock, cvar) = &self.stage_signal;
        let _guard = lock.lock();
        cvar.notify_all();
    }

    pub fn wait_for_stage_change(&self, since: u64, timeout: Duration) -> (u64, u64) {
        let (lock, cvar) = &self.stage_signal;
        if let Ok(guard) = lock.lock() {
            if *guard > since || !self.enabled.load(Ordering::SeqCst) {
                return self.stage_head();
            }
            let _ = cvar.wait_timeout_while(guard, timeout, |ver| {
                *ver <= since && self.enabled.load(Ordering::SeqCst)
            });
        }
        self.stage_head()
    }

    pub fn set_enabled(&self, enabled: bool) {
        self.enabled.store(enabled, Ordering::SeqCst);
        if enabled {
            self.touch_activity();
            if let Ok(mut err) = self.last_error.lock() {
                *err = None;
            }
        } else {
            self.running.store(false, Ordering::SeqCst);
            self.pairing_open_until_secs.store(0, Ordering::SeqCst);
            if let Ok(mut port) = self.port.lock() {
                *port = None;
            }
            self.notify_stage_waiters();
        }
    }

    pub fn is_pairing_open(&self) -> bool {
        self.pairing_open_until_secs.load(Ordering::SeqCst) > now_secs()
    }

    pub fn set_pairing_open(&self, open: bool, duration_secs: Option<u64>) {
        if open {
            let window = duration_secs
                .unwrap_or(DEFAULT_PAIRING_WINDOW_SECS)
                .clamp(30, 600);
            self.regenerate_pairing_code();
            if let Ok(mut guard) = self.pair_fail_state.lock() {
                *guard = (0, 0);
            }
            self.pairing_open_until_secs
                .store(now_secs() + window, Ordering::SeqCst);
            self.touch_activity();
        } else {
            self.pairing_open_until_secs.store(0, Ordering::SeqCst);
            self.regenerate_pairing_code();
        }
    }

    pub fn regenerate_pairing_code(&self) -> String {
        let code = generate_pairing_code();
        if let Ok(mut guard) = self.pairing_code.lock() {
            *guard = code.clone();
        }
        code
    }

    pub fn remove_paired_device(&self, device_id: &str) -> bool {
        let target = device_id.trim();
        if target.is_empty() {
            return false;
        }
        let removed = if let Ok(mut list) = self.paired_devices.lock() {
            let before = list.len();
            list.retain(|d| d.id != target);
            list.len() != before
        } else {
            false
        };
        if removed {
            self.save_persisted();
        }
        removed
    }

    pub fn clear_paired_devices(&self) {
        if let Ok(mut list) = self.paired_devices.lock() {
            list.clear();
        }
        self.save_persisted();
    }

    fn verify_bearer_token(&self, token: &str) -> bool {
        let trimmed = token.trim();
        if trimmed.is_empty() {
            return false;
        }
        let mut matched = false;
        let ts = now_millis();
        if let Ok(mut list) = self.paired_devices.lock() {
            for dev in list.iter_mut() {
                if ct_eq(&dev.token, trimmed) {
                    dev.last_seen_at = ts;
                    matched = true;
                    break;
                }
            }
        }
        if matched {
            let now = now_secs();
            let last = self.last_seen_persisted_secs.load(Ordering::Relaxed);
            if now.saturating_sub(last) >= LAST_SEEN_PERSIST_INTERVAL_SECS {
                self.last_seen_persisted_secs.store(now, Ordering::Relaxed);
                self.save_persisted();
            }
        }
        matched
    }

    fn pair_device(&self, code: &str, name: &str) -> Result<PairedDevice, String> {
        let now = now_secs();
        if !self.is_pairing_open() {
            return Err("电脑端未开启配对通道，请先在电脑上点击“添加新设备”".to_string());
        }
        if let Ok(guard) = self.pair_fail_state.lock() {
            let (_, lockout_until) = *guard;
            if now < lockout_until {
                let wait = lockout_until - now;
                return Err(format!("配对失败次数过多，请 {wait} 秒后重试"));
            }
        }
        let expected = self
            .pairing_code
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        if expected.is_empty() || !ct_eq(code.trim(), &expected) {
            if let Ok(mut guard) = self.pair_fail_state.lock() {
                guard.0 += 1;
                if guard.0 >= PAIR_MAX_FAILURES {
                    guard.0 = 0;
                    guard.1 = now + PAIR_LOCKOUT_SECS;
                    return Err(format!("配对码连续输错 {PAIR_MAX_FAILURES} 次，已暂时锁定 {PAIR_LOCKOUT_SECS} 秒"));
                }
                let left = PAIR_MAX_FAILURES - guard.0;
                return Err(format!("配对码不正确，请核对电脑端显示的 6 位配对码（还可尝试 {left} 次）"));
            }
            return Err("配对码不正确，请核对电脑端显示的 6 位配对码".to_string());
        }
        if let Ok(mut guard) = self.pair_fail_state.lock() {
            *guard = (0, 0);
        }
        // Close pairing channel and rotate pairing code immediately after a successful bind.
        self.pairing_open_until_secs.store(0, Ordering::SeqCst);
        if let Ok(mut pc) = self.pairing_code.lock() {
            *pc = generate_pairing_code();
        }
        let ts = now_millis();
        let clean_name = {
            let t = name.trim();
            if t.is_empty() {
                "Android 设备".to_string()
            } else {
                t.chars().take(48).collect()
            }
        };
        let dev = PairedDevice {
            id: format!("dev-{:08x}", random_u64() & 0xffff_ffff),
            name: clean_name,
            token: generate_auth_token(),
            paired_at: ts,
            last_seen_at: ts,
        };
        if let Ok(mut list) = self.paired_devices.lock() {
            list.push(dev.clone());
            if list.len() > 20 {
                let drop_count = list.len() - 20;
                list.drain(0..drop_count);
            }
        }
        self.save_persisted();
        Ok(dev)
    }

    pub fn stage_dir_string(&self) -> String {
        self.stage_dir
            .lock()
            .ok()
            .and_then(|g| g.as_ref().map(|p| p.to_string_lossy().to_string()))
            .unwrap_or_default()
    }

    pub fn status(&self) -> LanSyncStatus {
        let enabled = self.enabled.load(Ordering::SeqCst);
        let running = self.running.load(Ordering::SeqCst);
        let keep_alive = self.keep_alive.load(Ordering::SeqCst);
        let port = self.port.lock().ok().and_then(|g| *g);
        let lan_ips = detect_lan_ipv4_addresses();
        let primary_url = port.and_then(|p| lan_ips.first().map(|ip| format!("http://{ip}:{p}")));
        let now = now_secs();
        let remaining_secs = if enabled && !keep_alive {
            let last = self.last_activity_secs.load(Ordering::SeqCst);
            let elapsed = now.saturating_sub(last);
            Some(DEFAULT_IDLE_TIMEOUT_SECS.saturating_sub(elapsed))
        } else {
            None
        };
        let pairing_until = self.pairing_open_until_secs.load(Ordering::SeqCst);
        let pairing_open = running && pairing_until > now;
        let pairing_remaining_secs = if pairing_open {
            Some(pairing_until.saturating_sub(now))
        } else {
            None
        };
        let paired_devices: Vec<PairedDevicePublic> = self
            .paired_devices
            .lock()
            .map(|list| {
                list.iter()
                    .map(|d| PairedDevicePublic {
                        id: d.id.clone(),
                        name: d.name.clone(),
                        paired_at: d.paired_at,
                        last_seen_at: d.last_seen_at,
                    })
                    .collect()
            })
            .unwrap_or_default();
        let last_req = self.last_request_at.load(Ordering::SeqCst);
        LanSyncStatus {
            enabled,
            running,
            keep_alive,
            port,
            lan_ips,
            primary_url,
            device_name: self
                .device_name
                .lock()
                .map(|g| g.clone())
                .unwrap_or_else(|_| default_device_name()),
            pairing_open,
            pairing_remaining_secs,
            pairing_code: if pairing_open {
                self.pairing_code
                    .lock()
                    .map(|g| g.clone())
                    .unwrap_or_default()
            } else {
                String::new()
            },
            sync_key: self
                .sync_key
                .lock()
                .map(|g| g.clone())
                .unwrap_or_default(),
            idle_timeout_secs: DEFAULT_IDLE_TIMEOUT_SECS,
            remaining_secs,
            online_clients: {
                let active = self.sse_connections.load(Ordering::SeqCst);
                if active > 0 {
                    active
                } else if last_req > 0
                    && now_millis().saturating_sub(last_req) <= 8_000
                    && !paired_devices.is_empty()
                {
                    1
                } else {
                    0
                }
            },
            paired_devices,
            last_error: self.last_error.lock().ok().and_then(|g| g.clone()),
            last_request_at: if last_req > 0 { Some(last_req) } else { None },
            stage_dir: self.stage_dir_string(),
        }
    }
}

pub fn validate_rel_path(rel_path: &str) -> Result<PathBuf, String> {
    let trimmed = rel_path.trim().trim_start_matches('/').trim_start_matches('\\');
    if trimmed.is_empty() {
        return Err("同步相对路径不能为空".to_string());
    }
    let mut out = PathBuf::new();
    for part in trimmed.split(|c| c == '/' || c == '\\') {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." || part.contains(':') || part.contains('\0') {
            return Err("同步路径包含非法字符".to_string());
        }
        out.push(part);
    }
    if out.as_os_str().is_empty() {
        return Err("同步相对路径无效".to_string());
    }
    for comp in out.components() {
        if !matches!(comp, Component::Normal(_)) {
            return Err("同步相对路径不能越出根目录".to_string());
        }
    }
    Ok(out)
}

fn metadata_etag(meta: &fs::Metadata) -> String {
    let size = meta.len();
    let mtime_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    format!("fs-{mtime_ms}-{size}")
}

#[cfg(windows)]
fn atomic_replace_file_once(src: &Path, dst: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;

    const MOVEFILE_REPLACE_EXISTING: u32 = 0x1;
    const MOVEFILE_WRITE_THROUGH: u32 = 0x8;

    #[link(name = "kernel32")]
    extern "system" {
        fn MoveFileExW(
            lp_existing_file_name: *const u16,
            lp_new_file_name: *const u16,
            dw_flags: u32,
        ) -> i32;
    }

    let src_w: Vec<u16> = src.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    let dst_w: Vec<u16> = dst.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    let ok = unsafe {
        MoveFileExW(
            src_w.as_ptr(),
            dst_w.as_ptr(),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    };
    if ok != 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error())
    }
}

#[cfg(not(windows))]
fn atomic_replace_file_once(src: &Path, dst: &Path) -> std::io::Result<()> {
    fs::rename(src, dst)
}

fn atomic_replace_file_with_retry(src: &Path, dst: &Path) -> std::io::Result<()> {
    let delays_ms = [25u64, 50, 75, 100, 125, 150];
    let mut last_err = None;
    for delay in delays_ms {
        match atomic_replace_file_once(src, dst) {
            Ok(()) => return Ok(()),
            Err(err) => {
                last_err = Some(err);
                std::thread::sleep(Duration::from_millis(delay));
            }
        }
    }
    atomic_replace_file_once(src, dst).or_else(|err| Err(last_err.unwrap_or(err)))
}

fn atomic_write_bytes(target: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("无法创建目录：{e}"))?;
    }
    let file_name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("tmp");
    let seq = ENTROPY_COUNTER.fetch_add(1, Ordering::Relaxed);
    let tmp = target.with_file_name(format!(".{file_name}.{}.{seq}.tmp", now_millis()));
    fs::write(&tmp, bytes).map_err(|e| format!("写入临时文件失败：{e}"))?;
    atomic_replace_file_with_retry(&tmp, target).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("原子替换文件失败：{e}")
    })
}

fn emit_status(app: &AppHandle, state: &LanSyncState) {
    let _ = app.emit(LAN_STATUS_EVENT, state.status());
}

fn emit_updated(app: &AppHandle, rel_path: &str) {
    let _ = app.emit(
        LAN_UPDATED_EVENT,
        serde_json::json!({ "relPath": rel_path, "updatedAt": now_millis() }),
    );
}

fn is_loopback_host(host: &str) -> bool {
    if host == "localhost" || host == "127.0.0.1" {
        return true;
    }
    if let Some(port) = host
        .strip_prefix("localhost:")
        .or_else(|| host.strip_prefix("127.0.0.1:"))
    {
        return !port.is_empty() && port.bytes().all(|b| b.is_ascii_digit());
    }
    false
}

fn is_allowed_lan_cors_origin(origin: &str) -> bool {
    let trimmed = origin.trim();
    let Some((scheme, rest)) = trimmed.split_once("://") else {
        return false;
    };
    if rest.is_empty() || rest.contains('/') || rest.contains('?') || rest.contains('#') {
        return false;
    }
    let scheme_lower = scheme.to_ascii_lowercase();
    if !matches!(scheme_lower.as_str(), "http" | "https" | "tauri" | "capacitor") {
        return false;
    }
    let host = rest.to_ascii_lowercase();
    host == "tauri.localhost" || is_loopback_host(&host)
}

fn format_response_head(
    status: u16,
    reason: &str,
    content_type: &str,
    content_length: u64,
    origin: Option<&str>,
    extra_headers: &[(&str, &str)],
) -> String {
    let mut head = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: {content_type}\r\nContent-Length: {content_length}\r\nConnection: close\r\nAccess-Control-Allow-Methods: GET, PUT, POST, OPTIONS\r\nAccess-Control-Allow-Headers: Content-Type, Authorization, If-Match, If-None-Match\r\n"
    );
    if let Some(allowed) = origin.filter(|o| is_allowed_lan_cors_origin(o)) {
        head.push_str(&format!(
            "Access-Control-Allow-Origin: {allowed}\r\nVary: Origin\r\n"
        ));
    }
    for (k, v) in extra_headers {
        head.push_str(&format!("{k}: {v}\r\n"));
    }
    head.push_str("\r\n");
    head
}

fn send_http_response(
    stream: &mut TcpStream,
    status: u16,
    reason: &str,
    content_type: &str,
    origin: Option<&str>,
    extra_headers: &[(&str, &str)],
    body: &[u8],
) {
    let head = format_response_head(
        status,
        reason,
        content_type,
        body.len() as u64,
        origin,
        extra_headers,
    );
    let _ = stream.write_all(head.as_bytes());
    if !body.is_empty() {
        let _ = stream.write_all(body);
    }
    let _ = stream.flush();
    let _ = stream.shutdown(std::net::Shutdown::Write);
}

fn send_json(
    stream: &mut TcpStream,
    status: u16,
    reason: &str,
    origin: Option<&str>,
    value: &serde_json::Value,
    extra_headers: &[(&str, &str)],
) {
    let body = serde_json::to_vec(value).unwrap_or_else(|_| b"{}".to_vec());
    send_http_response(
        stream,
        status,
        reason,
        "application/json; charset=utf-8",
        origin,
        extra_headers,
        &body,
    );
}

struct HttpRequestHead {
    method: String,
    target: String,
    headers: Vec<(String, String)>,
    content_length: usize,
    body_prefix: Vec<u8>,
}

fn read_http_headers(stream: &mut TcpStream) -> Result<HttpRequestHead, String> {
    let mut buf: Vec<u8> = Vec::with_capacity(4096);
    let mut temp = [0u8; 8192];
    let header_end = loop {
        let n = stream.read(&mut temp).map_err(|e| format!("读取请求失败：{e}"))?;
        if n == 0 {
            return Err("连接已关闭".to_string());
        }
        buf.extend_from_slice(&temp[..n]);
        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break pos;
        }
        if buf.len() > MAX_HEADER_BYTES {
            return Err("请求头过大".to_string());
        }
    };

    let header_text = String::from_utf8_lossy(&buf[..header_end]).to_string();
    let mut lines = header_text.split("\r\n");
    let request_line = lines.next().ok_or_else(|| "缺少请求行".to_string())?;
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("").to_ascii_uppercase();
    let target = parts.next().unwrap_or("/").to_string();

    let mut headers = Vec::new();
    let mut content_length: usize = 0;
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            let key = k.trim().to_ascii_lowercase();
            let val = v.trim().to_string();
            if key == "content-length" {
                content_length = val.parse::<usize>().unwrap_or(0);
            }
            headers.push((key, val));
        }
    }

    let body_prefix = buf[(header_end + 4)..].to_vec();
    Ok(HttpRequestHead {
        method,
        target,
        headers,
        content_length,
        body_prefix,
    })
}

fn read_body_bytes(
    stream: &mut TcpStream,
    head: &HttpRequestHead,
    max_body: usize,
) -> Result<Vec<u8>, String> {
    if head.content_length > max_body {
        return Err("请求体超出安全限制".to_string());
    }
    let mut body = Vec::with_capacity(head.content_length.min(64 * 1024));
    let prefix_take = head.body_prefix.len().min(head.content_length);
    body.extend_from_slice(&head.body_prefix[..prefix_take]);

    let mut temp = [0u8; 8192];
    while body.len() < head.content_length {
        let remaining = head.content_length - body.len();
        let to_read = remaining.min(temp.len());
        let n = stream
            .read(&mut temp[..to_read])
            .map_err(|e| format!("读取请求体失败：{e}"))?;
        if n == 0 {
            break;
        }
        body.extend_from_slice(&temp[..n]);
    }
    body.truncate(head.content_length);
    Ok(body)
}

fn stream_body_to_atomic_file(
    stream: &mut TcpStream,
    head: &HttpRequestHead,
    target: &Path,
    max_body: usize,
    skip_if_exists: bool,
) -> Result<usize, String> {
    if head.content_length > max_body {
        return Err("请求体超出安全限制".to_string());
    }
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("无法创建目录：{e}"))?;
    }
    let file_name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("tmp");
    let seq = ENTROPY_COUNTER.fetch_add(1, Ordering::Relaxed);
    let tmp = target.with_file_name(format!(".{file_name}.{}.{seq}.tmp", now_millis()));
    let mut file = fs::File::create(&tmp).map_err(|e| format!("创建临时文件失败：{e}"))?;

    let mut written: usize = 0;
    let prefix_take = head.body_prefix.len().min(head.content_length);
    if prefix_take > 0 {
        if let Err(e) = file.write_all(&head.body_prefix[..prefix_take]) {
            drop(file);
            let _ = fs::remove_file(&tmp);
            return Err(format!("写入临时文件失败：{e}"));
        }
        written += prefix_take;
    }

    let mut buf = [0u8; 64 * 1024];
    while written < head.content_length {
        let to_read = (head.content_length - written).min(buf.len());
        let n = match stream.read(&mut buf[..to_read]) {
            Ok(n) => n,
            Err(e) => {
                drop(file);
                let _ = fs::remove_file(&tmp);
                return Err(format!("读取请求体失败：{e}"));
            }
        };
        if n == 0 {
            drop(file);
            let _ = fs::remove_file(&tmp);
            return Err("请求体传输不完整".to_string());
        }
        if let Err(e) = file.write_all(&buf[..n]) {
            drop(file);
            let _ = fs::remove_file(&tmp);
            return Err(format!("写入临时文件失败：{e}"));
        }
        written += n;
    }

    if let Err(e) = file.flush() {
        drop(file);
        let _ = fs::remove_file(&tmp);
        return Err(format!("刷新临时文件失败：{e}"));
    }
    drop(file);

    if skip_if_exists && target.is_file() && fs::metadata(target).map(|m| m.len() > 0).unwrap_or(false) {
        let _ = fs::remove_file(&tmp);
        return Ok(written);
    }

    match atomic_replace_file_with_retry(&tmp, target) {
        Ok(()) => Ok(written),
        Err(e) => {
            let _ = fs::remove_file(&tmp);
            if skip_if_exists && target.is_file() && fs::metadata(target).map(|m| m.len() > 0).unwrap_or(false) {
                Ok(written)
            } else {
                Err(format!("原子替换文件失败：{e}"))
            }
        }
    }
}

fn stream_file_response(
    stream: &mut TcpStream,
    target: &Path,
    content_type: &str,
    origin: Option<&str>,
    extra_headers: &[(&str, &str)],
) -> bool {
    let Ok(mut file) = fs::File::open(target) else {
        return false;
    };
    let Ok(meta) = file.metadata() else {
        return false;
    };
    let head = format_response_head(200, "OK", content_type, meta.len(), origin, extra_headers);
    if stream.write_all(head.as_bytes()).is_ok() {
        let _ = std::io::copy(&mut file, stream);
        let _ = stream.flush();
        let _ = stream.shutdown(std::net::Shutdown::Write);
    }
    true
}

fn find_header<'a>(headers: &'a [(String, String)], name: &str) -> Option<&'a str> {
    headers
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case(name))
        .map(|(_, v)| v.as_str())
}

fn bearer_from_headers(headers: &[(String, String)]) -> Option<&str> {
    let raw = find_header(headers, "authorization")?;
    let lower = raw.to_ascii_lowercase();
    if lower.starts_with("bearer ") {
        Some(raw[7..].trim())
    } else {
        None
    }
}

fn query_param<'a>(target: &'a str, key: &str) -> Option<&'a str> {
    let query = target.split_once('?')?.1;
    for pair in query.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            if k == key {
                return Some(v);
            }
        }
    }
    None
}

struct ConnectionGuard {
    state: Arc<LanSyncState>,
}

impl ConnectionGuard {
    fn try_acquire(state: Arc<LanSyncState>) -> Option<Self> {
        let mut current = state.active_connections.load(Ordering::SeqCst);
        loop {
            if current >= MAX_CONCURRENT_LAN_CONNECTIONS {
                return None;
            }
            match state.active_connections.compare_exchange_weak(
                current,
                current + 1,
                Ordering::SeqCst,
                Ordering::SeqCst,
            ) {
                Ok(_) => return Some(Self { state }),
                Err(next) => current = next,
            }
        }
    }
}

impl Drop for ConnectionGuard {
    fn drop(&mut self) {
        self.state.active_connections.fetch_sub(1, Ordering::SeqCst);
    }
}

struct SseConnectionGuard {
    state: Arc<LanSyncState>,
}

impl SseConnectionGuard {
    fn try_acquire(state: Arc<LanSyncState>) -> Option<Self> {
        let mut current = state.sse_connections.load(Ordering::SeqCst);
        loop {
            if current >= MAX_CONCURRENT_SSE_CONNECTIONS {
                return None;
            }
            match state.sse_connections.compare_exchange_weak(
                current,
                current + 1,
                Ordering::SeqCst,
                Ordering::SeqCst,
            ) {
                Ok(_) => return Some(Self { state }),
                Err(next) => current = next,
            }
        }
    }
}

impl Drop for SseConnectionGuard {
    fn drop(&mut self) {
        self.state.sse_connections.fetch_sub(1, Ordering::SeqCst);
    }
}

fn handle_client(
    mut stream: TcpStream,
    app: &AppHandle,
    state: &Arc<LanSyncState>,
    stage_dir: &Path,
    mut conn_guard: Option<ConnectionGuard>,
) {
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_nodelay(true);
    let _ = stream.set_read_timeout(Some(Duration::from_secs(30)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(30)));

    let req_head = match read_http_headers(&mut stream) {
        Ok(req) => req,
        Err(msg) => {
            send_json(
                &mut stream,
                400,
                "Bad Request",
                None,
                &serde_json::json!({ "error": msg }),
                &[],
            );
            return;
        }
    };

    let origin = find_header(&req_head.headers, "origin").map(|s| s.to_string());
    let origin_ref = origin.as_deref();
    let method = req_head.method.as_str();
    let path = req_head.target.split('?').next().unwrap_or("/");

    if method == "OPTIONS" {
        send_http_response(
            &mut stream,
            204,
            "No Content",
            "text/plain",
            origin_ref,
            &[],
            &[],
        );
        return;
    }

    if method == "GET" && path == "/api/lan/ping" {
        let port = state.port.lock().ok().and_then(|g| *g).unwrap_or(LAN_SYNC_PORTS[0]);
        let name = state
            .device_name
            .lock()
            .map(|g| g.clone())
            .unwrap_or_else(|_| default_device_name());
        send_json(
            &mut stream,
            200,
            "OK",
            origin_ref,
            &serde_json::json!({
                "app": "xingyuenote",
                "version": 1,
                "deviceName": name,
                "port": port
            }),
            &[],
        );
        return;
    }

    if method == "POST" && path == "/api/lan/pair" {
        state.record_request();
        let body = match read_body_bytes(&mut stream, &req_head, 64 * 1024) {
            Ok(b) => b,
            Err(err) => {
                send_json(
                    &mut stream,
                    413,
                    "Payload Too Large",
                    origin_ref,
                    &serde_json::json!({ "error": err }),
                    &[],
                );
                return;
            }
        };
        let parsed: serde_json::Value = match serde_json::from_slice(&body) {
            Ok(v) => v,
            Err(_) => {
                send_json(
                    &mut stream,
                    400,
                    "Bad Request",
                    origin_ref,
                    &serde_json::json!({ "error": "无效的配对请求" }),
                    &[],
                );
                return;
            }
        };
        let code = parsed.get("code").and_then(|v| v.as_str()).unwrap_or("");
        let name = parsed.get("deviceName").and_then(|v| v.as_str()).unwrap_or("Android 设备");
        match state.pair_device(code, name) {
            Ok(dev) => {
                emit_status(app, state);
                let host_name = state
                    .device_name
                    .lock()
                    .map(|g| g.clone())
                    .unwrap_or_else(|_| default_device_name());
                send_json(
                    &mut stream,
                    200,
                    "OK",
                    origin_ref,
                    &serde_json::json!({
                        "ok": true,
                        "token": dev.token,
                        "deviceId": dev.id,
                        "hostName": host_name
                    }),
                    &[],
                );
            }
            Err(err) => {
                let (status, reason) = if err.contains("未开启配对通道") {
                    (403, "Forbidden")
                } else if err.contains("锁定") || err.contains("失败次数过多") {
                    (429, "Too Many Requests")
                } else {
                    (401, "Unauthorized")
                };
                send_json(
                    &mut stream,
                    status,
                    reason,
                    origin_ref,
                    &serde_json::json!({ "error": err }),
                    &[],
                );
            }
        }
        return;
    }

    // All remaining endpoints require Bearer auth token (or ?token= for SSE/head)
    let query_token = if path == "/api/lan/events" || path == "/api/lan/head" {
        query_param(&req_head.target, "token")
    } else {
        None
    };
    let Some(token) = bearer_from_headers(&req_head.headers).or(query_token) else {
        send_json(
            &mut stream,
            401,
            "Unauthorized",
            origin_ref,
            &serde_json::json!({ "error": "未授权：请先在电脑端配对" }),
            &[],
        );
        return;
    };
    if !state.verify_bearer_token(token) {
        send_json(
            &mut stream,
            401,
            "Unauthorized",
            origin_ref,
            &serde_json::json!({ "error": "配对凭证已失效，请重新配对" }),
            &[],
        );
        return;
    }

    if method == "GET" && path == "/api/lan/head" {
        state.record_request();
        let since = query_param(&req_head.target, "since")
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(0);
        let wait_secs = query_param(&req_head.target, "wait")
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(0)
            .min(20);
        let (ver, updated_at) = if wait_secs > 0 && since > 0 {
            drop(conn_guard.take());
            if let Some(_sse_guard) = SseConnectionGuard::try_acquire(Arc::clone(state)) {
                state.wait_for_stage_change(since, Duration::from_secs(wait_secs))
            } else {
                state.stage_head()
            }
        } else {
            state.stage_head()
        };
        state.record_request();
        let device_name = state
            .device_name
            .lock()
            .map(|g| g.clone())
            .unwrap_or_else(|_| default_device_name());
        send_json(
            &mut stream,
            200,
            "OK",
            origin_ref,
            &serde_json::json!({
                "stageVersion": ver,
                "updatedAt": updated_at,
                "changed": ver > since,
                "deviceName": device_name
            }),
            &[],
        );
        return;
    }

    if method == "GET" && path == "/api/lan/events" {
        state.record_request();
        drop(conn_guard.take());
        let Some(_sse_guard) = SseConnectionGuard::try_acquire(Arc::clone(state)) else {
            send_json(
                &mut stream,
                503,
                "Service Unavailable",
                origin_ref,
                &serde_json::json!({ "error": "实时订阅连接数已达上限" }),
                &[],
            );
            return;
        };
        let mut sse_head = String::from(
            "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream; charset=utf-8\r\nCache-Control: no-cache\r\nConnection: keep-alive\r\n",
        );
        if let Some(allowed) = origin_ref.filter(|o| is_allowed_lan_cors_origin(o)) {
            sse_head.push_str(&format!(
                "Access-Control-Allow-Origin: {allowed}\r\nVary: Origin\r\n"
            ));
        }
        sse_head.push_str("\r\n");
        if stream.write_all(sse_head.as_bytes()).is_err() || stream.flush().is_err() {
            return;
        }
        let (mut last_ver, updated_at) = state.stage_head();
        let init_payload = format!(
            "event: head\ndata: {{\"stageVersion\":{last_ver},\"updatedAt\":{updated_at}}}\n\n"
        );
        if stream.write_all(init_payload.as_bytes()).is_err() || stream.flush().is_err() {
            return;
        }
        while state.enabled.load(Ordering::SeqCst) {
            let (ver, ts) = state.wait_for_stage_change(last_ver, Duration::from_secs(15));
            if !state.enabled.load(Ordering::SeqCst) {
                break;
            }
            if ver > last_ver {
                last_ver = ver;
                let msg = format!(
                    "event: stage-updated\ndata: {{\"stageVersion\":{ver},\"updatedAt\":{ts}}}\n\n"
                );
                if stream.write_all(msg.as_bytes()).is_err() || stream.flush().is_err() {
                    break;
                }
            } else if stream.write_all(b": keepalive\n\n").is_err() || stream.flush().is_err() {
                break;
            }
        }
        return;
    }

    state.record_request();

    if let Some(rel_raw) = path.strip_prefix("/api/lan/fs/") {
        let rel = match validate_rel_path(rel_raw) {
            Ok(p) => p,
            Err(msg) => {
                send_json(
                    &mut stream,
                    400,
                    "Bad Request",
                    origin_ref,
                    &serde_json::json!({ "error": msg }),
                    &[],
                );
                return;
            }
        };
        let target_path = stage_dir.join(&rel);
        match method {
            "GET" => {
                let etag = fs::metadata(&target_path)
                    .map(|m| metadata_etag(&m))
                    .unwrap_or_default();
                if !stream_file_response(
                    &mut stream,
                    &target_path,
                    "application/json; charset=utf-8",
                    origin_ref,
                    &[("ETag", etag.as_str())],
                ) {
                    send_json(
                        &mut stream,
                        404,
                        "Not Found",
                        origin_ref,
                        &serde_json::json!({ "error": "not found" }),
                        &[],
                    );
                }
            }
            "PUT" => {
                if req_head.content_length > MAX_TEXT_BODY_BYTES {
                    send_json(
                        &mut stream,
                        413,
                        "Payload Too Large",
                        origin_ref,
                        &serde_json::json!({ "error": "文本超出 64 MiB 限制" }),
                        &[],
                    );
                    return;
                }
                let if_none_match = find_header(&req_head.headers, "if-none-match").map(|s| s.trim());
                let if_match =
                    find_header(&req_head.headers, "if-match").map(|s| s.trim().trim_matches('"'));

                if target_path.exists() {
                    if if_none_match == Some("*") {
                        send_json(
                            &mut stream,
                            412,
                            "Precondition Failed",
                            origin_ref,
                            &serde_json::json!({ "error": "PRECONDITION_FAILED" }),
                            &[],
                        );
                        return;
                    }
                    if let Some(expected) = if_match {
                        if !expected.is_empty() && expected != "*" {
                            let current = fs::metadata(&target_path)
                                .map(|m| metadata_etag(&m))
                                .unwrap_or_default();
                            if current != expected {
                                send_json(
                                    &mut stream,
                                    412,
                                    "Precondition Failed",
                                    origin_ref,
                                    &serde_json::json!({ "error": "PRECONDITION_FAILED" }),
                                    &[],
                                );
                                return;
                            }
                        }
                    }
                } else if let Some(expected) = if_match {
                    if !expected.is_empty() && expected != "*" {
                        send_json(
                            &mut stream,
                            412,
                            "Precondition Failed",
                            origin_ref,
                            &serde_json::json!({ "error": "PRECONDITION_FAILED" }),
                            &[],
                        );
                        return;
                    }
                }

                let body = match read_body_bytes(&mut stream, &req_head, MAX_TEXT_BODY_BYTES) {
                    Ok(b) => b,
                    Err(err) => {
                        send_json(
                            &mut stream,
                            400,
                            "Bad Request",
                            origin_ref,
                            &serde_json::json!({ "error": err }),
                            &[],
                        );
                        return;
                    }
                };
                if let Err(err) = atomic_write_bytes(&target_path, &body) {
                    send_json(
                        &mut stream,
                        500,
                        "Internal Server Error",
                        origin_ref,
                        &serde_json::json!({ "error": err }),
                        &[],
                    );
                    return;
                }
                let new_etag = fs::metadata(&target_path)
                    .map(|m| metadata_etag(&m))
                    .unwrap_or_default();
                let rel_posix = rel.to_string_lossy().replace('\\', "/");
                if rel_posix == "manifest.json" {
                    state.bump_stage_version();
                    emit_updated(app, &rel_posix);
                }
                send_json(
                    &mut stream,
                    200,
                    "OK",
                    origin_ref,
                    &serde_json::json!({ "ok": true, "etag": new_etag }),
                    &[("ETag", new_etag.as_str())],
                );
            }
            _ => {
                send_json(
                    &mut stream,
                    405,
                    "Method Not Allowed",
                    origin_ref,
                    &serde_json::json!({ "error": "method not allowed" }),
                    &[],
                );
            }
        }
        return;
    }

    if let Some(rest) = path.strip_prefix("/api/lan/vault/") {
        let mut segs = rest.split('/');
        let raw_hash = segs.next().unwrap_or("");
        let raw_ext = segs.next().unwrap_or("bin");
        let hash = match vault::validate_sha256(raw_hash) {
            Ok(h) => h,
            Err(msg) => {
                send_json(
                    &mut stream,
                    400,
                    "Bad Request",
                    origin_ref,
                    &serde_json::json!({ "error": msg }),
                    &[],
                );
                return;
            }
        };
        let safe_ext = vault::sanitize_ext(raw_ext);
        let (data_root, _) = match vault::vault_data_root(app) {
            Ok(r) => r,
            Err(err) => {
                send_json(
                    &mut stream,
                    500,
                    "Internal Server Error",
                    origin_ref,
                    &serde_json::json!({ "error": err }),
                    &[],
                );
                return;
            }
        };
        let attachments_root = data_root.join("attachments");
        let bucket = attachments_root.join(&hash[0..2]);
        let target_path = bucket.join(format!("{hash}.{safe_ext}"));

        match method {
            "GET" => {
                if !stream_file_response(
                    &mut stream,
                    &target_path,
                    "application/octet-stream",
                    origin_ref,
                    &[],
                ) {
                    send_json(
                        &mut stream,
                        404,
                        "Not Found",
                        origin_ref,
                        &serde_json::json!({ "error": "vault file not found" }),
                        &[],
                    );
                }
            }
            "PUT" => {
                if req_head.content_length > MAX_VAULT_BODY_BYTES {
                    send_json(
                        &mut stream,
                        413,
                        "Payload Too Large",
                        origin_ref,
                        &serde_json::json!({ "error": "附件超出 512 MiB 安全限制" }),
                        &[],
                    );
                    return;
                }
                match stream_body_to_atomic_file(
                    &mut stream,
                    &req_head,
                    &target_path,
                    MAX_VAULT_BODY_BYTES,
                    true,
                ) {
                    Ok(bytes) => {
                        send_json(
                            &mut stream,
                            200,
                            "OK",
                            origin_ref,
                            &serde_json::json!({ "ok": true, "bytes": bytes }),
                            &[],
                        );
                    }
                    Err(err) => {
                        send_json(
                            &mut stream,
                            500,
                            "Internal Server Error",
                            origin_ref,
                            &serde_json::json!({ "error": err }),
                            &[],
                        );
                    }
                }
            }
            _ => {
                send_json(
                    &mut stream,
                    405,
                    "Method Not Allowed",
                    origin_ref,
                    &serde_json::json!({ "error": "method not allowed" }),
                    &[],
                );
            }
        }
        return;
    }

    send_json(
        &mut stream,
        404,
        "Not Found",
        origin_ref,
        &serde_json::json!({ "error": "unknown endpoint" }),
        &[],
    );
}

pub fn start_lan_sync_thread(app: AppHandle, state: Arc<LanSyncState>) {
    if state.thread_active.swap(true, Ordering::SeqCst) {
        return;
    }
    let stage_dir = match state.init_paths(&app) {
        Ok((_, stage)) => stage,
        Err(err) => {
            if let Ok(mut e) = state.last_error.lock() {
                *e = Some(err);
            }
            state.thread_active.store(false, Ordering::SeqCst);
            emit_status(&app, &state);
            return;
        }
    };

    std::thread::spawn(move || {
        let mut bound: Option<(TcpListener, u16)> = None;
        for &port in LAN_SYNC_PORTS {
            let addr = SocketAddr::from(([0, 0, 0, 0], port));
            if let Ok(listener) = TcpListener::bind(addr) {
                let _ = listener.set_nonblocking(true);
                bound = Some((listener, port));
                break;
            }
        }

        let Some((listener, port)) = bound else {
            state.running.store(false, Ordering::SeqCst);
            state.enabled.store(false, Ordering::SeqCst);
            if let Ok(mut err) = state.last_error.lock() {
                *err = Some("局域网同步端口 (27134-27139) 均已被占用".to_string());
            }
            state.thread_active.store(false, Ordering::SeqCst);
            emit_status(&app, &state);
            return;
        };

        if let Ok(mut p) = state.port.lock() {
            *p = Some(port);
        }
        state.running.store(true, Ordering::SeqCst);
        state.touch_activity();
        emit_status(&app, &state);

        let mut last_tick_secs = now_secs();
        let mut was_pairing_open = state.is_pairing_open();
        while state.enabled.load(Ordering::SeqCst) {
            let now = now_secs();
            let now_pairing_open = state.is_pairing_open();
            if was_pairing_open && !now_pairing_open {
                state.pairing_open_until_secs.store(0, Ordering::SeqCst);
                emit_status(&app, &state);
            }
            was_pairing_open = now_pairing_open;

            let keep_alive = state.keep_alive.load(Ordering::SeqCst);
            if !keep_alive {
                let last = state.last_activity_secs.load(Ordering::SeqCst);
                if now.saturating_sub(last) >= DEFAULT_IDLE_TIMEOUT_SECS {
                    state.enabled.store(false, Ordering::SeqCst);
                    break;
                }
                if now != last_tick_secs && (now % 5 == 0) {
                    last_tick_secs = now;
                    emit_status(&app, &state);
                }
            }

            match listener.accept() {
                Ok((mut stream, _)) => {
                    let Some(guard) = ConnectionGuard::try_acquire(Arc::clone(&state)) else {
                        send_json(
                            &mut stream,
                            503,
                            "Service Unavailable",
                            None,
                            &serde_json::json!({ "error": "同步服务繁忙，请稍后重试" }),
                            &[],
                        );
                        continue;
                    };
                    let app_c = app.clone();
                    let state_c = Arc::clone(&state);
                    let stage_c = stage_dir.clone();
                    std::thread::spawn(move || {
                        handle_client(stream, &app_c, &state_c, &stage_c, Some(guard));
                    });
                }
                Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(15));
                }
                Err(_) => {
                    std::thread::sleep(Duration::from_millis(200));
                }
            }
        }

        state.running.store(false, Ordering::SeqCst);
        if let Ok(mut p) = state.port.lock() {
            *p = None;
        }
        state.thread_active.store(false, Ordering::SeqCst);
        emit_status(&app, &state);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_relative_paths_strictly() {
        assert!(validate_rel_path("manifest.json").is_ok());
        assert!(validate_rel_path("pages/abc-123.json").is_ok());
        assert!(validate_rel_path("../secret.txt").is_err());
        assert!(validate_rel_path("pages/../../evil.json").is_err());
        assert!(validate_rel_path("C:/Windows/System32").is_err());
    }

    #[test]
    fn pairing_code_and_token_formats() {
        let code = generate_pairing_code();
        assert_eq!(code.len(), 6);
        assert!(code.bytes().all(|b| b.is_ascii_digit()));
        let token = generate_auth_token();
        assert!(token.starts_with("xy_"));
        assert!(ct_eq(&token, &token));
        assert!(!ct_eq(&token, "xy_wrong"));
    }

    #[test]
    fn cors_allowlist_only_permits_local_app_origins() {
        let tauri_origin = format!("{}://{}", "tauri", "localhost");
        let tauri_http = format!("{}://{}", "http", "tauri.localhost");
        let capacitor_origin = format!("{}://{}", "capacitor", "localhost");
        let dev_origin = format!("{}://{}:{}", "http", "localhost", 5173);
        let loopback_origin = format!("{}://{}:{}", "http", "127.0.0.1", 1420);
        let evil_origin = format!("{}://{}", "https", "evil.example.test");
        let lan_origin = format!("{}://{}:{}", "http", "192.168.1.99", 8080);

        assert!(is_allowed_lan_cors_origin(&tauri_origin));
        assert!(is_allowed_lan_cors_origin(&tauri_http));
        assert!(is_allowed_lan_cors_origin(&capacitor_origin));
        assert!(is_allowed_lan_cors_origin(&dev_origin));
        assert!(is_allowed_lan_cors_origin(&loopback_origin));
        assert!(!is_allowed_lan_cors_origin(&evil_origin));
        assert!(!is_allowed_lan_cors_origin(&lan_origin));
        assert!(!is_allowed_lan_cors_origin("null"));
    }

    #[test]
    fn pairing_is_closed_by_default_and_auto_closes_after_success() {
        let state = LanSyncState::default();
        let closed_code = state.pairing_code.lock().unwrap().clone();
        let closed_err = state
            .pair_device(&closed_code, "Uninvited Phone")
            .err()
            .expect("pairing should be rejected while closed");
        assert!(closed_err.contains("未开启配对通道"));

        state.set_pairing_open(true, Some(120));
        assert!(state.is_pairing_open());
        let open_code = state.pairing_code.lock().unwrap().clone();
        let paired = state
            .pair_device(&open_code, "My Phone")
            .expect("valid code should pair when open");
        assert!(paired.token.starts_with("xy_"));
        assert!(!state.is_pairing_open(), "pairing channel must auto-close on success");

        let next_code = state.pairing_code.lock().unwrap().clone();
        let second_err = state
            .pair_device(&next_code, "Second Phone")
            .err()
            .expect("second device should be rejected after auto-close");
        assert!(second_err.contains("未开启配对通道"));
    }

    #[test]
    fn atomic_write_bytes_handles_sequential_and_concurrent_overwrites() {
        let base = std::env::temp_dir().join(format!("xy-lan-atomic-{}", now_millis()));
        let target = base.join("pages").join("sample.json");
        let _ = fs::remove_dir_all(&base);
        atomic_write_bytes(&target, br#"{"v":1}"#).expect("first write");
        atomic_write_bytes(&target, br#"{"v":2}"#).expect("overwrite");
        assert_eq!(fs::read_to_string(&target).unwrap(), r#"{"v":2}"#);

        let handles: Vec<_> = (0..6)
            .map(|i| {
                let t = target.clone();
                std::thread::spawn(move || {
                    for j in 0..8 {
                        let body = format!(r#"{{"t":{i},"j":{j}}}"#);
                        atomic_write_bytes(&t, body.as_bytes()).expect("concurrent write");
                    }
                })
            })
            .collect();
        for h in handles {
            h.join().expect("thread join");
        }
        let final_text = fs::read_to_string(&target).expect("final read");
        assert!(final_text.starts_with("{\"t\":"));
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn pairing_locks_out_after_five_consecutive_failures() {
        let state = LanSyncState::default();
        state.set_pairing_open(true, Some(120));
        let valid_code = state.pairing_code.lock().unwrap().clone();
        let wrong_code = if valid_code == "000000" { "999999" } else { "000000" };
        let mut last_err = String::new();
        for _ in 0..PAIR_MAX_FAILURES {
            last_err = state
                .pair_device(wrong_code, "Bad Phone")
                .err()
                .expect("wrong code should fail");
        }
        assert!(last_err.contains("锁定"));
        let locked_err = state
            .pair_device(&valid_code, "Valid Phone")
            .err()
            .expect("should be locked out");
        assert!(locked_err.contains("失败次数过多"));
    }

    #[test]
    fn remove_paired_device_revokes_only_target_device() {
        let state = LanSyncState::default();
        state.set_pairing_open(true, Some(120));
        let code1 = state.pairing_code.lock().unwrap().clone();
        let dev1 = state.pair_device(&code1, "Phone A").expect("pair 1");

        state.set_pairing_open(true, Some(120));
        let code2 = state.pairing_code.lock().unwrap().clone();
        let dev2 = state.pair_device(&code2, "Tablet B").expect("pair 2");

        assert!(state.verify_bearer_token(&dev1.token));
        assert!(state.verify_bearer_token(&dev2.token));

        assert!(state.remove_paired_device(&dev1.id));
        assert!(!state.verify_bearer_token(&dev1.token));
        assert!(state.verify_bearer_token(&dev2.token));
        assert!(!state.remove_paired_device("nonexistent"));
    }
}
