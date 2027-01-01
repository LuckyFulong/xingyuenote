use serde::Serialize;
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;

use crate::vault;

const MAX_SYNC_TEXT_BYTES: usize = 64 * 1024 * 1024;
const PRECONDITION_FAILED: &str = "PRECONDITION_FAILED";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OneDriveDetectResult {
    pub one_drive_root: Option<String>,
    pub suggested_sync_dir: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalSyncDirInfo {
    pub ok: bool,
    pub normalized_path: String,
    pub has_manifest: bool,
    pub page_count: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalSyncReadResult {
    pub text: String,
    pub etag: String,
    pub size: u64,
    pub mtime_ms: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalSyncVaultTransferResult {
    pub ok: bool,
    pub bytes: u64,
}

fn validate_rel_path(rel_path: &str) -> Result<PathBuf, String> {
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
        match comp {
            Component::Normal(_) => {}
            _ => return Err("同步相对路径不能越出根目录".to_string()),
        }
    }
    Ok(out)
}

fn validate_root_dir(root_dir: &str) -> Result<PathBuf, String> {
    let trimmed = root_dir.trim();
    if trimmed.is_empty() {
        return Err("请先选择本地同步文件夹".to_string());
    }
    let path = PathBuf::from(trimmed);
    if !path.is_absolute() {
        return Err("本地同步文件夹必须是绝对路径".to_string());
    }
    Ok(path)
}

fn resolve_target(root_dir: &str, rel_path: &str) -> Result<PathBuf, String> {
    let root = validate_root_dir(root_dir)?;
    let rel = validate_rel_path(rel_path)?;
    Ok(root.join(rel))
}

fn metadata_etag(meta: &std::fs::Metadata) -> (String, u64, u64) {
    let size = meta.len();
    let mtime_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    (format!("fs-{mtime_ms}-{size}"), size, mtime_ms)
}

fn atomic_write_bytes(target: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建同步子目录失败：{e}"))?;
    }
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let pid = std::process::id();
    let file_name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("sync");
    let tmp = target.with_file_name(format!(".{file_name}.mynote-{pid}-{nanos}.tmp"));

    {
        use std::io::Write;
        let mut f = std::fs::File::create(&tmp).map_err(|e| format!("创建临时同步文件失败：{e}"))?;
        f.write_all(bytes).map_err(|e| format!("写入临时同步文件失败：{e}"))?;
        let _ = f.sync_all();
    }

    // Retry atomic replace briefly to tolerate transient OneDrive desktop client file locks on Windows.
    let mut last_err: Option<std::io::Error> = None;
    for attempt in 0..6 {
        match atomic_replace_file(&tmp, target) {
            Ok(()) => return Ok(()),
            Err(err) => {
                last_err = Some(err);
                std::thread::sleep(Duration::from_millis(40 * (attempt + 1)));
            }
        }
    }
    let _ = std::fs::remove_file(&tmp);
    Err(format!(
        "提交同步文件失败（可能正被网盘客户端占用）：{}",
        last_err.map(|e| e.to_string()).unwrap_or_else(|| "未知错误".to_string())
    ))
}

#[cfg(windows)]
fn atomic_replace_file(src: &Path, dst: &Path) -> std::io::Result<()> {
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
fn atomic_replace_file(src: &Path, dst: &Path) -> std::io::Result<()> {
    std::fs::rename(src, dst)
}

#[tauri::command]
pub fn local_sync_detect_onedrive(remote_folder: Option<String>) -> OneDriveDetectResult {
    let sub = remote_folder
        .as_deref()
        .map(|s| s.trim().trim_matches(|c| c == '/' || c == '\\'))
        .filter(|s| !s.is_empty())
        .unwrap_or("vault");

    let env_candidates = ["OneDrive", "OneDriveConsumer", "OneDriveCommercial"];
    let mut root: Option<PathBuf> = None;
    for key in env_candidates {
        if let Ok(val) = std::env::var(key) {
            let p = PathBuf::from(val.trim());
            if p.is_dir() {
                root = Some(p);
                break;
            }
        }
    }
    if root.is_none() {
        if let Ok(profile) = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")) {
            let fallback = PathBuf::from(profile).join("OneDrive");
            if fallback.is_dir() {
                root = Some(fallback);
            }
        }
    }

    let Some(od_root) = root else {
        return OneDriveDetectResult {
            one_drive_root: None,
            suggested_sync_dir: None,
        };
    };

    // Match OneDrive AppFolder naming on Chinese ("应用") or English ("Apps") Windows installs.
    let apps_dir = if od_root.join("应用").is_dir() {
        od_root.join("应用")
    } else if od_root.join("Apps").is_dir() {
        od_root.join("Apps")
    } else {
        od_root.join("应用")
    };
    let suggested = apps_dir.join("XingYueNote").join(sub);

    OneDriveDetectResult {
        one_drive_root: Some(od_root.to_string_lossy().to_string()),
        suggested_sync_dir: Some(suggested.to_string_lossy().to_string()),
    }
}

#[tauri::command]
pub fn local_sync_pick_directory(initial_dir: Option<String>) -> Result<Option<String>, String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        use std::process::Command;
        const CREATE_NO_WINDOW: u32 = 0x08000000;

        let init = initial_dir
            .as_deref()
            .map(|s| s.trim().replace('\'', "''"))
            .unwrap_or_default();
        let script = format!(
            "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; \
             Add-Type -AssemblyName System.Windows.Forms; \
             $dlg = New-Object System.Windows.Forms.FolderBrowserDialog; \
             $dlg.Description = '选择星月笔记本地同步文件夹（可选 OneDrive 应用目录）'; \
             $dlg.UseDescriptionForTitle = $true; \
             if ('{init}' -ne '' -and (Test-Path -LiteralPath '{init}')) {{ $dlg.SelectedPath = '{init}' }}; \
             if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {{ [Console]::Write($dlg.SelectedPath) }}"
        );

        let output = Command::new("powershell")
            .creation_flags(CREATE_NO_WINDOW)
            .args(["-NoProfile", "-STA", "-Command", &script])
            .output()
            .map_err(|e| format!("无法打开系统文件夹选择框：{e}"))?;

        let chosen = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if chosen.is_empty() {
            Ok(None)
        } else {
            Ok(Some(chosen))
        }
    }
    #[cfg(not(windows))]
    {
        let _ = initial_dir;
        Err("当前系统暂不支持原生文件夹选择框，请手动输入目录路径".to_string())
    }
}

