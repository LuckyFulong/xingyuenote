use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};
use tauri_plugin_opener::OpenerExt;

pub const MAX_VAULT_FILE_BYTES: usize = 512 * 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultPutResult {
    pub path: String,
    pub size: u64,
    pub deduplicated: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultInfo {
    pub root_dir: String,
    pub data_dir: String,
    pub is_custom: bool,
    pub is_legacy_default: bool,
    pub can_migrate_to_app_dir: bool,
    pub app_dir_path: Option<String>,
    pub cloud_sync_warning: Option<String>,
    pub file_count: u64,
    pub total_bytes: u64,
}

pub fn validate_sha256(sha256: &str) -> Result<String, String> {
    let normalized = sha256.trim().to_ascii_lowercase();
    if normalized.len() != 64 || !normalized.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("无效的附件 SHA-256 哈希值".to_string());
    }
    Ok(normalized)
}

pub fn sanitize_ext(raw_ext: &str) -> String {
    let cleaned: String = raw_ext
        .trim()
        .trim_start_matches('.')
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .take(12)
        .collect::<String>()
        .to_ascii_lowercase();
    if cleaned.is_empty() {
        "bin".to_string()
    } else {
        cleaned
    }
}

fn sanitize_display_name(raw_name: &str, fallback_ext: &str) -> String {
    let trimmed = raw_name.trim();
    let mut cleaned: String = trimmed
        .chars()
        .map(|c| match c {
            '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            c if c.is_control() => '_',
            _ => c,
        })
        .collect();
    cleaned = cleaned.trim_matches('.').trim().to_string();
    if cleaned.is_empty() {
        format!("attachment.{fallback_ext}")
    } else {
        cleaned
    }
}

fn data_dir_pointer_file(app: &AppHandle) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("无法获取应用本地数据目录：{e}"))?;
    fs::create_dir_all(&base).map_err(|e| format!("无法创建应用配置目录：{e}"))?;
    Ok(base.join("data-dir.txt"))
}

pub fn vault_default_data_root(app: &AppHandle) -> Result<PathBuf, String> {
    let (root, _) = resolve_default_data_root(app)?;
    Ok(root)
}

fn legacy_default_data_root(app: &AppHandle) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("无法获取应用本地数据目录：{e}"))?;
    Ok(base.join("vault"))
}

fn is_protected_system_path(path: &Path) -> bool {
    let lower = path.to_string_lossy().to_ascii_lowercase().replace('/', "\\");
    lower.contains("\\program files\\")
        || lower.ends_with("\\program files")
        || lower.contains("\\program files (x86)\\")
        || lower.ends_with("\\program files (x86)")
        || lower.contains("\\windows\\")
}

fn normalize_path_for_prefix_match(path: &Path) -> String {
    let mut s = path
        .to_string_lossy()
        .trim()
        .replace('/', "\\")
        .to_ascii_lowercase();
    while s.len() > 3 && s.ends_with('\\') {
        s.pop();
    }
    s
}

fn is_same_or_under_dir(path: &Path, root: &Path) -> bool {
    let p = normalize_path_for_prefix_match(path);
    let r = normalize_path_for_prefix_match(root);
    if r.is_empty() {
        return false;
    }
    p == r || p.starts_with(&format!("{r}\\"))
}

/// Detects whether a local storage directory resides inside a desktop cloud-sync folder
/// (OneDrive, iCloud Drive, Dropbox, Google Drive, Nutstore, etc.). Placing an active
/// SQLite WAL database (`xingyuenote.db-shm` / `-wal`) inside a cloud-sync folder causes
/// persistent file-lock sync failures and risks multi-device database corruption.
pub fn detect_cloud_sync_provider(path: &Path) -> Option<&'static str> {
    for env_key in ["OneDrive", "OneDriveConsumer", "OneDriveCommercial"] {
        if let Ok(val) = std::env::var(env_key) {
            let trimmed = val.trim();
            if !trimmed.is_empty() && is_same_or_under_dir(path, Path::new(trimmed)) {
                return Some("OneDrive");
            }
        }
    }

    for comp in path.components() {
        let seg = comp.as_os_str().to_string_lossy();
        let lower = seg.trim().to_ascii_lowercase();
        if lower == "onedrive" || lower.starts_with("onedrive -") || lower.starts_with("onedrive_") {
            return Some("OneDrive");
        }
        if lower == "iclouddrive" || lower == "icloud drive" {
            return Some("iCloud Drive");
        }
        if lower == "dropbox" || lower.starts_with("dropbox (") {
            return Some("Dropbox");
        }
        if lower == "google drive" || lower == "my drive" || seg.trim() == "我的云端硬盘" {
            return Some("Google Drive");
        }
        if lower == "nutstore" || lower == "nutstore files" || seg.trim() == "坚果云" || seg.trim() == "我的坚果云" {
            return Some("坚果云");
        }
        if lower == "baidunetdisk" || seg.trim() == "百度网盘" {
            return Some("百度网盘");
        }
    }
    None
}

fn cloud_sync_dir_error(provider: &str) -> String {
    format!(
        "检测到目录位于 {provider} 网盘同步文件夹内。本机 SQLite 数据库（WAL 模式）放在网盘目录会导致 .db-shm 文件被长期占用无法同步，甚至引发多端覆盖损坏。请将本机数据库保存在普通本地目录，并前往「设置 → 笔记同步 → OneDrive 本地目录」绑定网盘同步路径。"
    )
}

