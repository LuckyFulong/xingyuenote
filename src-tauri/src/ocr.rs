use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::Manager;

const MAX_OCR_IMAGE_BYTES: usize = 16 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OcrWordBox {
    pub text: String,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OcrTextBox {
    pub text: String,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub words: Vec<OcrWordBox>,
}

#[derive(Debug, Serialize)]
pub struct NativeOcrResult {
    pub text: String,
    pub language: String,
    pub engine: String,
    pub boxes: Vec<OcrTextBox>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RapidOcrStatus {
    pub installed: bool,
    pub dir: String,
    pub exe_path: Option<String>,
    pub size_bytes: u64,
    pub version_hint: String,
}

fn extension_for_mime(mime: &str) -> Result<&'static str, String> {
    let clean = mime
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    match clean.as_str() {
        "image/png" => Ok("png"),
        "image/jpeg" | "image/jpg" => Ok("jpg"),
        "image/webp" => Ok("webp"),
        "image/bmp" => Ok("bmp"),
        "image/gif" => Ok("gif"),
        "" => Ok("png"),
        other => Err(format!("暂不支持该图片格式的本地 OCR：{}", other)),
    }
}

fn decode_base64_payload(input: &str) -> Result<Vec<u8>, String> {
    let trimmed = input
        .trim()
        .strip_prefix("data:")
        .and_then(|rest| rest.split_once(',').map(|(_, b64)| b64))
        .unwrap_or(input.trim());

    let mut out = Vec::with_capacity((trimmed.len() * 3) / 4);
    let mut buf: u32 = 0;
    let mut bits: u32 = 0;

    for byte in trimmed.bytes() {
        if byte.is_ascii_whitespace() {
            continue;
        }
        if byte == b'=' {
            break;
        }
        let val = match byte {
            b'A'..=b'Z' => (byte - b'A') as u32,
            b'a'..=b'z' => (byte - b'a' + 26) as u32,
            b'0'..=b'9' => (byte - b'0' + 52) as u32,
            b'+' => 62,
            b'/' => 63,
            _ => return Err("图片 Base64 数据格式无效".to_string()),
        };
        buf = (buf << 6) | val;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xff) as u8);
            if out.len() > MAX_OCR_IMAGE_BYTES {
                return Err("图片超过本地 OCR 16MB 大小限制".to_string());
            }
        }
    }
    if out.is_empty() {
        return Err("图片数据为空".to_string());
    }
    Ok(out)
}

