use serde::Serialize;
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_SCAN_DEPTH: usize = 16;
const MAX_SCAN_FILES: usize = 100_000;
const MAX_NON_DOC_SCAN_FILES: usize = 80_000;
const MAX_TEXT_BYTES: u64 = 16 * 1024 * 1024;
const MAX_BINARY_BYTES: u64 = 50 * 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScannedFileEntry {
    pub rel_path: String,
    pub size: u64,
    pub ext: String,
    pub created_at: Option<i64>,
    pub modified_at: Option<i64>,
}

fn system_time_to_ms(t: std::io::Result<SystemTime>) -> Option<i64> {
    let dur = t.ok()?.duration_since(UNIX_EPOCH).ok()?;
    let ms = dur.as_millis() as i64;
    if ms > 0 { Some(ms) } else { None }
}


#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScannedFolderResult {
    pub root_name: String,
    pub normalized_root: String,
    pub is_obsidian_vault: bool,
    pub files: Vec<ScannedFileEntry>,
    pub truncated: bool,
    pub skipped_symlinks: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StagedLocalAttachment {
    pub sha256: String,
    pub ext: String,
    pub size: u64,
    pub deduplicated: bool,
    pub width: Option<u32>,
    pub height: Option<u32>,
}

fn decode_utf16_bytes(bytes: &[u8], big_endian: bool) -> String {
    let units: Vec<u16> = bytes
        .chunks_exact(2)
        .map(|pair| {
            if big_endian {
                u16::from_be_bytes([pair[0], pair[1]])
            } else {
                u16::from_le_bytes([pair[0], pair[1]])
            }
        })
        .collect();
    String::from_utf16_lossy(&units).replace('\0', "")
}

pub fn decode_text_bytes(bytes: &[u8]) -> String {
    if let Some(rest) = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]) {
        return String::from_utf8_lossy(rest).replace('\0', "");
    }
    if let Some(rest) = bytes.strip_prefix(&[0xFF, 0xFE]) {
        return decode_utf16_bytes(rest, false);
    }
    if let Some(rest) = bytes.strip_prefix(&[0xFE, 0xFF]) {
        return decode_utf16_bytes(rest, true);
    }
    // Heuristic for BOM-less UTF-16LE files commonly produced on Windows
    if bytes.len() >= 4 && bytes.len() % 2 == 0 {
        let pairs = bytes.len() / 2;
        let mut odd_zeros = 0usize;
        let mut even_zeros = 0usize;
        for pair in bytes.chunks_exact(2) {
            if pair[0] == 0 {
                even_zeros += 1;
            }
            if pair[1] == 0 {
                odd_zeros += 1;
            }
        }
        if odd_zeros * 10 > pairs * 3 && even_zeros * 20 < pairs {
            return decode_utf16_bytes(bytes, false);
        }
    }
    String::from_utf8_lossy(bytes).replace('\0', "")
}

fn validate_existing_root(root_dir: &str) -> Result<PathBuf, String> {
    let trimmed = root_dir.trim();
    if trimmed.is_empty() {
        return Err("请选择有效的文件夹路径".to_string());
    }
    let path = PathBuf::from(trimmed);
    if !path.is_absolute() {
        return Err("文件夹路径必须是绝对路径".to_string());
    }
    if !path.is_dir() {
        return Err("所选路径不是有效文件夹或不存在".to_string());
    }
    Ok(path)
}

fn resolve_safe_rel_path(root: &Path, rel_path: &str) -> Result<PathBuf, String> {
    let trimmed = rel_path.trim().trim_start_matches('/').trim_start_matches('\\');
    if trimmed.is_empty() {
        return Err("相对路径不能为空".to_string());
    }
    let mut clean = PathBuf::new();
    for part in trimmed.split(|c| c == '/' || c == '\\') {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." || part.contains(':') || part.contains('\0') {
            return Err("文件路径包含非法字符".to_string());
        }
        clean.push(part);
    }
    for comp in clean.components() {
        if !matches!(comp, Component::Normal(_)) {
            return Err("文件路径不能越出所选根目录".to_string());
        }
    }
    let full = root.join(clean);
    let canon_root = root.canonicalize().map_err(|e| format!("无法访问根目录：{e}"))?;
    let canon_full = full.canonicalize().map_err(|e| format!("无法访问目标文件：{e}"))?;
    if !canon_full.starts_with(&canon_root) {
        return Err("禁止访问所选目录之外的文件".to_string());
    }
    Ok(canon_full)
}

fn should_skip_name(name: &str) -> bool {
    name.starts_with('.')
        || name.eq_ignore_ascii_case("node_modules")
        || name.eq_ignore_ascii_case("__MACOSX")
        || name.eq_ignore_ascii_case("desktop.ini")
        || name.eq_ignore_ascii_case("thumbs.db")
}

fn is_document_ext(ext: &str) -> bool {
    matches!(ext, "md" | "markdown" | "canvas" | "docx" | "html" | "htm" | "txt")
}