fn dir_has_vault_data(data_root: &Path) -> bool {
    if !data_root.is_dir() {
        return false;
    }
    let att_dir = data_root.join("attachments");
    if let Ok(entries) = fs::read_dir(&att_dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_dir() {
                if let Ok(sub) = fs::read_dir(&p) {
                    if sub.flatten().any(|f| f.path().is_file()) {
                        return true;
                    }
                }
            }
        }
    }
    if let Ok(entries) = fs::read_dir(data_root) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if name != "attachments" && !name.starts_with('.') {
                return true;
            }
        }
    }
    false
}

fn is_dir_writable(dir: &Path) -> bool {
    if fs::create_dir_all(dir).is_err() {
        return false;
    }
    let probe = dir.join(format!(".xingyuenote-probe-{}.tmp", std::process::id()));
    let ok = fs::write(&probe, b"ok").is_ok();
    let _ = fs::remove_file(&probe);
    ok
}

fn app_dir_data_root() -> Option<(PathBuf, bool)> {
    let exe = std::env::current_exe().ok()?;
    let exe_dir = exe.parent()?;
    if is_protected_system_path(exe_dir) {
        return None;
    }
    let candidate = exe_dir.join("data");
    let writable = if candidate.exists() {
        is_dir_writable(&candidate)
    } else {
        is_dir_writable(exe_dir)
    };
    Some((candidate, writable))
}

fn resolve_default_data_root(app: &AppHandle) -> Result<(PathBuf, bool), String> {
    let legacy = legacy_default_data_root(app)?;
    let app_candidate = app_dir_data_root();

    if let Some((ref app_dir, writable)) = app_candidate {
        let legacy_has_data = dir_has_vault_data(&legacy);
        let app_has_data = dir_has_vault_data(app_dir);

        if legacy_has_data && !app_has_data {
            fs::create_dir_all(&legacy).map_err(|e| format!("无法创建默认数据目录：{e}"))?;
            return Ok((legacy, true));
        }
        if writable {
            fs::create_dir_all(app_dir).map_err(|e| format!("无法创建应用数据目录：{e}"))?;
            return Ok((app_dir.clone(), false));
        }
    }

    fs::create_dir_all(&legacy).map_err(|e| format!("无法创建默认数据目录：{e}"))?;
    Ok((legacy, app_candidate.as_ref().map(|(_, w)| *w).unwrap_or(false)))
}

pub fn vault_data_root(app: &AppHandle) -> Result<(PathBuf, bool), String> {
    if let Ok(pointer) = data_dir_pointer_file(app) {
        if let Ok(raw) = fs::read_to_string(&pointer) {
            let trimmed = raw.trim();
            if !trimmed.is_empty() {
                let candidate = PathBuf::from(trimmed);
                if candidate.is_absolute() {
                    fs::create_dir_all(&candidate).map_err(|e| format!("无法访问自定义数据目录：{e}"))?;
                    return Ok((candidate, true));
                }
            }
        }
    }
    let (root, _) = resolve_default_data_root(app)?;
    Ok((root, false))
}

pub fn vault_attachments_root(app: &AppHandle) -> Result<PathBuf, String> {
    let (data_root, _) = vault_data_root(app)?;
    let root = data_root.join("attachments");
    fs::create_dir_all(&root).map_err(|e| format!("无法创建附件目录：{e}"))?;
    Ok(root)
}

pub fn resolve_attachment_path(app: &AppHandle, sha256: &str, ext: &str) -> Result<PathBuf, String> {
    let hash = validate_sha256(sha256)?;
    let safe_ext = sanitize_ext(ext);
    let root = vault_attachments_root(app)?;
    let bucket = &hash[..2];
    let dir = root.join(bucket);
    fs::create_dir_all(&dir).map_err(|e| format!("无法创建附件分桶目录：{e}"))?;
    Ok(dir.join(format!("{hash}.{safe_ext}")))
}

fn find_existing_attachment_path(root: &Path, hash: &str, preferred_ext: &str) -> Option<PathBuf> {
    let bucket_dir = root.join(&hash[..2]);
    let preferred = bucket_dir.join(format!("{hash}.{preferred_ext}"));
    if preferred.is_file() {
        return Some(preferred);
    }
    let prefix = format!("{hash}.");
    let entries = fs::read_dir(&bucket_dir).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
            if name.starts_with(&prefix) {
                return Some(path);
            }
        }
    }
    None
}

pub fn base64_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    let mut i = 0;
    while i + 3 <= input.len() {
        let n = ((input[i] as u32) << 16) | ((input[i + 1] as u32) << 8) | (input[i + 2] as u32);
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        out.push(TABLE[((n >> 6) & 63) as usize] as char);
        out.push(TABLE[(n & 63) as usize] as char);
        i += 3;
    }
    let rem = input.len() - i;
    if rem == 1 {
        let n = (input[i] as u32) << 16;
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        out.push('=');
        out.push('=');
    } else if rem == 2 {
        let n = ((input[i] as u32) << 16) | ((input[i + 1] as u32) << 8);
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        out.push(TABLE[((n >> 6) & 63) as usize] as char);
        out.push('=');
    }
    out
}