fn encode_powershell_utf16le_base64(script: &str) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut bytes = Vec::with_capacity(script.len() * 2);
    for unit in script.encode_utf16() {
        bytes.extend_from_slice(&unit.to_le_bytes());
    }
    let mut out = String::with_capacity(((bytes.len() + 2) / 3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3f) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((triple >> 6) & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(triple & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

fn round4(v: f64) -> f64 {
    (v.clamp(0.0, 1.0) * 10000.0).round() / 10000.0
}

/// Lightweight header-only dimension probe for PNG, JPEG, GIF, BMP, and WebP.
fn probe_image_dimensions(bytes: &[u8]) -> Option<(f64, f64)> {
    // PNG: signature + IHDR width/height at offsets 16..24
    if bytes.len() >= 24 && &bytes[0..8] == b"\x89PNG\r\n\x1a\n" {
        let w = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
        let h = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
        if w > 0 && h > 0 {
            return Some((w as f64, h as f64));
        }
    }
    // GIF: GIF87a / GIF89a width/height at offsets 6..10
    if bytes.len() >= 10 && (&bytes[0..6] == b"GIF87a" || &bytes[0..6] == b"GIF89a") {
        let w = u16::from_le_bytes([bytes[6], bytes[7]]);
        let h = u16::from_le_bytes([bytes[8], bytes[9]]);
        if w > 0 && h > 0 {
            return Some((w as f64, h as f64));
        }
    }
    // BMP: BM + DIB header width/height at offsets 18..26
    if bytes.len() >= 26 && &bytes[0..2] == b"BM" {
        let w = i32::from_le_bytes([bytes[18], bytes[19], bytes[20], bytes[21]]).unsigned_abs();
        let h = i32::from_le_bytes([bytes[22], bytes[23], bytes[24], bytes[25]]).unsigned_abs();
        if w > 0 && h > 0 {
            return Some((w as f64, h as f64));
        }
    }
    // JPEG: scan SOF markers
    if bytes.len() >= 4 && bytes[0] == 0xFF && bytes[1] == 0xD8 {
        let mut i = 2usize;
        while i + 9 < bytes.len() {
            if bytes[i] != 0xFF {
                i += 1;
                continue;
            }
            while i < bytes.len() && bytes[i] == 0xFF {
                i += 1;
            }
            if i >= bytes.len() {
                break;
            }
            let marker = bytes[i];
            i += 1;
            if marker == 0xD9 || marker == 0xDA {
                break;
            }
            if i + 2 > bytes.len() {
                break;
            }
            let seg_len = u16::from_be_bytes([bytes[i], bytes[i + 1]]) as usize;
            if seg_len < 2 || i + seg_len > bytes.len() {
                break;
            }
            let is_sof = matches!(
                marker,
                0xC0 | 0xC1 | 0xC2 | 0xC3 | 0xC5 | 0xC6 | 0xC7 | 0xC9 | 0xCA | 0xCB | 0xCD | 0xCE | 0xCF
            );
            if is_sof && i + 7 < bytes.len() {
                let h = u16::from_be_bytes([bytes[i + 3], bytes[i + 4]]);
                let w = u16::from_be_bytes([bytes[i + 5], bytes[i + 6]]);
                if w > 0 && h > 0 {
                    return Some((w as f64, h as f64));
                }
            }
            i += seg_len;
        }
    }
    // WebP (VP8X / VP8 / VP8L)
    if bytes.len() >= 30 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        match &bytes[12..16] {
            b"VP8X" => {
                let w = 1 + (bytes[24] as u32 | ((bytes[25] as u32) << 8) | ((bytes[26] as u32) << 16));
                let h = 1 + (bytes[27] as u32 | ((bytes[28] as u32) << 8) | ((bytes[29] as u32) << 16));
                if w > 0 && h > 0 {
                    return Some((w as f64, h as f64));
                }
            }
            b"VP8 " if bytes.len() >= 30 && &bytes[23..26] == b"\x9d\x01\x2a" => {
                let w = u16::from_le_bytes([bytes[26], bytes[27]]) & 0x3fff;
                let h = u16::from_le_bytes([bytes[28], bytes[29]]) & 0x3fff;
                if w > 0 && h > 0 {
                    return Some((w as f64, h as f64));
                }
            }
            b"VP8L" if bytes.len() >= 25 && bytes[20] == 0x2f => {
                let bits = u32::from_le_bytes([bytes[21], bytes[22], bytes[23], bytes[24]]);
                let w = (bits & 0x3fff) + 1;
                let h = ((bits >> 14) & 0x3fff) + 1;
                if w > 0 && h > 0 {
                    return Some((w as f64, h as f64));
                }
            }
            _ => {}
        }
    }
    None
}

fn rapidocr_root_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法获取应用数据目录：{}", e))?;
    Ok(base.join("ocr").join("rapidocr"))
}

fn find_rapidocr_exe(dir: &Path) -> Option<PathBuf> {
    if !dir.exists() {
        return None;
    }
    let candidates = [
        dir.join("RapidOCR-json.exe"),
        dir.join("RapidOCR-json").join("RapidOCR-json.exe"),
        dir.join("rapidocr-json.exe"),
    ];
    for c in candidates {
        if c.is_file() {
            return Some(c);
        }
    }
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_dir() {
                let nested = p.join("RapidOCR-json.exe");
                if nested.is_file() {
                    return Some(nested);
                }
            }
        }
    }
    None
}