fn walk_dir_recursive(
    root: &Path,
    dir: &Path,
    depth: usize,
    out: &mut Vec<ScannedFileEntry>,
    non_doc_count: &mut usize,
    truncated: &mut bool,
    skipped_symlinks: &mut usize,
) {
    if depth > MAX_SCAN_DEPTH || out.len() >= MAX_SCAN_FILES {
        if out.len() >= MAX_SCAN_FILES {
            *truncated = true;
        }
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        if out.len() >= MAX_SCAN_FILES {
            *truncated = true;
            return;
        }
        let path = entry.path();
        let file_name = entry.file_name().to_string_lossy().to_string();
        if should_skip_name(&file_name) {
            continue;
        }
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_symlink() {
            *skipped_symlinks += 1;
            continue;
        }
        if file_type.is_dir() {
            walk_dir_recursive(root, &path, depth + 1, out, non_doc_count, truncated, skipped_symlinks);
        } else if file_type.is_file() {
            let ext = path
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.to_ascii_lowercase())
                .unwrap_or_default();
            let is_doc = is_document_ext(&ext);
            // Reserve at least 20,000 slots for note documents so huge assets/ folders never crowd out .md notes
            if !is_doc && *non_doc_count >= MAX_NON_DOC_SCAN_FILES {
                *truncated = true;
                continue;
            }
            let Ok(rel) = path.strip_prefix(root) else {
                continue;
            };
            let rel_path = rel
                .components()
                .map(|c| c.as_os_str().to_string_lossy().to_string())
                .collect::<Vec<_>>()
                .join("/");
            let meta = entry.metadata().ok();
            let size = meta.as_ref().map(|m| m.len()).unwrap_or(0);
            let created_at = meta.as_ref().and_then(|m| system_time_to_ms(m.created()));
            let modified_at = meta.as_ref().and_then(|m| system_time_to_ms(m.modified()));
            if !is_doc {
                *non_doc_count += 1;
            }
            out.push(ScannedFileEntry {
                rel_path,
                size,
                ext,
                created_at,
                modified_at,
            });
        }
    }
}

#[cfg(windows)]
mod native_win_dialog {
    use std::ffi::c_void;
    use std::ptr;

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct Guid {
        data1: u32,
        data2: u16,
        data3: u16,
        data4: [u8; 8],
    }

    #[repr(C)]
    struct ComDlgFilterSpec {
        psz_name: *const u16,
        psz_spec: *const u16,
    }

    const CLSID_FILE_OPEN_DIALOG: Guid = Guid {
        data1: 0xDC1C5A9C,
        data2: 0xE88A,
        data3: 0x4DDE,
        data4: [0xA5, 0xA1, 0x60, 0xF8, 0x2A, 0x20, 0xAE, 0xF7],
    };
    const IID_IFILE_OPEN_DIALOG: Guid = Guid {
        data1: 0xD57C7288,
        data2: 0xD4AD,
        data3: 0x4768,
        data4: [0xBE, 0x02, 0x9D, 0x96, 0x95, 0x32, 0xD9, 0x60],
    };
    const CLSID_FILE_SAVE_DIALOG: Guid = Guid {
        data1: 0xC0B4E2F3,
        data2: 0xBA21,
        data3: 0x4773,
        data4: [0x8D, 0xBA, 0x33, 0x5E, 0xC9, 0x46, 0xEB, 0x8B],
    };
    const IID_IFILE_SAVE_DIALOG: Guid = Guid {
        data1: 0x84BCCD23,
        data2: 0x5FDE,
        data3: 0x4CDB,
        data4: [0xAE, 0xA4, 0xAF, 0x64, 0xB8, 0x3D, 0x78, 0xAB],
    };
    const IID_ISHELL_ITEM: Guid = Guid {
        data1: 0x43826D1E,
        data2: 0xE718,
        data3: 0x42EE,
        data4: [0xBC, 0x55, 0xA1, 0xE2, 0x61, 0xC3, 0x7B, 0xFE],
    };

    const COINIT_APARTMENTTHREADED: u32 = 0x2;
    const COINIT_DISABLE_OLE1DDE: u32 = 0x4;
    const CLSCTX_INPROC_SERVER: u32 = 0x1;
    const FOS_OVERWRITEPROMPT: u32 = 0x0000_0002;
    const FOS_PICKFOLDERS: u32 = 0x0000_0020;
    const FOS_FORCEFILESYSTEM: u32 = 0x0000_0040;
    const FOS_ALLOWMULTISELECT: u32 = 0x0000_0200;
    const FOS_PATHMUSTEXIST: u32 = 0x0000_0800;
    const FOS_FILEMUSTEXIST: u32 = 0x0000_1000;
    const FOS_NOREADONLYRETURN: u32 = 0x0000_8000;
    const SIGDN_FILESYSPATH: u32 = 0x8005_8000;
    const HRESULT_CANCELLED: i32 = 0x8007_04C7_u32 as i32;
    const RPC_E_CHANGED_MODE: i32 = 0x8001_0106_u32 as i32;

    #[link(name = "ole32")]
    extern "system" {
        fn CoInitializeEx(pv_reserved: *mut c_void, dw_co_init: u32) -> i32;
        fn CoUninitialize();
        fn CoCreateInstance(
            rclsid: *const Guid,
            p_unk_outer: *mut c_void,
            dw_cls_context: u32,
            riid: *const Guid,
            ppv: *mut *mut c_void,
        ) -> i32;
        fn CoTaskMemFree(pv: *mut c_void);
    }

    #[link(name = "shell32")]
    extern "system" {
        fn SHCreateItemFromParsingName(
            psz_path: *const u16,
            pbc: *mut c_void,
            riid: *const Guid,
            ppv: *mut *mut c_void,
        ) -> i32;
    }

    fn to_wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    unsafe fn vtbl_fn<T: Copy>(obj: *mut c_void, index: usize) -> T {
        let vtbl = *(obj as *const *const *const c_void);
        let fn_ptr = *vtbl.add(index);
        std::mem::transmute_copy(&fn_ptr)
    }

    unsafe fn com_release(obj: *mut c_void) {
        if !obj.is_null() {
            let release: extern "system" fn(*mut c_void) -> u32 = vtbl_fn(obj, 2);
            release(obj);
        }
    }