pub fn base64_decode(input: &str) -> Result<Vec<u8>, String> {
    let mut vals = Vec::with_capacity(input.len());
    for b in input.bytes() {
        match b {
            b'A'..=b'Z' => vals.push(b - b'A'),
            b'a'..=b'z' => vals.push(b - b'a' + 26),
            b'0'..=b'9' => vals.push(b - b'0' + 52),
            b'+' => vals.push(62),
            b'/' => vals.push(63),
            b'=' => vals.push(255),
            b'\r' | b'\n' | b' ' | b'\t' => continue,
            _ => return Err("无效的 Base64 字符".to_string()),
        }
    }
    if vals.len() % 4 != 0 {
        return Err("无效的 Base64 长度".to_string());
    }
    let mut out = Vec::with_capacity((vals.len() / 4) * 3);
    for chunk in vals.chunks_exact(4) {
        if chunk[0] == 255 || chunk[1] == 255 {
            return Err("Base64 填充位置无效".to_string());
        }
        let b0 = (chunk[0] << 2) | (chunk[1] >> 4);
        out.push(b0);
        if chunk[2] != 255 {
            let b1 = (chunk[1] << 4) | (chunk[2] >> 2);
            out.push(b1);
            if chunk[3] != 255 {
                let b2 = (chunk[2] << 6) | chunk[3];
                out.push(b2);
            }
        } else if chunk[3] != 255 {
            return Err("Base64 填充格式无效".to_string());
        }
    }
    Ok(out)
}

#[tauri::command]
pub fn vault_put_attachment(
    app: AppHandle,
    sha256: String,
    ext: String,
    base64_data: String,
) -> Result<VaultPutResult, String> {
    let hash = validate_sha256(&sha256)?;
    let safe_ext = sanitize_ext(&ext);
    let root = vault_attachments_root(&app)?;
    if let Some(existing) = find_existing_attachment_path(&root, &hash, &safe_ext) {
        let size = fs::metadata(&existing).map(|m| m.len()).unwrap_or(0);
        return Ok(VaultPutResult {
            path: existing.to_string_lossy().to_string(),
            size,
            deduplicated: true,
        });
    }

    let bytes = base64_decode(&base64_data)?;
    if bytes.len() > MAX_VAULT_FILE_BYTES {
        return Err("附件体积超出 512 MiB 本地限制".to_string());
    }
    let target = resolve_attachment_path(&app, &hash, &safe_ext)?;
    let tmp_dir = root.join(".tmp");
    fs::create_dir_all(&tmp_dir).map_err(|e| format!("无法创建临时目录：{e}"))?;
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_file = tmp_dir.join(format!("{hash}-{stamp}.tmp"));
    fs::write(&tmp_file, &bytes).map_err(|e| format!("写入附件临时文件失败：{e}"))?;
    if target.exists() {
        let _ = fs::remove_file(&tmp_file);
    } else if let Err(err) = fs::rename(&tmp_file, &target) {
        let _ = fs::remove_file(&tmp_file);
        return Err(format!("提交附件文件失败：{err}"));
    }
    Ok(VaultPutResult {
        path: target.to_string_lossy().to_string(),
        size: bytes.len() as u64,
        deduplicated: false,
    })
}

#[tauri::command]
pub fn vault_get_attachment(
    app: AppHandle,
    sha256: String,
    ext: String,
) -> Result<Option<String>, String> {
    let hash = validate_sha256(&sha256)?;
    let safe_ext = sanitize_ext(&ext);
    let root = vault_attachments_root(&app)?;
    let Some(path) = find_existing_attachment_path(&root, &hash, &safe_ext) else {
        return Ok(None);
    };
    let bytes = fs::read(&path).map_err(|e| format!("读取本地附件失败：{e}"))?;
    Ok(Some(base64_encode(&bytes)))
}

#[tauri::command]
pub fn vault_has_attachment(app: AppHandle, sha256: String, ext: String) -> Result<bool, String> {
    let hash = validate_sha256(&sha256)?;
    let safe_ext = sanitize_ext(&ext);
    let root = vault_attachments_root(&app)?;
    Ok(find_existing_attachment_path(&root, &hash, &safe_ext).is_some())
}

#[tauri::command]
pub fn vault_delete_attachment(app: AppHandle, sha256: String, ext: String) -> Result<bool, String> {
    let hash = validate_sha256(&sha256)?;
    let safe_ext = sanitize_ext(&ext);
    let root = vault_attachments_root(&app)?;
    let Some(path) = find_existing_attachment_path(&root, &hash, &safe_ext) else {
        return Ok(false);
    };
    fs::remove_file(&path).map_err(|e| format!("删除本地附件失败：{e}"))?;
    Ok(true)
}