fn dir_size_bytes(dir: &Path) -> u64 {
    let mut total = 0u64;
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_dir() {
                total = total.saturating_add(dir_size_bytes(&p));
            } else if let Ok(meta) = p.metadata() {
                total = total.saturating_add(meta.len());
            }
        }
    }
    total
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    fs::create_dir_all(dst).map_err(|e| format!("创建目录失败：{}", e))?;
    for entry in fs::read_dir(src).map_err(|e| format!("读取目录失败：{}", e))? {
        let entry = entry.map_err(|e| format!("读取目录项失败：{}", e))?;
        let from = entry.path();
        let to = dst.join(entry.file_name());
        if from.is_dir() {
            copy_dir_recursive(&from, &to)?;
        } else {
            fs::copy(&from, &to).map_err(|e| format!("复制文件失败：{}", e))?;
        }
    }
    Ok(())
}

fn parse_rapidocr_json_output(raw: &str, img_dims: Option<(f64, f64)>) -> Result<NativeOcrResult, String> {
    let mut parsed_obj: Option<serde_json::Value> = None;
    for line in raw.lines().rev() {
        let trimmed = line.trim();
        if trimmed.starts_with('{') && trimmed.ends_with('}') {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(trimmed) {
                if v.get("code").is_some() {
                    parsed_obj = Some(v);
                    break;
                }
            }
        }
    }
    let val = parsed_obj.ok_or_else(|| "未能解析 RapidOCR 离线引擎返回的结果".to_string())?;
    let code = val.get("code").and_then(|v| v.as_i64()).unwrap_or(-1);
    if code == 101 {
        return Ok(NativeOcrResult {
            text: String::new(),
            language: "zh-Hans-CN".to_string(),
            engine: "rapidocr-offline".to_string(),
            boxes: Vec::new(),
        });
    }
    if code != 100 {
        let msg = val.get("data").and_then(|v| v.as_str()).unwrap_or("未知错误");
        return Err(format!("RapidOCR 离线识别失败（code={}）：{}", code, msg));
    }

    let mut lines = Vec::new();
    let mut boxes = Vec::new();
    let (img_w, img_h) = img_dims.unwrap_or((0.0, 0.0));

    if let Some(items) = val.get("data").and_then(|v| v.as_array()) {
        for item in items {
            let text = item.get("text").and_then(|v| v.as_str()).unwrap_or("").trim();
            if text.is_empty() {
                continue;
            }
            lines.push(text.to_string());
            if img_w > 0.0 && img_h > 0.0 {
                if let Some(pts) = item.get("box").and_then(|v| v.as_array()) {
                    let mut min_x = f64::INFINITY;
                    let mut min_y = f64::INFINITY;
                    let mut max_x = f64::NEG_INFINITY;
                    let mut max_y = f64::NEG_INFINITY;
                    for pt in pts {
                        if let Some(pair) = pt.as_array() {
                            if pair.len() >= 2 {
                                if let (Some(px), Some(py)) = (pair[0].as_f64(), pair[1].as_f64()) {
                                    min_x = min_x.min(px);
                                    min_y = min_y.min(py);
                                    max_x = max_x.max(px);
                                    max_y = max_y.max(py);
                                }
                            }
                        }
                    }
                    if min_x.is_finite() && max_x > min_x && max_y > min_y {
                        boxes.push(OcrTextBox {
                            text: text.to_string(),
                            x: round4(min_x / img_w),
                            y: round4(min_y / img_h),
                            w: round4((max_x - min_x) / img_w),
                            h: round4((max_y - min_y) / img_h),
                            words: Vec::new(),
                        });
                    }
                }
            }
        }
    }

    Ok(NativeOcrResult {
        text: lines.join("\n"),
        language: "zh-Hans-CN".to_string(),
        engine: "rapidocr-offline".to_string(),
        boxes,
    })
}

#[cfg(target_os = "windows")]
fn run_rapidocr_offline(exe_path: &Path, image_path: &Path, img_dims: Option<(f64, f64)>) -> Result<NativeOcrResult, String> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let work_dir = exe_path.parent().unwrap_or_else(|| Path::new("."));
    let output = Command::new(exe_path)
        .current_dir(work_dir)
        .arg("--image_path")
        .arg(image_path)
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("启动 RapidOCR 离线引擎失败：{}", e))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            "RapidOCR 离线引擎执行异常".to_string()
        } else {
            format!("RapidOCR 离线引擎执行异常：{}", stderr)
        });
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    parse_rapidocr_json_output(&stdout, img_dims)
}