#[tauri::command]
pub fn local_sync_validate_dir(root_dir: String) -> Result<LocalSyncDirInfo, String> {
    let root = validate_root_dir(&root_dir)?;
    std::fs::create_dir_all(&root).map_err(|e| format!("无法创建或访问该目录：{e}"))?;

    // Probe write permission safely.
    let probe = root.join(format!(".mynote-probe-{}.tmp", std::process::id()));
    std::fs::write(&probe, b"ok").map_err(|e| format!("该目录不可写入：{e}"))?;
    let _ = std::fs::remove_file(&probe);

    let has_manifest = root.join("manifest.json").is_file();
    let pages_dir = root.join("pages");
    let page_count = if pages_dir.is_dir() {
        std::fs::read_dir(&pages_dir)
            .map(|rd| {
                rd.flatten()
                    .filter(|e| e.path().extension().and_then(|x| x.to_str()) == Some("json"))
                    .count()
            })
            .unwrap_or(0)
    } else {
        0
    };

    Ok(LocalSyncDirInfo {
        ok: true,
        normalized_path: root.to_string_lossy().to_string(),
        has_manifest,
        page_count,
    })
}

#[tauri::command]
pub fn local_sync_open_dir(app: AppHandle, root_dir: String) -> Result<(), String> {
    let root = validate_root_dir(&root_dir)?;
    std::fs::create_dir_all(&root).map_err(|e| format!("无法打开同步目录：{e}"))?;
    app.opener()
        .open_path(root.to_string_lossy().to_string(), None::<&str>)
        .map_err(|e| format!("打开文件夹失败：{e}"))
}

#[tauri::command]
pub fn local_sync_read_text(root_dir: String, rel_path: String) -> Result<Option<LocalSyncReadResult>, String> {
    let target = resolve_target(&root_dir, &rel_path)?;
    if !target.exists() {
        return Ok(None);
    }
    let meta = std::fs::metadata(&target).map_err(|e| format!("读取文件信息失败：{e}"))?;
    if !meta.is_file() {
        return Err("同步目标路径不是普通文件".to_string());
    }
    if meta.len() as usize > MAX_SYNC_TEXT_BYTES {
        return Err("同步文件体积超出 64 MiB 安全限制".to_string());
    }
    let text = std::fs::read_to_string(&target).map_err(|e| format!("读取本地同步文件失败：{e}"))?;
    let (etag, size, mtime_ms) = metadata_etag(&meta);
    Ok(Some(LocalSyncReadResult {
        text,
        etag,
        size,
        mtime_ms,
    }))
}

