use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Manager};

static SECURE_STORE_LOCK: Mutex<()> = Mutex::new(());

fn secure_store_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("无法获取应用本地数据目录：{e}"))?;
    fs::create_dir_all(&dir).map_err(|e| format!("无法创建数据目录：{e}"))?;
    Ok(dir.join("secure_store.json"))
}

fn hex_encode(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

fn hex_decode(input: &str) -> Result<Vec<u8>, String> {
    let s = input.trim();
    if s.len() % 2 != 0 {
        return Err("无效的十六进制密文长度".to_string());
    }
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len() / 2);
    let val = |c: u8| -> Result<u8, String> {
        match c {
            b'0'..=b'9' => Ok(c - b'0'),
            b'a'..=b'f' => Ok(c - b'a' + 10),
            b'A'..=b'F' => Ok(c - b'A' + 10),
            _ => Err("无效的十六进制字符".to_string()),
        }
    };
    for pair in bytes.chunks_exact(2) {
        out.push((val(pair[0])? << 4) | val(pair[1])?);
    }
    Ok(out)
}

#[cfg(windows)]
mod dpapi {
    use std::ptr;

    #[repr(C)]
    struct CryptIntegerBlob {
        cb_data: u32,
        pb_data: *mut u8,
    }

    const CRYPTPROTECT_UI_FORBIDDEN: u32 = 0x1;

    #[link(name = "crypt32")]
    extern "system" {
        fn CryptProtectData(
            p_data_in: *const CryptIntegerBlob,
            sz_data_descr: *const u16,
            p_optional_entropy: *const CryptIntegerBlob,
            pv_reserved: *mut core::ffi::c_void,
            p_prompt_struct: *mut core::ffi::c_void,
            dw_flags: u32,
            p_data_out: *mut CryptIntegerBlob,
        ) -> i32;

        fn CryptUnprotectData(
            p_data_in: *const CryptIntegerBlob,
            ppsz_data_descr: *mut *mut u16,
            p_optional_entropy: *const CryptIntegerBlob,
            pv_reserved: *mut core::ffi::c_void,
            p_prompt_struct: *mut core::ffi::c_void,
            dw_flags: u32,
            p_data_out: *mut CryptIntegerBlob,
        ) -> i32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn LocalFree(h_mem: *mut core::ffi::c_void) -> *mut core::ffi::c_void;
    }