#[cfg(not(target_os = "windows"))]
fn run_rapidocr_offline(_exe_path: &Path, _image_path: &Path, _img_dims: Option<(f64, f64)>) -> Result<NativeOcrResult, String> {
    Err("RapidOCR 离线包当前仅支持 Windows 桌面端".to_string())
}

#[cfg(target_os = "windows")]
fn run_windows_winrt_ocr(image_path: &PathBuf, preferred_lang: Option<&str>) -> Result<NativeOcrResult, String> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let lang = preferred_lang
        .map(|s| s.trim())
        .filter(|s| !s.is_empty() && s.len() <= 24 && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'))
        .unwrap_or("zh-Hans-CN");

    let script = r#"
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$imgPath = $env:MYNOTE_OCR_PATH
$prefLang = $env:MYNOTE_OCR_LANG
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType = WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Globalization.Language, Windows.Globalization, ContentType = WindowsRuntime]

$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]
function Await-WinRT($op, $resultType) {
  $task = $asTaskGeneric.MakeGenericMethod($resultType).Invoke($null, @($op))
  $task.Wait() | Out-Null
  return $task.Result
}
function Clamp01([double]$v) {
  [Math]::Round([Math]::Max([double]0.0, [Math]::Min([double]1.0, $v)), 4)
}

$engine = $null
if ($prefLang) {
  try {
    $l = [Windows.Globalization.Language]::new($prefLang)
    if ([Windows.Media.Ocr.OcrEngine]::IsLanguageSupported($l)) {
      $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($l)
    }
  } catch {}
}
if (-not $engine) {
  $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
}
if (-not $engine) {
  throw '系统未安装可用的 Windows OCR 语言包'
}