#[tauri::command]
pub fn vault_open_attachment(
    app: AppHandle,
    sha256: String,
    ext: String,
    display_name: String,
) -> Result<String, String> {
    let hash = validate_sha256(&sha256)?;
    let safe_ext = sanitize_ext(&ext);
    let root = vault_attachments_root(&app)?;
    let source = find_existing_attachment_path(&root, &hash, &safe_ext)
        .ok_or_else(|| "本地附件文件不存在，可能尚未从云端下载".to_string())?;

    let safe_name = sanitize_display_name(&display_name, &safe_ext);
    let open_dir = root.join(".open").join(&hash[..8]);
    fs::create_dir_all(&open_dir).map_err(|e| format!("无法创建打开目录：{e}"))?;
    let launch_path = open_dir.join(&safe_name);
    if !launch_path.exists() {
        if fs::hard_link(&source, &launch_path).is_err() {
            fs::copy(&source, &launch_path).map_err(|e| format!("准备打开附件失败：{e}"))?;
        }
    }
    let path_str = launch_path.to_string_lossy().to_string();
    let launch_ext = launch_path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("");
    let dangerous = crate::is_dangerous_local_extension(&safe_ext)
        || crate::is_dangerous_local_extension(launch_ext);
    if dangerous {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            std::process::Command::new("explorer.exe")
                .arg(format!("/select,{}", path_str))
                .creation_flags(CREATE_NO_WINDOW)
                .spawn()
                .map_err(|e| format!("无法在资源管理器中定位附件：{e}"))?;
            return Ok(path_str);
        }
        #[cfg(not(windows))]
        {
            let parent = launch_path.parent().unwrap_or(launch_path.as_path());
            app.opener()
                .open_path(parent.to_string_lossy().as_ref(), None::<&str>)
                .map_err(|e| format!("无法打开附件所在目录：{e}"))?;
            return Ok(path_str);
        }
    }
    app.opener()
        .open_path(&path_str, None::<&str>)
        .map_err(|e| format!("调用系统程序打开附件失败：{e}"))?;
    Ok(path_str)
}

#[tauri::command]
pub fn vault_get_info(app: AppHandle) -> Result<VaultInfo, String> {
    let (data_root, is_custom) = vault_data_root(&app)?;
    let root = data_root.join("attachments");
    let _ = fs::create_dir_all(&root);
    let mut file_count = 0u64;
    let mut total_bytes = 0u64;
    if let Ok(entries) = fs::read_dir(&root) {
        for entry in entries.flatten() {
            let path = entry.path();
            let name = entry.file_name();
            if name.to_string_lossy().starts_with('.') {
                continue;
            }
            if path.is_dir() {
                if let Ok(sub_entries) = fs::read_dir(&path) {
                    for sub in sub_entries.flatten() {
                        if let Ok(meta) = sub.metadata() {
                            if meta.is_file() {
                                file_count += 1;
                                total_bytes += meta.len();
                            }
                        }
                    }
                }
            }
        }
    }
    let legacy = legacy_default_data_root(&app).ok();
    let app_candidate = app_dir_data_root();
    let is_legacy_default = !is_custom
        && legacy
            .as_ref()
            .map(|p| p == &data_root)
            .unwrap_or(false);
    let can_migrate_to_app_dir = is_legacy_default
        && app_candidate
            .as_ref()
            .map(|(_, writable)| *writable)
            .unwrap_or(false);
    let app_dir_path = app_candidate.map(|(p, _)| p.to_string_lossy().to_string());
    let cloud_sync_warning = detect_cloud_sync_provider(&data_root).map(cloud_sync_dir_error);

    Ok(VaultInfo {
        root_dir: root.to_string_lossy().to_string(),
        data_dir: data_root.to_string_lossy().to_string(),
        is_custom,
        is_legacy_default,
        can_migrate_to_app_dir,
        app_dir_path,
        cloud_sync_warning,
        file_count,
        total_bytes,
    })
}

fn copy_attachments_tree(from_attachments: &Path, to_attachments: &Path) -> Result<(), String> {
    if !from_attachments.is_dir() || from_attachments == to_attachments {
        return Ok(());
    }
    fs::create_dir_all(to_attachments).map_err(|e| format!("无法创建目标附件目录：{e}"))?;
    for entry in fs::read_dir(from_attachments).map_err(|e| format!("读取旧附件目录失败：{e}"))?.flatten() {
        let name = entry.file_name();
        if name.to_string_lossy().starts_with('.') {
            continue;
        }
        let src_dir = entry.path();
        if !src_dir.is_dir() {
            continue;
        }
        let dst_dir = to_attachments.join(&name);
        fs::create_dir_all(&dst_dir).map_err(|e| format!("创建附件分桶失败：{e}"))?;
        if let Ok(files) = fs::read_dir(&src_dir) {
            for f in files.flatten() {
                let src_file = f.path();
                if !src_file.is_file() {
                    continue;
                }
                let dst_file = dst_dir.join(f.file_name());
                if !dst_file.exists() {
                    let _ = fs::copy(&src_file, &dst_file);
                }
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub fn vault_set_data_dir(app: AppHandle, new_dir: Option<String>, migrate: Option<bool>) -> Result<VaultInfo, String> {
    let (old_data_root, _) = vault_data_root(&app)?;
    let pointer = data_dir_pointer_file(&app)?;

    let is_custom_target = new_dir.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty()).is_some();
    let target_root = match new_dir.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty()) {
        Some(dir_str) => {
            let candidate = PathBuf::from(dir_str);
            if !candidate.is_absolute() {
                return Err("数据保存位置必须是绝对路径".to_string());
            }
            if let Some(provider) = detect_cloud_sync_provider(&candidate) {
                return Err(cloud_sync_dir_error(provider));
            }
            fs::create_dir_all(&candidate).map_err(|e| format!("无法创建目标目录：{e}"))?;
            let probe = candidate.join(format!(".mynote-probe-{}.tmp", std::process::id()));
            fs::write(&probe, b"ok").map_err(|e| format!("目标目录不可写入：{e}"))?;
            let _ = fs::remove_file(&probe);
            candidate
        }
        None => vault_default_data_root(&app)?,
    };

    if migrate.unwrap_or(true) && old_data_root != target_root {
        crate::sqlite_store::close_and_copy_db(&old_data_root, &target_root)?;
        copy_attachments_tree(&old_data_root.join("attachments"), &target_root.join("attachments"))?;
    } else if old_data_root != target_root {
        crate::sqlite_store::close_and_copy_db(&old_data_root, &old_data_root)?;
    }

    if is_custom_target {
        fs::write(&pointer, target_root.to_string_lossy().as_bytes())
            .map_err(|e| format!("保存数据目录配置失败：{e}"))?;
    } else if pointer.exists() {
        let _ = fs::remove_file(&pointer);
    }

    vault_get_info(app)
}

#[tauri::command]
pub fn vault_open_dir(app: AppHandle) -> Result<String, String> {
    let (data_root, _) = vault_data_root(&app)?;
    let path_str = data_root.to_string_lossy().to_string();
    app.opener()
        .open_path(&path_str, None::<&str>)
        .map_err(|e| format!("打开本地数据目录失败：{e}"))?;
    Ok(path_str)
}

fn resolve_downloads_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .download_dir()
        .or_else(|_| app.path().app_local_data_dir().map(|d| d.join("downloads")))
        .map_err(|e| format!("无法获取下载目录：{e}"))?;
    fs::create_dir_all(&dir).map_err(|e| format!("无法创建下载目录：{e}"))?;
    Ok(dir)
}

fn unique_download_path(dir: &Path, safe_name: &str) -> PathBuf {
    let candidate = dir.join(safe_name);
    if !candidate.exists() {
        return candidate;
    }
    let path = Path::new(safe_name);
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("file");
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty());
    for idx in 1..=9999 {
        let next_name = match ext {
            Some(e) => format!("{stem} ({idx}).{e}"),
            None => format!("{stem} ({idx})"),
        };
        let next = dir.join(next_name);
        if !next.exists() {
            return next;
        }
    }
    dir.join(format!(
        "{stem}-{}",
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0)
    ))
}