#[tauri::command]
pub fn local_sync_write_text(
    root_dir: String,
    rel_path: String,
    text: String,
    expected_etag: Option<String>,
    require_absent: Option<bool>,
) -> Result<String, String> {
    if text.len() > MAX_SYNC_TEXT_BYTES {
        return Err("同步文本超出 64 MiB 安全限制".to_string());
    }
    let target = resolve_target(&root_dir, &rel_path)?;
    if require_absent.unwrap_or(false) && target.exists() {
        return Err(PRECONDITION_FAILED.to_string());
    }
    if let Some(expected) = expected_etag.as_deref() {
        if !expected.is_empty() {
            let meta = std::fs::metadata(&target).map_err(|_| PRECONDITION_FAILED.to_string())?;
            let (current_etag, _, _) = metadata_etag(&meta);
            if current_etag != expected {
                return Err(PRECONDITION_FAILED.to_string());
            }
        }
    }

    atomic_write_bytes(&target, text.as_bytes())?;
    let meta = std::fs::metadata(&target).map_err(|e| format!("确认写入结果失败：{e}"))?;
    let (etag, _, _) = metadata_etag(&meta);
    Ok(etag)
}

/// Returns true when `path` is a Windows cloud placeholder (e.g. OneDrive Files On-Demand)
/// whose data has not been hydrated locally. Hard-linking a placeholder would copy the
/// reparse point rather than guaranteeing a durable local file, so callers should fall back
/// to `std::fs::read` (which triggers transparent hydration) + atomic write.
fn is_cloud_placeholder_file(meta: &std::fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0000_0400;
        const FILE_ATTRIBUTE_OFFLINE: u32 = 0x0000_1000;
        const FILE_ATTRIBUTE_RECALL_ON_OPEN: u32 = 0x0004_0000;
        const FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS: u32 = 0x0040_0000;
        let attrs = meta.file_attributes();
        (attrs
            & (FILE_ATTRIBUTE_REPARSE_POINT
                | FILE_ATTRIBUTE_OFFLINE
                | FILE_ATTRIBUTE_RECALL_ON_OPEN
                | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS))
            != 0
    }
    #[cfg(not(windows))]
    {
        let _ = meta;
        false
    }
}

/// Zero-copy NTFS/POSIX hard link for immutable content-addressed (SHA-256) attachments
/// when the local vault and OneDrive sync folder live on the same volume.
/// Falls back to `None` on cross-volume paths, cloud placeholders, or unsupported filesystems.
fn try_hard_link_immutable(source: &Path, target: &Path) -> Option<u64> {
    let meta = std::fs::metadata(source).ok()?;
    if !meta.is_file() || meta.len() == 0 || is_cloud_placeholder_file(&meta) {
        return None;
    }
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent).ok()?;
    }
    match std::fs::hard_link(source, target) {
        Ok(()) => Some(meta.len()),
        Err(_) => None,
    }
}

#[tauri::command]
pub fn local_sync_put_vault_file(
    app: AppHandle,
    root_dir: String,
    rel_path: String,
    sha256: String,
    ext: String,
) -> Result<LocalSyncVaultTransferResult, String> {
    let source = vault::resolve_attachment_path(&app, &sha256, &ext)?;
    if !source.is_file() {
        return Ok(LocalSyncVaultTransferResult { ok: false, bytes: 0 });
    }
    let target = resolve_target(&root_dir, &rel_path)?;
    if target.is_file() {
        let len = std::fs::metadata(&target).map(|m| m.len()).unwrap_or(0);
        if len > 0 {
            return Ok(LocalSyncVaultTransferResult { ok: true, bytes: len });
        }
    }
    if let Some(bytes) = try_hard_link_immutable(&source, &target) {
        return Ok(LocalSyncVaultTransferResult { ok: true, bytes });
    }
    let bytes = std::fs::read(&source).map_err(|e| format!("读取本地附件失败：{e}"))?;
    atomic_write_bytes(&target, &bytes)?;
    Ok(LocalSyncVaultTransferResult {
        ok: true,
        bytes: bytes.len() as u64,
    })
}

#[tauri::command]
pub fn local_sync_get_vault_file(
    app: AppHandle,
    root_dir: String,
    rel_path: String,
    sha256: String,
    ext: String,
) -> Result<LocalSyncVaultTransferResult, String> {
    let source = resolve_target(&root_dir, &rel_path)?;
    if !source.is_file() {
        return Ok(LocalSyncVaultTransferResult { ok: false, bytes: 0 });
    }
    let target = vault::resolve_attachment_path(&app, &sha256, &ext)?;
    if target.is_file() {
        let len = std::fs::metadata(&target).map(|m| m.len()).unwrap_or(0);
        if len > 0 {
            return Ok(LocalSyncVaultTransferResult { ok: true, bytes: len });
        }
    }
    if let Some(bytes) = try_hard_link_immutable(&source, &target) {
        return Ok(LocalSyncVaultTransferResult { ok: true, bytes });
    }
    let bytes = std::fs::read(&source).map_err(|e| format!("读取同步目录附件失败：{e}"))?;
    atomic_write_bytes(&target, &bytes)?;
    Ok(LocalSyncVaultTransferResult {
        ok: true,
        bytes: bytes.len() as u64,
    })
}