$file = Await-WinRT ([Windows.Storage.StorageFile]::GetFileFromPathAsync($imgPath)) ([Windows.Storage.StorageFile])
$stream = Await-WinRT ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
try {
  $decoder = Await-WinRT ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
  $bitmap = Await-WinRT ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
  $bw = [double]$bitmap.PixelWidth
  $bh = [double]$bitmap.PixelHeight
  $res = Await-WinRT ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
  $lines = @()
  $boxes = @()
  foreach ($line in $res.Lines) {
    $lines += $line.Text
    if ($bw -gt 0 -and $bh -gt 0) {
      $minX = [double]::PositiveInfinity
      $minY = [double]::PositiveInfinity
      $maxX = [double]::NegativeInfinity
      $maxY = [double]::NegativeInfinity
      $lineWords = @()
      foreach ($w in $line.Words) {
        $r = $w.BoundingRect
        if ($r.X -lt $minX) { $minX = $r.X }
        if ($r.Y -lt $minY) { $minY = $r.Y }
        if (($r.X + $r.Width) -gt $maxX) { $maxX = $r.X + $r.Width }
        if (($r.Y + $r.Height) -gt $maxY) { $maxY = $r.Y + $r.Height }
        if ($r.Width -gt 0 -and $r.Height -gt 0 -and $w.Text) {
          $lineWords += @{
            text = $w.Text
            x = Clamp01 ($r.X / $bw)
            y = Clamp01 ($r.Y / $bh)
            w = Clamp01 ($r.Width / $bw)
            h = Clamp01 ($r.Height / $bh)
          }
        }
      }
      if ($maxX -gt $minX -and $maxY -gt $minY) {
        $boxes += @{
          text = $line.Text
          x = Clamp01 ($minX / $bw)
          y = Clamp01 ($minY / $bh)
          w = Clamp01 (($maxX - $minX) / $bw)
          h = Clamp01 (($maxY - $minY) / $bh)
          words = $lineWords
        }
      }
    }
  }
  $out = @{
    text = ($lines -join [char]10)
    language = $engine.RecognizerLanguage.LanguageTag
    boxes = $boxes
  }
  [Console]::Out.Write(($out | ConvertTo-Json -Depth 6 -Compress))
} finally {
  if ($stream) { $stream.Dispose() }
}
"#;

    let encoded = encode_powershell_utf16le_base64(script);
    let output = Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-OutputFormat", "Text", "-EncodedCommand", &encoded])
        .env("MYNOTE_OCR_PATH", image_path)
        .env("MYNOTE_OCR_LANG", lang)
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("启动 Windows OCR 失败：{}", e))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            "Windows 本地 OCR 识别失败".to_string()
        } else {
            format!("Windows 本地 OCR 识别失败：{}", stderr)
        });
    }

    let raw_stdout = String::from_utf8_lossy(&output.stdout);
    let stdout = raw_stdout.trim().trim_start_matches('\u{feff}').trim();
    let parsed: serde_json::Value = serde_json::from_str(stdout)
        .map_err(|_| "解析 Windows OCR 返回结果失败".to_string())?;
    let text = parsed
        .get("text")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let language = parsed
        .get("language")
        .and_then(|v| v.as_str())
        .unwrap_or(lang)
        .to_string();
    let mut boxes = Vec::new();
    let parse_word = |item: &serde_json::Value| -> Option<OcrWordBox> {
        let bt = item.get("text").and_then(|v| v.as_str())?;
        let x = item.get("x").and_then(|v| v.as_f64())?;
        let y = item.get("y").and_then(|v| v.as_f64())?;
        let w = item.get("w").and_then(|v| v.as_f64())?;
        let h = item.get("h").and_then(|v| v.as_f64())?;
        Some(OcrWordBox {
            text: bt.to_string(),
            x: round4(x),
            y: round4(y),
            w: round4(w),
            h: round4(h),
        })
    };
    let parse_box = |item: &serde_json::Value| -> Option<OcrTextBox> {
        let bt = item.get("text").and_then(|v| v.as_str())?;
        let x = item.get("x").and_then(|v| v.as_f64())?;
        let y = item.get("y").and_then(|v| v.as_f64())?;
        let w = item.get("w").and_then(|v| v.as_f64())?;
        let h = item.get("h").and_then(|v| v.as_f64())?;
        let mut words = Vec::new();
        if let Some(warr) = item.get("words").and_then(|v| v.as_array()) {
            for witem in warr {
                if let Some(wb) = parse_word(witem) {
                    words.push(wb);
                }
            }
        } else if let Some(wsingle) = item.get("words") {
            if let Some(wb) = parse_word(wsingle) {
                words.push(wb);
            }
        }
        Some(OcrTextBox {
            text: bt.to_string(),
            x: round4(x),
            y: round4(y),
            w: round4(w),
            h: round4(h),
            words,
        })
    };
    if let Some(arr) = parsed.get("boxes").and_then(|v| v.as_array()) {
        for item in arr {
            if let Some(b) = parse_box(item) {
                boxes.push(b);
            }
        }
    } else if let Some(single) = parsed.get("boxes") {
        if let Some(b) = parse_box(single) {
            boxes.push(b);
        }
    }

    Ok(NativeOcrResult {
        text,
        language,
        engine: "windows-winrt-ocr".to_string(),
        boxes,
    })
}

#[cfg(not(target_os = "windows"))]
fn run_windows_winrt_ocr(_image_path: &PathBuf, _preferred_lang: Option<&str>) -> Result<NativeOcrResult, String> {
    Err("当前操作系统暂不支持 Windows 本地 WinRT OCR".to_string())
}