#[tauri::command]
pub fn save_file_to_downloads(
    app: AppHandle,
    filename: String,
    base64_data: String,
) -> Result<String, String> {
    let bytes = base64_decode(&base64_data)?;
    if bytes.len() > MAX_VAULT_FILE_BYTES {
        return Err("文件体积超出 512 MiB 本地限制".to_string());
    }
    let fallback_ext = Path::new(&filename)
        .extension()
        .and_then(|s| s.to_str())
        .map(sanitize_ext)
        .unwrap_or_else(|| "bin".to_string());
    let safe_name = sanitize_display_name(&filename, &fallback_ext);
    let dir = resolve_downloads_dir(&app)?;
    let target = unique_download_path(&dir, &safe_name);
    fs::write(&target, &bytes).map_err(|e| format!("保存文件到下载目录失败：{e}"))?;
    Ok(target.to_string_lossy().to_string())
}

#[tauri::command]
pub fn vault_export_attachment(
    app: AppHandle,
    sha256: String,
    ext: String,
    display_name: String,
) -> Result<String, String> {
    let hash = validate_sha256(&sha256)?;
    let safe_ext = sanitize_ext(&ext);
    let root = vault_attachments_root(&app)?;
    let source = find_existing_attachment_path(&root, &hash, &safe_ext)
        .ok_or_else(|| "本地附件文件不存在，可能尚未从云端下载".to_string())?;
    let safe_name = sanitize_display_name(&display_name, &safe_ext);
    let dir = resolve_downloads_dir(&app)?;
    let target = unique_download_path(&dir, &safe_name);
    fs::copy(&source, &target).map_err(|e| format!("导出附件到下载目录失败：{e}"))?;
    Ok(target.to_string_lossy().to_string())
}

const SHA256_K: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

pub struct Sha256Hasher {
    h: [u32; 8],
    buf: [u8; 64],
    buf_len: usize,
    total_len: u64,
}

impl Sha256Hasher {
    pub fn new() -> Self {
        Self {
            h: [
                0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
                0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
            ],
            buf: [0u8; 64],
            buf_len: 0,
            total_len: 0,
        }
    }

    fn compress(h: &mut [u32; 8], chunk: &[u8; 64]) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            let j = i * 4;
            w[i] = u32::from_be_bytes([chunk[j], chunk[j + 1], chunk[j + 2], chunk[j + 3]]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16].wrapping_add(s0).wrapping_add(w[i - 7]).wrapping_add(s1);
        }
        let (mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh) =
            (h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7]);
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh.wrapping_add(s1).wrapping_add(ch).wrapping_add(SHA256_K[i]).wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);
            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }

    pub fn update(&mut self, mut data: &[u8]) {
        self.total_len = self.total_len.wrapping_add(data.len() as u64);
        if self.buf_len > 0 {
            let take = (64 - self.buf_len).min(data.len());
            self.buf[self.buf_len..self.buf_len + take].copy_from_slice(&data[..take]);
            self.buf_len += take;
            data = &data[take..];
            if self.buf_len == 64 {
                let block = self.buf;
                Self::compress(&mut self.h, &block);
                self.buf_len = 0;
            }
        }
        while data.len() >= 64 {
            let mut block = [0u8; 64];
            block.copy_from_slice(&data[..64]);
            Self::compress(&mut self.h, &block);
            data = &data[64..];
        }
        if !data.is_empty() {
            self.buf[..data.len()].copy_from_slice(data);
            self.buf_len = data.len();
        }
    }

    pub fn finalize_hex(mut self) -> String {
        let bit_len = self.total_len.wrapping_mul(8);
        self.buf[self.buf_len] = 0x80;
        self.buf_len += 1;
        if self.buf_len > 56 {
            for b in &mut self.buf[self.buf_len..64] {
                *b = 0;
            }
            let block = self.buf;
            Self::compress(&mut self.h, &block);
            self.buf_len = 0;
        }
        for b in &mut self.buf[self.buf_len..56] {
            *b = 0;
        }
        self.buf[56..64].copy_from_slice(&bit_len.to_be_bytes());
        let block = self.buf;
        Self::compress(&mut self.h, &block);
        format!(
            "{:08x}{:08x}{:08x}{:08x}{:08x}{:08x}{:08x}{:08x}",
            self.h[0], self.h[1], self.h[2], self.h[3], self.h[4], self.h[5], self.h[6], self.h[7]
        )
    }
}