    unsafe fn shell_item_path(item: *mut c_void) -> Option<String> {
        let get_display_name: extern "system" fn(*mut c_void, u32, *mut *mut u16) -> i32 = vtbl_fn(item, 5);
        let mut wide_ptr: *mut u16 = ptr::null_mut();
        let hr = get_display_name(item, SIGDN_FILESYSPATH, &mut wide_ptr);
        if hr < 0 || wide_ptr.is_null() {
            return None;
        }
        let mut len = 0usize;
        while *wide_ptr.add(len) != 0 {
            len += 1;
        }
        let slice = std::slice::from_raw_parts(wide_ptr, len);
        let out = String::from_utf16_lossy(slice);
        CoTaskMemFree(wide_ptr as *mut c_void);
        Some(out)
    }

    struct ComGuard(bool);
    impl Drop for ComGuard {
        fn drop(&mut self) {
            if self.0 {
                unsafe { CoUninitialize() };
            }
        }
    }

    pub fn pick_open_dialog(
        title: &str,
        pick_folder: bool,
        multi: bool,
        initial_dir: Option<&str>,
        filter: Option<&str>,
    ) -> Result<Vec<String>, String> {
        unsafe {
            let hr_init = CoInitializeEx(ptr::null_mut(), COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
            let should_uninit = hr_init >= 0;
            if hr_init < 0 && hr_init != RPC_E_CHANGED_MODE {
                return Err(format!("初始化 Windows COM 对话框环境失败 (0x{:08x})", hr_init as u32));
            }
            let _guard = ComGuard(should_uninit);

            let mut dlg: *mut c_void = ptr::null_mut();
            let hr_create = CoCreateInstance(
                &CLSID_FILE_OPEN_DIALOG,
                ptr::null_mut(),
                CLSCTX_INPROC_SERVER,
                &IID_IFILE_OPEN_DIALOG,
                &mut dlg,
            );
            if hr_create < 0 || dlg.is_null() {
                return Err(format!("创建 Windows 文件选择框失败 (0x{:08x})", hr_create as u32));
            }

            let result = (|| -> Result<Vec<String>, String> {
                let get_options: extern "system" fn(*mut c_void, *mut u32) -> i32 = vtbl_fn(dlg, 10);
                let set_options: extern "system" fn(*mut c_void, u32) -> i32 = vtbl_fn(dlg, 9);
                let mut opts: u32 = 0;
                let _ = get_options(dlg, &mut opts);
                opts |= FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST;
                if pick_folder {
                    opts |= FOS_PICKFOLDERS;
                } else {
                    opts |= FOS_FILEMUSTEXIST;
                    if multi {
                        opts |= FOS_ALLOWMULTISELECT;
                    }
                }
                let _ = set_options(dlg, opts);

                if !title.trim().is_empty() {
                    let title_w = to_wide(title.trim());
                    let set_title: extern "system" fn(*mut c_void, *const u16) -> i32 = vtbl_fn(dlg, 17);
                    let _ = set_title(dlg, title_w.as_ptr());
                }

                if let Some(dir) = initial_dir.map(str::trim).filter(|s| !s.is_empty()) {
                    let dir_w = to_wide(dir);
                    let mut folder_item: *mut c_void = ptr::null_mut();
                    let hr_dir = SHCreateItemFromParsingName(
                        dir_w.as_ptr(),
                        ptr::null_mut(),
                        &IID_ISHELL_ITEM,
                        &mut folder_item,
                    );
                    if hr_dir >= 0 && !folder_item.is_null() {
                        let set_folder: extern "system" fn(*mut c_void, *mut c_void) -> i32 = vtbl_fn(dlg, 12);
                        let _ = set_folder(dlg, folder_item);
                        com_release(folder_item);
                    }
                }

                // Keep filter wide buffers alive across SetFileTypes
                let mut filter_bufs: Vec<(Vec<u16>, Vec<u16>)> = Vec::new();
                if !pick_folder {
                    if let Some(raw_filter) = filter.map(str::trim).filter(|s| !s.is_empty()) {
                        let parts: Vec<&str> = raw_filter.split('|').collect();
                        for pair in parts.chunks_exact(2) {
                            let name = pair[0].trim();
                            let spec = pair[1].trim();
                            if !name.is_empty() && !spec.is_empty() {
                                filter_bufs.push((to_wide(name), to_wide(spec)));
                            }
                        }
                        if !filter_bufs.is_empty() {
                            let specs: Vec<ComDlgFilterSpec> = filter_bufs
                                .iter()
                                .map(|(n, s)| ComDlgFilterSpec {
                                    psz_name: n.as_ptr(),
                                    psz_spec: s.as_ptr(),
                                })
                                .collect();
                            let set_file_types: extern "system" fn(*mut c_void, u32, *const ComDlgFilterSpec) -> i32 =
                                vtbl_fn(dlg, 4);
                            let _ = set_file_types(dlg, specs.len() as u32, specs.as_ptr());
                        }
                    }
                }

                let show: extern "system" fn(*mut c_void, *mut c_void) -> i32 = vtbl_fn(dlg, 3);
                let hr_show = show(dlg, ptr::null_mut());
                if hr_show == HRESULT_CANCELLED {
                    return Ok(Vec::new());
                }
                if hr_show < 0 {
                    return Err(format!("打开系统选择框失败 (0x{:08x})", hr_show as u32));
                }

                if !pick_folder && multi {
                    let get_results: extern "system" fn(*mut c_void, *mut *mut c_void) -> i32 = vtbl_fn(dlg, 27);
                    let mut arr: *mut c_void = ptr::null_mut();
                    let hr_res = get_results(dlg, &mut arr);
                    if hr_res < 0 || arr.is_null() {
                        return Ok(Vec::new());
                    }
                    let get_count: extern "system" fn(*mut c_void, *mut u32) -> i32 = vtbl_fn(arr, 7);
                    let get_item_at: extern "system" fn(*mut c_void, u32, *mut *mut c_void) -> i32 = vtbl_fn(arr, 8);
                    let mut count: u32 = 0;
                    let _ = get_count(arr, &mut count);
                    let mut paths = Vec::with_capacity(count as usize);
                    for idx in 0..count {
                        let mut item: *mut c_void = ptr::null_mut();
                        if get_item_at(arr, idx, &mut item) >= 0 && !item.is_null() {
                            if let Some(p) = shell_item_path(item) {
                                paths.push(p);
                            }
                            com_release(item);
                        }
                    }
                    com_release(arr);
                    Ok(paths)
                } else {
                    let get_result: extern "system" fn(*mut c_void, *mut *mut c_void) -> i32 = vtbl_fn(dlg, 20);
                    let mut item: *mut c_void = ptr::null_mut();
                    let hr_res = get_result(dlg, &mut item);
                    if hr_res < 0 || item.is_null() {
                        return Ok(Vec::new());
                    }
                    let chosen = shell_item_path(item);
                    com_release(item);
                    Ok(chosen.into_iter().collect())
                }
            })();

            com_release(dlg);
            result
        }
    }

    pub fn pick_save_dialog(
        title: &str,
        default_name: &str,
        default_ext: Option<&str>,
        filter: Option<&str>,
    ) -> Result<Option<String>, String> {
        unsafe {
            let hr_init = CoInitializeEx(ptr::null_mut(), COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
            let should_uninit = hr_init >= 0;
            if hr_init < 0 && hr_init != RPC_E_CHANGED_MODE {
                return Err(format!("初始化 Windows COM 对话框环境失败 (0x{:08x})", hr_init as u32));
            }
            let _guard = ComGuard(should_uninit);

            let mut dlg: *mut c_void = ptr::null_mut();
            let hr_create = CoCreateInstance(
                &CLSID_FILE_SAVE_DIALOG,
                ptr::null_mut(),
                CLSCTX_INPROC_SERVER,
                &IID_IFILE_SAVE_DIALOG,
                &mut dlg,
            );
            if hr_create < 0 || dlg.is_null() {
                return Err(format!("创建 Windows 另存为对话框失败 (0x{:08x})", hr_create as u32));
            }

            let result = (|| -> Result<Option<String>, String> {
                let get_options: extern "system" fn(*mut c_void, *mut u32) -> i32 = vtbl_fn(dlg, 10);
                let set_options: extern "system" fn(*mut c_void, u32) -> i32 = vtbl_fn(dlg, 9);
                let mut opts: u32 = 0;
                let _ = get_options(dlg, &mut opts);
                opts |= FOS_OVERWRITEPROMPT | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST | FOS_NOREADONLYRETURN;
                let _ = set_options(dlg, opts);

                if !title.trim().is_empty() {
                    let title_w = to_wide(title.trim());
                    let set_title: extern "system" fn(*mut c_void, *const u16) -> i32 = vtbl_fn(dlg, 17);
                    let _ = set_title(dlg, title_w.as_ptr());
                }

                if !default_name.trim().is_empty() {
                    let name_w = to_wide(default_name.trim());
                    let set_file_name: extern "system" fn(*mut c_void, *const u16) -> i32 = vtbl_fn(dlg, 15);
                    let _ = set_file_name(dlg, name_w.as_ptr());
                }

                if let Some(ext) = default_ext.map(|s| s.trim().trim_start_matches('.')).filter(|s| !s.is_empty()) {
                    let ext_w = to_wide(ext);
                    let set_default_ext: extern "system" fn(*mut c_void, *const u16) -> i32 = vtbl_fn(dlg, 22);
                    let _ = set_default_ext(dlg, ext_w.as_ptr());
                }

                let mut filter_bufs: Vec<(Vec<u16>, Vec<u16>)> = Vec::new();
                if let Some(raw_filter) = filter.map(str::trim).filter(|s| !s.is_empty()) {
                    let parts: Vec<&str> = raw_filter.split('|').collect();
                    for pair in parts.chunks_exact(2) {
                        let name = pair[0].trim();
                        let spec = pair[1].trim();
                        if !name.is_empty() && !spec.is_empty() {
                            filter_bufs.push((to_wide(name), to_wide(spec)));
                        }
                    }
                    if !filter_bufs.is_empty() {
                        let specs: Vec<ComDlgFilterSpec> = filter_bufs
                            .iter()
                            .map(|(n, s)| ComDlgFilterSpec {
                                psz_name: n.as_ptr(),
                                psz_spec: s.as_ptr(),
                            })
                            .collect();
                        let set_file_types: extern "system" fn(*mut c_void, u32, *const ComDlgFilterSpec) -> i32 =
                            vtbl_fn(dlg, 4);
                        let _ = set_file_types(dlg, specs.len() as u32, specs.as_ptr());
                        let set_file_type_index: extern "system" fn(*mut c_void, u32) -> i32 = vtbl_fn(dlg, 5);
                        let _ = set_file_type_index(dlg, 1);
                    }
                }

                let show: extern "system" fn(*mut c_void, *mut c_void) -> i32 = vtbl_fn(dlg, 3);
                let hr_show = show(dlg, ptr::null_mut());
                if hr_show == HRESULT_CANCELLED {
                    return Ok(None);
                }
                if hr_show < 0 {
                    return Err(format!("打开系统另存为窗口失败 (0x{:08x})", hr_show as u32));
                }

                let get_result: extern "system" fn(*mut c_void, *mut *mut c_void) -> i32 = vtbl_fn(dlg, 20);
                let mut item: *mut c_void = ptr::null_mut();
                let hr_res = get_result(dlg, &mut item);
                if hr_res < 0 || item.is_null() {
                    return Ok(None);
                }
                let chosen = shell_item_path(item);
                com_release(item);
                Ok(chosen)
            })();

            com_release(dlg);
            result
        }
    }
}

#[tauri::command]
pub async fn import_pick_folder(
    title: Option<String>,
    initial_dir: Option<String>,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(windows)]
        {
            let desc = title
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or("选择要导入的笔记文件夹（支持 Obsidian 仓库根目录）");
            let picked = native_win_dialog::pick_open_dialog(
                desc,
                true,
                false,
                initial_dir.as_deref(),
                None,
            )?;
            Ok(picked.into_iter().next())
        }
        #[cfg(not(windows))]
        {
            let _ = (title, initial_dir);
            Err("当前系统暂不支持原生文件夹选择框".to_string())
        }
    })
    .await
    .map_err(|e| format!("后台任务执行失败：{e}"))?
}