#[tauri::command]
pub async fn ocr_image_base64(
    app: tauri::AppHandle,
    base64_data: String,
    mime: String,
    lang: Option<String>,
    engine: Option<String>,
) -> Result<NativeOcrResult, String> {
    let ext = extension_for_mime(&mime)?;
    let bytes = decode_base64_payload(&base64_data)?;
    let img_dims = probe_image_dimensions(&bytes);

    let mode = engine
        .as_deref()
        .unwrap_or("auto")
        .trim()
        .to_ascii_lowercase();
    let rapid_dir = rapidocr_root_dir(&app).ok();
    let rapid_exe = rapid_dir.as_deref().and_then(find_rapidocr_exe);

    if mode == "rapidocr" && rapid_exe.is_none() {
        return Err("尚未安装 RapidOCR 高精度离线包，请在「设置 → 图片识别 (OCR)」中导入离线包，或切换为 Windows 系统自带识别。".to_string());
    }

    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let pid = std::process::id();
    let temp_path = std::env::temp_dir().join(format!("xingyuenote_ocr_{}_{}.{}", pid, stamp, ext));

    fs::write(&temp_path, &bytes).map_err(|e| format!("写入 OCR 临时文件失败：{}", e))?;
    let path_for_task = temp_path.clone();

    let result = tauri::async_runtime::spawn_blocking(move || {
        let res = if mode == "rapidocr" {
            run_rapidocr_offline(rapid_exe.as_ref().unwrap(), &path_for_task, img_dims)
        } else if mode == "winrt" {
            run_windows_winrt_ocr(&path_for_task, lang.as_deref())
        } else if let Some(exe) = rapid_exe.as_ref() {
            match run_rapidocr_offline(exe, &path_for_task, img_dims) {
                Ok(ok) => Ok(ok),
                Err(_) => run_windows_winrt_ocr(&path_for_task, lang.as_deref()),
            }
        } else {
            run_windows_winrt_ocr(&path_for_task, lang.as_deref())
        };
        let _ = fs::remove_file(&path_for_task);
        res
    })
    .await
    .map_err(|e| format!("OCR 后台任务异常：{}", e))?;

    result
}

#[tauri::command]
pub fn ocr_get_rapidocr_status(app: tauri::AppHandle) -> Result<RapidOcrStatus, String> {
    let dir = rapidocr_root_dir(&app)?;
    let exe = find_rapidocr_exe(&dir);
    let size_bytes = if dir.exists() { dir_size_bytes(&dir) } else { 0 };
    Ok(RapidOcrStatus {
        installed: exe.is_some(),
        dir: dir.to_string_lossy().to_string(),
        exe_path: exe.map(|p| p.to_string_lossy().to_string()),
        size_bytes,
        version_hint: "RapidOCR-json (PP-OCRv4 ONNX)".to_string(),
    })
}

#[tauri::command]
pub async fn ocr_install_rapidocr_from_dir(
    app: tauri::AppHandle,
    source_dir: String,
) -> Result<RapidOcrStatus, String> {
    let src = PathBuf::from(source_dir.trim());
    if !src.is_dir() {
        return Err("所选路径不是有效的文件夹".to_string());
    }
    if find_rapidocr_exe(&src).is_none() {
        return Err("所选文件夹中未找到 RapidOCR-json.exe，请选择解压后的 RapidOCR-json 目录。".to_string());
    }
    let dst = rapidocr_root_dir(&app)?;
    let dst_clone = dst.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if dst_clone.exists() {
            let _ = fs::remove_dir_all(&dst_clone);
        }
        copy_dir_recursive(&src, &dst_clone)
    })
    .await
    .map_err(|e| format!("复制离线包任务异常：{}", e))??;

    ocr_get_rapidocr_status(app)
}

#[tauri::command]
pub async fn ocr_remove_rapidocr(app: tauri::AppHandle) -> Result<RapidOcrStatus, String> {
    let dir = rapidocr_root_dir(&app)?;
    let dir_clone = dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if dir_clone.exists() {
            fs::remove_dir_all(&dir_clone).map_err(|e| format!("卸载离线包失败：{}", e))?;
        }
        Ok::<(), String>(())
    })
    .await
    .map_err(|e| format!("卸载离线包任务异常：{}", e))??;

    ocr_get_rapidocr_status(app)
}