pub fn sha256_hex(data: &[u8]) -> String {
    let mut hasher = Sha256Hasher::new();
    hasher.update(data);
    hasher.finalize_hex()
}

/// Fast zero-pixel-decode image header dimension parser for PNG, JPEG, WebP, GIF, and BMP.
pub fn parse_image_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    if bytes.len() >= 24 && &bytes[0..8] == b"\x89PNG\r\n\x1a\n" {
        let w = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
        let h = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
        if w > 0 && h > 0 {
            return Some((w, h));
        }
    }
    if bytes.len() >= 10 && (&bytes[0..6] == b"GIF87a" || &bytes[0..6] == b"GIF89a") {
        let w = u16::from_le_bytes([bytes[6], bytes[7]]) as u32;
        let h = u16::from_le_bytes([bytes[8], bytes[9]]) as u32;
        if w > 0 && h > 0 {
            return Some((w, h));
        }
    }
    if bytes.len() >= 26 && &bytes[0..2] == b"BM" {
        let w = i32::from_le_bytes([bytes[18], bytes[19], bytes[20], bytes[21]]).unsigned_abs();
        let h = i32::from_le_bytes([bytes[22], bytes[23], bytes[24], bytes[25]]).unsigned_abs();
        if w > 0 && h > 0 {
            return Some((w, h));
        }
    }
    if bytes.len() >= 30 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        let chunk = &bytes[12..16];
        if chunk == b"VP8X" {
            let w = 1 + (bytes[24] as u32 | ((bytes[25] as u32) << 8) | ((bytes[26] as u32) << 16));
            let h = 1 + (bytes[27] as u32 | ((bytes[28] as u32) << 8) | ((bytes[29] as u32) << 16));
            if w > 0 && h > 0 {
                return Some((w, h));
            }
        } else if chunk == b"VP8 " && bytes.len() >= 30 && bytes[23] == 0x9d && bytes[24] == 0x01 && bytes[25] == 0x2a {
            let w = (u16::from_le_bytes([bytes[26], bytes[27]]) & 0x3fff) as u32;
            let h = (u16::from_le_bytes([bytes[28], bytes[29]]) & 0x3fff) as u32;
            if w > 0 && h > 0 {
                return Some((w, h));
            }
        } else if chunk == b"VP8L" && bytes.len() >= 25 && bytes[20] == 0x2f {
            let b0 = bytes[21] as u32;
            let b1 = bytes[22] as u32;
            let b2 = bytes[23] as u32;
            let b3 = bytes[24] as u32;
            let w = 1 + (b0 | ((b1 & 0x3f) << 8));
            let h = 1 + (((b1 & 0xc0) >> 6) | (b2 << 2) | ((b3 & 0x0f) << 10));
            if w > 0 && h > 0 {
                return Some((w, h));
            }
        }
    }
    if bytes.len() >= 4 && bytes[0] == 0xff && bytes[1] == 0xd8 {
        let mut i = 2usize;
        while i + 4 <= bytes.len() {
            while i < bytes.len() && bytes[i] != 0xff {
                i += 1;
            }
            while i < bytes.len() && bytes[i] == 0xff {
                i += 1;
            }
            if i >= bytes.len() {
                break;
            }
            let marker = bytes[i];
            i += 1;
            if marker == 0xd8 || marker == 0xd9 || marker == 0x01 || (0xd0..=0xd7).contains(&marker) {
                continue;
            }
            if i + 2 > bytes.len() {
                break;
            }
            let seg_len = u16::from_be_bytes([bytes[i], bytes[i + 1]]) as usize;
            if seg_len < 2 || i + seg_len > bytes.len() {
                break;
            }
            let is_sof = matches!(marker, 0xc0..=0xc3 | 0xc5..=0xc7 | 0xc9..=0xcb | 0xcd..=0xcf);
            if is_sof && seg_len >= 7 && i + 7 <= bytes.len() {
                let h = u16::from_be_bytes([bytes[i + 3], bytes[i + 4]]) as u32;
                let w = u16::from_be_bytes([bytes[i + 5], bytes[i + 6]]) as u32;
                if w > 0 && h > 0 {
                    return Some((w, h));
                }
            }
            i += seg_len;
        }
    }
    None
}

pub fn read_image_dimensions_from_path(path: &Path) -> Option<(u32, u32)> {
    use std::io::Read;
    let mut f = fs::File::open(path).ok()?;
    let mut header = vec![0u8; 64 * 1024];
    let n = f.read(&mut header).ok()?;
    header.truncate(n);
    parse_image_dimensions(&header)
}