    pub fn protect(plain: &[u8]) -> Result<Vec<u8>, String> {
        let mut input_buf = plain.to_vec();
        let data_in = CryptIntegerBlob {
            cb_data: u32::try_from(input_buf.len()).map_err(|_| "凭据数据过大".to_string())?,
            pb_data: input_buf.as_mut_ptr(),
        };
        let mut data_out = CryptIntegerBlob {
            cb_data: 0,
            pb_data: ptr::null_mut(),
        };
        let ok = unsafe {
            CryptProtectData(
                &data_in,
                ptr::null(),
                ptr::null(),
                ptr::null_mut(),
                ptr::null_mut(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut data_out,
            )
        };
        if ok == 0 || data_out.pb_data.is_null() {
            return Err("Windows DPAPI 加密失败".to_string());
        }
        let encrypted = unsafe {
            let slice = std::slice::from_raw_parts(data_out.pb_data, data_out.cb_data as usize);
            let out = slice.to_vec();
            LocalFree(data_out.pb_data as *mut core::ffi::c_void);
            out
        };
        Ok(encrypted)
    }

    pub fn unprotect(cipher: &[u8]) -> Result<Vec<u8>, String> {
        let mut input_buf = cipher.to_vec();
        let data_in = CryptIntegerBlob {
            cb_data: u32::try_from(input_buf.len()).map_err(|_| "密文数据过大".to_string())?,
            pb_data: input_buf.as_mut_ptr(),
        };
        let mut data_out = CryptIntegerBlob {
            cb_data: 0,
            pb_data: ptr::null_mut(),
        };
        let ok = unsafe {
            CryptUnprotectData(
                &data_in,
                ptr::null_mut(),
                ptr::null(),
                ptr::null_mut(),
                ptr::null_mut(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut data_out,
            )
        };
        if ok == 0 || data_out.pb_data.is_null() {
            return Err("Windows DPAPI 解密失败".to_string());
        }
        let plain = unsafe {
            let slice = std::slice::from_raw_parts(data_out.pb_data, data_out.cb_data as usize);
            let out = slice.to_vec();
            LocalFree(data_out.pb_data as *mut core::ffi::c_void);
            out
        };
        Ok(plain)
    }
}

fn encrypt_value(plain: &str) -> Result<String, String> {
    #[cfg(windows)]
    {
        let encrypted = dpapi::protect(plain.as_bytes())?;
        Ok(format!("dpapi:{}", hex_encode(&encrypted)))
    }
    #[cfg(not(windows))]
    {
        let _ = plain;
        Err("当前非 Windows 平台暂未接入系统钥匙串，已禁止明文保存敏感凭据".to_string())
    }
}

fn decrypt_value(stored: &str) -> Result<String, String> {
    #[cfg(windows)]
    if let Some(hex_body) = stored.strip_prefix("dpapi:") {
        let cipher = hex_decode(hex_body)?;
        let plain = dpapi::unprotect(&cipher)?;
        return String::from_utf8(plain).map_err(|_| "解密后的凭据编码无效".to_string());
    }
    let _ = stored;
    Err("不支持的凭据格式（已拒绝读取明文凭据）".to_string())
}

fn read_store_map(path: &Path) -> HashMap<String, String> {
    match fs::read_to_string(path) {
        Ok(raw) => serde_json::from_str::<HashMap<String, String>>(&raw).unwrap_or_default(),
        Err(_) => HashMap::new(),
    }
}

fn write_store_map(path: &Path, map: &HashMap<String, String>) -> Result<(), String> {
    let serialized = serde_json::to_string_pretty(map).map_err(|e| format!("序列化安全存储失败：{e}"))?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, serialized.as_bytes()).map_err(|e| format!("写入临时安全存储失败：{e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
    }
    fs::rename(&tmp, path).map_err(|e| format!("替换安全存储文件失败：{e}"))
}

#[tauri::command]
pub fn secure_set(app: AppHandle, key: String, value: String) -> Result<(), String> {
    let trimmed = key.trim();
    if trimmed.is_empty() {
        return Err("缺少安全存储键".to_string());
    }
    let _guard = SECURE_STORE_LOCK.lock().map_err(|_| "安全存储锁异常".to_string())?;
    let path = secure_store_path(&app)?;
    let mut map = read_store_map(&path);
    let encoded = encrypt_value(&value)?;
    map.insert(trimmed.to_string(), encoded);
    write_store_map(&path, &map)
}

#[tauri::command]
pub fn secure_get(app: AppHandle, key: String) -> Result<Option<String>, String> {
    let trimmed = key.trim();
    if trimmed.is_empty() {
        return Err("缺少安全存储键".to_string());
    }
    let _guard = SECURE_STORE_LOCK.lock().map_err(|_| "安全存储锁异常".to_string())?;
    let path = secure_store_path(&app)?;
    let mut map = read_store_map(&path);
    let Some(stored) = map.get(trimmed).cloned() else {
        return Ok(None);
    };
    match decrypt_value(&stored) {
        Ok(plain) => Ok(Some(plain)),
        Err(_) => {
            map.remove(trimmed);
            let _ = write_store_map(&path, &map);
            Ok(None)
        }
    }
}

#[tauri::command]
pub fn secure_remove(app: AppHandle, key: String) -> Result<(), String> {
    let trimmed = key.trim();
    if trimmed.is_empty() {
        return Err("缺少安全存储键".to_string());
    }
    let _guard = SECURE_STORE_LOCK.lock().map_err(|_| "安全存储锁异常".to_string())?;
    let path = secure_store_path(&app)?;
    let mut map = read_store_map(&path);
    if map.remove(trimmed).is_some() {
        write_store_map(&path, &map)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hex_roundtrip_works() {
        let sample = b"hello-xingyuenote-\x00\xff";
        let encoded = hex_encode(sample);
        assert_eq!(hex_decode(&encoded).unwrap(), sample);
    }

    #[test]
    fn encrypt_decrypt_roundtrip_works() {
        let secret = "webdav-super-secret-密码-2026";
        #[cfg(windows)]
        {
            let encrypted = encrypt_value(secret).unwrap();
            assert_ne!(encrypted, secret);
            assert!(encrypted.starts_with("dpapi:"));
            assert_eq!(decrypt_value(&encrypted).unwrap(), secret);
            assert!(decrypt_value("plain:68656c6c6f").is_err());
        }
        #[cfg(not(windows))]
        {
            assert!(encrypt_value(secret).is_err());
            assert!(decrypt_value("plain:68656c6c6f").is_err());
        }
    }
}