#[tauri::command]
pub fn ocr_open_rapidocr_dir(app: tauri::AppHandle) -> Result<String, String> {
    let dir = rapidocr_root_dir(&app)?;
    fs::create_dir_all(&dir).map_err(|e| format!("创建离线包目录失败：{}", e))?;
    #[cfg(target_os = "windows")]
    {
        let _ = std::process::Command::new("explorer.exe").arg(&dir).spawn();
    }
    Ok(dir.to_string_lossy().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extension_for_mime_validates_known_image_types() {
        assert_eq!(extension_for_mime("image/png").unwrap(), "png");
        assert_eq!(extension_for_mime("image/jpeg; charset=binary").unwrap(), "jpg");
        assert_eq!(extension_for_mime("image/webp").unwrap(), "webp");
        assert!(extension_for_mime("application/pdf").is_err());
    }

    #[test]
    fn encode_powershell_utf16le_base64_matches_expected() {
        assert_eq!(encode_powershell_utf16le_base64("abc"), "YQBiAGMA");
    }

    #[test]
    fn decode_base64_payload_handles_raw_and_data_url() {
        assert_eq!(decode_base64_payload("SGVsbG8=").unwrap(), b"Hello");
        assert_eq!(
            decode_base64_payload("data:image/png;base64,SGVsbG8=").unwrap(),
            b"Hello"
        );
        assert!(decode_base64_payload("!!!invalid!!!").is_err());
    }

    #[test]
    fn parse_rapidocr_json_normalizes_boxes() {
        let sample = r#"{"code":100,"data":[{"box":[[100,50],[500,50],[500,100],[100,100]],"score":0.98,"text":"星月笔记"}]}"#;
        let res = parse_rapidocr_json_output(sample, Some((1000.0, 500.0))).unwrap();
        assert_eq!(res.text, "星月笔记");
        assert_eq!(res.boxes.len(), 1);
        assert_eq!(res.boxes[0].x, 0.1);
        assert_eq!(res.boxes[0].y, 0.1);
        assert_eq!(res.boxes[0].w, 0.4);
        assert_eq!(res.boxes[0].h, 0.1);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn winrt_ocr_extracts_fractional_boxes_and_words() {
        use std::process::Command;

        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let temp_path = std::env::temp_dir().join(format!("xingyuenote_ocr_test_{}_{}.png", std::process::id(), stamp));
        let gen_script = r#"
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$bmp = New-Object System.Drawing.Bitmap(480, 140)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.Clear([System.Drawing.Color]::White)
$font = New-Object System.Drawing.Font("Microsoft YaHei", 22)
$g.DrawString("发烧测试 发烧记录", $font, [System.Drawing.Brushes]::Black, 20, 40)
$g.Dispose()
$bmp.Save($env:MYNOTE_OCR_TEST_IMG, [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
"#;
        let encoded = encode_powershell_utf16le_base64(gen_script);
        let status = Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", &encoded])
            .env("MYNOTE_OCR_TEST_IMG", &temp_path)
            .status()
            .expect("failed to run powershell to generate OCR test image");
        assert!(status.success(), "failed to generate OCR test image");

        let result = run_windows_winrt_ocr(&temp_path, Some("zh-Hans-CN"));
        let _ = fs::remove_file(&temp_path);

        match result {
            Ok(res) => {
                assert!(!res.boxes.is_empty(), "expected non-empty OCR boxes, got text={:?}", res.text);
                for b in &res.boxes {
                    assert!(
                        b.w > 0.0 && b.w < 1.0 && b.h > 0.0 && b.h < 1.0,
                        "expected fractional line box dims, got {:?}",
                        b
                    );
                }
                assert!(!res.boxes[0].words.is_empty(), "expected non-empty word boxes in first line");
                for wb in &res.boxes[0].words {
                    assert!(
                        wb.w > 0.0 && wb.w < 1.0 && wb.h > 0.0 && wb.h < 1.0,
                        "expected fractional word box dims, got {:?}",
                        wb
                    );
                }
            }
            Err(err) if err.contains("未安装可用的 Windows OCR 语言包") => {
                eprintln!("Skipping winrt_ocr_extracts_fractional_boxes_and_words: {}", err);
            }
            Err(err) => panic!("run_windows_winrt_ocr failed: {}", err),
        }
    }
}