#[tauri::command]
pub async fn import_pick_files(
    title: Option<String>,
    filter: String,
    multi: Option<bool>,
) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(windows)]
        {
            let desc = title
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or("选择要导入的文件");
            native_win_dialog::pick_open_dialog(
                desc,
                false,
                multi.unwrap_or(false),
                None,
                Some(&filter),
            )
        }
        #[cfg(not(windows))]
        {
            let _ = (title, filter, multi);
            Err("当前系统暂不支持原生文件选择框".to_string())
        }
    })
    .await
    .map_err(|e| format!("后台任务执行失败：{e}"))?
}

#[tauri::command]
pub async fn save_file_as(
    title: Option<String>,
    default_name: String,
    default_ext: Option<String>,
    filter: Option<String>,
    base64_data: String,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = crate::vault::base64_decode(&base64_data)?;
        if bytes.len() > 512 * 1024 * 1024 {
            return Err("文件体积超出 512 MiB 本地限制".to_string());
        }
        #[cfg(windows)]
        {
            let desc = title
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or("另存为");
            let chosen = native_win_dialog::pick_save_dialog(
                desc,
                &default_name,
                default_ext.as_deref(),
                filter.as_deref(),
            )?;
            let Some(path) = chosen else {
                return Ok(None);
            };
            std::fs::write(&path, &bytes).map_err(|e| format!("保存文件失败：{e}"))?;
            Ok(Some(path))
        }
        #[cfg(not(windows))]
        {
            let _ = (title, default_name, default_ext, filter, bytes);
            Err("当前系统暂不支持原生另存为对话框".to_string())
        }
    })
    .await
    .map_err(|e| format!("后台任务执行失败：{e}"))?
}