fn import_staging_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let root = vault_attachments_root(app)?;
    let dir = root.join(".import-staging");
    fs::create_dir_all(&dir).map_err(|e| format!("无法创建导入暂存目录：{e}"))?;
    Ok(dir)
}

pub fn clear_import_staging_dir(app: &AppHandle) {
    if let Ok(root) = vault_attachments_root(app) {
        let _ = fs::remove_dir_all(root.join(".import-staging"));
    }
}

pub fn stage_import_bytes(app: &AppHandle, bytes: &[u8], raw_ext: &str) -> Result<(String, String), String> {
    if bytes.len() > MAX_VAULT_FILE_BYTES {
        return Err("导入文件体积超出 512 MiB 本地限制".to_string());
    }
    let hash = sha256_hex(bytes);
    let safe_ext = sanitize_ext(raw_ext);
    let root = vault_attachments_root(app)?;
    if find_existing_attachment_path(&root, &hash, &safe_ext).is_some() {
        return Ok((hash, safe_ext));
    }
    let staging = import_staging_dir(app)?;
    let target = staging.join(format!("{hash}.{safe_ext}"));
    if !target.is_file() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let tmp_file = staging.join(format!("{hash}-{stamp}.tmp"));
        fs::write(&tmp_file, bytes).map_err(|e| format!("写入导入暂存文件失败：{e}"))?;
        if target.exists() {
            let _ = fs::remove_file(&tmp_file);
        } else if let Err(err) = fs::rename(&tmp_file, &target) {
            let _ = fs::remove_file(&tmp_file);
            return Err(format!("提交导入暂存文件失败：{err}"));
        }
    }
    Ok((hash, safe_ext))
}

pub fn commit_bytes_directly_to_vault(
    app: &AppHandle,
    bytes: &[u8],
    raw_ext: &str,
) -> Result<(String, String, u64, bool), String> {
    if bytes.len() > MAX_VAULT_FILE_BYTES {
        return Err("附件体积超出 512 MiB 本地限制".to_string());
    }
    let hash = sha256_hex(bytes);
    let safe_ext = sanitize_ext(raw_ext);
    let root = vault_attachments_root(app)?;
    if let Some(existing) = find_existing_attachment_path(&root, &hash, &safe_ext) {
        let size = fs::metadata(&existing).map(|m| m.len()).unwrap_or(bytes.len() as u64);
        return Ok((hash, safe_ext, size, true));
    }
    let target = resolve_attachment_path(app, &hash, &safe_ext)?;
    let tmp_dir = root.join(".tmp");
    fs::create_dir_all(&tmp_dir).map_err(|e| format!("无法创建临时目录：{e}"))?;
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_file = tmp_dir.join(format!("{hash}-{stamp}.tmp"));
    fs::write(&tmp_file, bytes).map_err(|e| format!("写入附件临时文件失败：{e}"))?;
    if target.exists() {
        let _ = fs::remove_file(&tmp_file);
        let size = fs::metadata(&target).map(|m| m.len()).unwrap_or(bytes.len() as u64);
        return Ok((hash, safe_ext, size, true));
    }
    if let Err(err) = fs::rename(&tmp_file, &target) {
        let _ = fs::remove_file(&tmp_file);
        return Err(format!("提交附件文件失败：{err}"));
    }
    Ok((hash, safe_ext, bytes.len() as u64, false))
}

/// Stream-hash a local file with 64 KiB chunks (zero full-file RAM read), parse image dimensions
/// from its header bytes, and atomically copy it into the attachment vault.
pub fn commit_file_streaming_to_vault(
    app: &AppHandle,
    src_path: &Path,
    raw_ext: &str,
) -> Result<(String, String, u64, bool, Option<u32>, Option<u32>), String> {
    use std::io::{BufReader, Read};
    let meta = fs::metadata(src_path).map_err(|e| format!("读取文件信息失败：{e}"))?;
    let file_size = meta.len();
    if file_size > MAX_VAULT_FILE_BYTES as u64 {
        return Err("附件体积超出 512 MiB 本地限制".to_string());
    }
    let file = fs::File::open(src_path).map_err(|e| format!("打开源文件失败：{e}"))?;
    let mut reader = BufReader::with_capacity(64 * 1024, file);
    let mut hasher = Sha256Hasher::new();
    let mut buf = [0u8; 64 * 1024];
    let mut header = Vec::new();
    let mut total_read = 0u64;
    loop {
        let n = reader.read(&mut buf).map_err(|e| format!("读取源文件失败：{e}"))?;
        if n == 0 {
            break;
        }
        if header.len() < 64 * 1024 {
            let need = (64 * 1024 - header.len()).min(n);
            header.extend_from_slice(&buf[..need]);
        }
        hasher.update(&buf[..n]);
        total_read += n as u64;
        if total_read > MAX_VAULT_FILE_BYTES as u64 {
            return Err("附件体积超出 512 MiB 本地限制".to_string());
        }
    }
    let dims = parse_image_dimensions(&header);
    let hash = hasher.finalize_hex();
    let safe_ext = sanitize_ext(raw_ext);
    let root = vault_attachments_root(app)?;
    if let Some(existing) = find_existing_attachment_path(&root, &hash, &safe_ext) {
        let size = fs::metadata(&existing).map(|m| m.len()).unwrap_or(total_read);
        return Ok((hash, safe_ext, size, true, dims.map(|d| d.0), dims.map(|d| d.1)));
    }
    let target = resolve_attachment_path(app, &hash, &safe_ext)?;
    let tmp_dir = root.join(".tmp");
    fs::create_dir_all(&tmp_dir).map_err(|e| format!("无法创建临时目录：{e}"))?;
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_file = tmp_dir.join(format!("{hash}-{stamp}.tmp"));
    fs::copy(src_path, &tmp_file).map_err(|e| format!("复制附件到暂存区失败：{e}"))?;
    if target.exists() {
        let _ = fs::remove_file(&tmp_file);
        let size = fs::metadata(&target).map(|m| m.len()).unwrap_or(total_read);
        return Ok((hash, safe_ext, size, true, dims.map(|d| d.0), dims.map(|d| d.1)));
    }
    if let Err(err) = fs::rename(&tmp_file, &target) {
        let _ = fs::remove_file(&tmp_file);
        return Err(format!("提交附件文件失败：{err}"));
    }
    Ok((hash, safe_ext, total_read, false, dims.map(|d| d.0), dims.map(|d| d.1)))
}