#[tauri::command]
pub async fn import_scan_folder(root_dir: String) -> Result<ScannedFolderResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = validate_existing_root(&root_dir)?;
        let is_obsidian_vault = root.join(".obsidian").is_dir();
        let root_name = root
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "导入仓库".to_string());
        let normalized_root = root.to_string_lossy().to_string();
        let mut files = Vec::new();
        let mut non_doc_count = 0usize;
        let mut truncated = false;
        let mut skipped_symlinks = 0usize;
        walk_dir_recursive(&root, &root, 0, &mut files, &mut non_doc_count, &mut truncated, &mut skipped_symlinks);
        files.sort_by(|a, b| a.rel_path.cmp(&b.rel_path));
        Ok(ScannedFolderResult {
            root_name,
            normalized_root,
            is_obsidian_vault,
            files,
            truncated,
            skipped_symlinks,
        })
    })
    .await
    .map_err(|e| format!("后台任务执行失败：{e}"))?
}

#[tauri::command]
pub async fn import_read_file_text(root_dir: String, rel_path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = validate_existing_root(&root_dir)?;
        let target = resolve_safe_rel_path(&root, &rel_path)?;
        let meta = std::fs::metadata(&target).map_err(|e| format!("读取文件信息失败：{e}"))?;
        if meta.len() > MAX_TEXT_BYTES {
            return Err("文本文件超过 16 MiB 限制".to_string());
        }
        let bytes = std::fs::read(&target).map_err(|e| format!("读取文件失败：{e}"))?;
        Ok(decode_text_bytes(&bytes))
    })
    .await
    .map_err(|e| format!("后台任务执行失败：{e}"))?
}

#[tauri::command]
pub async fn import_read_file_bytes(root_dir: String, rel_path: String) -> Result<Vec<u8>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = validate_existing_root(&root_dir)?;
        let target = resolve_safe_rel_path(&root, &rel_path)?;
        let meta = std::fs::metadata(&target).map_err(|e| format!("读取文件信息失败：{e}"))?;
        if meta.len() > MAX_BINARY_BYTES {
            return Err("附件文件超过 50 MiB 限制".to_string());
        }
        std::fs::read(&target).map_err(|e| format!("读取文件失败：{e}"))
    })
    .await
    .map_err(|e| format!("后台任务执行失败：{e}"))?
}

#[tauri::command]
pub async fn import_read_file_base64(root_dir: String, rel_path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = validate_existing_root(&root_dir)?;
        let target = resolve_safe_rel_path(&root, &rel_path)?;
        let meta = std::fs::metadata(&target).map_err(|e| format!("读取文件信息失败：{e}"))?;
        if meta.len() > MAX_BINARY_BYTES {
            return Err("附件文件超过 50 MiB 限制".to_string());
        }
        let bytes = std::fs::read(&target).map_err(|e| format!("读取文件失败：{e}"))?;
        Ok(crate::vault::base64_encode(&bytes))
    })
    .await
    .map_err(|e| format!("后台任务执行失败：{e}"))?
}

#[tauri::command]
pub async fn import_stage_local_file_to_vault(
    app: tauri::AppHandle,
    root_dir: String,
    rel_path: String,
    ext: String,
) -> Result<StagedLocalAttachment, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = validate_existing_root(&root_dir)?;
        let target = resolve_safe_rel_path(&root, &rel_path)?;
        let (sha256, safe_ext, size, deduplicated, width, height) =
            crate::vault::commit_file_streaming_to_vault(&app, &target, &ext)?;
        Ok(StagedLocalAttachment {
            sha256,
            ext: safe_ext,
            size,
            deduplicated,
            width,
            height,
        })
    })
    .await
    .map_err(|e| format!("后台任务执行失败：{e}"))?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteBinaryPayload {
    pub ok: bool,
    pub status: u16,
    pub mime: String,
    pub data_base64: String,
    pub retry_after: Option<String>,
    pub error: Option<String>,
}

fn is_blocked_ip(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(v4) => {
            let [a, b, _, _] = v4.octets();
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_multicast()
                || v4.is_broadcast()
                || a == 0
                || (a == 100 && (64..=127).contains(&b))
        }
        std::net::IpAddr::V6(v6) => {
            if let Some(mapped) = v6.to_ipv4_mapped() {
                let [a, b, _, _] = mapped.octets();
                return mapped.is_loopback()
                    || mapped.is_private()
                    || mapped.is_link_local()
                    || mapped.is_unspecified()
                    || mapped.is_multicast()
                    || mapped.is_broadcast()
                    || a == 0
                    || (a == 100 && (64..=127).contains(&b));
            }
            let seg0 = v6.segments()[0];
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (seg0 & 0xffc0) == 0xfe80
                || (seg0 & 0xfe00) == 0xfc00
        }
    }
}

fn is_blocked_binary_host(url: &reqwest::Url) -> bool {
    let Some(host) = url.host_str() else {
        return true;
    };
    let lower = host.trim_matches(|c| c == '[' || c == ']').to_ascii_lowercase();
    if lower == "localhost"
        || lower.ends_with(".localhost")
        || lower == "metadata.google.internal"
        || lower == "metadata.goog"
        || lower == "169.254.169.254"
        || lower == "fd00:ec2::254"
    {
        return true;
    }
    if let Ok(ip) = lower.parse::<std::net::IpAddr>() {
        return is_blocked_ip(ip);
    }
    false
}

fn validate_binary_url(
    url: &reqwest::Url,
    is_redirect: bool,
    initial_was_https: bool,
) -> Result<(), String> {
    let scheme = url.scheme().to_ascii_lowercase();
    if scheme != "https" && scheme != "http" {
        return Err(if is_redirect {
            "重定向目标仅支持 HTTP/HTTPS".to_string()
        } else {
            "仅支持 HTTP/HTTPS 资源下载".to_string()
        });
    }
    if is_redirect && initial_was_https && scheme == "http" {
        return Err("已阻止从 HTTPS 降级重定向到明文 HTTP".to_string());
    }
    if is_blocked_binary_host(url) {
        return Err(if is_redirect {
            "已阻止重定向至本地或受保护内网地址".to_string()
        } else {
            "已阻止访问本地或受保护内网地址".to_string()
        });
    }
    Ok(())
}

fn binary_origin_tuple(url: &reqwest::Url) -> (String, String, Option<u16>) {
    (
        url.scheme().to_ascii_lowercase(),
        url.host_str().unwrap_or("").to_ascii_lowercase(),
        url.port_or_known_default(),
    )
}

fn should_strip_binary_header_on_redirect(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "authorization" | "proxy-authorization" | "cookie" | "cookie2"
    )
}

/// Custom DNS resolver pinned into the pooled `reqwest::Client` so every TCP connection
/// uses the exact `SocketAddr`s that passed SSRF/private-IP verification (zero DNS Rebinding TOCTOU).
/// Explicitly allows the user's configured local proxy hostname (e.g. `localhost:7890`) while
/// target URLs themselves are still strictly validated against private/loopback addresses.
struct SafeDnsResolver {
    allowed_proxy_hosts: std::collections::HashSet<String>,
}

impl reqwest::dns::Resolve for SafeDnsResolver {
    fn resolve(&self, name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        let host = name.as_str().to_string();
        let is_configured_proxy = self.allowed_proxy_hosts.contains(&host.to_ascii_lowercase());
        Box::pin(async move {
            let addrs: Vec<std::net::SocketAddr> = tauri::async_runtime::spawn_blocking(move || {
                use std::net::ToSocketAddrs;
                (host.as_str(), 0)
                    .to_socket_addrs()
                    .map(|it| it.collect())
                    .unwrap_or_default()
            })
            .await
            .map_err(|e| -> Box<dyn std::error::Error + Send + Sync> {
                Box::new(std::io::Error::new(std::io::ErrorKind::Other, format!("DNS 任务失败: {e}")))
            })?;
            if addrs.is_empty() {
                let err: Box<dyn std::error::Error + Send + Sync> = Box::new(std::io::Error::new(
                    std::io::ErrorKind::NotFound,
                    "无法解析远程资源域名",
                ));
                return Err(err);
            }
            if !is_configured_proxy && addrs.iter().any(|addr| is_blocked_ip(addr.ip())) {
                let err: Box<dyn std::error::Error + Send + Sync> = Box::new(std::io::Error::new(
                    std::io::ErrorKind::PermissionDenied,
                    "已阻止访问解析至本地或内网的资源地址",
                ));
                return Err(err);
            }
            let iter: reqwest::dns::Addrs = Box::new(addrs.into_iter());
            Ok(iter)
        })
    }
}