#[tauri::command]
pub async fn import_read_staged_base64(
    app: AppHandle,
    sha256: String,
    ext: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let hash = validate_sha256(&sha256)?;
        let safe_ext = sanitize_ext(&ext);
        let root = vault_attachments_root(&app)?;
        let staged = root.join(".import-staging").join(format!("{hash}.{safe_ext}"));
        let path = if staged.is_file() {
            staged
        } else {
            find_existing_attachment_path(&root, &hash, &safe_ext)
                .ok_or_else(|| "导入暂存文件不存在，请重新选择文件解析".to_string())?
        };
        let bytes = fs::read(&path).map_err(|e| format!("读取导入暂存文件失败：{e}"))?;
        Ok(base64_encode(&bytes))
    })
    .await
    .map_err(|e| format!("读取导入暂存文件任务异常：{e}"))?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StagedVaultCommitResult {
    pub path: String,
    pub size: u64,
    pub deduplicated: bool,
    pub width: Option<u32>,
    pub height: Option<u32>,
}

#[tauri::command]
pub async fn import_commit_staged_to_vault(
    app: AppHandle,
    sha256: String,
    ext: String,
) -> Result<StagedVaultCommitResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let hash = validate_sha256(&sha256)?;
        let safe_ext = sanitize_ext(&ext);
        let root = vault_attachments_root(&app)?;
        if let Some(existing) = find_existing_attachment_path(&root, &hash, &safe_ext) {
            let size = fs::metadata(&existing).map(|m| m.len()).unwrap_or(0);
            let dims = read_image_dimensions_from_path(&existing);
            return Ok(StagedVaultCommitResult {
                path: existing.to_string_lossy().to_string(),
                size,
                deduplicated: true,
                width: dims.map(|d| d.0),
                height: dims.map(|d| d.1),
            });
        }
        let staged = root.join(".import-staging").join(format!("{hash}.{safe_ext}"));
        if !staged.is_file() {
            return Err("导入暂存文件不存在，请重新选择文件解析".to_string());
        }
        let dims = read_image_dimensions_from_path(&staged);
        let target = resolve_attachment_path(&app, &hash, &safe_ext)?;
        let tmp_dir = root.join(".tmp");
        fs::create_dir_all(&tmp_dir).map_err(|e| format!("无法创建临时目录：{e}"))?;
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let tmp_file = tmp_dir.join(format!("{hash}-{stamp}.tmp"));
        // Copy instead of moving so multiple pages in the same package referencing
        // the same attachment/image can all resolve it before final cleanup.
        fs::copy(&staged, &tmp_file).map_err(|e| format!("复制导入暂存文件失败：{e}"))?;
        let size = fs::metadata(&tmp_file).map(|m| m.len()).unwrap_or(0);
        if target.exists() {
            let _ = fs::remove_file(&tmp_file);
        } else if let Err(err) = fs::rename(&tmp_file, &target) {
            let _ = fs::remove_file(&tmp_file);
            return Err(format!("提交附件文件失败：{err}"));
        }
        Ok(StagedVaultCommitResult {
            path: target.to_string_lossy().to_string(),
            size,
            deduplicated: false,
            width: dims.map(|d| d.0),
            height: dims.map(|d| d.1),
        })
    })
    .await
    .map_err(|e| format!("提交导入暂存文件任务异常：{e}"))?
}

#[tauri::command]
pub async fn import_cleanup_staging(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        clear_import_staging_dir(&app);
        Ok(())
    })
    .await
    .map_err(|e| format!("清理导入暂存区任务异常：{e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_roundtrip_works() {
        for sample in [
            b"".as_slice(),
            b"a".as_slice(),
            b"ab".as_slice(),
            b"abc".as_slice(),
            b"xingyuenote-binary-\x00\x01\xfe\xff".as_slice(),
        ] {
            let encoded = base64_encode(sample);
            assert_eq!(base64_decode(&encoded).unwrap(), sample);
        }
    }

    #[test]
    fn validates_sha256_and_ext() {
        let valid = "a".repeat(64);
        assert_eq!(validate_sha256(&valid).unwrap(), valid);
        assert!(validate_sha256("../etc/passwd").is_err());
        assert_eq!(sanitize_ext(".PDF"), "pdf");
        assert_eq!(sanitize_ext("../../exe"), "exe");
        assert_eq!(sanitize_ext(""), "bin");
    }

    #[test]
    fn computes_sha256_nist_vectors() {
        assert_eq!(
            sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }
}