fn shared_safe_http_client() -> Result<reqwest::Client, String> {
    crate::net_proxy::shared_http_client_with_dns(45, |allowed_proxy_hosts| SafeDnsResolver {
        allowed_proxy_hosts,
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteVaultBinaryPayload {
    pub ok: bool,
    pub status: u16,
    pub mime: String,
    pub sha256: Option<String>,
    pub ext: Option<String>,
    pub size: u64,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub retry_after: Option<String>,
    pub error: Option<String>,
}

async fn fetch_remote_binary_internal(
    url: &str,
    headers: Option<std::collections::HashMap<String, String>>,
    max_bytes: usize,
) -> Result<(bool, u16, String, Option<String>, Option<String>, Vec<u8>), String> {
    const MAX_REDIRECTS: usize = 5;
    let initial_url = reqwest::Url::parse(url.trim()).map_err(|_| "资源地址格式无效".to_string())?;
    let initial_was_https = initial_url.scheme().eq_ignore_ascii_case("https");
    validate_binary_url(&initial_url, false, initial_was_https)?;

    let initial_origin = binary_origin_tuple(&initial_url);
    let client = shared_safe_http_client()?;

    let caller_headers = headers.unwrap_or_default();
    let has_accept = caller_headers.keys().any(|k| k.eq_ignore_ascii_case("accept"));
    let has_ua = caller_headers.keys().any(|k| k.eq_ignore_ascii_case("user-agent"));

    let mut current_url = initial_url;
    let mut hops = 0usize;
    let res = loop {
        let same_origin = binary_origin_tuple(&current_url) == initial_origin;
        let mut req = client.get(current_url.clone());
        if !has_accept {
            req = req.header(reqwest::header::ACCEPT, "*/*");
        }
        if !has_ua {
            req = req.header(
                reqwest::header::USER_AGENT,
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
            );
        }
        for (k, v) in &caller_headers {
            if !same_origin && should_strip_binary_header_on_redirect(k) {
                continue;
            }
            if let (Ok(name), Ok(val)) = (
                reqwest::header::HeaderName::from_bytes(k.as_bytes()),
                reqwest::header::HeaderValue::from_str(v),
            ) {
                req = req.header(name, val);
            }
        }
        let response = req.send().await.map_err(|e| format!("下载远程资源失败：{e}"))?;
        if response.status().is_redirection() {
            if hops >= MAX_REDIRECTS {
                return Err("下载远程资源重定向次数过多".to_string());
            }
            let Some(loc) = response
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
            else {
                break response;
            };
            let next_url = current_url
                .join(loc)
                .map_err(|_| "重定向地址格式无效".to_string())?;
            validate_binary_url(&next_url, true, initial_was_https)?;
            current_url = next_url;
            hops += 1;
            continue;
        }
        break response;
    };

    let status = res.status().as_u16();
    let ok = res.status().is_success();
    let mime = res
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.split(';').next().unwrap_or(s).trim().to_string())
        .unwrap_or_else(|| "application/octet-stream".to_string());
    let retry_after = res
        .headers()
        .get(reqwest::header::RETRY_AFTER)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_string());

    if !ok {
        let err_body = res.text().await.unwrap_or_default();
        let trimmed = err_body.trim();
        let snippet: String = trimmed.chars().take(240).collect();
        let error = if snippet.is_empty() {
            None
        } else {
            Some(snippet)
        };
        return Ok((false, status, mime, retry_after, error, Vec::new()));
    }
    if let Some(len) = res.content_length() {
        if len > max_bytes as u64 {
            return Err(format!("远程资源体积超过 {} MiB 限制", max_bytes / (1024 * 1024)));
        }
    }
    let raw_bytes = res.bytes().await.map_err(|e| format!("读取远程资源失败：{e}"))?;
    if raw_bytes.len() > max_bytes {
        return Err(format!("远程资源体积超过 {} MiB 限制", max_bytes / (1024 * 1024)));
    }
    let mut final_mime = mime;
    let final_bytes = if crate::win_image_convert::needs_legacy_image_conversion(&final_mime, &raw_bytes) {
        let raw_vec = raw_bytes.to_vec();
        match tauri::async_runtime::spawn_blocking(move || {
            crate::win_image_convert::convert_legacy_image_to_png(&raw_vec)
        })
        .await
        .ok()
        .flatten()
        {
            Some(png_bytes) => {
                final_mime = "image/png".to_string();
                png_bytes
            }
            None => raw_bytes.to_vec(),
        }
    } else {
        raw_bytes.to_vec()
    };
    Ok((true, status, final_mime, retry_after, None, final_bytes))
}

/// Fetch binary resources (e.g., OneNote Graph images/attachments) with custom headers such as Bearer token.
/// Manually follows up to 5 redirects and strips auth/cookie headers on cross-origin redirects.
#[tauri::command]
pub async fn fetch_remote_binary(
    url: String,
    headers: Option<std::collections::HashMap<String, String>>,
) -> Result<RemoteBinaryPayload, String> {
    const MAX_BYTES: usize = 25 * 1024 * 1024;
    let (ok, status, mime, retry_after, error, bytes) =
        fetch_remote_binary_internal(&url, headers, MAX_BYTES).await?;
    Ok(RemoteBinaryPayload {
        ok,
        status,
        mime,
        data_base64: if ok { crate::vault::base64_encode(&bytes) } else { String::new() },
        retry_after,
        error,
    })
}

fn infer_ext_from_mime_or_hint(mime: &str, hint_ext: Option<&str>) -> String {
    if let Some(h) = hint_ext {
        let clean = crate::vault::sanitize_ext(h);
        if clean != "bin" {
            return clean;
        }
    }
    let m = mime.to_ascii_lowercase();
    if m.contains("png") { return "png".to_string(); }
    if m.contains("jpeg") || m.contains("jpg") { return "jpg".to_string(); }
    if m.contains("webp") { return "webp".to_string(); }
    if m.contains("gif") { return "gif".to_string(); }
    if m.contains("bmp") { return "bmp".to_string(); }
    if m.contains("pdf") { return "pdf".to_string(); }
    "bin".to_string()
}

/// Download a remote resource directly into the local attachment vault (zero Base64 IPC round-trip).
#[tauri::command]
pub async fn fetch_remote_binary_to_vault(
    app: tauri::AppHandle,
    url: String,
    headers: Option<std::collections::HashMap<String, String>>,
    ext_hint: Option<String>,
) -> Result<RemoteVaultBinaryPayload, String> {
    const MAX_BYTES: usize = 64 * 1024 * 1024;
    let (ok, status, mime, retry_after, error, bytes) =
        fetch_remote_binary_internal(&url, headers, MAX_BYTES).await?;
    if !ok {
        return Ok(RemoteVaultBinaryPayload {
            ok: false,
            status,
            mime,
            sha256: None,
            ext: None,
            size: 0,
            width: None,
            height: None,
            retry_after,
            error,
        });
    }
    let dims = crate::vault::parse_image_dimensions(&bytes);
    let effective_hint = ext_hint.as_deref().filter(|h| {
        !(mime.eq_ignore_ascii_case("image/png")
            && matches!(
                h.trim().trim_start_matches('.').to_ascii_lowercase().as_str(),
                "emf" | "wmf" | "tiff" | "tif"
            ))
    });
    let ext_to_use = infer_ext_from_mime_or_hint(&mime, effective_hint);
    let (sha256, safe_ext, size, _dedup) = tauri::async_runtime::spawn_blocking(move || {
        crate::vault::commit_bytes_directly_to_vault(&app, &bytes, &ext_to_use)
    })
    .await
    .map_err(|e| format!("写入本地附件库任务异常：{e}"))??;
    Ok(RemoteVaultBinaryPayload {
        ok: true,
        status,
        mime,
        sha256: Some(sha256),
        ext: Some(safe_ext),
        size,
        width: dims.map(|d| d.0),
        height: dims.map(|d| d.1),
        retry_after,
        error: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn skips_hidden_and_system_entries() {
        assert!(should_skip_name(".obsidian"));
        assert!(should_skip_name(".git"));
        assert!(should_skip_name("node_modules"));
        assert!(should_skip_name("Thumbs.db"));
        assert!(!should_skip_name("01_架构设计.md"));
    }

    #[test]
    fn validates_binary_url_and_blocks_downgrade_or_private_hosts() {
        let https = reqwest::Url::parse(&format!("{}://{}", "https", "example.com/item")).unwrap();
        assert!(validate_binary_url(&https, false, true).is_ok());
        let http = reqwest::Url::parse(&format!("{}://{}", "http", "example.com/item")).unwrap();
        assert!(validate_binary_url(&http, true, true).is_err());
        let local = reqwest::Url::parse(&format!("{}://{}", "https", "127.0.0.1/secret")).unwrap();
        assert!(validate_binary_url(&local, false, true).is_err());
        assert_eq!(infer_ext_from_mime_or_hint("image/webp", None), "webp");
        assert_eq!(infer_ext_from_mime_or_hint("application/octet-stream", Some("pdf")), "pdf");
    }

    #[test]
    fn decodes_bom_and_utf16_text_bytes() {
        assert_eq!(decode_text_bytes(b"\xEF\xBB\xBFhello"), "hello");
        let utf16_le = [0xFFu8, 0xFE, b'H', 0, b'i', 0];
        assert_eq!(decode_text_bytes(&utf16_le), "Hi");
        let utf16_be = [0xFEu8, 0xFF, 0, b'O', 0, b'K'];
        assert_eq!(decode_text_bytes(&utf16_be), "OK");
        assert_eq!(decode_text_bytes(b"ab\0cd"), "abcd");
    }

    #[test]
    fn blocks_private_and_mapped_ips_for_ssrf() {
        assert!(is_blocked_ip("127.0.0.1".parse().unwrap()));
        assert!(is_blocked_ip("10.0.0.5".parse().unwrap()));
        assert!(is_blocked_ip("192.168.1.1".parse().unwrap()));
        assert!(is_blocked_ip("100.64.0.1".parse().unwrap()));
        assert!(is_blocked_ip("169.254.169.254".parse().unwrap()));
        assert!(is_blocked_ip("::1".parse().unwrap()));
        assert!(is_blocked_ip("::ffff:127.0.0.1".parse().unwrap()));
        assert!(!is_blocked_ip("8.8.8.8".parse().unwrap()));
    }
}
